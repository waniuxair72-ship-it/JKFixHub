// ==========================================
// #REQUEST_FLOW
// ==========================================

// Handles the frontend-only service request
// journey for the JKFixHub prototype.
//
// Real Firebase request handling will be
// connected in a future development stage.
import { closeModal, openModal } from "./modals.js";
import {
  clearRequestState,
  getCurrentUser,
  getCurrentRequest,
  getUserRole,
  getSelectedWorker,
  getWorkerById,
  setCurrentRequest,
  setSelectedWorker,
  upsertStoredCustomerRequest
} from "./store.js";
import {
  createFirestoreServiceRequest,
  subscribeToFirestoreRequest
} from "./firestore-service.js";
import { triggerCelebration } from "./fx-celebrations.js";
import { renderJobPassCanvas, downloadCanvasPng } from "./pass-cards.js";
import {
  loadPlatformConfig,
  getCachedPlatformConfig,
  isServiceCurrentlyEnabled,
  isDistrictCurrentlyEnabled
} from "./platform-config.js";
import { refreshCustomerRequestSummary, openCustomerRequests } from "./customer-requests.js";
import {
  getSafeErrorMessage,
  recordSecurityEvent,
  setTextContent,
  validateDescription,
  validateLocation,
  validatePersonName,
  workerMatchesService,
  areServicesEquivalent,
  normalizeService,
  setButtonLoading
} from "./security.js";
import { createVerifiedWorkerBadge } from "./badges.js";
import { isWorkerOfficiallyVerified } from "./membership-schema.js";
import { normalizeIndianPhone } from "./contact-handoff.js";

const markupPattern = /<\s*\/?\s*[a-z!][^>]*>/i;

let requestSuccessUnsubscribe = null;
let listeningRequestId = null;

export function stopRequestSuccessSubscription() {
  if (typeof requestSuccessUnsubscribe === "function") {
    try {
      requestSuccessUnsubscribe();
    } catch {}
    requestSuccessUnsubscribe = null;
  }
  listeningRequestId = null;
}

function startRequestSuccessSubscription(requestId) {
  stopRequestSuccessSubscription();
  if (!requestId) return;

  listeningRequestId = requestId;

  subscribeToFirestoreRequest(requestId, (updatedRequest) => {
    if (!updatedRequest || !updatedRequest.status) return;
    if (listeningRequestId !== requestId && listeningRequestId !== updatedRequest.id) return;

    // Update in-memory store and drawer counts
    upsertStoredCustomerRequest(updatedRequest);
    refreshCustomerRequestSummary();

    const statusEl = document.getElementById("requestSuccessStatus");
    const tagEl = document.getElementById("requestSuccessTag");
    const noteEl = document.querySelector("#requestSuccess .request-prototype-note");

    const status = updatedRequest.status;

    if (statusEl) {
      setTextContent(statusEl, status);
      statusEl.className = `dashboard-request-status status-${status.toLowerCase()}`;
    }

    if (tagEl) {
      if (status === "Accepted") {
        setTextContent(tagEl, "Request Accepted");
      } else if (status === "Rejected") {
        setTextContent(tagEl, "Request Rejected");
      } else {
        setTextContent(tagEl, "Request Sent");
      }
    }

    if (noteEl) {
      if (status === "Accepted") {
        setTextContent(noteEl, "The professional has accepted your request. You can monitor details under My Requests.");
      } else if (status === "Rejected") {
        setTextContent(noteEl, "The professional is unavailable and declined this request.");
      }
    }

    const chatBtn = document.getElementById("requestSuccessChatBtn");
    if (chatBtn) {
      if (status === "Accepted") {
        chatBtn.hidden = false;
        chatBtn.dataset.openCustomerChat = updatedRequest.id;
      } else {
        chatBtn.hidden = true;
      }
    }
  }).then((unsub) => {
    if (typeof document === "undefined" || !document?.getElementById) {
      if (typeof unsub === "function") unsub();
      return;
    }
    const modal = document.getElementById("requestModal");
    if (!modal || !modal.classList.contains("open") || listeningRequestId !== requestId) {
      if (typeof unsub === "function") unsub();
      return;
    }
    requestSuccessUnsubscribe = unsub;
  });
}

let isSubmitting = false;
let savedDraft = null;
let lastBookingAttempt = { fingerprint: "", requestId: "", at: 0 };
const DUPLICATE_BOOKING_WINDOW_MS = 30000;

const BOOKING_DRAFT_PREFIX = "jkfixhub_draft_booking_";
let activeBookingDraftWorkerUid = null;
let bookingDraftSaveTimer = null;

function getBookingDraftKey(workerUid) {
  const safeId = String(workerUid || "").replace(/[^a-z0-9_-]/gi, "");
  return safeId ? `${BOOKING_DRAFT_PREFIX}${safeId}` : null;
}

