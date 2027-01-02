// ==========================================
// #CUSTOMER_REQUESTS
// ==========================================

// Customer request history is connected to real Cloud Firestore data.
import { closeModal, openModal } from "./modals.js";
import {
  cancelCustomerRequest,
  getCustomerRequestById,
  getCustomerRequests,
  getCurrentUser,
  getReviewByRequestId,
  isCustomer,
  setStoredCustomerRequests,
  upsertStoredCustomerRequest,
  setStoredReviews,
  upsertStoredReview
} from "./store.js";
import {
  getCustomerFirestoreRequestsPage,
  subscribeToFirestoreRequest,
  updateFirestoreRequestStatus,
  getCustomerFirestoreReviews,
  getFirestoreReviewByRequestId,
  getFirestoreEstimatesForRequest,
  decideFirestoreEstimate,
  confirmCustomerRequestCompletion,
  getUserFixPassports,
  saveFixPassport,
  deleteFixPassport,
  linkCompletedJobToPassport,
  getPassportLinks,
  setFixPassportShare,
  revokeFixPassportShare
} from "./firestore-service.js";
import { computeEstimateSummary, buildEstimateCardNode } from "./estimates.js";
import {
  buildVerifiedJobEntry,
  buildManualPassportEntry,
  exportPassportsJson,
  buildFixPassportPanelNode
} from "./fix-passport.js";
import { hasCapability, recordSecurityEvent, setTextContent } from "./security.js";
import {
  fetchActiveAnnouncementsForAudience,
  renderAnnouncementsIntoContainer
} from "./platform-config.js";
import { mountPublicBadgeIfVerified } from "./badges.js";
import { buildCustomerContactHandoffPanel, isActiveJobStatus } from "./contact-handoff.js";
import { formatSafeDateTimeLabel } from "./chat-order.js";

let initialized = false;
let pendingCancellationId = null;
let customerDetailsUnsubscribe = null;
let activeDetailsRequestId = null;
let lastRequestsSyncError = "";

/**
 * Builds the authentic 3-state FixFlow ladder (Requested -> Accepted -> Completed)
 * or a separate terminal state banner for Cancelled / Rejected.
 * Never introduces or mutates statuses.
 */
export function buildFixFlowLadder(rawStatus) {
  const status = String(rawStatus || "Pending");
  const lower = status.toLowerCase();

  if (lower === "cancelled" || lower === "rejected") {
    const box = document.createElement("div");
    box.className = "sp-fixflow-terminal";
    box.setAttribute("role", "status");
    setTextContent(
      box,
      lower === "cancelled"
        ? "Cancelled — this request was stopped before acceptance."
        : "Declined — this professional was unavailable for this request."
    );
    return box;
  }

  const activeIdx = lower === "completed" ? 2 : (isActiveJobStatus(status) ? 1 : 0);
  const steps = ["Requested", "Accepted", "Completed"];
  const list = document.createElement("ol");
  list.className = "sp-fixflow-ladder";
  list.setAttribute("aria-label", `Request progress: ${steps[activeIdx]}`);

  steps.forEach((label, idx) => {
    const li = document.createElement("li");
    const isDone = idx < activeIdx || (lower === "completed" && idx === 2);
    const isCurrent = idx === activeIdx && lower !== "completed";
    li.className = `sp-ff-step${isDone ? " is-done" : ""}${isCurrent ? " is-current" : ""}`;
    if (isCurrent) li.setAttribute("aria-current", "step");

    const dot = document.createElement("span");
    dot.className = "sp-ff-dot";
    dot.setAttribute("aria-hidden", "true");
    setTextContent(dot, isDone ? "✓" : String(idx + 1));

    const txt = document.createElement("span");
    setTextContent(txt, label);

    li.append(dot, txt);
    list.appendChild(li);

    if (idx < steps.length - 1) {
      const conn = document.createElement("li");
      conn.className = `sp-ff-connector${idx < activeIdx ? " is-done" : ""}`;
      conn.setAttribute("aria-hidden", "true");
      list.appendChild(conn);
    }
  });

  return list;
}

function getNextActionHint(request) {
  const status = String(request?.status || "Pending");
  if (status === "Pending") return "Waiting for the worker to accept.";
  if (isActiveJobStatus(status)) return "Active job — coordinate details in private chat.";
  if (status === "Completed") {
    return getReviewByRequestId(request.id)
      ? "Completed and reviewed."
      : "Job completed — you can leave an honest review.";
  }
  if (status === "Cancelled") return "Request cancelled — choose another worker anytime.";
  if (status === "Rejected") return "Request declined — try another verified professional.";
  return "";
}

export function stopCustomerDetailsSubscription() {
  if (typeof customerDetailsUnsubscribe === "function") {
    try {
      customerDetailsUnsubscribe();
    } catch {}
    customerDetailsUnsubscribe = null;
  }
  activeDetailsRequestId = null;
}

function renderCustomerDetailsContactSlot(request) {
  const slot = document.getElementById("customerRequestDetailsContact");
  if (!slot) return;
  const panel = buildCustomerContactHandoffPanel(request);
  if (panel) {
    slot.replaceChildren(panel);
    slot.hidden = false;
  } else {
    slot.replaceChildren();
    slot.hidden = true;
  }
}

