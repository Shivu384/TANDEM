import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import WebSocket from "ws";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";

const API_URL = process.env.API_URL ?? "http://localhost:8080";
const WS_URL = process.env.WS_URL ?? "ws://localhost:8080";
const RUN_DOCKER_KILL = process.env.RUN_DOCKER_KILL === "true";

async function waitFor(predicate, timeoutMs = 10_000, label = "condition") {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

class CookieClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookies = new Map();
  }
  _store(res) {
    for (const raw of res.headers.getSetCookie?.() ?? []) {
      const [pair] = raw.split(";");
      const eq = pair.indexOf("=");
      if (eq === -1) continue;
      const k = pair.slice(0, eq).trim();
      const v = pair.slice(eq + 1).trim();
      if (!v || /max-age=0/i.test(raw)) this.cookies.delete(k);
      else this.cookies.set(k, v);
    }
  }
  async req(method, path, body) {
    const headers = {};
    if (this.cookies.size > 0) {
      headers.Cookie = [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (method !== "GET" && method !== "HEAD" && this.cookies.has("tandem_csrf")) {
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

test(
  "clients across replicas converge and survive docker kill of one replica",
  { skip: !RUN_DOCKER_KILL },
  async () => {
    const runId = Date.now();
    const c = new CookieClient(API_URL);
    await c.req("POST", "/api/v1/auth/signup", {
      email: `scale-${runId}@example.com`,
      password: "strongpassword123",
      name: "Scaler",
    });
    const { workspace } = await c.req("POST", "/api/v1/workspaces", { name: `Scale ${runId}` });
    const { document } = await c.req("POST", `/api/v1/workspaces/${workspace.id}/documents`, {
      type: "doc",
      title: "Replica Failover Doc",
    });

    const ticket = async () =>
      (await c.req("POST", "/api/v1/ws-ticket", { doc_id: document.id })).ticket;

    const docs = Array.from({ length: 6 }, () => new Y.Doc());
    const providers = [];
    let destroying = false;
    for (const d of docs) {
      const p = new WebsocketProvider(`${WS_URL}/ws/docs`, document.id, d, {
        WebSocketPolyfill: WebSocket,
        params: { ticket: await ticket() },
        disableBc: true,
        connect: false,
      });
      let reconnecting = false;
      p.on("status", ({ status }) => {
        if (status !== "disconnected" || destroying || reconnecting) return;
        // Stop stale-ticket retries and reconnect with a fresh single-use ticket.
        p.shouldConnect = false;
        reconnecting = true;
        setTimeout(async () => {
          try {
            if (destroying) return;
            p.params = { ticket: await ticket() };
            p.shouldConnect = true;
            p.connect();
          } finally {
            reconnecting = false;
          }
        }, 150);
      });
      p.connect();
      providers.push(p);
    }

    try {
      await waitFor(
        () => providers.every((p) => p.synced),
        10_000,
        "initial sync across 6 clients",
      );

      docs[0].getMap("m").set("beforeKill", "yes");
      await waitFor(
        () => docs.every((d) => d.getMap("m").get("beforeKill") === "yes"),
        5000,
        "beforeKill converged",
      );

      // Kill one api replica mid-session
      const containers = execFileSync("docker", [
        "compose",
        "-f",
        "../../infra/docker-compose.yml",
        "ps",
        "-q",
        "api",
      ])
        .toString()
        .trim()
        .split("\n")
        .filter(Boolean);
      assert.ok(containers.length >= 2, `expected >= 2 api replicas, got ${containers.length}`);
      execFileSync("docker", ["kill", containers[0]]);

      // Give nginx time to close proxied sockets to the killed replica, then ensure all reconnected & synced.
      await new Promise((r) => setTimeout(r, 1500));
      await waitFor(
        () => providers.every((p) => p.wsconnected && p.synced),
        15_000,
        "reconnected after replica kill",
      );

      docs[5].getMap("m").set("afterKill", "still-consistent");
      await waitFor(
        () => docs.every((d) => d.getMap("m").get("afterKill") === "still-consistent"),
        10_000,
        "afterKill converged",
      );
    } finally {
      destroying = true;
      providers.forEach((p) => p.destroy());
      docs.forEach((d) => d.destroy());
    }
  },
);
