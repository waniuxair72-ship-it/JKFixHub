// ==========================================
// #SMART_HOME_LOGIC
// ==========================================

// Role-Based Smart Home for authenticated customers and workers.
// Preserves existing public hero and navigation structure for unauthenticated users.

import {
  getCurrentUser,
  getUserRole,
  isAuthenticated,
  isCustomer,
  isWorker,
  getWorkerById,
  getCustomerRequests,
  getWorkerCustomerRequests,
  setWorkerDemoProfile,
  setCurrentUser,
  saveApplicationProfile,
  setStoredCustomerRequests,
  getReviewsForWorker,
  calculateWorkerRating,
  replaceWorkerStoredReviews
} from "./store.js";
import { openCustomerRequests, syncCustomerRequestsFromFirestore } from "./customer-requests.js";
import { openWorkerDashboard, openProfileEditor } from "./worker-dashboard.js";
import { getWorkerFirestoreRequests, getWorkerFirestoreReviewsWithMeta } from "./firestore-service.js";
import { openChatForRequest } from "./chat.js";
import { openModal } from "./modals.js";
import { setView } from "./navigation.js";
import { setTextContent } from "./security.js";
import { initializeFirestoreClient, getFirestoreMethods } from "./firebase-config.js";
import { isAuthReady, whenAuthReady, getPersistedSessionRole } from "./auth.js";
import {
  fetchActiveAnnouncementsForAudience,
  renderAnnouncementsIntoContainer
} from "./platform-config.js";
import { createVerifiedCustomerBadge, createVerifiedWorkerBadge } from "./badges.js";
import { isCustomerOfficiallyVerified, isWorkerOfficiallyVerified } from "./membership-schema.js";

let initialized = false;
let isCustomerSyncing = false;
let isWorkerSyncing = false;
let smartHomeToastFn = null;
let workerPollIntervalId = null;
let workerVisibilityBound = false;
let lastKnownWorkerPendingCount = null;
let lastKnownWorkerUid = null;

const WORKER_FOREGROUND_POLL_MS = 60000;

function stopWorkerForegroundRefresh() {
  if (workerPollIntervalId !== null) {
    clearInterval(workerPollIntervalId);
    workerPollIntervalId = null;
  }
}

async function syncWorkerHomeRequests({ notifyOnIncrease = false } = {}) {
  const user = getCurrentUser();
  const workerUid = user?.workerId || user?.firebaseUid || user?.uid || user?.id;
  if (
    isWorkerSyncing ||
    !isAuthenticated() ||
    getUserRole() !== "worker" ||
    user?.authProvider !== "firebase" ||
    !workerUid ||
    (typeof document !== "undefined" && document.visibilityState === "hidden") ||
    (typeof navigator !== "undefined" && navigator.onLine === false)
  ) {
    return;
  }

  isWorkerSyncing = true;
  try {
    const syncedRequests = await getWorkerFirestoreRequests(workerUid);
    if (!Array.isArray(syncedRequests)) return;

    const nextPending = syncedRequests.filter((r) => r.status === "Pending").length;
    if (
      notifyOnIncrease &&
      lastKnownWorkerUid === workerUid &&
      typeof lastKnownWorkerPendingCount === "number" &&
      nextPending > lastKnownWorkerPendingCount &&
      typeof smartHomeToastFn === "function"
    ) {
      smartHomeToastFn(
        `New incoming service request! You have ${nextPending} pending request${nextPending === 1 ? "" : "s"}.`
      );
    }

    lastKnownWorkerUid = workerUid;
    lastKnownWorkerPendingCount = nextPending;
    setStoredCustomerRequests(syncedRequests);
    renderWorkerHome(user, { skipSync: true, skipAnnouncements: notifyOnIncrease });
  } catch (err) {
    console.warn("[JKFixHub Smart Home] Background worker request sync notice:", err);
  } finally {
    isWorkerSyncing = false;
  }
}

