// ==========================================
// #REVIEWS_LOGIC
// ==========================================
// Genuine Customer Reviews, Verified Rating Aggregation, Limited-Time Editing,
// Experience Tags, Sorting, and Worker Replies.
//
// Integrity Principles:
// 1. Never display fake, default, or hardcoded ratings (zero-review workers show "New Worker" / "No ratings yet").
// 2. Only active customers who own a genuinely Completed request can submit one review per request.
// 3. Customers may edit their own published review within 24 hours with an append-only editHistory trail.
// 4. Assigned workers may post/edit one public reply without altering customer rating, text, or status.
// 5. Reporting a review connects to the existing admin moderation queue and never auto-hides the review.
// ==========================================

import { closeModal, openModal } from "./modals.js";
import { getCachedPlatformConfig } from "./platform-config.js";
import {
  REVIEW_TYPES,
  resolveReviewType,
  addWorkerReviewReply,
  calculateWorkerRating,
  createCustomerReview,
  createUnverifiedCustomerReview,
  editCustomerReview,
  getCustomerRequestById,
  getCustomerRequests,
  getCurrentUser,
  getReviewById,
  getReviewByRequestId,
  getUnverifiedReviewForWorker,
  getReviewsForWorker,
  getWorkerById,
  isAuthenticated,
  isCustomer,
  isWorker,
  upsertStoredReview,
  setStoredReviews,
  replaceWorkerStoredReviews,
  syncDiscoveredWorkerRating
} from "./store.js";
import {
  getSafeErrorMessage,
  hasCapability,
  recordSecurityEvent,
  setTextContent,
  validateReview,
  validateText,
  REVIEW_RATING_LABELS,
  REVIEW_POSITIVE_TAGS,
  REVIEW_CRITICAL_TAGS,
  REVIEW_EDIT_WINDOW_MS,
  sanitizeReviewTags,
  getReviewTagDisplayLabel
} from "./security.js";
import {
  createFirestoreReview,
  createFirestoreUnverifiedReview,
  updateFirestoreCustomerReview,
  addFirestoreWorkerReviewReply,
  getWorkerFirestoreReviewsPage,
  getFirestoreReviewById,
  getFirestoreReviewByRequestId,
  getFirestoreUnverifiedReview
} from "./firestore-service.js";
import {
  createVerifiedCustomerBadge,
  createVerifiedWorkerBadge,
  hydratePublicBadgesForUids
} from "./badges.js";

/**
 * Authoritatively determines if a given review belongs to the authenticated worker.
 * Supports both real Firebase UIDs and legacy/demo numeric IDs.
 *
 * @param {object} review
 * @param {object} user
 * @returns {boolean}
 */
export function isReviewForWorker(review, user) {
  if (!review || !user || user.role !== "worker") return false;
  const userWorkerUids = [
    user.workerUid,
    user.firebaseUid,
    user.uid,
    user.id,
    user.workerId != null ? String(user.workerId) : null,
    user.id && user.id.startsWith("demo-worker-") ? user.id.replace("demo-worker-", "") : null
  ].filter(Boolean).map(String);

  const reviewWorkerUids = [
    review.workerUid,
    review.workerId != null ? String(review.workerId) : null
  ].filter(Boolean).map(String);

  return userWorkerUids.some((uid) => reviewWorkerUids.includes(uid));
}

/**
 * Determines whether the currently signed-in customer can edit a review (within 24h edit window).
 *
 * @param {object} review
 * @param {object} user
 * @param {number} [nowMs=Date.now()]
 * @returns {{ eligible: boolean, remainingHours: number }}
 */
export function getReviewEditEligibility(review, user, nowMs = Date.now()) {
  if (!review || !user || user.role !== "customer" || user.status === "suspended") {
    return { eligible: false, remainingHours: 0 };
  }
  const uid = user.firebaseUid || user.uid || user.id;
  if (!uid || String(review.customerId) !== String(uid)) {
    return { eligible: false, remainingHours: 0 };
  }
  if (review.status && review.status !== "published") {
    return { eligible: false, remainingHours: 0 };
  }
  // Must have authoritative createdAtMs matching firestore.rules (legacy reviews without createdAtMs remain read-only)
  if (typeof review.createdAtMs !== "number" || Number.isNaN(review.createdAtMs)) {
    return { eligible: false, remainingHours: 0 };
  }
  const expiresMs = review.createdAtMs + REVIEW_EDIT_WINDOW_MS;
  if (nowMs > expiresMs) {
    return { eligible: false, remainingHours: 0 };
  }
  const editCount = Array.isArray(review.editHistory) ? review.editHistory.length : (review.editCount || 0);
  if (editCount >= 10) {
    return { eligible: false, remainingHours: 0 };
  }
  return {
    eligible: true,
    remainingHours: Math.max(1, Math.ceil((expiresMs - nowMs) / (60 * 60 * 1000)))
  };
}

/**
 * Sorts a list of reviews cleanly by "recent" | "highest" | "lowest".
 *
 * @param {Array<object>} reviews
 * @param {"recent"|"highest"|"lowest"} sortMode
 * @returns {Array<object>}
 */
export function sortWorkerReviews(reviews, sortMode = "recent") {
  const list = Array.isArray(reviews) ? [...reviews] : [];
  const toTime = (r) => {
    if (typeof r.createdAtMs === "number") return r.createdAtMs;
    const t = Date.parse(r.createdAt || 0);
    return Number.isNaN(t) ? 0 : t;
  };
  if (sortMode === "highest") {
    list.sort((a, b) => (Number(b.rating) || 0) - (Number(a.rating) || 0) || toTime(b) - toTime(a));
  } else if (sortMode === "lowest") {
    list.sort((a, b) => (Number(a.rating) || 0) - (Number(b.rating) || 0) || toTime(b) - toTime(a));
  } else {
    list.sort((a, b) => toTime(b) - toTime(a));
  }
  return list;
}

const markupPattern = /<\s*\/?\s*[a-z!][^>]*>/i;
const MAX_REVIEW_LENGTH = 1200;
const MAX_REPLY_LENGTH = 600;

let initialized = false;
let activeReviewRequestId = null;
let activeReviewMode = REVIEW_TYPES.VERIFIED_WORK;
let activeUnverifiedWorker = null;
let activeEditReviewId = null;
let lastSubmittedReviewId = null;
let activeReplyReviewId = null;
let activeViewedReviewId = null;
let isSubmittingReview = false;
let isSubmittingReply = false;

function renderStarSymbols(rating) {
  const full = Math.max(1, Math.min(5, Math.round(Number(rating) || 1)));
  return "★".repeat(full) + "☆".repeat(5 - full);
}

function formatReviewDate(raw) {
  if (!raw) return "";
  try {
    const d = typeof raw?.toDate === "function" ? raw.toDate() : new Date(raw);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  } catch {
    return "";
  }
}

const REVIEW_DRAFT_PREFIX = "jkfixhub_draft_review_";
let activeReviewDraftKey = null;
let reviewDraftSaveTimer = null;

function getReviewDraftKey(kind, targetId) {
  const safeKind = String(kind || "verified").replace(/[^a-z0-9_-]/gi, "");
  const safeId = String(targetId || "").replace(/[^a-z0-9_-]/gi, "");
  return safeId ? `${REVIEW_DRAFT_PREFIX}${safeKind}_${safeId}` : null;
}

function readReviewDraft(key) {
  if (!key) return null;
  try {
    if (typeof sessionStorage === "undefined") return null;
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const rating = Math.max(1, Math.min(5, Number(parsed.rating) || 5));
    const tags = sanitizeReviewTags(Array.isArray(parsed.tags) ? parsed.tags : []);
    const text = typeof parsed.text === "string" ? parsed.text.slice(0, MAX_REVIEW_LENGTH) : "";
    if (!text.trim() && tags.length === 0 && rating === 5) return null;
    return { rating, tags, text };
  } catch (_) {
    return null;
  }
}

function clearReviewDraft(key = activeReviewDraftKey) {
  if (reviewDraftSaveTimer) {
    clearTimeout(reviewDraftSaveTimer);
    reviewDraftSaveTimer = null;
  }
  if (key) {
    try {
      if (typeof sessionStorage !== "undefined") sessionStorage.removeItem(key);
    } catch (_) {}
  }
  setReviewDraftHintVisible(false);
}

