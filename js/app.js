// #APP_LOGIC
// Normal JKFixHub UI and application interactions live here.
// Three.js/WebGL rendering remains in scene.js.
import { initializeModalHandlers, openWorkerProfile } from "./modals.js";
import { initializeNavigation, setView } from "./navigation.js";
import { initializeSearch } from "./search.js";
import { initializeRequestFlow } from "./request.js";
import { initializeStore, getWorkerById } from "./store.js";
import { getPublicWorkerById } from "./firestore-service.js";
import { clearWorkerDeepLinkParam, parseWorkerDeepLinkParam } from "./worker-share.js";
import { initializeAuth } from "./auth.js";
import { setTextContent } from "./security.js";
import { initializeWorkerDashboard } from "./worker-dashboard.js";
import { initializeCustomerRequests } from "./customer-requests.js";
import { initializeChat } from "./chat.js";
import { initializeReviews } from "./reviews.js";
import { initializeReports } from "./reports.js";
import { initializeBrandReveal } from "./brand-reveal.js";
import { initializeTheme } from "./theme.js";
import { initializeSmartHome } from "./smart-home.js";
import { initializePwa } from "./pwa.js";
import { initCrashGuard } from "./crash-guard.js";
import { initScrollReveals, triggerCelebration, bindBrandTapEasterEgg } from "./fx-celebrations.js";
import { buildFairRateEstimatorNode, getFairRateEstimate } from "./fair-rate.js";
import { matchProblemToTrade } from "./smart-match.js";
import { closeTrustPopover } from "./compare-trust.js";
import { hydrateIcons } from "./icons.js";
import { initializeI18n, getCurrentLang, applyI18n } from "./i18n-lite.js";
import {
  loadPlatformConfig,
  getCachedPlatformConfig,
  isServiceCurrentlyEnabled,
  renderPlatformMaintenanceBanner,
  renderPublicNoticeBanner,
  fetchPublicAnnouncements,
  renderPublicAnnouncementsBanner,
  applyDefaultThemeFromConfig,
  syncPlatformDropdowns,
  syncSiteContentFromConfig,
  subscribePlatformConfig
} from "./platform-config.js";

// ==========================================
// #UTILITY
// ==========================================
function showToast(message) {
  const toast = document.createElement("div");
  toast.className = "toast";
  setTextContent(toast, message);
  document.body.appendChild(toast);
  requestAnimationFrame(() => toast.classList.add("show"));
  setTimeout(() => {
    toast.classList.remove("show");
    setTimeout(() => toast.remove(), 220);
  }, 2200);
}

// ==========================================
// #REVEAL + POINTER
// ==========================================
function initializeRevealObserver() {
  const observer = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (entry.isIntersecting) entry.target.classList.add("visible");
    });
  }, { threshold: 0.12 });

  document.querySelectorAll(".reveal").forEach((element) => observer.observe(element));
}

function initializePointerMotion() {
  const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
  if (!finePointer) return;

  document.addEventListener("pointermove", (event) => {
    const button = event.target.closest(".button, .nav-button");
    if (!button) return;
    const bounds = button.getBoundingClientRect();
    button.style.setProperty("--mag-x", `${(event.clientX - bounds.left - bounds.width / 2) * 0.055}px`);
    button.style.setProperty("--mag-y", `${(event.clientY - bounds.top - bounds.height / 2) * 0.055}px`);
  }, { passive: true });

  document.addEventListener("pointerout", (event) => {
    const button = event.target.closest(".button, .nav-button");
    if (!button || button.contains(event.relatedTarget)) return;
    button.style.removeProperty("--mag-x");
    button.style.removeProperty("--mag-y");
  });
}

async function resolveInitialWorkerDeepLink(searchHandle) {
  const param = parseWorkerDeepLinkParam();
  if (!param.present) return;

  if (!param.valid || !param.uid) {
    showToast("Worker profile not found or unavailable.");
    clearWorkerDeepLinkParam();
    return;
  }

  try {
    if (searchHandle?.discoveryPromise) {
      await searchHandle.discoveryPromise;
    }
  } catch (_) {}

  const memWorker = getWorkerById(param.uid);
  if (memWorker) {
    openWorkerProfile(memWorker);
    return;
  }

  const lookup = await getPublicWorkerById(param.uid);
  if (lookup.status === "found" && lookup.worker) {
    openWorkerProfile(lookup.worker);
    return;
  }

  if (lookup.status === "pending_verification") {
    showToast("This worker profile is currently under verification.");
  } else {
    showToast("Worker profile not found or unavailable.");
  }
  clearWorkerDeepLinkParam();
}

