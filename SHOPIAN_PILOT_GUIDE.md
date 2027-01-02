# JKFixHub — Supervised Shopian Pilot Guide

> **Status:** Ready to begin **after** V33/V34/V35 release candidate approval and deployment. Zero production bookings have been created and no external households/workers have been contacted.

---

## Model & Principles
- **Zero commission:** Workers keep 100% of what they earn; payment happens directly between household and worker.
- **Consent-based contact sharing:** Phone/WhatsApp stays private until the worker explicitly opts in on an accepted job (or customer opts in on request).
- **Verified only:** Public discovery shows only officially verified, active technicians (`workerVerification.status == "Verified"`).
- **Honest feedback:** Zero-review workers show `"New"`, partial review pages never fake a complete average.

---

## Stage 1 — Two-Phone Rehearsal (1 Consenting Household + 1 Verified Worker)
**Goal:** Confirm the complete real-world mobile flow end-to-end on two separate phones over real mobile data (4G/Jio/Airtel) before inviting more households.

### Before Starting
- Confirm the worker is signed up, email-verified, and marked `Verified` + `active` inside `admin.html`.
- Confirm the household has signed up and verified their email address.
- Explain clearly: *"This is a supervised pilot. Payment is direct (zero commission). Share your phone number only when you're comfortable."*

### Step-by-Step Rehearsal Checklist
1. **Household phone:** Open JKFixHub → filter **Shopian** + worker's trade → open worker profile (confirm honest rate tag & rating/new status).
2. **Household phone:** Submit a real booking with clear description & locality (leave contact share off initially to test privacy).
3. **Worker phone:** Open Worker Dashboard → confirm new `Pending` booking appears → tap **Accept**.
4. **Both phones:** Exchange 2–3 messages inside the private in-app chat → verify messages stay in exact chronological order.
5. **Worker phone:** Toggle **Share WhatsApp & Call** ON → confirm WhatsApp/Call buttons appear on Household phone.
6. **Worker phone:** Toggle **Share WhatsApp & Call** OFF (or tap **Mark Completed**) → confirm contact disappears/scrubs immediately on Household phone.
7. **Household phone:** Submit a genuine review for the completed job → verify it appears cleanly on the worker profile and in Admin Panel → Reviews.
8. **Admin check:** Open `admin.html` → Home → **Pilot Monitor (Observed Data)** → confirm `Total Bookings`, `Acceptance Rate`, `Completion Rate`, `Response Time`, and `Open Complaints` reflect the real booking accurately.

---

## Stage 2 — Supervised Local Pilot (10–20 Real Bookings)
Once Stage 1 passes with zero blockers:
- Invite **5–10 local households** and **3–5 verified Shopian technicians** (Electrician, Plumbing, Appliance/Geyser repair).
- Supervise the first **10–20 real bookings** daily via `admin.html` → **Home** (Pilot Monitor + Waiting 24h+ Bookings + Open Reports).
- Keep a quick manual log of any friction (confusion over email verification, slow mobile load, unclear pricing, or delayed worker replies).

### Onboarding (Simple 30-Second Script)
- **For households:** *"Search Shopian by trade, pick a verified worker, send a short request, chat first, and agree on the final price directly with the worker."*
- **For workers:** *"Accept only jobs you can actually reach, reply politely in chat, toggle WhatsApp/Call sharing only when ready, and mark jobs Completed when finished."*

### Support & Escalation
- **Stale request (>24h Pending):** Admin checks `Waiting 24h+ Bookings` in `admin.html` and reassigns or follows up.
- **Safety complaint / dispute:** User taps **Report** → appears immediately in Admin **Reports** queue. For urgent safety concerns, pause the account via Admin Panel and use `suspensionReason` (plain user-facing message; keep staff notes strictly private in `adminWorkerPrivate`).
- **Offline / slow 3G/4G:** App shows clear loading/retry/offline banners and reuses the same booking ID for 30s so tapping Submit twice never creates duplicate bookings.

### Feedback (Ask After Every 3–5 Jobs)
1. Was it obvious how to find a worker and send/accept a booking?
2. Did chat messages arrive quickly and in the right order?
3. Did both sides feel comfortable with the privacy/contact-sharing toggle?
4. Would you use JKFixHub again without someone guiding you?

---

## Safety & Privacy Checklist
- Never store or ask for passwords, OTPs, or Aadhaar photos in chat or public profiles.
- Never promise fixed prices — starting rates are transparent estimates; final payment is agreed directly.
- Never auto-verify legacy/unreviewed worker accounts.
- Honor account deletion requests promptly via the existing deletion queue & `delete-account.html`.

---

## Go / No-Go Success Criteria (After 10–20 Real Bookings)
**Go (expand to more Shopian localities):**
- **≥ 80%** of real bookings reach `Accepted` or `Completed` (or clearly explained cancellation).
- **0** privacy leaks (private contact or admin notes visible to unauthorized users).
- **0** duplicate bookings or out-of-order chat incidents.
- **≥ 4 / 5** average clarity feedback from consenting households & workers.
- Daily Firestore usage stays in **Green (< 20,000 reads/day)** on the Spark plan.

**Pause & Fix (No-Go):**
- Any `permission-denied` error during normal verified customer/worker/admin flows.
- Any private data leak or stale client writing disallowed fields to `/workers`.
- Repeated confusion preventing booking without manual coaching.

---

## V36 Trust Additions (Estimates, Confirmation & Support)
- **Itemized Estimates (optional):** Worker may send an itemized INR quote (`labour`, `parts`, `visit charge`, `scope`, `validUntil`) on an accepted job. Customer explicitly accepts or declines. Revisions create a new version (`v2`, `v3`...) requiring fresh approval; accepted versions stay immutable forever. Always labeled as an estimate — not a final bill, zero payment collection, zero commission.
- **Separate Completion Confirmation:** After a worker marks a job `Completed`, the customer can tap **Confirm Repair Completed** once. Admin Pilot Monitor tracks `Customer-confirmed: X/Y` separately.
- **Honest Support & Reports:** Categories include `Estimate or pricing disagreement`, `Missed visit / no-show`, `Incomplete or poor repair`, and `Abusive or unsafe conduct`. Reports are reviewed manually with private `caseHistory`. JKFixHub does not process payments, issue refunds, guarantee repairs, or claim government background checks.

---

## V37 Worker Command Centre
- **Timed Availability:** Workers set `Available`, `Busy`, or `Off-duty` with an explicit duration (`2h`, `4h`, `8h`, `Until tomorrow`). After expiry, customers see an honest `"Schedule updated — confirm availability"` label (never promises instant arrival).
- **Service Areas & Approximate Radius:** Workers configure locality tags (`serviceAreas[]`, max 10) and approximate radius (`1–50 km`) within their district — **never** exact home address or GPS coordinates.
- **Opt-In In-App Alerts:** Off by default; UID-scoped deduplicated unread counter while the app is open (no background push claims, no paid services, no unsolicited notifications).
- **Private Report Notes:** Internal staff `note` and `caseHistory[]` live strictly in admin-only `/adminReportPrivate/{reportId}` — never in reporter-readable `/reports/{reportId}`.
