package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/Shivu384/TANDEM/services/api/internal/db"
	"github.com/Shivu384/TANDEM/services/api/internal/httpx"
	mw "github.com/Shivu384/TANDEM/services/api/internal/middleware"
	"github.com/Shivu384/TANDEM/services/api/internal/rbac"
	"github.com/Shivu384/TANDEM/services/api/internal/realtime"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

func userNotificationChannel(userID uuid.UUID) string {
	return "user:" + userID.String()
}

func (s *Server) emitNotification(
	ctx context.Context,
	recipientID uuid.UUID,
	typ string,
	workspaceID, docID, actorID uuid.UUID,
	payload map[string]any,
) {
	if recipientID == uuid.Nil || recipientID == actorID {
		return
	}
	n, err := s.queries.CreateNotification(
		ctx,
		recipientID,
		typ,
		uuid.NullUUID{UUID: workspaceID, Valid: workspaceID != uuid.Nil},
		uuid.NullUUID{UUID: docID, Valid: docID != uuid.Nil},
		uuid.NullUUID{UUID: actorID, Valid: actorID != uuid.Nil},
		payload,
	)
	if err != nil {
		s.logger.Error("create_notification_failed", "recipient_id", recipientID, "type", typ, "error", err)
		return
	}
	if s.redis != nil {
		raw, err := json.Marshal(n)
		if err == nil {
			_ = s.redis.Publish(ctx, userNotificationChannel(recipientID), raw).Err()
		}
	}
}

func (s *Server) publishDocEvent(ctx context.Context, docID uuid.UUID, event map[string]any) {
	if s.redis == nil {
		return
	}
	payload, err := json.Marshal(event)
	if err != nil {
		return
	}
	env, err := json.Marshal(realtime.PubSubMessage{
		InstanceID: s.hub.InstanceID(),
		Type:       realtime.PubSubEvent,
		Payload:    payload,
	})
	if err == nil {
		_ = s.redis.Publish(ctx, realtime.DocChannelName(docID), env).Err()
	}
}

func (s *Server) handleListComments(w http.ResponseWriter, r *http.Request) {
	docID, ok := parseUUIDParam(w, r, "docID")
	if !ok {
		return
	}
	if _, ok := s.authorize(w, r, uuid.Nil, docID, rbac.ActionDocRead); !ok {
		return
	}
	status := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("status")))
	threads, err := s.queries.ListCommentThreadsWithComments(r.Context(), docID, status)
	if err != nil {
		s.logger.Error("list_comments_failed", "doc_id", docID, "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to list comments", nil)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"threads": threads})
}

type createCommentRequest struct {
	AnchorID         string   `json:"anchor_id"`
	Body             string   `json:"body"`
	MentionedUserIDs []string `json:"mentioned_user_ids"`
}

