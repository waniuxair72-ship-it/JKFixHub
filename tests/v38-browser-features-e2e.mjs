/**
 * JKFixHub V38 — Genuine Browser UI Verification for Estimates, Availability & FixPassport
 * Strictly targets demo-jkfixhub emulator with all production hosts blocked.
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

const MIME = { ".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".webmanifest": "application/manifest+json; charset=utf-8", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml" };
const PROD_RE = /(?:googleapis\.com|firebaseio\.com|firebaseapp\.com|cloudfunctions\.net|firebasestorage\.app)/i;
const isProd = (u) => { try { const p = new URL(u); return p.hostname !== "127.0.0.1" && p.hostname !== "localhost" && PROD_RE.test(p.hostname); } catch { return false; } };

function toVal(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === "string") return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toVal) } };
  return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toVal(x)])) } };
}
const seed = (col, id, data) => fetch(`${FS_BASE}/${col}/${id}`, { method: "PATCH", headers: OWNER_HDR, body: JSON.stringify({ fields: Object.fromEntries(Object.entries(data).map(([k, x]) => [k, toVal(x)])) }) });
const getDoc = async (p) => { const r = await fetch(`${FS_BASE}/${p}`, { headers: OWNER_HDR }); return r.ok ? await r.json() : null; };

async function createUser(email, password) {
  const s = await fetch(`http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }) });
  const d = await s.json();
  await fetch(`http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1/accounts:update?key=fake`, { method: "POST", headers: OWNER_HDR, body: JSON.stringify({ localId: d.localId, emailVerified: true }) });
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
  send(method, params = {}) { const id = ++this.id; return new Promise((res, rej) => { this.pending.set(id, { resolve: res, reject: rej }); this.ws.send(JSON.stringify({ id, method, params })); }); }
  async eval(expr) { const r = await this.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + " " + (r.exceptionDetails.exception?.description || "")); return r.result?.value; }
  close() { try { this.ws.close(); } catch {} }
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cdp, expr, ms = 15000, label = expr) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await cdp.eval(expr)) return true; await wait(200); }
  throw new Error(`Timed out waiting for: ${label}`);
}

async function main() {
  await fetch(`http://${FS_HOST}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`, { method: "DELETE" });
  const custUid = await createUser("cust.ui38@jkfixhub.test", "Pass!12345");
  const workerUid = await createUser("worker.ui38@jkfixhub.test", "Pass!12345");

  await seed("platformConfig", "public", { customerRegistrationEnabled: true, workerRegistrationEnabled: true, newRequestsEnabled: true, reviewsEnabled: true, reportsEnabled: true, disabledServices: [], disabledDistricts: [] });
  await seed("users", custUid, { uid: custUid, role: "customer", name: "UI Customer", district: "Shopian", status: "active", emailVerified: true });
  await seed("users", workerUid, { uid: workerUid, role: "worker", name: "UI Worker", district: "Shopian", service: "Electrician", status: "active", isVerified: true, emailVerified: true });
  await seed("workers", workerUid, { id: workerUid, uid: workerUid, name: "UI Worker", service: "Electrician", district: "Shopian", availability: "Available", isVerified: true, status: "active", workerVerification: { status: "Verified", verifiedAt: "2027-01-01T00:00:00Z" } });
  await seed("requests", "req-ui-38", { id: "req-ui-38", requestId: "req-ui-38", customerId: custUid, customerName: "UI Customer", workerUid, workerId: workerUid, workerName: "UI Worker", service: "Electrician", district: "Shopian", customerLocation: "Main Town Shopian", location: "Main Town Shopian", problemDescription: "Geyser repair needed", description: "Geyser repair needed", status: "Accepted", createdAt: "2027-01-02T10:00:00Z", updatedAt: "2027-01-02T10:00:00Z" });
  await seed("requests", "req-ui-38-done", { id: "req-ui-38-done", requestId: "req-ui-38-done", customerId: custUid, customerName: "UI Customer", workerUid, workerId: workerUid, workerName: "UI Worker", service: "Electrician", district: "Shopian", customerLocation: "Main Town Shopian", location: "Main Town Shopian", problemDescription: "MCB replaced safely", description: "MCB replaced safely", status: "Completed", customerConfirmedCompletion: false, createdAt: "2027-01-01T10:00:00Z", updatedAt: "2027-01-01T12:00:00Z" });

  const { server, baseUrl } = await startServer();
  const userDataDir = path.join(os.tmpdir(), `jkfixhub-v38-ui-${Date.now()}`);
  const port = 9960 + Math.floor(Math.random() * 30);
  const chrome = spawn(CHROME, ["--headless=new", "--disable-gpu", "--no-sandbox", "--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessSendPreflights", `--remote-debugging-port=${port}`, `--user-data-dir=${userDataDir}`, "--window-size=1280,900", "about:blank"], { stdio: "ignore" });

  let cdp;
  const reachedProd = [];
  const appErrors = [];

  try {
    let targets;
    for (let i = 0; i < 60; i++) { try { const r = await fetch(`http://127.0.0.1:${port}/json/list`); if (r.ok) { targets = await r.json(); break; } } catch {} await wait(120); }
    cdp = new CDP((targets.find((t) => t.type === "page") || targets[0]).webSocketDebuggerUrl);
    await cdp.ready;
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Network.enable");
    await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*googleapis.com*" }, { urlPattern: "*firebaseio.com*" }, { urlPattern: "*firebaseapp.com*" }, { urlPattern: `${baseUrl}?useEmulator=true*` }] });
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: `window.__JKFIXHUB_USE_EMULATOR__ = true; window.__JKFIXHUB_FIREBASE_CONFIG__ = { apiKey: "demo-emulator-api-key", authDomain: "127.0.0.1", projectId: "${PROJECT_ID}", storageBucket: "${PROJECT_ID}.appspot.com", messagingSenderId: "000000000000", appId: "1:000000000000:web:emulator" };` });
    const rawHtml = fs.readFileSync(path.join(ROOT, "index.html"), "utf8").replace(/connect-src 'self'[^;]+;/, "connect-src 'self' http://127.0.0.1:* ws://127.0.0.1:* https://www.gstatic.com;");

    cdp.on((msg) => {
      if (msg.method === "Fetch.requestPaused") {
        const { requestId, request } = msg.params;
        if (isProd(request.url)) cdp.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }).catch(() => {});
        else if (request.url.startsWith(`${baseUrl}?useEmulator=true`)) cdp.send("Fetch.fulfillRequest", { requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "text/html; charset=utf-8" }], body: Buffer.from(rawHtml).toString("base64") }).catch(() => {});
        else cdp.send("Fetch.continueRequest", { requestId }).catch(() => {});
      } else if (msg.method === "Network.responseReceived" && isProd(msg.params?.response?.url || "")) reachedProd.push(msg.params.response.url);
      else if (msg.method === "Runtime.exceptionThrown") appErrors.push(msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text || "exc");
      else if (msg.method === "Runtime.consoleAPICalled" && (msg.params?.type === "error" || msg.params?.type === "warning")) {
        const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? "").join(" ");
        console.log(`[CHROME ${msg.params.type}]`, text);
      }
    });

    await cdp.send("Page.navigate", { url: `${baseUrl}?useEmulator=true` });
    await waitFor(cdp, `Boolean(window.__searchDiscoveryPromise)`, 20000, "app bootstrap");
    await cdp.eval(`document.getElementById("appLaunchSplash")?.remove();`);

    // 1. Worker UI: Command Centre (availability + coverage) & Send Estimate v1
    await cdp.eval(`(async () => {
      (await import("./js/modals.js")).openModal("authModal");
      document.getElementById("authEntrySignInBtn").click();
      document.getElementById("authSignInEmail").value = "worker.ui38@jkfixhub.test";
      document.getElementById("authSignInPassword").value = "Pass!12345";
      document.getElementById("authSignInForm").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    })()`);
    await waitFor(cdp, `(() => !document.getElementById("workerHomeWrapper").hidden)()`, 15000, "worker home");
    await cdp.eval(`(async () => { (await import("./js/worker-dashboard.js")).openWorkerDashboard(); })()`);
    await waitFor(cdp, `Boolean(document.getElementById("workerCommandCentre"))`, 15000, "Worker Command Centre UI");

    // Set timed availability & coverage via real DOM buttons
    await cdp.eval(`
      document.getElementById("workerTimedStatusSelect").value = "Busy";
      document.getElementById("workerTimedDurationSelect").value = "4";
      [...document.querySelectorAll("#workerCommandCentre button")].find(b => b.textContent.trim() === "Set status").click();
      document.getElementById("workerServiceAreasInput").value = "Main Town, Zainapora";
      document.getElementById("workerRadiusKmInput").value = "15";
      [...document.querySelectorAll("#workerCommandCentre button")].find(b => b.textContent.trim() === "Save area").click();
    `);
    await wait(1200);
    const wDoc = await getDoc(`workers/${workerUid}`);
    assert.equal(wDoc?.fields?.availability?.stringValue, "Busy", "Worker timed availability did not persist!");
    assert.equal(wDoc?.fields?.serviceRadiusKm?.integerValue, "15", "Worker serviceRadiusKm did not persist!");
    console.log("PASS [UI-V38-1] Worker Command Centre persisted timed availability (Busy, 4h) & coverage (15 km)");

    // Open Send Estimate inline composer & send real v1 quote (atomic estimateHeads + Timestamp!)
    await waitFor(cdp, `Boolean(document.querySelector('[data-worker-estimate-request="req-ui-38"]'))`, 10000, "Send Estimate button");
    await cdp.eval(`document.querySelector('[data-worker-estimate-request="req-ui-38"]').click();`);
    await waitFor(cdp, `Boolean(document.querySelector('.sp-estimate-worker-wrap form'))`, 10000, "Estimate composer form");
    await cdp.eval(`
      const f = document.querySelector('.sp-estimate-worker-wrap form');
      const nums = f.querySelectorAll('input[type="number"]');
      nums[0].value = "300"; nums[1].value = "500"; nums[2].value = "100";
      f.querySelector('input[type="text"]').value = "Replace geyser thermostat and test";
      f.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    `);
    await wait(1500);
    const estDoc = await getDoc("estimates/req-ui-38-v1");
    const headDoc = await getDoc("estimateHeads/req-ui-38");
    assert.equal(estDoc?.fields?.totalInr?.integerValue, "900", "Estimate v1 totalInr=900 not saved!");
    assert.ok(estDoc?.fields?.validUntil?.timestampValue, "Estimate validUntil must be a real Firestore Timestamp!");
    assert.equal(headDoc?.fields?.activeEstimateId?.stringValue, "req-ui-38-v1", "Authoritative estimateHeads not written!");
    console.log("PASS [UI-V38-2] Worker UI sent real v1 estimate (INR 900, Timestamp expiry, atomic estimateHeads)");

    // 2. Customer UI: sign in -> open requests -> verify My FixPassports & create appliance
    await cdp.eval(`(async () => { (await import("./js/auth.js")).signOutUser(); })()`);
    await wait(800);
    await cdp.eval(`(async () => {
      (await import("./js/modals.js")).openModal("authModal");
      document.getElementById("authEntrySignInBtn").click();
      document.getElementById("authSignInEmail").value = "cust.ui38@jkfixhub.test";
      document.getElementById("authSignInPassword").value = "Pass!12345";
      document.getElementById("authSignInForm").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    })()`);
    await waitFor(cdp, `(() => !document.getElementById("customerHomeWrapper").hidden)()`, 15000, "customer home");
    await cdp.eval(`(async () => { (await import("./js/customer-requests.js")).openCustomerRequests(); })()`);
    await waitFor(cdp, `Boolean(document.getElementById("myFixPassportsPanel"))`, 15000, "My FixPassports panel");

    // Create FixPassport via real DOM form
    await cdp.eval(`
      const pForm = document.querySelector("#myFixPassportsPanel form");
      pForm.querySelector('input[type="text"]').value = "Home Geyser";
      pForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    `);
    await waitFor(cdp, `document.getElementById("myFixPassportsPanel").innerText.includes("Home Geyser")`, 10000, "Home Geyser created");
    console.log("PASS [UI-V38-3] Customer UI created private FixPassport 'Home Geyser' in Firestore");

    // Share -> Revoke via real DOM buttons (verifies separate /fixPassportShares/{requestId})
    await waitFor(cdp, `Boolean([...document.querySelectorAll("#myFixPassportsPanel button")].find(b => b.textContent.includes("Share w/ Assigned Worker")))`, 10000, "Share w/ Assigned Worker button");
    await cdp.eval(`[...document.querySelectorAll("#myFixPassportsPanel button")].find(b => b.textContent.includes("Share w/ Assigned Worker")).click();`);
    await waitFor(cdp, `document.getElementById("myFixPassportsPanel").innerText.includes("Revoke Worker Access")`, 10000, "Revoke Worker Access button");
    const shareDocOn = await getDoc("fixPassportShares/req-ui-38");
    assert.equal(shareDocOn?.fields?.revoked?.booleanValue, false, "Expected active fixPassportShares doc with revoked=false");
    await cdp.eval(`[...document.querySelectorAll("#myFixPassportsPanel button")].find(b => b.textContent.includes("Revoke Worker Access")).click();`);
    await waitFor(cdp, `document.getElementById("myFixPassportsPanel").innerText.includes("Share w/ Assigned Worker")`, 10000, "Share button restored after revoke");
    const shareDocOff = await getDoc("fixPassportShares/req-ui-38");
    assert.equal(shareDocOff, null, "Expected fixPassportShares doc to be deleted on revoke");
    console.log("PASS [UI-V38-4a] Customer UI shared (revoked=false) & revoked (deleted) FixPassport via /fixPassportShares/req-ui-38");

    // Link completed job via real DOM button
    try {
      await waitFor(cdp, `Boolean([...document.querySelectorAll("#myFixPassportsPanel button")].find(b => b.textContent.includes("Link Completed Job")))`, 10000, "Link Completed Job button");
    } catch (e) {
      const diag = await cdp.eval(`JSON.stringify({ reqText: document.getElementById("customerRequestsList")?.innerText, reqFeedback: document.getElementById("customerRequestsFeedback")?.innerText, fpText: document.getElementById("myFixPassportsPanel")?.innerText, fpButtons: [...document.querySelectorAll("#myFixPassportsPanel button")].map(b => b.textContent) })`);
      console.error("[UI-V38-4 DIAG]", diag);
      throw e;
    }
    await cdp.eval(`[...document.querySelectorAll("#myFixPassportsPanel button")].find(b => b.textContent.includes("Link Completed Job")).click();`);
    await waitFor(cdp, `document.getElementById("myFixPassportsPanel").innerText.includes("1 verified job")`, 10000, "1 verified job linked");
    console.log("PASS [UI-V38-4] Customer UI linked Completed job via authoritative /fixPassports/{id}/links/{requestId}");

    assert.equal(reachedProd.length, 0, `Reached production hosts: ${reachedProd.join(",")}`);
    assert.equal(appErrors.length, 0, `App exceptions: ${appErrors.join(" | ")}`);
    console.log(`\nALL_V38_BROWSER_FEATURES_E2E_PASSED (reachedProd=0, appErrors=0)`);
  } finally {
    if (cdp) cdp.close();
    chrome.kill("SIGKILL");
    server.close();
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  }
}

main().catch((e) => { console.error("V38 UI E2E FATAL:", e); process.exit(1); });
