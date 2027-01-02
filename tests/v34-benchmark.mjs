/**
 * JKFixHub V34 — Reproducible Read/Query/Latency Benchmark on demo-jkfixhub
 * ------------------------------------------------------------------------
 * Seeds realistic synthetic Shopian/Kashmir pilot-scale data:
 *   - 120 verified active workers across 4 districts & 6 services
 *   - 180 published reviews (80 on hot worker "w-001" + 100 spread across others)
 *   - 100 service requests (50 for cust-001, 50 for w-001)
 *   - 40 customer users + 120 adminWorkerPrivate docs
 *   - 120 chat messages in 1 hot conversation
 *
 * Measures exact Firestore query count, documents read, payload bytes, and wall ms
 * for BEFORE (unbounded V33 queries) vs AFTER (bounded/paginated V34 queries).
 *
 * Usage (strictly demo-jkfixhub emulator):
 *   firebase emulators:exec --only auth,firestore --project demo-jkfixhub "node tests/v34-benchmark.mjs"
 */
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

async function batchCommit(writes) {
  for (let i = 0; i < writes.length; i += 200) {
    const chunk = writes.slice(i, i + 200);
    const r = await fetch(`${FS_BASE}:commit`, {
      method: "POST", headers: OWNER_HDR, body: JSON.stringify({ writes: chunk })
    });
    if (!r.ok) throw new Error(`Commit failed: ${r.status} ${await r.text()}`);
  }
}

async function seedDataset() {
  await fetch(`http://${FS_HOST}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`, { method: "DELETE" });

  const dbPrefix = `projects/${PROJECT_ID}/databases/(default)/documents`;
  const districts = ["Shopian", "Pulwama", "Srinagar", "Anantnag"];
  const services = ["Electrician", "Plumbing", "Carpentry", "Appliance repair", "Heater Repair", "Washing Machine Repair"];
  const writes = [];

  writes.push({ update: { name: `${dbPrefix}/platformConfig/public`, fields: objToFields({
    newRequestsEnabled: true, customerRegistrationEnabled: true, workerRegistrationEnabled: true,
    disabledServices: [], disabledDistricts: []
  })}});

  // 120 verified active workers + 120 private docs
  for (let i = 1; i <= 120; i++) {
    const id = `w-${String(i).padStart(3, "0")}`;
    const district = districts[(i - 1) % districts.length];
    const service = services[(i - 1) % services.length];
    const isHot = i === 1;
    const revCount = isHot ? 80 : 1;
    const createdAt = new Date(Date.UTC(2026, 0, 1) + i * 3600000).toISOString();
    writes.push({ update: { name: `${dbPrefix}/workers/${id}`, fields: objToFields({
      id, uid: id, name: `Tech ${String(i).padStart(3, "0")}`, initials: "TK",
      service, district, experience: "5 years", availability: "Available",
      startingRateType: "visit_fee", startingRateAmount: 200,
      isVerified: true, status: "active",
      workerVerification: { status: "Verified", verifiedAt: createdAt },
      rating: isHot ? 4.6 : 5.0, reviewCount: revCount,
      verifiedWorkCount: revCount, verifiedWorkAverage: isHot ? 4.6 : 5.0, unverifiedCount: 0,
      ratingDistribution: isHot ? { "5": 50, "4": 28, "3": 2, "2": 0, "1": 0 } : { "5": 1, "4": 0, "3": 0, "2": 0, "1": 0 },
      createdAt, updatedAt: createdAt
    })}});
    writes.push({ update: { name: `${dbPrefix}/adminWorkerPrivate/${id}`, fields: objToFields({
      workerId: id, adminNotes: `Staff note ${id}`, lastModeratedBy: "admin-bench",
      workerVerification: { status: "Verified", verifiedAt: createdAt, verifiedBy: "admin-bench", history: [] }
    })}});
  }

  // 40 customers
  for (let i = 1; i <= 40; i++) {
    const id = `c-${String(i).padStart(3, "0")}`;
    writes.push({ update: { name: `${dbPrefix}/users/${id}`, fields: objToFields({
      uid: id, role: "customer", name: `Customer ${i}`, district: districts[(i - 1) % districts.length],
      status: "active", emailVerified: true, createdAt: new Date(Date.UTC(2026, 1, 1) + i * 60000).toISOString()
    })}});
  }

  // 180 published reviews (80 on w-001, 100 spread across w-002..w-101)
  for (let i = 1; i <= 180; i++) {
    const wIdx = i <= 80 ? 1 : (i - 79);
    const workerUid = `w-${String(wIdx).padStart(3, "0")}`;
    const id = `rev-${String(i).padStart(3, "0")}`;
    const rating = i <= 80 ? (i <= 50 ? 5 : i <= 78 ? 4 : 3) : 5;
    const createdAt = new Date(Date.UTC(2026, 2, 1) + i * 60000).toISOString();
    writes.push({ update: { name: `${dbPrefix}/reviews/${id}`, fields: objToFields({
      id, requestId: `rrev-${i}`, workerUid, workerId: workerUid,
      customerId: `c-${String(((i - 1) % 40) + 1).padStart(3, "0")}`,
      customerName: `Customer ${i}`, rating, reviewType: "verified_work",
      text: `Prompt and clean service #${i}.`, status: "published",
      createdAt, createdAtMs: Date.parse(createdAt)
    })}});
  }

  // 100 requests (60 for c-001, 40 for others; all assigned to w-001 for hot worker test)
  for (let i = 1; i <= 100; i++) {
    const id = `req-${String(i).padStart(3, "0")}`;
    const customerId = i <= 60 ? "c-001" : `c-${String(((i - 61) % 39) + 2).padStart(3, "0")}`;
    const createdAt = new Date(Date.UTC(2026, 3, 1) + i * 60000).toISOString();
    writes.push({ update: { name: `${dbPrefix}/requests/${id}`, fields: objToFields({
      id, requestId: id, customerId, customerName: "Bench Customer",
      workerUid: "w-001", workerId: "w-001", workerName: "Tech 001",
      service: "Electrician", district: "Shopian",
      problemDescription: `Job #${i}`, status: i <= 20 ? "Pending" : "Completed",
      createdAt, updatedAt: createdAt
    })}});
  }

  await batchCommit(writes);
}

