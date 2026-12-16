// ==========================================================================
// JK FIXHUB - 02 DARKROOM BATH REVEAL & SEGMENTED-RING HERO SEQUENCER
// Tactile analog darkroom canvas + GPU tray reveal once per session.
// Zero external dependencies, CSP-safe, caps Canvas DPR at 2 for 60fps mobile.
// ==========================================================================

const INTRO_SESSION_KEY = "jkfixhub_intro_shown";
const TOTAL_LIFT_START_MS = 1670;
const EXIT_DURATION_MS = 480;
const HARD_FAILSAFE_MS = 2600;
const REDUCED_FADE_MS = 250;

function markIntroSessionShown() {
  try {
    sessionStorage.setItem(INTRO_SESSION_KEY, "1");
  } catch (_) {}
}

/**
 * Renders the 02 Darkroom Bath liquid developer meniscus and interactive touch/pointer ripples
 * onto #darkroomBathCanvas, then lifts the tray cleanly to reveal the live storefront.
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

  if (!splash || alreadyShown || root.getAttribute("data-jk-intro") === "skip") {
    root.setAttribute("data-jk-intro", "skip");
    root.style.backgroundColor = "";
    if (splash) splash.hidden = true;
    return;
  }

  root.setAttribute("data-jk-intro", "play");
  if (typeof window !== "undefined") window.__jkDarkroomRevealActive = true;
  splash.hidden = false;
  markIntroSessionShown();

  const canvas = document.getElementById("darkroomBathCanvas");
  const statusEl = document.getElementById("darkroomBathStatus");
  const abortCtrl = typeof AbortController === "function" ? new AbortController() : null;
  const listenerOpts = abortCtrl ? { signal: abortCtrl.signal } : undefined;
  let rafId = 0;
  let finished = false;
  let exiting = false;
  const timers = [];

  const cleanupResources = () => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    for (const id of timers) clearTimeout(id);
    timers.length = 0;
    if (abortCtrl) abortCtrl.abort();
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
    root.style.backgroundColor = "";
  };

  const finishSplash = () => {
    if (finished) return;
    finished = true;
    cleanupResources();
    root.setAttribute("data-jk-intro", "done");
    splash.classList.remove("is-exiting", "is-developing", "is-fixer-locked");
    splash.hidden = true;
  };

  // Reduced-motion path: jump straight to developed frame and execute a clean 250ms cross-fade
  if (prefersReducedMotion) {
    splash.classList.add("is-developing", "is-fixer-locked");
    if (statusEl) statusEl.textContent = "FIXED";
    if (typeof splash.animate === "function") {
      const anim = splash.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: REDUCED_FADE_MS,
        easing: "ease",
        fill: "forwards"
      });
      anim.onfinish = finishSplash;
    }
    timers.push(window.setTimeout(finishSplash, REDUCED_FADE_MS + 20));
    return;
  }

  // Hard failsafe <= 2,600ms so splash can never stall
  timers.push(window.setTimeout(finishSplash, HARD_FAILSAFE_MS));

  const beginExit = () => {
    if (exiting || finished) return;
    exiting = true;
    splash.classList.add("is-developing", "is-fixer-locked", "is-exiting");
    if (statusEl) statusEl.textContent = "FIXED";
    splash.addEventListener(
      "animationend",
      (ev) => {
        if (ev.target === splash && ev.animationName === "darkroomTrayLiftOff") {
          finishSplash();
        }
      },
      listenerOpts
    );
    timers.push(window.setTimeout(finishSplash, EXIT_DURATION_MS + 40));
  };

  // Choreography timeline anchored cleanly for ~2,150ms physical sequence:
  // 0-300ms tray/safelight warm-up, 300-1,250ms developer wash & staggered reveal,
  // 1,250-1,650ms Vermilion fixer lock, 1,670-2,150ms smooth GPU tray lift-off.
  const bootOffsetMs =
    typeof performance !== "undefined" && typeof performance.now === "function"
      ? Math.min(performance.now(), 250)
      : 0;
  const devDelay = Math.max(80, Math.round(300 - bootOffsetMs));
  const fixDelay = Math.max(devDelay + 550, Math.round(1250 - bootOffsetMs));
  const liftDelay = Math.max(fixDelay + 340, Math.round(TOTAL_LIFT_START_MS - bootOffsetMs));

  timers.push(
    window.setTimeout(() => {
      if (!finished && !exiting) splash.classList.add("is-developing");
    }, devDelay)
  );
  timers.push(
    window.setTimeout(() => {
      if (!finished && !exiting) {
        splash.classList.add("is-fixer-locked");
        if (statusEl) statusEl.textContent = "FIXED";
      }
    }, fixDelay)
  );
  timers.push(window.setTimeout(beginExit, liftDelay));

  // Interactive Canvas chemical liquid waves + touch ripples + desktop 2.5D pointer parallax
  const ripples = [];
  let pointerNormX = 0;
  let pointerNormY = 0;
  let width = 0;
  let height = 0;
  const ctx = canvas && typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;

  const resizeCanvas = () => {
    if (!canvas || !ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = Math.max(1, window.innerWidth || document.documentElement.clientWidth || 360);
    height = Math.max(1, window.innerHeight || document.documentElement.clientHeight || 640);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };

  const spawnRipple = (x, y, maxR = 140) => {
    ripples.push({ x, y, r: 8, maxR, alpha: 0.45 });
    if (ripples.length > 6) ripples.shift();
  };

  const handlePointerParallax = (clientX, clientY) => {
    if (!width || !height) return;
    pointerNormX = (clientX / width - 0.5) * 2;
    pointerNormY = (clientY / height - 0.5) * 2;
    splash.style.setProperty("--safelight-x", `${Math.round(pointerNormX * -14)}px`);
    splash.style.setProperty("--safelight-y", `${Math.round(pointerNormY * -10)}px`);
  };

  if (typeof window !== "undefined") {
    resizeCanvas();
    window.addEventListener("resize", resizeCanvas, listenerOpts);
    window.addEventListener(
      "keydown",
      (ev) => {
        if (ev.key === "Escape") beginExit();
      },
      listenerOpts
    );
  }

  splash.addEventListener(
    "pointermove",
    (ev) => {
      handlePointerParallax(ev.clientX, ev.clientY);
    },
    listenerOpts
  );

  splash.addEventListener(
    "pointerdown",
    (ev) => {
      handlePointerParallax(ev.clientX, ev.clientY);
      spawnRipple(ev.clientX, ev.clientY, 160);
    },
    listenerOpts
  );

  splash.addEventListener(
    "touchmove",
    (ev) => {
      const touch = ev.touches && ev.touches[0];
      if (touch) {
        handlePointerParallax(touch.clientX, touch.clientY);
        spawnRipple(touch.clientX, touch.clientY, 90);
      }
    },
    { ...(listenerOpts || {}), passive: true }
  );

  splash.addEventListener("click", () => beginExit(), listenerOpts);

  if (ctx) {
    const startTs = performance.now();
    // Pre-seed gentle initial bath ripple across center
    spawnRipple(width * 0.5, height * 0.48, Math.min(width, height) * 0.42);

    const drawFrame = (nowTs) => {
      if (finished) return;
      const elapsed = nowTs - startTs;
      const t = elapsed / 1000;
      const bathDamping = elapsed > fixDelay ? Math.max(0.2, 1 - (elapsed - fixDelay) / 420) : 1;
      const submergeProgress = Math.min(1, elapsed / 1180);

      ctx.clearRect(0, 0, width, height);

      // Translucent crimson-amber & warm silver developer fluid washes visibly across/over the paper
      const baseWaveY = height * (0.64 - submergeProgress * 0.24);
      const tiltOffset = pointerNormY * 14 + pointerNormX * 5;
      for (let layer = 0; layer < 2; layer++) {
        ctx.beginPath();
        const amp = (layer === 0 ? 14 : 9) * bathDamping;
        const freq = layer === 0 ? 0.011 : 0.0165;
        const speed = layer === 0 ? 4.4 : -3.5;
        ctx.moveTo(0, height);
        for (let x = 0; x <= width; x += 20) {
          const y =
            baseWaveY +
            layer * 22 +
            tiltOffset * (x / width - 0.5) +
            Math.sin(x * freq + t * speed) * amp;
          ctx.lineTo(x, y);
        }
        ctx.lineTo(width, height);
        ctx.closePath();
        ctx.fillStyle =
          layer === 0
            ? `rgba(217, 56, 30, ${(0.125 * bathDamping).toFixed(3)})`
            : `rgba(182, 134, 86, ${(0.075 * bathDamping).toFixed(3)})`;
        ctx.fill();
      }

      // Wet liquid meniscus crest & warm specular highlight line rolling across the sheet
      ctx.beginPath();
      for (let x = 0; x <= width; x += 18) {
        const y = baseWaveY + tiltOffset * (x / width - 0.5) + Math.sin(x * 0.011 + t * 4.4) * (14 * bathDamping);
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = `rgba(217, 56, 30, ${(0.34 * bathDamping).toFixed(3)})`;
      ctx.lineWidth = 1.8;
      ctx.stroke();

      ctx.beginPath();
      for (let x = 0; x <= width; x += 18) {
        const y =
          baseWaveY -
          3 +
          tiltOffset * (x / width - 0.5) +
          Math.sin(x * 0.011 + t * 4.4) * (14 * bathDamping);
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = `rgba(255, 246, 232, ${(0.24 * bathDamping).toFixed(3)})`;
      ctx.lineWidth = 1.1;
      ctx.stroke();

      // Interactive tap/bath ripples
      for (let i = ripples.length - 1; i >= 0; i--) {
        const rp = ripples[i];
        rp.r += 4.2;
        rp.alpha *= 0.945;
        if (rp.r >= rp.maxR || rp.alpha <= 0.02) {
          ripples.splice(i, 1);
          continue;
        }
        ctx.beginPath();
        ctx.arc(rp.x, rp.y, rp.r, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(217, 56, 30, ${rp.alpha.toFixed(3)})`;
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }

      rafId = requestAnimationFrame(drawFrame);
    };

    rafId = requestAnimationFrame(drawFrame);
  }
}

export function initializeBrandReveal() {
  initializeLaunchSplash();

  const stage = document.querySelector(".hero-emblem-stage");
  if (stage) {
    stage.classList.add("is-settled");

    // Subtle 2.5D pointer-tilt parallax on desktop hover/move (respects reduced-motion)
    const prefersReducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const finePointer =
      typeof window !== "undefined" &&
      window.matchMedia &&
      window.matchMedia("(hover: hover) and (pointer: fine)").matches;

    if (!prefersReducedMotion && finePointer) {
      stage.addEventListener("pointermove", (ev) => {
        const rect = stage.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const nx = (ev.clientX - rect.left) / rect.width - 0.5;
        const ny = (ev.clientY - rect.top) / rect.height - 0.5;
        const tiltY = (nx * 7).toFixed(2);
        const tiltX = (ny * -5).toFixed(2);
        const glowX = Math.round((nx + 0.5) * 100);
        const glowY = Math.round((ny + 0.5) * 100);
        stage.style.setProperty("--emblem-rx", `${tiltX}deg`);
        stage.style.setProperty("--emblem-ry", `${tiltY}deg`);
        stage.style.setProperty("--emblem-gx", `${glowX}%`);
        stage.style.setProperty("--emblem-gy", `${glowY}%`);
      });

      stage.addEventListener("pointerleave", () => {
        stage.style.setProperty("--emblem-rx", "0deg");
        stage.style.setProperty("--emblem-ry", "0deg");
        stage.style.setProperty("--emblem-gx", "50%");
        stage.style.setProperty("--emblem-gy", "50%");
      });
    }
  }

  // Interactive routing for the Coverage Across Kashmir service cards
  const serviceCards = document.querySelectorAll(".service-card-item");
  serviceCards.forEach((card) => {
    card.addEventListener("click", () => {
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
