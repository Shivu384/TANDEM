package realtime

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"sync"
	"time"

	"github.com/Shivu384/TANDEM/services/api/internal/db"
	"github.com/Shivu384/TANDEM/services/api/internal/rbac"
	"github.com/coder/websocket"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/redis/go-redis/v9"
)

// DocStore defines the minimal persistence interface used by the opaque relay.
type DocStore interface {
	GetLatestDocSnapshot(ctx context.Context, docID uuid.UUID) (db.DocSnapshot, error)
	ListPendingDocUpdates(ctx context.Context, arg db.ListPendingDocUpdatesParams) ([]db.DocUpdate, error)
	AppendDocUpdate(ctx context.Context, arg db.AppendDocUpdateParams) (db.DocUpdate, error)
}

// Options configures heartbeat, limits, and buffering for the realtime hub.
type Options struct {
	InstanceID      string
	PingInterval    time.Duration
	PongTimeout     time.Duration
	MaxMissedPongs  int
	MaxMessageSize  int64
	SendBufferSize  int
	RateLimitBurst  int
	RateLimitPerSec float64
	OnDocUpdated    func(ctx context.Context, docID, userID uuid.UUID)
}

// DefaultOptions returns production defaults matching docs/SPEC.md.
func DefaultOptions() Options {
	return Options{
		InstanceID:      uuid.NewString(),
		PingInterval:    20 * time.Second,
		PongTimeout:     10 * time.Second,
		MaxMissedPongs:  2,
		MaxMessageSize:  1 << 20, // 1 MiB
		SendBufferSize:  256,
		RateLimitBurst:  100,
		RateLimitPerSec: 50,
	}
}

func (o Options) withDefaults() Options {
	d := DefaultOptions()
	if o.InstanceID == "" {
		o.InstanceID = d.InstanceID
	}
	if o.PingInterval <= 0 {
		o.PingInterval = d.PingInterval
	}
	if o.PongTimeout <= 0 {
		o.PongTimeout = d.PongTimeout
	}
	if o.MaxMissedPongs <= 0 {
		o.MaxMissedPongs = d.MaxMissedPongs
	}
	if o.MaxMessageSize <= 0 {
		o.MaxMessageSize = d.MaxMessageSize
	}
	if o.SendBufferSize <= 0 {
		o.SendBufferSize = d.SendBufferSize
	}
	if o.RateLimitBurst <= 0 {
		o.RateLimitBurst = d.RateLimitBurst
	}
	if o.RateLimitPerSec <= 0 {
		o.RateLimitPerSec = d.RateLimitPerSec
	}
	return o
}

// Hub manages per-document rooms and optional Redis pub/sub fan-out across API replicas.
type Hub struct {
	store   DocStore
	logger  *slog.Logger
	metrics *Metrics
	opts    Options
	bus     *RedisBus

	mu    sync.RWMutex
	rooms map[uuid.UUID]*room
}

// NewHub constructs a Hub with the given store, logger, metrics, and options.
func NewHub(store DocStore, logger *slog.Logger, metrics *Metrics, opts Options) *Hub {
	return NewHubWithRedis(store, nil, logger, metrics, opts)
}

// NewHubWithRedis constructs a Hub with Redis pub/sub cross-instance fan-out.
func NewHubWithRedis(store DocStore, rdb *redis.Client, logger *slog.Logger, metrics *Metrics, opts Options) *Hub {
	if metrics == nil {
		metrics = NewMetrics(nil)
	}
	opts = opts.withDefaults()
	h := &Hub{
		store:   store,
		logger:  logger,
		metrics: metrics,
		opts:    opts,
		rooms:   make(map[uuid.UUID]*room),
	}
	if rdb != nil {
		h.bus = NewRedisBus(rdb, opts.InstanceID, logger, metrics, h.handleRemoteMessage)
	}
	return h
}

// InstanceID returns the unique identifier for this hub instance.
func (h *Hub) InstanceID() string {
	return h.opts.InstanceID
}

