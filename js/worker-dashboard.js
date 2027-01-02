// ==========================================
// #WORKER_DASHBOARD
// ==========================================

// Dashboard state and controls are connected to real Cloud Firestore data.
import { closeModal, openModal, openMaintenanceNotice } from "./modals.js";
import {
  calculateWorkerRating,
  getCurrentUser,
  getReviewsForWorker,
  getWorkerById,
  getWorkerCustomerRequests,
  getWorkers,
  isWorker,
  setWorkerDemoProfile,
  saveApplicationProfile,
  setCurrentUser,
  upsertDiscoveredWorker
} from "./store.js";
import {
  getWorkerFirestoreRequests,
  invalidatePublicWorkersCache,
  updateFirestoreRequestStatus,
  updateFirestoreWorkerContactShare,
  subscribeToWorkerFirestoreRequests,
  unsubscribeWorkerFirestoreRequests,
  getFirestoreEstimatesForRequest,
  createFirestoreEstimate,
  getWorkerFirestoreRequestsPage,
  updateWorkerAvailabilityAndCoverage
} from "./firestore-service.js";
import { validateEstimateInput, computeEstimateSummary, formatInr } from "./estimates.js";
import {
  computeWorkerCommandSummary,
  getWorkerAlertsOptIn,
  setWorkerAlertsOptIn,
  getSeenAlertIds,
  markAlertsSeen,
  buildInAppAlerts,
  buildWorkerCommandBarNode
} from "./worker-command.js";
import { buildWorkerContactHandoffPanel, isActiveJobStatus } from "./contact-handoff.js";
import { triggerCelebration } from "./fx-celebrations.js";
import { renderWorkerVisitingCardCanvas, buildVisitingCardCaption, downloadCanvasPng } from "./pass-cards.js";
import { parseAnyTimestampMs } from "./chat-order.js";
import {
  buildWorkerProfileUrl,
  buildWorkerShareWhatsAppUrl,
  copyTextSafely,
  copyWorkerProfileLink,
  formatStartingRate,
  normalizeStartingRateFields,
  shareWorkerProfile,
  validateStartingRate
} from "./worker-share.js";
import { renderWorkerReviews } from "./reviews.js";
import {
  fetchActiveAnnouncementsForAudience,
  renderAnnouncementsIntoContainer,
  getCachedPlatformConfig,
  isServiceCurrentlyEnabled,
  isDistrictCurrentlyEnabled
} from "./platform-config.js";
import {
  getSafeErrorMessage,
  hasCapability,
  recordSecurityEvent,
  setTextContent,
  validatePersonName,
  validateEmail,
  validatePhone,
  validateText,
  SUPPORTED_SERVICES,
  validateService,
  setButtonLoading
} from "./security.js";
import {
  initializeFirebaseClient,
  getFirebaseAuthMethods,
  initializeFirestoreClient,
  getFirestoreMethods
} from "./firebase-config.js";
import { createVerifiedWorkerBadge, mountPublicBadgeIfVerified } from "./badges.js";
import { isWorkerOfficiallyVerified } from "./membership-schema.js";

const statDefinitions = [
  ["Total Requests", "total"],
  ["Pending", "pending"],
  ["Accepted", "accepted"],
  ["Completed", "completed"],
  ["Rejected", "rejected"],
  ["Rating", "rating"]
];

let initialized = false;

function installWorkerReviewsSection() {
  if (document.getElementById("workerDashboardReviews")) return;
  const dashboard = document.getElementById("workerDashboardView");
  const requestsSection = document.getElementById("workerDashboardRequests")?.closest(".worker-dashboard-section");
  if (!dashboard || !requestsSection) return;

  const section = document.createElement("section");
  const heading = document.createElement("div");
  const titleWrap = document.createElement("div");
  const label = document.createElement("span");
  const title = document.createElement("h3");
  const note = document.createElement("span");
  const reviews = document.createElement("div");
  section.className = "worker-dashboard-section";
  heading.className = "worker-dashboard-section-heading";
  titleWrap.append(label, title);
  setTextContent(label, "Customer Feedback");
  label.className = "section-label";
  setTextContent(title, "Reviews Received");
  setTextContent(note, "Customer feedback");
  note.className = "dashboard-demo-note";
  heading.append(titleWrap, note);
  reviews.id = "workerDashboardReviews";
  reviews.className = "worker-dashboard-reviews";
  section.append(heading, reviews);
  requestsSection.insertAdjacentElement("afterend", section);
}

function getActiveWorker() {
  if (!isWorker() || !hasCapability("worker", "manageOwnProfile")) {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", getCurrentUser()?.role || null);
    return null;
  }

  const user = getCurrentUser();
  if (!user) return null;
  const effectiveUid = user.firebaseUid || user.uid || user.id;
  const workerLookup = (user.workerId && getWorkerById(user.workerId)) || (effectiveUid && getWorkerById(effectiveUid));
  const computeInitials = (rawName) => (rawName || "Worker")
    .split(/\s+/)
    .map((p) => p[0])
    .filter(Boolean)
    .slice(0, 2)
    .join("")
    .toUpperCase() || "WK";

  const rateFields = normalizeStartingRateFields(user.startingRateType ? user : workerLookup);
  if (workerLookup) {
    return {
      ...workerLookup,
      ...rateFields,
      initials: workerLookup.initials || computeInitials(workerLookup.name || user.name),
      id: effectiveUid || workerLookup.id,
      workerUid: effectiveUid || workerLookup.id,
      isVerified: isWorkerOfficiallyVerified(user) || isWorkerOfficiallyVerified(workerLookup),
      status: user.status || workerLookup.status || "active"
    };
  }

  const initials = computeInitials(user.name);

  return {
    id: effectiveUid,
    workerUid: effectiveUid,
    name: user.name || "Worker",
    service: user.service || "Electrician",
    district: user.district || "Srinagar",
    rating: user.rating || null,
    availability: user.availability || "Available",
    ...rateFields,
    isVerified: isWorkerOfficiallyVerified(user),
    status: user.status || (isWorkerOfficiallyVerified(user) ? "active" : "pending"),
    initials,
    experience: user.experience || "1 year",
    services: user.service || "Electrician",
    about: "Registered service professional."
  };
}

function buildStatCard(label, value, key) {
  const card = document.createElement("article");
  const title = document.createElement("span");
  const number = document.createElement("strong");
  card.className = "dashboard-stat-card";
  card.dataset.stat = key;
  setTextContent(title, label);
  setTextContent(number, value);
  card.append(title, number);
  return card;
}

function formatRequestTime(isoString) {
  if (!isoString) return "Recently";
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return "Recently";
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit"
  });
}

