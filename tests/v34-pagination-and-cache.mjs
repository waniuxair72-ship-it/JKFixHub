/**
 * JKFixHub V34 — Reproducible Pagination, Honest-Rating, Index & Cache Safety Tests
 * Strictly targets demo-jkfixhub emulator. Zero production access.
 *
 * Run:
 *   firebase emulators:exec --only auth,firestore --project demo-jkfixhub "node tests/v34-pagination-and-cache.mjs"
 */
import assert from "node:assert/strict";
import fs from "node:fs";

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

async function runQuery(structuredQuery, useOwner = false) {
  const r = await fetch(`${FS_ROOT}/documents:runQuery`, {
    method: "POST",
    headers: useOwner ? OWNER_HDR : { "Content-Type": "application/json" },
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
  const dbPrefix = `projects/${PROJECT_ID}/databases/(default)/documents`;
  const writes = [];

  // Seed 15 verified workers (10 Shopian incl. 1 multi-service Electrician+Appliance, 5 Srinagar)
  for (let i = 1; i <= 15; i++) {
    const id = `pw-${String(i).padStart(2, "0")}`;
    const district = i <= 10 ? "Shopian" : "Srinagar";
    const service = i <= 6 ? "Electrician" : "Plumbing";
    const extra = i === 1 ? ["Electrician", "Appliance repair"] : [service];
    writes.push({ update: { name: `${dbPrefix}/workers/${id}`, fields: objToFields({
      id, uid: id, name: `Worker ${i}`, initials: "WK",
      service, services: extra, district, availability: "Available",
      isVerified: true, status: "active",
      workerVerification: { status: "Verified", verifiedAt: "2027-01-01T00:00:00Z" },
      rating: i === 1 ? 4.3 : null, reviewCount: i === 1 ? 11 : 0,
      verifiedWorkCount: i === 1 ? 11 : 0, verifiedWorkAverage: i === 1 ? 4.3 : null,
      unverifiedCount: 0,
      createdAt: "2027-01-01T00:00:00Z", updatedAt: "2027-01-01T00:00:00Z"
    })}});
  }

  // Seed 11 reviews on pw-01 (oldest 4 are 1-star, newest 7 are 5-star!)
  // Proves partial page 1 (newest 4 = avg 5.0) MUST NOT overwrite authoritative avg 4.3!
  for (let i = 1; i <= 11; i++) {
    const id = `pr-${String(i).padStart(2, "0")}`;
    const rating = i <= 4 ? 1 : 5;
    const createdAt = new Date(Date.UTC(2026, 5, i)).toISOString();
    writes.push({ update: { name: `${dbPrefix}/reviews/${id}`, fields: objToFields({
      id, requestId: `req-r-${i}`, workerUid: "pw-01", workerId: "pw-01",
      customerId: "c-page", customerName: "Reviewer", rating,
      reviewType: "verified_work", status: "published", text: `Review ${i}`,
      createdAt, createdAtMs: Date.parse(createdAt)
    })}});
  }

  // Seed 35 requests for c-page
  for (let i = 1; i <= 35; i++) {
    const id = `preq-${String(i).padStart(2, "0")}`;
    const createdAt = new Date(Date.UTC(2026, 6, 1) + i * 60000).toISOString();
    writes.push({ update: { name: `${dbPrefix}/requests/${id}`, fields: objToFields({
      id, requestId: id, customerId: "c-page", workerUid: "pw-01",
      service: "Electrician", district: "Shopian", problemDescription: `Req ${i}`,
      status: "Pending", createdAt, updatedAt: createdAt
    })}});
  }
  await batchCommit(writes);

  await tc("V34-1", "Worker cursor pagination (pageSize=5) yields 3 exact non-overlapping pages & preserves multi-service", async () => {
    const baseWhere = { compositeFilter: { op: "AND", filters: [
      eq("isVerified", true), eq("status", "active"), eq("workerVerification.status", "Verified")
    ]}};
    const seen = [];
    let cursor = null;
    let pages = 0;
    while (pages < 5) {
      pages++;
      const q = {
        from: [{ collectionId: "workers" }],
        where: baseWhere,
        orderBy: [{ field: { fieldPath: "__name__" }, direction: "ASCENDING" }],
        limit: 6,
        ...(cursor ? { startAt: { before: false, values: [{ referenceValue: cursor }] } } : {})
      };
      const rows = await runQuery(q);
      const hasMore = rows.length > 5;
      const slice = hasMore ? rows.slice(0, 5) : rows;
      seen.push(...slice.map((d) => d.name.split("/").pop()));
      if (!hasMore) break;
      cursor = slice[slice.length - 1].name;
    }
    assert.equal(pages, 3);
    assert.equal(new Set(seen).size, 15);
    assert.equal(seen.length, 15);
    // District-filtered query returns exact 10 Shopian workers including multi-service pw-01
    const shopian = await runQuery({
      from: [{ collectionId: "workers" }],
      where: { compositeFilter: { op: "AND", filters: [
        eq("isVerified", true), eq("status", "active"), eq("workerVerification.status", "Verified"),
        eq("district", "Shopian")
      ]}},
      limit: 20
    });
    assert.equal(shopian.length, 10);
    assert.ok(shopian.some((d) => d.name.endsWith("/pw-01") && JSON.stringify(d).includes("Appliance repair")));
    return "3 pages x 5 = 15 unique, Shopian=10 incl. multi-service";
  });

  await tc("V34-2", "Review cursor pagination (pageSize=4, 11 total) returns newest-first with zero duplicates & distinct partial avg", async () => {
    const collected = [];
    let cursor = null;
    let firstPageAvg = null;
    let pages = 0;
    while (pages < 5) {
      pages++;
      const q = {
        from: [{ collectionId: "reviews" }],
        where: { compositeFilter: { op: "AND", filters: [eq("workerUid", "pw-01"), eq("status", "published")] } },
        orderBy: [{ field: { fieldPath: "createdAt" }, direction: "DESCENDING" }],
        limit: 5,
        ...(cursor ? { startAt: { before: false, values: [cursor] } } : {})
      };
      const rows = await runQuery(q);
      const hasMore = rows.length > 4;
      const slice = hasMore ? rows.slice(0, 4) : rows;
      if (pages === 1) {
        const ratings = slice.map((d) => Number(d.fields.rating.integerValue));
        firstPageAvg = ratings.reduce((a, b) => a + b, 0) / ratings.length;
        assert.equal(hasMore, true);
        assert.equal(firstPageAvg, 5, "Page 1 holds newest 5-star reviews — proves why partial page MUST NOT replace true 4.3 avg!");
      }
      collected.push(...slice.map((d) => d.name.split("/").pop()));
      if (!hasMore) break;
      cursor = slice[slice.length - 1].fields.createdAt;
    }
    assert.equal(pages, 3);
    assert.equal(new Set(collected).size, 11);
    return `3 pages = 11 unique (partial p1 avg=${firstPageAvg} != true worker avg 4.3)`;
  });

  await tc("V34-3", "Customer request query bounded to limit(25) returns newest 25 in DESC order", async () => {
    const rows = await runQuery({
      from: [{ collectionId: "requests" }],
      where: eq("customerId", "c-page"),
      orderBy: [{ field: { fieldPath: "createdAt" }, direction: "DESCENDING" }],
      limit: 25
    }, true);
    assert.equal(rows.length, 25);
    assert.equal(rows[0].name.split("/").pop(), "preq-35");
    assert.equal(rows[24].name.split("/").pop(), "preq-11");
    return "25 newest (preq-35..preq-11)";
  });

  await tc("V34-4", "Indexes, SW v40, strict CSP (no inline style in search.js), and session-scoped cache exports verified", async () => {
    const idx = JSON.parse(fs.readFileSync("firestore.indexes.json", "utf8"));
    assert.ok(idx.indexes.length >= 12, `Expected >=12 composite indexes, got ${idx.indexes.length}`);
    const hasWorkerDist = idx.indexes.some((i) => i.collectionGroup === "workers" && i.fields.some((f) => f.fieldPath === "district"));
    const hasRevUid = idx.indexes.some((i) => i.collectionGroup === "reviews" && i.fields.some((f) => f.fieldPath === "workerUid") && i.fields.some((f) => f.fieldPath === "createdAt"));
    assert.ok(hasWorkerDist && hasRevUid, "Missing required V34 composite indexes");

    const sw = fs.readFileSync("sw.js", "utf8");
    const swMatch = sw.match(/CACHE_VERSION\s*=\s*"jkfixhub-shell-v(\d+)"/);
    assert.ok(swMatch && Number(swMatch[1]) >= 40, "SW must be bumped to jkfixhub-shell-v40 or newer");

    const fsSvc = fs.readFileSync("js/firestore-service.js", "utf8");
    assert.ok(fsSvc.includes("export function clearSessionScopedCaches()"));
    assert.ok(fsSvc.includes("export async function fetchPublicWorkersPage("));
    assert.ok(fsSvc.includes("export async function getWorkerFirestoreReviewsPage("));
    assert.ok(fsSvc.includes("`${adminUid}:${cacheKey}`"), "Admin cache must be scoped by admin UID");
    assert.ok(!fsSvc.includes('methods.where("status", "==", "published")\n      );\n      const revSnap'), "Global published reviews scan must be removed from discovery");

    const authJs = fs.readFileSync("js/auth.js", "utf8");
    assert.ok(authJs.includes("clearSessionScopedCaches();"));
    const adminAuthJs = fs.readFileSync("js/admin-auth.js", "utf8");
    assert.ok(adminAuthJs.includes("clearSessionScopedCaches();"));

    const searchJs = fs.readFileSync("js/search.js", "utf8");
    assert.ok(!searchJs.includes("moreWrap.style."), "No inline style on pagination bar (strict CSP)");
    assert.ok(searchJs.includes("searchLoadMoreWorkersBtn"));

    const revJs = fs.readFileSync("js/reviews.js", "utf8");
    assert.ok(revJs.includes("isPartialPage && workerRec"), "Honest partial-review summary guard missing");
    assert.ok(revJs.includes("workerReviewsLoadMoreBtn"));

    return `${idx.indexes.length} indexes, SW v40, session-scoped caches & honest ratings OK`;
  });

  const pass = results.filter((r) => r.ok).length;
  const fail = results.filter((r) => !r.ok).length;
  console.log(`\n=== V34 PAGINATION & CACHE SUITE: ${results.length} cases | ${pass} passed | ${fail} failed ===`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => { console.error("FATAL:", e); process.exit(1); });
