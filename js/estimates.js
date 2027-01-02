/**
 * JKFixHub V36 — Shared Job-Linked Itemized Estimates Module
 * ----------------------------------------------------------
 * - Pure validation, arithmetic, and summary helpers (shared by UI + Node tests).
 * - Pure-DOM UI builders using Saffron & Pine tokens (zero inline styles / zero innerHTML).
 * - Explicitly distinguishes ESTIMATE from final bill — zero payment collection,
 *   zero commission, zero automatic acceptance.
 */

export const ESTIMATE_DISCLAIMER = "Estimate only — not a final bill. Final cost may change if scope changes. Pay worker directly (zero commission).";
export const ESTIMATE_LIMITS = Object.freeze({
  labourMax: 200000,
  partsMax: 500000,
  visitMax: 5000,
  scopeMin: 3,
  scopeMax: 800,
  maxVersions: 50
});

export function formatInr(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n) || n < 0) return "₹0";
  return `₹${Math.round(n).toLocaleString("en-IN")}`;
}

export function validateEstimateInput({ labourInr = 0, partsInr = 0, visitChargeInr = 0, scope = "", validHours = 48 } = {}) {
  const labour = Number(labourInr);
  const parts = Number(partsInr);
  const visit = Number(visitChargeInr);
  const cleanScope = String(scope || "").trim();
  const hours = Number(validHours);

  if (!Number.isInteger(labour) || labour < 0 || labour > ESTIMATE_LIMITS.labourMax) {
    return { valid: false, error: `Labour charge must be a whole number between ₹0 and ${formatInr(ESTIMATE_LIMITS.labourMax)}.` };
  }
  if (!Number.isInteger(parts) || parts < 0 || parts > ESTIMATE_LIMITS.partsMax) {
    return { valid: false, error: `Parts estimate must be a whole number between ₹0 and ${formatInr(ESTIMATE_LIMITS.partsMax)}.` };
  }
  if (!Number.isInteger(visit) || visit < 0 || visit > ESTIMATE_LIMITS.visitMax) {
    return { valid: false, error: `Visit charge must be a whole number between ₹0 and ${formatInr(ESTIMATE_LIMITS.visitMax)}.` };
  }
  if (cleanScope.length < ESTIMATE_LIMITS.scopeMin || cleanScope.length > ESTIMATE_LIMITS.scopeMax) {
    return { valid: false, error: `Scope must be ${ESTIMATE_LIMITS.scopeMin}–${ESTIMATE_LIMITS.scopeMax} characters.` };
  }
  const safeHours = Number.isFinite(hours) && hours >= 1 && hours <= 720 ? hours : 48;
  const totalInr = labour + parts + visit;
  if (totalInr <= 0) {
    return { valid: false, error: "Total estimate must be greater than ₹0." };
  }
  const validUntil = new Date(Date.now() + safeHours * 3600000).toISOString();
  return {
    valid: true,
    error: null,
    data: {
      labourInr: labour,
      partsInr: parts,
      visitChargeInr: visit,
      totalInr,
      scope: cleanScope,
      validUntil,
      isEstimate: true,
      disclaimer: ESTIMATE_DISCLAIMER
    }
  };
}

export function computeEstimateSummary(estimates) {
  const list = Array.isArray(estimates)
    ? [...estimates].filter((e) => e && typeof e === "object").sort((a, b) => Number(b.version || 0) - Number(a.version || 0))
    : [];
  const latest = list[0] || null;
  const latestAccepted = list.find((e) => e.status === "accepted") || null;
  const pendingApproval = list.find((e) => e.status === "sent") || null;
  return {
    versions: list,
    versionCount: list.length,
    latest,
    latestAccepted,
    pendingApproval,
    nextVersion: latest ? Number(latest.version || 0) + 1 : 1
  };
}

export function getEstimateStatusLabel(estimate) {
  if (!estimate) return "No estimate yet";
  if (estimate.status === "accepted") return `Accepted estimate (v${estimate.version})`;
  if (estimate.status === "declined") return `Declined estimate (v${estimate.version})`;
  if (estimate.status === "superseded") return `Superseded (v${estimate.version})`;
  return `Awaiting approval (v${estimate.version})`;
}

export function buildEstimateCardNode({ estimate, role = "customer", onAccept, onDecline, onRevise } = {}) {
  const card = document.createElement("section");
  card.className = `sp-estimate-card status-${String(estimate?.status || "none")}`;
  if (!estimate) {
    const empty = document.createElement("p");
    empty.className = "sp-estimate-note";
    empty.textContent = role === "worker"
      ? "Optional: share an itemized estimate before starting repair work."
      : "No itemized estimate sent yet. You can ask the worker in chat.";
    card.appendChild(empty);
    return card;
  }

  const head = document.createElement("div");
  head.className = "sp-estimate-head";
  const badge = document.createElement("span");
  badge.className = "sp-estimate-badge";
  badge.textContent = getEstimateStatusLabel(estimate);
  const tag = document.createElement("span");
  tag.className = "sp-estimate-tag";
  tag.textContent = "ESTIMATE · NOT FINAL BILL";
  head.append(badge, tag);

  const lines = document.createElement("dl");
  lines.className = "sp-estimate-lines";
  [
    ["Labour", formatInr(estimate.labourInr)],
    ["Parts", formatInr(estimate.partsInr)],
    ["Visit charge", formatInr(estimate.visitChargeInr)],
    ["Estimated total", formatInr(estimate.totalInr)]
  ].forEach(([k, v], idx) => {
    const row = document.createElement("div");
    row.className = idx === 3 ? "sp-estimate-row total" : "sp-estimate-row";
    const dt = document.createElement("dt");
    dt.textContent = k;
    const dd = document.createElement("dd");
    dd.textContent = v;
    row.append(dt, dd);
    lines.appendChild(row);
  });

  const scope = document.createElement("p");
  scope.className = "sp-estimate-scope";
  scope.textContent = `Scope: ${estimate.scope || "—"}`;

  const note = document.createElement("p");
  note.className = "sp-estimate-note";
  note.textContent = estimate.disclaimer || ESTIMATE_DISCLAIMER;

  card.append(head, lines, scope, note);

  if (estimate.status === "sent" && role === "customer") {
    const actions = document.createElement("div");
    actions.className = "sp-estimate-actions";
    const accBtn = document.createElement("button");
    accBtn.type = "button";
    accBtn.className = "button primary";
    accBtn.dataset.estimateAction = "accept";
    accBtn.textContent = "Accept Estimate";
    accBtn.addEventListener("click", () => onAccept && onAccept(estimate));
    const decBtn = document.createElement("button");
    decBtn.type = "button";
    decBtn.className = "button subtle";
    decBtn.dataset.estimateAction = "decline";
    decBtn.textContent = "Decline";
    decBtn.addEventListener("click", () => onDecline && onDecline(estimate));
    actions.append(accBtn, decBtn);
    card.appendChild(actions);
  } else if (role === "worker" && typeof onRevise === "function") {
    const actions = document.createElement("div");
    actions.className = "sp-estimate-actions";
    const revBtn = document.createElement("button");
    revBtn.type = "button";
    revBtn.className = "button subtle";
    revBtn.dataset.estimateAction = "revise";
    revBtn.textContent = "Send Revised Estimate";
    revBtn.addEventListener("click", () => onRevise(estimate));
    actions.appendChild(revBtn);
    card.appendChild(actions);
  }

  return card;
}
