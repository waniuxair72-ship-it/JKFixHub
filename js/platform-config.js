// ==========================================
// #PLATFORM_CONFIG_SERVICE
// ==========================================
// Canonical source of truth for JKFixHub platform controls, services, districts,
// maintenance notices, and audience-filtered announcements.
//
// Security Principles:
// 1. Reads ONLY minimal public operational fields from /platformConfig/public.
// 2. Announcements are filtered strictly by published status, schedule window, and audience.
// 3. Client-side checks improve UX; authoritative enforcement lives in Firestore Rules & Cloud Functions.
// 4. Gracefully falls back to safe defaults if Firestore is unavailable or config not yet seeded.
// ==========================================

import {
  initializeFirestoreClient,
  getFirestoreMethods
} from "./firebase-config.js";
import { setTextContent, normalizeService, SERVICE_SYNONYMS } from "./security.js";
import { THEME_STORAGE_KEY, setTheme, applyAdminDefaultTheme } from "./theme.js";

export const NO_EXPIRY_MS = 8640000000000000;

export const DEFAULT_HERO_HEADLINE = "The right help. Right around you.";
export const DEFAULT_HERO_SUBTITLE = "Find trusted local repair services.";
export const DEFAULT_HERO_COVERAGE = "📍 Shopian · Srinagar · Anantnag · Pulwama · Baramulla · Jammu & more";
export const DEFAULT_HERO_CTA_LABEL = "Find a Worker";
export const DEFAULT_SUPPORT_EMAIL = "jkfixhub@gmail.com";
export const DEFAULT_SUPPORT_INSTAGRAM_URL = "https://www.instagram.com/jkfixhub/";
export const DEFAULT_SUPPORT_HELP_NOTE =
  "Have questions, feedback, or need help with a repair request? Reach out to our Jammu & Kashmir support team.";
export const DEFAULT_PRIVACY_URL = "./privacy.html";
export const DEFAULT_TERMS_URL = "./terms.html";
export const DEFAULT_DELETE_ACCOUNT_URL = "./delete-account.html";
export const DEFAULT_MIN_STARTING_RATE = 1;
export const DEFAULT_MAX_STARTING_RATE = 50000;
export const MAX_FEATURED_WORKERS = 10;
export const MAX_SPONSOR_ADS = 12;
export const MAX_SPONSORED_WORKERS = 5;
export const MAX_SPONSORED_VISIBLE = 2;

const SAFE_FEATURED_UID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const SAFE_SPONSOR_ID_RE = /^[a-zA-Z0-9_-]{2,48}$/;
const ISO_DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

export const SEASONAL_PRESETS = Object.freeze([
  {
    id: "default",
    label: "Default / Normal",
    bannerText: "",
    bannerTone: "info",
    quickChips: [],
    expiresAt: ""
  },
  {
    id: "winter_geyser",
    label: "Winter Geyser & Heater",
    bannerText: "Winter Advisory: Book trusted Geyser, Heater, Electrician & Plumber specialists in Shopian.",
    bannerTone: "warning",
    quickChips: ["Heater Repair", "Electrician", "Plumbing", "Appliance repair"],
    expiresAt: ""
  },
  {
    id: "summer_cooling",
    label: "Summer Cooling & Fans",
    bannerText: "Summer Service Ready: Quick help for Fans, Coolers, Refrigerators & Inverters.",
    bannerTone: "info",
    quickChips: ["Refrigerator Repair", "Electrician", "Appliance repair", "Washing Machine Repair"],
    expiresAt: ""
  },
  {
    id: "snowfall_emergency",
    label: "Snowfall / Power-Cut Emergency",
    bannerText: "Weather Alert: Priority local pros for urgent electrical faults, heating & frozen pipe repairs.",
    bannerTone: "urgent",
    quickChips: ["Electrician", "Heater Repair", "Plumbing", "TV / Electronics Repair"],
    expiresAt: ""
  },
  {
    id: "eid_festive",
    label: "Eid & Festive Home Ready",
    bannerText: "Festive Prep: Get lighting, carpentry, and home appliances fixed early across J&K.",
    bannerTone: "success",
    quickChips: ["Electrician", "Carpentry", "Appliance repair", "Washing Machine Repair"],
    expiresAt: ""
  }
]);

