// ============================================================================
// #ADMIN_GROWTH_VIEWS — Ads & Sharing Workspace (Uses Existing Config Schema)
// ============================================================================
// 1. Local Shop Ads (sponsorAds): live preview, pill pickers, duplicate, extend, report copy
// 2. Paid Top Placement (sponsoredWorkers): capacity bar, extend, trusted link, renewal copy
// 3. Poster Maker: 4 formats × 4 themes (incl. B&W photocopy), captions, warnings
// 4. Season Banners (activeSeasonalPreset): custom edit, live strip preview, countdown
// ============================================================================

import {
  getAdminPlatformConfig,
  updateAdminPlatformConfig,
  getAdminWorkers,
  getAdminSponsorClicks
} from "./firestore-service.js";
import {
  slugifyId,
  getIstDateKey,
  diffDateKeysDays,
  getScheduleStatus,
  normalizeSponsorAds,
  normalizeSponsoredWorkers,
  normalizeSeasonalPreset,
  normalizeFeaturedWorkerIds,
  SEASONAL_PRESETS,
  MAX_SPONSOR_ADS,
  MAX_SPONSORED_WORKERS,
  MAX_FEATURED_WORKERS,
  DEFAULT_JK_DISTRICTS,
  DEFAULT_SERVICES
} from "./platform-config.js";
import { buildWorkerProfileUrl, formatStartingRate, copyTextSafely } from "./worker-share.js";
import { isWorkerOfficiallyVerified } from "./membership-schema.js";
import {
  POSTER_FORMATS,
  POSTER_THEMES,
  renderPosterCanvas,
  downloadPosterPng,
  buildPosterCaption
} from "./poster-maker.js";

function makePill(text, tone = "info") {
  const s = document.createElement("span");
  s.className = `admin-status-pill ${tone}`;
  s.textContent = text;
  return s;
}

function getToneForSchedule(sched) {
  if (sched.status === "live") return "active";
  if (sched.status === "scheduled") return "info";
  if (sched.status === "expired") return "suspended";
  return "pending";
}

function addDaysToDateKey(dateKey, days) {
  const base = /^\d{4}-\d{2}-\d{2}$/.test(String(dateKey || "")) ? Date.parse(`${dateKey}T00:00:00Z`) : Date.now();
  const safeBase = Number.isNaN(base) ? Date.now() : Math.max(base, Date.parse(`${getIstDateKey()}T00:00:00Z`));
  return new Date(safeBase + days * 86400000).toISOString().slice(0, 10);
}

function buildViewHeader(titleText, subtitleText, actionNode = null) {
  const header = document.createElement("div");
  header.className = "admin-view-header";
  const box = document.createElement("div");
  box.className = "admin-view-title";
  const h2 = document.createElement("h2");
  h2.textContent = titleText;
  const p = document.createElement("p");
  p.textContent = subtitleText;
  box.append(h2, p);
  header.appendChild(box);
  if (actionNode) header.appendChild(actionNode);
  return header;
}

