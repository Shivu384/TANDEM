package db

import (
	"context"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
)

type SearchWorkspaceDocumentsParams struct {
	WorkspaceID uuid.UUID `json:"workspace_id"`
	Query       string    `json:"query"`
	Limit       int32     `json:"limit"`
}

type SearchResultRow struct {
	ID          uuid.UUID `json:"id"`
	WorkspaceID uuid.UUID `json:"workspace_id"`
	Type        string    `json:"type"`
	Title       string    `json:"title"`
	Icon        string    `json:"icon"`
	UpdatedAt   time.Time `json:"updated_at"`
	Rank        float32   `json:"rank"`
	Snippet     string    `json:"snippet"`
}

const searchWorkspaceDocumentsSQL = `
SELECT
    d.id,
    d.workspace_id,
    d.type,
    d.title,
    d.icon,
    d.updated_at,
    ts_rank(d.search_text, websearch_to_tsquery('english', $2::text))::float4 AS rank,
    ts_headline(
        'english',
        CASE WHEN d.search_plain_text <> '' THEN d.search_plain_text ELSE d.title END,
        websearch_to_tsquery('english', $2::text),
        'StartSel=<mark>, StopSel=</mark>, MaxWords=24, MinWords=6, MaxFragments=1'
    )::text AS snippet
FROM documents d
WHERE d.workspace_id = $1
  AND d.trashed_at IS NULL
  AND (
      d.search_text @@ websearch_to_tsquery('english', $2::text)
      OR d.title ILIKE '%' || $2::text || '%'
  )
ORDER BY rank DESC, d.updated_at DESC
LIMIT $3
`

func (q *Queries) SearchWorkspaceDocuments(ctx context.Context, arg SearchWorkspaceDocumentsParams) ([]SearchResultRow, error) {
	rows, err := q.db.Query(ctx, searchWorkspaceDocumentsSQL, arg.WorkspaceID, arg.Query, arg.Limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []SearchResultRow{}
	for rows.Next() {
		var i SearchResultRow
		if err := rows.Scan(&i.ID, &i.WorkspaceID, &i.Type, &i.Title, &i.Icon, &i.UpdatedAt, &i.Rank, &i.Snippet); err != nil {
			return nil, err
		}
		items = append(items, i)
	}
	return items, rows.Err()
}

type CreateDocVersionParams struct {
	DocID     uuid.UUID     `json:"doc_id"`
	Name      string        `json:"name"`
	Data      []byte        `json:"data"`
	CreatedBy uuid.NullUUID `json:"created_by"`
}

type DocVersionMeta struct {
	ID            uuid.UUID     `json:"id"`
	DocID         uuid.UUID     `json:"doc_id"`
	Name          string        `json:"name"`
	CreatedBy     uuid.NullUUID `json:"created_by"`
	CreatedByName string        `json:"created_by_name"`
	CreatedAt     time.Time     `json:"created_at"`
}

const createDocVersionSQL = `
INSERT INTO doc_versions (doc_id, name, data, created_by)
VALUES ($1, $2, $3, $4)
RETURNING id, doc_id, name, created_by, created_at
`

func (q *Queries) CreateDocVersion(ctx context.Context, arg CreateDocVersionParams) (DocVersionMeta, error) {
	var i DocVersionMeta
	err := q.db.QueryRow(ctx, createDocVersionSQL, arg.DocID, arg.Name, arg.Data, arg.CreatedBy).Scan(
		&i.ID, &i.DocID, &i.Name, &i.CreatedBy, &i.CreatedAt,
	)
	return i, err
}

const listDocVersionsSQL = `
SELECT
    v.id,
    v.doc_id,
    v.name,
    v.created_by,
    v.created_at,
    u.name AS created_by_name
FROM doc_versions v
LEFT JOIN users u ON u.id = v.created_by
WHERE v.doc_id = $1
ORDER BY v.created_at DESC
LIMIT 100
`

func (q *Queries) ListDocVersions(ctx context.Context, docID uuid.UUID) ([]DocVersionMeta, error) {
	rows, err := q.db.Query(ctx, listDocVersionsSQL, docID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []DocVersionMeta{}
	for rows.Next() {
		var i DocVersionMeta
		var createdByName pgtype.Text
		if err := rows.Scan(&i.ID, &i.DocID, &i.Name, &i.CreatedBy, &i.CreatedAt, &createdByName); err != nil {
			return nil, err
		}
		if createdByName.Valid {
			i.CreatedByName = createdByName.String
		}
		items = append(items, i)
	}
	return items, rows.Err()
}

type DocVersionDetail struct {
	DocVersionMeta
	Data []byte `json:"-"`
}

const getDocVersionByIDSQL = `
SELECT
    v.id,
    v.doc_id,
    v.name,
    v.data,
    v.created_by,
    v.created_at,
    u.name AS created_by_name
FROM doc_versions v
LEFT JOIN users u ON u.id = v.created_by
WHERE v.id = $1 AND v.doc_id = $2
`

func (q *Queries) GetDocVersionByID(ctx context.Context, versionID, docID uuid.UUID) (DocVersionDetail, error) {
	var i DocVersionDetail
	var createdByName pgtype.Text
	err := q.db.QueryRow(ctx, getDocVersionByIDSQL, versionID, docID).Scan(
		&i.ID, &i.DocID, &i.Name, &i.Data, &i.CreatedBy, &i.CreatedAt, &createdByName,
	)
	if createdByName.Valid {
		i.CreatedByName = createdByName.String
	}
	return i, err
}
