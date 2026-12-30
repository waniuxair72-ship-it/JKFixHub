// ============================================================================
// #I18N_LITE — Lightweight EN | Hinglish Storefront Copy Switcher (Phase 7)
// ============================================================================
// Zero dependencies, zero Firestore reads, zero page reload.
// Default: "hinglish" (preserves current Shopian copy). Persisted in localStorage.
// Safe: uses textContent / attribute updates only (no innerHTML).
// ============================================================================

export const LANG_STORAGE_KEY = "jkfixhub_lang";

export const COPY_DICT = Object.freeze({
  hinglish: Object.freeze({
    "hero.eyebrow": "Shopian · Local Verified Directory",
    "hero.headline.a": "Sahi mistri.",
    "hero.headline.b": "Aapke bilkul paas.",
    "hero.subtitle": "Geyser, bijli, plumbing — seedha trusted local mistri se connect ho, bina middleman commission.",
    "hero.cta.find": "Find a Worker",
    "hero.cta.join": "Join as a Worker",
    "hero.trust.direct": "Direct Contact",
    "hero.trust.rates": "Clear ₹ Rate Guide",
    "hero.trust.pwa": "Offline-Ready PWA",
    "hero.coverage": "Shopian · Srinagar · Anantnag · Pulwama · Baramulla · Jammu & more",
    "preview.eyebrow": "LIVE FLOW",
    "preview.tag": "Shopian Pilot",
    "preview.step1.k": "Problem",
    "preview.step1.v": "Geyser garam nahi",
    "preview.step2.k": "Smart Match",
    "preview.step2.suffix": "Est. Guide",
    "preview.step3.k": "Booked",
    "preview.step3.v": "Direct Call / Job Pass Ready",
    "preview.pill1": "Problem",
    "preview.pill2": "Match",
    "preview.pill3": "Booked",
    "cats.heading": "Kya kaam karwana hai?",
    "cats.sub": "1-tap trade chuno aur seedha local workers dekho",
    "cat.all": "All Trades",
    "cat.electrician": "Electrician",
    "cat.plumbing": "Plumbing",
    "cat.carpentry": "Carpentry",
    "cat.appliance": "Appliances",
    "cat.washing": "Washing",
    "cat.fridge": "Fridge",
    "cat.heater": "Geyser",
    "cat.tv": "TV & Elec.",
    "search.title": "Verified Specialist Dhundo",
    "search.placeholder": "e.g. geyser, nal leak, bijli...",
    "search.submit": "Search",
    "search.filters": "Filters",
    "search.areasLabel": "Shopian ilaka (optional):",
    "search.urgent": "Aaj Chahiye (Urgent)",
    "search.rateGuide": "Rate Guide (₹)",
    "search.resetAll": "Reset All",
    "search.promptTitle": "Shopian & J&K mein helper dhundo",
    "search.promptBody": "Upar apna kaam likho ya trade/area chuno — verified local specialists yahan dikhenge.",
    "how.s1.title": "Problem Likho",
    "how.s1.body": "English ya Hinglish mein likho (jaise “nal leak” ya “geyser garam nahi”) — sahi trade turant milega.",
    "how.s2.title": "Compare & Trust Check",
    "how.s2.body": "Ek saath 3 local workers compare karo aur badge par tap karke uska asli matlab dekho.",
    "how.s3.title": "Direct Worker Booking",
    "how.s3.body": "Bina middleman fee seedha request bhejo aur apna QR Job Pass download karo.",
    "empty.title": "Is category mein abhi kam workers hain",
    "empty.body": "Is category mein abhi aur workers jud rahe hain — kisi jaan-pehchaan ke mistri ko refer karein.",
    "empty.showAllTrades": "Show All Trades",
    "empty.allDistricts": "All Districts",
    "empty.reset": "Reset Filters",
    "empty.shareInvite": "Share Invite",
    "empty.joinWorker": "Join as a Worker",
    "contact.rateTip": "Kaam shuru hone se pehle final rate aur scope direct confirm kar lein.",
    "footer.trust": "Shopian ke liye bana · Seedha worker contact · Offline-ready PWA",
    "footer.langLabel": "Language"
  }),
  en: Object.freeze({
    "hero.eyebrow": "Shopian · Local Verified Directory",
    "hero.headline.a": "The right help.",
    "hero.headline.b": "Right around you.",
    "hero.subtitle": "Geyser, electrical, plumbing — connect directly with trusted local pros with zero middleman commission.",
    "hero.cta.find": "Find a Worker",
    "hero.cta.join": "Join as a Worker",
    "hero.trust.direct": "Direct Contact",
    "hero.trust.rates": "Clear ₹ Rate Guide",
    "hero.trust.pwa": "Offline-Ready PWA",
    "hero.coverage": "Shopian · Srinagar · Anantnag · Pulwama · Baramulla · Jammu & more",
    "preview.eyebrow": "LIVE FLOW",
    "preview.tag": "Shopian Pilot",
    "preview.step1.k": "Problem",
    "preview.step1.v": "Geyser not heating",
    "preview.step2.k": "Smart Match",
    "preview.step2.suffix": "Est. Guide",
    "preview.step3.k": "Booked",
    "preview.step3.v": "Direct Call / Job Pass Ready",
    "preview.pill1": "Problem",
    "preview.pill2": "Match",
    "preview.pill3": "Booked",
    "cats.heading": "What do you need fixed?",
    "cats.sub": "Pick a trade in one tap to browse local pros",
    "cat.all": "All Trades",
    "cat.electrician": "Electrician",
    "cat.plumbing": "Plumbing",
    "cat.carpentry": "Carpentry",
    "cat.appliance": "Appliances",
    "cat.washing": "Washing",
    "cat.fridge": "Fridge",
    "cat.heater": "Geyser",
    "cat.tv": "TV & Elec.",
    "search.title": "Find a Verified Specialist",
    "search.placeholder": "e.g. geyser, tap leak, electrician...",
    "search.submit": "Search",
    "search.filters": "Filters",
    "search.areasLabel": "Shopian locality (optional):",
    "search.urgent": "Needed Today (Urgent)",
    "search.rateGuide": "Rate Guide (₹)",
    "search.resetAll": "Reset All",
    "search.promptTitle": "Find a helper in Shopian & J&K",
    "search.promptBody": "Type your problem above or pick a trade and area to see verified local specialists.",
    "how.s1.title": "Describe the Problem",
    "how.s1.body": "Type in English or Hinglish (like “tap leak” or “geyser not heating”) to find the right trade fast.",
    "how.s2.title": "Compare & Trust Check",
    "how.s2.body": "Compare up to 3 local workers side by side and tap any badge to see why it is shown.",
    "how.s3.title": "Direct Worker Booking",
    "how.s3.body": "Send a request directly with zero middleman fee and download your QR Job Pass.",
    "empty.title": "More workers joining this trade",
    "empty.body": "More local workers are joining this category soon — know a trusted technician? Share an invite.",
    "empty.showAllTrades": "Show All Trades",
    "empty.allDistricts": "All Districts",
    "empty.reset": "Reset Filters",
    "empty.shareInvite": "Share Invite",
    "empty.joinWorker": "Join as a Worker",
    "contact.rateTip": "Confirm final rate and job scope directly before work begins.",
    "footer.trust": "Built for Shopian · Direct worker contact · Offline-ready PWA",
    "footer.langLabel": "Language"
  })
});

