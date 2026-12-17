import { workers } from "./worker-data.js";
import { normalizeStartingRateFields } from "./worker-share.js";
import {
  hasCapability,
  recordSecurityEvent,
  validateDescription,
  validateEmail,
  validateHttpsUrl,
  validateLocation,
  validatePersonName,
  validatePhone,
  validateService,
  validateText,
  validateReview,
  validateReport,
  sanitizeReviewTags,
  REVIEW_EDIT_WINDOW_MS
} from "./security.js";
import {
  checkAndTrackAction,
  getRecordedAbuseSignals,
  resetAbuseSignals
} from "./abuse.js";
import {
  isCustomerOfficiallyVerified,
  isWorkerOfficiallyVerified
} from "./membership-schema.js";

export const AUTH_STATUS = Object.freeze({
  LOADING: "AUTH_LOADING",
  AUTHENTICATED: "AUTHENTICATED",
  SIGNED_OUT: "SIGNED_OUT",
  ERROR: "AUTH_ERROR"
});

// ==========================================
// #APPLICATION_STATE
// ==========================================
const state = {
  selectedWorkerId: null,
  currentRequest: null,
  currentUser: null,
  authStatus: AUTH_STATUS.SIGNED_OUT,
  authError: null,
  userProfiles: {},
  workerDemoProfiles: {},
  discoveredWorkers: null,
  customerRequests: [],
  conversations: [],
  messages: [],
  activeConversationId: null,
  messageAttempts: {},
  reviews: [],
  reports: [],
  workerAccountStatuses: {},
  auditLogs: []
};

let initialized = false;
let customerRequestSequence = 0;

export function getAuthStatus() {
  return state.authStatus;
}

export function setAuthStatus(status, error = null) {
  if (!Object.values(AUTH_STATUS).includes(status)) {
    throw new RangeError("Invalid auth status.");
  }
  state.authStatus = status;
  state.authError = error ? String(error) : null;
}

export function getAuthError() {
  return state.authError;
}

export function saveApplicationProfile(uid, profile) {
  if (typeof uid !== "string" || !uid) {
    throw new TypeError("A valid uid is required.");
  }
  state.userProfiles[uid] = { ...profile, updatedAt: new Date().toISOString() };
}

export function getApplicationProfile(uid) {
  return state.userProfiles[uid] ? { ...state.userProfiles[uid] } : null;
}

const customerRequestStatuses = Object.freeze([
  "Pending",
  "Accepted",
  "Rejected",
  "Completed",
  "Cancelled"
]);
const customerRequestInputFields = Object.freeze([
  "customerId",
  "workerId",
  "workerName",
  "service",
  "district",
  "customerName",
  "description",
  "location",
  "preferredTime",
  "submittedAt",
  "status"
]);
const customerIdPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/;
const customerRequestIdPattern = /^[A-Za-z0-9_-]{8,128}$/;
const reviewIdPattern = /^[A-Za-z0-9_-]{8,128}$/;
const reportIdPattern = /^rep-[a-z0-9-]{8,80}$/;
const markupPattern = /<\s*\/?\s*[a-z!][^>]*>/i;
const allowedReportTargetTypes = Object.freeze(["worker", "customer", "review", "message"]);
const allowedReportReasons = Object.freeze([
  "spam",
  "harassment",
  "scam",
  "inappropriate",
  "fake",
  "abusive",
  "unprofessional_conduct",
  "fraud",
  "inappropriate_content",
  "safety_hazard",
  "other"
]);

function requireCustomerId() {
  const user = state.currentUser;
  if (!user || user.role !== "customer" || !hasCapability(user.role, "viewOwnRequests")) {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", user?.role || null);
    throw new Error("Customer request access requires a customer demo account.");
  }
  if (!customerIdPattern.test(user.id)) {
    recordSecurityEvent("INVALID_REQUEST", user.role);
    throw new TypeError("The customer identity is invalid.");
  }
  return user.id;
}

function copyCustomerRequest(request) {
  return { ...request };
}

function copyConversation(conversation) {
  return { ...conversation };
}

function copyMessage(message) {
  return { ...message };
}

function copyReview(review) {
  return { ...review };
}

function copyReport(report) {
  return { ...report };
}

function isValidStoredCustomerRequest(request) {
  return isValidCustomerRequestId(request.id) &&
    typeof request.customerId === "string" &&
    customerIdPattern.test(request.customerId) &&
    ((typeof request.workerId === "string" && request.workerId.trim().length > 0) || Number.isSafeInteger(request.workerId)) &&
    (getWorkerById(request.workerId) !== null || (typeof request.workerUid === "string" && request.workerUid.length > 0)) &&
    validatePersonName(request.workerName) &&
    validatePersonName(request.customerName) &&
    validateText(request.service, { minLength: 1, maxLength: 80 }) &&
    validateText(request.district, { minLength: 2, maxLength: 80 }) &&
    validateDescription(request.description) &&
    !markupPattern.test(request.description) &&
    validateLocation(request.customerLocation) &&
    !markupPattern.test(request.customerLocation) &&
    customerRequestStatuses.includes(request.status) &&
    (request.demoAccepted === undefined || typeof request.demoAccepted === "boolean") &&
    (request.status !== "Accepted" || request.demoAccepted !== false) &&
    typeof request.createdAt === "string" &&
    !Number.isNaN(Date.parse(request.createdAt));
}

function isValidCustomerRequestId(id) {
  return typeof id === "string" && customerRequestIdPattern.test(id);
}

