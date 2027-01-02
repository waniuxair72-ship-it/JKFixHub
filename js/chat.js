// ==========================================
// #CHAT_LOGIC
// ==========================================
// Phase 5B: Real private Firebase chat after service request acceptance.

import { closeModal, openMaintenanceNotice, openModal } from "./modals.js";
import {
  getCurrentUser,
  getUserRole,
  isCustomer,
  closeActiveConversation
} from "./store.js";
import { openCustomerRequests } from "./customer-requests.js";
import { openWorkerDashboard } from "./worker-dashboard.js";
import { recordSecurityEvent, setTextContent, validateText, setButtonLoading } from "./security.js";
import {
  getFirestoreRequestById,
  getOrCreateFirestoreConversation,
  sendFirestoreChatMessage,
  subscribeToFirestoreChatMessages,
  subscribeToFirestoreChatDoc,
  subscribeToFirestoreRequest,
  updateFirestoreWorkerContactShare,
  getFirestoreEstimatesForRequest
} from "./firestore-service.js";
import { computeEstimateSummary, formatInr, getEstimateStatusLabel } from "./estimates.js";
import { mountPublicBadgeIfVerified } from "./badges.js";
import {
  buildCustomerContactHandoffPanel,
  buildWorkerContactHandoffPanel,
  isActiveJobStatus,
  normalizeIndianPhone
} from "./contact-handoff.js";
import { getCachedPlatformConfig } from "./platform-config.js";
import { parseAnyTimestampMs, formatSafeTimeLabel } from "./chat-order.js";

const MAX_MESSAGE_LENGTH = 1000;
let initialized = false;
let returnTo = null;
let currentChatConversation = null;
let currentChatRequest = null;
let chatMessagesUnsubscribe = null;
let chatDocUnsubscribe = null;
let chatRequestUnsubscribe = null;
let notifyChatToast = null;

let feedbackTimer = null;
const renderedMessageIds = new Set();
let hasLoadedInitialConversation = false;
let activeChatOpToken = 0;
let chatLoadingTimer = null;
let chatScrollPinnedToBottom = true;
let lastObservedChatListHeight = 0;

function scrollChatMessagesToBottom({ force = false } = {}) {
  const list = document.getElementById("chatMessages");
  if (!list) return;
  if (!force && !chatScrollPinnedToBottom) return;
  requestAnimationFrame(() => {
    list.scrollTop = list.scrollHeight;
    chatScrollPinnedToBottom = true;
  });
}

function clearChatLoadingTimer() {
  if (chatLoadingTimer) {
    clearTimeout(chatLoadingTimer);
    chatLoadingTimer = null;
  }
}

const CUSTOMER_QUICK_MESSAGES = [
  "When can you visit?",
  "Please share the estimated price",
  "Can you explain the issue?",
  "Hey, are you available?",
  "Thank you."
];

const WORKER_QUICK_MESSAGES = [
  "Yes, I am available.",
  "I can come today.",
  "Please share the estimated price",
  "Can you explain the issue?",
  "Please share more details.",
  "Thank you."
];

function getInitials(name) {
  if (!name || typeof name !== "string") return "--";
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "--";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function highlightReferencedMessage(targetId) {
  if (!targetId) return;
  const messageList = document.getElementById("chatMessages");
  if (!messageList) return;
  const targetStr = String(targetId);
  const targetEl = document.getElementById(`chat-msg-${targetStr}`) ||
    Array.from(messageList.querySelectorAll("[data-message-id]")).find((el) => el.dataset.messageId === targetStr);
  if (!targetEl) return;

  targetEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
  targetEl.classList.remove("chat-message-highlighted");
  void targetEl.offsetWidth;
  targetEl.classList.add("chat-message-highlighted");
  setTimeout(() => {
    targetEl.classList.remove("chat-message-highlighted");
  }, 1600);
}

function triggerPortalSendEffect(senderRole) {
  if (typeof window !== "undefined" && window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return;
  }
  const sendBtn = document.getElementById("chatSendButton") || document.querySelector("#chatForm button[type='submit']");
  if (!sendBtn) return;

  sendBtn.classList.remove("chat-portal-pulse");
  void sendBtn.offsetWidth;
  sendBtn.classList.add("chat-portal-pulse");
  setTimeout(() => sendBtn.classList.remove("chat-portal-pulse"), 600);

  const burst = document.createElement("div");
  burst.className = `chat-portal-burst chat-portal-burst-${senderRole === "worker" ? "worker" : "customer"}`;
  burst.setAttribute("aria-hidden", "true");

  const colors = senderRole === "worker"
    ? ["#0d9488", "#2dd4bf", "#5eead4", "#14b8a6"]
    : ["#2563eb", "#38bdf8", "#60a5fa", "#93c5fd"];

  const count = 6;
  for (let i = 0; i < count; i++) {
    const particle = document.createElement("span");
    particle.className = "chat-portal-particle";
    const angle = (i / count) * 2 * Math.PI + (Math.random() * 0.4 - 0.2);
    const distance = 16 + Math.random() * 20;
    const dx = Math.cos(angle) * distance;
    const dy = Math.sin(angle) * distance;
    const size = 3 + Math.random() * 2.5;

    particle.style.setProperty("--p-dx", `${dx.toFixed(1)}px`);
    particle.style.setProperty("--p-dy", `${dy.toFixed(1)}px`);
    particle.style.setProperty("--p-color", colors[i % colors.length]);
    particle.style.width = `${size.toFixed(1)}px`;
    particle.style.height = `${size.toFixed(1)}px`;
    burst.appendChild(particle);
  }

  const prevPosition = window.getComputedStyle(sendBtn).position;
  if (prevPosition === "static") {
    sendBtn.style.position = "relative";
  }
  sendBtn.appendChild(burst);
  setTimeout(() => {
    if (burst.parentNode) burst.parentNode.removeChild(burst);
  }, 650);
}

function setChatFeedback(message, type = "") {
  if (feedbackTimer) {
    clearTimeout(feedbackTimer);
    feedbackTimer = null;
  }
  const feedbackEl = document.getElementById("chatFeedback");
  if (feedbackEl) {
    feedbackEl.className = "chat-feedback";
    if (type) {
      feedbackEl.classList.add(`chat-feedback-${type}`);
    }
    setTextContent(feedbackEl, message);
  }
}

function getChatError() {
  return "Your message could not be sent.";
}

function updateMessageCounter() {
  const input = document.getElementById("chatMessageInput");
  if (!input) return;
  const countEl = document.getElementById("chatCharacterCount");
  if (countEl) {
    setTextContent(
      countEl,
      `${input.value.length}/${MAX_MESSAGE_LENGTH}`
    );
  }
}

function renderQuickMessages(role) {
  const container = document.getElementById("chatQuickMessages");
  if (!container) return;
  const options = role === "worker" ? WORKER_QUICK_MESSAGES : CUSTOMER_QUICK_MESSAGES;
  const chips = options.map((phrase) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "chat-quick-btn";
    btn.dataset.quickText = phrase;
    setTextContent(btn, phrase);
    return btn;
  });
  container.replaceChildren(...chips);
}

