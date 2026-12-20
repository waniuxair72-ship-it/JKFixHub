/**
 * Synchronous early theme & launch-intro initializer for JK FixHub.
 * Runs in <head> before <body> render to eliminate flash of wrong theme (FOUC)
 * and prevent first-frame flicker before the session opening reveal plays.
 * Defaults to "system" (prefers-color-scheme), respects saved "system"|"light"|"dark".
 */
(function () {
  try {
    var saved = localStorage.getItem("jkfixhub_theme");
    var mode = (saved === "dark" || saved === "light" || saved === "system") ? saved : "system";
    var prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    var theme = mode === "system" ? (prefersDark ? "dark" : "light") : mode;

    document.documentElement.setAttribute("data-theme", theme);
    document.documentElement.setAttribute("data-theme-mode", mode);
    document.documentElement.style.colorScheme = theme;

    var themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
      var darkCol = themeMeta.getAttribute("data-dark-color") || "#090A0D";
      var lightCol = themeMeta.getAttribute("data-light-color") || "#F4EFE6";
      themeMeta.setAttribute("content", theme === "dark" ? darkCol : lightCol);
    }

    var introShown = false;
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
          var splash = document.getElementById("appLaunchSplash");
          if (splash) splash.hidden = true;
          var canvas = document.getElementById("darkroomBathCanvas");
          if (canvas) {
            canvas.width = 0;
            canvas.height = 0;
          }
          try {
            sessionStorage.setItem("jkfixhub_intro_shown", "1");
          } catch (_) {}
        }
      }, 2950);
    }
  } catch (_) {}
})();
