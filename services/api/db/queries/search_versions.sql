-- name: SearchWorkspaceDocuments :many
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
LIMIT $3;

-- name: CreateDocVersion :one
INSERT INTO doc_versions (doc_id, name, data, created_by)
VALUES ($1, $2, $3, $4)
RETURNING id, doc_id, name, created_by, created_at;

-- name: ListDocVersions :many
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
LIMIT 100;

-- name: GetDocVersionByID :one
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
WHERE v.id = $1 AND v.doc_id = $2;
