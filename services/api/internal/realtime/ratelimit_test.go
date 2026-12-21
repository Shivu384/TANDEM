package realtime

import (
	"testing"
	"time"
)

func TestTokenBucket(t *testing.T) {
	tb := NewTokenBucket(3, 10)
	if !tb.Allow() || !tb.Allow() || !tb.Allow() {
		t.Fatal("expected initial burst of 3 tokens to succeed")
	}
	if tb.Allow() {
		t.Fatal("expected 4th immediate call to be rate limited")
	}
	time.Sleep(120 * time.Millisecond)
	if !tb.Allow() {
		t.Fatal("expected token to refill after 120ms")
	}
}