function buildRequestCard(request) {
  const card = document.createElement("article");
  const main = document.createElement("div");
  const title = document.createElement("h4");
  const service = document.createElement("p");
  const description = document.createElement("p");
  const meta = document.createElement("div");
  const location = document.createElement("span");
  const time = document.createElement("span");
  const aside = document.createElement("div");
  const status = document.createElement("span");

  const statusKey = (request.status || "pending").toLowerCase().replace(/\s+/g, "_");
  card.className = `dashboard-request-card is-status-${statusKey}`;
  card.dataset.requestId = request.id;
  main.className = "dashboard-request-main";
  title.className = "dashboard-request-customer";
  service.className = "dashboard-request-service";
  description.className = "dashboard-request-description";
  meta.className = "dashboard-request-meta";
  aside.className = "dashboard-request-aside";
  status.className = `dashboard-request-status status-${statusKey}`;

  const titleRow = document.createElement("div");
  titleRow.className = "jk-identity-inline";
  setTextContent(title, request.customerName || request.customer || "Customer");
  titleRow.appendChild(title);
  if (request.customerId) {
    const custBadgeSlot = document.createElement("span");
    custBadgeSlot.className = "jk-badge-slot";
    titleRow.appendChild(custBadgeSlot);
    mountPublicBadgeIfVerified(custBadgeSlot, request.customerId, "customer", { compact: true, forceRefresh: true }).catch(() => {});
  }
  setTextContent(service, request.service);
  setTextContent(description, request.problemDescription || request.description || "No problem description provided.");

  const locParts = [request.district, request.customerLocation || request.location].filter(Boolean);
  setTextContent(location, locParts.join(" · ") || request.district || "Location not specified");
  setTextContent(time, formatRequestTime(request.createdAt));
  setTextContent(status, request.status || "Pending");

  meta.append(location, time);
  const nextHint = document.createElement("p");
  nextHint.className = "worker-next-action-hint";
  if (request.status === "Pending") {
    setTextContent(nextHint, "Next action: Accept or reject this request.");
  } else if (isActiveJobStatus(request.status)) {
    setTextContent(nextHint, "Next action: Chat to confirm details, then mark completed.");
  } else if (request.status === "Completed") {
    setTextContent(nextHint, "History: Completed job — chat history remains available.");
  } else {
    setTextContent(nextHint, "Closed — no further action needed.");
  }
  main.append(titleRow, service, description, meta, nextHint);
  aside.append(status);

  if (request.status === "Pending") {
    const actions = document.createElement("div");
    actions.className = "dashboard-request-actions";

    const acceptBtn = document.createElement("button");
    acceptBtn.type = "button";
    acceptBtn.className = "button primary btn-accept-request";
    acceptBtn.dataset.workerAction = "accept";
    acceptBtn.dataset.requestId = request.id;
    setTextContent(acceptBtn, "Accept");

    const rejectBtn = document.createElement("button");
    rejectBtn.type = "button";
    rejectBtn.className = "button subtle btn-reject-request";
    rejectBtn.dataset.workerAction = "reject";
    rejectBtn.dataset.requestId = request.id;
    setTextContent(rejectBtn, "Reject");

    actions.append(rejectBtn, acceptBtn);
    aside.append(actions);
  } else if (isActiveJobStatus(request.status)) {
    const actions = document.createElement("div");
    actions.className = "dashboard-request-actions";

    const completeBtn = document.createElement("button");
    completeBtn.type = "button";
    completeBtn.className = "button primary btn-complete-request";
    completeBtn.dataset.workerAction = "complete";
    completeBtn.dataset.requestId = request.id;
    setTextContent(completeBtn, "Mark completed");

    const chatBtn = document.createElement("button");
    chatBtn.type = "button";
    chatBtn.className = "button subtle btn-chat-request";
    chatBtn.dataset.openWorkerChat = request.id;
    setTextContent(chatBtn, "Chat with Customer");

    actions.append(chatBtn, completeBtn);
    aside.append(actions);

    const contactPanel = buildWorkerContactHandoffPanel(request);
    if (contactPanel) {
      main.append(contactPanel);
    }

    // V36 Optional Itemized Estimate action + inline composer
    const estBtn = document.createElement("button");
    estBtn.type = "button";
    estBtn.className = "button subtle btn-estimate-request";
    estBtn.dataset.workerEstimateRequest = request.id;
    setTextContent(estBtn, "Send Estimate");
    actions.appendChild(estBtn);

    const estWrap = document.createElement("div");
    estWrap.className = "sp-estimate-worker-wrap";
    main.append(estWrap);

    estBtn.addEventListener("click", async () => {
      if (estWrap.childElementCount > 0) {
        estWrap.replaceChildren();
        return;
      }
      const existing = await getFirestoreEstimatesForRequest(request.id);
      const summary = computeEstimateSummary(existing);
      const form = document.createElement("form");
      form.className = "sp-estimate-card";
      form.noValidate = true;

      const heading = document.createElement("p");
      heading.className = "sp-estimate-badge";
      heading.textContent = summary.latest
        ? `Send Revised Estimate (v${summary.nextVersion}) — requires fresh customer approval`
        : "Send Itemized Estimate (v1) — optional, not a final bill";

      const makeNumField = (labelText, defVal, maxVal) => {
        const lbl = document.createElement("label");
        lbl.textContent = labelText;
        const inp = document.createElement("input");
        inp.type = "number";
        inp.min = "0";
        inp.max = String(maxVal);
        inp.value = String(defVal);
        inp.required = true;
        lbl.appendChild(inp);
        return { lbl, inp };
      };
      const fLabour = makeNumField("Labour (INR)", summary.latest?.labourInr ?? 200, 200000);
      const fParts = makeNumField("Parts (INR)", summary.latest?.partsInr ?? 0, 500000);
      const fVisit = makeNumField("Visit charge (INR)", summary.latest?.visitChargeInr ?? 0, 5000);
      const fScopeLbl = document.createElement("label");
      fScopeLbl.textContent = "Work scope";
      const fScope = document.createElement("input");
      fScope.type = "text";
      fScope.maxLength = 800;
      fScope.placeholder = "Describe repair scope & exclusions";
      fScope.value = summary.latest?.scope || "";
      fScopeLbl.appendChild(fScope);

      const errP = document.createElement("p");
      errP.className = "sp-estimate-note";
      const submitBtn = document.createElement("button");
      submitBtn.type = "submit";
      submitBtn.className = "button primary";
      submitBtn.textContent = `Send v${summary.nextVersion} Estimate`;

      form.append(heading, fLabour.lbl, fParts.lbl, fVisit.lbl, fScopeLbl, errP, submitBtn);
      form.addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const check = validateEstimateInput({
          labourInr: fLabour.inp.value,
          partsInr: fParts.inp.value,
          visitChargeInr: fVisit.inp.value,
          scope: fScope.value,
          validHours: 48
        });
        if (!check.valid) {
          errP.textContent = check.error;
          return;
        }
        submitBtn.disabled = true;
        submitBtn.textContent = "Sending...";
        const u = getCurrentUser();
        const wUid = u?.firebaseUid || u?.id || request.workerUid;
        const res = await createFirestoreEstimate({
          requestId: request.id,
          customerId: request.customerId,
          workerUid: wUid,
          version: summary.nextVersion,
          ...check.data,
          supersedeEstimateId: summary.pendingApproval?.id || null
        });
        if (res.success) {
          const okNote = document.createElement("p");
          okNote.className = "sp-estimate-badge";
          okNote.textContent = `Sent v${summary.nextVersion} estimate (${formatInr(check.data.totalInr)}) — awaiting customer approval.`;
          estWrap.replaceChildren(okNote);
        } else {
          submitBtn.disabled = false;
          submitBtn.textContent = `Send v${summary.nextVersion} Estimate`;
          errP.textContent = res.error || "Could not send estimate.";
        }
      });
      estWrap.replaceChildren(form);
    });
  } else if (request.status === "Completed") {
    if (request.customerConfirmedCompletion === true) {
      const confBadge = document.createElement("p");
      confBadge.className = "sp-estimate-badge";
      confBadge.textContent = "Customer confirmed repair completed ✓";
      main.append(confBadge);
    }
    const actions = document.createElement("div");
    actions.className = "dashboard-request-actions";

    const chatBtn = document.createElement("button");
    chatBtn.type = "button";
    chatBtn.className = "button subtle btn-chat-request";
    chatBtn.dataset.openWorkerChat = request.id;
    setTextContent(chatBtn, "View Chat History");

    actions.append(chatBtn);
    aside.append(actions);
  }

  card.append(main, aside);
  return card;
}

let workerDashboardUnsubscribe = null;
let activeListeningWorkerId = null;
let latestWorkerRequests = [];
let notifyToast = null;
let pendingFocusActiveChat = false;

export function stopWorkerDashboardSubscription() {
  const previousWorkerId = activeListeningWorkerId;
  activeListeningWorkerId = null;

  if (typeof workerDashboardUnsubscribe === "function") {
    try {
      workerDashboardUnsubscribe();
    } catch (err) {
      console.warn("[JKFixHub Worker Dashboard] Error stopping listener:", err);
    }
    workerDashboardUnsubscribe = null;
  }

  if (previousWorkerId) {
    unsubscribeWorkerFirestoreRequests(previousWorkerId);
  }
}

function renderWorkerRequestsLoading() {
  const requestsContainer = document.getElementById("workerDashboardRequests");
  if (!requestsContainer) return;
  const loading = document.createElement("div");
  loading.className = "worker-dashboard-loading";
  loading.id = "workerDashboardLoading";
  loading.setAttribute("role", "status");
  loading.setAttribute("aria-busy", "true");
  loading.setAttribute("aria-live", "polite");
  const spinner = document.createElement("div");
  spinner.className = "spinner";
  spinner.setAttribute("aria-hidden", "true");
  const text = document.createElement("p");
  setTextContent(text, "Connecting to live requests...");
  loading.append(spinner, text);
  requestsContainer.replaceChildren(loading);
}

function renderWorkerRequestsError(err, worker) {
  const requestsContainer = document.getElementById("workerDashboardRequests");
  if (!requestsContainer) return;

  const errorWrap = document.createElement("div");
  errorWrap.className = "worker-dashboard-error";
  errorWrap.id = "workerDashboardError";
  errorWrap.setAttribute("role", "alert");
  errorWrap.setAttribute("aria-live", "assertive");

  const errorMsg = document.createElement("p");
  errorMsg.id = "workerDashboardErrorMessage";
  const message = err?.code === "permission-denied"
    ? "Session expired or permission denied. Please sign in again."
    : err?.message || "Failed to load live requests. Please check your connection.";
  setTextContent(errorMsg, message);

  const retryBtn = document.createElement("button");
  retryBtn.type = "button";
  retryBtn.className = "button subtle";
  retryBtn.id = "workerDashboardRetryBtn";
  setTextContent(retryBtn, "Retry Connection");
  retryBtn.onclick = () => {
    stopWorkerDashboardSubscription();
    startWorkerDashboardSubscription(worker);
  };

  errorWrap.append(errorMsg, retryBtn);
  requestsContainer.replaceChildren(errorWrap);
}

