/**
 * JKFixHub V38 — FixPassport (Private Household Appliance / Service History)
 * --------------------------------------------------------------------------
 * - Default strictly private to owning customer.
 * - Clearly distinguishes "Verified Platform Job" from "Manual Entry".
 * - Optional request-scoped sharing with assigned worker UIDs (revocable anytime).
 * - ZERO public QR containing personal records, addresses, contacts, or serial numbers.
 * - Opt-in in-app maintenance reminders only (no background push).
 * - Ethical user-initiated referral/profile link helper (no spam, fake reviews, or paid badges).
 */

export const APPLIANCE_TYPES = Object.freeze([
  "Geyser / Water Heater",
  "Washing Machine",
  "Refrigerator",
  "Room Heater / Bukhari",
  "Electrical Panel / MCB",
  "Plumbing / Pipes",
  "TV / Electronics",
  "Other Appliance"
]);

export function validatePassportInput({ name = "", applianceType = "", brand = "", model = "", reminderDays = null } = {}) {
  const cleanName = String(name || "").trim();
  const cleanType = String(applianceType || "").trim();
  const cleanBrand = String(brand || "").trim().slice(0, 60);
  const cleanModel = String(model || "").trim().slice(0, 60);
  if (cleanName.length < 1 || cleanName.length > 80) {
    return { valid: false, error: "Appliance name must be 1–80 characters." };
  }
  if (cleanType.length < 1 || cleanType.length > 60) {
    return { valid: false, error: "Select an appliance type." };
  }
  let safeReminder = null;
  if (reminderDays !== null && reminderDays !== "" && reminderDays !== undefined) {
    const n = Number(reminderDays);
    if (!Number.isInteger(n) || n < 30 || n > 730) {
      return { valid: false, error: "Reminder interval must be 30–730 days (or leave blank)." };
    }
    safeReminder = n;
  }
  return {
    valid: true,
    error: null,
    data: { name: cleanName, applianceType: cleanType, brand: cleanBrand || null, model: cleanModel || null, reminderDays: safeReminder }
  };
}

export function buildVerifiedJobEntry(request, acceptedEstimate = null) {
  if (!request || request.status !== "Completed") return null;
  const dateStr = request.completedAt || request.updatedAt || request.createdAt || new Date().toISOString();
  return {
    source: "verified_job",
    requestId: String(request.id || request.requestId),
    workerName: String(request.workerName || "Verified Technician").slice(0, 80),
    service: String(request.service || "Service").slice(0, 60),
    summary: String(request.problemDescription || request.description || "Completed platform repair").slice(0, 300),
    acceptedEstimateInr: acceptedEstimate && Number.isFinite(Number(acceptedEstimate.totalInr)) ? Number(acceptedEstimate.totalInr) : null,
    customerConfirmed: request.customerConfirmedCompletion === true,
    date: String(dateStr).slice(0, 40)
  };
}

export function buildManualPassportEntry({ date = "", summary = "", costInr = null } = {}) {
  const cleanSummary = String(summary || "").trim().slice(0, 300);
  if (cleanSummary.length < 3) return null;
  const numCost = costInr === null || costInr === "" || costInr === undefined ? null : Number(costInr);
  return {
    source: "manual",
    requestId: null,
    summary: cleanSummary,
    manualCostInr: Number.isFinite(numCost) && numCost >= 0 ? Math.round(numCost) : null,
    customerConfirmed: false,
    date: date ? String(date).slice(0, 40) : new Date().toISOString().slice(0, 10)
  };
}

export function computeMaintenanceReminder(passport, nowMs = Date.now()) {
  if (!passport || !Number.isInteger(passport.reminderDays)) return null;
  const entries = Array.isArray(passport.entries) ? passport.entries : [];
  let latestMs = NaN;
  for (const e of entries) {
    const ms = Date.parse(e?.date || "");
    if (Number.isFinite(ms) && (!Number.isFinite(latestMs) || ms > latestMs)) latestMs = ms;
  }
  if (!Number.isFinite(latestMs)) return { due: false, daysLeft: passport.reminderDays, label: `Opt-in reminder set every ${passport.reminderDays} days (in-app only).` };
  const dueMs = latestMs + passport.reminderDays * 86400000;
  const daysLeft = Math.ceil((dueMs - nowMs) / 86400000);
  return {
    due: daysLeft <= 0,
    daysLeft,
    label: daysLeft <= 0
      ? `Maintenance check due (in-app reminder — ${passport.reminderDays}-day schedule).`
      : `Next optional check in ${daysLeft} day${daysLeft === 1 ? "" : "s"} (in-app only).`
  };
}

/**
 * Exports sanitized FixPassport history (zero internal UIDs, addresses, phone numbers, or serial numbers).
 */
export function exportPassportsJson(passports = []) {
  const safe = (Array.isArray(passports) ? passports : []).map((p) => ({
    name: p.name,
    applianceType: p.applianceType,
    brand: p.brand || null,
    model: p.model || null,
    reminderDays: p.reminderDays || null,
    entries: (Array.isArray(p.entries) ? p.entries : []).map((e) => ({
      source: e.source === "verified_job" ? "verified_job" : "manual",
      date: e.date,
      summary: e.summary,
      ...(e.acceptedEstimateInr != null ? { acceptedEstimateInr: e.acceptedEstimateInr } : {}),
      ...(e.manualCostInr != null ? { manualCostInr: e.manualCostInr } : {}),
      customerConfirmed: Boolean(e.customerConfirmed)
    }))
  }));
  return JSON.stringify({ exportedAt: new Date().toISOString(), format: "JKFixHub FixPassport v1", passports: safe }, null, 2);
}

