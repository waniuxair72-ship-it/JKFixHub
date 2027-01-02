/**
 * JKFixHub V33 — Backup-First, Atomic, Retry-Safe Worker Privacy Migration
 * ----------------------------------------------------------------------------
 * SAFETY GUARANTEES:
 * 1. Dry-run by default (ZERO writes unless --apply is passed).
 * 2. Saves, fsyncs, re-reads, and SHA-256 verifies backup file BEFORE any write.
 * 3. Preserves & deduplicates existing /adminWorkerPrivate/{id}.workerVerification.history.
 * 4. Atomic per-worker commits via Firestore REST documents:commit (private + public together).
 * 5. Retry-safe & idempotent (safe to re-run after interruption with zero duplicates).
 * 6. NEVER auto-verifies any worker (never sets isVerified:true or status:"Verified").
 * 7. NEVER restores private fields to public /workers/{id} on rollback (restores
 *    /adminWorkerPrivate only and leaves public /workers/{id} strictly clean).
 * 8. Targets demo-jkfixhub emulator ONLY (--emulator required).
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const args = process.argv.slice(2);
const hasFlag = (f) => args.includes(f);
const getArg = (f) => {
  const i = args.indexOf(f);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
};

const PRIVATE_TOP_KEYS = [
  "adminNotes", "lastModeratedBy", "suspensionReason",
  "suspendedBy", "suspendedAt", "reactivatedBy", "reactivatedAt",
  "rejectedReason", "internalNote", "history", "verifiedBy", "updatedBy",
  "email", "phone"
];
const PRIVATE_WV_KEYS = ["verifiedBy", "updatedBy", "updatedAt", "internalNote", "history"];
const ALLOWED_PUBLIC_KEYS = new Set([
  "id", "uid", "name", "initials", "service", "services",
  "district", "experience", "availability",
  "startingRateType", "startingRateAmount", "about",
  "rating", "reviewCount", "verifiedWorkCount",
  "verifiedWorkAverage", "unverifiedCount",
  "ratingDistribution", "ratingUpdatedAt",
  "isVerified", "status", "workerVerification",
  "createdAt", "updatedAt", "deletedAt"
]);

function fromVal(v) {
  if (!v || typeof v !== "object") return null;
  if ("nullValue" in v) return null;
  if ("booleanValue" in v) return v.booleanValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("stringValue" in v) return v.stringValue;
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(fromVal);
  if ("mapValue" in v) {
    const o = {};
    for (const [k, val] of Object.entries(v.mapValue.fields || {})) o[k] = fromVal(val);
    return o;
  }
  return null;
}
function toVal(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === "string") return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toVal) } };
  if (typeof v === "object") {
    const fields = {};
    for (const [k, val] of Object.entries(v)) if (val !== undefined) fields[k] = toVal(val);
    return { mapValue: { fields } };
  }
  return { nullValue: null };
}
const docToObj = (doc) => Object.fromEntries(Object.entries(doc?.fields || {}).map(([k, v]) => [k, fromVal(v)]));
const objToFields = (obj) => {
  const fields = {};
  for (const [k, v] of Object.entries(obj || {})) if (v !== undefined) fields[k] = toVal(v);
  return fields;
};
const sha256 = (str) => crypto.createHash("sha256").update(str, "utf8").digest("hex");

function mergeHistoryDeduped(existingHist, incomingHist) {
  const merged = [];
  const seen = new Set();
  for (const item of [...(Array.isArray(existingHist) ? existingHist : []), ...(Array.isArray(incomingHist) ? incomingHist : [])]) {
    if (!item || typeof item !== "object") continue;
    const key = JSON.stringify([item.previousStatus || "", item.newStatus || "", item.actionBy || "", item.actionAt || "", item.note || ""]);
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(item);
    }
  }
  return merged;
}

export function planWorkerPrivacyMigration(workerId, rawData, existingPrivate = null) {
  const data = rawData && typeof rawData === "object" ? rawData : {};
  const strippedKeys = [];
  const unknownKeys = [];
  const privatePatch = {};
  const publicDoc = {};

  for (const [k, v] of Object.entries(data)) {
    if (PRIVATE_TOP_KEYS.includes(k)) {
      strippedKeys.push(k);
      if (k !== "email" && k !== "phone" && v !== undefined) privatePatch[k] = v;
    } else if (!ALLOWED_PUBLIC_KEYS.has(k)) {
      unknownKeys.push(k);
    } else {
      publicDoc[k] = v;
    }
  }

  let needsWvTrim = false;
  let manualReviewRequired = false;
  const wv = data.workerVerification;
  if (wv && typeof wv === "object" && !Array.isArray(wv)) {
    const hasPrivateWv = PRIVATE_WV_KEYS.some((k) => k in wv);
    if (hasPrivateWv) {
      needsWvTrim = true;
      const prevWv = existingPrivate?.workerVerification || {};
      privatePatch.workerVerification = {
        ...prevWv,
        ...wv,
        history: mergeHistoryDeduped(prevWv.history, wv.history)
      };
      // Strictly preserve existing status; NEVER auto-verify!
      publicDoc.workerVerification = {
        status: typeof wv.status === "string" && wv.status.trim() ? wv.status.trim() : "Not Verified",
        verifiedAt: wv.status === "Verified" ? (wv.verifiedAt || null) : null
      };
    }
  } else if (data.isVerified === true && data.status === "active") {
    manualReviewRequired = true;
  }

  const changed = strippedKeys.length > 0 || unknownKeys.length > 0 || needsWvTrim;
  if (!changed) {
    return { workerId, changed: false, manualReviewRequired, strippedKeys: [], unknownKeys: [], needsWvTrim: false, publicDoc, privateDoc: null };
  }

  const nowIso = new Date().toISOString();
  const privateDoc = {
    ...(existingPrivate || {}),
    ...privatePatch,
    workerId,
    migratedFromLegacyAt: existingPrivate?.migratedFromLegacyAt || nowIso,
    updatedAt: nowIso
  };
  if (unknownKeys.length > 0) {
    privateDoc.archivedUnknownFields = {
      ...(existingPrivate?.archivedUnknownFields || {}),
      ...Object.fromEntries(unknownKeys.map((k) => [k, data[k]]))
    };
  }
  return { workerId, changed: true, manualReviewRequired, strippedKeys, unknownKeys, needsWvTrim, publicDoc, privateDoc };
}

function writeAndVerifyBackup(backupPath, payloadObj) {
  const fullPath = path.resolve(backupPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  const body = JSON.stringify(payloadObj);
  const checksum = sha256(body);
  const envelope = JSON.stringify({ checksum, payload: payloadObj }, null, 2);

  const fd = fs.openSync(fullPath, "w", 0o600);
  try {
    fs.writeFileSync(fd, envelope, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }

  // Re-read and verify checksum + record count BEFORE any Firestore write
  const parsed = JSON.parse(fs.readFileSync(fullPath, "utf8"));
  const recomputed = sha256(JSON.stringify(parsed.payload));
  if (recomputed !== parsed.checksum || parsed.payload.records.length !== payloadObj.records.length) {
    throw new Error("Backup verification FAILED (checksum or record count mismatch). Aborting before any write.");
  }
  return { fullPath, checksum, count: parsed.payload.records.length };
}

async function runCli() {
  if (!hasFlag("--emulator")) {
    console.error("Safety block: This migration runs ONLY against the local emulator (--emulator).");
    process.exit(1);
  }
  const projectId = getArg("--project") || "demo-jkfixhub";
  if (!projectId.startsWith("demo-")) {
    console.error(`Safety block: Refusing non-demo projectId '${projectId}'.`);
    process.exit(1);
  }

  const fsHost = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085";
  const dbRoot = `projects/${projectId}/databases/(default)/documents`;
  const base = `http://${fsHost}/v1/${dbRoot}`;
  const commitUrl = `http://${fsHost}/v1/${dbRoot}:commit`;
  const headers = { "Content-Type": "application/json", Authorization: "Bearer owner" };

  // Rollback: restores /adminWorkerPrivate ONLY. NEVER restores private fields to public /workers/{id}!
  const rollbackFile = getArg("--rollback");
  if (rollbackFile) {
    const envelope = JSON.parse(fs.readFileSync(path.resolve(rollbackFile), "utf8"));
    const payload = envelope.payload || envelope;
    if (envelope.checksum && sha256(JSON.stringify(payload)) !== envelope.checksum) {
      throw new Error("Rollback backup checksum mismatch!");
    }
    let restoredPrivate = 0;
    let publicKeptClean = 0;
    for (const entry of payload.records || []) {
      const writes = [];
      if (entry.beforePrivate) {
        writes.push({
          update: { name: `${dbRoot}/adminWorkerPrivate/${entry.workerId}`, fields: objToFields(entry.beforePrivate) }
        });
        restoredPrivate++;
      } else {
        writes.push({ delete: `${dbRoot}/adminWorkerPrivate/${entry.workerId}` });
      }
      // Guarantee public doc NEVER gets private fields restored
      const cleanPlan = planWorkerPrivacyMigration(entry.workerId, entry.beforeWorker, null);
      writes.push({
        update: { name: `${dbRoot}/workers/${entry.workerId}`, fields: objToFields(cleanPlan.publicDoc) }
      });
      publicKeptClean++;
      const r = await fetch(commitUrl, { method: "POST", headers, body: JSON.stringify({ writes }) });
      if (!r.ok) throw new Error(`Rollback commit failed for ${entry.workerId}: ${r.status}`);
    }
    console.log(JSON.stringify({ mode: "rollback", projectId, restoredPrivate, publicKeptClean, privateRestoredToPublic: false }, null, 2));
    return;
  }

  const apply = hasFlag("--apply");
  const backupPath = getArg("--backup") || (apply ? `scratch/worker_privacy_backup_${Date.now()}.json` : null);
  const failAfter = getArg("--fail-after") ? Number(getArg("--fail-after")) : Infinity;

  const listRes = await fetch(`${base}/workers?pageSize=300`, { headers });
  if (!listRes.ok) throw new Error(`Failed listing workers: ${listRes.status}`);
  const docs = (await listRes.json()).documents || [];

  const plans = [];
  const backupRecords = [];
  const summary = {
    mode: apply ? "apply" : "dry-run",
    projectId,
    scanned: docs.length,
    toMigrate: [],
    alreadyClean: [],
    manualReviewRequired: [],
    committedCount: 0
  };

  for (const doc of docs) {
    const workerId = doc.name.split("/").pop();
    const beforeWorker = docToObj(doc);
    let beforePrivate = null;
    const pRes = await fetch(`${base}/adminWorkerPrivate/${encodeURIComponent(workerId)}`, { headers });
    if (pRes.ok) beforePrivate = docToObj(await pRes.json());

    const plan = planWorkerPrivacyMigration(workerId, beforeWorker, beforePrivate);
    if (plan.manualReviewRequired) summary.manualReviewRequired.push(workerId);
    if (!plan.changed) {
      summary.alreadyClean.push(workerId);
      continue;
    }
    summary.toMigrate.push({ workerId, strippedKeys: plan.strippedKeys, unknownKeys: plan.unknownKeys, needsWvTrim: plan.needsWvTrim });
    backupRecords.push({ workerId, beforeWorker, beforePrivate });
    plans.push(plan);
  }

  if (apply && plans.length > 0) {
    // STEP 1: Save & SHA-256 verify backup BEFORE a single Firestore write!
    const bk = writeAndVerifyBackup(backupPath, { createdAt: new Date().toISOString(), projectId, records: backupRecords });
    summary.backupVerified = bk;

    // STEP 2: Atomic per-worker commit (private + clean public doc together)
    for (let i = 0; i < plans.length; i++) {
      if (i >= failAfter) {
        throw new Error(`Simulated interruption after ${i} atomic commits (retry-safe).`);
      }
      const p = plans[i];
      const writes = [
        { update: { name: `${dbRoot}/adminWorkerPrivate/${p.workerId}`, fields: objToFields(p.privateDoc) } },
        { update: { name: `${dbRoot}/workers/${p.workerId}`, fields: objToFields(p.publicDoc) } }
      ];
      const r = await fetch(commitUrl, { method: "POST", headers, body: JSON.stringify({ writes }) });
      if (!r.ok) throw new Error(`Atomic commit failed for ${p.workerId}: ${r.status} ${await r.text()}`);
      summary.committedCount++;
    }
  }

  console.log(JSON.stringify(summary, null, 2));
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, "/")}` || process.argv[1]?.endsWith("migrate_worker_privacy.mjs")) {
  runCli().catch((err) => { console.error(err.message || err); process.exit(1); });
}
