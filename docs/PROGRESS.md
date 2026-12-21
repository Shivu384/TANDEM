# Tandem — Progress

## Phase Checklist

- [x] **Phase 0**: Repo setup, spec, service scaffolds, Docker Compose, Makefile, linters, CI
- [x] **Phase 1**: Database schema, migrations, sqlc, and Go API foundation
- [x] **Phase 2**: Next.js app shell, auth cookies, CSRF, onboarding, sidebar tree, settings, trash
- [x] **Phase 3**: Go realtime WebSocket relay (`y-websocket` opaque framing, room manager, heartbeat, 1012)
- [x] **Phase 4**: Collaborative BlockNote doc editor, presence, cursors, offline IndexedDB, undo/redo
- [x] **Phase 5**: Collaborative kanban board (`Y.Map` + `fractional-indexing` + `dnd-kit`, drawer, filters)
- [x] **Phase 6**: Horizontal scaling (Redis pub/sub, 3 API replicas behind nginx, draining)
- [x] **Phase 7**: Compactor worker (advisory locks, snapshots, `search_text`), FTS API, Cmd+K palette, versions
- [x] **Phase 8**: Comments (`@mentions`, live SSE), notifications SSE, batched activity, sharing, exports
- [x] **Phase 9**: Prometheus/Grafana observability, structured logging, security headers, FD limits, doc-deleted UX
- [x] **Phase 10**: Playwright e2e suite & benchmark harness (honest pending results doc)
- [x] **Phase 11**: CI/CD workflows (GHCR + VPS/Caddy), seed script, deployment guide, portfolio README

---

## Phase 0 Details

### What Was Built

- Initialized monorepo structure: `apps/web`, `services/api`, `services/compactor`, `bench/`, `e2e/`, `infra/` (`nginx`, `prometheus`, `grafana`), `docs/`.
- Added `docs/SPEC.md` (full specification) and `docs/PROGRESS.md` (Phase 0–11 checklist).
- Added repo root configs: `README.md`, `.gitignore`, `.editorconfig`, `.env.example`, `.prettierrc.json`, `.prettierignore`, `Makefile`.
- Scaffolded `apps/web`: Next.js 15 (App Router, TypeScript, Tailwind CSS v4), `shadcn/ui` initialized, minimal landing page, standalone production `Dockerfile`.
- Scaffolded `services/api`: Go 1.23 module with `chi/v5`, structured JSON `slog` logging with request IDs, `GET /healthz`, graceful shutdown, unit test (`TestHealthz`), `.golangci.yml`, multi-stage `Dockerfile`.
- Scaffolded `services/compactor`: Node 22 + TypeScript service with structured JSON startup/shutdown logging, ESLint flat config, multi-stage `Dockerfile`.
- Configured `infra/docker-compose.yml` (`name: tandem`) with `postgres`, `redis`, `api`, `compactor`, `web` and healthchecks.
- Added `.github/workflows/ci.yml` running Go tests + `golangci-lint`, web lint/typecheck/build, and compactor lint/typecheck/build.

### How to Run & Test

```bash
cp .env.example .env
make up
curl http://localhost:8080/healthz   # {"status":"ok"}
curl -I http://localhost:3000        # HTTP/1.1 200 OK
make test
make lint
make down
```

### Verification Results

- `make fmt` — passed.
- `make test` — `TestHealthz` passed; compactor typecheck + build passed; web typecheck passed.
- `make lint` — `golangci-lint` (v1.62.2), ESLint (`compactor` + `web`), and Prettier check passed.
- `make up` — all 5 containers started; `postgres`, `redis`, and `api` reached `healthy`; `GET http://localhost:8080/healthz` returned `200 OK` `{"status":"ok"}`; `GET http://localhost:3000` returned `200 OK`.

### Known Issues

