// ============================================================================
// #ADMIN_GROWTH_VIEWS — Phase 4 Growth & Sponsors Module
// ============================================================================
// 1. Sponsor Cards (Trade/District matched, auto-expiry, coupon, click counts)
// 2. Paid Sponsored Worker Slots (Max 5 stored, max 2 live on storefront)
// 3. Offline Browser-Side QR & WhatsApp Status PNG Poster Maker
// 4. Seasonal & Emergency Presets + "Aaj Chahiye" filter switch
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
  getScheduleStatus,
  normalizeSponsorAds,
  normalizeSponsoredWorkers,
  normalizeSeasonalPreset,
  SEASONAL_PRESETS,
  MAX_SPONSOR_ADS,
  MAX_SPONSORED_WORKERS
} from "./platform-config.js";
import { buildWorkerProfileUrl, formatStartingRate } from "./worker-share.js";
import { POSTER_FORMATS, POSTER_THEMES, renderPosterCanvas, downloadPosterPng } from "./poster-maker.js";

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

// ----------------------------------------------------------------------------
// 1. SPONSOR CARDS VIEW
// ----------------------------------------------------------------------------
export async function renderSponsorCardsView(container, ctx) {
  const { currentAdmin, showToast, showConfirmModal, showAdminEditModal } = ctx;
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

  container.replaceChildren();

  const headerActions = document.createElement("div");
  headerActions.className = "admin-table-actions";
  const addBtn = document.createElement("button");
  addBtn.type = "button";
  addBtn.id = "adminAddSponsorBtn";
  addBtn.className = "admin-btn-primary";
  addBtn.textContent = "+ Add Sponsor Card";
  headerActions.appendChild(addBtn);

  container.appendChild(
    buildViewHeader(
      "Sponsor Cards",
      `Local shop & brand sponsors stored inside the shared config doc (${ads.length}/${MAX_SPONSOR_ADS}). Auto-hide after expiry date.`,
      headerActions
    )
  );

  // Tracking toggle card
  const trackCard = document.createElement("section");
  trackCard.className = "admin-control-card admin-compact-bar";
  const trackLbl = document.createElement("label");
  trackLbl.className = "admin-switch-row";
  trackLbl.htmlFor = "adminSponsorTrackingToggle";
  const trackText = document.createElement("div");
  const trackStrong = document.createElement("strong");
  trackStrong.textContent = "Click Counter Tracking (Zero Impression Writes)";
  const trackHint = document.createElement("small");
  trackHint.textContent = "Counts max 1 click per sponsor per browser per IST day inside /sponsorClicks.";
  trackText.append(trackStrong, trackHint);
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
    showToast(res.success ? `Click tracking turned ${trackChk.checked ? "ON" : "OFF"}.` : (res.error || "Update failed."));
  });
  trackLbl.append(trackText, trackChk);
  trackCard.appendChild(trackLbl);
  container.appendChild(trackCard);

  const openSponsorEditor = (existing = null) => {
    const isEdit = Boolean(existing);
    let titleIn; let idIn; let taglineIn; let tradesIn; let distsIn; let placeSel;
    let sowChk; let couponIn; let waIn; let callIn; let mapIn; let ctaIn;
    let startIn; let expIn; let activeChk;

    const defaultExpiry = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);

    showAdminEditModal({
      title: isEdit ? `Edit Sponsor: ${existing.title}` : "Add New Sponsor Card",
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

        titleIn = document.createElement("input");
        titleIn.type = "text";
        titleIn.maxLength = 60;
        titleIn.placeholder = "e.g., Shopian Electricals";
        titleIn.value = existing?.title || "";
        mk("spTitle", "Shop / Brand Name *", titleIn);

        idIn = document.createElement("input");
        idIn.type = "text";
        idIn.maxLength = 48;
        idIn.placeholder = "auto-generated if empty";
        idIn.value = existing?.id || "";
        idIn.disabled = isEdit;
        mk("spId", "Sponsor ID (alphanumeric/-/_)", idIn);

        taglineIn = document.createElement("input");
        taglineIn.type = "text";
        taglineIn.maxLength = 90;
        taglineIn.placeholder = "e.g., 10% off geysers & wiring for JKFixHub customers";
        taglineIn.value = existing?.tagline || "";
        mk("spTagline", "Short Offer Tagline", taglineIn, true);

        tradesIn = document.createElement("input");
        tradesIn.type = "text";
        tradesIn.placeholder = "all  OR  Electrician, Plumbing";
        tradesIn.value = existing ? existing.trades.join(", ") : "all";
        mk("spTrades", "Matching Trades (comma-separated or 'all')", tradesIn);

        distsIn = document.createElement("input");
        distsIn.type = "text";
        distsIn.placeholder = "Shopian  OR  all";
        distsIn.value = existing ? existing.districts.join(", ") : "Shopian";
        mk("spDistricts", "Matching Districts (comma-separated or 'all')", distsIn);

        placeSel = document.createElement("select");
        placeSel.className = "admin-select-input";
        [
          { val: "both", label: "Strip + In-Grid Card" },
          { val: "strip", label: "Partner Strip Only" },
          { val: "grid", label: "In-Grid Card Only" }
        ].forEach((o) => {
          const opt = document.createElement("option");
          opt.value = o.val;
          opt.textContent = o.label;
          opt.selected = (existing?.placement || "both") === o.val;
          placeSel.appendChild(opt);
        });
        mk("spPlacement", "Placement", placeSel);

        couponIn = document.createElement("input");
        couponIn.type = "text";
        couponIn.maxLength = 20;
        couponIn.placeholder = "e.g., JKFIX10";
        couponIn.value = existing?.couponCode || "";
        mk("spCoupon", "Coupon Code (Optional)", couponIn);

        ctaIn = document.createElement("input");
        ctaIn.type = "text";
        ctaIn.maxLength = 28;
        ctaIn.value = existing?.ctaLabel || "View Offer";
        mk("spCta", "CTA Button Label", ctaIn);

        waIn = document.createElement("input");
        waIn.type = "tel";
        waIn.placeholder = "e.g., 919876543210";
        waIn.value = existing?.whatsapp || "";
        mk("spWa", "WhatsApp Number (digits only)", waIn);

        callIn = document.createElement("input");
        callIn.type = "tel";
        callIn.placeholder = "e.g., +919876543210";
        callIn.value = existing?.callNumber || "";
        mk("spCall", "Call Number (Optional)", callIn);

        mapIn = document.createElement("input");
        mapIn.type = "url";
        mapIn.placeholder = "https://maps.google.com/...";
        mapIn.value = existing?.mapUrl || "";
        mk("spMap", "Map / Website URL (https:// only)", mapIn, true);

        startIn = document.createElement("input");
        startIn.type = "date";
        startIn.value = existing?.startsAt || "";
        mk("spStart", "Starts On (Optional)", startIn);

        expIn = document.createElement("input");
        expIn.type = "date";
        expIn.value = existing?.expiresAt || defaultExpiry;
        expIn.required = true;
        mk("spExpire", "Expires On (Required) *", expIn);

        sowChk = document.createElement("input");
        sowChk.type = "checkbox";
        sowChk.checked = Boolean(existing?.isStoreOfWeek);
        const sowLbl = document.createElement("label");
        sowLbl.className = "admin-checkbox-row";
        sowLbl.append(sowChk, Object.assign(document.createElement("span"), { textContent: "Highlight as Store of the Week" }));
        grid.appendChild(sowLbl);

        activeChk = document.createElement("input");
        activeChk.type = "checkbox";
        activeChk.checked = existing ? existing.active !== false : true;
        const actLbl = document.createElement("label");
        actLbl.className = "admin-checkbox-row";
        actLbl.append(activeChk, Object.assign(document.createElement("span"), { textContent: "Active (show when within date window)" }));
        grid.appendChild(actLbl);

        return grid;
      },
      onSave: async () => {
        const cleanTitle = titleIn.value.trim();
        if (!cleanTitle) return { error: "Shop / Brand name is required." };
        const rawId = (isEdit ? existing.id : (idIn.value.trim() || slugifyId(cleanTitle))).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48);
        if (!/^[a-zA-Z0-9_-]{2,48}$/.test(rawId)) return { error: "Sponsor ID must be 2–48 chars (letters, numbers, - or _)." };
        if (!isEdit && ads.some((a) => a.id === rawId)) return { error: `Sponsor ID '${rawId}' already exists.` };
        if (!/^\d{4}-\d{2}-\d{2}$/.test(expIn.value)) return { error: "A valid expiry date (YYYY-MM-DD) is required." };
        const rawMap = mapIn.value.trim();
        if (rawMap && !/^https:\/\//i.test(rawMap)) return { error: "Map / Website URL must start with https://." };

        const entry = {
          id: rawId,
          title: cleanTitle,
          tagline: taglineIn.value.trim().slice(0, 90),
          trades: tradesIn.value.split(",").map((s) => s.trim()).filter(Boolean),
          districts: distsIn.value.split(",").map((s) => s.trim()).filter(Boolean),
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
        if (nextList.length > MAX_SPONSOR_ADS) return { error: `Maximum ${MAX_SPONSOR_ADS} sponsor cards allowed.` };

        const res = await updateAdminPlatformConfig(
          { sponsorAds: normalizeSponsorAds(nextList) },
          currentAdmin.uid,
          { actionType: isEdit ? "SPONSOR_UPDATED" : "SPONSOR_CREATED", summary: `${entry.title} (${entry.id})` }
        );
        if (!res.success) return { error: res.error || "Failed to save sponsor card." };
        showToast(isEdit ? "Sponsor card updated." : "Sponsor card created.");
        await renderSponsorCardsView(container, ctx);
        return { success: true };
      }
    });
  };

  addBtn.addEventListener("click", () => {
    if (ads.length >= MAX_SPONSOR_ADS) {
      showToast(`Maximum ${MAX_SPONSOR_ADS} sponsor cards allowed.`);
      return;
    }
    openSponsorEditor(null);
  });

  if (ads.length === 0) {
    const empty = document.createElement("div");
    empty.className = "admin-empty-state";
    const h3 = document.createElement("h3");
    h3.textContent = "No sponsor cards yet";
    const ep = document.createElement("p");
    ep.textContent = "Add a local Shopian hardware, electrical, or plumbing partner to appear cleanly alongside matching searches.";
    empty.append(h3, ep);
    container.appendChild(empty);
    return;
  }

  const wrap = document.createElement("div");
  wrap.className = "admin-table-container";
  const table = document.createElement("table");
  table.className = "admin-table";
  const thead = document.createElement("thead");
  const hr = document.createElement("tr");
  ["Sponsor", "Targeting", "Placement", "Status", "Clicks", "Actions"].forEach((txt) => {
    const th = document.createElement("th");
    th.textContent = txt;
    hr.appendChild(th);
  });
  thead.appendChild(hr);
  table.appendChild(thead);

  const tbody = document.createElement("tbody");
  for (const ad of ads) {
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
    tdPlace.textContent = ad.placement === "both" ? "Strip + Grid" : ad.placement === "strip" ? "Strip" : "In-Grid";

    const tdStat = document.createElement("td");
    tdStat.appendChild(makePill(sched.label, getToneForSchedule(sched)));
    if (sched.status === "live" && sched.daysLeft !== null && sched.daysLeft <= 3) {
      const expWarn = document.createElement("div");
      expWarn.className = "admin-cell-sub is-warn";
      expWarn.textContent = sched.daysLeft === 0 ? "Expires today" : `Expires in ${sched.daysLeft}d`;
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

    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "admin-table-btn";
    toggleBtn.textContent = ad.active ? "Pause" : "Resume";
    toggleBtn.onclick = async () => {
      const nextAds = ads.map((a) => (a.id === ad.id ? { ...a, active: !a.active } : a));
      const res = await updateAdminPlatformConfig(
        { sponsorAds: nextAds },
        currentAdmin.uid,
        { actionType: "SPONSOR_TOGGLED", summary: `${ad.id} active=${!ad.active}` }
      );
      if (res.success) {
        showToast(`${ad.title} ${ad.active ? "paused" : "resumed"}.`);
        await renderSponsorCardsView(container, ctx);
      } else {
        showToast(res.error || "Update failed.");
      }
    };

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "admin-table-btn suspend";
    delBtn.textContent = "Delete";
    delBtn.onclick = () => {
      showConfirmModal({
        title: "Delete Sponsor Card",
        body: `Remove sponsor "${ad.title}" (${ad.id}) from platform configuration?`,
        confirmText: "Delete",
        onConfirm: async () => {
          const nextAds = ads.filter((a) => a.id !== ad.id);
          const res = await updateAdminPlatformConfig(
            { sponsorAds: nextAds },
            currentAdmin.uid,
            { actionType: "SPONSOR_DELETED", summary: ad.id }
          );
          if (res.success) {
            showToast("Sponsor deleted.");
            await renderSponsorCardsView(container, ctx);
          } else {
            showToast(res.error || "Delete failed.");
          }
        }
      });
    };

    box.append(editBtn, toggleBtn, delBtn);
    tdAct.appendChild(box);
    tr.append(tdName, tdTarg, tdPlace, tdStat, tdClicks, tdAct);
    tbody.appendChild(tr);
  }

  table.appendChild(tbody);
  wrap.appendChild(table);
  container.appendChild(wrap);
}