function ensureWorkerForegroundRefresh(user) {
  const workerUid = user?.workerId || user?.firebaseUid || user?.uid || user?.id;
  const eligible =
    Boolean(user) &&
    isAuthenticated() &&
    getUserRole() === "worker" &&
    user.authProvider === "firebase" &&
    Boolean(workerUid);

  if (!eligible) {
    stopWorkerForegroundRefresh();
    lastKnownWorkerPendingCount = null;
    lastKnownWorkerUid = null;
    return;
  }

  if (typeof document !== "undefined" && document.visibilityState === "hidden") {
    stopWorkerForegroundRefresh();
    return;
  }

  if (workerPollIntervalId === null) {
    workerPollIntervalId = setInterval(() => {
      syncWorkerHomeRequests({ notifyOnIncrease: true });
    }, WORKER_FOREGROUND_POLL_MS);
  }
}

/**
 * Updates the availability indicator color and accessible state.
 */
function updateWorkerAvailUI(status) {
  const indicator = document.getElementById("workerHomeAvailIndicator");
  const select = document.getElementById("workerHomeAvailability");
  if (!indicator || !select) return;

  indicator.classList.remove("avail-available", "avail-busy", "avail-offline");
  if (status === "Available") {
    indicator.classList.add("avail-available");
  } else if (status === "Busy") {
    indicator.classList.add("avail-busy");
  } else {
    indicator.classList.add("avail-offline");
  }
}

/**
 * Populates and updates the authenticated Customer Smart Home view.
 */
