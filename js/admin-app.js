// ==========================================
// #ADMIN_APP
// ==========================================
// Dedicated Application Controller & Command Center for [JK] FixHub Admin Panel.
//
// Security Design:
// 1. Strictly authenticated via Firebase Auth + Firestore /admins/{uid} verification.
// 2. Pure DOM manipulation (document.createElement, textContent); zero unsafe string injection.
// 3. Every administrative action generates a real audit trail record in /auditLogs.
// 4. Role tampering in client memory does not compromise backend database security.
// 5. Fail-closed architecture: no content or navigation rendered without verified admin session.
// ==========================================

import {
  signInAdmin,
  signOutAdmin,
  getAdminSession,
  hasAdminCapability,
  subscribeAdminAuthState,
  initializeAdminAuth
} from "./admin-auth.js";

import { shouldConnectToEmulator } from "./firebase-config.js";

import {
  getAdminOverviewStats,
  getAdminWorkers,
  updateAdminWorkerStatus,
  updateAdminWorkerProfile,
  deleteAdminWorker,
  getAdminCustomers,
  updateAdminCustomerStatus,
  updateAdminCustomerProfile,
  getAdminRequests,
  updateAdminRequestStatus,
  getAdminReports,
  updateAdminReportStatus,
  getAdminReviews,
  updateAdminReviewStatus,
  deleteAdminReview,
  getAdminSecurityEvents,
  getAdminAuditLogs,
  getAdminPlatformConfig,
  updateAdminPlatformConfig,
  reassignAdminRequest,
  getAdminWorkerNotes,
  upsertAdminWorkerNote,
  getAdminDeletionJobs,
  updateAdminDeletionJobStatus,
  getAdminChats,
  updateAdminChatFreezeStatus,
  subscribeToFirestoreChatMessages,
  getAdminCollectionPage,
  invalidateAdminStatsCache
} from "./firestore-service.js";
import { computePilotMetrics, buildAdminPilotMetricsCard } from "./admin-pilot-view.js";
import { sortChatMessages } from "./chat-order.js";
import {
  validateStartingRate,
  normalizeStartingRateFields,
  formatStartingRate,
  buildWorkerProfileUrl,
  buildWorkerShareMessageText,
  copyTextSafely
} from "./worker-share.js";
import { validatePersonName } from "./security.js";

import {
  renderPlatformControlsView,
  renderAnnouncementsView,
  renderServicesDistrictsView,
  renderAnalyticsView
} from "./admin-platform-views.js";

import {
  renderCustomerVerificationView,
  renderVerificationBadgesView
} from "./admin-verification-views.js";

import {
  renderSponsorCardsView,
  renderSponsoredSlotsView,
  renderPosterMakerView,
  renderSeasonalPresetsView
} from "./admin-growth-views.js";

import {
  createVerifiedCustomerBadge,
  createVerifiedWorkerBadge
} from "./badges.js";
import {
  isWorkerOfficiallyVerified,
  normalizeCustomerVerification
} from "./membership-schema.js";

import {
  isMaintenanceCurrentlyActive,
  MAX_FEATURED_WORKERS,
  normalizeFeaturedWorkerIds,
  normalizeSponsorAds,
  normalizeSponsoredWorkers,
  getIstDateKey,
  getScheduleStatus
} from "./platform-config.js";
import { initializeTheme } from "./theme.js";
import { initializeAdminCanvas } from "./admin-canvas.js";
import {
  applySavedCr7Skin,
  buildSevenCrestSvg,
  buildMatchScoreboard,
  buildPilotInsightsCard,
  triggerSiuuuCelebration,
  getCr7State,
  setCr7Skin,
  setCr7Muted
} from "./admin-cr7.js";

// ----------------------------------------------------------------------------
// Simplified 5-Area Navigation (Plain English — Zero Developer Jargon)
// ----------------------------------------------------------------------------
const NAV_GROUPS = [
  {
    category: "WORKSPACE",
    items: [
      { id: "home", label: "Home", icon: "⌂", keywords: "home today attention kpi summary charts numbers" },
      { id: "people-jobs", label: "People & Jobs", icon: "◎", keywords: "workers customers bookings requests delete trusted warnings share" },
      { id: "safety", label: "Safety", icon: "⛨", keywords: "reviews reports chat freeze history audit badges verification" },
      { id: "ads-sharing", label: "Ads & Sharing", icon: "◆", keywords: "local shop ads sponsor paid top slots poster qr status season banner" },
      { id: "website-setup", label: "Website Setup", icon: "⊞", keywords: "top notice maintenance home text areas help links rules backup theme" }
    ]
  }
];

const JK_DISTRICTS = [
  "Anantnag", "Bandipora", "Baramulla", "Budgam", "Doda",
  "Ganderbal", "Jammu", "Kathua", "Kishtwar", "Kulgam",
  "Kupwara", "Poonch", "Pulwama", "Rajouri", "Ramban",
  "Reasi", "Samba", "Shopian", "Srinagar", "Udhampur"
];

const CORE_CATEGORIES = [
  "Electrical", "Plumbing", "Carpentry", "Painting",
  "Appliance Repair", "HVAC", "Cleaning", "Masonry",
  "Pest Control", "Roofing", "Landscaping", "General Maintenance"
];

// ----------------------------------------------------------------------------
// Runtime State
// ----------------------------------------------------------------------------
let activeTab = "home";
let activeHomeSubTab = "overview";
let activePeopleSubTab = "workers";
let activeSafetySubTab = "reviews";
let activeAdsSubTab = "sponsor-cards";
let activeSetupSubTab = "notice";
let activeReportsSubTab = "reports";
let activeSecuritySubTab = "audit";
let currentAdmin = null;
let pendingPosterPrefill = null;
let pendingOpenWorkerId = null;
let pendingOpenChatId = null;
let activeAdminChatUnsub = null;
let activeAdminChatId = null;

function stopAdminChatListener() {
  activeAdminChatId = null;
  if (typeof activeAdminChatUnsub === "function") {
    try { activeAdminChatUnsub(); } catch (_) {}
    activeAdminChatUnsub = null;
  }
}
let cachedPaletteWorkers = [];
let cachedPaletteRequests = [];

const tabFilterState = {
  workers: { query: "", status: "all", verification: "all", district: "all", service: "all", pill: "all", sort: "newest" },
  customers: { query: "", status: "all", verification: "all", district: "all" },
  requests: { query: "", status: "all", staleOnly: false, chip: "all", dateRange: "all", district: "all", service: "all" },
  reports: { query: "", status: "all" },
  reviews: { query: "", status: "all", rating: "all" },
  security: { query: "", severity: "all" },
  audit: { query: "", result: "all", category: "all" },
  deletionQueue: { query: "", status: "all" },
  chatModeration: { query: "", status: "all" }
};

function buildRowMoreMenu(items) {
  const details = document.createElement("details");
  details.className = "admin-more-menu";
  const summary = document.createElement("summary");
  summary.textContent = "More ▾";
  const panel = document.createElement("div");
  panel.className = "admin-more-menu-panel";
  for (const item of items) {
    if (!item) continue;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `admin-more-menu-item${item.danger ? " danger" : ""}`;
    btn.textContent = item.label;
    btn.addEventListener("click", () => {
      details.open = false;
      item.onClick();
    });
    panel.appendChild(btn);
  }
  details.append(summary, panel);
  return details;
}

function closeSideDrawer() {
  const backdrop = document.getElementById("adminSideDrawerBackdrop");
  const drawer = document.getElementById("adminSideDrawer");
  if (backdrop) backdrop.hidden = true;
  if (drawer) drawer.hidden = true;
}

function openSideDrawer({ title, subtitle = "", tabs = null, initialTabId = null, renderContent }) {
  const backdrop = document.getElementById("adminSideDrawerBackdrop");
  const drawer = document.getElementById("adminSideDrawer");
  const titleEl = document.getElementById("adminSideDrawerTitle");
  const subEl = document.getElementById("adminSideDrawerSubtitle");
  const tabsEl = document.getElementById("adminSideDrawerTabs");
  const bodyEl = document.getElementById("adminSideDrawerBody");
  const closeBtn = document.getElementById("adminSideDrawerClose");
  if (!drawer || !backdrop || !bodyEl) return;

  titleEl.textContent = title;
  subEl.textContent = subtitle;
  subEl.hidden = !subtitle;
  backdrop.hidden = false;
  drawer.hidden = false;

  if (closeBtn) closeBtn.onclick = closeSideDrawer;
  backdrop.onclick = closeSideDrawer;

  if (Array.isArray(tabs) && tabs.length > 0 && tabsEl) {
    tabsEl.hidden = false;
    tabsEl.replaceChildren();
    let curId = initialTabId || tabs[0].id;
    const paintTab = () => {
      tabsEl.querySelectorAll(".admin-drawer-tab-btn").forEach((b) => {
        b.classList.toggle("active", b.dataset.drawerTab === curId);
      });
      bodyEl.replaceChildren();
      renderContent(bodyEl, curId);
    };
    tabs.forEach((t) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `admin-drawer-tab-btn${t.id === curId ? " active" : ""}`;
      btn.dataset.drawerTab = t.id;
      btn.textContent = t.label;
      btn.onclick = () => {
        curId = t.id;
        paintTab();
      };
      tabsEl.appendChild(btn);
    });
    paintTab();
  } else {
    if (tabsEl) { tabsEl.hidden = true; tabsEl.replaceChildren(); }
    bodyEl.replaceChildren();
    renderContent(bodyEl, null);
  }
}

// ----------------------------------------------------------------------------
// Utility Helpers & Modals
// ----------------------------------------------------------------------------
function showToast(message) {
  const toast = document.getElementById("adminToast");
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add("show");
  setTimeout(() => {
    toast.classList.remove("show");
  }, 3200);
}

function showConfirmModal({ title, body, confirmText = "Confirm", onConfirm }) {
  const modalBackdrop = document.getElementById("adminActionModal");
  const modalTitle = document.getElementById("adminModalTitle");
  const modalBody = document.getElementById("adminModalBody");
  const confirmBtn = document.getElementById("adminModalConfirm");
  const cancelBtn = document.getElementById("adminModalCancel");
  const closeBtn = document.getElementById("adminModalClose");
  const modalCard = modalBackdrop ? modalBackdrop.querySelector(".admin-modal") : null;

  if (!modalBackdrop || !modalTitle || !modalBody || !confirmBtn) return;

  if (modalCard) modalCard.classList.remove("wide");
  modalTitle.textContent = title;
  modalBody.textContent = body;
  confirmBtn.textContent = confirmText;
  if (cancelBtn) cancelBtn.hidden = false;
  modalBackdrop.hidden = false;

  const cleanup = () => {
    modalBackdrop.hidden = true;
    confirmBtn.onclick = null;
    if (cancelBtn) cancelBtn.onclick = null;
    if (closeBtn) closeBtn.onclick = null;
  };

  confirmBtn.onclick = async () => {
    cleanup();
    if (typeof onConfirm === "function") {
      await onConfirm();
    }
  };

  if (cancelBtn) cancelBtn.onclick = cleanup;
  if (closeBtn) closeBtn.onclick = cleanup;
}

function showReasonConfirmModal({ title, description, reasonLabel = "Reason (recorded in audit log)", placeholder = "Enter reason...", required = false, confirmText = "Confirm", onConfirm }) {
  const modalBackdrop = document.getElementById("adminActionModal");
  const modalTitle = document.getElementById("adminModalTitle");
  const modalBody = document.getElementById("adminModalBody");
  const confirmBtn = document.getElementById("adminModalConfirm");
  const cancelBtn = document.getElementById("adminModalCancel");
  const closeBtn = document.getElementById("adminModalClose");
  const modalCard = modalBackdrop ? modalBackdrop.querySelector(".admin-modal") : null;

  if (!modalBackdrop || !modalTitle || !modalBody || !confirmBtn) return;
  if (modalCard) modalCard.classList.remove("wide");

  modalTitle.textContent = title;
  const wrap = document.createElement("div");
  const descEl = document.createElement("p");
  descEl.className = "admin-modal-desc-tight";
  descEl.textContent = description;

  const errEl = document.createElement("div");
  errEl.className = "admin-alert-banner";
  errEl.hidden = true;

  const grp = document.createElement("div");
  grp.className = "admin-form-group";
  const lbl = document.createElement("label");
  lbl.htmlFor = "adminActionReasonInput";
  lbl.textContent = reasonLabel;
  const textarea = document.createElement("textarea");
  textarea.id = "adminActionReasonInput";
  textarea.rows = 3;
  textarea.maxLength = 500;
  textarea.placeholder = placeholder;
  grp.append(lbl, textarea);

  wrap.append(descEl, errEl, grp);
  modalBody.replaceChildren(wrap);
  confirmBtn.textContent = confirmText;
  if (cancelBtn) cancelBtn.hidden = false;
  modalBackdrop.hidden = false;
  textarea.focus();

  const cleanup = () => {
    modalBackdrop.hidden = true;
    confirmBtn.onclick = null;
    if (cancelBtn) cancelBtn.onclick = null;
    if (closeBtn) closeBtn.onclick = null;
  };

  confirmBtn.onclick = async () => {
    const val = textarea.value.trim();
    if (required && val.length < 3) {
      errEl.textContent = "Please provide a brief reason (at least 3 characters).";
      errEl.hidden = false;
      textarea.focus();
      return;
    }
    cleanup();
    if (typeof onConfirm === "function") {
      await onConfirm(val);
    }
  };

  if (cancelBtn) cancelBtn.onclick = cleanup;
  if (closeBtn) closeBtn.onclick = cleanup;
}

function applyResponsiveTableLabels(table) {
  if (!table) return;
  table.classList.add("admin-table-responsive");
  const headers = Array.from(table.querySelectorAll("thead th")).map((th) => th.textContent.trim());
  table.querySelectorAll("tbody tr").forEach((tr) => {
    Array.from(tr.children).forEach((td, idx) => {
      if (headers[idx] && !td.getAttribute("data-label")) {
        td.setAttribute("data-label", headers[idx]);
      }
    });
  });
}

function updateTopbarMaintenanceBadge(config) {
  const pill = document.getElementById("adminTopbarSecurityPill");
  const text = document.getElementById("adminTopbarSecurityText");
  if (!pill || !text) return;
  const active = isMaintenanceCurrentlyActive(config);
  pill.classList.toggle("maintenance-on", active);
  text.textContent = active ? "Maintenance Mode ON" : "Website Live";
}

function showDetailModal({ title, contentNode, isWide = true }) {
  const modalBackdrop = document.getElementById("adminActionModal");
  const modalTitle = document.getElementById("adminModalTitle");
  const modalBody = document.getElementById("adminModalBody");
  const confirmBtn = document.getElementById("adminModalConfirm");
  const cancelBtn = document.getElementById("adminModalCancel");
  const closeBtn = document.getElementById("adminModalClose");
  const modalCard = modalBackdrop ? modalBackdrop.querySelector(".admin-modal") : null;

  if (!modalBackdrop || !modalTitle || !modalBody || !confirmBtn) return;

  if (modalCard) modalCard.classList.toggle("wide", Boolean(isWide));
  modalTitle.textContent = title;
  modalBody.replaceChildren(contentNode);
  confirmBtn.textContent = "Close";
  if (cancelBtn) cancelBtn.hidden = true;
  modalBackdrop.hidden = false;

  const cleanup = () => {
    modalBackdrop.hidden = true;
    if (cancelBtn) cancelBtn.hidden = false;
    if (modalCard) modalCard.classList.remove("wide");
    confirmBtn.onclick = null;
    if (closeBtn) closeBtn.onclick = null;
  };

  confirmBtn.onclick = cleanup;
  if (closeBtn) closeBtn.onclick = cleanup;
}

/**
 * Neutralizes spreadsheet formula injection (=, +, -, @, \t, \r) and escapes CSV cells.
 */
export function sanitizeCsvCell(rawValue) {
  let str = rawValue === null || rawValue === undefined ? "" : String(rawValue);
  str = str.replace(/\r?\n/g, " ");
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

/**
 * Builds a complete CSV payload with UTF-8 BOM + CRLF rows using formula-safe escaping.
 */
export function buildCsvString(headers, rows) {
  const headerLine = headers.map((h) => sanitizeCsvCell(h)).join(",");
  const dataLines = rows.map((r) => r.map((cell) => sanitizeCsvCell(cell)).join(","));
  return `\uFEFF${[headerLine, ...dataLines].join("\r\n")}`;
}

function downloadCsvFile(filename, headers, rows) {
  if (!Array.isArray(rows) || rows.length === 0) {
    showToast("No rows available to export.");
    return;
  }
  const csv = buildCsvString(headers, rows);
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.hidden = true;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(`Exported ${rows.length} row(s) to ${filename}`);
}

/**
 * Displays a clean form modal reusing #adminActionModal for editing worker or customer details.
 */
function showAdminEditModal({ title, fieldsBuilder, onSave }) {
  const modalBackdrop = document.getElementById("adminActionModal");
  const modalTitle = document.getElementById("adminModalTitle");
  const modalBody = document.getElementById("adminModalBody");
  const confirmBtn = document.getElementById("adminModalConfirm");
  const cancelBtn = document.getElementById("adminModalCancel");
  const closeBtn = document.getElementById("adminModalClose");
  const modalCard = modalBackdrop ? modalBackdrop.querySelector(".admin-modal") : null;
  if (!modalBackdrop || !modalTitle || !modalBody || !confirmBtn) return;

  if (modalCard) modalCard.classList.add("wide");
  modalTitle.textContent = title;
  modalBody.replaceChildren();

  const errEl = document.createElement("div");
  errEl.className = "admin-edit-form-error";
  errEl.hidden = true;

  const formContent = fieldsBuilder();
  modalBody.append(formContent, errEl);

  confirmBtn.textContent = "Save Changes";
  confirmBtn.disabled = false;
  if (cancelBtn) cancelBtn.hidden = false;
  modalBackdrop.hidden = false;

  const cleanup = () => {
    modalBackdrop.hidden = true;
    confirmBtn.disabled = false;
    confirmBtn.onclick = null;
    if (cancelBtn) cancelBtn.onclick = null;
    if (closeBtn) closeBtn.onclick = null;
    if (modalCard) modalCard.classList.remove("wide");
  };

  confirmBtn.onclick = async () => {
    errEl.hidden = true;
    errEl.textContent = "";
    confirmBtn.disabled = true;
    try {
      const result = await onSave();
      if (result && result.error) {
        errEl.textContent = result.error;
        errEl.hidden = false;
        confirmBtn.disabled = false;
        return;
      }
      cleanup();
    } catch (err) {
      errEl.textContent = err?.message || "Failed to save changes.";
      errEl.hidden = false;
      confirmBtn.disabled = false;
    }
  };

  if (cancelBtn) cancelBtn.onclick = cleanup;
  if (closeBtn) closeBtn.onclick = cleanup;
}

function createDetailItem(label, value, fullWidth = false) {
  const item = document.createElement("div");
  item.className = fullWidth ? "admin-detail-item full-width" : "admin-detail-item";
  const lbl = document.createElement("div");
  lbl.className = "admin-detail-label";
  lbl.textContent = label;
  const val = document.createElement("div");
  val.className = "admin-detail-value";
  if (value instanceof HTMLElement) {
    val.appendChild(value);
  } else {
    val.textContent = String(value ?? "—");
  }
  item.appendChild(lbl);
  item.appendChild(val);
  return item;
}

/**
 * Safely parses any date/timestamp representation into a valid JS Date object.
 * Handles:
 * - Firestore Timestamp instances (.toDate(), .toMillis())
 * - Firestore Timestamp objects ({ seconds, nanoseconds }, { _seconds, _nanoseconds })
 * - ISO-8601 / UTC strings
 * - Epoch millisecond and second numbers
 * - Native Date objects
 * Returns null if missing, empty, or unparseable.
 *
 * @param {*} raw
 * @returns {Date|null}
 */
function parseDate(raw) {
  if (raw === null || raw === undefined || raw === "") return null;

  if (raw instanceof Date) {
    return isNaN(raw.getTime()) ? null : raw;
  }

  if (typeof raw.toDate === "function") {
    try {
      const d = raw.toDate();
      return (d instanceof Date && !isNaN(d.getTime())) ? d : null;
    } catch {
      // Fall through
    }
  }

  if (typeof raw.toMillis === "function") {
    try {
      const ms = raw.toMillis();
      if (typeof ms === "number" && !isNaN(ms)) {
        const d = new Date(ms);
        return isNaN(d.getTime()) ? null : d;
      }
    } catch {
      // Fall through
    }
  }

  if (typeof raw === "object") {
    const sec = typeof raw.seconds === "number" ? raw.seconds : (typeof raw._seconds === "number" ? raw._seconds : null);
    const nsec = typeof raw.nanoseconds === "number" ? raw.nanoseconds : (typeof raw._nanoseconds === "number" ? raw._nanoseconds : 0);
    if (sec !== null && !isNaN(sec)) {
      const d = new Date(sec * 1000 + Math.floor(nsec / 1e6));
      return isNaN(d.getTime()) ? null : d;
    }
  }

  if (typeof raw === "number" && !isNaN(raw)) {
    const d = new Date(raw < 1e11 ? raw * 1000 : raw);
    return isNaN(d.getTime()) ? null : d;
  }

  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^\d+$/.test(trimmed)) {
      const num = Number(trimmed);
      if (!isNaN(num)) {
        const d = new Date(num < 1e11 ? num * 1000 : num);
        if (!isNaN(d.getTime())) return d;
      }
    }
    const d = new Date(trimmed);
    return isNaN(d.getTime()) ? null : d;
  }

  return null;
}

/**
 * Formats any timestamp representation into a clean human-readable date and time.
 * Returns an honest fallback ("Unknown time") if the timestamp is missing or unparseable.
 * Never produces "Invalid Date".
 *
 * @param {*} raw
 * @param {string} [fallback="Unknown time"]
 * @returns {string}
 */
function formatDateTime(raw, fallback = "Unknown time") {
  const d = parseDate(raw);
  if (!d) return fallback;
  return d.toLocaleString();
}

/**
 * Formats any timestamp representation into a clean date-only string.
 * Returns an honest fallback ("Unknown date") if the timestamp is missing or unparseable.
 * Never produces "Invalid Date".
 *
 * @param {*} raw
 * @param {string} [fallback="Unknown date"]
 * @returns {string}
 */
function formatDateOnly(raw, fallback = "Unknown date") {
  const d = parseDate(raw);
  if (!d) return fallback;
  return d.toLocaleDateString();
}

function navigateToTab(tabId, filterOptions = null) {
  let targetTab = tabId;
  if (tabId === "dashboard" || tabId === "overview") {
    targetTab = "home";
    activeHomeSubTab = "overview";
  } else if (tabId === "analytics") {
    targetTab = "home";
    activeHomeSubTab = "analytics";
  } else if (["workers", "customers", "requests", "deletion-queue"].includes(tabId)) {
    targetTab = "people-jobs";
    activePeopleSubTab = tabId;
    if (filterOptions && tabFilterState[tabId === "deletion-queue" ? "deletionQueue" : tabId]) {
      Object.assign(tabFilterState[tabId === "deletion-queue" ? "deletionQueue" : tabId], filterOptions);
    }
  } else if (["reviews", "reports", "chat-moderation", "audit", "security", "trust-safety", "reports-moderation", "security-audit", "customer-verification", "verification-badges"].includes(tabId)) {
    targetTab = "safety";
    if (tabId === "audit" || tabId === "security" || tabId === "security-audit") {
      activeSafetySubTab = "audit";
      if (tabId === "security") activeSecuritySubTab = "security";
      else activeSecuritySubTab = "audit";
    } else if (tabId === "reports" || tabId === "reports-moderation") {
      activeSafetySubTab = "reports";
    } else if (tabId === "chat-moderation") {
      activeSafetySubTab = "chat-moderation";
    } else if (tabId === "customer-verification" || tabId === "verification-badges" || tabId === "trust-safety") {
      activeSafetySubTab = tabId;
    } else {
      activeSafetySubTab = "reviews";
    }
    if (filterOptions && tabFilterState[tabId]) {
      Object.assign(tabFilterState[tabId], filterOptions);
    }
  } else if (["sponsor-cards", "sponsored-slots", "poster-maker", "seasonal-presets"].includes(tabId)) {
    targetTab = "ads-sharing";
    activeAdsSubTab = tabId;
  } else if (["platform-controls", "announcements", "services-districts", "settings", "notice", "home-text", "areas-help", "rules-backup"].includes(tabId)) {
    targetTab = "website-setup";
    if (tabId === "announcements") activeSetupSubTab = "announcements";
    else if (tabId === "services-districts") activeSetupSubTab = "services-districts";
    else if (tabId === "settings") activeSetupSubTab = "settings";
    else if (tabId === "home-text") activeSetupSubTab = "home";
    else if (tabId === "areas-help") activeSetupSubTab = "areas_help";
    else if (tabId === "rules-backup") activeSetupSubTab = "rules_backup";
    else activeSetupSubTab = "notice";
  }
  const targetTabOld = activeTab;
  activeTab = targetTab;
  if (targetTabOld !== targetTab && targetTab !== "safety" && targetTab !== "chat-moderation") {
    stopAdminChatListener();
  }

  const sidebar = document.getElementById("adminSidebar");
  const overlay = document.getElementById("adminSidebarOverlay");
  const toggleBtn = document.getElementById("adminNavToggleBtn");
  if (sidebar) sidebar.classList.remove("nav-open");
  if (overlay) overlay.classList.remove("active");
  if (toggleBtn) toggleBtn.setAttribute("aria-expanded", "false");
  renderActiveView();
}

function openPosterMaker(prefill = null) {
  pendingPosterPrefill = prefill || null;
  navigateToTab("poster-maker");
}

function getPlatformViewContext() {
  return {
    currentAdmin,
    showToast,
    showConfirmModal,
    showReasonConfirmModal,
    showAdminEditModal,
    showDetailModal,
    formatDateTime,
    formatDateOnly,
    navigateToTab,
    openPosterMaker,
    posterPrefill: pendingPosterPrefill,
    applyResponsiveTableLabels,
    updateTopbarMaintenanceBadge
  };
}

function updateTopbarBreadcrumb(tabId) {
  const bcEl = document.getElementById("adminTopbarBreadcrumb");
  if (!bcEl) return;
  const map = {
    home: activeHomeSubTab === "analytics" ? "Home / Numbers & Charts" : "Home / Today",
    "people-jobs": "People & Jobs",
    safety: "Safety",
    "ads-sharing": "Ads & Sharing",
    "website-setup": "Website Setup"
  };
  bcEl.textContent = map[tabId] || "Home / Today";
}

function buildSectionSubTabs(tabs, activeId, onPick) {
  const bar = document.createElement("div");
  bar.className = "admin-subtabs";
  bar.setAttribute("role", "tablist");
  for (const t of tabs) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `admin-subtab-btn${t.id === activeId ? " active" : ""}`;
    btn.dataset.subTab = t.id;
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", t.id === activeId ? "true" : "false");
    btn.textContent = t.label;
    btn.onclick = () => onPick(t.id);
    bar.appendChild(btn);
  }
  return bar;
}

async function renderHomeSection(container, options = {}) {
  container.replaceChildren();
  const bar = buildSectionSubTabs(
    [
      { id: "overview", label: "Today" },
      { id: "analytics", label: "Numbers & Charts" }
    ],
    activeHomeSubTab,
    (id) => {
      activeHomeSubTab = id;
      renderHomeSection(container, options);
    }
  );
  const sub = document.createElement("div");
  container.append(bar, sub);
  if (activeHomeSubTab === "analytics") {
    await renderAnalyticsView(sub, getPlatformViewContext(), options);
  } else {
    await renderOverviewView(sub, options);
  }
}

async function renderPeopleJobsSection(container, options = {}) {
  container.replaceChildren();
  const bar = buildSectionSubTabs(
    [
      { id: "workers", label: "Workers" },
      { id: "customers", label: "Customers" },
      { id: "requests", label: "Bookings" },
      { id: "deletion-queue", label: "Delete Requests" }
    ],
    activePeopleSubTab,
    (id) => {
      activePeopleSubTab = id;
      renderPeopleJobsSection(container, options);
    }
  );
  const sub = document.createElement("div");
  container.append(bar, sub);
  if (activePeopleSubTab === "customers") await renderCustomersView(sub, options);
  else if (activePeopleSubTab === "requests") await renderRequestsView(sub, options);
  else if (activePeopleSubTab === "deletion-queue") await renderDeletionQueueView(sub, options);
  else await renderWorkersView(sub, options);
}

async function renderSafetySection(container, options = {}) {
  container.replaceChildren();
  const bar = buildSectionSubTabs(
    [
      { id: "reviews", label: "Reviews" },
      { id: "reports", label: "Reports" },
      { id: "chat-moderation", label: "Chat Control" },
      { id: "audit", label: "History" },
      { id: "customer-verification", label: "Badges" }
    ],
    ["verification-badges", "trust-safety"].includes(activeSafetySubTab) ? "customer-verification" : activeSafetySubTab,
    (id) => {
      activeSafetySubTab = id;
      renderSafetySection(container, options);
    }
  );
  const sub = document.createElement("div");
  container.append(bar, sub);
  if (activeSafetySubTab === "reports") await renderReportsView(sub, options);
  else if (activeSafetySubTab === "chat-moderation") await renderChatModerationView(sub, options);
  else if (activeSafetySubTab === "audit") await renderSecurityAuditView(sub, options);
  else if (activeSafetySubTab === "customer-verification") await renderCustomerVerificationView(sub, getPlatformViewContext());
  else if (activeSafetySubTab === "verification-badges") await renderVerificationBadgesView(sub, getPlatformViewContext());
  else if (activeSafetySubTab === "trust-safety") await renderTrustSafetyView(sub, options);
  else await renderReviewsView(sub, options);
}

