import { execFileSync } from "node:child_process";
import WebSocket from "ws";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";

const API_URL = process.env.API_URL ?? "http://localhost:8080";
const WS_URL = process.env.WS_URL ?? "ws://localhost:8080";
const TOTAL_DOCS = Number.parseInt(process.env.BENCH_DOCS ?? "500", 10);
const CLIENTS_PER_DOC = Number.parseInt(process.env.BENCH_CLIENTS_PER_DOC ?? "10", 10);
const DURATION_MS = Number.parseInt(process.env.BENCH_DURATION_MS ?? "300000", 10);
const SEND_INTERVAL_MS = Number.parseInt(process.env.BENCH_SEND_INTERVAL_MS ?? "2000", 10);
const KILL_REPLICA = process.env.FAILOVER_KILL_REPLICA === "true";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

class ApiClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookies = new Map();
  }
  _store(res) {
    for (const raw of res.headers.getSetCookie?.() ?? []) {
      const [pair] = raw.split(";");
      const eq = pair.indexOf("=");
      if (eq === -1) continue;
      this.cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
  }
  async req(method, path, body) {
    const headers = {};
    if (this.cookies.size > 0) {
      headers.Cookie = [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (method !== "GET" && this.cookies.has("tandem_csrf")) {
      headers["X-CSRF-Token"] = this.cookies.get("tandem_csrf");
    }
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    this._store(res);
    const json = await res.json();
    if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${JSON.stringify(json)}`);
    return json;
  }
}

async function main() {
  const client = new ApiClient(API_URL);
  const runId = Date.now();
  await client.req("POST", "/api/v1/auth/signup", {
    email: `bench-conn-${runId}@example.com`,
    password: "strongpassword123",
    name: "Conn Bench",
  });
  const { workspace } = await client.req("POST", "/api/v1/workspaces", { name: `Conn ${runId}` });

  const docs = [];
  for (let i = 0; i < TOTAL_DOCS; i++) {
    const { document } = await client.req("POST", `/api/v1/workspaces/${workspace.id}/documents`, {
      type: "doc",
      title: `Load Doc ${i}`,
    });
    docs.push(document.id);
  }

  const getTicket = async (docId) =>
    (await client.req("POST", "/api/v1/ws-ticket", { doc_id: docId })).ticket;

  const latencies = [];
  let errors = 0;
  let destroying = false;
  const sentOps = new Set();
  const connections = [];

  for (const docId of docs) {
    for (let c = 0; c < CLIENTS_PER_DOC; c++) {
      try {
        const ydoc = new Y.Doc();
        const ticket = await getTicket(docId);
        const provider = new WebsocketProvider(`${WS_URL}/ws/docs`, docId, ydoc, {
          WebSocketPolyfill: WebSocket,
          params: { ticket },
          disableBc: true,
          connect: false,
        });
        let reconnecting = false;
        provider.on("status", ({ status }) => {
          if (status !== "disconnected" || destroying || reconnecting) return;
          provider.shouldConnect = false;
          reconnecting = true;
          setTimeout(async () => {
            try {
              if (destroying) return;
              provider.params = { ticket: await getTicket(docId) };
              provider.shouldConnect = true;
              provider.connect();
            } catch {
              errors++;
            } finally {
              reconnecting = false;
            }
          }, 150);
        });
        provider.on("connection-error", () => {
          errors++;
        });
        provider.connect();
        ydoc.getMap("pings").observe((event) => {
          const now = Date.now();
          event.keysChanged.forEach((key) => {
            const ts = ydoc.getMap("pings").get(key);
            if (typeof ts === "number" && key.includes(`-from-`)) {
              latencies.push(now - ts);
            }
          });
        });
        connections.push({ docId, clientIdx: c, ydoc, provider });
      } catch {
        errors++;
      }
    }
  }

  const startAt = Date.now();
  const endAt = startAt + DURATION_MS;
  let failoverRecoveryMs = null;

  if (KILL_REPLICA) {
    setTimeout(
      async () => {
        try {
          const killStart = Date.now();
          const ids = execFileSync("docker", [
            "compose",
            "-f",
            "infra/docker-compose.yml",
            "ps",
            "-q",
            "api",
          ])
            .toString()
            .trim()
            .split("\n")
            .filter(Boolean);
          if (ids.length >= 2) {
            execFileSync("docker", ["kill", ids[0]]);
          }
          // Give nginx time to close proxied sockets to the killed replica so status listeners trigger.
          await sleep(1500);
          while (
            connections.some((c) => !c.provider.wsconnected || !c.provider.synced) &&
            Date.now() - killStart < 60_000
          ) {
            await sleep(100);
          }
          failoverRecoveryMs = Date.now() - killStart;
        } catch (err) {
          console.error("failover error:", err);
          errors++;
        }
      },
      Math.min(30_000, DURATION_MS / 2),
    );
  }

  let seq = 0;
  while (Date.now() < endAt) {
    const now = Date.now();
    for (const conn of connections) {
      if (conn.provider.wsconnected) {
        const key = `${seq++}-from-${conn.clientIdx}`;
        sentOps.add(key);
        conn.ydoc.getMap("pings").set(key, now);
      }
    }
    await sleep(SEND_INTERVAL_MS);
  }

  let dockerStats = "";
  try {
    dockerStats = execFileSync("docker", [
      "stats",
      "--no-stream",
      "--format",
      "{{.Name}} cpu={{.CPUPerc}} mem={{.MemUsage}}",
    ])
      .toString()
      .trim();
  } catch {
    dockerStats = "unavailable";
  }

  latencies.sort((a, b) => a - b);
  console.log(
    JSON.stringify({
      summary: KILL_REPLICA ? "bench/failover" : "bench/connections",
      totalConnections: connections.length,
      docs: TOTAL_DOCS,
      durationMs: DURATION_MS,
      samples: latencies.length,
      p50Ms: percentile(latencies, 50),
      p95Ms: percentile(latencies, 95),
      p99Ms: percentile(latencies, 99),
      errors,
      failoverRecoveryMs,
      dockerStats,
    }),
  );

  destroying = true;
  for (const conn of connections) {
    conn.provider.destroy();
    conn.ydoc.destroy();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