export function renderCustomerHome(user, options = {}) {
  if (typeof document === "undefined") return;
  const homeWrapper = document.getElementById("customerHomeWrapper");
  if (!homeWrapper) return;

  const nameEl = document.getElementById("customerHomeName");
  const districtEl = document.getElementById("customerHomeDistrict");
  const requestsBadge = document.getElementById("customerRequestsBadge");
  const requestsDesc = document.getElementById("customerRequestsDesc");
  const chatsBadge = document.getElementById("customerChatsBadge");
  const chatsDesc = document.getElementById("customerChatsDesc");

  const displayName = user?.name ? user.name.split(" ")[0] : "Customer";
  if (nameEl) {
    setTextContent(nameEl, displayName);
    let badgeSlot = document.getElementById("customerHomeVerifiedBadgeSlot");
    if (!badgeSlot && nameEl.parentNode) {
      badgeSlot = document.createElement("span");
      badgeSlot.id = "customerHomeVerifiedBadgeSlot";
      badgeSlot.className = "jk-badge-slot";
      nameEl.insertAdjacentElement("afterend", badgeSlot);
    }
    if (badgeSlot) {
      const isVerifiedCustomer = isCustomerOfficiallyVerified(user);
      if (isVerifiedCustomer) {
        badgeSlot.replaceChildren(createVerifiedCustomerBadge({ compact: true }));
        badgeSlot.hidden = false;
      } else {
        badgeSlot.replaceChildren();
        badgeSlot.hidden = true;
      }
    }
  }
  if (districtEl) setTextContent(districtEl, user?.district || "Jammu & Kashmir");

  // Account suspension notice (preserves historical access & support)
  const suspensionBanner = document.getElementById("customerSuspensionBanner");
  if (suspensionBanner) {
    if (user?.status === "suspended") {
      suspensionBanner.hidden = false;
      suspensionBanner.replaceChildren();
      const title = document.createElement("strong");
      setTextContent(title, "Account Restricted");
      const msg = document.createElement("p");
      const reasonStr = user.suspensionReason ? ` Reason: ${user.suspensionReason}` : "";
      setTextContent(
        msg,
        `Your customer account is currently suspended.${reasonStr} New service requests are paused, while your historical requests and support remain accessible.`
      );
      suspensionBanner.append(title, msg);
    } else {
      suspensionBanner.hidden = true;
    }
  }

  // Inline audience-filtered announcements (customers + everyone; no unexpected popups)
  const annContainer = document.getElementById("customerAnnouncementsContainer");
  if (annContainer && !options?.skipAnnouncements) {
    fetchActiveAnnouncementsForAudience("customers")
      .then((items) => renderAnnouncementsIntoContainer(annContainer, items))
      .catch(() => {});
  }

  // Query actual customer requests
  let requests = [];
  let requestLoadError = false;
  try {
    if (isCustomer()) {
      requests = getCustomerRequests();
    }
  } catch (err) {
    console.warn("[JKFixHub Smart Home] Error getting customer requests:", err);
    requests = [];
    requestLoadError = true;
  }

  const total = requests.length;
  const pending = requests.filter((r) => r.status === "Pending").length;
  const accepted = requests.filter((r) => r.status === "Accepted").length;

  if (requestsBadge) {
    if (requestLoadError) {
      setTextContent(requestsBadge, "Unavailable");
    } else {
      setTextContent(requestsBadge, `${total} Request${total === 1 ? "" : "s"}`);
    }
  }
  if (requestsDesc) {
    if (requestLoadError) {
      setTextContent(requestsDesc, "Unable to load requests right now. Tap to refresh your requests.");
    } else if (total === 0) {
      setTextContent(requestsDesc, "No active requests yet. Search below to request a local specialist.");
    } else {
      const parts = [];
      if (pending > 0) parts.push(`${pending} pending`);
      if (accepted > 0) parts.push(`${accepted} accepted`);
      const details = parts.length > 0 ? ` (${parts.join(", ")})` : "";
      setTextContent(requestsDesc, `You have ${total} service request${total === 1 ? "" : "s"}${details}.`);
    }
  }

  // Chats status based on actual accepted requests
  const acceptedRequests = requests.filter((r) => r.status === "Accepted");
  if (chatsBadge) {
    if (requestLoadError) {
      setTextContent(chatsBadge, "Chats");
    } else if (acceptedRequests.length > 0) {
      setTextContent(chatsBadge, `${acceptedRequests.length} Active Chat${acceptedRequests.length === 1 ? "" : "s"}`);
    } else {
      setTextContent(chatsBadge, "Private Messaging");
    }
  }
  if (chatsDesc) {
    if (requestLoadError) {
      setTextContent(chatsDesc, "Unable to load active chats right now.");
    } else if (acceptedRequests.length > 0) {
      setTextContent(
        chatsDesc,
        `You have ${acceptedRequests.length} active conversation${acceptedRequests.length === 1 ? "" : "s"} with assigned specialists.`
      );
    } else {
      setTextContent(chatsDesc, "Private chat opens automatically once a specialist accepts your service request.");
    }
  }

  // Background Firestore sync for live authenticated customer
  if (!options?.skipSync && !isCustomerSyncing && user?.authProvider === "firebase" && user?.id) {
    isCustomerSyncing = true;
    syncCustomerRequestsFromFirestore()
      .then((syncedRequests) => {
        if (Array.isArray(syncedRequests)) {
          renderCustomerHome(user, { skipSync: true });
        }
      })
      .catch((err) => {
        console.warn("[JKFixHub Smart Home] Background customer request sync notice:", err);
      })
      .finally(() => {
        isCustomerSyncing = false;
      });
  }
}

/**
 * Populates and updates the authenticated Worker Smart Home view.
 */