const (
	// StatusDocDeleted is a custom WebSocket close code (4404) signaling permanent document deletion.
	StatusDocDeleted websocket.StatusCode = 4404
)

// handleRemoteMessage broadcasts updates received from another API replica via Redis pub/sub
// to all local clients in that room (without persisting again).
func (h *Hub) handleRemoteMessage(docID uuid.UUID, msg PubSubMessage) {
	if msg.Type == PubSubEvent {
		var ev struct {
			Event string `json:"event"`
		}
		if err := json.Unmarshal(msg.Payload, &ev); err == nil && ev.Event == "doc_deleted" {
			h.CloseRoom(docID, StatusDocDeleted, "document deleted")
		}
		return
	}
	h.mu.RLock()
	r := h.rooms[docID]
	h.mu.RUnlock()
	if r == nil {
		return
	}
	switch msg.Type {
	case PubSubSyncUpdate:
		r.broadcast(msg.Payload, "sync_update", nil, h.metrics)
	case PubSubAwareness:
		r.broadcast(msg.Payload, "awareness", nil, h.metrics)
	}
}

// CloseRoom closes all local WebSocket clients attached to docID with the provided close code and reason.
func (h *Hub) CloseRoom(docID uuid.UUID, code websocket.StatusCode, reason string) {
	h.mu.RLock()
	r := h.rooms[docID]
	if r == nil {
		h.mu.RUnlock()
		return
	}
	r.mu.RLock()
	clients := make([]*client, 0, len(r.clients))
	for c := range r.clients {
		clients = append(clients, c)
	}
	r.mu.RUnlock()
	h.mu.RUnlock()

	var wg sync.WaitGroup
	for _, c := range clients {
		wg.Add(1)
		go func(c *client) {
			defer wg.Done()
			c.close(code, reason)
		}(c)
	}
	wg.Wait()
}

// ActiveRooms returns the number of active rooms.
func (h *Hub) ActiveRooms() int {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return len(h.rooms)
}

// ActiveConnections returns the total number of connected clients across all rooms.
func (h *Hub) ActiveConnections() int {
	h.mu.RLock()
	defer h.mu.RUnlock()
	total := 0
	for _, r := range h.rooms {
		r.mu.RLock()
		total += len(r.clients)
		r.mu.RUnlock()
	}
	return total
}

type room struct {
	docID   uuid.UUID
	mu      sync.RWMutex
	clients map[*client]struct{}
}

func (r *room) broadcast(msg []byte, msgType string, exclude *client, m *Metrics) {
	start := time.Now()
	r.mu.RLock()
	for c := range r.clients {
		if c == exclude {
			continue
		}
		if c.enqueue(msg) {
			m.MessagesOut.WithLabelValues(msgType).Inc()
		}
	}
	r.mu.RUnlock()
	m.BroadcastDuration.Observe(time.Since(start).Seconds())
}

type client struct {
	hub      *Hub
	room     *room
	conn     *websocket.Conn
	userID   uuid.UUID
	role     rbac.Role
	viaShare bool
	send     chan []byte
	limiter  *TokenBucket

	closeOnce sync.Once
	done      chan struct{}

	awMu      sync.Mutex
	awareness map[uint64]uint64 // clientID -> last seen clock
}

func (c *client) enqueue(msg []byte) bool {
	select {
	case <-c.done:
		return false
	default:
	}
	select {
	case c.send <- msg:
		return true
	default:
		// Slow client: drop connection instead of blocking the room.
		c.hub.metrics.SlowClientDisconnects.Inc()
		c.hub.logger.Warn("ws_slow_client_disconnected",
			"doc_id", c.room.docID,
			"user_id", c.userID,
		)
		c.close(websocket.StatusPolicyViolation, "slow consumer")
		return false
	}
}

func (c *client) close(code websocket.StatusCode, reason string) {
	c.closeOnce.Do(func() {
		close(c.done)
		_ = c.conn.Close(code, reason)
	})
}

