package auth

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"
)

var (
	ErrTicketNotFound = errors.New("ws ticket not found or expired")
	ErrRateLimited    = errors.New("too many login attempts")
)

// WSTicketPayload is stored in Redis under a hashed ticket key and consumed atomically once.
type WSTicketPayload struct {
	UserID    uuid.UUID     `json:"user_id"`
	DocID     uuid.NullUUID `json:"doc_id,omitempty"`
	CreatedAt time.Time     `json:"created_at"`
}

// RedisStore handles single-use WS tickets and login rate limiting in Redis.
type RedisStore struct {
	client *redis.Client
}

// NewRedisStore creates a RedisStore backed by the provided Redis client.
func NewRedisStore(client *redis.Client) *RedisStore {
	return &RedisStore{client: client}
}

func wsTicketKey(token string) string {
	return "ws_ticket:" + hex.EncodeToString(HashToken(token))
}

// IssueWSTicket generates a single-use ticket stored in Redis with the given TTL.
func (s *RedisStore) IssueWSTicket(ctx context.Context, userID uuid.UUID, docID uuid.NullUUID, ttl time.Duration) (string, time.Time, error) {
	raw, err := GenerateOpaqueToken(32)
	if err != nil {
		return "", time.Time{}, err
	}
	expiresAt := time.Now().UTC().Add(ttl)
	payload, err := json.Marshal(WSTicketPayload{
		UserID:    userID,
		DocID:     docID,
		CreatedAt: time.Now().UTC(),
	})
	if err != nil {
		return "", time.Time{}, fmt.Errorf("marshal ws ticket: %w", err)
	}
	if err := s.client.Set(ctx, wsTicketKey(raw), payload, ttl).Err(); err != nil {
		return "", time.Time{}, fmt.Errorf("store ws ticket: %w", err)
	}
	return raw, expiresAt, nil
}

// ConsumeWSTicket atomically fetches and deletes a WS ticket from Redis (single-use).
func (s *RedisStore) ConsumeWSTicket(ctx context.Context, raw string) (*WSTicketPayload, error) {
	if raw == "" {
		return nil, ErrTicketNotFound
	}
	val, err := s.client.GetDel(ctx, wsTicketKey(raw)).Bytes()
	if err != nil {
		if errors.Is(err, redis.Nil) {
			return nil, ErrTicketNotFound
		}
		return nil, fmt.Errorf("consume ws ticket: %w", err)
	}
	var payload WSTicketPayload
	if err := json.Unmarshal(val, &payload); err != nil {
		return nil, fmt.Errorf("decode ws ticket: %w", err)
	}
	return &payload, nil
}

var incrWithExpireScript = redis.NewScript(`
local current = redis.call("INCR", KEYS[1])
if current == 1 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
end
local ttl = redis.call("PTTL", KEYS[1])
return {current, ttl}
`)

// CheckLoginRateLimit increments and checks the login attempt counter for key.
// Returns (allowed, retryAfter, err).
func (s *RedisStore) CheckLoginRateLimit(ctx context.Context, key string, limit int, window time.Duration) (bool, time.Duration, error) {
	res, err := incrWithExpireScript.Run(ctx, s.client, []string{"rl:login:" + key}, window.Milliseconds()).Int64Slice()
	if err != nil {
		return false, 0, fmt.Errorf("check rate limit: %w", err)
	}
	if len(res) != 2 {
		return false, 0, fmt.Errorf("unexpected rate limit script result")
	}
	count, pttl := res[0], res[1]
	retryAfter := window
	if pttl > 0 {
		retryAfter = time.Duration(pttl) * time.Millisecond
	}
	if count > int64(limit) {
		return false, retryAfter, nil
	}
	return true, 0, nil
}

// ClearLoginRateLimit removes the login failure counter after a successful login.
func (s *RedisStore) ClearLoginRateLimit(ctx context.Context, key string) error {
	return s.client.Del(ctx, "rl:login:"+key).Err()
}