function readBookingDraft(workerUid) {
  const key = getBookingDraftKey(workerUid);
  if (!key) return null;
  try {
    if (typeof sessionStorage === "undefined") return null;
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const description = typeof parsed.description === "string" ? parsed.description.slice(0, 1200) : "";
    const location = typeof parsed.location === "string" ? parsed.location.slice(0, 160) : "";
    const preferredTime = ["As soon as possible", "Today", "Tomorrow", "Flexible"].includes(parsed.preferredTime)
      ? parsed.preferredTime
      : "As soon as possible";
    if (!description.trim() && !location.trim() && preferredTime === "As soon as possible") {
      return null;
    }
    return { description, location, preferredTime };
  } catch (_) {
    return null;
  }
}

function clearBookingDraft(workerUid = activeBookingDraftWorkerUid) {
  if (bookingDraftSaveTimer) {
    clearTimeout(bookingDraftSaveTimer);
    bookingDraftSaveTimer = null;
  }
  const key = getBookingDraftKey(workerUid);
  if (key) {
    try {
      if (typeof sessionStorage !== "undefined") sessionStorage.removeItem(key);
    } catch (_) {}
  }
  const hint = document.getElementById("requestDraftHint");
  if (hint) hint.hidden = true;
}

function ensureBookingDraftHint() {
  let hint = document.getElementById("requestDraftHint");
  if (hint) return hint;
  const form = document.getElementById("requestForm");
  if (!form || !form.parentElement) return null;
  hint = document.createElement("div");
  hint.id = "requestDraftHint";
  hint.className = "v31-draft-hint";
  hint.hidden = true;
  const label = document.createElement("span");
  label.textContent = "Draft restored";
  const discard = document.createElement("button");
  discard.type = "button";
  discard.className = "v31-draft-discard";
  discard.textContent = "Discard";
  discard.addEventListener("click", () => {
    clearBookingDraft(activeBookingDraftWorkerUid);
    const descField = document.getElementById("requestDescription");
    const locField = document.getElementById("requestLocation");
    const prefField = document.getElementById("preferredTime");
    if (descField) descField.value = "";
    if (locField) locField.value = "";
    if (prefField) prefField.value = "As soon as possible";
  });
  hint.append(label, discard);
  form.parentElement.insertBefore(hint, form);
  return hint;
}

function scheduleBookingDraftSave() {
  if (!activeBookingDraftWorkerUid) return;
  const workerUid = activeBookingDraftWorkerUid;
  const key = getBookingDraftKey(workerUid);
  if (!key) return;
  if (bookingDraftSaveTimer) clearTimeout(bookingDraftSaveTimer);
  bookingDraftSaveTimer = setTimeout(() => {
    bookingDraftSaveTimer = null;
    try {
      if (typeof sessionStorage === "undefined") return;
      const description = (document.getElementById("requestDescription")?.value || "").slice(0, 1200);
      const location = (document.getElementById("requestLocation")?.value || "").slice(0, 160);
      const prefVal = document.getElementById("preferredTime")?.value || "As soon as possible";
      const preferredTime = ["As soon as possible", "Today", "Tomorrow", "Flexible"].includes(prefVal)
        ? prefVal
        : "As soon as possible";
      if (!description.trim() && !location.trim() && preferredTime === "As soon as possible") {
        sessionStorage.removeItem(key);
        return;
      }
      sessionStorage.setItem(key, JSON.stringify({ description, location, preferredTime, savedAt: Date.now() }));
    } catch (_) {}
  }, 250);
}

function setRequestFeedback(message, isError = true, actionMode = false) {
  const feedback = document.getElementById("requestFeedback");
  if (!feedback) return;

  const msgSpan = document.getElementById("requestFeedbackMessage");
  const authActionsEl = document.getElementById("requestAuthPromptActions");
  const verifyActionsEl = document.getElementById("requestVerifyPromptActions");

  if (!message) {
    feedback.hidden = true;
    if (msgSpan) setTextContent(msgSpan, "");
    else setTextContent(feedback, "");
    if (authActionsEl) authActionsEl.hidden = true;
    if (verifyActionsEl) verifyActionsEl.hidden = true;
    return;
  }

  feedback.className = isError ? "auth-feedback" : "auth-success-feedback";
  feedback.hidden = false;

  if (msgSpan) {
    setTextContent(msgSpan, message);
  } else {
    setTextContent(feedback, message);
  }

  const normalizedMode = actionMode === true ? "auth" : (actionMode || "none");
  if (authActionsEl) {
    authActionsEl.hidden = normalizedMode !== "auth";
  }
  if (verifyActionsEl) {
    verifyActionsEl.hidden = normalizedMode !== "verify";
  }
}

