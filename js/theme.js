// ==========================================
// #THEME_MANAGEMENT
// JK FixHub Theme Controller — System (Auto) / Light / Dark
// ==========================================

export const THEME_STORAGE_KEY = "jkfixhub_theme";
export const SUPPORTED_THEME_MODES = Object.freeze(["system", "light", "dark"]);
export const SUPPORTED_THEMES = Object.freeze(["light", "dark"]);

let currentThemeMode = "system";
let adminDefaultThemeOverride = null;

function normalizeThemeMode(val) {
  if (val === "auto" || val === "system") return "system";
  if (val === "light" || val === "dark") return val;
  return null;
}

function isValidThemeMode(val) {
  return normalizeThemeMode(val) !== null;
}

function readSavedThemeMode() {
  if (typeof localStorage === "undefined") return null;
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    return normalizeThemeMode(saved);
  } catch (_) {
    return null;
  }
}

function getSystemResolvedTheme() {
  if (typeof window !== "undefined" && window.matchMedia) {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return "light";
}

function resolveVisualTheme(mode) {
  if (mode === "light" || mode === "dark") return mode;
  return getSystemResolvedTheme();
}

function getModeCycleNext(mode) {
  if (mode === "system") return "light";
  if (mode === "light") return "dark";
  return "system";
}

function getToggleButtonDisplay(mode, resolved) {
  if (mode === "system") {
    return {
      text: "Auto",
      icon: "◐",
      ariaLabel: `Theme: System Auto (currently ${resolved}). Click to switch to Light mode.`,
      title: `Theme: System (${resolved}) — Click for Light`
    };
  }
  if (mode === "light") {
    return {
      text: "Light",
      icon: "☀",
      ariaLabel: "Theme: Light. Click to switch to Dark mode.",
      title: "Theme: Light — Click for Dark"
    };
  }
  return {
    text: "Dark",
    icon: "☾",
    ariaLabel: "Theme: Dark. Click to switch to System Auto mode.",
    title: "Theme: Dark — Click for System (Auto)"
  };
}

/**
 * Returns currently active resolved visual theme ('light' | 'dark').
 */
export function getTheme() {
  if (typeof document === "undefined") return "light";
  return document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
}

/**
 * Returns currently active theme preference mode ('system' | 'light' | 'dark').
 */
export function getThemeMode() {
  return currentThemeMode;
}

/**
 * Applies a theme mode ('system' | 'light' | 'dark') to document root.
 * Resolves 'system' via prefers-color-scheme without losing the user's mode choice.
 *
 * @param {'system'|'light'|'dark'} newMode
 * @param {boolean} persist Whether to save the choice in localStorage.
 * @returns {'light'|'dark'} Resolved visual theme applied.
 */
export function setTheme(newMode, persist = true) {
  const mode = normalizeThemeMode(newMode) || "system";
  currentThemeMode = mode;

  if (persist) {
    adminDefaultThemeOverride = null;
  }

  const resolved = resolveVisualTheme(mode);

  if (typeof document !== "undefined") {
    document.documentElement.setAttribute("data-theme", resolved);
    document.documentElement.setAttribute("data-theme-mode", mode);
    document.documentElement.style.colorScheme = resolved;

    let themeMeta = document.querySelector('meta[name="theme-color"]');
    if (!themeMeta) {
      themeMeta = document.createElement("meta");
      themeMeta.name = "theme-color";
      document.head.appendChild(themeMeta);
    }
    const darkCol = themeMeta.getAttribute("data-dark-color") || "#090A0D";
    const lightCol = themeMeta.getAttribute("data-light-color") || "#F4EFE6";
    themeMeta.content = resolved === "dark" ? darkCol : lightCol;

    // Sync 3-way segmented controls ([data-theme-choice="system|light|dark"])
    const themeButtons = document.querySelectorAll("[data-theme-choice]");
    themeButtons.forEach((btn) => {
      const choice = normalizeThemeMode(btn.getAttribute("data-theme-choice"));
      const isSelected = choice === mode;
      btn.classList.toggle("active", isSelected);
      btn.setAttribute("aria-checked", isSelected ? "true" : "false");
      btn.setAttribute("aria-pressed", isSelected ? "true" : "false");
    });

    // Sync cycle toggle buttons ([data-theme-toggle]) such as admin.html
    const display = getToggleButtonDisplay(mode, resolved);
    const toggleButtons = document.querySelectorAll("[data-theme-toggle]");
    toggleButtons.forEach((btn) => {
      btn.setAttribute("aria-label", display.ariaLabel);
      btn.setAttribute("title", display.title);
      btn.setAttribute("data-theme-mode-active", mode);
      const labelEl = btn.querySelector(".admin-theme-label");
      const iconEl = btn.querySelector(".admin-theme-icon");
      if (iconEl && labelEl) {
        iconEl.textContent = display.icon;
        labelEl.textContent = display.text;
      } else {
        btn.textContent = `${display.icon} ${display.text}`;
      }
    });

    document.dispatchEvent(new CustomEvent("themechange", { detail: { theme: resolved, mode } }));
  }

  if (persist && typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, mode);
    } catch (_) {}
  }

  return resolved;
}

