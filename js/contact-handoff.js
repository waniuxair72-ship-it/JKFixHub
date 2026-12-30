// ============================================================================
// #CONTACT_HANDOFF — Opt-In WhatsApp & Direct Call Handoff
// ============================================================================
// Privacy guarantees:
// - Active-job gated: only renders on accepted / in_progress requests.
// - Worker contact starts HIDDEN by default (workerContactShared !== true).
// - Strict Indian E.164 sanitization (+91XXXXXXXXXX / 91XXXXXXXXXX).
// - Zero inline event handlers or inline style attributes (CSP compliant).
// ============================================================================

import { setTextContent } from "./security.js";
import { getCachedPlatformConfig } from "./platform-config.js";
import { createIcon } from "./icons.js";
import { t } from "./i18n-lite.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const ACTIVE_STATUS_SET = new Set(["accepted", "in_progress", "in progress"]);

/**
 * Checks whether a request status represents an active accepted job.
 * @param {string} status
 * @returns {boolean}
 */
export function isActiveJobStatus(status) {
  if (typeof status !== "string") return false;
  return ACTIVE_STATUS_SET.has(status.trim().toLowerCase());
}

/**
 * Sanitizes a raw phone number and normalizes valid Indian 10-digit numbers
 * to +91XXXXXXXXXX and 91XXXXXXXXXX. Returns null for missing/invalid inputs.
 *
 * @param {string|number|null|undefined} rawPhone
 * @returns {{ e164: string, waDigits: string, localTenDigits: string, display: string, maskedDisplay: string }|null}
 */
export function normalizeIndianPhone(rawPhone) {
  if (rawPhone === null || rawPhone === undefined) return null;
  const cleaned = String(rawPhone).replace(/[\s\-().]/g, "").trim();
  if (!cleaned) return null;

  let digits = cleaned.replace(/^\+/, "");
  if (!/^\d+$/.test(digits)) return null;

  if (digits.length === 11 && digits.startsWith("0")) {
    digits = digits.slice(1);
  } else if (digits.length === 12 && digits.startsWith("91")) {
    digits = digits.slice(2);
  } else if (digits.length !== 10) {
    return null;
  }

  if (!/^[6-9]\d{9}$/.test(digits)) return null;

  return {
    e164: `+91${digits}`,
    waDigits: `91${digits}`,
    localTenDigits: digits,
    display: `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`,
    maskedDisplay: `+91 ••••• ${digits.slice(6)}`
  };
}

/**
 * Extracts a concise, human-friendly reference suffix for a request ID.
 * @param {string} requestId
 * @returns {string}
 */
export function formatShortRequestId(requestId) {
  const clean = String(requestId || "").replace(/^req-/i, "").replace(/[^a-zA-Z0-9]/g, "");
  if (!clean) return "JOB";
  return clean.slice(-6).toUpperCase();
}

/**
 * Builds a pre-filled https://wa.me/ link for a valid phone number, or null.
 * @param {string} rawPhone
 * @param {{ requestId?: string, service?: string }} [context]
 * @returns {string|null}
 */
export function buildWhatsAppHandoffUrl(rawPhone, { requestId = "", service = "" } = {}) {
  const normalized = normalizeIndianPhone(rawPhone);
  if (!normalized) return null;

  const shortId = formatShortRequestId(requestId);
  const cleanService = typeof service === "string" ? service.trim() : "";
  const serviceSuffix = cleanService ? ` (${cleanService})` : "";
  const message = `Assalam-o-Alaikum / Hi, connecting via JKFixHub regarding Request #${shortId}${serviceSuffix}.`;

  return `https://wa.me/${normalized.waDigits}?text=${encodeURIComponent(message)}`;
}

/**
 * Builds a tel:+91XXXXXXXXXX link for a valid phone number, or null.
 * @param {string} rawPhone
 * @returns {string|null}
 */
