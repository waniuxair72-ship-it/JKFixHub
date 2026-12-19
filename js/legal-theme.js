/**
 * CSP-safe Light/Dark theme sync for JKFixHub legal pages.
 * Shares localStorage key "jkfixhub_theme" with the main app without running splash logic.
 */
(function () {
  var STORAGE_KEY = "jkfixhub_theme";

  function resolveInitialTheme() {
    try {
      var saved = localStorage.getItem(STORAGE_KEY);
      if (saved === "dark" || saved === "light") return saved;
    } catch (_) {}
    if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
      return "dark";
    }
    return "light";
  }

  function applyTheme(theme, persist) {
    var next = theme === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", next);
    document.documentElement.style.colorScheme = next;

    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute("content", next === "dark" ? "#090A0D" : "#F4EFE6");
    }

    var btns = document.querySelectorAll("[data-legal-theme-toggle]");
    for (var i = 0; i < btns.length; i++) {
      btns[i].textContent = next === "dark" ? "Light Mode" : "Dark Mode";
      btns[i].setAttribute("aria-label", next === "dark" ? "Switch to light mode" : "Switch to dark mode");
    }

    if (persist) {
      try {
        localStorage.setItem(STORAGE_KEY, next);
      } catch (_) {}
    }
  }

  applyTheme(resolveInitialTheme(), false);

  function bindToggle() {
    applyTheme(document.documentElement.getAttribute("data-theme") || resolveInitialTheme(), false);
    var btns = document.querySelectorAll("[data-legal-theme-toggle]");
    for (var i = 0; i < btns.length; i++) {
      btns[i].addEventListener("click", function () {
        var current = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
        applyTheme(current === "dark" ? "light" : "dark", true);
      });
    }

    if (window.matchMedia) {
      var mq = window.matchMedia("(prefers-color-scheme: dark)");
      var onChange = function (e) {
        try {
          if (localStorage.getItem(STORAGE_KEY)) return;
        } catch (_) {}
        applyTheme(e.matches ? "dark" : "light", false);
      };
      if (typeof mq.addEventListener === "function") {
        mq.addEventListener("change", onChange);
      }
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bindToggle);
  } else {
    bindToggle();
  }
})();
