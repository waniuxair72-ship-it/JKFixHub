// #APP_LOGIC
// Normal JKFixHub UI and application interactions live here.
// Three.js/WebGL rendering remains in scene.js.
import { initializeModalHandlers, openWorkerProfile } from "./modals.js";
import { initializeNavigation } from "./navigation.js";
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
import { initScrollReveals, triggerCelebration, bindBrandTapEasterEgg } from "./fx-celebrations.js";
import { buildFairRateEstimatorNode } from "./fair-rate.js";
import {
  loadPlatformConfig,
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
  initializeTheme();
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

  resolveInitialWorkerDeepLink(searchHandle).catch(() => {
    showToast("Worker profile not found or unavailable.");
    clearWorkerDeepLinkParam();
  });

  subscribePlatformConfig((cfg) => {
    renderPublicNoticeBanner(cfg);
    renderPlatformMaintenanceBanner(cfg);
    syncPlatformDropdowns(cfg);
    syncSiteContentFromConfig(cfg);
  });
  loadPlatformConfig().then((cfg) => {
    applyDefaultThemeFromConfig(cfg);
    renderPublicNoticeBanner(cfg);
    renderPlatformMaintenanceBanner(cfg);
    syncPlatformDropdowns(cfg);
    syncSiteContentFromConfig(cfg);
  }).catch(() => {});

  fetchPublicAnnouncements().then((items) => {
    renderPublicAnnouncementsBanner(items);
  }).catch(() => {});

  const heroSignInBtn = document.getElementById("heroSignInBtn");
  if (heroSignInBtn) {
    heroSignInBtn.addEventListener("click", () => {
      document.getElementById("authContinue")?.click();
    });
  }
}

initializeApp();
