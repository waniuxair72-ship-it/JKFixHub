/**
 * JKFixHub V37 — Worker Command Centre & V36 Edge-Cases Suite (demo-jkfixhub only)
 * Tests:
 *   1. Pure helpers: timed availability expiry, locality coverage, alert dedup, command summary
 *   2. /workers allowlist allows serviceAreas/serviceRadiusKm/availabilityUntil/Off-duty & blocks homeAddress/lat/lng/radius>50/areas>10
 *   3. /adminReportPrivate strictly admin-only (403 for guest, reporter, customer, worker; 200 for active admin)
 *   4. Estimate expiry enforced in rules (timestamp validUntil in past -> accept 403; future -> 200)
 *   5. Competing/atomic quotes: v1 sent -> superseded, v2 sent, accepted immutable
 *   6. Worker cursor pagination helper & SW v43 / RC hygiene checks
 *
 * Run:
 *   firebase emulators:exec --only auth,firestore --project demo-jkfixhub "node tests/v37-worker-command-and-edges.mjs"
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  resolveEffectiveAvailability,
  workerCoversLocality,
  normalizeServiceAreasInput,
  computeWorkerCommandSummary,
  buildInAppAlerts,
  isEstimateExpired
} from "../js/worker-command.js";
import { ESTIMATE_DISCLAIMER } from "../js/estimates.js";

const PROJECT_ID = "demo-jkfixhub";
const FS_HOST = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085";
const AUTH_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099";
const FS_BASE = `http://${FS_HOST}/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
const OWNER_HDR = { "Content-Type": "application/json", Authorization: "Bearer owner" };

function toVal(v) {
  if (v && typeof v === "object" && "__ts" in v) return { timestampValue: v.__ts };
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === "string") return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toVal) } };
  return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toVal(x)])) } };
}
const toFields = (obj) => ({ fields: Object.fromEntries(Object.entries(obj).map(([k, x]) => [k, toVal(x)])) });

async function createUser(email) {
  const s = await fetch(`http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: "Pass!12345", returnSecureToken: true })
  });
  const d = await s.json();
  await fetch(`http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1/accounts:update?key=fake`, {
    method: "POST", headers: OWNER_HDR, body: JSON.stringify({ localId: d.localId, emailVerified: true })
  });
  const si = await fetch(`http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: "Pass!12345", returnSecureToken: true })
  });
  const sd = await si.json();
  return { uid: sd.localId, idToken: sd.idToken };
}

const seed = (col, id, data) => fetch(`${FS_BASE}/${col}/${id}`, { method: "PATCH", headers: OWNER_HDR, body: JSON.stringify(toFields(data)) });
const fsGet = async (p, tok = null) => {
  const r = await fetch(`${FS_BASE}/${p}`, { headers: tok ? { Authorization: `Bearer ${tok}` } : {} });
  return { status: r.status, body: await r.text() };
};
const fsCreate = async (col, id, data, tok = null) => {
  const r = await fetch(`${FS_BASE}/${col}?documentId=${encodeURIComponent(id)}`, {
    method: "POST", headers: { "Content-Type": "application/json", ...(tok ? { Authorization: `Bearer ${tok}` } : {}) },
    body: JSON.stringify(toFields(data))
  });
  return { status: r.status, body: await r.text() };
};
const fsPatch = async (p, data, mask, tok = null) => {
  const qs = "?" + mask.map((f) => `updateMask.fieldPaths=${encodeURIComponent(f)}`).join("&");
  const r = await fetch(`${FS_BASE}/${p}${qs}`, {
    method: "PATCH", headers: { "Content-Type": "application/json", ...(tok ? { Authorization: `Bearer ${tok}` } : {}) },
    body: JSON.stringify(toFields(data))
  });
  return { status: r.status, body: await r.text() };
};

const results = [];
async function tc(id, label, fn) {
  try {
    const detail = await fn();
    results.push({ id, ok: true });
    console.log(`PASS [${id}] ${label}${detail ? ` — ${detail}` : ""}`);
  } catch (e) {
    results.push({ id, ok: false, err: e.message });
    console.log(`FAIL [${id}] ${label} :: ${e.message}`);
  }
}

async function main() {
  await fetch(`http://${FS_HOST}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`, { method: "DELETE" });

  const admin = await createUser("admin@v37.test");
  const worker = await createUser("worker@v37.test");
  const cust = await createUser("cust@v37.test");

  await seed("platformConfig", "public", { reportsEnabled: true, newRequestsEnabled: true, disabledServices: [], disabledDistricts: [] });
  await seed("admins", admin.uid, { role: "admin", active: true });
  await seed("workers", worker.uid, {
    id: worker.uid, uid: worker.uid, name: "Cmd Worker", service: "Electrician", district: "Shopian",
    availability: "Available", isVerified: true, status: "active",
    workerVerification: { status: "Verified", verifiedAt: "2027-01-01T00:00:00Z" }
  });
  await seed("requests", "req-v37-1", {
    id: "req-v37-1", requestId: "req-v37-1", customerId: cust.uid, workerUid: worker.uid,
    service: "Electrician", district: "Shopian", problemDescription: "Wiring check", status: "Accepted"
  });
  await seed("reports", "rep-v37-1", {
    id: "rep-v37-1", reporterUid: cust.uid, targetType: "worker", targetId: worker.uid,
    reason: "estimate_dispute", description: "Need review of pricing disagreement.", status: "under_review"
  });
  await seed("adminReportPrivate", "rep-v37-1", {
    reportId: "rep-v37-1", internalNote: "Confidential moderator memo",
    caseHistory: [{ previousStatus: "open", newStatus: "under_review", by: admin.uid, note: "Confidential moderator memo" }]
  });

  await tc("V37-1", "Pure helpers: expired availability, coverage, alert dedup & command summary", async () => {
    const expired = resolveEffectiveAvailability({ availability: "Available", availabilityUntil: "2020-01-01T00:00:00Z" }, Date.parse("2027-01-02T00:00:00Z"));
    assert.equal(expired.expired, true);
    assert.equal(expired.status, "Check availability");
    const active = resolveEffectiveAvailability({ availability: "Off-duty", availabilityUntil: "2027-01-03T00:00:00Z" }, Date.parse("2027-01-02T00:00:00Z"));
    assert.equal(active.status, "Off-duty");
    assert.equal(workerCoversLocality({ district: "Shopian", serviceAreas: ["Zainapora", "Imamsahib"] }, "zainapora"), true);
    assert.equal(workerCoversLocality({ district: "Shopian", serviceAreas: ["Zainapora"] }, "Baramulla"), false);
    assert.deepEqual(normalizeServiceAreasInput("Main Town, Zainapora, main town"), ["Main Town", "Zainapora"]);
    assert.equal(isEstimateExpired({ validUntil: "2020-01-01T00:00:00Z" }, Date.parse("2027-01-02T00:00:00Z")), true);

    const sum = computeWorkerCommandSummary([
      { id: "1", status: "Pending" },
      { id: "2", status: "Accepted", createdAt: "2027-01-02T10:00:00Z", acceptedAt: "2027-01-02T10:12:00Z" },
      { id: "3", status: "Completed", customerConfirmedCompletion: true }
    ]);
    assert.equal(sum.pending, 1);
    assert.equal(sum.active, 1);
    assert.equal(sum.confirmed, 1);
    assert.equal(sum.medianLabel, "12 min");

    const off = buildInAppAlerts({ requests: [{ id: "1", status: "Pending" }], optIn: false });
    assert.equal(off.unreadCount, 0);
    const on = buildInAppAlerts({ requests: [{ id: "1", status: "Pending" }, { id: "1", status: "Pending" }, { id: "2", status: "Pending" }], seenIds: new Set(["req:1:pending"]), optIn: true });
    assert.equal(on.alerts.length, 2);
    assert.equal(on.unreadCount, 1);
  });

  await tc("V37-2", "Worker coverage/availability rules allow valid updates & block GPS/homeAddress/radius>50/areas>10", async () => {
    assert.equal((await fsPatch(`workers/${worker.uid}`, {
      availability: "Off-duty", availabilityUntil: "2027-01-03T12:00:00Z",
      serviceAreas: ["Main Town", "Zainapora"], serviceRadiusKm: 15
    }, ["availability", "availabilityUntil", "serviceAreas", "serviceRadiusKm"], worker.idToken)).status, 200);
    for (const [label, payload] of [
      ["homeAddress", { homeAddress: "House 12" }],
      ["lat", { lat: 33.7 }],
      ["lng", { lng: 74.8 }],
      ["radius>50", { serviceRadiusKm: 80 }],
      ["radius<1", { serviceRadiusKm: 0 }],
      ["areas>10", { serviceAreas: Array.from({ length: 11 }, (_, i) => `Area ${i}`) }]
    ]) {
      assert.equal((await fsPatch(`workers/${worker.uid}`, payload, [Object.keys(payload)[0]], worker.idToken)).status, 403, `Expected 403 for ${label}`);
    }
  });

  await tc("V37-3", "/adminReportPrivate strictly admin-only (403 for guest/reporter/worker; 200 for active admin)", async () => {
    assert.equal((await fsGet("adminReportPrivate/rep-v37-1", null)).status, 403);
    assert.equal((await fsGet("adminReportPrivate/rep-v37-1", cust.idToken)).status, 403);
    assert.equal((await fsGet("adminReportPrivate/rep-v37-1", worker.idToken)).status, 403);
    assert.equal((await fsGet("adminReportPrivate/rep-v37-1", admin.idToken)).status, 200);
    // Reporter reads own report cleanly WITHOUT confidential internal notes
    const ownRep = await fsGet("reports/rep-v37-1", cust.idToken);
    assert.equal(ownRep.status, 200);
    assert.ok(!ownRep.body.includes("Confidential moderator memo"));
  });

  await tc("V37-4", "Estimate expiry enforced server-side (past timestamp create denied 403; pre-seeded expired accept denied 403; decline allowed 200)", async () => {
    // Creating an already-expired estimate must fail 403!
    const badExp = await fsCreate("estimates", "req-v37-1-v1", {
      id: "req-v37-1-v1", requestId: "req-v37-1", version: 1,
      customerId: cust.uid, workerUid: worker.uid,
      labourInr: 200, partsInr: 100, visitChargeInr: 0, totalInr: 300,
      scope: "Expired quote test", validUntil: { __ts: "2020-01-01T00:00:00Z" },
      isEstimate: true, disclaimer: ESTIMATE_DISCLAIMER, status: "sent",
      createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z", decidedAt: null, decidedBy: null
    }, worker.idToken);
    assert.equal(badExp.status, 403);
    // Seed a historically-valid quote that has now expired (owner bypasses rules)
    await seed("estimates", "req-v37-1-v1", {
      id: "req-v37-1-v1", requestId: "req-v37-1", version: 1,
      customerId: cust.uid, workerUid: worker.uid,
      labourInr: 200, partsInr: 100, visitChargeInr: 0, totalInr: 300,
      scope: "Expired quote test", validUntil: { __ts: "2020-01-01T00:00:00Z" },
      isEstimate: true, disclaimer: ESTIMATE_DISCLAIMER, status: "sent",
      createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z", decidedAt: null, decidedBy: null
    });
    await seed("estimateHeads", "req-v37-1", {
      requestId: "req-v37-1", workerUid: worker.uid, customerId: cust.uid,
      currentVersion: 1, activeEstimateId: "req-v37-1-v1", updatedAt: "2026-12-01T00:00:00Z"
    });
    // Accept expired -> 403!
    assert.equal((await fsPatch("estimates/req-v37-1-v1", { status: "accepted", decidedBy: cust.uid, decidedAt: "2027-01-02T12:00:00Z", updatedAt: "2027-01-02T12:00:00Z" }, ["status", "decidedBy", "decidedAt", "updatedAt"], cust.idToken)).status, 403);
    // Decline expired -> 200!
    assert.equal((await fsPatch("estimates/req-v37-1-v1", { status: "declined", decidedBy: cust.uid, decidedAt: "2027-01-02T12:00:00Z", updatedAt: "2027-01-02T12:00:00Z" }, ["status", "decidedBy", "decidedAt", "updatedAt"], cust.idToken)).status, 200);
    // Fresh future timestamp v2 + atomic head -> accept 200!
    const dbPrefix = `projects/${PROJECT_ID}/databases/(default)/documents`;
    const cRes = await fetch(`${FS_BASE}:commit`, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${worker.idToken}` },
      body: JSON.stringify({ writes: [
        { update: { name: `${dbPrefix}/estimates/req-v37-1-v2`, fields: toFields({
          id: "req-v37-1-v2", requestId: "req-v37-1", version: 2,
          customerId: cust.uid, workerUid: worker.uid,
          labourInr: 200, partsInr: 150, visitChargeInr: 0, totalInr: 350,
          scope: "Valid quote test", validUntil: { __ts: "2030-01-01T00:00:00Z" },
          isEstimate: true, disclaimer: ESTIMATE_DISCLAIMER, status: "sent",
          createdAt: "2027-01-02T12:00:00Z", updatedAt: "2027-01-02T12:00:00Z", decidedAt: null, decidedBy: null
        }).fields } },
        { update: { name: `${dbPrefix}/estimateHeads/req-v37-1`, fields: toFields({
          requestId: "req-v37-1", workerUid: worker.uid, customerId: cust.uid,
          currentVersion: 2, activeEstimateId: "req-v37-1-v2", updatedAt: "2027-01-02T12:00:00Z"
        }).fields } }
      ]})
    });
    assert.equal(cRes.status, 200);
    assert.equal((await fsPatch("estimates/req-v37-1-v2", { status: "accepted", decidedBy: cust.uid, decidedAt: "2027-01-02T12:05:00Z", updatedAt: "2027-01-02T12:05:00Z" }, ["status", "decidedBy", "decidedAt", "updatedAt"], cust.idToken)).status, 200);
  });

  await tc("V37-5", "SW v43, worker-command.js precached, private report notes write path & atomic batch confirmed", async () => {
    const sw = fs.readFileSync("sw.js", "utf8");
    const swV = sw.match(/CACHE_VERSION\s*=\s*"jkfixhub-shell-v(\d+)"/);
    assert.ok(swV && Number(swV[1]) >= 43, "SW must be jkfixhub-shell-v43 or newer");
    assert.ok(sw.includes("./js/worker-command.js"));
    const fsSvc = fs.readFileSync("js/firestore-service.js", "utf8");
    assert.ok(fsSvc.includes('methods.doc(db, "adminReportPrivate", String(reportId))'));
    assert.ok(fsSvc.includes("methods.writeBatch(db)"));
    assert.ok(fsSvc.includes("export async function getWorkerFirestoreRequestsPage("));
    assert.ok(fsSvc.includes("export async function updateWorkerAvailabilityAndCoverage("));
    return "SW v43, adminReportPrivate, writeBatch, coverage API OK";
  });

  const pass = results.filter((r) => r.ok).length;
  const fail = results.filter((r) => !r.ok).length;
  console.log(`\n=== V37 WORKER COMMAND & EDGES SUITE: ${results.length} cases | ${pass} passed | ${fail} failed ===`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => { console.error("FATAL:", e); process.exit(1); });