let activeWorkerQueueTab = "all";
let workerOlderCursor = null;
let workerOlderHasMore = false;

export function renderWorkerRequestsList(requests, worker) {
  latestWorkerRequests = Array.isArray(requests) ? requests : [];
  const requestsContainer = document.getElementById("workerDashboardRequests");
  if (!requestsContainer) return;

  // V37 Worker Command Centre Bar (observed counts, queue filter tabs, opt-in alerts, timed status, coverage)
  const wUidForCmd = String(worker?.workerUid || worker?.uid || worker?.id || "");
  if (requestsContainer.parentElement) {
    let cmdSlot = document.getElementById("workerCommandCentreSlot");
    if (!cmdSlot) {
      cmdSlot = document.createElement("div");
      cmdSlot.id = "workerCommandCentreSlot";
      requestsContainer.parentElement.insertBefore(cmdSlot, requestsContainer);
    }
    const cmdSummary = computeWorkerCommandSummary(latestWorkerRequests);
    const optIn = getWorkerAlertsOptIn(wUidForCmd);
    const seen = getSeenAlertIds(wUidForCmd);
    const { alerts, unreadCount } = buildInAppAlerts({ requests: latestWorkerRequests, seenIds: seen, optIn });
    cmdSlot.replaceChildren(
      buildWorkerCommandBarNode({
        summary: cmdSummary,
        worker,
        optInAlerts: optIn,
        unreadCount,
        activeQueue: activeWorkerQueueTab,
        onSelectQueue: (q) => {
          activeWorkerQueueTab = q;
          renderWorkerRequestsList(latestWorkerRequests, worker);
        },
        onToggleAlerts: (nextOn) => {
          setWorkerAlertsOptIn(wUidForCmd, nextOn);
          renderWorkerRequestsList(latestWorkerRequests, worker);
        },
        onMarkAllRead: () => {
          markAlertsSeen(wUidForCmd, alerts.map((a) => a.id));
          renderWorkerRequestsList(latestWorkerRequests, worker);
        },
        onSaveTimedStatus: async (avail, hours) => {
          const untilIso = new Date(Date.now() + (Number(hours) || 4) * 3600000).toISOString();
          const res = await updateWorkerAvailabilityAndCoverage(wUidForCmd, { availability: avail, availabilityUntil: untilIso });
          if (res.success) {
            worker.availability = avail;
            worker.availabilityUntil = untilIso;
            renderWorkerRequestsList(latestWorkerRequests, worker);
          }
        },
        onSaveCoverage: async (areas, radiusKm) => {
          const res = await updateWorkerAvailabilityAndCoverage(wUidForCmd, { serviceAreas: areas, serviceRadiusKm: radiusKm });
          if (res.success) {
            worker.serviceAreas = areas;
            worker.serviceRadiusKm = radiusKm;
            renderWorkerRequestsList(latestWorkerRequests, worker);
          }
        }
      })
    );
  }

  const statistics = document.getElementById("workerDashboardStatistics");
  if (statistics) {
    const total = requests.length;
    const pending = requests.filter((r) => r.status === "Pending").length;
    const accepted = requests.filter((r) => isActiveJobStatus(r.status)).length;
    const completed = requests.filter((r) => r.status === "Completed").length;
    const rejected = requests.filter((r) => r.status === "Rejected").length;
    const workerUid = worker.workerUid || worker.uid || worker.id;
    const workerReviews = getReviewsForWorker(workerUid);
    const agg = calculateWorkerRating(workerReviews);
    const storedVwCount = typeof worker?.verifiedWorkCount === "number"
      ? worker.verifiedWorkCount
      : (typeof worker?.reviewCount === "number" && worker.reviewCount > 0 ? worker.reviewCount : 0);
    const parsedStored = Number(worker?.verifiedWorkAverage ?? worker?.rating);
    const hasStoredGenuine = storedVwCount > 0 && !Number.isNaN(parsedStored) && parsedStored >= 1 && parsedStored <= 5;
    const ratingDisplay = agg.verifiedWorkCount > 0
      ? `${agg.average.toFixed(1)} ★`
      : (agg.unverifiedCount > 0
        ? "No verified ratings yet"
        : (hasStoredGenuine ? `${parsedStored.toFixed(1)} ★` : "No ratings yet"));

    const stats = {
      total,
      pending,
      accepted,
      completed,
      rejected,
      rating: ratingDisplay
    };
    statistics.replaceChildren(...statDefinitions.map(([label, key]) => buildStatCard(label, stats[key], key)));

    // One-time Worker Milestone Celebrations (localStorage, 0 extra Firestore reads)
    checkAndCelebrateWorkerMilestones(worker, completed);
  }

  if (!requests || requests.length === 0) {
    const empty = document.createElement("p");
    empty.className = "worker-dashboard-empty";
    setTextContent(empty, "No customer requests are currently assigned to this worker.");
    requestsContainer.replaceChildren(empty);
    return;
  }

  requests.sort((a, b) => {
    if (a.status === "Pending" && b.status !== "Pending") return -1;
    if (a.status !== "Pending" && b.status === "Pending") return 1;
    return parseAnyTimestampMs(b.createdAt) - parseAnyTimestampMs(a.createdAt);
  });

  const filteredRequests = activeWorkerQueueTab === "pending"
    ? requests.filter((r) => r.status === "Pending")
    : activeWorkerQueueTab === "active"
      ? requests.filter((r) => isActiveJobStatus(r.status))
      : activeWorkerQueueTab === "completed"
        ? requests.filter((r) => r.status === "Completed")
        : requests;

  const nodes = filteredRequests.map(buildRequestCard);
  if (requests.length >= 50 || workerOlderHasMore) {
    const moreWrap = document.createElement("div");
    moreWrap.className = "pagination-bar";
    const moreBtn = document.createElement("button");
    moreBtn.type = "button";
    moreBtn.id = "workerRequestsLoadMoreBtn";
    moreBtn.className = "button subtle";
    moreBtn.textContent = "Load older jobs";
    moreBtn.addEventListener("click", async () => {
      moreBtn.disabled = true;
      moreBtn.textContent = "Loading...";
      const last = requests[requests.length - 1];
      const page = await getWorkerFirestoreRequestsPage(wUidForCmd, { pageSize: 25, cursor: workerOlderCursor || last?.createdAt || null });
      workerOlderCursor = page.nextCursor;
      workerOlderHasMore = Boolean(page.hasMore);
      const seen = new Set(latestWorkerRequests.map((x) => String(x.id)));
      const merged = [...latestWorkerRequests];
      for (const item of page.requests || []) {
        if (!seen.has(String(item.id))) { seen.add(String(item.id)); merged.push(item); }
      }
      renderWorkerRequestsList(merged, worker);
    });
    moreWrap.appendChild(moreBtn);
    nodes.push(moreWrap);
  }
  requestsContainer.replaceChildren(...nodes);

  if (pendingFocusActiveChat) {
    pendingFocusActiveChat = false;
    const firstChatBtn = requestsContainer.querySelector("[data-open-worker-chat]");
    const firstActiveCard = firstChatBtn?.closest(".dashboard-request-card") || firstChatBtn;
    if (firstActiveCard && typeof firstActiveCard.scrollIntoView === "function") {
      setTimeout(() => {
        firstActiveCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }, 60);
    }
  }
}

function checkAndCelebrateWorkerMilestones(worker, completedCount) {
  if (!worker) return;
  const uid = String(worker.workerUid || worker.uid || worker.id || "").trim();
  if (!uid) return;
  const storageKey = `jkfixhub_worker_milestones_${uid}`;
  let seen = [];
  try { seen = JSON.parse(localStorage.getItem(storageKey) || "[]"); } catch (_) {}
  const seenSet = new Set(Array.isArray(seen) ? seen : []);

  const cfg = getCachedPlatformConfig();
  const featuredIds = Array.isArray(cfg?.featuredWorkerIds) ? cfg.featuredWorkerIds : [];
  const candidates = [];
  if (isWorkerOfficiallyVerified(worker)) candidates.push({ id: "verified", label: "Verified Worker" });
  if (featuredIds.includes(uid)) candidates.push({ id: "trusted", label: "Top Trusted Worker" });
  if (completedCount >= 1) candidates.push({ id: "job_1", label: "1st Completed Job" });
  if (completedCount >= 5) candidates.push({ id: "job_5", label: "5 Completed Jobs" });
  if (completedCount >= 10) candidates.push({ id: "job_10", label: "10 Completed Jobs" });
  if (completedCount >= 25) candidates.push({ id: "job_25", label: "25 Completed Jobs" });

  const newlyUnlocked = candidates.filter((m) => !seenSet.has(m.id));
  if (newlyUnlocked.length === 0) return;

  const latest = newlyUnlocked[newlyUnlocked.length - 1];
  newlyUnlocked.forEach((m) => seenSet.add(m.id));
  try { localStorage.setItem(storageKey, JSON.stringify([...seenSet])); } catch (_) {}

  const feedbackEl = document.getElementById("workerDashboardFeedback");
  const shareUrl = buildWorkerProfileUrl(uid) || "";
  const shareMsg = `Alhamdulillah! Earned "${latest.label}" on JKFixHub (${worker.service || "Local Service"} · ${worker.district || "Shopian"}).\nView profile: ${shareUrl}`;

  if (feedbackEl && feedbackEl.parentElement) {
    document.getElementById("fxWorkerMilestoneBanner")?.remove();
    const banner = document.createElement("div");
    banner.id = "fxWorkerMilestoneBanner";
    banner.className = "fx-milestone-banner";
    const text = document.createElement("span");
    setTextContent(text, `Milestone unlocked: ${latest.label}!`);
    const shareBtn = document.createElement("button");
    shareBtn.type = "button";
    shareBtn.className = "button subtle";
    setTextContent(shareBtn, "Share on WhatsApp");
    shareBtn.addEventListener("click", async () => {
      const ok = await copyTextSafely(shareMsg);
      setTextContent(shareBtn, ok ? "Copied!" : "Copy failed");
    });
    banner.append(text, shareBtn);
    feedbackEl.parentElement.insertBefore(banner, feedbackEl);
  }

  triggerCelebration({
    variant: "milestone",
    title: "Milestone Unlocked!",
    subtitle: latest.label,
    durationMs: 2200
  });
}