- None. (`go` and `golangci-lint` are not installed on the local host, so the `Makefile` transparently falls back to running them in Docker containers when unavailable locally.)
- The `migrate` Makefile target is wired for `services/api/migrations/*.sql` and reports that no migrations exist yet (migrations begin in Phase 1).

---

## Phase 1 Details

### What Was Built

- **Migrations (`services/api/migrations/000001_init.{up,down}.sql`)**: All 15 tables from `docs/SPEC.md` (`users`, `refresh_tokens`, `workspaces`, `workspace_members`, `invites`, `documents`, `favorites`, `share_links`, `doc_updates`, `doc_snapshots`, `doc_versions`, `comment_threads`, `comments`, `notifications`, `activity`) with foreign keys, check constraints, indexes, and a GIN index (`idx_documents_search_text`) on `documents.search_text`. Embedded via `migrations/embed.go` for automatic `iofs` execution when `AUTO_MIGRATE=true` and in integration tests.
- **sqlc + pgx pool**: Configured `services/api/sqlc.yaml` with `pgx/v5` and typed SQL queries under `services/api/db/queries/` generating `services/api/internal/db/`. Added `OpenPool` and `RunMigrations` helpers in `internal/db/pool.go`.
- **Config, Errors & Middleware**: Env config loader (`internal/config`), standardized JSON error envelope + strict request decoding/validation (`internal/httpx`), structured JSON request logging with request IDs, JSON panic recovery, CORS origin allowlist, double-submit CSRF protection for cookie-auth mutations, and cookie auth extraction (`internal/middleware`).
- **Auth (`internal/auth`, `internal/server/auth_handlers.go`)**:
  - `argon2id` PHC password hashing/verification (64 MiB, t=3, p=2, constant-time compare).
  - HS256 JWT access tokens (15 min) + opaque rotating refresh tokens in httpOnly cookies with family-based reuse detection (revokes entire token family on reuse).
  - Redis-backed atomic login rate limiting (`429` + `Retry-After`) and 30s single-use `POST /api/v1/ws-ticket` (`GETDEL`).
- **Workspaces & Invites (`internal/server/workspace_handlers.go`)**: Workspace CRUD, member listing, role updates (blocks demoting/removing last owner), leave workspace (blocks sole owner without transfer), invites (7-day expiry, hashed tokens, dev link logging, revoke, email-verified accept).
- **Documents, Favorites & Share Links (`internal/server/document_handlers.go`)**: Create `doc`/`board`, rename, emoji icon, `parent_id` nesting with cycle detection, nested tree listing with `is_favorite`, subtree trash/restore (detaching from trashed parent on restore), permanent delete (requires trashed state), favorites CRUD, and revocable/expiring share links with public resolve endpoint.
- **Central RBAC (`internal/rbac/rbac.go`)**: Single `Authorize(ctx, store, principal, workspaceID, docID, action)` function used by every workspace and document route, including share-link resolution and role ranking.
- **Tests & Docs**: Unit tests for auth (`internal/auth/auth_test.go`), RBAC (`internal/rbac/rbac_test.go`), HTTP middleware (`internal/server/server_test.go`), full end-to-end integration tests against real Postgres + Redis (`internal/server/integration_test.go`), and complete endpoint documentation in `docs/API.md`.
- **CI**: Added Postgres 16 and Redis 7 service containers to `.github/workflows/ci.yml` so Go integration tests run in CI.

### How to Run & Test

```bash
make up
curl http://localhost:8080/healthz   # {"status":"ok"}
curl http://localhost:8080/readyz    # {"status":"ready"}

# Migrations (manual)
make migrate

# Full unit + integration tests against compose Postgres/Redis
docker exec tandem-postgres-1 psql -U tandem -d postgres -tc "SELECT 1 FROM pg_database WHERE datname='tandem_test'" | grep -q 1 || docker exec tandem-postgres-1 psql -U tandem -d postgres -c "CREATE DATABASE tandem_test;"
docker run --rm --network tandem_default \
  -u "$(id -u):$(id -g)" \
  -e GOCACHE=/tmp/go-cache -e GOMODCACHE=/tmp/go-mod \
  -e TEST_DATABASE_URL="postgres://tandem:tandem_dev_password@postgres:5432/tandem_test?sslmode=disable" \
  -e TEST_REDIS_URL="redis://redis:6379/1" \
  -v "$PWD/services/api:/src" -w /src \
  golang:1.23-alpine go test -v ./...

make lint
```