func (c *client) trackAwareness(entries []AwarenessEntry) {
	c.awMu.Lock()
	defer c.awMu.Unlock()
	for _, e := range entries {
		if e.Removed {
			delete(c.awareness, e.ClientID)
			continue
		}
		if prev, ok := c.awareness[e.ClientID]; !ok || e.Clock >= prev {
			c.awareness[e.ClientID] = e.Clock
		}
	}
}

func (c *client) drainAwareness() []AwarenessEntry {
	c.awMu.Lock()
	defer c.awMu.Unlock()
	if len(c.awareness) == 0 {
		return nil
	}
	out := make([]AwarenessEntry, 0, len(c.awareness))
	for id, clock := range c.awareness {
		out = append(out, AwarenessEntry{ClientID: id, Clock: clock, Removed: true})
	}
	clear(c.awareness)
	return out
}

func (h *Hub) joinRoom(docID uuid.UUID, c *client) *room {
	h.mu.Lock()
	r, ok := h.rooms[docID]
	firstClient := false
	if !ok {
		r = &room{
			docID:   docID,
			clients: make(map[*client]struct{}),
		}
		h.rooms[docID] = r
		h.metrics.ActiveRooms.Set(float64(len(h.rooms)))
		firstClient = true
	}
	c.room = r
	r.mu.Lock()
	r.clients[c] = struct{}{}
	r.mu.Unlock()
	h.mu.Unlock()
	h.metrics.ActiveConnections.Inc()
	// Subscribe to Redis doc channel when the first local client joins this room.
	if firstClient && h.bus != nil {
		h.bus.Subscribe(docID)
	}
	return r
}

func (h *Hub) leaveRoom(r *room, c *client) {
	r.mu.Lock()
	delete(r.clients, c)
	empty := len(r.clients) == 0
	r.mu.Unlock()

	h.metrics.ActiveConnections.Dec()

	if empty {
		removedRoom := false
		h.mu.Lock()
		// Re-check emptiness under hub lock to avoid racing with a concurrent join.
		r.mu.RLock()
		stillEmpty := len(r.clients) == 0
		r.mu.RUnlock()
		if stillEmpty && h.rooms[r.docID] == r {
			delete(h.rooms, r.docID)
			h.metrics.ActiveRooms.Set(float64(len(h.rooms)))
			removedRoom = true
		}
		h.mu.Unlock()
		// Unsubscribe from Redis doc channel when the last local client leaves.
		if removedRoom && h.bus != nil {
			h.bus.Unsubscribe(r.docID)
		}
	}
}

// ServeClient runs the full lifecycle for one authenticated WebSocket connection until disconnect or shutdown.
func (h *Hub) ServeClient(ctx context.Context, conn *websocket.Conn, docID, userID uuid.UUID, role rbac.Role, viaShare bool) {
	conn.SetReadLimit(h.opts.MaxMessageSize)

	c := &client{
		hub:       h,
		conn:      conn,
		userID:    userID,
		role:      role,
		viaShare:  viaShare,
		send:      make(chan []byte, h.opts.SendBufferSize),
		limiter:   NewTokenBucket(h.opts.RateLimitBurst, h.opts.RateLimitPerSec),
		done:      make(chan struct{}),
		awareness: make(map[uint64]uint64),
	}

	r := h.joinRoom(docID, c)
	h.logger.Info("ws_connected", "doc_id", docID, "user_id", userID, "role", role)

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		c.writeLoop()
	}()
	go func() {
		defer wg.Done()
		c.heartbeatLoop()
	}()

	defer func() {
		c.close(websocket.StatusNormalClosure, "")
		// Broadcast awareness removal locally AND publish to Redis for other replicas.
		if removed := c.drainAwareness(); len(removed) > 0 {
			frame := EncodeAwarenessRemoval(removed)
			r.broadcast(frame, "awareness", c, h.metrics)
			if h.bus != nil {
				_ = h.bus.Publish(context.Background(), docID, PubSubAwareness, frame)
			}
		}
		h.leaveRoom(r, c)
		wg.Wait()
		h.logger.Info("ws_disconnected", "doc_id", docID, "user_id", userID)
	}()

	// Exact connect sequence per docs/SPEC.md REALTIME DESIGN:
	// (a) sync step2 with latest snapshot (or empty Yjs update) + each pending doc_updates row as sync update
	if err := h.sendDocumentState(ctx, c, docID); err != nil {
		h.logger.Error("ws_initial_sync_failed", "doc_id", docID, "user_id", userID, "error", err)
		c.close(websocket.StatusInternalError, "failed to load document state")
		return
	}
	// (b) sync step1 with EMPTY state vector so the client replies with step2 containing its full state.
	if c.enqueue(EncodeSyncStep1(EmptyStateVector)) {
		h.metrics.MessagesOut.WithLabelValues("sync_step1").Inc()
	}

	c.readLoop(ctx)
}