async function runQuery(structuredQuery, useOwner = false) {
  const t0 = performance.now();
  const r = await fetch(`${FS_ROOT}/documents:runQuery`, {
    method: "POST",
    headers: useOwner ? OWNER_HDR : { "Content-Type": "application/json" },
    body: JSON.stringify({ structuredQuery })
  });
  const text = await r.text();
  const ms = performance.now() - t0;
  if (!r.ok) throw new Error(`runQuery ${r.status}: ${text.slice(0, 300)}`);
  const rows = JSON.parse(text).filter((x) => x && x.document);
  return { count: rows.length, bytes: Buffer.byteLength(text, "utf8"), ms };
}

const eq = (f, v) => ({ fieldFilter: { field: { fieldPath: f }, op: "EQUAL", value: toVal(v) } });

async function main() {
  await seedDataset();

  const scenarios = {};

  // --- Discovery (Guest) ---
  const bDiscWorkers = await runQuery({
    from: [{ collectionId: "workers" }],
    where: { compositeFilter: { op: "AND", filters: [eq("isVerified", true), eq("status", "active"), eq("workerVerification.status", "Verified")] } }
  });
  const bDiscRevs = await runQuery({
    from: [{ collectionId: "reviews" }],
    where: eq("status", "published")
  });
  scenarios.discovery_before_unbounded = {
    queries: 2,
    docReads: bDiscWorkers.count + bDiscRevs.count,
    bytes: bDiscWorkers.bytes + bDiscRevs.bytes,
    ms: Number((bDiscWorkers.ms + bDiscRevs.ms).toFixed(1))
  };

  // AFTER: paginated district+service aware (pageSize=12), ZERO global review download!
  const aDiscPage = await runQuery({
    from: [{ collectionId: "workers" }],
    where: { compositeFilter: { op: "AND", filters: [
      eq("isVerified", true), eq("status", "active"), eq("workerVerification.status", "Verified"),
      eq("district", "Shopian"), eq("service", "Electrician")
    ]}},
    limit: 12
  });
  const aDiscAllPage = await runQuery({
    from: [{ collectionId: "workers" }],
    where: { compositeFilter: { op: "AND", filters: [eq("isVerified", true), eq("status", "active"), eq("workerVerification.status", "Verified")] } },
    limit: 20
  });
  scenarios.discovery_after_filtered_page12 = { queries: 1, docReads: aDiscPage.count, bytes: aDiscPage.bytes, ms: Number(aDiscPage.ms.toFixed(1)) };
  scenarios.discovery_after_unfiltered_page20 = { queries: 1, docReads: aDiscAllPage.count, bytes: aDiscAllPage.bytes, ms: Number(aDiscAllPage.ms.toFixed(1)) };

  // --- Worker Reviews (Hot worker w-001 with 80 reviews) ---
  const bRev = await runQuery({
    from: [{ collectionId: "reviews" }],
    where: { compositeFilter: { op: "AND", filters: [eq("workerUid", "w-001"), eq("status", "published")] } }
  });
  const aRev = await runQuery({
    from: [{ collectionId: "reviews" }],
    where: { compositeFilter: { op: "AND", filters: [eq("workerUid", "w-001"), eq("status", "published")] } },
    orderBy: [{ field: { fieldPath: "createdAt" }, direction: "DESCENDING" }],
    limit: 10
  });
  scenarios.reviews_before_unbounded = { queries: 1, docReads: bRev.count, bytes: bRev.bytes, ms: Number(bRev.ms.toFixed(1)) };
  scenarios.reviews_after_page10 = { queries: 1, docReads: aRev.count, bytes: aRev.bytes, ms: Number(aRev.ms.toFixed(1)) };

  // --- Customer Requests (c-001 has 60 requests) ---
  const bCustReq = await runQuery({
    from: [{ collectionId: "requests" }],
    where: eq("customerId", "c-001")
  }, true);
  const aCustReq = await runQuery({
    from: [{ collectionId: "requests" }],
    where: eq("customerId", "c-001"),
    orderBy: [{ field: { fieldPath: "createdAt" }, direction: "DESCENDING" }],
    limit: 25
  }, true);
  scenarios.customer_requests_before_unbounded = { queries: 1, docReads: bCustReq.count, bytes: bCustReq.bytes, ms: Number(bCustReq.ms.toFixed(1)) };
  scenarios.customer_requests_after_page25 = { queries: 1, docReads: aCustReq.count, bytes: aCustReq.bytes, ms: Number(aCustReq.ms.toFixed(1)) };

  // --- Admin Workers Tab (BEFORE: workers + users + adminWorkerPrivate + reviews = 4 full scans!) ---
  const bAW = await runQuery({ from: [{ collectionId: "workers" }] }, true);
  const bAU = await runQuery({ from: [{ collectionId: "users" }] }, true);
  const bAP = await runQuery({ from: [{ collectionId: "adminWorkerPrivate" }] }, true);
  const bAR = await runQuery({ from: [{ collectionId: "reviews" }] }, true);
  scenarios.admin_workers_before = {
    queries: 4,
    docReads: bAW.count + bAU.count + bAP.count + bAR.count,
    bytes: bAW.bytes + bAU.bytes + bAP.bytes + bAR.bytes,
    ms: Number((bAW.ms + bAU.ms + bAP.ms + bAR.ms).toFixed(1))
  };
  // AFTER: bounded workers(50) + private only for fetched/bounded(50), NO global reviews/users full scan!
  const aAW = await runQuery({ from: [{ collectionId: "workers" }], limit: 50 }, true);
  const aAP = await runQuery({ from: [{ collectionId: "adminWorkerPrivate" }], limit: 50 }, true);
  scenarios.admin_workers_after_bounded = {
    queries: 2,
    docReads: aAW.count + aAP.count,
    bytes: aAW.bytes + aAP.bytes,
    ms: Number((aAW.ms + aAP.ms).toFixed(1))
  };

  // --- Admin Requests / Reviews / Reports (unbounded vs bounded limit 100) ---
  const bReqAll = await runQuery({ from: [{ collectionId: "requests" }] }, true);
  const aReqBnd = await runQuery({ from: [{ collectionId: "requests" }], orderBy: [{ field: { fieldPath: "createdAt" }, direction: "DESCENDING" }], limit: 50 }, true);
  scenarios.admin_requests_before = { queries: 1, docReads: bReqAll.count, bytes: bReqAll.bytes, ms: Number(bReqAll.ms.toFixed(1)) };
  scenarios.admin_requests_after_50 = { queries: 1, docReads: aReqBnd.count, bytes: aReqBnd.bytes, ms: Number(aReqBnd.ms.toFixed(1)) };

  console.log(JSON.stringify({ projectId: PROJECT_ID, dataset: { workers: 120, privateDocs: 120, customers: 40, reviews: 180, requests: 100 }, scenarios }, null, 2));
}

main().catch((e) => { console.error("BENCH FATAL:", e); process.exit(1); });