async function renderAdsSharingSection(container, options = {}) {
  container.replaceChildren();
  const bar = buildSectionSubTabs(
    [
      { id: "sponsor-cards", label: "Local Shop Ads" },
      { id: "sponsored-slots", label: "Paid Top Slots" },
      { id: "poster-maker", label: "Poster Maker" },
      { id: "seasonal-presets", label: "Season Banners" }
    ],
    activeAdsSubTab,
    (id) => {
      activeAdsSubTab = id;
      renderAdsSharingSection(container, options);
    }
  );
  const sub = document.createElement("div");
  container.append(bar, sub);
  const ctx = getPlatformViewContext();
  if (activeAdsSubTab === "sponsored-slots") await renderSponsoredSlotsView(sub, ctx);
  else if (activeAdsSubTab === "poster-maker") {
    await renderPosterMakerView(sub, ctx);
    pendingPosterPrefill = null;
  } else if (activeAdsSubTab === "seasonal-presets") await renderSeasonalPresetsView(sub, ctx);
  else await renderSponsorCardsView(sub, ctx);
}

async function renderWebsiteSetupSection(container) {
  container.replaceChildren();
  const bar = buildSectionSubTabs(
    [
      { id: "notice", label: "Top Notice" },
      { id: "home", label: "Home Page Text" },
      { id: "areas_help", label: "Areas & Help Links" },
      { id: "rules_backup", label: "Rules & Backup" },
      { id: "announcements", label: "Broadcasts" },
      { id: "services-districts", label: "Services & Areas" },
      { id: "settings", label: "Theme & Info" }
    ],
    activeSetupSubTab,
    (id) => {
      activeSetupSubTab = id;
      renderWebsiteSetupSection(container);
    }
  );
  const sub = document.createElement("div");
  container.append(bar, sub);
  const ctx = getPlatformViewContext();
  if (activeSetupSubTab === "announcements") await renderAnnouncementsView(sub, ctx);
  else if (activeSetupSubTab === "services-districts") await renderServicesDistrictsView(sub, ctx);
  else if (activeSetupSubTab === "settings") await renderSettingsView(sub);
  else await renderPlatformControlsView(sub, ctx, { section: activeSetupSubTab });
}

async function renderReportsModerationView(container, options = {}) {
  container.replaceChildren();
  const subTabs = document.createElement("div");
  subTabs.className = "admin-subtabs";
  subTabs.setAttribute("role", "tablist");
  subTabs.setAttribute("aria-label", "Reports and Moderation sections");

  const tabs = [
    { id: "reports", label: "🚨 Reports Queue" },
    { id: "reviews", label: "⭐ Reviews Moderation" },
    { id: "trust-safety", label: "🛡️ Trust & Safety Hub" }
  ];

  const subContent = document.createElement("div");
  const renderSub = async (subOptions = {}) => {
    subTabs.querySelectorAll(".admin-subtab-btn").forEach((b) => {
      const isAct = b.dataset.subTab === activeReportsSubTab;
      b.classList.toggle("active", isAct);
      b.setAttribute("aria-selected", isAct ? "true" : "false");
    });
    subContent.replaceChildren();
    const loading = document.createElement("div");
    loading.className = "admin-loading-state";
    const sp = document.createElement("div");
    sp.className = "admin-loading-spinner";
    const lp = document.createElement("p");
    lp.textContent = "Loading moderation data...";
    loading.append(sp, lp);
    subContent.appendChild(loading);

    if (activeReportsSubTab === "reviews") {
      await renderReviewsView(subContent, subOptions);
    } else if (activeReportsSubTab === "trust-safety") {
      await renderTrustSafetyView(subContent, subOptions);
    } else {
      await renderReportsView(subContent, subOptions);
    }
    subContent.querySelectorAll("table.admin-table").forEach(applyResponsiveTableLabels);
  };

  for (const t of tabs) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `admin-subtab-btn${t.id === activeReportsSubTab ? " active" : ""}`;
    btn.dataset.subTab = t.id;
    btn.setAttribute("role", "tab");
    btn.textContent = t.label;
    btn.onclick = () => {
      activeReportsSubTab = t.id;
      renderSub();
    };
    subTabs.appendChild(btn);
  }

  container.append(subTabs, subContent);
  await renderSub(options);
}

async function renderSecurityAuditView(container, options = {}) {
  container.replaceChildren();
  const subTabs = document.createElement("div");
  subTabs.className = "admin-subtabs";
  subTabs.setAttribute("role", "tablist");
  subTabs.setAttribute("aria-label", "Security and Audit Log sections");

  const tabs = [
    { id: "security", label: "🔒 Security Signals" },
    { id: "audit", label: "📜 Immutable Audit Log" }
  ];

  const subContent = document.createElement("div");
  const renderSub = async (subOptions = {}) => {
    subTabs.querySelectorAll(".admin-subtab-btn").forEach((b) => {
      const isAct = b.dataset.subTab === activeSecuritySubTab;
      b.classList.toggle("active", isAct);
      b.setAttribute("aria-selected", isAct ? "true" : "false");
    });
    subContent.replaceChildren();
    const loading = document.createElement("div");
    loading.className = "admin-loading-state";
    const sp = document.createElement("div");
    sp.className = "admin-loading-spinner";
    const lp = document.createElement("p");
    lp.textContent = "Loading security records...";
    loading.append(sp, lp);
    subContent.appendChild(loading);

    if (activeSecuritySubTab === "audit") {
      await renderAuditLogView(subContent, subOptions);
    } else {
      await renderSecurityView(subContent, subOptions);
    }
    subContent.querySelectorAll("table.admin-table").forEach(applyResponsiveTableLabels);
  };

  for (const t of tabs) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `admin-subtab-btn${t.id === activeSecuritySubTab ? " active" : ""}`;
    btn.dataset.subTab = t.id;
    btn.setAttribute("role", "tab");
    btn.textContent = t.label;
    btn.onclick = () => {
      activeSecuritySubTab = t.id;
      renderSub();
    };
    subTabs.appendChild(btn);
  }

  container.append(subTabs, subContent);
  await renderSub(options);
}

function appendAdminRefreshAction(header, onRefresh) {
  const actionsWrap = document.createElement("div");
  actionsWrap.className = "admin-view-actions";
  const refreshBtn = document.createElement("button");
  refreshBtn.type = "button";
  refreshBtn.className = "admin-btn-subtle";
  refreshBtn.textContent = "↻ Refresh Live Data";
  refreshBtn.onclick = onRefresh;
  actionsWrap.appendChild(refreshBtn);
  header.appendChild(actionsWrap);
}

// ----------------------------------------------------------------------------
// View Rendering Dispatcher
// ----------------------------------------------------------------------------
async function renderActiveView(options = {}) {

  if (!currentAdmin || currentAdmin.role !== "admin" || currentAdmin.active !== true) {
    unmountAdminShell();
    return;
  }

  const container = document.getElementById("adminMainContent");
  if (!container) return;

  container.replaceChildren();

  // Highlight active tab in navigation
  const effectiveTab = (activeTab === "dashboard") ? "overview" : activeTab;
  document.querySelectorAll(".admin-nav-item").forEach((btn) => {
    const isCurrent = btn.dataset.adminTab === effectiveTab ||
      (effectiveTab === "overview" && btn.dataset.adminTab === "dashboard");
    btn.classList.toggle("active", isCurrent);
    if (isCurrent) {
      btn.setAttribute("aria-current", "page");
    } else {
      btn.removeAttribute("aria-current");
    }
  });

  const loadingWrap = document.createElement("div");
  loadingWrap.className = "admin-loading-state";
  const spinner = document.createElement("div");
  spinner.className = "admin-loading-spinner";
  const loadingText = document.createElement("p");
  loadingText.textContent = "Loading live platform data...";
  loadingWrap.append(spinner, loadingText);
  container.appendChild(loadingWrap);

  try {
    const forceRefresh = Boolean(options?.forceRefresh);
    if (forceRefresh) {
      invalidateAdminStatsCache();
    }
    updateTopbarBreadcrumb(effectiveTab);
    const fetchOpts = { forceRefresh };
    switch (effectiveTab) {
      case "home":
      case "overview":
      case "dashboard":
        await renderHomeSection(container, fetchOpts);
        break;
      case "people-jobs":
        await renderPeopleJobsSection(container, fetchOpts);
        break;
      case "safety":
        await renderSafetySection(container, fetchOpts);
        break;
      case "ads-sharing":
        await renderAdsSharingSection(container, fetchOpts);
        break;
      case "website-setup":
        await renderWebsiteSetupSection(container);
        break;
      case "analytics":
        activeHomeSubTab = "analytics";
        await renderHomeSection(container, fetchOpts);
        break;
      case "workers":
      case "customers":
      case "requests":
      case "deletion-queue":
        activePeopleSubTab = effectiveTab;
        await renderPeopleJobsSection(container, fetchOpts);
        break;
      case "announcements":
      case "services-districts":
      case "settings":
        activeSetupSubTab = effectiveTab;
        await renderWebsiteSetupSection(container);
        break;
      case "platform-controls":
        activeSetupSubTab = "notice";
        await renderWebsiteSetupSection(container);
        break;
      case "sponsor-cards":
      case "sponsored-slots":
      case "poster-maker":
      case "seasonal-presets":
        activeAdsSubTab = effectiveTab;
        await renderAdsSharingSection(container, fetchOpts);
        break;
      case "customer-verification":
      case "verification-badges":
      case "chat-moderation":
        activeSafetySubTab = effectiveTab;
        await renderSafetySection(container, fetchOpts);
        break;
      case "reports-moderation":
      case "reports":
      case "reviews":
      case "trust-safety":
        activeSafetySubTab = effectiveTab === "reports-moderation" ? activeReportsSubTab : effectiveTab;
        await renderSafetySection(container, fetchOpts);
        break;
      case "security-audit":
      case "security":
      case "audit":
        activeSafetySubTab = "audit";
        await renderSafetySection(container, fetchOpts);
        break;
      default:
        await renderHomeSection(container, fetchOpts);
    }
    container.querySelectorAll("table.admin-table").forEach(applyResponsiveTableLabels);
  } catch (err) {
    console.error("[JKFixHub Admin] View render error:", err);
    container.replaceChildren();
    const errBox = document.createElement("div");
    errBox.className = "admin-error-state";
    const h3 = document.createElement("h3");
    h3.textContent = "Could not load this section";
    const ep = document.createElement("p");
    ep.textContent = err?.message || "A connection error occurred while reading live data.";
    const retryBtn = document.createElement("button");
    retryBtn.type = "button";
    retryBtn.className = "admin-btn-primary";
    retryBtn.textContent = "Retry";
    retryBtn.onclick = () => renderActiveView({ forceRefresh: true });
    errBox.append(h3, ep, retryBtn);
    container.appendChild(errBox);
  }
}

// ----------------------------------------------------------------------------
// 1. COMMAND: Overview (Command Center)
// ----------------------------------------------------------------------------
async function renderOverviewView(container, options = {}) {
  const fetchOpts = { forceRefresh: Boolean(options?.forceRefresh) };
  const [stats, auditLogs, platformConfig, allRequests, deletionJobs, allWorkers, allReviews] = await Promise.all([
    getAdminOverviewStats(fetchOpts),
    getAdminAuditLogs(fetchOpts),
    getAdminPlatformConfig(),
    getAdminRequests(fetchOpts).catch(() => []),
    getAdminDeletionJobs(fetchOpts).catch(() => []),
    getAdminWorkers(fetchOpts).catch(() => []),
    getAdminReviews(fetchOpts).catch(() => [])
  ]);
  cachedPaletteWorkers = allWorkers;
  cachedPaletteRequests = allRequests;

  updateTopbarMaintenanceBadge(platformConfig);
  container.replaceChildren();

  const todayKey = getIstDateKey();
  const staleWaiting = allRequests.filter((r) => {
    if (String(r?.status || "") !== "Pending") return false;
    const d = parseDate(r?.createdAt || r?.submittedAt);
    return d && Math.floor((Date.now() - d.getTime()) / 3600000) >= 24;
  }).length;
  const openDeletes = deletionJobs.filter((j) => {
    const st = String(j?.status || j?.state || "pending").toLowerCase();
    return st === "pending" || st === "in_progress";
  }).length;
  const expiringAds = normalizeSponsorAds(platformConfig.sponsorAds).filter((ad) => {
    const sc = getScheduleStatus(ad, todayKey);
    return sc.status === "live" && sc.daysLeft !== null && sc.daysLeft <= 5;
  }).length;

  const header = document.createElement("div");
  header.className = "admin-view-header";
  const titleBox = document.createElement("div");
  titleBox.className = "admin-view-title";
  titleBox.append(
    Object.assign(document.createElement("h2"), { textContent: "Home" }),
    Object.assign(document.createElement("p"), { textContent: "See what needs attention today, check quick numbers, and jump straight to common tasks." })
  );
  header.appendChild(titleBox);
  appendAdminRefreshAction(header, () => renderOverviewView(container, { forceRefresh: true }));
  container.appendChild(header);

  const attHead = document.createElement("div");
  attHead.className = "admin-section-heading";
  attHead.appendChild(Object.assign(document.createElement("h3"), { textContent: "What needs attention today" }));
  container.appendChild(attHead);

  const numStat = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const openReportsCount = numStat(stats?.openReports);
  const totalWorkersCount = numStat(stats?.totalWorkers);
  const pendingWorkerVerifCount = numStat(stats?.pendingWorkerVerification);
  const totalCustomersCount = numStat(stats?.totalCustomers);
  const activeRequestsCount = numStat(stats?.activeRequests);
  const completedRequestsCount = numStat(stats?.completedRequests);

  const attGrid = document.createElement("div");
  attGrid.className = "admin-attention-grid-home";
  [
    {
      title: "Waiting 24h+ Bookings",
      count: staleWaiting,
      desc: staleWaiting > 0 ? "Send to another worker or follow up." : "All waiting bookings are fresh.",
      btn: "Check Bookings →",
      urgent: staleWaiting > 0,
      go: () => navigateToTab("requests", { chip: "stale", staleOnly: true })
    },
    {
      title: "Open Reports",
      count: openReportsCount,
      desc: openReportsCount > 0 ? "Safety reports waiting for your review." : "No open safety reports right now.",
      btn: "Open Reports →",
      urgent: openReportsCount > 0,
      go: () => navigateToTab("reports", { status: "pending" })
    },
    {
      title: "Delete Requests",
      count: openDeletes,
      desc: openDeletes > 0 ? "Follow the 3-step checklist to close them." : "Zero pending account deletions.",
      btn: "Open Queue →",
      urgent: openDeletes > 0,
      go: () => navigateToTab("deletion-queue", { status: "pending" })
    },
    {
      title: "Expiring Shop Ads",
      count: expiringAds,
      desc: expiringAds > 0 ? "Ads ending in 5 days or less — extend or message shop." : "All live shop ads have time left.",
      btn: "View Shop Ads →",
      urgent: expiringAds > 0,
      go: () => navigateToTab("sponsor-cards")
    }
  ].forEach((item) => {
    const card = document.createElement("div");
    card.className = `admin-attention-card${item.urgent ? " urgent" : ""}`;
    const head = document.createElement("div");
    head.className = "admin-attention-header";
    head.appendChild(Object.assign(document.createElement("span"), { className: "admin-attention-title", textContent: item.title }));
    const desc = document.createElement("div");
    desc.className = "admin-attention-desc";
    desc.textContent = item.desc;
    const footer = document.createElement("div");
    footer.className = "admin-attention-footer";
    const cnt = document.createElement("span");
    cnt.className = `admin-attention-count${item.urgent ? " warn" : ""}`;
    cnt.textContent = String(item.count);
    const goBtn = document.createElement("button");
    goBtn.type = "button";
    goBtn.className = "admin-table-btn";
    goBtn.textContent = item.btn;
    goBtn.onclick = item.go;
    footer.append(cnt, goBtn);
    card.append(head, desc, footer);
    attGrid.appendChild(card);
  });
  container.appendChild(attGrid);

  // V35 Lightweight Observed Pilot Metrics (0 extra Firestore reads, 0 public analytics writes)
  container.appendChild(
    buildAdminPilotMetricsCard(
      computePilotMetrics({
        requests: allRequests,
        openReports: openReportsCount,
        totalWorkers: totalWorkersCount,
        fetchCap: 100
      })
    )
  );

  const reviewCount = Array.isArray(allReviews) ? allReviews.length : 0;
  const ratedRevs = (allReviews || []).filter((r) => Number.isInteger(Number(r?.rating)) && Number(r?.rating) >= 1 && Number(r?.rating) <= 5);
  const avgRevStr = ratedRevs.length > 0
    ? (ratedRevs.reduce((acc, r) => acc + Number(r.rating), 0) / ratedRevs.length).toFixed(1)
    : "—";
  const lowRevCount = ratedRevs.filter((r) => Number(r.rating) <= 2 && String(r.status || "published") === "published").length;

  const kpiGrid = document.createElement("div");
  kpiGrid.className = "admin-home-kpi-grid";
  [
    { label: "Total Workers", value: totalWorkersCount, note: `${pendingWorkerVerifCount} waiting for approval` },
    { label: "Total Customers", value: totalCustomersCount, note: "Registered accounts" },
    { label: "Active Bookings", value: activeRequestsCount, note: "Waiting or accepted" },
    { label: "Done Bookings", value: completedRequestsCount, note: "Finished jobs" },
    {
      label: "Reviews",
      value: reviewCount,
      note: ratedRevs.length > 0 ? `${avgRevStr} ★ avg${lowRevCount > 0 ? ` · ${lowRevCount} low` : ""}` : "No ratings yet",
      go: () => navigateToTab("reviews")
    }
  ].forEach((k) => {
    const c = document.createElement(k.go ? "button" : "div");
    if (k.go) {
      c.type = "button";
      c.addEventListener("click", k.go);
    }
    c.className = `admin-home-kpi${k.go ? " is-clickable" : ""}`;
    c.append(
      Object.assign(document.createElement("div"), { className: "admin-home-kpi-label", textContent: k.label }),
      Object.assign(document.createElement("div"), { className: "admin-home-kpi-num", textContent: String(k.value) }),
      Object.assign(document.createElement("div"), { className: "admin-home-kpi-note", textContent: k.note })
    );
    kpiGrid.appendChild(c);
  });
  container.appendChild(kpiGrid);

  const quickPanel = document.createElement("section");
  quickPanel.className = "admin-control-card";
  quickPanel.id = "adminQuickActionsCard";
  quickPanel.appendChild(Object.assign(document.createElement("h3"), { textContent: "Quick Shortcuts" }));
  const qGrid = document.createElement("div");
  qGrid.className = "admin-quick-actions-grid";
  [
    { label: "Add Shop Ad", desc: "Show a local Shopian partner shop", go: () => navigateToTab("sponsor-cards") },
    { label: "Make Poster", desc: "Download QR poster, Status, or card", go: () => navigateToTab("poster-maker") },
    { label: "Send Notice", desc: "Publish a top bar or broadcast message", go: () => navigateToTab("announcements") },
    { label: "Check Bookings", desc: "Review waiting jobs & assign workers", go: () => navigateToTab("requests") }
  ].forEach((qa) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "admin-quick-action-tile";
    btn.append(
      Object.assign(document.createElement("strong"), { textContent: qa.label }),
      Object.assign(document.createElement("small"), { textContent: qa.desc })
    );
    btn.addEventListener("click", qa.go);
    qGrid.appendChild(btn);
  });
  quickPanel.appendChild(qGrid);
  container.appendChild(quickPanel);

  // Actionable Pilot Insights (0 extra reads)
  const liveAds = normalizeSponsorAds(platformConfig.sponsorAds);
  container.appendChild(
    buildPilotInsightsCard({
      workers: allWorkers,
      requests: allRequests,
      ads: liveAds,
      todayKey,
      onJump: (tab, opts) => navigateToTab(tab, opts || null)
    })
  );

  // Private Admin-Only JKFixHub Match Scoreboard + CR7 #7 Road to 1,000
  const activeWorkers = allWorkers.filter((w) => w.status === "active");
  const topWorker = [...activeWorkers].sort(
    (a, b) => (Number(b.verifiedWorkAverage ?? b.rating) || 0) - (Number(a.verifiedWorkAverage ?? a.rating) || 0)
  )[0];
  const liveAdsCount = liveAds.filter((ad) => getScheduleStatus(ad, todayKey).status === "live").length;
  container.appendChild(
    buildMatchScoreboard({
      bookings: allRequests.length,
      completed: stats.completedRequests,
      squad: activeWorkers.length,
      sponsors: liveAdsCount,
      motm: topWorker ? `${topWorker.name} (${topWorker.service || "Pro"})` : "No active worker yet",
      showToast,
      onRefresh: () => renderOverviewView(container, fetchOpts)
    })
  );

  const actHeading = document.createElement("div");
  actHeading.className = "admin-section-heading";
  actHeading.appendChild(Object.assign(document.createElement("h3"), { textContent: "Recent Activity" }));
  const actBtn = document.createElement("button");
  actBtn.type = "button";
  actBtn.className = "admin-btn-subtle";
  actBtn.textContent = "See All History →";
  actBtn.onclick = () => navigateToTab("audit");
  actHeading.appendChild(actBtn);
  container.appendChild(actHeading);

  if (auditLogs.length === 0) {
    const empty = document.createElement("div");
    empty.className = "admin-empty-state";
    empty.appendChild(Object.assign(document.createElement("p"), { textContent: "No recent admin actions yet." }));
    container.appendChild(empty);
  } else {
    const tableWrap = document.createElement("div");
    tableWrap.className = "admin-table-container";
    const table = document.createElement("table");
    table.className = "admin-table";
    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    ["When", "Action", "Item", "Status"].forEach((t) => hr.appendChild(Object.assign(document.createElement("th"), { textContent: t })));
    thead.appendChild(hr);
    table.appendChild(thead);
    const tbody = document.createElement("tbody");
    for (const log of auditLogs.slice(0, 6)) {
      const tr = document.createElement("tr");
      tr.appendChild(Object.assign(document.createElement("td"), { textContent: formatDateTime(log.timestamp) }));
      tr.appendChild(Object.assign(document.createElement("td"), { textContent: String(log.action || "UPDATE").replace(/_/g, " ") }));
      tr.appendChild(Object.assign(document.createElement("td"), { textContent: `${log.targetType || "item"}: ${log.targetId || "—"}` }));
      const tdRes = document.createElement("td");
      tdRes.appendChild(Object.assign(document.createElement("span"), {
        className: `admin-status-pill ${log.result === "success" ? "active" : "suspended"}`,
        textContent: log.result === "success" ? "Done" : "Issue"
      }));
      tr.appendChild(tdRes);
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    applyResponsiveTableLabels(table);
    tableWrap.appendChild(table);
    container.appendChild(tableWrap);
  }
}