function buildMoreMenu(items) {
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

function getSiteRootUrl() {
  try {
    const u = new URL(window.location.href);
    u.search = "";
    u.hash = "";
    return new URL("./index.html", u.toString()).toString();
  } catch (_) {
    return "https://waniuxair72-ship-it.github.io/JKFixHub/";
  }
}

function buildPillCheckGroup(options, selectedList, allLabel) {
  const wrap = document.createElement("div");
  wrap.className = "admin-pill-check-grid";
  const selSet = new Set((selectedList || []).map((x) => String(x).toLowerCase()));
  const allSelected = selSet.has("all") || selSet.size === 0;

  const allLbl = document.createElement("label");
  allLbl.className = "admin-pill-check";
  const allChk = document.createElement("input");
  allChk.type = "checkbox";
  allChk.value = "all";
  allChk.checked = allSelected;
  allLbl.append(allChk, document.createTextNode(allLabel));
  wrap.appendChild(allLbl);

  const itemChecks = [];
  for (const opt of options) {
    const lbl = document.createElement("label");
    lbl.className = "admin-pill-check";
    const chk = document.createElement("input");
    chk.type = "checkbox";
    chk.value = opt;
    chk.checked = !allSelected && selSet.has(opt.toLowerCase());
    chk.addEventListener("change", () => {
      if (chk.checked) allChk.checked = false;
      else if (itemChecks.every((c) => !c.checked)) allChk.checked = true;
    });
    itemChecks.push(chk);
    lbl.append(chk, document.createTextNode(opt));
    wrap.appendChild(lbl);
  }

  allChk.addEventListener("change", () => {
    if (allChk.checked) {
      itemChecks.forEach((c) => { c.checked = false; });
    }
  });

  return {
    wrap,
    getValues: () => {
      if (allChk.checked) return ["all"];
      const picked = itemChecks.filter((c) => c.checked).map((c) => c.value);
      return picked.length > 0 ? picked : ["all"];
    }
  };
}

// ----------------------------------------------------------------------------
// 1. LOCAL SHOP ADS VIEW (sponsorAds)
// ----------------------------------------------------------------------------
export async function renderSponsorCardsView(container, ctx) {
  const { currentAdmin, showToast, showConfirmModal, showAdminEditModal, openPosterMaker } = ctx;
  const [config, clickDocs] = await Promise.all([
    getAdminPlatformConfig(),
    getAdminSponsorClicks().catch(() => [])
  ]);
  const clicksMap = new Map();
  for (const c of clickDocs || []) {
    clicksMap.set(String(c.id), Number(c.clicks) || 0);
  }
  const ads = normalizeSponsorAds(config.sponsorAds);
  const todayKey = getIstDateKey();

  const availableTrades = (config.services || DEFAULT_SERVICES).filter((s) => s.enabled !== false).map((s) => s.name);
  const availableDistricts = (config.districts || DEFAULT_JK_DISTRICTS.map((name) => ({ name, enabled: true })))
    .filter((d) => d.enabled !== false)
    .map((d) => d.name);

  let statusFilter = "all";
  let sortMode = "expiring";

  container.replaceChildren();

  const headerActions = document.createElement("div");
  headerActions.className = "admin-table-actions";
  const addBtn = document.createElement("button");
  addBtn.type = "button";
  addBtn.id = "adminAddSponsorBtn";
  addBtn.className = "admin-btn-primary";
  addBtn.textContent = "+ Add Shop Ad";
  headerActions.appendChild(addBtn);

  container.appendChild(
    buildViewHeader(
      "Local Shop Ads",
      `Show local partner shops next to matching searches (${ads.length} of ${MAX_SPONSOR_ADS} used). Ads hide automatically after their end date.`,
      headerActions
    )
  );

  // Filter Pills + Sort + Click Counter Toggle
  const filterRow = document.createElement("div");
  filterRow.className = "admin-toolbar";
  const pillsWrap = document.createElement("div");
  pillsWrap.className = "admin-filter-pills";
  const pillDefs = [
    { id: "all", label: "All" },
    { id: "live", label: "Live" },
    { id: "scheduled", label: "Scheduled" },
    { id: "ending_soon", label: "Ending Soon" },
    { id: "expired", label: "Expired" },
    { id: "paused", label: "Paused" }
  ];

  const sortSel = document.createElement("select");
  sortSel.className = "admin-select-input";
  sortSel.setAttribute("aria-label", "Sort shop ads");
  [
    { val: "expiring", label: "Sort: Ending Soonest" },
    { val: "clicks", label: "Sort: Most Clicks" },
    { val: "newest", label: "Sort: Newest Added" }
  ].forEach((o) => {
    const opt = document.createElement("option");
    opt.value = o.val;
    opt.textContent = o.label;
    sortSel.appendChild(opt);
  });
  filterRow.append(pillsWrap, sortSel);
  container.appendChild(filterRow);

  // Compact click counter toggle inside collapsible or slim card
  const trackCard = document.createElement("section");
  trackCard.className = "admin-control-card admin-compact-bar";
  const trackLbl = document.createElement("label");
  trackLbl.className = "admin-switch-row";
  trackLbl.htmlFor = "adminSponsorTrackingToggle";
  const trackText = document.createElement("div");
  trackText.append(
    Object.assign(document.createElement("strong"), { textContent: "Count Shop Ad Clicks" }),
    Object.assign(document.createElement("small"), { textContent: "Counts max 1 click per phone per shop per day so your free plan stays light." })
  );
  const trackChk = document.createElement("input");
  trackChk.type = "checkbox";
  trackChk.id = "adminSponsorTrackingToggle";
  trackChk.className = "admin-switch-input";
  trackChk.checked = config.sponsorTrackingEnabled !== false;
  trackChk.addEventListener("change", async () => {
    const res = await updateAdminPlatformConfig(
      { sponsorTrackingEnabled: trackChk.checked },
      currentAdmin.uid,
      { actionType: "SPONSOR_TRACKING_TOGGLED", summary: `sponsorTrackingEnabled=${trackChk.checked}` }
    );
    showToast(res.success ? `Click counting turned ${trackChk.checked ? "ON" : "OFF"}.` : (res.error || "Update failed."));
  });
  trackLbl.append(trackText, trackChk);
  trackCard.appendChild(trackLbl);
  container.appendChild(trackCard);

  const listWrap = document.createElement("div");
  listWrap.className = "admin-table-container";
  container.appendChild(listWrap);

  const buildShopReportText = (ad) => {
    const sched = getScheduleStatus(ad, todayKey);
    const clicks = clicksMap.get(ad.id) || 0;
    return [
      `Hello ${ad.title} team,`,
      `JKFixHub Shop Ad update:`,
      `Status: ${sched.label}`,
      `Ends on: ${ad.expiresAt}`,
      `Total recorded clicks: ${clicks}`,
      sched.status === "expired" || (sched.daysLeft !== null && sched.daysLeft <= 5)
        ? `Please reply if you would like to extend this ad.`
        : `Thank you for partnering with JKFixHub!`
    ].join("\n");
  };

  const quickExtendAd = async (ad, days) => {
    const nextDate = addDaysToDateKey(ad.expiresAt, days);
    const nextAds = ads.map((a) => (a.id === ad.id ? { ...a, expiresAt: nextDate, active: true } : a));
    const res = await updateAdminPlatformConfig(
      { sponsorAds: normalizeSponsorAds(nextAds) },
      currentAdmin.uid,
      { actionType: "SPONSOR_EXTENDED", summary: `${ad.id} +${days}d until ${nextDate}` }
    );
    if (res.success) {
      showToast(`Extended "${ad.title}" to ${nextDate}.`);
      await renderSponsorCardsView(container, ctx);
    } else {
      showToast(res.error || "Could not extend ad.");
    }
  };

  const duplicateAd = async (ad) => {
    if (ads.length >= MAX_SPONSOR_ADS) {
      showToast(`Maximum ${MAX_SPONSOR_ADS} shop ads allowed.`);
      return;
    }
    const baseId = slugifyId(`${ad.id}-copy`).slice(0, 40);
    let newId = baseId;
    let i = 2;
    while (ads.some((a) => a.id === newId)) {
      newId = `${baseId}-${i++}`.slice(0, 48);
    }
    const clone = {
      ...ad,
      id: newId,
      title: `${ad.title} (Copy)`.slice(0, 60),
      active: false,
      expiresAt: addDaysToDateKey(todayKey, 30)
    };
    const nextAds = [...ads, clone];
    const res = await updateAdminPlatformConfig(
      { sponsorAds: normalizeSponsorAds(nextAds) },
      currentAdmin.uid,
      { actionType: "SPONSOR_DUPLICATED", summary: `${ad.id} -> ${newId}` }
    );
    if (res.success) {
      showToast(`Duplicated "${ad.title}" as paused draft.`);
      await renderSponsorCardsView(container, ctx);
    } else {
      showToast(res.error || "Duplicate failed.");
    }
  };

  const openSponsorEditor = (existing = null) => {
    const isEdit = Boolean(existing);
    let titleIn; let idIn; let taglineIn; let tradePicker; let distPicker; let placeSel;
    let sowChk; let couponIn; let waIn; let callIn; let mapIn; let ctaIn;
    let startIn; let expIn; let activeChk;
    const defaultExpiry = addDaysToDateKey(todayKey, 30);

    showAdminEditModal({
      title: isEdit ? `Edit Shop Ad: ${existing.title}` : "Add Local Shop Ad",
      fieldsBuilder: () => {
        const split = document.createElement("div");
        split.className = "admin-editor-split";

        const formWrap = document.createElement("div");
        formWrap.className = "admin-edit-form-grid";
        const mk = (id, label, el, full = false) => {
          const grp = document.createElement("div");
          grp.className = full ? "admin-form-group full-span" : "admin-form-group";
          const lbl = document.createElement("label");
          lbl.htmlFor = id;
          lbl.textContent = label;
          el.id = id;
          grp.append(lbl, el);
          formWrap.appendChild(grp);
        };

        // Preview Box (right column)
        const previewShell = document.createElement("div");
        previewShell.className = "admin-live-preview-shell";
        previewShell.id = "adminSponsorPreviewBox";
        const pHead = document.createElement("div");
        pHead.className = "admin-live-preview-head";
        const pLabel = document.createElement("strong");
        pLabel.textContent = "Live Storefront Preview";
        const pToggle = document.createElement("button");
        pToggle.type = "button";
        pToggle.className = "admin-btn-subtle";
        pToggle.textContent = "Dark Preview";
        pToggle.addEventListener("click", () => {
          const isDark = previewShell.classList.toggle("is-dark");
          pToggle.textContent = isDark ? "Light Preview" : "Dark Preview";
        });
        pHead.append(pLabel, pToggle);

        const pCard = document.createElement("div");
        pCard.className = "admin-preview-card-mock";
        const pBadge = document.createElement("span");
        pBadge.className = "admin-status-pill sponsored";
        const pTitle = document.createElement("div");
        pTitle.className = "admin-detail-value";
        const pTag = document.createElement("small");
        const pMeta = document.createElement("div");
        pMeta.className = "admin-card-meta-row";
        const pCoupon = document.createElement("span");
        pCoupon.className = "admin-status-pill info";
        const pCta = document.createElement("span");
        pCta.className = "admin-status-pill active";
        pMeta.append(pCoupon, pCta);
        pCard.append(pBadge, pTitle, pTag, pMeta);
        previewShell.append(pHead, pCard);

        const syncPreview = () => {
          pBadge.textContent = sowChk.checked ? "Store of the Week" : "Local Partner";
          pTitle.textContent = titleIn.value.trim() || "Shopian Electricals";
          pTag.textContent = taglineIn.value.trim() || "Short offer tagline shows here.";
          const c = couponIn.value.trim().toUpperCase();
          pCoupon.hidden = !c;
          pCoupon.textContent = c ? `CODE: ${c}` : "";
          pCta.textContent = ctaIn.value.trim() || "View Offer";
        };

        titleIn = document.createElement("input");
        titleIn.type = "text";
        titleIn.maxLength = 60;
        titleIn.placeholder = "e.g., Shopian Electricals";
        titleIn.value = existing?.title || "";
        mk("spTitle", "Shop or Brand Name *", titleIn, true);

        taglineIn = document.createElement("input");
        taglineIn.type = "text";
        taglineIn.maxLength = 90;
        taglineIn.placeholder = "e.g., 10% off geysers & wiring for JKFixHub customers";
        taglineIn.value = existing?.tagline || "";
        mk("spTagline", "Short Offer Text", taglineIn, true);

        // Clickable Pill Pickers for Trades & Areas
        const trGrp = document.createElement("div");
        trGrp.className = "admin-form-group full-span";
        const trLbl = document.createElement("label");
        trLbl.textContent = "Show for These Services";
        tradePicker = buildPillCheckGroup(availableTrades, existing?.trades || ["all"], "All Services");
        trGrp.append(trLbl, tradePicker.wrap);
        formWrap.appendChild(trGrp);

        const diGrp = document.createElement("div");
        diGrp.className = "admin-form-group full-span";
        const diLbl = document.createElement("label");
        diLbl.textContent = "Show in These Areas";
        distPicker = buildPillCheckGroup(availableDistricts, existing?.districts || ["Shopian"], "All Areas");
        diGrp.append(diLbl, distPicker.wrap);
        formWrap.appendChild(diGrp);

        placeSel = document.createElement("select");
        placeSel.className = "admin-select-input";
        [
          { val: "both", label: "Top Strip + Search Card" },
          { val: "strip", label: "Top Strip Only" },
          { val: "grid", label: "Search Card Only" }
        ].forEach((o) => {
          const opt = document.createElement("option");
          opt.value = o.val;
          opt.textContent = o.label;
          opt.selected = (existing?.placement || "both") === o.val;
          placeSel.appendChild(opt);
        });
        mk("spPlacement", "Where it shows", placeSel);

        expIn = document.createElement("input");
        expIn.type = "date";
        expIn.value = existing?.expiresAt || defaultExpiry;
        expIn.required = true;
        mk("spExpire", "End Date *", expIn);

        couponIn = document.createElement("input");
        couponIn.type = "text";
        couponIn.maxLength = 20;
        couponIn.placeholder = "e.g., JKFIX10";
        couponIn.value = existing?.couponCode || "";
        mk("spCoupon", "Offer Code (Optional)", couponIn);

        ctaIn = document.createElement("input");
        ctaIn.type = "text";
        ctaIn.maxLength = 28;
        ctaIn.value = existing?.ctaLabel || "View Offer";
        mk("spCta", "Button Text", ctaIn);

        waIn = document.createElement("input");
        waIn.type = "tel";
        waIn.placeholder = "e.g., 919876543210";
        waIn.value = existing?.whatsapp || "";
        mk("spWa", "WhatsApp Number (digits)", waIn);

        callIn = document.createElement("input");
        callIn.type = "tel";
        callIn.placeholder = "e.g., +919876543210";
        callIn.value = existing?.callNumber || "";
        mk("spCall", "Phone Call Number", callIn);

        mapIn = document.createElement("input");
        mapIn.type = "url";
        mapIn.placeholder = "https://maps.google.com/...";
        mapIn.value = existing?.mapUrl || "";
        mk("spMap", "Shop Map or Website Link (https://)", mapIn, true);

        sowChk = document.createElement("input");
        sowChk.type = "checkbox";
        sowChk.checked = Boolean(existing?.isStoreOfWeek);
        const sowLbl = document.createElement("label");
        sowLbl.className = "admin-checkbox-row";
        sowLbl.append(sowChk, document.createTextNode("Highlight as Store of the Week"));
        formWrap.appendChild(sowLbl);

        activeChk = document.createElement("input");
        activeChk.type = "checkbox";
        activeChk.checked = existing ? existing.active !== false : true;
        const actLbl = document.createElement("label");
        actLbl.className = "admin-checkbox-row";
        actLbl.append(activeChk, document.createTextNode("Show live during active dates"));
        formWrap.appendChild(actLbl);

        // Collapsible More Options (Ad ID & Start Date)
        const more = document.createElement("details");
        more.className = "admin-more-options admin-full-span";
        const ms = document.createElement("summary");
        ms.textContent = "More Options (Start Date & Shop ID)";
        more.appendChild(ms);
        const moreGrid = document.createElement("div");
        moreGrid.className = "admin-edit-form-grid";
        const gStart = document.createElement("div");
        gStart.className = "admin-form-group";
        const lStart = document.createElement("label");
        lStart.htmlFor = "spStart";
        lStart.textContent = "Start Date (Optional)";
        startIn = document.createElement("input");
        startIn.id = "spStart";
        startIn.type = "date";
        startIn.value = existing?.startsAt || "";
        gStart.append(lStart, startIn);

        const gId = document.createElement("div");
        gId.className = "admin-form-group";
        const lId = document.createElement("label");
        lId.htmlFor = "spId";
        lId.textContent = "Short Ad ID (optional)";
        idIn = document.createElement("input");
        idIn.id = "spId";
        idIn.type = "text";
        idIn.maxLength = 48;
        idIn.placeholder = "auto-created if empty";
        idIn.value = existing?.id || "";
        idIn.disabled = isEdit;
        gId.append(lId, idIn);
        moreGrid.append(gStart, gId);
        more.appendChild(moreGrid);
        formWrap.appendChild(more);

        [titleIn, taglineIn, couponIn, ctaIn, sowChk].forEach((el) => {
          el.addEventListener("input", syncPreview);
          el.addEventListener("change", syncPreview);
        });
        syncPreview();

        split.append(formWrap, previewShell);
        return split;
      },
      onSave: async () => {
        const cleanTitle = titleIn.value.trim();
        if (!cleanTitle) return { error: "Enter the shop or brand name." };
        const rawId = (isEdit ? existing.id : (idIn.value.trim() || slugifyId(cleanTitle))).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48);
        if (!/^[a-zA-Z0-9_-]{2,48}$/.test(rawId)) return { error: "Short ID must use 2–48 letters, numbers, - or _." };
        if (!isEdit && ads.some((a) => a.id === rawId)) return { error: `An ad with ID '${rawId}' already exists.` };
        if (!/^\d{4}-\d{2}-\d{2}$/.test(expIn.value)) return { error: "Pick a valid End Date." };
        const rawMap = mapIn.value.trim();
        if (rawMap) {
          let parsedMap = null;
          try { parsedMap = new URL(rawMap); } catch (_) { parsedMap = null; }
          if (!parsedMap || parsedMap.protocol !== "https:") {
            return { error: "Shop link must be a valid https:// URL (no javascript: or data: links)." };
          }
        }

        const entry = {
          id: rawId,
          title: cleanTitle,
          tagline: taglineIn.value.trim().slice(0, 90),
          trades: tradePicker.getValues(),
          districts: distPicker.getValues(),
          placement: placeSel.value,
          isStoreOfWeek: sowChk.checked,
          couponCode: couponIn.value.trim().toUpperCase().slice(0, 20),
          whatsapp: waIn.value.replace(/\D/g, ""),
          callNumber: callIn.value.replace(/\D/g, ""),
          mapUrl: rawMap,
          ctaLabel: ctaIn.value.trim().slice(0, 28) || "View Offer",
          startsAt: startIn.value || "",
          expiresAt: expIn.value,
          active: activeChk.checked
        };

        const nextList = isEdit
          ? ads.map((a) => (a.id === existing.id ? entry : a))
          : [...ads, entry];
        if (nextList.length > MAX_SPONSOR_ADS) return { error: `Maximum ${MAX_SPONSOR_ADS} shop ads allowed.` };

        const res = await updateAdminPlatformConfig(
          { sponsorAds: normalizeSponsorAds(nextList) },
          currentAdmin.uid,
          { actionType: isEdit ? "SPONSOR_UPDATED" : "SPONSOR_CREATED", summary: `${entry.title} (${entry.id})` }
        );
        if (!res.success) return { error: res.error || "Failed to save shop ad." };
        showToast(isEdit ? "Shop ad updated." : "Shop ad added.");
        await renderSponsorCardsView(container, ctx);
        return { success: true };
      }
    });
  };

  addBtn.addEventListener("click", () => {
    if (ads.length >= MAX_SPONSOR_ADS) {
      showToast(`Maximum ${MAX_SPONSOR_ADS} shop ads allowed.`);
      return;
    }
    openSponsorEditor(null);
  });

  const renderList = () => {
    pillsWrap.querySelectorAll(".admin-pill-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.filter === statusFilter);
    });
    listWrap.replaceChildren();

    let filtered = ads.filter((ad) => {
      const sched = getScheduleStatus(ad, todayKey);
      if (statusFilter === "live") return sched.status === "live";
      if (statusFilter === "scheduled") return sched.status === "scheduled";
      if (statusFilter === "ending_soon") return sched.status === "live" && sched.daysLeft !== null && sched.daysLeft <= 5;
      if (statusFilter === "expired") return sched.status === "expired";
      if (statusFilter === "paused") return sched.status === "paused";
      return true;
    });

    if (sortMode === "expiring") {
      filtered = [...filtered].sort((a, b) => String(a.expiresAt || "9999").localeCompare(String(b.expiresAt || "9999")));
    } else if (sortMode === "clicks") {
      filtered = [...filtered].sort((a, b) => (clicksMap.get(b.id) || 0) - (clicksMap.get(a.id) || 0));
    } else {
      filtered = [...filtered].reverse();
    }

    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "admin-empty-state";
      const h3 = document.createElement("h3");
      h3.textContent = ads.length === 0 ? "No local shop ads yet" : "No shop ads match this filter";
      const ep = document.createElement("p");
      ep.textContent = "Add a local Shopian hardware, electrical, or plumbing partner to appear cleanly alongside matching searches.";
      empty.append(h3, ep);
      listWrap.appendChild(empty);
      return;
    }

    const table = document.createElement("table");
    table.className = "admin-table";
    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    ["Shop Ad", "Services & Areas", "Where it shows", "Status", "Clicks", "Actions"].forEach((txt) => {
      const th = document.createElement("th");
      th.textContent = txt;
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    for (const ad of filtered) {
      const tr = document.createElement("tr");
      const sched = getScheduleStatus(ad, todayKey);

      const tdName = document.createElement("td");
      const nameWrap = document.createElement("div");
      nameWrap.className = "admin-identity-cell";
      const strong = document.createElement("strong");
      strong.textContent = ad.title;
      nameWrap.appendChild(strong);
      if (ad.isStoreOfWeek) nameWrap.appendChild(makePill("Store of Week", "sponsored"));
      if (ad.couponCode) nameWrap.appendChild(makePill(ad.couponCode, "info"));
      tdName.appendChild(nameWrap);
      if (ad.tagline) {
        const sub = document.createElement("div");
        sub.className = "admin-cell-sub";
        sub.textContent = ad.tagline;
        tdName.appendChild(sub);
      }

      const tdTarg = document.createElement("td");
      tdTarg.textContent = `${ad.trades.join(", ")} · ${ad.districts.join(", ")}`;

      const tdPlace = document.createElement("td");
      tdPlace.textContent = ad.placement === "both" ? "Strip + Card" : ad.placement === "strip" ? "Strip" : "Card";

      const tdStat = document.createElement("td");
      tdStat.appendChild(makePill(sched.label, getToneForSchedule(sched)));
      if (sched.status === "live" && sched.daysLeft !== null && sched.daysLeft <= 5) {
        const expWarn = document.createElement("div");
        expWarn.className = "admin-cell-sub is-warn";
        expWarn.textContent = sched.daysLeft === 0 ? "Ends today" : `Ends in ${sched.daysLeft}d`;
        tdStat.appendChild(expWarn);
      } else if (ad.expiresAt) {
        const expSub = document.createElement("div");
        expSub.className = "admin-cell-sub";
        expSub.textContent = `Until ${ad.expiresAt}`;
        tdStat.appendChild(expSub);
      }

      const tdClicks = document.createElement("td");
      tdClicks.className = "admin-num-cell";
      tdClicks.textContent = String(clicksMap.get(ad.id) || 0);

      const tdAct = document.createElement("td");
      const box = document.createElement("div");
      box.className = "admin-table-actions";

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "admin-table-btn";
      editBtn.textContent = "Edit";
      editBtn.onclick = () => openSponsorEditor(ad);

      const moreMenu = buildMoreMenu([
        {
          label: ad.active ? "Pause Ad" : "Resume Ad",
          onClick: async () => {
            const nextAds = ads.map((a) => (a.id === ad.id ? { ...a, active: !a.active } : a));
            const res = await updateAdminPlatformConfig(
              { sponsorAds: nextAds },
              currentAdmin.uid,
              { actionType: "SPONSOR_TOGGLED", summary: `${ad.id} active=${!ad.active}` }
            );
            if (res.success) {
              showToast(`${ad.title} ${ad.active ? "paused" : "resumed"}.`);
              await renderSponsorCardsView(container, ctx);
            } else showToast(res.error || "Update failed.");
          }
        },
        { label: "Extend +7 Days", onClick: () => quickExtendAd(ad, 7) },
        { label: "Extend +30 Days", onClick: () => quickExtendAd(ad, 30) },
        { label: "Extend +90 Days", onClick: () => quickExtendAd(ad, 90) },
        { label: "Duplicate Ad", onClick: () => duplicateAd(ad) },
        {
          label: "Copy Report for Shop Owner",
          onClick: async () => {
            const ok = await copyTextSafely(buildShopReportText(ad));
            showToast(ok ? "WhatsApp report copied!" : "Could not copy report.");
          }
        },
        {
          label: "Make Poster",
          onClick: () => {
            if (typeof openPosterMaker === "function") {
              openPosterMaker({
                targetType: "sponsor",
                sponsorId: ad.id,
                title: ad.title,
                subtitle: ad.tagline || "Official JKFixHub Partner",
                badge: ad.isStoreOfWeek ? "Store of the Week" : "Local Partner",
                couponCode: ad.couponCode || "",
                phone: ad.callNumber || ad.whatsapp || "",
                url: ad.mapUrl || (ad.whatsapp ? `https://wa.me/${ad.whatsapp}` : getSiteRootUrl())
              });
            }
          }
        },
        {
          label: "Delete Ad",
          danger: true,
          onClick: () => {
            showConfirmModal({
              title: "Remove Shop Ad",
              body: `Remove "${ad.title}" from JKFixHub? It will disappear from search results right away.`,
              confirmText: "Remove Ad",
              onConfirm: async () => {
                const nextAds = ads.filter((a) => a.id !== ad.id);
                const res = await updateAdminPlatformConfig(
                  { sponsorAds: nextAds },
                  currentAdmin.uid,
                  { actionType: "SPONSOR_DELETED", summary: ad.id }
                );
                if (res.success) {
                  showToast("Shop ad removed.");
                  await renderSponsorCardsView(container, ctx);
                } else showToast(res.error || "Delete failed.");
              }
            });
          }
        }
      ]);

      box.append(editBtn, moreMenu);
      tdAct.appendChild(box);
      tr.append(tdName, tdTarg, tdPlace, tdStat, tdClicks, tdAct);
      tbody.appendChild(tr);
    }

    table.appendChild(tbody);
    if (typeof ctx.applyResponsiveTableLabels === "function") ctx.applyResponsiveTableLabels(table);
    listWrap.appendChild(table);
  };

  for (const pd of pillDefs) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "admin-pill-btn";
    b.dataset.filter = pd.id;
    b.textContent = pd.label;
    b.addEventListener("click", () => {
      statusFilter = pd.id;
      renderList();
    });
    pillsWrap.appendChild(b);
  }
  sortSel.addEventListener("change", () => {
    sortMode = sortSel.value;
    renderList();
  });

  renderList();
}