func parseMentionUUIDs(raw []string) []uuid.UUID {
	seen := map[uuid.UUID]bool{}
	out := make([]uuid.UUID, 0, len(raw))
	for _, s := range raw {
		id, err := uuid.Parse(strings.TrimSpace(s))
		if err == nil && !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	return out
}

func (s *Server) handleCreateComment(w http.ResponseWriter, r *http.Request) {
	docID, ok := parseUUIDParam(w, r, "docID")
	if !ok {
		return
	}
	dec, ok := s.authorize(w, r, uuid.Nil, docID, rbac.ActionDocComment)
	if !ok {
		return
	}

	var req createCommentRequest
	if err := httpx.DecodeJSON(w, r, &req); err != nil {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request", err.Error(), nil)
		return
	}
	req.AnchorID = strings.TrimSpace(req.AnchorID)
	req.Body = strings.TrimSpace(req.Body)
	errs := httpx.ValidationErrors{}
	if !httpx.ValidLength(req.AnchorID, 1, 128) {
		errs.Add("anchor_id", "is required (max 128 chars)")
	}
	if !httpx.ValidLength(req.Body, 1, 4000) {
		errs.Add("body", "must be between 1 and 4000 characters")
	}
	if errs.HasErrors() {
		httpx.WriteError(w, r, http.StatusBadRequest, "validation_error", "Invalid comment request", errs)
		return
	}

	uid := mw.UserIDFromContext(r.Context())
	thread, err := s.queries.CreateCommentThread(r.Context(), docID, req.AnchorID, uid)
	if err != nil {
		s.logger.Error("create_thread_failed", "doc_id", docID, "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to create comment thread", nil)
		return
	}
	comment, err := s.queries.CreateComment(r.Context(), thread.ID, uid, req.Body)
	if err != nil {
		s.logger.Error("create_comment_failed", "thread_id", thread.ID, "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to create comment", nil)
		return
	}
	thread.Comments = []db.CommentDTO{comment}

	_ = s.queries.RecordActivity(r.Context(), docID, uid, "commented", map[string]any{
		"thread_id": thread.ID.String(),
		"anchor_id": thread.AnchorID,
	})

	for _, mid := range parseMentionUUIDs(req.MentionedUserIDs) {
		s.emitNotification(r.Context(), mid, "mention", dec.WorkspaceID, docID, uid, map[string]any{
			"thread_id": thread.ID.String(),
			"comment":   req.Body,
		})
	}
	s.publishDocEvent(r.Context(), docID, map[string]any{
		"event":     "comment_changed",
		"doc_id":    docID.String(),
		"thread_id": thread.ID.String(),
	})

	httpx.WriteJSON(w, http.StatusCreated, map[string]any{"thread": thread})
}

type replyCommentRequest struct {
	Body             string   `json:"body"`
	MentionedUserIDs []string `json:"mentioned_user_ids"`
}

func (s *Server) handleReplyComment(w http.ResponseWriter, r *http.Request) {
	docID, ok := parseUUIDParam(w, r, "docID")
	if !ok {
		return
	}
	threadID, ok := parseUUIDParam(w, r, "threadID")
	if !ok {
		return
	}
	dec, ok := s.authorize(w, r, uuid.Nil, docID, rbac.ActionDocComment)
	if !ok {
		return
	}

	var req replyCommentRequest
	if err := httpx.DecodeJSON(w, r, &req); err != nil {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request", err.Error(), nil)
		return
	}
	req.Body = strings.TrimSpace(req.Body)
	if !httpx.ValidLength(req.Body, 1, 4000) {
		httpx.WriteError(w, r, http.StatusBadRequest, "validation_error", "Invalid reply", map[string]string{"body": "must be between 1 and 4000 characters"})
		return
	}

	if _, err := s.queries.GetCommentThread(r.Context(), threadID, docID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			httpx.WriteError(w, r, http.StatusNotFound, "not_found", "Comment thread not found", nil)
			return
		}
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to load thread", nil)
		return
	}

	uid := mw.UserIDFromContext(r.Context())
	comment, err := s.queries.CreateComment(r.Context(), threadID, uid, req.Body)
	if err != nil {
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to post reply", nil)
		return
	}

	_ = s.queries.RecordActivity(r.Context(), docID, uid, "commented", map[string]any{
		"thread_id": threadID.String(),
		"reply":     true,
	})

	mentioned := map[uuid.UUID]bool{}
	for _, mid := range parseMentionUUIDs(req.MentionedUserIDs) {
		mentioned[mid] = true
		s.emitNotification(r.Context(), mid, "mention", dec.WorkspaceID, docID, uid, map[string]any{
			"thread_id": threadID.String(),
			"comment":   req.Body,
		})
	}
	if participants, pErr := s.queries.ListThreadParticipants(r.Context(), threadID); pErr == nil {
		for _, pid := range participants {
			if mentioned[pid] {
				continue
			}
			s.emitNotification(r.Context(), pid, "comment_reply", dec.WorkspaceID, docID, uid, map[string]any{
				"thread_id": threadID.String(),
				"comment":   req.Body,
			})
		}
	}
	s.publishDocEvent(r.Context(), docID, map[string]any{
		"event":     "comment_changed",
		"doc_id":    docID.String(),
		"thread_id": threadID.String(),
	})

	httpx.WriteJSON(w, http.StatusCreated, map[string]any{"comment": comment})
}

