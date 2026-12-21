package db

import (
	"context"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
)

type CommentDTO struct {
	ID         uuid.UUID     `json:"id"`
	ThreadID   uuid.UUID     `json:"thread_id"`
	AuthorID   uuid.NullUUID `json:"author_id"`
	AuthorName string        `json:"author_name"`
	Body       string        `json:"body"`
	CreatedAt  time.Time     `json:"created_at"`
	UpdatedAt  time.Time     `json:"updated_at"`
}

type CommentThreadDTO struct {
	ID         uuid.UUID     `json:"id"`
	DocID      uuid.UUID     `json:"doc_id"`
	AnchorID   string        `json:"anchor_id"`
	CreatedBy  uuid.NullUUID `json:"created_by"`
	ResolvedAt *time.Time    `json:"resolved_at"`
	ResolvedBy uuid.NullUUID `json:"resolved_by"`
	CreatedAt  time.Time     `json:"created_at"`
	UpdatedAt  time.Time     `json:"updated_at"`
	Comments   []CommentDTO  `json:"comments"`
}

func (q *Queries) CreateCommentThread(ctx context.Context, docID uuid.UUID, anchorID string, createdBy uuid.UUID) (CommentThreadDTO, error) {
	var t CommentThreadDTO
	err := q.db.QueryRow(ctx,
		`INSERT INTO comment_threads (doc_id, anchor_id, created_by)
		 VALUES ($1, $2, $3)
		 RETURNING id, doc_id, anchor_id, created_by, resolved_at, resolved_by, created_at, updated_at`,
		docID, anchorID, uuid.NullUUID{UUID: createdBy, Valid: true},
	).Scan(&t.ID, &t.DocID, &t.AnchorID, &t.CreatedBy, &t.ResolvedAt, &t.ResolvedBy, &t.CreatedAt, &t.UpdatedAt)
	t.Comments = []CommentDTO{}
	return t, err
}

func (q *Queries) GetCommentThread(ctx context.Context, threadID, docID uuid.UUID) (CommentThreadDTO, error) {
	var t CommentThreadDTO
	err := q.db.QueryRow(ctx,
		`SELECT id, doc_id, anchor_id, created_by, resolved_at, resolved_by, created_at, updated_at
		 FROM comment_threads WHERE id = $1 AND doc_id = $2`,
		threadID, docID,
	).Scan(&t.ID, &t.DocID, &t.AnchorID, &t.CreatedBy, &t.ResolvedAt, &t.ResolvedBy, &t.CreatedAt, &t.UpdatedAt)
	t.Comments = []CommentDTO{}
	return t, err
}

func (q *Queries) CreateComment(ctx context.Context, threadID, authorID uuid.UUID, body string) (CommentDTO, error) {
	var c CommentDTO
	err := q.db.QueryRow(ctx,
		`INSERT INTO comments (thread_id, author_id, body)
		 VALUES ($1, $2, $3)
		 RETURNING id, thread_id, author_id, body, created_at, updated_at`,
		threadID, uuid.NullUUID{UUID: authorID, Valid: true}, body,
	).Scan(&c.ID, &c.ThreadID, &c.AuthorID, &c.Body, &c.CreatedAt, &c.UpdatedAt)
	if err != nil {
		return c, err
	}
	_, _ = q.db.Exec(ctx, `UPDATE comment_threads SET updated_at = now() WHERE id = $1`, threadID)
	return c, nil
}

