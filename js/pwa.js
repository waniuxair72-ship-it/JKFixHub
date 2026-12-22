// ============================================================================
// #PWA_CONTROLLER
// ============================================================================
// Handles Service Worker registration and non-intrusive PWA install prompt
// integration for GitHub Pages subpath (/JKFixHub/) and root origins.
// ============================================================================

let deferredInstallPrompt = null;
let isPwaInitialized = false;
let toastNotifyFn = null;

function isStandaloneMode() {
  if (typeof window === "undefined") return false;
  try {
    if (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) {
      return true;
    }
    if (window.navigator && window.navigator.standalone === true) {
      return true;
    }
  } catch (_) {}
  return false;
}

function getInstallButtons() {
  if (typeof document === "undefined") return [];
  return [
    document.getElementById("pwaInstallBtn"),
    document.getElementById("pwaDrawerInstallBtn")
  ].filter(Boolean);
}

function syncInstallButtonsVisibility() {
  const shouldShow = Boolean(deferredInstallPrompt) && !isStandaloneMode();
  for (const btn of getInstallButtons()) {
    btn.hidden = !shouldShow;
  }
}

async function handleInstallClick() {
  if (!deferredInstallPrompt) return;
  const promptEvent = deferredInstallPrompt;
  deferredInstallPrompt = null;
  syncInstallButtonsVisibility();

  try {
    await promptEvent.prompt();
    const choice = await promptEvent.userChoice;
    if (choice && choice.outcome === "accepted" && typeof toastNotifyFn === "function") {
      toastNotifyFn("Installing JKFixHub app...");
    }
  } catch (_) {
    // User dismissed or browser blocked prompt; remain hidden cleanly
  }
}

function registerServiceWorker() {
  if (typeof window === "undefined" || typeof navigator === "undefined") return;
  if (!("serviceWorker" in navigator)) return;

  const doRegister = () => {
    navigator.serviceWorker
      .register("./sw.js", { scope: "./" })
      .catch((err) => {
        console.warn("[JKFixHub PWA] Service worker registration skipped:", err?.message || err);
      });
  };

  if (document.readyState === "complete") {
    doRegister();
  } else {
    window.addEventListener("load", doRegister, { once: true });
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredInstallPrompt = event;
    window.__jkHasInstallPrompt = true;
    syncInstallButtonsVisibility();
  });

  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    syncInstallButtonsVisibility();
    if (typeof toastNotifyFn === "function") {
      toastNotifyFn("JKFixHub installed on your device.");
    }
  });
}

/**
 * Initializes PWA Service Worker registration and Install App controls.
 * @param {object} [options]
 * @param {Function} [options.showToast]
 */
export function initializePwa({ showToast } = {}) {
  if (typeof showToast === "function") {
    toastNotifyFn = showToast;
  }
  if (isPwaInitialized) {
    syncInstallButtonsVisibility();
    return;
  }
  isPwaInitialized = true;

  for (const btn of getInstallButtons()) {
    btn.addEventListener("click", () => {
      // Close mobile drawer if clicked from inside it
      const nav = document.getElementById("nav");
      const menuButton = document.getElementById("menuButton");
      const header = document.querySelector(".site-header");
      if (nav && nav.classList.contains("open") && btn.id === "pwaDrawerInstallBtn") {
        nav.classList.remove("open");
        if (header) header.classList.remove("nav-drawer-open");
        if (menuButton) menuButton.setAttribute("aria-expanded", "false");
      }
      handleInstallClick();
    });
  }

  syncInstallButtonsVisibility();
  registerServiceWorker();
}

export function getPwaInstallState() {
  return {
    standalone: isStandaloneMode(),
    promptAvailable: Boolean(deferredInstallPrompt),
    serviceWorkerSupported: typeof navigator !== "undefined" && "serviceWorker" in navigator
  };
}