async function refreshVerificationForRequestGate() {
  const currentUser = getCurrentUser();
  if (!currentUser || currentUser.authProvider !== "firebase") {
    return Boolean(currentUser?.emailVerified);
  }
  if (currentUser.emailVerified === true) {
    return true;
  }
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return false;
  }
  try {
    const { refreshUserVerificationStatus } = await import("./auth.js");
    const result = await refreshUserVerificationStatus({ silent: true });
    return Boolean(result?.verified);
  } catch (_) {
    return Boolean(getCurrentUser()?.emailVerified);
  }
}

function setFieldError(field, message, errorElement) {
  setTextContent(errorElement, message);
  errorElement.hidden = !message;
  field.setAttribute("aria-invalid", String(Boolean(message)));
}

function resetRequestForm(form, preserveDraft = false) {
  stopRequestSuccessSubscription();
  form.reset();
  form.hidden = false;
  clearRequestState();
  if (!preserveDraft) {
    savedDraft = null;
  }
  isSubmitting = false;
  setRequestFeedback("");
  const submitBtn = form.querySelector('button[type="submit"]');
  if (submitBtn) {
    submitBtn.disabled = false;
    setTextContent(submitBtn, "Send Request");
  }
  const chatBtn = document.getElementById("requestSuccessChatBtn");
  if (chatBtn) chatBtn.hidden = true;
  const shareToggle = document.getElementById("requestShareContact");
  const sharePhoneWrap = document.getElementById("requestSharedPhoneWrap");
  if (shareToggle) shareToggle.checked = false;
  if (sharePhoneWrap) sharePhoneWrap.hidden = true;
  document.getElementById("requestFormView").hidden = false;
  document.getElementById("requestSuccess").hidden = true;
  document.getElementById("requestModal").querySelector(".modal").setAttribute("aria-labelledby", "requestTitle");
  document.getElementById("requestWorker").replaceChildren();
  form.querySelectorAll("[data-request-error]").forEach((error) => {
    setTextContent(error, "");
    error.hidden = true;
  });
  form.querySelectorAll("[aria-invalid]").forEach((field) => {
    field.removeAttribute("aria-invalid");
  });
}

function renderSelectedWorker(worker) {
  const container = document.getElementById("requestWorker");
  const avatar = document.createElement("div");
  const details = document.createElement("div");
  const name = document.createElement("strong");
  const service = document.createElement("span");
  const districtRating = document.createElement("span");

  container.replaceChildren();
  container.className = "request-worker";
  avatar.className = "avatar";
  setTextContent(avatar, worker?.initials || "--");
  details.className = "request-worker-details";
  const nameRow = document.createElement("div");
  nameRow.className = "jk-identity-inline";
  setTextContent(name, worker?.name || "Professional");
  nameRow.appendChild(name);
  if (isWorkerOfficiallyVerified(worker)) {
    nameRow.appendChild(createVerifiedWorkerBadge({ compact: true }));
  }
  setTextContent(service, worker?.service || "");
  const wVerifiedCount = typeof worker?.verifiedWorkCount === "number"
    ? worker.verifiedWorkCount
    : (typeof worker?.reviewCount === "number" && worker.reviewCount > 0 ? worker.reviewCount : 0);
  const wUnverifiedCount = typeof worker?.unverifiedCount === "number" && worker.unverifiedCount > 0 ? worker.unverifiedCount : 0;
  const wRatingNum = Number(worker?.verifiedWorkAverage ?? worker?.rating);
  let ratingStr;
  if (wVerifiedCount > 0 && !Number.isNaN(wRatingNum) && wRatingNum >= 1 && wRatingNum <= 5) {
    ratingStr = wUnverifiedCount > 0
      ? `${wRatingNum.toFixed(1)} ★ (${wVerifiedCount} Verified · ${wUnverifiedCount} Unverified)`
      : `${wRatingNum.toFixed(1)} ★ (${wVerifiedCount} Verified)`;
  } else if (wUnverifiedCount > 0) {
    ratingStr = `New Worker · No verified ratings yet (${wUnverifiedCount} Unverified)`;
  } else {
    ratingStr = "New Worker · No ratings yet";
  }
  setTextContent(districtRating, `${worker?.district || "J&K"} · ${ratingStr}`);
  details.append(nameRow, service, districtRating);
  container.append(avatar, details);
}

