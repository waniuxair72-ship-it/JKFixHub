# JKFixHub V32 — Release candidate checklist

Date: 2027-01-01. Baseline: feature branch `feat/v32-saffron-pine-foundation`, commit `509549ae851911b9a84028c5d18544040714a2ae`. The production release is still V31 (`7ac1031`). At preparation time no production rule deployment, worker migration, billing change, or public release was performed. The separately approved index creation and read-only worker audit are documented below.

## Local candidate

- Scoped storefront-only toast styling now uses Saffron & Pine theme tokens.
- Review GET checks guard a nonexistent resource; LIST authorization remains unchanged. A missing review is still denied for an unrelated caller; the app handles the expected absence/denial. Do not broadly permit missing or private review reads merely to suppress a warning.
- Shell cache is `jkfixhub-shell-v39`; 70 of 70 listed local assets exist.
- A local, untracked E2E harness now waits for authoritative Firestore persistence after optimistic UI changes. The first run raced the Pending-to-Accepted write; the rerun passed after polling (no app behavior changed to force a pass).
- The original technician photograph is not in the checkout; the optimized, visually reviewed Kashmir landscape remains. Decide whether to swap it before final approval.

## Hosted index progress

2027-01-01: The project owner approved creation of **one** production index on the default Firestore database. The required worker index (workers, isVerified ASC, status ASC, workerVerification.status ASC, Collection scope) was submitted and subsequently confirmed Enabled in the Firebase console; all seven indexes are now Enabled. Spark plan unchanged. No record migration, rules deployment, or website publication performed. Index readiness gate passed; hosted query smoke test remains outstanding.

## Hosted worker verification audit

2027-01-01: A read-only Firebase console audit confirmed all current active verified worker records meet the nested verification requirement, with existing admin-backed verification metadata. No legacy inconsistencies were found; no backfill or record changes required at this snapshot. This admin-console audit does not prove the public client query is accepted by deployed rules. No personal identifiers are retained in this report.

## Fresh verification

- `node --check sw.js`: passed. `git diff --check`: passed. Earlier same-day check: 12 of 12 changed JS files passed syntax checks.
- `node --test functions/test/*.test.js`: 86/86 passed (12 suites).
- Firebase CLI 15.36.0, Java 21, `demo-jkfixhub` local Auth/Firestore only: `scratch/test_v32_full_security_matrix.mjs` passed 36/36. The project owner selected the existing worker email policy (Option B); these tests reflect that decision, not an assertion of mandatory verification.
- `scratch/test_v32_ui_emulator_e2e.mjs`: passed full real-browser journey on rerun: verified discovery, actual local email sign-in, request creation, accept, real chat, contact consent/revoke, completion and review. Zero production Firebase requests; no uncaught app errors. Expected missing-review authorization warning and transient account-switch listener warnings were observed. A rapid account switch can also leave a short-lived celebration overlay; verify on a physical phone before release.
- Required index definition is present, JSON parses, seven composite indexes in config. This is not proof that a hosted index exists or has finished building: the Firestore emulator does not track composite indexes.
- Final local diff reviewed before committing the release candidate. Existing scratch test artifacts and debug logs are not release assets. For reproducibility, retain the reviewed synthetic test scripts locally or in a non-public QA directory; do not publish credentials, logs, screenshots or fixture data. A simple changed-line scan found no private-key or common API-token signatures; not a guarantee of absence of secrets.

Re-run from this checkout only, with compatible Java and Firebase CLI, loopback ports 8085/9099 free and the test project explicit:

```
node --test functions/test/*.test.js
firebase.cmd emulators:exec --only auth,firestore --project demo-jkfixhub "node scratch/test_v32_full_security_matrix.mjs"
firebase.cmd emulators:exec --only auth,firestore --project demo-jkfixhub "node scratch/test_v32_ui_emulator_e2e.mjs"
```

Never run these fixture scripts against a production endpoint. Synthetic email, worker names, and phone numbers in tests do not represent actual users.

## Gates before public release (separate approval required)

1. Approve the local visual layout on laptop and a real phone in both themes. Worker email-verification decision: retain current behavior (the project owner approved Option B on 2027-01-01). No rule change required; continue to enforce ownership and consent safeguards.
2. Inspect the intended hosted Firebase project's index inventory, without changing data. With separate approval, create only the missing worker discovery index; check that it is enabled/ready, not merely submitted. Compare existing remote indexes first; do not delete any unrelated index. Verify the exact worker discovery query using synthetic records in an authorized hosted **test** project (or record the missing hosted test explicitly; do not claim it passed). Do not upgrade billing.
3. Worker verification audit PASSED (existing workers consistent on 2027-01-01); no backfill needed at this snapshot. Recheck if worker records change before release. Never automatically mark a worker verified.
4. Plan a controlled maintenance window and confirm the target project, Pages publishing branch, backups, rollback plan and approval. Prefer a tested V32 frontend/query rollout before the stricter rule cutover if compatibility is demonstrated; otherwise coordinate the cutover during maintenance. GitHub Pages and Firestore rules are not an atomic release. V31 cached clients may receive permission-denied until updated because their query lacks the new predicate; prompt refresh/update rather than weaken the verification boundary. Do not reopen the repaired chat-membership vulnerability to roll back a UI issue.
5. After approval, commit the reviewed candidate, publish/merge the intended frontend and deploy the narrowly scoped index/rules changes in the agreed order. Do not deploy Functions or change billing as part of this release. Verify hosted page version, worker discovery, auth, booking, contact consent, review and admin access using approved synthetic/staging testing; avoid production writes without specific approval. Check mobile, desktop and PWA upgrade from shell V31 to V39. If a gate fails, pause release and preserve the security fix.

Primary references:
- https://firebase.google.com/docs/emulator-suite/connect_firestore#how_the_cloud_firestore_emulator_differs_from_production
- https://firebase.google.com/docs/firestore/query-data/indexing
- https://firebase.google.com/docs/firestore/security/rules-query
