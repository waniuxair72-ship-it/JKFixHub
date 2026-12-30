// ==========================================
// #ADMIN_PLATFORM_VIEWS
// ==========================================
// Modular Platform Control Centre views for [JK] FixHub Admin Panel:
// 1. Platform Controls (Maintenance, Registrations, Request Pause, Availability Summary)
// 2. Announcements System (CRUD, Publish/Pause/Archive, Audience, Priority, Expiry)
// 3. Services & Districts Management (Add/Edit/Toggle with Historical Preservation)
// 4. Live Analytics Dashboard (Real Firestore Aggregation, Charts & Breakdowns)
//
// Security:
// - Pure DOM construction (createElement + textContent); zero innerHTML injection.
// - All mutations verified through authoritative admin Firestore & Cloud Functions layer.
// - Every operational change prompts confirmation and writes an immutable /auditLogs entry.
// ==========================================

import {
  getAdminPlatformConfig,
  updateAdminPlatformConfig,
  getAdminAnnouncements,
  createAdminAnnouncement,
  updateAdminAnnouncement,
  updateAdminAnnouncementStatus,
  getAdminAnalyticsData,
  getAdminRequests,
  getAdminWorkers
} from "./firestore-service.js";
import {
  slugifyId,
  isMaintenanceCurrentlyActive,
  sanitizeConfigUrl,
  sanitizeSupportEmail,
  normalizeSupportWhatsapp,
  buildPlatformConfigBackupPayload,
  validateImportedPlatformConfig,
  DEFAULT_HERO_HEADLINE,
  DEFAULT_HERO_SUBTITLE,
  DEFAULT_HERO_COVERAGE,
  DEFAULT_HERO_CTA_LABEL,
  DEFAULT_SUPPORT_EMAIL,
  DEFAULT_SUPPORT_INSTAGRAM_URL,
  DEFAULT_SUPPORT_HELP_NOTE,
  DEFAULT_MIN_STARTING_RATE,
  DEFAULT_MAX_STARTING_RATE,
  MAX_FEATURED_WORKERS
} from "./platform-config.js";

function toDatetimeLocalValue(isoStr) {
  if (!isoStr) return "";
  try {
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return "";
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } catch {
    return "";
  }
}

