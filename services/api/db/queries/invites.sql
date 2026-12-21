-- name: CreateInvite :one
INSERT INTO invites (workspace_id, email, role, token_hash, invited_by, expires_at)
VALUES ($1, $2, $3, $4, $5, $6)
RETURNING id, workspace_id, email, role, token_hash, invited_by, expires_at, accepted_at, accepted_by, revoked_at, created_at;

-- name: GetInviteByID :one
SELECT id, workspace_id, email, role, token_hash, invited_by, expires_at, accepted_at, accepted_by, revoked_at, created_at
FROM invites
WHERE id = $1 AND workspace_id = $2;

-- name: GetInviteByTokenHashForUpdate :one
SELECT id, workspace_id, email, role, token_hash, invited_by, expires_at, accepted_at, accepted_by, revoked_at, created_at
FROM invites
WHERE token_hash = $1
FOR UPDATE;

-- name: ListWorkspaceInvites :many
SELECT id, workspace_id, email, role, invited_by, expires_at, accepted_at, accepted_by, revoked_at, created_at
FROM invites
WHERE workspace_id = $1
ORDER BY created_at DESC;

-- name: AcceptInvite :one
UPDATE invites
SET accepted_at = now(), accepted_by = $2
WHERE id = $1
RETURNING id, workspace_id, email, role, invited_by, expires_at, accepted_at, accepted_by, revoked_at, created_at;

-- name: RevokeInvite :execrows
UPDATE invites
SET revoked_at = now()
WHERE id = $1 AND workspace_id = $2 AND revoked_at IS NULL AND accepted_at IS NULL;