function ensureReviewDraftHint() {
  let hint = document.getElementById("reviewDraftNotice");
  if (hint) return hint;
  const form = document.getElementById("reviewForm");
  if (!form || !form.parentElement) return null;
  hint = document.createElement("div");
  hint.id = "reviewDraftNotice";
  hint.className = "v31-draft-hint";
  hint.hidden = true;
  const label = document.createElement("span");
  label.textContent = "Draft restored";
  const discard = document.createElement("button");
  discard.type = "button";
  discard.className = "v31-draft-discard";
  discard.textContent = "Discard";
  discard.addEventListener("click", () => {
    clearReviewDraft(activeReviewDraftKey);
    const f = document.getElementById("reviewForm");
    if (f) f.reset();
    document.querySelectorAll('input[name="reviewRating"]').forEach((input) => {
      input.checked = input.value === "5";
    });
    updateStarSelectionUI(5);
    renderQuickTagButtonsForRating(5, []);
    setSelectedExperienceTags([]);
    updateReviewCharCount();
    setReviewError("");
  });
  hint.append(label, discard);
  form.parentElement.insertBefore(hint, form);
  return hint;
}

function setReviewDraftHintVisible(visible) {
  const hint = visible ? ensureReviewDraftHint() : document.getElementById("reviewDraftNotice");
  if (hint) hint.hidden = !visible;
}

function scheduleReviewDraftSave() {
  if (!activeReviewDraftKey) return;
  const key = activeReviewDraftKey;
  if (reviewDraftSaveTimer) clearTimeout(reviewDraftSaveTimer);
  reviewDraftSaveTimer = setTimeout(() => {
    reviewDraftSaveTimer = null;
    try {
      if (typeof sessionStorage === "undefined") return;
      const ratingInput = document.querySelector('input[name="reviewRating"]:checked');
      const rating = Math.max(1, Math.min(5, Number(ratingInput?.value) || 5));
      const tags = getSelectedExperienceTags();
      const text = (document.getElementById("reviewTextInput")?.value || "").slice(0, MAX_REVIEW_LENGTH);
      if (!text.trim() && tags.length === 0 && rating === 5) {
        sessionStorage.removeItem(key);
        return;
      }
      sessionStorage.setItem(key, JSON.stringify({ rating, tags, text, savedAt: Date.now() }));
    } catch (_) {}
  }, 250);
}

function applySavedReviewDraftIfPresent(key, baseRating = 5, baseTags = []) {
  activeReviewDraftKey = key;
  const draft = readReviewDraft(key);
  if (!draft) {
    setReviewDraftHintVisible(false);
    document.querySelectorAll('input[name="reviewRating"]').forEach((input) => {
      input.checked = Number(input.value) === Number(baseRating);
    });
    renderQuickTagButtonsForRating(baseRating, baseTags);
    updateStarSelectionUI(baseRating);
    setSelectedExperienceTags(baseTags);
    updateReviewCharCount();
    return false;
  }
  document.querySelectorAll('input[name="reviewRating"]').forEach((input) => {
    input.checked = Number(input.value) === draft.rating;
  });
  renderQuickTagButtonsForRating(draft.rating, draft.tags);
  updateStarSelectionUI(draft.rating);
  setSelectedExperienceTags(draft.tags);
  const textInput = document.getElementById("reviewTextInput");
  if (textInput) textInput.value = draft.text;
  updateReviewCharCount();
  setReviewDraftHintVisible(true);
  return true;
}

function renderQuickTagButtonsForRating(ratingVal, preserveTags = []) {
  const group = document.getElementById("reviewTagsGroup");
  if (!group) return;
  const isCritical = Number(ratingVal) >= 1 && Number(ratingVal) <= 2;
  const baseTags = isCritical ? REVIEW_CRITICAL_TAGS : REVIEW_POSITIVE_TAGS;
  const keepSet = new Set(sanitizeReviewTags(preserveTags));
  const chips = baseTags.map((tagName) => {
    const btn = document.createElement("button");
    btn.type = "button";
    const active = keepSet.has(tagName);
    btn.className = `review-tag-chip${isCritical ? " is-critical-chip" : ""}${active ? " is-selected" : ""}`;
    btn.dataset.reviewTag = tagName;
    btn.setAttribute("aria-pressed", active ? "true" : "false");
    setTextContent(btn, getReviewTagDisplayLabel(tagName));
    return btn;
  });
  group.replaceChildren(...chips);
}

function getReviewInitials(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "JK";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function isKashmirWinterSeason(date = new Date()) {
  const m = date.getMonth(); // 0=Jan, 1=Feb, 11=Dec (Chillai Kalan & Chillai Khurd)
  return m === 11 || m === 0 || m === 1;
}

let activeWinterOverlay = null;
let winterDismissTimer = null;

function dismissChillaiKalanOverlay() {
  if (winterDismissTimer) {
    clearTimeout(winterDismissTimer);
    winterDismissTimer = null;
  }
  if (activeWinterOverlay) {
    activeWinterOverlay.remove();
    activeWinterOverlay = null;
  }
}

export function triggerChillaiKalanCelebration({ rating = 5, isEdit = false } = {}) {
  if (typeof document === "undefined") return;
  dismissChillaiKalanOverlay();
  const winterMode = isKashmirWinterSeason();
  const reduced = Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);

  const overlay = document.createElement("div");
  overlay.id = "chillaiKalanOverlay";
  overlay.className = `ck-winter-overlay${winterMode ? " is-winter" : " is-warm"}${reduced ? " is-reduced" : ""}`;
  overlay.setAttribute("role", "status");
  overlay.setAttribute("aria-live", "polite");

  if (winterMode && !reduced) {
    const field = document.createElement("div");
    field.className = "ck-snow-field";
    field.setAttribute("aria-hidden", "true");
    for (let i = 1; i <= 20; i++) {
      const flake = document.createElement("span");
      flake.className = `ck-snow-flake ck-snow-${i}`;
      flake.textContent = i % 5 === 0 ? "✦" : "❄";
      field.appendChild(flake);
    }
    overlay.appendChild(field);
  }

  const card = document.createElement("div");
  card.className = "ck-winter-card";

  const glow = document.createElement("div");
  glow.className = "ck-kangri-glow";
  glow.setAttribute("aria-hidden", "true");

  const crest = document.createElement("div");
  crest.className = "ck-star-crest";
  crest.setAttribute("aria-hidden", "true");
  crest.textContent = "★";

  const heading = document.createElement("strong");
  heading.className = "ck-title";
  setTextContent(heading, isEdit ? "Review updated" : "Thank you! Review submitted");

  const sub = document.createElement("p");
  sub.className = "ck-subtitle";
  setTextContent(
    sub,
    winterMode
      ? "Your honest feedback brings warmth through Chillai Kalan."
      : "Your honest feedback helps genuine workers in Shopian."
  );

  const pill = document.createElement("span");
  pill.className = "ck-rating-pill";
  setTextContent(pill, `${rating}★ · Saved`);

  card.append(glow, crest, heading, sub, pill);
  overlay.appendChild(card);
  overlay.addEventListener("click", dismissChillaiKalanOverlay);
  document.body.appendChild(overlay);
  activeWinterOverlay = overlay;
  winterDismissTimer = setTimeout(dismissChillaiKalanOverlay, 2800);
}

function updateStarSelectionUI(selectedValue) {
  const ratingVal = Math.max(1, Math.min(5, Number(selectedValue) || 5));
  const labelText = REVIEW_RATING_LABELS[ratingVal] || "Excellent!";
  const labelEl = document.getElementById("reviewRatingLabel");
  if (labelEl) {
    setTextContent(labelEl, `${ratingVal} / 5 · ${labelText}`);
  }
  document.querySelectorAll('#reviewForm .star-label').forEach((lbl) => {
    const inp = lbl.querySelector('input[name="reviewRating"]');
    const v = Number(inp?.value || 0);
    lbl.classList.toggle("is-filled", v <= ratingVal);
    lbl.classList.toggle("is-current", v === ratingVal);
  });
  const group = document.getElementById("reviewTagsGroup");
  const curIsCritical = Boolean(group?.querySelector(".is-critical-chip"));
  const nextIsCritical = ratingVal <= 2;
  if (group && curIsCritical !== nextIsCritical) {
    renderQuickTagButtonsForRating(ratingVal, getSelectedExperienceTags());
  }
}

function getSelectedExperienceTags() {
  const tags = [];
  document.querySelectorAll('#reviewTagsGroup [data-review-tag][aria-pressed="true"]').forEach((btn) => {
    const t = btn.getAttribute("data-review-tag");
    if (t) tags.push(t);
  });
  return sanitizeReviewTags(tags);
}

