import { getWorkers, setDiscoveredWorkers } from "./store.js";
import { fetchPublicWorkersPage, recordSponsorClick } from "./firestore-service.js";
import {
  getCachedPlatformConfig,
  isServiceCurrentlyEnabled,
  isDistrictCurrentlyEnabled,
  getMatchingSponsors,
  getActiveSponsoredWorkerMap,
  MAX_SPONSORED_VISIBLE
} from "./platform-config.js";
import { copyTextSafely, formatStartingRate } from "./worker-share.js";
import {
  setTextContent,
  workerMatchesService,
  normalizeService,
  areServicesEquivalent
} from "./security.js";
import { createVerifiedWorkerBadge } from "./badges.js";
import { isWorkerOfficiallyVerified } from "./membership-schema.js";
import { initScrollReveals } from "./fx-celebrations.js";
import { matchProblemToTrade } from "./smart-match.js";
import { createIcon } from "./icons.js";
import { t } from "./i18n-lite.js";
import { setView } from "./navigation.js";
import {
  getCompareIds,
  toggleCompareId,
  syncCompareTray,
  buildCompareSheetNode,
  openTrustPopover
} from "./compare-trust.js";

// ==========================================
// #SEARCH_LOGIC
// ==========================================
function getSearchableText(worker) {
  const servicesList = Array.isArray(worker.services)
    ? worker.services.join(" ")
    : (worker.services || "");
  return [
    worker.name,
    worker.service,
    servicesList,
    worker.district,
    worker.area,
    worker.locality,
    worker.location,
    worker.address,
    worker.experience,
    worker.availability,
    worker.about,
    worker.initials
  ].filter(Boolean).join(" ").toLowerCase();
}

function getRelevance(worker, keyword) {
  if (!keyword) return 0;
  const services = Array.isArray(worker.services)
    ? worker.services
    : (worker.services ? [worker.services] : []);
  const fields = [worker.name, worker.service, ...services, worker.district]
    .filter(Boolean)
    .map((value) => String(value).toLowerCase());

  if (fields.some((value) => value === keyword)) return 3;
  if (fields.some((value) => value.startsWith(keyword))) return 2;
  if (fields.some((value) => value.includes(keyword))) return 1;
  return 0;
}

function buildWorkerCard(worker) {
  const card = document.createElement("article");
  const top = document.createElement("div");
  const avatar = document.createElement("div");
  const identity = document.createElement("div");
  const name = document.createElement("h3");
  const service = document.createElement("p");
  const badge = document.createElement("span");
  const metadata = document.createElement("div");
  const district = document.createElement("span");
  const rating = document.createElement("span");
  const availability = document.createElement("span");
  const availabilityIcon = document.createElement("i");
  const experience = document.createElement("span");
  const actions = document.createElement("div");
  const profileButton = document.createElement("button");
  const requestButton = document.createElement("button");

  card.className = "worker-card fx-reveal";
  top.className = "worker-top";
  avatar.className = "avatar";
  setTextContent(avatar, worker.initials);
  setTextContent(name, worker.name);

  const displayService = Array.isArray(worker.services) && worker.services.length > 1
    ? worker.services.join(" · ")
    : (worker.service || "Local Specialist");
  setTextContent(service, displayService);

  let badgeEl;
  if (isWorkerOfficiallyVerified(worker)) {
    badgeEl = createVerifiedWorkerBadge({ compact: true });
  } else {
    badge.className = worker.isDemo ? "demo-badge" : "worker-pending-badge";
    badge.textContent = worker.isDemo ? "Sample profile" : "Pending Verification";
    badgeEl = badge;
  }

  const vwCount = typeof worker.verifiedWorkCount === "number"
    ? worker.verifiedWorkCount
    : (typeof worker.reviewCount === "number" && worker.reviewCount > 0 ? worker.reviewCount : 0);
  const uvCount = typeof worker.unverifiedCount === "number" && worker.unverifiedCount > 0 ? worker.unverifiedCount : 0;
  const parsedRating = Number(worker.verifiedWorkAverage ?? worker.rating);
  const hasGenuineRating = vwCount > 0 && !Number.isNaN(parsedRating) && parsedRating >= 1 && parsedRating <= 5;

  const badgeGroup = document.createElement("div");
  badgeGroup.className = "worker-card-badges";
  const cfg = getCachedPlatformConfig();
  const workerKey = String(worker.workerUid || worker.uid || worker.id || "");
  const attachTrustTrigger = (el, badgeType) => {
    el.classList.add("p6-trust-trigger");
    el.setAttribute("role", "button");
    el.setAttribute("tabindex", "0");
    el.setAttribute("aria-expanded", "false");
    el.title = "Tap to see what this badge means";
    const handler = (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
      openTrustPopover(badgeType, el, worker);
    };
    el.addEventListener("click", handler);
    el.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") handler(ev);
    });
    return el;
  };

  if (worker._sponsoredSlot) {
    card.classList.add("fx-has-sheen");
    const spBadge = document.createElement("span");
    spBadge.className = "worker-sponsored-badge";
    setTextContent(spBadge, worker._sponsoredSlot.label || "Sponsored");
    badgeGroup.append(attachTrustTrigger(spBadge, "sponsored"));
  }
  const featuredIds = Array.isArray(cfg?.featuredWorkerIds) ? cfg.featuredWorkerIds : [];
  const isFeatured = Boolean(workerKey && featuredIds.includes(workerKey));
  const isVerified = isWorkerOfficiallyVerified(worker);
  if (isFeatured) {
    card.classList.add("fx-has-sheen");
  }
  // Calm worker cards: cap top pills to Sponsored (if paid) + 1 highest trust pill.
  // Secondary badges remain accessible inside Worker Profile & Trust Popover.
  if (isFeatured) {
    const featuredBadge = document.createElement("span");
    featuredBadge.className = "worker-featured-badge";
    setTextContent(featuredBadge, "Top Trusted");
    badgeGroup.append(attachTrustTrigger(featuredBadge, "featured"));
  } else if (isVerified) {
    badgeGroup.append(attachTrustTrigger(badgeEl, "verified"));
  } else if (hasGenuineRating && parsedRating >= 4.7) {
    const topBadge = document.createElement("span");
    topBadge.className = "worker-top-rated-badge";
    setTextContent(topBadge, "Top Rated");
    badgeGroup.append(attachTrustTrigger(topBadge, "top_rated"));
  } else {
    badgeGroup.append(badgeEl);
  }

  identity.append(name, service, badgeGroup);
  top.append(avatar, identity);

  metadata.className = "worker-meta";
  setTextContent(district, worker.district);
  rating.className = hasGenuineRating ? "worker-rating-pill" : "worker-rating-pill is-unrated";
  let ratingDisplay;
  if (hasGenuineRating) {
    const baseLabel = `${parsedRating.toFixed(1)} ★ (${vwCount} Verified Work)`;
    ratingDisplay = uvCount > 0 ? `${baseLabel} · ${uvCount} Unverified` : baseLabel;
  } else {
    ratingDisplay = uvCount > 0
      ? `No verified ratings yet · ${uvCount} Unverified`
      : "No ratings yet";
  }
  setTextContent(rating, ratingDisplay);
  metadata.append(district, rating);
  if (worker.availability && String(worker.availability).trim()) {
    availability.className = "availability";
    availabilityIcon.setAttribute("aria-hidden", "true");
    setTextContent(availability, String(worker.availability).trim());
    availability.prepend(availabilityIcon);
    metadata.append(availability);
  }
  if (worker.experience && String(worker.experience).trim()) {
    setTextContent(experience, String(worker.experience).trim());
    metadata.append(experience);
  }

  const startingRateLabel = formatStartingRate(worker);
  if (startingRateLabel) {
    const rateBadge = document.createElement("span");
    rateBadge.className = "worker-rate-badge";
    setTextContent(rateBadge, startingRateLabel);
    metadata.append(rateBadge);
  }

  actions.className = "worker-actions";
  profileButton.className = "button subtle";
  profileButton.type = "button";
  profileButton.dataset.profile = String(worker.id);
  profileButton.textContent = "View Profile";
  requestButton.className = "button primary";
  requestButton.type = "button";
  requestButton.dataset.requestWorker = String(worker.id);
  const serviceDisabled = worker.service && !isServiceCurrentlyEnabled(worker.service, cfg);
  const districtDisabled = worker.district && !isDistrictCurrentlyEnabled(worker.district, cfg);
  const requestsPaused = cfg.newRequestsEnabled === false;
  if (requestsPaused || serviceDisabled || districtDisabled) {
    requestButton.textContent = requestsPaused ? "Requests Paused" : "Currently Unavailable";
    requestButton.title = requestsPaused
      ? cfg.newRequestsPauseMessage
      : serviceDisabled
        ? `${worker.service} is currently unavailable`
        : `${worker.district} is currently unavailable`;
  } else {
    requestButton.textContent = "Request help";
  }
  const compareBtn = document.createElement("button");
  compareBtn.type = "button";
  const inCompare = workerKey && getCompareIds().includes(workerKey);
  compareBtn.className = `p6-compare-toggle${inCompare ? " active" : ""}`;
  compareBtn.dataset.compareWorker = workerKey;
  compareBtn.setAttribute("aria-pressed", inCompare ? "true" : "false");
  setTextContent(compareBtn, inCompare ? "✓ Comparing" : "+ Compare");
  actions.append(profileButton, requestButton, compareBtn);
  card.append(top, metadata, actions);
  return card;
}