// ----------------------------------------------------------------------------
// 2. OPERATIONS: Workers
// ----------------------------------------------------------------------------
async function renderWorkersView(container, options = {}) {
  const fetchOpts = { forceRefresh: Boolean(options?.forceRefresh) };
  const [workers, workerNotes, liveCfg] = await Promise.all([
    getAdminWorkers(fetchOpts),
    getAdminWorkerNotes(fetchOpts).catch(() => []),
    getAdminPlatformConfig().catch(() => null)
  ]);
  cachedPaletteWorkers = workers;
  const notesByWorkerId = new Map();
  for (const n of workerNotes || []) {
    notesByWorkerId.set(String(n.id), n);
  }
  let featuredIds = normalizeFeaturedWorkerIds(liveCfg?.featuredWorkerIds || []);
  const sponsoredMap = new Map(normalizeSponsoredWorkers(liveCfg?.sponsoredWorkers || []).map((s) => [String(s.workerUid), s]));
  const selectedIds = new Set();

  container.replaceChildren();

  const header = document.createElement("div");
  header.className = "admin-view-header";
  const titleBox = document.createElement("div");
  titleBox.className = "admin-view-title";
  titleBox.append(
    Object.assign(document.createElement("h2"), { textContent: "Workers" }),
    Object.assign(document.createElement("p"), { textContent: "Approve helpers, edit profiles, track warnings (0–3), pick Top Trusted pros, and share posters." })
  );
  header.appendChild(titleBox);
  appendAdminRefreshAction(header, () => renderWorkersView(container, { forceRefresh: true }));
  container.appendChild(header);

  const pillsBar = document.createElement("div");
  pillsBar.className = "admin-filter-pills";
  const quickPills = [
    { id: "all", label: "All" },
    { id: "pending", label: "Pending" },
    { id: "trusted", label: "Top Trusted" },
    { id: "sponsored", label: "Paid Top" },
    { id: "warnings", label: "Has Warnings" }
  ];

  const toolbar = document.createElement("div");
  toolbar.className = "admin-toolbar";
  const searchBox = document.createElement("div");
  searchBox.className = "admin-toolbar-search";
  const searchInput = document.createElement("input");
  searchInput.type = "search";
  searchInput.className = "admin-search-input";
  searchInput.placeholder = "Search by name, service, district, or worker ID...";
  searchInput.value = tabFilterState.workers.query || "";
  searchBox.appendChild(searchInput);

  const filtersBox = document.createElement("div");
  filtersBox.className = "admin-toolbar-filters";

  const svcListCfg = (liveCfg?.services || CORE_CATEGORIES.map((n) => ({ name: n, enabled: true }))).filter((s) => s.enabled !== false).map((s) => s.name);
  const svcSelect = document.createElement("select");
  svcSelect.className = "admin-select-input";
  svcSelect.setAttribute("aria-label", "Filter by service");
  svcSelect.appendChild(Object.assign(document.createElement("option"), { value: "all", textContent: "All Services" }));
  svcListCfg.forEach((s) => {
    const o = Object.assign(document.createElement("option"), { value: s, textContent: s });
    o.selected = (tabFilterState.workers.service || "all") === s;
    svcSelect.appendChild(o);
  });

  const distSelect = document.createElement("select");
  distSelect.className = "admin-select-input";
  distSelect.setAttribute("aria-label", "Filter by district");
  distSelect.appendChild(Object.assign(document.createElement("option"), { value: "all", textContent: "All Districts" }));
  JK_DISTRICTS.forEach((d) => {
    const o = Object.assign(document.createElement("option"), { value: d, textContent: d });
    o.selected = tabFilterState.workers.district === d;
    distSelect.appendChild(o);
  });

  const stSelect = document.createElement("select");
  stSelect.className = "admin-select-input";
  stSelect.setAttribute("aria-label", "Filter by status");
  [
    { val: "all", label: "All Statuses" },
    { val: "pending", label: "Waiting" },
    { val: "active", label: "Active" },
    { val: "suspended", label: "Paused" },
    { val: "rejected", label: "Declined" }
  ].forEach((opt) => {
    const o = Object.assign(document.createElement("option"), { value: opt.val, textContent: opt.label });
    o.selected = tabFilterState.workers.status === opt.val;
    stSelect.appendChild(o);
  });

  const sortSelect = document.createElement("select");
  sortSelect.className = "admin-select-input";
  sortSelect.setAttribute("aria-label", "Sort workers");
  [
    { val: "newest", label: "Sort: Newest" },
    { val: "rating", label: "Sort: Highest Rated" },
    { val: "rate", label: "Sort: Lowest Rate" },
    { val: "warnings", label: "Sort: Most Warnings" }
  ].forEach((opt) => {
    const o = Object.assign(document.createElement("option"), { value: opt.val, textContent: opt.label });
    o.selected = (tabFilterState.workers.sort || "newest") === opt.val;
    sortSelect.appendChild(o);
  });

  const resetBtn = document.createElement("button");
  resetBtn.type = "button"; resetBtn.className = "admin-btn-subtle"; resetBtn.textContent = "Reset";
  const exportWorkersBtn = document.createElement("button");
  exportWorkersBtn.type = "button"; exportWorkersBtn.id = "adminExportWorkersCsvBtn"; exportWorkersBtn.className = "admin-btn-subtle"; exportWorkersBtn.textContent = "Export CSV";

  filtersBox.append(svcSelect, distSelect, stSelect, sortSelect, resetBtn, exportWorkersBtn);
  toolbar.append(searchBox, filtersBox);
  container.append(pillsBar, toolbar);

  const bulkBar = document.createElement("div");
  bulkBar.className = "admin-bulk-bar"; bulkBar.id = "adminWorkersBulkBar"; bulkBar.hidden = true;
  const bulkLbl = document.createElement("span"); bulkLbl.className = "admin-bulk-bar-label";
  const bulkBtns = document.createElement("div"); bulkBtns.className = "admin-table-actions";
  const bulkApproveBtn = document.createElement("button"); bulkApproveBtn.type = "button"; bulkApproveBtn.className = "admin-btn-primary"; bulkApproveBtn.textContent = "Approve Selected";
  const bulkPauseBtn = document.createElement("button"); bulkPauseBtn.type = "button"; bulkPauseBtn.className = "admin-btn-danger"; bulkPauseBtn.textContent = "Pause Selected";
  const bulkCsvBtn = document.createElement("button"); bulkCsvBtn.type = "button"; bulkCsvBtn.className = "admin-btn-subtle"; bulkCsvBtn.textContent = "Download CSV";
  bulkBtns.append(bulkApproveBtn, bulkPauseBtn, bulkCsvBtn);
  bulkBar.append(bulkLbl, bulkBtns);
  container.appendChild(bulkBar);

  const tableWrap = document.createElement("div");
  tableWrap.className = "admin-table-container";
  container.appendChild(tableWrap);

  const getFilteredWorkers = () => {
    const q = (tabFilterState.workers.query || "").toLowerCase().trim();
    const vFilter = tabFilterState.workers.verification;
    const sFilter = tabFilterState.workers.status;
    const dFilter = tabFilterState.workers.district;
    const svFilter = tabFilterState.workers.service || "all";
    const pill = tabFilterState.workers.pill || "all";
    const sortBy = tabFilterState.workers.sort || "newest";

    const list = workers.filter((w) => {
      if (q) {
        const hay = `${w.id || ""} ${w.name || ""} ${w.service || ""} ${w.district || ""} ${w.area || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      const wVer = isWorkerOfficiallyVerified(w);
      if (vFilter === "verified" && !wVer) return false;
      if (vFilter === "pending" && wVer) return false;
      if (sFilter !== "all" && String(w.status || "").toLowerCase() !== sFilter.toLowerCase()) return false;
      if (dFilter !== "all" && String(w.district || "").toLowerCase() !== dFilter.toLowerCase()) return false;
      if (svFilter !== "all" && String(w.service || "").toLowerCase() !== svFilter.toLowerCase()) return false;
      if (pill === "pending" && wVer && w.status !== "pending") return false;
      if (pill === "trusted" && !featuredIds.includes(String(w.id))) return false;
      if (pill === "sponsored" && !sponsoredMap.has(String(w.id))) return false;
      if (pill === "warnings") {
        const nr = notesByWorkerId.get(String(w.id));
        if (!nr || !Number(nr.strikes)) return false;
      }
      return true;
    });

    return list.sort((a, b) => {
      if (sortBy === "rating") return (Number(b.verifiedWorkAverage ?? b.rating) || 0) - (Number(a.verifiedWorkAverage ?? a.rating) || 0);
      if (sortBy === "rate") {
        const ra = Number.isInteger(a.startingRateAmount) ? a.startingRateAmount : 999999;
        const rb = Number.isInteger(b.startingRateAmount) ? b.startingRateAmount : 999999;
        return ra - rb;
      }
      if (sortBy === "warnings") {
        return Number(notesByWorkerId.get(String(b.id))?.strikes || 0) - Number(notesByWorkerId.get(String(a.id))?.strikes || 0);
      }
      return (parseDate(b.createdAt)?.getTime() || 0) - (parseDate(a.createdAt)?.getTime() || 0);
    });
  };

  const syncBulkBar = () => {
    bulkBar.hidden = selectedIds.size === 0;
    bulkLbl.textContent = `${selectedIds.size} worker(s) selected`;
  };

  const exportWorkersCsv = (list, tag) => {
    downloadCsvFile(
      `jkfixhub-workers-${tag}-${new Date().toISOString().slice(0, 10)}.csv`,
      ["Worker ID", "Name", "Service", "District", "Experience", "Status", "Verified", "Rate Type", "Rate Amount", "Warnings"],
      list.map((w) => [
        w.id || "", w.name || "", w.service || "", w.district || "", w.experience || "",
        w.status || "", isWorkerOfficiallyVerified(w) ? "Verified" : "Waiting",
        w.startingRateType || "none", w.startingRateAmount ?? "", Number(notesByWorkerId.get(String(w.id))?.strikes || 0)
      ])
    );
  };

  exportWorkersBtn.addEventListener("click", () => exportWorkersCsv(getFilteredWorkers(), "filtered"));
  bulkCsvBtn.addEventListener("click", () => exportWorkersCsv(workers.filter((w) => selectedIds.has(String(w.id))), "selected"));

  bulkApproveBtn.addEventListener("click", () => {
    const targets = workers.filter((w) => selectedIds.has(String(w.id)));
    showConfirmModal({
      title: "Approve Selected Workers",
      body: `Approve ${targets.length} selected worker(s)? They will appear in search right away.`,
      confirmText: `Approve ${targets.length}`,
      onConfirm: async () => {
        let ok = 0;
        for (const w of targets) {
          const res = await updateAdminWorkerStatus(w.id, { isVerified: true, status: "active" }, currentAdmin.uid, { reason: "Bulk approved" });
          if (res.success) { w.isVerified = true; w.status = "active"; if (res.workerVerification) w.workerVerification = res.workerVerification; ok++; }
        }
        selectedIds.clear();
        showToast(`Approved ${ok} worker(s).`);
        renderTable();
      }
    });
  });

  bulkPauseBtn.addEventListener("click", () => {
    const targets = workers.filter((w) => selectedIds.has(String(w.id)));
    showConfirmModal({
      title: "Pause Selected Workers",
      body: `Pause ${targets.length} selected worker(s)? They will be hidden from search until restored.`,
      confirmText: `Pause ${targets.length}`,
      onConfirm: async () => {
        let ok = 0;
        for (const w of targets) {
          const res = await updateAdminWorkerStatus(w.id, { status: "suspended" }, currentAdmin.uid, { reason: "Bulk paused" });
          if (res.success) { w.status = "suspended"; ok++; }
        }
        selectedIds.clear();
        showToast(`Paused ${ok} worker(s).`);
        renderTable();
      }
    });
  });

  const openWorkerDrawer = (w, initialTab = "profile") => {
    const wId = String(w.id);
    openSideDrawer({
      title: w.name || "Worker Profile",
      subtitle: `${w.service || "Local Service"} · ${w.district || "J&K"} · ID: ${wId.slice(0, 12)}`,
      tabs: [
        { id: "profile", label: "Profile" },
        { id: "notes", label: "Notes & Warnings" },
        { id: "share", label: "Share & Promote" }
      ],
      initialTabId: initialTab,
      renderContent: (body, tabId) => {
        if (tabId === "profile") {
          const cfg = liveCfg;
          const svcList = (cfg?.services || CORE_CATEGORIES.map((name) => ({ name, enabled: true }))).filter((s) => s.enabled !== false);
          const distList = (cfg?.districts || JK_DISTRICTS.map((name) => ({ name, enabled: true }))).filter((d) => d.enabled !== false);
          const rateNorm = normalizeStartingRateFields(w);

          const statusRow = document.createElement("div"); statusRow.className = "admin-table-actions";
          statusRow.appendChild(Object.assign(document.createElement("span"), {
            className: `admin-status-pill ${w.status || "pending"}`,
            textContent: w.status === "active" ? "Active" : w.status === "suspended" ? "Paused" : w.status === "rejected" ? "Declined" : "Waiting"
          }));

          if (!isWorkerOfficiallyVerified(w) || w.status === "pending") {
            const appBtn = Object.assign(document.createElement("button"), { type: "button", className: "admin-btn-primary", textContent: "Approve Worker" });
            appBtn.onclick = async () => {
              const res = await updateAdminWorkerStatus(w.id, { isVerified: true, status: "active" }, currentAdmin.uid, { reason: "Approved in drawer" });
              if (res.success) { w.isVerified = true; w.status = "active"; if (res.workerVerification) w.workerVerification = res.workerVerification; const ac = workers.filter((x) => x.status === "active").length; if ([10, 25, 50, 100].includes(ac)) triggerSiuuuCelebration(`${ac} Active Workers!`, { showToast }); else showToast(`${w.name} approved!`); renderTable(); openWorkerDrawer(w, "profile"); }
            };
            statusRow.appendChild(appBtn);
          } else if (w.status === "active") {
            const pauseBtn = Object.assign(document.createElement("button"), { type: "button", className: "admin-btn-danger", textContent: "Pause Worker" });
            pauseBtn.onclick = () => showConfirmModal({
              title: "Pause Worker", body: `Hide ${w.name} from search results?`, confirmText: "Pause Worker",
              onConfirm: async () => {
                const res = await updateAdminWorkerStatus(w.id, { status: "suspended" }, currentAdmin.uid, { reason: "Paused in drawer" });
                if (res.success) { w.status = "suspended"; showToast("Worker paused."); renderTable(); openWorkerDrawer(w, "profile"); }
              }
            });
            statusRow.appendChild(pauseBtn);
          } else {
            const restBtn = Object.assign(document.createElement("button"), { type: "button", className: "admin-btn-primary", textContent: "Restore Active" });
            restBtn.onclick = async () => {
              const res = await updateAdminWorkerStatus(w.id, { status: "active" }, currentAdmin.uid, { reason: "Restored in drawer" });
              if (res.success) { w.status = "active"; showToast("Worker restored."); renderTable(); openWorkerDrawer(w, "profile"); }
            };
            statusRow.appendChild(restBtn);
          }

          const isPinned = featuredIds.includes(wId);
          const pinBtn = Object.assign(document.createElement("button"), { type: "button", className: `admin-btn-subtle${isPinned ? " active" : ""}`, textContent: isPinned ? "★ Top Trusted" : "☆ Pin Top Trusted" });
          pinBtn.onclick = async () => {
            const nextIds = isPinned ? featuredIds.filter((id) => id !== wId) : [...featuredIds, wId];
            if (nextIds.length > MAX_FEATURED_WORKERS) { showToast(`Max ${MAX_FEATURED_WORKERS} allowed.`); return; }
            const res = await updateAdminPlatformConfig({ featuredWorkerIds: nextIds }, currentAdmin.uid, { actionType: isPinned ? "WORKER_UNPINNED" : "WORKER_PINNED", summary: wId });
            if (res.success) { featuredIds = nextIds; showToast(isPinned ? "Removed from Top Trusted." : "Added to Top Trusted!"); renderTable(); openWorkerDrawer(w, "profile"); }
          };
          statusRow.appendChild(pinBtn);
          body.appendChild(statusRow);

          const form = document.createElement("div"); form.className = "admin-edit-form-grid";
          const mkF = (id, lblTxt, el, full = false) => {
            const g = document.createElement("div"); g.className = full ? "admin-form-group full-span" : "admin-form-group";
            el.id = id;
            g.append(Object.assign(document.createElement("label"), { htmlFor: id, textContent: lblTxt }), el);
            form.appendChild(g);
          };
          const nameIn = Object.assign(document.createElement("input"), { type: "text", maxLength: 80, value: w.name || "" });
          mkF("dwName", "Full Name", nameIn, true);
          const svcSel = Object.assign(document.createElement("select"), { className: "admin-select-input" });
          svcList.forEach((s) => { const o = Object.assign(document.createElement("option"), { value: s.name, textContent: s.name }); o.selected = s.name === w.service; svcSel.appendChild(o); });
          mkF("dwSvc", "Service", svcSel);
          const distSel = Object.assign(document.createElement("select"), { className: "admin-select-input" });
          distList.forEach((d) => { const o = Object.assign(document.createElement("option"), { value: d.name, textContent: d.name }); o.selected = d.name === w.district; distSel.appendChild(o); });
          mkF("dwDist", "District", distSel);
          const areaIn = Object.assign(document.createElement("input"), { type: "text", maxLength: 80, value: w.area || "" });
          mkF("dwArea", "Area / Locality", areaIn);
          const expIn = Object.assign(document.createElement("input"), { type: "text", maxLength: 60, value: w.experience || "1 year" });
          mkF("dwExp", "Experience", expIn);
          const rtSel = Object.assign(document.createElement("select"), { className: "admin-select-input" });
          [{ v: "none", l: "Quote on chat" }, { v: "free_estimate", l: "Free estimate" }, { v: "visit_fee", l: "Visit fee (₹)" }, { v: "starting_at", l: "Starts at (₹)" }].forEach((r) => {
            const o = Object.assign(document.createElement("option"), { value: r.v, textContent: r.l }); o.selected = r.v === rateNorm.startingRateType; rtSel.appendChild(o);
          });
          mkF("dwRateType", "Starting Price Type", rtSel);
          const amtIn = Object.assign(document.createElement("input"), { type: "number", step: "1", value: rateNorm.startingRateAmount ?? "" });
          const syncAmt = () => { amtIn.disabled = !["visit_fee", "starting_at"].includes(rtSel.value); if (amtIn.disabled) amtIn.value = ""; };
          syncAmt(); rtSel.addEventListener("change", syncAmt);
          mkF("dwRateAmt", "Amount (₹)", amtIn);
          const bioIn = Object.assign(document.createElement("textarea"), { rows: 3, maxLength: 400, value: w.bio || "" });
          mkF("dwBio", "Short Bio / About", bioIn, true);

          const saveErr = Object.assign(document.createElement("div"), { className: "admin-edit-form-error", hidden: true });
          const saveBtn = Object.assign(document.createElement("button"), { type: "button", className: "admin-btn-primary", textContent: "Save Profile Changes" });
          saveBtn.onclick = async () => {
            saveErr.hidden = true;
            if (!validatePersonName(nameIn.value.trim())) { saveErr.textContent = "Enter a valid name (2–80 chars)."; saveErr.hidden = false; return; }
            const rc = validateStartingRate(rtSel.value, amtIn.value, { minStartingRate: cfg?.minStartingRate, maxStartingRate: cfg?.maxStartingRate });
            if (!rc.valid) { saveErr.textContent = rc.error; saveErr.hidden = false; return; }
            const res = await updateAdminWorkerProfile(w.id, { name: nameIn.value.trim(), service: svcSel.value, district: distSel.value, experience: expIn.value.trim() || "1 year", startingRateType: rc.type, startingRateAmount: rc.amount }, currentAdmin.uid);
            if (!res.success) { saveErr.textContent = res.error || "Save failed."; saveErr.hidden = false; return; }
            Object.assign(w, res.profile);
            showToast(`Saved changes for ${w.name}.`);
            renderTable();
          };
          body.append(form, saveErr, saveBtn);
        } else if (tabId === "notes") {
          const existing = notesByWorkerId.get(wId) || { note: "", strikes: 0, lastReason: "" };
          const info = Object.assign(document.createElement("div"), { className: "admin-spark-note-banner", textContent: "Private admin-only notes. Workers and customers can never see these." });
          const warnBox = Object.assign(document.createElement("div"), { className: "admin-alert-banner", textContent: "3/3 warnings reached — consider pausing this worker from the Profile tab.", hidden: Number(existing.strikes || 0) < 3 });
          const sSel = Object.assign(document.createElement("select"), { id: "dwStrikeSel", className: "admin-select-input" });
          [{ v: 0, l: "0 / 3 — Clean record" }, { v: 1, l: "1 / 3 — First warning" }, { v: 2, l: "2 / 3 — Second warning" }, { v: 3, l: "3 / 3 — Final warning (review pause)" }].forEach((o) => {
            const opt = Object.assign(document.createElement("option"), { value: String(o.v), textContent: o.l }); opt.selected = Number(existing.strikes || 0) === o.v; sSel.appendChild(opt);
          });
          sSel.addEventListener("change", () => { warnBox.hidden = Number(sSel.value) < 3; });
          const rIn = Object.assign(document.createElement("input"), { id: "dwStrikeReason", type: "text", maxLength: 400, placeholder: "e.g., Missed confirmed booking", value: existing.lastReason || "" });
          const nArea = Object.assign(document.createElement("textarea"), { id: "dwPrivateNote", rows: 5, maxLength: 2000, placeholder: "Private staff notes, phone checks, complaints...", value: existing.note || "" });
          const g1 = Object.assign(document.createElement("div"), { className: "admin-form-group" }); g1.append(Object.assign(document.createElement("label"), { htmlFor: "dwStrikeSel", textContent: "Warnings (0–3)" }), sSel);
          const g2 = Object.assign(document.createElement("div"), { className: "admin-form-group" }); g2.append(Object.assign(document.createElement("label"), { htmlFor: "dwStrikeReason", textContent: "Reason" }), rIn);
          const g3 = Object.assign(document.createElement("div"), { className: "admin-form-group" }); g3.append(Object.assign(document.createElement("label"), { htmlFor: "dwPrivateNote", textContent: "Private Note" }), nArea);
          const saveNoteBtn = Object.assign(document.createElement("button"), { type: "button", className: "admin-btn-primary", textContent: "Save Notes & Warnings" });
          saveNoteBtn.onclick = async () => {
            const res = await upsertAdminWorkerNote(w.id, { note: nArea.value.trim(), strikes: Number(sSel.value), lastReason: rIn.value.trim() }, currentAdmin.uid);
            if (!res.success) { showToast(res.error || "Could not save note."); return; }
            notesByWorkerId.set(wId, res.record);
            showToast("Notes & warnings saved.");
            renderTable();
          };
          body.append(info, warnBox, g1, g2, g3, saveNoteBtn);
        } else {
          const shareUrl = buildWorkerProfileUrl(w.id) || "";
          const rateTxt = formatStartingRate(w, { includeNoneLabel: true });
          const templates = {
            customer: buildWorkerShareMessageText(w) || `Check ${w.name} on JKFixHub: ${shareUrl}`,
            welcome: `Assalam-o-Alaikum ${w.name || "ji"},\nAapka profile JKFixHub par live ho gaya hai! (${w.service || "Service"} · ${w.district || "Shopian"})\nApna link customers ko share karein: ${shareUrl}`,
            status: `Need a trusted ${w.service || "helper"} in ${w.district || "Shopian"}?\n${w.name} (${rateTxt})\nDirect request bhejein: ${shareUrl}`
          };
          const urlRow = document.createElement("div"); urlRow.className = "admin-table-actions";
          const copyLinkBtn = Object.assign(document.createElement("button"), { type: "button", className: "admin-btn-primary", textContent: "Copy Profile Link" });
          copyLinkBtn.onclick = async () => { const ok = await copyTextSafely(shareUrl); showToast(ok ? "Profile link copied!" : shareUrl); };
          const posterBtn = Object.assign(document.createElement("button"), { type: "button", id: "dwOpenPosterMakerBtn", className: "admin-btn-subtle", textContent: "Open in Poster Maker" });
          posterBtn.onclick = () => {
            closeSideDrawer();
            openPosterMaker({ targetType: "worker", workerId: wId, title: w.name || "Verified Technician", subtitle: `${w.service || "Local Service"} · ${w.district || "Shopian"}`, offerPill: formatStartingRate(w) || "", badge: `${w.district || "Shopian"} · Trusted Pro`, url: shareUrl });
          };
          const slotBtn = Object.assign(document.createElement("button"), { type: "button", className: "admin-btn-subtle", textContent: "Paid Top Slot" });
          slotBtn.onclick = () => { closeSideDrawer(); navigateToTab("sponsored-slots"); };
          urlRow.append(copyLinkBtn, posterBtn, slotBtn);

          const tmplTitle = Object.assign(document.createElement("div"), { className: "admin-detail-label", textContent: "WhatsApp Templates (edit before copying)" });
          const tmplBtns = document.createElement("div"); tmplBtns.className = "admin-wa-template-btns";
          const tmplArea = Object.assign(document.createElement("textarea"), { className: "admin-template-preview", id: "dwWaTemplatePreview", value: templates.customer });
          [{ id: "customer", lbl: "Customer Share" }, { id: "welcome", lbl: "Welcome Worker" }, { id: "status", lbl: "Status Caption" }].forEach((t, idx) => {
            const b = Object.assign(document.createElement("button"), { type: "button", className: `admin-pill-btn${idx === 0 ? " active" : ""}`, textContent: t.lbl });
            b.onclick = () => { tmplBtns.querySelectorAll(".admin-pill-btn").forEach((x) => x.classList.remove("active")); b.classList.add("active"); tmplArea.value = templates[t.id]; };
            tmplBtns.appendChild(b);
          });
          const copyMsgBtn = Object.assign(document.createElement("button"), { type: "button", className: "admin-btn-primary", textContent: "Copy WhatsApp Message" });
          copyMsgBtn.onclick = async () => { const ok = await copyTextSafely(tmplArea.value); showToast(ok ? "WhatsApp message copied!" : "Copy failed."); };
          body.append(urlRow, tmplTitle, tmplBtns, tmplArea, copyMsgBtn);
        }
      }
    });
  };

  const renderTable = () => {
    pillsBar.querySelectorAll(".admin-pill-btn").forEach((b) => b.classList.toggle("active", b.dataset.pill === (tabFilterState.workers.pill || "all")));
    syncBulkBar();
    tableWrap.replaceChildren();
    const filtered = getFilteredWorkers();

    if (filtered.length === 0) {
      const empty = document.createElement("div"); empty.className = "admin-empty-state";
      empty.append(Object.assign(document.createElement("h3"), { textContent: "No workers match" }), Object.assign(document.createElement("p"), { textContent: "Try clearing filters or changing your search." }));
      tableWrap.appendChild(empty); return;
    }

    const table = document.createElement("table"); table.className = "admin-table";
    const thead = document.createElement("thead"); const hr = document.createElement("tr");
    const thChk = Object.assign(document.createElement("th"), { className: "admin-row-check-cell" });
    const allChk = Object.assign(document.createElement("input"), { type: "checkbox", className: "admin-row-select-chk" });
    allChk.setAttribute("aria-label", "Select all visible workers");
    allChk.checked = filtered.length > 0 && filtered.every((w) => selectedIds.has(String(w.id)));
    allChk.onchange = () => { if (allChk.checked) filtered.forEach((w) => selectedIds.add(String(w.id))); else filtered.forEach((w) => selectedIds.delete(String(w.id))); renderTable(); };
    thChk.appendChild(allChk); hr.appendChild(thChk);
    ["Worker", "Service", "District", "Rating", "Status", "Actions"].forEach((txt) => hr.appendChild(Object.assign(document.createElement("th"), { textContent: txt })));
    thead.appendChild(hr); table.appendChild(thead);

    const tbody = document.createElement("tbody");
    for (const w of filtered) {
      const wId = String(w.id);
      const row = document.createElement("tr");
      const tdChk = Object.assign(document.createElement("td"), { className: "admin-row-check-cell" });
      const chk = Object.assign(document.createElement("input"), { type: "checkbox", className: "admin-row-select-chk", checked: selectedIds.has(wId) });
      chk.setAttribute("aria-label", `Select ${w.name || wId}`);
      chk.onchange = () => { if (chk.checked) selectedIds.add(wId); else selectedIds.delete(wId); syncBulkBar(); };
      tdChk.appendChild(chk); row.appendChild(tdChk);

      const wVerified = isWorkerOfficiallyVerified(w);
      const tdName = document.createElement("td");
      const nameWrap = Object.assign(document.createElement("div"), { className: "admin-identity-cell" });
      nameWrap.appendChild(Object.assign(document.createElement("strong"), { textContent: w.name || "Worker" }));
      if (wVerified) nameWrap.appendChild(createVerifiedWorkerBadge({ compact: true }));
      if (featuredIds.includes(wId)) nameWrap.appendChild(Object.assign(document.createElement("span"), { className: "admin-status-pill active admin-featured-pill", textContent: "Top Trusted" }));
      if (sponsoredMap.has(wId)) nameWrap.appendChild(Object.assign(document.createElement("span"), { className: "admin-status-pill sponsored", textContent: "Paid Top" }));
      const nr = notesByWorkerId.get(wId);
      if (nr && Number(nr.strikes) > 0) nameWrap.appendChild(Object.assign(document.createElement("span"), { className: `admin-status-pill ${nr.strikes >= 3 ? "suspended" : "pending"} admin-strike-pill`, textContent: `⚠ ${nr.strikes}/3` }));
      tdName.appendChild(nameWrap);
      const rateLbl = formatStartingRate(w);
      if (rateLbl) tdName.appendChild(Object.assign(document.createElement("div"), { className: "admin-cell-sub", textContent: rateLbl }));
      row.appendChild(tdName);

      row.appendChild(Object.assign(document.createElement("td"), { textContent: w.service || "—" }));
      row.appendChild(Object.assign(document.createElement("td"), { textContent: w.district || "—" }));
      const rNum = Number(w.verifiedWorkAverage ?? w.rating); const rCnt = Number(w.verifiedWorkCount ?? w.reviewCount ?? 0);
      row.appendChild(Object.assign(document.createElement("td"), { textContent: rCnt > 0 && !Number.isNaN(rNum) ? `★ ${rNum.toFixed(1)} (${rCnt})` : "New" }));

      const tdStat = document.createElement("td");
      tdStat.appendChild(Object.assign(document.createElement("span"), {
        className: `admin-status-pill ${w.status || "pending"}`,
        textContent: w.status === "active" ? "Active" : w.status === "suspended" ? "Paused" : w.status === "rejected" ? "Declined" : "Waiting"
      }));
      row.appendChild(tdStat);

      const tdAct = document.createElement("td"); const box = Object.assign(document.createElement("div"), { className: "admin-table-actions" });
      const openBtn = Object.assign(document.createElement("button"), { type: "button", className: "admin-table-btn", textContent: "Open" });
      openBtn.onclick = () => openWorkerDrawer(w, "profile");
      const isPinned = featuredIds.includes(wId);
      const more = buildRowMoreMenu([
        (!wVerified || w.status === "pending")
          ? { label: "Approve Worker", onClick: async () => { const res = await updateAdminWorkerStatus(w.id, { isVerified: true, status: "active" }, currentAdmin.uid, { reason: "Approved from list" }); if (res.success) { w.isVerified = true; w.status = "active"; showToast(`${w.name} approved!`); renderTable(); } } }
          : (w.status === "active"
            ? { label: "Pause Worker", onClick: () => showConfirmModal({ title: "Pause Worker", body: `Hide ${w.name} from search?`, confirmText: "Pause", onConfirm: async () => { const res = await updateAdminWorkerStatus(w.id, { status: "suspended" }, currentAdmin.uid, { reason: "Paused from list" }); if (res.success) { w.status = "suspended"; showToast("Worker paused."); renderTable(); } } }) }
            : { label: "Restore Active", onClick: async () => { const res = await updateAdminWorkerStatus(w.id, { status: "active" }, currentAdmin.uid, { reason: "Restored from list" }); if (res.success) { w.status = "active"; showToast("Worker restored."); renderTable(); } } }),
        { label: "Notes & Warnings", onClick: () => openWorkerDrawer(w, "notes") },
        { label: "Share & WhatsApp", onClick: () => openWorkerDrawer(w, "share") },
        { label: isPinned ? "Remove Top Trusted" : "Make Top Trusted", onClick: async () => { const nextIds = isPinned ? featuredIds.filter((id) => id !== wId) : [...featuredIds, wId]; if (nextIds.length > MAX_FEATURED_WORKERS) { showToast(`Max ${MAX_FEATURED_WORKERS} allowed.`); return; } const res = await updateAdminPlatformConfig({ featuredWorkerIds: nextIds }, currentAdmin.uid, { actionType: isPinned ? "WORKER_UNPINNED" : "WORKER_PINNED", summary: wId }); if (res.success) { featuredIds = nextIds; showToast("Updated Top Trusted."); renderTable(); } } },
        { label: "Open in Poster Maker", onClick: () => openPosterMaker({ targetType: "worker", workerId: wId, title: w.name || "Verified Technician", subtitle: `${w.service || "Local Service"} · ${w.district || "Shopian"}`, offerPill: formatStartingRate(w) || "", badge: `${w.district || "Shopian"} · Trusted Pro`, url: buildWorkerProfileUrl(wId) || "" }) },
        { label: "Delete Worker", danger: true, onClick: () => showConfirmModal({ title: "Delete Worker Permanently", body: `Remove "${w.name || wId}" permanently? This cannot be undone.`, confirmText: "Delete Permanently", onConfirm: async () => { const res = await deleteAdminWorker(w.id, currentAdmin.uid, "Deleted by admin"); if (res.success) { const idx = workers.findIndex((x) => x.id === w.id); if (idx >= 0) workers.splice(idx, 1); showToast("Worker deleted."); renderTable(); } } }) }
      ]);
      box.append(openBtn, more); tdAct.appendChild(box); row.appendChild(tdAct);
      tbody.appendChild(row);
    }

    table.appendChild(tbody); applyResponsiveTableLabels(table); tableWrap.appendChild(table);
  };

  quickPills.forEach((pd) => {
    const b = Object.assign(document.createElement("button"), { type: "button", className: "admin-pill-btn", textContent: pd.label });
    b.dataset.pill = pd.id;
    b.addEventListener("click", () => { tabFilterState.workers.pill = pd.id; tabFilterState.workers.verification = "all"; renderTable(); });
    pillsBar.appendChild(b);
  });
  searchInput.addEventListener("input", (e) => { tabFilterState.workers.query = e.target.value; renderTable(); });
  svcSelect.addEventListener("change", (e) => { tabFilterState.workers.service = e.target.value; renderTable(); });
  distSelect.addEventListener("change", (e) => { tabFilterState.workers.district = e.target.value; renderTable(); });
  stSelect.addEventListener("change", (e) => { tabFilterState.workers.status = e.target.value; renderTable(); });
  sortSelect.addEventListener("change", (e) => { tabFilterState.workers.sort = e.target.value; renderTable(); });
  resetBtn.addEventListener("click", () => {
    tabFilterState.workers = { query: "", status: "all", verification: "all", district: "all", service: "all", pill: "all", sort: "newest" };
    searchInput.value = ""; svcSelect.value = "all"; distSelect.value = "all"; stSelect.value = "all"; sortSelect.value = "newest";
    renderTable();
  });

  renderTable();

  if (pendingOpenWorkerId) {
    const target = workers.find((x) => String(x.id) === String(pendingOpenWorkerId));
    pendingOpenWorkerId = null;
    if (target) openWorkerDrawer(target, "notes");
  }
}

// ----------------------------------------------------------------------------
// 3. OPERATIONS: Customers
// ----------------------------------------------------------------------------
async function renderCustomersView(container, options = {}) {
  let customers = await getAdminCustomers({ forceRefresh: Boolean(options?.forceRefresh) });
  container.replaceChildren();

  // Header
  const header = document.createElement("div");
  header.className = "admin-view-header";
  const titleBox = document.createElement("div");
  titleBox.className = "admin-view-title";
  const h2 = document.createElement("h2");
  h2.textContent = "Customer Accounts";
  const p = document.createElement("p");
  p.textContent = "View customer accounts, contact details, email verification, and account status.";
  titleBox.appendChild(h2);
  titleBox.appendChild(p);
  header.appendChild(titleBox);
  appendAdminRefreshAction(header, () => renderCustomersView(container, { forceRefresh: true }));
  container.appendChild(header);

  // Toolbar
  const toolbar = document.createElement("div");
  toolbar.className = "admin-toolbar";

  const searchBox = document.createElement("div");
  searchBox.className = "admin-toolbar-search";
  const searchInput = document.createElement("input");
  searchInput.type = "search";
  searchInput.className = "admin-search-input";
  searchInput.placeholder = "Search customers by name, phone, email, district, or UID...";
  searchInput.value = tabFilterState.customers.query || "";
  searchBox.appendChild(searchInput);

  const filtersBox = document.createElement("div");
  filtersBox.className = "admin-toolbar-filters";

  const statusSelect = document.createElement("select");
  statusSelect.className = "admin-select-input";
  statusSelect.setAttribute("aria-label", "Filter customers by account status");
  [
    { val: "all", label: "All Account Statuses" },
    { val: "active", label: "Active Only" },
    { val: "suspended", label: "Suspended Only" }
  ].forEach((opt) => {
    const o = document.createElement("option");
    o.value = opt.val;
    o.textContent = opt.label;
    o.selected = (tabFilterState.customers.status || "all") === opt.val;
    statusSelect.appendChild(o);
  });

  const verSelect = document.createElement("select");
  verSelect.className = "admin-select-input";
  [
    { val: "all", label: "All Email Statuses" },
    { val: "verified", label: "Email Confirmed" },
    { val: "unverified", label: "Email Unconfirmed" }
  ].forEach((opt) => {
    const o = document.createElement("option");
    o.value = opt.val;
    o.textContent = opt.label;
    o.selected = tabFilterState.customers.verification === opt.val;
    verSelect.appendChild(o);
  });

  const distSelect = document.createElement("select");
  distSelect.className = "admin-select-input";
  const allDistOpt = document.createElement("option");
  allDistOpt.value = "all";
  allDistOpt.textContent = "All Districts";
  distSelect.appendChild(allDistOpt);
  JK_DISTRICTS.forEach((d) => {
    const o = document.createElement("option");
    o.value = d;
    o.textContent = d;
    o.selected = tabFilterState.customers.district === d;
    distSelect.appendChild(o);
  });

  const resetBtn = document.createElement("button");
  resetBtn.type = "button";
  resetBtn.className = "admin-btn-subtle";
  resetBtn.textContent = "Reset";

  const exportCustBtn = document.createElement("button");
  exportCustBtn.type = "button";
  exportCustBtn.id = "adminExportCustomersCsvBtn";
  exportCustBtn.className = "admin-btn-subtle";
  exportCustBtn.textContent = "Export CSV";

  filtersBox.appendChild(statusSelect);
  filtersBox.appendChild(verSelect);
  filtersBox.appendChild(distSelect);
  filtersBox.appendChild(resetBtn);
  filtersBox.appendChild(exportCustBtn);

  toolbar.appendChild(searchBox);
  toolbar.appendChild(filtersBox);
  container.appendChild(toolbar);

  const tableWrap = document.createElement("div");
  tableWrap.className = "admin-table-container";
  container.appendChild(tableWrap);

  const getFilteredCustomers = () => {
    const q = (tabFilterState.customers.query || "").toLowerCase().trim();
    const sFilter = tabFilterState.customers.status || "all";
    const vFilter = tabFilterState.customers.verification;
    const dFilter = tabFilterState.customers.district;

    return customers.filter((c) => {
      const accStatus = c.status || "active";
      if (q) {
        const uidMatch = String(c.uid || c.id || "").toLowerCase().includes(q);
        const nameMatch = String(c.name || "").toLowerCase().includes(q);
        const phoneMatch = String(c.phone || "").toLowerCase().includes(q);
        const emailMatch = String(c.email || "").toLowerCase().includes(q);
        const distMatch = String(c.district || "").toLowerCase().includes(q);
        if (!uidMatch && !nameMatch && !phoneMatch && !emailMatch && !distMatch) return false;
      }
      if (sFilter !== "all" && accStatus !== sFilter) return false;
      if (vFilter === "verified" && !c.emailVerified) return false;
      if (vFilter === "unverified" && Boolean(c.emailVerified)) return false;
      if (dFilter !== "all" && String(c.district || "").toLowerCase() !== dFilter.toLowerCase()) return false;
      return true;
    });
  };

  exportCustBtn.addEventListener("click", () => {
    const list = getFilteredCustomers();
    downloadCsvFile(
      `jkfixhub-customers-${new Date().toISOString().slice(0, 10)}.csv`,
      ["Customer UID", "Name", "Email", "Phone", "District", "Locality", "Status", "Email Verified", "Joined Date"],
      list.map((c) => [
        c.uid || c.id || "",
        c.name || "",
        c.email || "",
        c.phone || "",
        c.district || "",
        c.locality || c.location || "",
        c.status || "active",
        c.emailVerified ? "Yes" : "No",
        c.createdAt || ""
      ])
    );
  });

  const renderTable = () => {
    tableWrap.replaceChildren();

    const filtered = getFilteredCustomers();

    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "admin-empty-state";
      const h3 = document.createElement("h3");
      h3.textContent = "No customer accounts found";
      const sub = document.createElement("p");
      sub.textContent = "No registered customers match the specified criteria.";
      empty.appendChild(h3);
      empty.appendChild(sub);
      tableWrap.appendChild(empty);
      return;
    }

    const table = document.createElement("table");
    table.className = "admin-table";

    const thead = document.createElement("thead");
    const headRow = document.createElement("tr");
    ["Customer", "Contact Details", "District", "Account Status", "Email Confirmed", "Joined Date", "Actions"].forEach((txt) => {
      const th = document.createElement("th");
      th.textContent = txt;
      headRow.appendChild(th);
    });
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    for (const c of filtered) {
      const accStatus = c.status || "active";
      const row = document.createElement("tr");

      const tdName = document.createElement("td");
      const cvNorm = normalizeCustomerVerification(c);
      const cNameWrap = document.createElement("div");
      cNameWrap.className = "admin-identity-cell";
      const cNameTxt = document.createElement("span");
      cNameTxt.textContent = String(c.name || "Customer");
      cNameWrap.appendChild(cNameTxt);
      if (cvNorm.status === "Verified") {
        cNameWrap.appendChild(createVerifiedCustomerBadge({ compact: true }));
      }
      tdName.appendChild(cNameWrap);
      tdName.title = String(c.uid || c.id);
      row.appendChild(tdName);

      const tdContact = document.createElement("td");
      tdContact.textContent = [c.email, c.phone].filter(Boolean).join(" · ") || "—";
      row.appendChild(tdContact);

      const tdDist = document.createElement("td");
      tdDist.textContent = String(c.district || "—");
      row.appendChild(tdDist);

      const tdStatus = document.createElement("td");
      const statusPill = document.createElement("span");
      statusPill.className = `admin-status-pill ${accStatus === "suspended" ? "suspended" : "active"}`;
      statusPill.textContent = accStatus === "suspended" ? "Suspended" : "Active";
      tdStatus.appendChild(statusPill);
      row.appendChild(tdStatus);

      const tdVer = document.createElement("td");
      const verPill = document.createElement("span");
      verPill.className = `admin-status-pill ${c.emailVerified ? "verified" : "pending"}`;
      verPill.textContent = c.emailVerified ? "Confirmed" : "Unconfirmed";
      tdVer.appendChild(verPill);
      row.appendChild(tdVer);

      const tdDate = document.createElement("td");
      tdDate.textContent = formatDateOnly(c.createdAt);
      row.appendChild(tdDate);

      const tdActions = document.createElement("td");
      const actionsBox = document.createElement("div");
      actionsBox.className = "admin-table-actions";

      const inspectBtn = document.createElement("button");
      inspectBtn.type = "button";
      inspectBtn.className = "admin-table-btn";
      inspectBtn.textContent = "View Details";
      inspectBtn.onclick = async () => {
        const [allRequests, allReports] = await Promise.all([
          getAdminRequests(),
          getAdminReports()
        ]);
        const custUid = c.uid || c.id;
        const custRequests = allRequests.filter((r) => String(r.customerId || "") === String(custUid));
        const custReports = allReports.filter(
          (rep) => String(rep.targetId || "") === String(custUid) || String(rep.reporterUid || "") === String(custUid)
        );

        const modalContent = document.createElement("div");
        const grid = document.createElement("div");
        grid.className = "admin-detail-grid";

        grid.appendChild(createDetailItem("Customer ID", custUid, true));
        grid.appendChild(createDetailItem("Name", c.name));
        grid.appendChild(createDetailItem("Account Status", accStatus === "suspended" ? "Suspended" : "Active"));
        grid.appendChild(createDetailItem("Phone", c.phone || "Not provided"));
        grid.appendChild(createDetailItem("Email", c.email || "Not provided"));
        grid.appendChild(createDetailItem("Email Confirmed", c.emailVerified ? "Yes (Confirmed)" : "No (Unconfirmed)"));
        grid.appendChild(createDetailItem("Identity Verification", formatVerificationStatusLabel(normalizeCustomerVerification(c).status)));
        grid.appendChild(createDetailItem("District", c.district || "—"));
        grid.appendChild(createDetailItem("Joined Date", formatDateTime(c.createdAt)));
        if (accStatus === "suspended") {
          grid.appendChild(createDetailItem("Reason for Suspension", c.suspensionReason || "Administrative restriction", true));
          if (c.suspendedAt) grid.appendChild(createDetailItem("Suspended On", formatDateTime(c.suspendedAt)));
          if (c.suspendedBy) grid.appendChild(createDetailItem("Suspended By (Admin ID)", c.suspendedBy));
        }

        const reqSummary = custRequests.length > 0
          ? `${custRequests.length} request(s): ` +
            custRequests.slice(0, 5).map((r) => `${r.service || "Service"} (${r.status || "Pending"})`).join(", ")
          : "No service requests recorded.";
        grid.appendChild(createDetailItem("Service Request History", reqSummary, true));

        const repSummary = custReports.length > 0
          ? `${custReports.length} report(s): ` +
            custReports.slice(0, 4).map((r) => `${r.reason || "Report"} (${r.status || "open"})`).join("; ")
          : "No reports associated with this account.";
        grid.appendChild(createDetailItem("Relevant Safety Reports", repSummary, true));

        grid.appendChild(createDetailItem(
          "Account Safety Policy",
          "Suspending an account prevents new requests or logins while keeping past records intact. Account deletion is managed separately by customer request.",
          true
        ));

        modalContent.appendChild(grid);

        showDetailModal({
          title: `Customer Profile: ${c.name || "Customer"}`,
          contentNode: modalContent,
          isWide: true
        });
      };
      actionsBox.appendChild(inspectBtn);

      if (accStatus !== "suspended") {
        const suspendBtn = document.createElement("button");
        suspendBtn.type = "button";
        suspendBtn.className = "admin-table-btn suspend";
        suspendBtn.textContent = "Suspend";
        suspendBtn.onclick = () => {
          showReasonConfirmModal({
            title: `Suspend Customer: ${c.name || "Customer"}`,
            description: "Suspending this customer prevents new service requests and displays an account restriction notice. All historical records are safely preserved.",
            reasonLabel: "Suspension Reason (required, logged in audit trail)",
            placeholder: "e.g., Repeated abusive conduct or policy violation...",
            required: true,
            confirmText: "Suspend Account",
            onConfirm: async (reason) => {
              const res = await updateAdminCustomerStatus(c.uid || c.id, "suspended", currentAdmin.uid, reason);
              if (res.success) {
                c.status = "suspended";
                c.suspensionReason = reason;
                c.suspendedAt = new Date().toISOString();
                c.suspendedBy = currentAdmin.uid;
                showToast(`Customer ${c.name || "account"} suspended.`);
                renderTable();
              } else {
                showToast(res.error || "Failed to suspend customer.");
              }
            }
          });
        };
        actionsBox.appendChild(suspendBtn);
      } else {
        const reactivateBtn = document.createElement("button");
        reactivateBtn.type = "button";
        reactivateBtn.className = "admin-table-btn approve";
        reactivateBtn.textContent = "Reactivate";
        reactivateBtn.onclick = () => {
          showReasonConfirmModal({
            title: `Reactivate Customer: ${c.name || "Customer"}`,
            description: "Restore full customer account access and remove the suspension restriction?",
            reasonLabel: "Reactivation Note (optional)",
            placeholder: "e.g., Appeal approved / issue resolved...",
            required: false,
            confirmText: "Reactivate Account",
            onConfirm: async (reason) => {
              const res = await updateAdminCustomerStatus(c.uid || c.id, "active", currentAdmin.uid, reason);
              if (res.success) {
                c.status = "active";
                c.suspensionReason = null;
                showToast(`Customer ${c.name || "account"} reactivated.`);
                renderTable();
              } else {
                showToast(res.error || "Failed to reactivate customer.");
              }
            }
          });
        };
        actionsBox.appendChild(reactivateBtn);
      }

      const editCustBtn = document.createElement("button");
      editCustBtn.type = "button";
      editCustBtn.className = "admin-table-btn";
      editCustBtn.textContent = "Edit";
      editCustBtn.onclick = async () => {
        const cfg = await getAdminPlatformConfig().catch(() => null);
        const distList = (cfg?.districts || JK_DISTRICTS.map((name) => ({ name, enabled: true }))).filter((d) => d.enabled !== false);
        let nameEl; let distEl; let locEl;
        showAdminEditModal({
          title: `Edit Customer: ${c.name || c.uid || c.id}`,
          fieldsBuilder: () => {
            const gridEl = document.createElement("div");
            gridEl.className = "admin-edit-form-grid";
            const mkField = (id, labelTxt, el, fullSpan = false) => {
              const grp = document.createElement("div");
              grp.className = fullSpan ? "admin-form-group full-span" : "admin-form-group";
              const lbl = document.createElement("label");
              lbl.htmlFor = id;
              lbl.textContent = labelTxt;
              el.id = id;
              grp.append(lbl, el);
              gridEl.appendChild(grp);
            };
            nameEl = document.createElement("input");
            nameEl.type = "text";
            nameEl.maxLength = 80;
            nameEl.value = c.name || "";
            mkField("adminEditCustomerName", "Full Name", nameEl, true);

            distEl = document.createElement("select");
            distEl.className = "admin-select-input";
            const emptyOpt = document.createElement("option");
            emptyOpt.value = "";
            emptyOpt.textContent = "Select district";
            distEl.appendChild(emptyOpt);
            const distNames = new Set(distList.map((d) => d.name));
            if (c.district && !distNames.has(c.district)) distList.unshift({ name: c.district, enabled: true });
            distList.forEach((d) => {
              const o = document.createElement("option");
              o.value = d.name;
              o.textContent = d.name;
              o.selected = d.name === c.district;
              distEl.appendChild(o);
            });
            mkField("adminEditCustomerDistrict", "District", distEl);

            locEl = document.createElement("input");
            locEl.type = "text";
            locEl.maxLength = 120;
            locEl.value = c.locality || c.location || "";
            locEl.placeholder = "Town / village / locality";
            mkField("adminEditCustomerLocality", "Locality / Area", locEl);

            return gridEl;
          },
          onSave: async () => {
            const trimmedName = nameEl.value.trim();
            if (!validatePersonName(trimmedName)) {
              return { error: "Enter a valid customer name (2–80 characters)." };
            }
            const targetUid = c.uid || c.id;
            const res = await updateAdminCustomerProfile(
              targetUid,
              { name: trimmedName, district: distEl.value, locality: locEl.value.trim() },
              currentAdmin.uid
            );
            if (!res.success) return { error: res.error || "Failed to update customer profile." };
            Object.assign(c, res.profile);
            showToast(`Updated customer ${c.name}.`);
            renderTable();
            return { success: true };
          }
        });
      };
      actionsBox.appendChild(editCustBtn);

      tdActions.appendChild(actionsBox);
      row.appendChild(tdActions);

      tbody.appendChild(row);
    }

    table.appendChild(tbody);
    applyResponsiveTableLabels(table);
    tableWrap.appendChild(table);
  };

  searchInput.addEventListener("input", (e) => {
    tabFilterState.customers.query = e.target.value;
    renderTable();
  });

  statusSelect.addEventListener("change", (e) => {
    tabFilterState.customers.status = e.target.value;
    renderTable();
  });

  verSelect.addEventListener("change", (e) => {
    tabFilterState.customers.verification = e.target.value;
    renderTable();
  });

  distSelect.addEventListener("change", (e) => {
    tabFilterState.customers.district = e.target.value;
    renderTable();
  });

  resetBtn.addEventListener("click", () => {
    tabFilterState.customers = { query: "", status: "all", verification: "all", district: "all" };
    searchInput.value = "";
    statusSelect.value = "all";
    verSelect.value = "all";
    distSelect.value = "all";
    renderTable();
  });

  renderTable();
  // Live onSnapshot listener on /users removed to avoid duplicate full-collection reads on Spark quota;
  // cached 30s getAdminCustomers() + explicit "Refresh Live Data" button keeps customer data fresh on demand.
}

// ----------------------------------------------------------------------------
// 4. OPERATIONS: Requests
// ----------------------------------------------------------------------------
async function renderRequestsView(container, options = {}) {
  const fetchOpts = { forceRefresh: Boolean(options?.forceRefresh) };
  const [requests, allWorkers, workerNotes] = await Promise.all([
    getAdminRequests(fetchOpts),
    getAdminWorkers(fetchOpts).catch(() => []),
    getAdminWorkerNotes(fetchOpts).catch(() => [])
  ]);
  cachedPaletteRequests = requests;
  cachedPaletteWorkers = allWorkers;
  const warningsByWorker = new Map((workerNotes || []).map((n) => [String(n.id), Number(n.strikes || 0)]));
  const getStaleHours = (req) => {
    if (String(req?.status || "") !== "Pending") return 0;
    const d = parseDate(req?.createdAt || req?.submittedAt);
    if (!d) return 0;
    const hrs = Math.floor((Date.now() - d.getTime()) / 3600000);
    return hrs >= 24 ? hrs : 0;
  };
  const staleCount = requests.filter((r) => getStaleHours(r) >= 24).length;

  container.replaceChildren();
  const header = document.createElement("div"); header.className = "admin-view-header";
  const titleBox = document.createElement("div"); titleBox.className = "admin-view-title";
  titleBox.append(
    Object.assign(document.createElement("h2"), { textContent: "Bookings" }),
    Object.assign(document.createElement("p"), { textContent: "Track waiting jobs, send them to another worker, and jump directly to their chat." })
  );
  header.appendChild(titleBox);
  appendAdminRefreshAction(header, () => renderRequestsView(container, { forceRefresh: true }));
  container.appendChild(header);

  if (Array.isArray(requests) && requests.length >= 100) {
    const pageNotice = document.createElement("div");
    pageNotice.className = "admin-pilot-footnote";
    const info = document.createElement("span");
    info.textContent = `Showing newest ${requests.length} bookings. Older records may exist — `;
    const loadOlderBtn = document.createElement("button");
    loadOlderBtn.type = "button";
    loadOlderBtn.className = "admin-table-btn";
    loadOlderBtn.id = "adminRequestsLoadMoreBtn";
    loadOlderBtn.textContent = "Load older bookings";
    loadOlderBtn.onclick = async () => {
      loadOlderBtn.disabled = true;
      loadOlderBtn.textContent = "Loading...";
      const last = requests[requests.length - 1];
      const page = await getAdminCollectionPage("requests", { pageSize: 100, cursor: last?.createdAt || null });
      const seen = new Set(requests.map((x) => String(x.id)));
      let added = 0;
      for (const item of page.items || []) {
        if (!seen.has(String(item.id))) { seen.add(String(item.id)); requests.push(item); added++; }
      }
      if (typeof renderTable === "function") renderTable();
      info.textContent = `Loaded ${requests.length} bookings (+${added} older)${page.hasMore ? " — more available " : " — all loaded."}`;
      if (page.hasMore && added > 0) {
        loadOlderBtn.disabled = false;
        loadOlderBtn.textContent = "Load older bookings";
      } else {
        loadOlderBtn.remove();
      }
    };
    pageNotice.append(info, loadOlderBtn);
    container.appendChild(pageNotice);
  }

  const chipsBar = document.createElement("div"); chipsBar.className = "admin-filter-pills";
  const chipDefs = [
    { id: "all", label: "All" },
    { id: "pending", label: "Waiting" },
    { id: "stale", label: `Waiting 24h+ (${staleCount})` },
    { id: "accepted", label: "Accepted" },
    { id: "completed", label: "Done" },
    { id: "cancelled", label: "Cancelled" }
  ];

  const toolbar = document.createElement("div"); toolbar.className = "admin-toolbar";
  const searchBox = document.createElement("div"); searchBox.className = "admin-toolbar-search";
  const searchInput = Object.assign(document.createElement("input"), { type: "search", className: "admin-search-input", placeholder: "Search booking ID, customer, worker, or area...", value: tabFilterState.requests.query || "" });
  searchBox.appendChild(searchInput);

  const filtersBox = document.createElement("div"); filtersBox.className = "admin-toolbar-filters";
  const rangeSel = Object.assign(document.createElement("select"), { className: "admin-select-input" });
  [{ v: "all", l: "All Dates" }, { v: "today", l: "Today" }, { v: "7d", l: "Last 7 Days" }, { v: "30d", l: "Last 30 Days" }].forEach((o) => {
    const opt = Object.assign(document.createElement("option"), { value: o.v, textContent: o.l }); opt.selected = (tabFilterState.requests.dateRange || "all") === o.v; rangeSel.appendChild(opt);
  });
  const distSel = Object.assign(document.createElement("select"), { className: "admin-select-input" });
  distSel.appendChild(Object.assign(document.createElement("option"), { value: "all", textContent: "All Districts" }));
  JK_DISTRICTS.forEach((d) => { const opt = Object.assign(document.createElement("option"), { value: d, textContent: d }); opt.selected = (tabFilterState.requests.district || "all") === d; distSel.appendChild(opt); });
  const resetBtn = Object.assign(document.createElement("button"), { type: "button", className: "admin-btn-subtle", textContent: "Reset" });
  const exportBtn = Object.assign(document.createElement("button"), { type: "button", id: "adminExportRequestsCsvBtn", className: "admin-btn-subtle", textContent: "Export CSV" });
  filtersBox.append(rangeSel, distSel, resetBtn, exportBtn);
  toolbar.append(searchBox, filtersBox);
  container.append(chipsBar, toolbar);

  const tableWrap = document.createElement("div"); tableWrap.className = "admin-table-container";
  container.appendChild(tableWrap);

  const getFiltered = () => {
    const q = (tabFilterState.requests.query || "").toLowerCase().trim();
    const chip = tabFilterState.requests.staleOnly ? "stale" : (tabFilterState.requests.chip || "all");
    const range = tabFilterState.requests.dateRange || "all";
    const dist = tabFilterState.requests.district || "all";
    const nowMs = Date.now();
    return requests.filter((r) => {
      const st = String(r.status || "").toLowerCase();
      if (chip === "pending" && st !== "pending") return false;
      if (chip === "stale" && getStaleHours(r) < 24) return false;
      if (chip === "accepted" && st !== "accepted") return false;
      if (chip === "completed" && st !== "completed") return false;
      if (chip === "cancelled" && st !== "cancelled" && st !== "rejected") return false;
      if (dist !== "all" && String(r.district || "").toLowerCase() !== dist.toLowerCase()) return false;
      if (range !== "all") {
        const dt = parseDate(r.createdAt || r.submittedAt);
        if (!dt) return false;
        const diffDays = (nowMs - dt.getTime()) / 86400000;
        if (range === "today" && diffDays > 1) return false;
        if (range === "7d" && diffDays > 7) return false;
        if (range === "30d" && diffDays > 30) return false;
      }
      if (q) {
        const hay = `${r.id || ""} ${r.customerName || r.customerId || ""} ${r.workerName || r.workerId || ""} ${r.service || ""} ${r.district || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  };

  exportBtn.addEventListener("click", () => {
    const list = getFiltered();
    downloadCsvFile(
      `jkfixhub-bookings-${new Date().toISOString().slice(0, 10)}.csv`,
      ["Booking ID", "Customer", "Worker", "Service", "District", "Status", "Created At"],
      list.map((r) => [r.id || "", r.customerName || r.customerId || "", r.workerName || r.workerId || "", r.service || "", r.district || "", r.status || "", r.createdAt || ""])
    );
  });

  const openReassignModal = (r) => {
    const candidates = allWorkers
      .filter((w) => w.status === "active" && isWorkerOfficiallyVerified(w) && String(w.id) !== String(r.workerUid || r.workerId || ""))
      .sort((a, b) => {
        const aSvc = a.service === r.service ? 0 : 1; const bSvc = b.service === r.service ? 0 : 1;
        if (aSvc !== bSvc) return aSvc - bSvc;
        const aDist = a.district === r.district ? 0 : 1; const bDist = b.district === r.district ? 0 : 1;
        if (aDist !== bDist) return aDist - bDist;
        const aWarn = warningsByWorker.get(String(a.id)) || 0; const bWarn = warningsByWorker.get(String(b.id)) || 0;
        if (aWarn !== bWarn) return aWarn - bWarn;
        return String(a.name || "").localeCompare(String(b.name || ""));
      });
    if (candidates.length === 0) { showToast("No other approved active workers found."); return; }

    let filterIn; let workerSel; let keepChk; let reasonIn; let summaryBox;
    showAdminEditModal({
      title: `Send Booking #${r.id} to Another Worker`,
      fieldsBuilder: () => {
        const wrap = document.createElement("div"); wrap.className = "admin-edit-form-grid";
        wrap.appendChild(Object.assign(document.createElement("div"), { className: "admin-spark-note-banner admin-full-span", textContent: "Best matches appear first (same service, same area, fewest warnings). Previous contact sharing is cleared automatically." }));

        summaryBox = Object.assign(document.createElement("div"), { className: "admin-alert-banner info admin-full-span" });
        wrap.appendChild(summaryBox);

        filterIn = Object.assign(document.createElement("input"), { id: "adminReassignFilter", type: "search", placeholder: "Search workers by name, service, or area..." });
        const fg = Object.assign(document.createElement("div"), { className: "admin-form-group full-span" }); fg.append(Object.assign(document.createElement("label"), { htmlFor: "adminReassignFilter", textContent: "Filter Candidates" }), filterIn); wrap.appendChild(fg);

        workerSel = Object.assign(document.createElement("select"), { id: "adminReassignWorkerSelect", className: "admin-select-input" });
        const syncSummary = () => {
          const picked = candidates.find((c) => String(c.id) === String(workerSel.value));
          summaryBox.textContent = picked ? `${r.workerName || "Current Worker"} → ${picked.name} (${picked.service || "—"}, ${picked.district || "—"})` : "Pick a worker below.";
        };
        const fill = (qt = "") => {
          const q = qt.trim().toLowerCase(); workerSel.replaceChildren();
          const list = q ? candidates.filter((w) => `${w.name || ""} ${w.service || ""} ${w.district || ""}`.toLowerCase().includes(q)) : candidates;
          list.forEach((w) => {
            const wc = warningsByWorker.get(String(w.id)) || 0;
            workerSel.appendChild(Object.assign(document.createElement("option"), { value: String(w.id), textContent: `${w.name || w.id} · ${w.service || "—"} · ${w.district || "—"}${wc > 0 ? ` (⚠${wc}/3)` : ""}` }));
          });
          syncSummary();
        };
        fill(""); filterIn.addEventListener("input", () => fill(filterIn.value)); workerSel.addEventListener("change", syncSummary);
        const wg = Object.assign(document.createElement("div"), { className: "admin-form-group full-span" }); wg.append(Object.assign(document.createElement("label"), { htmlFor: "adminReassignWorkerSelect", textContent: "New Worker" }), workerSel); wrap.appendChild(wg);

        reasonIn = Object.assign(document.createElement("input"), { id: "adminReassignReason", type: "text", maxLength: 300, placeholder: "e.g., First worker did not respond in 24h" });
        const rg = Object.assign(document.createElement("div"), { className: "admin-form-group full-span" }); rg.append(Object.assign(document.createElement("label"), { htmlFor: "adminReassignReason", textContent: "Short Reason (saved in History)" }), reasonIn); wrap.appendChild(rg);

        const kGrp = Object.assign(document.createElement("label"), { className: "admin-checkbox-row admin-full-span" });
        keepChk = Object.assign(document.createElement("input"), { type: "checkbox", id: "adminReassignKeepStatus" });
        kGrp.append(keepChk, document.createTextNode(`Keep current status (${r.status}) instead of setting Waiting`));
        wrap.appendChild(kGrp);
        return wrap;
      },
      onSave: async () => {
        const target = candidates.find((w) => String(w.id) === String(workerSel.value));
        if (!target) return { error: "Pick a valid worker." };
        const res = await reassignAdminRequest(r.id, target, currentAdmin.uid, { keepStatus: Boolean(keepChk.checked), reason: reasonIn.value.trim() || "Sent to another worker by admin" });
        if (!res.success) return { error: res.error || "Could not reassign booking." };
        Object.assign(r, res.updates);
        renderTable();
        const handoffMsg = `Assalam-o-Alaikum ${target.name},\nNayi JKFixHub booking aapko assign hui hai:\nBooking ID: #${r.id}\nService: ${r.service || "—"}\nArea: ${r.district || "Shopian"}\nPlease app open karke accept karein.`;
        setTimeout(() => {
          showConfirmModal({
            title: "Booking Reassigned — Copy WhatsApp Message?",
            body: `Sent booking #${r.id} to ${target.name}. Copy a ready WhatsApp message for ${target.name}?`,
            confirmText: "Copy WhatsApp Message",
            onConfirm: async () => {
              const ok = await copyTextSafely(handoffMsg);
              showToast(ok ? "WhatsApp message copied for new worker!" : "Copy failed.");
            }
          });
        }, 120);
        return { success: true };
      }
    });
  };

  const openBookingDrawer = (r) => {
    const st = String(r.status || "Pending");
    openSideDrawer({
      title: `Booking #${r.id}`,
      subtitle: `${r.service || "Service"} · ${r.district || "Shopian"}`,
      renderContent: (body) => {
        const stepper = document.createElement("div"); stepper.className = "admin-stepper";
        const steps = st === "Cancelled" || st === "Rejected"
          ? [{ l: "Booked", cls: "done" }, { l: st === "Rejected" ? "Declined" : "Cancelled", cls: "cancelled" }]
          : [
              { l: "Booked", cls: "done" },
              { l: "Accepted", cls: st === "Accepted" || st === "Completed" ? "done" : "" },
              { l: "Completed", cls: st === "Completed" ? "done" : "" }
            ];
        steps.forEach((s, i) => {
          if (i > 0) stepper.appendChild(Object.assign(document.createElement("span"), { className: "admin-step-arrow", textContent: "→" }));
          stepper.appendChild(Object.assign(document.createElement("span"), { className: `admin-step-node ${s.cls}`, textContent: s.l }));
        });
        body.appendChild(stepper);

        const grid = document.createElement("div"); grid.className = "admin-detail-grid";
        grid.append(
          createDetailItem("Customer", r.customerName || r.customerId || "—"),
          createDetailItem("Worker", r.workerName || r.workerId || "—"),
          createDetailItem("Service", r.service || "—"),
          createDetailItem("District", r.district || "—"),
          createDetailItem("Preferred Time", r.preferredTime || "Flexible"),
          createDetailItem("Booked On", formatDateTime(r.createdAt || r.submittedAt)),
          createDetailItem("Customer Message", r.issueDescription || r.description || r.note || "No extra notes", true)
        );
        body.appendChild(grid);

        const acts = document.createElement("div"); acts.className = "admin-table-actions";
        const openChatBtn = Object.assign(document.createElement("button"), { type: "button", className: "admin-btn-primary", textContent: "Open in Chat Control" });
        openChatBtn.onclick = () => { closeSideDrawer(); pendingOpenChatId = String(r.id); navigateToTab("chat-moderation"); };
        acts.appendChild(openChatBtn);
        if (["Pending", "Accepted"].includes(st)) {
          const rsBtn = Object.assign(document.createElement("button"), { type: "button", className: "admin-btn-subtle", textContent: "Send to Another Worker" });
          rsBtn.onclick = () => { closeSideDrawer(); openReassignModal(r); };
          acts.appendChild(rsBtn);
        }
        body.appendChild(acts);
      }
    });
  };

  const renderTable = () => {
    const activeChip = tabFilterState.requests.staleOnly ? "stale" : (tabFilterState.requests.chip || "all");
    chipsBar.querySelectorAll(".admin-pill-btn").forEach((b) => b.classList.toggle("active", b.dataset.chip === activeChip));
    tableWrap.replaceChildren();
    const filtered = getFiltered();
    if (filtered.length === 0) {
      const empty = document.createElement("div"); empty.className = "admin-empty-state";
      empty.append(Object.assign(document.createElement("h3"), { textContent: "No bookings match" }), Object.assign(document.createElement("p"), { textContent: "Try another status chip or date filter." }));
      tableWrap.appendChild(empty); return;
    }

    const table = document.createElement("table"); table.className = "admin-table";
    const thead = document.createElement("thead"); const hr = document.createElement("tr");
    ["Booking", "Customer", "Worker", "Service", "Status", "Date", "Actions"].forEach((t) => hr.appendChild(Object.assign(document.createElement("th"), { textContent: t })));
    thead.appendChild(hr); table.appendChild(thead);

    const tbody = document.createElement("tbody");
    for (const r of filtered) {
      const row = document.createElement("tr");
      const sh = getStaleHours(r);
      if (sh >= 24) row.classList.add("admin-row-stale");
      row.appendChild(Object.assign(document.createElement("td"), { textContent: `#${String(r.id).slice(0, 10)}`, title: String(r.id) }));
      row.appendChild(Object.assign(document.createElement("td"), { textContent: String(r.customerName || r.customerId || "—") }));
      row.appendChild(Object.assign(document.createElement("td"), { textContent: String(r.workerName || r.workerId || "—") }));
      row.appendChild(Object.assign(document.createElement("td"), { textContent: String(r.service || "—") }));

      const tdSt = document.createElement("td");
      tdSt.appendChild(Object.assign(document.createElement("span"), { className: `admin-status-pill ${String(r.status || "pending").toLowerCase()}`, textContent: String(r.status === "Pending" ? "Waiting" : r.status === "Completed" ? "Done" : (r.status || "Waiting")) }));
      if (sh >= 24) tdSt.appendChild(Object.assign(document.createElement("span"), { className: "admin-status-pill suspended admin-stale-pill", textContent: `${sh}h waiting` }));
      row.appendChild(tdSt);

      row.appendChild(Object.assign(document.createElement("td"), { textContent: formatDateOnly(r.createdAt || r.submittedAt) }));
      const tdAct = document.createElement("td"); const box = Object.assign(document.createElement("div"), { className: "admin-table-actions" });
      const openBtn = Object.assign(document.createElement("button"), { type: "button", className: "admin-table-btn", textContent: "Open" });
      openBtn.onclick = () => openBookingDrawer(r);

      const moreItems = [
        ["Pending", "Accepted"].includes(r.status) ? { label: "Send to Another Worker", onClick: () => openReassignModal(r) } : null,
        { label: "Open Chat", onClick: () => { pendingOpenChatId = String(r.id); navigateToTab("chat-moderation"); } },
        r.status === "Pending" ? { label: "Mark Accepted", onClick: async () => { const res = await updateAdminRequestStatus(r.id, "Accepted", currentAdmin.uid, { reason: "Admin accepted" }); if (res.success) { r.status = "Accepted"; showToast("Booking accepted."); renderTable(); } } } : null,
        r.status === "Accepted" ? { label: "Mark Done", onClick: async () => { const res = await updateAdminRequestStatus(r.id, "Completed", currentAdmin.uid, { reason: "Admin completed" }); if (res.success) { r.status = "Completed"; showToast("Booking marked Done."); renderTable(); } } } : null,
        ["Pending", "Accepted"].includes(r.status) ? { label: "Cancel Booking", danger: true, onClick: () => showConfirmModal({ title: `Cancel Booking #${r.id}`, body: "Cancel this booking? Both sides will stop messaging on this request.", confirmText: "Cancel Booking", onConfirm: async () => { const res = await updateAdminRequestStatus(r.id, "Cancelled", currentAdmin.uid, { reason: "Admin cancelled" }); if (res.success) { r.status = "Cancelled"; showToast("Booking cancelled."); renderTable(); } } }) } : null,
        ["Cancelled", "Rejected"].includes(r.status) ? { label: "Reopen as Waiting", onClick: async () => { const res = await updateAdminRequestStatus(r.id, "Pending", currentAdmin.uid, { reason: "Admin reopened" }); if (res.success) { r.status = "Pending"; showToast("Booking reopened."); renderTable(); } } } : null
      ];
      box.append(openBtn, buildRowMoreMenu(moreItems));
      tdAct.appendChild(box); row.appendChild(tdAct);
      tbody.appendChild(row);
    }
    table.appendChild(tbody); applyResponsiveTableLabels(table); tableWrap.appendChild(table);
  };

  chipDefs.forEach((c) => {
    const b = Object.assign(document.createElement("button"), { type: "button", className: "admin-pill-btn", textContent: c.label });
    b.dataset.chip = c.id;
    b.addEventListener("click", () => { tabFilterState.requests.chip = c.id; tabFilterState.requests.staleOnly = (c.id === "stale"); renderTable(); });
    chipsBar.appendChild(b);
  });
  searchInput.addEventListener("input", (e) => { tabFilterState.requests.query = e.target.value; renderTable(); });
  rangeSel.addEventListener("change", (e) => { tabFilterState.requests.dateRange = e.target.value; renderTable(); });
  distSel.addEventListener("change", (e) => { tabFilterState.requests.district = e.target.value; renderTable(); });
  resetBtn.addEventListener("click", () => {
    tabFilterState.requests = { query: "", status: "all", staleOnly: false, chip: "all", dateRange: "all", district: "all", service: "all" };
    searchInput.value = ""; rangeSel.value = "all"; distSel.value = "all";
    renderTable();
  });
  renderTable();
}

// ----------------------------------------------------------------------------
// 5. TRUST & SAFETY: Reports
// ----------------------------------------------------------------------------
async function renderReportsView(container, options = {}) {
  const reports = await getAdminReports({ forceRefresh: Boolean(options?.forceRefresh) });
  container.replaceChildren();

  // Header
  const header = document.createElement("div");
  header.className = "admin-view-header";
  const titleBox = document.createElement("div");
  titleBox.className = "admin-view-title";
  const h2 = document.createElement("h2");
  h2.textContent = "Trust & Safety Incident Reports";
  const p = document.createElement("p");
  p.textContent = "Review safety reports regarding workers, customers, reviews, and conduct violations.";
  titleBox.appendChild(h2);
  titleBox.appendChild(p);
  header.appendChild(titleBox);
  appendAdminRefreshAction(header, () => renderReportsView(container, { forceRefresh: true }));
  container.appendChild(header);

  if (Array.isArray(reports) && reports.length >= 100) {
    const repPageNotice = document.createElement("div");
    repPageNotice.className = "admin-pilot-footnote";
    const repInfo = document.createElement("span");
    repInfo.textContent = `Showing newest ${reports.length} reports. Older records may exist — `;
    const repMoreBtn = document.createElement("button");
    repMoreBtn.type = "button";
    repMoreBtn.className = "admin-table-btn";
    repMoreBtn.id = "adminReportsLoadMoreBtn";
    repMoreBtn.textContent = "Load older reports";
    repMoreBtn.onclick = async () => {
      repMoreBtn.disabled = true;
      repMoreBtn.textContent = "Loading...";
      const last = reports[reports.length - 1];
      const page = await getAdminCollectionPage("reports", { pageSize: 100, cursor: last?.createdAt || null });
      const seen = new Set(reports.map((x) => String(x.id)));
      let added = 0;
      for (const item of page.items || []) {
        if (!seen.has(String(item.id))) { seen.add(String(item.id)); reports.push(item); added++; }
      }
      if (typeof renderTable === "function") renderTable();
      repInfo.textContent = `Loaded ${reports.length} reports (+${added} older)${page.hasMore ? " — more available " : " — all loaded."}`;
      if (page.hasMore && added > 0) {
        repMoreBtn.disabled = false;
        repMoreBtn.textContent = "Load older reports";
      } else {
        repMoreBtn.remove();
      }
    };
    repPageNotice.append(repInfo, repMoreBtn);
    container.appendChild(repPageNotice);
  }

  // Toolbar
  const toolbar = document.createElement("div");
  toolbar.className = "admin-toolbar";

  const searchBox = document.createElement("div");
  searchBox.className = "admin-toolbar-search";
  const searchInput = document.createElement("input");
  searchInput.type = "search";
  searchInput.className = "admin-search-input";
  searchInput.placeholder = "Search reports by ID, reason, or target...";
  searchInput.value = tabFilterState.reports.query || "";
  searchBox.appendChild(searchInput);

  const filtersBox = document.createElement("div");
  filtersBox.className = "admin-toolbar-filters";

  const stSelect = document.createElement("select");
  stSelect.className = "admin-select-input";
  [
    { val: "all", label: "All Statuses" },
    { val: "pending", label: "Pending" },
    { val: "under_review", label: "Under Review" },
    { val: "resolved", label: "Resolved" },
    { val: "dismissed", label: "Dismissed" }
  ].forEach((opt) => {
    const o = document.createElement("option");
    o.value = opt.val;
    o.textContent = opt.label;
    o.selected = tabFilterState.reports.status === opt.val;
    stSelect.appendChild(o);
  });

  const resetBtn = document.createElement("button");
  resetBtn.type = "button";
  resetBtn.className = "admin-btn-subtle";
  resetBtn.textContent = "Reset";

  filtersBox.appendChild(stSelect);
  filtersBox.appendChild(resetBtn);

  toolbar.appendChild(searchBox);
  toolbar.appendChild(filtersBox);
  container.appendChild(toolbar);

  const tableWrap = document.createElement("div");
  tableWrap.className = "admin-table-container";
  container.appendChild(tableWrap);

  const renderTable = () => {
    tableWrap.replaceChildren();

    const q = (tabFilterState.reports.query || "").toLowerCase().trim();
    const sFilter = tabFilterState.reports.status;

    const filtered = reports.filter((rep) => {
      if (q) {
        const idMatch = String(rep.id || "").toLowerCase().includes(q);
        const reasonMatch = String(rep.reason || "").toLowerCase().includes(q);
        const targetMatch = String(rep.targetId || rep.targetType || "").toLowerCase().includes(q);
        if (!idMatch && !reasonMatch && !targetMatch) return false;
      }
      if (sFilter !== "all" && String(rep.status || "pending").toLowerCase() !== sFilter.toLowerCase()) return false;
      return true;
    });

    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "admin-empty-state";
      const h3 = document.createElement("h3");
      h3.textContent = "No active safety reports";
      const sub = document.createElement("p");
      sub.textContent = "No safety reports match the current filter.";
      empty.appendChild(h3);
      empty.appendChild(sub);
      tableWrap.appendChild(empty);
      return;
    }

    const table = document.createElement("table");
    table.className = "admin-table";

    const thead = document.createElement("thead");
    const headRow = document.createElement("tr");
    ["ID", "Target", "Reason", "Status", "Reported At", "Actions"].forEach((txt) => {
      const th = document.createElement("th");
      th.textContent = txt;
      headRow.appendChild(th);
    });
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    for (const rep of filtered) {
      const row = document.createElement("tr");

      const tdId = document.createElement("td");
      tdId.textContent = String(rep.id);
      row.appendChild(tdId);

      const tdTarget = document.createElement("td");
      tdTarget.textContent = `${rep.targetType || "entity"}: #${rep.targetId || "—"}`;
      row.appendChild(tdTarget);

      const tdReason = document.createElement("td");
      tdReason.textContent = String(rep.reason || "Safety issue");
      row.appendChild(tdReason);

      const tdStatus = document.createElement("td");
      const stPill = document.createElement("span");
      stPill.className = `admin-status-pill ${rep.status || "pending"}`;
      stPill.textContent = String(rep.status || "pending");
      tdStatus.appendChild(stPill);
      row.appendChild(tdStatus);

      const tdDate = document.createElement("td");
      tdDate.textContent = formatDateOnly(rep.createdAt);
      row.appendChild(tdDate);

      const tdActions = document.createElement("td");
      const actionsBox = document.createElement("div");
      actionsBox.className = "admin-table-actions";

      // Inspect modal
      const inspectBtn = document.createElement("button");
      inspectBtn.type = "button";
      inspectBtn.className = "admin-table-btn";
      inspectBtn.textContent = "Inspect";
      inspectBtn.onclick = () => {
        const modalContent = document.createElement("div");
        const grid = document.createElement("div");
        grid.className = "admin-detail-grid";

        grid.appendChild(createDetailItem("Report ID", rep.id));
        grid.appendChild(createDetailItem("Status", rep.status || "pending"));
        grid.appendChild(createDetailItem("Target Entity", `${rep.targetType}: #${rep.targetId}`));
        grid.appendChild(createDetailItem("Reported At", formatDateTime(rep.createdAt)));
        grid.appendChild(createDetailItem("Report Reason", rep.reason, true));
        if (rep.reporterId) grid.appendChild(createDetailItem("Reporter UID", rep.reporterId));
        if (rep.details) grid.appendChild(createDetailItem("Additional Context", JSON.stringify(rep.details, null, 2), true));

        modalContent.appendChild(grid);

        showDetailModal({
          title: `Incident Report #${rep.id}`,
          contentNode: modalContent,
          isWide: true
        });
      };
      actionsBox.appendChild(inspectBtn);

      if (rep.status !== "under_review" && rep.status !== "resolved") {
        const reviewBtn = document.createElement("button");
        reviewBtn.type = "button";
        reviewBtn.className = "admin-table-btn";
        reviewBtn.textContent = "Under Review";
        reviewBtn.onclick = async () => {
          const res = await updateAdminReportStatus(rep.id, "under_review", currentAdmin.uid);
          if (res.success) {
            showToast("Report marked under review.");
            rep.status = "under_review";
            renderTable();
          }
        };
        actionsBox.appendChild(reviewBtn);
      }

      if (rep.status !== "resolved") {
        const resolveBtn = document.createElement("button");
        resolveBtn.type = "button";
        resolveBtn.className = "admin-table-btn approve";
        resolveBtn.textContent = "Resolve";
        resolveBtn.onclick = () => {
          showConfirmModal({
            title: "Resolve Incident Report",
            body: `Mark report #${rep.id} as resolved?`,
            confirmText: "Mark Resolved",
            onConfirm: async () => {
              const res = await updateAdminReportStatus(rep.id, "resolved", currentAdmin.uid);
              if (res.success) {
                showToast("Report resolved.");
                rep.status = "resolved";
                renderTable();
              }
            }
          });
        };
        actionsBox.appendChild(resolveBtn);
      }

      if (rep.status !== "dismissed") {
        const dismissBtn = document.createElement("button");
        dismissBtn.type = "button";
        dismissBtn.className = "admin-table-btn suspend";
        dismissBtn.textContent = "Dismiss";
        dismissBtn.onclick = () => {
          showConfirmModal({
            title: "Dismiss Incident Report",
            body: `Dismiss report #${rep.id}?`,
            confirmText: "Dismiss Report",
            onConfirm: async () => {
              const res = await updateAdminReportStatus(rep.id, "dismissed", currentAdmin.uid);
              if (res.success) {
                showToast("Report dismissed.");
                rep.status = "dismissed";
                renderTable();
              }
            }
          });
        };
        actionsBox.appendChild(dismissBtn);
      }

      if (rep.targetId) {
        const linkBtn = buildRowMoreMenu([
          rep.targetType === "worker" ? { label: "Open Worker", onClick: () => { pendingOpenWorkerId = String(rep.targetId); navigateToTab("workers"); } } : null,
          rep.targetType === "worker" ? { label: "Add Warning", onClick: () => { pendingOpenWorkerId = String(rep.targetId); navigateToTab("workers"); } } : null,
          rep.requestId ? { label: "Open Chat", onClick: () => { pendingOpenChatId = String(rep.requestId); navigateToTab("chat-moderation"); } } : null
        ]);
        actionsBox.appendChild(linkBtn);
      }
      tdActions.appendChild(actionsBox);
      row.appendChild(tdActions);
      tbody.appendChild(row);
    }

    table.appendChild(tbody);
    applyResponsiveTableLabels(table);
    tableWrap.appendChild(table);
  };

  searchInput.addEventListener("input", (e) => {
    tabFilterState.reports.query = e.target.value;
    renderTable();
  });

  stSelect.addEventListener("change", (e) => {
    tabFilterState.reports.status = e.target.value;
    renderTable();
  });

  resetBtn.addEventListener("click", () => {
    tabFilterState.reports = { query: "", status: "all" };
    searchInput.value = "";
    stSelect.value = "all";
    renderTable();
  });

  renderTable();
}

// ----------------------------------------------------------------------------
// 6. TRUST & SAFETY: Reviews
// ----------------------------------------------------------------------------
async function renderReviewsView(container, options = {}) {
  const fetchOpts = { forceRefresh: Boolean(options?.forceRefresh) };
  const [reviews, allReports] = await Promise.all([
    getAdminReviews(fetchOpts),
    getAdminReports(fetchOpts).catch(() => [])
  ]);
  const reportsByReviewId = new Map();
  for (const rep of allReports || []) {
    if (rep && rep.targetType === "review" && rep.targetId) {
      const key = String(rep.targetId);
      if (!reportsByReviewId.has(key)) reportsByReviewId.set(key, []);
      reportsByReviewId.get(key).push(rep);
    }
  }
  if (!tabFilterState.reviews.sort) tabFilterState.reviews.sort = "newest";
  if (!tabFilterState.reviews.chip) tabFilterState.reviews.chip = "all";
  container.replaceChildren();

  const header = document.createElement("div");
  header.className = "admin-view-header";
  const titleBox = document.createElement("div");
  titleBox.className = "admin-view-title";
  const h2 = document.createElement("h2");
  h2.textContent = "Reviews Command Center";
  const p = document.createElement("p");
  p.textContent = "Inspect every verified & general rating receipt: who rated whom, exact IST time, tags, and moderation.";
  titleBox.append(h2, p);
  header.appendChild(titleBox);
  appendAdminRefreshAction(header, () => renderReviewsView(container, { forceRefresh: true }));
  container.appendChild(header);

  const getRelAge = (val) => {
    const d = parseDate(val);
    if (!d) return "";
    const diffMs = Math.max(0, Date.now() - d.getTime());
    const mins = Math.floor(diffMs / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    return `${Math.floor(hrs / 24)}d ago`;
  };

  // --- Top Insights Strip (Total, Avg, Clickable 5★→1★ Bars, Low Alerts, Top Worker) ---
  const insights = document.createElement("div");
  insights.className = "rv-admin-insights";
  const totalCount = reviews.length;
  const distCounts = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
  const workerTally = new Map();
  let sumRatings = 0;
  let validRated = 0;
  let lowAlerts = 0;
  for (const r of reviews) {
    const rn = Number(r?.rating);
    if (Number.isInteger(rn) && rn >= 1 && rn <= 5) {
      distCounts[rn]++;
      sumRatings += rn;
      validRated++;
      if (rn <= 2 && String(r?.status || "published") === "published") lowAlerts++;
    }
    const wName = String(r?.workerName || r?.workerId || "").trim();
    if (wName) workerTally.set(wName, (workerTally.get(wName) || 0) + 1);
  }
  const avgStr = validRated > 0 ? (sumRatings / validRated).toFixed(1) : "—";
  let topWorkerName = "—";
  let topWorkerCnt = 0;
  for (const [wn, wc] of workerTally.entries()) {
    if (wc > topWorkerCnt) { topWorkerName = wn; topWorkerCnt = wc; }
  }

  const cardTotal = document.createElement("div");
  cardTotal.className = "rv-insight-card";
  cardTotal.append(
    Object.assign(document.createElement("span"), { className: "rv-insight-label", textContent: "Total Reviews & Average" }),
    Object.assign(document.createElement("div"), { className: "rv-insight-big", textContent: `${totalCount} · ${avgStr} ★` }),
    Object.assign(document.createElement("span"), { className: "rv-insight-sub", textContent: `${lowAlerts} active low-rating alert${lowAlerts === 1 ? "" : "s"} (1–2★)` })
  );

  const cardDist = document.createElement("div");
  cardDist.className = "rv-insight-card";
  cardDist.appendChild(Object.assign(document.createElement("span"), { className: "rv-insight-label", textContent: "Star Breakdown (Click to filter)" }));

  const cardTop = document.createElement("div");
  cardTop.className = "rv-insight-card";
  cardTop.append(
    Object.assign(document.createElement("span"), { className: "rv-insight-label", textContent: "Most Reviewed Worker" }),
    Object.assign(document.createElement("div"), { className: "rv-insight-big", textContent: topWorkerName }),
    Object.assign(document.createElement("span"), { className: "rv-insight-sub", textContent: topWorkerCnt > 0 ? `${topWorkerCnt} review${topWorkerCnt === 1 ? "" : "s"} received` : "No reviews yet" })
  );

  insights.append(cardTotal, cardDist, cardTop);
  container.appendChild(insights);

  // --- Toolbar (Search + Sort + Status + Reset) ---
  const toolbar = document.createElement("div");
  toolbar.className = "admin-toolbar";
  const searchBox = document.createElement("div");
  searchBox.className = "admin-toolbar-search";
  const searchInput = document.createElement("input");
  searchInput.type = "search";
  searchInput.className = "admin-search-input";
  searchInput.placeholder = "Search customer, worker, trade, ref, comment, or tag...";
  searchInput.value = tabFilterState.reviews.query || "";
  searchBox.appendChild(searchInput);

  const filtersBox = document.createElement("div");
  filtersBox.className = "admin-toolbar-filters";
  const stSelect = document.createElement("select");
  stSelect.className = "admin-select-input";
  [
    { val: "all", label: "All States" },
    { val: "published", label: "Published" },
    { val: "hidden", label: "Hidden" },
    { val: "flagged", label: "Flagged" }
  ].forEach((opt) => {
    const o = Object.create(null);
    const el = document.createElement("option");
    el.value = opt.val; el.textContent = opt.label;
    el.selected = tabFilterState.reviews.status === opt.val;
    stSelect.appendChild(el);
    void o;
  });

  const sortSelect = document.createElement("select");
  sortSelect.className = "admin-select-input";
  [
    { val: "newest", label: "Newest First" },
    { val: "oldest", label: "Oldest First" },
    { val: "lowest", label: "Lowest Rating" },
    { val: "highest", label: "Highest Rating" }
  ].forEach((opt) => {
    const el = document.createElement("option");
    el.value = opt.val; el.textContent = opt.label;
    el.selected = tabFilterState.reviews.sort === opt.val;
    sortSelect.appendChild(el);
  });

  const resetBtn = document.createElement("button");
  resetBtn.type = "button"; resetBtn.className = "admin-btn-subtle"; resetBtn.textContent = "Reset";
  filtersBox.append(stSelect, sortSelect, resetBtn);
  toolbar.append(searchBox, filtersBox);
  container.appendChild(toolbar);

  // --- Quick Filter Chips ---
  const chipBar = document.createElement("div");
  chipBar.className = "rv-chip-bar";
  container.appendChild(chipBar);

  const listWrap = document.createElement("div");
  listWrap.className = "rv-receipt-list-wrap";
  container.appendChild(listWrap);

  const renderDistAndChips = () => {
    // Rebuild 5★→1★ distribution bars
    while (cardDist.children.length > 1) cardDist.lastElementChild.remove();
    [5, 4, 3, 2, 1].forEach((star) => {
      const cnt = distCounts[star];
      const pct = validRated > 0 ? Math.round((cnt / validRated) * 20) * 5 : 0;
      const row = document.createElement("button");
      row.type = "button";
      row.className = `rv-dist-row${tabFilterState.reviews.rating === String(star) ? " is-active" : ""}`;
      const track = document.createElement("span"); track.className = "rv-dist-track";
      const fill = document.createElement("span");
      fill.className = `rv-dist-fill${star <= 2 ? " is-low" : ""} rv-pct-${Math.min(100, Math.max(0, pct))}`;
      track.appendChild(fill);
      row.append(
        Object.assign(document.createElement("span"), { textContent: `${star}★` }),
        track,
        Object.assign(document.createElement("span"), { textContent: String(cnt) })
      );
      row.addEventListener("click", () => {
        tabFilterState.reviews.rating = tabFilterState.reviews.rating === String(star) ? "all" : String(star);
        tabFilterState.reviews.chip = tabFilterState.reviews.rating === "all" ? "all" : String(star);
        renderTable();
      });
      cardDist.appendChild(row);
    });

    // Rebuild filter chips
    chipBar.replaceChildren();
    [
      { id: "all", label: `All (${totalCount})` },
      { id: "5", label: `5★ (${distCounts[5]})` },
      { id: "4", label: `4★ (${distCounts[4]})` },
      { id: "3", label: `3★ (${distCounts[3]})` },
      { id: "low", label: `1–2★ Low (${lowAlerts})`, alert: lowAlerts > 0 },
      { id: "comment", label: "With Comment" },
      { id: "hidden", label: "Hidden / Flagged" }
    ].forEach((c) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `rv-filter-chip${c.alert ? " is-alert" : ""}${tabFilterState.reviews.chip === c.id ? " is-active" : ""}`;
      btn.textContent = c.label;
      btn.addEventListener("click", () => {
        tabFilterState.reviews.chip = c.id;
        if (["5", "4", "3", "low"].includes(c.id)) {
          tabFilterState.reviews.rating = c.id;
          tabFilterState.reviews.status = "all";
        } else if (c.id === "hidden") {
          tabFilterState.reviews.rating = "all";
          tabFilterState.reviews.status = "hidden";
        } else {
          tabFilterState.reviews.rating = "all";
          tabFilterState.reviews.status = "all";
        }
        stSelect.value = tabFilterState.reviews.status;
        renderTable();
      });
      chipBar.appendChild(btn);
    });
  };

  const renderTable = () => {
    renderDistAndChips();
    listWrap.replaceChildren();

    const q = (tabFilterState.reviews.query || "").toLowerCase().trim();
    const sFilter = tabFilterState.reviews.status;
    const rFilter = tabFilterState.reviews.rating;
    const chip = tabFilterState.reviews.chip;

    const filtered = reviews.filter((rev) => {
      if (q) {
        const hay = [
          rev.id, rev.requestId, rev.text, rev.customerName, rev.customerId,
          rev.workerName, rev.workerId, rev.workerUid, rev.service, rev.district,
          ...(Array.isArray(rev.tags) ? rev.tags : [])
        ].filter(Boolean).join(" ").toLowerCase();
        if (!hay.includes(q)) return false;
      }
      const st = String(rev.status || "published").toLowerCase();
      if (chip === "hidden") {
        if (st !== "hidden" && st !== "flagged") return false;
      } else if (sFilter !== "all" && st !== sFilter.toLowerCase()) {
        return false;
      }
      if (chip === "comment" && !String(rev.text || "").trim()) return false;
      if (rFilter === "low") {
        if (Number(rev.rating) > 2) return false;
      } else if (rFilter !== "all" && String(rev.rating) !== rFilter) {
        return false;
      }
      return true;
    });

    const getMs = (rev) => {
      const d = parseDate(rev?.createdAt || rev?.createdAtMs);
      return d ? d.getTime() : 0;
    };
    const sortMode = tabFilterState.reviews.sort || "newest";
    filtered.sort((a, b) => {
      if (sortMode === "oldest") return getMs(a) - getMs(b);
      if (sortMode === "lowest") return Number(a.rating || 0) - Number(b.rating || 0);
      if (sortMode === "highest") return Number(b.rating || 0) - Number(a.rating || 0);
      return getMs(b) - getMs(a);
    });

    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "admin-empty-state";
      empty.append(
        Object.assign(document.createElement("h3"), { textContent: "No reviews match these filters" }),
        Object.assign(document.createElement("p"), { textContent: "Try clearing search text or switching back to All Reviews." })
      );
      listWrap.appendChild(empty);
      return;
    }

    const grid = document.createElement("div");
    grid.className = "rv-receipt-list";

    for (const rev of filtered) {
      const linkedReports = reportsByReviewId.get(String(rev.id)) || [];
      const ratingNum = Number(rev.rating);
      const validRatingStr = Number.isInteger(ratingNum) && ratingNum >= 1 && ratingNum <= 5 ? `★ ${ratingNum}.0` : "—";
      const starMeterStr = Number.isInteger(ratingNum) && ratingNum >= 1 && ratingNum <= 5
        ? `${"★".repeat(ratingNum)}${"☆".repeat(5 - ratingNum)}`
        : "—";
      const isVerifiedWorkRev = rev.reviewType === "unverified_experience"
        ? false
        : (rev.reviewType === "verified_work" || rev.verifiedService === true || Boolean(rev.requestId));
      const revTypeLabel = isVerifiedWorkRev ? "Verified Work" : "General Feedback";
      const rawText = String(rev.text || "").trim();

      const card = document.createElement("article");
      card.className = `rv-receipt-card${ratingNum <= 2 ? " is-low-rating" : ""}`;

      // Who → Whom Header
      const whoWhom = document.createElement("div");
      whoWhom.className = "rv-who-whom";
      const custBtn = document.createElement("button");
      custBtn.type = "button"; custBtn.className = "rv-link-btn";
      const custFallback = rev.customerId ? `Customer ${String(rev.customerId).slice(0, 6)}` : "Deleted / Missing Account";
      custBtn.textContent = String(rev.customerName || custFallback);
      custBtn.title = `UID: ${rev.customerId || "—"}`;
      custBtn.addEventListener("click", () => {
        searchInput.value = String(rev.customerName || rev.customerId || "");
        tabFilterState.reviews.query = searchInput.value;
        renderTable();
      });
      const arrow = Object.assign(document.createElement("span"), { className: "rv-arrow", textContent: "→ rated →" });
      const workBtn = document.createElement("button");
      workBtn.type = "button"; workBtn.className = "rv-link-btn";
      const workId = rev.workerUid || rev.workerId || "";
      workBtn.textContent = String(rev.workerName || (workId ? `Worker ${String(workId).slice(0, 6)}` : "Deleted / Missing Account"));
      workBtn.addEventListener("click", () => {
        if (workId) {
          pendingOpenWorkerId = String(workId);
          navigateToTab("workers");
        }
      });
      whoWhom.append(custBtn, arrow, workBtn);

      // Meta row: exact IST date/time + relative age + booking ref
      const metaRow = document.createElement("div");
      metaRow.className = "rv-meta-row";
      const rel = getRelAge(rev.createdAt || rev.createdAtMs);
      const timeSpan = Object.assign(document.createElement("span"), {
        textContent: `${formatDateTime(rev.createdAt || rev.createdAtMs)}${rel ? ` (${rel})` : ""}`
      });
      const refSpan = Object.assign(document.createElement("span"), {
        textContent: rev.requestId ? `#${String(rev.requestId).slice(0, 12)}` : "No booking ref"
      });
      metaRow.append(timeSpan, refSpan);

      // Stars + Type + Status + Reports
      const starsLine = document.createElement("div");
      starsLine.className = "rv-stars-line";
      const meter = Object.assign(document.createElement("span"), { className: "rv-star-meter", textContent: starMeterStr });
      meter.setAttribute("aria-label", `${ratingNum} out of 5 stars`);
      const typePill = Object.assign(document.createElement("span"), {
        className: `admin-status-pill ${isVerifiedWorkRev ? "verified" : "pending"}`,
        textContent: revTypeLabel
      });
      const stPill = Object.assign(document.createElement("span"), {
        className: `admin-status-pill ${rev.status || "published"}`,
        textContent: String(rev.status || "published")
      });
      starsLine.append(meter, typePill, stPill);
      if (linkedReports.length > 0) {
        starsLine.appendChild(Object.assign(document.createElement("span"), {
          className: "admin-status-pill suspended",
          textContent: `${linkedReports.length} report${linkedReports.length === 1 ? "" : "s"}`
        }));
      }

      card.append(whoWhom, metaRow, starsLine);

      // Quick Tags
      if (Array.isArray(rev.tags) && rev.tags.length > 0) {
        const tagsRow = document.createElement("div");
        tagsRow.className = "rv-tags-row";
        rev.tags.forEach((t) => {
          tagsRow.appendChild(Object.assign(document.createElement("span"), { className: "rv-receipt-tag", textContent: String(t) }));
        });
        card.appendChild(tagsRow);
      }

      // Full XSS-safe comment
      card.appendChild(Object.assign(document.createElement("p"), {
        className: "rv-receipt-comment",
        textContent: rawText || "Rated with stars only (no written comment)."
      }));

      // Worker reply preview
      const workerReplyText = rev.workerReply || rev.workerResponse || null;
      if (workerReplyText) {
        card.appendChild(Object.assign(document.createElement("div"), {
          className: "rv-receipt-reply",
          textContent: `Worker reply: ${workerReplyText}`
        }));
      }

      // Moderation actions (preserves all existing controls & audit logs!)
      const actionsBox = document.createElement("div");
      actionsBox.className = "rv-receipt-actions";

      const inspectBtn = document.createElement("button");
      inspectBtn.type = "button"; inspectBtn.className = "admin-table-btn"; inspectBtn.textContent = "Inspect";
      inspectBtn.onclick = () => {
        const modalContent = document.createElement("div");
        const gridD = document.createElement("div");
        gridD.className = "admin-detail-grid";
        gridD.appendChild(createDetailItem("Review ID", rev.id));
        gridD.appendChild(createDetailItem("Review Type", revTypeLabel));
        gridD.appendChild(createDetailItem("Related Service Request", rev.requestId || "None (General Feedback)"));
        gridD.appendChild(createDetailItem("Rating", validRatingStr));
        gridD.appendChild(createDetailItem("Publication Status", rev.status || "published"));
        gridD.appendChild(createDetailItem("Customer", `${rev.customerName || "Customer"} (${rev.customerId || "—"})`));
        gridD.appendChild(createDetailItem("Worker", `${rev.workerName || "Worker"} (${rev.workerUid || rev.workerId || "—"})`));
        gridD.appendChild(createDetailItem("Submitted At", formatDateTime(rev.createdAt || rev.createdAtMs)));
        if (Array.isArray(rev.tags) && rev.tags.length > 0) {
          gridD.appendChild(createDetailItem("Experience Tags", rev.tags.join(", ")));
        }
        gridD.appendChild(createDetailItem("Full Review Content", rawText || "Rated without written commentary.", true));
        gridD.appendChild(createDetailItem("Worker Public Response", workerReplyText || "No worker response posted.", true));
        modalContent.appendChild(gridD);
        showDetailModal({ title: `Review Inspection #${rev.id}`, contentNode: modalContent, isWide: true });
      };
      actionsBox.appendChild(inspectBtn);

      if (rev.status !== "published") {
        const pubBtn = document.createElement("button");
        pubBtn.type = "button"; pubBtn.className = "admin-table-btn approve"; pubBtn.textContent = "Restore";
        pubBtn.onclick = async () => {
          pubBtn.disabled = true;
          pubBtn.textContent = "Saving...";
          try {
            const res = await updateAdminReviewStatus(rev.id, "published", currentAdmin.uid, "Restored by administrator");
            if (res && res.success) {
              showToast("Review restored & worker rating recalculated.");
              rev.status = "published";
              renderTable();
            } else {
              pubBtn.disabled = false;
              pubBtn.textContent = "Restore";
              showToast(res?.error || "Failed to restore review. Please retry.");
            }
          } catch (err) {
            pubBtn.disabled = false;
            pubBtn.textContent = "Restore";
            showToast(err?.message || "Failed to restore review. Please retry.");
          }
        };
        actionsBox.appendChild(pubBtn);
      }
      if (rev.status !== "hidden") {
        const hideBtn = document.createElement("button");
        hideBtn.type = "button"; hideBtn.className = "admin-table-btn suspend"; hideBtn.textContent = "Hide";
        hideBtn.onclick = async () => {
          hideBtn.disabled = true;
          hideBtn.textContent = "Saving...";
          try {
            const res = await updateAdminReviewStatus(rev.id, "hidden", currentAdmin.uid, "Hidden by administrator");
            if (res && res.success) {
              showToast("Review hidden & worker rating recalculated.");
              rev.status = "hidden";
              renderTable();
            } else {
              hideBtn.disabled = false;
              hideBtn.textContent = "Hide";
              showToast(res?.error || "Failed to hide review. Please retry.");
            }
          } catch (err) {
            hideBtn.disabled = false;
            hideBtn.textContent = "Hide";
            showToast(err?.message || "Failed to hide review. Please retry.");
          }
        };
        actionsBox.appendChild(hideBtn);
      }
      const delRevBtn = document.createElement("button");
      delRevBtn.type = "button"; delRevBtn.className = "admin-table-btn suspend"; delRevBtn.textContent = "Delete";
      delRevBtn.onclick = () => {
        showConfirmModal({
          title: "Permanently Delete Review",
          body: `Permanently delete review #${rev.id} by "${rev.customerName || "Customer"}"? Worker rating will be recalculated automatically.`,
          confirmText: "Delete Permanently",
          onConfirm: async () => {
            const res = await deleteAdminReview(rev.id, currentAdmin.uid, "Fake/spam review deleted by administrator");
            if (res.success) {
              const idx = reviews.findIndex((item) => item.id === rev.id);
              if (idx >= 0) reviews.splice(idx, 1);
              showToast(`Deleted review #${rev.id} & recalculated worker rating.`);
              renderTable();
            } else {
              showToast(res.error || "Failed to delete review.");
            }
          }
        });
      };
      actionsBox.appendChild(delRevBtn);
      if (rev.workerId || rev.workerUid || rev.requestId) {
        actionsBox.appendChild(buildRowMoreMenu([
          (rev.workerId || rev.workerUid) ? { label: "Open Worker", onClick: () => { pendingOpenWorkerId = String(rev.workerId || rev.workerUid); navigateToTab("workers"); } } : null,
          rev.requestId ? { label: "Open Chat", onClick: () => { pendingOpenChatId = String(rev.requestId); navigateToTab("chat-moderation"); } } : null
        ]));
      }
      card.appendChild(actionsBox);
      grid.appendChild(card);
    }
    listWrap.appendChild(grid);
  };

  searchInput.addEventListener("input", (e) => { tabFilterState.reviews.query = e.target.value; renderTable(); });
  stSelect.addEventListener("change", (e) => { tabFilterState.reviews.status = e.target.value; tabFilterState.reviews.chip = e.target.value === "hidden" ? "hidden" : "all"; renderTable(); });
  sortSelect.addEventListener("change", (e) => { tabFilterState.reviews.sort = e.target.value; renderTable(); });
  resetBtn.addEventListener("click", () => {
    tabFilterState.reviews = { query: "", status: "all", rating: "all", sort: "newest", chip: "all" };
    searchInput.value = ""; stSelect.value = "all"; sortSelect.value = "newest";
    renderTable();
  });

  renderTable();
}

// ----------------------------------------------------------------------------
// 7. TRUST & SAFETY: Trust & Safety Hub
// ----------------------------------------------------------------------------
async function renderTrustSafetyView(container, options = {}) {
  const fetchOpts = { forceRefresh: Boolean(options?.forceRefresh) };
  const [reports, reviews, events] = await Promise.all([
    getAdminReports(fetchOpts),
    getAdminReviews(fetchOpts),
    getAdminSecurityEvents(fetchOpts)
  ]);

  container.replaceChildren();

  // Header
  const header = document.createElement("div");
  header.className = "admin-view-header";
  const titleBox = document.createElement("div");
  titleBox.className = "admin-view-title";
  const h2 = document.createElement("h2");
  h2.textContent = "Trust & Safety Command Hub";
  const p = document.createElement("p");
  p.textContent = "Integrated platform integrity operations: open incident queues, review moderation, and abuse mitigation.";
  titleBox.appendChild(h2);
  titleBox.appendChild(p);
  header.appendChild(titleBox);
  appendAdminRefreshAction(header, () => renderTrustSafetyView(container, { forceRefresh: true }));
  container.appendChild(header);

  // Summary Metrics
  const openReports = reports.filter((r) => r.status !== "resolved" && r.status !== "dismissed");
  const flaggedReviews = reviews.filter((r) => r.status === "flagged" || r.status === "hidden");

  const summaryGrid = document.createElement("div");
  summaryGrid.className = "admin-metrics-grid";

  const summaryItems = [
    { label: "Active Safety Reports", value: openReports.length, note: "Incident inquiries requiring action" },
    { label: "Flagged Reviews", value: flaggedReviews.length, note: "Questionable or hidden customer ratings" },
    { label: "Security Signals", value: events.length, note: "Logged anomalous requests or rate limits" }
  ];

  for (const item of summaryItems) {
    const card = document.createElement("div");
    card.className = "admin-metric-card";
    const lbl = document.createElement("div");
    lbl.className = "admin-metric-label";
    lbl.textContent = item.label;
    const val = document.createElement("div");
    val.className = "admin-metric-value";
    val.textContent = String(item.value);
    const note = document.createElement("div");
    note.className = "admin-metric-note";
    note.textContent = item.note;
    card.appendChild(lbl);
    card.appendChild(val);
    card.appendChild(note);
    summaryGrid.appendChild(card);
  }
  container.appendChild(summaryGrid);

  // Section 1: Open Safety Reports Action Queue
  const repHeading = document.createElement("div");
  repHeading.className = "admin-section-heading";
  const repH3 = document.createElement("h3");
  repH3.textContent = "Open Safety Inquiries Queue";
  const repBtn = document.createElement("button");
  repBtn.type = "button";
  repBtn.className = "admin-btn-subtle";
  repBtn.textContent = "Manage All Reports →";
  repBtn.onclick = () => navigateToTab("reports");
  repHeading.appendChild(repH3);
  repHeading.appendChild(repBtn);
  container.appendChild(repHeading);

  if (openReports.length === 0) {
    const empty = document.createElement("div");
    empty.className = "admin-empty-state";
    const sub = document.createElement("p");
    sub.textContent = "No open incident reports currently awaiting review.";
    empty.appendChild(sub);
    container.appendChild(empty);
  } else {
    const tableWrap = document.createElement("div");
    tableWrap.className = "admin-table-container";
    const table = document.createElement("table");
    table.className = "admin-table";
    const thead = document.createElement("thead");
    const headRow = document.createElement("tr");
    ["ID", "Target", "Reason", "Status", "Quick Actions"].forEach((txt) => {
      const th = document.createElement("th");
      th.textContent = txt;
      headRow.appendChild(th);
    });
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    for (const rep of openReports.slice(0, 5)) {
      const row = document.createElement("tr");

      const tdId = document.createElement("td");
      tdId.textContent = String(rep.id);
      row.appendChild(tdId);

      const tdTarget = document.createElement("td");
      tdTarget.textContent = `${rep.targetType}: #${rep.targetId}`;
      row.appendChild(tdTarget);

      const tdReason = document.createElement("td");
      tdReason.textContent = String(rep.reason || "Safety issue");
      row.appendChild(tdReason);

      const tdStatus = document.createElement("td");
      const stPill = document.createElement("span");
      stPill.className = `admin-status-pill ${rep.status || "pending"}`;
      stPill.textContent = String(rep.status || "pending");
      tdStatus.appendChild(stPill);
      row.appendChild(tdStatus);

      const tdAct = document.createElement("td");
      const box = document.createElement("div");
      box.className = "admin-table-actions";

      const resolveBtn = document.createElement("button");
      resolveBtn.type = "button";
      resolveBtn.className = "admin-table-btn approve";
      resolveBtn.textContent = "Resolve";
      resolveBtn.onclick = async () => {
        const res = await updateAdminReportStatus(rep.id, "resolved", currentAdmin.uid);
        if (res.success) {
          showToast("Report resolved.");
          renderActiveView();
        }
      };
      box.appendChild(resolveBtn);

      const dismissBtn = document.createElement("button");
      dismissBtn.type = "button";
      dismissBtn.className = "admin-table-btn suspend";
      dismissBtn.textContent = "Dismiss";
      dismissBtn.onclick = async () => {
        const res = await updateAdminReportStatus(rep.id, "dismissed", currentAdmin.uid);
        if (res.success) {
          showToast("Report dismissed.");
          renderActiveView();
        }
      };
      box.appendChild(dismissBtn);

      tdAct.appendChild(box);
      row.appendChild(tdAct);
      tbody.appendChild(row);
    }
    table.appendChild(tbody);
    applyResponsiveTableLabels(table);
    tableWrap.appendChild(table);
    container.appendChild(tableWrap);
  }

  // Section 2: Flagged Reviews Action Queue
  const revHeading = document.createElement("div");
  revHeading.className = "admin-section-heading";
  const revH3 = document.createElement("h3");
  revH3.textContent = "Flagged & Hidden Reviews Queue";
  const revBtn = document.createElement("button");
  revBtn.type = "button";
  revBtn.className = "admin-btn-subtle";
  revBtn.textContent = "Manage All Reviews →";
  revBtn.onclick = () => navigateToTab("reviews");
  revHeading.appendChild(revH3);
  revHeading.appendChild(revBtn);
  container.appendChild(revHeading);

  if (flaggedReviews.length === 0) {
    const empty = document.createElement("div");
    empty.className = "admin-empty-state";
    const sub = document.createElement("p");
    sub.textContent = "No reviews currently flagged or awaiting moderation.";
    empty.appendChild(sub);
    container.appendChild(empty);
  } else {
    const tableWrap = document.createElement("div");
    tableWrap.className = "admin-table-container";
    const table = document.createElement("table");
    table.className = "admin-table";
    const thead = document.createElement("thead");
    const headRow = document.createElement("tr");
    ["ID", "Worker", "Rating", "Review Excerpt", "Status", "Quick Actions"].forEach((txt) => {
      const th = document.createElement("th");
      th.textContent = txt;
      headRow.appendChild(th);
    });
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    for (const rev of flaggedReviews.slice(0, 5)) {
      const row = document.createElement("tr");

      const tdId = document.createElement("td");
      tdId.textContent = String(rev.id);
      row.appendChild(tdId);

      const tdWorker = document.createElement("td");
      tdWorker.textContent = String(rev.workerName || rev.workerId || "—");
      row.appendChild(tdWorker);

      const tdRating = document.createElement("td");
      const rVal = Number(rev.rating);
      tdRating.textContent = Number.isInteger(rVal) && rVal >= 1 && rVal <= 5 ? `★ ${rVal}.0` : "—";
      row.appendChild(tdRating);

      const tdText = document.createElement("td");
      const preview = String(rev.text || "No written commentary");
      tdText.textContent = preview.length > 40 ? `${preview.substring(0, 40)}...` : preview;
      row.appendChild(tdText);

      const tdStatus = document.createElement("td");
      const stPill = document.createElement("span");
      stPill.className = `admin-status-pill ${rev.status || "flagged"}`;
      stPill.textContent = String(rev.status || "flagged");
      tdStatus.appendChild(stPill);
      row.appendChild(tdStatus);

      const tdAct = document.createElement("td");
      const box = document.createElement("div");
      box.className = "admin-table-actions";

      const pubBtn = document.createElement("button");
      pubBtn.type = "button";
      pubBtn.className = "admin-table-btn approve";
      pubBtn.textContent = "Restore";
      pubBtn.onclick = async () => {
        const res = await updateAdminReviewStatus(rev.id, "published", currentAdmin.uid, "Restored from flagged queue");
        if (res.success) {
          showToast("Review restored & rating recalculated.");
          renderActiveView();
        }
      };
      box.appendChild(pubBtn);

      const hideBtn = document.createElement("button");
      hideBtn.type = "button";
      hideBtn.className = "admin-table-btn suspend";
      hideBtn.textContent = "Hide";
      hideBtn.onclick = async () => {
        const res = await updateAdminReviewStatus(rev.id, "hidden", currentAdmin.uid, "Hidden from flagged queue");
        if (res.success) {
          showToast("Review hidden & rating recalculated.");
          renderActiveView();
        }
      };
      box.appendChild(hideBtn);

      tdAct.appendChild(box);
      row.appendChild(tdAct);
      tbody.appendChild(row);
    }
    table.appendChild(tbody);
    applyResponsiveTableLabels(table);
    tableWrap.appendChild(table);
    container.appendChild(tableWrap);
  }

  // Section 3: Abuse Prevention Controls & Policy Summary
  const abuseHeading = document.createElement("div");
  abuseHeading.className = "admin-section-heading";
  const abuseH3 = document.createElement("h3");
  abuseH3.textContent = "Platform Abuse Defense Controls";
  abuseHeading.appendChild(abuseH3);
  container.appendChild(abuseHeading);

  const abuseGrid = document.createElement("div");
  abuseGrid.className = "admin-settings-grid";

  const abuseControls = [
    {
      title: "Request Throttling & Rate Limits",
      desc: "Client-side and security rule thresholds enforce maximum request velocities (5 requests/minute for sensitive actions) to prevent denial of service and automated scraping."
    },
    {
      title: "Authentication Rate Limiting",
      desc: "Exponential backoff delays and temporary account locks apply on successive failed login attempts, guarding admin and user identities against brute force attacks."
    },
    {
      title: "Content Sanitization & XSS Defense",
      desc: "Zero innerHTML policy across user, worker, and admin interfaces. All text commentary and review contents are rendered via safe native textContent DOM nodes."
    },
    {
      title: "Immutable Operational Audit Trail",
      desc: "All approval, suspension, resolution, and status changes generate an append-only audit record in Cloud Firestore with the operator's verified Firebase UID and timestamp."
    }
  ];

  for (const c of abuseControls) {
    const card = document.createElement("div");
    card.className = "admin-settings-card";
    const h4 = document.createElement("h3");
    h4.textContent = c.title;
    const bodyP = document.createElement("p");
    bodyP.textContent = c.desc;
    card.appendChild(h4);
    card.appendChild(bodyP);
    abuseGrid.appendChild(card);
  }
  container.appendChild(abuseGrid);
}

// ----------------------------------------------------------------------------
// 8. SYSTEM: Security & Abuse
// ----------------------------------------------------------------------------
async function renderSecurityView(container, options = {}) {
  const events = await getAdminSecurityEvents({ forceRefresh: Boolean(options?.forceRefresh) });
  container.replaceChildren();

  // Header
  const header = document.createElement("div");
  header.className = "admin-view-header";
  const titleBox = document.createElement("div");
  titleBox.className = "admin-view-title";
  const h2 = document.createElement("h2");
  h2.textContent = "Security & Abuse Signals";
  const p = document.createElement("p");
  p.textContent = "Real-time security signals, suspicious request detections, and client integrity logs.";
  titleBox.appendChild(h2);
  titleBox.appendChild(p);
  header.appendChild(titleBox);
  appendAdminRefreshAction(header, () => renderSecurityView(container, { forceRefresh: true }));
  container.appendChild(header);

  // Toolbar
  const toolbar = document.createElement("div");
  toolbar.className = "admin-toolbar";

  const searchBox = document.createElement("div");
  searchBox.className = "admin-toolbar-search";
  const searchInput = document.createElement("input");
  searchInput.type = "search";
  searchInput.className = "admin-search-input";
  searchInput.placeholder = "Search security signals by type, actor, or ID...";
  searchInput.value = tabFilterState.security.query || "";
  searchBox.appendChild(searchInput);

  const filtersBox = document.createElement("div");
  filtersBox.className = "admin-toolbar-filters";

  const sevSelect = document.createElement("select");
  sevSelect.className = "admin-select-input";
  [
    { val: "all", label: "All Severities" },
    { val: "high", label: "High Severity" },
    { val: "medium", label: "Medium Severity" },
    { val: "low", label: "Low Severity" }
  ].forEach((opt) => {
    const o = document.createElement("option");
    o.value = opt.val;
    o.textContent = opt.label;
    o.selected = tabFilterState.security.severity === opt.val;
    sevSelect.appendChild(o);
  });

  const resetBtn = document.createElement("button");
  resetBtn.type = "button";
  resetBtn.className = "admin-btn-subtle";
  resetBtn.textContent = "Reset";

  filtersBox.appendChild(sevSelect);
  filtersBox.appendChild(resetBtn);

  toolbar.appendChild(searchBox);
  toolbar.appendChild(filtersBox);
  container.appendChild(toolbar);

  const tableWrap = document.createElement("div");
  tableWrap.className = "admin-table-container";
  container.appendChild(tableWrap);

  const renderTable = () => {
    tableWrap.replaceChildren();

    const q = (tabFilterState.security.query || "").toLowerCase().trim();
    const sFilter = tabFilterState.security.severity;

    const filtered = events.filter((ev) => {
      if (q) {
        const idMatch = String(ev.id || "").toLowerCase().includes(q);
        const typeMatch = String(ev.type || ev.action || "").toLowerCase().includes(q);
        const actorMatch = String(ev.role || ev.actor || "").toLowerCase().includes(q);
        if (!idMatch && !typeMatch && !actorMatch) return false;
      }
      if (sFilter !== "all" && String(ev.severity || "medium").toLowerCase() !== sFilter.toLowerCase()) return false;
      return true;
    });

    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "admin-empty-state";
      const h3 = document.createElement("h3");
      h3.textContent = "No security events recorded";
      const sub = document.createElement("p");
      sub.textContent = "No anomalous or suspicious activities have been flagged.";
      empty.appendChild(h3);
      empty.appendChild(sub);
      tableWrap.appendChild(empty);
      return;
    }

    const table = document.createElement("table");
    table.className = "admin-table";

    const thead = document.createElement("thead");
    const headRow = document.createElement("tr");
    ["Event ID", "Type", "Severity", "Actor / Role", "Timestamp", "Actions"].forEach((txt) => {
      const th = document.createElement("th");
      th.textContent = txt;
      headRow.appendChild(th);
    });
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    for (const ev of filtered) {
      const row = document.createElement("tr");

      const tdId = document.createElement("td");
      tdId.textContent = String(ev.id);
      row.appendChild(tdId);

      const tdType = document.createElement("td");
      tdType.textContent = String(ev.type || ev.action || "SECURITY_SIGNAL");
      row.appendChild(tdType);

      const tdSev = document.createElement("td");
      const sevPill = document.createElement("span");
      const sevClass = (ev.severity || "medium").toLowerCase();
      sevPill.className = `admin-status-pill ${sevClass === "high" ? "suspended" : "pending"}`;
      sevPill.textContent = String(ev.severity || "Medium");
      tdSev.appendChild(sevPill);
      row.appendChild(tdSev);

      const tdActor = document.createElement("td");
      tdActor.textContent = String(ev.role || ev.actor || "anonymous");
      row.appendChild(tdActor);

      const tdTime = document.createElement("td");
      tdTime.textContent = formatDateTime(ev.timestamp);
      row.appendChild(tdTime);

      const tdActions = document.createElement("td");
      const inspectBtn = document.createElement("button");
      inspectBtn.type = "button";
      inspectBtn.className = "admin-table-btn";
      inspectBtn.textContent = "Inspect";
      inspectBtn.onclick = () => {
        const modalContent = document.createElement("div");
        const grid = document.createElement("div");
        grid.className = "admin-detail-grid";

        grid.appendChild(createDetailItem("Event ID", ev.id));
        grid.appendChild(createDetailItem("Signal Type", ev.type || ev.action || "SECURITY_SIGNAL"));
        grid.appendChild(createDetailItem("Severity Level", ev.severity || "Medium"));
        grid.appendChild(createDetailItem("Actor / Role", ev.role || ev.actor || "anonymous"));
        grid.appendChild(createDetailItem("Detected At", formatDateTime(ev.timestamp)));
        grid.appendChild(createDetailItem("Action Taken", ev.actionTaken || "Logged to audit trail"));

        // Raw Payload
        const preWrap = document.createElement("div");
        preWrap.className = "admin-detail-item full-width";
        const preLbl = document.createElement("div");
        preLbl.className = "admin-detail-label";
        preLbl.textContent = "Event Payload Data";
        const pre = document.createElement("pre");
        pre.className = "admin-detail-pre";
        pre.textContent = JSON.stringify(ev, null, 2);
        preWrap.appendChild(preLbl);
        preWrap.appendChild(pre);
        grid.appendChild(preWrap);

        modalContent.appendChild(grid);

        showDetailModal({
          title: `Security Signal #${ev.id}`,
          contentNode: modalContent,
          isWide: true
        });
      };
      tdActions.appendChild(inspectBtn);
      row.appendChild(tdActions);

      tbody.appendChild(row);
    }

    table.appendChild(tbody);
    applyResponsiveTableLabels(table);
    tableWrap.appendChild(table);
  };

  searchInput.addEventListener("input", (e) => {
    tabFilterState.security.query = e.target.value;
    renderTable();
  });

  sevSelect.addEventListener("change", (e) => {
    tabFilterState.security.severity = e.target.value;
    renderTable();
  });

  resetBtn.addEventListener("click", () => {
    tabFilterState.security = { query: "", severity: "all" };
    searchInput.value = "";
    sevSelect.value = "all";
    renderTable();
  });

  renderTable();
}

// ----------------------------------------------------------------------------
// 9. SYSTEM: Audit Log
// ----------------------------------------------------------------------------
async function renderAuditLogView(container, options = {}) {
  const logs = await getAdminAuditLogs({ forceRefresh: Boolean(options?.forceRefresh) });
  container.replaceChildren();

  const header = document.createElement("div"); header.className = "admin-view-header";
  const titleBox = document.createElement("div"); titleBox.className = "admin-view-title";
  titleBox.append(
    Object.assign(document.createElement("h2"), { textContent: "Activity History" }),
    Object.assign(document.createElement("p"), { textContent: "Permanent log of changes made by admins across workers, bookings, ads, and settings." })
  );
  header.appendChild(titleBox);
  appendAdminRefreshAction(header, () => renderAuditLogView(container, { forceRefresh: true }));
  container.appendChild(header);

  const catsBar = document.createElement("div"); catsBar.className = "admin-filter-pills";
  const cats = [
    { id: "all", label: "All" },
    { id: "workers", label: "Workers" },
    { id: "bookings", label: "Bookings" },
    { id: "ads", label: "Ads" },
    { id: "settings", label: "Settings" },
    { id: "safety", label: "Safety" }
  ];

  const getLogCat = (log) => {
    const a = String(log.action || "").toLowerCase();
    const t = String(log.targetType || "").toLowerCase();
    if (a.includes("sponsor") || a.includes("preset")) return "ads";
    if (a.includes("worker") || t.includes("worker")) return "workers";
    if (a.includes("request") || a.includes("reassign") || t.includes("request")) return "bookings";
    if (a.includes("report") || a.includes("review") || a.includes("chat") || a.includes("delet") || a.includes("strike")) return "safety";
    return "settings";
  };

  const toolbar = document.createElement("div"); toolbar.className = "admin-toolbar";
  const searchBox = document.createElement("div"); searchBox.className = "admin-toolbar-search";
  const searchInput = Object.assign(document.createElement("input"), { type: "search", className: "admin-search-input", placeholder: "Search action, admin ID, or item...", value: tabFilterState.audit.query || "" });
  searchBox.appendChild(searchInput);
  const filtersBox = document.createElement("div"); filtersBox.className = "admin-toolbar-filters";
  const exportBtn = Object.assign(document.createElement("button"), { type: "button", id: "adminExportAuditCsvBtn", className: "admin-btn-subtle", textContent: "Export CSV" });
  const resetBtn = Object.assign(document.createElement("button"), { type: "button", className: "admin-btn-subtle", textContent: "Reset" });
  filtersBox.append(resetBtn, exportBtn);
  toolbar.append(searchBox, filtersBox);
  container.append(catsBar, toolbar);

  const tableWrap = document.createElement("div"); tableWrap.className = "admin-table-container";
  container.appendChild(tableWrap);

  const getFiltered = () => {
    const q = (tabFilterState.audit.query || "").toLowerCase().trim();
    const cat = tabFilterState.audit.category || "all";
    return logs.filter((log) => {
      if (cat !== "all" && getLogCat(log) !== cat) return false;
      if (q) {
        const hay = `${log.action || ""} ${log.adminUid || ""} ${log.targetId || ""} ${log.targetType || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  };

  exportBtn.addEventListener("click", () => {
    downloadCsvFile(
      `jkfixhub-history-${new Date().toISOString().slice(0, 10)}.csv`,
      ["When", "Admin ID", "Action", "Item", "Result"],
      getFiltered().map((l) => [formatDateTime(l.timestamp), l.adminUid || "system", l.action || "", `${l.targetType || ""}: ${l.targetId || ""}`, l.result || "success"])
    );
  });

  const renderTable = () => {
    catsBar.querySelectorAll(".admin-pill-btn").forEach((b) => b.classList.toggle("active", b.dataset.cat === (tabFilterState.audit.category || "all")));
    tableWrap.replaceChildren();
    const filtered = getFiltered();
    if (filtered.length === 0) {
      const empty = document.createElement("div"); empty.className = "admin-empty-state";
      empty.appendChild(Object.assign(document.createElement("p"), { textContent: "No history entries match this filter." }));
      tableWrap.appendChild(empty); return;
    }
    const table = document.createElement("table"); table.className = "admin-table";
    const thead = document.createElement("thead"); const hr = document.createElement("tr");
    ["When", "Action", "Item", "Status"].forEach((t) => hr.appendChild(Object.assign(document.createElement("th"), { textContent: t })));
    thead.appendChild(hr); table.appendChild(thead);
    const tbody = document.createElement("tbody");
    for (const log of filtered) {
      const tr = document.createElement("tr");
      tr.appendChild(Object.assign(document.createElement("td"), { textContent: formatDateTime(log.timestamp) }));
      tr.appendChild(Object.assign(document.createElement("td"), { textContent: String(log.action || "UPDATE").replace(/_/g, " ") }));
      tr.appendChild(Object.assign(document.createElement("td"), { textContent: `${log.targetType || "item"}: ${log.targetId || "—"}` }));
      const tdRes = document.createElement("td");
      tdRes.appendChild(Object.assign(document.createElement("span"), { className: `admin-status-pill ${log.result === "success" ? "active" : "suspended"}`, textContent: log.result === "success" ? "Done" : "Issue" }));
      tr.appendChild(tdRes); tbody.appendChild(tr);
    }
    table.appendChild(tbody); applyResponsiveTableLabels(table); tableWrap.appendChild(table);
  };

  cats.forEach((c) => {
    const b = Object.assign(document.createElement("button"), { type: "button", className: "admin-pill-btn", textContent: c.label });
    b.dataset.cat = c.id;
    b.addEventListener("click", () => { tabFilterState.audit.category = c.id; renderTable(); });
    catsBar.appendChild(b);
  });
  searchInput.addEventListener("input", (e) => { tabFilterState.audit.query = e.target.value; renderTable(); });
  resetBtn.addEventListener("click", () => { tabFilterState.audit = { query: "", result: "all", category: "all" }; searchInput.value = ""; renderTable(); });
  renderTable();
}

async function renderDeletionQueueView(container, options = {}) {
  const jobs = await getAdminDeletionJobs({ forceRefresh: Boolean(options?.forceRefresh) });
  container.replaceChildren();

  const header = document.createElement("div"); header.className = "admin-view-header";
  const titleBox = document.createElement("div"); titleBox.className = "admin-view-title";
  titleBox.append(
    Object.assign(document.createElement("h2"), { textContent: "Delete Requests" }),
    Object.assign(document.createElement("p"), { textContent: "Close user account deletion requests using the simple 3-step checklist below." })
  );
  header.appendChild(titleBox);
  appendAdminRefreshAction(header, () => renderDeletionQueueView(container, { forceRefresh: true }));
  container.appendChild(header);

  const toolbar = document.createElement("div"); toolbar.className = "admin-toolbar";
  const searchBox = document.createElement("div"); searchBox.className = "admin-toolbar-search";
  const searchInput = Object.assign(document.createElement("input"), { type: "search", className: "admin-search-input", placeholder: "Search email, ID, or reason...", value: tabFilterState.deletionQueue.query || "" });
  searchBox.appendChild(searchInput);
  const filtersBox = document.createElement("div"); filtersBox.className = "admin-toolbar-filters";
  const statusSel = Object.assign(document.createElement("select"), { className: "admin-select-input" });
  [{ v: "all", l: "All Statuses" }, { v: "pending", l: "Pending" }, { v: "in_progress", l: "In Progress" }, { v: "completed", l: "Completed" }, { v: "rejected", l: "Rejected" }].forEach((o) => {
    const opt = Object.assign(document.createElement("option"), { value: o.v, textContent: o.l }); opt.selected = tabFilterState.deletionQueue.status === o.v; statusSel.appendChild(opt);
  });
  const exportBtn = Object.assign(document.createElement("button"), { type: "button", id: "adminExportDeletionQueueCsvBtn", className: "admin-btn-subtle", textContent: "Export CSV" });
  const resetBtn = Object.assign(document.createElement("button"), { type: "button", className: "admin-btn-subtle", textContent: "Reset" });
  filtersBox.append(statusSel, exportBtn, resetBtn);
  toolbar.append(searchBox, filtersBox);
  container.appendChild(toolbar);

  const tableWrap = document.createElement("div"); tableWrap.className = "admin-table-container";
  container.appendChild(tableWrap);

  const getFiltered = () => {
    const q = (tabFilterState.deletionQueue.query || "").trim().toLowerCase();
    const st = tabFilterState.deletionQueue.status || "all";
    return jobs.filter((job) => {
      const status = String(job.status || job.state || "pending").toLowerCase();
      if (st !== "all" && status !== st) return false;
      if (!q) return true;
      return `${job.id || ""} ${job.uid || ""} ${job.email || ""} ${job.role || ""} ${job.reason || ""}`.toLowerCase().includes(q);
    });
  };

  exportBtn.addEventListener("click", () => {
    downloadCsvFile(
      `jkfixhub-delete-requests-${new Date().toISOString().slice(0, 10)}.csv`,
      ["User ID", "Email", "Role", "Status", "Requested", "Note"],
      getFiltered().map((j) => [j.id || j.uid || "", j.email || "", j.role || "", j.status || j.state || "pending", formatDateTime(j.requestedAt || j.createdAt), j.adminNote || ""])
    );
  });

  const renderTable = () => {
    tableWrap.replaceChildren();
    const filtered = getFiltered();
    if (filtered.length === 0) {
      const empty = document.createElement("div"); empty.className = "admin-empty-state";
      empty.appendChild(Object.assign(document.createElement("p"), { textContent: "No delete requests match right now." }));
      tableWrap.appendChild(empty); return;
    }
    const table = document.createElement("table"); table.className = "admin-table";
    const thead = document.createElement("thead"); const hr = document.createElement("tr");
    ["User & Checklist", "Status", "Requested", "Actions"].forEach((t) => hr.appendChild(Object.assign(document.createElement("th"), { textContent: t })));
    thead.appendChild(hr); table.appendChild(thead);

    const tbody = document.createElement("tbody");
    for (const job of filtered) {
      const row = document.createElement("tr");
      const status = String(job.status || job.state || "pending").toLowerCase();
      const tdUser = document.createElement("td");
      tdUser.appendChild(Object.assign(document.createElement("strong"), { textContent: `${job.email || "No email"}${job.role ? ` (${job.role})` : ""}` }));
      tdUser.appendChild(Object.assign(document.createElement("div"), { className: "admin-cell-sub", textContent: `ID: ${job.uid || job.id || "—"}` }));
      if (status === "pending" || status === "in_progress") {
        const checklist = document.createElement("div"); checklist.className = "admin-guided-steps";
        checklist.appendChild(Object.assign(document.createElement("div"), { textContent: "1. Mark completed here after review" }));
        const step2 = document.createElement("div"); step2.className = "admin-guided-step-row";
        step2.appendChild(Object.assign(document.createElement("span"), { textContent: "2. Copy email or ID" }));
        const cpBtn = Object.assign(document.createElement("button"), { type: "button", className: "admin-table-btn", textContent: "Copy Email / ID" });
        cpBtn.onclick = async () => { const ok = await copyTextSafely(job.email || job.uid || job.id || ""); showToast(ok ? "Copied!" : "Copy failed."); };
        step2.appendChild(cpBtn);
        checklist.append(step2, Object.assign(document.createElement("div"), { textContent: "3. Remove login in Firebase Auth Console (free plan limit)" }));
        tdUser.appendChild(checklist);
      }
      row.appendChild(tdUser);

      const tdStat = document.createElement("td");
      tdStat.appendChild(Object.assign(document.createElement("span"), { className: `admin-status-pill ${status === "completed" ? "active" : status === "rejected" ? "suspended" : "pending"}`, textContent: status.replace("_", " ") }));
      row.appendChild(tdStat);
      row.appendChild(Object.assign(document.createElement("td"), { textContent: formatDateTime(job.requestedAt || job.createdAt) }));

      const tdAct = document.createElement("td"); const box = Object.assign(document.createElement("div"), { className: "admin-table-actions" });
      if (status !== "completed") {
        const doneBtn = Object.assign(document.createElement("button"), { type: "button", className: "admin-table-btn approve", textContent: "Mark Completed" });
        doneBtn.onclick = () => showReasonConfirmModal({
          title: `Complete Delete Request`,
          description: "Remember to delete this login in Firebase Auth Console after marking completed here.",
          reasonLabel: "Note (optional)", placeholder: "e.g., Login removed in Firebase Console", confirmText: "Mark Completed",
          onConfirm: async (note) => { const res = await updateAdminDeletionJobStatus(job.id, "completed", currentAdmin.uid, note); if (res.success) { job.status = "completed"; job.adminNote = note; showToast("Marked completed."); renderTable(); } }
        });
        box.appendChild(doneBtn);
      }
      box.appendChild(buildRowMoreMenu([
        status !== "in_progress" ? { label: "Mark In Progress", onClick: async () => { const res = await updateAdminDeletionJobStatus(job.id, "in_progress", currentAdmin.uid, ""); if (res.success) { job.status = "in_progress"; renderTable(); } } } : null,
        status !== "rejected" ? { label: "Reject Request", danger: true, onClick: () => showReasonConfirmModal({ title: "Reject Delete Request", description: "Explain why this request was rejected.", reasonLabel: "Note (optional)", confirmText: "Reject", onConfirm: async (note) => { const res = await updateAdminDeletionJobStatus(job.id, "rejected", currentAdmin.uid, note); if (res.success) { job.status = "rejected"; renderTable(); } } }) } : null
      ]));
      tdAct.appendChild(box); row.appendChild(tdAct); tbody.appendChild(row);
    }
    table.appendChild(tbody); applyResponsiveTableLabels(table); tableWrap.appendChild(table);
  };

  searchInput.addEventListener("input", (e) => { tabFilterState.deletionQueue.query = e.target.value; renderTable(); });
  statusSel.addEventListener("change", (e) => { tabFilterState.deletionQueue.status = e.target.value; renderTable(); });
  resetBtn.addEventListener("click", () => { tabFilterState.deletionQueue = { query: "", status: "all" }; searchInput.value = ""; statusSel.value = "all"; renderTable(); });
  renderTable();
}

// ----------------------------------------------------------------------------
// 9C. TRUST & SAFETY: Chat Moderation (/chats)
// ----------------------------------------------------------------------------
async function renderChatModerationView(container, options = {}) {
  const chats = await getAdminChats({ forceRefresh: Boolean(options?.forceRefresh) });
  container.replaceChildren();

  const header = document.createElement("div"); header.className = "admin-view-header";
  const titleBox = document.createElement("div"); titleBox.className = "admin-view-title";
  titleBox.append(
    Object.assign(document.createElement("h2"), { textContent: "Chat Control" }),
    Object.assign(document.createElement("p"), { textContent: "Pick a chat room on the left to inspect details or pause/resume messaging safely." })
  );
  header.appendChild(titleBox);
  appendAdminRefreshAction(header, () => renderChatModerationView(container, { forceRefresh: true }));
  container.appendChild(header);

  const toolbar = document.createElement("div"); toolbar.className = "admin-toolbar";
  const searchBox = document.createElement("div"); searchBox.className = "admin-toolbar-search";
  const searchInput = Object.assign(document.createElement("input"), { type: "search", className: "admin-search-input", placeholder: "Search booking ID, user ID, or message...", value: tabFilterState.chatModeration.query || "" });
  searchBox.appendChild(searchInput);
  const filtersBox = document.createElement("div"); filtersBox.className = "admin-toolbar-filters";
  const statusSel = Object.assign(document.createElement("select"), { className: "admin-select-input" });
  [{ v: "all", l: "All Chats" }, { v: "active", l: "Active" }, { v: "frozen", l: "Frozen" }].forEach((o) => {
    const opt = Object.assign(document.createElement("option"), { value: o.v, textContent: o.l }); opt.selected = tabFilterState.chatModeration.status === o.v; statusSel.appendChild(opt);
  });
  filtersBox.appendChild(statusSel); toolbar.append(searchBox, filtersBox);
  container.appendChild(toolbar);

  const split = document.createElement("div"); split.className = "admin-chat-split";
  const listCol = document.createElement("div"); listCol.className = "admin-chat-list";
  const detailCol = document.createElement("section"); detailCol.className = "admin-chat-detail-card";
  split.append(listCol, detailCol);
  container.appendChild(split);

  let selectedChatId = pendingOpenChatId || (chats[0] ? String(chats[0].id) : null);
  pendingOpenChatId = null;

  const getFiltered = () => {
    const q = (tabFilterState.chatModeration.query || "").trim().toLowerCase();
    const st = tabFilterState.chatModeration.status || "all";
    return chats.filter((c) => {
      const frozen = c.isFrozen === true;
      if (st === "frozen" && !frozen) return false;
      if (st === "active" && frozen) return false;
      if (!q) return true;
      return `${c.id || ""} ${Array.isArray(c.participants) ? c.participants.join(" ") : ""} ${c.lastMessage || ""}`.toLowerCase().includes(q);
    });
  };

  const renderDetail = (chat) => {
    stopAdminChatListener();
    detailCol.replaceChildren();
    if (!chat) {
      detailCol.appendChild(Object.assign(document.createElement("p"), { textContent: "Select a chat room on the left to inspect or freeze messaging." }));
      return;
    }
    const frozen = chat.isFrozen === true;
    if (frozen) {
      detailCol.appendChild(Object.assign(document.createElement("div"), { className: "admin-alert-banner", textContent: `Frozen: ${chat.frozenReason || "Paused by admin for safety review."}` }));
    }
    detailCol.appendChild(Object.assign(document.createElement("h3"), { textContent: `Chat #${chat.id}` }));
    const grid = document.createElement("div"); grid.className = "admin-detail-grid";
    const parts = Array.isArray(chat.participants) ? chat.participants : [];
    const targetWorkerUid = String(chat.workerUid || chat.workerId || parts[1] || "");
    const targetCustomerUid = String(chat.customerUid || chat.customerId || parts[0] || "");
    grid.append(
      createDetailItem("Status", frozen ? "Frozen (Read-Only)" : "Active"),
      createDetailItem("Last Activity", formatDateTime(chat.lastMessageAt || chat.updatedAt || chat.createdAt)),
      createDetailItem("Participants", parts.length > 0 ? parts.join(", ") : "—", true),
      createDetailItem("Last Message Preview", chat.lastMessage || "No preview text", true)
    );
    detailCol.appendChild(grid);

    const acts = document.createElement("div"); acts.className = "admin-table-actions";
    const freezeBtn = Object.assign(document.createElement("button"), { type: "button", className: frozen ? "admin-btn-primary" : "admin-btn-danger", textContent: frozen ? "Unfreeze Chat" : "Freeze Chat" });
    freezeBtn.onclick = () => {
      const shouldFreeze = !frozen;
      showReasonConfirmModal({
        title: shouldFreeze ? `Freeze Chat #${chat.id}` : `Unfreeze Chat #${chat.id}`,
        description: shouldFreeze ? "Both users will see a paused notice and cannot send new messages." : "Allow messaging again in this chat.",
        reasonLabel: shouldFreeze ? "Reason (shown in chat)" : "Note (saved in History)",
        required: shouldFreeze, confirmText: shouldFreeze ? "Freeze Chat" : "Unfreeze Chat",
        onConfirm: async (reason) => {
          const res = await updateAdminChatFreezeStatus(chat.id, shouldFreeze, currentAdmin.uid, reason);
          if (res && res.success) {
            chat.isFrozen = shouldFreeze; chat.frozenReason = shouldFreeze ? reason : "";
            showToast(shouldFreeze ? "Chat frozen." : "Chat unfrozen.");
            renderSplit();
          } else showToast(res?.error || "Update failed.");
        }
      });
    };
    acts.appendChild(freezeBtn);
    if (targetWorkerUid) {
      const openWBtn = Object.assign(document.createElement("button"), { type: "button", className: "admin-btn-subtle", textContent: "Open Worker Profile" });
      openWBtn.onclick = () => { pendingOpenWorkerId = targetWorkerUid; navigateToTab("workers"); };
      acts.appendChild(openWBtn);
    }
    detailCol.appendChild(acts);

    // Live Read-Only Transcript (canonical v25 chat-order.js sorting)
    const txSection = document.createElement("div");
    txSection.className = "admin-chat-transcript-wrap";
    const txHead = document.createElement("div");
    txHead.className = "admin-chat-transcript-head";
    txHead.append(
      Object.assign(document.createElement("strong"), { textContent: "Message Transcript (Read-Only)" }),
      Object.assign(document.createElement("span"), { className: "admin-cell-sub", textContent: "Ordered chronologically via chat-order.js" })
    );
    const txList = document.createElement("div");
    txList.className = "admin-chat-transcript";
    txList.setAttribute("role", "log");
    txList.setAttribute("aria-live", "polite");
    txList.appendChild(Object.assign(document.createElement("div"), { className: "admin-cell-sub", textContent: "Loading messages..." }));
    txSection.append(txHead, txList);
    detailCol.appendChild(txSection);

    const renderMessages = (rawMessages) => {
      txList.replaceChildren();
      const sorted = sortChatMessages(Array.isArray(rawMessages) ? rawMessages : []);
      if (sorted.length === 0) {
        txList.appendChild(Object.assign(document.createElement("div"), { className: "admin-cell-sub", textContent: "No messages recorded in this thread yet." }));
        return;
      }
      sorted.forEach((msg) => {
        const sender = String(msg.senderId || msg.senderUid || "");
        const roleLabel = sender && targetWorkerUid && sender === targetWorkerUid
          ? "Worker"
          : (sender && targetCustomerUid && sender === targetCustomerUid ? "Customer" : "Participant");
        const row = document.createElement("article");
        row.className = `admin-chat-msg${roleLabel === "Worker" ? " is-worker" : ""}`;
        const meta = document.createElement("div");
        meta.className = "admin-chat-msg-meta";
        const roleSpan = Object.assign(document.createElement("span"), {
          className: `admin-status-pill ${roleLabel === "Worker" ? "info" : "active"}`,
          textContent: `${roleLabel}${sender ? ` · ${sender.slice(0, 6)}` : ""}`
        });
        const isPending = Boolean(msg._hasPendingWrites === true || (msg.serverCreatedAt === null && Object.prototype.hasOwnProperty.call(msg, "serverCreatedAt")));
        const timeText = isPending
          ? "Pending sync"
          : formatDateTime(msg.serverCreatedAt || msg.sentAt || msg.timestamp || msg.createdAt, "Unknown time");
        const timeSpan = Object.assign(document.createElement("small"), { textContent: timeText });
        meta.append(roleSpan, timeSpan);
        const body = Object.assign(document.createElement("p"), {
          className: "admin-chat-msg-text",
          textContent: String(msg.text || msg.message || "")
        });
        row.append(meta, body);
        txList.appendChild(row);
      });
    };

    const thisChatId = String(chat.id);
    activeAdminChatId = thisChatId;
    const attachListener = () => {
      txList.replaceChildren(Object.assign(document.createElement("div"), { className: "admin-cell-sub", textContent: "Loading messages..." }));
      subscribeToFirestoreChatMessages(
        thisChatId,
        (msgs) => {
          if (activeAdminChatId !== thisChatId) return;
          renderMessages(msgs);
        },
        (err) => {
          if (activeAdminChatId !== thisChatId) return;
          txList.replaceChildren();
          const errMsg = Object.assign(document.createElement("div"), {
            className: "admin-alert-banner",
            textContent: err?.message || "Unable to load messages for this chat."
          });
          const retryBtn = Object.assign(document.createElement("button"), {
            type: "button",
            className: "admin-btn-subtle",
            textContent: "Retry Transcript"
          });
          retryBtn.onclick = attachListener;
          txList.append(errMsg, retryBtn);
        }
      ).then((unsub) => {
        if (activeAdminChatId !== thisChatId) {
          if (typeof unsub === "function") try { unsub(); } catch (_) {}
          return;
        }
        activeAdminChatUnsub = unsub;
      }).catch(() => {});
    };
    attachListener();
  };

  const renderSplit = () => {
    listCol.replaceChildren();
    const filtered = getFiltered();
    if (filtered.length === 0) {
      listCol.appendChild(Object.assign(document.createElement("div"), { className: "admin-empty-state", textContent: "No chat rooms match." }));
      renderDetail(null); return;
    }
    if (!filtered.some((c) => String(c.id) === String(selectedChatId))) selectedChatId = String(filtered[0].id);
    filtered.forEach((chat) => {
      const frozen = chat.isFrozen === true;
      const item = Object.assign(document.createElement("button"), { type: "button", className: `admin-chat-list-item${String(chat.id) === String(selectedChatId) ? " active" : ""}` });
      const top = Object.assign(document.createElement("div"), { className: "admin-preset-head" });
      top.append(Object.assign(document.createElement("strong"), { textContent: `#${String(chat.id).slice(0, 14)}` }), Object.assign(document.createElement("span"), { className: `admin-status-pill ${frozen ? "suspended" : "active"}`, textContent: frozen ? "Frozen" : "Active" }));
      const preview = Object.assign(document.createElement("small"), { textContent: chat.lastMessage ? String(chat.lastMessage).slice(0, 64) : "Tap to inspect details" });
      item.append(top, preview);
      item.onclick = () => { selectedChatId = String(chat.id); renderSplit(); };
      listCol.appendChild(item);
    });
    renderDetail(filtered.find((c) => String(c.id) === String(selectedChatId)) || null);
  };

  searchInput.addEventListener("input", (e) => { tabFilterState.chatModeration.query = e.target.value; renderSplit(); });
  statusSel.addEventListener("change", (e) => { tabFilterState.chatModeration.status = e.target.value; renderSplit(); });
  renderSplit();
}

// ----------------------------------------------------------------------------
// 10. SYSTEM: Platform Architecture & Settings
// ----------------------------------------------------------------------------
async function renderSettingsView(container) {
  const liveConfig = await getAdminPlatformConfig();
  container.replaceChildren();

  // Header
  const header = document.createElement("div");
  header.className = "admin-view-header";
  const titleBox = document.createElement("div");
  titleBox.className = "admin-view-title";
  const h2 = document.createElement("h2");
  h2.textContent = "Settings & Platform Architecture";
  const p = document.createElement("p");
  p.textContent = "Appearance preferences, active taxonomy summary, cloud infrastructure status, and authorization baseline.";
  titleBox.appendChild(h2);
  titleBox.appendChild(p);
  header.appendChild(titleBox);
  container.appendChild(header);

  const grid = document.createElement("div");
  grid.className = "admin-settings-grid";

  // Card 0: Appearance / Theme Preference
  const themeCard = document.createElement("div");
  themeCard.className = "admin-settings-card";
  const themeH3 = document.createElement("h3");
  themeH3.textContent = "Admin Interface Theme";
  const themeP = document.createElement("p");
  themeP.textContent = "Follow your device theme automatically, or pick Light Mode or Dark Mode.";
  const themeBtns = document.createElement("div");
  themeBtns.className = "admin-table-actions";
  const systemBtn = document.createElement("button");
  systemBtn.type = "button";
  systemBtn.className = "admin-btn-subtle";
  systemBtn.setAttribute("data-theme-choice", "system");
  systemBtn.textContent = "◐ System (Auto)";
  const lightBtn = document.createElement("button");
  lightBtn.type = "button";
  lightBtn.className = "admin-btn-subtle";
  lightBtn.setAttribute("data-theme-choice", "light");
  lightBtn.textContent = "☀️ Light Theme";
  const darkBtn = document.createElement("button");
  darkBtn.type = "button";
  darkBtn.className = "admin-btn-subtle";
  darkBtn.setAttribute("data-theme-choice", "dark");
  darkBtn.textContent = "🌙 Dark Theme";
  const activeMode = (typeof window !== "undefined" && window.__jkTheme?.getThemeMode)
    ? window.__jkTheme.getThemeMode()
    : "system";
  [
    { el: systemBtn, mode: "system" },
    { el: lightBtn, mode: "light" },
    { el: darkBtn, mode: "dark" }
  ].forEach(({ el, mode }) => {
    const isSel = mode === activeMode;
    el.classList.toggle("active", isSel);
    el.setAttribute("aria-pressed", isSel ? "true" : "false");
    el.setAttribute("aria-checked", isSel ? "true" : "false");
  });
  themeBtns.append(systemBtn, lightBtn, darkBtn);
  themeCard.append(themeH3, themeP, themeBtns);
  grid.appendChild(themeCard);

  // Card 0b: Personal CR7 #7 Preferences (Admin-only localStorage)
  const cr7Card = document.createElement("div");
  cr7Card.className = "admin-settings-card";
  cr7Card.append(
    Object.assign(document.createElement("h3"), { textContent: "CR7 #7 Personal Preferences (Admin Only)" }),
    Object.assign(document.createElement("p"), { textContent: "Saved only in your browser. Never shown on the public website." })
  );
  const cr7Acts = document.createElement("div");
  cr7Acts.className = "admin-table-actions";
  const cState = getCr7State();
  const cSkinBtn = Object.assign(document.createElement("button"), { type: "button", className: "admin-btn-subtle", textContent: cState.skinEnabled ? "Gold Skin: ON" : "Gold Skin: OFF" });
  cSkinBtn.onclick = () => { const on = setCr7Skin(!getCr7State().skinEnabled); cSkinBtn.textContent = on ? "Gold Skin: ON" : "Gold Skin: OFF"; };
  const cMuteBtn = Object.assign(document.createElement("button"), { type: "button", className: "admin-btn-subtle", textContent: cState.muted ? "FX: Muted" : "FX: ON" });
  cMuteBtn.onclick = () => { const m = setCr7Muted(!getCr7State().muted); cMuteBtn.textContent = m ? "FX: Muted" : "FX: ON"; };
  const cTestBtn = Object.assign(document.createElement("button"), { type: "button", className: "admin-btn-primary", textContent: "Test SIUUU!" });
  cTestBtn.onclick = () => triggerSiuuuCelebration("Private Admin Tribute — #7", { force: true });
  cr7Acts.append(cSkinBtn, cMuteBtn, cTestBtn);
  cr7Card.appendChild(cr7Acts);
  grid.appendChild(cr7Card);

  // Card 1: Platform Identity
  const idCard = document.createElement("div");
  idCard.className = "admin-settings-card";
  const idH3 = document.createElement("h3");
  idH3.textContent = "Platform Identity & Version";
  const idP = document.createElement("p");
  idP.textContent = "Official production specifications for [JK] FixHub.";
  const idDetail = document.createElement("div");
  idDetail.className = "admin-detail-grid";
  idDetail.appendChild(createDetailItem("Platform Release", "JK FixHub 2.0 (Platform Control Centre)"));
  idDetail.appendChild(createDetailItem("Firebase Project", "jkfixhub"));
  idDetail.appendChild(createDetailItem("Authorization Mode", "Server-Side Firestore RBAC (/admins/{uid})"));
  idDetail.appendChild(createDetailItem("Security Baseline", "Fail-Closed + Immutable Audit Logs"));
  idCard.appendChild(idH3);
  idCard.appendChild(idP);
  idCard.appendChild(idDetail);
  grid.appendChild(idCard);

  // Card 2: Service Taxonomy (Live Configured Services)
  const taxCard = document.createElement("div");
  taxCard.className = "admin-settings-card";
  const taxH3 = document.createElement("h3");
  taxH3.textContent = `Configured Services (${liveConfig.services.length})`;
  const taxP = document.createElement("p");
  taxP.textContent = "Managed dynamically via Services and Districts. Disabled services preserve historical requests.";
  const taxTags = document.createElement("div");
  taxTags.className = "admin-tag-cloud";
  liveConfig.services.forEach((svc) => {
    const t = document.createElement("span");
    t.className = `admin-status-pill ${svc.enabled !== false ? "enabled" : "disabled"}`;
    t.textContent = svc.enabled !== false ? svc.name : `${svc.name} (Off)`;
    taxTags.appendChild(t);
  });
  taxCard.appendChild(taxH3);
  taxCard.appendChild(taxP);
  taxCard.appendChild(taxTags);
  grid.appendChild(taxCard);

  // Card 3: Geographic Coverage (Live Districts)
  const distCard = document.createElement("div");
  distCard.className = "admin-settings-card";
  const distH3 = document.createElement("h3");
  distH3.textContent = `Territorial Coverage (${liveConfig.districts.length} Districts)`;
  const distP = document.createElement("p");
  distP.textContent = "Active Jammu & Kashmir operational districts managed in Services and Districts.";
  const distTags = document.createElement("div");
  distTags.className = "admin-tag-cloud";
  liveConfig.districts.forEach((dist) => {
    const t = document.createElement("span");
    t.className = `admin-status-pill ${dist.enabled !== false ? "enabled" : "disabled"}`;
    t.textContent = dist.enabled !== false ? dist.name : `${dist.name} (Off)`;
    distTags.appendChild(t);
  });
  distCard.appendChild(distH3);
  distCard.appendChild(distP);
  distCard.appendChild(distTags);
  grid.appendChild(distCard);

  // Card 4: Cloud Infrastructure Status
  const infraCard = document.createElement("div");
  infraCard.className = "admin-settings-card";
  const infraH3 = document.createElement("h3");
  infraH3.textContent = "Cloud Infrastructure & Backend State";
  const infraP = document.createElement("p");
  infraP.textContent = "Status of connected Firebase backend resources.";
  const infraDetail = document.createElement("div");
  infraDetail.className = "admin-detail-grid";
  infraDetail.appendChild(createDetailItem("Firebase Authentication", "Active (Email/Password, Email Verification)"));
  infraDetail.appendChild(createDetailItem("Cloud Firestore", "Active (Multi-region production database)"));
  infraDetail.appendChild(createDetailItem("Cloud Storage", "Pending Step 18 (Honest indicator, not configured)"));
  infraDetail.appendChild(createDetailItem("Push Notifications", "In-App Polling / Web Notifications"));
  infraCard.appendChild(infraH3);
  infraCard.appendChild(infraP);
  infraCard.appendChild(infraDetail);
  grid.appendChild(infraCard);

  // Card 5: Security Architecture Policy
  const secCard = document.createElement("div");
  secCard.className = "admin-settings-card";
  const secH3 = document.createElement("h3");
  secH3.textContent = "Security & Access Control Architecture";
  const secP = document.createElement("p");
  secP.textContent = "Security policies governing client and administrator privileges.";
  const secDetail = document.createElement("div");
  secDetail.className = "admin-detail-grid";
  secDetail.appendChild(createDetailItem("Firestore Security Rules", "Compiled & Released (Strict Server-Side Enforcement)"));
  secDetail.appendChild(createDetailItem("Admin Document Gate", "admins/{request.auth.uid} document required"));
  secDetail.appendChild(createDetailItem("Session Revocation", "Immediate sign-out on auth state change or role denial"));
  secDetail.appendChild(createDetailItem("Audit Logging", "Server Timestamp, Admin UID, Immutable /auditLogs records"));
  secCard.appendChild(secH3);
  secCard.appendChild(secP);
  secCard.appendChild(secDetail);
  grid.appendChild(secCard);

  container.appendChild(grid);
}

// ----------------------------------------------------------------------------
// Application Lifecycle, Dynamic Shell Mounting & Event Binding
// ----------------------------------------------------------------------------
function mountAdminShell(adminSession) {
  const appSection = document.getElementById("adminAppSection");
  if (!appSection) return;

  // Clear container and attach privileged layout
  appSection.replaceChildren();
  appSection.className = "admin-shell";
  appSection.hidden = false;

  // 1. Topbar
  const header = document.createElement("header");
  header.className = "admin-topbar";

  const topbarLeft = document.createElement("div");
  topbarLeft.className = "admin-topbar-left";

  // Mobile drawer toggle button
  const mobileToggleBtn = document.createElement("button");
  mobileToggleBtn.id = "adminNavToggleBtn";
  mobileToggleBtn.type = "button";
  mobileToggleBtn.className = "admin-mobile-toggle";
  mobileToggleBtn.setAttribute("aria-label", "Toggle navigation menu");
  mobileToggleBtn.setAttribute("aria-controls", "adminSidebar");
  mobileToggleBtn.setAttribute("aria-expanded", "false");
  mobileToggleBtn.textContent = "☰";

  const brandLogo = document.createElement("div");
  brandLogo.className = "admin-brand-logo";

  const brandMark = document.createElement("span");
  brandMark.className = "admin-brand-mark";
  brandMark.textContent = "JK";

  const brandTitle = document.createElement("span");
  brandTitle.className = "admin-brand-title";
  brandTitle.textContent = "FixHub";

  brandLogo.appendChild(brandMark);
  brandLogo.appendChild(brandTitle);

  const privilegedBadge = document.createElement("span");
  privilegedBadge.className = "admin-badge-privileged";
  privilegedBadge.textContent = "Admin";

  topbarLeft.appendChild(mobileToggleBtn);
  topbarLeft.appendChild(brandLogo);
  topbarLeft.appendChild(privilegedBadge);

  const topbarCenter = document.createElement("div");
  topbarCenter.className = "admin-topbar-center";

  const breadcrumb = document.createElement("div");
  breadcrumb.id = "adminTopbarBreadcrumb";
  breadcrumb.className = "admin-topbar-breadcrumb";
  breadcrumb.textContent = "Home / Today";
  topbarCenter.appendChild(breadcrumb);

  const secPill = document.createElement("div");
  secPill.id = "adminTopbarSecurityPill";
  secPill.className = "admin-security-state-pill";
  const secDot = document.createElement("span");
  secDot.className = "admin-sec-dot";
  const secText = document.createElement("span");
  secText.id = "adminTopbarSecurityText";
  secText.textContent = "Website Live";
  secPill.appendChild(secDot);
  secPill.appendChild(secText);
  topbarCenter.appendChild(secPill);

  const topbarRight = document.createElement("div");
  topbarRight.className = "admin-topbar-right";

  const cmdkBtn = document.createElement("button");
  cmdkBtn.id = "adminCmdkTriggerBtn";
  cmdkBtn.type = "button";
  cmdkBtn.className = "admin-cmdk-trigger";
  cmdkBtn.title = "Quick search & jump (Ctrl+K)";
  const cmdkLbl = document.createElement("span");
  cmdkLbl.textContent = "Search ";
  const cmdkKbd = document.createElement("span");
  cmdkKbd.className = "admin-cmdk-kbd";
  cmdkKbd.textContent = "(Ctrl+K)";
  cmdkBtn.append(cmdkLbl, cmdkKbd);
  cmdkBtn.addEventListener("click", () => openAdminCommandPalette());
  topbarRight.appendChild(cmdkBtn);

  const cr7Btn = document.createElement("button");
  cr7Btn.id = "adminCr7TopbarBtn";
  cr7Btn.type = "button";
  cr7Btn.className = "admin-cr7-topbar-btn";
  cr7Btn.title = "Private CR7 #7 Tribute — Trigger SIUUU!";
  cr7Btn.setAttribute("aria-label", "CR7 number 7 tribute celebration");
  cr7Btn.append(buildSevenCrestSvg("admin-cr7-crest"), document.createTextNode("#7"));
  cr7Btn.addEventListener("click", () => triggerSiuuuCelebration("Private Admin Tribute — #7", { showToast }));
  topbarRight.appendChild(cr7Btn);

  const topRefreshBtn = document.createElement("button");
  topRefreshBtn.id = "adminTopbarRefreshBtn";
  topRefreshBtn.type = "button";
  topRefreshBtn.className = "admin-btn-subtle admin-topbar-refresh-btn";
  topRefreshBtn.textContent = "↻ Refresh";
  topRefreshBtn.title = "Refresh active view from Firestore";
  topRefreshBtn.addEventListener("click", () => {
    if (!currentAdmin || currentAdmin.role !== "admin" || currentAdmin.active !== true) return;
    renderActiveView({ forceRefresh: true });
    showToast("Refreshed current view.");
  });
  topbarRight.appendChild(topRefreshBtn);

  const themeToggleBtn = document.createElement("button");
  themeToggleBtn.id = "adminThemeToggleBtn";
  themeToggleBtn.type = "button";
  themeToggleBtn.className = "admin-theme-toggle-btn";
  themeToggleBtn.setAttribute("data-theme-toggle", "");
  themeToggleBtn.setAttribute("aria-label", "Theme: System Auto. Click to cycle System, Light, or Dark.");
  themeToggleBtn.title = "Switch theme (Auto / Light / Dark)";
  const themeIconSpan = document.createElement("span");
  themeIconSpan.className = "admin-theme-icon";
  themeIconSpan.setAttribute("aria-hidden", "true");
  themeIconSpan.textContent = "◐";
  const themeLabelSpan = document.createElement("span");
  themeLabelSpan.className = "admin-theme-label";
  themeLabelSpan.textContent = "Auto";
  themeToggleBtn.append(themeIconSpan, themeLabelSpan);

  const sessionBadge = document.createElement("div");
  sessionBadge.className = "admin-session-badge";

  const statusDot = document.createElement("span");
  statusDot.className = "admin-status-dot";

  const identityDisplay = document.createElement("span");
  identityDisplay.id = "adminIdentityDisplay";
  identityDisplay.textContent = `${adminSession.displayName || "Administrator"} (${adminSession.email || adminSession.uid})`;

  sessionBadge.appendChild(statusDot);
  sessionBadge.appendChild(identityDisplay);

  const signOutBtn = document.createElement("button");
  signOutBtn.id = "adminSignOutBtn";
  signOutBtn.type = "button";
  signOutBtn.className = "admin-btn-subtle";
  signOutBtn.textContent = "Sign Out";
  signOutBtn.addEventListener("click", async () => {
    stopAdminChatListener();
    invalidateAdminStatsCache();
    await signOutAdmin();
    showToast("Signed out from administration session.");
  });

  topbarRight.appendChild(themeToggleBtn);
  topbarRight.appendChild(sessionBadge);
  topbarRight.appendChild(signOutBtn);

  header.appendChild(topbarLeft);
  header.appendChild(topbarCenter);
  header.appendChild(topbarRight);

  // 2. Main Layout (Sidebar Drawer + Overlay + Content)
  const layout = document.createElement("div");
  layout.className = "admin-layout";

  // Backdrop overlay for mobile drawer
  const overlay = document.createElement("div");
  overlay.id = "adminSidebarOverlay";
  overlay.className = "admin-sidebar-overlay";

  // Sidebar Navigation Drawer
  const nav = document.createElement("nav");
  nav.id = "adminSidebar";
  nav.className = "admin-sidebar";
  nav.setAttribute("aria-label", "Admin Navigation");

  // Drawer mobile header
  const drawerHeader = document.createElement("div");
  drawerHeader.className = "admin-drawer-header";
  const drawerTitle = document.createElement("span");
  drawerTitle.className = "admin-drawer-title";
  drawerTitle.textContent = "Navigation";
  const drawerCloseBtn = document.createElement("button");
  drawerCloseBtn.type = "button";
  drawerCloseBtn.className = "admin-drawer-close";
  drawerCloseBtn.setAttribute("aria-label", "Close navigation drawer");
  drawerCloseBtn.textContent = "×";
  drawerHeader.appendChild(drawerTitle);
  drawerHeader.appendChild(drawerCloseBtn);
  nav.appendChild(drawerHeader);

  // Sidebar Quick Filter Input
  const filterWrap = document.createElement("div");
  filterWrap.className = "admin-sidebar-filter-wrap";
  const sidebarFilter = document.createElement("input");
  sidebarFilter.id = "adminSidebarSearch";
  sidebarFilter.type = "search";
  sidebarFilter.className = "admin-sidebar-filter";
  sidebarFilter.placeholder = "Jump to section…";
  sidebarFilter.setAttribute("aria-label", "Filter admin navigation sections");
  filterWrap.appendChild(sidebarFilter);
  nav.appendChild(filterWrap);

  // Grouped Navigation
  NAV_GROUPS.forEach((group) => {
    const groupEl = document.createElement("div");
    groupEl.className = "admin-nav-group";

    const groupTitle = document.createElement("div");
    groupTitle.className = "admin-nav-group-title";
    groupTitle.textContent = group.category;
    groupEl.appendChild(groupTitle);

    const itemsBox = document.createElement("div");
    itemsBox.className = "admin-nav-group-items";

    group.items.forEach((item) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `admin-nav-item${item.id === activeTab ? " active" : ""}`;
      btn.dataset.adminTab = item.id;
      btn.dataset.keywords = `${item.label} ${group.category} ${item.keywords || ""}`.toLowerCase();

      const iconSpan = document.createElement("span");
      iconSpan.className = "admin-nav-icon";
      iconSpan.setAttribute("aria-hidden", "true");
      iconSpan.textContent = item.icon;

      const labelSpan = document.createElement("span");
      labelSpan.className = "admin-nav-label";
      labelSpan.textContent = item.label;

      btn.appendChild(iconSpan);
      btn.appendChild(labelSpan);

      btn.addEventListener("click", () => {
        if (!currentAdmin || currentAdmin.role !== "admin" || currentAdmin.active !== true) return;
        navigateToTab(item.id);
      });

      itemsBox.appendChild(btn);
    });

    groupEl.appendChild(itemsBox);
    nav.appendChild(groupEl);
  });

  sidebarFilter.addEventListener("input", () => {
    const q = sidebarFilter.value.trim().toLowerCase();
    nav.querySelectorAll(".admin-nav-group").forEach((grpEl) => {
      let visibleCount = 0;
      grpEl.querySelectorAll(".admin-nav-item").forEach((btn) => {
        const match = !q || String(btn.dataset.keywords || "").includes(q);
        btn.hidden = !match;
        if (match) visibleCount++;
      });
      grpEl.hidden = visibleCount === 0;
    });
  });

  // Founder / Developer Credit & Platform Handle
  const sidebarCredit = document.createElement("div");
  sidebarCredit.className = "admin-sidebar-credit";
  const creditText = document.createElement("span");
  creditText.textContent = "Developed by Uz4ir7";
  const igLink = document.createElement("a");
  igLink.href = "https://www.instagram.com/jkfixhub/";
  igLink.target = "_blank";
  igLink.rel = "noopener noreferrer";
  igLink.className = "admin-social-link";
  igLink.title = "Official Instagram @jkfixhub";
  igLink.textContent = "@jkfixhub";
  sidebarCredit.appendChild(creditText);
  sidebarCredit.appendChild(document.createTextNode(" · "));
  sidebarCredit.appendChild(igLink);
  nav.appendChild(sidebarCredit);

  // Mobile Drawer Toggle handlers
  const toggleDrawer = () => {
    const isOpen = nav.classList.toggle("nav-open");
    overlay.classList.toggle("active", isOpen);
    mobileToggleBtn.setAttribute("aria-expanded", isOpen ? "true" : "false");
  };

  const closeDrawer = () => {
    nav.classList.remove("nav-open");
    overlay.classList.remove("active");
    mobileToggleBtn.setAttribute("aria-expanded", "false");
  };

  mobileToggleBtn.addEventListener("click", toggleDrawer);
  overlay.addEventListener("click", closeDrawer);
  drawerCloseBtn.addEventListener("click", closeDrawer);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && nav.classList.contains("nav-open")) closeDrawer();
  });

  // Main Content Area
  const mainContent = document.createElement("main");
  mainContent.className = "admin-content";
  mainContent.id = "adminMainContent";

  layout.appendChild(overlay);
  layout.appendChild(nav);
  layout.appendChild(mainContent);

  appSection.appendChild(header);
  appSection.appendChild(layout);

  renderActiveView();
}