function showRequestSuccess(request) {
  const form = document.getElementById("requestForm");
  const formView = document.getElementById("requestFormView");
  const success = document.getElementById("requestSuccess");
  const modal = document.querySelector("#requestModal .modal");
  setTextContent(document.getElementById("requestSuccessWorker"), request.workerName);
  setTextContent(document.getElementById("requestSuccessService"), request.service);
  setTextContent(document.getElementById("requestSuccessDistrict"), request.district);

  const status = request.status || "Pending";
  const statusEl = document.getElementById("requestSuccessStatus");
  if (statusEl) {
    setTextContent(statusEl, status);
    statusEl.className = `dashboard-request-status status-${status.toLowerCase()}`;
  }

  const tagEl = document.getElementById("requestSuccessTag");
  if (tagEl) {
    if (status === "Accepted") {
      setTextContent(tagEl, "Request Accepted");
    } else if (status === "Rejected") {
      setTextContent(tagEl, "Request Rejected");
    } else {
      setTextContent(tagEl, "Request Sent");
    }
  }

  formView.hidden = true;
  success.hidden = false;
  modal.setAttribute("aria-labelledby", "requestSuccessTitle");
  document.getElementById("requestDone").focus();

  const reqId = request.requestId || request.id;
  if (reqId && status === "Pending") {
    startRequestSuccessSubscription(reqId);
  }

  // Phase 6: Digital Job Pass PNG (1080×1350) download button
  document.getElementById("p6JobPassRow")?.remove();
  const doneBtn = document.getElementById("requestDone");
  if (doneBtn && doneBtn.parentElement) {
    const passRow = document.createElement("div");
    passRow.id = "p6JobPassRow";
    passRow.className = "p6-visiting-card-actions";
    const passBtn = document.createElement("button");
    passBtn.type = "button";
    passBtn.id = "p6DownloadJobPassBtn";
    passBtn.className = "button subtle";
    setTextContent(passBtn, "Download Job Pass PNG");
    passBtn.addEventListener("click", async () => {
      const c = document.createElement("canvas");
      renderJobPassCanvas(c, request);
      try {
        await downloadCanvasPng(c, `jkfixhub-job-pass-${String(reqId || "booking").slice(0, 12)}.png`);
        setTextContent(passBtn, "Pass Downloaded!");
      } catch (_) {
        setTextContent(passBtn, "Download failed");
      }
    });
    passRow.appendChild(passBtn);
    doneBtn.parentElement.insertBefore(passRow, doneBtn);
  }
}