function buildMessage(message, currentUid, isNew = false, allMessages = []) {
  const article = document.createElement("article");
  const author = document.createElement("span");
  const text = document.createElement("p");
  const metadata = document.createElement("div");
  const timestamp = document.createElement("time");
  const readState = document.createElement("span");

  const ownMessage = (message.senderId === currentUid || message.senderUid === currentUid);
  const senderRole = message.senderRole || (ownMessage ? getUserRole() : (getUserRole() === "customer" ? "worker" : "customer"));

  const canonicalTimeValue = message.serverCreatedAt || message.sentAt || message.timestamp || message.createdAt;
  const canonicalMs = parseAnyTimestampMs(canonicalTimeValue);
  const msgId = message.id || `${message.senderUid || message.senderId || "msg"}_${canonicalMs || ""}_${message.text || ""}`;
  article.id = `chat-msg-${msgId}`;
  article.dataset.messageId = String(msgId);

  let classes = `chat-message${ownMessage ? " chat-message-own" : " chat-message-other"}${senderRole === "worker" ? " chat-message-worker" : " chat-message-customer"}`;
  if (isNew) {
    classes += " chat-message-portal-emerge";
  }
  article.className = classes;

  // Handle explicit reply metadata only when present
  const replyTargetId = message.replyToId || message.replyToMessageId || message.replyTo?.id || message.replyTo || message.parentMessageId;
  if (replyTargetId) {
    article.dataset.replyToId = String(replyTargetId);

    const referencedMsg = allMessages.find((m) => (m.id && String(m.id) === String(replyTargetId)) || (m.messageId && String(m.messageId) === String(replyTargetId)));
    const replyAuthorText = message.replyToAuthor || referencedMsg?.senderName || (referencedMsg?.senderRole === "worker" ? "Worker" : (referencedMsg?.senderRole === "customer" ? "Customer" : "User"));
    const replyTextPreview = message.replyToText || referencedMsg?.text || message.replySnippet || "";

    const threadLine = document.createElement("div");
    threadLine.className = "chat-reply-thread-line";
    threadLine.setAttribute("aria-hidden", "true");
    article.append(threadLine);

    if (replyTextPreview) {
      const quoteWrap = document.createElement("div");
      quoteWrap.className = "chat-reply-quote";
      quoteWrap.dataset.targetId = String(replyTargetId);
      quoteWrap.setAttribute("role", "button");
      quoteWrap.setAttribute("tabindex", "0");
      quoteWrap.setAttribute("aria-label", `Jump to replied message from ${replyAuthorText}`);

      const quoteAuthor = document.createElement("span");
      quoteAuthor.className = "chat-reply-quote-author";
      setTextContent(quoteAuthor, replyAuthorText);

      const quoteSnippet = document.createElement("span");
      quoteSnippet.className = "chat-reply-quote-text";
      setTextContent(quoteSnippet, replyTextPreview.length > 55 ? replyTextPreview.slice(0, 53) + "…" : replyTextPreview);

      quoteWrap.append(quoteAuthor, quoteSnippet);
      article.append(quoteWrap);
    }
  }

  author.className = "chat-message-author";
  const authorText = ownMessage
    ? "You"
    : message.senderRole === "worker"
      ? "Worker"
      : message.senderRole === "customer"
        ? "Customer"
        : (message.senderName || "User");
  setTextContent(author, authorText);

  text.className = "chat-message-text";
  setTextContent(text, message.text);

  timestamp.dateTime = canonicalMs ? new Date(canonicalMs).toISOString() : "";
  timestamp.className = "chat-message-time";
  setTextContent(
    timestamp,
    message._hasPendingWrites ? "Sending..." : formatSafeTimeLabel(canonicalTimeValue, "Just now")
  );

  metadata.className = "chat-message-meta";
  metadata.append(timestamp);
  if (ownMessage && message.readAt) {
    readState.className = "chat-message-read-state";
    setTextContent(readState, "Read");
    metadata.append(readState);
  }
  article.append(author, text, metadata);
  return article;
}

function buildChatEmptyState() {
  const container = document.createElement("div");
  container.className = "chat-empty-state";

  const iconEl = document.createElement("div");
  iconEl.className = "chat-empty-icon";
  iconEl.setAttribute("aria-hidden", "true");
  setTextContent(iconEl, "💬");

  const titleEl = document.createElement("h3");
  titleEl.className = "chat-empty-title";
  setTextContent(titleEl, "Direct Conversation");

  const descEl = document.createElement("p");
  descEl.className = "chat-empty-desc";
  setTextContent(descEl, "Send a message or pick a suggestion below to discuss your service details securely.");

  container.append(iconEl, titleEl, descEl);
  return container;
}

