# Tandem REST API (v1)

Base URL: `/api/v1` (health endpoints are mounted at root).

## Conventions

### Authentication & Cookies

- `tandem_access` — `HttpOnly`, `SameSite=Lax`, `Path=/`, 15 min TTL (HS256 JWT).
- `tandem_refresh` — `HttpOnly`, `SameSite=Lax`, `Path=/api/v1/auth`, 30 day TTL (opaque token, rotated on every refresh; SHA-256 hash stored in DB).
- `tandem_csrf` — readable by JS (`HttpOnly=false`), `SameSite=Lax`, `Path=/`.
- Cookie-authenticated mutating requests (`POST`, `PUT`, `PATCH`, `DELETE`) must send header `X-CSRF-Token` matching the `tandem_csrf` cookie (double-submit pattern).
- Unauthenticated `POST /api/v1/auth/signup` and `POST /api/v1/auth/login` are exempt when no auth cookies are attached.
- Optional share-link access on `GET /api/v1/documents/{docID}` accepts header `X-Share-Token` or query parameter `share_token`.

### Error Format

All errors return a consistent JSON envelope:

```json
{
  "error": {
    "code": "validation_error",
    "message": "Invalid signup request",
    "details": {
      "email": "must be a valid email address"
    },
    "request_id": "..."
  }
}
```

### RBAC Roles

| Role        | Workspace | Documents                                                                     |
| ----------- | --------- | ----------------------------------------------------------------------------- |
| `owner`     | Full CRUD | Full CRUD, trash/restore/delete, favorites, comment, manage shares            |
| `editor`    | Read      | Create, read, update, trash/restore/delete, favorites, comment, manage shares |
| `commenter` | Read      | Read, comment, favorites                                                      |
| `viewer`    | Read      | Read, favorites                                                               |

Share links only grant `doc:read` (`viewer`/`commenter`/`editor`), `doc:comment` (`commenter`/`editor`), or `doc:update` (`editor`) on non-trashed documents. They never grant workspace, trash, restore, delete, favorite, or share-link management permissions.

---

## Health

| Method | Path       | Auth | Description                          |
| ------ | ---------- | ---- | ------------------------------------ |
| `GET`  | `/healthz` | None | Liveness probe (`{"status":"ok"}`)   |
| `GET`  | `/readyz`  | None | Readiness probe (pings PG and Redis) |

## Auth

| Method | Path                   | Auth   | Description                                                                                               |
| ------ | ---------------------- | ------ | --------------------------------------------------------------------------------------------------------- |
| `GET`  | `/api/v1/auth/csrf`    | None   | Issues/returns `tandem_csrf` token cookie and `{ "csrf_token": "..." }`                                   |
| `POST` | `/api/v1/auth/signup`  | None   | Body: `{ email, password (8-128), name }`. Creates user (argon2id), sets auth + CSRF cookies (`201`)      |
| `POST` | `/api/v1/auth/login`   | None   | Body: `{ email, password }`. Redis rate-limited (`429` + `Retry-After`). Sets auth + CSRF cookies (`200`) |
| `POST` | `/api/v1/auth/refresh` | Cookie | Rotates refresh token. Reuse of a revoked/rotated token revokes the entire token family (`401`)           |
| `POST` | `/api/v1/auth/logout`  | Cookie | Revokes current refresh token and clears auth cookies (`200`)                                             |
| `GET`  | `/api/v1/me`           | User   | Returns current user profile (`{ "user": ... }`)                                                          |
| `POST` | `/api/v1/ws-ticket`    | User   | Optional body `{ doc_id }`. If `doc_id` given, verifies `doc:read`. Returns 30s single-use Redis ticket   |

## Workspaces

| Method   | Path                                                  | Role Required | Description                                                            |
| -------- | ----------------------------------------------------- | ------------- | ---------------------------------------------------------------------- |
| `GET`    | `/api/v1/workspaces`                                  | User          | List workspaces the current user belongs to (with `role`)              |
| `POST`   | `/api/v1/workspaces`                                  | User          | Body: `{ name }`. Creates workspace with caller as `owner` (`201`)     |
| `GET`    | `/api/v1/workspaces/{workspaceID}`                    | Member        | Get workspace details and caller's role                                |
| `PATCH`  | `/api/v1/workspaces/{workspaceID}`                    | `owner`       | Body: `{ name }`. Rename workspace                                     |
| `DELETE` | `/api/v1/workspaces/{workspaceID}`                    | `owner`       | Delete workspace and cascade all related records                       |
| `GET`    | `/api/v1/workspaces/{workspaceID}/members`            | Member        | List workspace members with profile info and roles                     |
| `PATCH`  | `/api/v1/workspaces/{workspaceID}/members/{memberID}` | `owner`       | Body: `{ role }`. Update member role (cannot demote last owner: `409`) |
| `DELETE` | `/api/v1/workspaces/{workspaceID}/members/{memberID}` | `owner`       | Remove member (cannot remove last owner: `409`)                        |
| `POST`   | `/api/v1/workspaces/{workspaceID}/leave`              | Member        | Leave workspace (sole owner cannot leave without transfer: `409`)      |