### Verification Results

- `sqlc generate` — passed cleanly.
- `migrate down -all` & `migrate up` — verified all 15 tables + `schema_migrations` and `idx_documents_search_text` GIN index.
- Unit & integration tests (`auth`, `rbac`, `server` + `TestIntegrationEndToEnd`) — all passed against real Postgres 16 and Redis 7.
- `make fmt` & `make lint` (`golangci-lint`, ESLint, Prettier) — passed with zero issues.
- `make up` — rebuilt `api` image, auto-migrated dev database, `GET /healthz` returned `{"status":"ok"}`, `GET /readyz` returned `{"status":"ready"}`.

### Known Issues

- None. (`go test -race` requires `CGO_ENABLED=1` and a C compiler, so local Docker runs on Alpine omit `-race`; GitHub Actions runs on `ubuntu-latest` with `-race` enabled.)

---

## Phase 4 (Collaborative Document Editor) Details

### What Was Built

- **WebSocket ticket client & deterministic colors**:
  - Added `WS_BASE_URL` and `api.ws.issueTicket(docId?)` in `apps/web/src/lib/api.ts`.
  - Added deterministic FNV-1a cursor/avatar color hashing in `apps/web/src/lib/collab-colors.ts`.
- **Collab provider & offline persistence (`apps/web/src/hooks/use-doc-collab.ts`)**:
  - Creates a per-document `Y.Doc`, `IndexeddbPersistence` (`tandem-doc-${docId}`) for offline edits, and `y-websocket` `WebsocketProvider` (`connect: false`).
  - Fetches a fresh single-use `/api/v1/ws-ticket` before every connect and reconnect, with exponential backoff + jitter (`500ms` base, `30s` cap) and browser `online`/`offline` listeners.
  - Guards against `y-websocket`'s internal reconnect loop so a consumed ticket is never reused.
  - Publishes awareness state (`{ user: { id, name, color }, typing: { active, at } }`) and sweeps stale typing indicators.
- **BlockNote collaborative editor (`apps/web/src/components/editor/collaborative-doc-editor.tsx`)**:
  - Dynamically loaded (`ssr: false`) using `@blocknote/shadcn` (`BlockNoteView`), `@blocknote/react` (`useCreateBlockNote`), and `@blocknote/core/yjs` (`withCollaboration`), keeping BlockNote's default slash menu, drag handles, markdown shortcuts, image/link blocks, and code blocks.
  - Live cursors with `showCursorLabels: "always"` and theme synced with `next-themes` (`light`/`dark`).
  - Read-only mode (`editable={false}`) with a clear role banner for `viewer` and `commenter`.
  - Per-user undo/redo via BlockNote's built-in Yjs `UndoManager` (`yUndo`), with keyboard shortcuts (`Ctrl/Cmd+Z`, `Ctrl/Cmd+Shift+Z`) and subtle toolbar buttons.
- **Top bar presence & connection badge (`apps/web/src/components/collab/collab-context.tsx`, `apps/web/src/components/app-shell/top-bar.tsx`)**:
  - Overlapping colored collaborator avatars with tooltips (name, `(you)`, `typing…`) and subtle remote typing indicator.
  - Connection badge showing `Connected`, `Syncing`, or `Offline (edits saved locally)`.

### Opaque-Relay Design (Go WebSocket Server)

The Go server (`services/api/internal/realtime/`) speaks the `y-websocket` binary protocol without ever decoding Yjs CRDT document contents:

1. Outer varuint frames distinguish `0 = sync` (`0 = step1`, `1 = step2`, `2 = update`) from `1 = awareness`.
2. On connect, the server sends `(a)` `sync step2` with the latest `doc_snapshots` bytes (or empty Yjs update `[0x00, 0x00]`) followed by each pending `doc_updates` row as `sync update`, then `(b)` `sync step1` with an empty state vector `[0x00]` so the client replies with `step2` containing any offline edits.
3. Incoming `step2`/`update` payloads (excluding the 2-byte empty sentinel) are role-checked (`viewer`/`commenter` dropped, logged, and counted in `tandem_ws_dropped_unauthorized_updates_total`), appended as opaque bytes to `doc_updates`, and broadcast to all other clients in the room.
4. Awareness updates are only parsed enough to track `clientID -> clock` per connection; raw awareness bytes are relayed without persistence, and on disconnect the server broadcasts a removal (`state = "null"`, `clock + 1`).

### Verification Results

- `apps/web`: `npm run typecheck` — passed (0 errors).
- `apps/web`: `npm run lint` — passed (0 errors/warnings).
- `apps/web`: `npm run build` — passed cleanly (`8/8` static pages, `/w/[workspaceId]/d/[docId]` 50.5 kB).
- **Pending (Docker stopped per request)**: Live two-window browser verification against running backend + Go unit/integration tests + `bench/harness` real-Yjs suite.

### Known Issues / Next Step to Verify

- Start the stack with `REDIS_PORT=6380 make up` (if host port `6379` is occupied) and run:
  1. Go tests (`services/api`) and `bench/harness` (`npm test`).
  2. Two browser windows (two different users) on the same doc: verify live typing, cursors with name labels, presence avatars + typing indicator, offline edit + reconnect convergence, read-only banner for viewer/commenter, and per-user undo/redo.

---

## Phase 5 (Collaborative Kanban Board) Details

### What Was Built

- **Yjs kanban model (`apps/web/src/lib/kanban-model.ts`)**:
  - `Y.Map` of columns (`doc.getMap("columns")`) and `Y.Map` of cards (`doc.getMap("cards")`) keyed by id; ordering by `fractional-indexing` strings with deterministic lexicographic comparator + `id` tie-breaker. Zero `Y.Array` moves.
  - Card descriptions stored in nested `Y.XmlFragment`s under `doc.getMap("cardDescriptions")`.
  - Per-user `Y.UndoManager` scoped to `BOARD_LOCAL_ORIGIN`.
- **Shared collaboration hook (`apps/web/src/hooks/use-doc-collab.ts`)**:
  - Exported `useCollabDoc` (shared by both docs and boards; `useDocCollab` retained as alias).
  - Extended awareness with `activeCardId` so collaborators' avatars appear on the card they are viewing.
- **Kanban UI (`apps/web/src/components/board/kanban-board.tsx`, `card-detail-drawer.tsx`)**:
  - Linear/Trello-style columns using `@dnd-kit/core`, `@dnd-kit/sortable`, and keyboard sensor.
  - Drag cards within/across columns, drag columns to reorder, add/rename/delete columns, quick-add card, label & assignee filter bar, read-only banner for viewers/commenters, per-user undo/redo buttons + shortcuts (`Ctrl/Cmd+Z`, `Ctrl/Cmd+Shift+Z`).
  - Card detail drawer (`shadcn Sheet`): editable title, nested BlockNote description editor, labels, assignee (workspace members), due date, created at, delete card.
- **Unit tests (`apps/web/src/lib/kanban-model.test.mjs`)**: Concurrent moves of the same card (no duplicates, deterministic convergence), fractional-index reordering, and per-user `UndoManager` isolation.

### Verification Results