func (s *Server) handleUpdateComment(w http.ResponseWriter, r *http.Request) {
	commentID, ok := parseUUIDParam(w, r, "commentID")
	if !ok {
		return
	}
	existing, docID, err := s.queries.GetCommentWithDoc(r.Context(), commentID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			httpx.WriteError(w, r, http.StatusNotFound, "not_found", "Comment not found", nil)
			return
		}
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to load comment", nil)
		return
	}
	if _, ok := s.authorize(w, r, uuid.Nil, docID, rbac.ActionDocComment); !ok {
		return
	}
	uid := mw.UserIDFromContext(r.Context())
	if !existing.AuthorID.Valid || existing.AuthorID.UUID != uid {
		httpx.WriteError(w, r, http.StatusForbidden, "forbidden", "You can only edit your own comments", nil)
		return
	}

	var req struct {
		Body string `json:"body"`
	}
	if err := httpx.DecodeJSON(w, r, &req); err != nil {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request", err.Error(), nil)
		return
	}
	req.Body = strings.TrimSpace(req.Body)
	if !httpx.ValidLength(req.Body, 1, 4000) {
		httpx.WriteError(w, r, http.StatusBadRequest, "validation_error", "Invalid comment body", nil)
		return
	}
	updated, err := s.queries.UpdateCommentBody(r.Context(), commentID, req.Body)
	if err != nil {
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to update comment", nil)
		return
	}
	s.publishDocEvent(r.Context(), docID, map[string]any{"event": "comment_changed", "doc_id": docID.String()})
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"comment": updated})
}

func (s *Server) handleDeleteComment(w http.ResponseWriter, r *http.Request) {
	commentID, ok := parseUUIDParam(w, r, "commentID")
	if !ok {
		return
	}
	existing, docID, err := s.queries.GetCommentWithDoc(r.Context(), commentID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			httpx.WriteError(w, r, http.StatusNotFound, "not_found", "Comment not found", nil)
			return
		}
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to load comment", nil)
		return
	}
	if _, ok := s.authorize(w, r, uuid.Nil, docID, rbac.ActionDocComment); !ok {
		return
	}
	uid := mw.UserIDFromContext(r.Context())
	if !existing.AuthorID.Valid || existing.AuthorID.UUID != uid {
		httpx.WriteError(w, r, http.StatusForbidden, "forbidden", "You can only delete your own comments", nil)
		return
	}
	if err := s.queries.DeleteComment(r.Context(), commentID); err != nil {
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to delete comment", nil)
		return
	}
	s.publishDocEvent(r.Context(), docID, map[string]any{"event": "comment_changed", "doc_id": docID.String()})
	httpx.WriteJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

func (s *Server) handleResolveThread(w http.ResponseWriter, r *http.Request) {
	s.setThreadResolvedHandler(w, r, true)
}

func (s *Server) handleReopenThread(w http.ResponseWriter, r *http.Request) {
	s.setThreadResolvedHandler(w, r, false)
}

func (s *Server) setThreadResolvedHandler(w http.ResponseWriter, r *http.Request, resolved bool) {
	docID, ok := parseUUIDParam(w, r, "docID")
	if !ok {
		return
	}
	threadID, ok := parseUUIDParam(w, r, "threadID")
	if !ok {
		return
	}
	if _, ok := s.authorize(w, r, uuid.Nil, docID, rbac.ActionDocComment); !ok {
		return
	}
	uid := mw.UserIDFromContext(r.Context())
	thread, err := s.queries.SetThreadResolved(r.Context(), threadID, docID, resolved, uid)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			httpx.WriteError(w, r, http.StatusNotFound, "not_found", "Comment thread not found", nil)
			return
		}
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to update thread", nil)
		return
	}
	s.publishDocEvent(r.Context(), docID, map[string]any{
		"event":     "comment_changed",
		"doc_id":    docID.String(),
		"thread_id": threadID.String(),
	})
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"thread": thread})
}

func (s *Server) handleListNotifications(w http.ResponseWriter, r *http.Request) {
	uid := mw.UserIDFromContext(r.Context())
	items, unread, err := s.queries.ListNotifications(r.Context(), uid)
	if err != nil {
		s.logger.Error("list_notifications_failed", "user_id", uid, "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to list notifications", nil)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"notifications": items,
		"unread_count":  unread,
	})
}