export function renderWorkerHome(user, options = {}) {
  if (typeof document === "undefined") return;
  const homeWrapper = document.getElementById("workerHomeWrapper");
  if (!homeWrapper) return;

  const nameEl = document.getElementById("workerHomeName");
  const districtEl = document.getElementById("workerHomeDistrict");
  const serviceEl = document.getElementById("workerHomeService");
  const ratingEl = document.getElementById("workerHomeRating");
  const verificationEl = document.getElementById("workerHomeVerification");
  const expBadge = document.getElementById("workerProfileExpBadge");
  const availSelect = document.getElementById("workerHomeAvailability");
  const pendingBadge = document.getElementById("workerPendingCountBadge");
  const pendingDesc = document.getElementById("workerPendingDesc");
  const acceptedBadge = document.getElementById("workerAcceptedCountBadge");
  const acceptedDesc = document.getElementById("workerAcceptedDesc");
  const chatsBadge = document.getElementById("workerChatsBadge");
  const chatsDesc = document.getElementById("workerChatsDesc");

  const effectiveUid = user?.firebaseUid || user?.uid || user?.id;
  const workerLookup = (user?.workerId && getWorkerById(user.workerId)) || (effectiveUid && getWorkerById(effectiveUid));
  const worker = workerLookup || user;

  const displayName = worker?.name ? worker.name.split(" ")[0] : (user?.name ? user.name.split(" ")[0] : "Worker");
  if (nameEl) setTextContent(nameEl, displayName);
  if (districtEl) setTextContent(districtEl, worker?.district || user?.district || "Jammu & Kashmir");
  if (serviceEl) setTextContent(serviceEl, worker?.service || user?.service || "Specialist");
  if (ratingEl) {
    const storedWorkerReviews = effectiveUid ? getReviewsForWorker(effectiveUid) : [];
    const agg = calculateWorkerRating(storedWorkerReviews);
    const workerVwCount = typeof worker?.verifiedWorkCount === "number"
      ? worker.verifiedWorkCount
      : (typeof worker?.reviewCount === "number" ? worker.reviewCount : 0);
    const workerUvCount = typeof worker?.unverifiedCount === "number" && worker.unverifiedCount > 0 ? worker.unverifiedCount : 0;
    const workerRatingNum = Number(worker?.verifiedWorkAverage ?? worker?.rating);
    const formatSmartHomeRating = (vwCount, avgVal, uvCount) => {
      if (vwCount > 0 && typeof avgVal === "number" && !Number.isNaN(avgVal) && avgVal >= 1 && avgVal <= 5) {
        const base = `${avgVal.toFixed(1)} ★ (${vwCount} Verified)`;
        return uvCount > 0 ? `${base} · ${uvCount} Unverified` : base;
      }
      if (uvCount > 0) {
        return `New Worker · No verified ratings yet (${uvCount} Unverified)`;
      }
      return "New Worker · No ratings yet";
    };
    if (agg.verifiedWorkCount > 0 || agg.unverifiedCount > 0) {
      setTextContent(ratingEl, formatSmartHomeRating(agg.verifiedWorkCount, agg.verifiedWorkAverage, agg.unverifiedCount));
    } else if (workerVwCount > 0 || workerUvCount > 0) {
      setTextContent(ratingEl, formatSmartHomeRating(workerVwCount, workerRatingNum, workerUvCount));
    } else {
      setTextContent(ratingEl, "New Worker · No ratings yet");
    }
    if (!options?.skipSync && user?.authProvider === "firebase" && effectiveUid) {
      getWorkerFirestoreReviewsWithMeta(effectiveUid)
        .then(({ reviews: revs, fromFirestore }) => {
          if (!fromFirestore || !Array.isArray(revs)) return;
          replaceWorkerStoredReviews(effectiveUid, revs);
          const liveAgg = calculateWorkerRating(revs);
          setTextContent(ratingEl, formatSmartHomeRating(liveAgg.verifiedWorkCount, liveAgg.verifiedWorkAverage, liveAgg.unverifiedCount));
        })
        .catch(() => {});
    }
  }
  if (verificationEl) {
    // Strictly evaluate live user verification first so stale cached worker.isVerified:true never overrides revocation
    const isVerified = user && (user.workerVerification || user.isVerified !== undefined)
      ? isWorkerOfficiallyVerified(user)
      : isWorkerOfficiallyVerified(worker);
    if (isVerified) {
      verificationEl.replaceChildren(createVerifiedWorkerBadge({ fullName: true }));
      verificationEl.className = "worker-verification-badge-slot";
    } else {
      setTextContent(verificationEl, "Pending verification");
      verificationEl.className = "worker-verification-badge";
    }
  }
  if (expBadge) {
    setTextContent(expBadge, worker?.experience || user?.experience || "Experience");
  }

  // Worker account suspension notice
  const workerSuspBanner = document.getElementById("workerSuspensionBanner");
  if (workerSuspBanner) {
    const isSusp = user?.status === "suspended" || worker?.status === "suspended";
    if (isSusp) {
      workerSuspBanner.hidden = false;
      workerSuspBanner.replaceChildren();
      const title = document.createElement("strong");
      setTextContent(title, "Worker Account Suspended");
      const msg = document.createElement("p");
      // Worker-facing suspension reason comes strictly from private /users/{uid}, never internal adminNotes
      const safeReason = typeof user?.suspensionReason === "string" ? user.suspensionReason.trim() : "";
      const reasonStr = safeReason ? ` Reason: ${safeReason}` : "";
      setTextContent(
        msg,
        `Your technician profile is currently paused from public discovery.${reasonStr} Existing service records remain accessible.`
      );
      workerSuspBanner.append(title, msg);
    } else {
      workerSuspBanner.hidden = true;
    }
  }

  // Inline audience-filtered announcements (workers + everyone; no unexpected popups)
  const workerAnnContainer = document.getElementById("workerAnnouncementsContainer");
  if (workerAnnContainer && !options?.skipAnnouncements) {
    fetchActiveAnnouncementsForAudience("workers")
      .then((items) => renderAnnouncementsIntoContainer(workerAnnContainer, items))
      .catch(() => {});
  }

  // Availability control
  const currentAvail = worker?.availability || user?.availability || "Available";
  const safeAvail = ["Available", "Busy", "Offline"].includes(currentAvail) ? currentAvail : "Available";
  if (availSelect) {
    availSelect.value = safeAvail;
  }
  updateWorkerAvailUI(safeAvail);

  // Query actual worker requests
  let workerRequests = [];
  let workerLoadError = false;
  try {
    if (isWorker()) {
      workerRequests = getWorkerCustomerRequests();
    }
  } catch (err) {
    console.warn("[JKFixHub Smart Home] Error getting worker requests:", err);
    workerRequests = [];
    workerLoadError = true;
  }

  const pending = workerRequests.filter((r) => r.status === "Pending").length;
  const accepted = workerRequests.filter((r) => r.status === "Accepted").length;

  if (pendingBadge) {
    if (workerLoadError) {
      setTextContent(pendingBadge, "Unavailable");
    } else {
      setTextContent(pendingBadge, `${pending} Pending`);
    }
  }
  if (pendingDesc) {
    if (workerLoadError) {
      setTextContent(pendingDesc, "Unable to load incoming requests. Tap to open dashboard.");
    } else if (pending > 0) {
      setTextContent(pendingDesc, `You have ${pending} incoming request${pending === 1 ? "" : "s"} awaiting your review.`);
    } else {
      setTextContent(pendingDesc, "No pending requests at the moment. New client requests will appear here.");
    }
  }

  if (acceptedBadge) {
    if (workerLoadError) {
      setTextContent(acceptedBadge, "Unavailable");
    } else {
      setTextContent(acceptedBadge, `${accepted} Active`);
    }
  }
  if (acceptedDesc) {
    if (workerLoadError) {
      setTextContent(acceptedDesc, "Unable to load active jobs. Tap to open dashboard.");
    } else if (accepted > 0) {
      setTextContent(acceptedDesc, `You have ${accepted} accepted job${accepted === 1 ? "" : "s"} currently in progress.`);
    } else {
      setTextContent(acceptedDesc, "No active jobs in progress. Accept incoming requests to start working.");
    }
  }

  // Chats status for worker
  const acceptedForChat = workerRequests.filter((r) => r.status === "Accepted");
  if (chatsBadge) {
    if (workerLoadError) {
      setTextContent(chatsBadge, "Client Chats");
    } else if (acceptedForChat.length > 0) {
      setTextContent(chatsBadge, `${acceptedForChat.length} Active Chat${acceptedForChat.length === 1 ? "" : "s"}`);
    } else {
      setTextContent(chatsBadge, "Client Messages");
    }
  }
  if (chatsDesc) {
    if (workerLoadError) {
      setTextContent(chatsDesc, "Unable to load client chats right now.");
    } else if (acceptedForChat.length > 0) {
      setTextContent(
        chatsDesc,
        `Coordinate timing, location, and pricing across ${acceptedForChat.length} active client conversation${acceptedForChat.length === 1 ? "" : "s"}.`
      );
    } else {
      setTextContent(chatsDesc, "Direct client messaging becomes active once you accept an incoming service request.");
    }
  }

  // Background Firestore sync for live authenticated worker
  if (!options?.skipSync) {
    syncWorkerHomeRequests({ notifyOnIncrease: Boolean(options?.notifyOnIncrease) });
  }
  ensureWorkerForegroundRefresh(user);
}