function createCustomerRequestId() {
  let id;
  do {
    customerRequestSequence += 1;
    id = `req-${Date.now().toString(36)}-${customerRequestSequence.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  } while (state.customerRequests.some((request) => request.id === id));
  return id;
}

function copyWorker(worker) {
  return worker ? { ...worker } : null;
}

export function initializeStore() {
  if (initialized) return;
  initialized = true;
  clearRequestState();
}

export function setDiscoveredWorkers(workerList) {
  if (!Array.isArray(workerList)) {
    state.discoveredWorkers = null;
    return;
  }
  state.discoveredWorkers = workerList.map((worker) => ({ ...worker }));
}

export function upsertDiscoveredWorker(worker) {
  if (!worker || typeof worker !== "object") return;
  const targetId = String(worker.id || worker.uid || "");
  if (!targetId) return;
  const copy = { ...worker };
  if (!Array.isArray(state.discoveredWorkers)) {
    state.discoveredWorkers = [copy];
    return;
  }
  const idx = state.discoveredWorkers.findIndex((item) => String(item.id) === targetId || String(item.uid) === targetId);
  if (idx >= 0) {
    state.discoveredWorkers[idx] = copy;
  } else {
    state.discoveredWorkers.push(copy);
  }
}

export function clearDiscoveredWorkers() {
  state.discoveredWorkers = null;
}

export function getDiscoveredWorkers() {
  return Array.isArray(state.discoveredWorkers) ? state.discoveredWorkers.map((w) => ({ ...w })) : [];
}

export function getWorkers() {
  if (Array.isArray(state.discoveredWorkers)) {
    return state.discoveredWorkers.map((worker) => ({ ...worker }));
  }
  return [];
}

export function getState() {
  return {
    selectedWorkerId: state.selectedWorkerId,
    currentRequest: state.currentRequest ? { ...state.currentRequest } : null,
    currentUser: state.currentUser ? { ...state.currentUser } : null
  };
}

export function getCurrentUser() {
  return state.currentUser ? { ...state.currentUser } : null;
}

export function setCurrentUser(user) {
  if (user === null) {
    clearCurrentUser();
    return;
  }
  if (!user || typeof user !== "object") {
    throw new TypeError("A current user must be an object or null.");
  }
  if (user.role !== "customer" && user.role !== "worker" && user.role !== "admin") {
    throw new RangeError("The current user role must be customer, worker, or admin.");
  }
  if (typeof user.id !== "string" || !user.id || typeof user.name !== "string" || !user.name) {
    throw new TypeError("A current user must have a non-empty ID and name.");
  }
  if (user.role === "admin") {
    const isRealAdmin = (user.authProvider === "firebase" || Boolean(user.firebaseUid)) && customerIdPattern.test(user.id);
    if (!isRealAdmin) {
      recordSecurityEvent("UNAUTHORIZED_ADMIN_ACTION", "tampered");
      throw new TypeError("Invalid admin credentials.");
    }
    if (!validatePersonName(user.name)) {
      recordSecurityEvent("INVALID_REQUEST", user.role);
      throw new TypeError("The current user ID or name is invalid.");
    }
  } else {
    if (!customerIdPattern.test(user.id) || !validatePersonName(user.name)) {
      recordSecurityEvent("INVALID_REQUEST", user.role);
      throw new TypeError("The current user ID or name is invalid.");
    }
  }
  if (user.role === "worker" && user.workerId !== null && user.workerId !== undefined) {
    if (!Number.isSafeInteger(user.workerId) && typeof user.workerId !== "string") {
      throw new TypeError("A worker account must reference a valid worker ID.");
    }
  }
  if (user.email !== null && user.email !== undefined && !validateEmail(user.email)) {
    throw new TypeError("The current user email is invalid.");
  }
  if (user.phone !== null && user.phone !== undefined && !validatePhone(user.phone)) {
    throw new TypeError("The current user phone is invalid.");
  }
  if (user.photo !== null && user.photo !== undefined && !validateHttpsUrl(user.photo)) {
    throw new TypeError("The current user photo URL must use HTTPS.");
  }
  if (
    user.district !== null &&
    user.district !== undefined &&
    !validateText(user.district, { minLength: 1, maxLength: 80 })
  ) {
    throw new TypeError("The current user district is invalid.");
  }
  if (
    user.createdAt !== null &&
    user.createdAt !== undefined &&
    (typeof user.createdAt !== "string" || Number.isNaN(Date.parse(user.createdAt)))
  ) {
    throw new TypeError("The current user creation date is invalid.");
  }

  state.currentUser = {
    id: user.id,
    firebaseUid: typeof user.firebaseUid === "string" ? user.firebaseUid : (user.authProvider === "firebase" ? user.id : null),
    role: user.role,
    name: user.name,
    email: typeof user.email === "string" ? user.email : null,
    emailVerified: Boolean(user.emailVerified),
    phone: typeof user.phone === "string" ? user.phone : null,
    photo: typeof user.photo === "string" ? user.photo : null,
    district: typeof user.district === "string" ? user.district : null,
    createdAt: typeof user.createdAt === "string" ? user.createdAt : null,
    isVerified: Boolean(
      user.role === "customer"
        ? isCustomerOfficiallyVerified(user)
        : user.role === "worker"
          ? isWorkerOfficiallyVerified(user)
          : user.isVerified
    ),
    customerVerification: user.customerVerification && typeof user.customerVerification === "object"
      ? { ...user.customerVerification }
      : null,
    workerVerification: user.workerVerification && typeof user.workerVerification === "object"
      ? { ...user.workerVerification }
      : null,
    status: typeof user.status === "string" && user.status.trim() ? user.status.trim() : (user.role === "worker" ? "pending" : "active"),
    suspensionReason: typeof user.suspensionReason === "string" && user.suspensionReason.trim() ? user.suspensionReason.trim() : null,
    authProvider: user.authProvider === "firebase" ? "firebase" : "demo",
    ...(user.role === "worker"
      ? {
          workerId: user.workerId !== undefined ? user.workerId : user.id,
          service: typeof user.service === "string" ? user.service : null,
          experience: typeof user.experience === "string" ? user.experience : null,
          availability: typeof user.availability === "string" ? user.availability : "Available",
          ...normalizeStartingRateFields(user)
        }
      : {})
  };
  state.authStatus = AUTH_STATUS.AUTHENTICATED;
  state.authError = null;
}

export function clearCurrentUser() {
  state.currentUser = null;
  state.activeConversationId = null;
  state.customerRequests = [];
  state.currentRequest = null;
  state.reviews = [];
  state.reports = [];
  state.workerAccountStatuses = {};
  state.auditLogs = [];
  state.authStatus = AUTH_STATUS.SIGNED_OUT;
  state.authError = null;
  resetAbuseSignals();
}

export function isAuthenticated() {
  return state.currentUser !== null;
}

export function getUserRole() {
  return state.currentUser?.role || null;
}

export function isCustomer() {
  return getUserRole() === "customer";
}

export function isWorker() {
  return getUserRole() === "worker";
}

export function isAdmin() {
  return getUserRole() === "admin";
}

export function canAccessAdmin() {
  const user = state.currentUser;
  if (!user || typeof user !== "object") {
    recordSecurityEvent("ADMIN_ACCESS_DENIED", null);
    return false;
  }
  if (user.role !== "admin") {
    recordSecurityEvent("ADMIN_ACCESS_DENIED", user.role);
    return false;
  }
  const isRealAdmin = (user.authProvider === "firebase" || Boolean(user.firebaseUid)) && customerIdPattern.test(user.id);
  if (!isRealAdmin) {
    recordSecurityEvent("ADMIN_ACCESS_DENIED", "tampered");
    recordSecurityEvent("UNAUTHORIZED_ADMIN_ACTION", user.role);
    return false;
  }
  if (!hasCapability("admin", "accessAdmin")) {
    recordSecurityEvent("ADMIN_ACCESS_DENIED", user.role);
    return false;
  }
  return true;
}

export function canManageWorkers() {
  return canAccessAdmin() && hasCapability("admin", "manageWorkers");
}

export function canManageReports() {
  return canAccessAdmin() && hasCapability("admin", "manageReports");
}

export function canManageReviews() {
  return canAccessAdmin() && hasCapability("admin", "manageReviews");
}

export function canViewSecurityEvents() {
  return canAccessAdmin() && hasCapability("admin", "viewSecurityEvents");
}

export function canViewAuditLog() {
  return canAccessAdmin() && hasCapability("admin", "viewAuditLog");
}

export function loginAsAdminForDemo() {
  throw new Error("Legacy storefront admin preview is disabled. Sign in via admin.html.");
}

export function logoutAdminForDemo() {
  if (state.currentUser?.role === "admin") {
    recordAuditEvent("ADMIN_LOGOUT", "session", state.currentUser.id, "success");
    recordSecurityEvent("ADMIN_LOGOUT", "admin");
  }
  clearCurrentUser();
}

export function getWorkerById(id) {
  if (id === null || id === undefined) return null;
  const strId = String(id);

  if (Array.isArray(state.discoveredWorkers)) {
    const found = state.discoveredWorkers.find((item) => String(item.id) === strId || String(item.uid) === strId);
    return found ? { ...found } : null;
  }

  const normalizedId = typeof id === "number"
    ? id
    : typeof id === "string" && /^\d+$/.test(id)
      ? Number(id)
      : Number.NaN;
  if (!Number.isSafeInteger(normalizedId)) return null;
  const worker = workers.find((item) => item.id === normalizedId);
  if (!worker) return null;
  return { ...copyWorker(worker), ...state.workerDemoProfiles[normalizedId], isDemo: true };
}

export function setWorkerDemoProfile(id, profile) {
  const worker = getWorkerById(id);
  if (!worker) {
    throw new RangeError(`No worker exists with ID ${id}.`);
  }
  if (!profile || typeof profile !== "object" || Array.isArray(profile)) {
    throw new TypeError("A demo worker profile update must be an object.");
  }

  const allowedFields = ["name", "service", "district", "experience", "availability"];
  if (Object.keys(profile).some((key) => !allowedFields.includes(key))) {
    throw new TypeError("The demo worker profile contains a protected or unsupported field.");
  }

  if ("name" in profile && !validatePersonName(profile.name)) {
    throw new TypeError("The demo worker name is invalid.");
  }
  if ("service" in profile && !validateService(profile.service)) {
    throw new RangeError("The demo worker service is not supported.");
  }
  if (
    "district" in profile &&
    !validateText(profile.district, { minLength: 2, maxLength: 80 })
  ) {
    throw new RangeError("The demo worker district is not supported.");
  }
  if (
    "experience" in profile &&
    (!validateText(profile.experience, { minLength: 1, maxLength: 40 }) ||
      !/^\d{1,2} years?$/.test(profile.experience.trim()))
  ) {
    throw new TypeError("The demo worker experience is invalid.");
  }
  if (
    "availability" in profile &&
    !["Available", "Busy", "Offline"].includes(profile.availability)
  ) {
    throw new RangeError("The demo worker availability is not supported.");
  }

  const updatedProfile = { ...state.workerDemoProfiles[worker.id] };
  if ("name" in profile) {
    updatedProfile.name = profile.name.trim();
    updatedProfile.initials = profile.name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
  }
  if ("service" in profile) updatedProfile.service = profile.service;
  if ("district" in profile) updatedProfile.district = profile.district.trim();
  if ("experience" in profile) updatedProfile.experience = profile.experience.trim();
  if ("availability" in profile) updatedProfile.availability = profile.availability;
  state.workerDemoProfiles[worker.id] = updatedProfile;

  if (Array.isArray(state.discoveredWorkers)) {
    const strId = String(id);
    const idx = state.discoveredWorkers.findIndex((item) => String(item.id) === strId || String(item.uid) === strId);
    if (idx !== -1) {
      state.discoveredWorkers[idx] = { ...state.discoveredWorkers[idx], ...updatedProfile };
    }
  }

  return getWorkerById(worker.id);
}

export function setSelectedWorker(id) {
  if (id === null) {
    state.selectedWorkerId = null;
    state.currentRequest = null;
    return;
  }

  const worker = getWorkerById(id);
  if (!worker) {
    throw new RangeError(`No worker exists with ID ${id}.`);
  }

  state.selectedWorkerId = worker.id;
  state.currentRequest = null;
}

export function getSelectedWorker() {
  return getWorkerById(state.selectedWorkerId);
}

export function setCurrentRequest(request) {
  if (request === null) {
    state.currentRequest = null;
    return;
  }

  if (!request || typeof request !== "object") {
    throw new TypeError("A service request must be an object or null.");
  }

  const worker = getWorkerById(request.workerId);
  if (!worker || request.workerId !== state.selectedWorkerId) {
    throw new Error("The request worker must match the selected worker.");
  }
  if (
    request.workerName !== worker.name ||
    request.service !== worker.service ||
    request.district !== worker.district ||
    !validatePersonName(request.customerName) ||
    !validateDescription(request.description) ||
    markupPattern.test(request.description) ||
    !validateLocation(request.location) ||
    markupPattern.test(request.location) ||
    !["As soon as possible", "Today", "Tomorrow", "Flexible"].includes(request.preferredTime) ||
    typeof request.submittedAt !== "string" ||
    Number.isNaN(Date.parse(request.submittedAt)) ||
    (request.customerId !== null &&
      (typeof request.customerId !== "string" ||
        !customerIdPattern.test(request.customerId) ||
        state.currentUser?.role !== "customer" ||
        request.customerId !== state.currentUser.id))
  ) {
    throw new TypeError("The service request data is invalid.");
  }

  state.currentRequest = {
    customerId: request.customerId,
    workerId: worker.id,
    workerName: worker.name,
    service: worker.service,
    district: worker.district,
    customerName: request.customerName.trim(),
    description: request.description.trim(),
    location: request.location.trim(),
    preferredTime: request.preferredTime,
    submittedAt: request.submittedAt
  };
}

export function getCurrentRequest() {
  return state.currentRequest ? { ...state.currentRequest } : null;
}

export function createCustomerRequest(request) {
  const customerId = requireCustomerId();
  const abuseCheck = checkAndTrackAction(customerId, "request");
  if (abuseCheck.restricted) {
    recordSecurityEvent("ABUSE_RESTRICTION_APPLIED", "customer");
    throw new Error(abuseCheck.reason);
  }
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    recordSecurityEvent("INVALID_REQUEST", "customer");
    throw new TypeError("A customer request must be an object.");
  }
  if (Object.keys(request).some((key) => !customerRequestInputFields.includes(key))) {
    recordSecurityEvent("VALIDATION_FAILURE", "customer");
    throw new TypeError("The customer request data is invalid.");
  }

  const worker = getWorkerById(request.workerId);
  const validRequest = worker &&
    request.customerId === customerId &&
    request.workerName === worker.name &&
    request.service === worker.service &&
    request.district === worker.district &&
    (!("status" in request) || request.status === "Pending") &&
    validatePersonName(request.customerName) &&
    validateDescription(request.description) &&
    !markupPattern.test(request.description) &&
    validateLocation(request.location) &&
    !markupPattern.test(request.location) &&
    ["As soon as possible", "Today", "Tomorrow", "Flexible"].includes(request.preferredTime) &&
    typeof request.submittedAt === "string" &&
    !Number.isNaN(Date.parse(request.submittedAt));

  if (!validRequest) {
    recordSecurityEvent("VALIDATION_FAILURE", "customer");
    throw new TypeError("The customer request data is invalid.");
  }

  const customerRequest = {
    id: createCustomerRequestId(),
    customerId,
    workerId: worker.id,
    workerName: worker.name,
    service: worker.service,
    district: worker.district,
    customerName: request.customerName.trim(),
    description: request.description.trim(),
    customerLocation: request.location.trim(),
    status: "Pending",
    createdAt: request.submittedAt,
    demoAccepted: false
  };
  state.customerRequests.push(customerRequest);
  return copyCustomerRequest(customerRequest);
}

export function getCustomerRequests() {
  const customerId = requireCustomerId();
  return state.customerRequests.reduce((ownedRequests, request) => {
    if (request.customerId !== customerId) return ownedRequests;
    if (!isValidStoredCustomerRequest(request)) {
      recordSecurityEvent("INVALID_REQUEST", "customer");
      return ownedRequests;
    }
    ownedRequests.push(copyCustomerRequest(request));
    return ownedRequests;
  }, []);
}

export function getCustomerRequestById(id) {
  const customerId = requireCustomerId();
  if (!isValidCustomerRequestId(id)) {
    recordSecurityEvent("INVALID_REQUEST", "customer");
    return null;
  }

  const request = state.customerRequests.find((item) => item.id === id);
  if (!request) {
    recordSecurityEvent("INVALID_REQUEST", "customer");
    return null;
  }
  if (request.customerId !== customerId) {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", "customer");
    return null;
  }
  if (!isValidStoredCustomerRequest(request)) {
    recordSecurityEvent("INVALID_REQUEST", "customer");
    return null;
  }
  return copyCustomerRequest(request);
}

export function cancelCustomerRequest(id) {
  const customerId = requireCustomerId();
  const abuseCheck = checkAndTrackAction(customerId, "cancel_request");
  if (abuseCheck.restricted) {
    recordSecurityEvent("ABUSE_RESTRICTION_APPLIED", "customer");
    return false;
  }
  if (!isValidCustomerRequestId(id)) {
    recordSecurityEvent("INVALID_REQUEST", "customer");
    return false;
  }

  const request = state.customerRequests.find((item) => item.id === id);
  if (!request) {
    recordSecurityEvent("INVALID_REQUEST", "customer");
    return false;
  }
  if (request.customerId !== customerId) {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", "customer");
    return false;
  }
  if (!customerRequestStatuses.includes(request.status) || request.status !== "Pending") {
    recordSecurityEvent("INVALID_REQUEST", "customer");
    return false;
  }

  request.status = "Cancelled";
  return true;
}

export function setStoredCustomerRequests(requests) {
  if (!Array.isArray(requests)) return;
  state.customerRequests = requests.map((r) => ({
    ...r,
    id: r.id || r.requestId,
    requestId: r.requestId || r.id,
    workerId: r.workerId || r.workerUid,
    workerUid: r.workerUid || r.workerId,
    description: r.description || r.problemDescription,
    problemDescription: r.problemDescription || r.description,
    customerLocation: r.customerLocation || r.location,
    location: r.location || r.customerLocation,
    demoAccepted: r.status === "Accepted" || Boolean(r.demoAccepted)
  }));
}

export function upsertStoredCustomerRequest(request) {
  if (!request) return;
  const normalized = {
    ...request,
    id: request.id || request.requestId,
    requestId: request.requestId || request.id,
    workerId: request.workerId || request.workerUid,
    workerUid: request.workerUid || request.workerId,
    description: request.description || request.problemDescription,
    problemDescription: request.problemDescription || request.description,
    customerLocation: request.customerLocation || request.location,
    location: request.location || request.customerLocation,
    demoAccepted: request.status === "Accepted" || Boolean(request.demoAccepted)
  };
  const idx = state.customerRequests.findIndex((r) => r.id === normalized.id);
  if (idx >= 0) {
    state.customerRequests[idx] = normalized;
  } else {
    state.customerRequests.push(normalized);
  }
}

export function getWorkerCustomerRequests() {
  const user = state.currentUser;
  if (!user || user.role !== "worker" || !hasCapability(user.role, "viewOwnRequests")) {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", user?.role || null);
    return [];
  }
  const workerUid = String(user.workerId || user.id);
  return state.customerRequests
    .filter((request) => {
      const matchWorker = String(request.workerId) === workerUid || String(request.workerUid) === workerUid;
      return matchWorker && isValidStoredCustomerRequest(request);
    })
    .map(copyCustomerRequest);
}

export function acceptCustomerRequestForDemo(id) {
  const user = state.currentUser;
  if (!user || user.role !== "worker" || !hasCapability(user.role, "acceptRequest")) {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", user?.role || null);
    return false;
  }
  if (!isValidCustomerRequestId(id)) {
    recordSecurityEvent("INVALID_REQUEST", user.role);
    return false;
  }
  const worker = getWorkerById(user.workerId);
  const request = state.customerRequests.find((item) => item.id === id);
  if (!worker || user.id !== `demo-worker-${worker.id}` ||
      !request || request.workerId !== worker.id ||
      !isValidStoredCustomerRequest(request)) {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", user.role);
    return false;
  }
  if (request.status !== "Pending") {
    recordSecurityEvent("INVALID_REQUEST", user.role);
    return false;
  }
  request.status = "Accepted";
  request.demoAccepted = true;
  recordSecurityEvent("CHAT_DEMO_ACCEPTED", user.role);
  return true;
}

export function completeCustomerRequestForDemo(id) {
  const user = state.currentUser;
  if (!user || user.role !== "worker" || !hasCapability(user.role, "acceptRequest")) {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", user?.role || null);
    return false;
  }
  if (!isValidCustomerRequestId(id)) {
    recordSecurityEvent("INVALID_REQUEST", user.role);
    return false;
  }
  const worker = getWorkerById(user.workerId);
  const request = state.customerRequests.find((item) => item.id === id);
  if (!worker || user.id !== `demo-worker-${worker.id}` ||
      !request || request.workerId !== worker.id ||
      !isValidStoredCustomerRequest(request)) {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", user.role);
    return false;
  }
  if (request.status !== "Accepted") {
    recordSecurityEvent("INVALID_REQUEST", user.role);
    return false;
  }
  request.status = "Completed";

  // When completed, conversation is closed and active chat is cleared
  const conversation = state.conversations.find((item) => item.requestId === request.id);
  if (conversation) {
    conversation.status = "closed";
    if (state.activeConversationId === conversation.id) {
      state.activeConversationId = null;
    }
  }

  recordSecurityEvent("REQUEST_COMPLETED", user.role);
  return true;
}

function getRequestForConversation(id, user) {
  if (!isValidCustomerRequestId(id)) {
    recordSecurityEvent("INVALID_REQUEST", user?.role || null);
    return null;
  }
  const request = state.customerRequests.find((item) => item.id === id);
  if (!request || !isValidStoredCustomerRequest(request)) {
    recordSecurityEvent("INVALID_REQUEST", user?.role || null);
    return null;
  }
  if (user?.role === "customer" && request.customerId === user.id) return request;
  if (user?.role === "worker" &&
      request.workerId === user.workerId &&
      user.id === `demo-worker-${request.workerId}`) return request;
  recordSecurityEvent("CHAT_ACCESS_DENIED", user?.role || null);
  return null;
}

function canAccessConversation(conversationId, user = state.currentUser) {
  if (!user || !state.currentUser ||
      user.id !== state.currentUser.id ||
      user.role !== state.currentUser.role ||
      (user.role !== "customer" && user.role !== "worker") ||
      !hasCapability(user.role, "sendMessageAfterAcceptance")) {
    recordSecurityEvent("CHAT_ACCESS_DENIED", state.currentUser?.role || null);
    return null;
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/.test(user.id)) {
    recordSecurityEvent("CHAT_ACCESS_DENIED", user.role);
    return null;
  }
  if (typeof conversationId !== "string" || !/^conv-[a-z0-9-]{8,100}$/.test(conversationId)) {
    recordSecurityEvent("CHAT_ACCESS_DENIED", user.role);
    return null;
  }
  const conversation = state.conversations.find((item) => item.id === conversationId);
  if (!conversation) {
    recordSecurityEvent("CHAT_ACCESS_DENIED", user.role);
    return null;
  }
  const belongs = user.role === "customer"
    ? conversation.customerId === user.id
    : conversation.workerId === user.id;
  if (!belongs) {
    recordSecurityEvent("CHAT_ACCESS_DENIED", user.role);
    return null;
  }
  const request = state.customerRequests.find((item) => item.id === conversation.requestId);
  if (!request || request.customerId !== conversation.customerId ||
      `demo-worker-${request.workerId}` !== conversation.workerId ||
      !isValidStoredCustomerRequest(request)) {
    recordSecurityEvent("CHAT_ACCESS_DENIED", user.role);
    return null;
  }
  if (request.status === "Completed" || request.status === "Cancelled" || request.status === "Rejected") {
    conversation.status = "closed";
    state.activeConversationId = null;
    return null;
  }
  if (request.status !== "Accepted" || !request.demoAccepted || conversation.status === "closed") {
    conversation.status = "locked";
    recordSecurityEvent("CHAT_ACCESS_DENIED", user.role);
    return null;
  }
  conversation.status = "active";
  return { conversation, request };
}

export function openConversationForRequest(requestId) {
  const user = state.currentUser;
  if (!user || (user.role !== "customer" && user.role !== "worker") ||
      !hasCapability(user.role, "sendMessageAfterAcceptance")) {
    recordSecurityEvent("CHAT_ACCESS_DENIED", user?.role || null);
    return null;
  }
  const request = getRequestForConversation(requestId, user);
  if (!request) return null;
  if (request.status !== "Accepted" || !request.demoAccepted) {
    recordSecurityEvent("CHAT_ACCESS_DENIED", user.role);
    return null;
  }

  const worker = getWorkerById(request.workerId);
  const workerId = `demo-worker-${request.workerId}`;
  let conversation = state.conversations.find((item) => item.requestId === request.id);
  if (!conversation) {
    conversation = {
      id: `conv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
      requestId: request.id,
      customerId: request.customerId,
      workerId,
      workerName: worker.name,
      customerName: request.customerName,
      service: request.service,
      district: request.district,
      status: "active",
      createdAt: new Date().toISOString(),
      lastMessageAt: null
    };
    state.conversations.push(conversation);
  }
  const access = canAccessConversation(conversation.id, user);
  if (!access) return null;

  state.activeConversationId = conversation.id;
  return copyConversation(access.conversation);
}

