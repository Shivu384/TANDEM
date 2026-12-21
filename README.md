# Tandem

A production-quality, real-time collaborative workspace combining **Notion-style documents** and **Linear/Trello-style kanban boards**, engineered with CRDT sync (Yjs), horizontal WebSocket scaling across 3 Go replicas behind nginx, offline-first IndexedDB persistence, a TypeScript compaction worker, full-text search, observability, and hardened auth/RBAC.

## Screenshots & Demos

- _Placeholder: Collaborative document editor with live cursors & presence bar_ (`docs/assets/doc-collab.gif`)
- _Placeholder: Kanban board drag-and-drop & card detail drawer_ (`docs/assets/kanban.gif`)
- _Placeholder: Grafana observability dashboard_ (`docs/assets/grafana.png`)

## Local Setup (3 Commands)

```bash
cp .env.example .env
make up
make seed   # Optional: creates demo@tandem.dev / tandem-demo-123
```

Endpoints:

- Web app: `http://localhost:3000`
- API & WebSockets (via nginx): `http://localhost:8080` (`/healthz`, `/readyz`, `/metrics`)
- Prometheus: `http://localhost:9090`
- Grafana: `http://localhost:3001` (`admin` / `admin`)

## Architecture

```mermaid
flowchart LR
  subgraph Clients
    W1["Next.js Web (Yjs + IndexedDB)"]
    W2["Next.js Web (Yjs + IndexedDB)"]
  end

  LB["nginx LB\n(round-robin, NO sticky sessions,\nWS upgrade + unbuffered SSE)"]

  subgraph API["Go API + Realtime Relay (3 Replicas)"]
    A1["api-1"]
    A2["api-2"]
    A3["api-3"]
  end

  R[("Redis 7\nPub/Sub + WS tickets\n+ login rate limits")]
  PG[("PostgreSQL 16\ndoc_updates + doc_snapshots\n+ GIN search_text")]
  C["Compactor Worker\n(Node/TS + Y.mergeUpdates\n+ text extraction)"]
  P["Prometheus"]
  G["Grafana"]

  W1 <--> LB
  W2 <--> LB
  LB <--> A1
  LB <--> A2
  LB <--> A3

  A1 <--> R
  A2 <--> R
  A3 <--> R

  A1 --> PG
  A2 --> PG
  A3 --> PG

  C <-->|"advisory lock\nmerge + extract"| PG
  P -->|"DNS SD scrape"| API
  P --> C
  G --> P
```

## Features

- **Auth & Security**: `argon2id` passwords, 15-min HS256 JWT access cookie + rotating httpOnly refresh cookie with family reuse detection, double-submit CSRF protection, CORS allowlist, Redis login rate limiting, security headers, single-use 30s WebSocket tickets (`POST /api/v1/ws-ticket`).
- **Workspaces & RBAC**: `owner` / `editor` / `commenter` / `viewer` roles enforced centrally on every REST route and WebSocket frame; 7-day hashed email invites; revocable share links with roles.
- **Documents & Nesting**: `doc` and `board` types, emoji icons, nested page tree with drag-to-reparent & cycle prevention, favorites, subtree trash/restore, permanent delete (notifies open sockets via close code `4404`).
- **Realtime Docs**: BlockNote (`@blocknote/shadcn`) with Yjs collaboration, live cursors with name labels, presence avatars, remote typing indicator, connection badge (`Connected` / `Syncing` / `Offline (edits saved locally)`), read-only mode for viewers/commenters, per-user undo/redo.
- **Collaborative Kanban**: `Y.Map` columns & cards ordered by `fractional-indexing` strings (never `Y.Array` moves), `@dnd-kit` keyboard-accessible drag-and-drop, card detail drawer with nested `Y.XmlFragment` BlockNote description, labels/assignee filters, card viewer avatars, per-user undo/redo.
- **Compaction, Search & Versions**: Node/TS compactor merges pending updates using Postgres advisory locks and `Y.mergeUpdates`, extracts plain text into weighted GIN-indexed `tsvector`, and saves automatic 30-min versions. `Cmd/Ctrl+K` command palette with highlighted snippets; version history preview & single-transaction restore.
- **Comments, Notifications, Activity & Export**: Anchored comment threads with replies, author edit/delete, resolve/reopen, `@mention` autocomplete, live cross-replica updates & notifications over SSE, 5-min batched edit activity feed, Notion-style share dialog, Markdown (`.md`) and CSV (`.csv`) exports.
- **Observability & Resilience**: Prometheus metrics on API & compactor, provisioned Grafana dashboard, structured JSON logs (`request_id`, `user_id`, `doc_id`), 20s WS ping / 2-missed-pong drop, 1 MB max frame, token-bucket rate limit, graceful `SIGTERM` draining (`/readyz` -> `503`, WS close `1012`), raised `nofile` limits (`65535`).

