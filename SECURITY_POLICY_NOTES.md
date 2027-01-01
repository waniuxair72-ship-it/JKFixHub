# JKFixHub — Security Policy Decisions & Index Deployment Guide

## 1. Email Verification Policy Gap on Worker Request Actions
- **Status:** Decided by Uzair on 2027-01-01: retain Option B (the current policy). No new email-verification requirement for worker request actions or contact sharing. Existing ownership, eligibility, admin verification, lifecycle, and consent safeguards remain unchanged.
- **Affected rules (`firestore.rules`):**
  - `isValidWorkerRequestUpdate()` (lines ~188–218)
  - `isValidWorkerContactShareUpdate()` (lines ~220–248)
- **Observed behavior (`demo-jkfixhub` emulator, test `3h`):**
  - A Firebase Auth worker with `email_verified: false` assigned as `workerUid` on a `Pending` request can transition `Pending → Accepted` (`HTTP 200`).
  - Meanwhile, customer request creation (`requests/{requestId}` `allow create`) and worker profile edits (`workers/{workerId}` `allow update`) strictly require `isEmailVerified()`.
- **Decision Options:**
  - **Option A (Strict parity — recommended if all workers use verified email):** Add `isEmailVerified()` to `isValidWorkerRequestUpdate()` and `isValidWorkerContactShareUpdate()`.
  - **Option B (Intentional exception):** Leave unchanged if future phone/SMS-only or admin-verified workers without email verification must accept assigned jobs.

## 2. Worker Discovery Composite Index & Rollout Ordering
Because both `firestore.rules` (`GET` & `LIST`) and `fetchPublicWorkersUncached()` now strictly require:
```text
isVerified == true AND status == "active" AND workerVerification.status == "Verified"
```
the following composite index is added in `firestore.indexes.json`:
```json
{
  "collectionGroup": "workers",
  "queryScope": "COLLECTION",
  "fields": [
    { "fieldPath": "isVerified", "order": "ASCENDING" },
    { "fieldPath": "status", "order": "ASCENDING" },
    { "fieldPath": "workerVerification.status", "order": "ASCENDING" }
  ]
}
```
### Required Safe Production Rollout Order (When Approved Later)
1. **Deploy indexes first:** `firebase deploy --only firestore:indexes` and wait until the `workers` index shows `Enabled`.
2. **Audit / backfill legitimate legacy workers:** Explicitly review any `/workers/{id}` docs with `isVerified == true && status == "active"` that lack `workerVerification.status == "Verified"`. Do **not** blindly auto-verify records — only set `workerVerification.status = "Verified"` with trusted admin evidence (otherwise set `isVerified = false` / leave excluded).
3. **Deploy rules + frontend together:** `firebase deploy --only firestore:rules` and publish the matching `js/firestore-service.js` update so public discovery stays seamlessly available.
4. **Tampered chat remediation check (optional audit):** New rules already block injected non-participants on reads/writes via authoritative `/requests/{chatId}` membership even on pre-existing tampered chat docs.