func (h *Hub) sendDocumentState(ctx context.Context, c *client, docID uuid.UUID) error {
	snapshotData := EmptyYjsUpdate
	var lastUpdateID int64

	snap, err := h.store.GetLatestDocSnapshot(ctx, docID)
	if err == nil {
		if len(snap.Data) > 0 {
			snapshotData = snap.Data
		}
		lastUpdateID = snap.LastUpdateID
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return err
	}

	if c.enqueue(EncodeSyncStep2(snapshotData)) {
		h.metrics.MessagesOut.WithLabelValues("sync_step2").Inc()
	}

	pending, err := h.store.ListPendingDocUpdates(ctx, db.ListPendingDocUpdatesParams{
		DocID: docID,
		ID:    lastUpdateID,
	})
	if err != nil {
		return err
	}
	for _, row := range pending {
		if c.enqueue(EncodeSyncUpdate(row.Data)) {
			h.metrics.MessagesOut.WithLabelValues("sync_update").Inc()
		}
	}
	return nil
}

func (c *client) writeLoop() {
	for {
		select {
		case <-c.done:
			return
		case msg := <-c.send:
			writeCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			err := c.conn.Write(writeCtx, websocket.MessageBinary, msg)
			cancel()
			if err != nil {
				c.close(websocket.StatusGoingAway, "write failed")
				return
			}
		}
	}
}

func (c *client) heartbeatLoop() {
	ticker := time.NewTicker(c.hub.opts.PingInterval)
	defer ticker.Stop()

	missed := 0
	for {
		select {
		case <-c.done:
			return
		case <-ticker.C:
			pingCtx, cancel := context.WithTimeout(context.Background(), c.hub.opts.PongTimeout)
			err := c.conn.Ping(pingCtx)
			cancel()
			if err != nil {
				select {
				case <-c.done:
					return
				default:
				}
				missed++
				c.hub.logger.Warn("ws_ping_missed",
					"doc_id", c.room.docID,
					"user_id", c.userID,
					"missed", missed,
					"error", err,
				)
				if missed >= c.hub.opts.MaxMissedPongs {
					c.close(websocket.StatusGoingAway, "ping timeout")
					return
				}
				continue
			}
			missed = 0
		}
	}
}

func (c *client) readLoop(ctx context.Context) {
	for {
		msgType, data, err := c.conn.Read(ctx)
		if err != nil {
			return
		}
		if msgType != websocket.MessageBinary {
			continue
		}
		if !c.limiter.Allow() {
			c.hub.metrics.RateLimitedMessages.Inc()
			c.hub.logger.Warn("ws_rate_limited", "doc_id", c.room.docID, "user_id", c.userID)
			continue
		}
		c.handleMessage(ctx, data)
	}
}

