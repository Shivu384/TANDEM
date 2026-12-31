import WebSocket from "ws";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import { spawnSync } from "node:child_process";

const API_URL = process.env.API_URL ?? "http://localhost:8080";
const WS_URL = process.env.WS_URL ?? "ws://localhost:8080";
const SEED_UPDATES = Number.parseInt(process.env.SEED_UPDATES ?? "10000", 10);
const TRIALS = Number.parseInt(process.env.TRIALS ?? "20", 10);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

async function measureColdLoad(getTicket, docId) {
  const doc = new Y.Doc();
  const ticket = await getTicket(docId);
  const start = performance.now();
  const provider = new WebsocketProvider(`${WS_URL}/ws/docs`, docId, doc, {
    WebSocketPolyfill: WebSocket,
    params: { ticket },
    disableBc: true,
    connect: true,
  });
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("cold load timed out")), 30_000);
    provider.once("sync", () => {
      clearTimeout(timeout);
      resolve();
    });
  });
  const elapsed = performance.now() - start;
  provider.destroy();
  doc.destroy();
  return elapsed;
}

async function avg(values) {
  return values.reduce((a, b) => a + b, 0) / values.length;
}

async function main() {
  const client = new ApiClient(API_URL);
  const runId = Date.now();
  await client.req("POST", "/api/v1/auth/signup", {
    email: `bench-snap-${runId}@example.com`,
    password: "strongpassword123",
    name: "Snapshot Bench",
  });
  const { workspace } = await client.req("POST", "/api/v1/workspaces", { name: `Snap ${runId}` });
  const { document } = await client.req("POST", `/api/v1/workspaces/${workspace.id}/documents`, {
    type: "doc",
    title: "Snapshot 10k Updates",
  });
  const docId = document.id;
  const getTicket = async () =>
    (await client.req("POST", "/api/v1/ws-ticket", { doc_id: docId })).ticket;

  // Seed SEED_UPDATES small updates via one live client
  const seedDoc = new Y.Doc();
  const seedProvider = new WebsocketProvider(`${WS_URL}/ws/docs`, docId, seedDoc, {
    WebSocketPolyfill: WebSocket,
    params: { ticket: await getTicket() },
    disableBc: true,
    connect: true,
  });
  await new Promise((resolve) => seedProvider.once("sync", resolve));
  for (let i = 0; i < SEED_UPDATES; i++) {
    seedDoc.getText("content").insert(0, "a");
    if (i % 500 === 0) await sleep(20);
  }
  await sleep(2000);
  seedProvider.destroy();
  seedDoc.destroy();

  const before = [];
  for (let t = 0; t < TRIALS; t++) {
    before.push(await measureColdLoad(getTicket, docId));
  }

  // Trigger a single compaction run directly
  spawnSync(
    "node",
    [
      "-e",
      `
    import("./services/compactor/dist/compact.js").then(async ({ compactDocument }) => {
      const pg = (await import("./services/compactor/node_modules/pg/lib/index.js")).default;
      const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL ?? "postgres://tandem:tandem_dev_password@localhost:5432/tandem?sslmode=disable" });
      const c = await pool.connect();
      console.log("compacted:", await compactDocument(c, "${docId}"));
      c.release();
      await pool.end();
    });
  `,
    ],
    { stdio: "inherit" },
  );

  const after = [];
  for (let t = 0; t < TRIALS; t++) {
    after.push(await measureColdLoad(getTicket, docId));
  }

  const avgBefore = await avg(before);
  const avgAfter = await avg(after);
  const pctReduction = ((avgBefore - avgAfter) / avgBefore) * 100;

  console.log(
    JSON.stringify({
      summary: "bench/snapshot",
      seedUpdates: SEED_UPDATES,
      trials: TRIALS,
      avgBeforeMs: Number(avgBefore.toFixed(2)),
      avgAfterMs: Number(avgAfter.toFixed(2)),
      reductionPct: Number(pctReduction.toFixed(2)),
    }),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
