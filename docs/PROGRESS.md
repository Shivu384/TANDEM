# Tandem — Progress

## Phase Checklist

- [x] **Phase 0**: Repo setup, spec, service scaffolds, Docker Compose, Makefile, linters, CI
- [ ] **Phase 1**: Database schema, migrations, sqlc, and Go API foundation
- [ ] **Phase 2**: Auth (argon2id, JWT + rotating refresh cookies, WS ticket) and workspaces/invites/RBAC
- [ ] **Phase 3**: Documents CRUD, nested pages, trash/restore, favorites, share links
- [ ] **Phase 4**: Realtime collaboration (Go y-websocket opaque relay, presence/cursors, offline IndexedDB)
- [ ] **Phase 5**: BlockNote doc editor integration and per-user undo/redo
- [ ] **Phase 6**: Kanban board in Yjs with dnd-kit, fractional indexing, filters, card drawer
- [ ] **Phase 7**: Compactor worker (snapshots, `search_text` extraction) and Redis horizontal scaling (3 replicas + nginx)
- [ ] **Phase 8**: Version history (auto + manual, preview, transactional restore)
- [ ] **Phase 9**: Comments (anchored threads, replies, resolve, @mentions), notifications (SSE), activity feed
- [ ] **Phase 10**: Full-text search (Ctrl/Cmd+K), export (Markdown/CSV), polish (light/dark, skeletons, empty states)
- [ ] **Phase 11**: Security hardening, observability (Prometheus/Grafana), resilience, benchmarks, e2e tests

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