function startCustomerDetailsSubscription(requestId) {
  stopCustomerDetailsSubscription();
  if (!requestId) return;

  activeDetailsRequestId = requestId;

  subscribeToFirestoreRequest(requestId, (updatedRequest) => {
    if (!updatedRequest || !updatedRequest.status) return;
    if (activeDetailsRequestId !== requestId && activeDetailsRequestId !== updatedRequest.id) return;

    upsertStoredCustomerRequest(updatedRequest);
    renderCustomerSummary();

    const statusElement = document.getElementById("customerRequestDetailStatus");
    if (statusElement) {
      setTextContent(statusElement, updatedRequest.status);
      statusElement.className = `customer-request-status status-${updatedRequest.status.toLowerCase()}`;
    }

    const fixFlowSlot = document.getElementById("customerRequestDetailFixFlow");
    if (fixFlowSlot) {
      fixFlowSlot.replaceChildren(buildFixFlowLadder(updatedRequest.status));
    }

    const cancelButton = document.getElementById("customerRequestDetailsCancel");
    if (cancelButton) {
      cancelButton.hidden = updatedRequest.status !== "Pending";
    }

    const chatButton = document.getElementById("customerRequestDetailsChat");
    if (chatButton) {
      const isAccepted = isActiveJobStatus(updatedRequest.status);
      const isClosed = updatedRequest.status === "Completed" || updatedRequest.status === "Cancelled" || updatedRequest.status === "Rejected";
      chatButton.hidden = !isAccepted && updatedRequest.status !== "Completed" && updatedRequest.status !== "Cancelled";
      setTextContent(chatButton, isAccepted ? "Chat with Worker" : "View Chat History");
      chatButton.dataset.openCustomerChat = updatedRequest.id;
    }

    renderCustomerDetailsContactSlot(updatedRequest);

    // Also update request list in the background if rendered
    renderCustomerRequests();
  }).then((unsub) => {
    const detailsModal = document.getElementById("customerRequestDetailsModal");
    if (!detailsModal || !detailsModal.classList.contains("open") || activeDetailsRequestId !== requestId) {
      if (typeof unsub === "function") unsub();
      return;
    }
    customerDetailsUnsubscribe = unsub;
  });
}

function canViewCustomerRequests() {
  if (isCustomer() && hasCapability("customer", "viewOwnRequests")) return true;
  recordSecurityEvent("UNAUTHORIZED_UI_ACTION", getCurrentUser()?.role || null);
  return false;
}

function buildSummaryCard(label, value) {
  const card = document.createElement("article");
  const title = document.createElement("span");
  const count = document.createElement("strong");
  card.className = "customer-request-summary-card";
  setTextContent(title, label);
  setTextContent(count, value);
  card.append(title, count);
  return card;
}

function installCustomerEntryPoints() {
  const account = document.getElementById("authAccountView");
  const actions = document.querySelector("#authAccountView .auth-account-actions");
  const navActions = document.querySelector(".nav-actions");
  if (!account || !actions || !navActions) return;

  const summary = document.createElement("section");
  const heading = document.createElement("div");
  const title = document.createElement("h3");
  const note = document.createElement("span");
  const statistics = document.createElement("div");
  const button = document.createElement("button");
  const navButton = document.createElement("button");

  summary.id = "customerAccountRequestSummary";
  summary.className = "customer-account-request-summary";
  summary.hidden = true;
  heading.className = "customer-account-request-heading";
  setTextContent(title, "Your Requests");
  setTextContent(note, "Active session");
  heading.append(title, note);
  statistics.id = "customerAccountRequestStatistics";
  statistics.className = "customer-account-request-statistics";
  button.id = "openMyRequests";
  button.className = "button subtle";
  button.type = "button";
  setTextContent(button, "View My Requests");
  summary.append(heading, statistics, button);
  actions.insertAdjacentElement("afterend", summary);

  navButton.id = "myRequestsButton";
  navButton.className = "nav-button subtle";
  navButton.type = "button";
  navButton.hidden = true;
  setTextContent(navButton, "My Requests");
  navActions.append(navButton);
}

function renderCustomerSummary() {
  if (typeof document === "undefined") return;
  const summary = document.getElementById("customerAccountRequestSummary");
  const statistics = document.getElementById("customerAccountRequestStatistics");
  const navButton = document.getElementById("myRequestsButton");
  if (!summary || !statistics || !navButton) return;

  if (!isCustomer()) {
    summary.hidden = true;
    navButton.hidden = true;
    return;
  }

  const requests = getCustomerRequests();
  const counts = [
    ["Total", requests.length],
    ["Pending", requests.filter((request) => request.status === "Pending").length],
    ["Accepted", requests.filter((request) => isActiveJobStatus(request.status)).length],
    ["Completed", requests.filter((request) => request.status === "Completed").length],
    ["Cancelled", requests.filter((request) => request.status === "Cancelled").length]
  ];
  statistics.replaceChildren(...counts.map(([label, value]) => buildSummaryCard(label, value)));
  summary.hidden = false;
  navButton.hidden = false;
}

