/**
 * CSP-safe System (Auto) / Light / Dark theme sync for JKFixHub legal pages.
 * Shares localStorage key "jkfixhub_theme" with the main app without running splash logic.
 */
(function () {
  var STORAGE_KEY = "jkfixhub_theme";
  var activeMode = "system";

  function isValidMode(val) {
    return val === "system" || val === "light" || val === "dark";
  }

  function readSavedMode() {
    try {
      var saved = localStorage.getItem(STORAGE_KEY);
      return isValidMode(saved) ? saved : null;
    } catch (_) {
      return null;
    }
  }

  function resolveTheme(mode) {
    if (mode === "light" || mode === "dark") return mode;
    if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
      return "dark";
    }
    return "light";
  }

  function getCycleNext(mode) {
    if (mode === "system") return "light";
    if (mode === "light") return "dark";
    return "system";
  }

  function updateButtons(mode, resolved) {
    var btns = document.querySelectorAll("[data-legal-theme-toggle]");
    var label = mode === "system" ? "Auto" : mode === "light" ? "Light" : "Dark";
    var nextLabel = mode === "system" ? "Light" : mode === "light" ? "Dark" : "System Auto";
    var aria = mode === "system"
      ? "Theme: System Auto (currently " + resolved + "). Click to switch to " + nextLabel + "."
      : "Theme: " + label + ". Click to switch to " + nextLabel + ".";

    for (var i = 0; i < btns.length; i++) {
      btns[i].textContent = label;
      btns[i].setAttribute("aria-label", aria);
      btns[i].setAttribute("title", aria);
      btns[i].setAttribute("data-theme-mode-active", mode);
    }
  }

  function applyMode(mode, persist) {
    var nextMode = isValidMode(mode) ? mode : "system";
    activeMode = nextMode;
    var resolved = resolveTheme(nextMode);

    document.documentElement.setAttribute("data-theme", resolved);
    document.documentElement.setAttribute("data-theme-mode", nextMode);
    document.documentElement.style.colorScheme = resolved;

    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute("content", resolved === "dark" ? "#090A0D" : "#F4EFE6");
    }

    updateButtons(nextMode, resolved);

    if (persist) {
      try {
        localStorage.setItem(STORAGE_KEY, nextMode);
      } catch (_) {}
    }
  }

  applyMode(readSavedMode() || "system", false);

  function bindToggle() {
    applyMode(activeMode, false);
    var btns = document.querySelectorAll("[data-legal-theme-toggle]");
    for (var i = 0; i < btns.length; i++) {
      btns[i].addEventListener("click", function () {
        applyMode(getCycleNext(activeMode), true);
      });
    }

    if (window.matchMedia) {
      var mq = window.matchMedia("(prefers-color-scheme: dark)");
      var onChange = function () {
        if (activeMode === "system") {
          applyMode("system", false);
        }
      };
      if (typeof mq.addEventListener === "function") {
        mq.addEventListener("change", onChange);
      } else if (typeof mq.addListener === "function") {
        mq.addListener(onChange);
      }
    }

    window.addEventListener("storage", function (e) {
      if (e.key !== STORAGE_KEY) return;
      applyMode(isValidMode(e.newValue) ? e.newValue : "system", false);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bindToggle);
  } else {
    bindToggle();
  }
})();