export function buildDirectCallUrl(rawPhone) {
  const normalized = normalizeIndianPhone(rawPhone);
  if (!normalized) return null;
  return `tel:${normalized.e164}`;
}

function createContactIconSvg(kind) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2.1");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");

  if (kind === "whatsapp") {
    const bubble = document.createElementNS(SVG_NS, "path");
    bubble.setAttribute("d", "M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z");
    svg.appendChild(bubble);
  } else {
    const phone = document.createElementNS(SVG_NS, "path");
    phone.setAttribute("d", "M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z");
    svg.appendChild(phone);
  }
  return svg;
}

/**
 * Builds one-tap WhatsApp & Direct Call anchor elements for an authorized phone number.
 * Returns null if rawPhone is missing or invalid.
 */
export function buildDirectContactLinksRow({
  rawPhone,
  requestId = "",
  service = "",
  whatsappLabel = "Message on WhatsApp",
  callLabel = "Call",
  targetRole = "worker"
} = {}) {
  const waUrl = buildWhatsAppHandoffUrl(rawPhone, { requestId, service });
  const telUrl = buildDirectCallUrl(rawPhone);
  if (!waUrl || !telUrl) return null;

  const row = document.createElement("div");
  row.className = "contact-handoff-links";
  row.dataset.handoffTarget = targetRole;

  const waLink = document.createElement("a");
  waLink.className = "button contact-handoff-btn contact-btn-whatsapp";
  waLink.href = waUrl;
  waLink.target = "_blank";
  waLink.rel = "noopener noreferrer";
  const waText = document.createElement("span");
  setTextContent(waText, whatsappLabel);
  waLink.append(createContactIconSvg("whatsapp"), waText);

  const callLink = document.createElement("a");
  callLink.className = "button contact-handoff-btn contact-btn-call";
  callLink.href = telUrl;
  const callText = document.createElement("span");
  setTextContent(callText, callLabel);
  callLink.append(createContactIconSvg("call"), callText);

  row.append(waLink, callLink);
  return row;
}

/**
 * Renders the customer-side direct handoff panel (or privacy note) for a request.
 * Returns null for non-active statuses (Pending, Completed, Cancelled, Rejected).
 *
 * @param {object} request
 * @returns {HTMLElement|null}
 */
export function buildCustomerContactHandoffPanel(request, { collapsible = false } = {}) {
  if (!request || !isActiveJobStatus(request.status)) return null;
  if (getCachedPlatformConfig()?.workerContactHandoffEnabled === false) return null;

  const isShared = request.workerContactShared === true;
  const normalizedPhone = isShared ? normalizeIndianPhone(request.workerSharedPhone) : null;

  if (isShared && normalizedPhone) {
    const panel = document.createElement("div");
    panel.className = "contact-handoff-panel is-unlocked";
    panel.dataset.contactHandoffCustomer = String(request.id || "");

    const header = document.createElement("div");
    header.className = "contact-handoff-header";
    const statusChip = document.createElement("span");
    statusChip.className = "contact-handoff-badge is-shared";
    setTextContent(statusChip, "Direct Contact Unlocked");
    const headerRight = document.createElement("span");
    headerRight.className = "contact-handoff-header-right";
    const phoneHint = document.createElement("span");
    phoneHint.className = "contact-handoff-hint";
    setTextContent(phoneHint, normalizedPhone.display);
    headerRight.append(phoneHint);

    if (collapsible) {
      const collapseBtn = document.createElement("button");
      collapseBtn.type = "button";
      collapseBtn.className = "contact-handoff-collapse-btn";
      collapseBtn.setAttribute("aria-expanded", "true");
      setTextContent(collapseBtn, "Hide");
      headerRight.append(collapseBtn);
    }

    header.append(statusChip, headerRight);

    const linksRow = buildDirectContactLinksRow({
      rawPhone: normalizedPhone.e164,
      requestId: request.id || request.requestId || "",
      service: request.service || "",
      whatsappLabel: "Message on WhatsApp",
      callLabel: "Call Worker",
      targetRole: "worker"
    });

    panel.append(header);
    if (linksRow) panel.append(linksRow);
    const rateTip = document.createElement("p");
    rateTip.className = "p7-contact-rate-tip";
    const tipText = document.createElement("span");
    tipText.setAttribute("data-i18n", "contact.rateTip");
    setTextContent(tipText, t("contact.rateTip"));
    rateTip.append(createIcon("shield-check", "p7-icon-sm"), tipText);
    panel.append(rateTip);
    return panel;
  }

  const note = document.createElement("p");
  note.className = "contact-handoff-privacy-note";
  note.dataset.contactHandoffLocked = String(request.id || "");
  setTextContent(note, "In-app chat active · Direct WhatsApp/Call unlocks if technician enables sharing");
  return note;
}

