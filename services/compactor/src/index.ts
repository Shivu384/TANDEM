import http from "node:http";
import pg from "pg";
import client from "prom-client";
import { compactDocument, findDocumentsToCompact } from "./compact.js";

const { Pool } = pg;

type LogLevel = "debug" | "info" | "warn" | "error";

function log(level: LogLevel, msg: string, fields: Record<string, unknown> = {}): void {
  const entry = {
    time: new Date().toISOString(),
    level,
    service: "compactor",
    msg,
    ...fields,
  };
  process.stdout.write(`${JSON.stringify(entry)}\n`);
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const databaseUrl =
  process.env.DATABASE_URL ??
  "postgres://tandem:tandem_dev_password@localhost:5432/tandem?sslmode=disable";
const intervalMs = parsePositiveInt(process.env.COMPACTOR_INTERVAL_MS, 120_000);
const maxPendingUpdates = parsePositiveInt(process.env.COMPACTOR_MAX_PENDING_UPDATES, 300);
const metricsPort = parsePositiveInt(process.env.COMPACTOR_METRICS_PORT, 9101);
const pollIntervalMs = parsePositiveInt(process.env.COMPACTOR_POLL_MS, 15_000);

// Prometheus metrics
const registry = new client.Registry();
client.collectDefaultMetrics({ register: registry });

const compactionDuration = new client.Histogram({
  name: "tandem_compactor_duration_seconds",
  help: "Duration of compacting a single document in seconds.",
  registers: [registry],
});
const docsCompacted = new client.Counter({
  name: "tandem_compactor_docs_compacted_total",
  help: "Total number of documents compacted.",
  registers: [registry],
});
const updatesMerged = new client.Counter({
  name: "tandem_compactor_updates_merged_total",
  help: "Total number of pending doc_updates rows merged into snapshots.",
  registers: [registry],
});
const autoVersionsCreated = new client.Counter({
  name: "tandem_compactor_auto_versions_total",
  help: "Total number of automatic 30-minute versions created by the compactor.",
  registers: [registry],
});
const compactionErrors = new client.Counter({
  name: "tandem_compactor_errors_total",
  help: "Total errors encountered during compaction cycles.",
  registers: [registry],
});

const pool = new Pool({ connectionString: databaseUrl, max: 5 });

const metricsServer = http.createServer(async (req, res) => {
  if (req.url === "/healthz") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ status: "ok" }));
    return;
  }
  if (req.url === "/metrics") {
    try {
      res.writeHead(200, { "Content-Type": registry.contentType });
      res.end(await registry.metrics());
    } catch (err) {
      res.writeHead(500);
      res.end(String(err));
    }
    return;
  }
  res.writeHead(404);
  res.end("not found");
});

metricsServer.listen(metricsPort, "0.0.0.0", () => {
  log("info", "compactor_started", {
    intervalMs,
    pollIntervalMs,
    maxPendingUpdates,
    metricsPort,
    nodeVersion: process.version,
  });
});

let running = false;
let shuttingDown = false;

async function runCycle(): Promise<void> {
  if (running || shuttingDown) return;
  running = true;
  const conn = await pool.connect().catch((err: unknown) => {
    compactionErrors.inc();
    log("error", "compactor_db_connect_failed", { error: String(err) });
    return null;
  });
  if (!conn) {
    running = false;
    return;
  }

  try {
    const docIds = await findDocumentsToCompact(conn, maxPendingUpdates, intervalMs);
    for (const docId of docIds) {
      if (shuttingDown) break;
      const stopTimer = compactionDuration.startTimer();
      try {
        const result = await compactDocument(conn, docId);
        if (result.compacted) {
          docsCompacted.inc();
          updatesMerged.inc(result.updatesMerged);
          if (result.autoVersionCreated) {
            autoVersionsCreated.inc();
          }
          log("info", "doc_compacted", { ...result });
        }
      } catch (err) {
        compactionErrors.inc();
        log("error", "doc_compact_failed", { docId, error: String(err) });
      } finally {
        stopTimer();
      }
    }
  } catch (err) {
    compactionErrors.inc();
    log("error", "compactor_cycle_failed", { error: String(err) });
  } finally {
    conn.release();
    running = false;
  }
}

const timer = setInterval(() => {
  void runCycle();
}, pollIntervalMs);

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  log("info", "compactor_shutting_down", { signal });
  clearInterval(timer);
  metricsServer.close();
  await pool.end();
  log("info", "compactor_stopped");
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
