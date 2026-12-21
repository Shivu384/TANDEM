package server

import (
	"errors"
	"net/http"
	"net/url"
	"strings"

	"github.com/Shivu384/TANDEM/services/api/internal/auth"
	"github.com/Shivu384/TANDEM/services/api/internal/httpx"
	"github.com/Shivu384/TANDEM/services/api/internal/rbac"
	"github.com/coder/websocket"
	"github.com/google/uuid"
)

func (s *Server) originPatterns() []string {
	patterns := make([]string, 0, len(s.cfg.CORSAllowedOrigins))
	for _, raw := range s.cfg.CORSAllowedOrigins {
		if u, err := url.Parse(raw); err == nil && u.Host != "" {
			patterns = append(patterns, u.Host)
		} else {
			patterns = append(patterns, raw)
		}
	}
	return patterns
}

func (s *Server) handleWSDoc(w http.ResponseWriter, r *http.Request) {
	docID, ok := parseUUIDParam(w, r, "docID")
	if !ok {
		return
	}

	rawTicket := strings.TrimSpace(r.URL.Query().Get("ticket"))
	if rawTicket == "" {
		httpx.WriteError(w, r, http.StatusUnauthorized, "missing_ticket", "WebSocket ticket is required", nil)
		return
	}

	ticket, err := s.authRdb.ConsumeWSTicket(r.Context(), rawTicket)
	if err != nil {
		if errors.Is(err, auth.ErrTicketNotFound) {
			httpx.WriteError(w, r, http.StatusUnauthorized, "invalid_ticket", "WebSocket ticket is invalid or expired", nil)
			return
		}
		s.logger.Error("ws_ticket_consume_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to validate ticket", nil)
		return
	}

	if ticket.DocID.Valid && ticket.DocID.UUID != docID {
		httpx.WriteError(w, r, http.StatusForbidden, "ticket_doc_mismatch", "WebSocket ticket is not valid for this document", nil)
		return
	}

	decision, err := rbac.Authorize(r.Context(), s.queries, rbac.Principal{
		UserID: ticket.UserID,
	}, uuid.Nil, docID, rbac.ActionDocRead)
	if err != nil {
		if errors.Is(err, rbac.ErrNotFound) {
			httpx.WriteError(w, r, http.StatusNotFound, "not_found", "Document not found", nil)
			return
		}
		s.logger.Error("ws_rbac_error", "error", err, "doc_id", docID)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Authorization check failed", nil)
		return
	}
	if !decision.Allowed {
		httpx.WriteError(w, r, http.StatusForbidden, "forbidden", "You do not have access to this document", nil)
		return
	}

	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		OriginPatterns: s.originPatterns(),
	})
	if err != nil {
		s.logger.Warn("ws_accept_failed", "doc_id", docID, "user_id", ticket.UserID, "error", err)
		return
	}

	s.hub.ServeClient(r.Context(), conn, docID, ticket.UserID, decision.Role, decision.ViaShare)
}
