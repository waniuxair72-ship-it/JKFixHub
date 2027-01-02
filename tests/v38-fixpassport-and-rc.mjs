/**
 * JKFixHub V38 — Release Blocker Closure Verification Suite (demo-jkfixhub only)
 * Verifies:
 *   1. Owner-only /fixPassports (workers & others 403) + strict allowlist (blocks serialNumber, entries, sharedWithWorkerUids)
 *   2. Authoritative /fixPassports/{id}/links/{requestId}: Completed-only, owner-only, customerConfirmed exact match, immutable, no duplicates
 *   3. Separate revocable /fixPassportShares/{requestId}: default absent, assigned worker reads when revoked=false, instant revoke -> 403
 *   4. Contiguous /estimateHeads/{requestId} + strict Timestamp expiry + rules-enforced single actionable quote (rejects v1->v3 skip, string expiry, dual-sent)
 *   5. Production migration runner safety lock (refuses missing --confirm-project jkfixhub & missing JKFIXHUB_ALLOW_PROD_MIGRATION=YES)
 *   6. Pure FixPassport helpers, North Star 7d confirmed metric & RC hygiene
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import {
  validatePassportInput, buildVerifiedJobEntry, buildManualPassportEntry,
  computeMaintenanceReminder, exportPassportsJson, buildEthicalReferralLink
} from "../js/fix-passport.js";
import { ESTIMATE_DISCLAIMER } from "../js/estimates.js";
import { computePilotMetrics } from "../js/admin-pilot-view.js";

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
const fsCreate = async (colPath, id, data, tok = null) => {
  const r = await fetch(`${FS_BASE}/${colPath}?documentId=${encodeURIComponent(id)}`, {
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

async function main() {
  await fetch(`http://${FS_HOST}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`, { method: "DELETE" });

  const admin = await createUser("admin@v38b.test");
  const owner = await createUser("owner@v38b.test");
  const other = await createUser("other@v38b.test");
  const worker = await createUser("worker@v38b.test");
  const workerOther = await createUser("wother@v38b.test");

  await seed("admins", admin.uid, { role: "admin", active: true });
  await seed("requests", "req-acc", { id: "req-acc", requestId: "req-acc", customerId: owner.uid, workerUid: worker.uid, service: "Electrician", district: "Shopian", problemDescription: "Geyser", status: "Accepted" });
  await seed("requests", "req-done", { id: "req-done", requestId: "req-done", customerId: owner.uid, workerUid: worker.uid, service: "Electrician", district: "Shopian", problemDescription: "Geyser fixed", status: "Completed", customerConfirmedCompletion: false });

  await tc("V38-1", "Pure FixPassport helpers: validation, verified vs manual, reminder, export & ethical link", async () => {
    assert.equal(validatePassportInput({ name: "", applianceType: "Geyser / Water Heater" }).valid, false);
    const vEntry = buildVerifiedJobEntry({ id: "r1", status: "Completed", workerName: "Altaf", service: "Electrician", problemDescription: "Thermostat", customerConfirmedCompletion: true, completedAt: "2026-06-01T00:00:00Z" }, { totalInr: 750 });
    const mEntry = buildManualPassportEntry({ date: "2026-05-01", summary: "Cleaned filter", costInr: 150 });
    assert.equal(computeMaintenanceReminder({ reminderDays: 90, entries: [vEntry] }, Date.parse("2027-01-02T00:00:00Z")).due, true);
    const exported = exportPassportsJson([{ ownerUid: owner.uid, name: "Geyser", applianceType: "Geyser / Water Heater", entries: [vEntry, mEntry] }]);
    assert.ok(!exported.includes(owner.uid));
    assert.equal(buildEthicalReferralLink("https://waniuxair72-ship-it.github.io/JKFixHub/?x=1", worker.uid), `https://waniuxair72-ship-it.github.io/JKFixHub/?worker=${worker.uid}`);
  });

  await tc("V38-2", "Owner-only /fixPassports, authoritative /links/{requestId} (no forge/dup), & revocable /fixPassportShares/{requestId}", async () => {
    const base = {
      id: "fp-1", ownerUid: owner.uid, name: "Kitchen Geyser", applianceType: "Geyser / Water Heater",
      brand: "Bajaj", model: null, manualEntries: [], reminderDays: 180,
      createdAt: "2027-01-02T12:00:00Z", updatedAt: "2027-01-02T12:00:00Z"
    };
    assert.equal((await fsCreate("fixPassports", "fp-1", { ...base, sharedWithWorkerUids: [worker.uid] }, owner.idToken)).status, 403);
    assert.equal((await fsCreate("fixPassports", "fp-1", { ...base, serialNumber: "SN123" }, owner.idToken)).status, 403);
    assert.equal((await fsCreate("fixPassports", "fp-1", base, owner.idToken)).status, 200);
    // Worker & other CANNOT read full passport document!
    assert.equal((await fsGet("fixPassports/fp-1", worker.idToken)).status, 403);
    assert.equal((await fsGet("fixPassports/fp-1", other.idToken)).status, 403);
    assert.equal((await fsGet("fixPassports/fp-1", owner.idToken)).status, 200);

    // Verified job link rules: reject Accepted (not Completed), reject forged customerConfirmed:true!
    const linkBase = { requestId: "req-done", passportId: "fp-1", ownerUid: owner.uid, service: "Electrician", workerName: "Altaf", summary: "Geyser fixed", acceptedEstimateInr: null, customerConfirmed: false, linkedAt: "2027-01-02T12:10:00Z" };
    assert.equal((await fsCreate("fixPassports/fp-1/links", "req-acc", { ...linkBase, requestId: "req-acc" }, owner.idToken)).status, 403);
    assert.equal((await fsCreate("fixPassports/fp-1/links", "req-done", { ...linkBase, customerConfirmed: true }, owner.idToken)).status, 403);
    assert.equal((await fsCreate("fixPassports/fp-1/links", "req-done", linkBase, owner.idToken)).status, 200);
    // Duplicate link & mutation blocked!
    assert.equal((await fsCreate("fixPassports/fp-1/links", "req-done", linkBase, owner.idToken)).status, 409);
    assert.equal((await fsPatch("fixPassports/fp-1/links/req-done", { customerConfirmed: true }, ["customerConfirmed"], owner.idToken)).status, 403);

    // Separate revocable share record /fixPassportShares/{requestId}
    const shareDoc = {
      id: "req-acc", requestId: "req-acc", ownerUid: owner.uid, workerUid: worker.uid,
      passportId: "fp-1", applianceType: "Geyser / Water Heater", brand: "Bajaj", model: null,
      selectedEntries: [{ date: "2027-01-02", service: "Electrician", summary: "Geyser fixed" }],
      revoked: false, createdAt: "2027-01-02T12:15:00Z", updatedAt: "2027-01-02T12:15:00Z"
    };
    // Wrong workerUid rejected
    assert.equal((await fsCreate("fixPassportShares", "req-acc", { ...shareDoc, workerUid: workerOther.uid }, owner.idToken)).status, 403);
    assert.equal((await fsCreate("fixPassportShares", "req-acc", shareDoc, owner.idToken)).status, 200);
    // Assigned worker can read share ONLY (still NOT full /fixPassports/fp-1!)
    assert.equal((await fsGet("fixPassportShares/req-acc", worker.idToken)).status, 200);
    assert.equal((await fsGet("fixPassportShares/req-acc", workerOther.idToken)).status, 403);
    assert.equal((await fsGet("fixPassports/fp-1", worker.idToken)).status, 403);
    // Revoke immediately blocks worker read!
    assert.equal((await fsPatch("fixPassportShares/req-acc", { revoked: true, updatedAt: "2027-01-02T12:16:00Z" }, ["revoked", "updatedAt"], owner.idToken)).status, 200);
    assert.equal((await fsGet("fixPassportShares/req-acc", worker.idToken)).status, 403);
    // Delete share & link & passport
    assert.equal((await fsDelete("fixPassportShares/req-acc", owner.idToken)).status, 200);
    assert.equal((await fsDelete("fixPassports/fp-1/links/req-done", owner.idToken)).status, 200);
    assert.equal((await fsDelete("fixPassports/fp-1", owner.idToken)).status, 200);
  });

  await tc("V38-3", "Contiguous /estimateHeads, strict Timestamp expiry, single actionable quote & dual-sent block", async () => {
    const est = (v, tot = 500, exp = { __ts: "2030-01-10T00:00:00Z" }) => ({
      id: `req-acc-v${v}`, requestId: "req-acc", version: v, customerId: owner.uid, workerUid: worker.uid,
      labourInr: tot, partsInr: 0, visitChargeInr: 0, totalInr: tot,
      scope: `Estimate v${v}`, validUntil: exp, isEstimate: true, disclaimer: ESTIMATE_DISCLAIMER,
      status: "sent", createdAt: "2027-01-02T12:00:00Z", updatedAt: "2027-01-02T12:00:00Z", decidedAt: null, decidedBy: null
    });
    const head = (v) => ({ update: { name: `${DB_ROOT}/estimateHeads/req-acc`, fields: objFields({ requestId: "req-acc", workerUid: worker.uid, customerId: owner.uid, currentVersion: v, activeEstimateId: `req-acc-v${v}`, updatedAt: "2027-01-02T12:00:00Z" }) } });

    // Reject string expiry
    assert.equal((await fsCommit([{ update: { name: `${DB_ROOT}/estimates/req-acc-v1`, fields: objFields(est(1, 500, "2030-01-10T00:00:00Z")) } }, head(1)], worker.idToken)).status, 403);
    // Valid v1 + head
    assert.equal((await fsCommit([{ update: { name: `${DB_ROOT}/estimates/req-acc-v1`, fields: objFields(est(1, 500)) } }, head(1)], worker.idToken)).status, 200);
    // Direct v2 while v1 is still "sent" -> 403
    assert.equal((await fsCommit([{ update: { name: `${DB_ROOT}/estimates/req-acc-v2`, fields: objFields(est(2, 600)) } }, head(2)], worker.idToken)).status, 403);
    // Skipped version v3 -> 403
    assert.equal((await fsCommit([
      { update: { name: `${DB_ROOT}/estimates/req-acc-v1`, fields: objFields({ status: "superseded", updatedAt: "2027-01-02T12:05:00Z" }) }, updateMask: { fieldPaths: ["status", "updatedAt"] } },
      { update: { name: `${DB_ROOT}/estimates/req-acc-v3`, fields: objFields(est(3, 600)) } }, head(3)
    ], worker.idToken)).status, 403);
    // Atomic supersede v1 + create v2 + advance head to 2 -> 200!
    assert.equal((await fsCommit([
      { update: { name: `${DB_ROOT}/estimates/req-acc-v1`, fields: objFields({ status: "superseded", updatedAt: "2027-01-02T12:05:00Z" }) }, updateMask: { fieldPaths: ["status", "updatedAt"] } },
      { update: { name: `${DB_ROOT}/estimates/req-acc-v2`, fields: objFields(est(2, 600)) } }, head(2)
    ], worker.idToken)).status, 200);
  });

  await tc("V38-4", "Production migration runner safety locks refuse unauthorized execution (no production access)", async () => {
    let blocked1 = false;
    try { execFileSync("node", ["scripts/migrate_worker_privacy_prod.mjs", "--apply"], { stdio: "pipe" }); } catch (e) { blocked1 = String(e.stderr || e.message).includes("Safety block"); }
    let blocked2 = false;
    try { execFileSync("node", ["scripts/migrate_worker_privacy_prod.mjs", "--confirm-project", "jkfixhub", "--apply"], { stdio: "pipe", env: { ...process.env, JKFIXHUB_ALLOW_PROD_MIGRATION: "NO" } }); } catch (e) { blocked2 = String(e.stderr || e.message).includes("JKFIXHUB_ALLOW_PROD_MIGRATION"); }
    assert.ok(blocked1 && blocked2, "Production migration runner MUST refuse missing confirmation flags/env");
  });

  await tc("V38-5", "North Star metric (7d confirmed) & RC hygiene", async () => {
    const m = computePilotMetrics({
      requests: [
        { status: "Completed", customerConfirmedCompletion: true, customerConfirmedAt: new Date().toISOString() },
        { status: "Completed", customerConfirmedCompletion: true, customerConfirmedAt: new Date(Date.now() - 14 * 86400000).toISOString() }
      ], openReports: 0, totalWorkers: 2
    });
    assert.equal(m.counts.customerConfirmedThisWeek, 1);
    assert.ok(fs.readFileSync("sw.js", "utf8").includes('CACHE_VERSION = "jkfixhub-shell-v44"'));
    assert.equal(JSON.parse(fs.readFileSync("firestore.indexes.json", "utf8")).indexes.length, 14);
    assert.ok(fs.existsSync("scripts/migrate_worker_privacy_prod.mjs"));
  });

  const pass = results.filter((r) => r.ok).length;
  const fail = results.filter((r) => !r.ok).length;
  console.log(`\n=== V38 BLOCKER-CLOSURE & RC SUITE: ${results.length} cases | ${pass} passed | ${fail} failed ===`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => { console.error("FATAL:", e); process.exit(1); });