export function getIstDateKey(date = new Date()) {
  try {
    const fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    });
    const out = fmt.format(date);
    if (ISO_DATE_KEY_RE.test(out)) return out;
  } catch (_) {}
  const d = date instanceof Date ? date : new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function diffDateKeysDays(fromKey, toKey) {
  if (!ISO_DATE_KEY_RE.test(fromKey) || !ISO_DATE_KEY_RE.test(toKey)) return null;
  const a = Date.parse(`${fromKey}T00:00:00Z`);
  const b = Date.parse(`${toKey}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.round((b - a) / 86400000);
}

export function getScheduleStatus(item, todayKey = getIstDateKey()) {
  if (!item || item.active === false) return { status: "paused", label: "Paused", daysLeft: null };
  const startsAt = ISO_DATE_KEY_RE.test(String(item.startsAt || "")) ? String(item.startsAt) : "";
  const expiresAt = ISO_DATE_KEY_RE.test(String(item.expiresAt || "")) ? String(item.expiresAt) : "";
  if (startsAt && todayKey < startsAt) {
    return { status: "scheduled", label: "Scheduled", daysLeft: diffDateKeysDays(todayKey, expiresAt) };
  }
  if (expiresAt && todayKey > expiresAt) {
    return { status: "expired", label: "Expired", daysLeft: 0 };
  }
  const daysLeft = expiresAt ? diffDateKeysDays(todayKey, expiresAt) : null;
  return { status: "live", label: "Live", daysLeft };
}

function sanitizeHttpsOnlyUrl(raw) {
  if (typeof raw !== "string") return "";
  const t = raw.trim();
  if (!t || /[\u0000-\u001F\u007F]/.test(t)) return "";
  try {
    const u = new URL(t);
    return u.protocol === "https:" ? u.href : "";
  } catch (_) {
    return "";
  }
}

function sanitizeDigitsPhone(raw) {
  if (typeof raw !== "string" && typeof raw !== "number") return "";
  const digits = String(raw).replace(/\D/g, "");
  if (digits.length < 10 || digits.length > 15) return "";
  return digits;
}

export function normalizeSponsorAds(rawList) {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const id = String(item.id || "").trim();
    const title = String(item.title || "").trim().slice(0, 60);
    const expiresAt = String(item.expiresAt || "").trim();
    if (!SAFE_SPONSOR_ID_RE.test(id) || seen.has(id) || !title || !ISO_DATE_KEY_RE.test(expiresAt)) continue;
    seen.add(id);

    const trades = Array.isArray(item.trades) && item.trades.length > 0
      ? [...new Set(item.trades.map((t) => String(t || "").trim()).filter(Boolean))].slice(0, 10)
      : ["all"];
    const districts = Array.isArray(item.districts) && item.districts.length > 0
      ? [...new Set(item.districts.map((d) => String(d || "").trim()).filter(Boolean))].slice(0, 20)
      : ["all"];
    const placement = ["grid", "strip", "both"].includes(item.placement) ? item.placement : "both";
    const startsAt = ISO_DATE_KEY_RE.test(String(item.startsAt || "").trim()) ? String(item.startsAt).trim() : "";

    out.push({
      id,
      title,
      tagline: String(item.tagline || "").trim().slice(0, 90),
      trades,
      districts,
      placement,
      isStoreOfWeek: Boolean(item.isStoreOfWeek),
      couponCode: String(item.couponCode || "").trim().slice(0, 20).toUpperCase(),
      whatsapp: sanitizeDigitsPhone(item.whatsapp || ""),
      callNumber: sanitizeDigitsPhone(item.callNumber || ""),
      mapUrl: sanitizeHttpsOnlyUrl(item.mapUrl || ""),
      ctaLabel: String(item.ctaLabel || "View Offer").trim().slice(0, 28) || "View Offer",
      startsAt,
      expiresAt,
      active: item.active !== false
    });
    if (out.length >= MAX_SPONSOR_ADS) break;
  }
  return out;
}

export function normalizeSponsoredWorkers(rawList) {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const workerUid = String(item.workerUid || "").trim();
    const expiresAt = String(item.expiresAt || "").trim();
    if (!SAFE_FEATURED_UID_RE.test(workerUid) || seen.has(workerUid) || !ISO_DATE_KEY_RE.test(expiresAt)) continue;
    seen.add(workerUid);
    const startsAt = ISO_DATE_KEY_RE.test(String(item.startsAt || "").trim()) ? String(item.startsAt).trim() : "";
    out.push({
      workerUid,
      startsAt,
      expiresAt,
      label: String(item.label || "Sponsored").trim().slice(0, 24) || "Sponsored"
    });
    if (out.length >= MAX_SPONSORED_WORKERS) break;
  }
  return out;
}

export function normalizeSeasonalPreset(raw) {
  if (!raw || typeof raw !== "object") {
    return { id: "default", label: "Default / Normal", bannerText: "", bannerTone: "info", quickChips: [], expiresAt: "" };
  }
  const id = String(raw.id || "default").trim().slice(0, 48) || "default";
  const label = String(raw.label || "Default / Normal").trim().slice(0, 60);
  const bannerText = String(raw.bannerText || "").trim().slice(0, 220);
  const bannerTone = ["info", "warning", "urgent", "success"].includes(raw.bannerTone) ? raw.bannerTone : "info";
  const quickChips = Array.isArray(raw.quickChips)
    ? [...new Set(raw.quickChips.map((c) => String(c || "").trim()).filter(Boolean))].slice(0, 6)
    : [];
  const expiresAt = ISO_DATE_KEY_RE.test(String(raw.expiresAt || "").trim()) ? String(raw.expiresAt).trim() : "";
  return { id, label, bannerText, bannerTone, quickChips, expiresAt };
}

export function isSeasonalPresetActive(preset, todayKey = getIstDateKey()) {
  if (!preset || preset.id === "default") return false;
  if (preset.expiresAt && todayKey > preset.expiresAt) return false;
  return Boolean(preset.bannerText || (Array.isArray(preset.quickChips) && preset.quickChips.length > 0));
}

export function getMatchingSponsors(config, { service = "", district = "", placement = "any", todayKey = getIstDateKey() } = {}) {
  const ads = Array.isArray(config?.sponsorAds) ? config.sponsorAds : [];
  const normSvc = service ? normalizeService(service).toLowerCase() : "";
  const rawSvc = service ? service.trim().toLowerCase() : "";
  const normDist = district ? district.trim().toLowerCase() : "";

  return ads
    .filter((ad) => {
      if (getScheduleStatus(ad, todayKey).status !== "live") return false;
      if (placement === "strip" && ad.placement !== "strip" && ad.placement !== "both") return false;
      if (placement === "grid" && ad.placement !== "grid" && ad.placement !== "both") return false;

      const distMatch = ad.districts.some((d) => d.toLowerCase() === "all") ||
        (!normDist ? true : ad.districts.some((d) => d.toLowerCase() === normDist));
      if (!distMatch) return false;

      const tradeMatch = ad.trades.some((t) => t.toLowerCase() === "all") ||
        (!normSvc ? true : ad.trades.some((t) => {
          const lt = t.toLowerCase();
          return lt === rawSvc || normalizeService(t).toLowerCase() === normSvc;
        }));
      return tradeMatch;
    })
    .sort((a, b) => Number(Boolean(b.isStoreOfWeek)) - Number(Boolean(a.isStoreOfWeek)));
}

export function getActiveSponsoredWorkerMap(config, todayKey = getIstDateKey()) {
  const list = Array.isArray(config?.sponsoredWorkers) ? config.sponsoredWorkers : [];
  const map = new Map();
  for (const slot of list) {
    if (getScheduleStatus({ ...slot, active: true }, todayKey).status === "live") {
      map.set(String(slot.workerUid), slot);
    }
  }
  return map;
}

export function normalizeFeaturedWorkerIds(rawIds) {
  if (!Array.isArray(rawIds)) return [];
  const seen = new Set();
  const out = [];
  for (const item of rawIds) {
    const id = typeof item === "string" || typeof item === "number" ? String(item).trim() : "";
    if (!id || !SAFE_FEATURED_UID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= MAX_FEATURED_WORKERS) break;
  }
  return out;
}

export function normalizeStartingRateBounds(rawMin, rawMax) {
  let minVal = Number.isInteger(Number(rawMin)) && rawMin !== "" && rawMin !== null && rawMin !== undefined
    ? Number(rawMin)
    : DEFAULT_MIN_STARTING_RATE;
  let maxVal = Number.isInteger(Number(rawMax)) && rawMax !== "" && rawMax !== null && rawMax !== undefined
    ? Number(rawMax)
    : DEFAULT_MAX_STARTING_RATE;

  if (!Number.isSafeInteger(minVal) || minVal < 0 || minVal >= DEFAULT_MAX_STARTING_RATE) {
    minVal = DEFAULT_MIN_STARTING_RATE;
  }
  if (!Number.isSafeInteger(maxVal) || maxVal < 1 || maxVal > DEFAULT_MAX_STARTING_RATE) {
    maxVal = DEFAULT_MAX_STARTING_RATE;
  }
  if (minVal >= maxVal) {
    minVal = DEFAULT_MIN_STARTING_RATE;
    maxVal = DEFAULT_MAX_STARTING_RATE;
  }
  return { minStartingRate: minVal, maxStartingRate: maxVal };
}

export const PLATFORM_CONFIG_BACKUP_KEYS = Object.freeze([
  "maintenanceMode",
  "maintenanceMessage",
  "maintenanceStart",
  "maintenanceEnd",
  "customerRegistrationEnabled",
  "workerRegistrationEnabled",
  "newRequestsEnabled",
  "newRequestsPauseMessage",
  "publicBannerEnabled",
  "publicBannerMessage",
  "publicBannerLinkUrl",
  "publicBannerLinkLabel",
  "heroHeadline",
  "heroSubtitle",
  "heroCoverageText",
  "heroCtaLabel",
  "supportEmail",
  "supportInstagramUrl",
  "supportWhatsapp",
  "supportHelpNote",
  "bookingCustomerPhoneOptInEnabled",
  "workerContactHandoffEnabled",
  "reviewsEnabled",
  "reportsEnabled",
  "defaultTheme",
  "privacyUrl",
  "termsUrl",
  "deleteAccountUrl",
  "defaultLaunchDistrict",
  "quickServices",
  "featuredWorkerIds",
  "minStartingRate",
  "maxStartingRate",
  "sponsorAds",
  "sponsorTrackingEnabled",
  "sponsoredWorkers",
  "activeSeasonalPreset",
  "emergencyFilterEnabled",
  "services",
  "districts"
]);

export function buildPlatformConfigBackupPayload(config) {
  const norm = normalizePlatformConfig(config || {});
  const payload = {
    schema: "jkfixhub.platformConfig",
    version: 1,
    exportedAt: new Date().toISOString(),
    config: {}
  };
  for (const key of PLATFORM_CONFIG_BACKUP_KEYS) {
    payload.config[key] = norm[key];
  }
  return payload;
}

export function validateImportedPlatformConfig(rawInput, currentConfig = null) {
  if (!rawInput || typeof rawInput !== "object" || Array.isArray(rawInput)) {
    return { valid: false, error: "Invalid JSON structure: expected a settings object.", sanitizedConfig: null, changedKeys: [] };
  }
  const source = rawInput.schema === "jkfixhub.platformConfig" && rawInput.config && typeof rawInput.config === "object" && !Array.isArray(rawInput.config)
    ? rawInput.config
    : rawInput;

  const knownKeys = new Set(PLATFORM_CONFIG_BACKUP_KEYS);
  const presentKeys = Object.keys(source).filter((k) => knownKeys.has(k));
  if (presentKeys.length === 0) {
    return { valid: false, error: "No valid JKFixHub platform setting keys found in file.", sanitizedConfig: null, changedKeys: [] };
  }

  if (source.defaultTheme !== undefined && !["system", "light", "dark"].includes(source.defaultTheme)) {
    return { valid: false, error: "defaultTheme must be 'system', 'light', or 'dark'.", sanitizedConfig: null, changedKeys: [] };
  }

  if (source.minStartingRate !== undefined || source.maxStartingRate !== undefined) {
    const base = currentConfig ? normalizePlatformConfig(currentConfig) : buildDefaultPlatformConfig();
    const minTest = source.minStartingRate !== undefined ? Number(source.minStartingRate) : base.minStartingRate;
    const maxTest = source.maxStartingRate !== undefined ? Number(source.maxStartingRate) : base.maxStartingRate;
    if (!Number.isInteger(minTest) || !Number.isInteger(maxTest) || minTest < 0 || maxTest > DEFAULT_MAX_STARTING_RATE || minTest >= maxTest) {
      return { valid: false, error: `Invalid rate bounds: require whole numbers with 0 <= min < max <= ${DEFAULT_MAX_STARTING_RATE}.`, sanitizedConfig: null, changedKeys: [] };
    }
  }

  if (source.featuredWorkerIds !== undefined) {
    if (!Array.isArray(source.featuredWorkerIds) || source.featuredWorkerIds.length > MAX_FEATURED_WORKERS) {
      return { valid: false, error: `featuredWorkerIds must be an array of at most ${MAX_FEATURED_WORKERS} UIDs.`, sanitizedConfig: null, changedKeys: [] };
    }
    if (source.featuredWorkerIds.some((id) => typeof id !== "string" || !SAFE_FEATURED_UID_RE.test(id.trim()))) {
      return { valid: false, error: "featuredWorkerIds contains an invalid worker UID.", sanitizedConfig: null, changedKeys: [] };
    }
  }

  if (source.sponsorAds !== undefined) {
    if (!Array.isArray(source.sponsorAds) || source.sponsorAds.length > MAX_SPONSOR_ADS) {
      return { valid: false, error: `sponsorAds must be an array of at most ${MAX_SPONSOR_ADS} items.`, sanitizedConfig: null, changedKeys: [] };
    }
    for (const ad of source.sponsorAds) {
      if (!ad || !SAFE_SPONSOR_ID_RE.test(String(ad.id || ""))) {
        return { valid: false, error: "sponsorAds contains an invalid sponsor id.", sanitizedConfig: null, changedKeys: [] };
      }
      if (!ISO_DATE_KEY_RE.test(String(ad.expiresAt || ""))) {
        return { valid: false, error: `sponsorAds '${ad.id}' requires a valid YYYY-MM-DD expiresAt date.`, sanitizedConfig: null, changedKeys: [] };
      }
      if (ad.mapUrl && !sanitizeHttpsOnlyUrl(ad.mapUrl)) {
        return { valid: false, error: `sponsorAds '${ad.id}' mapUrl must use https://.`, sanitizedConfig: null, changedKeys: [] };
      }
    }
  }

  if (source.sponsoredWorkers !== undefined) {
    if (!Array.isArray(source.sponsoredWorkers) || source.sponsoredWorkers.length > MAX_SPONSORED_WORKERS) {
      return { valid: false, error: `sponsoredWorkers must be an array of at most ${MAX_SPONSORED_WORKERS} slots.`, sanitizedConfig: null, changedKeys: [] };
    }
  }

  for (const urlKey of ["publicBannerLinkUrl", "supportInstagramUrl", "privacyUrl", "termsUrl", "deleteAccountUrl"]) {
    if (source[urlKey] !== undefined && source[urlKey] !== "") {
      const cleaned = sanitizeConfigUrl(source[urlKey], { allowMailto: urlKey === "publicBannerLinkUrl", allowRelative: urlKey !== "supportInstagramUrl" });
      if (!cleaned) {
        return { valid: false, error: `Invalid or unsafe URL in '${urlKey}'.`, sanitizedConfig: null, changedKeys: [] };
      }
    }
  }

  const baseNorm = currentConfig ? normalizePlatformConfig(currentConfig) : buildDefaultPlatformConfig();
  const patch = {};
  for (const k of presentKeys) patch[k] = source[k];
  const sanitizedConfig = normalizePlatformConfig({ ...baseNorm, ...patch });

  const changedKeys = [];
  for (const k of PLATFORM_CONFIG_BACKUP_KEYS) {
    if (JSON.stringify(baseNorm[k]) !== JSON.stringify(sanitizedConfig[k])) {
      changedKeys.push(k);
    }
  }

  return { valid: true, error: "", sanitizedConfig, changedKeys };
}
export const DEFAULT_QUICK_SERVICES = Object.freeze([
  "Electrician",
  "Washing Machine Repair",
  "Refrigerator Repair",
  "Heater Repair",
  "TV / Electronics Repair",
  "Plumbing"
]);