function setRequestsFeedback(message) {
  setTextContent(document.getElementById("customerRequestsFeedback"), message);
}

let custRequestsCursor = null;
let custRequestsHasMore = false;
let custRequestsLoadingMore = false;
const CUST_REQUESTS_PAGE_SIZE = 25;

export async function syncCustomerRequestsFromFirestore() {
  lastRequestsSyncError = "";
  custRequestsCursor = null;
  custRequestsHasMore = false;
  custRequestsLoadingMore = false;
  const currentUser = getCurrentUser();
  if (!currentUser) return { ok: true };
  const customerUid = currentUser.firebaseUid || currentUser.id;
  try {
    const page = await getCustomerFirestoreRequestsPage(customerUid, { pageSize: CUST_REQUESTS_PAGE_SIZE, cursor: null });
    if (page && page.fromFirestore) {
      setStoredCustomerRequests(page.requests || []);
      custRequestsHasMore = Boolean(page.hasMore);
      custRequestsCursor = page.nextCursor || null;
    }
  } catch (err) {
    lastRequestsSyncError = "We couldn’t load your requests right now. Showing any saved session data.";
    console.warn("[JKFixHub Customer] Firestore requests sync notice:", err);
  }

  try {
    const firestoreReviews = await getCustomerFirestoreReviews(customerUid);
    if (firestoreReviews && firestoreReviews.length) {
      setStoredReviews(firestoreReviews);
    }
  } catch (err) {
    console.warn("[JKFixHub Customer] Firestore reviews sync notice:", err);
  }
  return { ok: !lastRequestsSyncError, error: lastRequestsSyncError };
}

async function loadMoreCustomerRequests() {
  if (!custRequestsHasMore || custRequestsLoadingMore || !custRequestsCursor) return;
  const currentUser = getCurrentUser();
  if (!currentUser) return;
  const customerUid = currentUser.firebaseUid || currentUser.id;
  custRequestsLoadingMore = true;
  renderCustomerRequests();
  try {
    const page = await getCustomerFirestoreRequestsPage(customerUid, {
      pageSize: CUST_REQUESTS_PAGE_SIZE,
      cursor: custRequestsCursor
    });
    const existing = getCustomerRequests();
    const seen = new Set(existing.map((r) => String(r.id || r.requestId)));
    const merged = [...existing];
    for (const r of page?.requests || []) {
      const k = String(r.id || r.requestId);
      if (!seen.has(k)) {
        seen.add(k);
        merged.push(r);
      }
    }
    setStoredCustomerRequests(merged);
    custRequestsHasMore = Boolean(page?.hasMore);
    custRequestsCursor = page?.nextCursor || null;
  } catch (_) {
    setRequestsFeedback(navigator.onLine === false ? "Offline — reconnect to load older requests." : "Could not load older requests. Tap to retry.");
  } finally {
    custRequestsLoadingMore = false;
    renderCustomerRequests();
  }
}