export function initializeRequestFlow() {
  const form = document.getElementById("requestForm");
  const requestModal = document.getElementById("requestModal");
  if (!form || !requestModal) return;

  document.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    const trigger = target.closest("[data-request-worker]");
    if (!trigger) return;

    const worker = getWorkerById(trigger.dataset.requestWorker);
    if (!worker) {
      recordSecurityEvent("INVALID_REQUEST", getUserRole());
      resetRequestForm(form);
      return;
    }

    closeModal("profileModal");
    resetRequestForm(form, true);
    setSelectedWorker(worker.id);
    const selectedWorker = getSelectedWorker();
    activeBookingDraftWorkerUid = selectedWorker ? String(selectedWorker.workerUid || selectedWorker.uid || selectedWorker.id) : null;
    const targetService = trigger.dataset.service || trigger.dataset.requestService || selectedWorker.service;
    const requestServiceSelect = document.getElementById("requestService");
    if (requestServiceSelect && selectedWorker) {
      const preferredService = (targetService && workerMatchesService(selectedWorker, targetService))
        ? targetService
        : selectedWorker.service;
      const normPreferredService = normalizeService(preferredService).toLowerCase();
      let matched = false;
      for (const opt of requestServiceSelect.options) {
        if (
          opt.value &&
          (
            opt.value === preferredService ||
            normalizeService(opt.value).toLowerCase() === normPreferredService
          )
        ) {
          requestServiceSelect.value = opt.value;
          matched = true;
          break;
        }
      }
      if (!matched && preferredService) {
        requestServiceSelect.value = preferredService;
      }
    }
    renderSelectedWorker(selectedWorker);

    // Prepopulate customer name if signed in
    const currentUser = getCurrentUser();
    if (currentUser && currentUser.name) {
      const nameField = document.getElementById("customerName");
      if (nameField && !nameField.value) {
        nameField.value = currentUser.name;
      }
    }

    if (savedDraft) {
      const descField = document.getElementById("requestDescription");
      const locField = document.getElementById("requestLocation");
      const prefField = document.getElementById("preferredTime");
      const shareField = document.getElementById("requestShareContact");
      const sharedPhoneField = document.getElementById("requestSharedPhone");
      const sharedPhoneWrap = document.getElementById("requestSharedPhoneWrap");
      if (descField && !descField.value && savedDraft.description) {
        descField.value = savedDraft.description;
      }
      if (locField && !locField.value && savedDraft.location) {
        locField.value = savedDraft.location;
      }
      if (prefField && savedDraft.preferredTime) {
        prefField.value = savedDraft.preferredTime;
      }
      if (shareField && savedDraft.shareContact) {
        shareField.checked = true;
        if (sharedPhoneWrap) sharedPhoneWrap.hidden = false;
        if (sharedPhoneField && !sharedPhoneField.value) {
          sharedPhoneField.value = savedDraft.sharedPhone || currentUser?.phone || "";
        }
      }
    }

    // Restore session-scoped draft for this exact worker (if present and not overridden)
    const sessionDraft = readBookingDraft(activeBookingDraftWorkerUid);
    if (sessionDraft) {
      const descField = document.getElementById("requestDescription");
      const locField = document.getElementById("requestLocation");
      const prefField = document.getElementById("preferredTime");
      let restoredAny = false;
      if (descField && !descField.value && sessionDraft.description) {
        descField.value = sessionDraft.description;
        restoredAny = true;
      }
      if (locField && !locField.value && sessionDraft.location) {
        locField.value = sessionDraft.location;
        restoredAny = true;
      }
      if (prefField && sessionDraft.preferredTime && sessionDraft.preferredTime !== "As soon as possible") {
        prefField.value = sessionDraft.preferredTime;
        restoredAny = true;
      }
      const hint = restoredAny ? ensureBookingDraftHint() : document.getElementById("requestDraftHint");
      if (hint) hint.hidden = !restoredAny;
    } else {
      const hint = document.getElementById("requestDraftHint");
      if (hint) hint.hidden = true;
    }

    // Surface platform availability notices immediately when opening modal
    const cachedCfg = getCachedPlatformConfig();
    const shareGroup = document.querySelector(".request-share-contact-group");
    if (shareGroup) {
      const optInEnabled = cachedCfg?.bookingCustomerPhoneOptInEnabled !== false;
      shareGroup.hidden = !optInEnabled;
      if (!optInEnabled) {
        const chk = document.getElementById("requestShareContact");
        const wrap = document.getElementById("requestSharedPhoneWrap");
        if (chk) chk.checked = false;
        if (wrap) wrap.hidden = true;
      }
    }
    if (currentUser?.status === "suspended") {
      const reasonPart = currentUser.suspensionReason ? ` Reason: ${currentUser.suspensionReason}` : "";
      setRequestFeedback(
        `Your account is currently suspended and cannot create new service requests.${reasonPart} You can still view your existing requests or contact support.`,
        true,
        false
      );
    } else if (cachedCfg.newRequestsEnabled === false) {
      setRequestFeedback(cachedCfg.newRequestsPauseMessage, true, false);
    } else if (selectedWorker?.district && !isDistrictCurrentlyEnabled(selectedWorker.district, cachedCfg)) {
      setRequestFeedback(`New requests in ${selectedWorker.district} are currently paused by platform administration.`, true, false);
    } else if (requestServiceSelect?.value && !isServiceCurrentlyEnabled(requestServiceSelect.value, cachedCfg)) {
      setRequestFeedback(`The service category "${requestServiceSelect.value}" is currently unavailable for new requests.`, true, false);
    } else if (currentUser?.authProvider === "firebase" && currentUser?.emailVerified === false) {
      setRequestFeedback(
        "Please verify your email address before submitting a service request. Check your inbox (and spam folder), or use the options below.",
        true,
        "verify"
      );
      refreshVerificationForRequestGate().then((verifiedNow) => {
        if (verifiedNow && requestModal.classList.contains("open")) {
          const msgSpan = document.getElementById("requestFeedbackMessage");
          if (msgSpan && /verify your email/i.test(msgSpan.textContent || "")) {
            setRequestFeedback("✓ Email verified! You can now send your service request.", false, false);
          }
        }
      });
    }

    openModal("requestModal");
  });

  const signInPromptBtn = document.getElementById("requestSignInPromptBtn");
  if (signInPromptBtn) {
    signInPromptBtn.addEventListener("click", async () => {
      closeModal("requestModal");
      try {
        const { showSignIn } = await import("./auth.js");
        showSignIn();
      } catch (_) {}
      openModal("authModal");
    });
  }

  const registerPromptBtn = document.getElementById("requestRegisterPromptBtn");
  if (registerPromptBtn) {
    registerPromptBtn.addEventListener("click", async () => {
      closeModal("requestModal");
      try {
        const { showCustomerRegister } = await import("./auth.js");
        showCustomerRegister();
      } catch (_) {}
      openModal("authModal");
    });
  }

  const resendVerifyBtn = document.getElementById("requestResendVerifyBtn");
  if (resendVerifyBtn) {
    resendVerifyBtn.addEventListener("click", async () => {
      const restoreBtn = setButtonLoading(resendVerifyBtn, "Sending...");
      try {
        const { resendVerificationEmail } = await import("./auth.js");
        const res = await resendVerificationEmail({ returnResult: true, silentDom: true });
        if (res && typeof res === "object") {
          setRequestFeedback(res.message || "Verification email sent! Check your inbox.", !res.success, "verify");
        } else {
          setRequestFeedback(
            res ? "Verification email sent! Check your inbox and spam folder." : "Unable to resend verification email right now.",
            !res,
            "verify"
          );
        }
      } catch (_) {
        setRequestFeedback("Unable to resend verification email right now.", true, "verify");
      } finally {
        restoreBtn();
      }
    });
  }

  const refreshVerifyBtn = document.getElementById("requestRefreshVerifyBtn");
  if (refreshVerifyBtn) {
    refreshVerifyBtn.addEventListener("click", async () => {
      const restoreBtn = setButtonLoading(refreshVerifyBtn, "Checking...");
      try {
        const { refreshUserVerificationStatus } = await import("./auth.js");
        const res = await refreshUserVerificationStatus({ silent: true });
        if (res?.verified) {
          setRequestFeedback("✓ Email verified! You can now send your service request.", false, false);
        } else {
          setRequestFeedback(
            res?.error || "Email is not verified yet. Please click the verification link in your inbox, then check again.",
            true,
            "verify"
          );
        }
      } catch (_) {
        setRequestFeedback("Unable to check verification status right now.", true, "verify");
      } finally {
        restoreBtn();
      }
    });
  }

  document.addEventListener("jkfixhub:verification-updated", (event) => {
    if (event?.detail?.verified && requestModal.classList.contains("open")) {
      const msgSpan = document.getElementById("requestFeedbackMessage");
      if (msgSpan && /verify your email|not verified yet|verification email/i.test(msgSpan.textContent || "")) {
        setRequestFeedback("✓ Email verified! You can now send your service request.", false, false);
      }
    }
  });

  const viewRequestsBtn = document.getElementById("requestSuccessViewRequestsBtn");
  if (viewRequestsBtn) {
    viewRequestsBtn.addEventListener("click", () => {
      closeModal("requestModal");
      openCustomerRequests();
    });
  }

  const shareContactCheckbox = document.getElementById("requestShareContact");
  const sharedPhoneWrap = document.getElementById("requestSharedPhoneWrap");
  const sharedPhoneInput = document.getElementById("requestSharedPhone");
  const sharedPhoneErrEl = document.getElementById("requestSharedPhoneError");
  if (shareContactCheckbox && sharedPhoneWrap) {
    shareContactCheckbox.addEventListener("change", () => {
      const checked = shareContactCheckbox.checked;
      sharedPhoneWrap.hidden = !checked;
      if (checked && sharedPhoneInput) {
        if (!sharedPhoneInput.value.trim()) {
          const userPhone = getCurrentUser()?.phone || "";
          if (userPhone) sharedPhoneInput.value = userPhone;
        }
        sharedPhoneInput.focus();
      } else if (!checked && sharedPhoneInput && sharedPhoneErrEl) {
        setFieldError(sharedPhoneInput, "", sharedPhoneErrEl);
      }
    });
  }
  if (sharedPhoneInput && sharedPhoneErrEl) {
    sharedPhoneInput.addEventListener("input", () => {
      setFieldError(sharedPhoneInput, "", sharedPhoneErrEl);
    });
  }

  ["requestDescription", "requestLocation"].forEach((id) => {
    document.getElementById(id)?.addEventListener("input", scheduleBookingDraftSave);
  });
  document.getElementById("preferredTime")?.addEventListener("change", scheduleBookingDraftSave);

  form.addEventListener("submit", async (event) => {
    event.preventDefault();

    if (isSubmitting) return;

    const customerName = document.getElementById("customerName");
    const requestService = document.getElementById("requestService");
    const requestDescription = document.getElementById("requestDescription");
    const requestLocation = document.getElementById("requestLocation");
    const preferredTime = document.getElementById("preferredTime");
    const preferredTimeError = document.getElementById("preferredTimeError");
    const nameError = document.getElementById("customerNameError");
    const descriptionError = document.getElementById("requestDescriptionError");
    const locationError = document.getElementById("requestLocationError");
    const serviceError = document.getElementById("requestServiceError");
    const shareContactEl = document.getElementById("requestShareContact");
    const sharedPhoneEl = document.getElementById("requestSharedPhone");
    const sharedPhoneErrorEl = document.getElementById("requestSharedPhoneError");

    const nameValue = customerName.value.trim();
    const descriptionValue = requestDescription.value.trim();
    const locationValue = requestLocation.value.trim();
    const preferredTimeValue = preferredTime.value;
    const optInFeatureEnabled = getCachedPlatformConfig()?.bookingCustomerPhoneOptInEnabled !== false;
    const shareContact = optInFeatureEnabled && Boolean(shareContactEl?.checked);
    const sharedPhoneRaw = sharedPhoneEl ? sharedPhoneEl.value.trim() : "";
    const sharedPhoneNorm = shareContact ? normalizeIndianPhone(sharedPhoneRaw) : null;
    const worker = getSelectedWorker();
    const serviceValue = requestService.value.trim();
    const validName = validatePersonName(nameValue);
    const validDescription = validateDescription(descriptionValue) && !markupPattern.test(descriptionValue);
    const validLocation = validateLocation(locationValue) && !markupPattern.test(locationValue);
    const validService = Boolean(
      worker &&
      (
        serviceValue === worker.service ||
        areServicesEquivalent(serviceValue, worker.service) ||
        workerMatchesService(worker, serviceValue)
      )
    );
    const validPreferredTime = ["As soon as possible", "Today", "Tomorrow", "Flexible"].includes(preferredTimeValue);
    const validSharedPhone = !shareContact || Boolean(sharedPhoneNorm);

    setFieldError(customerName, validName ? "" : getSafeErrorMessage("invalidName"), nameError);
    setFieldError(requestDescription, validDescription ? "" : getSafeErrorMessage("invalidDescription"), descriptionError);
    setFieldError(requestLocation, validLocation ? "" : getSafeErrorMessage("invalidLocation"), locationError);
    setFieldError(requestService, validService ? "" : getSafeErrorMessage("invalidService"), serviceError);
    setFieldError(preferredTime, validPreferredTime ? "" : getSafeErrorMessage("invalidRequest"), preferredTimeError);
    if (sharedPhoneEl && sharedPhoneErrorEl) {
      setFieldError(
        sharedPhoneEl,
        validSharedPhone ? "" : "Enter a valid 10-digit Indian mobile number to share after acceptance.",
        sharedPhoneErrorEl
      );
    }

    if (!validName || !validDescription || !validLocation || !validService || !validPreferredTime || !validSharedPhone || !worker) {
      recordSecurityEvent("VALIDATION_FAILURE", getUserRole());
      if (
        (!validName && /[<>]/.test(nameValue)) ||
        (!validDescription && markupPattern.test(descriptionValue)) ||
        (!validLocation && markupPattern.test(locationValue))
      ) {
        recordSecurityEvent("SUSPICIOUS_INPUT", getUserRole());
      }
      const firstInvalid = form.querySelector('[aria-invalid="true"]');
      if (firstInvalid) firstInvalid.focus();
      return;
    }

    const currentUser = getCurrentUser();
    const customerId = currentUser ? (currentUser.firebaseUid || currentUser.id) : null;
    const isCustomerUser = currentUser && (currentUser.role === "customer" || !currentUser.role);

    if (!currentUser || !customerId) {
      recordSecurityEvent("UNAUTHORIZED_UI_ACTION", null);
      savedDraft = {
        name: nameValue,
        service: serviceValue,
        description: descriptionValue,
        location: locationValue,
        preferredTime: preferredTimeValue,
        shareContact,
        sharedPhone: sharedPhoneRaw,
        workerId: worker.id
      };
      setRequestFeedback(
        "Please sign in or create a customer account to submit your request. Your details have been preserved.",
        true,
        true
      );
      return;
    }

    if (!isCustomerUser) {
      recordSecurityEvent("UNAUTHORIZED_UI_ACTION", currentUser.role);
      setRequestFeedback(
        "Only customer accounts can submit service requests. Please switch to a customer account.",
        true,
        false
      );
      return;
    }

    if (currentUser.status === "suspended") {
      const reasonPart = currentUser.suspensionReason ? ` Reason: ${currentUser.suspensionReason}` : "";
      setRequestFeedback(
        `Your account is currently suspended and cannot submit new service requests.${reasonPart} Historical requests remain accessible.`,
        true,
        false
      );
      return;
    }

    const platformConfig = await loadPlatformConfig({ forceRefresh: true });
    if (platformConfig.newRequestsEnabled === false) {
      setRequestFeedback(
        platformConfig.newRequestsPauseMessage || "New service requests are temporarily paused. Existing requests remain accessible.",
        true,
        false
      );
      return;
    }

    if (worker.status === "suspended") {
      setRequestFeedback(
        "This technician profile is currently unavailable for new requests.",
        true,
        false
      );
      return;
    }

    const canonicalService = normalizeService(serviceValue) || serviceValue;
    if (!isServiceCurrentlyEnabled(canonicalService, platformConfig)) {
      setRequestFeedback(
        `The service category "${canonicalService}" is currently unavailable for new requests.`,
        true,
        false
      );
      return;
    }

    if (worker.district && !isDistrictCurrentlyEnabled(worker.district, platformConfig)) {
      setRequestFeedback(
        `New service requests in ${worker.district} are currently unavailable.`,
        true,
        false
      );
      return;
    }

    let activeUser = currentUser;
    if (activeUser.authProvider === "firebase" && activeUser.emailVerified === false) {
      const verifiedNow = await refreshVerificationForRequestGate();
      activeUser = getCurrentUser() || activeUser;
      if (!verifiedNow && activeUser.emailVerified === false) {
        setRequestFeedback(
          "Please verify your email address to submit service requests. Check your inbox or use the actions below.",
          true,
          "verify"
        );
        document.getElementById("requestFeedback")?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
        return;
      }
    }

    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      const offlineMsg = "Network connection error. Please check your internet connection and try again.";
      setRequestFeedback(offlineMsg, true, false);
      return;
    }

    isSubmitting = true;
    const submitBtn = form.querySelector('button[type="submit"]');
    const restoreBtn = setButtonLoading(submitBtn, "Sending Request...");
    setRequestFeedback("");

    const workerUid = worker.workerUid || worker.uid || String(worker.id);
    const createdAt = new Date().toISOString();
    const fingerprint = `${customerId}|${workerUid}|${canonicalService}|${descriptionValue.trim().toLowerCase()}`;
    const nowMs = Date.now();
    const reuseReqId = (
      lastBookingAttempt.fingerprint === fingerprint &&
      nowMs - lastBookingAttempt.at < DUPLICATE_BOOKING_WINDOW_MS &&
      lastBookingAttempt.requestId
    ) ? lastBookingAttempt.requestId : `req-${nowMs.toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
    lastBookingAttempt = { fingerprint, requestId: reuseReqId, at: nowMs };

    try {
      const result = await createFirestoreServiceRequest({
        requestId: reuseReqId,
        customerId,
        customerName: nameValue,
        workerUid,
        workerId: workerUid,
        workerName: worker.name,
        service: canonicalService,
        district: worker.district,
        problemDescription: descriptionValue,
        customerLocation: locationValue,
        preferredTime: preferredTimeValue,
        customerSharedPhone: sharedPhoneNorm ? sharedPhoneNorm.e164 : null,
        status: "Pending",
        createdAt
      });

      if (!result || !result.success || !result.request) {
        let errorMsg = result?.error || "Failed to submit request. Please try again.";
        const latestUser = getCurrentUser() || activeUser;
        const isUnverifiedPermDenied =
          latestUser &&
          latestUser.authProvider === "firebase" &&
          latestUser.emailVerified === false &&
          /permission[- ]denied/i.test(errorMsg);
        if (isUnverifiedPermDenied) {
          errorMsg = "Please verify your email address to submit service requests. Check your inbox or use the actions below.";
        }
        setRequestFeedback(errorMsg, true, isUnverifiedPermDenied ? "verify" : false);
        return;
      }

      const submittedRequest = {
        ...result.request,
        submittedAt: result.request.submittedAt || result.request.createdAt || createdAt
      };

      savedDraft = null;
      clearBookingDraft(activeBookingDraftWorkerUid);
      setCurrentRequest(submittedRequest);
      upsertStoredCustomerRequest(submittedRequest);
      refreshCustomerRequestSummary();
      try {
        localStorage.setItem(
          "jkfixhub_last_booked_worker",
          JSON.stringify({
            uid: String(workerUid),
            name: String(worker.name || "Verified Technician"),
            service: String(canonicalService || ""),
            district: String(worker.district || "")
          })
        );
      } catch (_) {}
      showRequestSuccess(submittedRequest);
      triggerCelebration({
        variant: "booking",
        title: "Booking Confirmed!",
        subtitle: `${worker.name || "Worker"} will review your request shortly.`,
        durationMs: 2200
      });
    } catch (err) {
      console.error("[JKFixHub Request] Error creating request:", err);
      const isNetwork = (typeof navigator !== "undefined" && navigator.onLine === false) || err?.code === "unavailable";
      const isPermissionDenied = err?.code === "permission-denied" || /permission[- ]denied/i.test(err?.message || "");
      const latestUser = getCurrentUser() || activeUser;
      const isUnverifiedPermDenied =
        isPermissionDenied &&
        latestUser &&
        latestUser.authProvider === "firebase" &&
        latestUser.emailVerified === false;
      let errMsg;
      if (isNetwork) {
        errMsg = "Network connection error. Please check your internet connection and try again.";
      } else if (isUnverifiedPermDenied) {
        errMsg = "Please verify your email address to submit service requests. Check your inbox or use the actions below.";
      } else {
        errMsg = "Failed to send request. Please try again.";
      }
      setRequestFeedback(errMsg, true, isUnverifiedPermDenied ? "verify" : false);
    } finally {
      isSubmitting = false;
      restoreBtn();
    }
  });

  requestModal.addEventListener("click", (event) => {
    const target = event.target;
    if (target === requestModal || (target instanceof Element && target.closest('[data-close="requestModal"]'))) {
      resetRequestForm(form);
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && requestModal.classList.contains("open")) {
      resetRequestForm(form);
    }
  }, true);

}
