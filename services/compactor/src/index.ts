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

const intervalMs = parsePositiveInt(process.env.COMPACTOR_INTERVAL_MS, 120_000);
const maxPendingUpdates = parsePositiveInt(process.env.COMPACTOR_MAX_PENDING_UPDATES, 300);

log("info", "compactor_started", {
  intervalMs,
  maxPendingUpdates,
  nodeVersion: process.version,
});

const heartbeat = setInterval(() => {
  log("debug", "compactor_heartbeat", { intervalMs, maxPendingUpdates });
}, intervalMs);

function shutdown(signal: string): void {
  log("info", "compactor_shutting_down", { signal });
  clearInterval(heartbeat);
  log("info", "compactor_stopped");
  process.exit(0);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