function fromDatetimeLocalValue(localVal) {
  if (!localVal || !String(localVal).trim()) return null;
  const d = new Date(localVal);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function createStatusPill(text, toneClass) {
  const pill = document.createElement("span");
  pill.className = `admin-status-pill ${toneClass}`;
  pill.textContent = text;
  return pill;
}

const SETTING_FRIENDLY_LABELS = Object.freeze({
  maintenanceMode: "Maintenance Mode",
  maintenanceMessage: "Maintenance Notice Text",
  maintenanceStart: "Maintenance Start Time",
  maintenanceEnd: "Maintenance End Time",
  customerRegistrationEnabled: "Customer Signups Open",
  workerRegistrationEnabled: "Worker Signups Open",
  newRequestsEnabled: "New Bookings Open",
  newRequestsPauseMessage: "Paused Bookings Message",
  publicBannerEnabled: "Top Notice Bar Visible",
  publicBannerMessage: "Top Notice Text",
  publicBannerLinkUrl: "Top Notice Link",
  publicBannerLinkLabel: "Top Notice Button Text",
  heroHeadline: "Home Page Headline",
  heroSubtitle: "Home Page Subtitle",
  heroCoverageText: "Home Page Areas Line",
  heroCtaLabel: "Main Button Text",
  supportEmail: "Support Email",
  supportInstagramUrl: "Instagram Link",
  supportWhatsapp: "WhatsApp Helpline",
  supportHelpNote: "Help Window Note",
  bookingCustomerPhoneOptInEnabled: "Customer Phone Opt-In",
  workerContactHandoffEnabled: "Worker WhatsApp/Call Share",
  reviewsEnabled: "Customer Reviews Allowed",
  reportsEnabled: "Safety Reports Allowed",
  defaultTheme: "First-Visit Theme",
  privacyUrl: "Privacy Policy Link",
  termsUrl: "Terms of Use Link",
  deleteAccountUrl: "Account Delete Page Link",
  defaultLaunchDistrict: "Default Starting District",
  quickServices: "Quick Search Chips",
  featuredWorkerIds: "Top Trusted Workers",
  minStartingRate: "Allowed Min Price (₹)",
  maxStartingRate: "Allowed Max Price (₹)",
  sponsorAds: "Local Shop Ads",
  sponsorTrackingEnabled: "Count Shop Ad Clicks",
  sponsoredWorkers: "Paid Top Placements",
  activeSeasonalPreset: "Season Banner",
  emergencyFilterEnabled: "Available Today Filter",
  services: "Services List",
  districts: "Districts List"
});

function formatFriendlySettingVal(key, val) {
  if (val === null || val === undefined || val === "") return "None";
  if (typeof val === "boolean") return val ? "ON" : "OFF";
  if (key === "minStartingRate" || key === "maxStartingRate") return `₹${Number(val).toLocaleString("en-IN")}`;
  if (Array.isArray(val)) {
    if (key === "sponsorAds") return `${val.length} ad(s)`;
    if (key === "sponsoredWorkers") return `${val.length} slot(s)`;
    if (key === "featuredWorkerIds") return `${val.length} worker(s)`;
    if (key === "services" || key === "districts") return `${val.length} item(s)`;
    return val.length > 0 ? val.join(", ") : "None";
  }
  if (typeof val === "object" && key === "activeSeasonalPreset") {
    return val.label || val.id || "Default";
  }
  const s = String(val);
  return s.length > 68 ? `${s.slice(0, 65)}...` : s;
}

function buildMiniPreviewBox(titleText) {
  const shell = document.createElement("div");
  shell.className = "admin-live-preview-shell";
  const head = document.createElement("div");
  head.className = "admin-live-preview-head";
  head.appendChild(Object.assign(document.createElement("strong"), { textContent: titleText }));
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "admin-btn-subtle";
  toggle.textContent = "Dark Preview";
  toggle.addEventListener("click", () => {
    const dark = shell.classList.toggle("is-dark");
    toggle.textContent = dark ? "Light Preview" : "Dark Preview";
  });
  head.appendChild(toggle);
  const body = document.createElement("div");
  body.className = "admin-preview-card-mock";
  shell.append(head, body);
  return { shell, body };
}

// ============================================================================
// 1. PLATFORM CONTROLS VIEW (Website Setup — Supports Section Filtering)
// ============================================================================
export async function renderPlatformControlsView(container, ctx, options = {}) {
  const { currentAdmin, showToast, showConfirmModal, formatDateTime, navigateToTab, updateTopbarMaintenanceBadge } = ctx;
  const sectionFilter = options?.section || "all";

  let config;
  try {
    config = await getAdminPlatformConfig();
  } catch (err) {
    container.replaceChildren();
    const errBox = document.createElement("div");
    errBox.className = "admin-error-state";
    const h3 = document.createElement("h3");
    h3.textContent = "Unable to Load Platform Controls";
    const p = document.createElement("p");
    p.textContent = err?.message || "Could not connect to Firestore configuration.";
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "admin-btn-primary";
    retry.textContent = "Retry";
    retry.onclick = () => renderPlatformControlsView(container, ctx);
    errBox.append(h3, p, retry);
    container.appendChild(errBox);
    return;
  }

  container.replaceChildren();
  if (typeof updateTopbarMaintenanceBadge === "function") {
    updateTopbarMaintenanceBadge(config);
  }

  const titleMap = {
    all: { h: "Website Setup", p: "Manage top notices, home page wording, help links, safety rules, and settings backup." },
    notice: { h: "Top Notice & Maintenance", p: "Show a calm announcement bar at the top, or pause the website during updates." },
    home: { h: "Home Page Text", p: "Update the main heading, short line, coverage text, button wording, and Top Trusted workers." },
    areas_help: { h: "Areas & Help Links", p: "Choose the default Shopian district, quick search chips, helpline, and legal links." },
    rules_backup: { h: "Rules & Backup", p: "Turn website options on or off, set allowed starting prices, or save/restore your settings file." }
  };
  const activeCopy = titleMap[sectionFilter] || titleMap.all;

  // Header
  const header = document.createElement("div");
  header.className = "admin-view-header";
  const titleBox = document.createElement("div");
  titleBox.className = "admin-view-title";
  const h2 = document.createElement("h2");
  h2.textContent = activeCopy.h;
  const sub = document.createElement("p");
  sub.textContent = activeCopy.p;
  titleBox.append(h2, sub);
  header.appendChild(titleBox);
  container.appendChild(header);

  const grid = document.createElement("div");
  grid.className = "admin-controls-grid";

  // ------------------------------------------------------------------
  // A. MAINTENANCE MODE CARD
  // ------------------------------------------------------------------
  const maintCard = document.createElement("section");
  maintCard.className = "admin-control-card full-span";
  maintCard.setAttribute("aria-label", "Maintenance Mode Controls");

  const maintActive = isMaintenanceCurrentlyActive(config);
  const maintHead = document.createElement("div");
  maintHead.className = "admin-control-card-head";
  const maintHeadText = document.createElement("div");
  const maintH3 = document.createElement("h3");
  maintH3.textContent = "Maintenance Mode";
  const maintDesc = document.createElement("p");
  maintDesc.textContent = "Display a platform-wide maintenance notice to customers and workers. Administrators keep full access, and essential account/support routes remain accessible.";
  maintHeadText.append(maintH3, maintDesc);
  const maintPill = createStatusPill(
    config.maintenanceMode ? (maintActive ? "Maintenance Active" : "Scheduled") : "Operational",
    config.maintenanceMode ? "suspended" : "active"
  );
  maintHead.append(maintHeadText, maintPill);
  maintCard.appendChild(maintHead);

  const maintForm = document.createElement("form");
  maintForm.noValidate = true;

  const msgGroup = document.createElement("div");
  msgGroup.className = "admin-form-group";
  const msgLabel = document.createElement("label");
  msgLabel.htmlFor = "ctrlMaintenanceMessage";
  msgLabel.textContent = "Public Maintenance Notice Message";
  const msgInput = document.createElement("textarea");
  msgInput.id = "ctrlMaintenanceMessage";
  msgInput.rows = 2;
  msgInput.maxLength = 600;
  msgInput.value = config.maintenanceMessage || "";
  msgInput.placeholder = "Explain the maintenance window clearly for users...";
  msgGroup.append(msgLabel, msgInput);

  const schedRow = document.createElement("div");
  schedRow.className = "admin-form-row";

  const startGroup = document.createElement("div");
  startGroup.className = "admin-form-group";
  const startLabel = document.createElement("label");
  startLabel.htmlFor = "ctrlMaintenanceStart";
  startLabel.textContent = "Scheduled Start (Optional)";
  const startInput = document.createElement("input");
  startInput.id = "ctrlMaintenanceStart";
  startInput.type = "datetime-local";
  startInput.value = toDatetimeLocalValue(config.maintenanceStart);
  startGroup.append(startLabel, startInput);

  const endGroup = document.createElement("div");
  endGroup.className = "admin-form-group";
  const endLabel = document.createElement("label");
  endLabel.htmlFor = "ctrlMaintenanceEnd";
  endLabel.textContent = "Scheduled End (Optional)";
  const endInput = document.createElement("input");
  endInput.id = "ctrlMaintenanceEnd";
  endInput.type = "datetime-local";
  endInput.value = toDatetimeLocalValue(config.maintenanceEnd);
  endGroup.append(endLabel, endInput);

  schedRow.append(startGroup, endGroup);

  const maintActions = document.createElement("div");
  maintActions.className = "admin-table-actions";

  const toggleMaintBtn = document.createElement("button");
  toggleMaintBtn.type = "button";
  toggleMaintBtn.className = config.maintenanceMode ? "admin-btn-primary" : "admin-btn-danger";
  toggleMaintBtn.textContent = config.maintenanceMode ? "Disable Maintenance Mode" : "Enable Maintenance Mode";
  toggleMaintBtn.onclick = () => {
    const nextState = !config.maintenanceMode;
    const message = msgInput.value.trim() || "JK FixHub is undergoing scheduled maintenance.";
    const startIso = fromDatetimeLocalValue(startInput.value);
    const endIso = fromDatetimeLocalValue(endInput.value);
    if (startIso && endIso && Date.parse(endIso) <= Date.parse(startIso)) {
      showToast("Scheduled end time must be after start time.");
      return;
    }
    showConfirmModal({
      title: nextState ? "Enable Maintenance Mode" : "Disable Maintenance Mode",
      body: nextState
        ? "Users will immediately see the maintenance banner across JK FixHub. Administrators will keep full access to the Admin Panel. Continue?"
        : "Turn off maintenance mode and remove the public maintenance notice?",
      confirmText: nextState ? "Enable Maintenance" : "Disable Maintenance",
      onConfirm: async () => {
        const res = await updateAdminPlatformConfig(
          {
            maintenanceMode: nextState,
            maintenanceMessage: message,
            maintenanceStart: startIso,
            maintenanceEnd: endIso
          },
          currentAdmin.uid,
          {
            actionType: nextState ? "MAINTENANCE_MODE_ENABLED" : "MAINTENANCE_MODE_DISABLED",
            summary: nextState ? "Enabled platform maintenance mode" : "Disabled platform maintenance mode"
          }
        );
        if (res.success) {
          showToast(nextState ? "Maintenance mode enabled." : "Maintenance mode disabled.");
          await renderPlatformControlsView(container, ctx, options);
        } else {
          showToast(res.error || "Failed to update maintenance mode.");
        }
      }
    });
  };

  const saveMaintMsgBtn = document.createElement("button");
  saveMaintMsgBtn.type = "button";
  saveMaintMsgBtn.className = "admin-btn-subtle";
  saveMaintMsgBtn.textContent = "Save Message & Schedule";
  saveMaintMsgBtn.onclick = () => {
    const message = msgInput.value.trim();
    if (!message) {
      showToast("Please enter a maintenance notice message.");
      return;
    }
    const startIso = fromDatetimeLocalValue(startInput.value);
    const endIso = fromDatetimeLocalValue(endInput.value);
    if (startIso && endIso && Date.parse(endIso) <= Date.parse(startIso)) {
      showToast("Scheduled end time must be after start time.");
      return;
    }
    showConfirmModal({
      title: "Update Maintenance Notice",
      body: "Save the updated maintenance notice message and optional schedule window?",
      confirmText: "Save Changes",
      onConfirm: async () => {
        const res = await updateAdminPlatformConfig(
          {
            maintenanceMessage: message,
            maintenanceStart: startIso,
            maintenanceEnd: endIso
          },
          currentAdmin.uid,
          {
            actionType: "MAINTENANCE_NOTICE_UPDATED",
            summary: "Updated maintenance message and schedule"
          }
        );
        if (res.success) {
          showToast("Maintenance notice updated.");
          await renderPlatformControlsView(container, ctx, options);
        } else {
          showToast(res.error || "Failed to save maintenance settings.");
        }
      }
    });
  };

  maintActions.append(toggleMaintBtn, saveMaintMsgBtn);
  maintForm.append(msgGroup, schedRow, maintActions);
  maintCard.appendChild(maintForm);

  const maintFooter = document.createElement("div");
  maintFooter.className = "admin-control-footer";
  const maintTs = document.createElement("span");
  maintTs.textContent = `Last updated: ${formatDateTime(config.updatedAt, "Default baseline")}`;
  maintFooter.appendChild(maintTs);
  maintCard.appendChild(maintFooter);
  grid.appendChild(maintCard);

  // ------------------------------------------------------------------
  // B. REGISTRATION CONTROLS CARD
  // ------------------------------------------------------------------
  const regCard = document.createElement("section");
  regCard.className = "admin-control-card";
  regCard.setAttribute("aria-label", "Registration Controls");

  const regHead = document.createElement("div");
  regHead.className = "admin-control-card-head";
  const regHeadText = document.createElement("div");
  const regH3 = document.createElement("h3");
  regH3.textContent = "Registration Controls";
  const regDesc = document.createElement("p");
  regDesc.textContent = "Independently pause or resume new Customer and Worker signups. Enforced in both the UI and Firestore Security Rules.";
  regHeadText.append(regH3, regDesc);
  regHead.appendChild(regHeadText);
  regCard.appendChild(regHead);

  // Customer Registration Row
  const custRegRow = document.createElement("div");
  custRegRow.className = "admin-control-row";
  const custInfo = document.createElement("div");
  custInfo.className = "admin-control-row-info";
  const custTitle = document.createElement("div");
  custTitle.className = "admin-control-row-title";
  custTitle.textContent = "Customer Registration";
  custTitle.appendChild(createStatusPill(config.customerRegistrationEnabled ? "Open" : "Paused", config.customerRegistrationEnabled ? "enabled" : "disabled"));
  const custDesc = document.createElement("div");
  custDesc.className = "admin-control-row-desc";
  custDesc.textContent = config.customerRegistrationEnabled
    ? "New customers can register accounts normally."
    : "Customer account creation is blocked with a clear notice; existing customers can still sign in.";
  custInfo.append(custTitle, custDesc);

  const custBtn = document.createElement("button");
  custBtn.type = "button";
  custBtn.className = config.customerRegistrationEnabled ? "admin-btn-danger" : "admin-btn-primary";
  custBtn.textContent = config.customerRegistrationEnabled ? "Pause Customer Signup" : "Resume Customer Signup";
  custBtn.onclick = () => {
    const nextVal = !config.customerRegistrationEnabled;
    showConfirmModal({
      title: nextVal ? "Resume Customer Registration" : "Pause Customer Registration",
      body: nextVal
        ? "Allow new customer accounts to register on JK FixHub?"
        : "Pause new customer registrations? Existing customer accounts will continue working normally.",
      confirmText: nextVal ? "Resume Registration" : "Pause Registration",
      onConfirm: async () => {
        const res = await updateAdminPlatformConfig(
          { customerRegistrationEnabled: nextVal },
          currentAdmin.uid,
          {
            actionType: nextVal ? "CUSTOMER_REGISTRATION_RESUMED" : "CUSTOMER_REGISTRATION_PAUSED",
            summary: nextVal ? "Resumed customer registration" : "Paused customer registration"
          }
        );
        if (res.success) {
          showToast(nextVal ? "Customer registration resumed." : "Customer registration paused.");
          await renderPlatformControlsView(container, ctx, options);
        } else {
          showToast(res.error || "Failed to update customer registration setting.");
        }
      }
    });
  };
  custRegRow.append(custInfo, custBtn);
  regCard.appendChild(custRegRow);

  // Worker Registration Row
  const wrkRegRow = document.createElement("div");
  wrkRegRow.className = "admin-control-row";
  const wrkInfo = document.createElement("div");
  wrkInfo.className = "admin-control-row-info";
  const wrkTitle = document.createElement("div");
  wrkTitle.className = "admin-control-row-title";
  wrkTitle.textContent = "Worker Registration";
  wrkTitle.appendChild(createStatusPill(config.workerRegistrationEnabled ? "Open" : "Paused", config.workerRegistrationEnabled ? "enabled" : "disabled"));
  const wrkDesc = document.createElement("div");
  wrkDesc.className = "admin-control-row-desc";
  wrkDesc.textContent = config.workerRegistrationEnabled
    ? "New skilled professionals can apply and await verification."
    : "New worker onboarding is blocked; existing verified workers remain active.";
  wrkInfo.append(wrkTitle, wrkDesc);

  const wrkBtn = document.createElement("button");
  wrkBtn.type = "button";
  wrkBtn.className = config.workerRegistrationEnabled ? "admin-btn-danger" : "admin-btn-primary";
  wrkBtn.textContent = config.workerRegistrationEnabled ? "Pause Worker Signup" : "Resume Worker Signup";
  wrkBtn.onclick = () => {
    const nextVal = !config.workerRegistrationEnabled;
    showConfirmModal({
      title: nextVal ? "Resume Worker Registration" : "Pause Worker Registration",
      body: nextVal
        ? "Allow new technicians and service workers to apply on JK FixHub?"
        : "Pause new worker registrations? Existing workers can continue managing jobs.",
      confirmText: nextVal ? "Resume Registration" : "Pause Registration",
      onConfirm: async () => {
        const res = await updateAdminPlatformConfig(
          { workerRegistrationEnabled: nextVal },
          currentAdmin.uid,
          {
            actionType: nextVal ? "WORKER_REGISTRATION_RESUMED" : "WORKER_REGISTRATION_PAUSED",
            summary: nextVal ? "Resumed worker registration" : "Paused worker registration"
          }
        );
        if (res.success) {
          showToast(nextVal ? "Worker registration resumed." : "Worker registration paused.");
          await renderPlatformControlsView(container, ctx, options);
        } else {
          showToast(res.error || "Failed to update worker registration setting.");
        }
      }
    });
  };
  wrkRegRow.append(wrkInfo, wrkBtn);
  regCard.appendChild(wrkRegRow);
  grid.appendChild(regCard);

  // ------------------------------------------------------------------
  // C. NEW SERVICE REQUEST CONTROLS CARD
  // ------------------------------------------------------------------
  const reqCtrlCard = document.createElement("section");
  reqCtrlCard.className = "admin-control-card";
  reqCtrlCard.setAttribute("aria-label", "Service Request Creation Controls");

  const reqHead = document.createElement("div");
  reqHead.className = "admin-control-card-head";
  const reqHeadText = document.createElement("div");
  const reqH3 = document.createElement("h3");
  reqH3.textContent = "New Service Requests";
  const reqDesc = document.createElement("p");
  reqDesc.textContent = "Pause or resume new customer service requests. Existing requests and active worker jobs remain fully accessible.";
  reqHeadText.append(reqH3, reqDesc);
  reqHead.append(
    reqHeadText,
    createStatusPill(config.newRequestsEnabled ? "Accepting Requests" : "Paused", config.newRequestsEnabled ? "enabled" : "disabled")
  );
  reqCtrlCard.appendChild(reqHead);

  const pauseMsgGroup = document.createElement("div");
  pauseMsgGroup.className = "admin-form-group";
  const pauseMsgLbl = document.createElement("label");
  pauseMsgLbl.htmlFor = "ctrlNewReqPauseMsg";
  pauseMsgLbl.textContent = "Explanation Shown When Requests Are Paused";
  const pauseMsgInput = document.createElement("textarea");
  pauseMsgInput.id = "ctrlNewReqPauseMsg";
  pauseMsgInput.rows = 2;
  pauseMsgInput.maxLength = 500;
  pauseMsgInput.value = config.newRequestsPauseMessage || "";
  pauseMsgGroup.append(pauseMsgLbl, pauseMsgInput);
  reqCtrlCard.appendChild(pauseMsgGroup);

  const reqBtnRow = document.createElement("div");
  reqBtnRow.className = "admin-table-actions";
  const toggleReqBtn = document.createElement("button");
  toggleReqBtn.type = "button";
  toggleReqBtn.className = config.newRequestsEnabled ? "admin-btn-danger" : "admin-btn-primary";
  toggleReqBtn.textContent = config.newRequestsEnabled ? "Pause New Requests" : "Resume New Requests";
  toggleReqBtn.onclick = () => {
    const nextVal = !config.newRequestsEnabled;
    const msg = pauseMsgInput.value.trim() || "New service requests are temporarily paused. Existing requests remain accessible.";
    showConfirmModal({
      title: nextVal ? "Resume New Service Requests" : "Pause New Service Requests",
      body: nextVal
        ? "Allow customers to submit new service requests again?"
        : "Temporarily pause new customer service requests? Existing requests and worker completions will continue unaffected.",
      confirmText: nextVal ? "Resume Requests" : "Pause Requests",
      onConfirm: async () => {
        const res = await updateAdminPlatformConfig(
          { newRequestsEnabled: nextVal, newRequestsPauseMessage: msg },
          currentAdmin.uid,
          {
            actionType: nextVal ? "NEW_REQUESTS_RESUMED" : "NEW_REQUESTS_PAUSED",
            summary: nextVal ? "Resumed new customer service requests" : "Paused new customer service requests"
          }
        );
        if (res.success) {
          showToast(nextVal ? "New service requests resumed." : "New service requests paused.");
          await renderPlatformControlsView(container, ctx, options);
        } else {
          showToast(res.error || "Failed to update request control.");
        }
      }
    });
  };
  reqBtnRow.appendChild(toggleReqBtn);
  reqCtrlCard.appendChild(reqBtnRow);
  grid.appendChild(reqCtrlCard);

  // ------------------------------------------------------------------
  // D. SERVICE & DISTRICT AVAILABILITY SUMMARY CARD
  // ------------------------------------------------------------------
  const availCard = document.createElement("section");
  availCard.className = "admin-control-card full-span";
  const availHead = document.createElement("div");
  availHead.className = "admin-control-card-head";
  const availText = document.createElement("div");
  const availH3 = document.createElement("h3");
  availH3.textContent = "Service & District Availability Overview";
  const availP = document.createElement("p");
  const safeServices = Array.isArray(config?.services) ? config.services : [];
  const safeDistricts = Array.isArray(config?.districts) ? config.districts : [];
  const safeDisabledServices = Array.isArray(config?.disabledServices) ? config.disabledServices : [];
  const safeDisabledDistricts = Array.isArray(config?.disabledDistricts) ? config.disabledDistricts : [];
  const enabledServicesCount = safeServices.filter((s) => s.enabled !== false).length;
  const enabledDistrictsCount = safeDistricts.filter((d) => d.enabled !== false).length;
  availP.textContent = `${enabledServicesCount} of ${safeServices.length} service categories active · ${enabledDistrictsCount} of ${safeDistricts.length} Jammu & Kashmir districts active.`;
  availText.append(availH3, availP);

  const manageTaxonomyBtn = document.createElement("button");
  manageTaxonomyBtn.type = "button";
  manageTaxonomyBtn.className = "admin-btn-primary";
  manageTaxonomyBtn.textContent = "Manage Services & Districts →";
  manageTaxonomyBtn.onclick = () => navigateToTab("services-districts");

  availHead.append(availText, manageTaxonomyBtn);
  availCard.appendChild(availHead);

  if (safeDisabledServices.length > 0 || safeDisabledDistricts.length > 0) {
    const disabledInfo = document.createElement("div");
    disabledInfo.className = "admin-tag-cloud";
    safeDisabledServices.forEach((s) => {
      disabledInfo.appendChild(createStatusPill(`Service Disabled: ${s}`, "disabled"));
    });
    safeDisabledDistricts.forEach((d) => {
      disabledInfo.appendChild(createStatusPill(`District Disabled: ${d}`, "disabled"));
    });
    availCard.appendChild(disabledInfo);
  }
  grid.appendChild(availCard);

  // Helper for compact labelled control fields
  const createInputGroup = (id, labelText, initialValue, { maxLength = 240, placeholder = "", type = "text", textarea = false, rows = 2 } = {}) => {
    const group = document.createElement("div");
    group.className = "admin-form-group";
    const lbl = document.createElement("label");
    lbl.htmlFor = id;
    lbl.textContent = labelText;
    const control = document.createElement(textarea ? "textarea" : "input");
    control.id = id;
    if (!textarea) control.type = type;
    else control.rows = rows;
    control.maxLength = maxLength;
    if (placeholder) control.placeholder = placeholder;
    control.value = initialValue ?? "";
    group.append(lbl, control);
    return { group, control };
  };

  // ------------------------------------------------------------------
  // E. PUBLIC TOP NOTICE BANNER (NON-MAINTENANCE) CARD
  // ------------------------------------------------------------------
  const bannerCard = document.createElement("section");
  bannerCard.className = "admin-control-card";
  bannerCard.id = "adminPublicBannerCard";
  bannerCard.setAttribute("aria-label", "Public Notice Banner Controls");

  const bannerHead = document.createElement("div");
  bannerHead.className = "admin-control-card-head";
  const bannerTitleWrap = document.createElement("div");
  const bannerH3 = document.createElement("h3");
  bannerH3.textContent = "Public Top Notice Banner";
  const bannerP = document.createElement("p");
  bannerP.textContent = "Show a compact non-maintenance announcement bar at the top of the storefront.";
  bannerTitleWrap.append(bannerH3, bannerP);
  bannerHead.append(
    bannerTitleWrap,
    createStatusPill(config.publicBannerEnabled ? "Visible" : "Hidden", config.publicBannerEnabled ? "enabled" : "disabled")
  );
  bannerCard.appendChild(bannerHead);

  const bannerToggleLbl = document.createElement("label");
  bannerToggleLbl.className = "admin-switch-row";
  bannerToggleLbl.htmlFor = "ctrlPublicBannerEnabled";
  const bannerToggleText = document.createElement("span");
  bannerToggleText.className = "admin-switch-label";
  const btStrong = document.createElement("strong");
  btStrong.textContent = "Show Top Notice Banner";
  const btSub = document.createElement("span");
  btSub.textContent = "Displays above hero & dashboards without triggering Maintenance Mode.";
  bannerToggleText.append(btStrong, btSub);
  const bannerChk = document.createElement("input");
  bannerChk.type = "checkbox";
  bannerChk.id = "ctrlPublicBannerEnabled";
  bannerChk.checked = Boolean(config.publicBannerEnabled);
  bannerToggleLbl.append(bannerToggleText, bannerChk);
  bannerCard.appendChild(bannerToggleLbl);

  const { group: bannerMsgGrp, control: bannerMsgInput } = createInputGroup(
    "ctrlPublicBannerMsg",
    "Banner Message",
    config.publicBannerMessage || "",
    { maxLength: 240, placeholder: "e.g. Shopian pilot now live! Verified technicians responding daily." }
  );
  const { group: bannerUrlGrp, control: bannerUrlInput } = createInputGroup(
    "ctrlPublicBannerLinkUrl",
    "Optional Link URL (https://, mailto:, or ./relative)",
    config.publicBannerLinkUrl || "",
    { maxLength: 260, placeholder: "https://... or #find-worker" }
  );
  const { group: bannerLblGrp, control: bannerLblInput } = createInputGroup(
    "ctrlPublicBannerLinkLabel",
    "Optional Link Label",
    config.publicBannerLinkLabel || "Learn more",
    { maxLength: 40, placeholder: "Learn more" }
  );

  const bannerActions = document.createElement("div");
  bannerActions.className = "admin-table-actions";
  const saveBannerBtn = document.createElement("button");
  saveBannerBtn.type = "button";
  saveBannerBtn.id = "ctrlSaveBannerBtn";
  saveBannerBtn.className = "admin-btn-primary";
  saveBannerBtn.textContent = "Save Notice Banner";
  saveBannerBtn.onclick = () => {
    const enabled = bannerChk.checked;
    const message = bannerMsgInput.value.trim();
    const rawUrl = bannerUrlInput.value.trim();
    const cleanUrl = rawUrl ? sanitizeConfigUrl(rawUrl, { allowMailto: true, allowRelative: true }) : "";
    if (enabled && !message) {
      showToast("Enter a banner message before enabling.");
      return;
    }
    if (rawUrl && !cleanUrl) {
      showToast("Enter a valid https://, mailto:, or relative ./ URL.");
      return;
    }
    const label = bannerLblInput.value.trim() || "Learn more";
    showConfirmModal({
      title: "Save Public Notice Banner",
      body: enabled
        ? `Display public notice banner: "${message}"?`
        : "Hide the public notice banner on the storefront?",
      confirmText: "Save Banner",
      onConfirm: async () => {
        const res = await updateAdminPlatformConfig(
          {
            publicBannerEnabled: enabled,
            publicBannerMessage: message,
            publicBannerLinkUrl: cleanUrl,
            publicBannerLinkLabel: label
          },
          currentAdmin.uid,
          { actionType: "PUBLIC_BANNER_UPDATED", summary: enabled ? "Enabled public top notice banner" : "Updated/hidden public top notice banner" }
        );
        if (res.success) {
          showToast("Public notice banner saved.");
          await renderPlatformControlsView(container, ctx, options);
        } else {
          showToast(res.error || "Failed to save banner.");
        }
      }
    });
  };
  // E. Live Mini-Preview for Top Notice Banner
  const noticePrev = buildMiniPreviewBox("Live Top Notice Preview");
  const npText = document.createElement("div");
  npText.className = "admin-preview-strip-mock";
  const npLink = document.createElement("small");
  noticePrev.body.append(npText, npLink);
  const syncBannerPrev = () => {
    if (!bannerChk.checked) {
      npText.textContent = "Top notice is currently hidden.";
      npLink.textContent = "";
    } else {
      npText.textContent = bannerMsgInput.value.trim() || "Write a short message to preview it here.";
      npLink.textContent = bannerUrlInput.value.trim() ? `Link button: ${bannerLblInput.value.trim() || "Learn more"}` : "";
    }
  };
  [bannerChk, bannerMsgInput, bannerUrlInput, bannerLblInput].forEach((el) => {
    el.addEventListener("input", syncBannerPrev);
    el.addEventListener("change", syncBannerPrev);
  });
  syncBannerPrev();

  bannerActions.appendChild(saveBannerBtn);
  bannerCard.append(bannerMsgGrp, bannerUrlGrp, bannerLblGrp, noticePrev.shell, bannerActions);
  grid.appendChild(bannerCard);

  // ------------------------------------------------------------------
  // F. HOMEPAGE HERO COPY EDITOR CARD
  // ------------------------------------------------------------------
  const heroCard = document.createElement("section");
  heroCard.className = "admin-control-card";
  heroCard.id = "adminHeroEditorCard";
  heroCard.setAttribute("aria-label", "Homepage Hero Text Editor");

  const heroHead = document.createElement("div");
  heroHead.className = "admin-control-card-head";
  const heroTitleWrap = document.createElement("div");
  const heroH3 = document.createElement("h3");
  heroH3.textContent = "Homepage Hero Text";
  const heroP = document.createElement("p");
  heroP.textContent = "Customize storefront headline, subtitle, coverage text, and CTA label. Keep the default text to preserve the v28 two-line layout and EN/HI switcher.";
  heroTitleWrap.append(heroH3, heroP);
  heroHead.appendChild(heroTitleWrap);
  heroCard.appendChild(heroHead);

  const { group: heroHeadGrp, control: heroHeadInput } = createInputGroup(
    "ctrlHeroHeadline",
    "Hero Headline",
    config.heroHeadline || DEFAULT_HERO_HEADLINE,
    { maxLength: 120, placeholder: DEFAULT_HERO_HEADLINE }
  );
  const { group: heroSubGrp, control: heroSubInput } = createInputGroup(
    "ctrlHeroSubtitle",
    "Hero Subtitle",
    config.heroSubtitle || DEFAULT_HERO_SUBTITLE,
    { maxLength: 180, placeholder: DEFAULT_HERO_SUBTITLE }
  );
  const { group: heroCovGrp, control: heroCovInput } = createInputGroup(
    "ctrlHeroCoverage",
    "Coverage Pill Text",
    config.heroCoverageText || DEFAULT_HERO_COVERAGE,
    { maxLength: 160, placeholder: DEFAULT_HERO_COVERAGE }
  );
  const { group: heroCtaGrp, control: heroCtaInput } = createInputGroup(
    "ctrlHeroCta",
    "Primary CTA Button Label",
    config.heroCtaLabel || DEFAULT_HERO_CTA_LABEL,
    { maxLength: 40, placeholder: DEFAULT_HERO_CTA_LABEL }
  );

  const heroActions = document.createElement("div");
  heroActions.className = "admin-table-actions";
  const saveHeroBtn = document.createElement("button");
  saveHeroBtn.type = "button";
  saveHeroBtn.id = "ctrlSaveHeroBtn";
  saveHeroBtn.className = "admin-btn-primary";
  saveHeroBtn.textContent = "Save Hero Copy";
  saveHeroBtn.onclick = () => {
    const heroHeadline = heroHeadInput.value.trim() || DEFAULT_HERO_HEADLINE;
    const heroSubtitle = heroSubInput.value.trim() || DEFAULT_HERO_SUBTITLE;
    const heroCoverageText = heroCovInput.value.trim() || DEFAULT_HERO_COVERAGE;
    const heroCtaLabel = heroCtaInput.value.trim() || DEFAULT_HERO_CTA_LABEL;
    showConfirmModal({
      title: "Update Homepage Hero Copy",
      body: "Publish the updated headline, subtitle, coverage text, and CTA label to index.html?",
      confirmText: "Save Hero Copy",
      onConfirm: async () => {
        const res = await updateAdminPlatformConfig(
          { heroHeadline, heroSubtitle, heroCoverageText, heroCtaLabel },
          currentAdmin.uid,
          { actionType: "HERO_COPY_UPDATED", summary: "Updated homepage hero copy" }
        );
        if (res.success) {
          showToast("Homepage hero text updated.");
          await renderPlatformControlsView(container, ctx, options);
        } else {
          showToast(res.error || "Failed to update hero copy.");
        }
      }
    });
  };
  // F. Live Mini-Preview for Home Page Text
  const heroPrev = buildMiniPreviewBox("Live Home Page Preview");
  const hpHead = document.createElement("strong");
  const hpSub = document.createElement("div");
  const hpCov = document.createElement("small");
  const hpBtn = document.createElement("span");
  hpBtn.className = "admin-status-pill active";
  const hpRow = document.createElement("div");
  hpRow.className = "admin-card-meta-row";
  hpRow.appendChild(hpBtn);
  heroPrev.body.append(hpHead, hpSub, hpCov, hpRow);
  const syncHeroPrev = () => {
    hpHead.textContent = heroHeadInput.value.trim() || DEFAULT_HERO_HEADLINE;
    hpSub.textContent = heroSubInput.value.trim() || DEFAULT_HERO_SUBTITLE;
    hpCov.textContent = heroCovInput.value.trim() || DEFAULT_HERO_COVERAGE;
    hpBtn.textContent = heroCtaInput.value.trim() || DEFAULT_HERO_CTA_LABEL;
  };
  [heroHeadInput, heroSubInput, heroCovInput, heroCtaInput].forEach((el) => el.addEventListener("input", syncHeroPrev));
  syncHeroPrev();

  heroActions.appendChild(saveHeroBtn);
  heroCard.append(heroHeadGrp, heroSubGrp, heroCovGrp, heroCtaGrp, heroPrev.shell, heroActions);
  grid.appendChild(heroCard);

  // ------------------------------------------------------------------
  // G. SUPPORT & HELPLINE LINKS CARD
  // ------------------------------------------------------------------
  const supportCard = document.createElement("section");
  supportCard.className = "admin-control-card";
  supportCard.id = "adminSupportEditorCard";
  supportCard.setAttribute("aria-label", "Support and Helpline Links Editor");

  const supHead = document.createElement("div");
  supHead.className = "admin-control-card-head";
  const supTitleWrap = document.createElement("div");
  const supH3 = document.createElement("h3");
  supH3.textContent = "Support & Helpline Links";
  const supP = document.createElement("p");
  supP.textContent = "Manage support email, Instagram link, optional WhatsApp helpline, and help note.";
  supTitleWrap.append(supH3, supP);
  supHead.appendChild(supTitleWrap);
  supportCard.appendChild(supHead);

  const { group: supEmailGrp, control: supEmailInput } = createInputGroup(
    "ctrlSupportEmail",
    "Support Email",
    config.supportEmail || DEFAULT_SUPPORT_EMAIL,
    { maxLength: 160, type: "email", placeholder: DEFAULT_SUPPORT_EMAIL }
  );
  const { group: supInstaGrp, control: supInstaInput } = createInputGroup(
    "ctrlSupportInstagram",
    "Instagram URL",
    config.supportInstagramUrl || DEFAULT_SUPPORT_INSTAGRAM_URL,
    { maxLength: 200, placeholder: DEFAULT_SUPPORT_INSTAGRAM_URL }
  );
  const { group: supWaGrp, control: supWaInput } = createInputGroup(
    "ctrlSupportWhatsapp",
    "WhatsApp Helpline (10-digit mobile or https://wa.me/... — leave blank to hide)",
    config.supportWhatsapp || "",
    { maxLength: 160, placeholder: "e.g. 9876543210 or https://wa.me/919876543210" }
  );
  const { group: supNoteGrp, control: supNoteInput } = createInputGroup(
    "ctrlSupportNote",
    "Support Help Note",
    config.supportHelpNote || DEFAULT_SUPPORT_HELP_NOTE,
    { maxLength: 320, textarea: true, rows: 2 }
  );

  const supActions = document.createElement("div");
  supActions.className = "admin-table-actions";
  const saveSupBtn = document.createElement("button");
  saveSupBtn.type = "button";
  saveSupBtn.id = "ctrlSaveSupportBtn";
  saveSupBtn.className = "admin-btn-primary";
  saveSupBtn.textContent = "Save Support Links";
  saveSupBtn.onclick = () => {
    const cleanEmail = sanitizeSupportEmail(supEmailInput.value);
    if (!cleanEmail) {
      showToast("Enter a valid support email address.");
      return;
    }
    const cleanInsta = sanitizeConfigUrl(supInstaInput.value, { allowRelative: false });
    if (!cleanInsta) {
      showToast("Enter a valid https:// Instagram URL.");
      return;
    }
    const rawWa = supWaInput.value.trim();
    const waParsed = normalizeSupportWhatsapp(rawWa);
    if (rawWa && !waParsed.url) {
      showToast("Enter a valid 10-digit WhatsApp number or https://wa.me/ link.");
      return;
    }
    const helpNote = supNoteInput.value.trim() || DEFAULT_SUPPORT_HELP_NOTE;

    showConfirmModal({
      title: "Update Support & Helpline Info",
      body: `Update footer & support modal links (${cleanEmail}${waParsed.url ? ", WhatsApp active" : ""})?`,
      confirmText: "Save Support Info",
      onConfirm: async () => {
        const res = await updateAdminPlatformConfig(
          {
            supportEmail: cleanEmail,
            supportInstagramUrl: cleanInsta,
            supportWhatsapp: waParsed.display || rawWa,
            supportHelpNote: helpNote
          },
          currentAdmin.uid,
          { actionType: "SUPPORT_LINKS_UPDATED", summary: "Updated support email, social, and helpline details" }
        );
        if (res.success) {
          showToast("Support & helpline links saved.");
          await renderPlatformControlsView(container, ctx, options);
        } else {
          showToast(res.error || "Failed to save support links.");
        }
      }
    });
  };
  // G. Live Mini-Preview for Footer / Help Links
  const supPrev = buildMiniPreviewBox("Live Help Links Preview");
  const spNote = document.createElement("small");
  const spRow = document.createElement("div");
  spRow.className = "admin-card-meta-row";
  const spEmail = document.createElement("span");
  spEmail.className = "admin-status-pill info";
  const spWa = document.createElement("span");
  spWa.className = "admin-status-pill active";
  spRow.append(spEmail, spWa);
  supPrev.body.append(spNote, spRow);
  const syncSupPrev = () => {
    spNote.textContent = supNoteInput.value.trim() || DEFAULT_SUPPORT_HELP_NOTE;
    spEmail.textContent = supEmailInput.value.trim() || DEFAULT_SUPPORT_EMAIL;
    const waVal = supWaInput.value.trim();
    spWa.hidden = !waVal;
    spWa.textContent = waVal ? `WhatsApp: ${waVal}` : "";
  };
  [supEmailInput, supWaInput, supNoteInput].forEach((el) => el.addEventListener("input", syncSupPrev));
  syncSupPrev();

  supActions.appendChild(saveSupBtn);
  supportCard.append(supEmailGrp, supInstaGrp, supWaGrp, supNoteGrp, supPrev.shell, supActions);
  grid.appendChild(supportCard);

  // ------------------------------------------------------------------
  // H. LIVE FEATURE SWITCHES CARD (BOOKING OPT-IN & WORKER HANDOFF)
  // ------------------------------------------------------------------
  const switchesCard = document.createElement("section");
  switchesCard.className = "admin-control-card";
  switchesCard.id = "adminFeatureSwitchesCard";
  switchesCard.setAttribute("aria-label", "Live Feature Switches");

  const swHead = document.createElement("div");
  swHead.className = "admin-control-card-head";
  const swTitleWrap = document.createElement("div");
  const swH3 = document.createElement("h3");
  swH3.textContent = "Live Feature Switches";
  const swP = document.createElement("p");
  swP.textContent = "Turn optional customer booking phone opt-in or worker direct WhatsApp/call handoff ON/OFF.";
  swTitleWrap.append(swH3, swP);
  swHead.appendChild(swTitleWrap);
  switchesCard.appendChild(swHead);

  const buildSwitchRow = (id, title, subtitle, initialChecked) => {
    const lbl = document.createElement("label");
    lbl.className = "admin-switch-row";
    lbl.htmlFor = id;
    const textWrap = document.createElement("span");
    textWrap.className = "admin-switch-label";
    const strong = document.createElement("strong");
    strong.textContent = title;
    const subSpan = document.createElement("span");
    subSpan.textContent = subtitle;
    textWrap.append(strong, subSpan);
    const input = document.createElement("input");
    input.type = "checkbox";
    input.id = id;
    input.checked = Boolean(initialChecked);
    lbl.append(textWrap, input);
    return { lbl, input };
  };

  const { lbl: optInLbl, input: optInChk } = buildSwitchRow(
    "ctrlFeatureBookingOptIn",
    "Booking Customer Phone Opt-In",
    "Show the optional checkbox on new bookings to share phone with accepted worker.",
    config.bookingCustomerPhoneOptInEnabled !== false
  );
  const { lbl: handoffLbl, input: handoffChk } = buildSwitchRow(
    "ctrlFeatureWorkerHandoff",
    "Worker WhatsApp & Call Handoff",
    "Show the in-chat switch & direct WhatsApp/Call handoff buttons on active jobs.",
    config.workerContactHandoffEnabled !== false
  );
  const { lbl: reviewsLbl, input: reviewsChk } = buildSwitchRow(
    "ctrlFeatureReviewsEnabled",
    "Customer Reviews (Server Enforced)",
    "Allow customers to submit and edit service reviews.",
    config.reviewsEnabled !== false
  );
  const { lbl: reportsLbl, input: reportsChk } = buildSwitchRow(
    "ctrlFeatureReportsEnabled",
    "Safety Reports (Server Enforced)",
    "Allow users to submit trust & safety reports on requests or profiles.",
    config.reportsEnabled !== false
  );

  const swActions = document.createElement("div");
  swActions.className = "admin-table-actions";
  const saveSwitchesBtn = document.createElement("button");
  saveSwitchesBtn.type = "button";
  saveSwitchesBtn.id = "ctrlSaveFeatureSwitchesBtn";
  saveSwitchesBtn.className = "admin-btn-primary";
  saveSwitchesBtn.textContent = "Save Feature Switches";
  saveSwitchesBtn.onclick = () => {
    const bookingCustomerPhoneOptInEnabled = optInChk.checked;
    const workerContactHandoffEnabled = handoffChk.checked;
    const reviewsEnabled = reviewsChk.checked;
    const reportsEnabled = reportsChk.checked;
    showConfirmModal({
      title: "Update Live Feature Switches",
      body: `Apply Booking Phone Opt-In (${bookingCustomerPhoneOptInEnabled ? "ON" : "OFF"}), Worker Handoff (${workerContactHandoffEnabled ? "ON" : "OFF"}), Reviews (${reviewsEnabled ? "ON" : "OFF"}), and Reports (${reportsEnabled ? "ON" : "OFF"})?`,
      confirmText: "Save Switches",
      onConfirm: async () => {
        const res = await updateAdminPlatformConfig(
          {
            bookingCustomerPhoneOptInEnabled,
            workerContactHandoffEnabled,
            reviewsEnabled,
            reportsEnabled
          },
          currentAdmin.uid,
          {
            actionType: "FEATURE_SWITCHES_UPDATED",
            summary: `Booking Opt-In=${bookingCustomerPhoneOptInEnabled}, Worker Handoff=${workerContactHandoffEnabled}, Reviews=${reviewsEnabled}, Reports=${reportsEnabled}`
          }
        );
        if (res.success) {
          showToast("Live feature switches updated.");
          await renderPlatformControlsView(container, ctx, options);
        } else {
          showToast(res.error || "Failed to update feature switches.");
        }
      }
    });
  };
  swActions.appendChild(saveSwitchesBtn);
  switchesCard.append(optInLbl, handoffLbl, reviewsLbl, reportsLbl, swActions);
  grid.appendChild(switchesCard);

  // ------------------------------------------------------------------
  // I. DEFAULT LAUNCH DISTRICT & QUICK SERVICES CARD
  // ------------------------------------------------------------------
  const launchCard = document.createElement("section");
  launchCard.className = "admin-control-card full-span";
  launchCard.id = "adminLaunchDistrictCard";
  launchCard.setAttribute("aria-label", "Default Launch District and Quick Services");

  const lHead = document.createElement("div");
  lHead.className = "admin-control-card-head";
  const lTitleWrap = document.createElement("div");
  const lH3 = document.createElement("h3");
  lH3.textContent = "Default Launch District & Quick Services";
  const lP = document.createElement("p");
  lP.textContent = "Choose the pre-selected search district and up to 6 quick-service chips on the storefront.";
  lTitleWrap.append(lH3, lP);
  lHead.appendChild(lTitleWrap);
  launchCard.appendChild(lHead);

  const distGrp = document.createElement("div");
  distGrp.className = "admin-form-group";
  const distLbl = document.createElement("label");
  distLbl.htmlFor = "ctrlDefaultLaunchDistrict";
  distLbl.textContent = "Default Pre-Selected District";
  const distSel = document.createElement("select");
  distSel.id = "ctrlDefaultLaunchDistrict";
  distSel.className = "admin-select-input";
  const enabledDist = config.districts.filter((d) => d.enabled !== false);
  for (const d of enabledDist) {
    const opt = document.createElement("option");
    opt.value = d.name;
    opt.textContent = d.name;
    opt.selected = d.name === config.defaultLaunchDistrict;
    distSel.appendChild(opt);
  }
  distGrp.append(distLbl, distSel);
  launchCard.appendChild(distGrp);

  const qsLabel = document.createElement("div");
  qsLabel.className = "admin-detail-label";
  qsLabel.textContent = "Storefront Quick Services (select up to 6)";
  const qsGrid = document.createElement("div");
  qsGrid.className = "admin-quick-service-grid";
  const selectedQuickSet = new Set(Array.isArray(config.quickServices) ? config.quickServices : []);
  const quickCheckboxes = [];
  for (const svc of config.services.filter((s) => s.enabled !== false)) {
    const chipLbl = document.createElement("label");
    chipLbl.className = "admin-quick-service-chip";
    const chk = document.createElement("input");
    chk.type = "checkbox";
    chk.value = svc.name;
    chk.checked = selectedQuickSet.has(svc.name);
    quickCheckboxes.push(chk);
    const txt = document.createElement("span");
    txt.textContent = svc.name;
    chipLbl.append(chk, txt);
    qsGrid.appendChild(chipLbl);
  }
  launchCard.append(qsLabel, qsGrid);

  const launchActions = document.createElement("div");
  launchActions.className = "admin-table-actions";
  const saveLaunchBtn = document.createElement("button");
  saveLaunchBtn.type = "button";
  saveLaunchBtn.id = "ctrlSaveLaunchBtn";
  saveLaunchBtn.className = "admin-btn-primary";
  saveLaunchBtn.textContent = "Save Launch District & Quick Services";
  saveLaunchBtn.onclick = () => {
    const defaultLaunchDistrict = distSel.value || "Shopian";
    const chosenServices = quickCheckboxes.filter((c) => c.checked).map((c) => c.value);
    if (chosenServices.length > 6) {
      showToast("Select at most 6 quick services.");
      return;
    }
    showConfirmModal({
      title: "Update Launch District & Quick Services",
      body: `Set default district to ${defaultLaunchDistrict} with ${chosenServices.length} quick service chip(s)?`,
      confirmText: "Save Changes",
      onConfirm: async () => {
        const res = await updateAdminPlatformConfig(
          { defaultLaunchDistrict, quickServices: chosenServices },
          currentAdmin.uid,
          { actionType: "LAUNCH_DEFAULTS_UPDATED", summary: `Default district=${defaultLaunchDistrict}, quickServices=${chosenServices.length}` }
        );
        if (res.success) {
          showToast("Launch district and quick services saved.");
          await renderPlatformControlsView(container, ctx, options);
        } else {
          showToast(res.error || "Failed to update launch settings.");
        }
      }
    });
  };
  launchActions.appendChild(saveLaunchBtn);
  launchCard.appendChild(launchActions);
  grid.appendChild(launchCard);

  // ------------------------------------------------------------------
  // J. DEFAULT THEME & LEGAL LINKS CARD
  // ------------------------------------------------------------------
  const themeLegalCard = document.createElement("section");
  themeLegalCard.className = "admin-control-card full-span";
  themeLegalCard.id = "adminThemeLegalCard";
  themeLegalCard.setAttribute("aria-label", "Default Theme and Legal Links");

  const tlHead = document.createElement("div");
  tlHead.className = "admin-control-card-head";
  const tlTitle = document.createElement("h3");
  tlTitle.textContent = "Default Theme & Legal Footer Links";
  const tlBadge = createStatusPill(
    config.defaultTheme && config.defaultTheme !== "system" ? config.defaultTheme.toUpperCase() : "SYSTEM",
    "info"
  );
  tlHead.append(tlTitle, tlBadge);
  const tlDesc = document.createElement("p");
  tlDesc.className = "admin-control-card-desc";
  tlDesc.textContent = "Set first-visit theme (saved user preference always wins) and optional footer legal links.";

  const tlRow1 = document.createElement("div");
  tlRow1.className = "admin-form-row";

  const themeGrp = document.createElement("div");
  themeGrp.className = "admin-form-group";
  const themeLbl = document.createElement("label");
  themeLbl.htmlFor = "ctrlDefaultThemeSelect";
  themeLbl.textContent = "Default Storefront Theme";
  const themeSel = document.createElement("select");
  themeSel.id = "ctrlDefaultThemeSelect";
  [
    { val: "system", label: "System / Default" },
    { val: "light", label: "Light Mode" },
    { val: "dark", label: "Dark Mode" }
  ].forEach((opt) => {
    const o = document.createElement("option");
    o.value = opt.val;
    o.textContent = opt.label;
    o.selected = (config.defaultTheme || "system") === opt.val;
    themeSel.appendChild(o);
  });
  themeGrp.append(themeLbl, themeSel);

  const privacyGrp = document.createElement("div");
  privacyGrp.className = "admin-form-group";
  const privacyLbl = document.createElement("label");
  privacyLbl.htmlFor = "ctrlPrivacyUrlInput";
  privacyLbl.textContent = "Privacy Policy URL (Optional)";
  const privacyIn = document.createElement("input");
  privacyIn.id = "ctrlPrivacyUrlInput";
  privacyIn.type = "text";
  privacyIn.maxLength = 300;
  privacyIn.placeholder = "https://... or ./privacy.html";
  privacyIn.value = config.privacyUrl || "";
  privacyGrp.append(privacyLbl, privacyIn);

  tlRow1.append(themeGrp, privacyGrp);

  const tlRow2 = document.createElement("div");
  tlRow2.className = "admin-form-row";

  const termsGrp = document.createElement("div");
  termsGrp.className = "admin-form-group";
  const termsLbl = document.createElement("label");
  termsLbl.htmlFor = "ctrlTermsUrlInput";
  termsLbl.textContent = "Terms of Service URL (Optional)";
  const termsIn = document.createElement("input");
  termsIn.id = "ctrlTermsUrlInput";
  termsIn.type = "text";
  termsIn.maxLength = 300;
  termsIn.placeholder = "https://... or ./terms.html";
  termsIn.value = config.termsUrl || "";
  termsGrp.append(termsLbl, termsIn);

  const delGrp = document.createElement("div");
  delGrp.className = "admin-form-group";
  const delLbl = document.createElement("label");
  delLbl.htmlFor = "ctrlDeleteAccountUrlInput";
  delLbl.textContent = "Account Deletion Info URL (Optional)";
  const delIn = document.createElement("input");
  delIn.id = "ctrlDeleteAccountUrlInput";
  delIn.type = "text";
  delIn.maxLength = 300;
  delIn.placeholder = "https://... or ./delete-account.html";
  delIn.value = config.deleteAccountUrl || "";
  delGrp.append(delLbl, delIn);

  tlRow2.append(termsGrp, delGrp);

  const tlActions = document.createElement("div");
  tlActions.className = "admin-table-actions";
  const saveThemeLegalBtn = document.createElement("button");
  saveThemeLegalBtn.type = "button";
  saveThemeLegalBtn.id = "ctrlSaveThemeLegalBtn";
  saveThemeLegalBtn.className = "admin-btn-primary";
  saveThemeLegalBtn.textContent = "Save Theme & Legal Links";
  saveThemeLegalBtn.onclick = () => {
    const rawPrivacy = privacyIn.value.trim();
    const rawTerms = termsIn.value.trim();
    const rawDel = delIn.value.trim();

    const privacyUrl = rawPrivacy ? sanitizeConfigUrl(rawPrivacy, { allowMailto: false, allowRelative: true }) : "";
    const termsUrl = rawTerms ? sanitizeConfigUrl(rawTerms, { allowMailto: false, allowRelative: true }) : "";
    const deleteAccountUrl = rawDel ? sanitizeConfigUrl(rawDel, { allowMailto: false, allowRelative: true }) : "";

    if ((rawPrivacy && !privacyUrl) || (rawTerms && !termsUrl) || (rawDel && !deleteAccountUrl)) {
      showToast("Legal links must start with https:// or ./ (no javascript: URLs).");
      return;
    }

    const defaultTheme = ["system", "light", "dark"].includes(themeSel.value) ? themeSel.value : "system";
    showConfirmModal({
      title: "Update Theme & Legal Links",
      body: `Set default first-visit theme to "${defaultTheme}" and update footer legal links?`,
      confirmText: "Save Settings",
      onConfirm: async () => {
        const res = await updateAdminPlatformConfig(
          { defaultTheme, privacyUrl, termsUrl, deleteAccountUrl },
          currentAdmin.uid,
          {
            actionType: "THEME_LEGAL_UPDATED",
            summary: `defaultTheme=${defaultTheme}, legalLinks=${[privacyUrl, termsUrl, deleteAccountUrl].filter(Boolean).length}`
          }
        );
        if (res.success) {
          showToast("Default theme and legal links saved.");
          await renderPlatformControlsView(container, ctx, options);
        } else {
          showToast(res.error || "Failed to update theme & legal links.");
        }
      }
    });
  };
  tlActions.appendChild(saveThemeLegalBtn);
  themeLegalCard.append(tlHead, tlDesc, tlRow1, tlRow2, tlActions);
  grid.appendChild(themeLegalCard);

  // ------------------------------------------------------------------
  // K. FEATURED WORKERS PIN ORDER CARD (Zero Extra Homepage Reads)
  // ------------------------------------------------------------------
  const featuredCard = document.createElement("section");
  featuredCard.className = "admin-control-card full-span";
  featuredCard.id = "adminFeaturedWorkersCard";
  featuredCard.setAttribute("aria-label", "Featured Workers Order");

  const featHead = document.createElement("div");
  featHead.className = "admin-control-card-head";
  const featTitle = document.createElement("h3");
  featTitle.textContent = "Top Trusted Workers Order";
  const initialFeatured = Array.isArray(config.featuredWorkerIds) ? [...config.featuredWorkerIds] : [];
  const featBadge = createStatusPill(`${initialFeatured.length}/${MAX_FEATURED_WORKERS} PICKED`, initialFeatured.length > 0 ? "active" : "info");
  featHead.append(featTitle, featBadge);

  const featDesc = document.createElement("p");
  featDesc.className = "admin-control-card-desc";
  featDesc.textContent = "Top Trusted active workers show first on homepage search. Pick or remove them from the Workers tab.";

  const featListWrap = document.createElement("div");
  featListWrap.className = "admin-featured-list";
  let draftFeaturedIds = [...initialFeatured];
  const workerMap = new Map();
  try {
    const allWorkers = await getAdminWorkers();
    allWorkers.forEach((w) => workerMap.set(String(w.id), w));
  } catch (_) {}

  const renderFeaturedRows = () => {
    featListWrap.replaceChildren();
    featBadge.textContent = `${draftFeaturedIds.length}/${MAX_FEATURED_WORKERS} PINNED`;
    if (draftFeaturedIds.length === 0) {
      const empty = document.createElement("p");
      empty.className = "admin-control-card-desc";
      empty.textContent = "No workers pinned yet. Open Workers tab and click 'Pin' on an approved worker.";
      featListWrap.appendChild(empty);
      return;
    }
    draftFeaturedIds.forEach((uid, idx) => {
      const w = workerMap.get(String(uid));
      const item = document.createElement("div");
      item.className = "admin-featured-row";
      const label = document.createElement("div");
      label.className = "admin-featured-label";
      const pos = document.createElement("span");
      pos.className = "admin-status-pill info";
      pos.textContent = `#${idx + 1}`;
      const nameSpan = document.createElement("strong");
      nameSpan.textContent = w ? `${w.name || uid} · ${w.service || "—"} (${w.district || "—"})` : `Worker UID: ${uid}`;
      label.append(pos, nameSpan);

      const btns = document.createElement("div");
      btns.className = "admin-table-actions";
      const upBtn = document.createElement("button");
      upBtn.type = "button";
      upBtn.className = "admin-table-btn";
      upBtn.textContent = "Move Up";
      upBtn.disabled = idx === 0;
      upBtn.onclick = () => {
        if (idx === 0) return;
        const tmp = draftFeaturedIds[idx - 1];
        draftFeaturedIds[idx - 1] = draftFeaturedIds[idx];
        draftFeaturedIds[idx] = tmp;
        renderFeaturedRows();
      };

      const downBtn = document.createElement("button");
      downBtn.type = "button";
      downBtn.className = "admin-table-btn";
      downBtn.textContent = "Move Down";
      downBtn.disabled = idx === draftFeaturedIds.length - 1;
      downBtn.onclick = () => {
        if (idx >= draftFeaturedIds.length - 1) return;
        const tmp = draftFeaturedIds[idx + 1];
        draftFeaturedIds[idx + 1] = draftFeaturedIds[idx];
        draftFeaturedIds[idx] = tmp;
        renderFeaturedRows();
      };

      const rmBtn = document.createElement("button");
      rmBtn.type = "button";
      rmBtn.className = "admin-table-btn suspend";
      rmBtn.textContent = "Remove";
      rmBtn.onclick = () => {
        draftFeaturedIds = draftFeaturedIds.filter((id) => id !== uid);
        renderFeaturedRows();
      };

      btns.append(upBtn, downBtn, rmBtn);
      item.append(label, btns);
      featListWrap.appendChild(item);
    });
  };
  renderFeaturedRows();

  const featActions = document.createElement("div");
  featActions.className = "admin-table-actions";
  const saveFeatBtn = document.createElement("button");
  saveFeatBtn.type = "button";
  saveFeatBtn.id = "ctrlSaveFeaturedBtn";
  saveFeatBtn.className = "admin-btn-primary";
  saveFeatBtn.textContent = "Save Featured Order";
  saveFeatBtn.onclick = () => {
    showConfirmModal({
      title: "Save Featured Workers Order",
      body: `Publish ${draftFeaturedIds.length} pinned worker(s) in this exact order on the homepage?`,
      confirmText: "Save Order",
      onConfirm: async () => {
        const res = await updateAdminPlatformConfig(
          { featuredWorkerIds: draftFeaturedIds },
          currentAdmin.uid,
          { actionType: "FEATURED_WORKERS_UPDATED", summary: `Featured workers count=${draftFeaturedIds.length}` }
        );
        if (res.success) {
          showToast("Featured workers order saved.");
          await renderPlatformControlsView(container, ctx, options);
        } else {
          showToast(res.error || "Failed to save featured workers order.");
        }
      }
    });
  };
  featActions.appendChild(saveFeatBtn);
  featuredCard.append(featHead, featDesc, featListWrap, featActions);
  grid.appendChild(featuredCard);

  // ------------------------------------------------------------------
  // L. GLOBAL STARTING RATE LIMITS CARD
  // ------------------------------------------------------------------
  const rateLimitsCard = document.createElement("section");
  rateLimitsCard.className = "admin-control-card";
  rateLimitsCard.id = "adminRateLimitsCard";
  rateLimitsCard.setAttribute("aria-label", "Global Starting Rate Limits");

  const rlHead = document.createElement("div");
  rlHead.className = "admin-control-card-head";
  const rlTitle = document.createElement("h3");
  rlTitle.textContent = "Allowed Starting Price (₹)";
  const curMin = Number.isInteger(config.minStartingRate) ? config.minStartingRate : DEFAULT_MIN_STARTING_RATE;
  const curMax = Number.isInteger(config.maxStartingRate) ? config.maxStartingRate : DEFAULT_MAX_STARTING_RATE;
  const rlBadge = createStatusPill(`₹${curMin} – ₹${curMax}`, "info");
  rlHead.append(rlTitle, rlBadge);

  const rlDesc = document.createElement("p");
  rlDesc.className = "admin-control-card-desc";
  rlDesc.textContent = "Lowest and highest starting price workers can enter (visit fee up to ₹5,000, starting rate up to ₹50,000).";

  const rlRow = document.createElement("div");
  rlRow.className = "admin-form-row";
  const minGrp = document.createElement("div");
  minGrp.className = "admin-form-group";
  const minLbl = document.createElement("label");
  minLbl.htmlFor = "ctrlMinStartingRate";
  minLbl.textContent = "Minimum Rate (₹)";
  const minIn = document.createElement("input");
  minIn.id = "ctrlMinStartingRate";
  minIn.type = "number";
  minIn.min = "0";
  minIn.max = "49999";
  minIn.step = "1";
  minIn.value = String(curMin);
  minGrp.append(minLbl, minIn);

  const maxGrp = document.createElement("div");
  maxGrp.className = "admin-form-group";
  const maxLbl = document.createElement("label");
  maxLbl.htmlFor = "ctrlMaxStartingRate";
  maxLbl.textContent = "Maximum Rate (₹)";
  const maxIn = document.createElement("input");
  maxIn.id = "ctrlMaxStartingRate";
  maxIn.type = "number";
  maxIn.min = "1";
  maxIn.max = "50000";
  maxIn.step = "1";
  maxIn.value = String(curMax);
  maxGrp.append(maxLbl, maxIn);
  rlRow.append(minGrp, maxGrp);

  const rlActions = document.createElement("div");
  rlActions.className = "admin-table-actions";
  const saveRlBtn = document.createElement("button");
  saveRlBtn.type = "button";
  saveRlBtn.id = "ctrlSaveRateLimitsBtn";
  saveRlBtn.className = "admin-btn-primary";
  saveRlBtn.textContent = "Save Rate Limits";
  saveRlBtn.onclick = () => {
    const minVal = Number(minIn.value);
    const maxVal = Number(maxIn.value);
    if (!Number.isInteger(minVal) || !Number.isInteger(maxVal) || minVal < 0 || maxVal > DEFAULT_MAX_STARTING_RATE || minVal >= maxVal) {
      showToast(`Enter whole numbers with 0 <= Min < Max <= ${DEFAULT_MAX_STARTING_RATE}.`);
      return;
    }
    showConfirmModal({
      title: "Update Starting Rate Limits",
      body: `Apply global starting rate bounds ₹${minVal.toLocaleString("en-IN")} to ₹${maxVal.toLocaleString("en-IN")}?`,
      confirmText: "Save Bounds",
      onConfirm: async () => {
        const res = await updateAdminPlatformConfig(
          { minStartingRate: minVal, maxStartingRate: maxVal },
          currentAdmin.uid,
          { actionType: "RATE_LIMITS_UPDATED", summary: `min=${minVal}, max=${maxVal}` }
        );
        if (res.success) {
          showToast("Global starting rate limits saved.");
          await renderPlatformControlsView(container, ctx, options);
        } else {
          showToast(res.error || "Failed to update starting rate limits.");
        }
      }
    });
  };
  rlActions.appendChild(saveRlBtn);
  rateLimitsCard.append(rlHead, rlDesc, rlRow, rlActions);
  grid.appendChild(rateLimitsCard);

  // ------------------------------------------------------------------
  // M. SETTINGS JSON BACKUP & RESTORE CARD (No User Data / Credentials)
  // ------------------------------------------------------------------
  const backupCard = document.createElement("section");
  backupCard.className = "admin-control-card";
  backupCard.id = "adminSettingsBackupCard";
  backupCard.setAttribute("aria-label", "Settings JSON Backup and Restore");

  const bkHead = document.createElement("div");
  bkHead.className = "admin-control-card-head";
  const bkTitle = document.createElement("h3");
  bkTitle.textContent = "Save / Restore Settings File";
  bkHead.append(bkTitle, createStatusPill("SETTINGS ONLY", "info"));

  const bkDesc = document.createElement("p");
  bkDesc.className = "admin-control-card-desc";
  bkDesc.textContent = "Download a safe backup of your website settings (no customer/worker accounts or passwords), or restore an older file with a clear Before → After check.";

  const triggerCurrentBackupDownload = () => {
    const payload = buildPlatformConfigBackupPayload(config);
    const jsonStr = JSON.stringify(payload, null, 2);
    const blob = new Blob([jsonStr], { type: "application/json;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `jkfixhub-platform-settings-${new Date().toISOString().slice(0, 10)}.json`;
    a.hidden = true;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast("Downloaded current settings backup.");
  };

  const exportJsonBtn = document.createElement("button");
  exportJsonBtn.type = "button";
  exportJsonBtn.id = "ctrlExportSettingsJsonBtn";
  exportJsonBtn.className = "admin-btn-subtle";
  exportJsonBtn.textContent = "Download Backup File";
  exportJsonBtn.onclick = triggerCurrentBackupDownload;

  const importGrp = document.createElement("div");
  importGrp.className = "admin-form-group";
  const importLbl = document.createElement("label");
  importLbl.htmlFor = "ctrlImportSettingsFile";
  importLbl.textContent = "Choose Saved Settings File (.json)";
  const importInput = document.createElement("input");
  importInput.id = "ctrlImportSettingsFile";
  importInput.type = "file";
  importInput.accept = "application/json,.json";
  importGrp.append(importLbl, importInput);

  const importStatus = document.createElement("div");
  importStatus.id = "ctrlImportPreviewBox";
  importStatus.className = "admin-alert-banner";
  importStatus.hidden = true;

  const diffWrap = document.createElement("div");
  diffWrap.id = "ctrlImportDiffWrap";
  diffWrap.hidden = true;

  let pendingImportedConfig = null;
  let pendingChangedKeys = [];

  const confirmRestoreBtn = document.createElement("button");
  confirmRestoreBtn.type = "button";
  confirmRestoreBtn.id = "ctrlConfirmRestoreJsonBtn";
  confirmRestoreBtn.className = "admin-btn-primary";
  confirmRestoreBtn.textContent = "Restore These Settings";
  confirmRestoreBtn.disabled = true;

  const safetyDownloadBtn = document.createElement("button");
  safetyDownloadBtn.type = "button";
  safetyDownloadBtn.id = "ctrlDownloadBackupFirstBtn";
  safetyDownloadBtn.className = "admin-btn-subtle";
  safetyDownloadBtn.textContent = "Download Current Backup First";
  safetyDownloadBtn.hidden = true;
  safetyDownloadBtn.onclick = triggerCurrentBackupDownload;

  importInput.addEventListener("change", async () => {
    pendingImportedConfig = null;
    pendingChangedKeys = [];
    confirmRestoreBtn.disabled = true;
    importStatus.hidden = true;
    diffWrap.hidden = true;
    diffWrap.replaceChildren();
    safetyDownloadBtn.hidden = true;

    const file = importInput.files && importInput.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const check = validateImportedPlatformConfig(parsed, config);
      if (!check.valid) {
        importStatus.textContent = `Could not use file: ${check.error}`;
        importStatus.classList.remove("info");
        importStatus.hidden = false;
        return;
      }
      pendingImportedConfig = check.sanitizedConfig;
      pendingChangedKeys = check.changedKeys;
      importStatus.classList.add("info");
      if (check.changedKeys.length === 0) {
        importStatus.textContent = "Valid file — already matches your current settings (no changes).";
        importStatus.hidden = false;
        return;
      }

      importStatus.textContent = `Ready to update ${check.changedKeys.length} setting(s). Review Before → After below before confirming.`;
      importStatus.hidden = false;
      safetyDownloadBtn.hidden = false;
      confirmRestoreBtn.disabled = false;

      const diffTable = document.createElement("table");
      diffTable.className = "admin-diff-table";
      const dHead = document.createElement("thead");
      const dHr = document.createElement("tr");
      ["Setting", "Before (Current)", "After (From File)"].forEach((t) => {
        dHr.appendChild(Object.assign(document.createElement("th"), { textContent: t }));
      });
      dHead.appendChild(dHr);
      diffTable.appendChild(dHead);

      const dBody = document.createElement("tbody");
      check.changedKeys.forEach((key) => {
        const tr = document.createElement("tr");
        const label = SETTING_FRIENDLY_LABELS[key] || key;
        tr.appendChild(Object.assign(document.createElement("td"), { textContent: label }));
        tr.appendChild(Object.assign(document.createElement("td"), { textContent: formatFriendlySettingVal(key, config[key]) }));
        tr.appendChild(Object.assign(document.createElement("td"), { textContent: formatFriendlySettingVal(key, check.sanitizedConfig[key]) }));
        dBody.appendChild(tr);
      });
      diffTable.appendChild(dBody);
      diffWrap.appendChild(diffTable);
      diffWrap.hidden = false;
    } catch (_) {
      importStatus.textContent = "Could not read a valid settings file.";
      importStatus.classList.remove("info");
      importStatus.hidden = false;
    }
  });

  confirmRestoreBtn.onclick = () => {
    if (!pendingImportedConfig || pendingChangedKeys.length === 0) return;
    const friendlyList = pendingChangedKeys.map((k) => SETTING_FRIENDLY_LABELS[k] || k).join(", ");
    showConfirmModal({
      title: "Restore Website Settings",
      body: `Apply ${pendingChangedKeys.length} change(s) now? (${friendlyList}). Tip: download your current backup first if you want a quick undo.`,
      confirmText: "Restore Settings",
      onConfirm: async () => {
        const res = await updateAdminPlatformConfig(
          pendingImportedConfig,
          currentAdmin.uid,
          { actionType: "SETTINGS_JSON_RESTORED", summary: `Changed keys: ${pendingChangedKeys.join(", ")}` }
        );
        if (res.success) {
          showToast("Settings restored safely.");
          await renderPlatformControlsView(container, ctx, options);
        } else {
          showToast(res.error || "Failed to restore settings.");
        }
      }
    });
  };

  const bkActions = document.createElement("div");
  bkActions.className = "admin-table-actions";
  bkActions.append(exportJsonBtn, safetyDownloadBtn, confirmRestoreBtn);
  backupCard.append(bkHead, bkDesc, importGrp, importStatus, diffWrap, bkActions);
  grid.appendChild(backupCard);

  // Filter visible cards calmly based on active Website Setup sub-tab
  const sectionCardMap = {
    notice: [bannerCard, maintCard],
    home: [heroCard, featuredCard],
    areas_help: [launchCard, availCard, supportCard, themeLegalCard],
    rules_backup: [switchesCard, regCard, reqCtrlCard, rateLimitsCard, backupCard]
  };
  if (sectionFilter !== "all" && sectionCardMap[sectionFilter]) {
    grid.replaceChildren();
    sectionCardMap[sectionFilter].forEach((c) => grid.appendChild(c));
  }

  container.appendChild(grid);

  // Sticky Bottom Unsaved Changes Bar (Save / Discard)
  const stickyBar = document.createElement("div");
  stickyBar.className = "admin-sticky-save-bar";
  stickyBar.id = "adminSetupStickyBar";
  stickyBar.hidden = true;
  const stickyMsg = document.createElement("span");
  stickyMsg.textContent = "You have unsaved changes. Use the card Save button above or discard edits.";
  const discardBtn = document.createElement("button");
  discardBtn.type = "button";
  discardBtn.className = "admin-btn-subtle";
  discardBtn.textContent = "Discard Changes";
  discardBtn.addEventListener("click", () => renderPlatformControlsView(container, ctx, options));
  stickyBar.append(stickyMsg, discardBtn);
  container.appendChild(stickyBar);

  grid.addEventListener("input", (e) => {
    if (e.target && e.target.id !== "ctrlImportSettingsFile") {
      stickyBar.hidden = false;
    }
  });
  grid.addEventListener("change", (e) => {
    if (e.target && e.target.id !== "ctrlImportSettingsFile") {
      stickyBar.hidden = false;
    }
  });
}

// ============================================================================
// 2. ANNOUNCEMENTS MANAGEMENT VIEW
// ============================================================================
export async function renderAnnouncementsView(container, ctx) {
  const { currentAdmin, showToast, showConfirmModal, formatDateTime } = ctx;

  let announcements = [];
  try {
    announcements = await getAdminAnnouncements();
  } catch (err) {
    container.replaceChildren();
    const errBox = document.createElement("div");
    errBox.className = "admin-error-state";
    const h3 = document.createElement("h3");
    h3.textContent = "Failed to Load Announcements";
    const p = document.createElement("p");
    p.textContent = err?.message || "Check your connection and retry.";
    errBox.append(h3, p);
    container.appendChild(errBox);
    return;
  }

  container.replaceChildren();

  let statusFilter = "all";
  let audienceFilter = "all";
  let searchQuery = "";

  const openEditorModal = (existing = null) => {
    const isEdit = Boolean(existing);
    const modalBackdrop = document.getElementById("adminActionModal");
    const modalTitle = document.getElementById("adminModalTitle");
    const modalBody = document.getElementById("adminModalBody");
    const confirmBtn = document.getElementById("adminModalConfirm");
    const cancelBtn = document.getElementById("adminModalCancel");
    const closeBtn = document.getElementById("adminModalClose");
    const modalCard = modalBackdrop ? modalBackdrop.querySelector(".admin-modal") : null;
    if (!modalBackdrop || !modalTitle || !modalBody || !confirmBtn) return;

    if (modalCard) modalCard.classList.add("wide");
    modalTitle.textContent = isEdit ? "Edit Announcement" : "Create Platform Announcement";

    const form = document.createElement("div");

    // Title
    const gTitle = document.createElement("div");
    gTitle.className = "admin-form-group";
    const lTitle = document.createElement("label");
    lTitle.htmlFor = "annTitleInput";
    lTitle.textContent = "Announcement Title *";
    const iTitle = document.createElement("input");
    iTitle.id = "annTitleInput";
    iTitle.type = "text";
    iTitle.maxLength = 140;
    iTitle.placeholder = "e.g., Winter Heater Maintenance Advisory";
    iTitle.value = existing?.title || "";
    gTitle.append(lTitle, iTitle);

    // Message
    const gMsg = document.createElement("div");
    gMsg.className = "admin-form-group";
    const lMsg = document.createElement("label");
    lMsg.htmlFor = "annMessageInput";
    lMsg.textContent = "Message *";
    const iMsg = document.createElement("textarea");
    iMsg.id = "annMessageInput";
    iMsg.rows = 4;
    iMsg.maxLength = 2000;
    iMsg.placeholder = "Write a clear, helpful message for your selected audience...";
    iMsg.value = existing?.message || "";
    gMsg.append(lMsg, iMsg);

    // Row 1: Audience & Priority
    const row1 = document.createElement("div");
    row1.className = "admin-form-row";

    const gAud = document.createElement("div");
    gAud.className = "admin-form-group";
    const lAud = document.createElement("label");
    lAud.htmlFor = "annAudienceSelect";
    lAud.textContent = "Target Audience";
    const sAud = document.createElement("select");
    sAud.id = "annAudienceSelect";
    [
      { val: "everyone", label: "Everyone (Customers & Workers)" },
      { val: "customers", label: "Customers Only" },
      { val: "workers", label: "Workers Only" }
    ].forEach((o) => {
      const opt = document.createElement("option");
      opt.value = o.val;
      opt.textContent = o.label;
      opt.selected = (existing?.audience || "everyone") === o.val;
      sAud.appendChild(opt);
    });
    gAud.append(lAud, sAud);

    const gPri = document.createElement("div");
    gPri.className = "admin-form-group";
    const lPri = document.createElement("label");
    lPri.htmlFor = "annPrioritySelect";
    lPri.textContent = "Priority Level";
    const sPri = document.createElement("select");
    sPri.id = "annPrioritySelect";
    [
      { val: "normal", label: "Normal" },
      { val: "important", label: "Important" },
      { val: "urgent", label: "Urgent" }
    ].forEach((o) => {
      const opt = document.createElement("option");
      opt.value = o.val;
      opt.textContent = o.label;
      opt.selected = (existing?.priority || "normal") === o.val;
      sPri.appendChild(opt);
    });
    gPri.append(lPri, sPri);
    row1.append(gAud, gPri);

    // Row 2: Publish & Expiry Dates
    const row2 = document.createElement("div");
    row2.className = "admin-form-row";

    const gPub = document.createElement("div");
    gPub.className = "admin-form-group";
    const lPub = document.createElement("label");
    lPub.htmlFor = "annPublishDate";
    lPub.textContent = "Publish Date & Time";
    const iPub = document.createElement("input");
    iPub.id = "annPublishDate";
    iPub.type = "datetime-local";
    iPub.value = toDatetimeLocalValue(existing?.publishAt || new Date().toISOString());
    gPub.append(lPub, iPub);

    const gExp = document.createElement("div");
    gExp.className = "admin-form-group";
    const lExp = document.createElement("label");
    lExp.htmlFor = "annExpiryDate";
    lExp.textContent = "Expiry Date & Time (Optional)";
    const iExp = document.createElement("input");
    iExp.id = "annExpiryDate";
    iExp.type = "datetime-local";
    iExp.value = toDatetimeLocalValue(existing?.expiresAt);
    gExp.append(lExp, iExp);
    row2.append(gPub, gExp);

    // Status & Visibility row
    const row3 = document.createElement("div");
    row3.className = "admin-form-row";

    const gStat = document.createElement("div");
    gStat.className = "admin-form-group";
    const lStat = document.createElement("label");
    lStat.htmlFor = "annStatusSelect";
    lStat.textContent = "Status";
    const sStat = document.createElement("select");
    sStat.id = "annStatusSelect";
    [
      { val: "draft", label: "Draft (Hidden from users)" },
      { val: "published", label: "Published (Visible to audience in dashboard)" },
      { val: "paused", label: "Paused (Temporarily hidden)" },
      { val: "archived", label: "Archived" }
    ].forEach((o) => {
      const opt = document.createElement("option");
      opt.value = o.val;
      opt.textContent = o.label;
      opt.selected = (existing?.status || "published") === o.val;
      sStat.appendChild(opt);
    });
    gStat.append(lStat, sStat);

    const gVis = document.createElement("div");
    gVis.className = "admin-form-group";
    const lVis = document.createElement("label");
    lVis.htmlFor = "annVisibilitySelect";
    lVis.textContent = "Visibility";
    const sVis = document.createElement("select");
    sVis.id = "annVisibilitySelect";
    [
      { val: "signed_in", label: "Signed-in users only" },
      { val: "public", label: "Public (guests + logged-in)" }
    ].forEach((o) => {
      const opt = document.createElement("option");
      opt.value = o.val;
      opt.textContent = o.label;
      opt.selected = (existing?.visibility || "signed_in") === o.val;
      sVis.appendChild(opt);
    });
    gVis.append(lVis, sVis);

    row3.append(gStat, gVis);

    const errBanner = document.createElement("div");
    errBanner.className = "admin-alert-banner";
    errBanner.hidden = true;

    form.append(errBanner, gTitle, gMsg, row1, row2, row3);
    modalBody.replaceChildren(form);
    confirmBtn.textContent = isEdit ? "Save Announcement" : "Create Announcement";
    if (cancelBtn) cancelBtn.hidden = false;
    modalBackdrop.hidden = false;
    iTitle.focus();

    const cleanup = () => {
      modalBackdrop.hidden = true;
      if (modalCard) modalCard.classList.remove("wide");
      confirmBtn.onclick = null;
      if (cancelBtn) cancelBtn.onclick = null;
      if (closeBtn) closeBtn.onclick = null;
    };

    confirmBtn.onclick = async () => {
      errBanner.hidden = true;
      const payload = {
        title: iTitle.value.trim(),
        message: iMsg.value.trim(),
        audience: sAud.value,
        visibility: sVis.value,
        priority: sPri.value,
        status: sStat.value,
        publishAt: fromDatetimeLocalValue(iPub.value) || new Date().toISOString(),
        expiresAt: fromDatetimeLocalValue(iExp.value)
      };

      confirmBtn.disabled = true;
      const res = isEdit
        ? await updateAdminAnnouncement(existing.id, payload, currentAdmin.uid)
        : await createAdminAnnouncement(payload, currentAdmin.uid);
      confirmBtn.disabled = false;

      if (!res.success) {
        errBanner.textContent = res.error || "Please check all fields.";
        errBanner.hidden = false;
        return;
      }

      cleanup();
      showToast(isEdit ? "Announcement updated." : "Announcement created.");
      await renderAnnouncementsView(container, ctx);
    };

    if (cancelBtn) cancelBtn.onclick = cleanup;
    if (closeBtn) closeBtn.onclick = cleanup;
  };

  // Header
  const header = document.createElement("div");
  header.className = "admin-view-header";
  const titleBox = document.createElement("div");
  titleBox.className = "admin-view-title";
  const h2 = document.createElement("h2");
  h2.textContent = "Announcements System";
  const sub = document.createElement("p");
  sub.textContent = "Publish inline notices inside Customer and Worker dashboards. Draft, paused, archived, and expired notices are strictly hidden from ordinary users.";
  titleBox.append(h2, sub);

  const actionsWrap = document.createElement("div");
  actionsWrap.className = "admin-view-actions";
  const newBtn = document.createElement("button");
  newBtn.type = "button";
  newBtn.className = "admin-btn-primary";
  newBtn.textContent = "+ New Announcement";
  newBtn.onclick = () => openEditorModal(null);
  actionsWrap.appendChild(newBtn);

  header.append(titleBox, actionsWrap);
  container.appendChild(header);

  // Toolbar
  const toolbar = document.createElement("div");
  toolbar.className = "admin-toolbar";
  const searchWrap = document.createElement("div");
  searchWrap.className = "admin-toolbar-search";
  const searchInput = document.createElement("input");
  searchInput.type = "search";
  searchInput.className = "admin-search-input";
  searchInput.placeholder = "Search announcements by title or message...";
  searchWrap.appendChild(searchInput);

  const filtersWrap = document.createElement("div");
  filtersWrap.className = "admin-toolbar-filters";

  const statusSel = document.createElement("select");
  statusSel.className = "admin-select-input";
  statusSel.setAttribute("aria-label", "Filter announcements by status");
  [
    { val: "all", label: "All Statuses" },
    { val: "published", label: "Published" },
    { val: "draft", label: "Draft" },
    { val: "paused", label: "Paused" },
    { val: "expired", label: "Expired" },
    { val: "archived", label: "Archived" }
  ].forEach((o) => {
    const opt = document.createElement("option");
    opt.value = o.val;
    opt.textContent = o.label;
    statusSel.appendChild(opt);
  });

  const audSel = document.createElement("select");
  audSel.className = "admin-select-input";
  audSel.setAttribute("aria-label", "Filter announcements by audience");
  [
    { val: "all", label: "All Audiences" },
    { val: "everyone", label: "Everyone" },
    { val: "customers", label: "Customers" },
    { val: "workers", label: "Workers" }
  ].forEach((o) => {
    const opt = document.createElement("option");
    opt.value = o.val;
    opt.textContent = o.label;
    audSel.appendChild(opt);
  });

  filtersWrap.append(statusSel, audSel);
  toolbar.append(searchWrap, filtersWrap);
  container.appendChild(toolbar);

  const listWrap = document.createElement("div");
  container.appendChild(listWrap);

  const renderList = () => {
    listWrap.replaceChildren();
    const q = searchQuery.toLowerCase().trim();
    const filtered = announcements.filter((a) => {
      const eff = a.effectiveStatus || a.status || "draft";
      if (statusFilter !== "all" && eff !== statusFilter) return false;
      if (audienceFilter !== "all" && (a.audience || "everyone") !== audienceFilter) return false;
      if (q) {
        const hay = `${a.title || ""} ${a.message || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "admin-empty-state";
      const eh3 = document.createElement("h3");
      eh3.textContent = "No announcements found";
      const ep = document.createElement("p");
      ep.textContent = "Create an announcement to communicate updates cleanly inside customer or worker dashboards.";
      empty.append(eh3, ep);
      listWrap.appendChild(empty);
      return;
    }

    const cardsGrid = document.createElement("div");
    cardsGrid.className = "admin-announcement-list";

    for (const item of filtered) {
      const effStatus = item.effectiveStatus || item.status || "draft";
      const priority = item.priority || "normal";
      const card = document.createElement("article");
      card.className = `admin-announcement-card priority-${priority}`;

      const head = document.createElement("div");
      head.className = "admin-announcement-head";
      const title = document.createElement("h3");
      title.className = "admin-announcement-title";
      title.textContent = item.title || "Untitled Announcement";

      const badges = document.createElement("div");
      badges.className = "admin-announcement-badges";
      badges.appendChild(createStatusPill(effStatus, effStatus));
      badges.appendChild(createStatusPill(priority, priority));
      badges.appendChild(createStatusPill(item.visibility === "public" ? "Public" : "Signed-in", item.visibility === "public" ? "active" : "info"));
      badges.appendChild(createStatusPill(item.audience || "everyone", "info"));

      head.append(title, badges);

      const body = document.createElement("p");
      body.className = "admin-announcement-body";
      body.textContent = item.message || "";

      const meta = document.createElement("div");
      meta.className = "admin-announcement-meta";
      const pubSpan = document.createElement("span");
      pubSpan.textContent = `Publish: ${formatDateTime(item.publishAt, "Immediate")}`;
      meta.appendChild(pubSpan);
      if (item.expiresAt) {
        const expSpan = document.createElement("span");
        expSpan.textContent = `Expires: ${formatDateTime(item.expiresAt)}`;
        meta.appendChild(expSpan);
      }

      const btnBar = document.createElement("div");
      btnBar.className = "admin-table-actions";

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "admin-table-btn";
      editBtn.textContent = "Edit";
      editBtn.onclick = () => openEditorModal(item);
      btnBar.appendChild(editBtn);

      if (effStatus !== "published") {
        const pubBtn = document.createElement("button");
        pubBtn.type = "button";
        pubBtn.className = "admin-table-btn approve";
        pubBtn.textContent = "Publish";
        pubBtn.onclick = () => {
          showConfirmModal({
            title: "Publish Announcement",
            body: `Publish "${item.title}" to ${item.audience || "everyone"}? It will appear inline inside eligible user dashboards.`,
            confirmText: "Publish Now",
            onConfirm: async () => {
              const res = await updateAdminAnnouncementStatus(item.id, "published", currentAdmin.uid);
              if (res.success) {
                showToast("Announcement published.");
                await renderAnnouncementsView(container, ctx);
              } else {
                showToast(res.error || "Failed to publish.");
              }
            }
          });
        };
        btnBar.appendChild(pubBtn);
      }

      if (effStatus === "published") {
        const pauseBtn = document.createElement("button");
        pauseBtn.type = "button";
        pauseBtn.className = "admin-table-btn";
        pauseBtn.textContent = "Pause";
        pauseBtn.onclick = () => {
          showConfirmModal({
            title: "Pause Announcement",
            body: `Pause "${item.title}"? It will immediately stop appearing in user dashboards.`,
            confirmText: "Pause",
            onConfirm: async () => {
              const res = await updateAdminAnnouncementStatus(item.id, "paused", currentAdmin.uid);
              if (res.success) {
                showToast("Announcement paused.");
                await renderAnnouncementsView(container, ctx);
              } else {
                showToast(res.error || "Failed to pause.");
              }
            }
          });
        };
        btnBar.appendChild(pauseBtn);
      }

      if (effStatus !== "archived") {
        const archBtn = document.createElement("button");
        archBtn.type = "button";
        archBtn.className = "admin-table-btn suspend";
        archBtn.textContent = "Archive";
        archBtn.onclick = () => {
          showConfirmModal({
            title: "Archive Announcement",
            body: `Archive "${item.title}"? Archived notices are hidden from users and retained for administrative history.`,
            confirmText: "Archive",
            onConfirm: async () => {
              const res = await updateAdminAnnouncementStatus(item.id, "archived", currentAdmin.uid);
              if (res.success) {
                showToast("Announcement archived.");
                await renderAnnouncementsView(container, ctx);
              } else {
                showToast(res.error || "Failed to archive.");
              }
            }
          });
        };
        btnBar.appendChild(archBtn);
      }

      card.append(head, body, meta, btnBar);
      cardsGrid.appendChild(card);
    }

    listWrap.appendChild(cardsGrid);
  };

  searchInput.addEventListener("input", (e) => {
    searchQuery = e.target.value;
    renderList();
  });
  statusSel.addEventListener("change", (e) => {
    statusFilter = e.target.value;
    renderList();
  });
  audSel.addEventListener("change", (e) => {
    audienceFilter = e.target.value;
    renderList();
  });

  renderList();
}

// ============================================================================
// 3. SERVICES & DISTRICTS MANAGEMENT VIEW
// ============================================================================
export async function renderServicesDistrictsView(container, ctx) {
  const { currentAdmin, showToast, showConfirmModal } = ctx;

  const [config, requests, workers] = await Promise.all([
    getAdminPlatformConfig(),
    getAdminRequests(),
    getAdminWorkers()
  ]);

  container.replaceChildren();

  // Compute historical usage counts so admins see impact before toggling
  const serviceReqCounts = new Map();
  const districtReqCounts = new Map();
  for (const r of requests) {
    const sKey = String(r.service || "").trim().toLowerCase();
    if (sKey) serviceReqCounts.set(sKey, (serviceReqCounts.get(sKey) || 0) + 1);
    const dKey = String(r.district || "").trim().toLowerCase();
    if (dKey) districtReqCounts.set(dKey, (districtReqCounts.get(dKey) || 0) + 1);
  }
  const districtWorkerCounts = new Map();
  for (const w of workers) {
    const dKey = String(w.district || "").trim().toLowerCase();
    if (dKey) districtWorkerCounts.set(dKey, (districtWorkerCounts.get(dKey) || 0) + 1);
  }

  let activeSubTab = "services";

  const openServiceModal = (existing = null) => {
    const isEdit = Boolean(existing);
    const modalBackdrop = document.getElementById("adminActionModal");
    const modalTitle = document.getElementById("adminModalTitle");
    const modalBody = document.getElementById("adminModalBody");
    const confirmBtn = document.getElementById("adminModalConfirm");
    const cancelBtn = document.getElementById("adminModalCancel");
    const closeBtn = document.getElementById("adminModalClose");
    if (!modalBackdrop || !modalTitle || !modalBody || !confirmBtn) return;

    modalTitle.textContent = isEdit ? `Edit Service: ${existing.name}` : "Add Service Category";

    const wrap = document.createElement("div");
    const errBox = document.createElement("div");
    errBox.className = "admin-alert-banner";
    errBox.hidden = true;

    const gName = document.createElement("div");
    gName.className = "admin-form-group";
    const lName = document.createElement("label");
    lName.htmlFor = "svcNameInput";
    lName.textContent = "Service Category Name *";
    const iName = document.createElement("input");
    iName.id = "svcNameInput";
    iName.type = "text";
    iName.maxLength = 80;
    iName.placeholder = "e.g., Solar Inverter Repair";
    iName.value = existing?.name || "";
    gName.append(lName, iName);

    const gDesc = document.createElement("div");
    gDesc.className = "admin-form-group";
    const lDesc = document.createElement("label");
    lDesc.htmlFor = "svcDescInput";
    lDesc.textContent = "Short Description";
    const iDesc = document.createElement("textarea");
    iDesc.id = "svcDescInput";
    iDesc.rows = 2;
    iDesc.maxLength = 240;
    iDesc.placeholder = "Brief description of services covered...";
    iDesc.value = existing?.description || "";
    gDesc.append(lDesc, iDesc);

    wrap.append(errBox, gName, gDesc);
    modalBody.replaceChildren(wrap);
    confirmBtn.textContent = isEdit ? "Save Service" : "Add Service";
    if (cancelBtn) cancelBtn.hidden = false;
    modalBackdrop.hidden = false;
    iName.focus();

    const cleanup = () => {
      modalBackdrop.hidden = true;
      confirmBtn.onclick = null;
      if (cancelBtn) cancelBtn.onclick = null;
      if (closeBtn) closeBtn.onclick = null;
    };

    confirmBtn.onclick = async () => {
      const name = iName.value.trim();
      const description = iDesc.value.trim();
      if (name.length < 2 || name.length > 80) {
        errBox.textContent = "Service name must be between 2 and 80 characters.";
        errBox.hidden = false;
        return;
      }

      const duplicate = config.services.some(
        (s) => s.name.toLowerCase() === name.toLowerCase() && (!isEdit || s.id !== existing.id)
      );
      if (duplicate) {
        errBox.textContent = "A service category with this name already exists.";
        errBox.hidden = false;
        return;
      }

      const updatedServices = isEdit
        ? config.services.map((s) =>
            s.id === existing.id
              ? { ...s, name, description, updatedAt: new Date().toISOString() }
              : s
          )
        : [
            ...config.services,
            {
              id: slugifyId(name),
              name,
              description,
              enabled: true,
              updatedAt: new Date().toISOString()
            }
          ];

      confirmBtn.disabled = true;
      const res = await updateAdminPlatformConfig(
        { services: updatedServices },
        currentAdmin.uid,
        {
          actionType: isEdit ? "SERVICE_CATEGORY_EDITED" : "SERVICE_CATEGORY_ADDED",
          summary: isEdit ? `Edited service category: ${name}` : `Added service category: ${name}`
        }
      );
      confirmBtn.disabled = false;

      if (res.success) {
        cleanup();
        showToast(isEdit ? `Updated "${name}".` : `Added "${name}".`);
        await renderServicesDistrictsView(container, ctx);
      } else {
        errBox.textContent = res.error || "Failed to save service category.";
        errBox.hidden = false;
      }
    };

    if (cancelBtn) cancelBtn.onclick = cleanup;
    if (closeBtn) closeBtn.onclick = cleanup;
  };

  // Header
  const header = document.createElement("div");
  header.className = "admin-view-header";
  const titleBox = document.createElement("div");
  titleBox.className = "admin-view-title";
  const h2 = document.createElement("h2");
  h2.textContent = "Services & District Coverage";
  const sub = document.createElement("p");
  sub.textContent = "Manage active service categories and Jammu & Kashmir districts. Disabling prevents new requests while preserving all historical records.";
  titleBox.append(h2, sub);

  const actionsWrap = document.createElement("div");
  actionsWrap.className = "admin-view-actions";
  const addSvcBtn = document.createElement("button");
  addSvcBtn.type = "button";
  addSvcBtn.className = "admin-btn-primary";
  addSvcBtn.textContent = "+ Add Service Category";
  addSvcBtn.onclick = () => openServiceModal(null);
  actionsWrap.appendChild(addSvcBtn);
  header.append(titleBox, actionsWrap);
  container.appendChild(header);

  // Sub-tabs
  const subTabs = document.createElement("div");
  subTabs.className = "admin-subtabs";
  subTabs.setAttribute("role", "tablist");

  const svcTabBtn = document.createElement("button");
  svcTabBtn.type = "button";
  svcTabBtn.className = "admin-subtab-btn active";
  svcTabBtn.setAttribute("role", "tab");
  svcTabBtn.textContent = `Service Categories (${config.services.length})`;

  const distTabBtn = document.createElement("button");
  distTabBtn.type = "button";
  distTabBtn.className = "admin-subtab-btn";
  distTabBtn.setAttribute("role", "tab");
  distTabBtn.textContent = `J&K Districts (${config.districts.length})`;

  subTabs.append(svcTabBtn, distTabBtn);
  container.appendChild(subTabs);

  const panelWrap = document.createElement("div");
  container.appendChild(panelWrap);

  const renderPanel = () => {
    panelWrap.replaceChildren();
    svcTabBtn.classList.toggle("active", activeSubTab === "services");
    distTabBtn.classList.toggle("active", activeSubTab === "districts");

    if (activeSubTab === "services") {
      const grid = document.createElement("div");
      grid.className = "admin-entity-grid";

      for (const svc of config.services) {
        const isEnabled = svc.enabled !== false;
        const histCount = serviceReqCounts.get(svc.name.toLowerCase()) || 0;

        const card = document.createElement("article");
        card.className = `admin-entity-card${isEnabled ? "" : " disabled"}`;

        const top = document.createElement("div");
        top.className = "admin-entity-top";
        const nameEl = document.createElement("span");
        nameEl.className = "admin-entity-name";
        nameEl.textContent = svc.name;
        top.append(nameEl, createStatusPill(isEnabled ? "Available" : "Disabled", isEnabled ? "enabled" : "disabled"));

        const descEl = document.createElement("div");
        descEl.className = "admin-entity-desc";
        descEl.textContent = svc.description || "Standard local service category.";

        const metaEl = document.createElement("div");
        metaEl.className = "admin-entity-meta";
        metaEl.textContent = `${histCount} historical request${histCount === 1 ? "" : "s"} preserved`;

        const actions = document.createElement("div");
        actions.className = "admin-table-actions";

        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "admin-table-btn";
        editBtn.textContent = "Edit";
        editBtn.onclick = () => openServiceModal(svc);

        const toggleBtn = document.createElement("button");
        toggleBtn.type = "button";
        toggleBtn.className = `admin-table-btn ${isEnabled ? "suspend" : "approve"}`;
        toggleBtn.textContent = isEnabled ? "Disable" : "Enable";
        toggleBtn.onclick = () => {
          showConfirmModal({
            title: isEnabled ? `Disable "${svc.name}"` : `Enable "${svc.name}"`,
            body: isEnabled
              ? `Disable "${svc.name}" for new requests? Historical requests (${histCount}) will be preserved safely and never deleted.`
              : `Re-enable "${svc.name}" so customers can submit new service requests in this category?`,
            confirmText: isEnabled ? "Disable Service" : "Enable Service",
            onConfirm: async () => {
              const nextServices = config.services.map((s) =>
                s.id === svc.id ? { ...s, enabled: !isEnabled, updatedAt: new Date().toISOString() } : s
              );
              const res = await updateAdminPlatformConfig(
                { services: nextServices },
                currentAdmin.uid,
                {
                  actionType: isEnabled ? "SERVICE_CATEGORY_DISABLED" : "SERVICE_CATEGORY_ENABLED",
                  summary: `${isEnabled ? "Disabled" : "Enabled"} service: ${svc.name}`
                }
              );
              if (res.success) {
                showToast(`Service "${svc.name}" ${isEnabled ? "disabled" : "enabled"}.`);
                await renderServicesDistrictsView(container, ctx);
              } else {
                showToast(res.error || "Failed to update service availability.");
              }
            }
          });
        };

        actions.append(editBtn, toggleBtn);
        card.append(top, descEl, metaEl, actions);
        grid.appendChild(card);
      }
      panelWrap.appendChild(grid);
    } else {
      const grid = document.createElement("div");
      grid.className = "admin-entity-grid";

      for (const dist of config.districts) {
        const isEnabled = dist.enabled !== false;
        const reqCount = districtReqCounts.get(dist.name.toLowerCase()) || 0;
        const wrkCount = districtWorkerCounts.get(dist.name.toLowerCase()) || 0;

        const card = document.createElement("article");
        card.className = `admin-entity-card${isEnabled ? "" : " disabled"}`;

        const top = document.createElement("div");
        top.className = "admin-entity-top";
        const nameEl = document.createElement("span");
        nameEl.className = "admin-entity-name";
        nameEl.textContent = dist.name;
        top.append(nameEl, createStatusPill(isEnabled ? "Active" : "Disabled", isEnabled ? "enabled" : "disabled"));

        const metaEl = document.createElement("div");
        metaEl.className = "admin-entity-meta";
        metaEl.textContent = `${wrkCount} worker${wrkCount === 1 ? "" : "s"} · ${reqCount} historical request${reqCount === 1 ? "" : "s"}`;

        const actions = document.createElement("div");
        actions.className = "admin-table-actions";

        const toggleBtn = document.createElement("button");
        toggleBtn.type = "button";
        toggleBtn.className = `admin-table-btn ${isEnabled ? "suspend" : "approve"}`;
        toggleBtn.textContent = isEnabled ? "Disable District" : "Enable District";
        toggleBtn.onclick = () => {
          showConfirmModal({
            title: isEnabled ? `Disable District: ${dist.name}` : `Enable District: ${dist.name}`,
            body: isEnabled
              ? `Disable ${dist.name} for new requests and registrations? Existing requests (${reqCount}) and worker records remain preserved.`
              : `Enable ${dist.name} across customer and worker interfaces?`,
            confirmText: isEnabled ? "Disable District" : "Enable District",
            onConfirm: async () => {
              const nextDistricts = config.districts.map((d) =>
                d.id === dist.id ? { ...d, enabled: !isEnabled, updatedAt: new Date().toISOString() } : d
              );
              const res = await updateAdminPlatformConfig(
                { districts: nextDistricts },
                currentAdmin.uid,
                {
                  actionType: isEnabled ? "DISTRICT_DISABLED" : "DISTRICT_ENABLED",
                  summary: `${isEnabled ? "Disabled" : "Enabled"} district: ${dist.name}`
                }
              );
              if (res.success) {
                showToast(`District "${dist.name}" ${isEnabled ? "disabled" : "enabled"}.`);
                await renderServicesDistrictsView(container, ctx);
              } else {
                showToast(res.error || "Failed to update district availability.");
              }
            }
          });
        };

        actions.appendChild(toggleBtn);
        card.append(top, metaEl, actions);
        grid.appendChild(card);
      }
      panelWrap.appendChild(grid);
    }
  };

  svcTabBtn.onclick = () => {
    activeSubTab = "services";
    renderPanel();
  };
  distTabBtn.onclick = () => {
    activeSubTab = "districts";
    renderPanel();
  };

  renderPanel();
}

// ============================================================================
// 4. LIVE ANALYTICS DASHBOARD VIEW
// ============================================================================
export async function renderAnalyticsView(container, ctx, options = {}) {
  const { formatDateTime, applyResponsiveTableLabels } = ctx;
  const forceRefresh = Boolean(options?.forceRefresh);

  let data;
  try {
    data = await getAdminAnalyticsData({ forceRefresh });
  } catch (err) {
    container.replaceChildren();
    const errBox = document.createElement("div");
    errBox.className = "admin-error-state";
    const h3 = document.createElement("h3");
    h3.textContent = "Unable to Compute Live Analytics";
    const p = document.createElement("p");
    p.textContent = err?.message || "Could not aggregate Firestore collections.";
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "admin-btn-primary";
    retry.textContent = "Retry";
    retry.onclick = () => renderAnalyticsView(container, ctx, { forceRefresh: true });
    errBox.append(h3, p, retry);
    container.appendChild(errBox);
    return;
  }

  container.replaceChildren();

  // Header
  const header = document.createElement("div");
  header.className = "admin-view-header";
  const titleBox = document.createElement("div");
  titleBox.className = "admin-view-title";
  const h2 = document.createElement("h2");
  h2.textContent = "Platform Analytics";
  const sub = document.createElement("p");
  sub.textContent = "Live aggregated metrics computed directly from Cloud Firestore collections. Private user PII is never exposed.";
  titleBox.append(h2, sub);

  const actionsWrap = document.createElement("div");
  actionsWrap.className = "admin-view-actions";
  const refreshBtn = document.createElement("button");
  refreshBtn.type = "button";
  refreshBtn.className = "admin-btn-subtle";
  refreshBtn.textContent = "↻ Refresh Live Data";
  refreshBtn.onclick = () => renderAnalyticsView(container, ctx, { forceRefresh: true });
  actionsWrap.appendChild(refreshBtn);
  header.append(titleBox, actionsWrap);
  container.appendChild(header);

  // KPI Grid
  const kpiGrid = document.createElement("div");
  kpiGrid.className = "admin-metrics-grid";
  const kpis = [
    { label: "Total Customers", value: data.totalCustomers, note: `${data.suspendedCustomers} suspended` },
    { label: "Total Workers", value: data.totalWorkers, note: `${data.verifiedWorkers} verified` },
    { label: "Pending Approvals", value: data.pendingWorkerApprovals, note: "Awaiting verification", tone: data.pendingWorkerApprovals > 0 ? "warn" : "" },
    { label: "Total Requests", value: data.totalRequests, note: `${data.completionRate}% completion rate` },
    { label: "Pending Requests", value: data.pendingRequests, note: "Awaiting worker response" },
    { label: "Accepted Requests", value: data.acceptedRequests, note: "In-progress assignments" },
    { label: "Completed Requests", value: data.completedRequests, note: "Successfully fulfilled" },
    { label: "Rejected Requests", value: data.rejectedRequests, note: `${data.cancelledRequests} cancelled` }
  ];

  for (const m of kpis) {
    const card = document.createElement("div");
    card.className = "admin-metric-card";
    const lbl = document.createElement("div");
    lbl.className = "admin-metric-label";
    lbl.textContent = m.label;
    const val = document.createElement("div");
    val.className = `admin-metric-value${m.tone ? ` ${m.tone}` : ""}`;
    val.textContent = String(m.value);
    const note = document.createElement("div");
    note.className = "admin-metric-note";
    note.textContent = m.note;
    card.append(lbl, val, note);
    kpiGrid.appendChild(card);
  }
  container.appendChild(kpiGrid);

  // Breakdown Panels (Services + Districts)
  const chartsGrid = document.createElement("div");
  chartsGrid.className = "admin-analytics-grid";

  const buildBarPanel = (title, subtitle, items) => {
    const panel = document.createElement("section");
    panel.className = "admin-analytics-panel";
    const h3 = document.createElement("h3");
    h3.textContent = title;
    const p = document.createElement("p");
    p.textContent = subtitle;
    panel.append(h3, p);

    if (!items || items.length === 0) {
      const empty = document.createElement("div");
      empty.className = "admin-empty-state";
      const ep = document.createElement("p");
      ep.textContent = "No request activity recorded yet.";
      empty.appendChild(ep);
      panel.appendChild(empty);
      return panel;
    }

    const maxCount = Math.max(...items.map((i) => i.count), 1);
    const list = document.createElement("div");
    list.className = "admin-bar-list";
    for (const item of items.slice(0, 10)) {
      const row = document.createElement("div");
      row.className = "admin-bar-row";
      const labels = document.createElement("div");
      labels.className = "admin-bar-labels";
      const nameSpan = document.createElement("span");
      nameSpan.className = "admin-bar-name";
      nameSpan.textContent = item.name;
      const valSpan = document.createElement("span");
      valSpan.className = "admin-bar-val";
      valSpan.textContent = `${item.count}`;
      labels.append(nameSpan, valSpan);

      const track = document.createElement("div");
      track.className = "admin-bar-track";
      const fill = document.createElement("div");
      fill.className = "admin-bar-fill";
      fill.style.width = `${Math.round((item.count / maxCount) * 100)}%`;
      track.appendChild(fill);

      row.append(labels, track);
      list.appendChild(row);
    }
    panel.appendChild(list);
    return panel;
  };

  chartsGrid.appendChild(
    buildBarPanel("Most Requested Services", "Service categories ranked by actual request volume.", data.serviceBreakdown)
  );
  chartsGrid.appendChild(
    buildBarPanel("District-Wise Request Activity", "Service request distribution across Jammu & Kashmir.", data.districtBreakdown)
  );
  container.appendChild(chartsGrid);

  // Recent Reports & Recent Admin Activity
  const activityGrid = document.createElement("div");
  activityGrid.className = "admin-analytics-grid";

  // Recent Reports panel
  const repPanel = document.createElement("section");
  repPanel.className = "admin-analytics-panel";
  const repH3 = document.createElement("h3");
  repH3.textContent = "Recent Safety Reports";
  const repP = document.createElement("p");
  repP.textContent = "Latest trust & safety reports (sanitized summary).";
  repPanel.append(repH3, repP);

  if (data.recentReports.length === 0) {
    const empty = document.createElement("div");
    empty.className = "admin-empty-state";
    const ep = document.createElement("p");
    ep.textContent = "No recent safety reports.";
    empty.appendChild(ep);
    repPanel.appendChild(empty);
  } else {
    const tWrap = document.createElement("div");
    tWrap.className = "admin-table-container";
    const table = document.createElement("table");
    table.className = "admin-table admin-table-responsive";
    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    ["Target", "Reason", "Status", "Reported"].forEach((txt) => {
      const th = document.createElement("th");
      th.textContent = txt;
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    const tbody = document.createElement("tbody");
    for (const rep of data.recentReports) {
      const tr = document.createElement("tr");
      const td1 = document.createElement("td");
      td1.textContent = rep.targetType;
      const td2 = document.createElement("td");
      td2.textContent = rep.reason;
      const td3 = document.createElement("td");
      td3.appendChild(createStatusPill(rep.status, rep.status));
      const td4 = document.createElement("td");
      td4.textContent = formatDateTime(rep.createdAt);
      tr.append(td1, td2, td3, td4);
      tbody.appendChild(tr);
    }
    table.append(thead, tbody);
    if (typeof applyResponsiveTableLabels === "function") applyResponsiveTableLabels(table);
    tWrap.appendChild(table);
    repPanel.appendChild(tWrap);
  }

  // Recent Admin Activity panel
  const actPanel = document.createElement("section");
  actPanel.className = "admin-analytics-panel";
  const actH3 = document.createElement("h3");
  actH3.textContent = "Recent Administrative Activity";
  const actP = document.createElement("p");
  actP.textContent = "Latest audited control actions from /auditLogs.";
  actPanel.append(actH3, actP);

  if (data.recentAuditLogs.length === 0) {
    const empty = document.createElement("div");
    empty.className = "admin-empty-state";
    const ep = document.createElement("p");
    ep.textContent = "No administrative actions logged yet.";
    empty.appendChild(ep);
    actPanel.appendChild(empty);
  } else {
    const tWrap = document.createElement("div");
    tWrap.className = "admin-table-container";
    const table = document.createElement("table");
    table.className = "admin-table admin-table-responsive";
    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    ["Action", "Target", "Result", "Time"].forEach((txt) => {
      const th = document.createElement("th");
      th.textContent = txt;
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    const tbody = document.createElement("tbody");
    for (const log of data.recentAuditLogs) {
      const tr = document.createElement("tr");
      const td1 = document.createElement("td");
      td1.textContent = String(log.action || "OPERATION");
      const td2 = document.createElement("td");
      td2.textContent = `${log.targetType || "entity"}: ${log.targetId || "—"}`;
      const td3 = document.createElement("td");
      td3.appendChild(createStatusPill(log.result || "success", log.result === "success" ? "active" : "suspended"));
      const td4 = document.createElement("td");
      td4.textContent = formatDateTime(log.timestamp);
      tr.append(td1, td2, td3, td4);
      tbody.appendChild(tr);
    }
    table.append(thead, tbody);
    if (typeof applyResponsiveTableLabels === "function") applyResponsiveTableLabels(table);
    tWrap.appendChild(table);
    actPanel.appendChild(tWrap);
  }

  activityGrid.append(repPanel, actPanel);
  container.appendChild(activityGrid);
}