- `node --test apps/web/src/lib/kanban-model.test.mjs` — 3/3 passed.
- `apps/web`: `npm run typecheck` and `npm run lint` — passed with 0 errors.
- Pending (Docker stopped per earlier instruction): live two-window browser check.

---

## Phase 6 (Horizontal Scaling Across 3 Instances) Details

### Architecture

```mermaid
flowchart LR
  subgraph Clients
    C1["Browser A"]
    C2["Browser B"]
    C3["Browser C"]
  end

  LB["nginx (round-robin, NO sticky sessions, WS upgrade + SSE unbuffered)"]

  subgraph API["API Cluster (3 Replicas)"]
    A1["api-1 (instanceId=1)"]
    A2["api-2 (instanceId=2)"]
    A3["api-3 (instanceId=3)"]
  end

  R[("Redis 7 Pub/Sub\ndoc:<docId> & user:<userId>")]
  PG[("PostgreSQL 16\ndoc_updates / doc_snapshots")]

  C1 --> LB
  C2 --> LB
  C3 --> LB
  LB --> A1
  LB --> A2
  LB --> A3

  A1 <-->|"subscribe on 1st join\nunsubscribe on last leave\nignore own instanceId"| R
  A2 <--> R
  A3 <--> R

  A1 -->|"persist ONLY on receiving instance"| PG
  A2 --> PG
  A3 --> PG
```

### What Was Built

- **Redis pub/sub bus (`services/api/internal/realtime/redis_bus.go`)**:
  - Per-document channel `doc:<docId>`; subscribes on first local client join and unsubscribes on last local client leave.
  - JSON envelope `{ instanceId, type, payload }` (`sync_update`, `awareness`, `event`); each instance ignores messages carrying its own `instanceId`.
  - Automatic reconnect + resubscribe with exponential backoff on Redis disconnects, structured logs, and Prometheus metrics (`tandem_redis_publish_duration_seconds`, `tandem_redis_reconnects_total`, `tandem_redis_errors_total`, `tandem_redis_messages_received_total`).
- **Hub integration (`services/api/internal/realtime/hub.go`)**:
  - Only the receiving instance persists opaque update bytes to `doc_updates`, then broadcasts locally and publishes to Redis. Other replicas only broadcast to local clients.
  - Awareness updates and disconnect removals are fanned out across instances too.
- **Drain & graceful shutdown (`services/api/internal/server/server.go`, `cmd/api/main.go`)**:
  - Added `BeginDrain()` / `IsDraining()` atomic flag. On `SIGTERM`/`SIGINT`, `/readyz` flips immediately to `503 draining`, active WebSocket connections close with code `1012` (`StatusServiceRestart`), and HTTP server shuts down cleanly.
- **3-replica nginx infra (`infra/nginx/nginx.conf`, `infra/docker-compose.yml`)**:
  - `api` runs with `deploy.replicas: 3` behind `nginx:1.27-alpine` on port `8080` using Docker embedded DNS round-robin with NO sticky sessions, WebSocket `Upgrade` headers, and unbuffered SSE proxy settings.
- **Tests**:
  - `services/api/internal/server/scaling_test.go`: two server instances converging over Redis pub/sub, awareness + removal fan-out, `/readyz` `503` while draining, and `1012` close code.
  - `bench/harness/scaling.test.mjs`: live Docker replica `docker kill` failover harness (`RUN_DOCKER_KILL=true npm test`).

### Verification Notes

- Pending (Docker stopped per earlier instruction): `go test` on `scaling_test.go` and `RUN_DOCKER_KILL=true node --test bench/harness/scaling.test.mjs`.

---

## Phase 7 (Snapshots, Search, and Version History) Details

### What Was Built