/**
 * Validates and sanitizes a URL for public notices or support links.
 * Allows ONLY https:, http:, mailto:, or relative ./ and / paths.
 */
export function sanitizeConfigUrl(rawUrl, { allowMailto = false, allowRelative = true } = {}) {
  if (typeof rawUrl !== "string") return "";
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\u0000-\u001F\u007F]/.test(trimmed)) return "";
  if (allowRelative && (/^\.\//.test(trimmed) || /^\/[^/]/.test(trimmed) || trimmed.startsWith("#"))) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    const proto = parsed.protocol.toLowerCase();
    if (proto === "https:" || proto === "http:") return parsed.href;
    if (allowMailto && proto === "mailto:") return trimmed;
  } catch (_) {}
  return "";
}

/**
 * Normalizes a support email or returns empty string if invalid.
 */
export function sanitizeSupportEmail(rawEmail) {
  if (typeof rawEmail !== "string") return "";
  const trimmed = rawEmail.trim();
  if (!trimmed || trimmed.length > 160) return "";
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(trimmed) ? trimmed : "";
}

/**
 * Normalizes a support WhatsApp input (10-digit Indian phone or wa.me URL).
 */
export function normalizeSupportWhatsapp(rawValue) {
  if (typeof rawValue !== "string") return { display: "", url: "" };
  const trimmed = rawValue.trim();
  if (!trimmed) return { display: "", url: "" };

  const digits = trimmed.replace(/[\s\-().]/g, "");
  const match = digits.match(/^(?:\+?91|0)?([6-9]\d{9})$/);
  if (match) {
    const localTen = match[1];
    return {
      display: `+91 ${localTen.slice(0, 5)} ${localTen.slice(5)}`,
      url: `https://wa.me/91${localTen}`
    };
  }

  try {
    const u = new URL(trimmed);
    if (u.protocol === "https:" && (u.hostname === "wa.me" || u.hostname === "api.whatsapp.com")) {
      const pathDigits = u.pathname.replace(/\D/g, "");
      const m = pathDigits.match(/^(?:91)?([6-9]\d{9})$/);
      if (m) {
        const localTen = m[1];
        return {
          display: `+91 ${localTen.slice(0, 5)} ${localTen.slice(5)}`,
          url: `https://wa.me/91${localTen}`
        };
      }
      return { display: "WhatsApp Helpline", url: u.href };
    }
  } catch (_) {}

  return { display: "", url: "" };
}

/**
 * Expands disabled service names to include all lowercase canonical synonyms
 * so Firestore Security Rules block both canonical names and legacy aliases (e.g. "Plumbing" + "Plumber").
 */
export function expandDisabledServiceNames(services) {
  const disabledSet = new Set();
  for (const s of services || []) {
    if (!s || s.enabled !== false || typeof s.name !== "string") continue;
    const rawLower = s.name.trim().toLowerCase();
    const normLower = normalizeService(s.name).toLowerCase();
    if (rawLower) disabledSet.add(rawLower);
    if (normLower) disabledSet.add(normLower);
    for (const [alias, canonical] of Object.entries(SERVICE_SYNONYMS)) {
      if (canonical.toLowerCase() === rawLower || canonical.toLowerCase() === normLower) {
        disabledSet.add(alias.toLowerCase());
      }
    }
  }
  return [...disabledSet];
}

export const DEFAULT_JK_DISTRICTS = Object.freeze([
  "Shopian",
  "Anantnag",
  "Bandipora",
  "Baramulla",
  "Budgam",
  "Doda",
  "Ganderbal",
  "Jammu",
  "Kathua",
  "Kishtwar",
  "Kulgam",
  "Kupwara",
  "Poonch",
  "Pulwama",
  "Rajouri",
  "Ramban",
  "Reasi",
  "Samba",
  "Srinagar",
  "Udhampur"
]);

export const DEFAULT_SERVICES = Object.freeze([
  { id: "electrician", name: "Electrician", description: "Wiring, inverters, switches & electrical repairs", enabled: true },
  { id: "plumbing", name: "Plumbing", description: "Pipes, leaks, taps & sanitary fittings", enabled: true },
  { id: "carpentry", name: "Carpentry", description: "Doors, furniture & custom woodwork", enabled: true },
  { id: "appliance-repair", name: "Appliance repair", description: "General home appliance diagnostics & servicing", enabled: true },
  { id: "washing-machine-repair", name: "Washing Machine Repair", description: "Motors, drainage & spin repairs", enabled: true },
  { id: "refrigerator-repair", name: "Refrigerator Repair", description: "Cooling, compressors & gas refills", enabled: true },
  { id: "heater-repair", name: "Heater Repair", description: "Geysers, room heaters & heating elements", enabled: true },
  { id: "tv-electronics-repair", name: "TV / Electronics Repair", description: "LED panels, audio & circuit boards", enabled: true }
]);

export function slugifyId(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "item";
}

