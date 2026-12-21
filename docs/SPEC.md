# Tandem — Specification

## Stack

- **Frontend**: Next.js (App Router, TypeScript), Tailwind, shadcn/ui, lucide-react, sonner, TanStack Query, BlockNote (doc editor), dnd-kit (kanban), yjs, y-websocket (client provider only), y-indexeddb.
- **API + realtime**: ONE Go service (Go 1.22+): chi, pgx + sqlc, golang-migrate, coder/websocket (or gorilla/websocket), go-redis, slog JSON logs, prometheus client.
- **Compactor worker**: small Node/TypeScript service using yjs (`Y.mergeUpdates`).
- **Data**: PostgreSQL 16, Redis 7.
- **Infra**: Docker Compose (postgres, redis, api x3 replicas, compactor, web, nginx load balancer, prometheus, grafana). GitHub Actions.

## Repo Layout

- `apps/web`
- `services/api`
- `services/compactor`
- `bench/`
- `e2e/`
- `infra/` (nginx, prometheus, grafana)
- `docs/`

## Features (All Required)

1. **Auth**: email+password signup/login (argon2id), JWT access token (15 min) + rotating refresh token in httpOnly cookies, logout, `/me`. WebSocket auth uses a short-lived single-use ticket (`POST /ws-ticket` -> 30s token).
2. **Workspaces**: create, rename, members with roles `owner`/`editor`/`commenter`/`viewer`, invite by email link (token + expiry; log the link to console in dev), change role, remove member, leave workspace.
3. **Documents**: two types `"doc"` and `"board"`. Create, rename, emoji icon, nested pages (`parent_id`), move to trash, restore, delete permanently, favorites. Share links with a role (`viewer`/`commenter`/`editor`), revocable.
4. **Realtime collaboration via Yjs**: The Go server speaks the y-websocket protocol as an **OPAQUE RELAY** (see Realtime Design). Live cursors with names/colors, presence avatars, connection status badge (connected / offline / syncing), offline editing saved in IndexedDB and merged on reconnect.
5. **Kanban in Yjs**: columns and cards stored in `Y.Map`s keyed by id. Card = `{columnId, position (fractional index string), title, description, labels, assigneeId, dueDate, createdAt}`. **NEVER** use `Y.Array` move for ordering (concurrent moves duplicate items). dnd-kit drag and drop, card detail drawer, add/rename/delete/reorder columns, filter by label/assignee.
6. **Per-user undo/redo**: Yjs `UndoManager` (only undoes your own changes).
7. **Version history**: automatic version every 30 min of activity + manual "Save version" with a name. Preview an old version read-only; restore it (client replaces current content inside one transaction so collaborators receive normal updates).
8. **Comments**: threads anchored to a block id (docs) or card id (boards), replies, resolve/reopen, @mentions.
9. **Notifications**: mentions, invites, comment replies. Stored in Postgres, pushed live over Server-Sent Events, unread count, mark read / mark all read.
10. **Activity feed per document**: edited, version saved, commented, shared. Editing activity batched: one entry per user per 5 minutes.
11. **Search**: Ctrl/Cmd+K command palette; Postgres full-text search over titles and extracted plain text (text extracted by the compactor).
12. **Export**: doc -> Markdown, board -> CSV.
13. **Horizontal scaling**: 3 api replicas behind nginx, NO sticky sessions. Redis pub/sub channel per document fans out updates and awareness across instances. Each published message carries the instance id so an instance ignores its own messages.
14. **Snapshots**: every update is appended to `doc_updates`. The compactor merges pending updates into `doc_snapshots` when a doc has >300 pending updates or every 2 minutes, extracts plain text into `documents.search_text`, and deletes merged rows in the same transaction.
15. **Security**: RBAC enforced server-side on every REST route AND on the socket (viewers/commenters cannot send doc updates: drop + log + metric). Per-connection token-bucket rate limit on WS messages, max message size 1 MB, CORS allowlist, CSRF protection for cookie auth, request validation, login rate limiting.
16. **Observability**: Prometheus metrics (active connections, active rooms, messages in/out, broadcast latency histogram, Redis publish latency, DB latency, compaction duration, dropped unauthorized updates), provisioned Grafana dashboard, structured JSON logs with request ids, `/healthz` and `/readyz`.
17. **Resilience**: ping every 20s and drop the connection after 2 missed pongs; graceful shutdown drains connections with close code `1012` so clients reconnect to another instance; client reconnect with exponential backoff + jitter.

## Realtime Design (Follow Exactly)

- Endpoint: `GET /ws/docs/{docId}?ticket=...`
- Framing = y-websocket protocol: first varuint is message type (`0` = sync, `1` = awareness). Sync subtypes: `0` = step1, `1` = step2, `2` = update.
- The Go server **NEVER** decodes Yjs document content. It only stores and forwards update bytes.
- On connect:
  - (a) send sync step2 with the latest snapshot (or an empty Yjs update if none), then each pending `doc_updates` row as a sync "update" message;
  - (b) send sync step1 with an **EMPTY** state vector so the client replies with step2 containing its full state. This is how offline edits reach the server.
- Treat any received step2 or update payload as an update: check role -> append to `doc_updates` -> broadcast to the local room -> publish to Redis.
- If the client sends step1, reply exactly like (a).
- Awareness: parse only enough of the awareness encoding to know which Yjs client ids belong to each connection. Relay awareness to the room and Redis. On disconnect, broadcast a removal (null state) for that connection's client ids. Never persist awareness.

## Data Model (Postgres)

- `users`
- `refresh_tokens`
- `workspaces`
- `workspace_members`
- `invites`
- `documents` (`id`, `workspace_id`, `parent_id`, `type`, `title`, `icon`, `created_by`, `trashed_at`, `search_text` tsvector, timestamps)
- `favorites`
- `share_links`
- `doc_updates` (`id` bigserial, `doc_id`, `data` bytea, `created_at`)
- `doc_snapshots` (`doc_id` pk, `data` bytea, `last_update_id`, `updated_at`)
- `doc_versions` (`id`, `doc_id`, `name`, `data` bytea, `created_by`, `created_at`)
- `comment_threads`
- `comments`
- `notifications`
- `activity`

## UI References (Do Not Invent Your Own Design System)

- Base everything on shadcn/ui components and its official blocks (sidebar, login, settings).
- App shell and sidebar: Linear / Notion look and feel.
- Doc page: BlockNote's default Notion-like editor using its shadcn integration.
- Board page: Linear / Trello-style columns using dnd-kit.
- Light + dark mode, responsive down to tablet, empty states and loading skeletons everywhere.

## Engineering Rules

- No mock data, no fake endpoints, no TODOs in finished phases.
- Each phase ends with tests passing, `make up` working, and `docs/PROGRESS.md` updated (what was built, how to run/test it, known issues).
- Secrets only in `.env`; commit `.env.example`.