func (s *Server) handleMarkNotificationRead(w http.ResponseWriter, r *http.Request) {
	nID, ok := parseUUIDParam(w, r, "notificationID")
	if !ok {
		return
	}
	uid := mw.UserIDFromContext(r.Context())
	if err := s.queries.MarkNotificationRead(r.Context(), nID, uid); err != nil {
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to mark notification read", nil)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]string{"status": "read"})
}

func (s *Server) handleMarkAllNotificationsRead(w http.ResponseWriter, r *http.Request) {
	uid := mw.UserIDFromContext(r.Context())
	if err := s.queries.MarkAllNotificationsRead(r.Context(), uid); err != nil {
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to mark notifications read", nil)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]string{"status": "all_read"})
}

// handleNotificationsStream streams live notifications via Server-Sent Events backed by Redis user:<userId>.
func (s *Server) handleNotificationsStream(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		httpx.WriteError(w, r, http.StatusInternalServerError, "stream_unsupported", "Streaming not supported", nil)
		return
	}

	uid := mw.UserIDFromContext(r.Context())
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	sub := s.redis.Subscribe(r.Context(), userNotificationChannel(uid))
	defer func() { _ = sub.Close() }()
	_, _ = sub.Receive(r.Context())
	ch := sub.Channel()

	_, _ = fmt.Fprintf(w, "event: connected\ndata: {\"user_id\":\"%s\"}\n\n", uid.String())
	flusher.Flush()

	heartbeat := time.NewTicker(25 * time.Second)
	defer heartbeat.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case msg, ok := <-ch:
			if !ok {
				return
			}
			_, _ = fmt.Fprintf(w, "event: notification\ndata: %s\n\n", msg.Payload)
			flusher.Flush()
		case <-heartbeat.C:
			_, _ = fmt.Fprint(w, ": ping\n\n")
			flusher.Flush()
		}
	}
}

// handleDocEventsStream streams live document events (e.g. comment_changed) fanned out via doc:<docId> Redis channel.
func (s *Server) handleDocEventsStream(w http.ResponseWriter, r *http.Request) {
	docID, ok := parseUUIDParam(w, r, "docID")
	if !ok {
		return
	}
	if _, ok := s.authorize(w, r, uuid.Nil, docID, rbac.ActionDocRead); !ok {
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		httpx.WriteError(w, r, http.StatusInternalServerError, "stream_unsupported", "Streaming not supported", nil)
		return
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	sub := s.redis.Subscribe(r.Context(), realtime.DocChannelName(docID))
	defer func() { _ = sub.Close() }()
	_, _ = sub.Receive(r.Context())
	ch := sub.Channel()

	_, _ = fmt.Fprintf(w, "event: connected\ndata: {\"doc_id\":\"%s\"}\n\n", docID.String())
	flusher.Flush()

	heartbeat := time.NewTicker(25 * time.Second)
	defer heartbeat.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case msg, ok := <-ch:
			if !ok {
				return
			}
			var env realtime.PubSubMessage
			if err := json.Unmarshal([]byte(msg.Payload), &env); err != nil || env.Type != realtime.PubSubEvent {
				continue
			}
			_, _ = fmt.Fprintf(w, "event: doc_event\ndata: %s\n\n", string(env.Payload))
			flusher.Flush()
		case <-heartbeat.C:
			_, _ = fmt.Fprint(w, ": ping\n\n")
			flusher.Flush()
		}
	}
}

func (s *Server) handleListActivity(w http.ResponseWriter, r *http.Request) {
	docID, ok := parseUUIDParam(w, r, "docID")
	if !ok {
		return
	}
	if _, ok := s.authorize(w, r, uuid.Nil, docID, rbac.ActionDocRead); !ok {
		return
	}
	items, err := s.queries.ListDocumentActivity(r.Context(), docID)
	if err != nil {
		s.logger.Error("list_activity_failed", "doc_id", docID, "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to load activity feed", nil)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"activity": items})
}