## Opaque-Relay Realtime Design

The Go server speaks the binary `y-websocket` framing protocol (`0 = sync`, `1 = awareness`; sync subtypes `0 = step1`, `1 = step2`, `2 = update`) **without ever decoding Yjs CRDT document contents**. It stores and forwards raw update bytes only.

On client connect:

1. Server sends `sync step2` containing the latest `doc_snapshots` bytes (or empty update `[0x00, 0x00]`), followed by each pending `doc_updates` row as a `sync update`.
2. Server sends `sync step1` with an **empty state vector** (`[0x00]`), prompting the client to respond with `step2` containing its full state.

Incoming `step2`/`update` frames (ignoring the 2-byte empty sentinel) are role-checked (`viewer`/`commenter` dropped, logged, and counted), persisted to `doc_updates` **only** by the receiving instance, broadcast to local room peers, and published to Redis. Awareness payloads are parsed just enough to track `clientID -> clock` per connection so disconnect removals (`state = "null"`, `clock + 1`) are broadcast cleanly without persisting awareness.

## How Offline Merge Works

Every document and board mounts `y-indexeddb` locally. When a user goes offline, edits apply immediately to the local `Y.Doc` and persist to IndexedDB. On reconnect, the client fetches a fresh single-use `/ws-ticket`, receives the server's empty-state-vector `step1`, and replies with its full state in `step2`. Because Yjs is a CRDT, concurrent offline and online edits merge deterministically with zero lost operations.

## How Horizontal Scaling Works

Three stateless Go `api` replicas run behind `nginx` using Docker DNS round-robin and **no sticky sessions**. Each replica subscribes to Redis pub/sub channel `doc:<docId>` when its first local client joins a room and unsubscribes when the last leaves. Messages carry `{ instanceId, type, payload }` so instances ignore their own echoes. Notifications fan out on per-user Redis channels (`user:<userId>`) to SSE streams. On `SIGTERM`, `/readyz` flips to `503` immediately and active WebSockets drain with close code `1012` so clients reconnect cleanly to another replica with fresh tickets.

## Benchmark Results

Results copied from [bench/RESULTS.md](bench/RESULTS.md) (no numbers estimated or fabricated; live benchmark runs require Docker):

| Benchmark                        | Metric                       | Measured Result |
| -------------------------------- | ---------------------------- | --------------- |
| `bench/editors` (25 sessions)    | Lost op IDs                  | _Not yet run_   |
| `bench/editors` (25 sessions)    | Divergent sessions           | _Not yet run_   |
| `bench/connections` (5,000 WS)   | Sync latency p50 / p95 / p99 | _Not yet run_   |
| `bench/connections` (5,000 WS)   | Error count                  | _Not yet run_   |
| `bench/failover` (`docker kill`) | Recovery time / lost op IDs  | _Not yet run_   |
| `bench/snapshot` (10k updates)   | Avg cold load before / after | _Not yet run_   |
| `bench/snapshot` (10k updates)   | Cold load reduction (%)      | _Not yet run_   |

Run benchmarks yourself: `make bench-editors`, `make bench-connections`, `make bench-failover`, `make bench-snapshot`.

## Tech Stack

- **Frontend**: Next.js 15 (App Router, TypeScript), Tailwind CSS v4, shadcn/ui, TanStack Query, BlockNote, dnd-kit, fractional-indexing, yjs, y-websocket, y-indexeddb, sonner, lucide-react
- **API & Realtime**: Go 1.23, chi/v5, pgx/v5 + sqlc, golang-migrate, coder/websocket, go-redis, slog, Prometheus client
- **Compactor**: Node 22, TypeScript, yjs, pg, prom-client
- **Data & Infra**: PostgreSQL 16, Redis 7, nginx, Prometheus, Grafana, Caddy, Docker Compose, GitHub Actions, Playwright

## Docs

- [Specification](docs/SPEC.md)
- [REST API Reference](docs/API.md)
- [Progress Log](docs/PROGRESS.md)
- [Benchmarks](bench/RESULTS.md)
- [Deployment (VPS + Caddy)](docs/DEPLOY.md)