func (c *client) handleMessage(ctx context.Context, raw []byte) {
	parsed, err := ParseMessage(raw)
	if err != nil {
		c.hub.logger.Warn("ws_invalid_frame", "doc_id", c.room.docID, "user_id", c.userID, "error", err)
		return
	}

	switch parsed.Type {
	case MsgSync:
		c.handleSync(ctx, parsed)
	case MsgAwareness:
		c.hub.metrics.MessagesIn.WithLabelValues("awareness").Inc()
		entries, err := ParseAwarenessUpdates(parsed.Payload)
		if err != nil {
			c.hub.logger.Warn("ws_invalid_awareness", "doc_id", c.room.docID, "user_id", c.userID, "error", err)
			return
		}
		c.trackAwareness(entries)
		// Relay raw awareness bytes to local peers and fan out via Redis. Never persist awareness.
		c.room.broadcast(raw, "awareness", c, c.hub.metrics)
		if c.hub.bus != nil {
			_ = c.hub.bus.Publish(ctx, c.room.docID, PubSubAwareness, raw)
		}
	default:
		// Ignore unsupported extension frames (e.g., queryAwareness) safely.
		c.hub.metrics.MessagesIn.WithLabelValues("other").Inc()
	}
}

func (c *client) handleSync(ctx context.Context, parsed ParsedMessage) {
	switch parsed.SyncSubtype {
	case SyncStep1:
		c.hub.metrics.MessagesIn.WithLabelValues("sync_step1").Inc()
		if err := c.hub.sendDocumentState(ctx, c, c.room.docID); err != nil {
			c.hub.logger.Error("ws_step1_reply_failed", "doc_id", c.room.docID, "user_id", c.userID, "error", err)
		}

	case SyncStep2, SyncUpdate:
		label := "sync_update"
		if parsed.SyncSubtype == SyncStep2 {
			label = "sync_step2"
		}
		c.hub.metrics.MessagesIn.WithLabelValues(label).Inc()

		// Ignore the 2-byte empty Yjs update sentinel so read-only clients answering initial step1 do not trigger drops.
		if IsEmptyYjsUpdate(parsed.Payload) {
			return
		}

		if !rbac.RoleAllowsAction(c.role, rbac.ActionDocUpdate, c.viaShare) {
			c.hub.metrics.DroppedUnauthorizedUpdates.Inc()
			c.hub.logger.Warn("ws_unauthorized_update_dropped",
				"doc_id", c.room.docID,
				"user_id", c.userID,
				"role", c.role,
				"subtype", label,
			)
			return
		}

		// Persist opaque bytes directly to doc_updates without decoding Yjs document content.
		dbStart := time.Now()
		_, dbErr := c.hub.store.AppendDocUpdate(ctx, db.AppendDocUpdateParams{
			DocID: c.room.docID,
			Data:  parsed.Payload,
		})
		c.hub.metrics.DBDuration.Observe(time.Since(dbStart).Seconds())
		if dbErr != nil {
			c.hub.logger.Error("ws_append_update_failed", "doc_id", c.room.docID, "user_id", c.userID, "error", dbErr)
			return
		}
		if c.hub.opts.OnDocUpdated != nil {
			go c.hub.opts.OnDocUpdated(context.Background(), c.room.docID, c.userID)
		}

		outbound := EncodeSyncUpdate(parsed.Payload)
		c.room.broadcast(outbound, "sync_update", c, c.hub.metrics)
		// Only the receiving instance persisted the update; publish to fan out to other replicas.
		if c.hub.bus != nil {
			_ = c.hub.bus.Publish(ctx, c.room.docID, PubSubSyncUpdate, outbound)
		}
	}
}

// Shutdown drains all connected clients with WebSocket close code 1012 (Service Restart)
// and closes Redis subscriptions so clients automatically reconnect to another instance.
func (h *Hub) Shutdown(ctx context.Context) {
	if h.bus != nil {
		h.bus.Close()
	}
	h.mu.RLock()
	clients := make([]*client, 0)
	for _, r := range h.rooms {
		r.mu.RLock()
		for c := range r.clients {
			clients = append(clients, c)
		}
		r.mu.RUnlock()
	}
	h.mu.RUnlock()

	var wg sync.WaitGroup
	for _, c := range clients {
		wg.Add(1)
		go func(c *client) {
			defer wg.Done()
			c.close(websocket.StatusServiceRestart, "server restarting")
		}(c)
	}

	done := make(chan struct{})
	go func() {
		wg.Wait()
		close(done)
	}()

	select {
	case <-done:
	case <-ctx.Done():
	}
}