- **Compactor worker (`services/compactor/src/compact.ts`, `src/index.ts`)**:
  - Polls for documents with `>300` pending updates or pending updates older than 2 minutes.
  - Uses Postgres transaction-scoped advisory locks (`pg_try_advisory_xact_lock`) so concurrent compactors never double-merge the same doc.
  - Merges snapshot + pending updates via `Y.mergeUpdates`, updates `doc_snapshots.last_update_id`, deletes merged rows, extracts plain text (doc XML blocks; board columns, cards, labels, descriptions), updates `documents.search_plain_text` + weighted `search_text` (`A` title, `B` body), and creates automatic 30-minute versions — all in one transaction.
  - Exposes Prometheus `/metrics` on port `9101` (`tandem_compactor_duration_seconds`, `tandem_compactor_docs_compacted_total`, `tandem_compactor_updates_merged_total`, `tandem_compactor_auto_versions_total`, `tandem_compactor_errors_total`) and `/healthz`.
- **Migration & Search/Versions API (`services/api`)**:
  - `migrations/000002_search_plain_text.{up,down}.sql` adds `documents.search_plain_text`.
  - `db/queries/search_versions.sql` + `internal/db/search_versions.go` + `internal/server/search_versions_handlers.go`:
    - `GET /api/v1/workspaces/{workspaceID}/search?q=...` (ranked `ts_rank`, `<mark>` `ts_headline` snippets, RBAC-scoped, excludes trash).
    - `GET /api/v1/documents/{docID}/versions`, `POST /api/v1/documents/{docID}/versions`, `GET /api/v1/documents/{docID}/versions/{versionID}`.
  - Integration test: `services/api/internal/server/search_versions_test.go`.
- **Frontend (`apps/web`)**:
  - `Cmd/Ctrl+K` Command Palette (`src/components/app-shell/command-palette.tsx`) using shadcn `Command`: full-text search with safe `<mark>` highlighting, recent docs, New doc, New board, Toggle theme.
  - Version History side panel (`src/components/versions/versions-panel.tsx`) + `src/lib/yjs-restore.ts`: manual named save, read-only preview (doc via read-only BlockNote, board snapshot columns/cards), restore inside ONE Yjs transaction with `AlertDialog` confirmation so connected collaborators receive normal sync updates.

### Verification Results

- `services/compactor`: `npm run typecheck`, `npm run build`, `npm run lint`, and `node --test src/compact.test.mjs` — all passed (2/2 tests).
- `apps/web`: `npm run typecheck` and `npm run lint` — passed (0 errors/warnings).
- Pending (Docker stopped per earlier instruction): `go test` on `search_versions_test.go`.

---

## Phase 8 (Comments, Notifications, Activity, Sharing & Export) Details

### What Was Built

- **Comments API & DB (`services/api/internal/db/collab_features.go`, `internal/server/collab_handlers.go`)**:
  - Threaded comments anchored to block or card IDs (`GET/POST /api/v1/documents/{docID}/comments`, `POST .../replies`, `PATCH/DELETE /api/v1/comments/{commentID}`, `POST .../resolve`, `POST .../reopen`).
  - RBAC enforced: `owner`/`editor`/`commenter` can comment; `viewer` gets `403`; only the comment author can edit/delete their own comment.
  - `@mention` and reply notifications saved to Postgres and published on Redis `user:<userId>`.
  - Live comment changes fanned out on Redis `doc:<docId>` (`PubSubEvent`) and streamed via SSE at `GET /api/v1/documents/{docID}/events`.
- **Notifications (REST + cross-replica SSE)**:
  - `GET /api/v1/notifications`, `GET /api/v1/notifications/stream` (SSE subscribed to `user:<userId>`), `POST /api/v1/notifications/{notificationID}/read`, `POST /api/v1/notifications/read-all`.
  - Also emits `invite` notifications when inviting an existing user.
- **Activity feed**:
  - `GET /api/v1/documents/{docID}/activity`. Records `edited` (batched to one row per user per 5 minutes, wired via `Hub` `OnDocUpdated` callback), `version_saved`, `commented`, and `shared`.