export function buildDefaultPlatformConfig() {
  return {
    maintenanceMode: false,
    maintenanceMessage: "JK FixHub is currently undergoing scheduled maintenance. Essential account and support access remain available.",
    maintenanceStart: null,
    maintenanceEnd: null,
    customerRegistrationEnabled: true,
    workerRegistrationEnabled: true,
    newRequestsEnabled: true,
    newRequestsPauseMessage: "New service requests are temporarily paused while we update operations. Your existing requests remain accessible.",
    publicBannerEnabled: false,
    publicBannerMessage: "",
    publicBannerLinkUrl: "",
    publicBannerLinkLabel: "Learn more",
    heroHeadline: DEFAULT_HERO_HEADLINE,
    heroSubtitle: DEFAULT_HERO_SUBTITLE,
    heroCoverageText: DEFAULT_HERO_COVERAGE,
    heroCtaLabel: DEFAULT_HERO_CTA_LABEL,
    supportEmail: DEFAULT_SUPPORT_EMAIL,
    supportInstagramUrl: DEFAULT_SUPPORT_INSTAGRAM_URL,
    supportWhatsapp: "",
    supportHelpNote: DEFAULT_SUPPORT_HELP_NOTE,
    bookingCustomerPhoneOptInEnabled: true,
    workerContactHandoffEnabled: true,
    reviewsEnabled: true,
    reportsEnabled: true,
    defaultTheme: "system",
    privacyUrl: "",
    termsUrl: "",
    deleteAccountUrl: "",
    featuredWorkerIds: [],
    minStartingRate: DEFAULT_MIN_STARTING_RATE,
    maxStartingRate: DEFAULT_MAX_STARTING_RATE,
    sponsorAds: [],
    sponsorTrackingEnabled: true,
    sponsoredWorkers: [],
    activeSeasonalPreset: { id: "default", label: "Default / Normal", bannerText: "", bannerTone: "info", quickChips: [], expiresAt: "" },
    emergencyFilterEnabled: true,
    defaultLaunchDistrict: "Shopian",
    quickServices: [...DEFAULT_QUICK_SERVICES],
    services: DEFAULT_SERVICES.map((s) => ({ ...s })),
    disabledServices: [],
    districts: DEFAULT_JK_DISTRICTS.map((name) => ({
      id: slugifyId(name),
      name,
      enabled: true
    })),
    disabledDistricts: [],
    updatedAt: null
  };
}

let cachedPlatformConfig = buildDefaultPlatformConfig();
let configLoadedAt = 0;
let configInflight = null;
const CONFIG_CACHE_TTL_MS = 20000;
const configListeners = new Set();

/**
 * Normalizes a raw Firestore platformConfig/public payload safely against defaults.
 */
export function normalizePlatformConfig(raw) {
  const defaults = buildDefaultPlatformConfig();
  if (!raw || typeof raw !== "object") return defaults;

  const services = Array.isArray(raw.services) && raw.services.length > 0
    ? raw.services
        .filter((s) => s && typeof s.name === "string" && s.name.trim())
        .map((s) => ({
          id: s.id || slugifyId(s.name),
          name: s.name.trim(),
          description: typeof s.description === "string" ? s.description.trim() : "",
          enabled: s.enabled !== false,
          updatedAt: s.updatedAt || null
        }))
    : defaults.services;

  const districts = Array.isArray(raw.districts) && raw.districts.length > 0
    ? raw.districts
        .filter((d) => d && typeof d.name === "string" && d.name.trim())
        .map((d) => ({
          id: d.id || slugifyId(d.name),
          name: d.name.trim(),
          enabled: d.enabled !== false,
          updatedAt: d.updatedAt || null
        }))
    : defaults.districts;

  const disabledServices = expandDisabledServiceNames(services);

  const disabledDistricts = districts
    .filter((d) => d.enabled === false)
    .map((d) => d.name.toLowerCase());

  const validDistrictNames = new Set(districts.filter((d) => d.enabled !== false).map((d) => d.name));
  const rawLaunchDist = typeof raw.defaultLaunchDistrict === "string" ? raw.defaultLaunchDistrict.trim() : "";
  const defaultLaunchDistrict = rawLaunchDist && validDistrictNames.has(rawLaunchDist)
    ? rawLaunchDist
    : (validDistrictNames.has("Shopian") ? "Shopian" : ([...validDistrictNames][0] || ""));

  const enabledServiceNames = new Set(services.filter((s) => s.enabled !== false).map((s) => s.name));
  const quickServices = Array.isArray(raw.quickServices)
    ? raw.quickServices
        .filter((name) => typeof name === "string" && name.trim() && enabledServiceNames.has(name.trim()))
        .map((name) => name.trim())
        .slice(0, 6)
    : defaults.quickServices.filter((name) => enabledServiceNames.has(name));

  const cleanEmail = sanitizeSupportEmail(raw.supportEmail) || defaults.supportEmail;
  const cleanInsta = sanitizeConfigUrl(raw.supportInstagramUrl, { allowMailto: false, allowRelative: false }) || defaults.supportInstagramUrl;
  const cleanWa = normalizeSupportWhatsapp(raw.supportWhatsapp || "");

  return {
    maintenanceMode: Boolean(raw.maintenanceMode),
    maintenanceMessage:
      typeof raw.maintenanceMessage === "string" && raw.maintenanceMessage.trim()
        ? raw.maintenanceMessage.trim()
        : defaults.maintenanceMessage,
    maintenanceStart: raw.maintenanceStart || null,
    maintenanceEnd: raw.maintenanceEnd || null,
    customerRegistrationEnabled: raw.customerRegistrationEnabled !== false,
    workerRegistrationEnabled: raw.workerRegistrationEnabled !== false,
    newRequestsEnabled: raw.newRequestsEnabled !== false,
    newRequestsPauseMessage:
      typeof raw.newRequestsPauseMessage === "string" && raw.newRequestsPauseMessage.trim()
        ? raw.newRequestsPauseMessage.trim()
        : defaults.newRequestsPauseMessage,
    publicBannerEnabled: Boolean(raw.publicBannerEnabled),
    publicBannerMessage:
      typeof raw.publicBannerMessage === "string"
        ? raw.publicBannerMessage.trim().slice(0, 240)
        : "",
    publicBannerLinkUrl: sanitizeConfigUrl(raw.publicBannerLinkUrl || "", { allowMailto: true, allowRelative: true }),
    publicBannerLinkLabel:
      typeof raw.publicBannerLinkLabel === "string" && raw.publicBannerLinkLabel.trim()
        ? raw.publicBannerLinkLabel.trim().slice(0, 40)
        : defaults.publicBannerLinkLabel,
    heroHeadline:
      typeof raw.heroHeadline === "string" && raw.heroHeadline.trim()
        ? raw.heroHeadline.trim().slice(0, 120)
        : defaults.heroHeadline,
    heroSubtitle:
      typeof raw.heroSubtitle === "string" && raw.heroSubtitle.trim()
        ? raw.heroSubtitle.trim().slice(0, 180)
        : defaults.heroSubtitle,
    heroCoverageText:
      typeof raw.heroCoverageText === "string" && raw.heroCoverageText.trim()
        ? raw.heroCoverageText.trim().slice(0, 160)
        : defaults.heroCoverageText,
    heroCtaLabel:
      typeof raw.heroCtaLabel === "string" && raw.heroCtaLabel.trim()
        ? raw.heroCtaLabel.trim().slice(0, 40)
        : defaults.heroCtaLabel,
    supportEmail: cleanEmail,
    supportInstagramUrl: cleanInsta,
    supportWhatsapp: cleanWa.display || (cleanWa.url ? raw.supportWhatsapp.trim() : ""),
    supportHelpNote:
      typeof raw.supportHelpNote === "string" && raw.supportHelpNote.trim()
        ? raw.supportHelpNote.trim().slice(0, 320)
        : defaults.supportHelpNote,
    bookingCustomerPhoneOptInEnabled: raw.bookingCustomerPhoneOptInEnabled !== false,
    workerContactHandoffEnabled: raw.workerContactHandoffEnabled !== false,
    reviewsEnabled: raw.reviewsEnabled !== false,
    reportsEnabled: raw.reportsEnabled !== false,
    defaultTheme: ["system", "light", "dark"].includes(raw.defaultTheme) ? raw.defaultTheme : "system",
    privacyUrl: sanitizeConfigUrl(raw.privacyUrl || "", { allowMailto: false, allowRelative: true }),
    termsUrl: sanitizeConfigUrl(raw.termsUrl || "", { allowMailto: false, allowRelative: true }),
    deleteAccountUrl: sanitizeConfigUrl(raw.deleteAccountUrl || "", { allowMailto: false, allowRelative: true }),
    featuredWorkerIds: normalizeFeaturedWorkerIds(raw.featuredWorkerIds),
    ...normalizeStartingRateBounds(raw.minStartingRate, raw.maxStartingRate),
    sponsorAds: normalizeSponsorAds(raw.sponsorAds),
    sponsorTrackingEnabled: raw.sponsorTrackingEnabled !== false,
    sponsoredWorkers: normalizeSponsoredWorkers(raw.sponsoredWorkers),
    activeSeasonalPreset: normalizeSeasonalPreset(raw.activeSeasonalPreset),
    emergencyFilterEnabled: raw.emergencyFilterEnabled !== false,
    defaultLaunchDistrict,
    quickServices,
    services,
    disabledServices,
    districts,
    disabledDistricts,
    updatedAt: raw.updatedAt || null
  };
}