/**
 * Explicit alias for setting preference mode ('system' | 'light' | 'dark').
 */
export function setThemeMode(newMode, persist = true) {
  return setTheme(newMode, persist);
}

/**
 * Applies an admin-configured defaultTheme ONLY when the visitor has not saved
 * an explicit preference in localStorage.
 */
export function applyAdminDefaultTheme(defaultTheme) {
  const saved = readSavedThemeMode();
  if (saved) return getTheme();
  const normalized = defaultTheme === "light" || defaultTheme === "dark" ? defaultTheme : "system";
  adminDefaultThemeOverride = normalized === "system" ? null : normalized;
  return setTheme(normalized, false);
}

/**
 * Cycles theme preference: system -> light -> dark -> system.
 */
export function toggleTheme() {
  const next = getModeCycleNext(currentThemeMode);
  return setTheme(next, true);
}

/**
 * Initializes theme controller and binds interactive controls + OS/cross-tab listeners.
 */
export function initializeTheme() {
  if (typeof window === "undefined" || typeof document === "undefined") return;

  const saved = readSavedThemeMode();
  const initialMode = saved || adminDefaultThemeOverride || "system";

  setTheme(initialMode, false);

  window.__jkTheme = { getTheme, getThemeMode, setTheme, setThemeMode, toggleTheme, applyAdminDefaultTheme };

  // Global delegated click handler for theme options
  document.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    const choiceBtn = target.closest("[data-theme-choice]");
    if (choiceBtn) {
      event.preventDefault();
      const choice = normalizeThemeMode(choiceBtn.getAttribute("data-theme-choice"));
      if (choice) {
        setTheme(choice, true);
      }
      return;
    }

    const toggleBtn = target.closest("[data-theme-toggle]");
    if (toggleBtn) {
      event.preventDefault();
      toggleTheme();
    }
  });

  // Live device theme listener — applies immediately when mode is "system"
  if (window.matchMedia) {
    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    const handleMediaChange = () => {
      if (currentThemeMode === "system" && !adminDefaultThemeOverride) {
        setTheme("system", false);
      }
    };
    if (typeof mediaQuery.addEventListener === "function") {
      mediaQuery.addEventListener("change", handleMediaChange);
    } else if (typeof mediaQuery.addListener === "function") {
      mediaQuery.addListener(handleMediaChange);
    }
  }

  // Cross-tab sync when user changes theme on another JKFixHub page
  window.addEventListener("storage", (event) => {
    if (event.key !== THEME_STORAGE_KEY) return;
    const nextMode = isValidThemeMode(event.newValue) ? event.newValue : "system";
    if (isValidThemeMode(event.newValue)) {
      adminDefaultThemeOverride = null;
    }
    setTheme(nextMode, false);
  });
}
