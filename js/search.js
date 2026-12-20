import { getWorkers, setDiscoveredWorkers } from "./store.js";
import { getPublicWorkers } from "./firestore-service.js";
import {
  getCachedPlatformConfig,
  isServiceCurrentlyEnabled,
  isDistrictCurrentlyEnabled
} from "./platform-config.js";
import {
  setTextContent,
  workerMatchesService,
  normalizeService,
  areServicesEquivalent
} from "./security.js";
import { createVerifiedWorkerBadge } from "./badges.js";
import { isWorkerOfficiallyVerified } from "./membership-schema.js";
import { formatStartingRate } from "./worker-share.js";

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

  card.className = "worker-card";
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
  const featuredIds = Array.isArray(getCachedPlatformConfig()?.featuredWorkerIds)
    ? getCachedPlatformConfig().featuredWorkerIds
    : [];
  const workerKey = String(worker.workerUid || worker.uid || worker.id || "");
  if (workerKey && featuredIds.includes(workerKey)) {
    const featuredBadge = document.createElement("span");
    featuredBadge.className = "worker-featured-badge";
    setTextContent(featuredBadge, "Featured");
    badgeGroup.append(featuredBadge);
  }
  badgeGroup.append(badgeEl);
  if (!hasGenuineRating) {
    const newBadge = document.createElement("span");
    newBadge.className = "worker-new-badge";
    setTextContent(newBadge, "New Worker");
    badgeGroup.append(newBadge);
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
  availability.className = "availability";
  availabilityIcon.setAttribute("aria-hidden", "true");
  setTextContent(availability, worker.availability || "Available");
  availability.prepend(availabilityIcon);
  setTextContent(experience, worker.experience || "Experienced");
  metadata.append(district, rating, availability, experience);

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
  const cfg = getCachedPlatformConfig();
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
    requestButton.textContent = "Request Service";
  }
  actions.append(profileButton, requestButton);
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
  let searchTimer = null;

  if (!searchForm || !results) return;

  function renderLoading() {
    if (feedback) {
      setTextContent(feedback, "Loading verified professionals...");
    }
    const loadingState = document.createElement("div");
    loadingState.className = "search-loading";
    loadingState.setAttribute("role", "status");
    const spinner = document.createElement("div");
    spinner.className = "search-loading-spinner";
    spinner.setAttribute("aria-hidden", "true");
    const message = document.createElement("p");
    setTextContent(message, "Finding verified professionals across Jammu & Kashmir...");
    loadingState.append(spinner, message);
    results.replaceChildren(loadingState);
  }

  function renderPrompt() {
    if (feedback) {
      setTextContent(feedback, "Select a service to view verified specialists");
    }
    const promptState = document.createElement("div");
    promptState.className = "search-prompt-state";
    promptState.setAttribute("role", "status");

    const icon = document.createElement("div");
    icon.className = "search-prompt-icon";
    icon.setAttribute("aria-hidden", "true");
    setTextContent(icon, "🔍");

    const heading = document.createElement("h3");
    setTextContent(heading, "Select a service to find verified specialists");

    const message = document.createElement("p");
    setTextContent(message, "Choose a repair service from the dropdown above to view local professionals available in your district.");

    promptState.append(icon, heading, message);
    results.replaceChildren(promptState);
  }

  function hasActiveSearch() {
    const service = serviceFilter?.value?.trim() || "";
    const district = districtFilter?.value?.trim() || "";
    const keyword = keywordInput?.value?.trim() || "";
    return Boolean(service || district || keyword);
  }

  function renderError(err) {
    if (feedback) {
      setTextContent(feedback, "Unable to load verified professionals");
    }
    const errorState = document.createElement("div");
    errorState.className = "search-error-state";
    errorState.setAttribute("role", "alert");
    const icon = document.createElement("div");
    icon.className = "search-error-icon";
    icon.setAttribute("aria-hidden", "true");
    setTextContent(icon, "⚠️");
    const heading = document.createElement("h3");
    setTextContent(heading, "Unable to load verified professionals");
    const message = document.createElement("p");
    setTextContent(message, "Could not load worker directory from server. Please check your connection and try again.");
    const retryButton = document.createElement("button");
    retryButton.className = "button primary search-retry-button";
    retryButton.type = "button";
    retryButton.dataset.searchRetry = "";
    setTextContent(retryButton, "Retry Search");
    errorState.append(icon, heading, message, retryButton);
    results.replaceChildren(errorState);
  }

  function renderResults(matchingWorkers) {
    if (matchingWorkers && matchingWorkers.length > 0) {
      results.replaceChildren(...matchingWorkers.map(buildWorkerCard));
      if (feedback) {
        const count = matchingWorkers.length;
        setTextContent(feedback, `${count} verified professional${count === 1 ? "" : "s"} found`);
      }
      return;
    }

    const allWorkers = getWorkers();
    const emptyState = document.createElement("div");
    const heading = document.createElement("h3");
    const message = document.createElement("p");

    emptyState.className = "empty-state";
    emptyState.setAttribute("role", "status");

    if (allWorkers.length === 0) {
      // Platform-wide zero verified workers registered
      setTextContent(heading, "No verified professionals available");
      setTextContent(message, "There are currently no verified active professionals in the directory. Please check back soon or register as a worker.");
      const joinButton = document.createElement("button");
      joinButton.className = "button subtle";
      joinButton.type = "button";
      joinButton.dataset.jkAction = "join-worker";
      setTextContent(joinButton, "Join as a Worker");
      emptyState.append(heading, message, joinButton);
      if (feedback) {
        setTextContent(feedback, "No verified professionals found");
      }
    } else {
      // Filters active but no workers match
      setTextContent(heading, "No matching workers found");
      setTextContent(message, "Try changing your service, district, or search keyword.");
      const clearButton = document.createElement("button");
      clearButton.className = "button subtle";
      clearButton.type = "button";
      clearButton.dataset.clearFilters = "";
      setTextContent(clearButton, "Clear Filters");
      emptyState.append(heading, message, clearButton);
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

    return getWorkers()
      .filter((worker) => {
        if (service && !workerMatchesService(worker, service)) return false;
        if (district && worker.district !== district) return false;
        if (!terms.length) return true;
        const searchableText = getSearchableText(worker);
        return terms.every((term) => searchableText.includes(term));
      })
      .sort((first, second) => {
        const featuredIds = Array.isArray(getCachedPlatformConfig()?.featuredWorkerIds)
          ? getCachedPlatformConfig().featuredWorkerIds
          : [];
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
  }

  function updateResults() {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      if (hasActiveSearch()) {
        renderResults(getMatchingWorkers());
      } else {
        renderPrompt();
      }
    }, 120);
  }

  function clearFilters() {
    if (serviceFilter) serviceFilter.value = "";
    if (districtFilter) {
      districtFilter.dataset.userTouched = "true";
      districtFilter.value = "";
    }
    if (keywordInput) keywordInput.value = "";
    renderPrompt();
  }

  searchForm.addEventListener("submit", (event) => {
    event.preventDefault();
    window.clearTimeout(searchTimer);
    if (hasActiveSearch()) {
      renderResults(getMatchingWorkers());
    } else {
      renderPrompt();
    }
  });

  serviceFilter?.addEventListener("change", updateResults);
  districtFilter?.addEventListener("change", () => {
    if (districtFilter) districtFilter.dataset.userTouched = "true";
    updateResults();
  });
  keywordInput?.addEventListener("input", updateResults);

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

    const workerSection = document.getElementById("find-worker");
    if (workerSection) workerSection.scrollIntoView({ behavior: "smooth" });
    if (showToast) showToast(`Service filtered: ${serviceFilter?.value || canonicalService}`);
    updateResults();
  });

  async function fetchLiveWorkers({ forceRefresh = false } = {}) {
    renderLoading();
    try {
      const realWorkers = await getPublicWorkers({ throwOnError: true, forceRefresh });
      if (Array.isArray(realWorkers)) {
        setDiscoveredWorkers(realWorkers);
      }
      if (hasActiveSearch()) {
        renderResults(getMatchingWorkers());
      } else {
        renderPrompt();
      }
      return realWorkers;
    } catch (err) {
      console.warn("[JKFixHub Discovery] Real worker discovery notice:", err?.message || err);
      if (hasActiveSearch()) {
        renderError(err);
      } else {
        renderPrompt();
      }
      return [];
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
