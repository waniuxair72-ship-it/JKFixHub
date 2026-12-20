// ============================================================================
// #WORKER_SHARE — Shareable Profile Links (?worker=<uid>) & Starting Rate Tags
// ============================================================================
// Spark-plan safe, zero external dependencies, strict CSP compliant:
// - Strict integer bounds validation for starting rates (no fake legacy ₹ values)
// - Subpath-safe share URL builder (/ and /JKFixHub/)
// - Public WhatsApp group share builder (NEVER embeds worker phone or email)
// - Deep-link resolver (?worker=<uid>) with zero-read memory hit first
// ============================================================================

import { setTextContent } from "./security.js";

export const STARTING_RATE_TYPES = Object.freeze([
  "none",
  "free_estimate",
  "visit_fee",
  "starting_at"
]);

export const VISIT_FEE_MIN = 1;
export const VISIT_FEE_MAX = 5000;
export const STARTING_AT_MIN = 1;
export const STARTING_AT_MAX = 50000;

const WORKER_UID_REGEX = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Checks whether a worker ID/UID is syntactically safe for ?worker= links.
 * @param {unknown} workerId
 * @returns {boolean}
 */
export function isValidWorkerShareUid(workerId) {
  if (typeof workerId !== "string" && typeof workerId !== "number") return false;
  const clean = String(workerId).trim();
  return WORKER_UID_REGEX.test(clean);
}

/**
 * Validates and normalizes startingRateType and startingRateAmount.
 * Rejects negative, NaN, decimal, or out-of-range amounts cleanly.
 *
 * @param {unknown} rawType
 * @param {unknown} rawAmount
 * @returns {{ valid: boolean, type: string, amount: number|null, error: string }}
 */
export function validateStartingRate(rawType = "none", rawAmount = null, limits = null) {
  const type = typeof rawType === "string" && rawType.trim() ? rawType.trim() : "none";
  if (!STARTING_RATE_TYPES.includes(type)) {
    return {
      valid: false,
      type: "none",
      amount: null,
      error: "Please choose a valid rate option."
    };
  }

  if (type === "none" || type === "free_estimate") {
    return {
      valid: true,
      type,
      amount: null,
      error: ""
    };
  }

  const outerMax = type === "visit_fee" ? VISIT_FEE_MAX : STARTING_AT_MAX;
  const cfgMin = limits && Number.isInteger(limits.minStartingRate) ? Math.max(1, limits.minStartingRate) : 1;
  const cfgMax = limits && Number.isInteger(limits.maxStartingRate) ? Math.min(outerMax, limits.maxStartingRate) : outerMax;
  const minLimit = Math.min(cfgMin, cfgMax);
  const maxLimit = Math.max(minLimit, cfgMax);
  const label = type === "visit_fee" ? "Visit fee" : "Starting rate";

  if (rawAmount === null || rawAmount === undefined || String(rawAmount).trim() === "") {
    return {
      valid: false,
      type,
      amount: null,
      error: `Enter a whole ₹ amount between ₹${minLimit.toLocaleString("en-IN")} and ₹${maxLimit.toLocaleString("en-IN")} for ${label.toLowerCase()}.`
    };
  }

  const strAmount = String(rawAmount).trim();
  if (!/^\d+$/.test(strAmount)) {
    return {
      valid: false,
      type,
      amount: null,
      error: `${label} must be a whole number in ₹ (no decimals or symbols).`
    };
  }

  const num = Number(strAmount);
  if (!Number.isSafeInteger(num) || num < minLimit || num > maxLimit) {
    return {
      valid: false,
      type,
      amount: null,
      error: `${label} must be between ₹${minLimit.toLocaleString("en-IN")} and ₹${maxLimit.toLocaleString("en-IN")}.`
    };
  }

  return {
    valid: true,
    type,
    amount: num,
    error: ""
  };
}

/**
 * Safely normalizes rate fields read from Firestore or local profile objects.
 * Falls back cleanly to { startingRateType: "none", startingRateAmount: null } for legacy/invalid data.
 *
 * @param {object|null|undefined} source
 * @returns {{ startingRateType: string, startingRateAmount: number|null }}
 */
