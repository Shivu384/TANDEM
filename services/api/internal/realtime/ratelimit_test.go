package realtime

import (
	"testing"
	"time"
)

func TestTokenBucket(t *testing.T) {
	tb := NewTokenBucket(3, 10)
	for i := 0; i < 3; i++ {
		if !tb.Allow() {
			t.Fatalf("expected token %d of initial burst to succeed", i+1)
		}
	}
	if tb.Allow() {
		t.Fatal("expected 4th immediate call to be rate limited")
	}
	time.Sleep(120 * time.Millisecond)
	if !tb.Allow() {
		t.Fatal("expected token to refill after 120ms")
	}
}