export function startWorkerDashboardSubscription(worker) {
  if (!worker) return Promise.resolve(() => {});
  const workerUid = worker.workerUid || worker.uid || worker.id;
  if (!workerUid) return Promise.resolve(() => {});

  // Prevent duplicate listeners if already listening or connecting for the same worker
  if (activeListeningWorkerId === workerUid) {
    return Promise.resolve(workerDashboardUnsubscribe || (() => {}));
  }

  stopWorkerDashboardSubscription();
  activeListeningWorkerId = workerUid;

  renderWorkerRequestsLoading();

  return subscribeToWorkerFirestoreRequests(
    workerUid,
    (requests) => {
      if (activeListeningWorkerId !== workerUid) return;
      renderWorkerRequestsList(requests, worker);
    },
    (err) => {
      if (activeListeningWorkerId !== workerUid) return;
      renderWorkerRequestsError(err, worker);
    }
  ).then((unsub) => {
    if (activeListeningWorkerId !== workerUid) {
      if (typeof unsub === "function") unsub();
      return () => {};
    }
    workerDashboardUnsubscribe = unsub;
    return unsub;
  });
}

export async function loadAndRenderWorkerRequests(worker) {
  const requestsContainer = document.getElementById("workerDashboardRequests");
  if (!requestsContainer) return;

  let requests = [];
  try {
    const workerUid = worker.workerUid || worker.uid || worker.id;
    requests = await getWorkerFirestoreRequests(workerUid);
  } catch (err) {
    console.warn("[JKFixHub Worker Dashboard] Requests fetch notice:", err);
  }

  renderWorkerRequestsList(requests, worker);
}

async function handleWorkerRequestAction(requestId, newStatus, worker, actionButton = null) {
  const feedbackEl = document.getElementById("workerDashboardFeedback");

  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    if (feedbackEl) setTextContent(feedbackEl, "Network connection error. Please check your internet connection and try again.");
    return;
  }

  const restoreBtn = actionButton ? setButtonLoading(actionButton, `${newStatus}...`) : () => {};
  if (feedbackEl) setTextContent(feedbackEl, `Updating request to ${newStatus}...`);

  try {
    const workerUid = worker.workerUid || worker.uid || worker.id;
    const res = await updateFirestoreRequestStatus(requestId, newStatus, workerUid);
    if (res.success) {
      if (feedbackEl) {
        setTextContent(feedbackEl, `Request #${requestId} status updated to ${newStatus}.`);
      }
      await loadAndRenderWorkerRequests(worker);
    } else {
      if (feedbackEl) {
        setTextContent(feedbackEl, res.error || "Failed to update request.");
      }
      await loadAndRenderWorkerRequests(worker);
    }
  } catch (err) {
    console.error("[JKFixHub Worker Dashboard] Action error:", err);
    if (feedbackEl) {
      setTextContent(feedbackEl, "An error occurred while updating the request.");
    }
  } finally {
    restoreBtn();
  }
}

async function handleWorkerContactShareToggle(requestId, worker, toggleButton = null) {
  const feedbackEl = document.getElementById("workerDashboardFeedback");

  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    const offlineMsg = "Network connection error. Please check your internet connection and try again.";
    if (feedbackEl) setTextContent(feedbackEl, offlineMsg);
    if (notifyToast) notifyToast(offlineMsg);
    return;
  }

  const currentReq = latestWorkerRequests.find((r) => r.id === requestId);
  const currentlyShared = currentReq?.workerContactShared === true && Boolean(currentReq?.workerSharedPhone);
  const nextShared = !currentlyShared;
  const restoreBtn = toggleButton ? setButtonLoading(toggleButton, nextShared ? "Sharing..." : "Hiding...") : () => {};

  try {
    const workerUid = worker.workerUid || worker.uid || worker.id;
    const currentUser = getCurrentUser();
    const rawPhone = currentUser?.phone || worker.phone || null;
    const res = await updateFirestoreWorkerContactShare(requestId, workerUid, nextShared, rawPhone);

    if (res.success) {
      const msg = res.shared
        ? "WhatsApp & Call contact shared for this job."
        : "WhatsApp & Call contact hidden. In-app chat remains active.";
      if (feedbackEl) setTextContent(feedbackEl, msg);
      if (notifyToast) notifyToast(msg);
      await loadAndRenderWorkerRequests(worker);
    } else {
      const errMsg = res.error || "Could not update WhatsApp & Call sharing.";
      if (feedbackEl) setTextContent(feedbackEl, errMsg);
      if (notifyToast) notifyToast(errMsg);
    }
  } catch (err) {
    console.warn("[JKFixHub Worker Dashboard] Contact share toggle error:", err?.message || err);
    const errMsg = "An error occurred while updating contact sharing.";
    if (feedbackEl) setTextContent(feedbackEl, errMsg);
    if (notifyToast) notifyToast(errMsg);
  } finally {
    restoreBtn();
  }
}

function renderDashboard(worker) {
  const view = document.getElementById("workerDashboardView");
  const initials = document.getElementById("workerDashboardInitials");
  const workerReviews = getReviewsForWorker(worker.workerUid || worker.uid || worker.id);
  const agg = calculateWorkerRating(workerReviews);
  const storedVwCount = typeof worker.verifiedWorkCount === "number"
    ? worker.verifiedWorkCount
    : (typeof worker.reviewCount === "number" && worker.reviewCount > 0 ? worker.reviewCount : 0);
  const storedUvCount = typeof worker.unverifiedCount === "number" && worker.unverifiedCount > 0 ? worker.unverifiedCount : 0;
  const parsedStored = Number(worker.verifiedWorkAverage ?? worker.rating);
  const hasStoredGenuine = storedVwCount > 0 && !Number.isNaN(parsedStored) && parsedStored >= 1 && parsedStored <= 5;
  const formatDashboardSummaryRating = (vwCount, avgVal, uvCount) => {
    if (vwCount > 0 && typeof avgVal === "number" && !Number.isNaN(avgVal) && avgVal >= 1 && avgVal <= 5) {
      const base = `${avgVal.toFixed(1)} ★ (${vwCount} Verified Work)`;
      return uvCount > 0 ? `${base} · ${uvCount} Unverified` : base;
    }
    if (uvCount > 0) {
      return `New Worker · No verified ratings yet (${uvCount} Unverified)`;
    }
    return "New Worker · No ratings yet";
  };
  const ratingDetail = (agg.verifiedWorkCount > 0 || agg.unverifiedCount > 0)
    ? formatDashboardSummaryRating(agg.verifiedWorkCount, agg.verifiedWorkAverage, agg.unverifiedCount)
    : ((hasStoredGenuine || storedUvCount > 0)
      ? formatDashboardSummaryRating(storedVwCount, hasStoredGenuine ? parsedStored : null, storedUvCount)
      : "New Worker · No ratings yet");

  const fields = [
    ["workerDashboardName", worker.name],
    ["workerDashboardService", worker.service],
    ["workerDashboardDistrict", worker.district],
    ["workerDashboardExperience", worker.experience],
    ["workerDashboardRating", ratingDetail],
    ["workerDashboardAvailabilityLabel", worker.availability]
  ];

  setTextContent(initials, worker.initials);
  for (const [id, value] of fields) {
    setTextContent(document.getElementById(id), value);
  }
  const verifyEl = document.getElementById("workerDashboardVerification");
  if (verifyEl) {
    if (isWorkerOfficiallyVerified(getCurrentUser())) {
      verifyEl.replaceChildren(createVerifiedWorkerBadge({ fullName: true }));
    } else {
      setTextContent(verifyEl, "Pending verification");
    }
  }
  document.getElementById("workerDashboardAvailability").value =
    ["Available", "Busy", "Offline"].includes(worker.availability) ? worker.availability : "Busy";

  renderWorkerShareCard(worker);
  startWorkerDashboardSubscription(worker);

  const reviewsContainer = document.getElementById("workerDashboardReviews");
  if (reviewsContainer) {
    const workerUid = worker.workerUid || worker.uid || worker.id;
    renderWorkerReviews(workerUid, reviewsContainer, {
      onSummaryUpdate: (summary) => {
        const el = document.getElementById("workerDashboardRating");
        if (!el) return;
        setTextContent(
          el,
          formatDashboardSummaryRating(
            summary?.verifiedWorkCount || 0,
            summary?.verifiedWorkAverage ?? null,
            summary?.unverifiedCount || 0
          )
        );
      }
    });
  }

  view.dataset.workerId = String(worker.id);
}