export function normalizeStartingRateFields(source) {
  if (!source || typeof source !== "object") {
    return { startingRateType: "none", startingRateAmount: null };
  }
  const res = validateStartingRate(source.startingRateType || "none", source.startingRateAmount);
  if (!res.valid) {
    return { startingRateType: "none", startingRateAmount: null };
  }
  return {
    startingRateType: res.type,
    startingRateAmount: res.amount
  };
}

/**
 * Formats a worker's starting rate into a user-facing badge string.
 * Returns null for "none" / legacy workers unless includeNoneLabel is true.
 *
 * @param {object|null|undefined} worker
 * @param {{ includeNoneLabel?: boolean }} [options]
 * @returns {string|null}
 */
export function formatStartingRate(worker, { includeNoneLabel = false } = {}) {
  const { startingRateType, startingRateAmount } = normalizeStartingRateFields(worker);

  if (startingRateType === "free_estimate") {
    return "Free estimate";
  }
  if (startingRateType === "visit_fee" && Number.isInteger(startingRateAmount)) {
    return `₹${startingRateAmount.toLocaleString("en-IN")} visit fee`;
  }
  if (startingRateType === "starting_at" && Number.isInteger(startingRateAmount)) {
    return `Starts at ₹${startingRateAmount.toLocaleString("en-IN")}`;
  }
  return includeNoneLabel ? "Quote on chat" : null;
}

/**
 * Builds an absolute subpath-safe share URL (`?worker=<uid>`) for root `/` and `/JKFixHub/`.
 * Strips existing query strings and hashes cleanly. Returns null if UID is invalid.
 *
 * @param {string|number} workerId
 * @param {string} [baseHref]
 * @returns {string|null}
 */
export function buildWorkerProfileUrl(workerId, baseHref = null) {
  if (!isValidWorkerShareUid(workerId)) return null;
  const cleanUid = String(workerId).trim();

  let refHref = baseHref;
  if (!refHref && typeof window !== "undefined" && window.location) {
    refHref = window.location.href;
  }
  if (!refHref) {
    return `./?worker=${encodeURIComponent(cleanUid)}`;
  }

  try {
    const parsed = new URL(refHref);
    parsed.search = "";
    parsed.hash = "";
    const dirUrl = new URL("./", parsed.toString());
    dirUrl.search = `?worker=${encodeURIComponent(cleanUid)}`;
    return dirUrl.toString();
  } catch (_) {
    return null;
  }
}

/**
 * Builds a public WhatsApp share link (`https://wa.me/?text=...`) for sharing a worker's profile.
 * Never embeds any recipient number or worker phone/email.
 *
 * @param {object} worker
 * @param {string} [baseHref]
 * @returns {string|null}
 */
export function buildWorkerShareMessageText(worker, baseHref = null) {
  if (!worker || typeof worker !== "object") return null;
  const uid = worker.workerUid || worker.uid || worker.id;
  const profileUrl = buildWorkerProfileUrl(uid, baseHref);
  if (!profileUrl) return null;

  const displayName = typeof worker.name === "string" && worker.name.trim()
    ? worker.name.trim()
    : "Verified Technician";
  const trade = typeof worker.service === "string" && worker.service.trim()
    ? worker.service.trim()
    : "Local Service";
  const locality = typeof worker.district === "string" && worker.district.trim()
    ? worker.district.trim()
    : "Jammu & Kashmir";
  const rateTag = formatStartingRate(worker);

  const parts = [`${displayName} — ${trade} in ${locality}`];
  if (rateTag) {
    parts.push(`Rate: ${rateTag}`);
  }
  parts.push(`Profile dekhein aur request bhejein JKFixHub par: ${profileUrl}`);
  return parts.join("\n");
}

export function buildWorkerShareWhatsAppUrl(worker, baseHref = null) {
  const text = buildWorkerShareMessageText(worker, baseHref);
  if (!text) return null;
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

/**
 * Copies text to clipboard safely with a fallback for headless/older environments.
 * @param {string} text
 * @returns {Promise<boolean>}
 */
export async function copyTextSafely(text) {
  if (!text) return false;
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (_) {}

  if (typeof document === "undefined") return false;
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.className = "visually-hidden";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return Boolean(ok);
  } catch (_) {
    return false;
  }
}

