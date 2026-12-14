// ==========================================================================
// JK FIXHUB - OPENING SPLASH & SEGMENTED-RING HERO SEQUENCER
// Handles first-session app opening reveal, reduced-motion overrides, and hero lifecycle.
// ==========================================================================

const INTRO_SESSION_KEY = "jkfixhub_intro_shown";

function markIntroSessionShown() {
  try {
    sessionStorage.setItem(INTRO_SESSION_KEY, "1");
  } catch (_) {}
}

/**
 * Orchestrates the lightweight ~1.05s Insta/FB-style opening reveal overlay once per tab session.
 * Never blocks Auth, Firestore, or Smart Home initialization underneath.
 */
export function initializeLaunchSplash() {
  if (typeof document === "undefined") return;
  const splash = document.getElementById("appLaunchSplash");
  const root = document.documentElement;
  const prefersReducedMotion =
    typeof window !== "undefined" &&
    window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  let alreadyShown = false;
  try {
    alreadyShown = sessionStorage.getItem(INTRO_SESSION_KEY) === "1";
  } catch (_) {}

  if (!splash || prefersReducedMotion || alreadyShown || root.getAttribute("data-jk-intro") === "skip") {
    root.setAttribute("data-jk-intro", "skip");
    if (splash) splash.hidden = true;
    if (prefersReducedMotion) markIntroSessionShown();
    return;
  }

  root.setAttribute("data-jk-intro", "play");
  splash.hidden = false;
  markIntroSessionShown();

  const finishSplash = () => {
    if (root.getAttribute("data-jk-intro") === "done") return;
    root.setAttribute("data-jk-intro", "done");
    splash.classList.remove("is-exiting");
    splash.hidden = true;
  };

  // Start smooth zoom/fade exit around ~760ms from page start so total launch reveal finishes in ~1.06s
  const elapsedMs = typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : 0;
  const holdDelayMs = Math.max(180, Math.round(760 - elapsedMs));

  window.setTimeout(() => {
    if (root.getAttribute("data-jk-intro") !== "play") return;
    splash.classList.add("is-exiting");
    splash.addEventListener("animationend", finishSplash, { once: true });
    window.setTimeout(finishSplash, 340);
  }, holdDelayMs);
}

export function initializeBrandReveal() {
  initializeLaunchSplash();

  const stage = document.querySelector(".hero-ring-stage");
  if (!stage) return;

  const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Immediate static settle if reduced motion is preferred
  if (prefersReducedMotion) {
    stage.classList.add("is-settled");
  } else {
    // Stage D: Settle after coordinated mechanical opening sequence (~2.4s)
    const settleTimeout = setTimeout(() => {
      stage.classList.add("is-settled");
    }, 2400);

    // If arc animation fires an animationend event, settle smoothly
    const primaryArc = stage.querySelector(".arc-top-left");
    if (primaryArc) {
      primaryArc.addEventListener("animationend", () => {
        clearTimeout(settleTimeout);
        stage.classList.add("is-settled");
      }, { once: true });
    }
  }

  // Interactive routing for the Coverage Across Kashmir service cards
  const serviceCards = document.querySelectorAll(".service-card-item");
  serviceCards.forEach((card) => {
    card.addEventListener("click", (event) => {
      const serviceTarget = card.getAttribute("data-service-select");
      if (serviceTarget) {
        const serviceSelect = document.getElementById("serviceFilter");
        if (serviceSelect) {
          // If the select contains an option matching or starting with this service
          for (let i = 0; i < serviceSelect.options.length; i++) {
            const opt = serviceSelect.options[i];
            if (opt.value && (opt.value.includes(serviceTarget) || serviceTarget.includes(opt.value))) {
              serviceSelect.selectedIndex = i;
              serviceSelect.dispatchEvent(new Event("change", { bubbles: true }));
              break;
            }
          }
        }
      }
    });
  });
}