// ----------------------------------------------------------------------------
// 2. PAID TOP PLACEMENT VIEW (sponsoredWorkers)
// ----------------------------------------------------------------------------
export async function renderSponsoredSlotsView(container, ctx) {
  const { currentAdmin, showToast, showConfirmModal, showAdminEditModal } = ctx;
  const [config, workers] = await Promise.all([
    getAdminPlatformConfig(),
    getAdminWorkers()
  ]);
  const workerMap = new Map(workers.map((w) => [String(w.id), w]));
  const slots = normalizeSponsoredWorkers(config.sponsoredWorkers);
  let featuredIds = normalizeFeaturedWorkerIds(config.featuredWorkerIds);
  const todayKey = getIstDateKey();

  container.replaceChildren();
  const addBtn = document.createElement("button");
  addBtn.type = "button";
  addBtn.id = "adminAddSponsoredSlotBtn";
  addBtn.className = "admin-btn-primary";
  addBtn.textContent = "+ Add Paid Top Slot";

  container.appendChild(
    buildViewHeader(
      "Paid Top Placement",
      "Put verified workers in the top Sponsored spots for their trade and district. Max 2 matching workers show on search.",
      addBtn
    )
  );

  // Capacity Bar
  const pct = Math.min(100, Math.round((slots.length / MAX_SPONSORED_WORKERS) * 100 / 20) * 20);
  const capWrap = document.createElement("div");
  capWrap.className = "admin-capacity-wrap";
  const capHead = document.createElement("div");
  capHead.className = "admin-capacity-head";
  capHead.append(
    Object.assign(document.createElement("span"), { textContent: "Slot Capacity" }),
    Object.assign(document.createElement("span"), { textContent: `${slots.length} / ${MAX_SPONSORED_WORKERS} spots used` })
  );
  const track = document.createElement("div");
  track.className = "admin-capacity-track";
  const fill = document.createElement("div");
  fill.className = `admin-capacity-fill pct-${pct}`;
  track.appendChild(fill);
  capWrap.append(capHead, track);
  container.appendChild(capWrap);

  const info = document.createElement("div");
  info.className = "admin-spark-note-banner";
  info.textContent = "Paid Top Placement is separate from Top Trusted Workers. Expired slots hide automatically.";
  container.appendChild(info);

  const quickExtendSlot = async (slot, days) => {
    const nextDate = addDaysToDateKey(slot.expiresAt, days);
    const nextSlots = slots.map((s) => (s.workerUid === slot.workerUid ? { ...s, expiresAt: nextDate } : s));
    const res = await updateAdminPlatformConfig(
      { sponsoredWorkers: normalizeSponsoredWorkers(nextSlots) },
      currentAdmin.uid,
      { actionType: "SPONSORED_SLOT_EXTENDED", summary: `${slot.workerUid} +${days}d until ${nextDate}` }
    );
    if (res.success) {
      showToast(`Extended slot until ${nextDate}.`);
      await renderSponsoredSlotsView(container, ctx);
    } else showToast(res.error || "Extend failed.");
  };

  const toggleTrusted = async (uid) => {
    const isPinned = featuredIds.includes(uid);
    const nextIds = isPinned ? featuredIds.filter((id) => id !== uid) : [...featuredIds, uid];
    if (nextIds.length > MAX_FEATURED_WORKERS) {
      showToast(`Maximum ${MAX_FEATURED_WORKERS} Top Trusted workers allowed.`);
      return;
    }
    const res = await updateAdminPlatformConfig(
      { featuredWorkerIds: nextIds },
      currentAdmin.uid,
      { actionType: isPinned ? "WORKER_UNPINNED" : "WORKER_PINNED", summary: uid }
    );
    if (res.success) {
      featuredIds = nextIds;
      showToast(isPinned ? "Removed from Top Trusted." : "Added to Top Trusted Workers.");
      await renderSponsoredSlotsView(container, ctx);
    } else showToast(res.error || "Update failed.");
  };

  const openSlotModal = (existing = null) => {
    const isEdit = Boolean(existing);
    let workerSel; let startIn; let expIn; let labelIn; let warnBanner;
    const candidates = workers.filter((w) => w.status !== "deleted");
    if (!isEdit && candidates.length === 0) {
      showToast("No workers available.");
      return;
    }
    const defaultExp = addDaysToDateKey(todayKey, 30);

    showAdminEditModal({
      title: isEdit ? "Edit Paid Top Placement" : "Assign Paid Top Placement",
      fieldsBuilder: () => {
        const grid = document.createElement("div");
        grid.className = "admin-edit-form-grid";
        const mk = (id, label, el, full = false) => {
          const grp = document.createElement("div");
          grp.className = full ? "admin-form-group full-span" : "admin-form-group";
          const lbl = document.createElement("label");
          lbl.htmlFor = id;
          lbl.textContent = label;
          el.id = id;
          grp.append(lbl, el);
          grid.appendChild(grp);
        };

        warnBanner = document.createElement("div");
        warnBanner.className = "admin-alert-banner admin-full-span";
        warnBanner.hidden = true;
        grid.appendChild(warnBanner);

        workerSel = document.createElement("select");
        workerSel.className = "admin-select-input";
        workerSel.disabled = isEdit;
        const pool = isEdit ? [workerMap.get(existing.workerUid) || { id: existing.workerUid, name: existing.workerUid }] : candidates;
        pool.forEach((w) => {
          const opt = document.createElement("option");
          opt.value = String(w.id);
          const tag = (!isWorkerOfficiallyVerified(w) || w.status !== "active") ? " [Needs review / paused]" : "";
          opt.textContent = `${w.name || w.id} · ${w.service || "—"} (${w.district || "—"})${tag}`;
          opt.selected = existing?.workerUid === String(w.id);
          workerSel.appendChild(opt);
        });
        mk("slotWorker", "Worker", workerSel, true);

        const syncWorkerWarn = () => {
          const w = workerMap.get(workerSel.value);
          if (!w) { warnBanner.hidden = true; return; }
          if (!isEdit && slots.some((s) => s.workerUid === String(w.id))) {
            warnBanner.textContent = "This worker already has a Paid Top Placement slot.";
            warnBanner.hidden = false;
          } else if (w.status !== "active" || !isWorkerOfficiallyVerified(w)) {
            warnBanner.textContent = "Warning: This worker is suspended or not yet approved. They will not show on search until active & verified.";
            warnBanner.hidden = false;
          } else {
            warnBanner.hidden = true;
          }
        };
        workerSel.addEventListener("change", syncWorkerWarn);
        syncWorkerWarn();

        labelIn = document.createElement("input");
        labelIn.type = "text";
        labelIn.maxLength = 24;
        labelIn.value = existing?.label || "Sponsored";
        mk("slotLabel", "Badge Word", labelIn);

        startIn = document.createElement("input");
        startIn.type = "date";
        startIn.value = existing?.startsAt || "";
        mk("slotStart", "Start Date (Optional)", startIn);

        expIn = document.createElement("input");
        expIn.type = "date";
        expIn.value = existing?.expiresAt || defaultExp;
        mk("slotExpire", "End Date *", expIn);

        return grid;
      },
      onSave: async () => {
        const uid = isEdit ? existing.workerUid : workerSel.value;
        if (!uid) return { error: "Select a worker." };
        if (!/^\d{4}-\d{2}-\d{2}$/.test(expIn.value)) return { error: "Pick a valid End Date." };
        if (!isEdit && slots.some((s) => s.workerUid === uid)) return { error: "This worker already has a top placement slot." };
        const entry = {
          workerUid: uid,
          startsAt: startIn.value || "",
          expiresAt: expIn.value,
          label: labelIn.value.trim().slice(0, 24) || "Sponsored"
        };
        const nextSlots = isEdit ? slots.map((s) => (s.workerUid === uid ? entry : s)) : [...slots, entry];
        if (nextSlots.length > MAX_SPONSORED_WORKERS) return { error: `Max ${MAX_SPONSORED_WORKERS} slots allowed.` };

        const res = await updateAdminPlatformConfig(
          { sponsoredWorkers: normalizeSponsoredWorkers(nextSlots) },
          currentAdmin.uid,
          { actionType: "SPONSORED_SLOT_UPDATED", summary: `${uid} until ${entry.expiresAt}` }
        );
        if (!res.success) return { error: res.error || "Could not save slot." };
        showToast("Paid top placement saved.");
        await renderSponsoredSlotsView(container, ctx);
        return { success: true };
      }
    });
  };

  addBtn.addEventListener("click", () => {
    if (slots.length >= MAX_SPONSORED_WORKERS) {
      showToast(`Maximum ${MAX_SPONSORED_WORKERS} slots used.`);
      return;
    }
    openSlotModal(null);
  });

  if (slots.length === 0) {
    const empty = document.createElement("div");
    empty.className = "admin-empty-state";
    const h3 = document.createElement("h3");
    h3.textContent = "No paid top spots assigned";
    const p = document.createElement("p");
    p.textContent = "Assign an approved local worker to appear at the top of matching search results.";
    empty.append(h3, p);
    container.appendChild(empty);
    return;
  }

  const wrap = document.createElement("div");
  wrap.className = "admin-table-container";
  const table = document.createElement("table");
  table.className = "admin-table";
  const thead = document.createElement("thead");
  const hr = document.createElement("tr");
  ["Worker", "Badge", "Dates", "Status", "Actions"].forEach((t) => {
    const th = document.createElement("th");
    th.textContent = t;
    hr.appendChild(th);
  });
  thead.appendChild(hr);
  table.appendChild(thead);

  const tbody = document.createElement("tbody");
  for (const slot of slots) {
    const tr = document.createElement("tr");
    const w = workerMap.get(slot.workerUid);
    const sched = getScheduleStatus({ ...slot, active: true }, todayKey);
    const isTrusted = featuredIds.includes(String(slot.workerUid));

    const tdW = document.createElement("td");
    const nameWrap = document.createElement("div");
    nameWrap.className = "admin-identity-cell";
    nameWrap.appendChild(Object.assign(document.createElement("strong"), { textContent: w?.name || slot.workerUid }));
    if (w && (w.status !== "active" || !isWorkerOfficiallyVerified(w))) {
      nameWrap.appendChild(makePill("Paused / Unverified", "suspended"));
    }
    if (isTrusted) nameWrap.appendChild(makePill("Top Trusted", "active"));
    tdW.appendChild(nameWrap);
    if (w) {
      const sub = document.createElement("div");
      sub.className = "admin-cell-sub";
      sub.textContent = `${w.service || "—"} · ${w.district || "—"}`;
      tdW.appendChild(sub);
    }

    const tdBadge = document.createElement("td");
    tdBadge.appendChild(makePill(slot.label || "Sponsored", "sponsored"));

    const tdSched = document.createElement("td");
    tdSched.textContent = `${slot.startsAt || "Now"} → ${slot.expiresAt}`;

    const tdStat = document.createElement("td");
    tdStat.appendChild(makePill(sched.label, getToneForSchedule(sched)));
    if (sched.status === "live" && sched.daysLeft !== null && sched.daysLeft <= 5) {
      const ew = document.createElement("div");
      ew.className = "admin-cell-sub is-warn";
      ew.textContent = `Ends in ${sched.daysLeft}d`;
      tdStat.appendChild(ew);
    }

    const tdAct = document.createElement("td");
    const box = document.createElement("div");
    box.className = "admin-table-actions";
    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "admin-table-btn";
    editBtn.textContent = "Edit";
    editBtn.onclick = () => openSlotModal(slot);

    const moreMenu = buildMoreMenu([
      { label: "Extend +7 Days", onClick: () => quickExtendSlot(slot, 7) },
      { label: "Extend +30 Days", onClick: () => quickExtendSlot(slot, 30) },
      { label: isTrusted ? "Remove from Top Trusted" : "Also Make Trusted?", onClick: () => toggleTrusted(String(slot.workerUid)) },
      {
        label: "Copy Renewal Message",
        onClick: async () => {
          const msg = `Hello ${w?.name || "there"},\nYour JKFixHub Paid Top Placement (${w?.service || "service"}, ${w?.district || "Shopian"}) is active until ${slot.expiresAt}.\nPlease reply if you would like to extend it. Thank you!`;
          const ok = await copyTextSafely(msg);
          showToast(ok ? "Renewal message copied!" : "Copy failed.");
        }
      },
      {
        label: "Remove Slot",
        danger: true,
        onClick: () => {
          showConfirmModal({
            title: "Remove Paid Top Placement",
            body: `Remove top placement for ${w?.name || slot.workerUid}? Their regular profile stays live.`,
            confirmText: "Remove Slot",
            onConfirm: async () => {
              const next = slots.filter((s) => s.workerUid !== slot.workerUid);
              const res = await updateAdminPlatformConfig(
                { sponsoredWorkers: next },
                currentAdmin.uid,
                { actionType: "SPONSORED_SLOT_REMOVED", summary: slot.workerUid }
              );
              if (res.success) {
                showToast("Top placement removed.");
                await renderSponsoredSlotsView(container, ctx);
              } else showToast(res.error || "Remove failed.");
            }
          });
        }
      }
    ]);
    box.append(editBtn, moreMenu);
    tdAct.appendChild(box);
    tr.append(tdW, tdBadge, tdSched, tdStat, tdAct);
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  if (typeof ctx.applyResponsiveTableLabels === "function") ctx.applyResponsiveTableLabels(table);
  wrap.appendChild(table);
  container.appendChild(wrap);
}

// ----------------------------------------------------------------------------
// 3. POSTER MAKER VIEW (4 Formats × 4 Themes incl. B&W Photocopy)
// ----------------------------------------------------------------------------
export async function renderPosterMakerView(container, ctx) {
  const { showToast, posterPrefill } = ctx;
  const [config, workers] = await Promise.all([
    getAdminPlatformConfig(),
    getAdminWorkers().catch(() => [])
  ]);
  const sponsors = normalizeSponsorAds(config.sponsorAds);
  container.replaceChildren();

  container.appendChild(
    buildViewHeader(
      "Poster Maker",
      "Create printable shop posters, WhatsApp status cards, square posts, and sticker cards with offline QR codes."
    )
  );

  const note = document.createElement("div");
  note.className = "admin-spark-note-banner";
  note.textContent = "Made 100% inside your browser — works offline with zero extra fees.";
  container.appendChild(note);

  const layout = document.createElement("div");
  layout.className = "admin-poster-layout";

  const formCard = document.createElement("section");
  formCard.className = "admin-control-card";

  const mkGrp = (id, label, el) => {
    const g = document.createElement("div");
    g.className = "admin-form-group";
    const l = document.createElement("label");
    l.htmlFor = id;
    l.textContent = label;
    el.id = id;
    g.append(l, el);
    formCard.appendChild(g);
  };

  const targetSel = document.createElement("select");
  targetSel.className = "admin-select-input";
  [
    { val: "site", label: "Main JKFixHub Website" },
    { val: "worker", label: "A Worker Profile" },
    { val: "sponsor", label: "A Local Shop Ad" },
    { val: "custom", label: "Custom Website Link" }
  ].forEach((o) => {
    const opt = document.createElement("option");
    opt.value = o.val;
    opt.textContent = o.label;
    targetSel.appendChild(opt);
  });
  mkGrp("posterTargetType", "What is this poster for?", targetSel);

  const entitySel = document.createElement("select");
  entitySel.className = "admin-select-input";
  const entityGrp = document.createElement("div");
  entityGrp.className = "admin-form-group";
  const entityLbl = document.createElement("label");
  entityLbl.htmlFor = "posterEntitySelect";
  entityLbl.textContent = "Choose Worker or Shop";
  entitySel.id = "posterEntitySelect";
  entityGrp.append(entityLbl, entitySel);
  entityGrp.hidden = true;
  formCard.appendChild(entityGrp);

  const fmtSel = document.createElement("select");
  fmtSel.className = "admin-select-input";
  Object.values(POSTER_FORMATS).forEach((f) => {
    const o = document.createElement("option");
    o.value = f.id;
    o.textContent = f.label;
    fmtSel.appendChild(o);
  });
  mkGrp("posterFormat", "Size / Format", fmtSel);

  const themeSel = document.createElement("select");
  themeSel.className = "admin-select-input";
  Object.values(POSTER_THEMES).forEach((t) => {
    const o = document.createElement("option");
    o.value = t.id;
    o.textContent = t.label;
    themeSel.appendChild(o);
  });
  mkGrp("posterTheme", "Look / Print Style", themeSel);

  const titleIn = document.createElement("input");
  titleIn.type = "text";
  titleIn.maxLength = 64;
  titleIn.value = "Trusted Local Repairs";
  mkGrp("posterTitle", "Headline", titleIn);

  const subIn = document.createElement("input");
  subIn.type = "text";
  subIn.maxLength = 120;
  subIn.value = "Find verified electricians, plumbers & technicians in Shopian.";
  mkGrp("posterSubtitle", "Short Subline", subIn);

  const offerIn = document.createElement("input");
  offerIn.type = "text";
  offerIn.maxLength = 36;
  offerIn.placeholder = "Optional e.g. Starts at ₹200 or 10% Off";
  mkGrp("posterOfferPill", "Offer or Starting Rate Pill (Optional)", offerIn);

  const phoneIn = document.createElement("input");
  phoneIn.type = "text";
  phoneIn.maxLength = 36;
  phoneIn.placeholder = "Optional e.g. WhatsApp: +91 98765 43210";
  mkGrp("posterPhone", "Phone / WhatsApp Line (Optional)", phoneIn);

  const urlIn = document.createElement("input");
  urlIn.type = "url";
  urlIn.value = getSiteRootUrl();
  mkGrp("posterUrl", "QR Code Link", urlIn);

  // Collapsible More Options for QR Size, Top Badge, Coupon Code
  const more = document.createElement("details");
  more.className = "admin-more-options";
  const moreSum = document.createElement("summary");
  moreSum.textContent = "More Options (QR Size, Badge, Offer Code)";
  more.appendChild(moreSum);

  const qrSizeSel = document.createElement("select");
  qrSizeSel.id = "posterQrSize";
  qrSizeSel.className = "admin-select-input";
  [
    { val: "compact", label: "Compact QR" },
    { val: "standard", label: "Standard QR (Recommended)" },
    { val: "large", label: "Large QR (Best for Walls)" }
  ].forEach((q) => {
    const o = document.createElement("option");
    o.value = q.val;
    o.textContent = q.label;
    o.selected = q.val === "standard";
    qrSizeSel.appendChild(o);
  });
  const gQr = document.createElement("div");
  gQr.className = "admin-form-group";
  gQr.append(Object.assign(document.createElement("label"), { htmlFor: "posterQrSize", textContent: "QR Size" }), qrSizeSel);

  const badgeIn = document.createElement("input");
  badgeIn.id = "posterBadge";
  badgeIn.type = "text";
  badgeIn.maxLength = 40;
  badgeIn.value = `${config.defaultLaunchDistrict || "Shopian"} · J&K`;
  const gBadge = document.createElement("div");
  gBadge.className = "admin-form-group";
  gBadge.append(Object.assign(document.createElement("label"), { htmlFor: "posterBadge", textContent: "Top Area Label" }), badgeIn);

  const couponIn = document.createElement("input");
  couponIn.id = "posterCoupon";
  couponIn.type = "text";
  couponIn.maxLength = 20;
  couponIn.placeholder = "Optional e.g. JKFIX10";
  const gCoup = document.createElement("div");
  gCoup.className = "admin-form-group";
  gCoup.append(Object.assign(document.createElement("label"), { htmlFor: "posterCoupon", textContent: "Offer Code" }), couponIn);

  more.append(gQr, gBadge, gCoup);
  formCard.appendChild(more);

  const warnBox = document.createElement("div");
  warnBox.className = "admin-confirm-note";
  warnBox.hidden = true;
  formCard.appendChild(warnBox);

  const errBox = document.createElement("div");
  errBox.className = "admin-alert-banner";
  errBox.hidden = true;
  formCard.appendChild(errBox);

  const actions = document.createElement("div");
  actions.className = "admin-table-actions";
  const dlBtn = document.createElement("button");
  dlBtn.type = "button";
  dlBtn.id = "posterDownloadPngBtn";
  dlBtn.className = "admin-btn-primary";
  dlBtn.textContent = "Download PNG";
  const copyCapBtn = document.createElement("button");
  copyCapBtn.type = "button";
  copyCapBtn.id = "posterCopyCaptionBtn";
  copyCapBtn.className = "admin-btn-subtle";
  copyCapBtn.textContent = "Copy Caption";
  actions.append(dlBtn, copyCapBtn);
  formCard.appendChild(actions);

  const previewCard = document.createElement("section");
  previewCard.className = "admin-control-card admin-poster-preview-card";
  const previewCanvas = document.createElement("canvas");
  previewCanvas.id = "adminPosterCanvas";
  previewCanvas.className = "admin-poster-canvas";
  previewCard.appendChild(previewCanvas);

  const applySelectedEntity = () => {
    const mode = targetSel.value;
    if (mode === "site") {
      entityGrp.hidden = true;
      urlIn.value = getSiteRootUrl();
      titleIn.value = "Trusted Local Repairs";
      subIn.value = "Find verified electricians, plumbers & technicians in Shopian.";
      badgeIn.value = `${config.defaultLaunchDistrict || "Shopian"} · J&K`;
      offerIn.value = "";
      couponIn.value = "";
    } else if (mode === "worker") {
      entityGrp.hidden = false;
      const w = workers.find((x) => String(x.id) === entitySel.value);
      if (w) {
        urlIn.value = buildWorkerProfileUrl(w.id) || getSiteRootUrl();
        titleIn.value = w.name || "Verified Technician";
        const rate = formatStartingRate(w);
        subIn.value = `${w.service || "Local Service"} · ${w.district || "J&K"}`;
        offerIn.value = rate || "";
        badgeIn.value = `${w.district || "Shopian"} · Trusted Pro`;
        couponIn.value = "";
      }
    } else if (mode === "sponsor") {
      entityGrp.hidden = false;
      const s = sponsors.find((x) => x.id === entitySel.value);
      if (s) {
        urlIn.value = s.mapUrl || (s.whatsapp ? `https://wa.me/${s.whatsapp}` : getSiteRootUrl());
        titleIn.value = s.title;
        subIn.value = s.tagline || "Local Partner on JKFixHub";
        badgeIn.value = s.isStoreOfWeek ? "Store of the Week" : "Local Partner";
        couponIn.value = s.couponCode || "";
        phoneIn.value = s.callNumber || s.whatsapp || "";
        offerIn.value = "";
      }
    } else {
      entityGrp.hidden = true;
    }
  };

  const populateEntityList = (preferredId = null) => {
    entitySel.replaceChildren();
    if (targetSel.value === "worker") {
      workers.forEach((w) => {
        const o = document.createElement("option");
        o.value = String(w.id);
        o.textContent = `${w.name || w.id} · ${w.service || "—"}`;
        if (preferredId && String(w.id) === String(preferredId)) o.selected = true;
        entitySel.appendChild(o);
      });
    } else if (targetSel.value === "sponsor") {
      sponsors.forEach((s) => {
        const o = document.createElement("option");
        o.value = s.id;
        o.textContent = `${s.title} (${s.id})`;
        if (preferredId && s.id === preferredId) o.selected = true;
        entitySel.appendChild(o);
      });
    }
    applySelectedEntity();
  };

  const redraw = () => {
    errBox.hidden = true;
    warnBox.hidden = true;
    const rawUrl = urlIn.value.trim();
    if (!/^https?:\/\//i.test(rawUrl)) {
      errBox.textContent = "QR link must start with https://.";
      errBox.hidden = false;
      return false;
    }
    try {
      const res = renderPosterCanvas(previewCanvas, {
        format: fmtSel.value,
        theme: themeSel.value,
        qrSize: qrSizeSel.value,
        title: titleIn.value,
        subtitle: subIn.value,
        offerPill: offerIn.value,
        phone: phoneIn.value,
        badge: badgeIn.value,
        couponCode: couponIn.value,
        url: rawUrl
      });
      if (res.warnings && res.warnings.length > 0) {
        warnBox.textContent = res.warnings.join(" ");
        warnBox.hidden = false;
      }
      return true;
    } catch (err) {
      errBox.textContent = err?.message || "Could not draw poster QR code.";
      errBox.hidden = false;
      return false;
    }
  };

  if (posterPrefill && typeof posterPrefill === "object") {
    targetSel.value = posterPrefill.targetType || "site";
    populateEntityList(posterPrefill.workerId || posterPrefill.sponsorId || null);
    if (posterPrefill.title) titleIn.value = posterPrefill.title;
    if (posterPrefill.subtitle) subIn.value = posterPrefill.subtitle;
    if (posterPrefill.badge) badgeIn.value = posterPrefill.badge;
    if (posterPrefill.couponCode !== undefined) couponIn.value = posterPrefill.couponCode;
    if (posterPrefill.offerPill !== undefined) offerIn.value = posterPrefill.offerPill;
    if (posterPrefill.phone !== undefined) phoneIn.value = posterPrefill.phone;
    if (posterPrefill.url) urlIn.value = posterPrefill.url;
  }

  targetSel.addEventListener("change", () => { populateEntityList(); redraw(); });
  entitySel.addEventListener("change", () => { applySelectedEntity(); redraw(); });
  [fmtSel, themeSel, qrSizeSel, titleIn, subIn, offerIn, phoneIn, badgeIn, couponIn, urlIn].forEach((el) => {
    el.addEventListener("input", redraw);
    el.addEventListener("change", redraw);
  });

  copyCapBtn.addEventListener("click", async () => {
    const cap = buildPosterCaption({
      title: titleIn.value,
      subtitle: subIn.value,
      offerPill: offerIn.value,
      couponCode: couponIn.value,
      phone: phoneIn.value,
      url: urlIn.value
    });
    const ok = await copyTextSafely(cap);
    showToast(ok ? "WhatsApp caption copied!" : "Copy failed.");
  });

  dlBtn.addEventListener("click", async () => {
    if (!redraw()) return;
    try {
      const safeName = slugifyId(titleIn.value || "jkfixhub");
      const filename = `jkfixhub-${fmtSel.value}-${safeName}.png`;
      await downloadPosterPng(previewCanvas, filename);
      showToast(`Downloaded ${filename}`);
    } catch (err) {
      showToast(err?.message || "PNG download failed.");
    }
  });

  layout.append(formCard, previewCard);
  container.appendChild(layout);
  redraw();
}

// ----------------------------------------------------------------------------
// 4. SEASON BANNERS VIEW (activeSeasonalPreset)
// ----------------------------------------------------------------------------
export async function renderSeasonalPresetsView(container, ctx) {
  const { currentAdmin, showToast, showConfirmModal } = ctx;
  const config = await getAdminPlatformConfig();
  const currentPreset = normalizeSeasonalPreset(config.activeSeasonalPreset);
  const availableServices = (config.services || DEFAULT_SERVICES).filter((s) => s.enabled !== false).map((s) => s.name);
  const todayKey = getIstDateKey();

  container.replaceChildren();
  const resetNormalBtn = document.createElement("button");
  resetNormalBtn.type = "button";
  resetNormalBtn.id = "adminReturnNormalBannerBtn";
  resetNormalBtn.className = "admin-btn-subtle";
  resetNormalBtn.textContent = "Return to Normal";
  resetNormalBtn.hidden = currentPreset.id === "default";

  container.appendChild(
    buildViewHeader(
      "Season Banners",
      "Switch Shopian / J&K homepage tips and quick search chips for winter, summer, snowfall, or Eid.",
      resetNormalBtn
    )
  );

  // Urgent filter toggle
  const emergCard = document.createElement("section");
  emergCard.className = "admin-control-card admin-compact-bar";
  const emergLbl = document.createElement("label");
  emergLbl.className = "admin-switch-row";
  emergLbl.htmlFor = "adminEmergencyFilterToggle";
  const et = document.createElement("div");
  et.append(
    Object.assign(document.createElement("strong"), { textContent: "Show 'Available Today' Toggle" }),
    Object.assign(document.createElement("small"), { textContent: "Helps customers quickly find workers marked available today." })
  );
  const emergChk = document.createElement("input");
  emergChk.type = "checkbox";
  emergChk.id = "adminEmergencyFilterToggle";
  emergChk.className = "admin-switch-input";
  emergChk.checked = config.emergencyFilterEnabled !== false;
  emergChk.addEventListener("change", async () => {
    const res = await updateAdminPlatformConfig(
      { emergencyFilterEnabled: emergChk.checked },
      currentAdmin.uid,
      { actionType: "EMERGENCY_FILTER_TOGGLED", summary: `emergencyFilterEnabled=${emergChk.checked}` }
    );
    showToast(res.success ? `'Available Today' toggle ${emergChk.checked ? "ON" : "OFF"}.` : (res.error || "Update failed."));
  });
  emergLbl.append(et, emergChk);
  emergCard.appendChild(emergLbl);
  container.appendChild(emergCard);

  // Active countdown badge
  if (currentPreset.id !== "default" && currentPreset.expiresAt) {
    const days = diffDateKeysDays(todayKey, currentPreset.expiresAt);
    const cdBanner = document.createElement("div");
    cdBanner.className = "admin-spark-note-banner";
    cdBanner.textContent = days === null
      ? `Active banner: ${currentPreset.label}`
      : days < 0
        ? `"${currentPreset.label}" ended on ${currentPreset.expiresAt}.`
        : days === 0
          ? `"${currentPreset.label}" ends today.`
          : `"${currentPreset.label}" ends in ${days} day(s) (${currentPreset.expiresAt}).`;
    container.appendChild(cdBanner);
  }

  resetNormalBtn.addEventListener("click", () => {
    showConfirmModal({
      title: "Return Homepage to Normal",
      body: "Turn off the active season banner and restore standard search chips?",
      confirmText: "Return to Normal",
      onConfirm: async () => {
        const normal = normalizeSeasonalPreset({ id: "default", label: "Default / Normal", bannerText: "", bannerTone: "info", quickChips: [], expiresAt: "" });
        const res = await updateAdminPlatformConfig(
          { activeSeasonalPreset: normal },
          currentAdmin.uid,
          { actionType: "SEASONAL_PRESET_RESET", summary: "Returned to default" }
        );
        if (res.success) {
          showToast("Returned to normal mode.");
          await renderSeasonalPresetsView(container, ctx);
        } else showToast(res.error || "Failed to reset banner.");
      }
    });
  });

  // Preset picker cards
  const presetGrid = document.createElement("div");
  presetGrid.className = "admin-preset-grid";

  // Editor + Live Strip Preview
  const split = document.createElement("div");
  split.className = "admin-editor-split";

  const editorCard = document.createElement("section");
  editorCard.className = "admin-control-card";
  const edTitle = document.createElement("h3");
  edTitle.textContent = "Customize Banner Before Turning On";
  const edForm = document.createElement("div");
  edForm.className = "admin-edit-form-grid";

  let draftId = currentPreset.id || "default";
  let selectedChips = new Set(currentPreset.quickChips || []);

  const labelIn = document.createElement("input");
  labelIn.id = "presetLabel";
  labelIn.type = "text";
  labelIn.maxLength = 60;
  labelIn.value = currentPreset.label;

  const toneSel = document.createElement("select");
  toneSel.id = "presetTone";
  toneSel.className = "admin-select-input";
  [
    { v: "info", l: "Calm Blue" },
    { v: "warning", l: "Amber Notice" },
    { v: "urgent", l: "Urgent Alert" },
    { v: "success", l: "Festive Green" }
  ].forEach((t) => {
    const o = document.createElement("option");
    o.value = t.v;
    o.textContent = t.l;
    o.selected = currentPreset.bannerTone === t.v;
    toneSel.appendChild(o);
  });

  const bannerIn = document.createElement("input");
  bannerIn.id = "presetBanner";
  bannerIn.type = "text";
  bannerIn.maxLength = 220;
  bannerIn.placeholder = "Leave blank to keep the homepage clean";
  bannerIn.value = currentPreset.bannerText;

  const expIn = document.createElement("input");
  expIn.id = "presetExpires";
  expIn.type = "date";
  expIn.value = currentPreset.expiresAt || "";

  const mkG = (lbl, id, el, full = false) => {
    const g = document.createElement("div");
    g.className = full ? "admin-form-group full-span" : "admin-form-group";
    const l = document.createElement("label");
    l.htmlFor = id;
    l.textContent = lbl;
    g.append(l, el);
    edForm.appendChild(g);
  };

  mkG("Headline", "presetLabel", labelIn);
  mkG("Color Tone", "presetTone", toneSel);
  mkG("Short Notice Text", "presetBanner", bannerIn, true);
  mkG("Optional End Date", "presetExpires", expIn);

  // Quick chip checkboxes (max 6)
  const chipGrp = document.createElement("div");
  chipGrp.className = "admin-form-group full-span";
  const chipLbl = document.createElement("label");
  chipLbl.textContent = "Quick Search Chips (pick up to 6)";
  const chipWrap = document.createElement("div");
  chipWrap.className = "admin-pill-check-grid";
  const chipCheckboxes = [];

  const syncChipChecks = () => {
    chipCheckboxes.forEach((c) => { c.checked = selectedChips.has(c.value); });
  };

  for (const svc of availableServices) {
    const lbl = document.createElement("label");
    lbl.className = "admin-pill-check";
    const chk = document.createElement("input");
    chk.type = "checkbox";
    chk.value = svc;
    chk.checked = selectedChips.has(svc);
    chk.addEventListener("change", () => {
      if (chk.checked) {
        if (selectedChips.size >= 6) {
          chk.checked = false;
          showToast("Pick up to 6 quick search chips.");
          return;
        }
        selectedChips.add(svc);
      } else {
        selectedChips.delete(svc);
      }
      syncPreview();
    });
    chipCheckboxes.push(chk);
    lbl.append(chk, document.createTextNode(svc));
    chipWrap.appendChild(lbl);
  }
  chipGrp.append(chipLbl, chipWrap);
  edForm.appendChild(chipGrp);

  // Live Storefront Top Strip Preview
  const previewShell = document.createElement("div");
  previewShell.className = "admin-live-preview-shell";
  const pHead = document.createElement("div");
  pHead.className = "admin-live-preview-head";
  pHead.appendChild(Object.assign(document.createElement("strong"), { textContent: "Storefront Top Strip Preview" }));
  const pToggle = document.createElement("button");
  pToggle.type = "button";
  pToggle.className = "admin-btn-subtle";
  pToggle.textContent = "Dark Preview";
  pToggle.addEventListener("click", () => {
    const dark = previewShell.classList.toggle("is-dark");
    pToggle.textContent = dark ? "Light Preview" : "Dark Preview";
  });
  pHead.appendChild(pToggle);

  const pStrip = document.createElement("div");
  pStrip.className = "admin-preview-strip-mock";
  const pChips = document.createElement("div");
  pChips.className = "admin-card-meta-row";
  const pCount = document.createElement("small");
  previewShell.append(pHead, pStrip, pChips, pCount);

  const syncPreview = () => {
    pStrip.className = `admin-preview-strip-mock tone-${toneSel.value}`;
    pStrip.textContent = bannerIn.value.trim() || "No seasonal banner text (homepage stays normal).";
    pChips.replaceChildren();
    Array.from(selectedChips).forEach((c) => pChips.appendChild(makePill(c, "info")));
    if (expIn.value) {
      const days = diffDateKeysDays(todayKey, expIn.value);
      pCount.textContent = days !== null && days >= 0 ? `Ends in ${days} day(s) (${expIn.value})` : `End date: ${expIn.value}`;
    } else {
      pCount.textContent = "No end date — stays live until you turn it off.";
    }
  };
  [labelIn, toneSel, bannerIn, expIn].forEach((el) => {
    el.addEventListener("input", syncPreview);
    el.addEventListener("change", syncPreview);
  });

  const applyBtn = document.createElement("button");
  applyBtn.type = "button";
  applyBtn.id = "adminApplyPresetBtn";
  applyBtn.className = "admin-btn-primary";
  applyBtn.textContent = "Turn On This Banner";
  applyBtn.onclick = () => {
    const nextPreset = normalizeSeasonalPreset({
      id: draftId,
      label: labelIn.value,
      bannerText: bannerIn.value,
      bannerTone: toneSel.value,
      quickChips: Array.from(selectedChips),
      expiresAt: expIn.value
    });
    showConfirmModal({
      title: "Turn On Season Banner",
      body: `Show "${nextPreset.label}" at the top of the JKFixHub homepage?`,
      confirmText: "Turn On",
      onConfirm: async () => {
        const res = await updateAdminPlatformConfig(
          { activeSeasonalPreset: nextPreset },
          currentAdmin.uid,
          { actionType: "SEASONAL_PRESET_APPLIED", summary: `${nextPreset.id}: ${nextPreset.label}` }
        );
        if (res.success) {
          showToast(`"${nextPreset.label}" is now live.`);
          await renderSeasonalPresetsView(container, ctx);
        } else showToast(res.error || "Could not turn on banner.");
      }
    });
  };

  SEASONAL_PRESETS.forEach((p) => {
    const card = document.createElement("button");
    card.type = "button";
    card.className = `admin-preset-card${currentPreset.id === p.id ? " is-active" : ""}`;
    card.dataset.presetId = p.id;
    const head = document.createElement("div");
    head.className = "admin-preset-head";
    head.appendChild(Object.assign(document.createElement("strong"), { textContent: p.label }));
    if (currentPreset.id === p.id) head.appendChild(makePill("Live", "active"));
    const desc = document.createElement("small");
    desc.textContent = p.bannerText || "Standard site mode — no banner.";
    card.append(head, desc);
    card.addEventListener("click", () => {
      draftId = p.id;
      labelIn.value = p.label;
      bannerIn.value = p.bannerText;
      toneSel.value = p.bannerTone;
      selectedChips = new Set(p.quickChips || []);
      syncChipChecks();
      expIn.value = "";
      presetGrid.querySelectorAll(".admin-preset-card").forEach((c) => c.classList.remove("is-selected"));
      card.classList.add("is-selected");
      syncPreview();
      showToast(`Loaded "${p.label}" — click Turn On to publish.`);
    });
    presetGrid.appendChild(card);
  });

  const edAct = document.createElement("div");
  edAct.className = "admin-table-actions";
  edAct.appendChild(applyBtn);
  editorCard.append(edTitle, edForm, edAct);
  syncPreview();

  split.append(editorCard, previewShell);
  container.append(presetGrid, split);
}