function setSelectedExperienceTags(tags = []) {
  const cleanSet = new Set(sanitizeReviewTags(tags));
  document.querySelectorAll("#reviewTagsGroup [data-review-tag]").forEach((btn) => {
    const t = btn.getAttribute("data-review-tag");
    const active = cleanSet.has(t);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
    btn.classList.toggle("is-selected", active);
  });
}

function updateReviewCharCount() {
  const input = document.getElementById("reviewTextInput");
  const counter = document.getElementById("reviewCharCount");
  if (input && counter) {
    setTextContent(counter, `${input.value.length}/${MAX_REVIEW_LENGTH}`);
  }
}

function updateReplyCharCount() {
  const input = document.getElementById("workerReplyInput");
  const counter = document.getElementById("workerReplyCharCount");
  if (input && counter) {
    setTextContent(counter, `${input.value.length}/${MAX_REPLY_LENGTH}`);
  }
}

function setReviewError(message) {
  const errorEl = document.getElementById("reviewFormError");
  if (errorEl) {
    setTextContent(errorEl, message);
    errorEl.hidden = !message;
  }
}

function setReplyError(message) {
  const errorEl = document.getElementById("workerReplyFormError");
  if (errorEl) {
    setTextContent(errorEl, message);
    errorEl.hidden = !message;
  }
}

function toggleReviewModalMode(showSuccess, { isEdit = false, rating = 5, reviewType = REVIEW_TYPES.VERIFIED_WORK } = {}) {
  const formSec = document.getElementById("reviewFormSection");
  const successSec = document.getElementById("reviewSuccessSection");
  if (formSec) formSec.hidden = Boolean(showSuccess);
  if (successSec) {
    successSec.hidden = !showSuccess;
    if (showSuccess) {
      const isVerifiedWork = reviewType === REVIEW_TYPES.VERIFIED_WORK;
      setTextContent(
        document.getElementById("reviewSuccessHeading"),
        isEdit ? "Review updated" : "Thank you for your review"
      );
      setTextContent(
        document.getElementById("reviewSuccessMessage"),
        isEdit
          ? "Your updated review has been saved and the technician's verified rating summary has been refreshed."
          : isVerifiedWork
            ? "Your Verified Work review has been published and now contributes to this technician's genuine rating."
            : "Your feedback has been published as an Unverified Experience review (shown separately and not included in the worker's verified star rating)."
      );
      setTextContent(
        document.getElementById("reviewSuccessRating"),
        `${renderStarSymbols(rating)} · ${rating}.0 / 5 (${REVIEW_RATING_LABELS[rating] || ""})`
      );
    }
  }
}

export async function openLeaveReviewModal(requestId) {
  if (getCachedPlatformConfig()?.reviewsEnabled === false) {
    return false;
  }
  if (!isCustomer() || !hasCapability("customer", "submitReview")) {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", getCurrentUser()?.role || null);
    return false;
  }

  const request = getCustomerRequestById(requestId);
  if (!request || request.status !== "Completed") {
    recordSecurityEvent("INVALID_REQUEST", "customer");
    return false;
  }

  const user = getCurrentUser();
  if (user?.status === "suspended") {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", user?.role || "customer");
    return false;
  }
  const callerUid = user?.firebaseUid || user?.uid || user?.id;
  const workerTargetUid = request.workerUid || (request.workerId ? String(request.workerId) : null);
  if (callerUid && workerTargetUid && callerUid === workerTargetUid) {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", user?.role || null);
    return false;
  }

  let existingReview = getReviewByRequestId(requestId);
  if (!existingReview) {
    try {
      existingReview = await getFirestoreReviewByRequestId(requestId);
      if (existingReview) {
        upsertStoredReview(existingReview);
      }
    } catch {
      // Best-effort lookup
    }
  }

  if (existingReview) {
    await openViewReviewModal(requestId);
    return true;
  }

  activeReviewRequestId = requestId;
  activeReviewMode = REVIEW_TYPES.VERIFIED_WORK;
  activeUnverifiedWorker = null;
  activeEditReviewId = null;
  const form = document.getElementById("reviewForm");
  if (form) form.reset();

  toggleReviewModalMode(false);
  setReviewError("");
  setTextContent(document.getElementById("reviewModalTag"), "Verified Work Review");
  setTextContent(document.getElementById("reviewModalTitle"), "Leave a verified review.");
  setTextContent(document.getElementById("reviewModalSubtitle"), "Share honest feedback on your completed service request.");
  setTextContent(document.getElementById("reviewTargetAvatar"), getReviewInitials(request.workerName));
  setTextContent(document.getElementById("reviewTargetWorker"), request.workerName);
  setTextContent(document.getElementById("reviewTargetService"), request.service);
  setTextContent(document.getElementById("reviewTargetDistrict"), request.district);
  renderQuickTagButtonsForRating(5, []);
  setTextContent(document.getElementById("reviewSubmitButton"), "Submit Verified Review");
  const editNotice = document.getElementById("reviewEditNotice");
  if (editNotice) editNotice.hidden = true;

  // Default to 5 stars selected (or restore session draft for this booking)
  applySavedReviewDraftIfPresent(getReviewDraftKey("verified", requestId), 5, []);

  closeModal("customerRequestsModal");
  closeModal("customerRequestDetailsModal");
  closeModal("profileModal");
  openModal("reviewModal");
  document.getElementById("reviewTextInput")?.focus();
  return true;
}

/**
 * Opens the Unverified Experience Review modal for an authenticated active customer
 * wishing to leave general feedback without a completed service request.
 */
export async function openUnverifiedReviewModal(workerOrId) {
  if (getCachedPlatformConfig()?.reviewsEnabled === false) {
    return { success: false, reason: "reviews_paused" };
  }
  if (!isCustomer() || !hasCapability("customer", "submitReview")) {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", getCurrentUser()?.role || null);
    return { success: false, reason: "customer_required" };
  }

  const user = getCurrentUser();
  if (user?.status === "suspended") {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", user?.role || "customer");
    return { success: false, reason: "suspended" };
  }

  const worker = typeof workerOrId === "object" && workerOrId !== null
    ? workerOrId
    : getWorkerById(workerOrId);
  if (!worker) {
    recordSecurityEvent("INVALID_REQUEST", "customer");
    return { success: false, reason: "worker_not_found" };
  }

  const workerUid = String(worker.firebaseUid || worker.workerUid || worker.uid || worker.id);
  const callerUid = String(user.firebaseUid || user.uid || user.id || "");
  if (!callerUid || callerUid === workerUid) {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", user?.role || null);
    return { success: false, reason: "self_review_blocked" };
  }

  let existing = getUnverifiedReviewForWorker(workerUid, callerUid);
  if (!existing && user.authProvider === "firebase") {
    try {
      existing = await getFirestoreUnverifiedReview(workerUid, callerUid);
      if (existing) upsertStoredReview(existing);
    } catch {}
  }

  if (existing) {
    await openViewReviewModal(existing.id);
    return { success: true, existing: true };
  }

  activeReviewRequestId = null;
  activeReviewMode = REVIEW_TYPES.UNVERIFIED_EXPERIENCE;
  activeUnverifiedWorker = {
    workerUid,
    workerName: worker.name || "Service Professional",
    service: worker.service || "General Service",
    district: worker.district || "Jammu & Kashmir"
  };
  activeEditReviewId = null;

  const form = document.getElementById("reviewForm");
  if (form) form.reset();

  toggleReviewModalMode(false);
  setReviewError("");
  setTextContent(document.getElementById("reviewModalTag"), "Unverified Experience Review");
  setTextContent(document.getElementById("reviewModalTitle"), "Leave general feedback.");
  setTextContent(
    document.getElementById("reviewModalSubtitle"),
    "This feedback is not linked to a completed JKFixHub request and will be clearly labeled as Unverified Experience."
  );
  setTextContent(document.getElementById("reviewTargetAvatar"), getReviewInitials(activeUnverifiedWorker.workerName));
  setTextContent(document.getElementById("reviewTargetWorker"), activeUnverifiedWorker.workerName);
  setTextContent(document.getElementById("reviewTargetService"), activeUnverifiedWorker.service);
  setTextContent(document.getElementById("reviewTargetDistrict"), activeUnverifiedWorker.district);
  renderQuickTagButtonsForRating(5, []);
  setTextContent(document.getElementById("reviewSubmitButton"), "Publish General Feedback");

  const editNotice = document.getElementById("reviewEditNotice");
  if (editNotice) {
    setTextContent(
      editNotice,
      "Note: Only one Unverified Experience review is allowed per worker. It will never be labeled as Verified Work."
    );
    editNotice.hidden = false;
  }

  applySavedReviewDraftIfPresent(getReviewDraftKey("unverified", workerUid), 5, []);

  closeModal("profileModal");
  openModal("reviewModal");
  document.getElementById("reviewTextInput")?.focus();
  return { success: true };
}