function renderWorkerShareCard(worker) {
  const card = document.getElementById("workerShareCard");
  if (!card || !worker) return;

  const user = getCurrentUser();
  const workerUid = worker.workerUid || worker.uid || worker.id;
  const profileUrl = buildWorkerProfileUrl(workerUid);
  const waUrl = buildWorkerShareWhatsAppUrl({ ...worker, id: workerUid, uid: workerUid });
  const isVerifiedPublic = Boolean(
    (isWorkerOfficiallyVerified(user) || isWorkerOfficiallyVerified(worker)) &&
    (worker.status === "active" || user?.status === "active")
  );

  const rateBadge = document.getElementById("workerShareRateBadge");
  if (rateBadge) {
    const rateLabel = formatStartingRate(worker, { includeNoneLabel: true });
    setTextContent(rateBadge, rateLabel || "Quote on chat");
    rateBadge.classList.toggle("is-configured", normalizeStartingRateFields(worker).startingRateType !== "none");
  }

  const statusNote = document.getElementById("workerShareStatusNote");
  if (statusNote) {
    setTextContent(
      statusNote,
      isVerifiedPublic
        ? "Public profile link active — customers can view your trade details & starting rate."
        : "Link reserved — becomes public after verification."
    );
    statusNote.classList.toggle("is-active", isVerifiedPublic);
    statusNote.classList.toggle("is-pending", !isVerifiedPublic);
  }

  const urlEl = document.getElementById("workerShareUrlPreview");
  if (urlEl) {
    setTextContent(urlEl, profileUrl || "Sign in to view your share link");
  }

  const copyBtn = document.getElementById("workerShareCopyBtn");
  if (copyBtn) {
    copyBtn.disabled = !profileUrl;
    copyBtn.dataset.workerShareCopy = workerUid ? String(workerUid) : "";
    copyBtn.dataset.workerSharePending = isVerifiedPublic ? "false" : "true";
  }

  const waLink = document.getElementById("workerShareWhatsAppLink");
  if (waLink) {
    if (isVerifiedPublic && waUrl) {
      waLink.href = waUrl;
      waLink.removeAttribute("aria-disabled");
      waLink.classList.remove("is-disabled");
      waLink.title = "Share your public profile on WhatsApp";
    } else {
      waLink.removeAttribute("href");
      waLink.setAttribute("aria-disabled", "true");
      waLink.classList.add("is-disabled");
      waLink.title = "Available after profile verification";
    }
  }

  const shareBtn = document.getElementById("workerShareNativeBtn");
  if (shareBtn) {
    shareBtn.disabled = !isVerifiedPublic || !profileUrl;
    shareBtn.title = isVerifiedPublic
      ? "Share your public profile link"
      : "Public share becomes active after verification";
  }

  // Phase 6: Worker QR Visiting Card PNG (1050×600) — Brand Dark / Print Light
  card.querySelector("#p6VisitingCardBox")?.remove();
  const vcBox = document.createElement("div");
  vcBox.id = "p6VisitingCardBox";
  vcBox.className = "p6-visiting-card-section";
  const vcHeading = document.createElement("strong");
  setTextContent(vcHeading, "My Visiting Card PNG (1050×600)");
  const vcCanvas = document.createElement("canvas");
  vcCanvas.id = "p6VisitingCardCanvas";
  vcCanvas.className = "p6-visiting-card-canvas";
  let vcTheme = "dark";
  const drawVc = () => {
    renderWorkerVisitingCardCanvas(vcCanvas, { ...worker, id: workerUid, uid: workerUid }, { theme: vcTheme });
  };
  drawVc();

  const vcActs = document.createElement("div");
  vcActs.className = "p6-visiting-card-actions";
  const darkBtn = Object.assign(document.createElement("button"), { type: "button", className: "button subtle is-active", textContent: "Deep Pine" });
  const lightBtn = Object.assign(document.createElement("button"), { type: "button", className: "button subtle", textContent: "Print Light" });
  darkBtn.setAttribute("aria-pressed", "true");
  lightBtn.setAttribute("aria-pressed", "false");
  darkBtn.addEventListener("click", () => {
    vcTheme = "dark";
    darkBtn.classList.add("is-active");
    lightBtn.classList.remove("is-active");
    darkBtn.setAttribute("aria-pressed", "true");
    lightBtn.setAttribute("aria-pressed", "false");
    drawVc();
  });
  lightBtn.addEventListener("click", () => {
    vcTheme = "light";
    lightBtn.classList.add("is-active");
    darkBtn.classList.remove("is-active");
    lightBtn.setAttribute("aria-pressed", "true");
    darkBtn.setAttribute("aria-pressed", "false");
    drawVc();
  });
  const dlBtn = Object.assign(document.createElement("button"), { type: "button", id: "p6DownloadVisitingCardBtn", className: "button primary", textContent: "Download PNG" });
  dlBtn.addEventListener("click", async () => {
    drawVc();
    try {
      await downloadCanvasPng(vcCanvas, `jkfixhub-card-${String(workerUid).slice(0, 12)}.png`);
      setTextContent(dlBtn, "Downloaded!");
      setTimeout(() => setTextContent(dlBtn, "Download PNG"), 1800);
    } catch (_) {}
  });
  const capBtn = Object.assign(document.createElement("button"), { type: "button", id: "p6CopyCardCaptionBtn", className: "button subtle", textContent: "Copy Share Caption" });
  capBtn.addEventListener("click", async () => {
    const ok = await copyTextSafely(buildVisitingCardCaption({ ...worker, id: workerUid, uid: workerUid }));
    setTextContent(capBtn, ok ? "Copied!" : "Copy failed");
    setTimeout(() => setTextContent(capBtn, "Copy Share Caption"), 1800);
  });
  vcActs.append(darkBtn, lightBtn, dlBtn, capBtn);
  vcBox.append(vcHeading, vcCanvas, vcActs);
  card.appendChild(vcBox);
}

const ALL_DISTRICTS = Object.freeze([
  "Shopian", "Anantnag", "Bandipora", "Baramulla", "Budgam", "Doda", "Ganderbal",
  "Jammu", "Kathua", "Kishtwar", "Kulgam", "Kupwara", "Poonch", "Pulwama",
  "Rajouri", "Ramban", "Reasi", "Samba", "Srinagar", "Udhampur"
]);

function populateProfileOptions() {
  const existingServices = getWorkers().map((worker) => worker.service).filter(Boolean);
  const services = [...new Set([...SUPPORTED_SERVICES, ...existingServices])];
  const existingDistricts = getWorkers().map((worker) => worker.district).filter(Boolean);
  const districts = [...new Set([...ALL_DISTRICTS, ...existingDistricts])];
  const serviceSelect = document.getElementById("editWorkerService");
  const districtSelect = document.getElementById("editWorkerDistrict");

  for (const [select, values] of [[serviceSelect, services], [districtSelect, districts]]) {
    if (!select) continue;
    const options = values.map((value) => {
      const option = document.createElement("option");
      option.value = value;
      setTextContent(option, value);
      return option;
    });
    select.replaceChildren(...options);
  }
}

function setEditError(field, message, errorElement) {
  setTextContent(errorElement, message);
  errorElement.hidden = !message;
  field.setAttribute("aria-invalid", String(Boolean(message)));
}

let editProfileOrigin = "dashboard";