export function getConversationById(id, user = state.currentUser) {
  const access = canAccessConversation(id, user);
  return access ? copyConversation(access.conversation) : null;
}

export function getActiveConversation() {
  if (!state.activeConversationId) return null;
  const conversation = getConversationById(state.activeConversationId);
  return conversation ? copyConversation(conversation) : null;
}

export function getConversationMessages(conversationId) {
  let access = canAccessConversation(conversationId);
  if (!access) {
    const user = state.currentUser;
    if (user && (user.role === "customer" || user.role === "worker")) {
      const conv = state.conversations.find((item) => item.id === conversationId);
      if (conv) {
        const belongs = user.role === "customer" ? conv.customerId === user.id : conv.workerId === user.id;
        if (belongs) access = { conversation: conv };
      }
    }
  }
  if (!access) return [];
  const messages = state.messages.filter((message) => message.conversationId === conversationId);
  const readAt = new Date().toISOString();
  for (const message of messages) {
    if (message.senderId !== state.currentUser.id && !message.readAt) message.readAt = readAt;
  }
  return messages.map(copyMessage);
}

export function addConversationMessage(conversationId, text) {
  const access = canAccessConversation(conversationId);
  if (!access) return null;
  if (!validateText(text, { minLength: 1, maxLength: 1000, allowNewlines: true }) ||
      markupPattern.test(text)) {
    recordSecurityEvent("CHAT_MESSAGE_REJECTED", state.currentUser.role);
    return null;
  }

  const senderId = state.currentUser.id;
  const now = Date.now();
  const attempts = state.messageAttempts[senderId] || { sentAt: [], blockedUntil: 0 };
  attempts.sentAt = attempts.sentAt.filter((time) => now - time < 60000);
  if (attempts.blockedUntil > now || attempts.sentAt.length >= 10 ||
      (attempts.sentAt.length && now - attempts.sentAt[attempts.sentAt.length - 1] < 700)) {
    if (attempts.sentAt.length >= 10) attempts.blockedUntil = now + 15000;
    state.messageAttempts[senderId] = attempts;
    recordSecurityEvent("CHAT_RATE_LIMITED", state.currentUser.role);
    return null;
  }
  attempts.sentAt.push(now);
  state.messageAttempts[senderId] = attempts;

  const message = {
    id: `msg-${now.toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    conversationId,
    senderId,
    senderRole: state.currentUser.role,
    text: text.trim(),
    createdAt: new Date(now).toISOString(),
    readAt: null
  };
  state.messages.push(message);
  access.conversation.lastMessageAt = message.createdAt;
  return copyMessage(message);
}

export function closeActiveConversation() {
  state.activeConversationId = null;
}

export function getChatState() {
  const visibleConversations = state.conversations.reduce((visible, conversation) => {
    const access = canAccessConversation(conversation.id);
    if (access) visible.push(copyConversation(access.conversation));
    return visible;
  }, []);
  const visibleIds = new Set(visibleConversations.map((conversation) => conversation.id));
  return {
    activeConversationId: visibleIds.has(state.activeConversationId) ? state.activeConversationId : null,
    conversations: visibleConversations,
    messages: state.messages
      .filter((message) => visibleIds.has(message.conversationId))
      .map(copyMessage)
  };
}

export function resetDemoChatState() {
  for (const request of state.customerRequests) {
    if (request.demoAccepted) {
      request.status = "Pending";
      request.demoAccepted = false;
    }
  }
  state.conversations = [];
  state.messages = [];
  state.activeConversationId = null;
  state.messageAttempts = {};
  state.reviews = [];
  state.reports = [];
  state.workerAccountStatuses = {};
  state.auditLogs = [];
  resetAbuseSignals();
}

export function clearRequestState() {
  state.selectedWorkerId = null;
  state.currentRequest = null;
}

// ==========================================
// #REVIEWS_STATE
// ==========================================

export const REVIEW_TYPES = Object.freeze({
  VERIFIED_WORK: "verified_work",
  UNVERIFIED_EXPERIENCE: "unverified_experience"
});

export function resolveReviewType(review) {
  if (!review || typeof review !== "object") return REVIEW_TYPES.VERIFIED_WORK;
  if (review.reviewType === REVIEW_TYPES.UNVERIFIED_EXPERIENCE) {
    return REVIEW_TYPES.UNVERIFIED_EXPERIENCE;
  }
  if (review.reviewType === REVIEW_TYPES.VERIFIED_WORK) {
    return REVIEW_TYPES.VERIFIED_WORK;
  }
  if (review.verifiedService === false && !review.requestId) {
    return REVIEW_TYPES.UNVERIFIED_EXPERIENCE;
  }
  return REVIEW_TYPES.VERIFIED_WORK;
}

export function createCustomerReview(data) {
  const user = state.currentUser;
  if (!user || user.role !== "customer" || !hasCapability(user.role, "submitReview")) {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", user?.role || null);
    throw new Error("Only authenticated customers can submit reviews.");
  }
  if (user.status === "suspended") {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", user.role);
    throw new Error("Suspended accounts cannot submit reviews.");
  }
  if (!data || typeof data !== "object") {
    recordSecurityEvent("INVALID_REQUEST", user.role);
    throw new TypeError("Review data must be an object.");
  }

  const abuseCheck = checkAndTrackAction(user.id, "review");
  if (abuseCheck.restricted) {
    recordSecurityEvent("ABUSE_RESTRICTION_APPLIED", user.role);
    throw new Error(abuseCheck.reason);
  }

  const { requestId, rating, text = "", tags = [] } = data;
  if (!isValidCustomerRequestId(requestId)) {
    recordSecurityEvent("INVALID_REQUEST", user.role);
    throw new TypeError("Invalid request ID for review.");
  }

  const request = state.customerRequests.find((item) => item.id === requestId);
  if (!request || request.customerId !== user.id || !isValidStoredCustomerRequest(request)) {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", user.role);
    throw new Error("You can only review your own requests.");
  }

  const effectiveWorkerUid = request.workerUid || (request.workerId ? String(request.workerId) : null);
  if (user.id === effectiveWorkerUid || (request.workerId && String(user.id) === String(request.workerId))) {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", user.role);
    throw new Error("Workers cannot submit reviews for their own services.");
  }

  if (request.status !== "Completed") {
    recordSecurityEvent("INVALID_REQUEST", user.role);
    throw new Error("Reviews can only be submitted for completed requests.");
  }

  const existingReview = state.reviews.find((item) => item.requestId === requestId);
  if (existingReview) {
    recordSecurityEvent("VALIDATION_FAILURE", user.role);
    throw new Error("A review has already been submitted for this request.");
  }

  const normalizedRating = Number(rating);
  if (!Number.isInteger(normalizedRating) || normalizedRating < 1 || normalizedRating > 5) {
    recordSecurityEvent("VALIDATION_FAILURE", user.role);
    throw new RangeError("Rating must be an integer between 1 and 5.");
  }

  const rawText = typeof text === "string" ? text.trim() : "";
  if (!validateReview(rawText) || markupPattern.test(rawText)) {
    recordSecurityEvent("VALIDATION_FAILURE", user.role);
    if (markupPattern.test(rawText)) {
      recordSecurityEvent("SUSPICIOUS_INPUT", user.role);
    }
    throw new TypeError("Invalid review text.");
  }

  const cleanTags = sanitizeReviewTags(tags);
  const nowIso = new Date().toISOString();
  const nowMs = Date.now();

  const review = {
    id: request.id,
    requestId: request.id,
    reviewType: REVIEW_TYPES.VERIFIED_WORK,
    customerId: user.id,
    customerName: request.customerName,
    workerId: request.workerId,
    workerUid: effectiveWorkerUid,
    workerName: request.workerName,
    service: request.service || null,
    district: request.district || null,
    verifiedService: true,
    rating: normalizedRating,
    text: rawText,
    tags: cleanTags,
    createdAt: nowIso,
    createdAtMs: nowMs,
    updatedAt: null,
    editedAt: null,
    editCount: 0,
    editHistory: [],
    moderationHistory: [],
    workerReply: null,
    workerReplyAt: null,
    workerReplyUpdatedAt: null,
    status: "published"
  };

  state.reviews.push(review);
  if (effectiveWorkerUid) {
    syncDiscoveredWorkerRating(effectiveWorkerUid);
  }
  recordSecurityEvent("REVIEW_SUBMITTED", user.role);
  return copyReview(review);
}

/**
 * Creates a Type B: Unverified Experience Review in local state (no completed request required).
 * Enforces active authenticated customer, non-self-review, and 1 unverified review per (customer, worker).
 */
export function createUnverifiedCustomerReview(data) {
  const user = state.currentUser;
  if (!user || user.role !== "customer" || !hasCapability(user.role, "submitReview")) {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", user?.role || null);
    throw new Error("Only authenticated customers can submit reviews.");
  }
  if (user.status === "suspended") {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", user.role);
    throw new Error("Suspended accounts cannot submit reviews.");
  }
  if (!data || typeof data !== "object") {
    throw new TypeError("Review data must be an object.");
  }

  const workerUid = data.workerUid || (data.workerId != null ? String(data.workerId) : null);
  if (!workerUid) {
    throw new TypeError("A valid worker identifier is required.");
  }
  if (String(workerUid) === String(user.id) || String(workerUid) === String(user.firebaseUid || "")) {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", user.role);
    throw new Error("You cannot submit a review for your own profile.");
  }

  const canonicalId = `unv-${workerUid}-${user.id}`;
  const existing = state.reviews.find(
    (item) =>
      item.id === canonicalId ||
      (resolveReviewType(item) === REVIEW_TYPES.UNVERIFIED_EXPERIENCE &&
        String(item.workerUid || item.workerId) === String(workerUid) &&
        String(item.customerId) === String(user.id))
  );
  if (existing) {
    throw new Error("You have already submitted an unverified experience review for this worker.");
  }

  const normalizedRating = Number(data.rating);
  if (!Number.isInteger(normalizedRating) || normalizedRating < 1 || normalizedRating > 5) {
    throw new RangeError("Rating must be an integer between 1 and 5.");
  }
  const rawText = typeof data.text === "string" ? data.text.trim() : "";
  if (!validateReview(rawText) || markupPattern.test(rawText)) {
    if (markupPattern.test(rawText)) {
      recordSecurityEvent("SUSPICIOUS_INPUT", user.role);
    }
    throw new TypeError("Invalid review text.");
  }

  const cleanTags = sanitizeReviewTags(data.tags);
  const nowIso = new Date().toISOString();
  const nowMs = Date.now();
  const worker = getWorkerById(workerUid);

  const review = {
    id: canonicalId,
    requestId: null,
    reviewType: REVIEW_TYPES.UNVERIFIED_EXPERIENCE,
    customerId: user.id,
    customerName: user.name || "Customer",
    workerId: workerUid,
    workerUid: String(workerUid),
    workerName: data.workerName || worker?.name || "Service Professional",
    service: data.service || worker?.service || null,
    district: data.district || worker?.district || null,
    verifiedService: false,
    rating: normalizedRating,
    text: rawText,
    tags: cleanTags,
    createdAt: nowIso,
    createdAtMs: nowMs,
    updatedAt: null,
    editedAt: null,
    editCount: 0,
    editHistory: [],
    moderationHistory: [],
    workerReply: null,
    workerReplyAt: null,
    workerReplyUpdatedAt: null,
    status: "published"
  };

  state.reviews.push(review);
  syncDiscoveredWorkerRating(workerUid);
  recordSecurityEvent("UNVERIFIED_REVIEW_SUBMITTED", user.role);
  return copyReview(review);
}

export function getUnverifiedReviewForWorker(workerId, customerId = state.currentUser?.id) {
  if (!workerId || !customerId) return null;
  const canonicalId = `unv-${workerId}-${customerId}`;
  const review = state.reviews.find(
    (item) =>
      item.id === canonicalId ||
      (resolveReviewType(item) === REVIEW_TYPES.UNVERIFIED_EXPERIENCE &&
        String(item.workerUid || item.workerId) === String(workerId) &&
        String(item.customerId) === String(customerId))
  );
  return review ? copyReview(review) : null;
}

export function editCustomerReview(reviewId, data) {
  const user = state.currentUser;
  if (!user || user.role !== "customer" || !hasCapability(user.role, "submitReview")) {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", user?.role || null);
    throw new Error("Only authenticated customers can edit reviews.");
  }
  if (user.status === "suspended") {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", user.role);
    throw new Error("Suspended accounts cannot edit reviews.");
  }
  const review = state.reviews.find((item) => item.id === reviewId || item.requestId === reviewId);
  if (!review) {
    throw new Error("Review not found.");
  }
  if (review.customerId !== user.id) {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", user.role);
    throw new Error("You can only edit your own review.");
  }
  if (review.status !== "published") {
    throw new Error("Moderated or hidden reviews cannot be edited.");
  }
  const createdMs = typeof review.createdAtMs === "number"
    ? review.createdAtMs
    : (review.createdAt ? Date.parse(review.createdAt) : NaN);
  if (Number.isNaN(createdMs) || Date.now() > createdMs + REVIEW_EDIT_WINDOW_MS) {
    throw new Error("The 24-hour edit window for this review has expired.");
  }

  const normalizedRating = Number(data?.rating);
  if (!Number.isInteger(normalizedRating) || normalizedRating < 1 || normalizedRating > 5) {
    throw new RangeError("Rating must be an integer between 1 and 5.");
  }
  const rawText = typeof data?.text === "string" ? data.text.trim() : "";
  if (!validateReview(rawText) || markupPattern.test(rawText)) {
    if (markupPattern.test(rawText)) {
      recordSecurityEvent("SUSPICIOUS_INPUT", user.role);
    }
    throw new TypeError("Invalid review text.");
  }
  const cleanTags = sanitizeReviewTags(data?.tags ?? review.tags ?? []);
  const nowIso = new Date().toISOString();
  const prevHistory = Array.isArray(review.editHistory) ? review.editHistory : [];
  const nextHistory = [
    ...prevHistory,
    {
      previousRating: review.rating,
      previousText: review.text || "",
      previousTags: Array.isArray(review.tags) ? [...review.tags] : [],
      editedAt: nowIso
    }
  ];

  review.rating = normalizedRating;
  review.text = rawText;
  review.tags = cleanTags;
  review.editedAt = nowIso;
  review.updatedAt = nowIso;
  review.editCount = nextHistory.length;
  review.editHistory = nextHistory;

  if (review.workerUid || review.workerId) {
    syncDiscoveredWorkerRating(review.workerUid || review.workerId);
  }
  recordSecurityEvent("REVIEW_EDITED", user.role);
  return copyReview(review);
}

export function getReviewByRequestId(requestId) {
  if (!isValidCustomerRequestId(requestId)) return null;
  const review = state.reviews.find((item) => item.requestId === requestId);
  return review ? copyReview(review) : null;
}

export function getReviewsForWorker(workerId) {
  if (!workerId) return [];
  const targetStr = String(workerId);
  const normalizedNum = Number(workerId);
  const isNum = Number.isSafeInteger(normalizedNum);

  return state.reviews
    .filter((item) => {
      if (item.workerUid && String(item.workerUid) === targetStr) return true;
      if (String(item.workerId) === targetStr) return true;
      if (isNum && item.workerId === normalizedNum) return true;
      return false;
    })
    .sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())
    .map(copyReview);
}

/**
 * Accurately calculates aggregated worker rating, review count, and 5-star distribution
 * from a list of reviews.
 *
 * Integrity Rules:
 * 1. Only counts reviews with status "published" (excludes hidden, flagged, rejected, deleted).
 * 2. Only considers valid integer ratings between 1 and 5.
 * 3. Deduplicates reviews by requestId (or review id) to prevent double counting.
 * 4. Handles zero-review workers cleanly (rating: null, reviewCount: 0, displayRating: "No ratings yet").
 * 5. Exact integer-scaled half-up rounding to 1 decimal place (avoids floating-point drift).
 *
 * @param {Array<object>} reviews
 * @returns {{ rating: number|null, reviewCount: number, average: number, displayRating: string, distribution: Record<number, number> }}
 */
export function calculateWorkerRating(reviews) {
  const distribution = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
  if (!Array.isArray(reviews) || reviews.length === 0) {
    return {
      rating: null,
      reviewCount: 0,
      average: 0,
      verifiedWorkCount: 0,
      verifiedWorkAverage: null,
      unverifiedCount: 0,
      totalReviewCount: 0,
      displayRating: "No ratings yet",
      distribution
    };
  }

  const seenKeys = new Set();
  let verifiedSum = 0;
  let verifiedWorkCount = 0;
  let unverifiedCount = 0;

  for (const r of reviews) {
    if (!r || typeof r !== "object") continue;

    // Must be published (not hidden, flagged, rejected, or deleted)
    if (r.status && r.status !== "published") continue;

    const rType = resolveReviewType(r);
    const dedupKey = rType === REVIEW_TYPES.UNVERIFIED_EXPERIENCE
      ? (r.id || `unv-${r.workerUid || r.workerId}-${r.customerId}`)
      : (r.requestId || r.id);
    if (dedupKey) {
      if (seenKeys.has(String(dedupKey))) continue;
      seenKeys.add(String(dedupKey));
    }

    const val = Number(r.rating);
    if (!Number.isInteger(val) || val < 1 || val > 5) continue;

    // Headline star rating and distribution count ONLY Verified Work reviews.
    // Unverified Experience reviews remain counted separately and never alter the star average.
    if (rType === REVIEW_TYPES.VERIFIED_WORK) {
      verifiedSum += val;
      verifiedWorkCount += 1;
      distribution[val] += 1;
    } else {
      unverifiedCount += 1;
    }
  }

  if (verifiedWorkCount === 0) {
    return {
      rating: null,
      reviewCount: 0,
      average: 0,
      verifiedWorkCount: 0,
      verifiedWorkAverage: null,
      unverifiedCount,
      totalReviewCount: unverifiedCount,
      displayRating: unverifiedCount > 0 ? "No verified ratings yet" : "No ratings yet",
      distribution
    };
  }

  // Integer-scaled half-up rounding to 1 decimal place
  const verifiedWorkAverage = Math.round((verifiedSum * 10) / verifiedWorkCount) / 10;
  return {
    rating: verifiedWorkAverage,
    reviewCount: verifiedWorkCount,
    average: verifiedWorkAverage,
    verifiedWorkCount,
    verifiedWorkAverage,
    unverifiedCount,
    totalReviewCount: verifiedWorkCount + unverifiedCount,
    displayRating: `${verifiedWorkAverage.toFixed(1)} ★`,
    distribution
  };
}

export function getWorkerRatingSummary(workerId) {
  const reviews = getReviewsForWorker(workerId);
  return calculateWorkerRating(reviews);
}

/**
 * Synchronizes an in-memory discovered worker's rating & reviewCount directly from
 * genuine published Verified Work reviews (never lets Unverified Experience skew ratings).
 */
export function syncDiscoveredWorkerRating(workerId, explicitSummary = null) {
  if (!workerId) return null;
  const targetStr = String(workerId);
  const summary = explicitSummary || getWorkerRatingSummary(targetStr);
  if (Array.isArray(state.discoveredWorkers)) {
    const w = state.discoveredWorkers.find(
      (item) => String(item.id) === targetStr || String(item.uid) === targetStr
    );
    if (w) {
      const vwCount = summary.verifiedWorkCount || 0;
      const uvCount = summary.unverifiedCount || 0;
      w.rating = vwCount > 0 ? summary.rating : null;
      w.reviewCount = vwCount;
      w.verifiedWorkCount = vwCount;
      w.verifiedWorkAverage = summary.verifiedWorkAverage ?? null;
      w.unverifiedCount = uvCount;
      w.totalReviewCount = summary.totalReviewCount ?? (vwCount + uvCount);
      w.ratingDistribution = summary.distribution;
    }
  }
  return summary;
}

export function upsertStoredReview(review) {
  if (!review || !review.id) return null;
  const idx = state.reviews.findIndex(
    (r) => r.id === review.id || (review.requestId && r.requestId === review.requestId)
  );
  const parsedRating = Number(review.rating);
  const validRating = Number.isInteger(parsedRating) && parsedRating >= 1 && parsedRating <= 5 ? parsedRating : null;
  // Never invent timestamps for legacy reviews: preserve exact existing values or null.
  const createdAt = review.createdAt !== undefined ? review.createdAt : null;
  const parsedCreatedMs = typeof review.createdAtMs === "number" ? review.createdAtMs : null;
  const reviewType = resolveReviewType(review);

  const normalized = {
    id: String(review.id),
    requestId: review.requestId || null,
    reviewType,
    customerId: review.customerId ? String(review.customerId) : null,
    customerName: review.customerName || "Customer",
    workerUid: review.workerUid ? String(review.workerUid) : (review.workerId ? String(review.workerId) : null),
    workerId: review.workerId != null ? review.workerId : (review.workerUid || null),
    workerName: review.workerName || "Service Professional",
    service: review.service || null,
    district: review.district || null,
    verifiedService: reviewType === REVIEW_TYPES.VERIFIED_WORK,
    rating: validRating,
    text: String(review.text || ""),
    tags: Array.isArray(review.tags) ? sanitizeReviewTags(review.tags) : [],
    createdAt,
    createdAtMs: parsedCreatedMs,
    updatedAt: review.updatedAt || null,
    editedAt: review.editedAt || null,
    editCount: Number.isInteger(review.editCount) ? review.editCount : (Array.isArray(review.editHistory) ? review.editHistory.length : 0),
    editHistory: Array.isArray(review.editHistory) ? review.editHistory : [],
    moderationHistory: Array.isArray(review.moderationHistory) ? review.moderationHistory : [],
    moderatedAt: review.moderatedAt || null,
    moderatedBy: review.moderatedBy || null,
    moderationNote: review.moderationNote || null,
    workerReply: review.workerReply || null,
    workerReplyAt: review.workerReplyAt || null,
    workerReplyUpdatedAt: review.workerReplyUpdatedAt || null,
    status: review.status || "published"
  };
  if (idx >= 0) {
    state.reviews[idx] = { ...state.reviews[idx], ...normalized };
    return copyReview(state.reviews[idx]);
  } else {
    state.reviews.push(normalized);
    return copyReview(normalized);
  }
}

export function setStoredReviews(reviews) {
  if (!Array.isArray(reviews)) return;
  reviews.forEach((rev) => upsertStoredReview(rev));
}

/**
 * Replaces the cached published reviews for a specific worker with the authoritative
 * live set returned by Firestore (prevents stale hidden reviews from lingering in memory).
 */
export function replaceWorkerStoredReviews(workerId, livePublishedReviews) {
  if (!workerId || !Array.isArray(livePublishedReviews)) return;
  const targetStr = String(workerId);
  state.reviews = state.reviews.filter((item) => {
    const matchesWorker = (item.workerUid && String(item.workerUid) === targetStr) ||
      (item.workerId != null && String(item.workerId) === targetStr);
    // Keep reviews for other workers; for this worker, drop stale published entries before re-inserting live set
    return !matchesWorker;
  });
  livePublishedReviews.forEach((rev) => upsertStoredReview(rev));
  syncDiscoveredWorkerRating(targetStr);
}

export function getReviewsForCustomer(customerId) {
  if (!customerId || typeof customerId !== "string" || !customerIdPattern.test(customerId)) return [];
  return state.reviews
    .filter((item) => item.customerId === customerId)
    .sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())
    .map(copyReview);
}

export function getReviewById(reviewId) {
  if (!reviewId || typeof reviewId !== "string" || !reviewIdPattern.test(reviewId)) return null;
  const review = state.reviews.find((item) => item.id === reviewId);
  return review ? copyReview(review) : null;
}

export function addWorkerReviewReply(reviewId, replyText) {
  const user = state.currentUser;
  if (!user || user.role !== "worker" || !hasCapability(user.role, "manageOwnProfile")) {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", user?.role || null);
    throw new Error("Only authenticated workers can reply to reviews.");
  }
  if (!reviewId || typeof reviewId !== "string" || !reviewIdPattern.test(reviewId)) {
    recordSecurityEvent("INVALID_REQUEST", user.role);
    throw new TypeError("Invalid review ID.");
  }

  const review = state.reviews.find((item) => item.id === reviewId);
  if (!review) {
    recordSecurityEvent("INVALID_REQUEST", user.role);
    throw new Error("Review not found.");
  }

  const isDemoMatch = review.workerId != null && review.workerId === user.workerId && user.id === `demo-worker-${user.workerId}`;
  const effectiveUid = user.firebaseUid || user.uid || user.id;
  const isRealMatch = Boolean(effectiveUid && (String(review.workerUid) === String(effectiveUid) || String(review.workerId) === String(effectiveUid)));

  if (!isDemoMatch && !isRealMatch) {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", user.role);
    throw new Error("You can only reply to reviews on your own profile.");
  }

  if (!validateText(replyText, { minLength: 2, maxLength: 600, allowNewlines: true }) || markupPattern.test(replyText)) {
    recordSecurityEvent("VALIDATION_FAILURE", user.role);
    if (markupPattern.test(replyText)) {
      recordSecurityEvent("SUSPICIOUS_INPUT", user.role);
    }
    throw new TypeError("Invalid reply text.");
  }

  const nowIso = new Date().toISOString();
  const isEdit = Boolean(review.workerReply);
  review.workerReply = replyText.trim();
  if (!review.workerReplyAt) {
    review.workerReplyAt = nowIso;
  }
  if (isEdit) {
    review.workerReplyUpdatedAt = nowIso;
  }
  review.updatedAt = nowIso;

  recordSecurityEvent("REVIEW_REPLY_SUBMITTED", user.role);
  return copyReview(review);
}

// ==========================================
// #REPORTS_STATE
// ==========================================

export function createReport(data) {
  const user = state.currentUser;
  if (!user || (user.role !== "customer" && user.role !== "worker") || !hasCapability(user.role, "reportUser")) {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", user?.role || null);
    throw new Error("Reporting requires an authenticated account.");
  }
  if (!data || typeof data !== "object") {
    recordSecurityEvent("INVALID_REQUEST", user.role);
    throw new TypeError("Report data must be an object.");
  }

  const abuseCheck = checkAndTrackAction(user.id, "report");
  if (abuseCheck.restricted) {
    recordSecurityEvent("ABUSE_RESTRICTION_APPLIED", user.role);
    throw new Error(abuseCheck.reason);
  }

  const { targetType, targetId, reason, description } = data;
  if (!allowedReportTargetTypes.includes(targetType)) {
    recordSecurityEvent("INVALID_REQUEST", user.role);
    throw new RangeError("Invalid report target type.");
  }

  const targetIdStr = String(targetId).trim();
  if (!targetIdStr) {
    recordSecurityEvent("INVALID_REQUEST", user.role);
    throw new TypeError("Target ID is required.");
  }

  if (user.id === targetIdStr || (user.workerId && String(user.workerId) === targetIdStr) || (user.firebaseUid && user.firebaseUid === targetIdStr)) {
    recordSecurityEvent("UNAUTHORIZED_UI_ACTION", user.role);
    throw new Error("You cannot submit a report targeting yourself.");
  }

  if (targetType === "worker") {
    const foundWorker = getWorkerById(targetIdStr);
    const workerId = Number(targetIdStr);
    const isNumericValid = Number.isSafeInteger(workerId) && getWorkerById(workerId);
    if (!foundWorker && !isNumericValid && !customerIdPattern.test(targetIdStr)) {
      recordSecurityEvent("INVALID_REQUEST", user.role);
      throw new TypeError("Invalid worker target ID.");
    }
  } else if (targetType === "customer") {
    if (!customerIdPattern.test(targetIdStr)) {
      recordSecurityEvent("INVALID_REQUEST", user.role);
      throw new TypeError("Invalid customer target ID.");
    }
  } else if (targetType === "review") {
    if (!reviewIdPattern.test(targetIdStr) || !state.reviews.some((r) => r.id === targetIdStr)) {
      recordSecurityEvent("INVALID_REQUEST", user.role);
      throw new TypeError("Invalid review target ID.");
    }
  } else if (targetType === "message") {
    if (!/^msg-[a-z0-9-]{8,100}$/.test(targetIdStr) || !state.messages.some((m) => m.id === targetIdStr)) {
      recordSecurityEvent("INVALID_REQUEST", user.role);
      throw new TypeError("Invalid message target ID.");
    }
  }

  if (!allowedReportReasons.includes(reason)) {
    recordSecurityEvent("VALIDATION_FAILURE", user.role);
    throw new RangeError("Invalid report reason.");
  }

  if (!validateReport(description) || markupPattern.test(description)) {
    recordSecurityEvent("VALIDATION_FAILURE", user.role);
    if (markupPattern.test(description)) {
      recordSecurityEvent("SUSPICIOUS_INPUT", user.role);
    }
    throw new TypeError("Invalid report description.");
  }

  const duplicate = state.reports.some(
    (item) => item.reporterId === user.id && item.targetId === targetIdStr && item.targetType === targetType && item.status !== "resolved" && item.status !== "dismissed"
  );
  if (duplicate) {
    recordSecurityEvent("VALIDATION_FAILURE", user.role);
    throw new Error("You already have an active report submitted for this target.");
  }

  const report = {
    id: `rep-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    reporterId: user.id,
    reporterRole: user.role,
    targetType,
    targetId: targetIdStr,
    reason,
    description: description.trim(),
    createdAt: new Date().toISOString(),
    status: "open"
  };

  state.reports.push(report);
  recordSecurityEvent("REPORT_SUBMITTED", user.role);
  return copyReport(report);
}

