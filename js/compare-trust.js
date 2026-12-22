// ============================================================================
// #COMPARE_TRUST — 2–3 Worker Compare Tray & Explainable Trust Popover
// ============================================================================
// Uses sessionStorage + already-loaded worker objects (0 extra Firestore reads).
// Strict CSP safe (zero inline styles or onclick attributes).
// ============================================================================

import { formatStartingRate } from "./worker-share.js";
import { isWorkerOfficiallyVerified } from "./membership-schema.js";

const COMPARE_KEY = "jkfixhub_compare_uids";
export const MAX_COMPARE_WORKERS = 3;

let activePopover = null;
let activeTrigger = null;

export function getCompareIds() {
  try {
    const raw = JSON.parse(sessionStorage.getItem(COMPARE_KEY) || "[]");
    return Array.isArray(raw) ? raw.map(String).slice(0, MAX_COMPARE_WORKERS) : [];
  } catch (_) {
    return [];
  }
}

export function setCompareIds(ids) {
  const unique = [...new Set((ids || []).map(String))].slice(0, MAX_COMPARE_WORKERS);
  try { sessionStorage.setItem(COMPARE_KEY, JSON.stringify(unique)); } catch (_) {}
  return unique;
}

export function pruneCompareIds(loadedWorkers) {
  const validSet = new Set((loadedWorkers || []).map((w) => String(w.workerUid || w.uid || w.id || "")));
  const next = getCompareIds().filter((id) => validSet.has(id));
  setCompareIds(next);
  return next;
}

export function toggleCompareId(uid, { showToast = null } = {}) {
  const clean = String(uid || "");
  if (!clean) return getCompareIds();
  const current = getCompareIds();
  if (current.includes(clean)) {
    return setCompareIds(current.filter((x) => x !== clean));
  }
  if (current.length >= MAX_COMPARE_WORKERS) {
    if (typeof showToast === "function") showToast(`Compare up to ${MAX_COMPARE_WORKERS} workers at once.`);
    return current;
  }
  return setCompareIds([...current, clean]);
}

export function clearCompareIds() {
  setCompareIds([]);
}

export function closeTrustPopover() {
  if (activePopover) {
    activePopover.remove();
    activePopover = null;
  }
  if (activeTrigger) {
    activeTrigger.setAttribute("aria-expanded", "false");
    activeTrigger = null;
  }
}

const TRUST_COPY = Object.freeze({
  verified: {
    title: "Verified Profile",
    body: "Approved and reviewed by JKFixHub admin. Please still confirm exact price and work scope directly with the worker before starting."
  },
  top_rated: {
    title: "Top Rated",
    body: "Earned a verified-work rating of 4.7★ or higher from real completed customer reviews on JKFixHub."
  },
  featured: {
    title: "Top Trusted (Featured)",
    body: "Highlighted by JKFixHub team for strong reliability and local service quality in your area."
  },
  sponsored: {
    title: "Sponsored Placement (Paid)",
    body: "Paid promotional slot. Strictly separate from verification checks and customer rating scores."
  }
});

/**
 * Opens an accessible explainable trust popover anchored cleanly on screen.
 */
export function openTrustPopover(badgeType, triggerEl, worker = null) {
  const same = activeTrigger === triggerEl;
  closeTrustPopover();
  if (same) return;

  const info = TRUST_COPY[badgeType] || TRUST_COPY.verified;
  const pop = document.createElement("div");
  pop.className = "p6-trust-popover";
  pop.id = "p6TrustPopover";
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", info.title);

  const head = document.createElement("div");
  head.className = "p6-trust-popover-head";
  head.appendChild(Object.assign(document.createElement("strong"), { textContent: info.title }));
  const closeBtn = Object.assign(document.createElement("button"), { type: "button", className: "p6-trust-close", textContent: "×" });
  closeBtn.setAttribute("aria-label", "Close explanation");
  closeBtn.addEventListener("click", (e) => { e.stopPropagation(); closeTrustPopover(); });
  head.appendChild(closeBtn);

  const body = document.createElement("p");
  body.className = "p6-trust-popover-body";
  let extra = "";
  if (badgeType === "top_rated" && worker) {
    const avg = Number(worker.verifiedWorkAverage ?? worker.rating);
    const cnt = Number(worker.verifiedWorkCount ?? worker.reviewCount ?? 0);
    if (!Number.isNaN(avg) && cnt > 0) extra = ` Current score: ${avg.toFixed(1)}★ (${cnt} review${cnt === 1 ? "" : "s"}).`;
  }
  body.textContent = info.body + extra;

  pop.append(head, body);
  pop.addEventListener("click", (e) => e.stopPropagation());
  document.body.appendChild(pop);

  if (triggerEl && typeof triggerEl.setAttribute === "function") {
    triggerEl.setAttribute("aria-expanded", "true");
    activeTrigger = triggerEl;
  }
  activePopover = pop;
}