function normalizeLang(val) {
  return val === "en" ? "en" : "hinglish";
}

export function getCurrentLang() {
  try {
    return normalizeLang(localStorage.getItem(LANG_STORAGE_KEY));
  } catch (_) {
    return "hinglish";
  }
}

export function t(key, lang = getCurrentLang()) {
  const safe = normalizeLang(lang);
  return COPY_DICT[safe]?.[key] ?? COPY_DICT.hinglish[key] ?? key;
}

export function applyI18n(lang = getCurrentLang(), root = document) {
  const safe = normalizeLang(lang);
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.dataset.jkLang = safe;
  }
  if (!root || typeof root.querySelectorAll !== "function") return safe;

  root.querySelectorAll("[data-i18n]").forEach((el) => {
    const key = el.getAttribute("data-i18n");
    if (!key) return;
    el.textContent = t(key, safe);
  });

  root.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
    const key = el.getAttribute("data-i18n-placeholder");
    if (!key) return;
    el.setAttribute("placeholder", t(key, safe));
  });

  root.querySelectorAll("[data-i18n-aria]").forEach((el) => {
    const key = el.getAttribute("data-i18n-aria");
    if (!key) return;
    el.setAttribute("aria-label", t(key, safe));
  });

  root.querySelectorAll("[data-lang-choice]").forEach((btn) => {
    const active = btn.getAttribute("data-lang-choice") === safe;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });

  return safe;
}

export function setCurrentLang(nextLang) {
  const safe = normalizeLang(nextLang);
  try {
    localStorage.setItem(LANG_STORAGE_KEY, safe);
  } catch (_) {}
  applyI18n(safe, document);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("jkfixhub:lang-changed", { detail: { lang: safe } }));
  }
  return safe;
}

let initialized = false;
export function initializeI18n() {
  const current = applyI18n(getCurrentLang(), document);
  if (initialized || typeof document === "undefined") return current;
  initialized = true;

  document.addEventListener("click", (ev) => {
    const target = ev.target;
    if (!(target instanceof Element)) return;
    const btn = target.closest("[data-lang-choice]");
    if (!btn) return;
    const choice = btn.getAttribute("data-lang-choice");
    if (choice === "en" || choice === "hinglish") {
      setCurrentLang(choice);
    }
  });

  return current;
}