/**
 * Handles the "Did you hire this worker?" selector inside a Worker Profile modal.
 * @param {string} workerId
 * @param {"verified"|"unverified"} choice
 * @param {HTMLElement|null} [feedbackEl]
 */
export async function openProfileReviewOption(workerId, choice, feedbackEl = null) {
  const showFeedback = (msg) => {
    if (feedbackEl) {
      setTextContent(feedbackEl, msg);
      feedbackEl.hidden = !msg;
    }
  };

  showFeedback("");

  if (getCachedPlatformConfig()?.reviewsEnabled === false) {
    showFeedback("Customer reviews are temporarily paused by platform administration.");
    return false;
  }

  if (!isAuthenticated()) {
    showFeedback("Please sign in with a customer account to leave a review.");
    closeModal("profileModal");
    document.getElementById("authContinue")?.click();
    return false;
  }

  const user = getCurrentUser();
  if (!isCustomer()) {
    showFeedback("Only customer accounts can submit worker reviews.");
    return false;
  }

  if (user?.status === "suspended") {
    showFeedback("Suspended accounts cannot submit new reviews.");
    return false;
  }

  const worker = getWorkerById(workerId);
  const targetUid = String(worker?.firebaseUid || worker?.workerUid || worker?.uid || workerId || "");
  const callerUid = String(user?.firebaseUid || user?.uid || user?.id || "");
  if (callerUid && targetUid && callerUid === targetUid) {
    showFeedback("You cannot review your own worker profile.");
    return false;
  }

  if (choice === "unverified") {
    const res = await openUnverifiedReviewModal(worker || workerId);
    if (!res?.success) {
      showFeedback("Unable to open general feedback form for this profile.");
      return false;
    }
    return true;
  }

  // Choice === "verified": find a completed request between this customer and worker
  const customerReqs = getCustomerRequests().filter((req) => {
    if (!req || req.status !== "Completed") return false;
    const reqWorkerIds = [req.workerUid, req.workerId != null ? String(req.workerId) : null].filter(Boolean).map(String);
    return reqWorkerIds.includes(targetUid) || reqWorkerIds.includes(String(workerId));
  });

  if (customerReqs.length === 0) {
    showFeedback(
      "No completed JKFixHub service request found with this worker yet. Verified Work reviews require a completed booking — or select \"No, I want to leave general feedback\" to submit an Unverified Experience review."
    );
    return false;
  }

  const unreviewed = customerReqs.find((req) => !getReviewByRequestId(req.id));
  const targetReq = unreviewed || customerReqs[0];
  return openLeaveReviewModal(targetReq.id);
}

export async function openEditReviewModal(reviewIdOrRequestId) {
  const user = getCurrentUser();
  if (!isCustomer() || user?.status === "suspended") {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", user?.role || null);
    return false;
  }

  let review = getReviewById(reviewIdOrRequestId) || getReviewByRequestId(reviewIdOrRequestId);
  if (!review) {
    try {
      review = await getFirestoreReviewById(reviewIdOrRequestId) || await getFirestoreReviewByRequestId(reviewIdOrRequestId);
      if (review) upsertStoredReview(review);
    } catch {}
  }
  if (!review) return false;

  const eligibility = getReviewEditEligibility(review, user);
  if (!eligibility.eligible) {
    return false;
  }

  const rType = resolveReviewType(review);
  const isVerifiedWork = rType === REVIEW_TYPES.VERIFIED_WORK;
  activeReviewRequestId = review.requestId || review.id;
  activeReviewMode = rType;
  activeUnverifiedWorker = null;
  activeEditReviewId = review.id;

  const form = document.getElementById("reviewForm");
  if (form) form.reset();

  toggleReviewModalMode(false);
  setReviewError("");
  setTextContent(
    document.getElementById("reviewModalTag"),
    isVerifiedWork ? "Edit Verified Work Review" : "Edit Unverified Experience Review"
  );
  setTextContent(document.getElementById("reviewModalTitle"), "Edit your review.");
  setTextContent(document.getElementById("reviewModalSubtitle"), "Previous versions are preserved in the audit trail.");
  setTextContent(document.getElementById("reviewTargetAvatar"), getReviewInitials(review.workerName || "Service Professional"));
  setTextContent(document.getElementById("reviewTargetWorker"), review.workerName || "Service Professional");
  renderQuickTagButtonsForRating(review.rating || 5, review.tags || []);
  setTextContent(
    document.getElementById("reviewTargetService"),
    review.service || (isVerifiedWork ? "Completed Service" : "General Feedback")
  );
  setTextContent(document.getElementById("reviewTargetDistrict"), review.district || "Jammu & Kashmir");
  setTextContent(document.getElementById("reviewSubmitButton"), "Save Changes");

  const editNotice = document.getElementById("reviewEditNotice");
  if (editNotice) {
    setTextContent(
      editNotice,
      `Limited-time edit window: ~${eligibility.remainingHours} ${eligibility.remainingHours === 1 ? "hour" : "hours"} remaining. Review type and technician identity cannot be changed.`
    );
    editNotice.hidden = false;
  }

  const currentRating = Number(review.rating) || 5;
  const textInput = document.getElementById("reviewTextInput");
  if (textInput) textInput.value = review.text || "";
  applySavedReviewDraftIfPresent(getReviewDraftKey("edit", review.id), currentRating, review.tags || []);

  closeModal("reviewViewModal");
  closeModal("customerRequestsModal");
  openModal("reviewModal");
  textInput?.focus();
  return true;
}

export async function openViewReviewModal(requestIdOrReviewId) {
  let review = getReviewByRequestId(requestIdOrReviewId) || getReviewById(requestIdOrReviewId);
  if (!review) {
    try {
      review = await getFirestoreReviewById(requestIdOrReviewId) || await getFirestoreReviewByRequestId(requestIdOrReviewId);
      if (review) {
        upsertStoredReview(review);
      }
    } catch {
      // Best-effort lookup
    }
  }
  if (!review) return false;

  activeViewedReviewId = review.id;
  const rType = resolveReviewType(review);
  const typeLabel = rType === REVIEW_TYPES.VERIFIED_WORK
    ? "Verified Work"
    : "Unverified Experience (not included in rating)";
  const ratingLabel = REVIEW_RATING_LABELS[Number(review.rating)] || "";
  setTextContent(document.getElementById("viewReviewWorker"), review.workerName || "Service Professional");
  setTextContent(
    document.getElementById("viewReviewRating"),
    `${renderStarSymbols(review.rating)} ${review.rating}.0${ratingLabel ? ` · ${ratingLabel}` : ""} · ${typeLabel}`
  );
  setTextContent(document.getElementById("viewReviewDate"), formatReviewDate(review.createdAt));

  const editedNote = document.getElementById("viewReviewEditedNote");
  if (editedNote) {
    if (review.editedAt || (Array.isArray(review.editHistory) && review.editHistory.length > 0)) {
      const count = Array.isArray(review.editHistory) ? review.editHistory.length : (review.editCount || 1);
      setTextContent(editedNote, `Edited (${count})`);
      editedNote.hidden = false;
    } else {
      editedNote.hidden = true;
    }
  }

  const tagsWrap = document.getElementById("viewReviewTags");
  if (tagsWrap) {
    tagsWrap.replaceChildren();
    const tags = sanitizeReviewTags(review.tags || []);
    if (tags.length > 0) {
      tags.forEach((tag) => {
        const chip = document.createElement("span");
        chip.className = "review-tag-pill";
        setTextContent(chip, getReviewTagDisplayLabel(tag));
        tagsWrap.appendChild(chip);
      });
      tagsWrap.hidden = false;
    } else {
      tagsWrap.hidden = true;
    }
  }

  const bodyEl = document.getElementById("viewReviewText");
  if (bodyEl) {
    setTextContent(bodyEl, review.text || "Rated without additional written commentary.");
  }

  const replySection = document.getElementById("viewReviewReplySection");
  if (replySection) {
    if (review.workerReply) {
      replySection.hidden = false;
      setTextContent(document.getElementById("viewReviewWorkerReply"), review.workerReply);
      const replyDateStr = review.workerReplyAt ? formatReviewDate(review.workerReplyAt) : "";
      const editedSuffix = review.workerReplyUpdatedAt ? " · Edited" : "";
      setTextContent(
        document.getElementById("viewReviewWorkerReplyDate"),
        replyDateStr ? `Replied on ${replyDateStr}${editedSuffix}` : `Worker reply${editedSuffix}`
      );
    } else {
      replySection.hidden = true;
    }
  }

  const editBtn = document.getElementById("reviewViewEditBtn");
  if (editBtn) {
    const elig = getReviewEditEligibility(review, getCurrentUser());
    editBtn.hidden = !elig.eligible;
    if (elig.eligible) {
      editBtn.dataset.editReview = review.id;
    } else {
      delete editBtn.dataset.editReview;
    }
  }

  closeModal("customerRequestsModal");
  closeModal("customerRequestDetailsModal");
  closeModal("reviewModal");
  openModal("reviewViewModal");
  return true;
}