/**
 * Renders the bottom-docked Compare Tray only when >= 1 worker is selected.
 */
export function syncCompareTray(loadedWorkers, { onOpenCompare, onClear } = {}) {
  const ids = pruneCompareIds(loadedWorkers);
  let tray = document.getElementById("p6CompareTray");
  if (ids.length === 0) {
    if (tray) tray.remove();
    document.body.classList.remove("has-compare-tray");
    return;
  }
  document.body.classList.add("has-compare-tray");
  if (!tray) {
    tray = document.createElement("div");
    tray.id = "p6CompareTray";
    tray.className = "p6-compare-tray";
    tray.setAttribute("role", "region");
    tray.setAttribute("aria-label", "Compare selected workers");
    document.body.appendChild(tray);
  }
  tray.replaceChildren();

  const label = document.createElement("span");
  label.className = "p6-compare-tray-label";
  label.textContent = `Compare (${ids.length}/${MAX_COMPARE_WORKERS})`;

  const acts = document.createElement("div");
  acts.className = "p6-compare-tray-actions";

  const openBtn = Object.assign(document.createElement("button"), {
    type: "button",
    id: "p6OpenCompareBtn",
    className: "button primary",
    textContent: ids.length >= 2 ? "Compare Now" : "Pick 1 more"
  });
  openBtn.disabled = ids.length < 2;
  openBtn.addEventListener("click", () => { if (typeof onOpenCompare === "function") onOpenCompare(ids); });

  const clrBtn = Object.assign(document.createElement("button"), {
    type: "button",
    id: "p6ClearCompareBtn",
    className: "button subtle",
    textContent: "Clear"
  });
  clrBtn.addEventListener("click", () => {
    clearCompareIds();
    syncCompareTray(loadedWorkers, { onOpenCompare, onClear });
    if (typeof onClear === "function") onClear();
  });

  acts.append(openBtn, clrBtn);
  tray.append(label, acts);
}

/**
 * Builds the side-by-side comparison modal content from strictly real loaded fields.
 */
export function buildCompareSheetNode(selectedWorkers, { onViewProfile, onRequestWorker, featuredIds = [], sponsoredMap = new Map() } = {}) {
  const wrap = document.createElement("div");
  wrap.className = "p6-compare-grid";

  selectedWorkers.forEach((w) => {
    const key = String(w.workerUid || w.uid || w.id || "");
    const card = document.createElement("article");
    card.className = "p6-compare-col";

    const badges = [];
    if (sponsoredMap.has(key)) badges.push("Sponsored");
    if (featuredIds.includes(key)) badges.push("Top Trusted");
    if (isWorkerOfficiallyVerified(w)) badges.push("Verified");

    const vwCnt = Number(w.verifiedWorkCount ?? w.reviewCount ?? 0);
    const avg = Number(w.verifiedWorkAverage ?? w.rating);
    const ratingStr = vwCnt > 0 && !Number.isNaN(avg) ? `${avg.toFixed(1)}★ (${vwCnt})` : "New worker";

    const title = Object.assign(document.createElement("h3"), { textContent: w.name || "Specialist" });
    card.appendChild(title);

    const rows = [
      ["Trade", w.service || "—"],
      ["Area", [w.area, w.district].filter(Boolean).join(", ") || "—"],
      ["Starting Rate", formatStartingRate(w, { includeNoneLabel: true })],
      ["Rating", ratingStr],
      ["Experience", w.experience || "Not listed"],
      ["Availability", w.availability || "Available"],
      ["Badges", badges.length > 0 ? badges.join(" · ") : "Standard"]
    ];
    rows.forEach(([k, v]) => {
      const r = document.createElement("div");
      r.className = "p6-compare-row";
      r.append(
        Object.assign(document.createElement("span"), { textContent: k }),
        Object.assign(document.createElement("strong"), { textContent: v })
      );
      card.appendChild(r);
    });

    const btnRow = document.createElement("div");
    btnRow.className = "p6-compare-col-actions";
    const viewBtn = Object.assign(document.createElement("button"), { type: "button", className: "button subtle", textContent: "View" });
    viewBtn.addEventListener("click", () => onViewProfile?.(w));
    const reqBtn = Object.assign(document.createElement("button"), { type: "button", className: "button primary", textContent: "Book" });
    reqBtn.addEventListener("click", () => onRequestWorker?.(w));
    btnRow.append(viewBtn, reqBtn);
    card.appendChild(btnRow);

    wrap.appendChild(card);
  });

  return wrap;
}