/**
 * Returns the currently cached platform config synchronously (always valid).
 */
export function getCachedPlatformConfig() {
  return cachedPlatformConfig;
}

/**
 * Allows tests or real-time updates to set the in-memory config cache directly.
 */
export function setCachedPlatformConfig(rawConfig) {
  cachedPlatformConfig = normalizePlatformConfig(rawConfig);
  configLoadedAt = Date.now();
  notifyConfigListeners(cachedPlatformConfig);
  return cachedPlatformConfig;
}

export function invalidatePlatformConfigCache() {
  configLoadedAt = 0;
}

export function subscribePlatformConfig(listener) {
  if (typeof listener !== "function") return () => {};
  configListeners.add(listener);
  return () => configListeners.delete(listener);
}

function notifyConfigListeners(config) {
  for (const fn of configListeners) {
    try {
      fn(config);
    } catch (err) {
      console.warn("[JKFixHub PlatformConfig] Listener error:", err);
    }
  }
}

/**
 * Loads /platformConfig/public from Firestore with short cache and safe fallback.
 */
export async function loadPlatformConfig({ forceRefresh = false } = {}) {
  const now = Date.now();
  if (!forceRefresh && configLoadedAt > 0 && now - configLoadedAt < CONFIG_CACHE_TTL_MS) {
    return cachedPlatformConfig;
  }

  if (configInflight && !forceRefresh) {
    return configInflight;
  }

  configInflight = (async () => {
    try {
      const { db } = await initializeFirestoreClient();
      const methods = await getFirestoreMethods();
      if (!db || !methods || typeof methods.doc !== "function" || typeof methods.getDoc !== "function") {
        return cachedPlatformConfig;
      }

      const ref = methods.doc(db, "platformConfig", "public");
      const snap = await methods.getDoc(ref);
      const exists = snap && (typeof snap.exists === "function" ? snap.exists() : Boolean(snap.exists));
      if (exists) {
        const data = typeof snap.data === "function" ? snap.data() : snap.data;
        cachedPlatformConfig = normalizePlatformConfig(data);
        configLoadedAt = Date.now();
        notifyConfigListeners(cachedPlatformConfig);
      } else {
        configLoadedAt = Date.now();
      }
      return cachedPlatformConfig;
    } catch (err) {
      console.warn("[JKFixHub PlatformConfig] Fallback to default config:", err?.message || err);
      return cachedPlatformConfig;
    } finally {
      configInflight = null;
    }
  })();

  return configInflight;
}

/**
 * Evaluates whether Maintenance Mode is currently active, respecting optional schedule window.
 */
export function isMaintenanceCurrentlyActive(config = cachedPlatformConfig, nowMs = Date.now()) {
  if (!config || !config.maintenanceMode) return false;

  if (config.maintenanceStart) {
    const startMs = Date.parse(config.maintenanceStart);
    if (!Number.isNaN(startMs) && nowMs < startMs) {
      return false;
    }
  }
  if (config.maintenanceEnd) {
    const endMs = Date.parse(config.maintenanceEnd);
    if (!Number.isNaN(endMs) && nowMs > endMs) {
      return false;
    }
  }
  return true;
}

export function getEnabledServices(config = cachedPlatformConfig) {
  return (config?.services || DEFAULT_SERVICES).filter((s) => s.enabled !== false);
}

export function getAllConfiguredServices(config = cachedPlatformConfig) {
  return config?.services || DEFAULT_SERVICES;
}

export function getEnabledDistricts(config = cachedPlatformConfig) {
  return (config?.districts || []).filter((d) => d.enabled !== false);
}

export function getAllConfiguredDistricts(config = cachedPlatformConfig) {
  return config?.districts || DEFAULT_JK_DISTRICTS.map((name) => ({ id: slugifyId(name), name, enabled: true }));
}

export function isServiceCurrentlyEnabled(serviceName, config = cachedPlatformConfig) {
  if (!serviceName || typeof serviceName !== "string") return false;
  const rawLower = serviceName.trim().toLowerCase();
  const normLower = normalizeService(serviceName).toLowerCase();
  const services = config?.services || DEFAULT_SERVICES;

  const match = services.find((s) => {
    const sLower = s.name.trim().toLowerCase();
    const sNorm = normalizeService(s.name).toLowerCase();
    return sLower === rawLower || sNorm === normLower;
  });

  if (!match) {
    // Unknown custom service: check disabled list defensively
    const disabled = config?.disabledServices || [];
    return !disabled.includes(rawLower) && !disabled.includes(normLower);
  }
  return match.enabled !== false;
}

export function isDistrictCurrentlyEnabled(districtName, config = cachedPlatformConfig) {
  if (!districtName || typeof districtName !== "string") return false;
  const lower = districtName.trim().toLowerCase();
  const districts = config?.districts || [];
  const match = districts.find((d) => d.name.trim().toLowerCase() === lower);
  if (!match) {
    const disabled = config?.disabledDistricts || [];
    return !disabled.includes(lower);
  }
  return match.enabled !== false;
}

/**
 * Pure filter function determining if an announcement is visible to a given audience at nowMs.
 * Strictly blocks draft, paused, archived, expired, future-scheduled, and wrong-audience entries.
 */
export function isAnnouncementVisibleToAudience(announcement, audience, nowMs = Date.now()) {
  if (!announcement || typeof announcement !== "object") return false;
  if (announcement.status !== "published") return false;

  const target = String(announcement.audience || "everyone").toLowerCase();
  const userAud = String(audience || "").toLowerCase();
  if (target !== "everyone" && target !== userAud) {
    return false;
  }

  // Publish date check
  if (announcement.publishAtMs && typeof announcement.publishAtMs === "number") {
    if (nowMs < announcement.publishAtMs) return false;
  } else if (announcement.publishAt) {
    const pMs = Date.parse(announcement.publishAt);
    if (!Number.isNaN(pMs) && nowMs < pMs) return false;
  }

  // Expiry date check
  if (announcement.expiresAtMs && typeof announcement.expiresAtMs === "number") {
    if (nowMs >= announcement.expiresAtMs) return false;
  } else if (announcement.expiresAt) {
    const eMs = Date.parse(announcement.expiresAt);
    if (!Number.isNaN(eMs) && nowMs >= eMs) return false;
  }

  return true;
}

/**
 * Pure filter for guest-visible public announcements (visibility == "public" and published/active within window).
 */
export function isPublicAnnouncementVisibleToGuest(announcement, nowMs = Date.now()) {
  if (!announcement || typeof announcement !== "object") return false;
  if (announcement.visibility !== "public") return false;
  if (!["published", "active"].includes(announcement.status)) return false;

  if (announcement.publishAtMs && typeof announcement.publishAtMs === "number") {
    if (nowMs < announcement.publishAtMs) return false;
  } else if (announcement.publishAt) {
    const pMs = Date.parse(announcement.publishAt);
    if (!Number.isNaN(pMs) && nowMs < pMs) return false;
  }

  if (announcement.expiresAtMs && typeof announcement.expiresAtMs === "number") {
    if (nowMs >= announcement.expiresAtMs) return false;
  } else if (announcement.expiresAt) {
    const eMs = Date.parse(announcement.expiresAt);
    if (!Number.isNaN(eMs) && nowMs >= eMs) return false;
  }

  return true;
}

/**
 * Loads up to 5 public announcements visible to both guests and signed-in users.
 */
export async function fetchPublicAnnouncements() {
  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.collection !== "function" || typeof methods.getDocs !== "function") {
      return [];
    }

    const colRef = methods.collection(db, "announcements");
    let queryRef = colRef;
    if (typeof methods.query === "function" && typeof methods.where === "function") {
      const constraints = [
        methods.where("visibility", "==", "public"),
        methods.where("status", "in", ["published", "active"])
      ];
      if (typeof methods.limit === "function") {
        constraints.push(methods.limit(5));
      }
      queryRef = methods.query(colRef, ...constraints);
    }

    const snap = await methods.getDocs(queryRef);
    const items = [];
    const nowMs = Date.now();
    if (snap && typeof snap.forEach === "function") {
      snap.forEach((doc) => {
        const data = typeof doc.data === "function" ? doc.data() : doc;
        const entry = { id: doc.id, ...data };
        if (isPublicAnnouncementVisibleToGuest(entry, nowMs)) {
          items.push(entry);
        }
      });
    }

    const priorityRank = { urgent: 0, important: 1, normal: 2 };
    items.sort((a, b) => {
      const rankDiff = (priorityRank[a.priority] ?? 2) - (priorityRank[b.priority] ?? 2);
      if (rankDiff !== 0) return rankDiff;
      const aTime = Date.parse(a.publishAt || a.createdAt || 0) || 0;
      const bTime = Date.parse(b.publishAt || b.createdAt || 0) || 0;
      return bTime - aTime;
    });

    return items.slice(0, 5);
  } catch (err) {
    console.warn("[JKFixHub Public Announcements] Notice:", err?.message || err);
    return [];
  }
}

