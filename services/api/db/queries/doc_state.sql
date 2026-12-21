-- name: GetLatestDocSnapshot :one
SELECT doc_id, data, last_update_id, updated_at
FROM doc_snapshots
WHERE doc_id = $1;

-- name: ListPendingDocUpdates :many
SELECT id, doc_id, data, created_at
FROM doc_updates
WHERE doc_id = $1 AND id > $2
ORDER BY id ASC;

-- name: AppendDocUpdate :one
INSERT INTO doc_updates (doc_id, data)
VALUES ($1, $2)
RETURNING id, doc_id, data, created_at;