/**
 * Renders the worker-side opt-in toggle + authorized customer contact links on an active job.
 * When `showToggle` is false (e.g., in chat where the composer switch handles toggling),
 * renders ONLY authorized customer WhatsApp/Call links (or returns null if none).
 * Returns null for non-active statuses (Pending, Completed, Cancelled, Rejected).
 *
 * @param {object} request
 * @param {{ showToggle?: boolean }} [options]
 * @returns {HTMLElement|null}
 */
export function buildWorkerContactHandoffPanel(request, { showToggle = true } = {}) {
  if (!request || !isActiveJobStatus(request.status)) return null;
  if (getCachedPlatformConfig()?.workerContactHandoffEnabled === false) return null;

  const isShared = request.workerContactShared === true && Boolean(normalizeIndianPhone(request.workerSharedPhone));
  const customerRawPhone = request.customerSharedPhone || request.customerPhone || null;
  const customerPhoneNorm = normalizeIndianPhone(customerRawPhone);

  if (!showToggle && !customerPhoneNorm) {
    return null;
  }

  const panel = document.createElement("div");
  panel.className = `contact-handoff-panel worker-contact-handoff${isShared ? " is-unlocked" : ""}${showToggle ? "" : " is-links-only"}`;
  panel.dataset.contactHandoffWorker = String(request.id || "");

  if (showToggle) {
    const toggleRow = document.createElement("div");
    toggleRow.className = "contact-handoff-toggle-row";

    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = `button contact-handoff-toggle-btn${isShared ? " is-active" : " subtle"}`;
    toggleBtn.dataset.workerContactToggle = String(request.id || "");
    toggleBtn.setAttribute("aria-pressed", String(isShared));
    setTextContent(
      toggleBtn,
      isShared ? "Hide WhatsApp & Call from Customer" : "Share WhatsApp & Call with Customer"
    );

    const stateHint = document.createElement("span");
    stateHint.className = `contact-handoff-state-text${isShared ? " is-shared" : ""}`;
    setTextContent(
      stateHint,
      isShared ? "Shared with customer — Tap to hide" : "Private — In-app chat only"
    );

    toggleRow.append(toggleBtn, stateHint);
    panel.append(toggleRow);
  }

  if (customerPhoneNorm) {
    const custLinks = buildDirectContactLinksRow({
      rawPhone: customerPhoneNorm.e164,
      requestId: request.id || request.requestId || "",
      service: request.service || "",
      whatsappLabel: "WhatsApp Customer",
      callLabel: "Call Customer",
      targetRole: "customer"
    });
    if (custLinks) {
      const custSub = document.createElement("div");
      custSub.className = "contact-handoff-customer-block";
      const custLabel = document.createElement("span");
      custLabel.className = "contact-handoff-sublabel";
      setTextContent(custLabel, `Customer contact · ${customerPhoneNorm.display}`);
      custSub.append(custLabel, custLinks);
      panel.append(custSub);
    }
  }

  return panel;
}
