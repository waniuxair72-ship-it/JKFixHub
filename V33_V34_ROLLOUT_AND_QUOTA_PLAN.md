# JKFixHub — V33/V34 Rollout Checklist, Spark Quota Budget & Scaling Thresholds

## 1. Measured Before / After Performance (`demo-jkfixhub` Emulator)
Reproducible via: `firebase emulators:exec --only firestore --project demo-jkfixhub "node tests/v34-benchmark.mjs"`

Synthetic pilot dataset: **120 verified workers**, **120 `adminWorkerPrivate` docs**, **40 customers**, **180 published reviews** (80 on hot worker `w-001`), **100 service requests**.

| Flow | Queries (Before → After) | Docs Read (Before → After) | Payload (Before → After) | Latency (Before → After) |
| --- | ---: | ---: | ---: | ---: |
| Guest discovery (filtered, p1=12) | 2 → 1 | 300 → 10 (**-96.7%**) | 458 KB → 22 KB (**-95.2%**) | 1212 ms → 53 ms (**23.0×**) |
| Guest discovery (unfiltered, p1=20) | 2 → 1 | 300 → 20 (**-93.3%**) | 458 KB → 44 KB (**-90.3%**) | 1212 ms → 82 ms (**14.8×**) |
| Worker reviews (hot `w-001`, p1=10) | 1 → 1 | 80 → 10 (**-87.5%**) | 85 KB → 11 KB (**-87.5%**) | 106 ms → 40 ms (**2.6×**) |
| Customer requests (p1=25) | 1 → 1 | 60 → 25 (**-58.3%**) | 68 KB → 28 KB (**-58.3%**) | 53 ms → 50 ms (**1.1×**) |
| Admin Workers tab | 4 → 2 | 460 → 100 (**-78.3%**) | 599 KB → 158 KB (**-73.6%**) | 366 ms → 94 ms (**3.9×**) |
| Admin Requests tab | 1 → 1 | 100 → 50 (**-50.0%**) | 113 KB → 57 KB (**-50.0%**) | 68 ms → 55 ms (**1.2×**) |

---

## 2. Firebase Spark Plan Quota Budget (Free Tier — No Billing)
Daily limits: **50,000 reads**, **20,000 writes**, **20,000 deletes**, **1 GiB storage**.

| User Action | V34 Reads / Action | Writes / Action | Notes |
| --- | ---: | ---: | --- |
| Guest homepage / first discovery page | ~20 (filtered: 10–20) | 0 | 60s TTL cache + in-flight dedup |
| Load next discovery page | 20 | 0 | Cursor-paginated, zero global review scan |
| Open worker profile + first 10 reviews | 11 (1 worker + 10 rev) | 0 | 0 extra worker read if warm in discovery cache |
| Submit service request | 5 (rules eval) | 1 | Strict allowlist + 30s duplicate-ID guard |
| Customer / Worker request list open | ≤ 50 | 0 | Bounded `orderBy(createdAt desc) + limit(50)` |
| Active chat message sent | 1–2 | 1–2 | Listener capped at latest 100 messages |
| Admin Workers tab refresh | ≤ 200 (100+100) | 0 | 30s UID-scoped cache; zero `users`/`reviews` full scans |

### Safe Scaling Thresholds
- **Green (Spark Comfortable — < 20k reads/day):** up to **~450–600 active daily visitors** with ~2 discovery pages + 1 profile view each (~18k reads), plus ~150 bookings/day.
- **Yellow (Watch Quota — 20k–35k reads/day):** ~800–1,000 daily visitors or heavy admin refreshing. Actions: lower discovery default `pageSize` from `20 → 12`, lengthen `PUBLIC_WORKERS_CACHE_TTL_MS` from `60s → 180s`, consider limiting admin list fetches to `50`.
- **Red (Approaching Spark Cap — > 35k reads/day):** Add precomputed district/service summary cache doc or evaluate Blaze upgrade with budget alerts **only after** real sustained traffic justifies it.