export async function openWorkerReplyModal(reviewId) {
  if (!isWorker() || !hasCapability("worker", "manageOwnProfile")) {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", getCurrentUser()?.role || null);
    return false;
  }

  let review = getReviewById(reviewId);
  if (!review) {
    try {
      review = await getFirestoreReviewById(reviewId);
      if (review) {
        upsertStoredReview(review);
      }
    } catch {
      // Best-effort lookup
    }
  }

  const user = getCurrentUser();
  if (!review || !isReviewForWorker(review, user)) {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", user?.role || null);
    return false;
  }

  activeReplyReviewId = reviewId;
  const form = document.getElementById("workerReplyForm");
  if (form) form.reset();

  setReplyError("");
  setTextContent(document.getElementById("replyTargetCustomer"), review.customerName || "Customer");
  setTextContent(document.getElementById("replyTargetRating"), `${review.rating}.0 ★`);
  setTextContent(document.getElementById("replyTargetReviewText"), review.text || "Rated without written comment.");

  const input = document.getElementById("workerReplyInput");
  if (input && review.workerReply) {
    input.value = review.workerReply;
  }

  updateReplyCharCount();
  closeModal("authModal");
  openModal("workerReplyModal");
  document.getElementById("workerReplyInput")?.focus();
  return true;
}

export function buildReviewCard(review, isCurrentWorker = false, badgeMap = null) {
  const card = document.createElement("article");
  const header = document.createElement("div");
  const authorWrap = document.createElement("div");
  const author = document.createElement("strong");
  const typePill = document.createElement("span");
  const meta = document.createElement("div");
  const stars = document.createElement("span");
  const date = document.createElement("time");

  const reviewType = resolveReviewType(review);
  const isVerifiedWork = reviewType === REVIEW_TYPES.VERIFIED_WORK;

  card.className = "review-card";
  card.dataset.reviewId = review.id;
  card.dataset.reviewType = reviewType;
  header.className = "review-card-header";
  authorWrap.className = "review-author-wrap";
  author.className = "review-author";
  setTextContent(author, review.customerName || "Customer");

  authorWrap.appendChild(author);

  // Show distinct JKFixHub Verified Customer badge ONLY if customer is genuinely verified by admin
  const customerBadge = badgeMap && review.customerId ? badgeMap.get(String(review.customerId)) : null;
  if (customerBadge && customerBadge.verified === true && customerBadge.badgeType === "verified_customer") {
    authorWrap.appendChild(createVerifiedCustomerBadge({ compact: true }));
  }

  typePill.className = isVerifiedWork
    ? "review-type-pill review-verified-pill is-verified-work"
    : "review-type-pill is-unverified-experience";
  typePill.dataset.reviewTypePill = reviewType;
  setTextContent(
    typePill,
    isVerifiedWork ? "Verified Work" : "Unverified Experience (not included in rating)"
  );
  authorWrap.appendChild(typePill);

  meta.className = "review-card-meta";
  stars.className = "review-rating-stars";
  stars.setAttribute("aria-label", `${review.rating} out of 5 stars`);
  setTextContent(stars, `${renderStarSymbols(review.rating)} ${Number(review.rating).toFixed(1)}`);
  date.className = "review-date";
  setTextContent(date, formatReviewDate(review.createdAt));
  meta.append(stars, date);

  if (review.editedAt || (Array.isArray(review.editHistory) && review.editHistory.length > 0)) {
    const editedTag = document.createElement("span");
    editedTag.className = "review-edited-pill";
    setTextContent(editedTag, "Edited");
    meta.appendChild(editedTag);
  }

  header.append(authorWrap, meta);
  card.append(header);

  // Optional experience tags
  const tags = sanitizeReviewTags(review.tags || []);
  if (tags.length > 0) {
    const tagsRow = document.createElement("div");
    tagsRow.className = "review-tags-list";
    for (const t of tags) {
      const chip = document.createElement("span");
      chip.className = "review-tag-pill";
      setTextContent(chip, getReviewTagDisplayLabel(t));
      tagsRow.appendChild(chip);
    }
    card.appendChild(tagsRow);
  }

  if (review.text && String(review.text).trim()) {
    const text = document.createElement("p");
    text.className = "review-text";
    setTextContent(text, review.text);
    card.appendChild(text);
  } else {
    const text = document.createElement("p");
    text.className = "review-text is-muted";
    setTextContent(
      text,
      isVerifiedWork
        ? "Verified Work star rating without additional written comment."
        : "Unverified Experience rating without additional written comment."
    );
    card.appendChild(text);
  }

  if (review.workerReply) {
    const replyBox = document.createElement("div");
    const replyHeader = document.createElement("div");
    const replyAuthorWrap = document.createElement("div");
    const replyAuthor = document.createElement("strong");
    const replyDate = document.createElement("time");
    const replyText = document.createElement("p");

    replyBox.className = "worker-reply-box";
    replyHeader.className = "worker-reply-header";
    replyAuthorWrap.className = "worker-reply-author-wrap";
    setTextContent(replyAuthor, `${review.workerName || "Service Professional"} · Worker Response`);
    replyAuthorWrap.appendChild(replyAuthor);

    const wUid = String(review.workerUid || review.workerId || "");
    const workerBadge = badgeMap && wUid ? badgeMap.get(wUid) : null;
    if (workerBadge && workerBadge.verified === true && workerBadge.badgeType === "verified_professional") {
      replyAuthorWrap.appendChild(createVerifiedWorkerBadge({ compact: true }));
    }

    const dateStr = review.workerReplyAt ? formatReviewDate(review.workerReplyAt) : "";
    const editedSuffix = review.workerReplyUpdatedAt ? " · Edited" : "";
    if (dateStr || editedSuffix) {
      setTextContent(replyDate, `${dateStr}${editedSuffix}`);
    }
    replyHeader.append(replyAuthorWrap, replyDate);

    replyText.className = "worker-reply-text";
    setTextContent(replyText, review.workerReply);
    replyBox.append(replyHeader, replyText);
    card.append(replyBox);
  }

  const actions = document.createElement("div");
  actions.className = "review-card-actions";

  if (isCurrentWorker) {
    const replyBtn = document.createElement("button");
    replyBtn.className = "button subtle";
    replyBtn.type = "button";
    replyBtn.dataset.replyReview = review.id;
    setTextContent(replyBtn, review.workerReply ? "Edit Reply" : "Reply to Review");
    actions.append(replyBtn);
  }

  const user = getCurrentUser();
  if (getReviewEditEligibility(review, user).eligible) {
    const editBtn = document.createElement("button");
    editBtn.className = "button subtle";
    editBtn.type = "button";
    editBtn.dataset.editReview = review.id;
    setTextContent(editBtn, "Edit Review");
    actions.append(editBtn);
  }

  const reportBtn = document.createElement("button");
  reportBtn.className = "button subtle report-action-button";
  reportBtn.type = "button";
  reportBtn.dataset.reportReview = review.id;
  setTextContent(reportBtn, "Report Review");
  actions.append(reportBtn);

  card.append(actions);
  return card;
}