- **Frontend (`apps/web`)**:
  - `CommentsPanel` (`src/components/comments/comments-panel.tsx`): open/resolved/all filter, `@mention` autocomplete of workspace members, replies, author edit/delete, resolve/reopen, live SSE refresh, `?thread=<id>` highlight.
  - `NotificationsBell` (`src/components/notifications/notifications-bell.tsx`): unread badge, live SSE toast + refresh, mark read / mark all read, click navigates to doc & highlights thread.
  - `ActivityPanel` (`src/components/activity/activity-panel.tsx`): chronological document activity feed.
  - Upgraded `ShareDialog` (`src/components/app-shell/share-dialog.tsx`) with Notion-style **Share links** + **Invite members** tabs.
  - **Export**: Doc -> Markdown (`editor.blocksToMarkdownLossy`) and Board -> CSV (`src/lib/export-utils.ts`, RFC-4180 escaped).
- **Tests**:
  - `services/api/internal/server/phase8_test.go`: comment RBAC, author-only edit/delete, resolve/reopen, cross-replica SSE mention delivery, 5-minute `edited` activity batching, mark-all-read.
  - `apps/web/src/lib/export-utils.test.mjs`: CSV escaping unit test.

### Verification Results

- `apps/web`: `node --test src/lib/kanban-model.test.mjs src/lib/export-utils.test.mjs` — 4/4 passed.
- `apps/web`: `npm run typecheck`, `npm run lint`, and `npm run build` — all passed cleanly (0 errors/warnings).
- `services/compactor`: `npm run typecheck`, `npm run build`, `npm run lint`, and `node --test src/compact.test.mjs` — all passed (2/2 tests).
- Pending (Docker stopped per earlier instruction): Go integration tests (`realtime_test.go`, `scaling_test.go`, `search_versions_test.go`, `phase8_test.go`), `golangci-lint`, `bench/harness` suites, and live two-user browser checks.

---

## Phase 9 (Observability and Hardening) Details

### What Was Built

- **Prometheus & Grafana stack**:
  - Added `tandem_db_duration_seconds`, `tandem_http_requests_total{method,route,status}`, and `tandem_http_request_duration_seconds{method,route}` metrics on the API service.
  - Added `infra/prometheus/prometheus.yml` scraping all `api` replicas via Docker DNS SD and `compactor:9101`.
  - Provisioned Grafana datasource (`infra/grafana/provisioning/datasources/prometheus.yml`), dashboard provider, and `infra/grafana/dashboards/tandem-overview.json` covering connections, rooms, msg/s in/out, broadcast p50/p95/p99, Redis publish p50/p95/p99, DB p50/p95/p99, compaction duration/updates merged, dropped unauthorized updates, and HTTP 4xx/5xx by route.
  - Added `prometheus` (`:9090`) and `grafana` (`:3001`) services to `infra/docker-compose.yml`.