function buildChatErrorState(title, desc, retryRequestId = null, icon = "⚠️") {
  const container = document.createElement("div");
  container.className = "chat-error-state";

  const iconEl = document.createElement("div");
  iconEl.className = `chat-empty-icon${icon === "⚠️" || icon === "✕" || icon === "🔒" ? " chat-error-icon" : ""}`;
  iconEl.setAttribute("aria-hidden", "true");
  setTextContent(iconEl, icon);

  const titleEl = document.createElement("h3");
  titleEl.className = "chat-empty-title";
  setTextContent(titleEl, title);

  const descEl = document.createElement("p");
  descEl.className = "chat-empty-desc";
  setTextContent(descEl, desc);

  container.append(iconEl, titleEl, descEl);

  if (retryRequestId) {
    const retryBtn = document.createElement("button");
    retryBtn.type = "button";
    retryBtn.className = "button primary btn-chat-retry";
    retryBtn.dataset.retryChat = retryRequestId;
    setTextContent(retryBtn, "Retry Connection");
    container.append(retryBtn);
  }

  return container;
}

function renderMessages(messages) {
  const messageList = document.getElementById("chatMessages");
  if (!messageList) return;
  const currentUser = getCurrentUser();
  const currentUid = currentUser?.firebaseUid || currentUser?.id;

  if (!messages || messages.length === 0) {
    renderedMessageIds.clear();
    hasLoadedInitialConversation = true;
    messageList.replaceChildren(buildChatEmptyState());
    const feedbackEl = document.getElementById("chatFeedback");
    const currentFeedback = feedbackEl ? feedbackEl.textContent : "";
    if (!currentFeedback || currentFeedback === "Connecting to conversation...") {
      setChatFeedback("Direct communication channel is open.");
    }
    return;
  }

  const newArticles = [];
  const newlyArrivedReplies = [];

  const wasInitialLoad = !hasLoadedInitialConversation;
  let latestIsOwn = false;
  for (const m of messages) {
    const mMs = parseAnyTimestampMs(m.serverCreatedAt || m.sentAt || m.timestamp || m.createdAt);
    const msgKey = m.id || `${m.senderUid || m.senderId || "msg"}_${mMs || ""}_${m.text || ""}`;
    const isNew = hasLoadedInitialConversation && !renderedMessageIds.has(msgKey);
    renderedMessageIds.add(msgKey);
    const article = buildMessage(m, currentUid, isNew, messages);
    newArticles.push(article);
    if (isNew && (m.senderId === currentUid || m.senderUid === currentUid)) {
      latestIsOwn = true;
    }
    if (isNew && article.dataset.replyToId) {
      newlyArrivedReplies.push(article.dataset.replyToId);
    }
  }

  hasLoadedInitialConversation = true;
  messageList.replaceChildren(...newArticles);

  if (newlyArrivedReplies.length > 0) {
    requestAnimationFrame(() => {
      highlightReferencedMessage(newlyArrivedReplies[newlyArrivedReplies.length - 1]);
    });
  }

  scrollChatMessagesToBottom({ force: wasInitialLoad || latestIsOwn });
  const feedbackEl = document.getElementById("chatFeedback");
  const currentFeedback = feedbackEl ? feedbackEl.textContent : "";
  if (!currentFeedback || currentFeedback === "Direct communication channel is open." || currentFeedback === "Connecting to conversation...") {
    setChatFeedback("");
  }
}

export function getCurrentChatConversation() {
  return currentChatConversation;
}

function stopChatDocSubscription() {
  if (typeof chatDocUnsubscribe === "function") {
    try {
      chatDocUnsubscribe();
    } catch (_) {}
    chatDocUnsubscribe = null;
  }
}

export function applyChatFreezeState(conversation, isClosed = false) {
  const banner = document.getElementById("chatModerationBanner");
  const input = document.getElementById("chatMessageInput");
  const sendBtn = document.getElementById("chatSendButton");
  const quickEl = document.getElementById("chatQuickMessages");
  const frozen = Boolean(conversation?.isFrozen === true);

  if (banner) {
    if (frozen) {
      banner.hidden = false;
      const reasonText = conversation?.frozenReason ? ` Reason: ${conversation.frozenReason}` : "";
      setTextContent(banner, `This conversation has been frozen by moderation.${reasonText}`);
    } else {
      banner.hidden = true;
      setTextContent(banner, "");
    }
  }

  if (frozen) {
    if (input) {
      input.disabled = true;
      input.placeholder = "Conversation frozen by moderation.";
    }
    if (sendBtn) sendBtn.disabled = true;
    if (quickEl) quickEl.replaceChildren();
    setChatFeedback("Messaging disabled while conversation is frozen.", "error");
    return true;
  }

  if (!isClosed && input && input.disabled && input.placeholder === "Conversation frozen by moderation.") {
    input.disabled = false;
    input.placeholder = "Write a message...";
    if (sendBtn) sendBtn.disabled = false;
    renderQuickMessages(getUserRole());
    setChatFeedback("Direct communication channel is open.");
  }
  return false;
}

function stopChatRequestSubscription() {
  if (typeof chatRequestUnsubscribe === "function") {
    try {
      chatRequestUnsubscribe();
    } catch (_) {}
    chatRequestUnsubscribe = null;
  }
}