export function initializeSearch({ showToast } = {}) {
  const searchForm = document.getElementById("searchForm");
  const searchPanel = document.querySelector(".search-panel");
  const results = document.getElementById("results");
  const feedback = document.getElementById("searchFeedback");
  const serviceFilter = document.getElementById("serviceFilter");
  const districtFilter = document.getElementById("districtFilter");
  const keywordInput = document.getElementById("keyword");
  let activeAreaChip = "";
  let searchTimer = null;

  function syncCategoryTiles() {
    const currentVal = (serviceFilter?.value || "").trim().toLowerCase();
    document.querySelectorAll("[data-p7-trade]").forEach((btn) => {
      const val = (btn.getAttribute("data-p7-trade") || "").trim().toLowerCase();
      const active = val === currentVal;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });
  }

  function syncAreaChipsUi() {
    const norm = activeAreaChip.trim().toLowerCase();
    document.querySelectorAll("[data-p7-area]").forEach((btn) => {
      const val = (btn.getAttribute("data-p7-area") || "").trim().toLowerCase();
      const active = Boolean(norm && val === norm);
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });
  }

  if (!searchForm || !results) return;

  function renderLoading() {
    results.setAttribute("aria-busy", "true");
    if (feedback) {
      setTextContent(feedback, "Loading verified professionals...");
    }
    const skels = [];
    for (let i = 0; i < 4; i++) {
      const card = document.createElement("div");
      card.className = "p6-skeleton-card";
      card.setAttribute("aria-hidden", "true");
      const row = document.createElement("div");
      row.className = "p6-skel-row";
      const circ = document.createElement("div");
      circ.className = "p6-skel-circle";
      const col = document.createElement("div");
      col.className = "p6-skel-line w-65";
      row.append(circ, col);
      const l1 = document.createElement("div");
      l1.className = "p6-skel-line w-85";
      const l2 = document.createElement("div");
      l2.className = "p6-skel-line w-40";
      const btn = document.createElement("div");
      btn.className = "p6-skel-btn";
      card.append(row, l1, l2, btn);
      skels.push(card);
    }
    results.replaceChildren(...skels);
  }

  function renderPrompt() {
    results.setAttribute("aria-busy", "false");
    updateLivePulse();
    const promptState = document.createElement("div");
    promptState.className = "search-prompt-state";
    promptState.setAttribute("role", "status");

    const icon = document.createElement("div");
    icon.className = "search-prompt-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.appendChild(createIcon("search", "p7-icon-lg"));

    const heading = document.createElement("h3");
    heading.setAttribute("data-i18n", "search.promptTitle");
    setTextContent(heading, t("search.promptTitle"));

    const message = document.createElement("p");
    message.setAttribute("data-i18n", "search.promptBody");
    setTextContent(message, t("search.promptBody"));

    promptState.append(icon, heading, message);
    results.replaceChildren(promptState);
  }

  function hasActiveSearch() {
    const service = serviceFilter?.value?.trim() || "";
    const district = districtFilter?.value?.trim() || "";
    const keyword = keywordInput?.value?.trim() || "";
    return Boolean(service || district || keyword || activeAreaChip);
  }

  function renderError(err) {
    results.setAttribute("aria-busy", "false");
    if (feedback) {
      setTextContent(feedback, "We couldn’t load professionals. Try again.");
    }
    const errorState = document.createElement("div");
    errorState.className = "search-error-state";
    errorState.setAttribute("role", "alert");
    const icon = document.createElement("div");
    icon.className = "search-error-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.appendChild(createIcon("alert", "p7-icon-lg"));
    const heading = document.createElement("h3");
    setTextContent(heading, "We couldn’t load professionals.");
    const message = document.createElement("p");
    setTextContent(message, "Please check your connection and try again.");
    const retryButton = document.createElement("button");
    retryButton.className = "button primary search-retry-button";
    retryButton.type = "button";
    retryButton.dataset.searchRetry = "";
    setTextContent(retryButton, "Try again");
    errorState.append(icon, heading, message, retryButton);
    results.replaceChildren(errorState);
  }

  function buildSponsorActionLinks(ad, compact = false) {
    const row = document.createElement("div");
    row.className = compact ? "sponsor-actions-row is-compact" : "sponsor-actions-row";
    const fireClick = () => { recordSponsorClick(ad.id).catch(() => {}); };

    if (ad.couponCode) {
      const couponBtn = document.createElement("button");
      couponBtn.type = "button";
      couponBtn.className = "sponsor-coupon-btn";
      setTextContent(couponBtn, `Code: ${ad.couponCode}`);
      couponBtn.title = "Copy coupon code";
      couponBtn.addEventListener("click", async () => {
        const ok = await copyTextSafely(ad.couponCode);
        setTextContent(couponBtn, ok ? `Copied ${ad.couponCode}!` : ad.couponCode);
        setTimeout(() => setTextContent(couponBtn, `Code: ${ad.couponCode}`), 1800);
      });
      row.appendChild(couponBtn);
    }

    if (ad.whatsapp) {
      const wa = document.createElement("a");
      wa.className = "button primary sponsor-cta-btn";
      wa.href = `https://wa.me/${ad.whatsapp}?text=${encodeURIComponent(`Hi ${ad.title}, saw your offer on JKFixHub!`)}`;
      wa.target = "_blank";
      wa.rel = "noopener noreferrer";
      setTextContent(wa, compact ? "WhatsApp" : (ad.ctaLabel || "WhatsApp"));
      wa.addEventListener("click", fireClick);
      row.appendChild(wa);
    }

    if (ad.callNumber) {
      const tel = document.createElement("a");
      tel.className = "button subtle sponsor-cta-btn";
      tel.href = `tel:+${ad.callNumber.replace(/^\+/, "")}`;
      setTextContent(tel, "Call");
      tel.addEventListener("click", fireClick);
      row.appendChild(tel);
    }

    if (ad.mapUrl && /^https:\/\//i.test(ad.mapUrl)) {
      const mapA = document.createElement("a");
      mapA.className = "button subtle sponsor-cta-btn";
      mapA.href = ad.mapUrl;
      mapA.target = "_blank";
      mapA.rel = "noopener noreferrer";
      setTextContent(mapA, ad.whatsapp ? "Map" : (ad.ctaLabel || "View Offer"));
      mapA.addEventListener("click", fireClick);
      row.appendChild(mapA);
    }
    return row;
  }

  function renderPartnerStrip() {
    const strip = document.getElementById("partnerSponsorStrip");
    if (!strip) return;
    const cfg = getCachedPlatformConfig();
    const matches = getMatchingSponsors(cfg, {
      service: serviceFilter?.value || "",
      district: districtFilter?.value || "",
      placement: "strip"
    });
    strip.replaceChildren();
    if (matches.length === 0) {
      strip.hidden = true;
      return;
    }
    const ad = matches[0];
    strip.hidden = false;
    const left = document.createElement("div");
    left.className = "partner-strip-info";
    const lbl = document.createElement("span");
    lbl.className = "worker-sponsored-badge";
    setTextContent(lbl, ad.isStoreOfWeek ? "Store of the Week" : "Local Partner");
    const title = document.createElement("strong");
    setTextContent(title, ad.title);
    left.append(lbl, title);
    if (ad.tagline) {
      const tag = document.createElement("span");
      tag.className = "partner-strip-tagline";
      setTextContent(tag, ad.tagline);
      left.appendChild(tag);
    }
    strip.append(left, buildSponsorActionLinks(ad, true));
  }

  function buildSponsorGridCard(ad) {
    const card = document.createElement("article");
    card.className = "worker-card sponsor-grid-card";
    card.dataset.sponsorId = ad.id;
    const badgeRow = document.createElement("div");
    badgeRow.className = "worker-card-badges";
    const badge = document.createElement("span");
    badge.className = "worker-sponsored-badge";
    setTextContent(badge, ad.isStoreOfWeek ? "Sponsored Partner · Store of the Week" : "Sponsored Partner");
    badgeRow.appendChild(badge);
    const title = document.createElement("h3");
    setTextContent(title, ad.title);
    card.append(badgeRow, title);
    if (ad.tagline) {
      const p = document.createElement("p");
      p.className = "sponsor-card-tagline";
      setTextContent(p, ad.tagline);
      card.appendChild(p);
    }
    card.appendChild(buildSponsorActionLinks(ad, false));
    return card;
  }

  function updateLivePulse() {
    const dot = document.getElementById("livePulseDot");
    const all = getWorkers().filter((w) => w.status !== "suspended" && w.status !== "rejected");
    const dist = districtFilter?.value || "";
    const scoped = dist ? all.filter((w) => w.district === dist) : all;
    if (dot) dot.hidden = all.length === 0;
    if (feedback && !hasActiveSearch()) {
      setTextContent(
        feedback,
        all.length > 0
          ? `${scoped.length} worker${scoped.length === 1 ? "" : "s"} ${dist ? `in ${dist}` : "across J&K"} · search or pick a trade`
          : "Search or pick a trade to view helpers near you"
      );
    }
  }

  function saveRecentSearch() {
    const svc = serviceFilter?.value || "";
    const dist = districtFilter?.value || "";
    const kw = keywordInput?.value.trim() || "";
    if (!svc && !dist && !kw) return;
    try {
      const key = "jkfixhub_recent_searches";
      const prev = JSON.parse(localStorage.getItem(key) || "[]");
      const entry = { svc, dist, kw };
      const sig = `${svc}|${dist}|${kw.toLowerCase()}`;
      const next = [entry, ...(Array.isArray(prev) ? prev : []).filter((p) => `${p.svc || ""}|${p.dist || ""}|${String(p.kw || "").toLowerCase()}` !== sig)].slice(0, 3);
      localStorage.setItem(key, JSON.stringify(next));
      renderRecentSearches();
    } catch (_) {}
  }

  function renderRecentSearches() {
    const row = document.getElementById("recentSearchesRow");
    if (!row) return;
    row.replaceChildren();
    let recents = [];
    let lastBooked = null;
    try {
      recents = JSON.parse(localStorage.getItem("jkfixhub_recent_searches") || "[]");
      lastBooked = JSON.parse(localStorage.getItem("jkfixhub_last_booked_worker") || "null");
    } catch (_) {}
    if ((!Array.isArray(recents) || recents.length === 0) && !lastBooked?.uid) {
      row.hidden = true;
      return;
    }
    row.hidden = false;
    row.appendChild(Object.assign(document.createElement("span"), { className: "fx-recent-label", textContent: "Quick:" }));
    if (lastBooked?.uid && lastBooked?.name) {
      const rebookBtn = document.createElement("button");
      rebookBtn.type = "button";
      rebookBtn.className = "fx-chip-btn is-rebook";
      setTextContent(rebookBtn, `↻ Rebook ${lastBooked.name}`);
      rebookBtn.addEventListener("click", () => {
        const target = new URL("./", window.location.href);
        target.search = `?worker=${encodeURIComponent(String(lastBooked.uid))}`;
        window.location.href = target.toString();
      });
      row.appendChild(rebookBtn);
    }
    const maxRecent = lastBooked?.uid && lastBooked?.name ? 2 : 3;
    if (Array.isArray(recents)) {
      recents.slice(0, maxRecent).forEach((item) => {
        const label = [item.svc, item.dist, item.kw].filter(Boolean).join(" · ");
        if (!label) return;
        const b = document.createElement("button");
        b.type = "button";
        b.className = "fx-chip-btn";
        setTextContent(b, label);
        b.addEventListener("click", () => {
          if (serviceFilter) serviceFilter.value = item.svc || "";
          if (districtFilter) { districtFilter.dataset.userTouched = "true"; districtFilter.value = item.dist || ""; }
          if (keywordInput) keywordInput.value = item.kw || "";
          syncKeywordClearBtn();
          renderResults(getMatchingWorkers());
        });
        row.appendChild(b);
      });
    }
    const clr = document.createElement("button");
    clr.type = "button";
    clr.className = "fx-chip-clear";
    clr.id = "clearRecentSearchesBtn";
    setTextContent(clr, "× Clear");
    clr.addEventListener("click", () => {
      try {
        localStorage.removeItem("jkfixhub_recent_searches");
        localStorage.removeItem("jkfixhub_last_booked_worker");
      } catch (_) {}
      row.hidden = true;
      row.replaceChildren();
    });
    row.appendChild(clr);
  }

  function renderResults(matchingWorkers) {
    results.setAttribute("aria-busy", "false");
    renderPartnerStrip();
    updateLivePulse();
    renderRecentSearches();
    if (matchingWorkers && matchingWorkers.length > 0) {
      const cards = matchingWorkers.map((w, idx) => {
        const el = buildWorkerCard(w);
        el.classList.add(`fx-stagger-${(idx % 4) + 1}`);
        return el;
      });
      const gridSponsors = getMatchingSponsors(getCachedPlatformConfig(), {
        service: serviceFilter?.value || "",
        district: districtFilter?.value || "",
        placement: "grid"
      });
      if (gridSponsors.length > 0) {
        const spCard = buildSponsorGridCard(gridSponsors[0]);
        const insertIdx = cards.length >= 6 ? 6 : (cards.length >= 3 ? 3 : cards.length);
        cards.splice(insertIdx, 0, spCard);
      }
      if (workerPageHasMore) {
        const moreWrap = document.createElement("div");
        moreWrap.className = "pagination-bar";
        const moreBtn = document.createElement("button");
        moreBtn.type = "button";
        moreBtn.id = "searchLoadMoreWorkersBtn";
        moreBtn.className = "button subtle";
        moreBtn.disabled = workerPageLoadingMore;
        setTextContent(moreBtn, workerPageLoadingMore ? "Loading more..." : "Load more professionals");
        moreBtn.addEventListener("click", () => loadMoreWorkers());
        moreWrap.appendChild(moreBtn);
        cards.push(moreWrap);
      }
      results.replaceChildren(...cards);
      results.setAttribute("aria-busy", "false");
      initScrollReveals(results);
      refreshCompareUi();
      if (feedback) {
        const count = matchingWorkers.length;
        const dist = districtFilter?.value || "";
        const svc = serviceFilter?.value || "";
        const whereTxt = dist ? ` in ${dist}` : "";
        const tradeTxt = svc ? ` · ${svc}` : "";
        const moreTxt = workerPageHasMore ? "+" : "";
        setTextContent(feedback, `${count}${moreTxt} worker${count === 1 ? "" : "s"}${whereTxt}${tradeTxt}`);
      }
      return;
    }

    const allWorkers = getWorkers();
    const emptyState = document.createElement("div");
    const heading = document.createElement("h3");
    const message = document.createElement("p");

    emptyState.className = "empty-state";
    emptyState.setAttribute("role", "status");

    const emptyIcon = document.createElement("div");
    emptyIcon.className = "p7-empty-icon";
    emptyIcon.setAttribute("aria-hidden", "true");
    emptyIcon.appendChild(createIcon("users", "p7-icon-lg"));

    const buildShareInviteBtn = () => {
      const shareBtn = document.createElement("button");
      shareBtn.className = "button subtle";
      shareBtn.type = "button";
      shareBtn.dataset.p7ShareInvite = "";
      shareBtn.append(createIcon("share", "p7-icon-sm"));
      const sp = document.createElement("span");
      sp.setAttribute("data-i18n", "empty.shareInvite");
      setTextContent(sp, t("empty.shareInvite"));
      shareBtn.appendChild(sp);
      shareBtn.addEventListener("click", async () => {
        const inviteUrl = "https://waniuxair72-ship-it.github.io/JKFixHub/";
        const shareText = "Trusted local technicians in J&K can join JKFixHub — direct bookings, zero commission.";
        if (navigator.share) {
          try {
            await navigator.share({ title: "Join JKFixHub", text: shareText, url: inviteUrl });
            return;
          } catch (_) {}
        }
        const ok = await copyTextSafely(`${shareText} ${inviteUrl}`);
        if (showToast) showToast(ok ? "Invite link copied!" : inviteUrl);
      });
      return shareBtn;
    };

    if (allWorkers.length === 0) {
      // Platform-wide zero verified workers registered
      heading.setAttribute("data-i18n", "empty.title");
      setTextContent(heading, t("empty.title"));
      message.setAttribute("data-i18n", "empty.body");
      setTextContent(message, t("empty.body"));
      const rescue = document.createElement("div");
      rescue.className = "fx-rescue-actions";
      const joinButton = document.createElement("button");
      joinButton.className = "button primary";
      joinButton.type = "button";
      joinButton.dataset.jkAction = "join-worker";
      joinButton.setAttribute("data-i18n", "empty.joinWorker");
      setTextContent(joinButton, t("empty.joinWorker"));
      rescue.append(joinButton, buildShareInviteBtn());
      emptyState.append(emptyIcon, heading, message, rescue);
      if (feedback) {
        setTextContent(feedback, "No verified professionals found");
      }
    } else {
      // Filters active but no workers match — Honest Small-Pilot Empty State + Rescue
      const curSvc = serviceFilter?.value || "";
      const curDist = districtFilter?.value || "";
      heading.setAttribute("data-i18n", "empty.title");
      setTextContent(heading, t("empty.title"));
      message.setAttribute("data-i18n", "empty.body");
      setTextContent(message, t("empty.body"));
      const rescue = document.createElement("div");
      rescue.className = "fx-rescue-actions";
      if (curDist) {
        const allInDist = document.createElement("button");
        allInDist.className = "button primary";
        allInDist.type = "button";
        allInDist.setAttribute("data-i18n", "empty.showAllTrades");
        setTextContent(allInDist, t("empty.showAllTrades"));
        allInDist.addEventListener("click", () => {
          if (serviceFilter) serviceFilter.value = "";
          if (keywordInput) keywordInput.value = "";
          syncCategoryTiles();
          syncKeywordClearBtn();
          renderResults(getMatchingWorkers());
        });
        rescue.appendChild(allInDist);
      }
      if (curSvc) {
        const allDists = document.createElement("button");
        allDists.className = "button subtle";
        allDists.type = "button";
        allDists.setAttribute("data-i18n", "empty.allDistricts");
        setTextContent(allDists, t("empty.allDistricts"));
        allDists.addEventListener("click", () => {
          if (districtFilter) { districtFilter.dataset.userTouched = "true"; districtFilter.value = ""; }
          if (keywordInput) keywordInput.value = "";
          activeAreaChip = "";
          syncAreaChipsUi();
          syncKeywordClearBtn();
          syncFiltersBadge();
          renderResults(getMatchingWorkers());
        });
        rescue.appendChild(allDists);
      }
      const clearButton = document.createElement("button");
      clearButton.className = "button subtle";
      clearButton.type = "button";
      clearButton.dataset.clearFilters = "";
      clearButton.setAttribute("data-i18n", "empty.reset");
      setTextContent(clearButton, t("empty.reset"));
      const joinLink = document.createElement("button");
      joinLink.className = "button subtle";
      joinLink.type = "button";
      joinLink.dataset.jkAction = "join-worker";
      joinLink.setAttribute("data-i18n", "empty.joinWorker");
      setTextContent(joinLink, t("empty.joinWorker"));
      rescue.append(clearButton, buildShareInviteBtn(), joinLink);
      emptyState.append(emptyIcon, heading, message, rescue);
      if (feedback) {
        setTextContent(feedback, "No workers found matching your criteria");
      }
    }

    results.replaceChildren(emptyState);
  }

  function getMatchingWorkers() {
    const service = serviceFilter?.value || "";
    const district = districtFilter?.value || "";
    const keyword = keywordInput?.value.trim().toLowerCase() || "";
    const terms = keyword.split(/\s+/).filter(Boolean);
    const urgentBtn = document.getElementById("searchUrgentToggle");
    const urgentOnly = Boolean(urgentBtn && urgentBtn.getAttribute("aria-pressed") === "true");
    const cfg = getCachedPlatformConfig();
    const sponsoredMap = getActiveSponsoredWorkerMap(cfg);
    const featuredIds = Array.isArray(cfg?.featuredWorkerIds) ? cfg.featuredWorkerIds : [];

    const areaNorm = activeAreaChip.trim().toLowerCase();
    const matched = getWorkers()
      .filter((worker) => {
        if (service && !workerMatchesService(worker, service)) return false;
        if (district && worker.district !== district) return false;
        const searchableText = (terms.length || areaNorm) ? getSearchableText(worker) : "";
        if (areaNorm) {
          const areaTokens = areaNorm === "shopian town" ? ["shopian town", "main town", "shopian"] : [areaNorm];
          const matchesArea = areaTokens.some((tok) => searchableText.includes(tok));
          if (!matchesArea) return false;
        }
        if (!terms.length) return true;
        return terms.every((term) => searchableText.includes(term));
      });

    const pool = urgentOnly
      ? (matched.some((w) => w.availability === "Available") ? matched.filter((w) => w.availability === "Available") : matched)
      : matched;

    const decorated = pool.map((w) => {
      const key = String(w.workerUid || w.uid || w.id || "");
      return { ...w, _sponsoredSlot: sponsoredMap.get(key) || null };
    });

    const sortMode = document.getElementById("searchSortSelect")?.value || "best";
    const getNumericRate = (w) => {
      if (w.startingRateType === "free_estimate") return 0;
      if ((w.startingRateType === "visit_fee" || w.startingRateType === "starting_at") && Number(w.startingRateAmount) > 0) {
        return Number(w.startingRateAmount);
      }
      return Number.POSITIVE_INFINITY;
    };

    decorated.sort((first, second) => {
      const aSp = Boolean(first._sponsoredSlot);
      const bSp = Boolean(second._sponsoredSlot);
      if (aSp !== bSp) return aSp ? -1 : 1;

      if (sortMode === "lowest_rate") {
        const rateDiff = getNumericRate(first) - getNumericRate(second);
        if (rateDiff) return rateDiff;
      }

      if (sortMode === "top_rated") {
        const fc = typeof first.reviewCount === "number" ? first.reviewCount : 0;
        const sc = typeof second.reviewCount === "number" ? second.reviewCount : 0;
        const fr = (fc > 0 && Number(first.rating) >= 1 && Number(first.rating) <= 5) ? Number(first.rating) : 0;
        const sr = (sc > 0 && Number(second.rating) >= 1 && Number(second.rating) <= 5) ? Number(second.rating) : 0;
        if (sr - fr) return sr - fr;
      }

      const firstIdx = featuredIds.indexOf(String(first.workerUid || first.uid || first.id || ""));
      const secondIdx = featuredIds.indexOf(String(second.workerUid || second.uid || second.id || ""));
      const firstPinned = firstIdx !== -1;
      const secondPinned = secondIdx !== -1;
      if (firstPinned !== secondPinned) return firstPinned ? -1 : 1;
      if (firstPinned && secondPinned && firstIdx !== secondIdx) return firstIdx - secondIdx;

      const availabilityDifference =
        Number(second.availability === "Available") - Number(first.availability === "Available");
      if (availabilityDifference) return availabilityDifference;

      const firstCount = typeof first.reviewCount === "number" ? first.reviewCount : 0;
      const secondCount = typeof second.reviewCount === "number" ? second.reviewCount : 0;
      const firstEffectiveRating = (firstCount > 0 && Number(first.rating) >= 1 && Number(first.rating) <= 5) ? Number(first.rating) : 0;
      const secondEffectiveRating = (secondCount > 0 && Number(second.rating) >= 1 && Number(second.rating) <= 5) ? Number(second.rating) : 0;
      const ratingDifference = secondEffectiveRating - firstEffectiveRating;
      if (ratingDifference) return ratingDifference;

      const relevanceDifference =
        getRelevance(second, keyword) - getRelevance(first, keyword);
      if (relevanceDifference) return relevanceDifference;

      return String(first.id).localeCompare(String(second.id));
    });

    let sponsoredShown = 0;
    return decorated.map((w) => {
      if (w._sponsoredSlot) {
        if (sponsoredShown < MAX_SPONSORED_VISIBLE) {
          sponsoredShown++;
          return w;
        }
        return { ...w, _sponsoredSlot: null };
      }
      return w;
    });
  }

  const refreshCompareUi = () => {
    const allW = getWorkers();
    const selSet = new Set(getCompareIds());
    results.querySelectorAll("[data-compare-worker]").forEach((btn) => {
      const on = selSet.has(btn.dataset.compareWorker);
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
      setTextContent(btn, on ? "✓ Comparing" : "+ Compare");
    });
    syncCompareTray(allW, {
      onClear: () => {
        results.querySelectorAll("[data-compare-worker]").forEach((btn) => {
          btn.classList.remove("active");
          btn.setAttribute("aria-pressed", "false");
          setTextContent(btn, "+ Compare");
        });
      },
      onOpenCompare: (ids) => {
        const picked = ids.map((id) => allW.find((w) => String(w.workerUid || w.uid || w.id || "") === id)).filter(Boolean);
        const modal = document.getElementById("compareModal");
        const body = document.getElementById("compareModalBody");
        if (!modal || !body || picked.length < 2) return;
        const cfg = getCachedPlatformConfig();
        body.replaceChildren(
          buildCompareSheetNode(picked, {
            featuredIds: Array.isArray(cfg?.featuredWorkerIds) ? cfg.featuredWorkerIds : [],
            sponsoredMap: getActiveSponsoredWorkerMap(cfg),
            onViewProfile: (w) => {
              modal.classList.remove("open");
              modal.setAttribute("aria-hidden", "true");
              document.body.classList.remove("modal-open");
              results.querySelector(`[data-profile="${w.id}"]`)?.click();
            },
            onRequestWorker: (w) => {
              modal.classList.remove("open");
              modal.setAttribute("aria-hidden", "true");
              document.body.classList.remove("modal-open");
              results.querySelector(`[data-request-worker="${w.id}"]`)?.click();
            }
          })
        );
        modal.classList.add("open");
        modal.setAttribute("aria-hidden", "false");
        document.body.classList.add("modal-open");
      }
    });
  };

  let smartMatchTimer = null;
  function updateSmartMatchSuggestion() {
    const bar = document.getElementById("smartMatchBar");
    if (!bar) return;
    const raw = keywordInput?.value || "";
    const match = matchProblemToTrade(raw, getWorkers());
    bar.replaceChildren();
    if (!match || !isServiceCurrentlyEnabled(match.filterVal, getCachedPlatformConfig())) {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    const text = document.createElement("span");
    const strong = document.createElement("strong");
    setTextContent(strong, match.trade);
    const compactRate = String(match.rateRangeHint || "").replace(/\s*–\s*/g, "–");
    text.append(
      document.createTextNode("Matched: "),
      strong,
      document.createTextNode(`${match.urgent ? " · Urgent" : ""} · Est. ${compactRate}`)
    );

    const acts = document.createElement("div");
    acts.className = "p6-smart-match-actions";
    const applyBtn = Object.assign(document.createElement("button"), {
      type: "button",
      id: "p6ApplySmartMatchBtn",
      className: "button primary",
      textContent: "Apply"
    });
    applyBtn.addEventListener("click", () => {
      if (serviceFilter) {
        const opt = Array.from(serviceFilter.options).find(
          (o) => o.value.toLowerCase() === match.filterVal.toLowerCase() || areServicesEquivalent(o.value, match.filterVal)
        );
        serviceFilter.value = opt ? opt.value : match.filterVal;
      }
      if (match.urgent) {
        const uBtn = document.getElementById("searchUrgentToggle");
        if (uBtn) {
          uBtn.setAttribute("aria-pressed", "true");
          uBtn.classList.add("active");
        }
      }
      if (keywordInput) keywordInput.value = "";
      syncCategoryTiles();
      syncKeywordClearBtn();
      syncFiltersBadge();
      bar.hidden = true;
      renderResults(getMatchingWorkers());
    });

    acts.append(applyBtn);
    bar.append(text, acts);
  }

  const keywordClearBtn = document.getElementById("keywordClearBtn");
  const filtersToggle = document.getElementById("searchFiltersToggle");
  const filtersDrawer = document.getElementById("searchFiltersDrawer");
  const filtersCount = document.getElementById("searchFiltersCount");
  const sortSelect = document.getElementById("searchSortSelect");

  function syncKeywordClearBtn() {
    if (keywordClearBtn) {
      keywordClearBtn.hidden = !(keywordInput && keywordInput.value.length > 0);
    }
  }

  function syncFiltersBadge() {
    let active = 0;
    const uBtn = document.getElementById("searchUrgentToggle");
    if (uBtn && uBtn.getAttribute("aria-pressed") === "true") active++;
    if (sortSelect && sortSelect.value !== "best") active++;
    if (activeAreaChip) active++;
    if (filtersCount) {
      filtersCount.textContent = String(active);
      filtersCount.hidden = active === 0;
    }
    if (filtersToggle) {
      filtersToggle.classList.toggle("has-active", active > 0);
    }
  }

  keywordClearBtn?.addEventListener("click", () => {
    if (keywordInput) {
      keywordInput.value = "";
      keywordInput.focus();
    }
    syncKeywordClearBtn();
    const bar = document.getElementById("smartMatchBar");
    if (bar) { bar.hidden = true; bar.replaceChildren(); }
    updateResults();
  });

  filtersToggle?.addEventListener("click", () => {
    if (!filtersDrawer) return;
    const open = filtersDrawer.hidden;
    filtersDrawer.hidden = !open;
    filtersToggle.setAttribute("aria-expanded", open ? "true" : "false");
  });

  sortSelect?.addEventListener("change", () => {
    syncFiltersBadge();
    if (hasActiveSearch()) renderResults(getMatchingWorkers());
  });

  keywordInput?.addEventListener("input", () => {
    syncKeywordClearBtn();
    window.clearTimeout(smartMatchTimer);
    smartMatchTimer = window.setTimeout(updateSmartMatchSuggestion, 150);
  });

  results.addEventListener("click", (ev) => {
    const t = ev.target;
    if (!(t instanceof Element)) return;
    const cmpBtn = t.closest("[data-compare-worker]");
    if (!cmpBtn) return;
    ev.stopPropagation();
    toggleCompareId(cmpBtn.dataset.compareWorker, { showToast });
    refreshCompareUi();
  });

  function updateResults() {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      if (hasActiveSearch() || userSubmittedSearch) {
        renderResults(getMatchingWorkers());
      } else {
        renderPrompt();
      }
    }, 120);
  }

  function clearFilters() {
    userSubmittedSearch = false;
    if (serviceFilter) serviceFilter.value = "";
    if (districtFilter) {
      districtFilter.dataset.userTouched = "true";
      districtFilter.value = "";
    }
    if (keywordInput) keywordInput.value = "";
    activeAreaChip = "";
    const uBtn = document.getElementById("searchUrgentToggle");
    if (uBtn) {
      uBtn.setAttribute("aria-pressed", "false");
      uBtn.classList.remove("active");
    }
    if (sortSelect) sortSelect.value = "best";
    const bar = document.getElementById("smartMatchBar");
    if (bar) { bar.hidden = true; bar.replaceChildren(); }
    syncCategoryTiles();
    syncAreaChipsUi();
    syncKeywordClearBtn();
    syncFiltersBadge();
    renderPrompt();
  }

  let userSubmittedSearch = false;

  searchForm.addEventListener("submit", (event) => {
    event.preventDefault();
    window.clearTimeout(searchTimer);
    userSubmittedSearch = true;
    if (hasActiveSearch()) saveRecentSearch();
    renderResults(getMatchingWorkers());
  });

  serviceFilter?.addEventListener("change", () => {
    syncCategoryTiles();
    updateResults();
  });
  districtFilter?.addEventListener("change", () => {
    if (districtFilter) districtFilter.dataset.userTouched = "true";
    fetchLiveWorkers({ forceRefresh: false });
  });

  // 1-Tap Category Icon Grid (synced across Home + Search views)
  document.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const tile = target.closest("[data-p7-trade]");
    if (!tile) return;

    const tradeVal = tile.getAttribute("data-p7-trade") || "";
    const fromHome = Boolean(tile.closest("#homeView"));
    if (serviceFilter) {
      serviceFilter.value = tradeVal;
    }
    syncCategoryTiles();
    if (fromHome) {
      setView("search");
      if (window.location.hash !== "#find-worker") {
        if (typeof history.replaceState === "function") {
          history.replaceState(null, "", "#find-worker");
        } else {
          window.location.hash = "#find-worker";
        }
      }
    }
    if (hasActiveSearch()) {
      renderResults(getMatchingWorkers());
    } else {
      renderResults(getWorkers());
    }
    if (fromHome) {
      document.getElementById("results")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  });

  // Shopian Local Area Quick Chips (inside collapsed Filters drawer)
  document.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const chip = target.closest("[data-p7-area]");
    if (!chip) return;

    const clickedArea = chip.getAttribute("data-p7-area") || "";
    if (activeAreaChip.toLowerCase() === clickedArea.toLowerCase()) {
      activeAreaChip = "";
    } else {
      activeAreaChip = clickedArea;
      if (districtFilter && !districtFilter.value) {
        districtFilter.dataset.userTouched = "true";
        districtFilter.value = "Shopian";
      }
    }
    syncAreaChipsUi();
    syncFiltersBadge();
    if (hasActiveSearch()) {
      renderResults(getMatchingWorkers());
    } else {
      renderPrompt();
    }
  });
  keywordInput?.addEventListener("input", updateResults);
  document.getElementById("searchUrgentToggle")?.addEventListener("click", (e) => {
    const btn = e.currentTarget;
    const next = btn.getAttribute("aria-pressed") !== "true";
    btn.setAttribute("aria-pressed", next ? "true" : "false");
    btn.classList.toggle("active", next);
    syncFiltersBadge();
    if (hasActiveSearch()) renderResults(getMatchingWorkers());
  });

  searchPanel?.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    if (target.closest("[data-clear-filters]")) {
      window.clearTimeout(searchTimer);
      clearFilters();
    }

    if (target.closest("[data-search-retry]")) {
      window.clearTimeout(searchTimer);
      fetchLiveWorkers({ forceRefresh: true }).catch(() => {});
    }
  });

  document.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    const serviceTrigger = target.closest("[data-service], [data-service-select]");
    if (!serviceTrigger) return;

    const rawService = serviceTrigger.dataset.service || serviceTrigger.dataset.serviceSelect;
    if (!rawService) return;

    const canonicalService = normalizeService(rawService);
    if (serviceFilter) {
      let optionFound = false;
      for (const option of serviceFilter.options) {
        if (
          option.value === canonicalService ||
          areServicesEquivalent(option.value, rawService) ||
          option.value.toLowerCase() === canonicalService.toLowerCase()
        ) {
          serviceFilter.value = option.value;
          optionFound = true;
          break;
        }
      }
      if (!optionFound) {
        serviceFilter.value = canonicalService;
      }
    }
    syncCategoryTiles();

    const workerSection = document.getElementById("find-worker");
    if (workerSection) workerSection.scrollIntoView({ behavior: "smooth" });
    if (showToast) showToast(`Service filtered: ${serviceFilter?.value || canonicalService}`);
    updateResults();
  });

  let discoveryRequestSeq = 0;
  let workerPageCursor = null;
  let workerPageHasMore = false;
  let workerPageLoadingMore = false;
  const DISCOVERY_PAGE_SIZE = 20;

  async function fetchLiveWorkers({ forceRefresh = false } = {}) {
    const seq = ++discoveryRequestSeq;
    workerPageCursor = null;
    workerPageHasMore = false;
    workerPageLoadingMore = false;
    if (results) results.setAttribute("aria-busy", "true");
    renderLoading();
    try {
      const selectedDistrict = districtFilter?.value || "";
      const page = await fetchPublicWorkersPage({
        district: selectedDistrict,
        pageSize: DISCOVERY_PAGE_SIZE,
        cursor: null,
        forceRefresh,
        throwOnError: true
      });
      if (seq !== discoveryRequestSeq) return [];
      const realWorkers = Array.isArray(page?.workers) ? page.workers : [];
      workerPageHasMore = Boolean(page?.hasMore);
      workerPageCursor = page?.nextCursor || null;
      setDiscoveredWorkers(realWorkers);
      if (results) results.setAttribute("aria-busy", "false");
      updateLivePulse();
      renderRecentSearches();
      if (hasActiveSearch() || userSubmittedSearch) {
        renderResults(getMatchingWorkers());
      } else {
        renderPrompt();
      }
      return realWorkers;
    } catch (err) {
      if (seq !== discoveryRequestSeq) return [];
      if (results) results.setAttribute("aria-busy", "false");
      console.warn("[JKFixHub Discovery] Real worker discovery notice:", err?.message || err);
      if (hasActiveSearch() || userSubmittedSearch) {
        renderError(err);
      } else {
        renderPrompt();
      }
      return [];
    }
  }

  async function loadMoreWorkers() {
    if (!workerPageHasMore || workerPageLoadingMore || !workerPageCursor) return;
    const seq = discoveryRequestSeq;
    workerPageLoadingMore = true;
    renderResults(getMatchingWorkers());
    try {
      const page = await fetchPublicWorkersPage({
        district: districtFilter?.value || "",
        pageSize: DISCOVERY_PAGE_SIZE,
        cursor: workerPageCursor,
        forceRefresh: false,
        throwOnError: true
      });
      if (seq !== discoveryRequestSeq) return;
      const existing = getWorkers();
      const seen = new Set(existing.map((w) => String(w.id)));
      const merged = [...existing];
      for (const w of page?.workers || []) {
        if (!seen.has(String(w.id))) {
          seen.add(String(w.id));
          merged.push(w);
        }
      }
      workerPageHasMore = Boolean(page?.hasMore);
      workerPageCursor = page?.nextCursor || null;
      setDiscoveredWorkers(merged);
      workerPageLoadingMore = false;
      renderResults(getMatchingWorkers());
    } catch (err) {
      if (seq !== discoveryRequestSeq) return;
      workerPageLoadingMore = false;
      renderResults(getMatchingWorkers());
      if (showToast) {
        showToast(navigator.onLine === false ? "You are offline. Reconnect to load more professionals." : "Could not load more professionals. Tap to retry.");
      }
    }
  }

  if (typeof window !== "undefined") {
    window.addEventListener("jkfixhub:ratings-updated", () => {
      if (hasActiveSearch() || results.querySelector(".worker-card")) {
        renderResults(getMatchingWorkers());
      }
    });
  }

  // Initial load
  renderLoading();
  const discoveryPromise = fetchLiveWorkers().catch(() => {});
  if (typeof window !== "undefined") {
    window.__searchDiscoveryPromise = discoveryPromise;
  }

  return {
    fetchLiveWorkers,
    renderResults,
    renderPrompt,
    getMatchingWorkers,
    discoveryPromise
  };
}