/**
 * Ethical, user-initiated share/referral link (reuses existing URLs; zero spam or paid claims).
 */
export function buildEthicalReferralLink(baseUrl, workerUid = null) {
  const cleanBase = String(baseUrl || "https://waniuxair72-ship-it.github.io/JKFixHub/").split("?")[0].split("#")[0];
  if (workerUid && /^[a-zA-Z0-9_-]{3,128}$/.test(String(workerUid))) {
    return `${cleanBase}?worker=${encodeURIComponent(String(workerUid))}`;
  }
  return cleanBase;
}

export function buildFixPassportPanelNode({
  passports = [],
  completedRequests = [],
  onCreate,
  onLinkJob,
  onAddManual,
  onToggleShare,
  onDelete,
  onExport
} = {}) {
  const section = document.createElement("section");
  section.className = "sp-cmd-card";
  section.id = "myFixPassportsPanel";

  const head = document.createElement("div");
  head.className = "sp-cmd-head";
  const h3 = document.createElement("strong");
  h3.textContent = "My FixPassports (Private History)";
  const expBtn = document.createElement("button");
  expBtn.type = "button";
  expBtn.className = "button subtle";
  expBtn.textContent = "Export JSON";
  expBtn.addEventListener("click", () => onExport && onExport());
  head.append(h3, expBtn);

  const privacyNote = document.createElement("p");
  privacyNote.className = "sp-estimate-note";
  privacyNote.textContent = "Private to you by default. No public QR codes, home addresses, phone numbers, or serial numbers are stored or shared.";

  // Create form
  const form = document.createElement("form");
  form.className = "sp-cmd-controls";
  form.noValidate = true;
  const nameInp = Object.assign(document.createElement("input"), { type: "text", placeholder: "Appliance name (e.g. Kitchen Geyser)", maxLength: 80 });
  const typeSel = document.createElement("select");
  typeSel.setAttribute("aria-label", "Appliance type");
  APPLIANCE_TYPES.forEach((t) => { const o = document.createElement("option"); o.value = t; o.textContent = t; typeSel.appendChild(o); });
  const brandInp = Object.assign(document.createElement("input"), { type: "text", placeholder: "Brand (optional)", maxLength: 60 });
  const remInp = Object.assign(document.createElement("input"), { type: "number", placeholder: "Reminder days (opt)", min: "30", max: "730" });
  const addBtn = Object.assign(document.createElement("button"), { type: "submit", className: "button primary", textContent: "Add Appliance" });
  const errP = Object.assign(document.createElement("p"), { className: "sp-estimate-note" });
  form.append(nameInp, typeSel, brandInp, remInp, addBtn);
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const chk = validatePassportInput({ name: nameInp.value, applianceType: typeSel.value, brand: brandInp.value, reminderDays: remInp.value || null });
    if (!chk.valid) { errP.textContent = chk.error; return; }
    errP.textContent = "";
    if (onCreate) onCreate(chk.data);
  });

  const listWrap = document.createElement("div");
  listWrap.className = "sp-estimate-lines";
  for (const p of passports) {
    const card = document.createElement("article");
    card.className = "sp-estimate-card";
    const t = document.createElement("strong");
    t.textContent = `${p.name} · ${p.applianceType}${p.brand ? ` (${p.brand})` : ""}`;
    card.appendChild(t);

    const rem = computeMaintenanceReminder(p);
    if (rem) {
      const rp = document.createElement("p");
      rp.className = "sp-estimate-note";
      rp.textContent = rem.label;
      card.appendChild(rp);
    }

    const entries = Array.isArray(p.entries) ? p.entries : [];
    const ep = document.createElement("p");
    ep.className = "sp-estimate-note";
    const vCount = entries.filter((e) => e.source === "verified_job").length;
    const mCount = entries.filter((e) => e.source === "manual").length;
    ep.textContent = `${vCount} verified job${vCount === 1 ? "" : "s"} · ${mCount} manual entr${mCount === 1 ? "y" : "ies"}`;
    card.appendChild(ep);

    const acts = document.createElement("div");
    acts.className = "sp-estimate-actions";
    const linkable = (completedRequests || []).find((r) => r.status === "Completed" && !(p.linkedRequestIds || []).includes(String(r.id)));
    if (linkable && onLinkJob) {
      const lb = Object.assign(document.createElement("button"), { type: "button", className: "button subtle", textContent: `Link Completed Job (${linkable.service})` });
      lb.addEventListener("click", () => onLinkJob(p, linkable));
      acts.appendChild(lb);
    }
    if (onAddManual) {
      const mb = Object.assign(document.createElement("button"), { type: "button", className: "button subtle", textContent: "+ Manual Note" });
      mb.addEventListener("click", () => onAddManual(p));
      acts.appendChild(mb);
    }
    const shared = Array.isArray(p.sharedWithWorkerUids) && p.sharedWithWorkerUids.length > 0;
    if (onToggleShare && (shared || linkable)) {
      const shareWorkerUid = shared ? p.sharedWithWorkerUids[0] : (linkable?.workerUid || null);
      const sb = Object.assign(document.createElement("button"), { type: "button", className: "button subtle", textContent: shared ? "Revoke Worker Access" : "Share w/ Assigned Worker" });
      sb.addEventListener("click", () => onToggleShare(p, shareWorkerUid, shared));
      acts.appendChild(sb);
    }
    if (onDelete) {
      const db = Object.assign(document.createElement("button"), { type: "button", className: "button subtle", textContent: "Delete" });
      db.addEventListener("click", () => onDelete(p));
      acts.appendChild(db);
    }
    card.appendChild(acts);
    listWrap.appendChild(card);
  }

  section.append(head, privacyNote, form, errP, listWrap);
  return section;
}