function buildRatingSummaryCard(summary) {
  const summaryCard = document.createElement("div");
  summaryCard.className = "worker-reviews-aggregate-card";

  const vwCount = Number(summary.verifiedWorkCount || 0);
  const uvCount = Number(summary.unverifiedCount || 0);

  // Left score overview (strictly reflects Verified Work reviews)
  const overview = document.createElement("div");
  overview.className = "reviews-aggregate-overview";

  const avgNumber = document.createElement("span");
  avgNumber.className = "reviews-aggregate-number";
  setTextContent(avgNumber, vwCount > 0 ? summary.average.toFixed(1) : "—");

  const avgStars = document.createElement("span");
  avgStars.className = "reviews-aggregate-stars";
  if (vwCount > 0) {
    avgStars.setAttribute("aria-label", `${summary.average.toFixed(1)} out of 5 stars`);
    setTextContent(avgStars, renderStarSymbols(summary.average));
  } else {
    avgStars.setAttribute("aria-label", "No verified ratings yet");
    setTextContent(avgStars, "No verified ratings yet");
  }

  const countWrap = document.createElement("div");
  countWrap.className = "reviews-aggregate-count";
  setTextContent(
    countWrap,
    vwCount > 0
      ? `Based on ${vwCount} Verified Work ${vwCount === 1 ? "review" : "reviews"}`
      : "No verified ratings yet · Headline score excludes unverified feedback"
  );

  // Separate transparent breakdown of Verified Work vs Unverified Experience reviews
  const breakdownWrap = document.createElement("div");
  breakdownWrap.className = "reviews-type-breakdown";

  const vwChip = document.createElement("span");
  vwChip.className = "reviews-type-stat is-verified-work";
  setTextContent(vwChip, `Verified Work: ${vwCount}`);
  breakdownWrap.appendChild(vwChip);

  if (uvCount > 0) {
    const uvChip = document.createElement("span");
    uvChip.className = "reviews-type-stat is-unverified-experience";
    setTextContent(uvChip, `Unverified Experience: ${uvCount} (not included in rating)`);
    breakdownWrap.appendChild(uvChip);
  }

  overview.append(avgNumber, avgStars, countWrap, breakdownWrap);
  summaryCard.append(overview);

  // Right 5-star distribution breakdown (strictly Verified Work reviews)
  if (vwCount > 0) {
    const distWrap = document.createElement("div");
    distWrap.className = "reviews-distribution";
    distWrap.setAttribute("aria-label", "Verified rating distribution");

    const dist = summary.distribution || { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
    for (let star = 5; star >= 1; star--) {
      const count = dist[star] || 0;
      const pct = Math.round((count / vwCount) * 100);

      const row = document.createElement("div");
      row.className = "reviews-dist-row";

      const label = document.createElement("span");
      label.className = "reviews-dist-label";
      setTextContent(label, `${star} ★`);

      const track = document.createElement("div");
      track.className = "reviews-dist-track";
      const fill = document.createElement("div");
      fill.className = "reviews-dist-fill";
      fill.style.width = `${pct}%`;
      track.appendChild(fill);

      const countEl = document.createElement("span");
      countEl.className = "reviews-dist-count";
      setTextContent(countEl, String(count));

      row.append(label, track, countEl);
      distWrap.appendChild(row);
    }

    summaryCard.append(distWrap);
  }

  return summaryCard;
}

function buildZeroReviewEmptyState() {
  const emptyWrap = document.createElement("div");
  emptyWrap.className = "worker-reviews-empty-state";

  const pill = document.createElement("span");
  pill.className = "worker-new-badge";
  setTextContent(pill, "New Worker");

  const heading = document.createElement("strong");
  heading.className = "reviews-empty-title";
  setTextContent(heading, "No ratings yet");

  const copy = document.createElement("p");
  copy.className = "reviews-empty-copy";
  setTextContent(copy, "Be the first customer to review this worker.");

  emptyWrap.append(pill, heading, copy);
  return emptyWrap;
}

export async function renderWorkerReviews(workerId, container, options = {}) {
  if (!container) return;

  if (!workerId) {
    container.replaceChildren(buildZeroReviewEmptyState());
    if (typeof options.onSummaryUpdate === "function") {
      options.onSummaryUpdate(calculateWorkerRating([]));
    }
    return;
  }

  const loading = document.createElement("div");
  loading.className = "worker-dashboard-loading";
  loading.id = "workerReviewsLoading";
  const spinner = document.createElement("div");
  spinner.className = "spinner";
  spinner.setAttribute("aria-hidden", "true");
  const loadingText = document.createElement("p");
  setTextContent(loadingText, "Loading customer reviews...");
  loading.append(spinner, loadingText);
  container.replaceChildren(loading);

  let firestoreReviews = [];
  let fromFirestore = false;
  let fetchFailed = false;
  let reviewsHasMore = false;
  let reviewsNextCursor = null;
  let loadingMoreReviews = false;
  const REVIEW_PAGE_SIZE = 10;

  try {
    const res = await getWorkerFirestoreReviewsPage(workerId, {
      pageSize: REVIEW_PAGE_SIZE,
      cursor: null,
      forceRefresh: Boolean(options?.forceRefresh)
    });
    firestoreReviews = Array.isArray(res?.reviews) ? res.reviews : [];
    fromFirestore = Boolean(res?.fromFirestore);
    reviewsHasMore = Boolean(res?.hasMore);
    reviewsNextCursor = res?.nextCursor || null;
    // Only replace full cached review list when the entire review set was fetched
    if (fromFirestore && !reviewsHasMore) {
      replaceWorkerStoredReviews(workerId, firestoreReviews);
    }
  } catch (err) {
    console.warn("[JKFixHub Review] Reviews fetch notice:", err);
    fetchFailed = true;
  }

  let allPublishedReviews;
  if (fromFirestore) {
    allPublishedReviews = firestoreReviews.filter((r) => r && r.id && r.status === "published");
  } else {
    const storedReviews = getReviewsForWorker(workerId);
    allPublishedReviews = storedReviews.filter((r) => r && r.id && (!r.status || r.status === "published"));
  }

  // HONEST RATING RULE: NEVER compute or overwrite a worker's headline average from a partial page!
  const isPartialPage = Boolean(fromFirestore && reviewsHasMore);
  const workerRec = options.workerSummary || getWorkerById(workerId) || null;
  const summary = isPartialPage && workerRec
    ? {
        rating: typeof workerRec.rating === "number" ? workerRec.rating : null,
        reviewCount: typeof workerRec.reviewCount === "number" ? workerRec.reviewCount : allPublishedReviews.length,
        verifiedWorkCount: typeof workerRec.verifiedWorkCount === "number" ? workerRec.verifiedWorkCount : (workerRec.reviewCount || 0),
        verifiedWorkAverage: typeof workerRec.verifiedWorkAverage === "number" ? workerRec.verifiedWorkAverage : (typeof workerRec.rating === "number" ? workerRec.rating : null),
        unverifiedCount: typeof workerRec.unverifiedCount === "number" ? workerRec.unverifiedCount : 0,
        distribution: workerRec.ratingDistribution || { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 },
        average: typeof workerRec.rating === "number" ? workerRec.rating : 0,
        isPartial: true
      }
    : calculateWorkerRating(allPublishedReviews);
  if (!isPartialPage) {
    syncDiscoveredWorkerRating(workerId, summary);
  }
  if (typeof options.onSummaryUpdate === "function") {
    try {
      options.onSummaryUpdate(summary);
    } catch {}
  }

  if (allPublishedReviews.length === 0) {
    if (fetchFailed) {
      const errorWrap = document.createElement("div");
      errorWrap.className = "worker-dashboard-error";
      errorWrap.id = "workerReviewsError";
      const errorMsg = document.createElement("p");
      setTextContent(errorMsg, "Unable to load reviews. Please check your connection.");
      const retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "button subtle";
      setTextContent(retryBtn, "Retry");
      retryBtn.onclick = () => renderWorkerReviews(workerId, container, { ...options, forceRefresh: true });
      errorWrap.append(errorMsg, retryBtn);
      container.replaceChildren(errorWrap);
      return;
    }

    container.replaceChildren(buildZeroReviewEmptyState());
    return;
  }

  const user = getCurrentUser();
  let activeSort = options.initialSort || "recent";

  const wrapper = document.createElement("div");
  wrapper.className = "worker-reviews-shell";

  if (summary.verifiedWorkCount > 0 || summary.unverifiedCount > 0) {
    wrapper.appendChild(buildRatingSummaryCard(summary));
  }

  // Sort toolbar
  const sortBar = document.createElement("div");
  sortBar.className = "reviews-sort-bar";

  const sortLabel = document.createElement("label");
  sortLabel.className = "reviews-sort-label";
  const sortSelectId = `reviewsSort_${String(workerId).replace(/[^a-zA-Z0-9_-]/g, "")}`;
  sortLabel.setAttribute("for", sortSelectId);
  setTextContent(sortLabel, "Sort reviews:");

  const sortSelect = document.createElement("select");
  sortSelect.id = sortSelectId;
  sortSelect.className = "reviews-sort-select";
  sortSelect.setAttribute("aria-label", "Sort customer reviews");
  [
    ["recent", "Most recent"],
    ["highest", "Highest rated"],
    ["lowest", "Lowest rated"]
  ].forEach(([val, txt]) => {
    const opt = document.createElement("option");
    opt.value = val;
    opt.selected = val === activeSort;
    setTextContent(opt, txt);
    sortSelect.appendChild(opt);
  });

  sortBar.append(sortLabel, sortSelect);
  wrapper.appendChild(sortBar);

  const cardsList = document.createElement("div");
  cardsList.className = "reviews-cards-list";
  wrapper.appendChild(cardsList);

  // Hydrate public non-PII verified badges for review authors & worker
  let badgeMap = new Map();
  const uidsToHydrate = [
    String(workerId),
    ...allPublishedReviews.map((r) => r.customerId).filter(Boolean).map(String)
  ];

  const mountCards = () => {
    const sorted = sortWorkerReviews(allPublishedReviews, activeSort);
    cardsList.replaceChildren(...sorted.map((rev) => buildReviewCard(rev, isReviewForWorker(rev, user), badgeMap)));
  };

  const paginationFooter = document.createElement("div");
  paginationFooter.className = "reviews-pagination-footer";
  const updatePaginationFooter = () => {
    paginationFooter.replaceChildren();
    if (!reviewsHasMore || !reviewsNextCursor) return;
    const note = document.createElement("span");
    note.className = "reviews-partial-note";
    setTextContent(note, `Showing newest ${allPublishedReviews.length} reviews`);
    const moreBtn = document.createElement("button");
    moreBtn.type = "button";
    moreBtn.className = "button subtle";
    moreBtn.id = "workerReviewsLoadMoreBtn";
    moreBtn.disabled = loadingMoreReviews;
    setTextContent(moreBtn, loadingMoreReviews ? "Loading..." : "Load more reviews");
    moreBtn.addEventListener("click", async () => {
      if (loadingMoreReviews || !reviewsHasMore || !reviewsNextCursor) return;
      loadingMoreReviews = true;
      updatePaginationFooter();
      try {
        const nextPage = await getWorkerFirestoreReviewsPage(workerId, {
          pageSize: REVIEW_PAGE_SIZE,
          cursor: reviewsNextCursor
        });
        const seen = new Set(allPublishedReviews.map((r) => String(r.id)));
        for (const r of nextPage.reviews || []) {
          if (r && r.id && r.status === "published" && !seen.has(String(r.id))) {
            seen.add(String(r.id));
            allPublishedReviews.push(r);
          }
        }
        reviewsHasMore = Boolean(nextPage.hasMore);
        reviewsNextCursor = nextPage.nextCursor || null;
        if (!reviewsHasMore) {
          replaceWorkerStoredReviews(workerId, allPublishedReviews);
          const fullSummary = calculateWorkerRating(allPublishedReviews);
          syncDiscoveredWorkerRating(workerId, fullSummary);
          if (typeof options.onSummaryUpdate === "function") {
            try { options.onSummaryUpdate(fullSummary); } catch {}
          }
        }
        mountCards();
      } catch (_) {
        const errSpan = document.createElement("span");
        errSpan.className = "request-error";
        setTextContent(errSpan, navigator.onLine === false ? "Offline — reconnect to load more." : "Could not load more reviews.");
        paginationFooter.appendChild(errSpan);
      } finally {
        loadingMoreReviews = false;
        updatePaginationFooter();
      }
    });
    paginationFooter.append(note, moreBtn);
  };

  sortSelect.addEventListener("change", () => {
    activeSort = sortSelect.value;
    mountCards();
  });

  mountCards();
  updatePaginationFooter();
  wrapper.appendChild(paginationFooter);
  container.replaceChildren(wrapper);

  // Refresh cards with live public verification badges once fetched (always fresh against revocations)
  hydratePublicBadgesForUids(uidsToHydrate, { forceRefresh: true })
    .then((resolved) => {
      badgeMap = resolved || new Map();
      mountCards();
    })
    .catch(() => {});
}

async function handleReviewFormSubmit(event) {
  event.preventDefault();
  if (isSubmittingReview) return;
  if (!activeReviewRequestId && !activeEditReviewId && !activeUnverifiedWorker) {
    setReviewError("Booking details not found. Please close and reopen this form.");
    return;
  }

  const ratingInput = document.querySelector('input[name="reviewRating"]:checked');
  const textInput = document.getElementById("reviewTextInput");
  if (!ratingInput) {
    setReviewError("Please select a rating from 1 to 5 stars first.");
    return;
  }
  if (!textInput) {
    setReviewError("Review form failed to load. Please refresh the page.");
    return;
  }

  const rating = Number(ratingInput.value);
  const text = textInput.value.trim();
  const tags = getSelectedExperienceTags();

  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    setReviewError("Please select a rating from 1 to 5 stars first.");
    return;
  }

  if (!validateReview(text) || markupPattern.test(text)) {
    if (markupPattern.test(text)) {
      recordSecurityEvent("SUSPICIOUS_INPUT", "customer");
    }
    setReviewError(getSafeErrorMessage("invalidReview"));
    textInput.focus();
    return;
  }

  const user = getCurrentUser();
  const customerId = user?.firebaseUid || user?.uid || user?.id;
  if (!customerId) {
    setReviewError("Please sign in to submit a review.");
    return;
  }
  if (user?.status === "suspended") {
    const reasonPart = user.suspensionReason ? ` Reason: ${user.suspensionReason}` : "";
    setReviewError(`Your account is currently suspended and cannot submit new reviews.${reasonPart}`);
    return;
  }

  const isEditing = Boolean(activeEditReviewId);
  const submittedMode = activeReviewMode;

  if (!isEditing && getCachedPlatformConfig()?.reviewsEnabled === false) {
    setReviewError("Customer reviews are temporarily paused by platform administration.");
    return;
  }

  const submitBtn = document.getElementById("reviewSubmitButton") || event.target?.querySelector('button[type="submit"]');
  const originalBtnText = submitBtn ? submitBtn.textContent : "Submit Review";

  isSubmittingReview = true;
  setReviewError("");
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = isEditing ? "Saving..." : "Submitting...";
  }

  const finishedRequestId = activeReviewRequestId;
  const editReviewId = activeEditReviewId;
  const unverifiedTarget = activeUnverifiedWorker;
  let savedIdForView = finishedRequestId || editReviewId;

  try {
    if (isEditing) {
      let savedReview = null;
      if (user.authProvider === "firebase") {
        const res = await updateFirestoreCustomerReview(editReviewId, {
          rating,
          text,
          tags,
          customerId
        });
        if (!res.success) {
          setReviewError(res.error || "Failed to update review. Please try again.");
          return;
        }
        savedReview = res.review;
      }

      try {
        const localUpdated = editCustomerReview(editReviewId, { rating, text, tags });
        if (!savedReview) savedReview = localUpdated;
      } catch (localErr) {
        if (!savedReview) {
          setReviewError(localErr?.message || "Failed to update review.");
          return;
        }
      }

      if (savedReview) {
        savedIdForView = savedReview.id;
        upsertStoredReview(savedReview);
        const targetWrk = savedReview.workerUid || savedReview.workerId;
        if (targetWrk) {
          syncDiscoveredWorkerRating(targetWrk);
          if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("jkfixhub:ratings-updated", { detail: { workerId: String(targetWrk) } }));
          }
        }
      }
    } else if (submittedMode === REVIEW_TYPES.UNVERIFIED_EXPERIENCE && unverifiedTarget) {
      let savedReview = null;
      if (user.authProvider === "firebase") {
        const res = await createFirestoreUnverifiedReview({
          customerId,
          customerName: user.name || "Customer",
          workerUid: unverifiedTarget.workerUid,
          workerName: unverifiedTarget.workerName,
          service: unverifiedTarget.service,
          district: unverifiedTarget.district,
          rating,
          text,
          tags
        });
        if (!res.success) {
          setReviewError(res.error || "Failed to submit feedback. Please try again.");
          return;
        }
        savedReview = res.review;
      }

      try {
        const localCreated = createUnverifiedCustomerReview({
          workerUid: unverifiedTarget.workerUid,
          workerName: unverifiedTarget.workerName,
          service: unverifiedTarget.service,
          district: unverifiedTarget.district,
          rating,
          text,
          tags
        });
        if (!savedReview) savedReview = localCreated;
      } catch (localErr) {
        if (!savedReview) {
          setReviewError(localErr?.message || "Failed to submit feedback.");
          return;
        }
      }

      if (savedReview) {
        savedIdForView = savedReview.id;
        upsertStoredReview(savedReview);
        const targetWrk = savedReview.workerUid || savedReview.workerId;
        if (targetWrk) {
          syncDiscoveredWorkerRating(targetWrk);
          if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("jkfixhub:ratings-updated", { detail: { workerId: String(targetWrk) } }));
          }
        }
      }
    } else {
      let savedReview = null;
      if (user.authProvider === "firebase") {
        const res = await createFirestoreReview({
          customerId,
          requestId: finishedRequestId,
          rating,
          text,
          tags
        });

        if (!res.success) {
          setReviewError(res.error || "Failed to submit review. Please try again.");
          return;
        }
        savedReview = res.review;
      }

      try {
        const localCreated = createCustomerReview({
          requestId: finishedRequestId,
          rating,
          text,
          tags
        });
        if (!savedReview) savedReview = localCreated;
      } catch (localErr) {
        if (!savedReview) {
          setReviewError(localErr?.message || "Failed to submit review.");
          return;
        }
      }

      if (savedReview) {
        savedIdForView = savedReview.id;
        upsertStoredReview(savedReview);
        const targetWrk = savedReview.workerUid || savedReview.workerId;
        if (targetWrk) {
          syncDiscoveredWorkerRating(targetWrk);
          if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("jkfixhub:ratings-updated", { detail: { workerId: String(targetWrk) } }));
          }
        }
      }
    }

    clearReviewDraft(activeReviewDraftKey);
    activeReviewDraftKey = null;
    lastSubmittedReviewId = savedIdForView;
    activeReviewRequestId = null;
    activeUnverifiedWorker = null;
    activeEditReviewId = null;
    toggleReviewModalMode(true, { isEdit: isEditing, rating, reviewType: submittedMode });
    triggerChillaiKalanCelebration({ rating, isEdit: isEditing });
  } catch (err) {
    setReviewError(err?.message || getSafeErrorMessage("invalidRequest"));
  } finally {
    isSubmittingReview = false;
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = originalBtnText;
    }
  }
}

