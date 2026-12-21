# Tandem

A real-time collaborative workspace (Notion-style docs + Linear/Trello-style kanban boards).

See [docs/SPEC.md](docs/SPEC.md) for the full specification and [docs/PROGRESS.md](docs/PROGRESS.md) for phase tracking.

## Quick Start

```bash
cp .env.example .env
make up
```

Check API health:

```bash
curl http://localhost:8080/healthz
```

## Repo Layout

- `apps/web` — Next.js (App Router, TypeScript), Tailwind CSS, shadcn/ui
- `services/api` — Go API + WebSocket relay service
- `services/compactor` — Node/TypeScript Yjs snapshot & text-extraction worker
- `infra/` — Docker Compose, nginx, Prometheus, Grafana configs
- `bench/` — Performance benchmarks
- `e2e/` — End-to-end tests
- `docs/` — Specification and progress tracking
