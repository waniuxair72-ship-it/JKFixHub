/**
 * JKFixHub V37 — Worker Command Centre Module
 * --------------------------------------------
 * - Timed availability (Available / Busy / Off-duty) with honest expiry (never promises instant arrival).
 * - Configurable locality serviceAreas[] + approximate serviceRadiusKm (never exact home address/GPS).
 * - Observed command metrics (New, Active, Completed, median response time) from loaded jobs.
 * - Opt-in, deduplicated, UID-scoped in-app alerts & unread count (NO background push claims,
 *   NO paid services, NO unsolicited notifications).
 * - Pure DOM builders using Saffron & Pine tokens (zero inline styles / zero innerHTML).
 */

export const AVAILABILITY_OPTIONS = Object.freeze(["Available", "Busy", "Off-duty"]);
export const TIMED_DURATIONS_HOURS = Object.freeze([
  { label: "2 hours", hours: 2 },
  { label: "4 hours", hours: 4 },
  { label: "8 hours", hours: 8 },
  { label: "Until tomorrow", hours: 24 }
]);

const OPTIN_KEY_PREFIX = "jkfixhub_worker_alerts_optin_";
const SEEN_KEY_PREFIX = "jkfixhub_worker_alerts_seen_";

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

export function resolveEffectiveAvailability(worker, nowMs = Date.now()) {
  const raw = String(worker?.availability || "Available");
  const untilMs = parseMs(worker?.availabilityUntil);
  const hasExpiry = Number.isFinite(untilMs);
  const isExpired = hasExpiry && untilMs <= nowMs;
  if (isExpired) {
    return {
      status: "Check availability",
      rawStatus: raw,
      expired: true,
      untilIso: new Date(untilMs).toISOString(),
      label: `Schedule updated — confirm availability (last set: ${raw})`
    };
  }
  if (raw === "Off-duty" || raw === "Offline") {
    return { status: "Off-duty", rawStatus: raw, expired: false, untilIso: hasExpiry ? new Date(untilMs).toISOString() : null, label: hasExpiry ? `Off-duty until ${new Date(untilMs).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "Off-duty" };
  }
  if (raw === "Busy") {
    return { status: "Busy", rawStatus: raw, expired: false, untilIso: hasExpiry ? new Date(untilMs).toISOString() : null, label: hasExpiry ? `Busy until ${new Date(untilMs).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "Busy" };
  }
  return {
    status: "Available",
    rawStatus: raw,
    expired: false,
    untilIso: hasExpiry ? new Date(untilMs).toISOString() : null,
    label: hasExpiry
      ? `Open for requests until ${new Date(untilMs).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
      : "Open for requests (response times vary)"
  };
}

export function workerCoversLocality(worker, locality) {
  const target = String(locality || "").trim().toLowerCase();
  if (!target) return true;
  if (String(worker?.district || "").trim().toLowerCase() === target) return true;
  if (Array.isArray(worker?.serviceAreas)) {
    return worker.serviceAreas.some((a) => String(a || "").trim().toLowerCase() === target);
  }
  return false;
}

export function normalizeServiceAreasInput(rawText) {
  if (typeof rawText !== "string") return [];
  const seen = new Set();
  const out = [];
  for (const part of rawText.split(",")) {
    const clean = part.trim().slice(0, 40);
    const key = clean.toLowerCase();
    if (clean && !seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
    if (out.length >= 10) break;
  }
  return out;
}

export function isEstimateExpired(estimate, nowMs = Date.now()) {
  if (!estimate || !estimate.validUntil) return false;
  const ms = parseMs(estimate.validUntil);
  return Number.isFinite(ms) && ms <= nowMs;
}

export function computeWorkerCommandSummary(requests = []) {
  const list = Array.isArray(requests) ? requests : [];
  let pending = 0;
  let active = 0;
  let completed = 0;
  let confirmed = 0;
  const responseMins = [];
  for (const r of list) {
    const st = String(r?.status || "");
    if (st === "Pending") pending++;
    else if (st === "Accepted" || st === "accepted" || st === "in_progress") active++;
    else if (st === "Completed") {
      completed++;
      if (r?.customerConfirmedCompletion === true) confirmed++;
    }
    const cMs = parseMs(r?.createdAt || r?.submittedAt);
    const aMs = parseMs(r?.acceptedAt);
    if (Number.isFinite(cMs) && Number.isFinite(aMs) && aMs >= cMs) {
      responseMins.push((aMs - cMs) / 60000);
    }
  }
  responseMins.sort((a, b) => a - b);
  const medianMins = responseMins.length
    ? (responseMins.length % 2 === 1 ? responseMins[(responseMins.length - 1) / 2] : (responseMins[responseMins.length / 2 - 1] + responseMins[responseMins.length / 2]) / 2)
    : NaN;
  const medianLabel = !Number.isFinite(medianMins) ? "No data yet" : medianMins < 1 ? "< 1 min" : medianMins < 60 ? `${Math.round(medianMins)} min` : `${(medianMins / 60).toFixed(1)} hr`;
  return { total: list.length, pending, active, completed, confirmed, medianLabel, sampleSize: responseMins.length };
}

export function getWorkerAlertsOptIn(uid) {
  if (!uid || typeof localStorage === "undefined") return false;
  try { return localStorage.getItem(`${OPTIN_KEY_PREFIX}${uid}`) === "1"; } catch { return false; }
}
export function setWorkerAlertsOptIn(uid, enabled) {
  if (!uid || typeof localStorage === "undefined") return;
  try {
    if (enabled) localStorage.setItem(`${OPTIN_KEY_PREFIX}${uid}`, "1");
    else localStorage.removeItem(`${OPTIN_KEY_PREFIX}${uid}`);
  } catch {}
}
export function getSeenAlertIds(uid) {
  if (!uid || typeof localStorage === "undefined") return new Set();
  try {
    const raw = JSON.parse(localStorage.getItem(`${SEEN_KEY_PREFIX}${uid}`) || "[]");
    return new Set(Array.isArray(raw) ? raw.map(String) : []);
  } catch { return new Set(); }
}
export function markAlertsSeen(uid, ids) {
  if (!uid || typeof localStorage === "undefined") return;
  try {
    const merged = Array.from(new Set([...getSeenAlertIds(uid), ...(ids || []).map(String)])).slice(-200);
    localStorage.setItem(`${SEEN_KEY_PREFIX}${uid}`, JSON.stringify(merged));
  } catch {}
}
export function clearWorkerAlertState(uid) {
  if (!uid || typeof localStorage === "undefined") return;
  try {
    localStorage.removeItem(`${SEEN_KEY_PREFIX}${uid}`);
  } catch {}
}

export function buildInAppAlerts({ requests = [], seenIds = new Set(), optIn = false } = {}) {
  if (!optIn) return { alerts: [], unreadCount: 0 };
  const alerts = [];
  const dedup = new Set();
  for (const r of requests || []) {
    if (r?.status !== "Pending") continue;
    const alertId = `req:${r.id}:pending`;
    if (dedup.has(alertId)) continue;
    dedup.add(alertId);
    alerts.push({
      id: alertId,
      requestId: r.id,
      text: `New ${r.service || "service"} request in ${r.district || "your area"}`,
      unread: !seenIds.has(alertId)
    });
  }
  return { alerts, unreadCount: alerts.filter((a) => a.unread).length };
}

export function buildWorkerCommandBarNode({
  summary,
  worker,
  optInAlerts = false,
  unreadCount = 0,
  onToggleAlerts,
  onMarkAllRead,
  onSaveTimedStatus,
  onSaveCoverage,
  activeQueue = "all",
  onSelectQueue
} = {}) {
  const wrap = document.createElement("section");
  wrap.className = "sp-cmd-card";
  wrap.id = "workerCommandCentre";

  const head = document.createElement("div");
  head.className = "sp-cmd-head";
  const title = document.createElement("strong");
  title.textContent = "Command Centre";
  const eff = resolveEffectiveAvailability(worker);
  const statusPill = document.createElement("span");
  statusPill.className = "sp-estimate-badge";
  statusPill.textContent = eff.label;
  head.append(title, statusPill);

  const kpis = document.createElement("div");
  kpis.className = "sp-cmd-kpis";
  [
    ["New", summary.pending],
    ["Active", summary.active],
    ["Done", `${summary.completed} (${summary.confirmed}✓)`],
    ["Median Reply", summary.medianLabel]
  ].forEach(([l, v]) => {
    const t = document.createElement("div");
    t.className = "sp-cmd-kpi";
    const s = document.createElement("span"); s.textContent = l;
    const b = document.createElement("strong"); b.textContent = String(v);
    t.append(s, b);
    kpis.appendChild(t);
  });

  // Queue Tabs
  const tabs = document.createElement("div");
  tabs.className = "sp-cmd-tabs";
  [
    ["all", `All (${summary.total})`],
    ["pending", `New (${summary.pending})`],
    ["active", `Active (${summary.active})`],
    ["completed", `Done (${summary.completed})`]
  ].forEach(([id, label]) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = activeQueue === id ? "button primary" : "button subtle";
    btn.dataset.workerQueue = id;
    btn.textContent = label;
    btn.addEventListener("click", () => onSelectQueue && onSelectQueue(id));
    tabs.appendChild(btn);
  });

  // Opt-in in-app alerts bar (honest: no false background push claim)
  const alertBar = document.createElement("div");
  alertBar.className = "sp-cmd-alert-row";
  const alertBtn = document.createElement("button");
  alertBtn.type = "button";
  alertBtn.id = "workerAlertsOptInBtn";
  alertBtn.className = "button subtle";
  alertBtn.textContent = optInAlerts ? `In-app alerts ON${unreadCount > 0 ? ` (${unreadCount} new)` : ""}` : "Enable in-app alerts";
  alertBtn.addEventListener("click", () => onToggleAlerts && onToggleAlerts(!optInAlerts));
  alertBar.appendChild(alertBtn);
  if (optInAlerts && unreadCount > 0) {
    const readBtn = document.createElement("button");
    readBtn.type = "button";
    readBtn.className = "button subtle";
    readBtn.textContent = "Mark read";
    readBtn.addEventListener("click", () => onMarkAllRead && onMarkAllRead());
    alertBar.appendChild(readBtn);
  }
  const alertNote = document.createElement("span");
  alertNote.className = "sp-estimate-note";
  alertNote.textContent = "In-app only while open (no background push).";
  alertBar.appendChild(alertNote);

  // Timed availability setter
  const availRow = document.createElement("div");
  availRow.className = "sp-cmd-controls";
  const stSel = document.createElement("select");
  stSel.id = "workerTimedStatusSelect";
  stSel.setAttribute("aria-label", "Availability status");
  AVAILABILITY_OPTIONS.forEach((opt) => {
    const o = document.createElement("option");
    o.value = opt; o.textContent = opt;
    o.selected = (worker?.availability === opt || (opt === "Off-duty" && worker?.availability === "Offline"));
    stSel.appendChild(o);
  });
  const durSel = document.createElement("select");
  durSel.id = "workerTimedDurationSelect";
  durSel.setAttribute("aria-label", "Status duration");
  TIMED_DURATIONS_HOURS.forEach((d) => {
    const o = document.createElement("option");
    o.value = String(d.hours); o.textContent = d.label;
    durSel.appendChild(o);
  });
  const setBtn = document.createElement("button");
  setBtn.type = "button";
  setBtn.className = "button subtle";
  setBtn.textContent = "Set status";
  setBtn.addEventListener("click", () => onSaveTimedStatus && onSaveTimedStatus(stSel.value, Number(durSel.value)));
  availRow.append(stSel, durSel, setBtn);

  // Approximate coverage / radius setter (never home address or GPS)
  const covRow = document.createElement("div");
  covRow.className = "sp-cmd-controls";
  const areasInp = document.createElement("input");
  areasInp.type = "text";
  areasInp.id = "workerServiceAreasInput";
  areasInp.placeholder = "Localities (e.g. Main Town, Zainapora)";
  areasInp.maxLength = 240;
  areasInp.value = Array.isArray(worker?.serviceAreas) ? worker.serviceAreas.join(", ") : "";
  const radInp = document.createElement("input");
  radInp.type = "number";
  radInp.id = "workerRadiusKmInput";
  radInp.min = "1"; radInp.max = "50";
  radInp.placeholder = "km";
  radInp.value = worker?.serviceRadiusKm ? String(worker.serviceRadiusKm) : "";
  const covBtn = document.createElement("button");
  covBtn.type = "button";
  covBtn.className = "button subtle";
  covBtn.textContent = "Save area";
  covBtn.addEventListener("click", () => onSaveCoverage && onSaveCoverage(normalizeServiceAreasInput(areasInp.value), radInp.value ? Number(radInp.value) : null));
  covRow.append(areasInp, radInp, covBtn);

  wrap.append(head, kpis, tabs, alertBar, availRow, covRow);
  return wrap;
}
