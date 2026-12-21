package realtime

import (
	"context"
	"encoding/json"
	"log/slog"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/redis/go-redis/v9"
)

// PubSubMessageType identifies messages fanned out on per-document Redis channels.
type PubSubMessageType string

const (
	PubSubSyncUpdate PubSubMessageType = "sync_update"
	PubSubAwareness  PubSubMessageType = "awareness"
	PubSubEvent      PubSubMessageType = "event"
)

// PubSubMessage is the JSON envelope published to doc:<docId>.
type PubSubMessage struct {
	InstanceID string            `json:"instanceId"`
	Type       PubSubMessageType `json:"type"`
	Payload    []byte            `json:"payload"`
}

// DocChannelName returns the Redis pub/sub channel for a document.
func DocChannelName(docID uuid.UUID) string {
	return "doc:" + docID.String()
}

// RedisBus manages per-document Redis pub/sub subscriptions with automatic reconnect & resubscribe.
type RedisBus struct {
	client     *redis.Client
	instanceID string
	logger     *slog.Logger
	metrics    *Metrics
	onMessage  func(docID uuid.UUID, msg PubSubMessage)

	mu            sync.Mutex
	subscriptions map[uuid.UUID]context.CancelFunc
	closed        bool
}

// NewRedisBus creates a RedisBus bound to the given instance ID and handler callback.
func NewRedisBus(
	client *redis.Client,
	instanceID string,
	logger *slog.Logger,
	metrics *Metrics,
	onMessage func(docID uuid.UUID, msg PubSubMessage),
) *RedisBus {
	return &RedisBus{
		client:        client,
		instanceID:    instanceID,
		logger:        logger,
		metrics:       metrics,
		onMessage:     onMessage,
		subscriptions: make(map[uuid.UUID]context.CancelFunc),
	}
}

// InstanceID returns this bus's unique instance identifier.
func (b *RedisBus) InstanceID() string {
	return b.instanceID
}

// Subscribe starts listening on doc:<docId> if not already subscribed on this instance.
func (b *RedisBus) Subscribe(docID uuid.UUID) {
	if b == nil || b.client == nil {
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed {
		return
	}
	if _, exists := b.subscriptions[docID]; exists {
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	b.subscriptions[docID] = cancel
	go b.listenLoop(ctx, docID)
}

// Unsubscribe stops listening on doc:<docId>.
func (b *RedisBus) Unsubscribe(docID uuid.UUID) {
	if b == nil || b.client == nil {
		return
	}
	b.mu.Lock()
	cancel, ok := b.subscriptions[docID]
	if ok {
		delete(b.subscriptions, docID)
	}
	b.mu.Unlock()
	if ok {
		cancel()
	}
}

// Publish publishes a message to doc:<docId> tagged with this instance's ID.
func (b *RedisBus) Publish(ctx context.Context, docID uuid.UUID, msgType PubSubMessageType, payload []byte) error {
	if b == nil || b.client == nil {
		return nil
	}
	env := PubSubMessage{
		InstanceID: b.instanceID,
		Type:       msgType,
		Payload:    payload,
	}
	raw, err := json.Marshal(env)
	if err != nil {
		return err
	}
	start := time.Now()
	err = b.client.Publish(ctx, DocChannelName(docID), raw).Err()
	if b.metrics != nil {
		b.metrics.RedisPublishDuration.Observe(time.Since(start).Seconds())
	}
	if err != nil {
		if b.metrics != nil {
			b.metrics.RedisErrors.Inc()
		}
		b.logger.Error("redis_publish_failed", "doc_id", docID, "type", msgType, "error", err)
		return err
	}
	return nil
}

// Close cancels all active per-document subscriptions.
func (b *RedisBus) Close() {
	if b == nil {
		return
	}
	b.mu.Lock()
	b.closed = true
	cancels := make([]context.CancelFunc, 0, len(b.subscriptions))
	for id, cancel := range b.subscriptions {
		cancels = append(cancels, cancel)
		delete(b.subscriptions, id)
	}
	b.mu.Unlock()
	for _, cancel := range cancels {
		cancel()
	}
}

func (b *RedisBus) listenLoop(ctx context.Context, docID uuid.UUID) {
	channel := DocChannelName(docID)
	backoff := 250 * time.Millisecond
	const maxBackoff = 5 * time.Second
	attempt := 0

	for {
		if ctx.Err() != nil {
			return
		}
		if attempt > 0 {
			if b.metrics != nil {
				b.metrics.RedisReconnects.Inc()
			}
			b.logger.Warn("redis_pubsub_resubscribing", "doc_id", docID, "channel", channel, "attempt", attempt)
		}

		sub := b.client.Subscribe(ctx, channel)
		if _, err := sub.Receive(ctx); err != nil {
			_ = sub.Close()
			if ctx.Err() != nil {
				return
			}
			if b.metrics != nil {
				b.metrics.RedisErrors.Inc()
			}
			b.logger.Error("redis_subscribe_failed", "doc_id", docID, "channel", channel, "error", err)
			attempt++
			select {
			case <-ctx.Done():
				return
			case <-time.After(backoff):
				backoff = min(backoff*2, maxBackoff)
			}
			continue
		}

		attempt = 0
		backoff = 250 * time.Millisecond
		ch := sub.Channel()
		b.logger.Debug("redis_subscribed", "doc_id", docID, "channel", channel)

		disconnected := false
		for !disconnected {
			select {
			case <-ctx.Done():
				_ = sub.Close()
				return
			case rawMsg, ok := <-ch:
				if !ok {
					disconnected = true
					break
				}
				var env PubSubMessage
				if err := json.Unmarshal([]byte(rawMsg.Payload), &env); err != nil {
					b.logger.Warn("redis_pubsub_decode_failed", "doc_id", docID, "error", err)
					continue
				}
				// Ignore messages emitted by this own instance.
				if env.InstanceID == b.instanceID {
					continue
				}
				if b.metrics != nil {
					b.metrics.RedisMessagesReceived.WithLabelValues(string(env.Type)).Inc()
				}
				b.onMessage(docID, env)
			}
		}

		_ = sub.Close()
		if ctx.Err() != nil {
			return
		}
		if b.metrics != nil {
			b.metrics.RedisErrors.Inc()
		}
		b.logger.Warn("redis_pubsub_disconnected", "doc_id", docID, "channel", channel)
		attempt++
		select {
		case <-ctx.Done():
			return
		case <-time.After(backoff):
			backoff = min(backoff*2, maxBackoff)
		}
	}
}

// RegisterRedisMetrics helper kept internal via Metrics struct.
var _ prometheus.Registerer
