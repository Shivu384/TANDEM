package server

import (
	"bufio"
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Shivu384/TANDEM/services/api/internal/realtime"
	"github.com/google/uuid"
)

func TestPhase8CommentsNotificationsActivityAndSharing(t *testing.T) {
	srvA, tsA, cleanup := setupIntegrationServer(t)
	defer cleanup()

	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	srvB := NewWithOptions(srvA.cfg, logger, srvA.pool, srvA.redis, realtime.Options{InstanceID: "notify-replica-b"})
	tsB := httptest.NewServer(srvB.Router())
	defer tsB.Close()

	owner := newTestClient(t, tsA.URL)
	commenter := newTestClient(t, tsA.URL)
	viewer := newTestClient(t, tsA.URL)

	signup := func(c *testClient, email, name string) uuid.UUID {
		r, b := c.do(http.MethodPost, "/api/v1/auth/signup", map[string]string{
			"email": email, "password": "strongpassword123", "name": name,
		}, nil)
		if r.StatusCode != http.StatusCreated {
			t.Fatalf("signup %s failed: %d %s", email, r.StatusCode, b)
		}
		return mustDecode[struct {
			User struct {
				ID uuid.UUID `json:"id"`
			} `json:"user"`
		}](t, b).User.ID
	}
	ownerID := signup(owner, "p8-owner@example.com", "Alice")
	commenterID := signup(commenter, "p8-commenter@example.com", "Bob")
	_ = signup(viewer, "p8-viewer@example.com", "Carol")

	_, raw := owner.do(http.MethodPost, "/api/v1/workspaces", map[string]string{"name": "P8 WS"}, nil)
	wsID := mustDecode[struct {
		Workspace struct {
			ID uuid.UUID `json:"id"`
		} `json:"workspace"`
	}](t, raw).Workspace.ID

	invite := func(c *testClient, email, role string) {
		_, b := owner.do(http.MethodPost, "/api/v1/workspaces/"+wsID.String()+"/invites", map[string]string{
			"email": email, "role": role,
		}, nil)
		tok := mustDecode[struct {
			Token string `json:"token"`
		}](t, b).Token
		r, _ := c.do(http.MethodPost, "/api/v1/invites/"+tok+"/accept", nil, nil)
		if r.StatusCode != http.StatusOK {
			t.Fatalf("accept %s failed: %d", email, r.StatusCode)
		}
	}
	invite(commenter, "p8-commenter@example.com", "commenter")
	invite(viewer, "p8-viewer@example.com", "viewer")

	_, raw = owner.do(http.MethodPost, "/api/v1/workspaces/"+wsID.String()+"/documents", map[string]string{
		"type": "doc", "title": "P8 Doc",
	}, nil)
	docID := mustDecode[struct {
		Document struct {
			ID uuid.UUID `json:"id"`
		} `json:"document"`
	}](t, raw).Document.ID

	// Connect SSE notification stream for owner on replica B while commenter acts on replica A.
	ownerB := newTestClient(t, tsB.URL)
	resp, _ := ownerB.do(http.MethodPost, "/api/v1/auth/login", map[string]string{
		"email": "p8-owner@example.com", "password": "strongpassword123",
	}, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("owner login on replica B failed: %d", resp.StatusCode)
	}
	sseCtx, sseCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer sseCancel()
	sseReq, _ := http.NewRequestWithContext(sseCtx, http.MethodGet, tsB.URL+"/api/v1/notifications/stream", nil)
	sseResp, err := ownerB.client.Do(sseReq)
	if err != nil {
		t.Fatalf("SSE stream open failed: %v", err)
	}
	defer func() { _ = sseResp.Body.Close() }()

	sseCh := make(chan string, 10)
	go func() {
		sc := bufio.NewScanner(sseResp.Body)
		for sc.Scan() {
			line := sc.Text()
			if strings.HasPrefix(line, "data: ") && strings.Contains(line, "mention") {
				sseCh <- line
			}
		}
	}()
	time.Sleep(100 * time.Millisecond)

	// Viewer CANNOT comment
	resp, _ = viewer.do(http.MethodPost, "/api/v1/documents/"+docID.String()+"/comments", map[string]any{
		"anchor_id": "block-1", "body": "Viewer tries to comment",
	}, nil)
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for viewer comment, got %d", resp.StatusCode)
	}

	// Commenter CAN comment and @mention owner -> owner receives SSE notification across replica B!
	resp, raw = commenter.do(http.MethodPost, "/api/v1/documents/"+docID.String()+"/comments", map[string]any{
		"anchor_id":          "block-1",
		"body":               "Hey @Alice check this",
		"mentioned_user_ids": []string{ownerID.String()},
	}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("commenter create comment failed: %d %s", resp.StatusCode, raw)
	}
	thread := mustDecode[struct {
		Thread struct {
			ID       uuid.UUID `json:"id"`
			Comments []struct {
				ID uuid.UUID `json:"id"`
			} `json:"comments"`
		} `json:"thread"`
	}](t, raw).Thread

	select {
	case line := <-sseCh:
		if !strings.Contains(line, "mention") {
			t.Fatalf("unexpected SSE payload: %s", line)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for cross-replica SSE mention notification")
	}

	// Viewer cannot edit commenter's comment; owner cannot edit commenter's comment either (author-only!)
	commentID := thread.Comments[0].ID
	resp, _ = owner.do(http.MethodPatch, "/api/v1/comments/"+commentID.String(), map[string]string{"body": "hijack"}, nil)
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 when non-author edits comment, got %d", resp.StatusCode)
	}
	resp, _ = commenter.do(http.MethodPatch, "/api/v1/comments/"+commentID.String(), map[string]string{"body": "Updated by author"}, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("author edit comment failed: %d", resp.StatusCode)
	}

	// Resolve + reopen
	resp, _ = commenter.do(http.MethodPost, "/api/v1/documents/"+docID.String()+"/comments/"+thread.ID.String()+"/resolve", nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("resolve failed: %d", resp.StatusCode)
	}
	resp, _ = commenter.do(http.MethodPost, "/api/v1/documents/"+docID.String()+"/comments/"+thread.ID.String()+"/reopen", nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("reopen failed: %d", resp.StatusCode)
	}

	// Activity batching: two 'edited' events within 5 minutes collapse into ONE row.
	_ = srvA.queries.RecordActivity(context.Background(), docID, commenterID, "edited", map[string]any{"n": 1})
	_ = srvA.queries.RecordActivity(context.Background(), docID, commenterID, "edited", map[string]any{"n": 2})
	resp, raw = owner.do(http.MethodGet, "/api/v1/documents/"+docID.String()+"/activity", nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("list activity failed: %d %s", resp.StatusCode, raw)
	}
	act := mustDecode[struct {
		Activity []struct {
			Action string `json:"action"`
		} `json:"activity"`
	}](t, raw)
	editedCount := 0
	for _, a := range act.Activity {
		if a.Action == "edited" {
			editedCount++
		}
	}
	if editedCount != 1 {
		t.Fatalf("expected 1 batched 'edited' activity row, got %d", editedCount)
	}

	// Mark all notifications read
	resp, _ = owner.do(http.MethodPost, "/api/v1/notifications/read-all", nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("read-all failed: %d", resp.StatusCode)
	}
	resp, raw = owner.do(http.MethodGet, "/api/v1/notifications", nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("list notifications failed: %d %s", resp.StatusCode, raw)
	}
	unread := mustDecode[struct {
		UnreadCount int64 `json:"unread_count"`
	}](t, raw).UnreadCount
	if unread != 0 {
		t.Fatalf("expected 0 unread after read-all, got %d", unread)
	}
}
