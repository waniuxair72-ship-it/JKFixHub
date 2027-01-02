/**
 * JKFixHub V35 — Lightweight Admin Pilot Dashboard (Zero Extra Reads / Zero Public Writes)
 * -----------------------------------------------------------------------------------------
 * Computes strictly OBSERVED pilot metrics from already-loaded admin collections:
 *   - Requests breakdown (Pending, Accepted, Completed, Cancelled, Rejected)
 *   - Acceptance rate: (Accepted + Completed) / (Total - Pending)
 *   - Completion rate: Completed / (Accepted + Completed)
 *   - Cancellation rate: Cancelled / Total
 *   - Response time median & mean (acceptedAt - createdAt, valid timestamps only)
 *   - Open complaints / safety reports count
 * Never invents metrics (shows "No data yet" when denominator is 0) and explicitly flags
 * when any source collection hit the bounded fetch cap (>= cap).
 */

function parseMs(val) {
  if (!val) return NaN;
  if (typeof val === "number") return Number.isFinite(val) ? val : NaN;
  if (typeof val === "string") {
    const ms = Date.parse(val);
    return Number.isFinite(ms) ? ms : NaN;
  }
  if (typeof val === "object") {
    if (typeof val.toMillis === "function") return val.toMillis();
    if (typeof val.seconds === "number") return val.seconds * 1000;
  }
  return NaN;
}

function formatDurationMinutes(mins) {
  if (!Number.isFinite(mins) || mins < 0) return "No data yet";
  if (mins < 1) return "< 1 min";
  if (mins < 60) return `${Math.round(mins)} min`;
  const hrs = mins / 60;
  return `${hrs.toFixed(1)} hr`;
}

export function computePilotMetrics({
  requests = [],
  openReports = 0,
  totalWorkers = 0,
  fetchCap = 100
} = {}) {
  const list = Array.isArray(requests) ? requests : [];
  let pending = 0;
  let accepted = 0;
  let completed = 0;
  let cancelled = 0;
  let rejected = 0;
  let customerConfirmed = 0;
  let customerConfirmedThisWeek = 0;
  const weekAgoMs = Date.now() - 7 * 86400000;
  const responseMins = [];

  for (const r of list) {
    const st = String(r?.status || "").trim();
    if (st === "Pending") pending++;
    else if (st === "Accepted" || st === "accepted" || st === "in_progress") accepted++;
    else if (st === "Completed") {
      completed++;
      if (r?.customerConfirmedCompletion === true) {
        customerConfirmed++;
        const confMs = parseMs(r?.customerConfirmedAt || r?.updatedAt || r?.createdAt);
        if (Number.isFinite(confMs) && confMs >= weekAgoMs) customerConfirmedThisWeek++;
      }
    }
    else if (st === "Cancelled") cancelled++;
    else if (st === "Rejected") rejected++;

    const createdMs = parseMs(r?.createdAt || r?.submittedAt);
    const acceptedMs = parseMs(r?.acceptedAt);
    if (Number.isFinite(createdMs) && Number.isFinite(acceptedMs) && acceptedMs >= createdMs) {
      responseMins.push((acceptedMs - createdMs) / 60000);
    }
  }

  responseMins.sort((a, b) => a - b);
  const total = list.length;
  const decided = total - pending;
  const tookOn = accepted + completed;

  const pct = (num, den) => (den > 0 ? `${Math.round((num / den) * 100)}% (${num}/${den})` : "No data yet");
  const medianMins = responseMins.length > 0
    ? (responseMins.length % 2 === 1
        ? responseMins[(responseMins.length - 1) / 2]
        : (responseMins[responseMins.length / 2 - 1] + responseMins[responseMins.length / 2]) / 2)
    : NaN;
  const meanMins = responseMins.length > 0
    ? responseMins.reduce((a, b) => a + b, 0) / responseMins.length
    : NaN;

  return {
    observedScope: {
      requestsLoaded: total,
      possiblyTruncated: total >= fetchCap,
      workersCount: Number(totalWorkers) || 0,
      fetchCap
    },
    counts: { total, pending, accepted, completed, customerConfirmed, customerConfirmedThisWeek, cancelled, rejected, openReports: Number(openReports) || 0 },
    rates: {
      acceptance: pct(tookOn, decided),
      completion: pct(completed, tookOn),
      cancellation: pct(cancelled, total)
    },
    responseTime: {
      sampleSize: responseMins.length,
      medianLabel: formatDurationMinutes(medianMins),
      meanLabel: formatDurationMinutes(meanMins)
    }
  };
}

export function buildAdminPilotMetricsCard(metrics) {
  const section = document.createElement("section");
  section.className = "admin-pilot-card";
  section.id = "adminPilotMetricsCard";
  section.setAttribute("aria-labelledby", "adminPilotHeading");

  const header = document.createElement("div");
  header.className = "admin-pilot-header";
  const h3 = document.createElement("h3");
  h3.id = "adminPilotHeading";
  h3.textContent = "Pilot Monitor (Observed Data)";
  const badge = document.createElement("span");
  badge.className = "admin-pilot-badge";
  badge.textContent = metrics.observedScope.possiblyTruncated
    ? `Partial window (${metrics.observedScope.requestsLoaded} loaded — older pages exist)`
    : `Observed from ${metrics.observedScope.requestsLoaded} loaded booking${metrics.observedScope.requestsLoaded === 1 ? "" : "s"}`;
  header.append(h3, badge);

  const grid = document.createElement("div");
  grid.className = "admin-pilot-grid";

  const tiles = [
    ["Total Bookings", String(metrics.counts.total), `${metrics.counts.pending} waiting · ${metrics.counts.accepted} active · ${metrics.counts.completed} done`],
    ["Acceptance Rate", metrics.rates.acceptance, `${metrics.counts.rejected} rejected`],
    ["North Star (7d Confirmed)", String(metrics.counts.customerConfirmedThisWeek), `Total confirmed: ${metrics.counts.customerConfirmed}/${metrics.counts.completed}`],
    ["Completion Rate", metrics.rates.completion, `Customer-confirmed: ${metrics.counts.customerConfirmed}/${metrics.counts.completed}`],
    ["Cancellation Rate", metrics.rates.cancellation, `${metrics.counts.cancelled} cancelled`],
    ["Response Time (Median)", metrics.responseTime.medianLabel, `Mean: ${metrics.responseTime.meanLabel} (n=${metrics.responseTime.sampleSize})`],
    ["Open Complaints", String(metrics.counts.openReports), "From Trust & Safety reports queue"]
  ];

  for (const [label, value, sub] of tiles) {
    const tile = document.createElement("div");
    tile.className = "admin-pilot-tile";
    const lbl = document.createElement("span");
    lbl.className = "admin-pilot-label";
    lbl.textContent = label;
    const val = document.createElement("strong");
    val.className = "admin-pilot-value";
    val.textContent = value;
    const note = document.createElement("span");
    note.className = "admin-pilot-sub";
    note.textContent = sub;
    tile.append(lbl, val, note);
    grid.appendChild(tile);
  }

  const footnote = document.createElement("p");
  footnote.className = "admin-pilot-footnote";
  footnote.textContent = "Real observed counts only (0 extra Firestore reads, 0 public analytics writes). Not an estimate — open Bookings/Reports to load older records when truncated.";

  section.append(header, grid, footnote);
  return section;
}