function openAdminCommandPalette() {
  const backdrop = document.getElementById("adminCmdkBackdrop");
  const input = document.getElementById("adminCmdkInput");
  const listEl = document.getElementById("adminCmdkList");
  if (!backdrop || !input || !listEl) return;

  const close = () => { backdrop.hidden = true; };
  backdrop.onclick = (ev) => { if (ev.target === backdrop) close(); };

  const buildItems = () => {
    const items = [
      { label: "Home — Today", group: "Section", run: () => navigateToTab("home") },
      { label: "Numbers & Charts", group: "Section", run: () => navigateToTab("analytics") },
      { label: "Workers", group: "People & Jobs", run: () => navigateToTab("workers") },
      { label: "Customers", group: "People & Jobs", run: () => navigateToTab("customers") },
      { label: "Bookings", group: "People & Jobs", run: () => navigateToTab("requests") },
      { label: "Delete Requests", group: "People & Jobs", run: () => navigateToTab("deletion-queue") },
      { label: "Reviews", group: "Safety", run: () => navigateToTab("reviews") },
      { label: "Low-Rating Reviews (1–2★)", group: "Safety", run: () => { tabFilterState.reviews = { query: "", status: "all", rating: "low", sort: "newest" }; navigateToTab("reviews"); } },
      { label: "Reports", group: "Safety", run: () => navigateToTab("reports") },
      { label: "Chat Control", group: "Safety", run: () => navigateToTab("chat-moderation") },
      { label: "Activity History", group: "Safety", run: () => navigateToTab("audit") },
      { label: "Local Shop Ads", group: "Ads & Sharing", run: () => navigateToTab("sponsor-cards") },
      { label: "Paid Top Slots", group: "Ads & Sharing", run: () => navigateToTab("sponsored-slots") },
      { label: "Poster Maker", group: "Ads & Sharing", run: () => navigateToTab("poster-maker") },
      { label: "Season Banners", group: "Ads & Sharing", run: () => navigateToTab("seasonal-presets") },
      { label: "Top Notice", group: "Website Setup", run: () => navigateToTab("notice") },
      { label: "Home Page Text", group: "Website Setup", run: () => navigateToTab("home-text") },
      { label: "Areas & Help Links", group: "Website Setup", run: () => navigateToTab("areas-help") },
      { label: "Rules & Backup", group: "Website Setup", run: () => navigateToTab("rules-backup") },
      { label: "Switch Theme: Auto", group: "Action", run: () => window.__jkTheme?.setTheme("system", true) },
      { label: "Switch Theme: Light", group: "Action", run: () => window.__jkTheme?.setTheme("light", true) },
      { label: "Switch Theme: Dark", group: "Action", run: () => window.__jkTheme?.setTheme("dark", true) },
      { label: `Toggle Champion Gold Skin (${getCr7State().skinEnabled ? "ON" : "OFF"})`, group: "CR7 #7", run: () => { const on = setCr7Skin(!getCr7State().skinEnabled); showToast(on ? "Champion Gold Skin ON" : "Default Calm Teal restored"); } },
      { label: `Celebrations (${getCr7State().muted ? "Muted" : "ON"}) — Toggle Mute`, group: "CR7 #7", run: () => { const m = setCr7Muted(!getCr7State().muted); showToast(m ? "Celebrations muted" : "Celebrations ON"); } },
      { label: "Trigger SIUUU! Celebration", group: "CR7 #7", run: () => triggerSiuuuCelebration("Command Palette — #7", { force: true }) }
    ];
    for (const w of cachedPaletteWorkers.slice(0, 30)) {
      items.push({
        label: `Worker: ${w.name || w.id} (${w.service || "—"})`,
        group: "Worker",
        run: () => { pendingOpenWorkerId = String(w.id); navigateToTab("workers"); }
      });
    }
    for (const r of cachedPaletteRequests.slice(0, 20)) {
      items.push({
        label: `Booking #${String(r.id).slice(0, 10)} — ${r.customerName || "Customer"} (${r.status || ""})`,
        group: "Booking",
        run: () => { navigateToTab("requests", { query: String(r.id) }); }
      });
    }
    return items;
  };

  let filtered = buildItems();
  let selIdx = 0;

  const paint = () => {
    listEl.replaceChildren();
    if (filtered.length === 0) {
      listEl.appendChild(Object.assign(document.createElement("div"), { className: "admin-cell-sub", textContent: "No matching sections or records." }));
      return;
    }
    filtered.slice(0, 24).forEach((item, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `admin-cmdk-item${idx === selIdx ? " active" : ""}`;
      btn.append(
        Object.assign(document.createElement("span"), { textContent: item.label }),
        Object.assign(document.createElement("small"), { textContent: item.group })
      );
      btn.onclick = () => { close(); item.run(); };
      listEl.appendChild(btn);
    });
  };

  input.value = "";
  backdrop.hidden = false;
  paint();
  input.focus();

  input.oninput = () => {
    const q = input.value.trim().toLowerCase();
    const all = buildItems();
    filtered = q ? all.filter((i) => `${i.label} ${i.group}`.toLowerCase().includes(q)) : all;
    selIdx = 0;
    paint();
  };
  input.onkeydown = (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); selIdx = Math.min(Math.max(0, Math.min(filtered.length, 24) - 1), selIdx + 1); paint(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); selIdx = Math.max(0, selIdx - 1); paint(); }
    else if (e.key === "Enter" && filtered[selIdx]) { e.preventDefault(); close(); filtered[selIdx].run(); }
    else if (e.key === "Escape") { e.preventDefault(); close(); }
  };
}