function isAssignedWorkerForRequest(request, currentUser, role = getUserRole()) {
  if (!request || !currentUser || role !== "worker") return false;
  const reqWorkerUid = request.workerUid ? String(request.workerUid) : "";
  const reqWorkerId = request.workerId ? String(request.workerId) : "";
  const candidateIds = [
    currentUser.firebaseUid,
    currentUser.uid,
    currentUser.id,
    currentUser.workerId
  ]
    .filter(Boolean)
    .map((v) => String(v));
  if (candidateIds.length === 0) return false;
  return Boolean(
    (reqWorkerUid && candidateIds.includes(reqWorkerUid)) ||
    (reqWorkerId && candidateIds.includes(reqWorkerId))
  );
}

function syncChatWorkerContactSwitch(request, role = getUserRole(), currentUser = getCurrentUser()) {
  const switchBtn = document.getElementById("chatWorkerContactSwitch");
  if (!switchBtn) return;

  const handoffEnabled = getCachedPlatformConfig()?.workerContactHandoffEnabled !== false;
  const canShow = Boolean(
    handoffEnabled &&
    request &&
    isActiveJobStatus(request.status) &&
    isAssignedWorkerForRequest(request, currentUser, role)
  );

  if (!canShow) {
    switchBtn.hidden = true;
    switchBtn.disabled = false;
    switchBtn.removeAttribute("aria-busy");
    switchBtn.setAttribute("aria-checked", "false");
    switchBtn.classList.remove("is-shared");
    return;
  }

  const isShared = request.workerContactShared === true && Boolean(normalizeIndianPhone(request.workerSharedPhone));
  switchBtn.hidden = false;
  switchBtn.setAttribute("aria-checked", String(isShared));
  switchBtn.classList.toggle("is-shared", isShared);
  switchBtn.title = isShared
    ? "Sharing WhatsApp & Call with customer — Tap to hide"
    : "Share WhatsApp & direct phone number with customer";
}

function renderChatContactHandoffSlot(request, role, currentUser = getCurrentUser()) {
  syncChatWorkerContactSwitch(request, role, currentUser);

  const slot = document.getElementById("chatContactHandoffSlot");
  if (!slot) return;
  const messageList = document.getElementById("chatMessages");
  const shouldScroll =
    chatScrollPinnedToBottom ||
    !messageList ||
    (messageList.scrollHeight - messageList.scrollTop - messageList.clientHeight <= 96);

  if (!request || !isActiveJobStatus(request.status)) {
    slot.replaceChildren();
    slot.hidden = true;
  } else {
    const panel = role === "worker"
      ? buildWorkerContactHandoffPanel(request, { showToggle: false })
      : buildCustomerContactHandoffPanel(request, { collapsible: true });
    if (panel) {
      slot.replaceChildren(panel);
      slot.hidden = false;
    } else {
      slot.replaceChildren();
      slot.hidden = true;
    }
  }

  if (shouldScroll) {
    scrollChatMessagesToBottom({ force: true });
  }
}

/**
 * Exposes live chat contact controls sync for verified browser/integration flows.
 * @param {object|null} request
 * @param {string} [role]
 * @param {object|null} [currentUser]
 */
export function syncChatContactControlsForRequest(request, role = getUserRole(), currentUser = getCurrentUser()) {
  currentChatRequest = request || null;
  renderChatContactHandoffSlot(currentChatRequest, role, currentUser);
}

let isClosingChat = false;

export function closeChat(returnToList = true) {
  if (isClosingChat) return;
  isClosingChat = true;
  try {
    activeChatOpToken++;
    clearChatLoadingTimer();
    if (chatMessagesUnsubscribe) {
      try {
        chatMessagesUnsubscribe();
      } catch (_) {}
      chatMessagesUnsubscribe = null;
    }
    stopChatDocSubscription();
    stopChatRequestSubscription();
    currentChatConversation = null;
    currentChatRequest = null;
    applyChatFreezeState(null, false);
    renderChatContactHandoffSlot(null, "", null);
    const chatBadgeSlot = document.getElementById("chatParticipantVerifiedBadge");
    if (chatBadgeSlot) chatBadgeSlot.replaceChildren();
    closeModal("chatModal");
    closeActiveConversation();

    renderedMessageIds.clear();
    hasLoadedInitialConversation = false;

    const messageList = document.getElementById("chatMessages");
    if (messageList) {
      messageList.replaceChildren();
    }

    isSending = false;
    const input = document.getElementById("chatMessageInput");
    if (input) {
      input.value = "";
      input.style.height = "";
      input.disabled = false;
      input.placeholder = "Write a message...";
    }
    const sendBtn = document.querySelector("#chatForm button[type='submit']");
    if (sendBtn) sendBtn.disabled = false;
    if (feedbackTimer) {
      clearTimeout(feedbackTimer);
      feedbackTimer = null;
    }
    setChatFeedback("");
    updateMessageCounter();

    if (!returnToList) {
      returnTo = null;
      return;
    }

    const user = getCurrentUser();
    if (!user) {
      returnTo = null;
      return;
    }

    if (returnTo === "worker") {
      if (openWorkerDashboard()) openModal("authModal");
    } else if (returnTo === "customer" && isCustomer()) {
      openCustomerRequests();
    }
    returnTo = null;
  } finally {
    isClosingChat = false;
  }
}