## Invites

| Method   | Path                                                  | Role Required | Description                                                                                                                       |
| -------- | ----------------------------------------------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `GET`    | `/api/v1/workspaces/{workspaceID}/invites`            | `owner`       | List invites for workspace                                                                                                        |
| `POST`   | `/api/v1/workspaces/{workspaceID}/invites`            | `owner`       | Body: `{ email, role (editor/commenter/viewer) }`. 7-day expiry. Logged in dev. Returns one-time `token` and `invite_url` (`201`) |
| `DELETE` | `/api/v1/workspaces/{workspaceID}/invites/{inviteID}` | `owner`       | Revoke pending invite                                                                                                             |
| `POST`   | `/api/v1/invites/{token}/accept`                      | User          | Accept invite matching authenticated user's email (`403` mismatch, `409` used/member, `410` expired/revoked)                      |

## Documents

| Method   | Path                                               | Role Required                              | Description                                                                                   |
| -------- | -------------------------------------------------- | ------------------------------------------ | --------------------------------------------------------------------------------------------- |
| `GET`    | `/api/v1/workspaces/{workspaceID}/documents`       | Member                                     | List active documents as nested tree (`children: []`) with `is_favorite` flag for caller      |
| `GET`    | `/api/v1/workspaces/{workspaceID}/documents/trash` | Member                                     | List trashed documents                                                                        |
| `POST`   | `/api/v1/workspaces/{workspaceID}/documents`       | `owner` / `editor`                         | Body: `{ type (doc/board), title, icon?, parent_id? }`. Creates document (`201`)              |
| `GET`    | `/api/v1/documents/{docID}`                        | Member or share token                      | Fetch single document, caller role, `via_share`, and `is_favorite`                            |
| `PATCH`  | `/api/v1/documents/{docID}`                        | `owner` / `editor` (or editor share token) | Body: `{ title?, icon?, parent_id?, move_to_root? }`. Validates hierarchy and prevents cycles |
| `POST`   | `/api/v1/documents/{docID}/trash`                  | `owner` / `editor`                         | Soft-delete document and its active descendants                                               |
| `POST`   | `/api/v1/documents/{docID}/restore`                | `owner` / `editor`                         | Restore document (and descendants trashed with it). Detaches from a still-trashed parent      |
| `DELETE` | `/api/v1/documents/{docID}`                        | `owner` / `editor`                         | Permanently delete a trashed document (`409` if not trashed)                                  |

## Favorites

| Method   | Path                                         | Role Required | Description                                 |
| -------- | -------------------------------------------- | ------------- | ------------------------------------------- |
| `GET`    | `/api/v1/workspaces/{workspaceID}/favorites` | Member        | List caller's favorited active documents    |
| `PUT`    | `/api/v1/documents/{docID}/favorite`         | Member        | Add document to favorites (idempotent)      |
| `DELETE` | `/api/v1/documents/{docID}/favorite`         | Member        | Remove document from favorites (idempotent) |

## Share Links

| Method   | Path                                             | Role Required      | Description                                                                                               |
| -------- | ------------------------------------------------ | ------------------ | --------------------------------------------------------------------------------------------------------- |
| `GET`    | `/api/v1/documents/{docID}/share-links`          | `owner` / `editor` | List share links for document (raw tokens are never returned after creation)                              |
| `POST`   | `/api/v1/documents/{docID}/share-links`          | `owner` / `editor` | Body: `{ role (viewer/commenter/editor), expires_at? }`. Returns one-time `token` and `share_url` (`201`) |
| `DELETE` | `/api/v1/documents/{docID}/share-links/{linkID}` | `owner` / `editor` | Revoke share link                                                                                         |
| `GET`    | `/api/v1/share-links/{token}`                    | None               | Resolve share link (`{ document, role, expires_at }`; `404` missing/trashed, `410` expired/revoked)       |