function buildRequestCard(request) {
  const card = document.createElement("article");
  const details = document.createElement("div");
  const worker = document.createElement("h3");
  const service = document.createElement("p");
  const description = document.createElement("p");
  const metadata = document.createElement("div");
  const district = document.createElement("span");
  const timestamp = document.createElement("span");
  const status = document.createElement("span");
  const actions = document.createElement("div");
  const detailsButton = document.createElement("button");

  card.className = "customer-request-card";
  details.className = "customer-request-card-main";
  const workerHeader = document.createElement("div");
  workerHeader.className = "jk-identity-inline";
  setTextContent(worker, request.workerName);
  workerHeader.appendChild(worker);
  const workerUid = request.workerUid || (request.workerId ? String(request.workerId) : null);
  if (workerUid) {
    const badgeSlot = document.createElement("span");
    badgeSlot.className = "jk-badge-slot";
    workerHeader.appendChild(badgeSlot);
    mountPublicBadgeIfVerified(badgeSlot, workerUid, "worker", { compact: true, forceRefresh: true }).catch(() => {});
  }
  setTextContent(service, request.service);
  setTextContent(description, request.description);
  metadata.className = "customer-request-card-meta";
  setTextContent(district, request.district);
  setTextContent(timestamp, `Created · ${formatSafeDateTimeLabel(request.createdAt, "Recently")}`);
  metadata.append(district, timestamp);
  const nextHint = document.createElement("p");
  nextHint.className = "sp-next-action-hint";
  setTextContent(nextHint, getNextActionHint(request));
  details.append(workerHeader, service, description, metadata, buildFixFlowLadder(request.status), nextHint);
  status.className = `customer-request-status status-${request.status.toLowerCase()}`;
  setTextContent(status, request.status);
  actions.className = "customer-request-card-actions";
  detailsButton.className = "button subtle";
  detailsButton.type = "button";
  detailsButton.dataset.customerRequestDetails = request.id;
  setTextContent(detailsButton, "View Details");
  actions.append(detailsButton);

  if (request.status === "Pending") {
    const cancelButton = document.createElement("button");
    const chatLocked = document.createElement("span");
    cancelButton.className = "button subtle";
    cancelButton.type = "button";
    cancelButton.dataset.customerRequestCancel = request.id;
    setTextContent(cancelButton, "Cancel Request");
    actions.append(cancelButton);
    chatLocked.className = "customer-chat-locked";
    setTextContent(chatLocked, "Chat locked · available after worker acceptance");
    actions.append(chatLocked);
  } else if (isActiveJobStatus(request.status)) {
    const handoffPanel = buildCustomerContactHandoffPanel(request);
    if (handoffPanel) {
      details.append(handoffPanel);
    }

    const chatButton = document.createElement("button");
    chatButton.className = "button primary";
    chatButton.type = "button";
    chatButton.dataset.openCustomerChat = request.id;
    setTextContent(chatButton, "Chat with Worker");
    actions.append(chatButton);
  } else if (request.status === "Completed") {
    const review = getReviewByRequestId(request.id);
    if (review) {
      const reviewedBadge = document.createElement("span");
      reviewedBadge.className = "customer-reviewed-badge";
      const ratingNum = Number(review.rating);
      const ratingSuffix = Number.isInteger(ratingNum) && ratingNum >= 1 && ratingNum <= 5
        ? ` · ${ratingNum.toFixed(1)} ★`
        : "";
      setTextContent(reviewedBadge, `Reviewed${ratingSuffix}`);
      actions.append(reviewedBadge);
    }
    const reviewButton = document.createElement("button");
    reviewButton.type = "button";
    if (review) {
      reviewButton.className = "button subtle";
      reviewButton.dataset.viewReview = request.id;
      setTextContent(reviewButton, "View Your Review");
    } else {
      reviewButton.className = "button primary";
      reviewButton.dataset.leaveReview = request.id;
      setTextContent(reviewButton, "Leave a Review");
    }
    actions.append(reviewButton);
    const chatHistoryBtn = document.createElement("button");
    chatHistoryBtn.type = "button";
    chatHistoryBtn.className = "button subtle btn-customer-chat-history";
    chatHistoryBtn.dataset.openCustomerChat = request.id;
    setTextContent(chatHistoryBtn, "Chat History");
    actions.append(chatHistoryBtn);
  } else {
    const unavailable = document.createElement("span");
    unavailable.className = "customer-chat-locked";
    setTextContent(unavailable, "Chat unavailable");
    actions.append(unavailable);
  }

  const side = document.createElement("div");
  side.className = "customer-request-card-side";
  side.append(status, actions);
  card.append(details, side);
  return card;
}