function initializeApp() {
  initCrashGuard();
  initializeTheme();
  hydrateIcons(document);
  initializeI18n();
  const previewRateEl = document.getElementById("p7PreviewRate");
  if (previewRateEl) {
    const est = getFairRateEstimate("Geyser / Heater", "repair");
    const compactLabel = est.label.replace(/\s*–\s*/g, "–");
    setTextContent(previewRateEl, `${est.trade} · ${compactLabel}`);
  }
  initializeStore();
  initializeNavigation();
  const searchHandle = initializeSearch({ showToast });
  initializeModalHandlers(showToast);
  initializeRequestFlow();
  initializeWorkerDashboard({ showToast });
  initializeAuth();
  initializeCustomerRequests();
  initializeChat({ showToast });
  initializeReviews();
  initializeReports({ showToast });
  initializeRevealObserver();
  initScrollReveals();
  initializePointerMotion();
  initializeBrandReveal();
  initializeSmartHome({ showToast });
  initializePwa({ showToast });

  // Playful 7-tap brand easter egg (Shopian pride!)
  bindBrandTapEasterEgg("#jkBadge", () => {
    triggerCelebration({
      variant: "easter",
      title: "Shopian Ka Apna Fix-It Crew!",
      subtitle: "Built with pride for Jammu & Kashmir.",
      durationMs: 2200
    });
    showToast("Shopian ka apna fix-it crew!");
  });

  // Shopian Fair-Rate Estimator Modal (0 extra Firestore reads)
  const fairRateBtn = document.getElementById("openFairRateGuideBtn");
  const fairRateModal = document.getElementById("fairRateModal");
  const fairRateBody = document.getElementById("fairRateModalBody");
  if (fairRateBtn && fairRateModal && fairRateBody) {
    const closeFairRate = () => {
      fairRateModal.classList.remove("open");
      fairRateModal.setAttribute("aria-hidden", "true");
      document.body.classList.remove("modal-open");
    };
    fairRateBody.replaceChildren(
      buildFairRateEstimatorNode({
        onFindWorkers: (filterVal, tradeName) => {
          closeFairRate();
          const svcSel = document.getElementById("serviceFilter");
          if (svcSel) {
            const matchOpt = Array.from(svcSel.options).find(
              (o) => o.value.toLowerCase() === String(filterVal || "").toLowerCase()
            );
            svcSel.value = matchOpt ? matchOpt.value : filterVal;
            svcSel.dispatchEvent(new Event("change", { bubbles: true }));
          }
          document.getElementById("find-worker")?.scrollIntoView({ behavior: "smooth" });
          showToast(`Showing ${tradeName} workers`);
        }
      })
    );
    fairRateBtn.addEventListener("click", () => {
      fairRateModal.classList.add("open");
      fairRateModal.setAttribute("aria-hidden", "false");
      document.body.classList.add("modal-open");
    });
    fairRateModal.addEventListener("click", (ev) => {
      if (ev.target === fairRateModal || (ev.target instanceof Element && ev.target.closest('[data-close="fairRateModal"]'))) {
        closeFairRate();
      }
    });
  }

  // Close Compare & iOS Install modals cleanly
  ["compareModal", "iosInstallHintModal"].forEach((id) => {
    const m = document.getElementById(id);
    if (!m) return;
    m.addEventListener("click", (ev) => {
      if (ev.target === m || (ev.target instanceof Element && ev.target.closest(`[data-close="${id}"]`))) {
        m.classList.remove("open");
        m.setAttribute("aria-hidden", "true");
        document.body.classList.remove("modal-open");
      }
    });
  });

  // Keyboard Power-User UX: "/" focuses search, "Esc" closes overlays/popovers
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "/" && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      const tag = document.activeElement?.tagName?.toLowerCase() || "";
      if (tag === "input" || tag === "textarea" || tag === "select" || document.activeElement?.isContentEditable) return;
      const kw = document.getElementById("keyword");
      if (kw) {
        ev.preventDefault();
        const sv = document.getElementById("searchView");
        if (sv && sv.hidden) setView("search");
        document.getElementById("find-worker")?.scrollIntoView({ behavior: "smooth" });
        kw.focus();
      }
    } else if (ev.key === "Escape") {
      closeTrustPopover();
      const fd = document.getElementById("searchFiltersDrawer");
      const ft = document.getElementById("searchFiltersToggle");
      if (fd && !fd.hidden) {
        fd.hidden = true;
        ft?.setAttribute("aria-expanded", "false");
      }
      ["fairRateModal", "compareModal", "iosInstallHintModal"].forEach((id) => {
        const m = document.getElementById(id);
        if (m && m.classList.contains("open")) {
          m.classList.remove("open");
          m.setAttribute("aria-hidden", "true");
          document.body.classList.remove("modal-open");
        }
      });
    }
  });

  // Click outside closes Trust Popover
  document.addEventListener("click", (ev) => {
    if (!(ev.target instanceof Element)) return;
    if (ev.target.closest("#p6TrustPopover") || ev.target.closest(".p6-trust-trigger")) return;
    closeTrustPopover();
  });

  // Offline / Online & Slow-Connection Pill (zero extra reads/polling)
  const connBanner = document.getElementById("connectionStatusBanner");
  const connMsg = document.getElementById("connectionStatusMessage");
  let onlineHideTimer = null;
  const syncNetworkPill = (mode) => {
    if (!connBanner || !connMsg) return;
    window.clearTimeout(onlineHideTimer);
    if (mode === "offline") {
      connBanner.classList.remove("is-online-toast");
      setTextContent(connMsg, "Offline mode · showing saved view");
      connBanner.hidden = false;
    } else if (mode === "online") {
      connBanner.classList.add("is-online-toast");
      setTextContent(connMsg, "Back online");
      connBanner.hidden = false;
      onlineHideTimer = window.setTimeout(() => {
        connBanner.hidden = true;
        connBanner.classList.remove("is-online-toast");
      }, 2500);
    } else if (mode === "slow") {
      connBanner.classList.remove("is-online-toast");
      setTextContent(connMsg, "Slow network detected · pages may load slower");
      connBanner.hidden = false;
      onlineHideTimer = window.setTimeout(() => { connBanner.hidden = true; }, 3500);
    }
  };
  if (typeof navigator !== "undefined" && navigator.onLine === false) syncNetworkPill("offline");
  window.addEventListener("offline", () => syncNetworkPill("offline"));
  window.addEventListener("online", () => syncNetworkPill("online"));
  const effType = navigator?.connection?.effectiveType;
  if (effType === "2g" || effType === "slow-2g") syncNetworkPill("slow");

  // iOS Safari Add-to-Home-Screen hint when beforeinstallprompt is unavailable
  const isIosSafari = /iphone|ipad|ipod/i.test(navigator.userAgent || "") && !window.matchMedia?.("(display-mode: standalone)").matches;
  const iosModal = document.getElementById("iosInstallHintModal");
  if (isIosSafari && iosModal) {
    const pwaBtn = document.getElementById("pwaInstallBtn");
    if (pwaBtn) {
      pwaBtn.hidden = false;
      pwaBtn.addEventListener("click", () => {
        if (!window.__jkHasInstallPrompt) {
          iosModal.classList.add("open");
          iosModal.setAttribute("aria-hidden", "false");
          document.body.classList.add("modal-open");
        }
      });
    }
  }

  resolveInitialWorkerDeepLink(searchHandle).catch(() => {
    showToast("Worker profile not found or unavailable.");
    clearWorkerDeepLinkParam();
  });

  const restoreHeroI18n = (lang) => {
    const hEl = document.querySelector(".hero-headline");
    if (hEl && !hEl.querySelector("[data-i18n='hero.headline.a']")) {
      const a = document.createElement("span");
      a.className = "p7-headline-lead";
      a.setAttribute("data-i18n", "hero.headline.a");
      const b = document.createElement("span");
      b.className = "p7-headline-accent";
      b.setAttribute("data-i18n", "hero.headline.b");
      hEl.replaceChildren(a, document.createTextNode(" "), b);
    }
    applyI18n(lang, document);
  };
  const applyConfigWithIcons = (cfg) => {
    renderPublicNoticeBanner(cfg);
    renderPlatformMaintenanceBanner(cfg);
    syncPlatformDropdowns(cfg);
    syncSiteContentFromConfig(cfg);
    const covBadge = document.querySelector(".hero-location-coverage .coverage-badge");
    if (covBadge && covBadge.textContent) {
      covBadge.textContent = covBadge.textContent.replace(/^📍\s*/, "").trim();
    }
    const isDefaultHeadline =
      !cfg?.heroHeadline ||
      cfg.heroHeadline === "The right help. Right around you." ||
      cfg.heroHeadline === "Trusted local pros. Booked directly." ||
      cfg.heroHeadline === "Good work. Close to home.";
    const isDefaultSubtitle =
      !cfg?.heroSubtitle ||
      cfg.heroSubtitle === "Find trusted local repair services." ||
      cfg.heroSubtitle === "Direct access to verified electricians, plumbers, and technicians across J&K. Zero commission." ||
      cfg.heroSubtitle === "Find trusted electricians, plumbers, and repair technicians near you. Direct requests, no hidden fees.";
    if (isDefaultHeadline && isDefaultSubtitle) {
      restoreHeroI18n(getCurrentLang());
    } else if (getCurrentLang() === "hinglish") {
      applyI18n("hinglish", document);
    }
    hydrateIcons(document);
  };
  subscribePlatformConfig(applyConfigWithIcons);
  loadPlatformConfig().then((cfg) => {
    applyDefaultThemeFromConfig(cfg);
    applyConfigWithIcons(cfg);
    renderHomeProblemSuggestion();
  }).catch(() => {
    applyConfigWithIcons(getCachedPlatformConfig());
    renderHomeProblemSuggestion();
  });

  fetchPublicAnnouncements().then((items) => {
    renderPublicAnnouncementsBanner(items);
  }).catch(() => {});

  // Guest Problem Finder (reuses local smart-match + existing Search view, zero extra reads)
  const spProblemForm = document.getElementById("spHomeProblemForm");
  const spProblemInput = document.getElementById("spHomeProblemInput");
  const spProblemSuggestion = document.getElementById("spHomeProblemSuggestion");
  const runHomeProblemSearch = (query, matchedTradeFilter = "") => {
    const kw = document.getElementById("keyword");
    const svc = document.getElementById("serviceFilter");
    const q = String(query || "").trim();
    const cfg = getCachedPlatformConfig();
    if (svc && matchedTradeFilter && isServiceCurrentlyEnabled(matchedTradeFilter, cfg)) {
      const opt = Array.from(svc.options).find(
        (o) => o.value.toLowerCase() === matchedTradeFilter.toLowerCase()
      );
      svc.value = opt ? opt.value : "";
      svc.dispatchEvent(new Event("change", { bubbles: true }));
      if (kw) {
        kw.value = "";
        kw.dispatchEvent(new Event("input", { bubbles: true }));
      }
    } else if (kw) {
      kw.value = q;
      kw.dispatchEvent(new Event("input", { bubbles: true }));
    }
    setView("search");
    if (window.location.hash !== "#find-worker") {
      if (typeof history.replaceState === "function") history.replaceState(null, "", "#find-worker");
      else window.location.hash = "#find-worker";
    }
    document.getElementById("searchForm")?.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
  };
  const isTradeEnabledInHome = (filterVal) => {
    const cfg = getCachedPlatformConfig();
    if (!isServiceCurrentlyEnabled(filterVal, cfg)) return false;
    const svc = document.getElementById("serviceFilter");
    if (svc && svc.options.length > 1) {
      return Array.from(svc.options).some(
        (o) => o.value && !o.disabled && !o.hidden && o.value.toLowerCase() === String(filterVal || "").toLowerCase()
      );
    }
    return true;
  };
  const renderHomeProblemSuggestion = () => {
    if (!spProblemInput || !spProblemSuggestion) return;
    const raw = spProblemInput.value.trim();
    if (raw.length < 3) {
      spProblemSuggestion.hidden = true;
      spProblemSuggestion.replaceChildren();
      return;
    }
    const catsSection = document.getElementById("p7HomeCatsSection");
    if (catsSection && catsSection.dataset.spConfigState === "loading") {
      spProblemSuggestion.textContent = "Checking available trades…";
      spProblemSuggestion.hidden = false;
      return;
    }
    const match = matchProblemToTrade(raw);
    if (!match || !isTradeEnabledInHome(match.filterVal)) {
      spProblemSuggestion.hidden = true;
      spProblemSuggestion.replaceChildren();
      return;
    }
    const text = document.createElement("span");
    const label = document.createElement("strong");
    setTextContent(label, match.trade);
    text.append(document.createTextNode("Suggested trade: "), label);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "button primary sp-problem-suggestion-btn";
    btn.id = "spApplyProblemMatchBtn";
    setTextContent(btn, "See matching pros");
    btn.addEventListener("click", () => runHomeProblemSearch(raw, match.filterVal));
    spProblemSuggestion.replaceChildren(text, btn);
    spProblemSuggestion.hidden = false;
  };
  if (spProblemInput) {
    spProblemInput.addEventListener("input", renderHomeProblemSuggestion);
  }
  if (spProblemForm) {
    spProblemForm.addEventListener("submit", (ev) => {
      ev.preventDefault();
      const raw = spProblemInput?.value?.trim() || "";
      const match = raw.length >= 3 ? matchProblemToTrade(raw) : null;
      const cfg = getCachedPlatformConfig();
      const usableTrade = match && isTradeEnabledInHome(match.filterVal) ? match.filterVal : "";
      runHomeProblemSearch(raw, usableTrade);
    });
  }
  document.querySelectorAll("[data-sp-example]").forEach((chip) => {
    chip.addEventListener("click", () => {
      if (!spProblemInput) return;
      spProblemInput.value = chip.getAttribute("data-sp-example") || "";
      renderHomeProblemSuggestion();
      spProblemInput.focus();
    });
  });

  const heroSignInBtn = document.getElementById("heroSignInBtn");
  if (heroSignInBtn) {
    heroSignInBtn.addEventListener("click", () => {
      document.getElementById("authContinue")?.click();
    });
  }
}

initializeApp();