export function openProfileEditor(origin = "dashboard") {
  editProfileOrigin = typeof origin === "string" ? origin : "dashboard";
  const worker = getActiveWorker();
  if (!worker) return;
  const user = getCurrentUser();

  const form = document.getElementById("workerProfileEditForm");
  if (!form) return;
  form.reset();
  populateProfileOptions();

  const nameInput = document.getElementById("editWorkerName");
  const emailInput = document.getElementById("editWorkerEmail");
  const phoneInput = document.getElementById("editWorkerPhone");
  const serviceInput = document.getElementById("editWorkerService");
  const districtInput = document.getElementById("editWorkerDistrict");
  const expInput = document.getElementById("editWorkerExperience");
  const availInput = document.getElementById("editWorkerAvailability");
  const rateSelect = document.getElementById("editWorkerStartingRateType");
  const rateWrap = document.getElementById("editWorkerStartingRateAmountWrap");
  const rateAmountInput = document.getElementById("editWorkerStartingRateAmount");
  const feedback = document.getElementById("workerProfileEditFeedback");
  const successFeedback = document.getElementById("workerProfileEditSuccessFeedback");

  if (feedback) {
    feedback.hidden = true;
    setTextContent(feedback, "");
  }
  if (successFeedback) {
    successFeedback.hidden = true;
    setTextContent(successFeedback, "");
  }

  form.querySelectorAll("[data-profile-error], .request-error").forEach((error) => {
    setTextContent(error, "");
    error.hidden = true;
  });
  form.querySelectorAll("[aria-invalid]").forEach((field) => field.removeAttribute("aria-invalid"));

  if (nameInput) nameInput.value = worker.name || user?.name || "";
  if (emailInput) emailInput.value = user?.email || "";
  if (phoneInput) phoneInput.value = user?.phone || "";
  if (serviceInput) serviceInput.value = worker.service || user?.service || "";
  if (districtInput) districtInput.value = worker.district || user?.district || "";
  if (expInput) {
    const rawExp = (worker.experience || user?.experience || "").trim();
    const customWrap = document.getElementById("editWorkerCustomExpWrap");
    const customInput = document.getElementById("editWorkerCustomExpInput");
    const customUnit = document.getElementById("editWorkerCustomExpUnit");

    const presetOption = Array.from(expInput.options).find((opt) => opt.value === rawExp);
    if (presetOption && rawExp !== "" && rawExp !== "custom") {
      expInput.value = rawExp;
      if (customWrap) customWrap.hidden = true;
      if (customInput) customInput.value = "";
      if (customUnit) customUnit.textContent = "years";
    } else if (rawExp) {
      expInput.value = "custom";
      if (customWrap) customWrap.hidden = false;
      const num = parseInt(rawExp, 10);
      if (!isNaN(num) && num >= 1) {
        if (customInput) customInput.value = num;
        if (customUnit) customUnit.textContent = num === 1 ? "year" : "years";
      } else {
        if (customInput) customInput.value = "";
        if (customUnit) customUnit.textContent = "years";
      }
    } else {
      expInput.value = "";
      if (customWrap) customWrap.hidden = true;
      if (customInput) customInput.value = "";
      if (customUnit) customUnit.textContent = "years";
    }
  }
  if (availInput) {
    availInput.value = ["Available", "Busy", "Offline"].includes(worker.availability) ? worker.availability : "Busy";
  }
  if (rateSelect) {
    const rateFields = normalizeStartingRateFields(
      user?.startingRateType ? user : worker
    );
    rateSelect.value = rateFields.startingRateType;
    const needsAmount = ["visit_fee", "starting_at"].includes(rateFields.startingRateType);
    if (rateWrap) rateWrap.hidden = !needsAmount;
    if (rateAmountInput) {
      rateAmountInput.max = rateFields.startingRateType === "visit_fee" ? "5000" : "50000";
      rateAmountInput.value = needsAmount && rateFields.startingRateAmount !== null
        ? String(rateFields.startingRateAmount)
        : "";
    }
  }

  closeModal("authModal");
  openModal("workerProfileEditModal");
}