function unmountAdminShell() {
  stopAdminChatListener();
  invalidateAdminStatsCache();
  const appSection = document.getElementById("adminAppSection");
  if (appSection) {
    appSection.replaceChildren();
    appSection.className = "";
    appSection.hidden = true;
  }
  activeTab = "home";
}

function handleAuthStateChange(adminSession, meta = {}) {
  const loginSection = document.getElementById("adminLoginSection");
  const authLoading = document.getElementById("adminAuthLoading");
  const loginError = document.getElementById("adminLoginError");
  const loginErrorMsg = document.getElementById("adminLoginErrorMessage");

  // 1. Loading verification in progress
  if (meta?.isVerifying) {
    if (authLoading) authLoading.hidden = false;
    if (loginSection) loginSection.hidden = true;
    unmountAdminShell();
    return;
  }

  // Hide loading screen when check resolves
  if (authLoading) authLoading.hidden = true;

  // 2. Authorized Admin
  if (adminSession && adminSession.role === "admin" && adminSession.active === true) {
    const appSection = document.getElementById("adminAppSection");
    const isAlreadyMounted = currentAdmin?.uid === adminSession.uid &&
      appSection &&
      !appSection.hidden &&
      Boolean(document.getElementById("adminMainContent"));

    currentAdmin = adminSession;
    if (loginSection) loginSection.hidden = true;
    if (loginError) loginError.hidden = true;

    if (!isAlreadyMounted) {
      mountAdminShell(adminSession);
    }
    return;
  }

  // 3. Unauthenticated or Denied Non-Admin
  currentAdmin = null;
  unmountAdminShell();

  if (loginSection) loginSection.hidden = false;

  if (meta?.error) {
    if (loginError && loginErrorMsg) {
      loginErrorMsg.textContent = meta.error;
      loginError.hidden = false;
    }
  }
}