function renderCustomerRequests() {
  if (!canViewCustomerRequests()) return false;
  const list = document.getElementById("customerRequestsList");
  const empty = document.getElementById("customerRequestsEmpty");
  const requests = getCustomerRequests();

  list.setAttribute("aria-busy", "false");
  if (lastRequestsSyncError && requests.length === 0) {
    const errBox = document.createElement("div");
    errBox.className = "sp-req-error";
    errBox.setAttribute("role", "alert");
    const msg = document.createElement("p");
    setTextContent(msg, lastRequestsSyncError);
    const retryBtn = document.createElement("button");
    retryBtn.type = "button";
    retryBtn.className = "button primary";
    setTextContent(retryBtn, "Try again");
    retryBtn.addEventListener("click", () => openCustomerRequests());
    errBox.append(msg, retryBtn);
    list.replaceChildren(errBox);
    empty.hidden = true;
    setRequestsFeedback(lastRequestsSyncError);
    renderCustomerSummary();
    return true;
  }

  const nodes = requests.map(buildRequestCard);
  if (custRequestsHasMore && custRequestsCursor) {
    const moreWrap = document.createElement("div");
    moreWrap.className = "pagination-bar";
    const moreBtn = document.createElement("button");
    moreBtn.type = "button";
    moreBtn.id = "customerRequestsLoadMoreBtn";
    moreBtn.className = "button subtle";
    moreBtn.disabled = custRequestsLoadingMore;
    setTextContent(moreBtn, custRequestsLoadingMore ? "Loading older..." : "Load older requests");
    moreBtn.addEventListener("click", () => loadMoreCustomerRequests());
    moreWrap.appendChild(moreBtn);
    nodes.push(moreWrap);
  }
  list.replaceChildren(...nodes);
  empty.hidden = requests.length > 0;
  setRequestsFeedback(
    lastRequestsSyncError
      ? lastRequestsSyncError
      : requests.length
        ? `${requests.length}${custRequestsHasMore ? "+" : ""} request${requests.length === 1 ? "" : "s"} loaded.`
        : ""
  );
  renderCustomerSummary();

  // V38 My FixPassports private appliance history panel (reuses completed jobs — zero duplication!)
  const curUser = getCurrentUser();
  const ownerUid = curUser?.firebaseUid || curUser?.id;
  if (ownerUid && list.parentElement) {
    let fpSlot = document.getElementById("myFixPassportsSlot");
    if (!fpSlot) {
      fpSlot = document.createElement("div");
      fpSlot.id = "myFixPassportsSlot";
      list.parentElement.appendChild(fpSlot);
    }
    const renderFp = (passports) => {
      fpSlot.replaceChildren(
        buildFixPassportPanelNode({
          passports,
          completedRequests: requests.filter((r) => r.status === "Completed"),
          onCreate: async (data) => {
            const id = `fp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
            const res = await saveFixPassport({ id, ownerUid, ...data, manualEntries: [] });
            if (res.success) renderFp([{ ...res.passport, entries: [], linkedRequestIds: [] }, ...passports]);
          },
          onLinkJob: async (p, req) => {
            const ests = await getFirestoreEstimatesForRequest(req.id, { limitCount: 10 });
            const acc = ests.find((e) => e.status === "accepted") || null;
            const res = await linkCompletedJobToPassport({ passportId: p.id, ownerUid, request: req, acceptedEstimate: acc });
            if (res.success) {
              const vEntry = buildVerifiedJobEntry(req, acc);
              const updated = {
                ...p,
                entries: [...(p.entries || []), vEntry],
                linkedRequestIds: Array.from(new Set([...(p.linkedRequestIds || []), String(req.id)]))
              };
              renderFp(passports.map((x) => (x.id === p.id ? updated : x)));
            }
          },
          onAddManual: async (p) => {
            const note = typeof window !== "undefined" ? window.prompt("Manual service note (e.g. Filter cleaned):") : "";
            const entry = buildManualPassportEntry({ summary: note || "" });
            if (!entry) return;
            const nextManual = [...(p.manualEntries || []), entry];
            const res = await saveFixPassport({ ...p, manualEntries: nextManual });
            if (res.success) {
              const updated = { ...res.passport, entries: [...(p.entries || []), entry], linkedRequestIds: p.linkedRequestIds || [] };
              renderFp(passports.map((x) => (x.id === p.id ? updated : x)));
            }
          },
          onToggleShare: async (p, workerUid, currentlyShared) => {
            const targetReq = p.sharedRequestId
              ? (requests || []).find((r) => String(r.id) === String(p.sharedRequestId))
              : (requests || []).find((r) => String(r.workerUid) === String(workerUid));
            if (currentlyShared && targetReq) {
              const res = await revokeFixPassportShare(targetReq.id);
              if (res.success) renderFp(passports.map((x) => (x.id === p.id ? { ...x, sharedWithWorkerUids: [], sharedRequestId: null } : x)));
            } else if (workerUid && targetReq) {
              const summaryEntries = (p.entries || []).slice(-5).map((e) => ({ date: e.date, service: e.service || "Service", summary: e.summary }));
              const res = await setFixPassportShare({ requestId: targetReq.id, ownerUid, workerUid, passport: p, selectedEntries: summaryEntries, revoked: false });
              if (res.success) renderFp(passports.map((x) => (x.id === p.id ? { ...x, sharedWithWorkerUids: [workerUid], sharedRequestId: targetReq.id } : x)));
            }
          },
          onDelete: async (p) => {
            const res = await deleteFixPassport(p.id);
            if (res.success) renderFp(passports.filter((x) => x.id !== p.id));
          },
          onExport: () => {
            const json = exportPassportsJson(passports);
            try {
              const blob = new Blob([json], { type: "application/json" });
              const a = document.createElement("a");
              a.href = URL.createObjectURL(blob);
              a.download = "jkfixhub-fixpassports.json";
              a.click();
              URL.revokeObjectURL(a.href);
            } catch (_) {}
          }
        })
      );
    };
    getUserFixPassports(ownerUid).then(async (rawList) => {
      const hydrated = await Promise.all(rawList.map(async (p) => {
        const links = await getPassportLinks(p.id);
        const vEntries = links.map((l) => ({ source: "verified_job", requestId: l.requestId, service: l.service, workerName: l.workerName, summary: l.summary, acceptedEstimateInr: l.acceptedEstimateInr, customerConfirmed: l.customerConfirmed, date: l.linkedAt }));
        return { ...p, linkedRequestIds: links.map((l) => String(l.requestId)), entries: [...vEntries, ...(p.manualEntries || [])] };
      }));
      renderFp(hydrated);
    }).catch(() => {});
  }
  return true;
}

export async function openCustomerRequests(options = {}) {
  const focusActive = Boolean(options && typeof options === "object" && options.focusActive);
  if (!canViewCustomerRequests()) return false;
  if (typeof window !== "undefined" && window.location.hash !== "#requests") {
    if (window.history?.replaceState) {
      window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}#requests`);
    } else {
      window.location.hash = "#requests";
    }
  }
  document.getElementById("nav")?.classList.remove("open");
  document.getElementById("menuButton")?.setAttribute("aria-expanded", "false");
  closeModal("authModal");
  openModal("customerRequestsModal");

  const listEl = document.getElementById("customerRequestsList");
  const emptyEl = document.getElementById("customerRequestsEmpty");
  if (listEl) {
    listEl.setAttribute("aria-busy", "true");
    const loadBox = document.createElement("div");
    loadBox.className = "sp-req-loading";
    loadBox.setAttribute("role", "status");
    setTextContent(loadBox, "Loading your requests…");
    listEl.replaceChildren(loadBox);
  }
  if (emptyEl) emptyEl.hidden = true;
  setRequestsFeedback("Loading your requests…");

  await syncCustomerRequestsFromFirestore();
  if (!renderCustomerRequests()) return false;

  if (focusActive) {
    setRequestsFeedback("Select an active request below to open its chat.");
    const firstChatBtn = document.querySelector('#customerRequestsList [data-open-customer-chat]');
    const firstActiveCard = firstChatBtn?.closest(".customer-request-card") || firstChatBtn;
    if (firstActiveCard && typeof firstActiveCard.scrollIntoView === "function") {
      setTimeout(() => {
        firstActiveCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }, 60);
    }
  }

  // Load inline customer announcements inside Customer Requests modal
  if (typeof document !== "undefined") {
    const modal = document.getElementById("customerRequestsModal");
    const feedbackEl = document.getElementById("customerRequestsFeedback");
    if (modal && feedbackEl && feedbackEl.parentNode) {
      let annEl = document.getElementById("customerRequestsAnnouncements");
      if (!annEl) {
        annEl = document.createElement("div");
        annEl.id = "customerRequestsAnnouncements";
        annEl.className = "dashboard-announcements-panel compact";
        annEl.hidden = true;
        feedbackEl.parentNode.insertBefore(annEl, feedbackEl);
      }
      fetchActiveAnnouncementsForAudience("customers")
        .then((items) => renderAnnouncementsIntoContainer(annEl, items))
        .catch(() => {});
    }
  }
  return true;
}

export async function refreshCustomerRequestSummary() {
  await syncCustomerRequestsFromFirestore();
  renderCustomerSummary();
}

function showCustomerRequestsAgain(message = "") {
  if (!isCustomer()) return;
  renderCustomerRequests();
  if (message) setRequestsFeedback(message);
  openModal("customerRequestsModal");
}

function showRequestDetails(id) {
  if (!canViewCustomerRequests()) return;
  const request = getCustomerRequestById(id);
  if (!request) {
    setRequestsFeedback("That request is unavailable.");
    return;
  }

  const fields = [
    ["customerRequestDetailWorker", request.workerName],
    ["customerRequestDetailService", request.service],
    ["customerRequestDetailDistrict", request.district],
    ["customerRequestDetailDescription", request.description],
    ["customerRequestDetailLocation", request.customerLocation],
    ["customerRequestDetailStatus", request.status],
    ["customerRequestDetailCreatedAt", `Created · ${formatSafeDateTimeLabel(request.createdAt, "Recently")}`]
  ];
  for (const [id, value] of fields) {
    setTextContent(document.getElementById(id), value);
  }

  const statusElement = document.getElementById("customerRequestDetailStatus");
  statusElement.className = `customer-request-status status-${request.status.toLowerCase()}`;
  const fixFlowSlot = document.getElementById("customerRequestDetailFixFlow");
  if (fixFlowSlot) {
    fixFlowSlot.replaceChildren(buildFixFlowLadder(request.status));
  }
  const cancelButton = document.getElementById("customerRequestDetailsCancel");
  cancelButton.hidden = request.status !== "Pending";
  cancelButton.dataset.customerRequestCancel = request.id;

  const chatButton = document.getElementById("customerRequestDetailsChat");
  const isAccepted = isActiveJobStatus(request.status);
  if (chatButton) {
    const isClosed = request.status === "Completed" || request.status === "Cancelled";
    chatButton.hidden = !isAccepted && !isClosed;
    setTextContent(chatButton, isAccepted ? "Chat with Worker" : "View Chat History");
    chatButton.dataset.openCustomerChat = request.id;
  }

  renderCustomerDetailsContactSlot(request);

  // V36 Estimate slot + separate Customer Completion Confirmation inside Request Detail / Job Pass
  const detailsModalBody = document.getElementById("customerRequestDetailFixFlow")?.parentElement;
  if (detailsModalBody) {
    let estSlot = document.getElementById("customerRequestDetailEstimateSlot");
    if (!estSlot) {
      estSlot = document.createElement("div");
      estSlot.id = "customerRequestDetailEstimateSlot";
      detailsModalBody.appendChild(estSlot);
    }
    estSlot.replaceChildren();
    if (isActiveJobStatus(request.status) || request.status === "Completed") {
      const mountEstimates = async () => {
        const list = await getFirestoreEstimatesForRequest(request.id);
        if (activeDetailsRequestId !== id) return;
        const summary = computeEstimateSummary(list);
        const estToShow = summary.latest || null;
        const card = buildEstimateCardNode({
          estimate: estToShow,
          role: "customer",
          onAccept: async (est) => {
            const uid = getCurrentUser()?.firebaseUid || getCurrentUser()?.id;
            const res = await decideFirestoreEstimate({ estimateId: est.id, decision: "accepted", actorUid: uid });
            if (res.success) {
              setRequestsFeedback("Estimate accepted (saved as read-only record).");
              mountEstimates();
            } else {
              setRequestsFeedback(res.error || "Could not accept estimate.");
            }
          },
          onDecline: async (est) => {
            const uid = getCurrentUser()?.firebaseUid || getCurrentUser()?.id;
            const res = await decideFirestoreEstimate({ estimateId: est.id, decision: "declined", actorUid: uid });
            if (res.success) {
              setRequestsFeedback("Estimate declined. Ask the worker in chat for a revised quote.");
              mountEstimates();
            } else {
              setRequestsFeedback(res.error || "Could not decline estimate.");
            }
          }
        });
        estSlot.replaceChildren(card);
        if (summary.latestAccepted && estToShow && estToShow.id !== summary.latestAccepted.id) {
          const prevLabel = document.createElement("p");
          prevLabel.className = "sp-estimate-note";
          prevLabel.textContent = `Previously accepted version preserved: v${summary.latestAccepted.version} (₹${summary.latestAccepted.totalInr})`;
          estSlot.appendChild(prevLabel);
        }
      };
      mountEstimates().catch(() => {});
    }

    let confirmSlot = document.getElementById("customerRequestConfirmCompletionSlot");
    if (!confirmSlot) {
      confirmSlot = document.createElement("div");
      confirmSlot.id = "customerRequestConfirmCompletionSlot";
      detailsModalBody.appendChild(confirmSlot);
    }
    confirmSlot.replaceChildren();
    if (request.status === "Completed") {
      const box = document.createElement("div");
      box.className = "sp-completion-confirm-box";
      if (request.customerConfirmedCompletion === true) {
        const done = document.createElement("span");
        done.className = "sp-estimate-badge";
        done.textContent = "Repair completion confirmed by you ✓";
        box.appendChild(done);
      } else {
        const txt = document.createElement("span");
        txt.className = "sp-estimate-note";
        txt.textContent = "Worker marked this job Completed. Confirm once the repair is actually done.";
        const cBtn = document.createElement("button");
        cBtn.type = "button";
        cBtn.id = "customerConfirmRepairBtn";
        cBtn.className = "button primary";
        cBtn.textContent = "Confirm Repair Completed";
        cBtn.addEventListener("click", async () => {
          cBtn.disabled = true;
          cBtn.textContent = "Confirming...";
          const res = await confirmCustomerRequestCompletion({ requestId: request.id });
          if (res.success) {
            upsertStoredCustomerRequest({ ...request, customerConfirmedCompletion: true, customerConfirmedAt: res.confirmedAt });
            const done = document.createElement("span");
            done.className = "sp-estimate-badge";
            done.textContent = "Repair completion confirmed by you ✓";
            box.replaceChildren(done);
          } else {
            cBtn.disabled = false;
            cBtn.textContent = "Confirm Repair Completed";
            setRequestsFeedback(res.error || "Could not confirm completion.");
          }
        });
        box.append(txt, cBtn);
      }
      confirmSlot.appendChild(box);
    }
  }

  const reviewButton = document.getElementById("customerRequestDetailsReview");
  if (reviewButton) {
    if (request.status === "Completed") {
      const review = getReviewByRequestId(request.id);
      reviewButton.hidden = false;
      if (review) {
        reviewButton.className = "button subtle";
        reviewButton.dataset.viewReview = request.id;
        delete reviewButton.dataset.leaveReview;
        setTextContent(reviewButton, "View Your Review");
      } else {
        reviewButton.className = "button primary";
        reviewButton.dataset.leaveReview = request.id;
        delete reviewButton.dataset.viewReview;
        setTextContent(reviewButton, "Leave a Review");

        // Async check against Firestore if review hasn't been cached yet
        getFirestoreReviewByRequestId(request.id).then((freshReview) => {
          if (freshReview && activeDetailsRequestId === id) {
            upsertStoredReview(freshReview);
            reviewButton.className = "button subtle";
            reviewButton.dataset.viewReview = request.id;
            delete reviewButton.dataset.leaveReview;
            setTextContent(reviewButton, "View Your Review");
          }
        }).catch(() => {});
      }
    } else {
      reviewButton.hidden = true;
    }
  }
  closeModal("customerRequestsModal");
  openModal("customerRequestDetailsModal");

  if (request.status === "Pending" || isAccepted) {
    startCustomerDetailsSubscription(request.id);
  } else {
    stopCustomerDetailsSubscription();
  }
}

function showCancellationConfirmation(id) {
  stopCustomerDetailsSubscription();
  if (!canViewCustomerRequests()) return;
  const request = getCustomerRequestById(id);
  if (!request || request.status !== "Pending") {
    setRequestsFeedback("Only pending requests can be cancelled.");
    return;
  }

  pendingCancellationId = request.id;
  setTextContent(
    document.getElementById("cancelCustomerRequestCopy"),
    `Cancel your ${request.service} request for ${request.workerName}? It will remain in your session history as Cancelled.`
  );
  closeModal("customerRequestsModal");
  closeModal("customerRequestDetailsModal");
  openModal("cancelCustomerRequestModal");
}

async function confirmCancellation() {
  stopCustomerDetailsSubscription();
  if (!canViewCustomerRequests() || !pendingCancellationId) {
    pendingCancellationId = null;
    return;
  }

  const reqId = pendingCancellationId;
  const currentUser = getCurrentUser();
  const customerUid = currentUser?.firebaseUid || currentUser?.id || currentUser?.uid;

  if (!customerUid) {
    pendingCancellationId = null;
    closeModal("cancelCustomerRequestModal");
    showCustomerRequestsAgain("Sign-in required to cancel requests.");
    return;
  }

  const confirmBtn = document.getElementById("confirmCustomerRequestCancel");
  const originalText = confirmBtn ? confirmBtn.textContent : "Confirm Cancellation";
  if (confirmBtn) {
    confirmBtn.disabled = true;
    confirmBtn.textContent = "Cancelling...";
  }

  try {
    const res = await updateFirestoreRequestStatus(reqId, "Cancelled", customerUid);
    if (!res.success) {
      if (confirmBtn) {
        confirmBtn.disabled = false;
        confirmBtn.textContent = originalText;
      }
      pendingCancellationId = null;
      closeModal("cancelCustomerRequestModal");
      await syncCustomerRequestsFromFirestore();
      showCustomerRequestsAgain(res.error || "Unable to cancel request. It may have already been accepted.");
      return;
    }

    cancelCustomerRequest(reqId);
    pendingCancellationId = null;
    if (confirmBtn) {
      confirmBtn.disabled = false;
      confirmBtn.textContent = originalText;
    }
    closeModal("cancelCustomerRequestModal");
    await syncCustomerRequestsFromFirestore();
    showCustomerRequestsAgain("Request cancelled successfully.");
  } catch (err) {
    if (confirmBtn) {
      confirmBtn.disabled = false;
      confirmBtn.textContent = originalText;
    }
    pendingCancellationId = null;
    closeModal("cancelCustomerRequestModal");
    await syncCustomerRequestsFromFirestore();
    showCustomerRequestsAgain(err?.message || "Failed to cancel request. Please try again.");
  }
}

function handleCustomerRequestClick(event) {
  const target = event.target;
  if (!(target instanceof Element)) return;

  if (target.closest("#myRequestsButton, #openMyRequests")) {
    openCustomerRequests();
    return;
  }
  if (target.closest("#customerRequestsBack")) {
    stopCustomerDetailsSubscription();
    closeModal("customerRequestsModal");
    openModal("authModal");
    return;
  }
  if (target.closest("#customerRequestsBrowse")) {
    stopCustomerDetailsSubscription();
    closeModal("customerRequestsModal");
    document.getElementById("find-worker").scrollIntoView({ behavior: "smooth" });
    return;
  }
  if (target.closest("#customerRequestDetailsCancel")) {
    showCancellationConfirmation(target.closest("#customerRequestDetailsCancel").dataset.customerRequestCancel);
    return;
  }
  if (target.closest("#confirmCustomerRequestCancel")) {
    confirmCancellation();
    return;
  }

  const detailsButton = target.closest("[data-customer-request-details]");
  if (detailsButton) {
    showRequestDetails(detailsButton.dataset.customerRequestDetails);
    return;
  }
  const cancelButton = target.closest("[data-customer-request-cancel]");
  if (cancelButton) {
    showCancellationConfirmation(cancelButton.dataset.customerRequestCancel);
    return;
  }

  if (target === document.getElementById("customerRequestDetailsModal") ||
      target.closest('[data-close="customerRequestDetailsModal"]')) {
    stopCustomerDetailsSubscription();
    window.setTimeout(() => showCustomerRequestsAgain(), 0);
  } else if (target === document.getElementById("cancelCustomerRequestModal") ||
      target.closest('[data-close="cancelCustomerRequestModal"]')) {
    pendingCancellationId = null;
    window.setTimeout(() => showCustomerRequestsAgain(), 0);
  }
}

export function initializeCustomerRequests() {
  if (initialized) return;
  initialized = true;
  installCustomerEntryPoints();

  document.addEventListener("click", handleCustomerRequestClick);
  document.addEventListener("click", (event) => {
    const target = event.target;
    if (target instanceof Element && target.closest(
      "#authAccount, #authLogout, #authLogoutFromDashboard, [data-auth-role='customer'], [data-auth-role='worker']"
    )) {
      window.setTimeout(renderCustomerSummary, 0);
    }
  });
  const custModal = document.getElementById("customerRequestsModal");
  if (custModal) {
    custModal.addEventListener("modal:close", () => {
      stopCustomerDetailsSubscription();
      if (typeof window !== "undefined" && (window.location.hash === "#requests" || window.location.hash === "#my-requests")) {
        window.history?.replaceState?.(null, "", `${window.location.pathname}${window.location.search}`);
      }
    });
  }

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    const shouldReturn = document.getElementById("customerRequestDetailsModal").classList.contains("open") ||
      document.getElementById("cancelCustomerRequestModal").classList.contains("open");
    if (shouldReturn) {
      stopCustomerDetailsSubscription();
      window.setTimeout(() => {
        pendingCancellationId = null;
        showCustomerRequestsAgain();
      }, 0);
    }
  }, true);
}