func (q *Queries) ListCommentThreadsWithComments(ctx context.Context, docID uuid.UUID, status string) ([]CommentThreadDTO, error) {
	filter := ""
	switch status {
	case "open":
		filter = " AND resolved_at IS NULL"
	case "resolved":
		filter = " AND resolved_at IS NOT NULL"
	}
	rows, err := q.db.Query(ctx,
		`SELECT id, doc_id, anchor_id, created_by, resolved_at, resolved_by, created_at, updated_at
		 FROM comment_threads
		 WHERE doc_id = $1`+filter+`
		 ORDER BY updated_at DESC`,
		docID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	threads := []CommentThreadDTO{}
	byID := map[uuid.UUID]int{}
	for rows.Next() {
		var t CommentThreadDTO
		if err := rows.Scan(&t.ID, &t.DocID, &t.AnchorID, &t.CreatedBy, &t.ResolvedAt, &t.ResolvedBy, &t.CreatedAt, &t.UpdatedAt); err != nil {
			return nil, err
		}
		t.Comments = []CommentDTO{}
		byID[t.ID] = len(threads)
		threads = append(threads, t)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(threads) == 0 {
		return threads, nil
	}

	cRows, err := q.db.Query(ctx,
		`SELECT c.id, c.thread_id, c.author_id, u.name, c.body, c.created_at, c.updated_at
		 FROM comments c
		 JOIN comment_threads t ON t.id = c.thread_id
		 LEFT JOIN users u ON u.id = c.author_id
		 WHERE t.doc_id = $1
		 ORDER BY c.created_at ASC`,
		docID,
	)
	if err != nil {
		return nil, err
	}
	defer cRows.Close()

	for cRows.Next() {
		var c CommentDTO
		var name pgtype.Text
		if err := cRows.Scan(&c.ID, &c.ThreadID, &c.AuthorID, &name, &c.Body, &c.CreatedAt, &c.UpdatedAt); err != nil {
			return nil, err
		}
		if name.Valid {
			c.AuthorName = name.String
		}
		if idx, ok := byID[c.ThreadID]; ok {
			threads[idx].Comments = append(threads[idx].Comments, c)
		}
	}
	return threads, cRows.Err()
}

func (q *Queries) GetCommentWithDoc(ctx context.Context, commentID uuid.UUID) (CommentDTO, uuid.UUID, error) {
	var c CommentDTO
	var docID uuid.UUID
	err := q.db.QueryRow(ctx,
		`SELECT c.id, c.thread_id, c.author_id, c.body, c.created_at, c.updated_at, t.doc_id
		 FROM comments c
		 JOIN comment_threads t ON t.id = c.thread_id
		 WHERE c.id = $1`,
		commentID,
	).Scan(&c.ID, &c.ThreadID, &c.AuthorID, &c.Body, &c.CreatedAt, &c.UpdatedAt, &docID)
	return c, docID, err
}

func (q *Queries) UpdateCommentBody(ctx context.Context, commentID uuid.UUID, body string) (CommentDTO, error) {
	var c CommentDTO
	err := q.db.QueryRow(ctx,
		`UPDATE comments SET body = $2, updated_at = now() WHERE id = $1
		 RETURNING id, thread_id, author_id, body, created_at, updated_at`,
		commentID, body,
	).Scan(&c.ID, &c.ThreadID, &c.AuthorID, &c.Body, &c.CreatedAt, &c.UpdatedAt)
	return c, err
}

func (q *Queries) DeleteComment(ctx context.Context, commentID uuid.UUID) error {
	_, err := q.db.Exec(ctx, `DELETE FROM comments WHERE id = $1`, commentID)
	return err
}

func (q *Queries) SetThreadResolved(ctx context.Context, threadID, docID uuid.UUID, resolved bool, userID uuid.UUID) (CommentThreadDTO, error) {
	var t CommentThreadDTO
	var err error
	if resolved {
		err = q.db.QueryRow(ctx,
			`UPDATE comment_threads SET resolved_at = now(), resolved_by = $3, updated_at = now()
			 WHERE id = $1 AND doc_id = $2
			 RETURNING id, doc_id, anchor_id, created_by, resolved_at, resolved_by, created_at, updated_at`,
			threadID, docID, uuid.NullUUID{UUID: userID, Valid: true},
		).Scan(&t.ID, &t.DocID, &t.AnchorID, &t.CreatedBy, &t.ResolvedAt, &t.ResolvedBy, &t.CreatedAt, &t.UpdatedAt)
	} else {
		err = q.db.QueryRow(ctx,
			`UPDATE comment_threads SET resolved_at = NULL, resolved_by = NULL, updated_at = now()
			 WHERE id = $1 AND doc_id = $2
			 RETURNING id, doc_id, anchor_id, created_by, resolved_at, resolved_by, created_at, updated_at`,
			threadID, docID,
		).Scan(&t.ID, &t.DocID, &t.AnchorID, &t.CreatedBy, &t.ResolvedAt, &t.ResolvedBy, &t.CreatedAt, &t.UpdatedAt)
	}
	t.Comments = []CommentDTO{}
	return t, err
}

func (q *Queries) ListThreadParticipants(ctx context.Context, threadID uuid.UUID) ([]uuid.UUID, error) {
	rows, err := q.db.Query(ctx,
		`SELECT DISTINCT author_id FROM comments WHERE thread_id = $1 AND author_id IS NOT NULL`,
		threadID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := []uuid.UUID{}
	for rows.Next() {
		var id uuid.UUID
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

type NotificationDTO struct {
	ID          uuid.UUID       `json:"id"`
	UserID      uuid.UUID       `json:"user_id"`
	Type        string          `json:"type"`
	WorkspaceID uuid.NullUUID   `json:"workspace_id"`
	DocID       uuid.NullUUID   `json:"doc_id"`
	ActorID     uuid.NullUUID   `json:"actor_id"`
	ActorName   string          `json:"actor_name"`
	Payload     json.RawMessage `json:"payload"`
	ReadAt      *time.Time      `json:"read_at"`
	CreatedAt   time.Time       `json:"created_at"`
}

func (q *Queries) CreateNotification(
	ctx context.Context,
	userID uuid.UUID,
	typ string,
	workspaceID, docID, actorID uuid.NullUUID,
	payload map[string]any,
) (NotificationDTO, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		raw = []byte("{}")
	}
	var n NotificationDTO
	err = q.db.QueryRow(ctx,
		`INSERT INTO notifications (user_id, type, workspace_id, doc_id, actor_id, payload)
		 VALUES ($1, $2, $3, $4, $5, $6)
		 RETURNING id, user_id, type, workspace_id, doc_id, actor_id, payload, read_at, created_at`,
		userID, typ, workspaceID, docID, actorID, raw,
	).Scan(&n.ID, &n.UserID, &n.Type, &n.WorkspaceID, &n.DocID, &n.ActorID, &n.Payload, &n.ReadAt, &n.CreatedAt)
	return n, err
}

func (q *Queries) ListNotifications(ctx context.Context, userID uuid.UUID) ([]NotificationDTO, int64, error) {
	var unread int64
	if err := q.db.QueryRow(ctx, `SELECT count(*)::bigint FROM notifications WHERE user_id = $1 AND read_at IS NULL`, userID).Scan(&unread); err != nil {
		return nil, 0, err
	}
	rows, err := q.db.Query(ctx,
		`SELECT n.id, n.user_id, n.type, n.workspace_id, n.doc_id, n.actor_id, u.name, n.payload, n.read_at, n.created_at
		 FROM notifications n
		 LEFT JOIN users u ON u.id = n.actor_id
		 WHERE n.user_id = $1
		 ORDER BY n.created_at DESC
		 LIMIT 50`,
		userID,
	)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	items := []NotificationDTO{}
	for rows.Next() {
		var n NotificationDTO
		var name pgtype.Text
		if err := rows.Scan(&n.ID, &n.UserID, &n.Type, &n.WorkspaceID, &n.DocID, &n.ActorID, &name, &n.Payload, &n.ReadAt, &n.CreatedAt); err != nil {
			return nil, 0, err
		}
		if name.Valid {
			n.ActorName = name.String
		}
		items = append(items, n)
	}
	return items, unread, rows.Err()
}

func (q *Queries) MarkNotificationRead(ctx context.Context, id, userID uuid.UUID) error {
	_, err := q.db.Exec(ctx, `UPDATE notifications SET read_at = now() WHERE id = $1 AND user_id = $2 AND read_at IS NULL`, id, userID)
	return err
}

func (q *Queries) MarkAllNotificationsRead(ctx context.Context, userID uuid.UUID) error {
	_, err := q.db.Exec(ctx, `UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL`, userID)
	return err
}

type ActivityDTO struct {
	ID        uuid.UUID       `json:"id"`
	DocID     uuid.UUID       `json:"doc_id"`
	UserID    uuid.NullUUID   `json:"user_id"`
	UserName  string          `json:"user_name"`
	Action    string          `json:"action"`
	Metadata  json.RawMessage `json:"metadata"`
	CreatedAt time.Time       `json:"created_at"`
	UpdatedAt time.Time       `json:"updated_at"`
}

// RecordActivity appends an activity row, batching 'edited' events to one row per user per 5 minutes.
func (q *Queries) RecordActivity(ctx context.Context, docID, userID uuid.UUID, action string, metadata map[string]any) error {
	raw, err := json.Marshal(metadata)
	if err != nil {
		raw = []byte("{}")
	}
	if action == "edited" {
		tag, err := q.db.Exec(ctx,
			`UPDATE activity
			 SET updated_at = now(), metadata = $3
			 WHERE id = (
			   SELECT id FROM activity
			   WHERE doc_id = $1 AND user_id = $2 AND action = 'edited'
			     AND updated_at >= now() - interval '5 minutes'
			   ORDER BY updated_at DESC
			   LIMIT 1
			 )`,
			docID, userID, raw,
		)
		if err != nil {
			return err
		}
		if tag.RowsAffected() > 0 {
			return nil
		}
	}
	_, err = q.db.Exec(ctx,
		`INSERT INTO activity (doc_id, user_id, action, metadata)
		 VALUES ($1, $2, $3, $4)`,
		docID, uuid.NullUUID{UUID: userID, Valid: true}, action, raw,
	)
	return err
}

func (q *Queries) ListDocumentActivity(ctx context.Context, docID uuid.UUID) ([]ActivityDTO, error) {
	rows, err := q.db.Query(ctx,
		`SELECT a.id, a.doc_id, a.user_id, u.name, a.action, a.metadata, a.created_at, a.updated_at
		 FROM activity a
		 LEFT JOIN users u ON u.id = a.user_id
		 WHERE a.doc_id = $1
		 ORDER BY a.updated_at DESC
		 LIMIT 100`,
		docID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []ActivityDTO{}
	for rows.Next() {
		var a ActivityDTO
		var name pgtype.Text
		if err := rows.Scan(&a.ID, &a.DocID, &a.UserID, &name, &a.Action, &a.Metadata, &a.CreatedAt, &a.UpdatedAt); err != nil {
			return nil, err
		}
		if name.Valid {
			a.UserName = name.String
		}
		items = append(items, a)
	}
	return items, rows.Err()
}