export async function openChatForRequest(requestId) {
  if (!requestId) return false;
  const currentToken = ++activeChatOpToken;
  clearChatLoadingTimer();

  const role = getUserRole();
  if (role !== "customer" && role !== "worker") {
    recordSecurityEvent("CHAT_ACCESS_DENIED", role);
    setChatFeedback("Chat is not available yet.");
    return false;
  }

  const currentUser = getCurrentUser();
  if (!currentUser) {
    recordSecurityEvent("CHAT_ACCESS_DENIED", role);
    setChatFeedback("Please sign in to chat.");
    return false;
  }
  const currentUid = currentUser.firebaseUid || currentUser.id;

  // Clean up any previous chat listener immediately before starting new conversation
  if (chatMessagesUnsubscribe) {
    try {
      chatMessagesUnsubscribe();
    } catch (_) {}
    chatMessagesUnsubscribe = null;
  }
  stopChatDocSubscription();
  stopChatRequestSubscription();
  currentChatRequest = null;
  applyChatFreezeState(null, false);
  renderChatContactHandoffSlot(null, "", null);
  currentChatConversation = null;
  returnTo = role;
  renderedMessageIds.clear();
  hasLoadedInitialConversation = false;
  chatScrollPinnedToBottom = true;

  // Dismiss any open source modals and open chatModal immediately in loading state
  if (role === "customer") {
    closeModal("customerRequestsModal");
    closeModal("customerRequestDetailsModal");
    closeModal("requestModal");
  } else if (role === "worker") {
    closeModal("authModal");
  }

  const messageList = document.getElementById("chatMessages");
  if (messageList) {
    const loadingState = document.createElement("div");
    loadingState.className = "chat-loading-state";
    loadingState.setAttribute("role", "status");
    loadingState.setAttribute("aria-live", "polite");
    const spinner = document.createElement("span");
    spinner.className = "btn-spinner";
    spinner.setAttribute("aria-hidden", "true");
    const loadingText = document.createElement("span");
    setTextContent(loadingText, "Connecting to secure conversation...");
    loadingState.append(spinner, loadingText);
    messageList.replaceChildren(loadingState);
  }

  const form = document.getElementById("chatForm");
  if (form) form.reset();
  updateMessageCounter();
  const input = document.getElementById("chatMessageInput");
  const sendBtn = document.querySelector("#chatForm button[type='submit']");
  if (input) {
    input.disabled = true;
    input.placeholder = "Connecting to conversation...";
  }
  if (sendBtn) sendBtn.disabled = true;
  setChatFeedback("Connecting to conversation...");

  openModal("chatModal");

  // Fetch request with timeout protection
  let request = null;
  try {
    const fetchPromise = getFirestoreRequestById(requestId);
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error("Request fetch timeout")), 8000)
    );
    request = await Promise.race([fetchPromise, timeoutPromise]);
  } catch (err) {
    console.warn(`[JKFixHub Chat] Error fetching request #${requestId}:`, err?.message || err);
  }

  if (currentToken !== activeChatOpToken) return false;

  if (!request) {
    recordSecurityEvent("CHAT_ACCESS_DENIED", role);
    setChatFeedback("Could not load request details. Check your connection.", "error");
    if (messageList) {
      messageList.replaceChildren(
        buildChatErrorState("Unable to Load Conversation", "Request details could not be found or connection timed out.", requestId, "⚠️")
      );
    }
    return false;
  }

  if (request.status === "Pending") {
    recordSecurityEvent("CHAT_ACCESS_DENIED", role);
    setChatFeedback("Chat is locked while request is Pending review.", "error");
    if (messageList) {
      messageList.replaceChildren(
        buildChatErrorState("Request Pending Review", "Chat will unlock as soon as the service request is accepted.", null, "⏳")
      );
    }
    return false;
  }

  if (request.status === "Rejected") {
    recordSecurityEvent("CHAT_ACCESS_DENIED", role);
    setChatFeedback("Chat is unavailable because this request was declined.", "error");
    if (messageList) {
      messageList.replaceChildren(
        buildChatErrorState("Request Declined", "Chat is unavailable because this service request was declined.", null, "✕")
      );
    }
    return false;
  }

  const isClosedRequest = request.status === "Completed" || request.status === "Cancelled";
  if (!isClosedRequest && !isActiveJobStatus(request.status)) {
    recordSecurityEvent("CHAT_ACCESS_DENIED", role);
    setChatFeedback(`Chat is locked (request is ${request.status}). Available only when Accepted.`, "error");
    if (messageList) {
      messageList.replaceChildren(
        buildChatErrorState("Chat Locked", "Messaging is only available when the request is Accepted.", null, "🔒")
      );
    }
    return false;
  }

  // Robust participant verification
  const customerId = request.customerId || request.customerUid;
  const workerUid = request.workerUid || request.workerId;
  const isParticipant =
    currentUid === customerId ||
    currentUid === workerUid ||
    (currentUser.workerId && String(currentUser.workerId) === String(request.workerId)) ||
    (currentUser.firebaseUid && (currentUser.firebaseUid === customerId || currentUser.firebaseUid === workerUid));

  if (!isParticipant) {
    recordSecurityEvent("CHAT_ACCESS_DENIED", role);
    setChatFeedback("Unauthorized: You are not a participant in this request.", "error");
    if (messageList) {
      messageList.replaceChildren(
        buildChatErrorState("Access Restricted", "You are not an authorized participant in this request.", null, "🔒")
      );
    }
    return false;
  }

  // Get or create conversation with timeout protection
  let convResult = null;
  try {
    const convPromise = getOrCreateFirestoreConversation(request, currentUid);
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error("Conversation setup timeout")), 8000)
    );
    convResult = await Promise.race([convPromise, timeoutPromise]);
  } catch (err) {
    console.warn(`[JKFixHub Chat] Error setting up conversation for #${requestId}:`, err?.message || err);
  }

  if (currentToken !== activeChatOpToken) return false;

  if (!convResult?.success || !convResult.conversation) {
    setChatFeedback(convResult?.error || "Could not open chat session.", "error");
    if (messageList) {
      messageList.replaceChildren(
        buildChatErrorState("Connection Error", convResult?.error || "Could not establish private chat session. Please try again.", requestId, "⚠️")
      );
    }
    return false;
  }

  currentChatConversation = convResult.conversation;

  // Populate header
  const isCust = role === "customer";
  const headerName = isCust
    ? (currentChatConversation.workerName || "Worker")
    : (currentChatConversation.customerName || "Customer");
  const otherRole = isCust ? "worker" : "customer";

  const participantNameEl = document.getElementById("chatParticipantName");
  setTextContent(participantNameEl, headerName);
  if (participantNameEl && participantNameEl.parentNode) {
    let chatBadgeSlot = document.getElementById("chatParticipantVerifiedBadge");
    if (!chatBadgeSlot) {
      chatBadgeSlot = document.createElement("span");
      chatBadgeSlot.id = "chatParticipantVerifiedBadge";
      chatBadgeSlot.className = "jk-badge-slot";
      participantNameEl.insertAdjacentElement("afterend", chatBadgeSlot);
    }
    chatBadgeSlot.replaceChildren();
    const otherUid = isCust ? workerUid : customerId;
    if (otherUid) {
      mountPublicBadgeIfVerified(chatBadgeSlot, otherUid, otherRole, { compact: true, forceRefresh: true }).catch(() => {});
    }
  }
  setTextContent(document.getElementById("chatParticipantInitials"), getInitials(headerName));

  const avatarEl = document.getElementById("chatParticipantAvatar");
  if (avatarEl) {
    avatarEl.classList.remove("chat-avatar-worker", "chat-avatar-customer");
    avatarEl.classList.add(otherRole === "worker" ? "chat-avatar-worker" : "chat-avatar-customer");
  }

  setTextContent(document.getElementById("chatService"), currentChatConversation.service || "");
  setTextContent(document.getElementById("chatDistrict"), currentChatConversation.district || "");
  const isClosed = isClosedRequest || currentChatConversation.status === "archived";
  setTextContent(
    document.getElementById("chatRequestStatus"),
    isClosed ? `Request ${request.status} • Closed` : `Request ${request.status || "Accepted"}`
  );

  currentChatRequest = request;
  renderChatContactHandoffSlot(request, role, currentUser);

  if (!isClosed) {
    // V36 compact quote status strip (zero layout squeeze)
    getFirestoreEstimatesForRequest(requestId, { limitCount: 5 }).then((estList) => {
      if (currentToken !== activeChatOpToken) return;
      const chatModBanner = document.getElementById("chatContactHandoffSlot");
      if (!chatModBanner) return;
      const existingStrip = document.getElementById("chatEstimateStatusStrip");
      if (existingStrip) existingStrip.remove();
      const summary = computeEstimateSummary(estList);
      if (!summary.latest) return;
      const strip = document.createElement("div");
      strip.id = "chatEstimateStatusStrip";
      strip.className = "sp-estimate-note";
      setTextContent(strip, `${getEstimateStatusLabel(summary.latest)}: ${formatInr(summary.latest.totalInr)} (Estimate only — not final bill)`);
      chatModBanner.hidden = false;
      chatModBanner.appendChild(strip);
    }).catch(() => {});

    subscribeToFirestoreRequest(requestId, (updatedRequest) => {
      if (currentToken !== activeChatOpToken || !updatedRequest) return;
      currentChatRequest = updatedRequest;
      renderChatContactHandoffSlot(updatedRequest, role, currentUser);
    }).then((unsub) => {
      if (currentToken !== activeChatOpToken || !document.getElementById("chatModal")?.classList.contains("open")) {
        if (typeof unsub === "function") unsub();
        return;
      }
      chatRequestUnsubscribe = unsub;
    }).catch(() => {});

    subscribeToFirestoreChatDoc(currentChatConversation.id, (updatedConv) => {
      if (currentToken !== activeChatOpToken || !updatedConv) return;
      currentChatConversation = { ...currentChatConversation, ...updatedConv };
      applyChatFreezeState(currentChatConversation, isClosed);
    }).then((unsub) => {
      if (currentToken !== activeChatOpToken || !document.getElementById("chatModal")?.classList.contains("open")) {
        if (typeof unsub === "function") unsub();
        return;
      }
      chatDocUnsubscribe = unsub;
    }).catch(() => {});
  }

  // Configure composer
  const quickResponses = document.getElementById("chatQuickResponses");
  if (isClosed) {
    if (input) {
      input.disabled = true;
      input.placeholder = `Conversation closed (request is ${request.status.toLowerCase()}).`;
    }
    if (sendBtn) sendBtn.disabled = true;
    if (quickResponses) quickResponses.replaceChildren();
    setChatFeedback(`Conversation archived. New messages are disabled because this request is ${request.status}.`);
  } else if (currentChatConversation?.isFrozen === true) {
    applyChatFreezeState(currentChatConversation, false);
  } else {
    if (input) {
      input.disabled = false;
      input.placeholder = "Write a message...";
      input.focus();
    }
    if (sendBtn) sendBtn.disabled = false;
    renderQuickMessages(role);
    setChatFeedback("Direct communication channel is open.");
  }

  // Set fallback message loading timeout (8s) so spinner never hangs indefinitely
  chatLoadingTimer = setTimeout(() => {
    if (currentToken === activeChatOpToken && !hasLoadedInitialConversation) {
      const list = document.getElementById("chatMessages");
      if (list && list.querySelector(".chat-loading-state")) {
        list.replaceChildren(
          buildChatErrorState("Loading Taking Longer Than Usual", "Could not load recent messages. Please check your connection.", requestId, "⚠️")
        );
        setChatFeedback("Connection issue: taking longer than usual.", "error");
      }
    }
  }, 8000);

  // Subscribe to real-time messages
  chatMessagesUnsubscribe = await subscribeToFirestoreChatMessages(
    currentChatConversation.id,
    (messages) => {
      if (currentToken !== activeChatOpToken) return;
      clearChatLoadingTimer();
      renderMessages(messages);
    },
    (err) => {
      if (currentToken !== activeChatOpToken) return;
      clearChatLoadingTimer();
      console.warn("[JKFixHub Chat] Message subscription notice:", err);
      setChatFeedback("Connection issue: could not load recent messages.", "error");
      const list = document.getElementById("chatMessages");
      if (list && (!list.children.length || list.querySelector(".chat-loading-state"))) {
        list.replaceChildren(
          buildChatErrorState("Unable to Load Messages", "Check your network connection and try again.", requestId, "⚠️")
        );
      }
    }
  );

  return true;
}