// ----------------------------------------------------------------------------
// 2. PAID SPONSORED WORKER SLOTS VIEW
// ----------------------------------------------------------------------------
export async function renderSponsoredSlotsView(container, ctx) {
  const { currentAdmin, showToast, showConfirmModal, showAdminEditModal } = ctx;
  const [config, workers] = await Promise.all([
    getAdminPlatformConfig(),
    getAdminWorkers()
  ]);
  const workerMap = new Map(workers.map((w) => [String(w.id), w]));
  const slots = normalizeSponsoredWorkers(config.sponsoredWorkers);
  const todayKey = getIstDateKey();

  container.replaceChildren();
  const addBtn = document.createElement("button");
  addBtn.type = "button";
  addBtn.id = "adminAddSponsoredSlotBtn";
  addBtn.className = "admin-btn-primary";
  addBtn.textContent = "+ Assign Sponsored Slot";

  container.appendChild(
    buildViewHeader(
      "Paid Sponsored Worker Slots",
      `Manage paid placements (${slots.length}/${MAX_SPONSORED_WORKERS} stored; max 2 matching shown on search).`,
      addBtn
    )
  );

  const info = document.createElement("div");
  info.className = "admin-spark-note-banner";
  info.textContent = "Paid 'Sponsored' slots are strictly separate from trust 'Featured' pins. Expired slots hide automatically; storefront orders Sponsored → Featured → Regular.";
  container.appendChild(info);

  const openSlotModal = (existing = null) => {
    const isEdit = Boolean(existing);
    let workerSel; let startIn; let expIn; let labelIn;
    const activeCandidates = workers.filter((w) => w.status === "active" && w.isVerified);
    if (!isEdit && activeCandidates.length === 0) {
      showToast("No approved active workers available.");
      return;
    }
    const defaultExp = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);

    showAdminEditModal({
      title: isEdit ? `Edit Sponsored Slot` : "Assign Sponsored Worker Slot",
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

        workerSel = document.createElement("select");
        workerSel.className = "admin-select-input";
        workerSel.disabled = isEdit;
        const pool = isEdit ? [workerMap.get(existing.workerUid) || { id: existing.workerUid, name: existing.workerUid }] : activeCandidates;
        pool.forEach((w) => {
          const opt = document.createElement("option");
          opt.value = String(w.id);
          opt.textContent = `${w.name || w.id} · ${w.service || "—"} (${w.district || "—"})`;
          opt.selected = existing?.workerUid === String(w.id);
          workerSel.appendChild(opt);
        });
        mk("slotWorker", "Worker", workerSel, true);

        labelIn = document.createElement("input");
        labelIn.type = "text";
        labelIn.maxLength = 24;
        labelIn.value = existing?.label || "Sponsored";
        mk("slotLabel", "Badge Label", labelIn);

        startIn = document.createElement("input");
        startIn.type = "date";
        startIn.value = existing?.startsAt || "";
        mk("slotStart", "Starts On (Optional)", startIn);

        expIn = document.createElement("input");
        expIn.type = "date";
        expIn.value = existing?.expiresAt || defaultExp;
        mk("slotExpire", "Expires On (Required) *", expIn);

        return grid;
      },
      onSave: async () => {
        const uid = isEdit ? existing.workerUid : workerSel.value;
        if (!uid) return { error: "Select a worker." };
        if (!/^\d{4}-\d{2}-\d{2}$/.test(expIn.value)) return { error: "Expiry date (YYYY-MM-DD) is required." };
        if (!isEdit && slots.some((s) => s.workerUid === uid)) return { error: "This worker already has a sponsored slot." };
        const entry = {
          workerUid: uid,
          startsAt: startIn.value || "",
          expiresAt: expIn.value,
          label: labelIn.value.trim().slice(0, 24) || "Sponsored"
        };
        const nextSlots = isEdit
          ? slots.map((s) => (s.workerUid === uid ? entry : s))
          : [...slots, entry];
        if (nextSlots.length > MAX_SPONSORED_WORKERS) return { error: `Max ${MAX_SPONSORED_WORKERS} sponsored worker slots allowed.` };

        const res = await updateAdminPlatformConfig(
          { sponsoredWorkers: normalizeSponsoredWorkers(nextSlots) },
          currentAdmin.uid,
          { actionType: "SPONSORED_SLOT_UPDATED", summary: `${uid} until ${entry.expiresAt}` }
        );
        if (!res.success) return { error: res.error || "Failed to save sponsored slot." };
        showToast("Sponsored worker slot saved.");
        await renderSponsoredSlotsView(container, ctx);
        return { success: true };
      }
    });
  };

  addBtn.addEventListener("click", () => {
    if (slots.length >= MAX_SPONSORED_WORKERS) {
      showToast(`Maximum ${MAX_SPONSORED_WORKERS} sponsored slots allowed.`);
      return;
    }
    openSlotModal(null);
  });

  if (slots.length === 0) {
    const empty = document.createElement("div");
    empty.className = "admin-empty-state";
    const h3 = document.createElement("h3");
    h3.textContent = "No paid sponsored slots assigned";
    const p = document.createElement("p");
    p.textContent = "Assign a verified local technician to appear in the top Sponsored tier matching their exact service and district.";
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
  ["Worker", "Badge", "Schedule", "Status", "Actions"].forEach((t) => {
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

    const tdW = document.createElement("td");
    tdW.textContent = w ? `${w.name || slot.workerUid} · ${w.service || "—"} (${w.district || "—"})` : slot.workerUid;

    const tdBadge = document.createElement("td");
    tdBadge.appendChild(makePill(slot.label || "Sponsored", "sponsored"));

    const tdSched = document.createElement("td");
    tdSched.textContent = `${slot.startsAt || "Immediate"} → ${slot.expiresAt}`;

    const tdStat = document.createElement("td");
    tdStat.appendChild(makePill(sched.label, getToneForSchedule(sched)));

    const tdAct = document.createElement("td");
    const box = document.createElement("div");
    box.className = "admin-table-actions";
    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "admin-table-btn";
    editBtn.textContent = "Edit";
    editBtn.onclick = () => openSlotModal(slot);
    const rmBtn = document.createElement("button");
    rmBtn.type = "button";
    rmBtn.className = "admin-table-btn suspend";
    rmBtn.textContent = "Remove";
    rmBtn.onclick = () => {
      showConfirmModal({
        title: "Remove Sponsored Slot",
        body: `Remove paid sponsored placement for ${w?.name || slot.workerUid}?`,
        confirmText: "Remove",
        onConfirm: async () => {
          const next = slots.filter((s) => s.workerUid !== slot.workerUid);
          const res = await updateAdminPlatformConfig(
            { sponsoredWorkers: next },
            currentAdmin.uid,
            { actionType: "SPONSORED_SLOT_REMOVED", summary: slot.workerUid }
          );
          if (res.success) {
            showToast("Sponsored slot removed.");
            await renderSponsoredSlotsView(container, ctx);
          } else {
            showToast(res.error || "Remove failed.");
          }
        }
      });
    };
    box.append(editBtn, rmBtn);
    tdAct.appendChild(box);
    tr.append(tdW, tdBadge, tdSched, tdStat, tdAct);
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  wrap.appendChild(table);
  container.appendChild(wrap);
}

// ----------------------------------------------------------------------------
// 3. OFFLINE QR & WHATSAPP STATUS PNG POSTER MAKER
// ----------------------------------------------------------------------------
export async function renderPosterMakerView(container, ctx) {
  const { showToast } = ctx;
  const [config, workers] = await Promise.all([
    getAdminPlatformConfig(),
    getAdminWorkers().catch(() => [])
  ]);
  const sponsors = normalizeSponsorAds(config.sponsorAds);
  container.replaceChildren();

  container.appendChild(
    buildViewHeader(
      "Offline Poster & QR Maker",
      "Generate crisp Shop Posters (A4) and WhatsApp Status cards (9:16) with local QR codes. Zero external APIs."
    )
  );

  const note = document.createElement("div");
  note.className = "admin-spark-note-banner";
  note.textContent = "Generated 100% in your browser — works offline on Spark plan.";
  container.appendChild(note);

  const layout = document.createElement("div");
  layout.className = "admin-poster-layout";

  // Left Controls Panel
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
    { val: "worker", label: "Specific Worker (?worker=<uid>)" },
    { val: "sponsor", label: "Sponsor Shop Card" },
    { val: "custom", label: "Custom Safe URL (https://)" }
  ].forEach((o) => {
    const opt = document.createElement("option");
    opt.value = o.val;
    opt.textContent = o.label;
    targetSel.appendChild(opt);
  });
  mkGrp("posterTargetType", "QR Target", targetSel);

  const entitySel = document.createElement("select");
  entitySel.className = "admin-select-input";
  const entityGrp = document.createElement("div");
  entityGrp.className = "admin-form-group";
  const entityLbl = document.createElement("label");
  entityLbl.htmlFor = "posterEntitySelect";
  entityLbl.textContent = "Select Worker / Sponsor";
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
  mkGrp("posterFormat", "Output Format", fmtSel);

  const themeSel = document.createElement("select");
  themeSel.className = "admin-select-input";
  Object.values(POSTER_THEMES).forEach((t) => {
    const o = document.createElement("option");
    o.value = t.id;
    o.textContent = t.label;
    themeSel.appendChild(o);
  });
  mkGrp("posterTheme", "Visual Theme", themeSel);

  const titleIn = document.createElement("input");
  titleIn.type = "text";
  titleIn.maxLength = 64;
  titleIn.value = "Trusted Local Repairs";
  mkGrp("posterTitle", "Headline", titleIn);

  const subIn = document.createElement("input");
  subIn.type = "text";
  subIn.maxLength = 120;
  subIn.value = "Book verified electricians, plumbers & technicians in Shopian.";
  mkGrp("posterSubtitle", "Offer / Subline", subIn);

  const badgeIn = document.createElement("input");
  badgeIn.type = "text";
  badgeIn.maxLength = 40;
  badgeIn.value = `${config.defaultLaunchDistrict || "Shopian"} · J&K`;
  mkGrp("posterBadge", "Top Badge / District", badgeIn);

  const couponIn = document.createElement("input");
  couponIn.type = "text";
  couponIn.maxLength = 20;
  couponIn.placeholder = "Optional coupon e.g. JKFIX10";
  mkGrp("posterCoupon", "Coupon Code (Optional)", couponIn);

  const urlIn = document.createElement("input");
  urlIn.type = "url";
  urlIn.value = getSiteRootUrl();
  mkGrp("posterUrl", "QR Destination URL", urlIn);

  const errBox = document.createElement("div");
  errBox.className = "admin-alert-banner";
  errBox.hidden = true;
  formCard.appendChild(errBox);

  const actions = document.createElement("div");
  actions.className = "admin-table-actions";
  const renderBtn = document.createElement("button");
  renderBtn.type = "button";
  renderBtn.className = "admin-btn-subtle";
  renderBtn.textContent = "Refresh Preview";
  const dlBtn = document.createElement("button");
  dlBtn.type = "button";
  dlBtn.id = "posterDownloadPngBtn";
  dlBtn.className = "admin-btn-primary";
  dlBtn.textContent = "Download PNG";
  actions.append(renderBtn, dlBtn);
  formCard.appendChild(actions);

  // Right Live Canvas Preview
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
      subIn.value = "Book verified electricians, plumbers & technicians in Shopian.";
      badgeIn.value = `${config.defaultLaunchDistrict || "Shopian"} · J&K`;
      couponIn.value = "";
    } else if (mode === "worker") {
      entityGrp.hidden = false;
      const w = workers.find((x) => String(x.id) === entitySel.value);
      if (w) {
        urlIn.value = buildWorkerProfileUrl(w.id) || getSiteRootUrl();
        titleIn.value = w.name || "Verified Technician";
        const rate = formatStartingRate(w);
        subIn.value = `${w.service || "Local Service"} · ${w.district || "J&K"}${rate ? ` · ${rate}` : ""}`;
        badgeIn.value = `${w.district || "Shopian"} · Verified Pro`;
        couponIn.value = "";
      }
    } else if (mode === "sponsor") {
      entityGrp.hidden = false;
      const s = sponsors.find((x) => x.id === entitySel.value);
      if (s) {
        urlIn.value = s.mapUrl || (s.whatsapp ? `https://wa.me/${s.whatsapp}` : getSiteRootUrl());
        titleIn.value = s.title;
        subIn.value = s.tagline || "Official Local Partner on JKFixHub";
        badgeIn.value = s.isStoreOfWeek ? "Store of the Week" : "Local Partner";
        couponIn.value = s.couponCode || "";
      }
    } else {
      entityGrp.hidden = true;
    }
  };

  const populateEntityList = () => {
    entitySel.replaceChildren();
    if (targetSel.value === "worker") {
      workers.forEach((w) => {
        const o = document.createElement("option");
        o.value = String(w.id);
        o.textContent = `${w.name || w.id} · ${w.service || "—"}`;
        entitySel.appendChild(o);
      });
    } else if (targetSel.value === "sponsor") {
      sponsors.forEach((s) => {
        const o = document.createElement("option");
        o.value = s.id;
        o.textContent = `${s.title} (${s.id})`;
        entitySel.appendChild(o);
      });
    }
    applySelectedEntity();
  };

  const redraw = () => {
    errBox.hidden = true;
    const rawUrl = urlIn.value.trim();
    if (!/^https?:\/\//i.test(rawUrl)) {
      errBox.textContent = "QR destination URL must start with https:// (or http:// on local emulator).";
      errBox.hidden = false;
      return false;
    }
    try {
      renderPosterCanvas(previewCanvas, {
        format: fmtSel.value,
        theme: themeSel.value,
        title: titleIn.value,
        subtitle: subIn.value,
        badge: badgeIn.value,
        couponCode: couponIn.value,
        url: rawUrl
      });
      return true;
    } catch (err) {
      errBox.textContent = err?.message || "Could not render poster QR code.";
      errBox.hidden = false;
      return false;
    }
  };

  targetSel.addEventListener("change", () => { populateEntityList(); redraw(); });
  entitySel.addEventListener("change", () => { applySelectedEntity(); redraw(); });
  [fmtSel, themeSel, titleIn, subIn, badgeIn, couponIn, urlIn].forEach((el) => {
    el.addEventListener("input", redraw);
    el.addEventListener("change", redraw);
  });
  renderBtn.addEventListener("click", redraw);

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
// 4. SEASONAL & EMERGENCY PRESETS VIEW
// ----------------------------------------------------------------------------
export async function renderSeasonalPresetsView(container, ctx) {
  const { currentAdmin, showToast, showConfirmModal } = ctx;
  const config = await getAdminPlatformConfig();
  const currentPreset = normalizeSeasonalPreset(config.activeSeasonalPreset);

  container.replaceChildren();
  container.appendChild(
    buildViewHeader(
      "Seasonal & Emergency Presets",
      "Switch Shopian/J&K homepage advisories and quick-service chips in 1 click inside the shared config doc."
    )
  );

  // Emergency ("Aaj Chahiye") filter toggle
  const emergCard = document.createElement("section");
  emergCard.className = "admin-control-card admin-compact-bar";
  const emergLbl = document.createElement("label");
  emergLbl.className = "admin-switch-row";
  emergLbl.htmlFor = "adminEmergencyFilterToggle";
  const et = document.createElement("div");
  et.append(
    Object.assign(document.createElement("strong"), { textContent: "Show 'Aaj Chahiye / Urgent' Filter on Storefront" }),
    Object.assign(document.createElement("small"), { textContent: "Lets customers prioritize workers marked Available today." })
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
    showToast(res.success ? `'Aaj Chahiye' filter ${emergChk.checked ? "enabled" : "hidden"}.` : (res.error || "Update failed."));
  });
  emergLbl.append(et, emergChk);
  emergCard.appendChild(emergLbl);
  container.appendChild(emergCard);

  // 5 Preset Cards Grid
  const presetGrid = document.createElement("div");
  presetGrid.className = "admin-preset-grid";

  const editorCard = document.createElement("section");
  editorCard.className = "admin-control-card";
  const edTitle = document.createElement("h3");
  edTitle.textContent = "Edit & Apply Preset";
  const edForm = document.createElement("div");
  edForm.className = "admin-edit-form-grid";

  const mkF = (id, label, el, full = false) => {
    const g = document.createElement("div");
    g.className = full ? "admin-form-group full-span" : "admin-form-group";
    const l = document.createElement("label");
    l.htmlFor = id;
    l.textContent = label;
    el.id = id;
    g.append(l, el);
    edForm.appendChild(g);
  };

  let draftId = currentPreset.id || "default";
  const labelIn = document.createElement("input");
  labelIn.type = "text";
  labelIn.maxLength = 60;
  labelIn.value = currentPreset.label;
  mkF("presetLabel", "Preset Title", labelIn);

  const toneSel = document.createElement("select");
  toneSel.className = "admin-select-input";
  ["info", "warning", "urgent", "success"].forEach((t) => {
    const o = document.createElement("option");
    o.value = t;
    o.textContent = t.charAt(0).toUpperCase() + t.slice(1);
    o.selected = currentPreset.bannerTone === t;
    toneSel.appendChild(o);
  });
  mkF("presetTone", "Banner Tone", toneSel);

  const bannerIn = document.createElement("input");
  bannerIn.type = "text";
  bannerIn.maxLength = 220;
  bannerIn.placeholder = "Leave empty for no seasonal banner override";
  bannerIn.value = currentPreset.bannerText;
  mkF("presetBanner", "Advisory Banner Text", bannerIn, true);

  const chipsIn = document.createElement("input");
  chipsIn.type = "text";
  chipsIn.placeholder = "e.g., Heater Repair, Electrician, Plumbing";
  chipsIn.value = currentPreset.quickChips.join(", ");
  mkF("presetChips", "Quick Chips (comma-separated, max 6)", chipsIn);

  const expIn = document.createElement("input");
  expIn.type = "date";
  expIn.value = currentPreset.expiresAt || "";
  mkF("presetExpires", "Auto-Expire Date (Optional)", expIn);

  const applyBtn = document.createElement("button");
  applyBtn.type = "button";
  applyBtn.id = "adminApplyPresetBtn";
  applyBtn.className = "admin-btn-primary";
  applyBtn.textContent = "Apply Seasonal Preset";
  applyBtn.onclick = () => {
    const nextPreset = normalizeSeasonalPreset({
      id: draftId,
      label: labelIn.value,
      bannerText: bannerIn.value,
      bannerTone: toneSel.value,
      quickChips: chipsIn.value.split(",").map((s) => s.trim()).filter(Boolean),
      expiresAt: expIn.value
    });
    showConfirmModal({
      title: "Apply Seasonal Preset",
      body: `Publish preset "${nextPreset.label}" to the JKFixHub storefront?`,
      confirmText: "Apply Preset",
      onConfirm: async () => {
        const res = await updateAdminPlatformConfig(
          { activeSeasonalPreset: nextPreset },
          currentAdmin.uid,
          { actionType: "SEASONAL_PRESET_APPLIED", summary: `${nextPreset.id}: ${nextPreset.label}` }
        );
        if (res.success) {
          showToast(`Preset "${nextPreset.label}" applied.`);
          await renderSeasonalPresetsView(container, ctx);
        } else {
          showToast(res.error || "Failed to apply preset.");
        }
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
    const strong = document.createElement("strong");
    strong.textContent = p.label;
    head.appendChild(strong);
    if (currentPreset.id === p.id) head.appendChild(makePill("Active", "active"));
    const desc = document.createElement("small");
    desc.textContent = p.bannerText || "Standard site mode — no seasonal override.";
    card.append(head, desc);
    card.addEventListener("click", () => {
      draftId = p.id;
      labelIn.value = p.label;
      bannerIn.value = p.bannerText;
      toneSel.value = p.bannerTone;
      chipsIn.value = p.quickChips.join(", ");
      expIn.value = "";
      presetGrid.querySelectorAll(".admin-preset-card").forEach((c) => c.classList.remove("is-selected"));
      card.classList.add("is-selected");
      showToast(`Loaded "${p.label}" — click Apply to publish.`);
    });
    presetGrid.appendChild(card);
  });

  const edAct = document.createElement("div");
  edAct.className = "admin-table-actions";
  edAct.appendChild(applyBtn);
  editorCard.append(edTitle, edForm, edAct);

  container.append(presetGrid, editorCard);
}
