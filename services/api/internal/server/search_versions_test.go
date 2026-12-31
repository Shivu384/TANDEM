package server

import (
	"context"
	"encoding/base64"
	"net/http"
	"testing"

	"github.com/google/uuid"
)

func TestSearchAndVersionsIntegration(t *testing.T) {
	srv, ts, cleanup := setupIntegrationServer(t)
	defer cleanup()

	owner := newTestClient(t, ts.URL)
	outsider := newTestClient(t, ts.URL)

	resp, raw := owner.do(http.MethodPost, "/api/v1/auth/signup", map[string]string{
		"email": "sv-owner@example.com", "password": "strongpassword123", "name": "SV Owner",
	}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("signup owner failed: %d %s", resp.StatusCode, raw)
	}
	resp, raw = outsider.do(http.MethodPost, "/api/v1/auth/signup", map[string]string{
		"email": "sv-out@example.com", "password": "strongpassword123", "name": "SV Outsider",
	}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("signup outsider failed: %d %s", resp.StatusCode, raw)
	}

	resp, raw = owner.do(http.MethodPost, "/api/v1/workspaces", map[string]string{"name": "SV WS"}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create workspace failed: %d %s", resp.StatusCode, raw)
	}
	wsID := mustDecode[struct {
		Workspace struct {
			ID uuid.UUID `json:"id"`
		} `json:"workspace"`
	}](t, raw).Workspace.ID

	resp, raw = owner.do(http.MethodPost, "/api/v1/workspaces/"+wsID.String()+"/documents", map[string]string{
		"type": "doc", "title": "Architecture Blueprint",
	}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create doc failed: %d %s", resp.StatusCode, raw)
	}
	docID := mustDecode[struct {
		Document struct {
			ID uuid.UUID `json:"id"`
		} `json:"document"`
	}](t, raw).Document.ID

	// Seed extracted plain text as compactor does
	_, err := srv.pool.Exec(context.Background(),
		`UPDATE documents
		 SET search_plain_text = $2,
		     search_text = setweight(to_tsvector('english', title), 'A') || setweight(to_tsvector('english', $2), 'B')
		 WHERE id = $1`,
		docID, "Redis pubsub horizontal scaling without sticky sessions",
	)
	if err != nil {
		t.Fatalf("seed search text failed: %v", err)
	}

	// Search returns ranked result with snippet
	resp, raw = owner.do(http.MethodGet, "/api/v1/workspaces/"+wsID.String()+"/search?q=sticky", nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("search failed: %d %s", resp.StatusCode, raw)
	}
	res := mustDecode[struct {
		Results []struct {
			ID      uuid.UUID `json:"id"`
			Snippet string    `json:"snippet"`
		} `json:"results"`
	}](t, raw)
	if len(res.Results) != 1 || res.Results[0].ID != docID {
		t.Fatalf("expected 1 search hit for docID, got %+v", res.Results)
	}

	// Outsider denied search
	resp, _ = outsider.do(http.MethodGet, "/api/v1/workspaces/"+wsID.String()+"/search?q=sticky", nil, nil)
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for outsider search, got %d", resp.StatusCode)
	}

	// Save manual version & fetch
	sampleBytes := []byte{0x01, 0x02, 0x03, 0x04}
	resp, raw = owner.do(http.MethodPost, "/api/v1/documents/"+docID.String()+"/versions", map[string]string{
		"name": "v1 Milestone",
		"data": base64.StdEncoding.EncodeToString(sampleBytes),
	}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create version failed: %d %s", resp.StatusCode, raw)
	}
	verID := mustDecode[struct {
		Version struct {
			ID uuid.UUID `json:"id"`
		} `json:"version"`
	}](t, raw).Version.ID

	resp, raw = owner.do(http.MethodGet, "/api/v1/documents/"+docID.String()+"/versions", nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("list versions failed: %d %s", resp.StatusCode, raw)
	}
	resp, raw = owner.do(http.MethodGet, "/api/v1/documents/"+docID.String()+"/versions/"+verID.String(), nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("get version failed: %d %s", resp.StatusCode, raw)
	}
	verDetail := mustDecode[struct {
		Data string `json:"data"`
	}](t, raw)
	if verDetail.Data != base64.StdEncoding.EncodeToString(sampleBytes) {
		t.Fatalf("version bytes mismatch: %s", verDetail.Data)
	}

	// Outsider denied versions
	resp, _ = outsider.do(http.MethodGet, "/api/v1/documents/"+docID.String()+"/versions", nil, nil)
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for outsider versions, got %d", resp.StatusCode)
	}
}
