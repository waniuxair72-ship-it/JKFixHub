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

    let introShown = false;
    try {
      introShown = sessionStorage.getItem("jkfixhub_intro_shown") === "1";
    } catch (_) {}

    if (introShown) {
      document.documentElement.setAttribute("data-jk-intro", "skip");
    } else {
      document.documentElement.setAttribute("data-jk-intro", "play");
      // Align root boot backdrop with #090A0D Darkroom Bath tray to prevent white flash
      document.documentElement.style.backgroundColor = "#090A0D";
      // Emergency failsafe only if brand-reveal module failed to boot (e.g. network stall)
      window.setTimeout(function () {
        if (!window.__jkDarkroomRevealActive && document.documentElement.getAttribute("data-jk-intro") === "play") {
          document.documentElement.setAttribute("data-jk-intro", "done");
          document.documentElement.style.backgroundColor = "";
          const splash = document.getElementById("appLaunchSplash");
          if (splash) splash.hidden = true;
          const canvas = document.getElementById("darkroomBathCanvas");
          if (canvas) {
            canvas.width = 0;
            canvas.height = 0;
          }
          try {
            sessionStorage.setItem("jkfixhub_intro_shown", "1");
          } catch (_) {}
        }
      }, 2200);
    }
  } catch (_) {}
})();