/**
 * Renders guest-visible public announcements cleanly inside #publicAnnouncementsSection.
 */
export function renderPublicAnnouncementsBanner(announcements) {
  if (typeof document === "undefined") return;
  const container = document.getElementById("publicAnnouncementsSection");
  if (!container) return;
  const nowMs = Date.now();
  const visible = Array.isArray(announcements)
    ? announcements.filter((a) => isPublicAnnouncementVisibleToGuest(a, nowMs)).slice(0, 5)
    : [];
  renderAnnouncementsIntoContainer(container, visible);
}

/**
 * Applies admin defaultTheme ONLY when the visitor has not saved an explicit theme choice
 * ("system", "light", or "dark").
 */
export function applyDefaultThemeFromConfig(config = cachedPlatformConfig) {
  if (typeof window === "undefined") return;
  const def = ["system", "light", "dark"].includes(config?.defaultTheme) ? config.defaultTheme : "system";
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "system" || saved === "light" || saved === "dark") return;
  } catch (_) {}
  applyAdminDefaultTheme(def);
}

/**
 * Loads active published announcements for a specific audience ('customers' | 'workers').
 */
export async function fetchActiveAnnouncementsForAudience(audience) {
  if (!audience || (audience !== "customers" && audience !== "workers")) return [];

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.collection !== "function" || typeof methods.getDocs !== "function") {
      return [];
    }

    const colRef = methods.collection(db, "announcements");
    let queryRef = colRef;
    if (typeof methods.query === "function" && typeof methods.where === "function") {
      queryRef = methods.query(
        colRef,
        methods.where("status", "==", "published"),
        methods.where("audience", "in", ["everyone", audience])
      );
    }

    const snap = await methods.getDocs(queryRef);
    const items = [];
    const nowMs = Date.now();
    if (snap && typeof snap.forEach === "function") {
      snap.forEach((doc) => {
        const data = typeof doc.data === "function" ? doc.data() : doc;
        const entry = { id: doc.id, ...data };
        if (isAnnouncementVisibleToAudience(entry, audience, nowMs)) {
          items.push(entry);
        }
      });
    }

    const priorityRank = { urgent: 0, important: 1, normal: 2 };
    items.sort((a, b) => {
      const rankDiff = (priorityRank[a.priority] ?? 2) - (priorityRank[b.priority] ?? 2);
      if (rankDiff !== 0) return rankDiff;
      const aTime = Date.parse(a.publishAt || a.createdAt || 0) || 0;
      const bTime = Date.parse(b.publishAt || b.createdAt || 0) || 0;
      return bTime - aTime;
    });

    return items;
  } catch (err) {
    console.warn("[JKFixHub Announcements] Could not fetch announcements:", err?.message || err);
    return [];
  }
}

/**
 * Formats an ISO or timestamp date cleanly for announcement badges.
 */
function formatAnnouncementDate(raw) {
  if (!raw) return "";
  try {
    const d = typeof raw?.toDate === "function" ? raw.toDate() : new Date(raw);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  } catch {
    return "";
  }
}

/**
 * Renders inline announcements inside a dashboard container without popups.
 */
export function renderAnnouncementsIntoContainer(container, announcements) {
  if (!container) return;
  container.replaceChildren();

  if (!Array.isArray(announcements) || announcements.length === 0) {
    container.hidden = true;
    return;
  }

  container.hidden = false;
  const heading = document.createElement("div");
  heading.className = "dashboard-announcements-header";
  const h3 = document.createElement("h3");
  h3.className = "dashboard-announcements-title";
  setTextContent(h3, "Platform Announcements");
  const countBadge = document.createElement("span");
  countBadge.className = "dashboard-announcements-count";
  setTextContent(countBadge, `${announcements.length}`);
  heading.append(h3, countBadge);
  container.appendChild(heading);

  const list = document.createElement("div");
  list.className = "dashboard-announcements-list";

  for (const item of announcements) {
    const priority = ["urgent", "important", "normal"].includes(item.priority) ? item.priority : "normal";
    const card = document.createElement("article");
    card.className = `dashboard-announcement-card priority-${priority}`;
    card.setAttribute("role", "region");
    card.setAttribute("aria-label", item.title || "Platform announcement");

    const topRow = document.createElement("div");
    topRow.className = "dashboard-announcement-top";

    const badge = document.createElement("span");
    badge.className = `announcement-priority-badge priority-${priority}`;
    setTextContent(badge, priority === "urgent" ? "Urgent" : priority === "important" ? "Important" : "Update");

    const titleEl = document.createElement("strong");
    titleEl.className = "dashboard-announcement-heading";
    setTextContent(titleEl, item.title || "Announcement");

    topRow.append(badge, titleEl);

    const msgEl = document.createElement("p");
    msgEl.className = "dashboard-announcement-message";
    setTextContent(msgEl, item.message || "");

    const metaRow = document.createElement("div");
    metaRow.className = "dashboard-announcement-meta";
    const pubDate = formatAnnouncementDate(item.publishAt || item.createdAt);
    if (pubDate) {
      const pubSpan = document.createElement("span");
      setTextContent(pubSpan, `Published ${pubDate}`);
      metaRow.appendChild(pubSpan);
    }
    const expDate = formatAnnouncementDate(item.expiresAt);
    if (expDate) {
      const expSpan = document.createElement("span");
      setTextContent(expSpan, `Valid until ${expDate}`);
      metaRow.appendChild(expSpan);
    }

    card.append(topRow, msgEl, metaRow);
    list.appendChild(card);
  }

  container.appendChild(list);
}

/**
 * Renders or hides the top platform maintenance banner on index.html.
 * Keeps essential account and support access accessible.
 */
export function renderPlatformMaintenanceBanner(config = cachedPlatformConfig) {
  if (typeof document === "undefined") return;
  let banner = document.getElementById("platformMaintenanceBanner");
  const active = isMaintenanceCurrentlyActive(config);

  if (!active) {
    if (banner) banner.hidden = true;
    return;
  }

  if (!banner) {
    banner = document.createElement("div");
    banner.id = "platformMaintenanceBanner";
    banner.className = "platform-maintenance-banner";
    banner.setAttribute("role", "status");
    banner.setAttribute("aria-live", "polite");
    const header = document.querySelector("header.site-header, header.topbar") || document.body.firstChild;
    if (header && header.parentNode) {
      header.parentNode.insertBefore(banner, header.nextSibling);
    } else {
      document.body.prepend(banner);
    }
  }

  banner.hidden = false;
  banner.replaceChildren();

  const inner = document.createElement("div");
  inner.className = "platform-maintenance-inner";

  const icon = document.createElement("span");
  icon.className = "platform-maintenance-icon";
  icon.setAttribute("aria-hidden", "true");
  setTextContent(icon, "🛠️");

  const textWrap = document.createElement("div");
  textWrap.className = "platform-maintenance-text";

  const strong = document.createElement("strong");
  setTextContent(strong, "Scheduled Platform Maintenance");

  const desc = document.createElement("span");
  let msg = config.maintenanceMessage || "JK FixHub is undergoing scheduled updates.";
  if (config.maintenanceEnd) {
    try {
      const endD = new Date(config.maintenanceEnd);
      if (!Number.isNaN(endD.getTime())) {
        msg += ` Expected completion: ${endD.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}.`;
      }
    } catch (_) {}
  }
  setTextContent(desc, msg);

  textWrap.append(strong, desc);
  inner.append(icon, textWrap);
  banner.appendChild(inner);
}

/**
 * Synchronizes <select> dropdowns for services and districts with active platform config.
 */