---

## 3. Coordinated V33 + V34 Production Rollout Checklist (DO NOT RUN YET)

### Phase A — Pre-Cutover Backup & Index Readiness
1. Verify all 12 composite indexes in `firestore.indexes.json` are deployed and status = `ENABLED` (`firebase deploy --only firestore:indexes`).
2. Run read-only audit of production `/workers` docs to list any docs containing private/legacy keys (`adminNotes`, `lastModeratedBy`, `phone`, `email`, `workerVerification.history`, `workerVerification.internalNote`, unknown keys) or missing `workerVerification`.
3. Export a private offline backup of `/workers` and `/adminWorkerPrivate` (`chmod 600`) and record its SHA-256 checksum & document count **before** any write.

### Phase B — Temporary Fail-Closed Cutover Window (V33 Privacy Gate)
4. Deploy `firestore.cutover.rules` (closes public worker `GET`/`LIST`, freezes all worker/admin client writes on `/workers` and `/adminWorkerPrivate`, freezes new `/requests` creates while keeping admin reads alive for auditing).
5. Run backup-verified atomic per-worker migration (dry-run → inspect → apply) to move private metadata/history into `/adminWorkerPrivate/{workerId}`, archive unknown keys privately, and strip `/workers/{workerId}` down to the strict 25-key public allowlist. **Never auto-verify legacy workers missing `workerVerification.status == "Verified"`.**
6. Run post-migration audit confirming **0** dirty public `/workers` docs.

### Phase C — Reopen Hardened V33 Rules + Deploy V34 Frontend
7. Push the V33 + V34 frontend (`sw.js` `jkfixhub-shell-v40`, `js/firestore-service.js`, `js/search.js`, `js/reviews.js`, `js/auth.js`, `js/admin-auth.js`, `js/request.js`, `css/saffron-pine-discovery.css`).
8. Deploy hardened `firestore.rules` (reopens clean public `GET`/`LIST`, enforces strict request creation validation, enforces worker allowlist so stale clients **cannot** reintroduce private fields).
9. Verify live site:
   - Service worker updates to `jkfixhub-shell-v40`.
   - Public discovery `GET`/`LIST` returns clean worker docs (`0` private keys) with pagination working.
   - Worker profile shows honest pre-aggregated rating on partial review page + **Load more reviews** button.
   - Admin Workers/Requests/Reviews load cleanly, `/adminWorkerPrivate` stays `403` to non-admins.
   - `0` console errors, `0` permission-denied regressions on real user journeys.

### Phase D — Safe Rollback Rules
- **Frontend issue:** Roll back GitHub Pages commit only; keep hardened `firestore.rules` deployed so stale/dirty writes stay blocked.
- **Migration issue:** Restore `/adminWorkerPrivate/{id}` from the verified SHA-256 backup **only**. **NEVER** restore private fields (`adminNotes`, `lastModeratedBy`, `phone`, `email`, `workerVerification.history`) back onto public `/workers/{id}`!
- **Index issue:** Old queries stay intact; wait for index build before switching traffic or temporarily lower `pageSize` while keeping strict V33 rules active.

---

## 4. Remaining Risks & Accepted Tradeoffs
- **Worker email-verification policy (`3h`):** Unverified-email workers can still accept assigned requests (`isValidWorkerRequestUpdate` intentionally unchanged per policy).
- **Allow-list vs `LIST` static analyzer:** `firestore.rules` keeps `allow list` on the 3 indexed equality checks (`isVerified`, `status`, `workerVerification.status`) so Firestore compiles list queries; `allow get`, `allow create`, `allow update`, and the cutover gate ensure dirty docs cannot be created, updated, or served during migration.
- **Admin tabs at >100 records:** V34 bounds admin list fetches to `100` newest records to protect Spark quota; once Shopian pilot exceeds 100 workers/requests/reviews, add explicit cursor "Load more" buttons inside `admin.html`.
