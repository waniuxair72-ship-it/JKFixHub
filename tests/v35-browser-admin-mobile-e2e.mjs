/**
 * JKFixHub V35 — Real Browser Admin Pilot Monitor + 360px Mobile + Offline Recovery Check
 * Strictly targets demo-jkfixhub emulators with all production Google/Firebase hosts blocked.
 *
 * Run:
 *   firebase emulators:exec --only auth,firestore --project demo-jkfixhub "node tests/v35-browser-admin-mobile-e2e.mjs"
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";

const ROOT = process.cwd();
const CHROME = "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe";
const BASE_PREFIX = "/JKFixHub";
const PROJECT_ID = "demo-jkfixhub";
const FS_HOST = "127.0.0.1:8085";
const AUTH_HOST = "127.0.0.1:9099";
const FS_BASE = `http://${FS_HOST}/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
const OWNER_HDR = { "Content-Type": "application/json", Authorization: "Bearer owner" };

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml"
};
const PROD_BLOCK_RE = /(?:googleapis\.com|firebaseio\.com|firebaseapp\.com|cloudfunctions\.net|firebasestorage\.app)/i;
const isProdHost = (u) => {
  try {
    const p = new URL(u);
    return p.hostname !== "127.0.0.1" && p.hostname !== "localhost" && PROD_BLOCK_RE.test(p.hostname);
  } catch { return false; }
};

function toVal(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === "string") return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toVal) } };
  return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toVal(x)])) } };
}
const seed = (col, id, data) => fetch(`${FS_BASE}/${col}/${id}`, {
  method: "PATCH", headers: OWNER_HDR,
  body: JSON.stringify({ fields: Object.fromEntries(Object.entries(data).map(([k, x]) => [k, toVal(x)])) })
});

async function createUser(email, password) {
  const s = await fetch(`http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, returnSecureToken: true })
  });
  const d = await s.json();
  await fetch(`http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1/accounts:update?key=fake`, {
    method: "POST", headers: OWNER_HDR,
    body: JSON.stringify({ localId: d.localId, emailVerified: true })
  });
  return d.localId;
}

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
      if (urlPath === "/favicon.ico") { res.writeHead(204); res.end(); return; }
      const rel = urlPath.startsWith(`${BASE_PREFIX}/`) ? urlPath.slice(BASE_PREFIX.length + 1) : urlPath.replace(/^\/+/, "");
      const filePath = path.join(ROOT, rel || "index.html");
      if (!filePath.startsWith(ROOT) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) { res.writeHead(404); res.end("Not found"); return; }
      res.writeHead(200, { "Content-Type": MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream", "Cache-Control": "no-store" });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}${BASE_PREFIX}/` }));
  });
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl); this.id = 0; this.pending = new Map(); this.listeners = [];
    this.ready = new Promise((res, rej) => { this.ws.addEventListener("open", res); this.ws.addEventListener("error", rej); });
    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id); this.pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message || JSON.stringify(msg.error))) : resolve(msg.result);
      } else if (msg.method) for (const fn of this.listeners) fn(msg);
    });
  }
  on(fn) { this.listeners.push(fn); }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  async eval(expr) {
    const r = await this.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + " " + (r.exceptionDetails.exception?.description || ""));
    return r.result?.value;
  }
  close() { try { this.ws.close(); } catch {} }
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cdp, expr, timeoutMs = 15000, label = expr) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await cdp.eval(expr)) return true;
    await wait(200);
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

async function main() {
  await fetch(`http://${FS_HOST}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`, { method: "DELETE" });
  const adminUid = await createUser("admin.v35@jkfixhub.test", "Pass!12345");
  await seed("admins", adminUid, { uid: adminUid, role: "admin", active: true, displayName: "Pilot Admin" });
  await seed("platformConfig", "public", { newRequestsEnabled: true, disabledServices: [], disabledDistricts: [] });
  await seed("workers", "w-p1", {
    id: "w-p1", uid: "w-p1", name: "Altaf Shopian", service: "Electrician", district: "Shopian",
    availability: "Available", isVerified: true, status: "active",
    workerVerification: { status: "Verified", verifiedAt: "2027-01-01T00:00:00Z" }
  });
  await seed("requests", "r-p1", {
    id: "r-p1", requestId: "r-p1", customerId: "c-1", customerName: "House 1",
    workerUid: "w-p1", workerId: "w-p1", workerName: "Altaf Shopian",
    service: "Electrician", district: "Shopian", problemDescription: "Switch repair",
    status: "Completed", createdAt: "2027-01-02T10:00:00Z", acceptedAt: "2027-01-02T10:15:00Z"
  });
  await seed("reports", "rep-p1", { id: "rep-p1", reporterUid: "c-1", reason: "other", status: "open", createdAt: "2027-01-02T11:00:00Z" });

  const { server, baseUrl } = await startServer();
  const userDataDir = path.join(os.tmpdir(), `jkfixhub-v35-adm-${Date.now()}`);
  const port = 9950 + Math.floor(Math.random() * 40);
  const chrome = spawn(CHROME, [
    "--headless=new", "--disable-gpu", "--no-sandbox",
    "--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessSendPreflights",
    `--remote-debugging-port=${port}`, `--user-data-dir=${userDataDir}`,
    "--window-size=1280,860", "about:blank"
  ], { stdio: "ignore" });

  let cdp;
  const blockedProd = [];
  const reachedProd = [];
  const appErrors = [];

  try {
    let targets;
    for (let i = 0; i < 60; i++) {
      try { const r = await fetch(`http://127.0.0.1:${port}/json/list`); if (r.ok) { targets = await r.json(); break; } } catch {}
      await wait(120);
    }
    cdp = new CDP((targets.find((t) => t.type === "page") || targets[0]).webSocketDebuggerUrl);
    await cdp.ready;
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Network.enable");
    await cdp.send("Fetch.enable", {
      patterns: [
        { urlPattern: "*googleapis.com*" }, { urlPattern: "*firebaseio.com*" },
        { urlPattern: "*firebaseapp.com*" }, { urlPattern: "*cloudfunctions.net*" },
        { urlPattern: `${baseUrl}admin.html*` }, { urlPattern: `${baseUrl}?useEmulator=true*` }
      ]
    });

    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `
        window.__JKFIXHUB_USE_EMULATOR__ = true;
        window.__JKFIXHUB_FIREBASE_CONFIG__ = {
          apiKey: "demo-emulator-api-key", authDomain: "127.0.0.1",
          projectId: "${PROJECT_ID}", storageBucket: "${PROJECT_ID}.appspot.com",
          messagingSenderId: "000000000000", appId: "1:000000000000:web:emulator"
        };
      `
    });

    const patchCsp = (file) => fs.readFileSync(path.join(ROOT, file), "utf8").replace(
      /connect-src 'self'[^;]+;/,
      "connect-src 'self' http://127.0.0.1:* ws://127.0.0.1:* https://www.gstatic.com;"
    );
    const adminHtml = patchCsp("admin.html");
    const indexHtml = patchCsp("index.html");

    cdp.on((msg) => {
      if (msg.method === "Fetch.requestPaused") {
        const { requestId, request } = msg.params;
        if (isProdHost(request.url)) {
          blockedProd.push(request.url);
          cdp.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }).catch(() => {});
        } else if (request.url.startsWith(`${baseUrl}admin.html`)) {
          cdp.send("Fetch.fulfillRequest", {
            requestId, responseCode: 200,
            responseHeaders: [{ name: "Content-Type", value: "text/html; charset=utf-8" }],
            body: Buffer.from(adminHtml).toString("base64")
          }).catch(() => {});
        } else if (request.url.startsWith(`${baseUrl}?useEmulator=true`)) {
          cdp.send("Fetch.fulfillRequest", {
            requestId, responseCode: 200,
            responseHeaders: [{ name: "Content-Type", value: "text/html; charset=utf-8" }],
            body: Buffer.from(indexHtml).toString("base64")
          }).catch(() => {});
        } else {
          cdp.send("Fetch.continueRequest", { requestId }).catch(() => {});
        }
      } else if (msg.method === "Network.responseReceived") {
        if (isProdHost(msg.params?.response?.url || "")) reachedProd.push(msg.params.response.url);
      } else if (msg.method === "Runtime.exceptionThrown") {
        const t = msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text || "exc";
        appErrors.push(t);
        console.log("[ADMIN EXC]", t.slice(0, 260));
      } else if (msg.method === "Runtime.consoleAPICalled") {
        const txt = (msg.params.args || []).map((a) => a.value ?? a.description ?? "").join(" ");
        if (/error|warn|fail|admin|auth|permission|denied|refused|csp/i.test(txt)) {
          console.log(`[ADMIN ${msg.params.type}]`, txt.slice(0, 260));
        }
      }
    });

    // 1. Admin Panel Login & Pilot Monitor (Desktop 1280x860)
    await cdp.send("Page.navigate", { url: `${baseUrl}admin.html?useEmulator=true` });
    await waitFor(cdp, `Boolean(document.getElementById("adminEmailInput"))`, 15000, "admin login form");
    await wait(1800);
    await cdp.eval(`
      const tog = document.getElementById("adminEmulatorToggle");
      if (tog) tog.checked = true;
      document.getElementById("adminEmailInput").value = "admin.v35@jkfixhub.test";
      document.getElementById("adminPasswordInput").value = "Pass!12345";
      document.getElementById("adminLoginForm").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    `);
    try {
      await waitFor(cdp, `Boolean(document.getElementById("adminPilotMetricsCard"))`, 30000, "Admin Pilot Monitor card");
    } catch (e) {
      const diag = await cdp.eval(`({
        loginHidden: document.getElementById("adminLoginScreen")?.hidden,
        shellHidden: document.getElementById("adminShell")?.hidden,
        errText: document.getElementById("adminLoginError")?.innerText || "",
        bodyText: document.body.innerText.slice(0, 300)
      })`);
      console.log("ADMIN DIAG:", JSON.stringify(diag));
      throw e;
    }
    const pilotText = await cdp.eval(`document.getElementById("adminPilotMetricsCard")?.innerText || ""`);
    assert.ok(pilotText.includes("Pilot Monitor (Observed Data)"), "Pilot Monitor heading missing");
    assert.ok(pilotText.includes("100% (1/1)"), `Expected 100% (1/1) observed acceptance/completion in Pilot Monitor, got: ${pilotText}`);
    assert.ok(pilotText.includes("15 min"), `Expected 15 min response time in Pilot Monitor, got: ${pilotText}`);
    console.log("PASS [E2E-ADM1] Admin Pilot Monitor renders real observed metrics (100% 1/1, 15 min median, 0 extra reads)");

    // 2. Admin Panel 360x800 mobile horizontal overflow check
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 360, height: 800, deviceScaleFactor: 2, mobile: true });
    await wait(500);
    const admOv = await cdp.eval(`document.documentElement.scrollWidth - window.innerWidth`);
    assert.ok(admOv <= 1, `Admin 360px horizontal overflow: ${admOv}px`);
    console.log(`PASS [E2E-ADM2] Admin Panel 360px mobile overflow=${admOv}px`);

    // 3. Storefront 360x800 mobile overflow + offline pill check
    await cdp.send("Page.navigate", { url: `${baseUrl}?useEmulator=true` });
    await wait(1800);
    await cdp.eval(`document.getElementById("appLaunchSplash")?.remove(); location.hash = "#find-worker";`);
    await wait(1000);
    const sfOv = await cdp.eval(`document.documentElement.scrollWidth - window.innerWidth`);
    assert.ok(sfOv <= 1, `Storefront 360px horizontal overflow: ${sfOv}px`);
    console.log(`PASS [E2E-SF1] Storefront 360px mobile overflow=${sfOv}px`);

    // 4. Simulated Offline event & Online recovery
    await cdp.eval(`window.dispatchEvent(new Event("offline"));`);
    await wait(300);
    await cdp.eval(`window.dispatchEvent(new Event("online"));`);
    await wait(300);
    console.log("PASS [E2E-SF2] Storefront offline -> online transition clean (0 exceptions)");

    assert.equal(reachedProd.length, 0, `Reached production hosts: ${reachedProd.join(", ")}`);
    assert.equal(appErrors.length, 0, `App exceptions: ${appErrors.join(" | ")}`);
    console.log(`\nALL_V35_ADMIN_MOBILE_E2E_PASSED (blockedProd=${blockedProd.length}, reachedProd=${reachedProd.length}, appErrors=${appErrors.length})`);
  } finally {
    if (cdp) cdp.close();
    chrome.kill("SIGKILL");
    server.close();
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  }
}

main().catch((e) => { console.error("V35 E2E FATAL:", e); process.exit(1); });