/**
 * Determines and renders the appropriate role-based home screen.
 * Restores seamlessly on login, logout, and page refresh.
 */
export function updateRoleBasedHome() {
  if (typeof document === "undefined") return;

  const publicHero = document.getElementById("publicHeroWrapper");
  const customerHome = document.getElementById("customerHomeWrapper");
  const workerHome = document.getElementById("workerHomeWrapper");

  if (!publicHero || !customerHome || !workerHome) return;

  const user = getCurrentUser();
  const role = getUserRole();
  const authed = isAuthenticated();

  // Navigation Drawer: remove redundant actions for authenticated users
  const joinWorkerDrawerBtns = document.querySelectorAll('.nav-drawer-actions [data-jk-action="join-worker"]');
  joinWorkerDrawerBtns.forEach((btn) => {
    btn.hidden = authed;
  });

  const signInDrawerBtns = document.querySelectorAll('.nav-drawer-actions [data-jk-action="sign-in"]');
  signInDrawerBtns.forEach((btn) => {
    btn.hidden = authed;
  });

  const homeCatsSection = document.getElementById("p7HomeCatsSection");
  const spGuestSections = [
    document.getElementById("spProblemFinderSection"),
    document.getElementById("spFixFlowSection"),
    document.getElementById("spTrustSection")
  ].filter(Boolean);
  const syncGuestSectionsVisibility = (authHidden) => {
    spGuestSections.forEach((sec) => {
      sec.hidden = authHidden;
    });
  };
  const syncHomeCatsVisibility = (authHidden) => {
    if (!homeCatsSection) return;
    homeCatsSection.dataset.p7AuthHidden = authHidden ? "true" : "false";
    homeCatsSection.hidden = authHidden || homeCatsSection.dataset.p7EnoughServices === "false";
  };

  if (!authed) {
    stopWorkerForegroundRefresh();
    lastKnownWorkerPendingCount = null;
    lastKnownWorkerUid = null;
    if (!isAuthReady() && getPersistedSessionRole()) {
      // Session restoring: avoid flash of public hero or Browse by trade; wait for authoritative auth
      publicHero.hidden = true;
      syncGuestSectionsVisibility(true);
      syncHomeCatsVisibility(true);
      customerHome.hidden = true;
      workerHome.hidden = true;
      whenAuthReady().then(() => {
        updateRoleBasedHome();
      });
      return;
    }
    publicHero.hidden = false;
    syncGuestSectionsVisibility(false);
    syncHomeCatsVisibility(false);
    customerHome.hidden = true;
    workerHome.hidden = true;
    return;
  }

  if (role === "admin") {
    stopWorkerForegroundRefresh();
    lastKnownWorkerPendingCount = null;
    lastKnownWorkerUid = null;
    publicHero.hidden = false;
    syncGuestSectionsVisibility(false);
    syncHomeCatsVisibility(false);
    customerHome.hidden = true;
    workerHome.hidden = true;
    return;
  }

  if (role === "customer") {
    stopWorkerForegroundRefresh();
    lastKnownWorkerPendingCount = null;
    lastKnownWorkerUid = null;
    publicHero.hidden = true;
    syncGuestSectionsVisibility(true);
    syncHomeCatsVisibility(true);
    workerHome.hidden = true;
    customerHome.hidden = false;
    renderCustomerHome(user);
    return;
  }

  if (role === "worker") {
    publicHero.hidden = true;
    syncGuestSectionsVisibility(true);
    syncHomeCatsVisibility(true);
    customerHome.hidden = true;
    workerHome.hidden = false;
    renderWorkerHome(user);
    return;
  }
}

