# JKFixHub — Final Cumulative V33–V38 Release Checklist

> **Current Status:** Complete Release Candidate verified on **`demo-jkfixhub` emulator only**.  
> **Real Shopian Household / Worker Pilot:** **PENDING** (awaiting review, commit, production deployment, and Stage 1 two-phone rehearsal).  
> **No production access, commit, push, or deploy has been performed yet.**

---

## 1. Cumulative Release Scope (Off Live V32 `0f00486`)
| Version | Summary | Key Guard / Feature |
| --- | --- | --- |
| **V33** | Worker-profile privacy & strict booking hardening | Strict 28-key public `/workers` allowlist, `/adminWorkerPrivate`, strict `isValidRequestCreation`, worker `adminNotes` fallbacks removed, `firestore.cutover.rules`, backup-first atomic migration |
| **V34** | Spark performance & pagination | Eliminated global review scan (**-96.7%** filtered discovery reads, **23×** faster), cursor pagination, honest partial-review ratings, UID-scoped caches, `clearSessionScopedCaches()`, 30s duplicate-booking guard |
| **V35** | Supervised pilot readiness | Customer & admin cursor pagination (`Load older`), silent UID-switch cache wipe, 0-read **Pilot Monitor (Observed Data)**, `SHOPIAN_PILOT_GUIDE.md` |
| **V36** | Trust system | Versioned immutable `/estimates/{requestId}-v{N}` (exact INR sum, explicit accept/decline, revisions require fresh approval), separate one-time customer completion confirmation, honest report categories & disclaimer |
| **V37** | Worker Command Centre | Timed availability (`Available`/`Busy`/`Off-duty` + expiry), approximate `serviceAreas[]` & `serviceRadiusKm` (no GPS/address), queue filter tabs, opt-in deduplicated in-app alerts, `/adminReportPrivate/{reportId}`, timestamp quote expiry |
| **V38** | FixPassport & final RC | Owner-only `/fixPassports/{passportId}` (`manualEntries` only), deterministic `/fixPassports/{passportId}/links/{requestId}` (authoritative `Completed` verification, no duplicates), separate revocable `/fixPassportShares/{requestId}` (deleted on revoke), account deletion wired into `functions/account-lifecycle.js` & `deleteAllUserFixPassports()`, ethical referral links, **North Star: customer-confirmed repairs / week**, authoritative **`/estimateHeads/{requestId}`** enforcing contiguous versions, single actionable quote & strict `Timestamp` expiry |

---

## 2. Exact Release Metadata
- **Branch:** `feat/v33-privacy-booking-hardening`
- **Service Worker Cache Version:** `jkfixhub-shell-v44` ([sw.js](file:///c:/Users/User/Desktop/JKFixHub-GitHub/sw.js))
- **Composite Indexes:** **14** total in [firestore.indexes.json](file:///c:/Users/User/Desktop/JKFixHub-GitHub/firestore.indexes.json)
- **Migration Runners:**
  - Emulator-locked: [migrate_worker_privacy.mjs](file:///c:/Users/User/Desktop/JKFixHub-GitHub/scripts/migrate_worker_privacy.mjs) (permanently restricted to `--emulator` / `demo-*`)
  - Production runner (dry-run default, triple authorization lock, `0o600` + `fsync` + SHA-256 verified backup before writes, atomic per-worker `db.batch()`, `--audit`, safe non-disclosing `--rollback`): [migrate_worker_privacy_prod.mjs](file:///c:/Users/User/Desktop/JKFixHub-GitHub/scripts/migrate_worker_privacy_prod.mjs)
- **Plan / Economics:** Free **Firebase Spark** (zero billing, zero Cloud Functions deploy, zero commission, zero public analytics writes)
- **North Star Metric:** **Customer-confirmed repairs / week** (observed strictly from real `customerConfirmedCompletion === true` records)
- **Existing Worker Policy (`3h`):** Unverified-email workers can still accept assigned requests (unchanged per policy)

---

## 3. Production Rollout Procedure (Execute Only When Explicitly Approved)
1. **Commit & push RC review:** Stage ONLY intended tracked/RC files (never `scratch/`, `.chrome-*`, `*.log`, `*.diff`, `*.txt`, or old report drafts).
2. **Deploy indexes first:** `firebase deploy --only firestore:indexes` → confirm all **14** indexes show `ENABLED`.
3. **Offline SHA-256 private backup:** Export `/workers` and `/adminWorkerPrivate` (`chmod 600`), verify SHA-256 checksum & record count **before** any write.
4. **Enable temporary cutover gate:** Deploy `firestore.cutover.rules` (denies public worker `GET`/`LIST`, freezes worker/admin client writes on `/workers` & `/adminWorkerPrivate`, freezes new `/requests` creation).
5. **Run backup-first atomic migration via `scripts/migrate_worker_privacy_prod.mjs`:** Dry-run → review any `manualReviewRequired` (never auto-verify!) → apply atomically per worker → `--audit` confirms **0** dirty public `/workers` docs.
6. **Push frontend (`jkfixhub-shell-v44`) & deploy hardened `firestore.rules`:**
   - Merge/push RC to `main` (GitHub Pages deploys `jkfixhub-shell-v44`).
   - Deploy `firestore.rules`.
7. **Post-cutover smoke check:** Verify `jkfixhub-shell-v44`, clean public `GET`/`LIST` (`0` private keys), `/adminWorkerPrivate` & `/adminReportPrivate` `403` to non-admins, `/fixPassports` owner-only, `/estimateHeads` active, Admin Pilot Monitor North Star renders cleanly, `0` console errors.
8. **Start Stage 1 of [SHOPIAN_PILOT_GUIDE.md](file:///c:/Users/User/Desktop/JKFixHub-GitHub/SHOPIAN_PILOT_GUIDE.md):** 1 consenting household + 1 verified worker on separate phones over real mobile data.

---

## 4. Safe Rollback Policy
- **Frontend issue:** Revert GitHub Pages commit only; keep hardened `firestore.rules` deployed so stale clients cannot leak private fields.
- **Migration issue:** Restore `/adminWorkerPrivate/{id}` from verified SHA-256 backup only. **NEVER** restore private fields (`adminNotes`, `lastModeratedBy`, `phone`, `email`, `workerVerification.history`) back onto public `/workers/{id}`.
- **Index issue:** Wait for index build; never weaken `firestore.rules`.