async function handleWorkerReplyFormSubmit(event) {
  event.preventDefault();
  if (isSubmittingReply || !activeReplyReviewId) return;

  const input = document.getElementById("workerReplyInput");
  if (!input) return;

  const replyText = input.value.trim();
  if (!validateText(replyText, { minLength: 2, maxLength: MAX_REPLY_LENGTH, allowNewlines: true }) || markupPattern.test(replyText)) {
    if (markupPattern.test(replyText)) {
      recordSecurityEvent("SUSPICIOUS_INPUT", "worker");
    }
    setReplyError(getSafeErrorMessage("invalidReply"));
    input.focus();
    return;
  }

  const user = getCurrentUser();
  const workerUid = user?.firebaseUid || user?.uid || user?.id;
  if (!workerUid) {
    setReplyError("Worker sign-in required.");
    return;
  }

  const submitBtn = event.target?.querySelector('button[type="submit"]');
  const originalBtnText = submitBtn ? submitBtn.textContent : "Publish Response";
  isSubmittingReply = true;
  setReplyError("");
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = "Saving Reply...";
  }

  const reviewIdToReply = activeReplyReviewId;

  try {
    if (user.authProvider === "firebase") {
      const res = await addFirestoreWorkerReviewReply(reviewIdToReply, replyText, workerUid);
      if (!res.success) {
        setReplyError(res.error || "Failed to save reply.");
        return;
      }
    }

    try {
      addWorkerReviewReply(reviewIdToReply, replyText);
    } catch (localErr) {
      if (user.authProvider !== "firebase") {
        setReplyError(localErr?.message || "Failed to save reply.");
        return;
      }
    }

    activeReplyReviewId = null;
    closeModal("workerReplyModal");
    openModal("authModal");

    // Re-render worker reviews section if open
    if (user?.role === "worker") {
      const reviewsContainer = document.getElementById("workerDashboardReviews");
      if (reviewsContainer) {
        renderWorkerReviews(workerUid, reviewsContainer, { forceRefresh: true });
      }
    }
  } catch (err) {
    setReplyError(err?.message || getSafeErrorMessage("invalidRequest"));
  } finally {
    isSubmittingReply = false;
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = originalBtnText;
    }
  }
}

