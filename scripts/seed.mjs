const API_URL = (process.env.API_URL ?? "http://localhost:8080").replace(/\/$/, "");
const DEMO_EMAIL = process.env.DEMO_EMAIL ?? "demo@tandem.dev";
const DEMO_PASSWORD = process.env.DEMO_PASSWORD ?? "tandem-demo-123";
const DEMO_NAME = process.env.DEMO_NAME ?? "Demo User";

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
    return { ok: res.ok, status: res.status, json };
  }
}

async function main() {
  const client = new ApiClient(API_URL);

  let auth = await client.req("POST", "/api/v1/auth/signup", {
    email: DEMO_EMAIL,
    password: DEMO_PASSWORD,
    name: DEMO_NAME,
  });

  if (auth.status === 409) {
    auth = await client.req("POST", "/api/v1/auth/login", {
      email: DEMO_EMAIL,
      password: DEMO_PASSWORD,
    });
  }
  if (!auth.ok) {
    throw new Error(`Demo auth failed (${auth.status}): ${JSON.stringify(auth.json)}`);
  }

  const wsList = await client.req("GET", "/api/v1/workspaces");
  const existing = wsList.json.workspaces?.find((w) => w.name === "Tandem Demo");
  if (existing) {
    console.log(`Demo workspace already exists: ${existing.id}`);
    console.log(`Login: ${DEMO_EMAIL} / ${DEMO_PASSWORD}`);
    return;
  }

  const ws = await client.req("POST", "/api/v1/workspaces", { name: "Tandem Demo" });
  if (!ws.ok) throw new Error(`Create workspace failed: ${JSON.stringify(ws.json)}`);
  const wsId = ws.json.workspace.id;

  const welcome = await client.req("POST", `/api/v1/workspaces/${wsId}/documents`, {
    type: "doc",
    title: "Welcome to Tandem",
    icon: "🚀",
  });
  await client.req("POST", `/api/v1/workspaces/${wsId}/documents`, {
    type: "doc",
    title: "Realtime Architecture",
    icon: "🧠",
    parent_id: welcome.json.document.id,
  });
  await client.req("POST", `/api/v1/workspaces/${wsId}/documents`, {
    type: "doc",
    title: "Meeting Notes",
    icon: "📝",
  });
  await client.req("POST", `/api/v1/workspaces/${wsId}/documents`, {
    type: "board",
    title: "Product Roadmap",
    icon: "📋",
  });

  await client.req("PUT", `/api/v1/documents/${welcome.json.document.id}/favorite`);

  console.log("Seeded Tandem Demo workspace successfully.");
  console.log(`Workspace ID: ${wsId}`);
  console.log(`Demo login: ${DEMO_EMAIL} / ${DEMO_PASSWORD}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