- **Structured logging**: `RequestLogger` emits `request_id`, `user_id`, and `doc_id`; removed raw invite token from dev invite log.
- **Security headers & container FD limits**:
  - Added `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `server_tokens off`, and unbuffered `/api/v1/documents/.*/events` SSE location in `infra/nginx/nginx.conf`.
  - Added matching security headers in `apps/web/next.config.ts`.
  - Raised `ulimits.nofile` to `65535` on `api` and `nginx`, and `worker_rlimit_nofile 65535` / `worker_connections 8192` in nginx.
- **Resilient error UX**:
  - Added `StatusDocDeleted` (`4404`) + cross-replica `CloseRoom` on permanent document deletion (`document_handlers.go`, `hub.go`).
  - Added `docDeleted` and `sessionExpired` states in `use-doc-collab.ts` with dedicated "This document was deleted" card and session-expired redirect toast on `d/[docId]/page.tsx`.
- **Makefile**: Updated `test` target to run `go test -race -v ./...` (on host Go) plus compactor and web unit tests.

### Verification Results

- `apps/web`: `npm run typecheck` and `npm run lint` — verified below.
- Pending (Docker stopped per earlier instruction): `docker compose up` Prometheus/Grafana scrape verification and `go test -race`.

---

## Phase 10 (Tests & Benchmarks) Details

### What Was Built

- **Playwright E2E (`e2e/package.json`, `e2e/playwright.config.ts`, `e2e/tests/tandem.spec.ts`)**:
  - End-to-end test covering: two browser contexts converging on a shared doc, viewer read-only mode, version save & restore syncing across contexts, offline edit via `context.setOffline(true)` merging on reconnect, `@mention` comment creating a live notification, and kanban card creation syncing across contexts.
- **Benchmark Suite (`bench/package.json`)**:
  - `bench/editors/index.mjs`: 50 bots × 60s × 25 sessions, unique `opId`s in `Y.Map("ops")`, random 2–10s offline disconnects + reconnects with fresh tickets, checking lost op IDs and divergent sessions.
  - `bench/connections/index.mjs`: 5,000 WS connections across 500 docs via nginx -> 3 replicas, 2s updates with timestamps, 5 min duration, reports p50/p95/p99 latency, errors, and `docker stats`.
  - `FAILOVER_KILL_REPLICA=true` mode (`make bench-failover`): `docker kill`s one `api` replica mid-run and reports recovery/resync time.
  - `bench/snapshot/index.mjs`: seeds 10,000 updates, measures 20 cold-load trials before vs after compaction, reports averages and % reduction.
- **Results Doc (`bench/RESULTS.md`)**: Captured host machine specs (`13th Gen Intel i5-13420H`, 12 cores, `15Gi RAM`, `Linux 6.12.121`), exact commands, and honest pending table (no fabricated numbers).
- **Makefile**: Added `e2e`, `bench-editors`, `bench-connections`, `bench-failover`, `bench-snapshot`, and `seed` targets.

### Verification Notes

- Pending (Docker stopped per earlier instruction): running `make e2e` and the 4 `make bench-*` commands to record real measured numbers into `bench/RESULTS.md`.

---

## Phase 11 (CI/CD, Deployment & README) Details

### What Was Built

- **CI (`.github/workflows/ci.yml`)**: Go `test -race` (with Postgres 16 + Redis 7 services) & `golangci-lint`, web lint/typecheck/unit tests/build, compactor lint/typecheck/build/unit tests, and full Playwright E2E against `docker compose up` with dependency caching.
- **CD (`.github/workflows/cd.yml`, `infra/docker-compose.prod.yml`, `infra/caddy/Caddyfile`, `docs/DEPLOY.md`)**: On `v*` tags, builds & pushes `api`, `compactor`, `web` images to GHCR and deploys via SSH to a single VPS using Caddy for automatic HTTPS.
- **Seed script (`scripts/seed.mjs`)**: Creates demo login (`demo@tandem.dev` / `tandem-demo-123`), demo workspace (`Tandem Demo`), nested docs, and a sample kanban board.
- **Portfolio README (`README.md`)**: Overview, feature list, Mermaid architecture diagram, opaque-relay design explanation, offline merge & horizontal scaling walkthroughs, benchmark results table synced honestly from `bench/RESULTS.md`, 3-command local setup, tech stack, and screenshot/GIF placeholders.

### Final Verification Status

- Local (no Docker): `apps/web` (`node --test` 4/4, `typecheck`, `lint`, `next build` all passed), `services/compactor` (`typecheck`, `build`, `lint`, `node --test` 2/2 all passed), `bench/*.mjs` and `scripts/seed.mjs` (`node --check` passed).
- Pending live run (Docker kept stopped per earlier request): `make up`, Go integration tests (`go test -race`), `golangci-lint`, Prometheus/Grafana scrape verification, `make e2e`, and `make bench-*` (to populate real numbers in `bench/RESULTS.md` and `README.md`).
