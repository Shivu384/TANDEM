# Tandem Benchmark Results

> **Status**: Benchmark harness is implemented and ready to run. Live numbers have **not** been measured in this session because Docker was kept stopped per user request. No numbers are estimated or fabricated.

## Machine Specs (Captured)

- **OS / Kernel**: `Linux 6.12.121+deb13-amd64 x86_64`
- **CPU**: `13th Gen Intel(R) Core(TM) i5-13420H` (`12` cores/threads)
- **RAM**: `15Gi`

## Exact Commands

```bash
make up
make bench-editors      # 50 bots × 60s × 25 sessions, random 2–10s offline edits
make bench-connections  # 5,000 WS connections across 500 docs × 5 min (via nginx -> 3 replicas)
make bench-failover     # Same load + docker kill one api replica mid-session
make bench-snapshot     # 10,000 updates cold load before vs after compaction (20 trials each)
```

## Summary Table

| Benchmark                        | Metric                       | Measured Result |
| -------------------------------- | ---------------------------- | --------------- |
| `bench/editors` (25 sessions)    | Lost op IDs                  | _Not yet run_   |
| `bench/editors` (25 sessions)    | Divergent sessions           | _Not yet run_   |
| `bench/connections` (5,000 WS)   | Sync latency p50 / p95 / p99 | _Not yet run_   |
| `bench/connections` (5,000 WS)   | Error count                  | _Not yet run_   |
| `bench/failover` (`docker kill`) | Recovery time / lost op IDs  | _Not yet run_   |
| `bench/snapshot` (10k updates)   | Avg cold load before / after | _Not yet run_   |
| `bench/snapshot` (10k updates)   | Cold load reduction (%)      | _Not yet run_   |

## Methodology Notes

- **`bench/editors`**: Each bot writes a unique `opId` into `Y.Map("ops")` inside the same transaction as every text insert/delete, randomly disconnects for 2–10s while continuing to edit, reconnects with a fresh single-use `/ws-ticket`, and finally asserts every bot and a brand-new server-loaded client have identical content and zero missing `opId`s.
- **`bench/connections` & `bench/failover`**: Connects through `nginx` round-robin (no sticky sessions) across 3 `api` replicas. Record per-replica CPU/memory from `docker stats --no-stream`.
- **`bench/snapshot`**: Compares `WebsocketProvider` connect -> `sync` latency across 20 cold trials before compaction (10,000 `doc_updates` rows) versus after a single advisory-locked `compactDocument()` merge into `doc_snapshots`.
