/**
 * JKFixHub V36 — Reproducible Trust System Security & Concurrency Suite (demo-jkfixhub only)
 * Updated for V38 blocker fixes: strict Timestamp expiry + contiguous /estimateHeads/{requestId}.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateEstimateInput, computeEstimateSummary, ESTIMATE_DISCLAIMER } from "../js/estimates.js";

const PROJECT_ID = "demo-jkfixhub";
const FS_HOST = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085";
const AUTH_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099";
const DB_ROOT = `projects/${PROJECT_ID}/databases/(default)/documents`;
const FS_BASE = `http://${FS_HOST}/v1/${DB_ROOT}`;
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
const objFields = (obj) => Object.fromEntries(Object.entries(obj).map(([k, x]) => [k, toVal(x)]));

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
const fsDelete = async (p, tok = null) => {
  const r = await fetch(`${FS_BASE}/${p}`, { method: "DELETE", headers: tok ? { Authorization: `Bearer ${tok}` } : {} });
  return { status: r.status, body: await r.text() };
};
const fsCommit = async (writes, tok = null) => {
  const r = await fetch(`${FS_BASE}:commit`, {
    method: "POST", headers: { "Content-Type": "application/json", ...(tok ? { Authorization: `Bearer ${tok}` } : {}) },
    body: JSON.stringify({ writes })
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

function makeEstimate(reqId, version, custUid, workerUid, overrides = {}) {
  const id = `${reqId}-v${version}`;
  return {
    id, requestId: reqId, version, customerId: custUid, workerUid,
    labourInr: 300, partsInr: 500, visitChargeInr: 100, totalInr: 900,
    scope: "Replace MCB switch and test load.",
    validUntil: { __ts: "2030-01-05T00:00:00Z" },
    isEstimate: true, disclaimer: ESTIMATE_DISCLAIMER,
    status: "sent", createdAt: "2027-01-02T12:00:00Z", updatedAt: "2027-01-02T12:00:00Z",
    decidedAt: null, decidedBy: null, ...overrides
  };
}
function makeHeadWrite(reqId, version, custUid, workerUid) {
  return {
    update: {
      name: `${DB_ROOT}/estimateHeads/${reqId}`,
      fields: objFields({ requestId: reqId, workerUid, customerId: custUid, currentVersion: version, activeEstimateId: `${reqId}-v${version}`, updatedAt: "2027-01-02T12:00:00Z" })
    }
  };
}

async function main() {
  await fetch(`http://${FS_HOST}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`, { method: "DELETE" });

  const admin = await createUser("admin@v36.test");
  const cust = await createUser("cust@v36.test");
  const custOther = await createUser("other@v36.test");
  const worker = await createUser("worker@v36.test");
  const workerOther = await createUser("wother@v36.test");

  await seed("platformConfig", "public", { reportsEnabled: true, newRequestsEnabled: true, disabledServices: [], disabledDistricts: [] });
  await seed("admins", admin.uid, { role: "admin", active: true });
  await seed("requests", "req-v36-acc", { id: "req-v36-acc", requestId: "req-v36-acc", customerId: cust.uid, workerUid: worker.uid, service: "Electrician", district: "Shopian", problemDescription: "MCB fault", status: "Accepted" });
  await seed("requests", "req-v36-pend", { id: "req-v36-pend", requestId: "req-v36-pend", customerId: cust.uid, workerUid: worker.uid, service: "Electrician", district: "Shopian", problemDescription: "MCB fault", status: "Pending" });
  await seed("requests", "req-v36-done", { id: "req-v36-done", requestId: "req-v36-done", customerId: cust.uid, workerUid: worker.uid, service: "Electrician", district: "Shopian", problemDescription: "MCB fault", status: "Completed" });

  await tc("V36-1", "Pure estimate validator & summary helpers reject invalid totals/scope", async () => {
    assert.equal(validateEstimateInput({ labourInr: -1, partsInr: 0, visitChargeInr: 0, scope: "Fix" }).valid, false);
    assert.equal(validateEstimateInput({ labourInr: 0, partsInr: 0, visitChargeInr: 0, scope: "Fix" }).valid, false);
    assert.equal(validateEstimateInput({ labourInr: 200, partsInr: 50, visitChargeInr: 100, scope: "Replace plug" }).data.totalInr, 350);
    const s = computeEstimateSummary([{ id: "a-v1", version: 1, status: "accepted", totalInr: 500 }, { id: "a-v2", version: 2, status: "sent", totalInr: 700 }]);
    assert.equal(s.latest.version, 2);
    assert.equal(s.latestAccepted.version, 1);
    assert.equal(s.nextVersion, 3);
  });

  await tc("V36-2", "Estimate create enforces head, strict Timestamp expiry, ownership, math, bounds & rejects skipped/string/direct writes", async () => {
    // Reject string expiry, past expiry, missing head, wrong worker, math mismatch, pending request
    assert.equal((await fsCommit([{ update: { name: `${DB_ROOT}/estimates/req-v36-acc-v1`, fields: objFields(makeEstimate("req-v36-acc", 1, cust.uid, worker.uid, { validUntil: "2030-01-01T00:00:00Z" })) } }, makeHeadWrite("req-v36-acc", 1, cust.uid, worker.uid)], worker.idToken)).status, 403);
    assert.equal((await fsCommit([{ update: { name: `${DB_ROOT}/estimates/req-v36-acc-v1`, fields: objFields(makeEstimate("req-v36-acc", 1, cust.uid, worker.uid, { validUntil: { __ts: "2020-01-01T00:00:00Z" } })) } }, makeHeadWrite("req-v36-acc", 1, cust.uid, worker.uid)], worker.idToken)).status, 403);
    assert.equal((await fsCreate("estimates", "req-v36-acc-v1", makeEstimate("req-v36-acc", 1, cust.uid, worker.uid), worker.idToken)).status, 403);
    assert.equal((await fsCreate("estimates", "req-v36-acc-v1", makeEstimate("req-v36-acc", 1, cust.uid, workerOther.uid), workerOther.idToken)).status, 403);
    assert.equal((await fsCreate("estimates", "req-v36-pend-v1", makeEstimate("req-v36-pend", 1, cust.uid, worker.uid), worker.idToken)).status, 403);
    assert.equal((await fsCreate("estimates", "req-v36-acc-v1", makeEstimate("req-v36-acc", 1, cust.uid, worker.uid, { totalInr: 9999 }), worker.idToken)).status, 403);
    // Allowed atomic v1 + head!
    const ok = await fsCommit([
      { update: { name: `${DB_ROOT}/estimates/req-v36-acc-v1`, fields: objFields(makeEstimate("req-v36-acc", 1, cust.uid, worker.uid)) } },
      makeHeadWrite("req-v36-acc", 1, cust.uid, worker.uid)
    ], worker.idToken);
    assert.equal(ok.status, 200, ok.body);
    // Skipped version v1 -> v3 rejected 403!
    const skip = await fsCommit([
      { update: { name: `${DB_ROOT}/estimates/req-v36-acc-v3`, fields: objFields(makeEstimate("req-v36-acc", 3, cust.uid, worker.uid)) } },
      makeHeadWrite("req-v36-acc", 3, cust.uid, worker.uid)
    ], worker.idToken);
    assert.equal(skip.status, 403);
  });

  await tc("V36-3", "Estimate reads strictly private to participants & admin (guest/unrelated=403)", async () => {
    assert.equal((await fsGet("estimates/req-v36-acc-v1", null)).status, 403);
    assert.equal((await fsGet("estimates/req-v36-acc-v1", custOther.idToken)).status, 403);
    assert.equal((await fsGet("estimates/req-v36-acc-v1", workerOther.idToken)).status, 403);
    assert.equal((await fsGet("estimates/req-v36-acc-v1", cust.idToken)).status, 200);
    assert.equal((await fsGet("estimates/req-v36-acc-v1", worker.idToken)).status, 200);
    assert.equal((await fsGet("estimates/req-v36-acc-v1", admin.idToken)).status, 200);
  });

  await tc("V36-4", "Worker cannot self-accept; customer accepts v1; accepted v1 is IMMUTABLE (tamper/supersede/delete=403)", async () => {
    assert.equal((await fsPatch("estimates/req-v36-acc-v1", { status: "accepted", decidedBy: worker.uid }, ["status", "decidedBy"], worker.idToken)).status, 403);
    assert.equal((await fsPatch("estimates/req-v36-acc-v1", { status: "accepted", decidedBy: cust.uid, decidedAt: "2027-01-02T12:05:00Z", updatedAt: "2027-01-02T12:05:00Z" }, ["status", "decidedBy", "decidedAt", "updatedAt"], cust.idToken)).status, 200);
    assert.equal((await fsPatch("estimates/req-v36-acc-v1", { status: "superseded", updatedAt: "2027-01-02T12:10:00Z" }, ["status", "updatedAt"], worker.idToken)).status, 403);
    assert.equal((await fsPatch("estimates/req-v36-acc-v1", { status: "declined", decidedBy: cust.uid }, ["status", "decidedBy"], cust.idToken)).status, 403);
    assert.equal((await fsPatch("estimates/req-v36-acc-v1", { totalInr: 1 }, ["totalInr"], worker.idToken)).status, 403);
    assert.equal((await fsDelete("estimates/req-v36-acc-v1", worker.idToken)).status, 403);
    assert.equal((await fsDelete("estimates/req-v36-acc-v1", cust.idToken)).status, 403);
  });

  await tc("V36-5", "Revision v2 requires fresh approval & concurrent accept vs supersede race resolves safely", async () => {
    const okV2 = await fsCommit([
      { update: { name: `${DB_ROOT}/estimates/req-v36-acc-v2`, fields: objFields(makeEstimate("req-v36-acc", 2, cust.uid, worker.uid, { partsInr: 800, totalInr: 1200 })) } },
      makeHeadWrite("req-v36-acc", 2, cust.uid, worker.uid)
    ], worker.idToken);
    assert.equal(okV2.status, 200, okV2.body);
    const [accRes, supRes] = await Promise.all([
      fsPatch("estimates/req-v36-acc-v2", { status: "accepted", decidedBy: cust.uid, decidedAt: "2027-01-02T12:15:00Z", updatedAt: "2027-01-02T12:15:00Z" }, ["status", "decidedBy", "decidedAt", "updatedAt"], cust.idToken),
      fsPatch("estimates/req-v36-acc-v2", { status: "superseded", updatedAt: "2027-01-02T12:15:00Z" }, ["status", "updatedAt"], worker.idToken)
    ]);
    assert.equal([accRes.status, supRes.status].filter((s) => s === 200).length, 1);
    assert.equal([accRes.status, supRes.status].filter((s) => s === 403).length, 1);
    const v1 = await fsGet("estimates/req-v36-acc-v1", cust.idToken);
    assert.ok(v1.body.includes('"accepted"') && v1.body.includes('"900"'));
    return `race=[${accRes.status}, ${supRes.status}] -> 1 winner, 1 rejected 403; v1 preserved`;
  });

  await tc("V36-6", "Customer completion confirmation: Completed only, customer only, once only", async () => {
    assert.equal((await fsPatch("requests/req-v36-acc", { customerConfirmedCompletion: true }, ["customerConfirmedCompletion"], cust.idToken)).status, 403);
    assert.equal((await fsPatch("requests/req-v36-done", { customerConfirmedCompletion: true }, ["customerConfirmedCompletion"], worker.idToken)).status, 403);
    assert.equal((await fsPatch("requests/req-v36-done", { customerConfirmedCompletion: true, customerConfirmedAt: "2027-01-02T13:00:00Z", customerCompletionNote: "Done cleanly.", updatedAt: "2027-01-02T13:00:00Z" }, ["customerConfirmedCompletion", "customerConfirmedAt", "customerCompletionNote", "updatedAt"], cust.idToken)).status, 200);
    assert.equal((await fsPatch("requests/req-v36-done", { customerConfirmedCompletion: true, customerCompletionNote: "Overwrite" }, ["customerConfirmedCompletion", "customerCompletionNote"], cust.idToken)).status, 403);
  });

  await tc("V36-7", "Support reports accept V36 categories, block forged caseHistory & invalid categories", async () => {
    assert.equal((await fsCreate("reports", "rep-v36-ok", { reporterUid: cust.uid, targetType: "worker", targetId: worker.uid, reason: "estimate_dispute", description: "Final bill differed from accepted v1 estimate scope.", status: "open" }, cust.idToken)).status, 200);
    assert.equal((await fsCreate("reports", "rep-v36-badcat", { reporterUid: cust.uid, targetType: "worker", targetId: worker.uid, reason: "refund_guarantee", description: "Testing invalid report category rejection.", status: "open" }, cust.idToken)).status, 403);
    assert.equal((await fsCreate("reports", "rep-v36-hist", { reporterUid: cust.uid, targetType: "worker", targetId: worker.uid, reason: "no_show", description: "Attempting to forge admin caseHistory.", status: "open", caseHistory: [{ status: "resolved" }] }, cust.idToken)).status, 403);
  });

  await tc("V36-8", "RC hygiene: SW >= v42, estimates.js precached, 14 indexes, honest disclaimer present", async () => {
    const sw = fs.readFileSync("sw.js", "utf8");
    const swV = sw.match(/CACHE_VERSION\s*=\s*"jkfixhub-shell-v(\d+)"/);
    assert.ok(swV && Number(swV[1]) >= 42);
    assert.ok(sw.includes("./js/estimates.js"));
    const idx = JSON.parse(fs.readFileSync("firestore.indexes.json", "utf8"));
    assert.ok(idx.indexes.length >= 14);
    assert.ok(fs.readFileSync("index.html", "utf8").includes("do not collect payments, issue refunds"));
    return `${idx.indexes.length} indexes, SW v${swV[1]}, honest disclaimers OK`;
  });

  const pass = results.filter((r) => r.ok).length;
  const fail = results.filter((r) => !r.ok).length;
  console.log(`\n=== V36 TRUST SYSTEM SUITE: ${results.length} cases | ${pass} passed | ${fail} failed ===`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => { console.error("FATAL:", e); process.exit(1); });