async function handleProfileSave(event) {
  event.preventDefault();
  const worker = getActiveWorker();
  if (!worker) return;
  const user = getCurrentUser();

  const form = document.getElementById("workerProfileEditForm");
  const feedback = document.getElementById("workerProfileEditFeedback");
  const successFeedback = document.getElementById("workerProfileEditSuccessFeedback");

  function setFeedback(msg, isErr = true) {
    if (feedback && isErr) {
      setTextContent(feedback, msg);
      feedback.hidden = !msg;
    }
    if (successFeedback && !isErr) {
      setTextContent(successFeedback, msg);
      successFeedback.hidden = !msg;
    }
    if (isErr && successFeedback) successFeedback.hidden = true;
    if (!isErr && feedback) feedback.hidden = true;
  }

  setFeedback("", true);

  const name = document.getElementById("editWorkerName");
  const email = document.getElementById("editWorkerEmail");
  const phone = document.getElementById("editWorkerPhone");
  const service = document.getElementById("editWorkerService");
  const district = document.getElementById("editWorkerDistrict");
  const expSelect = document.getElementById("editWorkerExperience");
  const customExpInput = document.getElementById("editWorkerCustomExpInput");
  const availability = document.getElementById("editWorkerAvailability");
  const rateSelect = document.getElementById("editWorkerStartingRateType");
  const rateAmountInput = document.getElementById("editWorkerStartingRateAmount");
  const rateError = document.getElementById("editWorkerStartingRateError");

  const nameValid = validatePersonName(name ? name.value : "");
  const emailValid = email ? validateEmail(email.value) : true;
  const phoneValid = phone ? validatePhone(phone.value) : true;
  const serviceValid = service ? (validateService(service.value) || getWorkers().some((item) => item.service === service.value)) : false;
  const districtValid = district ? (ALL_DISTRICTS.includes(district.value) || getWorkers().some((item) => item.district === district.value)) : false;

  let selectedExperience = "";
  let experienceValid = false;
  if (expSelect?.value === "custom") {
    const rawVal = customExpInput?.value ? parseInt(customExpInput.value.trim(), 10) : NaN;
    if (!isNaN(rawVal) && rawVal >= 1 && rawVal <= 70) {
      selectedExperience = `${rawVal} ${rawVal === 1 ? "year" : "years"}`;
      experienceValid = true;
    }
  } else if (expSelect?.value) {
    selectedExperience = expSelect.value.trim();
    experienceValid = /^\d{1,2} years?$/i.test(selectedExperience);
  }

  const availabilityValid = availability && ["Available", "Busy", "Offline"].includes(availability.value);
  const selectedRateType = rateSelect?.value || "none";
  const rawRateAmount = ["visit_fee", "starting_at"].includes(selectedRateType)
    ? (rateAmountInput?.value ?? "").trim()
    : null;
  const liveCfgForRate = getCachedPlatformConfig();
  const rateCheck = validateStartingRate(selectedRateType, rawRateAmount, {
    minStartingRate: liveCfgForRate?.minStartingRate,
    maxStartingRate: liveCfgForRate?.maxStartingRate
  });

  setEditError(name, nameValid ? "" : getSafeErrorMessage("invalidName"), document.getElementById("editWorkerNameError"));
  if (email) setEditError(email, emailValid ? "" : getSafeErrorMessage("invalidEmail"), document.getElementById("editWorkerEmailError"));
  if (phone) setEditError(phone, phoneValid ? "" : getSafeErrorMessage("invalidPhone"), document.getElementById("editWorkerPhoneError"));
  setEditError(service, serviceValid ? "" : getSafeErrorMessage("invalidService"), document.getElementById("editWorkerServiceError"));
  setEditError(district, districtValid ? "" : "Choose a valid district.", document.getElementById("editWorkerDistrictError"));
  setEditError(expSelect, experienceValid ? "" : "Choose your experience or enter custom years (1–70).", document.getElementById("editWorkerExperienceError"));
  setEditError(availability, availabilityValid ? "" : "Choose an availability option.", document.getElementById("editWorkerAvailabilityError"));
  if (rateError && (rateSelect || rateAmountInput)) {
    const rateFieldEl = ["visit_fee", "starting_at"].includes(selectedRateType) && rateAmountInput
      ? rateAmountInput
      : rateSelect;
    setEditError(rateFieldEl, rateCheck.valid ? "" : rateCheck.error, rateError);
  }

  if (!nameValid || !emailValid || !phoneValid || !serviceValid || !districtValid || !experienceValid || !availabilityValid || !rateCheck.valid) {
    recordSecurityEvent("VALIDATION_FAILURE", "worker");
    if (!nameValid && /[<>]/.test(name?.value || "")) recordSecurityEvent("SUSPICIOUS_INPUT", "worker");
    document.querySelector("#workerProfileEditForm [aria-invalid='true']")?.focus();
    return;
  }

  const trimmedName = name.value.trim();
  const trimmedEmail = email ? email.value.trim() : (user?.email || "");
  const trimmedPhone = phone ? phone.value.trim() : (user?.phone || "");
  const selectedService = service.value;
  const selectedDistrict = district.value;
  const selectedAvailability = availability.value;

  const liveCfg = getCachedPlatformConfig();
  if (selectedDistrict !== worker.district && !isDistrictCurrentlyEnabled(selectedDistrict, liveCfg)) {
    setEditError(district, `${selectedDistrict} is currently unavailable.`, document.getElementById("editWorkerDistrictError"));
    return;
  }
  if (selectedService !== worker.service && !isServiceCurrentlyEnabled(selectedService, liveCfg)) {
    setEditError(service, `The service "${selectedService}" is currently unavailable.`, document.getElementById("editWorkerServiceError"));
    return;
  }

  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    setFeedback("Network connection error. Please check your internet connection and try again.", true);
    return;
  }

  const saveBtn = document.getElementById("saveWorkerProfileBtn");
  const restoreBtn = setButtonLoading(saveBtn, "Saving changes...");
  setFeedback("Saving your profile changes...", false);

  try {
    // Firebase auth & firestore sync
    if (user?.authProvider === "firebase" && user.id) {
    try {
      const { auth } = await initializeFirebaseClient();
      const methods = await getFirebaseAuthMethods();

      // Check if email changed
      if (auth?.currentUser && trimmedEmail !== user.email) {
        try {
          if (typeof methods?.verifyBeforeUpdateEmail === "function") {
            await methods.verifyBeforeUpdateEmail(auth.currentUser, trimmedEmail);
          } else if (typeof methods?.updateEmail === "function") {
            await methods.updateEmail(auth.currentUser, trimmedEmail);
          }
        } catch (emailErr) {
          recordSecurityEvent("EMAIL_UPDATE_ERROR", "worker");
          let safeMsg = "Failed to update email address.";
          if (emailErr.code === "auth/requires-recent-login") {
            safeMsg = "Updating your email requires recent authentication. Please sign out and sign in again before changing your email.";
          } else if (emailErr.code === "auth/email-already-in-use") {
            safeMsg = "That email address is already in use by another account.";
          } else if (emailErr.code === "auth/invalid-email") {
            safeMsg = "The email address format is invalid.";
          }
          setFeedback(safeMsg, true);
          return;
        }
      }

      // Update displayName
      if (auth?.currentUser && typeof methods?.updateProfile === "function" && trimmedName !== user.name) {
        try {
          await methods.updateProfile(auth.currentUser, { displayName: trimmedName });
        } catch (nameErr) {
          console.warn("[JKFixHub Worker Dashboard] updateProfile notice:", nameErr?.message || nameErr);
        }
      }

      // Sync Firestore
      try {
        const { db } = await initializeFirestoreClient();
        const firestoreMethods = await getFirestoreMethods();
        if (db && firestoreMethods && typeof firestoreMethods.updateDoc === "function") {
          // 1. users/{uid}: private details (phone, email, name, district)
          const userDocRef = firestoreMethods.doc(db, "users", user.id);
          await firestoreMethods.updateDoc(userDocRef, {
            name: trimmedName,
            email: trimmedEmail,
            phone: trimmedPhone,
            district: selectedDistrict,
            updatedAt: new Date().toISOString()
          });

          // 2. workers/{uid}: public details ONLY (NO phone, NO email! Preserves isVerified and status)
          const workerDocRef = firestoreMethods.doc(db, "workers", user.id);
          const clearRateVal = typeof firestoreMethods.deleteField === "function"
            ? firestoreMethods.deleteField()
            : null;
          await firestoreMethods.updateDoc(workerDocRef, {
            name: trimmedName,
            service: selectedService,
            district: selectedDistrict,
            experience: selectedExperience,
            availability: selectedAvailability,
            startingRateType: rateCheck.type,
            startingRateAmount: rateCheck.amount !== null ? rateCheck.amount : clearRateVal,
            updatedAt: new Date().toISOString()
          });
          invalidatePublicWorkersCache();
        }
      } catch (firestoreErr) {
        console.warn("[JKFixHub Worker Dashboard] Firestore update error:", firestoreErr?.message || firestoreErr);
        const isPermissionDenied =
          firestoreErr?.code === "permission-denied" ||
          /permission[- ]denied/i.test(firestoreErr?.message || "");
        const isUnverifiedEmail =
          user?.authProvider === "firebase" &&
          (auth?.currentUser?.emailVerified === false || user?.emailVerified === false);
        if (isPermissionDenied && isUnverifiedEmail) {
          setFeedback(
            "Please verify your email address before editing your profile. Check your inbox or resend verification.",
            true
          );
        } else {
          setFeedback("Failed to update profile in database.", true);
        }
        return;
      }
    } catch (firebaseErr) {
      console.warn("[JKFixHub Worker Dashboard] Firebase save notice:", firebaseErr?.message || firebaseErr);
      setFeedback("Failed to save profile changes.", true);
      return;
    }
  }

  // Update in-memory user & worker state
  const updatedUser = {
    ...user,
    name: trimmedName,
    email: trimmedEmail,
    phone: trimmedPhone,
    service: selectedService,
    district: selectedDistrict,
    experience: selectedExperience,
    availability: selectedAvailability,
    startingRateType: rateCheck.type,
    startingRateAmount: rateCheck.amount
  };
  setCurrentUser(updatedUser);
  saveApplicationProfile(user?.id || worker.id, {
    ...updatedUser,
    role: "worker"
  });

  let updatedWorker = {
    ...worker,
    name: trimmedName,
    service: selectedService,
    district: selectedDistrict,
    experience: selectedExperience,
    availability: selectedAvailability,
    startingRateType: rateCheck.type,
    startingRateAmount: rateCheck.amount
  };

  try {
    const res = setWorkerDemoProfile(worker.id, {
      name: trimmedName,
      service: selectedService,
      district: selectedDistrict,
      experience: selectedExperience,
      availability: selectedAvailability
    });
    if (res) {
      updatedWorker = {
        ...res,
        startingRateType: rateCheck.type,
        startingRateAmount: rateCheck.amount
      };
    }
  } catch (_) {}

  if (isWorkerOfficiallyVerified(updatedUser) && updatedUser.status === "active") {
    upsertDiscoveredWorker(updatedWorker);
  }

  recordSecurityEvent("PROFILE_UPDATED", "worker");
  closeModal("workerProfileEditModal");
  renderDashboard(updatedWorker);

  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("profile:updated"));
  }

  const feedbackEl = document.getElementById("workerDashboardFeedback");
  if (feedbackEl) setTextContent(feedbackEl, "Worker profile updated successfully.");

  if (editProfileOrigin === "home") {
    if (notifyToast) notifyToast("Worker profile updated successfully.");
  } else if (editProfileOrigin === "account") {
    openModal("authModal");
  } else {
    openModal("authModal");
    openWorkerDashboard();
  }
  } finally {
    restoreBtn();
  }
}

export function openWorkerDashboard(options = {}) {
  const focusActive = Boolean(options && typeof options === "object" && options.focusActive);
  pendingFocusActiveChat = focusActive;
  installWorkerReviewsSection();
  const worker = getActiveWorker();
  if (!worker) {
    pendingFocusActiveChat = false;
    return false;
  }

  if (typeof window !== "undefined" && window.location.hash !== "#worker-dashboard") {
    if (window.history?.replaceState) {
      window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}#worker-dashboard`);
    } else {
      window.location.hash = "#worker-dashboard";
    }
  }

  document.getElementById("authRoleSelection").hidden = true;
  document.getElementById("authAccountView").hidden = true;
  document.getElementById("workerDashboardView").hidden = false;
  const signedOutView = document.getElementById("authSignedOutView");
  if (signedOutView) signedOutView.hidden = true;
  const modal = document.querySelector("#authModal .modal");
  modal.classList.add("worker-dashboard-open");
  modal.setAttribute("aria-labelledby", "workerDashboardTitle");
  renderDashboard(worker);

  if (focusActive) {
    const feedbackEl = document.getElementById("workerDashboardFeedback");
    if (feedbackEl) setTextContent(feedbackEl, "Select an active job below to open its chat.");
  }

  // Load inline worker announcements inside Worker Dashboard view
  if (typeof document !== "undefined") {
    const view = document.getElementById("workerDashboardView");
    if (view) {
      let annEl = document.getElementById("workerDashboardAnnouncements");
      if (!annEl) {
        annEl = document.createElement("div");
        annEl.id = "workerDashboardAnnouncements";
        annEl.className = "dashboard-announcements-panel compact";
        annEl.hidden = true;
        const firstSection = view.querySelector(".dashboard-stats, .dashboard-section, .worker-dashboard-grid") || view.firstChild;
        if (firstSection && firstSection.parentNode) {
          firstSection.parentNode.insertBefore(annEl, firstSection);
        } else {
          view.prepend(annEl);
        }
      }
      fetchActiveAnnouncementsForAudience("workers")
        .then((items) => renderAnnouncementsIntoContainer(annEl, items))
        .catch(() => {});
    }
  }
  return true;
}