let isSending = false;

async function sendChatMessage(rawText) {
  if (isSending) return;
  if (!currentChatConversation) {
    recordSecurityEvent("CHAT_ACCESS_DENIED", getUserRole());
    setChatFeedback("Chat is not available yet.", "error");
    closeChat(false);
    return;
  }

  if (currentChatConversation.status === "archived") {
    recordSecurityEvent("CHAT_ACCESS_DENIED", getUserRole());
    setChatFeedback("This conversation is archived. Messaging is disabled.", "error");
    return;
  }

  const cleanText = (rawText || "").trim();
  if (!validateText(cleanText, { minLength: 1, maxLength: MAX_MESSAGE_LENGTH, allowNewlines: true })) {
    recordSecurityEvent("CHAT_MESSAGE_REJECTED", getUserRole());
    setChatFeedback(cleanText ? "Messages must be 1,000 characters or fewer." : "Write a message before sending.", "error");
    document.getElementById("chatMessageInput")?.focus();
    return;
  }

  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    setChatFeedback("Network connection error. You are offline.", "error");
    return;
  }

  isSending = true;
  setChatFeedback("Sending message...", "sending");
  const sendBtn = document.querySelector("#chatForm button[type='submit']");
  const restoreBtn = setButtonLoading(sendBtn, "Sending...");

  const currentUser = getCurrentUser();
  const currentUid = currentUser?.firebaseUid || currentUser?.id;
  const senderRole = getUserRole();

  triggerPortalSendEffect(senderRole);

  const input = document.getElementById("chatMessageInput");
  if (input) {
    input.value = "";
    input.style.height = "";
  }
  updateMessageCounter();

  try {
    const result = await sendFirestoreChatMessage({
      chatId: currentChatConversation.id,
      text: cleanText,
      senderUid: currentUid,
      senderName: currentUser?.name || (senderRole === "worker" ? "Worker" : "Customer"),
      senderRole
    });

    if (!result?.success) {
      setChatFeedback(result?.error || getChatError(), "error");
      if (input) {
        input.value = cleanText;
        input.style.height = "";
      }
      updateMessageCounter();
    } else {
      setChatFeedback("Message sent", "sent");
      feedbackTimer = setTimeout(() => {
        setChatFeedback("");
      }, 2500);
      const messageList = document.getElementById("chatMessages");
      if (messageList) {
        requestAnimationFrame(() => {
          messageList.scrollTop = messageList.scrollHeight;
        });
      }
    }
  } catch (err) {
    setChatFeedback("Failed to send message. Please try again.", "error");
    if (input) {
      input.value = cleanText;
      input.style.height = "";
    }
    updateMessageCounter();
  } finally {
    isSending = false;
    restoreBtn();
    if (input) input.focus();
  }
}

