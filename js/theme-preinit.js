/**
 * Synchronous early theme & launch-intro initializer for JK FixHub.
 * Runs in <head> before <body> render to eliminate flash of wrong theme (FOUC)
 * and prevent first-frame flicker before the session opening reveal plays.
 * Respects localStorage saved preference, sessionStorage intro flag, and reduced motion.
 */
(function () {
  try {
    const saved = localStorage.getItem("jkfixhub_theme");
    const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    const theme = (saved === "dark" || saved === "light") ? saved : (prefersDark ? "dark" : "light");
    document.documentElement.setAttribute("data-theme", theme);
    document.documentElement.style.colorScheme = theme;

    const prefersReducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let introShown = false;
    try {
      introShown = sessionStorage.getItem("jkfixhub_intro_shown") === "1";
    } catch (_) {}

    if (prefersReducedMotion || introShown) {
      document.documentElement.setAttribute("data-jk-intro", "skip");
    } else {
      document.documentElement.setAttribute("data-jk-intro", "play");
      // Failsafe guard in case module loading is delayed or blocked on slow networks
      window.setTimeout(function () {
        if (document.documentElement.getAttribute("data-jk-intro") === "play") {
          document.documentElement.setAttribute("data-jk-intro", "done");
          const splash = document.getElementById("appLaunchSplash");
          if (splash) splash.hidden = true;
          try {
            sessionStorage.setItem("jkfixhub_intro_shown", "1");
          } catch (_) {}
        }
      }, 1900);
    }
  } catch (_) {}
})();