export function syncPlatformDropdowns(config = cachedPlatformConfig) {
  if (typeof document === "undefined") return;

  const enabledServices = getEnabledServices(config);
  const allServices = getAllConfiguredServices(config);
  const enabledDistricts = getEnabledDistricts(config);

  // 1. District selects for registration & search
  const districtSelectIds = [
    { id: "authCustomerDistrict", includeAll: false, placeholder: "Select your district" },
    { id: "authWorkerDistrict", includeAll: false, placeholder: "Select your primary district" },
    { id: "districtFilter", includeAll: true, placeholder: "All districts" }
  ];

  for (const cfg of districtSelectIds) {
    const sel = document.getElementById(cfg.id);
    if (!sel) continue;
    const prevVal = sel.value;
    sel.replaceChildren();

    const firstOpt = document.createElement("option");
    firstOpt.value = "";
    setTextContent(firstOpt, cfg.placeholder);
    sel.appendChild(firstOpt);

    for (const dist of enabledDistricts) {
      const opt = document.createElement("option");
      opt.value = dist.name;
      setTextContent(opt, dist.name);
      sel.appendChild(opt);
    }

    if (prevVal && enabledDistricts.some((d) => d.name === prevVal)) {
      sel.value = prevVal;
    } else if (
      cfg.id === "districtFilter" &&
      sel.dataset.userTouched !== "true" &&
      config?.defaultLaunchDistrict &&
      enabledDistricts.some((d) => d.name === config.defaultLaunchDistrict)
    ) {
      sel.value = config.defaultLaunchDistrict;
    }
  }

  // 2. Worker Registration & Request service selects (enabled services only for new creation)
  const serviceSelectIds = [
    { id: "authWorkerService", includeAll: false, placeholder: "Select primary service", showDisabled: false },
    { id: "requestService", includeAll: false, placeholder: null, showDisabled: true },
    { id: "serviceFilter", includeAll: true, placeholder: "All services", showDisabled: false }
  ];

  for (const cfg of serviceSelectIds) {
    const sel = document.getElementById(cfg.id);
    if (!sel) continue;
    const prevVal = sel.value;
    sel.replaceChildren();

    if (cfg.placeholder) {
      const firstOpt = document.createElement("option");
      firstOpt.value = "";
      setTextContent(firstOpt, cfg.placeholder);
      sel.appendChild(firstOpt);
    }

    const list = cfg.showDisabled ? allServices : enabledServices;
    for (const svc of list) {
      const opt = document.createElement("option");
      opt.value = svc.name;
      if (svc.enabled === false) {
        opt.disabled = true;
        setTextContent(opt, `${svc.name} (Currently Unavailable)`);
      } else {
        setTextContent(opt, svc.name);
      }
      sel.appendChild(opt);
    }

    if (prevVal && list.some((s) => s.name === prevVal && s.enabled !== false)) {
      sel.value = prevVal;
    } else if (cfg.id === "serviceFilter" && prevVal) {
      sel.value = "";
    }
  }

  // 2b. Sync Phase 7 Browse-by-Trade & Search Category Icon Grids to enabled services
  syncCategoryGridsFromConfig(config);

  // 3. Annotate smart home category cards if a category is disabled
  document.querySelectorAll(".smart-category-card[data-service]").forEach((card) => {
    const svcName = card.getAttribute("data-service");
    const available = isServiceCurrentlyEnabled(svcName, config);
    card.classList.toggle("service-unavailable", !available);
    card.setAttribute("aria-disabled", available ? "false" : "true");
    let badge = card.querySelector(".service-unavailable-pill");
    if (!available) {
      if (!badge) {
        badge = document.createElement("span");
        badge.className = "service-unavailable-pill";
        setTextContent(badge, "Unavailable");
        card.appendChild(badge);
      }
    } else if (badge) {
      badge.remove();
    }
  });
}

export function syncCategoryGridsFromConfig(config = cachedPlatformConfig) {
  if (typeof document === "undefined") return 0;

  const serviceFilter = document.getElementById("serviceFilter");
  const filterEnabledSet = new Set();
  if (serviceFilter) {
    Array.from(serviceFilter.options).forEach((opt) => {
      if (opt.value && !opt.disabled && !opt.hidden) {
        filterEnabledSet.add(opt.value.toLowerCase());
      }
    });
  }

  const isTileEnabled = (tradeVal) => {
    if (!tradeVal) return true;
    if (!isServiceCurrentlyEnabled(tradeVal, config)) return false;
    if (serviceFilter && serviceFilter.options.length > 1) {
      return filterEnabledSet.has(tradeVal.toLowerCase());
    }
    return true;
  };

  let enabledCount = 0;
  const homeGrid = document.getElementById("p7HomeCategoryGrid");
  const searchGrid = document.getElementById("p7SearchCategoryGrid");

  const refGrid = homeGrid || searchGrid;
  if (refGrid) {
    refGrid.querySelectorAll("[data-p7-trade]").forEach((btn) => {
      const val = (btn.getAttribute("data-p7-trade") || "").trim();
      if (val && isTileEnabled(val)) enabledCount++;
    });
  }

  const hideWholeGrid = enabledCount < 2;

  [homeGrid, searchGrid].forEach((grid) => {
    if (!grid) return;
    grid.querySelectorAll("[data-p7-trade]").forEach((btn) => {
      const val = (btn.getAttribute("data-p7-trade") || "").trim();
      const show = !hideWholeGrid && (!val || isTileEnabled(val));
      btn.hidden = !show;
    });
    if (grid === searchGrid) {
      grid.hidden = hideWholeGrid;
    }
  });

  const homeSection = document.getElementById("p7HomeCatsSection");
  const loadingEl = document.getElementById("spHomeCatsLoading");
  if (homeSection) {
    homeSection.dataset.spConfigState = "ready";
    homeSection.dataset.p7EnoughServices = hideWholeGrid ? "false" : "true";
    homeSection.hidden = homeSection.dataset.p7AuthHidden === "true" || hideWholeGrid;
  }
  if (searchGrid) {
    searchGrid.dataset.spConfigState = "ready";
  }
  if (loadingEl) {
    loadingEl.hidden = true;
  }

  // Sync active pressed state cleanly if a previously selected trade was disabled
  const currentFilterVal = (serviceFilter?.value || "").trim().toLowerCase();
  const activeStillValid = !currentFilterVal || isTileEnabled(currentFilterVal);
  if (serviceFilter && !activeStillValid) {
    serviceFilter.value = "";
  }
  const effectiveVal = activeStillValid ? currentFilterVal : "";
  document.querySelectorAll("[data-p7-trade]").forEach((btn) => {
    const val = (btn.getAttribute("data-p7-trade") || "").trim().toLowerCase();
    const active = val === effectiveVal;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });

  return enabledCount;
}

/**
 * Renders or hides the non-maintenance public top notice banner on index.html.
 */
export function renderPublicNoticeBanner(config = cachedPlatformConfig) {
  if (typeof document === "undefined") return;
  let banner = document.getElementById("publicNoticeBanner");
  const enabled = Boolean(config?.publicBannerEnabled && config?.publicBannerMessage);

  if (!enabled) {
    if (banner) banner.hidden = true;
    return;
  }

  if (!banner) {
    banner = document.createElement("div");
    banner.id = "publicNoticeBanner";
    banner.className = "public-notice-banner";
    banner.setAttribute("role", "region");
    banner.setAttribute("aria-label", "Platform announcement notice");
    const header = document.querySelector("header.site-header, header.topbar") || document.body.firstChild;
    if (header && header.parentNode) {
      header.parentNode.insertBefore(banner, header.nextSibling);
    } else {
      document.body.prepend(banner);
    }
  }

  banner.hidden = false;
  banner.replaceChildren();

  const inner = document.createElement("div");
  inner.className = "public-notice-inner";

  const pill = document.createElement("span");
  pill.className = "public-notice-badge";
  setTextContent(pill, "Notice");

  const textEl = document.createElement("span");
  textEl.className = "public-notice-text";
  setTextContent(textEl, config.publicBannerMessage);

  inner.append(pill, textEl);

  const safeHref = sanitizeConfigUrl(config.publicBannerLinkUrl || "", { allowMailto: true, allowRelative: true });
  if (safeHref) {
    const link = document.createElement("a");
    link.className = "public-notice-link";
    link.href = safeHref;
    if (/^https?:/i.test(safeHref)) {
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    }
    setTextContent(link, config.publicBannerLinkLabel || "Learn more");
    inner.appendChild(link);
  }

  banner.appendChild(inner);
}

function deriveInstagramHandle(urlStr) {
  try {
    const u = new URL(urlStr);
    const seg = u.pathname.replace(/^\/+|\/+$/g, "").split("/")[0];
    return seg ? `@${seg}` : "@jkfixhub";
  } catch {
    return "@jkfixhub";
  }
}

/**
 * Syncs Hero text, Support/Footer links, Feature Switches, and Quick Services from platformConfig/public.
 */