function sendMessage(event) {
  event.preventDefault();
  const input = document.getElementById("chatMessageInput");
  const message = input ? input.value : "";
  sendChatMessage(message);
}

function handleChatActions(event) {
  const target = event.target;
  if (!(target instanceof Element)) return;

  const quoteBtn = target.closest(".chat-reply-quote");
  if (quoteBtn && quoteBtn.dataset.targetId) {
    highlightReferencedMessage(quoteBtn.dataset.targetId);
    return;
  }

  const quickButton = target.closest(".chat-quick-btn");
  if (quickButton && quickButton.dataset.quickText) {
    const input = document.getElementById("chatMessageInput");
    if (input) {
      input.value = quickButton.dataset.quickText;
      updateMessageCounter();
      input.style.height = "auto";
      const newHeight = Math.min(input.scrollHeight, 120);
      input.style.height = `${Math.max(newHeight, 42)}px`;
      input.focus();
    }
    return;
  }

  const retryBtn = target.closest("[data-retry-chat]");
  if (retryBtn) {
    const retryId = retryBtn.dataset.retryChat;
    if (retryId) {
      openChatForRequest(retryId);
    }
    return;
  }

  const composerSwitch = target.closest("#chatWorkerContactSwitch");
  if (composerSwitch && !composerSwitch.hidden && !composerSwitch.disabled) {
    const currentUser = getCurrentUser();
    const role = getUserRole();
    const requestId = currentChatRequest?.id;
    const actorUid = currentUser?.firebaseUid || currentUser?.uid || currentUser?.id;
    if (!requestId || !actorUid || !isActiveJobStatus(currentChatRequest?.status) || !isAssignedWorkerForRequest(currentChatRequest, currentUser, role)) {
      return;
    }

    const currentlyShared = currentChatRequest?.workerContactShared === true && Boolean(normalizeIndianPhone(currentChatRequest?.workerSharedPhone));
    const nextShared = !currentlyShared;
    composerSwitch.disabled = true;
    composerSwitch.setAttribute("aria-busy", "true");

    updateFirestoreWorkerContactShare(requestId, actorUid, nextShared, currentUser?.phone || null)
      .then((res) => {
        if (res.success) {
          if (currentChatRequest && currentChatRequest.id === requestId) {
            currentChatRequest = {
              ...currentChatRequest,
              workerContactShared: res.shared,
              workerSharedPhone: res.shared ? res.phone : null
            };
            renderChatContactHandoffSlot(currentChatRequest, role, currentUser);
          }
          const msg = res.shared
            ? "WhatsApp & Call contact shared for this job."
            : "WhatsApp & Call contact hidden. In-app chat remains active.";
          setChatFeedback(msg);
          if (notifyChatToast) notifyChatToast(msg);
        } else {
          const errMsg = res.error || "Could not update direct contact sharing.";
          setChatFeedback(errMsg, "error");
          if (notifyChatToast) notifyChatToast(errMsg);
        }
      })
      .catch(() => {
        const errMsg = "Could not update direct contact sharing.";
        setChatFeedback(errMsg, "error");
        if (notifyChatToast) notifyChatToast(errMsg);
      })
      .finally(() => {
        composerSwitch.disabled = false;
        composerSwitch.removeAttribute("aria-busy");
      });
    return;
  }

  const collapseContactBtn = target.closest(".contact-handoff-collapse-btn");
  if (collapseContactBtn) {
    const panel = collapseContactBtn.closest(".contact-handoff-panel");
    const linksRow = panel?.querySelector(".contact-handoff-links");
    if (panel && linksRow) {
      const msgList = document.getElementById("chatMessages");
      const shouldScroll =
        chatScrollPinnedToBottom ||
        !msgList ||
        (msgList.scrollHeight - msgList.scrollTop - msgList.clientHeight <= 96);
      const nextCollapsed = !linksRow.hidden;
      linksRow.hidden = nextCollapsed;
      panel.classList.toggle("is-collapsed", nextCollapsed);
      collapseContactBtn.setAttribute("aria-expanded", String(!nextCollapsed));
      setTextContent(collapseContactBtn, nextCollapsed ? "Show" : "Hide");
      if (shouldScroll) {
        scrollChatMessagesToBottom({ force: true });
      }
    }
    return;
  }

  const customerChatButton = target.closest("[data-open-customer-chat]");
  if (customerChatButton) {
    openChatForRequest(customerChatButton.dataset.openCustomerChat);
    return;
  }

  const workerChatButton = target.closest("[data-open-worker-chat]");
  if (workerChatButton) {
    openChatForRequest(workerChatButton.dataset.openWorkerChat);
    return;
  }

  if (target.closest("#chatBackButton")) {
    closeChat();
    return;
  }

  if (target.closest("#chatReportUser")) {
    return;
  }

  if (target.closest("#chatBlockUser")) {
    const feedback = document.getElementById("chatFeedback");
    if (feedback) {
      setTextContent(feedback, "User blocking is not active in this release. Please use Report User for immediate admin review.");
    }
    return;
  }

  if (target === document.getElementById("chatModal") ||
      target.closest('[data-close="chatModal"]')) {
    closeChat();
  }
}

