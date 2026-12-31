import WebSocket from "ws";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";

const API_URL = process.env.API_URL ?? "http://localhost:8080";
const WS_URL = process.env.WS_URL ?? "ws://localhost:8080";
const SESSIONS = Number.parseInt(process.env.BENCH_SESSIONS ?? "25", 10);
const BOTS = Number.parseInt(process.env.BENCH_BOTS ?? "50", 10);
const DURATION_MS = Number.parseInt(process.env.BENCH_DURATION_MS ?? "60000", 10);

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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, timeoutMs = 15_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fn()) return true;
    await sleep(50);
  }
  return false;
}

async function runSession(client, wsId, sessionIdx) {
  const { document } = await client.req("POST", `/api/v1/workspaces/${wsId}/documents`, {
    type: "doc",
    title: `Bench Session ${sessionIdx}`,
  });
  const docId = document.id;
  const ticket = async () =>
    (await client.req("POST", "/api/v1/ws-ticket", { doc_id: docId })).ticket;

  const expectedOps = new Set();
  const bots = [];

  for (let i = 0; i < BOTS; i++) {
    const doc = new Y.Doc();
    const provider = new WebsocketProvider(`${WS_URL}/ws/docs`, docId, doc, {
      WebSocketPolyfill: WebSocket,
      params: { ticket: await ticket() },
      disableBc: true,
      connect: true,
    });
    bots.push({ id: i, doc, provider, offline: false, stopped: false });
  }

  await waitFor(() => bots.every((b) => b.provider.synced), 20_000);

  const endAt = Date.now() + DURATION_MS;
  const tasks = bots.map(async (bot) => {
    let seq = 0;
    while (Date.now() < endAt && !bot.stopped) {
      // Randomly go offline for 2-10s while still editing
      if (!bot.offline && Math.random() < 0.04) {
        bot.offline = true;
        bot.provider.disconnect();
        const offMs = 2000 + Math.floor(Math.random() * 8000);
        setTimeout(async () => {
          if (bot.stopped) return;
          bot.provider.params = { ticket: await ticket() };
          bot.provider.connect();
          bot.offline = false;
        }, offMs);
      }

      const opId = `s${sessionIdx}-b${bot.id}-${seq++}`;
      expectedOps.add(opId);
      bot.doc.transact(() => {
        const text = bot.doc.getText("content");
        if (text.length > 10 && Math.random() < 0.25) {
          const pos = Math.floor(Math.random() * (text.length - 1));
          text.delete(pos, 1);
        } else {
          const pos = Math.floor(Math.random() * (text.length + 1));
          text.insert(pos, "x");
        }
        bot.doc.getMap("ops").set(opId, 1);
      });

      await sleep(250 + Math.floor(Math.random() * 500));
    }
  });

  await Promise.all(tasks);

  // Stop offline toggles, reconnect all bots with fresh tickets, and wait for convergence
  for (const bot of bots) {
    bot.stopped = true;
    if (!bot.provider.wsconnected) {
      bot.provider.params = { ticket: await ticket() };
      bot.provider.connect();
    }
  }
  await waitFor(() => bots.every((b) => b.provider.synced), 20_000);
  await sleep(1500);

  // Fresh client from server
  const freshDoc = new Y.Doc();
  const freshProvider = new WebsocketProvider(`${WS_URL}/ws/docs`, docId, freshDoc, {
    WebSocketPolyfill: WebSocket,
    params: { ticket: await ticket() },
    disableBc: true,
    connect: true,
  });
  await waitFor(() => freshProvider.synced, 20_000);

  const canonicalText = freshDoc.getText("content").toString();
  const freshOps = freshDoc.getMap("ops");
  let lostOps = 0;
  for (const opId of expectedOps) {
    if (!freshOps.has(opId)) lostOps++;
  }

  let divergent = false;
  for (const bot of bots) {
    if (bot.doc.getText("content").toString() !== canonicalText) {
      divergent = true;
    }
    if (bot.doc.getMap("ops").size !== freshOps.size) {
      divergent = true;
    }
  }

  freshProvider.destroy();
  freshDoc.destroy();
  for (const bot of bots) {
    bot.provider.destroy();
    bot.doc.destroy();
  }

  return { sessionIdx, totalOps: expectedOps.size, lostOps, divergent };
}

async function main() {
  const client = new ApiClient(API_URL);
  const runId = Date.now();
  await client.req("POST", "/api/v1/auth/signup", {
    email: `bench-editors-${runId}@example.com`,
    password: "strongpassword123",
    name: "Editors Bench",
  });
  const { workspace } = await client.req("POST", "/api/v1/workspaces", { name: `Bench ${runId}` });

  let totalOps = 0;
  let totalLost = 0;
  let divergentSessions = 0;

  for (let s = 0; s < SESSIONS; s++) {
    const res = await runSession(client, workspace.id, s);
    totalOps += res.totalOps;
    totalLost += res.lostOps;
    if (res.divergent) divergentSessions++;
    console.log(JSON.stringify(res));
  }

  console.log(
    JSON.stringify({
      summary: "bench/editors",
      sessions: SESSIONS,
      botsPerSession: BOTS,
      durationMs: DURATION_MS,
      totalOps,
      lostOps: totalLost,
      divergentSessions,
    }),
  );
  if (totalLost > 0 || divergentSessions > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