export function initializeReviews() {
  if (initialized) return;
  initialized = true;

  const reviewForm = document.getElementById("reviewForm");
  const replyForm = document.getElementById("workerReplyForm");
  const reviewTextInput = document.getElementById("reviewTextInput");
  const workerReplyInput = document.getElementById("workerReplyInput");

  if (reviewForm) {
    reviewForm.addEventListener("submit", handleReviewFormSubmit);
    reviewForm.addEventListener("change", (evt) => {
      if (evt.target && evt.target.name === "reviewRating") {
        updateStarSelectionUI(evt.target.value);
      }
      scheduleReviewDraftSave();
    });
  }
  if (replyForm) replyForm.addEventListener("submit", handleWorkerReplyFormSubmit);
  if (reviewTextInput) {
    reviewTextInput.addEventListener("input", () => {
      updateReviewCharCount();
      scheduleReviewDraftSave();
    });
  }
  if (workerReplyInput) workerReplyInput.addEventListener("input", updateReplyCharCount);

  document.addEventListener("keydown", (evt) => {
    if (evt.key === "Escape" && activeWinterOverlay) dismissChillaiKalanOverlay();
  });

  document.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    const tagBtn = target.closest("[data-review-tag]");
    if (tagBtn) {
      const pressed = tagBtn.getAttribute("aria-pressed") === "true";
      if (!pressed) {
        const curCount = document.querySelectorAll('#reviewTagsGroup [data-review-tag][aria-pressed="true"]').length;
        if (curCount >= 4) {
          setReviewError("You can select up to 4 quick tags.");
          return;
        }
      }
      setReviewError("");
      tagBtn.setAttribute("aria-pressed", pressed ? "false" : "true");
      tagBtn.classList.toggle("is-selected", !pressed);
      scheduleReviewDraftSave();
      return;
    }

    const profileChoiceBtn = target.closest("[data-profile-review-choice]");
    if (profileChoiceBtn) {
      const choice = profileChoiceBtn.dataset.profileReviewChoice;
      const workerId = profileChoiceBtn.dataset.workerId;
      const feedbackEl = document.getElementById("profileReviewSelectorFeedback");
      openProfileReviewOption(workerId, choice, feedbackEl).catch((err) => {
        console.warn("[JKFixHub Review] openProfileReviewOption error:", err);
      });
      return;
    }

    const leaveBtn = target.closest("[data-leave-review]");
    if (leaveBtn) {
      openLeaveReviewModal(leaveBtn.dataset.leaveReview).catch((err) => {
        console.warn("[JKFixHub Review] openLeaveReviewModal error:", err);
      });
      return;
    }

    const viewBtn = target.closest("[data-view-review]");
    if (viewBtn) {
      openViewReviewModal(viewBtn.dataset.viewReview).catch((err) => {
        console.warn("[JKFixHub Review] openViewReviewModal error:", err);
      });
      return;
    }

    const editBtn = target.closest("[data-edit-review]");
    if (editBtn) {
      openEditReviewModal(editBtn.dataset.editReview).catch((err) => {
        console.warn("[JKFixHub Review] openEditReviewModal error:", err);
      });
      return;
    }

    const replyBtn = target.closest("[data-reply-review]");
    if (replyBtn) {
      openWorkerReplyModal(replyBtn.dataset.replyReview).catch((err) => {
        console.warn("[JKFixHub Review] openWorkerReplyModal error:", err);
      });
      return;
    }

    if (target.closest("#reviewSuccessViewBtn")) {
      const revId = lastSubmittedReviewId;
      closeModal("reviewModal");
      if (revId) {
        openViewReviewModal(revId).catch(() => {});
      }
      return;
    }

    if (target.closest("#reviewSuccessDoneBtn")) {
      closeModal("reviewModal");
      if (isCustomer()) {
        openModal("customerRequestsModal");
      }
      return;
    }

    if (target.closest("#reviewViewDone") || target.closest('[data-close="reviewViewModal"]')) {
      closeModal("reviewViewModal");
      if (isCustomer()) {
        openModal("customerRequestsModal");
      }
    }
  });
}