export function initializeChat({ showToast } = {}) {
  if (typeof showToast === "function") {
    notifyChatToast = showToast;
  }
  if (initialized) return;
  initialized = true;

  const form = document.getElementById("chatForm");
  const input = document.getElementById("chatMessageInput");
  if (!form || !input) return;

  document.addEventListener("click", handleChatActions);
  form.addEventListener("submit", sendMessage);
  input.addEventListener("input", () => {
    updateMessageCounter();
    input.style.height = "auto";
    const newHeight = Math.min(input.scrollHeight, 120);
    input.style.height = `${Math.max(newHeight, 42)}px`;
  });

  const chatModalEl = document.getElementById("chatModal");
  if (chatModalEl) {
    chatModalEl.addEventListener("modal:close", () => {
      closeChat(false);
    });
  }

  // Support Enter to send and Shift+Enter for newline
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      if (event.shiftKey || event.ctrlKey || event.altKey || event.isComposing) {
        return;
      }
      event.preventDefault();
      if (typeof form.requestSubmit === "function") {
        form.requestSubmit();
      } else {
        sendMessage(event);
      }
    }
  });

  // Track scroll pinning and keep bottom visible across contact bar / keyboard resizes
  const messageListEl = document.getElementById("chatMessages");
  if (messageListEl) {
    lastObservedChatListHeight = messageListEl.clientHeight;
    messageListEl.addEventListener("scroll", () => {
      chatScrollPinnedToBottom =
        messageListEl.scrollHeight - messageListEl.scrollTop - messageListEl.clientHeight <= 56;
    });
    if (typeof ResizeObserver === "function") {
      const chatResizeObserver = new ResizeObserver(() => {
        const nextHeight = messageListEl.clientHeight;
        if (nextHeight > 0 && nextHeight !== lastObservedChatListHeight) {
          lastObservedChatListHeight = nextHeight;
          scrollChatMessagesToBottom();
        }
      });
      chatResizeObserver.observe(messageListEl);
    }
  }

  // Ensure message log is visible when virtual keyboard opens
  input.addEventListener("focus", () => {
    setTimeout(() => {
      scrollChatMessagesToBottom({ force: true });
    }, 200);
  });

  document.addEventListener("keydown", (event) => {
    const dialog = document.getElementById("chatModal");
    if (event.key === "Escape" && dialog?.classList.contains("open")) {
      event.preventDefault();
      event.stopImmediatePropagation();
      const otherOpenModal = [...document.querySelectorAll(".modal-backdrop.open")]
        .find((modal) => modal.id !== "chatModal");
      if (otherOpenModal) {
        closeModal(otherOpenModal.id);
        return;
      }
      closeChat();
    }
  }, true);

  document.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      const quoteBtn = event.target?.closest?.(".chat-reply-quote");
      if (quoteBtn && quoteBtn.dataset.targetId) {
        event.preventDefault();
        highlightReferencedMessage(quoteBtn.dataset.targetId);
      }
    }
  });
}