function initializeAdminApp() {
  // 0. Initialize Dual-Theme Controller, CR7 Skin & 3D Background Stage
  initializeTheme();
  applySavedCr7Skin();
  initializeAdminCanvas();

  // Ctrl+K / Cmd+K Command Palette Shortcut
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && String(e.key || "").toLowerCase() === "k") {
      if (!currentAdmin) return;
      e.preventDefault();
      openAdminCommandPalette();
    }
  });

  // Keyboard Accessibility: Escape closes palette, drawer, open action modal, or mobile nav
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    const cmdkBackdrop = document.getElementById("adminCmdkBackdrop");
    if (cmdkBackdrop && !cmdkBackdrop.hidden) {
      cmdkBackdrop.hidden = true;
      return;
    }
    const sideDrawer = document.getElementById("adminSideDrawer");
    if (sideDrawer && !sideDrawer.hidden) {
      closeSideDrawer();
      return;
    }
    const modalBackdrop = document.getElementById("adminActionModal");
    if (modalBackdrop && !modalBackdrop.hidden) {
      modalBackdrop.hidden = true;
      return;
    }
    const sidebar = document.getElementById("adminSidebar");
    const overlay = document.getElementById("adminSidebarOverlay");
    const toggleBtn = document.getElementById("adminNavToggleBtn");
    if (sidebar && sidebar.classList.contains("nav-open")) {
      sidebar.classList.remove("nav-open");
      if (overlay) overlay.classList.remove("active");
      if (toggleBtn) toggleBtn.setAttribute("aria-expanded", "false");
    }
  });

  // 1. Subscribe to auth state
  subscribeAdminAuthState(handleAuthStateChange);
  initializeAdminAuth();

  // 2. Sign In Form Handler
  const loginForm = document.getElementById("adminLoginForm");
  const loginError = document.getElementById("adminLoginError");
  const loginErrorMsg = document.getElementById("adminLoginErrorMessage");
  const submitBtn = document.getElementById("adminLoginSubmit");
  const emulatorToggle = document.getElementById("adminEmulatorToggle");

  if (emulatorToggle) {
    if (shouldConnectToEmulator()) {
      emulatorToggle.checked = true;
    }
    emulatorToggle.addEventListener("change", () => {
      if (emulatorToggle.checked) {
        try {
          sessionStorage.setItem("jkfixhub_use_emulator", "true");
          localStorage.setItem("jkfixhub_use_emulator", "true");
        } catch (_) {}
        if (typeof window !== "undefined") {
          window.__JKFIXHUB_USE_EMULATOR__ = true;
        }
      } else {
        try {
          sessionStorage.removeItem("jkfixhub_use_emulator");
          localStorage.removeItem("jkfixhub_use_emulator");
        } catch (_) {}
        if (typeof window !== "undefined") {
          window.__JKFIXHUB_USE_EMULATOR__ = false;
        }
      }
    });
  }

  if (loginForm) {
    loginForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = document.getElementById("adminEmailInput")?.value || "";
      const password = document.getElementById("adminPasswordInput")?.value || "";

      if (emulatorToggle && emulatorToggle.checked) {
        if (typeof window !== "undefined") {
          window.__JKFIXHUB_USE_EMULATOR__ = true;
        }
        try {
          sessionStorage.setItem("jkfixhub_use_emulator", "true");
          localStorage.setItem("jkfixhub_use_emulator", "true");
        } catch (_) {}
      }

      if (loginError) loginError.hidden = true;
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = "Verifying...";
      }

      const res = await signInAdmin(email, password);

      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = "Open Admin Workspace";
      }

      if (!res.success) {
        if (loginError && loginErrorMsg) {
          loginErrorMsg.textContent = res.error || "Access unavailable. This area is restricted to authorized administrators.";
          loginError.hidden = false;
        }
      }
    });
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initializeAdminApp);
} else {
  initializeAdminApp();
}