/**
 * Initializes smart home interactive event listeners and routing.
 */
export function initializeSmartHome({ showToast } = {}) {
  if (typeof showToast === "function") {
    smartHomeToastFn = showToast;
  }
  if (typeof document === "undefined" || initialized) return;
  initialized = true;

  if (!workerVisibilityBound) {
    workerVisibilityBound = true;
    document.addEventListener("visibilitychange", () => {
      if (!isAuthenticated() || getUserRole() !== "worker") {
        stopWorkerForegroundRefresh();
        return;
      }
      if (document.visibilityState === "visible") {
        syncWorkerHomeRequests({ notifyOnIncrease: true });
        ensureWorkerForegroundRefresh(getCurrentUser());
      } else {
        stopWorkerForegroundRefresh();
      }
    });
  }

  // 1. Customer Search Form submission
  const customerSearchForm = document.getElementById("customerHomeSearchForm");
  if (customerSearchForm) {
    customerSearchForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const input = document.getElementById("customerHomeSearchInput");
      const query = input?.value?.trim() || "";
      const searchKeyword = document.getElementById("keyword");
      if (searchKeyword && query) {
        searchKeyword.value = query;
        searchKeyword.dispatchEvent(new Event("input", { bubbles: true }));
      }
      setView("search");
    });
  }

  // 2. Customer "View All Services" link
  const browseServicesBtn = document.getElementById("customerBrowseAllServicesBtn");
  if (browseServicesBtn) {
    browseServicesBtn.addEventListener("click", () => {
      setView("search");
    });
  }

  // 3. Customer Service Category buttons
  const categoryCards = document.querySelectorAll(".smart-categories-grid .smart-category-card");
  categoryCards.forEach((btn) => {
    btn.addEventListener("click", () => {
      const service = btn.getAttribute("data-service");
      const serviceSelect = document.getElementById("serviceFilter");
      if (serviceSelect && service) {
        serviceSelect.value = service;
        serviceSelect.dispatchEvent(new Event("change", { bubbles: true }));
      }
      setView("search");
    });
  });

  // 4. Customer My Requests button
  const customerRequestsBtn = document.getElementById("customerHomeMyRequestsBtn");
  if (customerRequestsBtn) {
    customerRequestsBtn.addEventListener("click", () => {
      openCustomerRequests();
    });
  }

  // 5. Customer My Chats button
  const customerChatsBtn = document.getElementById("customerHomeMyChatsBtn");
  if (customerChatsBtn) {
    customerChatsBtn.addEventListener("click", () => {
      let requests = [];
      try {
        if (isCustomer()) requests = getCustomerRequests();
      } catch (_) {}

      const accepted = requests.filter((r) => ["Accepted", "accepted", "in_progress"].includes(r.status));
      if (accepted.length === 1) {
        openChatForRequest(accepted[0].id);
      } else if (accepted.length > 1) {
        openCustomerRequests({ focusActive: true });
      } else {
        openCustomerRequests();
      }
    });
  }

  // 6. Worker Incoming Requests button
  const workerPendingBtn = document.getElementById("workerHomePendingBtn");
  if (workerPendingBtn) {
    workerPendingBtn.addEventListener("click", () => {
      if (openWorkerDashboard()) openModal("authModal");
    });
  }

  // 7. Worker Accepted Jobs button
  const workerAcceptedBtn = document.getElementById("workerHomeAcceptedBtn");
  if (workerAcceptedBtn) {
    workerAcceptedBtn.addEventListener("click", () => {
      if (openWorkerDashboard()) openModal("authModal");
    });
  }

  // 8. Worker My Chats button
  const workerChatsBtn = document.getElementById("workerHomeChatsBtn");
  if (workerChatsBtn) {
    workerChatsBtn.addEventListener("click", () => {
      let workerRequests = [];
      try {
        if (isWorker()) workerRequests = getWorkerCustomerRequests();
      } catch (_) {}

      const accepted = workerRequests.filter((r) => ["Accepted", "accepted", "in_progress"].includes(r.status));
      if (accepted.length === 1) {
        openChatForRequest(accepted[0].id);
      } else if (accepted.length > 1) {
        if (openWorkerDashboard({ focusActive: true })) openModal("authModal");
      } else {
        if (openWorkerDashboard()) openModal("authModal");
      }
    });
  }

  // 9. Worker Profile button
  const workerProfileBtn = document.getElementById("workerHomeProfileBtn");
  if (workerProfileBtn) {
    workerProfileBtn.addEventListener("click", () => {
      openProfileEditor("home");
    });
  }

  // 10. Worker Availability control change listener
  const workerAvailSelect = document.getElementById("workerHomeAvailability");
  if (workerAvailSelect) {
    workerAvailSelect.addEventListener("change", async (e) => {
      const selectEl = e.currentTarget;
      const newAvail = selectEl.value;
      const user = getCurrentUser();
      if (!user || user.role !== "worker") return;

      const previousAvail = user.availability || "Available";
      const effectiveUid = user.firebaseUid || user.uid || user.id;
      const workerLookup = (user.workerId && getWorkerById(user.workerId)) || (effectiveUid && getWorkerById(effectiveUid));
      const workerId = workerLookup?.id || effectiveUid;

      if (user?.authProvider === "firebase" && effectiveUid) {
        if (typeof navigator !== "undefined" && navigator.onLine === false) {
          selectEl.value = previousAvail;
          updateWorkerAvailUI(previousAvail);
          return;
        }
        selectEl.disabled = true;
        try {
          const { db } = await initializeFirestoreClient();
          const firestoreMethods = await getFirestoreMethods();
          if (!db || !firestoreMethods || typeof firestoreMethods.updateDoc !== "function") {
            throw new Error("Firestore client unavailable.");
          }
          const workerDocRef = firestoreMethods.doc(db, "workers", effectiveUid);
          await firestoreMethods.updateDoc(workerDocRef, {
            availability: newAvail,
            updatedAt: new Date().toISOString()
          });
        } catch (err) {
          console.warn("[JKFixHub Smart Home] Availability update error:", err);
          selectEl.value = previousAvail;
          updateWorkerAvailUI(previousAvail);
          return;
        } finally {
          selectEl.disabled = false;
        }
      }

      if (workerId) {
        try {
          setWorkerDemoProfile(workerId, { availability: newAvail });
        } catch (_) {}
      }

      const updatedUser = { ...user, availability: newAvail };
      setCurrentUser(updatedUser);
      updateWorkerAvailUI(newAvail);

      const dashSelect = document.getElementById("workerDashboardAvailability");
      if (dashSelect) dashSelect.value = newAvail;
      const dashLabel = document.getElementById("workerDashboardAvailabilityLabel");
      if (dashLabel) setTextContent(dashLabel, newAvail);

      if (user.id) {
        try {
          saveApplicationProfile(user.id, { ...updatedUser, role: "worker" });
        } catch (_) {}
      }
    });
  }

  if (typeof window !== "undefined") {
    window.addEventListener("jkfixhub:worker-availability-updated", (event) => {
      const nextAvail = event?.detail?.availability;
      if (!["Available", "Busy", "Offline"].includes(nextAvail)) return;
      const homeSelect = document.getElementById("workerHomeAvailability");
      if (homeSelect) homeSelect.value = nextAvail;
      updateWorkerAvailUI(nextAvail);
    });
  }

  // Sync initial smart home state
  updateRoleBasedHome();
}

