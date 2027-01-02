// ==========================================
// #REPORTS_LOGIC
// ==========================================

// Prototype reporting and safety escalation flow.
// Stores reports in memory in store.js.
// Authenticated customers and workers can report workers, customers, reviews, and messages.
import { closeModal, openModal } from "./modals.js";
import { getCachedPlatformConfig } from "./platform-config.js";
import {
  createReport,
  getActiveConversation,
  getCurrentUser,
  getWorkerById,
  hasReportedTarget,
  isAuthenticated
} from "./store.js";
import {
  getSafeErrorMessage,
  hasCapability,
  recordSecurityEvent,
  setTextContent,
  validateReport
} from "./security.js";
import { createFirestoreReport } from "./firestore-service.js";
import { getCurrentChatConversation } from "./chat.js";

const markupPattern = /<\s*\/?\s*[a-z!][^>]*>/i;
const MAX_REPORT_LENGTH = 2000;

let initialized = false;
let activeTarget = null;
let toastHandler = null;

function updateReportCharCount() {
  const input = document.getElementById("reportDescriptionInput");
  const counter = document.getElementById("reportCharCount");
  if (input && counter) {
    setTextContent(counter, `${input.value.length}/${MAX_REPORT_LENGTH}`);
  }
}

function setReportError(message) {
  const errorEl = document.getElementById("reportFormError");
  if (errorEl) {
    setTextContent(errorEl, message);
    errorEl.hidden = !message;
  }
}

export function openReportModal({ targetType, targetId, targetLabel = "" }) {
  if (getCachedPlatformConfig()?.reportsEnabled === false) {
    if (toastHandler) {
      toastHandler("Safety report submissions are temporarily paused by platform administration.");
    }
    return false;
  }
  const user = getCurrentUser();
  if (!isAuthenticated() || !user || !hasCapability(user.role, "reportUser")) {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", user?.role || null);
    if (toastHandler) {
      toastHandler("Please sign in to submit a safety report.");
    }
    openModal("authModal");
    return false;
  }

  const targetIdStr = String(targetId).trim();

  if (user && (user.id === targetIdStr || (user.workerId && String(user.workerId) === targetIdStr) || (user.firebaseUid && user.firebaseUid === targetIdStr))) {
    if (toastHandler) {
      toastHandler("You cannot report your own account.");
    }
    return false;
  }

  if (hasReportedTarget(targetIdStr, targetType)) {
    if (toastHandler) {
      toastHandler("You have already submitted a report for this target.");
    }
    return false;
  }

  activeTarget = {
    targetType,
    targetId: targetIdStr,
    targetLabel: targetLabel || `${targetType}: ${targetIdStr}`
  };

  const form = document.getElementById("reportForm");
  if (form) form.reset();

  setReportError("");
  setTextContent(document.getElementById("reportTargetLabel"), activeTarget.targetLabel);
  setTextContent(document.getElementById("reportTargetType"), targetType.toUpperCase());

  // Default to first reason
  const reasonSelect = document.getElementById("reportReasonSelect");
  if (reasonSelect) {
    reasonSelect.selectedIndex = 0;
  }

  updateReportCharCount();
  openModal("reportModal");
  document.getElementById("reportDescriptionInput")?.focus();
  return true;
}

