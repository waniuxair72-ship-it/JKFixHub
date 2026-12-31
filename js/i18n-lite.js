// ============================================================================
// #I18N_LITE — Lightweight EN | HI Storefront Copy Switcher (v28: English-First)
// ============================================================================
// Zero dependencies, zero Firestore reads, zero page reload.
// Default: "en" (professional English). Storage key bumped to jkfixhub_lang_v2
// so legacy auto-saved "hinglish" sessions migrate cleanly to English.
// ============================================================================

export const LANG_STORAGE_KEY = "jkfixhub_lang_v2";

export const COPY_DICT = Object.freeze({
  en: Object.freeze({
    "hero.eyebrow": "SHOPIAN & J&K · LOCAL SERVICES",
    "hero.headline.a": "Good work.",
    "hero.headline.b": "Close to home.",
    "hero.subtitle": "Find trusted electricians, plumbers, and repair technicians near you. Direct requests, no hidden fees.",
    "hero.cta.find": "Find help",
    "hero.cta.join": "Join as a worker",
    "hero.meta": "Direct booking · Private contact until accepted · Offline ready",
    "pf.eyebrow": "PROBLEM FINDER",
    "pf.title": "What needs fixing today?",
    "pf.placeholder": "e.g. geyser not heating, nal leak, switch broken",
    "pf.submit": "Find help",
    "pf.try": "Try:",
    "ff.eyebrow": "FIXFLOW",
    "ff.title": "From issue to done in four clear steps",
    "ff.sub": "The same authentic request ladder is shown to both households and professionals.",
    "ff.s1.t": "Describe",
    "ff.s1.d": "Type the issue in plain English or Hinglish to find the right enabled trade locally.",
    "ff.s2.t": "Choose",
    "ff.s2.d": "Review locality, starting rate if listed, and verified-work feedback separately from general notes.",
    "ff.s3.t": "Request",
    "ff.s3.d": "Send a direct request with no booking commission. Your phone stays private until you opt in.",
    "ff.s4.t": "Complete",
    "ff.s4.d": "Coordinate in private chat, confirm when the job finishes, and leave an honest review.",
    "tr.eyebrow": "HONEST TRUST",
    "tr.title": "Clear signals, no exaggerated promises",
    "tr.sub": "What each badge, review type, and privacy setting actually means.",
    "tr.c1.t": "Verification explained",
    "tr.c1.d": "A verified badge means a profile was reviewed under JKFixHub's process. It is not a guarantee, warranty, or insurance.",
    "tr.c2.t": "Separate feedback scores",
    "tr.c2.d": "Ratings tied to completed JKFixHub requests are shown separately from general experience feedback.",
    "tr.c3.t": "Contact stays private",
    "tr.c3.d": "Public profiles never display phone numbers or emails. Direct call/WhatsApp sharing is opt-in on accepted jobs only.",
    "tr.c4.t": "Reporting & support",
    "tr.c4.d": "Flag suspicious activity inside chat, profiles, or reviews. Reach support at jkfixhub@gmail.com or review policies below.",
    "preview.eyebrow": "HOW IT WORKS",
    "preview.step1.k": "PROBLEM",
    "preview.step1.v": "Water heater not heating",
    "preview.step2.k": "MATCH",
    "preview.step3.k": "BOOKED",
    "preview.step3.v": "Direct call & Job Pass",
    "cats.heading": "Browse by trade",
    "cats.sub": "Pick a trade to view available local pros",
    "cat.all": "All Trades",
    "cat.electrician": "Electrician",
    "cat.plumbing": "Plumbing",
    "cat.carpentry": "Carpentry",
    "cat.appliance": "Appliances",
    "cat.washing": "Washing",
    "cat.fridge": "Fridge",
    "cat.heater": "Geyser",
    "cat.tv": "TV & Elec.",
    "search.title": "Find a Local Specialist",
    "search.placeholder": "Search by issue, trade, or name...",
    "search.submit": "Search",
    "search.filters": "Filters",
    "search.areasLabel": "Shopian locality (optional):",
    "search.urgent": "Available Today",
    "search.rateGuide": "Rate Guide (₹)",
    "search.resetAll": "Reset All",
    "search.promptTitle": "Find a local pro in J&K",
    "search.promptBody": "Search by issue, trade, or worker name to view available specialists.",
    "how.s1.title": "Describe the issue",
    "how.s1.body": "Type in English or Hinglish (like “water leak” or “geyser garam nahi”) to match the right trade.",
    "how.s2.title": "Compare & verify",
    "how.s2.body": "Compare up to 3 local pros side by side and tap any badge to see what it means.",
    "how.s3.title": "Book directly",
    "how.s3.body": "Send a request with zero middleman fee and save your QR Job Pass.",
    "empty.title": "No matching workers yet.",
    "empty.body": "Try another trade or invite a trusted local pro to join.",
    "empty.showAllTrades": "Show All Trades",
    "empty.allDistricts": "All Districts",
    "empty.reset": "Reset Filters",
    "empty.shareInvite": "Share Invite",
    "empty.joinWorker": "Join as a Worker",
    "contact.rateTip": "Confirm the final rate and scope before work begins.",
    "footer.trust": "Built for J&K · Direct contact · Offline-ready PWA",
    "footer.langLabel": "Language"
  }),
  hinglish: Object.freeze({
    "hero.eyebrow": "SHOPIAN & J&K · LOCAL SERVICES",
    "hero.headline.a": "Sahi kaam.",
    "hero.headline.b": "Aapke paas.",
    "hero.subtitle": "Bijli, plumbing aur repair technicians seedha dhundo. Zero hidden fees.",
    "hero.cta.find": "Find help",
    "hero.cta.join": "Join as a worker",
    "hero.meta": "Direct booking · Number private rehta hai · Offline ready",
    "pf.eyebrow": "PROBLEM FINDER",
    "pf.title": "Aaj kya theek karwana hai?",
    "pf.placeholder": "jaise geyser garam nahi, nal leak, switch kharab",
    "pf.submit": "Find help",
    "pf.try": "Try:",
    "ff.eyebrow": "FIXFLOW",
    "ff.title": "Chaar seedhe steps mein kaam poora",
    "ff.sub": "Customer aur worker dono ko wahi asli request status dikhta hai.",
    "ff.s1.t": "Describe",
    "ff.s1.d": "Apna issue English ya Hinglish mein likho — sahi active trade mil jayega.",
    "ff.s2.t": "Choose",
    "ff.s2.d": "Area, starting rate (agar diya ho), aur verified-work feedback alag-alag dekho.",
    "ff.s3.t": "Request",
    "ff.s3.d": "Seedhi request bhejo. Number tab tak private rehta hai jab tak aap share na karo.",
    "ff.s4.t": "Complete",
    "ff.s4.d": "Private chat mein baat karo, kaam poora hone par confirm aur review karo.",
    "tr.eyebrow": "HONEST TRUST",
    "tr.title": "Seedhi baat, bina false claim",
    "tr.sub": "Har badge, review type aur privacy option ka asli matlab.",
    "tr.c1.t": "Verification ka matlab",
    "tr.c1.d": "Verified badge ka matlab hai profile review hua hai — ye guarantee ya insurance nahi hai.",
    "tr.c2.t": "Alag feedback scores",
    "tr.c2.d": "Completed JKFixHub jobs ke reviews general feedback se alag dikhaye jaate hain.",
    "tr.c3.t": "Contact private rehta hai",
    "tr.c3.d": "Public cards par phone ya email kabhi nahi dikhta. Sharing sirf accepted job par opt-in hai.",
    "tr.c4.t": "Report & support",
    "tr.c4.d": "Suspicious activity chat, profile ya review se report karo. Help: jkfixhub@gmail.com.",
    "preview.eyebrow": "HOW IT WORKS",
    "preview.step1.k": "PROBLEM",
    "preview.step1.v": "Geyser garam nahi",
    "preview.step2.k": "MATCH",
    "preview.step3.k": "BOOKED",
    "preview.step3.v": "Direct call & Job Pass",
    "cats.heading": "Kya kaam karwana hai?",
    "cats.sub": "Trade chuno aur seedha local workers dekho",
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
    "search.placeholder": "Issue, trade, ya naam likho...",
    "search.submit": "Search",
    "search.filters": "Filters",
    "search.areasLabel": "Shopian ilaka (optional):",
    "search.urgent": "Aaj Available",
    "search.rateGuide": "Rate Guide (₹)",
    "search.resetAll": "Reset All",
    "search.promptTitle": "J&K mein helper dhundo",
    "search.promptBody": "Upar kaam, trade ya naam likho — available specialists yahan dikhenge.",
    "how.s1.title": "Problem likho",
    "how.s1.body": "English ya Hinglish mein likho (jaise “nal leak” ya “geyser garam nahi”) — sahi trade milega.",
    "how.s2.title": "Compare & verify",
    "how.s2.body": "Ek saath 3 local workers compare karo aur badge par tap karke uska matlab dekho.",
    "how.s3.title": "Seedha book karo",
    "how.s3.body": "Bina middleman fee request bhejo aur apna QR Job Pass save karo.",
    "empty.title": "Abhi matching workers nahi mile.",
    "empty.body": "Doosra trade try karo ya kisi trusted local mistri ko invite karo.",
    "empty.showAllTrades": "Show All Trades",
    "empty.allDistricts": "All Districts",
    "empty.reset": "Reset Filters",
    "empty.shareInvite": "Share Invite",
    "empty.joinWorker": "Join as a Worker",
    "contact.rateTip": "Kaam shuru hone se pehle final rate aur scope confirm kar lein.",
    "footer.trust": "J&K ke liye bana · Direct contact · Offline-ready PWA",
    "footer.langLabel": "Language"
  })
});

function normalizeLang(val) {
  return val === "hinglish" || val === "hi" ? "hinglish" : "en";
}

export function getCurrentLang() {
  try {
    return normalizeLang(localStorage.getItem(LANG_STORAGE_KEY));
  } catch (_) {
    return "en";
  }
}

export function t(key, lang = getCurrentLang()) {
  const safe = normalizeLang(lang);
  return COPY_DICT[safe]?.[key] ?? COPY_DICT.en[key] ?? key;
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
    const choice = normalizeLang(btn.getAttribute("data-lang-choice"));
    const active = choice === safe;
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
    if (choice === "en" || choice === "hinglish" || choice === "hi") {
      setCurrentLang(choice);
    }
  });

  return current;
}
