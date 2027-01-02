# JKFixHub — V33/V34/V35 Release Candidate Runbook

> **Status:** Local RC rehearsed on `demo-jkfixhub` **only**. **Nothing committed, pushed, or deployed yet.**

---

## 1. Exact Release Candidate Manifest
- **Branch:** `feat/v33-privacy-booking-hardening` (off live V32 `0f00486`)
- **Service Worker Cache Version:** `jkfixhub-shell-v41` ([sw.js](file:///c:/Users/User/Desktop/JKFixHub-GitHub/sw.js))
- **Firestore Plan:** Free **Spark** (zero billing, zero Cloud Functions deployment required for rollout)
- **Composite Indexes:** 12 total in [firestore.indexes.json](file:///c:/Users/User/Desktop/JKFixHub-GitHub/firestore.indexes.json) (7 existing + 5 V34 indexes)

### Modified Tracked Files (17)
- `css/admin.css`, `css/saffron-pine-discovery.css`
- `firestore.indexes.json`, `firestore.rules`
- `functions/account-lifecycle.js`, `functions/admin-operations.js`, `functions/review-logic.js`, `functions/test/verification-and-review-types.test.js`
- `js/admin-app.js`, `js/admin-auth.js`, `js/auth.js`, `js/customer-requests.js`, `js/firestore-service.js`, `js/membership-schema.js`, `js/request.js`, `js/reviews.js`, `js/search.js`, `js/smart-home.js`
- `sw.js`

### New Tracked Files (8)
- `firestore.cutover.rules` (temporary fail-closed cutover gate)
- `functions/worker-privacy.js` (strict backend allowlist guard)
- `js/admin-pilot-view.js` (0-read observed pilot dashboard)
- `scripts/migrate_worker_privacy.mjs` (backup-first atomic migration)
- `tests/v34-benchmark.mjs`, `tests/v34-pagination-and-cache.mjs`, `tests/v35-pilot-readiness.mjs`
- `SHOPIAN_PILOT_GUIDE.md`, `V33_V34_ROLLOUT_AND_QUOTA_PLAN.md`, `V35_RELEASE_CANDIDATE.md`

---

## 2. Production-Safe Migration & Cutover Procedure (Execute Only When Approved)
1. **Deploy & verify indexes first:**
   `firebase deploy --only firestore:indexes` → confirm all **12** indexes show `ENABLED`.
2. **Read-only pre-flight audit + private backup:**
   - Export `/workers` and `/adminWorkerPrivate` to offline `chmod 600` storage.
   - Verify SHA-256 checksum and exact record count **before** any write.
3. **Enable temporary cutover gate:**
   - Deploy `firestore.cutover.rules` (denies public worker `GET`/`LIST`, freezes worker/admin client writes to `/workers` & `/adminWorkerPrivate`, freezes new `/requests` creation, preserves admin reads).
4. **Run backup-first atomic migration:**
   - Dry-run first (`--dry-run`), inspect any `manualReviewRequired` records (**never auto-verify**).
   - Apply atomically per worker (strips private/unknown keys from `/workers`, saves history/notes/archived unknowns into `/adminWorkerPrivate`, never duplicates `email`/`phone`).
   - Run post-migration audit confirming **0** dirty public `/workers` docs.
5. **Reopen hardened V33 rules + deploy V35 frontend (`jkfixhub-shell-v41`):**
   - Push RC to `main` (GitHub Pages deploys `jkfixhub-shell-v41`).
   - Deploy `firestore.rules` (reopens clean `GET`/`LIST`, enforces strict booking validation & strict worker allowlist blocking stale clients).
6. **Live smoke check (read-only + 1 real rehearsal booking later):**
   - Verify SW `jkfixhub-shell-v41`, discovery `GET`/`LIST` parity, `0` private fields in public JSON, `/adminWorkerPrivate` `403` for non-admins, Admin Pilot Monitor renders cleanly, `0` console errors.

---

## 3. Safe Rollback Rules
- **Frontend issue:** Revert GitHub Pages commit only — keep hardened `firestore.rules` deployed so stale clients cannot reintroduce private fields.
- **Migration issue:** Restore `/adminWorkerPrivate/{id}` from verified SHA-256 backup only. **NEVER** restore private fields (`adminNotes`, `lastModeratedBy`, `phone`, `email`, `workerVerification.history`) onto public `/workers/{id}`.
- **Index issue:** Wait for index build completion; do not weaken `firestore.rules`.

---

## 4. Status Separation
- **Emulator & Browser Tests (`demo-jkfixhub`):** Executed & verified locally (see final report).
- **Real Shopian Household/Worker Pilot:** **PENDING** (awaiting release approval, deployment, and Stage 1 two-phone rehearsal).

---

## 5. V36 Trust System Delta
- **Service Worker Cache Version:** `jkfixhub-shell-v42` (includes `./js/estimates.js`)
- **Composite Indexes:** **13** total (`estimates`: `requestId ASC, version DESC` added)
- **New Collection:** `/estimates/{estimateId}` (versioned `${requestId}-v${version}`, strictly participant/admin readable, immutable accepted/declined versions, exact INR arithmetic enforced in `firestore.rules`, frozen on client writes during `firestore.cutover.rules` if needed)
- **New Modules/Files:** `js/estimates.js`, `tests/v36-trust-system.mjs`
- **Updated Surfaces:** `js/customer-requests.js` (estimate accept/decline + one-time completion confirmation), `js/worker-dashboard.js` (send/revise estimate + confirmed badge), `js/chat.js` (compact quote status strip), `js/reports.js` & `index.html` (V36 issue categories + honest disclaimer), `js/admin-pilot-view.js` (observed customer-confirmed count)

---

## 6. V37 Worker Command Centre Delta
- **Service Worker Cache Version:** `jkfixhub-shell-v43` (includes `./js/worker-command.js`)
- **Rules Additions:**
  - `/workers/{workerId}` allowlist adds `serviceAreas` (list `<= 10`), `serviceRadiusKm` (`1..50` or null), `availabilityUntil` (ISO/timestamp/null), and `'Off-duty'` availability enum.
  - `/adminReportPrivate/{reportId}` (`allow read, write: if isAdmin();`) stores internal moderation notes & `caseHistory[]` off reporter-readable `/reports/{reportId}`.
  - `/estimates/{estimateId}` enforces `request.time <= resource.data.validUntil` on accept when `validUntil` is a timestamp.
- **New Files:** `js/worker-command.js`, `tests/v37-worker-command-and-edges.mjs`
