package server

import (
	"bytes"
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/Shivu384/TANDEM/services/api/internal/realtime"
	"github.com/coder/websocket"
	"github.com/google/uuid"
)

func TestHorizontalScalingAcrossInstances(t *testing.T) {
	srvA, tsA, cleanup := setupIntegrationServer(t)
	defer cleanup()

	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	srvB := NewWithOptions(srvA.cfg, logger, srvA.pool, srvA.redis, realtime.Options{InstanceID: "instance-b"})
	tsB := httptest.NewServer(srvB.Router())
	defer tsB.Close()

	// Auth, workspace, doc via instance A
	owner := newTestClient(t, tsA.URL)
	resp, raw := owner.do(http.MethodPost, "/api/v1/auth/signup", map[string]string{
		"email": "scale@example.com", "password": "strongpassword123", "name": "Scale Owner",
	}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("signup failed: %d %s", resp.StatusCode, raw)
	}
	resp, raw = owner.do(http.MethodPost, "/api/v1/workspaces", map[string]string{"name": "Scale WS"}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create workspace failed: %d %s", resp.StatusCode, raw)
	}
	wsID := mustDecode[struct {
		Workspace struct {
			ID uuid.UUID `json:"id"`
		} `json:"workspace"`
	}](t, raw).Workspace.ID
	resp, raw = owner.do(http.MethodPost, "/api/v1/workspaces/"+wsID.String()+"/documents", map[string]string{
		"type": "doc", "title": "Scale Doc",
	}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create doc failed: %d %s", resp.StatusCode, raw)
	}
	docID := mustDecode[struct {
		Document struct {
			ID uuid.UUID `json:"id"`
		} `json:"document"`
	}](t, raw).Document.ID

	getTicket := func(c *testClient) string {
		r, b := c.do(http.MethodPost, "/api/v1/ws-ticket", map[string]string{"doc_id": docID.String()}, nil)
		if r.StatusCode != http.StatusOK {
			t.Fatalf("ws-ticket failed: %d %s", r.StatusCode, b)
		}
		return mustDecode[struct {
			Ticket string `json:"ticket"`
		}](t, b).Ticket
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	// Client 1 connects to instance A, Client 2 connects to instance B.
	connA, _, err := websocket.Dial(ctx, wsURL(tsA.URL, "/ws/docs/"+docID.String()+"?ticket="+getTicket(owner)), nil)
	if err != nil {
		t.Fatalf("dial A failed: %v", err)
	}
	defer func() { _ = connA.Close(websocket.StatusNormalClosure, "") }()
	_, _, _ = connA.Read(ctx) // step2
	_, _, _ = connA.Read(ctx) // step1

	connB, _, err := websocket.Dial(ctx, wsURL(tsB.URL, "/ws/docs/"+docID.String()+"?ticket="+getTicket(owner)), nil)
	if err != nil {
		t.Fatalf("dial B failed: %v", err)
	}
	defer func() { _ = connB.Close(websocket.StatusNormalClosure, "") }()
	_, _, _ = connB.Read(ctx) // step2
	_, _, _ = connB.Read(ctx) // step1

	// Allow Redis pub/sub subscriptions to settle.
	time.Sleep(100 * time.Millisecond)

	// Update sent to instance A must arrive on client connected to instance B via Redis pub/sub.
	payload := []byte{0x01, 0xca, 0xfe, 0xba, 0xbe}
	if err := connA.Write(ctx, websocket.MessageBinary, realtime.EncodeSyncUpdate(payload)); err != nil {
		t.Fatalf("write A failed: %v", err)
	}
	_, recB, err := connB.Read(ctx)
	if err != nil {
		t.Fatalf("read B failed: %v", err)
	}
	msgB, err := realtime.ParseMessage(recB)
	if err != nil || msgB.Type != realtime.MsgSync || !bytes.Equal(msgB.Payload, payload) {
		t.Fatalf("expected update fanned out from A to B, got %+v err=%v", msgB, err)
	}

	// Awareness sent on A arrives on B, and disconnect removal fans out too.
	var aw []byte
	aw = realtime.AppendVarUint(aw, 1)
	aw = realtime.AppendVarUint(aw, 555)
	aw = realtime.AppendVarUint(aw, 1)
	aw = realtime.AppendVarString(aw, `{"name":"PeerA"}`)
	if err := connA.Write(ctx, websocket.MessageBinary, realtime.EncodeAwareness(aw)); err != nil {
		t.Fatalf("write awareness A failed: %v", err)
	}
	_, awRecB, err := connB.Read(ctx)
	if err != nil {
		t.Fatalf("read awareness B failed: %v", err)
	}
	if p, err := realtime.ParseMessage(awRecB); err != nil || p.Type != realtime.MsgAwareness {
		t.Fatalf("expected awareness frame on B, got %+v err=%v", p, err)
	}

	_ = connA.Close(websocket.StatusNormalClosure, "gone")
	_, remRecB, err := connB.Read(ctx)
	if err != nil {
		t.Fatalf("read awareness removal B failed: %v", err)
	}
	remParsed, err := realtime.ParseMessage(remRecB)
	if err != nil || remParsed.Type != realtime.MsgAwareness {
		t.Fatalf("expected awareness removal on B, got %+v err=%v", remParsed, err)
	}

	// Draining marks /readyz as 503 and closes sockets with 1012.
	srvB.BeginDrain()
	resp, _ = owner.do(http.MethodGet, "/readyz", nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("srvA readyz should still be 200, got %d", resp.StatusCode)
	}
	drainClient := newTestClient(t, tsB.URL)
	resp, _ = drainClient.do(http.MethodGet, "/readyz", nil, nil)
	if resp.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("draining srvB readyz expected 503, got %d", resp.StatusCode)
	}
	srvB.Hub().Shutdown(ctx)
	_, _, closeErr := connB.Read(ctx)
	if websocket.CloseStatus(closeErr) != websocket.StatusServiceRestart {
		t.Fatalf("expected close code 1012 on shutdown, got %d (err=%v)", websocket.CloseStatus(closeErr), closeErr)
	}
}