export function syncSiteContentFromConfig(config = cachedPlatformConfig) {
  if (typeof document === "undefined" || !config) return;

  // 1. Hero copy
  const headlineEl = document.querySelector(".hero-headline");
  if (headlineEl) {
    const fullHeadline = config.heroHeadline || DEFAULT_HERO_HEADLINE;
    const dotSplitIdx = fullHeadline.indexOf(". ");
    if (dotSplitIdx > 0 && dotSplitIdx < fullHeadline.length - 2) {
      const firstPart = fullHeadline.slice(0, dotSplitIdx + 1);
      const restPart = fullHeadline.slice(dotSplitIdx + 2);
      const accentSpan = document.createElement("span");
      accentSpan.className = "hero-headline-accent";
      setTextContent(accentSpan, restPart);
      headlineEl.replaceChildren(document.createTextNode(`${firstPart} `), accentSpan);
    } else {
      setTextContent(headlineEl, fullHeadline);
    }
  }

  const subtitleEl = document.querySelector(".brand-hero-tagline");
  if (subtitleEl) {
    setTextContent(subtitleEl, config.heroSubtitle || DEFAULT_HERO_SUBTITLE);
  }

  const coverageEl = document.querySelector(".hero-location-coverage .coverage-badge");
  if (coverageEl) {
    setTextContent(coverageEl, config.heroCoverageText || DEFAULT_HERO_COVERAGE);
  }

  const ctaSpan = document.querySelector(".hero-primary-cta span:first-of-type");
  if (ctaSpan) {
    setTextContent(ctaSpan, config.heroCtaLabel || DEFAULT_HERO_CTA_LABEL);
  }

  // 2. Support modal & Footer links
  const supportIntro = document.querySelector("#supportModal .modal-intro");
  if (supportIntro) {
    setTextContent(supportIntro, config.supportHelpNote || DEFAULT_SUPPORT_HELP_NOTE);
  }

  const cleanEmail = sanitizeSupportEmail(config.supportEmail) || DEFAULT_SUPPORT_EMAIL;
  const emailHref = `mailto:${cleanEmail}`;
  const supportEmailLink = document.querySelector('#supportModal a[href^="mailto:"]');
  if (supportEmailLink) {
    supportEmailLink.href = emailHref;
    const valEl = supportEmailLink.querySelector(".channel-value");
    if (valEl) setTextContent(valEl, cleanEmail);
  }
  const footerEmailLink = document.querySelector(".footer-email-link");
  if (footerEmailLink) {
    footerEmailLink.href = emailHref;
    const spanEl = footerEmailLink.querySelector("span");
    if (spanEl) setTextContent(spanEl, cleanEmail);
  }

  const cleanInstaUrl = sanitizeConfigUrl(config.supportInstagramUrl, { allowRelative: false }) || DEFAULT_SUPPORT_INSTAGRAM_URL;
  const instaHandle = deriveInstagramHandle(cleanInstaUrl);
  const supportInstaLink = document.querySelector('#supportModal a.support-channel-card[href*="instagram.com"]');
  if (supportInstaLink) {
    supportInstaLink.href = cleanInstaUrl;
    const valEl = supportInstaLink.querySelector(".channel-value");
    if (valEl) setTextContent(valEl, instaHandle);
  }
  const footerInstaLink = document.querySelector(".footer-contact-links .instagram-link");
  if (footerInstaLink) {
    footerInstaLink.href = cleanInstaUrl;
    const spanEl = footerInstaLink.querySelector("span");
    if (spanEl) setTextContent(spanEl, instaHandle);
  }

  const waInfo = normalizeSupportWhatsapp(config.supportWhatsapp || "");
  const supportWaLink = document.getElementById("supportWhatsappCard");
  if (supportWaLink) {
    if (waInfo.url) {
      supportWaLink.hidden = false;
      supportWaLink.href = waInfo.url;
      const valEl = document.getElementById("supportWhatsappValue");
      if (valEl) setTextContent(valEl, waInfo.display || "WhatsApp Helpline");
    } else {
      supportWaLink.hidden = true;
    }
  }
  const footerWaLink = document.getElementById("footerWhatsappLink");
  if (footerWaLink) {
    if (waInfo.url) {
      footerWaLink.hidden = false;
      footerWaLink.href = waInfo.url;
      const valEl = document.getElementById("footerWhatsappText");
      if (valEl) setTextContent(valEl, waInfo.display || "WhatsApp Helpline");
    } else {
      footerWaLink.hidden = true;
    }
  }

  // 3. Live feature switches (booking opt-in & worker contact handoff)
  const shareGroup = document.querySelector(".request-share-contact-group");
  if (shareGroup) {
    const optInEnabled = config.bookingCustomerPhoneOptInEnabled !== false;
    shareGroup.hidden = !optInEnabled;
    if (!optInEnabled) {
      const shareChk = document.getElementById("requestShareContact");
      const shareWrap = document.getElementById("requestSharedPhoneWrap");
      if (shareChk) shareChk.checked = false;
      if (shareWrap) shareWrap.hidden = true;
    }
  }

  // 4. Quick Services chips in Search view (seasonal preset overrides when active & unexpired)
  const preset = normalizeSeasonalPreset(config.activeSeasonalPreset);
  const presetActive = isSeasonalPresetActive(preset);
  const quickServices = presetActive && preset.quickChips.length > 0
    ? preset.quickChips
    : (Array.isArray(config.quickServices) ? config.quickServices : []);
  const quickSetLower = new Set(quickServices.map((s) => normalizeService(s).toLowerCase()));

  // Show seasonal advisory inside public notice banner when manual public banner is not overriding
  const noticeBanner = document.getElementById("publicNoticeBanner");
  if (noticeBanner && !config.publicBannerEnabled) {
    if (presetActive && preset.bannerText) {
      noticeBanner.hidden = false;
      noticeBanner.dataset.tone = preset.bannerTone || "info";
      noticeBanner.replaceChildren();
      const inner = document.createElement("div");
      inner.className = "public-notice-inner";
      const txt = document.createElement("span");
      txt.className = "public-notice-text";
      setTextContent(txt, preset.bannerText);
      inner.appendChild(txt);
      noticeBanner.appendChild(inner);
    } else if (noticeBanner.dataset.tone) {
      delete noticeBanner.dataset.tone;
      noticeBanner.hidden = true;
    }
  }

  // Emergency "Aaj Chahiye / Urgent" filter toggle visibility
  const urgentRow = document.getElementById("searchUrgentRow");
  if (urgentRow) {
    urgentRow.hidden = config.emergencyFilterEnabled === false;
  }

  document.querySelectorAll(".smart-categories-grid .smart-category-card[data-service]").forEach((card) => {
    const rawSvc = card.getAttribute("data-service") || "";
    const normSvc = normalizeService(rawSvc).toLowerCase();
    card.hidden = quickSetLower.size > 0 && !quickSetLower.has(normSvc);
  });

  const chipsWrap = document.getElementById("searchQuickChips");
  if (chipsWrap) {
    chipsWrap.replaceChildren();
    const activeQuickServices = quickServices.filter((svcName) => isServiceCurrentlyEnabled(svcName, config));
    if (activeQuickServices.length === 0) {
      chipsWrap.hidden = true;
    } else {
      chipsWrap.hidden = false;
      const label = document.createElement("span");
      label.className = "search-quick-chips-label";
      setTextContent(label, "Quick services:");
      chipsWrap.appendChild(label);

      for (const svcName of activeQuickServices) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "button subtle search-quick-chip";
        chip.dataset.service = svcName;
        setTextContent(chip, svcName);
        chipsWrap.appendChild(chip);
      }
    }
  }

  syncCategoryGridsFromConfig(config);

  // 5. Footer Legal Links (defaults to local legal pages; Admin Panel overrides when non-empty)
  const legalWrap = document.getElementById("footerLegalLinks");
  if (legalWrap) {
    legalWrap.replaceChildren();
    const legalEntries = [
      {
        label: "Privacy Policy",
        url: sanitizeConfigUrl(config.privacyUrl || "", { allowMailto: false, allowRelative: true }) || DEFAULT_PRIVACY_URL
      },
      {
        label: "Terms of Service",
        url: sanitizeConfigUrl(config.termsUrl || "", { allowMailto: false, allowRelative: true }) || DEFAULT_TERMS_URL
      },
      {
        label: "Account Deletion",
        url: sanitizeConfigUrl(config.deleteAccountUrl || "", { allowMailto: false, allowRelative: true }) || DEFAULT_DELETE_ACCOUNT_URL
      }
    ];

    legalWrap.hidden = false;
    legalEntries.forEach((entry) => {
      const a = document.createElement("a");
      a.className = "footer-legal-link";
      a.href = entry.url;
      if (/^https?:/i.test(entry.url)) {
        a.target = "_blank";
        a.rel = "noopener noreferrer";
      }
      setTextContent(a, entry.label);
      legalWrap.appendChild(a);
    });
  }
}