export function hasReportedTarget(targetId, targetType) {
  const user = state.currentUser;
  if (!user) return false;
  const targetIdStr = String(targetId).trim();
  return state.reports.some(
    (item) =>
      item.reporterId === user.id &&
      item.targetId === targetIdStr &&
      (!targetType || item.targetType === targetType) &&
      item.status !== "resolved" &&
      item.status !== "dismissed"
  );
}

export function getReportsByReporter(reporterId) {
  const user = state.currentUser;
  if (!user || user.id !== reporterId) return [];
  return state.reports
    .filter((item) => item.reporterId === reporterId)
    .map(copyReport);
}

// ==========================================
// #ADMIN_STATE_AND_OPERATIONS
// ==========================================

const MAX_AUDIT_LOGS = 100;

export function recordAuditEvent(action, targetType, targetId, result = "success", details = {}) {
  const user = state.currentUser;
  const adminId = user?.role === "admin" ? user.id : "system";
  const entry = {
    id: `aud-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    adminId,
    adminUid: user?.firebaseUid || user?.uid || adminId,
    action: String(action),
    targetType: String(targetType),
    targetId: String(targetId),
    timestamp: new Date().toISOString(),
    result: String(result),
    details: typeof details === "object" && details !== null ? details : {}
  };
  state.auditLogs.unshift(entry);
  if (state.auditLogs.length > MAX_AUDIT_LOGS) {
    state.auditLogs.pop();
  }
  return { ...entry };
}

export function getAdminAuditLogs() {
  if (!canViewAuditLog()) {
    recordSecurityEvent("UNAUTHORIZED_ADMIN_ACTION", getCurrentUser()?.role || null);
    throw new Error("Access unavailable.");
  }
  return state.auditLogs.map((item) => ({ ...item }));
}

export function getAdminOverview() {
  if (!canAccessAdmin()) {
    recordSecurityEvent("UNAUTHORIZED_ADMIN_ACTION", getCurrentUser()?.role || null);
    throw new Error("Access unavailable.");
  }
  const allWorkers = getAdminWorkers();
  const pendingApprovals = allWorkers.filter(
    (w) => w.accountStatus === "pending_approval" || w.verificationStatus === "pending"
  ).length;
  const totalRequests = state.customerRequests.length;
  const openReports = state.reports.filter((r) => r.status === "open").length;
  const activeAbuseFlags = getRecordedAbuseSignals().length;
  const recentAdminActions = state.auditLogs.length;

  return {
    totalWorkers: allWorkers.length,
    pendingApprovals,
    totalRequests,
    openReports,
    activeAbuseFlags,
    recentAdminActions
  };
}

export function getAdminWorkers() {
  if (!canAccessAdmin()) {
    recordSecurityEvent("UNAUTHORIZED_ADMIN_ACTION", getCurrentUser()?.role || null);
    throw new Error("Access unavailable.");
  }
  return getWorkers().map((worker) => {
    const statusOverride = state.workerAccountStatuses[worker.id] || {};
    return {
      ...worker,
      accountStatus: statusOverride.status || "active",
      verificationStatus: statusOverride.verification || worker.verification || "verified"
    };
  });
}

export function updateWorkerStatusForDemo(workerId, newStatus) {
  if (!canManageWorkers()) {
    recordSecurityEvent("UNAUTHORIZED_ADMIN_ACTION", getCurrentUser()?.role || null);
    throw new Error("Access unavailable.");
  }
  const normalizedId = Number(workerId);
  if (!Number.isSafeInteger(normalizedId) || !getWorkerById(normalizedId)) {
    recordSecurityEvent("INVALID_ADMIN_TARGET", "admin");
    throw new TypeError("Invalid worker target.");
  }
  const allowedStatuses = ["active", "suspended", "pending_approval"];
  if (!allowedStatuses.includes(newStatus)) {
    recordSecurityEvent("INVALID_REQUEST", "admin");
    throw new RangeError("Invalid worker account status.");
  }
  if (!state.workerAccountStatuses[normalizedId]) {
    state.workerAccountStatuses[normalizedId] = { status: "active", verification: "verified" };
  }
  state.workerAccountStatuses[normalizedId].status = newStatus;
  recordSecurityEvent("WORKER_STATUS_CHANGED", "admin");
  recordAuditEvent("WORKER_STATUS_CHANGED", "worker", normalizedId, newStatus);
  return { ...state.workerAccountStatuses[normalizedId] };
}

export function updateWorkerApprovalForDemo(workerId, approved) {
  if (!canManageWorkers()) {
    recordSecurityEvent("UNAUTHORIZED_ADMIN_ACTION", getCurrentUser()?.role || null);
    throw new Error("Access unavailable.");
  }
  const normalizedId = Number(workerId);
  if (!Number.isSafeInteger(normalizedId) || !getWorkerById(normalizedId)) {
    recordSecurityEvent("INVALID_ADMIN_TARGET", "admin");
    throw new TypeError("Invalid worker target.");
  }
  if (!state.workerAccountStatuses[normalizedId]) {
    state.workerAccountStatuses[normalizedId] = { status: "active", verification: "verified" };
  }
  if (approved) {
    state.workerAccountStatuses[normalizedId].status = "active";
    state.workerAccountStatuses[normalizedId].verification = "verified";
  } else {
    state.workerAccountStatuses[normalizedId].status = "pending_approval";
    state.workerAccountStatuses[normalizedId].verification = "pending";
  }
  recordSecurityEvent("WORKER_APPROVAL_ACTION", "admin");
  recordAuditEvent("WORKER_APPROVAL_ACTION", "worker", normalizedId, approved ? "approved" : "unapproved");
  return { ...state.workerAccountStatuses[normalizedId] };
}

export function getAdminRequests() {
  if (!canAccessAdmin()) {
    recordSecurityEvent("UNAUTHORIZED_ADMIN_ACTION", getCurrentUser()?.role || null);
    throw new Error("Access unavailable.");
  }
  return state.customerRequests.map((req) => ({
    id: req.id,
    customerId: req.customerId,
    customerName: req.customerName,
    workerId: req.workerId,
    workerName: req.workerName,
    service: req.service,
    district: req.district,
    status: req.status,
    createdAt: req.createdAt
  }));
}

export function getAdminReports() {
  if (!canAccessAdmin()) {
    recordSecurityEvent("UNAUTHORIZED_ADMIN_ACTION", getCurrentUser()?.role || null);
    throw new Error("Access unavailable.");
  }
  return state.reports.map((r) => ({ ...r }));
}

export function updateReportStatusForDemo(reportId, newStatus) {
  if (!canManageReports()) {
    recordSecurityEvent("UNAUTHORIZED_ADMIN_ACTION", getCurrentUser()?.role || null);
    throw new Error("Access unavailable.");
  }
  const allowedStatuses = ["open", "under_review", "resolved", "dismissed"];
  if (!allowedStatuses.includes(newStatus)) {
    recordSecurityEvent("INVALID_REQUEST", "admin");
    throw new RangeError("Invalid report status.");
  }
  const report = state.reports.find((r) => r.id === reportId);
  if (!report) {
    recordSecurityEvent("INVALID_ADMIN_TARGET", "admin");
    throw new Error("Report not found.");
  }
  const previousStatus = report.status;
  report.status = newStatus;
  recordSecurityEvent("REPORT_MODERATION_ACTION", "admin");
  recordAuditEvent("REPORT_MODERATION_ACTION", "report", reportId, newStatus, {
    previousStatus,
    newStatus
  });
  return { ...report };
}

export function getAdminReviews() {
  if (!canAccessAdmin()) {
    recordSecurityEvent("UNAUTHORIZED_ADMIN_ACTION", getCurrentUser()?.role || null);
    throw new Error("Access unavailable.");
  }
  return state.reviews.map((rev) => {
    const isReported = state.reports.some((rep) => rep.targetType === "review" && rep.targetId === rev.id);
    return {
      ...rev,
      isReported
    };
  });
}

export function updateReviewStatusForDemo(reviewId, newStatus) {
  if (!canManageReviews()) {
    recordSecurityEvent("UNAUTHORIZED_ADMIN_ACTION", getCurrentUser()?.role || null);
    throw new Error("Access unavailable.");
  }
  const allowedStatuses = ["published", "hidden", "flagged"];
  if (!allowedStatuses.includes(newStatus)) {
    recordSecurityEvent("INVALID_REQUEST", "admin");
    throw new RangeError("Invalid review status.");
  }
  const review = state.reviews.find((r) => r.id === reviewId);
  if (!review) {
    recordSecurityEvent("INVALID_ADMIN_TARGET", "admin");
    throw new Error("Review not found.");
  }
  const previousStatus = review.status;
  review.status = newStatus;
  recordSecurityEvent("REVIEW_MODERATION_ACTION", "admin");
  recordAuditEvent("REVIEW_MODERATION_ACTION", "review", reviewId, newStatus, {
    previousStatus,
    newStatus
  });
  return { ...review };
}

export function getAdminSecurityOverview() {
  if (!canViewSecurityEvents()) {
    recordSecurityEvent("UNAUTHORIZED_ADMIN_ACTION", getCurrentUser()?.role || null);
    throw new Error("Access unavailable.");
  }
  return {
    events: getSecurityEvents(),
    abuseSignals: getRecordedAbuseSignals()
  };
}
