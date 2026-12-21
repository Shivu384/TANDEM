-- name: CreateDocument :one
INSERT INTO documents (workspace_id, parent_id, type, title, icon, created_by, search_text)
VALUES ($1, $2, $3, $4, $5, $6, to_tsvector('english', $4::text))
RETURNING id, workspace_id, parent_id, type, title, icon, created_by, trashed_at, created_at, updated_at;

-- name: GetDocumentByID :one
SELECT id, workspace_id, parent_id, type, title, icon, created_by, trashed_at, created_at, updated_at
FROM documents
WHERE id = $1;

-- name: ListActiveDocumentsWithFavorites :many
SELECT
    d.id,
    d.workspace_id,
    d.parent_id,
    d.type,
    d.title,
    d.icon,
    d.created_by,
    d.trashed_at,
    d.created_at,
    d.updated_at,
    (f.user_id IS NOT NULL)::boolean AS is_favorite
FROM documents d
LEFT JOIN favorites f ON f.doc_id = d.id AND f.user_id = $2
WHERE d.workspace_id = $1 AND d.trashed_at IS NULL
ORDER BY d.created_at ASC, d.title ASC;

-- name: ListTrashedDocuments :many
SELECT id, workspace_id, parent_id, type, title, icon, created_by, trashed_at, created_at, updated_at
FROM documents
WHERE workspace_id = $1 AND trashed_at IS NOT NULL
ORDER BY trashed_at DESC;

-- name: UpdateDocument :one
UPDATE documents
SET
    title = $2,
    icon = $3,
    parent_id = $4,
    search_text = CASE WHEN title <> $2 THEN to_tsvector('english', $2) ELSE search_text END,
    updated_at = now()
WHERE id = $1
RETURNING id, workspace_id, parent_id, type, title, icon, created_by, trashed_at, created_at, updated_at;

-- name: TrashDocumentSubtree :exec
WITH RECURSIVE subtree AS (
    SELECT d0.id FROM documents d0 WHERE d0.id = $1
    UNION ALL
    SELECT d.id FROM documents d
    JOIN subtree s ON d.parent_id = s.id
)
UPDATE documents
SET trashed_at = $2, updated_at = now()
WHERE documents.id IN (SELECT s.id FROM subtree s) AND documents.trashed_at IS NULL;

-- name: RestoreDocumentSubtree :exec
WITH RECURSIVE subtree AS (
    SELECT d0.id FROM documents d0 WHERE d0.id = $1
    UNION ALL
    SELECT d.id FROM documents d
    JOIN subtree s ON d.parent_id = s.id
)
UPDATE documents
SET trashed_at = NULL, updated_at = now()
WHERE documents.id IN (SELECT s.id FROM subtree s) AND documents.trashed_at >= $2;

-- name: ClearDocumentParent :exec
UPDATE documents
SET parent_id = NULL, updated_at = now()
WHERE id = $1;

-- name: DeleteDocumentPermanently :exec
DELETE FROM documents
WHERE id = $1;

-- name: ListDocumentParentLinks :many
SELECT id, parent_id
FROM documents
WHERE workspace_id = $1;
