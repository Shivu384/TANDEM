-- name: CreateWorkspace :one
INSERT INTO workspaces (name, created_by)
VALUES ($1, $2)
RETURNING id, name, created_by, created_at, updated_at;

-- name: GetWorkspaceByID :one
SELECT id, name, created_by, created_at, updated_at
FROM workspaces
WHERE id = $1;

-- name: UpdateWorkspaceName :one
UPDATE workspaces
SET name = $2, updated_at = now()
WHERE id = $1
RETURNING id, name, created_by, created_at, updated_at;

-- name: DeleteWorkspace :exec
DELETE FROM workspaces
WHERE id = $1;

-- name: ListWorkspacesForUser :many
SELECT w.id, w.name, w.created_by, w.created_at, w.updated_at, wm.role, wm.joined_at
FROM workspaces w
JOIN workspace_members wm ON wm.workspace_id = w.id
WHERE wm.user_id = $1
ORDER BY w.created_at ASC;

-- name: AddWorkspaceMember :one
INSERT INTO workspace_members (workspace_id, user_id, role)
VALUES ($1, $2, $3)
RETURNING workspace_id, user_id, role, joined_at;

-- name: GetWorkspaceMember :one
SELECT workspace_id, user_id, role, joined_at
FROM workspace_members
WHERE workspace_id = $1 AND user_id = $2;

-- name: ListWorkspaceMembers :many
SELECT wm.workspace_id, wm.user_id, wm.role, wm.joined_at, u.email, u.name, u.avatar_url
FROM workspace_members wm
JOIN users u ON u.id = wm.user_id
WHERE wm.workspace_id = $1
ORDER BY
  CASE wm.role
    WHEN 'owner' THEN 1
    WHEN 'editor' THEN 2
    WHEN 'commenter' THEN 3
    ELSE 4
  END,
  wm.joined_at ASC;

-- name: ListWorkspaceMembersForUpdate :many
SELECT workspace_id, user_id, role, joined_at
FROM workspace_members
WHERE workspace_id = $1
FOR UPDATE;

-- name: UpdateWorkspaceMemberRole :one
UPDATE workspace_members
SET role = $3
WHERE workspace_id = $1 AND user_id = $2
RETURNING workspace_id, user_id, role, joined_at;

-- name: RemoveWorkspaceMember :exec
DELETE FROM workspace_members
WHERE workspace_id = $1 AND user_id = $2;

-- name: CountWorkspaceOwners :one
SELECT count(*)::bigint
FROM workspace_members
WHERE workspace_id = $1 AND role = 'owner';