async function handleReportSubmit(event) {
  event.preventDefault();
  if (!activeTarget) return;
  if (getCachedPlatformConfig()?.reportsEnabled === false) {
    setReportError("Safety report submissions are temporarily paused by platform administration.");
    return;
  }

  const reasonSelect = document.getElementById("reportReasonSelect");
  const descriptionInput = document.getElementById("reportDescriptionInput");
  if (!reasonSelect || !descriptionInput) return;

  const reason = reasonSelect.value;
  const description = descriptionInput.value.trim();

  const allowedReasons = ["estimate_dispute", "no_show", "quality_issue", "conduct", "spam", "harassment", "scam", "inappropriate", "fake", "abusive", "other"];
  if (!allowedReasons.includes(reason)) {
    setReportError(getSafeErrorMessage("invalidReportReason"));
    return;
  }

  if (!validateReport(description) || markupPattern.test(description)) {
    if (markupPattern.test(description)) {
      recordSecurityEvent("SUSPICIOUS_INPUT", getCurrentUser()?.role || null);
    }
    setReportError(getSafeErrorMessage("invalidReport"));
    descriptionInput.focus();
    return;
  }

  const user = getCurrentUser();
  const reporterUid = user?.firebaseUid || user?.uid || user?.id;
  if (!reporterUid) {
    setReportError("Please sign in to submit a safety report.");
    return;
  }

  const submitBtn = event.target?.querySelector('button[type="submit"]');
  const originalBtnText = submitBtn ? submitBtn.textContent : "Submit Report";
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = "Submitting Report...";
  }

  try {
    const res = await createFirestoreReport({
      reporterUid,
      targetType: activeTarget.targetType,
      targetId: activeTarget.targetId,
      reason,
      description
    });

    if (!res.success) {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = originalBtnText;
      }
      setReportError(res.error || "Failed to submit safety report. Please try again.");
      return;
    }

    try {
      createReport({
        targetType: activeTarget.targetType,
        targetId: activeTarget.targetId,
        reason,
        description
      });
    } catch {
      // Local sync non-fatal
    }

    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = originalBtnText;
    }

    activeTarget = null;
    closeModal("reportModal");

    if (toastHandler) {
      toastHandler("Report received. Our moderation team will review the submitted details.");
    }
  } catch (err) {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = originalBtnText;
    }
    setReportError(err?.message || getSafeErrorMessage("invalidRequest"));
  }
}

export function handleChatReport() {
  const conversation = (typeof getCurrentChatConversation === "function" ? getCurrentChatConversation() : null) || getActiveConversation();
  const user = getCurrentUser();
  if (!conversation || !user) return;

  if (user.role === "customer") {
    // Customer reporting the worker
    const rawWorkerId = conversation.workerId || conversation.workerUid || "";
    const parsedId = Number(String(rawWorkerId).replace(/^demo-worker-/, ""));
    const worker = Number.isSafeInteger(parsedId) ? getWorkerById(parsedId) : null;
    const targetId = worker ? String(parsedId) : String(rawWorkerId);
    openReportModal({
      targetType: "worker",
      targetId,
      targetLabel: worker ? `${worker.name} (${worker.service})` : (conversation.workerName || `Worker #${targetId}`)
    });
  } else if (user.role === "worker") {
    // Worker reporting the customer
    const customerId = conversation.customerId || conversation.customerUid;
    if (!customerId) return;
    openReportModal({
      targetType: "customer",
      targetId: String(customerId),
      targetLabel: `Customer: ${conversation.customerName || customerId}`
    });
  }
}

export function initializeReports({ showToast } = {}) {
  if (initialized) return;
  initialized = true;
  toastHandler = showToast;

  const form = document.getElementById("reportForm");
  const descriptionInput = document.getElementById("reportDescriptionInput");

  if (form) form.addEventListener("submit", handleReportSubmit);
  if (descriptionInput) descriptionInput.addEventListener("input", updateReportCharCount);

  document.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    // Chat "Report User" button
    if (target.closest("#chatReportUser")) {
      handleChatReport();
      return;
    }

    // Report review button
    const reportReviewBtn = target.closest("[data-report-review]");
    if (reportReviewBtn) {
      const reviewId = reportReviewBtn.dataset.reportReview;
      openReportModal({
        targetType: "review",
        targetId: reviewId,
        targetLabel: `Review (${reviewId})`
      });
      return;
    }

    // Worker profile report button if present
    const reportWorkerBtn = target.closest("[data-report-worker]");
    if (reportWorkerBtn) {
      const workerId = reportWorkerBtn.dataset.reportWorker;
      const worker = getWorkerById(Number(workerId));
      openReportModal({
        targetType: "worker",
        targetId: String(workerId),
        targetLabel: worker ? `${worker.name} (${worker.service})` : `Worker #${workerId}`
      });
      return;
    }
  });
}

