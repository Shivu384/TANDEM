import assert from "node:assert/strict";
import { test } from "node:test";
import WebSocket from "ws";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";

const API_URL = process.env.API_URL ?? "http://localhost:8080";
const WS_URL = process.env.WS_URL ?? "ws://localhost:8080";

class CookieClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookies = new Map();
  }

  _storeCookies(res) {
    const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const raw of setCookies) {
      const [pair] = raw.split(";");
      const eq = pair.indexOf("=");
      if (eq === -1) continue;
      const name = pair.slice(0, eq).trim();
      const val = pair.slice(eq + 1).trim();
      if (!val || /max-age=0/i.test(raw)) {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, val);
      }
    }
  }

  async req(method, path, body) {
    const headers = {};
    if (this.cookies.size > 0) {
      headers["Cookie"] = [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (method !== "GET" && method !== "HEAD" && this.cookies.has("tandem_csrf")) {
      headers["X-CSRF-Token"] = this.cookies.get("tandem_csrf");
    }
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    this._storeCookies(res);
    const json = await res.json();
    if (!res.ok) {
      throw new Error(`${method} ${path} failed (${res.status}): ${JSON.stringify(json)}`);
    }
    return json;
  }
}

async function waitFor(predicate, timeoutMs = 5000, label = "condition") {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function getTicket(client, docId) {
  const res = await client.req("POST", "/api/v1/ws-ticket", { doc_id: docId });
  return res.ticket;
}

function connectProvider(doc, docId, ticket) {
  const provider = new WebsocketProvider(`${WS_URL}/ws/docs`, docId, doc, {
    WebSocketPolyfill: WebSocket,
    params: { ticket },
    disableBc: true,
    connect: true,
  });
  return provider;
}

test("real Yjs + y-websocket harness against Tandem Go relay", async (t) => {
  const runId = Date.now();
  const owner = new CookieClient(API_URL);
  const viewer = new CookieClient(API_URL);

  await owner.req("POST", "/api/v1/auth/signup", {
    email: `rt-owner-${runId}@example.com`,
    password: "strongpassword123",
    name: "RT Owner",
  });
  await viewer.req("POST", "/api/v1/auth/signup", {
    email: `rt-viewer-${runId}@example.com`,
    password: "strongpassword123",
    name: "RT Viewer",
  });

  const wsRes = await owner.req("POST", "/api/v1/workspaces", { name: `Harness ${runId}` });
  const workspaceId = wsRes.workspace.id;

  const inv = await owner.req("POST", `/api/v1/workspaces/${workspaceId}/invites`, {
    email: `rt-viewer-${runId}@example.com`,
    role: "viewer",
  });
  await viewer.req("POST", `/api/v1/invites/${inv.token}/accept`);

  const docRes = await owner.req("POST", `/api/v1/workspaces/${workspaceId}/documents`, {
    type: "doc",
    title: "Harness Doc",
  });
  const docId = docRes.document.id;

  await t.test("two clients converge and awareness removal is sent on disconnect", async () => {
    const docA = new Y.Doc();
    const docB = new Y.Doc();

    const pA = connectProvider(docA, docId, await getTicket(owner, docId));
    const pB = connectProvider(docB, docId, await getTicket(owner, docId));

    try {
      await waitFor(() => pA.synced && pB.synced, 5000, "both providers synced");

      pB.awareness.setLocalStateField("user", { name: "Client B", color: "#3b82f6" });
      await waitFor(
        () => [...pA.awareness.getStates().values()].some((s) => s.user?.name === "Client B"),
        5000,
        "Client A sees Client B awareness",
      );

      // Concurrent edits on separate keys and shared text
      docA.getMap("meta").set("fromA", "hello");
      docB.getMap("meta").set("fromB", "world");
      docA.getText("content").insert(0, "Alpha ");
      docB.getText("content").insert(0, "Beta ");

      await waitFor(
        () =>
          docA.getMap("meta").get("fromB") === "world" &&
          docB.getMap("meta").get("fromA") === "hello" &&
          docA.getText("content").toString() === docB.getText("content").toString(),
        5000,
        "documents converged",
      );

      // Disconnect B -> A must receive awareness removal
      pB.disconnect();
      await waitFor(
        () => ![...pA.awareness.getStates().values()].some((s) => s.user?.name === "Client B"),
        5000,
        "Client B awareness removed on disconnect",
      );
    } finally {
      pA.destroy();
      pB.destroy();
      docA.destroy();
      docB.destroy();
    }
  });

  await t.test("client editing while disconnected merges on reconnect", async () => {
    const docOnline = new Y.Doc();
    const docOffline = new Y.Doc();

    const pOnline = connectProvider(docOnline, docId, await getTicket(owner, docId));
    const pOffline = connectProvider(docOffline, docId, await getTicket(owner, docId));

    try {
      await waitFor(() => pOnline.synced && pOffline.synced, 5000, "initial sync");

      // Disconnect second client and make offline edit (with a fresh single-use ticket on reconnect!)
      pOffline.disconnect();
      await waitFor(() => !pOffline.wsconnected, 3000, "offline disconnected");

      docOffline.getMap("meta").set("offlineEdit", "preserved-after-reconnect");
      docOnline.getMap("meta").set("onlineEdit", "made-while-peer-offline");

      // Reconnect using a fresh ticket (single-use ticket semantics)
      pOffline.params = { ticket: await getTicket(owner, docId) };
      pOffline.connect();

      await waitFor(
        () =>
          docOnline.getMap("meta").get("offlineEdit") === "preserved-after-reconnect" &&
          docOffline.getMap("meta").get("onlineEdit") === "made-while-peer-offline",
        5000,
        "offline and online edits merged",
      );
    } finally {
      pOnline.destroy();
      pOffline.destroy();
      docOnline.destroy();
      docOffline.destroy();
    }
  });

  await t.test("new client loads full state from server", async () => {
    const docNew = new Y.Doc();
    const pNew = connectProvider(docNew, docId, await getTicket(owner, docId));

    try {
      await waitFor(() => pNew.synced, 5000, "new client synced");
      assert.equal(docNew.getMap("meta").get("fromA"), "hello");
      assert.equal(docNew.getMap("meta").get("fromB"), "world");
      assert.equal(docNew.getMap("meta").get("offlineEdit"), "preserved-after-reconnect");
      assert.equal(docNew.getMap("meta").get("onlineEdit"), "made-while-peer-offline");
    } finally {
      pNew.destroy();
      docNew.destroy();
    }
  });

  await t.test("viewer update is rejected and not propagated or persisted", async () => {
    const docOwner = new Y.Doc();
    const docViewer = new Y.Doc();

    const pOwner = connectProvider(docOwner, docId, await getTicket(owner, docId));
    const pViewer = connectProvider(docViewer, docId, await getTicket(viewer, docId));

    try {
      await waitFor(() => pOwner.synced && pViewer.synced, 5000, "owner & viewer synced");

      // Viewer attempts illegal mutation
      docViewer.getMap("meta").set("hackedByViewer", "nope");
      // Owner performs a valid update after to ensure WS ordering flush
      await new Promise((r) => setTimeout(r, 150));
      docOwner.getMap("meta").set("ownerCheck", "ok");

      await waitFor(() => docViewer.getMap("meta").get("ownerCheck") === "ok", 5000, "owner check");
      assert.equal(docOwner.getMap("meta").get("hackedByViewer"), undefined);

      // Fresh client must also not see viewer's rejected update
      const docVerify = new Y.Doc();
      const pVerify = connectProvider(docVerify, docId, await getTicket(owner, docId));
      try {
        await waitFor(() => pVerify.synced, 5000, "verify client synced");
        assert.equal(docVerify.getMap("meta").get("hackedByViewer"), undefined);
        assert.equal(docVerify.getMap("meta").get("ownerCheck"), "ok");
      } finally {
        pVerify.destroy();
        docVerify.destroy();
      }
    } finally {
      pOwner.destroy();
      pViewer.destroy();
      docOwner.destroy();
      docViewer.destroy();
    }
  });
});
