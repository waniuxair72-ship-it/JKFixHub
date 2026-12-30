// ============================================================================
// #CRASH_GUARD — Lightweight Global Runtime Error Safety Net
// ============================================================================
// Catches unexpected uncaught errors and unhandled promise rejections, ignores
// benign browser/extension noise, prevents alert loops (max 1 calm card per
// burst), preserves console.error logging, and uses zero inline styles/handlers.
// ============================================================================

const CARD_ID = "v31CrashGuardCard";
const BURST_COOLDOWN_MS = 5000;

let guardInitialized = false;
let lastShownAt = 0;

function isBenignNoise({ message = "", filename = "", reason = null } = {}) {
  const msg = String(message || reason?.message || reason || "").trim();
  const name = String(reason?.name || "");

  if (!msg && !filename) return true;
  if (/ResizeObserver loop/i.test(msg)) return true;
  if (name === "AbortError" || /\bAbortError\b|the user aborted a request|fetch is aborted/i.test(msg)) {
    return true;
  }

  // Ignore browser extension / external script errors outside our origin
  if (filename) {
    if (/^(?:chrome|moz|safari|ms-browser)-extension:\/\//i.test(filename)) return true;
    try {
      const parsed = new URL(filename, window.location.href);
      if (window.location.origin && parsed.origin !== window.location.origin) {
        return true;
      }
    } catch (_) {
      return true;
    }
  } else if (msg === "Script error." || msg === "Script error") {
    return true;
  }

  return false;
}

function dismissCrashCard() {
  try {
    document.getElementById(CARD_ID)?.remove();
  } catch (_) {}
}

function showCrashCard() {
  try {
    if (typeof document === "undefined" || !document.body) return;
    if (document.getElementById(CARD_ID)) return;

    const now = Date.now();
    if (now - lastShownAt < BURST_COOLDOWN_MS) return;
    lastShownAt = now;

    const card = document.createElement("div");
    card.id = CARD_ID;
    card.className = "v31-crash-guard";
    card.setAttribute("role", "alert");
    card.setAttribute("aria-live", "assertive");

    const textWrap = document.createElement("div");
    textWrap.className = "v31-crash-guard-copy";

    const title = document.createElement("strong");
    title.className = "v31-crash-guard-title";
    title.textContent = "Something interrupted this action.";

    const sub = document.createElement("span");
    sub.className = "v31-crash-guard-sub";
    sub.textContent = "You can dismiss this notice or reload to continue safely.";

    textWrap.append(title, sub);

    const actions = document.createElement("div");
    actions.className = "v31-crash-guard-actions";

    const reloadBtn = document.createElement("button");
    reloadBtn.type = "button";
    reloadBtn.className = "button primary v31-crash-guard-btn";
    reloadBtn.textContent = "Reload Page";
    reloadBtn.addEventListener("click", () => {
      try {
        window.location.reload();
      } catch (_) {}
    });

    const dismissBtn = document.createElement("button");
    dismissBtn.type = "button";
    dismissBtn.className = "button subtle v31-crash-guard-btn";
    dismissBtn.textContent = "Dismiss";
    dismissBtn.addEventListener("click", dismissCrashCard);

    actions.append(reloadBtn, dismissBtn);
    card.append(textWrap, actions);
    document.body.appendChild(card);
  } catch (_) {}
}

export function initCrashGuard() {
  if (guardInitialized || typeof window === "undefined") return;
  guardInitialized = true;

  window.addEventListener("error", (event) => {
    try {
      const msg = event?.message || event?.error?.message || "";
      const filename = event?.filename || "";
      if (isBenignNoise({ message: msg, filename, reason: event?.error })) return;
      showCrashCard();
    } catch (_) {}
  });

  window.addEventListener("unhandledrejection", (event) => {
    try {
      const reason = event?.reason;
      const msg = typeof reason === "string" ? reason : reason?.message || "";
      if (isBenignNoise({ message: msg, reason })) return;
      console.error("[JKFixHub CrashGuard] Unhandled rejection:", reason);
      showCrashCard();
    } catch (_) {}
  });
}
