-- name: CreateShareLink :one
INSERT INTO share_links (doc_id, token_hash, role, created_by, expires_at)
VALUES ($1, $2, $3, $4, $5)
RETURNING id, doc_id, token_hash, role, created_by, expires_at, revoked_at, created_at;

-- name: GetShareLinkByTokenHash :one
SELECT id, doc_id, token_hash, role, created_by, expires_at, revoked_at, created_at
FROM share_links
WHERE token_hash = $1;

-- name: ListShareLinksByDoc :many
SELECT id, doc_id, role, created_by, expires_at, revoked_at, created_at
FROM share_links
WHERE doc_id = $1
ORDER BY created_at DESC;

-- name: RevokeShareLink :execrows
UPDATE share_links
SET revoked_at = now()
WHERE id = $1 AND doc_id = $2 AND revoked_at IS NULL;