/**
 * Copies the worker's shareable ?worker=<uid> profile link and triggers feedback.
 * @param {object|string} workerOrId
 * @param {{ showToast?: Function, feedbackEl?: HTMLElement|null, copiedMessage?: string }} [options]
 * @returns {Promise<boolean>}
 */
export async function copyWorkerProfileLink(
  workerOrId,
  { showToast = null, feedbackEl = null, copiedMessage = "Profile link copied!" } = {}
) {
  const uid = typeof workerOrId === "object" && workerOrId !== null
    ? (workerOrId.workerUid || workerOrId.uid || workerOrId.id)
    : workerOrId;
  const url = buildWorkerProfileUrl(uid);
  if (!url) return false;

  const ok = await copyTextSafely(url);
  if (ok) {
    if (feedbackEl) setTextContent(feedbackEl, copiedMessage);
    if (typeof showToast === "function") showToast(copiedMessage);
  } else {
    const fallbackMsg = "Could not copy link automatically.";
    if (feedbackEl) setTextContent(feedbackEl, fallbackMsg);
    if (typeof showToast === "function") showToast(fallbackMsg);
  }
  return ok;
}

/**
 * Shares a worker profile via Web Share API when supported, falling back to clipboard copy.
 * @param {object} worker
 * @param {{ showToast?: Function, feedbackEl?: HTMLElement|null }} [options]
 * @returns {Promise<"shared"|"copied"|"aborted"|"failed">}
 */
export async function shareWorkerProfile(worker, { showToast = null, feedbackEl = null } = {}) {
  if (!worker || typeof worker !== "object") return "failed";
  const uid = worker.workerUid || worker.uid || worker.id;
  const url = buildWorkerProfileUrl(uid);
  if (!url) return "failed";

  const displayName = worker.name || "JKFixHub Specialist";
  const trade = worker.service || "Local Service";
  const rateTag = formatStartingRate(worker);
  const title = `${displayName} · ${trade} on JKFixHub`;
  const text = rateTag
    ? `${displayName} (${trade} in ${worker.district || "J&K"}) · ${rateTag}`
    : `${displayName} (${trade} in ${worker.district || "J&K"})`;

  if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
    try {
      await navigator.share({ title, text, url });
      return "shared";
    } catch (err) {
      if (err && err.name === "AbortError") {
        return "aborted";
      }
      // Fall through to clipboard copy on unsupported desktop platforms / errors
    }
  }

  const copied = await copyWorkerProfileLink(uid, {
    showToast,
    feedbackEl,
    copiedMessage: "Profile link copied to clipboard!"
  });
  return copied ? "copied" : "failed";
}

/**
 * Extracts and validates the ?worker=<uid> query parameter from window.location.search.
 * Returns { present: false, uid: null, valid: false } if absent.
 *
 * @param {string} [search]
 * @returns {{ present: boolean, uid: string|null, valid: boolean }}
 */
export function parseWorkerDeepLinkParam(search = null) {
  const rawSearch = search !== null
    ? search
    : (typeof window !== "undefined" && window.location ? window.location.search : "");
  if (!rawSearch) return { present: false, uid: null, valid: false };

  try {
    const params = new URLSearchParams(rawSearch);
    if (!params.has("worker")) return { present: false, uid: null, valid: false };
    const rawVal = (params.get("worker") || "").trim();
    if (!isValidWorkerShareUid(rawVal)) {
      return { present: true, uid: null, valid: false };
    }
    return { present: true, uid: rawVal, valid: true };
  } catch (_) {
    return { present: true, uid: null, valid: false };
  }
}

/**
 * Removes `?worker=...` from the browser URL bar cleanly without reloading.
 */
export function clearWorkerDeepLinkParam() {
  if (typeof window === "undefined" || !window.location || !window.history?.replaceState) return;
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("worker")) return;
    url.searchParams.delete("worker");
    const nextSearch = url.searchParams.toString();
    const nextUrl = `${url.pathname}${nextSearch ? `?${nextSearch}` : ""}${url.hash}`;
    window.history.replaceState(null, "", nextUrl);
  } catch (_) {}
}
