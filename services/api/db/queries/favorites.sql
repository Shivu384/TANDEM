-- name: AddFavorite :exec
INSERT INTO favorites (user_id, doc_id)
VALUES ($1, $2)
ON CONFLICT (user_id, doc_id) DO NOTHING;

-- name: RemoveFavorite :exec
DELETE FROM favorites
WHERE user_id = $1 AND doc_id = $2;

-- name: IsFavorite :one
SELECT EXISTS(SELECT 1 FROM favorites WHERE user_id = $1 AND doc_id = $2)::boolean;

-- name: ListFavoriteDocuments :many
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
    f.created_at AS favorited_at
FROM favorites f
JOIN documents d ON d.id = f.doc_id
WHERE f.user_id = $1 AND d.workspace_id = $2 AND d.trashed_at IS NULL
ORDER BY f.created_at DESC;
