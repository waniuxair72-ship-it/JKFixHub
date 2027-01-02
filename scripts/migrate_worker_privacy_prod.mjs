/**
 * JKFixHub — Separately Authorized PRODUCTION Worker-Privacy Migration Runner
 * ----------------------------------------------------------------------------
 * DO NOT RUN AGAINST PRODUCTION WITHOUT:
 *   1. Explicit approval & temporary firestore.cutover.rules deployed first.
 *   2. --confirm-project jkfixhub
 *   3. Environment variable JKFIXHUB_ALLOW_PROD_MIGRATION=YES
 *   4. --apply (otherwise strictly DRY-RUN with zero writes!)
 *
 * SAFETY GUARANTEES:
 * - Existing scripts/migrate_worker_privacy.mjs stays permanently locked to --emulator.
 * - Dry-run by default (ZERO writes unless ALL 3 explicit production guards pass).
 * - Saves, fsyncs, re-reads & SHA-256 verifies a 0o600 offline backup BEFORE any write.
 * - Atomic per-worker db.batch() commits (resumable, retry-safe, deduped history).
 * - NEVER auto-verifies legacy workers missing workerVerification.status == "Verified".
 * - NEVER duplicates email/phone into /adminWorkerPrivate.
 * - --audit exits 0 ONLY when 0 dirty public /workers docs remain.
 * - --rollback <backup.json> restores /adminWorkerPrivate ONLY and keeps public /workers CLEAN.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { planWorkerPrivacyMigration } from "./migrate_worker_privacy.mjs";

const args = process.argv.slice(2);
const hasFlag = (f) => args.includes(f);
const getArg = (f) => {
  const i = args.indexOf(f);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
};
const sha256 = (s) => crypto.createHash("sha256").update(s, "utf8").digest("hex");

function verifyProductionAuthorization(projectId, isWriteMode) {
  if (projectId !== "jkfixhub") {
    throw new Error(`Safety block: Expected --confirm-project jkfixhub, got '${projectId || "(missing)"}'.`);
  }
  if (isWriteMode && process.env.JKFIXHUB_ALLOW_PROD_MIGRATION !== "YES") {
    throw new Error("Safety block: Refusing write mode without JKFIXHUB_ALLOW_PROD_MIGRATION=YES.");
  }
}

function writeAndVerifyBackup(backupPath, payloadObj) {
  const fullPath = path.resolve(backupPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  const checksum = sha256(JSON.stringify(payloadObj));
  const fd = fs.openSync(fullPath, "w", 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify({ checksum, payload: payloadObj }, null, 2), "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  const verify = JSON.parse(fs.readFileSync(fullPath, "utf8"));
  if (sha256(JSON.stringify(verify.payload)) !== verify.checksum || verify.payload.records.length !== payloadObj.records.length) {
    throw new Error("Backup verification FAILED. Aborting before any Firestore write.");
  }
  return { fullPath, checksum, count: verify.payload.records.length };
}

async function main() {
  const apply = hasFlag("--apply");
  const auditOnly = hasFlag("--audit");
  const rollbackFile = getArg("--rollback");
  const projectId = getArg("--confirm-project");
  const backupPath = getArg("--backup") || `backups/prod_worker_privacy_${Date.now()}.json`;

  verifyProductionAuthorization(projectId, Boolean(apply || rollbackFile));

  // Lazy-load firebase-admin only after explicit authorization checks pass
  const { createRequire } = await import("node:module");
  const require = createRequire(import.meta.url);
  const admin = require("firebase-admin");
  if (!admin.apps.length) {
    admin.initializeApp({ projectId });
  }
  const db = admin.firestore();

  if (rollbackFile) {
    const env = JSON.parse(fs.readFileSync(path.resolve(rollbackFile), "utf8"));
    const payload = env.payload || env;
    if (env.checksum && sha256(JSON.stringify(payload)) !== env.checksum) {
      throw new Error("Rollback backup SHA-256 checksum mismatch!");
    }
    let restoredPrivate = 0;
    for (const entry of payload.records || []) {
      const batch = db.batch();
      const privRef = db.collection("adminWorkerPrivate").doc(entry.workerId);
      if (entry.beforePrivate) { batch.set(privRef, entry.beforePrivate); restoredPrivate++; }
      else batch.delete(privRef);
      // NEVER restore private fields back onto public /workers/{id}!
      const cleanPlan = planWorkerPrivacyMigration(entry.workerId, entry.beforeWorker, null);
      batch.set(db.collection("workers").doc(entry.workerId), cleanPlan.publicDoc);
      await batch.commit();
    }
    console.log(JSON.stringify({ mode: "rollback", projectId, restoredPrivate, privateRestoredToPublic: false }, null, 2));
    return;
  }

  const snap = await db.collection("workers").get();
  const plans = [];
  const backupRecords = [];
  const manualReviewRequired = [];

  for (const doc of snap.docs) {
    const workerId = doc.id;
    const beforeWorker = doc.data() || {};
    const pSnap = await db.collection("adminWorkerPrivate").doc(workerId).get();
    const beforePrivate = pSnap.exists ? pSnap.data() : null;
    const plan = planWorkerPrivacyMigration(workerId, beforeWorker, beforePrivate);
    if (plan.manualReviewRequired) manualReviewRequired.push(workerId);
    if (!plan.changed) continue;
    plans.push(plan);
    backupRecords.push({ workerId, beforeWorker, beforePrivate });
  }

  if (auditOnly) {
    console.log(JSON.stringify({ mode: "audit", projectId, scanned: snap.size, dirtyCount: plans.length, manualReviewRequired }, null, 2));
    process.exit(plans.length === 0 ? 0 : 2);
  }

  if (!apply) {
    console.log(JSON.stringify({
      mode: "dry-run", projectId, scanned: snap.size,
      toMigrate: plans.map((p) => ({ workerId: p.workerId, strippedKeys: p.strippedKeys, unknownKeys: p.unknownKeys, needsWvTrim: p.needsWvTrim })),
      manualReviewRequired
    }, null, 2));
    return;
  }

  if (plans.length === 0) {
    console.log(JSON.stringify({ mode: "apply", projectId, scanned: snap.size, committedCount: 0, message: "Already clean." }, null, 2));
    return;
  }

  // Backup + fsync + SHA-256 verify BEFORE first write
  const bk = writeAndVerifyBackup(backupPath, { createdAt: new Date().toISOString(), projectId, records: backupRecords });
  let committedCount = 0;
  for (const p of plans) {
    const batch = db.batch();
    batch.set(db.collection("adminWorkerPrivate").doc(p.workerId), p.privateDoc);
    batch.set(db.collection("workers").doc(p.workerId), p.publicDoc);
    await batch.commit();
    committedCount++;
  }
  console.log(JSON.stringify({ mode: "apply", projectId, backupVerified: bk, committedCount, manualReviewRequired }, null, 2));
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