export function initializeWorkerDashboard({ showToast } = {}) {
  if (typeof showToast === "function") {
    notifyToast = showToast;
  }
  if (initialized) return;
  initialized = true;
  const view = document.getElementById("workerDashboardView");
  const form = document.getElementById("workerProfileEditForm");
  const editModal = document.getElementById("workerProfileEditModal");
  if (!view || !form || !editModal) return;
  installWorkerReviewsSection();

  const editExpSelect = document.getElementById("editWorkerExperience");
  const editCustomExpWrap = document.getElementById("editWorkerCustomExpWrap");
  const editCustomExpInput = document.getElementById("editWorkerCustomExpInput");
  const editCustomExpUnit = document.getElementById("editWorkerCustomExpUnit");
  const editExpError = document.getElementById("editWorkerExperienceError");

  if (editExpSelect) {
    editExpSelect.addEventListener("change", () => {
      const isCustom = editExpSelect.value === "custom";
      if (editCustomExpWrap) editCustomExpWrap.hidden = !isCustom;
      if (isCustom && editCustomExpInput) editCustomExpInput.focus();
      if (editExpError) setEditError(editExpSelect, "", editExpError);
    });
  }

  if (editCustomExpInput) {
    editCustomExpInput.addEventListener("input", () => {
      const raw = parseInt(editCustomExpInput.value, 10);
      if (editCustomExpUnit) {
        editCustomExpUnit.textContent = raw === 1 ? "year" : "years";
      }
      if (editExpError) setEditError(editExpSelect, "", editExpError);
    });
  }

  const editRateSelect = document.getElementById("editWorkerStartingRateType");
  const editRateWrap = document.getElementById("editWorkerStartingRateAmountWrap");
  const editRateInput = document.getElementById("editWorkerStartingRateAmount");
  const editRateErr = document.getElementById("editWorkerStartingRateError");
  if (editRateSelect && editRateWrap) {
    editRateSelect.addEventListener("change", () => {
      const needsAmount = ["visit_fee", "starting_at"].includes(editRateSelect.value);
      editRateWrap.hidden = !needsAmount;
      if (editRateInput) {
        editRateInput.max = editRateSelect.value === "visit_fee" ? "5000" : "50000";
        if (!needsAmount) editRateInput.value = "";
      }
      if (editRateErr) setEditError(editRateSelect, "", editRateErr);
    });
  }
  if (editRateInput && editRateErr) {
    editRateInput.addEventListener("input", () => {
      setEditError(editRateInput, "", editRateErr);
    });
  }

  document.getElementById("editWorkerProfileButton").addEventListener("click", openProfileEditor);
  form.addEventListener("submit", handleProfileSave);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !editModal.classList.contains("open") && isWorker() &&
      !document.getElementById("authModal").classList.contains("open")) {
      openModal("authModal");
      openWorkerDashboard();
    }
  });
  const dashAvailSelect = document.getElementById("workerDashboardAvailability");
  if (dashAvailSelect) {
    dashAvailSelect.addEventListener("change", async (event) => {
      const selectEl = event.currentTarget;
      const newAvail = selectEl.value;
      const worker = getActiveWorker();
      const user = getCurrentUser();
      const feedbackEl = document.getElementById("workerDashboardFeedback");
      if (!worker || !user) return;

      const previousAvail = ["Available", "Busy", "Offline"].includes(worker.availability)
        ? worker.availability
        : (["Available", "Busy", "Offline"].includes(user.availability) ? user.availability : "Available");

      if (!["Available", "Busy", "Offline"].includes(newAvail)) {
        selectEl.value = previousAvail;
        if (feedbackEl) setTextContent(feedbackEl, "Invalid availability status selected.");
        return;
      }

      const targetUid = user.firebaseUid || user.uid || user.id;

      if (user.authProvider === "firebase") {
        if (typeof navigator !== "undefined" && navigator.onLine === false) {
          selectEl.value = previousAvail;
          if (feedbackEl) setTextContent(feedbackEl, "Network connection error. Availability could not be saved.");
          return;
        }

        selectEl.disabled = true;
        if (feedbackEl) setTextContent(feedbackEl, "Saving availability...");
        try {
          const { db } = await initializeFirestoreClient();
          const firestoreMethods = await getFirestoreMethods();
          if (!db || !firestoreMethods || typeof firestoreMethods.updateDoc !== "function" || !targetUid) {
            throw new Error("Firestore client unavailable.");
          }
          const workerDocRef = firestoreMethods.doc(db, "workers", targetUid);
          await firestoreMethods.updateDoc(workerDocRef, {
            availability: newAvail,
            updatedAt: new Date().toISOString()
          });
        } catch (err) {
          console.warn("[JKFixHub Worker Dashboard] Availability update failed:", err?.message || err);
          selectEl.value = previousAvail;
          if (feedbackEl) {
            setTextContent(feedbackEl, "Could not save availability update. Please try again.");
          }
          return;
        } finally {
          selectEl.disabled = false;
        }
      }

      const updatedUser = { ...user, availability: newAvail };
      setCurrentUser(updatedUser);
      if (user.id) {
        try {
          saveApplicationProfile(user.id, { ...updatedUser, role: "worker" });
        } catch (_) {}
      }

      try {
        setWorkerDemoProfile(worker.id, { availability: newAvail });
      } catch (_) {}

      selectEl.value = newAvail;
      const availLabelEl = document.getElementById("workerDashboardAvailabilityLabel");
      if (availLabelEl) setTextContent(availLabelEl, newAvail);

      const accountAvailEl = document.getElementById("authWorkerAvailabilityValue");
      if (accountAvailEl) setTextContent(accountAvailEl, newAvail);

      if (feedbackEl) {
        setTextContent(
          feedbackEl,
          user.authProvider === "firebase"
            ? `Availability updated to ${newAvail} and saved.`
            : `Availability updated to ${newAvail} for this session.`
        );
      }

      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("jkfixhub:worker-availability-updated", {
          detail: { availability: newAvail, uid: targetUid }
        }));
      }
    });
  }

  const authModal = document.getElementById("authModal");
  if (authModal) {
    authModal.addEventListener("modal:close", () => {
      stopWorkerDashboardSubscription();
      const modal = document.querySelector("#authModal .modal");
      if (modal?.classList.contains("worker-dashboard-open")) {
        modal.classList.remove("worker-dashboard-open");
      }
      if (typeof window !== "undefined" && (window.location.hash === "#worker-dashboard" || window.location.hash === "#dashboard")) {
        window.history?.replaceState?.(null, "", `${window.location.pathname}${window.location.search}`);
      }
    });
  }

  view.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    if (target.closest("#authLogoutFromDashboard, #backToAccount")) {
      stopWorkerDashboardSubscription();
    }

    const shareCopyBtn = target.closest("#workerShareCopyBtn");
    if (shareCopyBtn) {
      const worker = getActiveWorker();
      const workerUid = worker?.workerUid || worker?.uid || worker?.id;
      const isPending = shareCopyBtn.dataset.workerSharePending === "true";
      const feedbackEl = document.getElementById("workerDashboardFeedback");
      if (workerUid) {
        copyWorkerProfileLink(workerUid, {
          showToast: notifyToast,
          feedbackEl,
          copiedMessage: isPending
            ? "Reserved link copied — becomes public after verification."
            : "Profile link copied!"
        });
      }
      return;
    }

    const shareNativeBtn = target.closest("#workerShareNativeBtn");
    if (shareNativeBtn && !shareNativeBtn.disabled) {
      const worker = getActiveWorker();
      const feedbackEl = document.getElementById("workerDashboardFeedback");
      if (worker) {
        shareWorkerProfile(worker, { showToast: notifyToast, feedbackEl });
      }
      return;
    }

    const workerActionButton = target.closest("[data-worker-action]");
    if (workerActionButton) {
      const worker = getActiveWorker();
      if (!worker) return;
      const action = workerActionButton.dataset.workerAction;
      const requestId = workerActionButton.dataset.requestId;
      if (!requestId || !action) return;

      const newStatus = action === "accept"
        ? "Accepted"
        : action === "reject"
        ? "Rejected"
        : action === "complete"
        ? "Completed"
        : null;
      if (!newStatus) return;

      workerActionButton.disabled = true;
      const parent = workerActionButton.closest(".dashboard-request-actions");
      if (parent) {
        parent.querySelectorAll("button").forEach((btn) => { btn.disabled = true; });
      }

      handleWorkerRequestAction(requestId, newStatus, worker, workerActionButton);
      return;
    }

    const contactToggleBtn = target.closest("[data-worker-contact-toggle]");
    if (contactToggleBtn) {
      const worker = getActiveWorker();
      const requestId = contactToggleBtn.dataset.workerContactToggle;
      if (worker && requestId) {
        handleWorkerContactShareToggle(requestId, worker, contactToggleBtn);
      }
      return;
    }

    const actionButton = target.closest("[data-request-action]");
    if (actionButton) {
      if (!getActiveWorker()) return;
      closeModal("authModal");
      openMaintenanceNotice("Request management");
      return;
    }

    const completeButton = target.closest("[data-demo-complete-request]");
    if (completeButton) {
      const requestId = completeButton.dataset.demoCompleteRequest;
      const worker = getActiveWorker();
      if (worker && requestId) {
        completeButton.disabled = true;
        handleWorkerRequestAction(requestId, "Completed", worker, completeButton);
      }
    }
  });
}
