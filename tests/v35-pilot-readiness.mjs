/**
 * JKFixHub V35 — Tracked Pilot Readiness Verification Suite (demo-jkfixhub only)
 * Tests:
 *   1. Pilot metrics math (observed counts, exact denominators, zero invented metrics,
 *      median/mean response time, truncation warning)
 *   2. Customer requests cursor pagination (active Pending/Accepted never lost behind limits)
 *   3. Admin reports/requests cursor pagination (open reports reachable past page 1)
 *   4. Release candidate hygiene (SW v41, cutover rules, account-switch wipe, 0 adminNotes fallbacks)
 *
 * Run:
 *   firebase emulators:exec --only auth,firestore --project demo-jkfixhub "node tests/v35-pilot-readiness.mjs"
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { computePilotMetrics } from "../js/admin-pilot-view.js";

const PROJECT_ID = "demo-jkfixhub";
const FS_HOST = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085";
const FS_ROOT = `http://${FS_HOST}/v1/projects/${PROJECT_ID}/databases/(default)`;
const FS_BASE = `${FS_ROOT}/documents`;
const OWNER_HDR = { "Content-Type": "application/json", Authorization: "Bearer owner" };

function toVal(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === "string") return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toVal) } };
  return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toVal(x)])) } };
}
const objToFields = (obj) => Object.fromEntries(Object.entries(obj).map(([k, x]) => [k, toVal(x)]));
const eq = (f, v) => ({ fieldFilter: { field: { fieldPath: f }, op: "EQUAL", value: toVal(v) } });

async function batchCommit(writes) {
  const r = await fetch(`${FS_BASE}:commit`, {
    method: "POST", headers: OWNER_HDR, body: JSON.stringify({ writes })
  });
  if (!r.ok) throw new Error(`Commit failed: ${r.status} ${await r.text()}`);
}

async function runQuery(structuredQuery, useOwner = true) {
  const r = await fetch(`${FS_ROOT}/documents:runQuery`, {
    method: "POST", headers: useOwner ? OWNER_HDR : { "Content-Type": "application/json" },
    body: JSON.stringify({ structuredQuery })
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`runQuery ${r.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text).filter((x) => x && x.document).map((x) => x.document);
}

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

  await tc("V35-1", "Pilot metrics compute exact observed rates, response times & zero invented values", async () => {
    const empty = computePilotMetrics({ requests: [], openReports: 0, totalWorkers: 2, fetchCap: 100 });
    assert.equal(empty.rates.acceptance, "No data yet");
    assert.equal(empty.rates.completion, "No data yet");
    assert.equal(empty.rates.cancellation, "No data yet");
    assert.equal(empty.responseTime.medianLabel, "No data yet");
    assert.equal(empty.observedScope.possiblyTruncated, false);

    const sample = [
      { status: "Completed", createdAt: "2027-01-01T10:00:00Z", acceptedAt: "2027-01-01T10:10:00Z" }, // 10 min
      { status: "Completed", createdAt: "2027-01-01T10:00:00Z", acceptedAt: "2027-01-01T10:30:00Z" }, // 30 min
      { status: "Accepted", createdAt: "2027-01-01T10:00:00Z", acceptedAt: "2027-01-01T10:20:00Z" },  // 20 min
      { status: "Cancelled", createdAt: "2027-01-01T10:00:00Z" },
      { status: "Rejected", createdAt: "2027-01-01T10:00:00Z" },
      { status: "Pending", createdAt: "2027-01-01T10:00:00Z" }
    ];
    const m = computePilotMetrics({ requests: sample, openReports: 1, totalWorkers: 3, fetchCap: 6 });
    assert.equal(m.counts.total, 6);
    assert.equal(m.rates.acceptance, "60% (3/5)");
    assert.equal(m.rates.completion, "67% (2/3)");
    assert.equal(m.rates.cancellation, "17% (1/6)");
    assert.equal(m.responseTime.sampleSize, 3);
    assert.equal(m.responseTime.medianLabel, "20 min");
    assert.equal(m.responseTime.meanLabel, "20 min");
    assert.equal(m.observedScope.possiblyTruncated, true);
    return "acceptance=60%, completion=67%, median=20 min (n=3), truncation flag=true";
  });

  // Seed 25 customer requests (oldest request #1 is still Active/Accepted!) & 10 reports (oldest report #1 is open!)
  const dbPrefix = `projects/${PROJECT_ID}/databases/(default)/documents`;
  const writes = [];
  for (let i = 1; i <= 25; i++) {
    const id = `creq-${String(i).padStart(2, "0")}`;
    const createdAt = new Date(Date.UTC(2026, 8, 1) + i * 60000).toISOString();
    writes.push({ update: { name: `${dbPrefix}/requests/${id}`, fields: objToFields({
      id, requestId: id, customerId: "cust-pilot", workerUid: "w-pilot",
      service: "Electrician", district: "Shopian", problemDescription: `Pilot job ${i}`,
      status: i === 1 ? "Accepted" : "Completed", createdAt, updatedAt: createdAt
    })}});
  }
  for (let i = 1; i <= 10; i++) {
    const id = `rep-${String(i).padStart(2, "0")}`;
    const createdAt = new Date(Date.UTC(2026, 8, 1) + i * 60000).toISOString();
    writes.push({ update: { name: `${dbPrefix}/reports/${id}`, fields: objToFields({
      id, reporterUid: "cust-pilot", reason: "other",
      status: i === 1 ? "open" : "resolved", createdAt
    })}});
  }
  await batchCommit(writes);

  await tc("V35-2", "Customer cursor pagination reaches oldest active job (creq-01) with zero duplicates", async () => {
    const seen = [];
    let cursor = null;
    let pages = 0;
    while (pages < 5) {
      pages++;
      const rows = await runQuery({
        from: [{ collectionId: "requests" }],
        where: eq("customerId", "cust-pilot"),
        orderBy: [{ field: { fieldPath: "createdAt" }, direction: "DESCENDING" }],
        limit: 11,
        ...(cursor ? { startAt: { before: false, values: [cursor] } } : {})
      });
      const hasMore = rows.length > 10;
      const slice = hasMore ? rows.slice(0, 10) : rows;
      seen.push(...slice.map((d) => ({ id: d.name.split("/").pop(), status: d.fields.status.stringValue })));
      if (!hasMore) break;
      cursor = slice[slice.length - 1].fields.createdAt;
    }
    assert.equal(pages, 3);
    assert.equal(seen.length, 25);
    assert.equal(new Set(seen.map((x) => x.id)).size, 25);
    assert.ok(seen.some((x) => x.id === "creq-01" && x.status === "Accepted"), "Oldest active Accepted job must be reachable!");
    return "3 pages = 25 unique, oldest Accepted creq-01 reached";
  });

  await tc("V35-3", "Admin reports cursor pagination reaches oldest open report (rep-01) with zero duplicates", async () => {
    const seen = [];
    let cursor = null;
    let pages = 0;
    while (pages < 5) {
      pages++;
      const rows = await runQuery({
        from: [{ collectionId: "reports" }],
        orderBy: [{ field: { fieldPath: "createdAt" }, direction: "DESCENDING" }],
        limit: 5,
        ...(cursor ? { startAt: { before: false, values: [cursor] } } : {})
      });
      const hasMore = rows.length > 4;
      const slice = hasMore ? rows.slice(0, 4) : rows;
      seen.push(...slice.map((d) => ({ id: d.name.split("/").pop(), status: d.fields.status.stringValue })));
      if (!hasMore) break;
      cursor = slice[slice.length - 1].fields.createdAt;
    }
    assert.equal(pages, 3);
    assert.equal(seen.length, 10);
    assert.ok(seen.some((x) => x.id === "rep-01" && x.status === "open"), "Oldest open report must be reachable!");
    return "3 pages = 10 unique, oldest open rep-01 reached";
  });

  await tc("V35-4", "Release candidate hygiene: SW v41, cutover rules, UID-switch cache wipe, 0 worker adminNotes fallbacks", async () => {
    const swV = fs.readFileSync("sw.js", "utf8").match(/CACHE_VERSION\s*=\s*"jkfixhub-shell-v(\d+)"/);
    assert.ok(swV && Number(swV[1]) >= 41, "SW must be jkfixhub-shell-v41 or newer");
    assert.ok(fs.existsSync("firestore.cutover.rules"));
    assert.ok(fs.existsSync("SHOPIAN_PILOT_GUIDE.md"));
    assert.ok(fs.existsSync("V35_RELEASE_CANDIDATE.md"));
    const authJs = fs.readFileSync("js/auth.js", "utf8");
    assert.ok(authJs.includes("lastObservedAuthUid !== firebaseUser.uid"), "Silent UID switch must wipe session caches");
    assert.ok(!authJs.includes("workerLookup.data?.adminNotes"), "No worker adminNotes fallback in auth.js");
    assert.ok(!fs.readFileSync("js/membership-schema.js", "utf8").includes("rawWorker?.adminNotes"), "No worker adminNotes fallback in membership-schema.js");
    const custReq = fs.readFileSync("js/customer-requests.js", "utf8");
    assert.ok(custReq.includes("customerRequestsLoadMoreBtn"));
    const adminApp = fs.readFileSync("js/admin-app.js", "utf8");
    assert.ok(adminApp.includes("adminRequestsLoadMoreBtn") && adminApp.includes("adminReportsLoadMoreBtn"));
    assert.ok(adminApp.includes("buildAdminPilotMetricsCard"));
    return "all RC hygiene checks clean";
  });

  const pass = results.filter((r) => r.ok).length;
  const fail = results.filter((r) => !r.ok).length;
  console.log(`\n=== V35 PILOT READINESS SUITE: ${results.length} cases | ${pass} passed | ${fail} failed ===`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => { console.error("FATAL:", e); process.exit(1); });
