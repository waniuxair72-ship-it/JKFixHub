// ============================================================================
// #FX_CELEBRATIONS — CSP-Safe Scroll Reveals, Confetti Bursts & Easter Egg
// ============================================================================
// Zero inline styles (uses .fx-p-1..fx-p-24 utility classes in fx-animations.css).
// Honors prefers-reduced-motion across CSS and JS cleanly.
// ============================================================================

let sharedRevealObserver = null;

export function prefersReducedMotion() {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function initScrollReveals(root = document) {
  if (typeof document === "undefined" || !root) return;
  const targets = root.querySelectorAll(".fx-reveal:not(.fx-reveal-in)");
  if (targets.length === 0) return;

  if (prefersReducedMotion() || typeof IntersectionObserver === "undefined") {
    targets.forEach((el) => el.classList.add("fx-reveal-in"));
    return;
  }

  if (!sharedRevealObserver) {
    sharedRevealObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("fx-reveal-in");
            sharedRevealObserver?.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.08, rootMargin: "0px 0px -24px 0px" }
    );
  }

  targets.forEach((el) => sharedRevealObserver.observe(el));
}

function buildCheckRingSvg() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 56 56");
  svg.setAttribute("class", "fx-check-ring");
  svg.setAttribute("aria-hidden", "true");

  const circle = document.createElementNS(ns, "circle");
  circle.setAttribute("class", "fx-check-circle");
  circle.setAttribute("cx", "28");
  circle.setAttribute("cy", "28");
  circle.setAttribute("r", "24");
  circle.setAttribute("fill", "none");
  circle.setAttribute("stroke-width", "3.5");

  const path = document.createElementNS(ns, "path");
  path.setAttribute("class", "fx-check-path");
  path.setAttribute("d", "M17 29l7 7 15-16");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke-width", "4");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");

  svg.append(circle, path);
  return svg;
}

/**
 * Renders a non-blocking, auto-dismissing celebration burst.
 * Under prefers-reduced-motion, renders a calm static badge without particles.
 */
export function triggerCelebration({
  title = "Done!",
  subtitle = "",
  variant = "booking",
  durationMs = 2250,
  crestSvgNode = null
} = {}) {
  if (typeof document === "undefined" || !document.body) return null;

  const existing = document.getElementById("fxCelebrateOverlay");
  if (existing) existing.remove();

  const reduced = prefersReducedMotion();
  const overlay = document.createElement("div");
  overlay.id = "fxCelebrateOverlay";
  overlay.className = `fx-celebrate-overlay${variant === "siuuu" ? " is-siuuu" : ""}`;
  overlay.setAttribute("role", "status");
  overlay.setAttribute("aria-live", "polite");

  if (!reduced) {
    if (variant === "siuuu") {
      const light = document.createElement("div");
      light.className = "fx-floodlight";
      light.setAttribute("aria-hidden", "true");
      overlay.appendChild(light);
    }
    const count = variant === "siuuu" ? 24 : 18;
    for (let i = 1; i <= count; i++) {
      const piece = document.createElement("span");
      piece.className = `fx-confetti-piece fx-p-${i}`;
      piece.setAttribute("aria-hidden", "true");
      overlay.appendChild(piece);
    }
  }

  const card = document.createElement("div");
  card.className = `fx-celebrate-card${variant === "siuuu" ? " is-siuuu" : ""}`;
  if (crestSvgNode) {
    card.appendChild(crestSvgNode);
  } else {
    card.appendChild(buildCheckRingSvg());
  }

  const titleEl = document.createElement("h3");
  titleEl.className = "fx-celebrate-title";
  titleEl.textContent = title;
  card.appendChild(titleEl);

  if (subtitle) {
    const subEl = document.createElement("p");
    subEl.className = "fx-celebrate-sub";
    subEl.textContent = subtitle;
    card.appendChild(subEl);
  }

  overlay.appendChild(card);
  document.body.appendChild(overlay);

  const dismissAfter = reduced ? Math.min(durationMs, 1700) : durationMs;
  window.setTimeout(() => {
    overlay.remove();
  }, dismissAfter);
  return overlay;
}

/**
 * Triggers a playful callback when a brand element is tapped 7 times within 3 seconds.
 */
export function bindBrandTapEasterEgg(selector, onTrigger, { tapsRequired = 7, windowMs = 3000 } = {}) {
  if (typeof document === "undefined" || typeof onTrigger !== "function") return;
  const el = typeof selector === "string" ? document.querySelector(selector) : selector;
  if (!el || el.dataset.fxEggBound === "1") return;
  el.dataset.fxEggBound = "1";

  let timestamps = [];
  el.addEventListener("click", () => {
    const now = Date.now();
    timestamps = timestamps.filter((t) => now - t <= windowMs);
    timestamps.push(now);
    if (timestamps.length >= tapsRequired) {
      timestamps = [];
      onTrigger();
    }
  });
}
