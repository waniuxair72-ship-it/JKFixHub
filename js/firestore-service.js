// ==========================================
// #FIRESTORE_SERVICE
// ==========================================
// Cloud Firestore Data Access & Security Service.
//
// Core Security Principles:
// 1. All administrative operations are verified against the /admins/{uid} collection.
// 2. Client-side checks are UX only; Firestore Security Rules enforce access server-side.
// 3. Sensitive authentication tokens, passwords, and secrets are NEVER handled or stored.
// 4. Privileged actions automatically create an immutable record in /auditLogs.
// ==========================================

import {
  initializeFirestoreClient,
  getFirestoreDb,
  getFirestoreMethods
} from "./firebase-config.js";
import {
  normalizePlatformConfig,
  setCachedPlatformConfig,
  invalidatePlatformConfigCache,
  getCachedPlatformConfig,
  getIstDateKey,
  NO_EXPIRY_MS
} from "./platform-config.js";
import {
  sanitizeReviewTags,
  REVIEW_EDIT_WINDOW_MS,
  validatePersonName
} from "./security.js";
import {
  VERIFICATION_STATUSES,
  isCustomerOfficiallyVerified,
  isWorkerOfficiallyVerified,
  normalizeCustomerVerification,
  normalizeWorkerVerification
} from "./membership-schema.js";
import { setCachedBadgeStatus, clearCachedBadgeStatus } from "./badges.js";
import { isActiveJobStatus, normalizeIndianPhone } from "./contact-handoff.js";
import { isValidWorkerShareUid, normalizeStartingRateFields, validateStartingRate } from "./worker-share.js";
import {
  parseAnyTimestampMs,
  sortChatMessages,
  buildNextOutgoingTimestamps
} from "./chat-order.js";

function resolveFirestoreReviewType(r) {
  if (!r || typeof r !== "object") return "verified_work";
  if (r.reviewType === "unverified_experience") return "unverified_experience";
  if (r.reviewType === "verified_work") {
    if (!r.requestId && r.verifiedService === false) return "unverified_experience";
    return "verified_work";
  }
  if (r.verifiedService === false && !r.requestId) return "unverified_experience";
  return "verified_work";
}

/**
 * Pure genuine rating aggregator by worker ID from published reviews only.
 * Headline star average, reviewCount, and distribution are computed STRICTLY from
 * published "verified_work" reviews. "unverified_experience" reviews are counted separately
 * and never raise or lower a worker's headline star rating.
 */
function aggregatePublishedReviewsByWorker(reviews) {
  const byWorker = new Map();
  const seenKeys = new Set();

  for (const r of reviews || []) {
    if (!r || typeof r !== "object") continue;
    if (r.status !== "published") continue;

    const rType = resolveFirestoreReviewType(r);
    const dedupKey = rType === "unverified_experience"
      ? (r.id || `unv-${r.workerUid || r.workerId}-${r.customerId}`)
      : (r.requestId || r.id);
    if (dedupKey) {
      if (seenKeys.has(String(dedupKey))) continue;
      seenKeys.add(String(dedupKey));
    }

    const val = Number(r.rating);
    if (!Number.isInteger(val) || val < 1 || val > 5) continue;

    const workerKey = r.workerUid ? String(r.workerUid) : (r.workerId != null ? String(r.workerId) : null);
    if (!workerKey) continue;

    if (!byWorker.has(workerKey)) {
      byWorker.set(workerKey, {
        verifiedSum: 0,
        verifiedWorkCount: 0,
        unverifiedCount: 0,
        distribution: { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 }
      });
    }
    const bucket = byWorker.get(workerKey);
    if (rType === "verified_work") {
      bucket.verifiedSum += val;
      bucket.verifiedWorkCount += 1;
      bucket.distribution[val] += 1;
    } else {
      bucket.unverifiedCount += 1;
    }
  }

  const summaries = new Map();
  for (const [workerKey, bucket] of byWorker.entries()) {
    const verifiedWorkAverage = bucket.verifiedWorkCount > 0
      ? Math.round((bucket.verifiedSum * 10) / bucket.verifiedWorkCount) / 10
      : null;
    summaries.set(workerKey, {
      rating: verifiedWorkAverage,
      reviewCount: bucket.verifiedWorkCount,
      verifiedWorkCount: bucket.verifiedWorkCount,
      verifiedWorkAverage,
      unverifiedCount: bucket.unverifiedCount,
      totalReviewCount: bucket.verifiedWorkCount + bucket.unverifiedCount,
      distribution: bucket.distribution
    });
  }
  return summaries;
}

let adminSessionProvider = null;

/**
 * Registers an authoritative admin session provider callback.
 * Ensures data queries cannot initialize or execute before an active admin session is authorized.
 *
 * @param {Function} provider - Function returning active admin session object or null.
 */
export function registerAdminSessionProvider(provider) {
  if (typeof provider === "function") {
    adminSessionProvider = provider;
  }
}

/**
 * Internal guard validating that an authorized admin session is active before querying Firestore.
 * @returns {boolean}
 */
function isSessionAuthorizedAdmin() {
  if (!adminSessionProvider || typeof adminSessionProvider !== "function") {
    return false;
  }
  const session = adminSessionProvider();
  return Boolean(
    session &&
    typeof session.uid === "string" &&
    session.role === "admin" &&
    session.active === true
  );
}

/**
 * Verifies whether a given Firebase UID corresponds to an active administrator
 * in the Cloud Firestore /admins/{uid} collection.
 *
 * @param {string} uid - Authenticated Firebase UID.
 * @returns {Promise<{ isAuthorized: boolean, adminData: object|null, error: string|null }>}
 */
export async function verifyAdminAuthorization(uid) {
  if (!uid || typeof uid !== "string") {
    return {
      isAuthorized: false,
      adminData: null,
      error: "Access unavailable. This area is restricted to authorized administrators."
    };
  }

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();

    if (!db || !methods || typeof methods.getDoc !== "function") {
      return {
        isAuthorized: false,
        adminData: null,
        error: "Access unavailable. This area is restricted to authorized administrators."
      };
    }

    const adminRef = methods.doc(db, "admins", uid);
    const docSnap = await methods.getDoc(adminRef);

    if (!docSnap.exists() || docSnap.id !== uid) {
      return {
        isAuthorized: false,
        adminData: null,
        error: "Access unavailable. This area is restricted to authorized administrators."
      };
    }

    const data = docSnap.data();
    if (!data || data.active !== true || data.role !== "admin" || (data.uid && data.uid !== uid)) {
      return {
        isAuthorized: false,
        adminData: null,
        error: "Access unavailable. This area is restricted to authorized administrators."
      };
    }

    const adminData = {
      uid,
      email: data.email || null,
      displayName: data.displayName || "Platform Administrator",
      role: "admin",
      active: true,
      capabilities: Array.isArray(data.capabilities)
        ? data.capabilities
        : ["accessAdmin", "manageWorkers", "manageReports", "manageReviews", "viewSecurityEvents", "viewAuditLog"],
      createdAt: data.createdAt || null
    };

    return {
      isAuthorized: true,
      adminData,
      error: null
    };
  } catch (err) {
    console.error("[JKFixHub Security] Admin verification check failed:", err?.code || err?.message || err);
    return {
      isAuthorized: false,
      adminData: null,
      error: "Access unavailable. This area is restricted to authorized administrators."
    };
  }
}

/**
 * Creates an append-only audit log entry in /auditLogs collection.
 *
 * @param {object} logData
 * @param {string} logData.adminUid - Authenticated Admin UID.
 * @param {string} logData.action - Action identifier (e.g., WORKER_APPROVED).
 * @param {string} logData.targetType - Target entity type (worker, report, review).
 * @param {string} logData.targetId - ID of target entity.
 * @param {string} logData.result - Outcome (success, failure).
 * @param {object} [logData.details] - Non-sensitive context.
 * @returns {Promise<boolean>}
 */
export async function recordAdminAuditLog({ adminUid, action, targetType, targetId, result = "success", details = {} }) {
  if (!adminUid || !action) return false;

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.addDoc !== "function") return false;

    const auditEntry = {
      adminUid,
      action: String(action),
      targetType: String(targetType || "general"),
      targetId: String(targetId || "unknown"),
      result: String(result),
      details: typeof details === "object" && details !== null ? details : {},
      timestamp: typeof methods.serverTimestamp === "function" ? methods.serverTimestamp() : new Date().toISOString()
    };

    const auditCollection = methods.collection(db, "auditLogs");
    await methods.addDoc(auditCollection, auditEntry);
    adminListCache.delete("auditLogs");
    adminListInflight.delete("auditLogs");
    return true;
  } catch (err) {
    console.warn("[JKFixHub Security] Audit log recording failed:", err?.message || err);
    return false;
  }
}

// In-memory session cache for overview stats and admin collection lists (Spark quota protection)
let cachedOverviewStats = null;
let statsCachedAt = 0;
const STATS_CACHE_TTL_MS = 30000;
const ADMIN_LIST_CACHE_TTL_MS = 30000;
const ADMIN_LIST_FETCH_LIMIT = 100;
const ADMIN_LOG_FETCH_LIMIT = 200;
const PUBLIC_WORKERS_DEFAULT_PAGE_SIZE = 20;
const PUBLIC_WORKERS_MAX_PAGE_SIZE = 50;
const REVIEWS_DEFAULT_PAGE_SIZE = 10;
const REVIEWS_MAX_PAGE_SIZE = 50;
const REQUESTS_FETCH_LIMIT = 50;
let inflightStatsPromise = null;
let adminCacheGeneration = 0;
const adminListCache = new Map();
const adminListInflight = new Map();
const customerRequestsInFlight = new Map();
const workerRequestsInFlight = new Map();

function getSessionScopedAdminUid() {
  if (!adminSessionProvider || typeof adminSessionProvider !== "function") return null;
  const s = adminSessionProvider();
  return s && typeof s.uid === "string" && s.role === "admin" && s.active === true ? s.uid : null;
}

export function invalidateAdminStatsCache() {
  adminCacheGeneration += 1;
  cachedOverviewStats = null;
  statsCachedAt = 0;
  inflightStatsPromise = null;
  adminListCache.clear();
  adminListInflight.clear();
}

/**
 * Clears ALL session-scoped private caches, in-flight request deduplication maps,
 * review/discovery caches, and active Firestore listeners.
 * Call on logout or account switch so private data never leaks across accounts.
 */
export function clearSessionScopedCaches() {
  invalidateAdminStatsCache();
  invalidatePublicWorkersCache();
  invalidateWorkerReviewsCache();
  customerRequestsInFlight.clear();
  workerRequestsInFlight.clear();
  clearCachedBadgeStatus();
  unsubscribeAllFirestoreListeners();
}

function cloneAdminList(list) {
  if (!Array.isArray(list)) return [];
  return list.map((item) => (item && typeof item === "object" ? { ...item } : item));
}

/**
 * Shared short-TTL cache + in-flight promise deduplication for admin list getters.
 * Prevents duplicate full-collection scans when switching between Admin tabs and Analytics.
 * Returning null from loaderFn indicates an unavailable/failed read and is not cached.
 */
async function runCachedAdminListFetch(cacheKey, loaderFn, options = {}) {
  const adminUid = getSessionScopedAdminUid();
  if (!adminUid) return [];
  const scopedKey = `${adminUid}:${cacheKey}`;

  const forceRefresh = Boolean(options?.forceRefresh);
  const now = Date.now();

  if (!forceRefresh) {
    const cached = adminListCache.get(scopedKey);
    if (
      cached &&
      cached.generation === adminCacheGeneration &&
      now - cached.fetchedAt < ADMIN_LIST_CACHE_TTL_MS
    ) {
      return cloneAdminList(cached.items);
    }

    const inflight = adminListInflight.get(scopedKey);
    if (inflight && inflight.generation === adminCacheGeneration) {
      const shared = await inflight.promise;
      return cloneAdminList(shared);
    }
  }

  const startGeneration = adminCacheGeneration;
  const promise = (async () => {
    const result = await loaderFn();
    if (!Array.isArray(result)) return [];
    if (startGeneration === adminCacheGeneration && getSessionScopedAdminUid() === adminUid) {
      adminListCache.set(scopedKey, {
        items: result,
        fetchedAt: Date.now(),
        generation: startGeneration
      });
    }
    return result;
  })();

  const inflightEntry = { promise, generation: startGeneration };
  adminListInflight.set(scopedKey, inflightEntry);

  try {
    const resolved = await promise;
    return cloneAdminList(resolved);
  } finally {
    if (adminListInflight.get(scopedKey) === inflightEntry) {
      adminListInflight.delete(scopedKey);
    }
  }
}

/**
 * Executes a bounded newest-first query on append-only log collections,
 * falling back cleanly if timestamp ordering or limit helpers are unavailable.
 */
async function fetchBoundedAdminLogDocs(methods, colRef, maxDocs = ADMIN_LOG_FETCH_LIMIT) {
  if (
    typeof methods.query === "function" &&
    typeof methods.orderBy === "function" &&
    typeof methods.limit === "function"
  ) {
    try {
      const orderedQ = methods.query(colRef, methods.orderBy("timestamp", "desc"), methods.limit(maxDocs));
      return await methods.getDocs(orderedQ);
    } catch (_) {
      // Fallback below if timestamp ordering errors in legacy/mocked environments
    }
  }

  if (typeof methods.query === "function" && typeof methods.limit === "function") {
    try {
      const boundedQ = methods.query(colRef, methods.limit(maxDocs));
      return await methods.getDocs(boundedQ);
    } catch (_) {
      // Fallback below to full collection read (trimmed by caller)
    }
  }

  return await methods.getDocs(colRef);
}

/**
 * Executes a bounded newest-first query on operational admin collections (requests, reports, reviews),
 * falling back cleanly to limit(maxDocs) if orderBy fails on legacy docs missing the field.
 */
async function fetchBoundedCollectionDocs(db, methods, collectionName, orderField = "createdAt", maxDocs = ADMIN_LIST_FETCH_LIMIT) {
  const colRef = methods.collection(db, collectionName);
  if (
    orderField &&
    typeof methods.query === "function" &&
    typeof methods.orderBy === "function" &&
    typeof methods.limit === "function"
  ) {
    try {
      const orderedQ = methods.query(colRef, methods.orderBy(orderField, "desc"), methods.limit(maxDocs));
      return await methods.getDocs(orderedQ);
    } catch (_) {}
  }
  if (typeof methods.query === "function" && typeof methods.limit === "function") {
    try {
      const boundedQ = methods.query(colRef, methods.limit(maxDocs));
      return await methods.getDocs(boundedQ);
    } catch (_) {}
  }
  return await methods.getDocs(colRef);
}

/**
 * Fetches overview metric counts from Firestore collections.
 * @param {object} [options]
 * @param {boolean} [options.forceRefresh=false]
 * @returns {Promise<object>} Live statistics map.
 */
export async function getAdminOverviewStats(options = {}) {
  const stats = {
    totalCustomers: 0,
    suspendedCustomers: 0,
    totalWorkers: 0,
    verifiedWorkers: 0,
    pendingWorkerVerification: 0,
    suspendedWorkers: 0,
    totalRequests: 0,
    pendingRequests: 0,
    acceptedRequests: 0,
    activeRequests: 0,
    completedRequests: 0,
    rejectedRequests: 0,
    cancelledRequests: 0,
    openReports: 0,
    reportedReviews: 0,
    securityEvents: 0
  };

  if (!isSessionAuthorizedAdmin()) {
    return stats;
  }

  const forceRefresh = Boolean(options?.forceRefresh);
  const now = Date.now();
  if (!forceRefresh && cachedOverviewStats && now - statsCachedAt < STATS_CACHE_TTL_MS) {
    return { ...cachedOverviewStats };
  }

  if (!forceRefresh && inflightStatsPromise) {
    return inflightStatsPromise;
  }

  const startGeneration = adminCacheGeneration;
  const statsPromise = (async () => {
    try {
      const { db } = await initializeFirestoreClient();
      const methods = await getFirestoreMethods();
      if (!db || !methods || typeof methods.getDocs !== "function") return stats;

      // Helper for safe query snapshot
      const fetchCount = async (collName, filterField, filterVal) => {
        try {
          let collRef = methods.collection(db, collName);
          let q = collRef;
          if (filterField && filterVal !== undefined && typeof methods.where === "function" && typeof methods.query === "function") {
            q = methods.query(collRef, methods.where(filterField, "==", filterVal));
          }
          const snap = await methods.getDocs(q);
          return snap.size;
        } catch (e) {
          return 0;
        }
      };

      // Workers
      try {
        const workersSnap = await methods.getDocs(methods.collection(db, "workers"));
        stats.totalWorkers = workersSnap.size;
        let pending = 0;
        let verified = 0;
        let suspended = 0;
        workersSnap.forEach((doc) => {
          const d = doc.data();
          const officiallyVerified = isWorkerOfficiallyVerified(d);
          if (d.status === "suspended") suspended++;
          if (officiallyVerified && d.status !== "suspended") verified++;
          if (!officiallyVerified || d.status === "pending") pending++;
        });
        stats.pendingWorkerVerification = pending;
        stats.verifiedWorkers = verified;
        stats.suspendedWorkers = suspended;
      } catch {}

      // Customers (from users collection where role == 'customer')
      try {
        const usersSnap = await methods.getDocs(methods.collection(db, "users"));
        let customers = 0;
        let suspendedCust = 0;
        usersSnap.forEach((doc) => {
          const d = doc.data();
          if (d.role === "customer") {
            customers++;
            if (d.status === "suspended") suspendedCust++;
          }
        });
        stats.totalCustomers = customers;
        stats.suspendedCustomers = suspendedCust;
      } catch {}

      // Requests
      try {
        const reqSnap = await methods.getDocs(methods.collection(db, "requests"));
        stats.totalRequests = reqSnap.size;
        let pending = 0;
        let accepted = 0;
        let completed = 0;
        let rejected = 0;
        let cancelled = 0;
        reqSnap.forEach((doc) => {
          const d = doc.data();
          if (d.status === "Completed") completed++;
          else if (d.status === "Accepted") accepted++;
          else if (d.status === "Pending") pending++;
          else if (d.status === "Rejected") rejected++;
          else if (d.status === "Cancelled") cancelled++;
        });
        stats.pendingRequests = pending;
        stats.acceptedRequests = accepted;
        stats.activeRequests = pending + accepted;
        stats.completedRequests = completed;
        stats.rejectedRequests = rejected;
        stats.cancelledRequests = cancelled;
      } catch {}

      // Reports
      try {
        const repSnap = await methods.getDocs(methods.collection(db, "reports"));
        let open = 0;
        repSnap.forEach((doc) => {
          const d = doc.data();
          if (d.status !== "resolved" && d.status !== "dismissed") open++;
        });
        stats.openReports = open;
      } catch {}

      // Reviews (reported or flagged)
      try {
        const revSnap = await methods.getDocs(methods.collection(db, "reviews"));
        let reported = 0;
        revSnap.forEach((doc) => {
          const d = doc.data();
          if (d.status === "flagged" || d.status === "reported") reported++;
        });
        stats.reportedReviews = reported;
      } catch {}

      // Security Events
      stats.securityEvents = await fetchCount("securityEvents");

      if (startGeneration === adminCacheGeneration) {
        cachedOverviewStats = { ...stats };
        statsCachedAt = Date.now();
      }
      return stats;
    } catch (err) {
      console.warn("[JKFixHub Admin] Could not retrieve overview metrics:", err?.message || err);
      return stats;
    } finally {
      if (inflightStatsPromise === statsPromise) {
        inflightStatsPromise = null;
      }
    }
  })();

  inflightStatsPromise = statsPromise;
  return statsPromise;
}

/**
 * Fetches worker records for administration.
 * @param {object} [options]
 * @param {boolean} [options.forceRefresh=false]
 * @returns {Promise<Array<object>>}
 */
function toMinimalPublicWorkerVerification(wv) {
  const status = typeof wv?.status === "string" && wv.status.trim() ? wv.status.trim() : "Not Verified";
  return {
    status,
    verifiedAt: status === "Verified" ? (wv?.verifiedAt || null) : null
  };
}

export async function getAdminWorkers(options = {}) {
  return runCachedAdminListFetch("workers", async () => {
    try {
      const { db } = await initializeFirestoreClient();
      const methods = await getFirestoreMethods();
      if (!db || !methods || typeof methods.getDocs !== "function") return null;

      const workersCol = methods.collection(db, "workers");
      const workersQuery = (typeof methods.query === "function" && typeof methods.limit === "function")
        ? methods.query(workersCol, methods.limit(ADMIN_LIST_FETCH_LIMIT))
        : workersCol;
      const workersSnap = await methods.getDocs(workersQuery);
      let privateSnap = null;
      try {
        const privCol = methods.collection(db, "adminWorkerPrivate");
        const privQuery = (typeof methods.query === "function" && typeof methods.limit === "function")
          ? methods.query(privCol, methods.limit(ADMIN_LIST_FETCH_LIMIT))
          : privCol;
        privateSnap = await methods.getDocs(privQuery);
      } catch (_) {}

      const privateMap = new Map();
      if (privateSnap && typeof privateSnap.forEach === "function") {
        privateSnap.forEach((pDoc) => {
          const p = typeof pDoc.data === "function" ? pDoc.data() : pDoc.data;
          if (p) privateMap.set(pDoc.id, p);
        });
      }

      const workers = [];
      workersSnap.forEach((doc) => {
        const data = (typeof doc.data === "function" ? doc.data() : doc.data) || {};
        const priv = privateMap.get(doc.id) || {};
        const mergedWvSource = {
          ...data,
          ...(priv.workerVerification ? { workerVerification: priv.workerVerification } : {})
        };
        const wv = normalizeWorkerVerification(mergedWvSource);
        const officiallyVerified = isWorkerOfficiallyVerified(data);
        const rc = typeof data.reviewCount === "number" ? data.reviewCount : 0;
        const parsedRating = Number(data.verifiedWorkAverage ?? data.rating);
        const hasValidRating = rc > 0 && !Number.isNaN(parsedRating) && parsedRating >= 1 && parsedRating <= 5;
        workers.push({
          id: doc.id,
          ...data,
          adminNotes: priv.adminNotes ?? "",
          lastModeratedBy: priv.lastModeratedBy ?? null,
          suspensionReason: priv.suspensionReason ?? "",
          isVerified: officiallyVerified,
          workerVerification: wv,
          status: data.status || (officiallyVerified ? "active" : "pending"),
          rating: hasValidRating ? Math.round(parsedRating * 10) / 10 : null,
          reviewCount: hasValidRating ? rc : 0,
          email: data.email || null,
          phone: data.phone || null
        });
      });

      return workers;
    } catch (err) {
      console.warn("[JKFixHub Admin] Workers fetch failed:", err?.message || err);
      return null;
    }
  }, options);
}

/**
 * Updates worker moderation status or verification with authoritative admin checks,
 * strict privacy data separation (never stores email/phone in /workers), and immutable audit logs.
 *
 * @param {string} workerId
 * @param {object} updates - e.g. { status: "active", isVerified: true }
 * @param {string} adminUid
 * @param {object} [options={}] - Optional reason or adminNotes
 * @returns {Promise<{ success: boolean, error: string|null, previousStatus?: string, newStatus?: string, isVerified?: boolean }>}
 */
export async function updateAdminWorkerStatus(workerId, updates, adminUid, { reason = "", adminNotes = "" } = {}) {
  if (!isSessionAuthorizedAdmin()) {
    return { success: false, error: "Access unavailable. This area is restricted to authorized administrators." };
  }

  if (!workerId || typeof workerId !== "string" || !workerId.trim()) {
    return { success: false, error: "Worker ID is required." };
  }

  if (!updates || typeof updates !== "object" || Array.isArray(updates)) {
    return { success: false, error: "Invalid worker updates payload." };
  }

  const validStatuses = ["pending", "active", "suspended", "rejected"];
  if (updates.status !== undefined && !validStatuses.includes(updates.status)) {
    return { success: false, error: `Invalid worker status '${updates.status}'.` };
  }

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || (typeof methods.updateDoc !== "function" && typeof methods.setDoc !== "function")) {
      return { success: false, error: "Firestore unavailable" };
    }

    const workerRef = methods.doc(db, "workers", String(workerId).trim());

    // Retrieve previous state for accurate audit logging & history preservation
    let previousStatus = "unknown";
    let previousVerified = false;
    let prevDoc = {};
    let existingDoc = false;
    if (typeof methods.getDoc === "function") {
      try {
        const snap = await methods.getDoc(workerRef);
        if (snap && (typeof snap.exists === "function" ? snap.exists() : snap.exists)) {
          existingDoc = true;
          prevDoc = (typeof snap.data === "function" ? snap.data() : snap.data) || {};
          previousStatus = prevDoc.status || "unknown";
          previousVerified = isWorkerOfficiallyVerified(prevDoc);
        }
      } catch (_) {}
    }

    // Strictly enforce privacy data separation: NEVER write private/admin fields to public /workers
    const cleanUpdates = { ...updates };
    const extractedSuspensionReason = typeof cleanUpdates.suspensionReason === "string"
      ? cleanUpdates.suspensionReason.trim()
      : null;
    delete cleanUpdates.email;
    delete cleanUpdates.phone;
    delete cleanUpdates.adminNotes;
    delete cleanUpdates.lastModeratedBy;
    delete cleanUpdates.suspensionReason;
    delete cleanUpdates.suspendedBy;
    delete cleanUpdates.suspendedAt;
    delete cleanUpdates.reactivatedBy;
    delete cleanUpdates.reactivatedAt;
    delete cleanUpdates.rejectedReason;

    // Rejecting a worker must always revoke verification
    if (cleanUpdates.status === "rejected" && cleanUpdates.isVerified === undefined) {
      cleanUpdates.isVerified = false;
    }

    cleanUpdates.updatedAt = new Date().toISOString();

    const note = (adminNotes || reason || "").trim();

    // Load existing admin-only private metadata for history preservation
    const privateRef = methods.doc(db, "adminWorkerPrivate", String(workerId).trim());
    let prevPrivate = {};
    if (typeof methods.getDoc === "function") {
      try {
        const pSnap = await methods.getDoc(privateRef);
        if (pSnap && (typeof pSnap.exists === "function" ? pSnap.exists() : pSnap.exists)) {
          prevPrivate = (typeof pSnap.data === "function" ? pSnap.data() : pSnap.data) || {};
        }
      } catch (_) {}
    }

    // Idempotency guard: if existing worker already matches requested status & isVerified without a new note, avoid duplicate audit logs
    const statusUnchanged = cleanUpdates.status === undefined || cleanUpdates.status === previousStatus;
    const verifiedUnchanged = cleanUpdates.isVerified === undefined || cleanUpdates.isVerified === previousVerified;
    if (existingDoc && statusUnchanged && verifiedUnchanged && !note) {
      return {
        success: true,
        error: null,
        previousStatus,
        newStatus: previousStatus,
        isVerified: previousVerified,
        workerVerification: normalizeWorkerVerification({
          ...prevDoc,
          ...(prevPrivate.workerVerification ? { workerVerification: prevPrivate.workerVerification } : {})
        }),
        alreadyInState: true
      };
    }

    // Determine specific audit action
    let auditAction = "WORKER_STATUS_UPDATED";
    if (cleanUpdates.isVerified === true && (cleanUpdates.status === "active" || cleanUpdates.status === undefined)) {
      auditAction = "WORKER_APPROVED";
    } else if (cleanUpdates.status === "suspended") {
      auditAction = "WORKER_SUSPENDED";
    } else if (cleanUpdates.status === "active") {
      auditAction = "WORKER_RESTORED";
    } else if (cleanUpdates.status === "rejected") {
      auditAction = "WORKER_REJECTED";
    } else if (cleanUpdates.status === "pending") {
      auditAction = "WORKER_PENDING_RESET";
    }

    // Keep full verification history/notes/moderator UIDs ONLY in /adminWorkerPrivate/{workerId}
    let fullInternalWv = null;
    if (cleanUpdates.isVerified !== undefined) {
      const prevNorm = normalizeWorkerVerification({
        ...prevDoc,
        ...(prevPrivate.workerVerification ? { workerVerification: prevPrivate.workerVerification } : {})
      });
      const nowIso = cleanUpdates.updatedAt;
      const nextStatusLabel = cleanUpdates.isVerified
        ? "Verified"
        : cleanUpdates.status === "rejected"
          ? "Rejected"
          : previousVerified
            ? "Revoked"
            : "Pending";
      const verifiedAt = cleanUpdates.isVerified ? (prevNorm.verifiedAt || nowIso) : null;
      fullInternalWv = {
        status: nextStatusLabel,
        verifiedAt,
        verifiedBy: cleanUpdates.isVerified ? (prevNorm.verifiedBy || adminUid) : (prevNorm.verifiedBy || null),
        updatedAt: nowIso,
        updatedBy: adminUid,
        internalNote: note || prevNorm.internalNote || "",
        history: [
          ...(Array.isArray(prevNorm.history) ? prevNorm.history : []),
          {
            previousStatus: prevNorm.status,
            newStatus: nextStatusLabel,
            actionBy: adminUid,
            actionAt: nowIso,
            ...(note ? { note } : {})
          }
        ]
      };
      cleanUpdates.workerVerification = toMinimalPublicWorkerVerification(fullInternalWv);
    }

    if (typeof methods.updateDoc === "function" && existingDoc) {
      await methods.updateDoc(workerRef, cleanUpdates);
    } else if (typeof methods.setDoc === "function") {
      await methods.setDoc(workerRef, cleanUpdates, { merge: true });
    } else if (typeof methods.updateDoc === "function") {
      await methods.updateDoc(workerRef, cleanUpdates);
    }

    // Write admin-only metadata into /adminWorkerPrivate/{workerId}
    if (typeof methods.setDoc === "function") {
      const privatePayload = {
        workerId: String(workerId).trim(),
        lastModeratedBy: adminUid,
        updatedAt: cleanUpdates.updatedAt
      };
      if (note) privatePayload.adminNotes = note;
      if (extractedSuspensionReason !== null) privatePayload.suspensionReason = extractedSuspensionReason;
      if (fullInternalWv) privatePayload.workerVerification = fullInternalWv;
      await methods.setDoc(privateRef, privatePayload, { merge: true });

      // Sync worker-visible suspension reason to private /users/{workerId} ONLY (never internal adminNotes!)
      if (cleanUpdates.status === "suspended" || cleanUpdates.status === "active") {
        const userRef = methods.doc(db, "users", String(workerId).trim());
        const userReason = cleanUpdates.status === "suspended"
          ? (extractedSuspensionReason || (typeof reason === "string" ? reason.trim() : ""))
          : "";
        try {
          await methods.setDoc(userRef, {
            status: cleanUpdates.status,
            suspensionReason: userReason ? userReason.slice(0, 400) : null,
            updatedAt: cleanUpdates.updatedAt
          }, { merge: true });
        } catch (_) {}
      }
    }

    // Keep public non-PII /verifiedBadges/{workerId} strictly synchronized
    if (cleanUpdates.isVerified !== undefined) {
      const wUid = String(workerId).trim();
      const badgeRef = methods.doc(db, "verifiedBadges", wUid);
      if (cleanUpdates.isVerified === true && typeof methods.setDoc === "function") {
        const badgeDoc = {
          uid: wUid,
          role: "worker",
          badgeType: "verified_professional",
          verified: true,
          verifiedAt: cleanUpdates.workerVerification?.verifiedAt || cleanUpdates.updatedAt,
          updatedAt: cleanUpdates.updatedAt
        };
        try {
          await methods.setDoc(badgeRef, badgeDoc);
          setCachedBadgeStatus(wUid, badgeDoc);
        } catch {}
      } else if (cleanUpdates.isVerified === false) {
        setCachedBadgeStatus(wUid, null);
        if (typeof methods.deleteDoc === "function") {
          try {
            await methods.deleteDoc(badgeRef);
          } catch {}
        }
      }
    }

    await recordAdminAuditLog({
      adminUid,
      action: auditAction,
      targetType: "worker",
      targetId: String(workerId).trim(),
      result: "success",
      details: {
        previousStatus,
        previousVerified,
        newStatus: cleanUpdates.status ?? previousStatus,
        newVerified: cleanUpdates.isVerified ?? previousVerified,
        reason: note || "Administrative moderation"
      }
    });

    invalidateAdminStatsCache();
    return {
      success: true,
      error: null,
      previousStatus,
      newStatus: cleanUpdates.status ?? previousStatus,
      isVerified: cleanUpdates.isVerified ?? previousVerified,
      workerVerification: fullInternalWv || normalizeWorkerVerification(prevDoc)
    };
  } catch (err) {
    console.error("[JKFixHub Admin] Worker status update failed:", err?.message || err);
    return { success: false, error: err?.message || "Failed to update worker status." };
  }
}

/**
 * Fetches customer profiles for administration.
 * @param {object} [options]
 * @param {boolean} [options.forceRefresh=false]
 * @returns {Promise<Array<object>>}
 */
export async function getAdminCustomers(options = {}) {
  return runCachedAdminListFetch("customers", async () => {
    try {
      const { db } = await initializeFirestoreClient();
      const methods = await getFirestoreMethods();
      if (!db || !methods || typeof methods.getDocs !== "function") return null;

      const usersCol = methods.collection(db, "users");
      const usersQuery = (typeof methods.query === "function" && typeof methods.where === "function" && typeof methods.limit === "function")
        ? methods.query(usersCol, methods.where("role", "==", "customer"), methods.limit(ADMIN_LIST_FETCH_LIMIT))
        : (typeof methods.query === "function" && typeof methods.limit === "function")
          ? methods.query(usersCol, methods.limit(ADMIN_LIST_FETCH_LIMIT))
          : usersCol;
      const snap = await methods.getDocs(usersQuery);
      const customers = [];
      snap.forEach((doc) => {
        const data = doc.data();
        if (data.role === "customer") {
          const cv = normalizeCustomerVerification(data);
          customers.push({
            id: doc.id,
            uid: data.uid || doc.id,
            name: data.name || "Customer",
            email: data.email || null,
            phone: data.phone || null,
            emailVerified: Boolean(data.emailVerified),
            district: data.district || null,
            status: data.status || "active",
            isVerified: cv.status === "Verified",
            customerVerification: cv,
            suspensionReason: data.suspensionReason || null,
            suspendedAt: data.suspendedAt || null,
            suspendedBy: data.suspendedBy || null,
            createdAt: data.createdAt || null
          });
        }
      });
      return customers;
    } catch (err) {
      console.warn("[JKFixHub Admin] Customers fetch failed:", err?.message || err);
      return null;
    }
  }, options);
}

let activeAdminCustomersUnsub = null;

/**
 * Subscribes to real-time customer account updates for administration via /users collection.
 *
 * @param {Function} onUpdate - Callback with Array of customer objects.
 * @param {Function} [onError] - Callback on error.
 * @returns {Promise<Function>} Unsubscribe function.
 */
export async function subscribeToAdminCustomers(onUpdate, onError) {
  if (typeof onUpdate !== "function") return () => {};
  if (!isSessionAuthorizedAdmin()) {
    if (typeof onError === "function") onError(new Error("Unauthorized admin access."));
    return () => {};
  }

  if (typeof activeAdminCustomersUnsub === "function") {
    try { activeAdminCustomersUnsub(); } catch (_) {}
    activeAdminCustomersUnsub = null;
  }

  let isCleanedUp = false;
  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.collection !== "function" || typeof methods.onSnapshot !== "function") {
      return () => {};
    }

    const usersCol = methods.collection(db, "users");
    const actualUnsubscribe = methods.onSnapshot(
      usersCol,
      (snapshot) => {
        if (isCleanedUp || !snapshot) return;
        const customers = [];
        if (typeof snapshot.forEach === "function") {
          snapshot.forEach((doc) => {
            const data = typeof doc.data === "function" ? doc.data() : doc;
            if (data && data.role === "customer") {
              const cv = normalizeCustomerVerification(data);
              customers.push({
                id: doc.id,
                uid: data.uid || doc.id,
                name: data.name || "Customer",
                email: data.email || null,
                phone: data.phone || null,
                emailVerified: Boolean(data.emailVerified),
                district: data.district || null,
                status: data.status || "active",
                isVerified: cv.status === "Verified",
                customerVerification: cv,
                suspensionReason: data.suspensionReason || null,
                suspendedAt: data.suspendedAt || null,
                suspendedBy: data.suspendedBy || null,
                createdAt: data.createdAt || null
              });
            }
          });
        }
        onUpdate(customers);
      },
      (err) => {
        if (!isCleanedUp) {
          console.warn("[JKFixHub Admin] Customer realtime listener notice:", err?.message || err);
          if (typeof onError === "function") onError(err);
        }
      }
    );

    const unsub = () => {
      isCleanedUp = true;
      if (activeAdminCustomersUnsub === unsub) {
        activeAdminCustomersUnsub = null;
      }
      if (typeof actualUnsubscribe === "function") {
        try { actualUnsubscribe(); } catch (_) {}
      }
    };

    activeAdminCustomersUnsub = unsub;
    return unsub;
  } catch (err) {
    console.warn("[JKFixHub Admin] Failed to subscribe to customers:", err?.message || err);
    if (typeof onError === "function") onError(err);
    return () => {};
  }
}

/**
 * Fetches service requests for administration.
 * @param {object} [options]
 * @param {boolean} [options.forceRefresh=false]
 * @returns {Promise<Array<object>>}
 */
export async function getAdminRequests(options = {}) {
  return runCachedAdminListFetch("requests", async () => {
    try {
      const { db } = await initializeFirestoreClient();
      const methods = await getFirestoreMethods();
      if (!db || !methods || typeof methods.getDocs !== "function") return null;

      const snap = await fetchBoundedCollectionDocs(db, methods, "requests", "createdAt", ADMIN_LIST_FETCH_LIMIT);
      const requests = [];
      snap.forEach((doc) => {
        const data = typeof doc.data === "function" ? doc.data() : doc.data;
        requests.push({ id: doc.id, ...data });
      });
      return requests;
    } catch (err) {
      console.warn("[JKFixHub Admin] Requests fetch failed:", err?.message || err);
      return null;
    }
  }, options);
}

/**
 * Administratively moderates or updates a service request lifecycle status.
 *
 * @param {string} requestId - Target request document ID.
 * @param {string} newStatus - "Pending" | "Accepted" | "Completed" | "Cancelled" | "Rejected"
 * @param {string} adminUid - Authenticated administrator UID.
 * @param {object} [options={}] - Optional reason or adminNotes.
 * @returns {Promise<{ success: boolean, error: string|null, previousStatus?: string, newStatus?: string }>}
 */
export async function updateAdminRequestStatus(requestId, newStatus, adminUid, { reason = "", adminNotes = "" } = {}) {
  if (!isSessionAuthorizedAdmin()) {
    return { success: false, error: "Access unavailable. This area is restricted to authorized administrators." };
  }

  const validStatuses = ["Pending", "Accepted", "Completed", "Cancelled", "Rejected"];
  if (!requestId || !newStatus || !validStatuses.includes(newStatus)) {
    return { success: false, error: `Invalid request status '${newStatus}'.` };
  }

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.doc !== "function" || typeof methods.updateDoc !== "function") {
      return { success: false, error: "Firestore client unavailable." };
    }

    const requestRef = methods.doc(db, "requests", String(requestId));

    let previousStatus = "Unknown";
    let customerId = null;
    let workerUid = null;
    if (typeof methods.getDoc === "function") {
      try {
        const snap = await methods.getDoc(requestRef);
        if (snap && (typeof snap.exists === "function" ? snap.exists() : snap.exists)) {
          const data = (typeof snap.data === "function" ? snap.data() : snap.data) || {};
          previousStatus = data.status || "Unknown";
          customerId = data.customerId || null;
          workerUid = data.workerUid || null;
        }
      } catch (_) {}
    }

    const updates = {
      status: newStatus,
      updatedAt: new Date().toISOString(),
      lastModeratedBy: adminUid
    };

    const note = (adminNotes || reason || "").trim();
    if (note) {
      updates.adminNotes = note;
    }

    await methods.updateDoc(requestRef, updates);

    await recordAdminAuditLog({
      adminUid,
      action: `REQUEST_${newStatus.toUpperCase()}`,
      targetType: "request",
      targetId: String(requestId),
      result: "success",
      details: {
        previousStatus,
        newStatus,
        reason: note || "Administrative moderation",
        customerId,
        workerUid
      }
    });

    invalidateAdminStatsCache();
    return { success: true, error: null, previousStatus, newStatus };
  } catch (err) {
    console.error("[JKFixHub Admin] Request moderation failed:", err?.message || err);
    return { success: false, error: err?.message || "Failed to update service request status." };
  }
}


/**
 * Fetches Trust & Safety reports.
 * @param {object} [options]
 * @param {boolean} [options.forceRefresh=false]
 * @returns {Promise<Array<object>>}
 */
export async function getAdminReports(options = {}) {
  return runCachedAdminListFetch("reports", async () => {
    try {
      const { db } = await initializeFirestoreClient();
      const methods = await getFirestoreMethods();
      if (!db || !methods || typeof methods.getDocs !== "function") return null;

      const snap = await fetchBoundedCollectionDocs(db, methods, "reports", "createdAt", ADMIN_LIST_FETCH_LIMIT);
      const reports = [];
      snap.forEach((doc) => {
        reports.push({ id: doc.id, ...doc.data() });
      });
      return reports;
    } catch (err) {
      console.warn("[JKFixHub Admin] Reports fetch failed:", err?.message || err);
      return null;
    }
  }, options);
}

/**
 * Updates status of a Trust & Safety report.
 * @param {string} reportId
 * @param {string} status - "under_review" | "resolved" | "dismissed"
 * @param {string} adminUid
 * @returns {Promise<{ success: boolean, error: string|null }>}
 */
export async function updateAdminReportStatus(reportId, status, adminUid, note = "") {
  if (!isSessionAuthorizedAdmin()) {
    return { success: false, error: "Access unavailable. This area is restricted to authorized administrators." };
  }

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.updateDoc !== "function") {
      return { success: false, error: "Firestore unavailable" };
    }

    const reportRef = methods.doc(db, "reports", String(reportId));
    let previousStatus = "open";
    const nowIso = new Date().toISOString();
    let prevHistory = [];
    if (typeof methods.getDoc === "function") {
      try {
        const snap = await methods.getDoc(reportRef);
        if (snap.exists()) {
          const d = snap.data() || {};
          previousStatus = d.status || "open";
          if (Array.isArray(d.caseHistory)) prevHistory = d.caseHistory;
        }
      } catch {}
    }

    const cleanNote = note ? String(note).trim().slice(0, 500) : "";

    // Public/reporter-readable /reports/{reportId} gets status & timestamp ONLY (zero internal notes/caseHistory!)
    await methods.updateDoc(reportRef, {
      status,
      resolvedAt: nowIso,
      resolvedBy: adminUid
    });

    // Internal moderation notes & caseHistory live strictly in admin-only /adminReportPrivate/{reportId}
    if (typeof methods.setDoc === "function") {
      const privRef = methods.doc(db, "adminReportPrivate", String(reportId));
      let prevHistory = [];
      if (typeof methods.getDoc === "function") {
        try {
          const ps = await methods.getDoc(privRef);
          if (ps.exists() && Array.isArray(ps.data()?.caseHistory)) prevHistory = ps.data().caseHistory;
        } catch (_) {}
      }
      const nextCaseHistory = [
        ...prevHistory,
        { previousStatus, newStatus: status, by: adminUid, at: nowIso, ...(cleanNote ? { note: cleanNote } : {}) }
      ];
      await methods.setDoc(privRef, {
        reportId: String(reportId),
        lastStatus: status,
        updatedAt: nowIso,
        updatedBy: adminUid,
        ...(cleanNote ? { internalNote: cleanNote } : {}),
        caseHistory: nextCaseHistory
      }, { merge: true });
    }

    await recordAdminAuditLog({
      adminUid,
      action: "REPORT_STATUS_UPDATED",
      targetType: "report",
      targetId: reportId,
      result: "success",
      details: {
        previousStatus,
        newStatus: status,
        ...(note ? { note: String(note).slice(0, 500) } : {})
      }
    });

    invalidateAdminStatsCache();
    return { success: true, error: null };
  } catch (err) {
    console.error("[JKFixHub Admin] Report update failed:", err?.message || err);
    return { success: false, error: "Failed to update report status." };
  }
}

/**
 * Fetches reviews for moderation.
 * @param {object} [options]
 * @param {boolean} [options.forceRefresh=false]
 * @returns {Promise<Array<object>>}
 */
export async function getAdminReviews(options = {}) {
  return runCachedAdminListFetch("reviews", async () => {
    try {
      const { db } = await initializeFirestoreClient();
      const methods = await getFirestoreMethods();
      if (!db || !methods || typeof methods.getDocs !== "function") return null;

      const snap = await fetchBoundedCollectionDocs(db, methods, "reviews", "createdAt", ADMIN_LIST_FETCH_LIMIT);
      const reviews = [];
      snap.forEach((doc) => {
        reviews.push({ id: doc.id, ...doc.data() });
      });
      return reviews;
    } catch (err) {
      console.warn("[JKFixHub Admin] Reviews fetch failed:", err?.message || err);
      return null;
    }
  }, options);
}

/**
 * Moderates review status.
 * @param {string} reviewId
 * @param {string} status - "published" | "hidden" | "flagged"
 * @param {string} adminUid
 * @returns {Promise<{ success: boolean, error: string|null }>}
 */
/**
 * Authoritatively recalculates a worker's rating & reviewCount from published reviews
 * and updates /workers/{workerId} (admin-only write enforced by firestore.rules).
 */
export async function recalculateWorkerRatingInFirestore(workerId) {
  if (!workerId || !isSessionAuthorizedAdmin()) return null;
  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.doc !== "function" || typeof methods.updateDoc !== "function") {
      return null;
    }

    const publishedReviews = await getWorkerFirestoreReviews(workerId);
    const summaries = aggregatePublishedReviewsByWorker(publishedReviews);
    const agg = summaries.get(String(workerId)) || {
      rating: null,
      reviewCount: 0,
      verifiedWorkCount: 0,
      verifiedWorkAverage: null,
      unverifiedCount: 0,
      distribution: { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 }
    };

    const workerRef = methods.doc(db, "workers", String(workerId));
    await methods.updateDoc(workerRef, {
      rating: agg.rating,
      reviewCount: agg.reviewCount,
      verifiedWorkCount: agg.verifiedWorkCount,
      verifiedWorkAverage: agg.verifiedWorkAverage,
      unverifiedCount: agg.unverifiedCount,
      ratingDistribution: agg.distribution,
      ratingUpdatedAt: new Date().toISOString()
    });
    return agg;
  } catch (err) {
    console.warn("[JKFixHub Admin] Worker rating sync notice:", err?.message || err);
    return null;
  }
}

export async function updateAdminReviewStatus(reviewId, status, adminUid, note = "") {
  if (!isSessionAuthorizedAdmin()) {
    return { success: false, error: "Access unavailable. This area is restricted to authorized administrators." };
  }

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.updateDoc !== "function") {
      return { success: false, error: "Firestore unavailable" };
    }

    const reviewRef = methods.doc(db, "reviews", String(reviewId));
    let previousStatus = "published";
    let prevData = null;
    if (typeof methods.getDoc === "function") {
      try {
        const snap = await methods.getDoc(reviewRef);
        if (snap.exists()) {
          prevData = snap.data() || {};
          previousStatus = prevData.status || "published";
        }
      } catch {}
    }

    const cleanNote = String(note || "").trim().slice(0, 500);
    if (prevData && previousStatus === status && !cleanNote) {
      return { success: true, error: null, alreadyInState: true };
    }

    const nowIso = new Date().toISOString();
    const prevHistory = Array.isArray(prevData?.moderationHistory) ? prevData.moderationHistory : [];
    const nextHistory = [
      ...prevHistory,
      {
        previousStatus,
        newStatus: status,
        moderatedBy: adminUid,
        moderatedAt: nowIso,
        ...(cleanNote ? { note: cleanNote } : {})
      }
    ];

    await methods.updateDoc(reviewRef, {
      status,
      moderatedAt: nowIso,
      moderatedBy: adminUid,
      moderationHistory: nextHistory,
      ...(cleanNote ? { moderationNote: cleanNote } : {}),
      updatedAt: nowIso
    });

    const workerUid = prevData?.workerUid || (prevData?.workerId != null ? String(prevData.workerId) : null);
    invalidatePublicWorkersCache();
    invalidateWorkerReviewsCache(workerUid);
    const updatedRating = workerUid ? await recalculateWorkerRatingInFirestore(workerUid) : null;

    await recordAdminAuditLog({
      adminUid,
      action: "REVIEW_MODERATED",
      targetType: "review",
      targetId: reviewId,
      result: "success",
      details: {
        previousStatus,
        newStatus: status,
        ...(workerUid ? { workerUid } : {}),
        ...(updatedRating ? { newWorkerRating: updatedRating.rating, newReviewCount: updatedRating.reviewCount } : {}),
        ...(cleanNote ? { note: cleanNote } : {})
      }
    });

    invalidateAdminStatsCache();
    return { success: true, error: null, updatedRating, moderationHistory: nextHistory };
  } catch (err) {
    console.error("[JKFixHub Admin] Review moderation failed:", err?.message || err);
    return { success: false, error: "Failed to moderate review." };
  }
}

function getTimestampMillis(v) {
  if (!v) return 0;
  if (typeof v.toMillis === "function") {
    try {
      return v.toMillis();
    } catch {
      // Fall through
    }
  }
  if (typeof v.toDate === "function") {
    try {
      const d = v.toDate();
      return isNaN(d.getTime()) ? 0 : d.getTime();
    } catch {
      // Fall through
    }
  }
  if (typeof v.seconds === "number") {
    return v.seconds * 1000 + Math.floor((v.nanoseconds || 0) / 1e6);
  }
  if (typeof v._seconds === "number") {
    return v._seconds * 1000 + Math.floor((v._nanoseconds || 0) / 1e6);
  }
  if (v instanceof Date) {
    return isNaN(v.getTime()) ? 0 : v.getTime();
  }
  if (typeof v === "number" && !isNaN(v)) {
    return v < 1e11 ? v * 1000 : v;
  }
  if (typeof v === "string") {
    const t = new Date(v).getTime();
    return isNaN(t) ? 0 : t;
  }
  return 0;
}

/**
 * Fetches security events in chronological order (newest first).
 * @returns {Promise<Array<object>>}
 */
/**
 * Fetches bounded recent security event records (newest first, up to 200).
 * @param {object} [options]
 * @param {boolean} [options.forceRefresh=false]
 * @returns {Promise<Array<object>>}
 */
export async function getAdminSecurityEvents(options = {}) {
  return runCachedAdminListFetch("securityEvents", async () => {
    try {
      const { db } = await initializeFirestoreClient();
      const methods = await getFirestoreMethods();
      if (!db || !methods || typeof methods.getDocs !== "function") return null;

      const snap = await fetchBoundedAdminLogDocs(
        methods,
        methods.collection(db, "securityEvents"),
        ADMIN_LOG_FETCH_LIMIT
      );
      const events = [];
      snap.forEach((doc) => {
        events.push({ id: doc.id, ...doc.data() });
      });
      // Sort newest first
      events.sort((a, b) => getTimestampMillis(b.timestamp) - getTimestampMillis(a.timestamp));
      return events.slice(0, ADMIN_LOG_FETCH_LIMIT);
    } catch (err) {
      console.warn("[JKFixHub Admin] Security events fetch failed:", err?.message || err);
      return null;
    }
  }, options);
}

/**
 * Fetches bounded recent audit log records in chronological order (newest first, up to 200).
 * @param {object} [options]
 * @param {boolean} [options.forceRefresh=false]
 * @returns {Promise<Array<object>>}
 */
export async function getAdminAuditLogs(options = {}) {
  return runCachedAdminListFetch("auditLogs", async () => {
    try {
      const { db } = await initializeFirestoreClient();
      const methods = await getFirestoreMethods();
      if (!db || !methods || typeof methods.getDocs !== "function") return null;

      const snap = await fetchBoundedAdminLogDocs(
        methods,
        methods.collection(db, "auditLogs"),
        ADMIN_LOG_FETCH_LIMIT
      );
      const logs = [];
      snap.forEach((doc) => {
        logs.push({ id: doc.id, ...doc.data() });
      });
      // Sort newest first
      logs.sort((a, b) => getTimestampMillis(b.timestamp) - getTimestampMillis(a.timestamp));
      return logs.slice(0, ADMIN_LOG_FETCH_LIMIT);
    } catch (err) {
      console.warn("[JKFixHub Admin] Audit logs fetch failed:", err?.message || err);
      return null;
    }
  }, options);
}

/**
 * Suspends or reactivates a customer account in /users/{customerId}.
 * Preserves all historical records and logs an immutable audit entry.
 */
export async function updateAdminCustomerStatus(customerId, status, adminUid, reason = "") {
  if (!isSessionAuthorizedAdmin()) {
    return { success: false, error: "Access unavailable. This area is restricted to authorized administrators." };
  }
  if (!customerId || typeof customerId !== "string" || !customerId.trim()) {
    return { success: false, error: "Customer ID is required." };
  }
  if (status !== "active" && status !== "suspended") {
    return { success: false, error: "Invalid customer account status." };
  }

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || (typeof methods.updateDoc !== "function" && typeof methods.setDoc !== "function")) {
      return { success: false, error: "Firestore unavailable." };
    }

    const userRef = methods.doc(db, "users", customerId.trim());
    let previousStatus = "active";
    if (typeof methods.getDoc === "function") {
      try {
        const snap = await methods.getDoc(userRef);
        if (snap && (typeof snap.exists === "function" ? snap.exists() : snap.exists)) {
          const data = typeof snap.data === "function" ? snap.data() : snap.data;
          previousStatus = data?.status || "active";
        }
      } catch (_) {}
    }

    const cleanReason = String(reason || "").trim().slice(0, 500);

    // Idempotency guard: avoid overwriting suspendedAt or creating duplicate audit entries
    if (previousStatus === status) {
      return { success: true, error: null, previousStatus, newStatus: status, alreadyInState: true };
    }

    const nowIso = new Date().toISOString();
    const updates = {
      status,
      updatedAt: nowIso,
      lastModeratedBy: adminUid
    };

    if (status === "suspended") {
      updates.suspensionReason = cleanReason || "Suspended by platform administration.";
      updates.suspendedAt = nowIso;
      updates.suspendedBy = adminUid;
    } else {
      updates.suspensionReason = null;
      updates.reactivatedAt = nowIso;
      updates.reactivatedBy = adminUid;
    }

    if (typeof methods.updateDoc === "function") {
      await methods.updateDoc(userRef, updates);
    } else {
      await methods.setDoc(userRef, updates, { merge: true });
    }

    await recordAdminAuditLog({
      adminUid,
      action: status === "suspended" ? "CUSTOMER_SUSPENDED" : "CUSTOMER_REACTIVATED",
      targetType: "customer",
      targetId: customerId.trim(),
      result: "success",
      details: {
        previousStatus,
        newStatus: status,
        reason: cleanReason || (status === "suspended" ? "Administrative suspension" : "Account reactivated")
      }
    });

    invalidateAdminStatsCache();
    return { success: true, error: null, previousStatus, newStatus: status };
  } catch (err) {
    console.error("[JKFixHub Admin] Customer status update failed:", err?.message || err);
    return { success: false, error: err?.message || "Failed to update customer status." };
  }
}

/**
 * Admin: Manually verify, reject, revoke, or annotate a customer's official verification status.
 * Synchronizes minimal non-PII /verifiedBadges/{uid} and logs an immutable audit event.
 * Never stores sensitive ID documents or government ID numbers.
 */
export async function updateAdminCustomerVerification(
  customerId,
  status,
  adminUid,
  { internalNote = "", rejectionReason = "" } = {}
) {
  if (!isSessionAuthorizedAdmin()) {
    return { success: false, error: "Access unavailable. This area is restricted to authorized administrators." };
  }
  if (!customerId || typeof customerId !== "string" || !customerId.trim()) {
    return { success: false, error: "Invalid customer identifier." };
  }
  if (!VERIFICATION_STATUSES.includes(status)) {
    return { success: false, error: `Invalid verification status. Allowed: ${VERIFICATION_STATUSES.join(", ")}.` };
  }

  const cleanNote = String(internalNote || "").trim().slice(0, 500);
  const cleanReason = String(rejectionReason || "").trim().slice(0, 500);
  if (status === "Rejected" && !cleanReason && !cleanNote) {
    return { success: false, error: "An internal reason is required when rejecting verification." };
  }

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.doc !== "function") {
      return { success: false, error: "Firestore database unavailable." };
    }

    const uid = customerId.trim();
    const userRef = methods.doc(db, "users", uid);
    let prevDoc = {};
    if (typeof methods.getDoc === "function") {
      try {
        const snap = await methods.getDoc(userRef);
        if (snap && snap.exists()) prevDoc = snap.data() || {};
      } catch {}
    }

    const prevNorm = normalizeCustomerVerification(prevDoc);
    const previousStatus = prevNorm.status;
    const nowIso = new Date().toISOString();
    const nextHistory = [
      ...(Array.isArray(prevNorm.history) ? prevNorm.history : []),
      {
        previousStatus,
        newStatus: status,
        actionBy: adminUid,
        actionAt: nowIso,
        ...(cleanNote ? { note: cleanNote } : {}),
        ...(cleanReason ? { reason: cleanReason } : {})
      }
    ];

    const isNowVerified = status === "Verified";
    const nextCv = {
      status,
      verifiedAt: isNowVerified ? nowIso : null,
      verifiedBy: isNowVerified ? adminUid : prevNorm.verifiedBy,
      updatedAt: nowIso,
      updatedBy: adminUid,
      internalNote: cleanNote || prevNorm.internalNote || "",
      rejectionReason: status === "Rejected" ? (cleanReason || cleanNote) : null,
      history: nextHistory
    };

    const userUpdates = {
      isVerified: isNowVerified,
      customerVerification: nextCv,
      updatedAt: nowIso,
      lastModeratedBy: adminUid
    };

    if (typeof methods.updateDoc === "function") {
      await methods.updateDoc(userRef, userUpdates);
    } else {
      await methods.setDoc(userRef, userUpdates, { merge: true });
    }

    // Sync public non-PII /verifiedBadges/{uid}
    const badgeRef = methods.doc(db, "verifiedBadges", uid);
    if (isNowVerified && typeof methods.setDoc === "function") {
      const badgeDoc = {
        uid,
        role: "customer",
        badgeType: "verified_customer",
        verified: true,
        verifiedAt: nowIso,
        updatedAt: nowIso
      };
      await methods.setDoc(badgeRef, badgeDoc);
      setCachedBadgeStatus(uid, badgeDoc);
    } else {
      setCachedBadgeStatus(uid, null);
      if (typeof methods.deleteDoc === "function") {
        try {
          await methods.deleteDoc(badgeRef);
        } catch {}
      } else if (typeof methods.setDoc === "function") {
        try {
          await methods.setDoc(badgeRef, { uid, role: "customer", badgeType: "verified_customer", verified: false, updatedAt: nowIso });
        } catch {}
      }
    }

    const auditAction = status === "Verified"
      ? "CUSTOMER_VERIFICATION_GRANTED"
      : status === "Revoked"
        ? "CUSTOMER_VERIFICATION_REVOKED"
        : status === "Rejected"
          ? "CUSTOMER_VERIFICATION_REJECTED"
          : "CUSTOMER_VERIFICATION_UPDATED";

    await recordAdminAuditLog({
      adminUid,
      action: auditAction,
      targetType: "customer",
      targetId: uid,
      result: "success",
      details: {
        previousStatus,
        newStatus: status,
        ...(cleanNote ? { note: cleanNote } : {}),
        ...(cleanReason ? { reason: cleanReason } : {})
      }
    });

    invalidateAdminStatsCache();
    return { success: true, error: null, previousStatus, newStatus: status, customerVerification: nextCv };
  } catch (err) {
    console.error("[JKFixHub Admin] Customer verification update failed:", err?.message || err);
    return { success: false, error: err?.message || "Failed to update customer verification." };
  }
}

/**
 * Admin: Grant, reject, or revoke official JKFixHub Verified Professional badge for a worker.
 * Synchronizes /workers/{uid} + minimal non-PII /verifiedBadges/{uid} + immutable /auditLogs.
 * Completely independent of any future JKFixHub Pro membership tier.
 */
export async function updateAdminWorkerVerification(
  workerId,
  status,
  adminUid,
  { internalNote = "" } = {}
) {
  if (!isSessionAuthorizedAdmin()) {
    return { success: false, error: "Access unavailable. This area is restricted to authorized administrators." };
  }
  if (!workerId || typeof workerId !== "string" || !workerId.trim()) {
    return { success: false, error: "Invalid worker identifier." };
  }
  if (!VERIFICATION_STATUSES.includes(status)) {
    return { success: false, error: `Invalid verification status. Allowed: ${VERIFICATION_STATUSES.join(", ")}.` };
  }

  const cleanNote = String(internalNote || "").trim().slice(0, 500);

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.doc !== "function") {
      return { success: false, error: "Firestore database unavailable." };
    }

    const uid = workerId.trim();
    const workerRef = methods.doc(db, "workers", uid);
    let prevDoc = {};
    if (typeof methods.getDoc === "function") {
      try {
        const snap = await methods.getDoc(workerRef);
        if (snap && snap.exists()) prevDoc = snap.data() || {};
      } catch {}
    }

    const privateRef = methods.doc(db, "adminWorkerPrivate", uid);
    let prevPrivate = {};
    if (typeof methods.getDoc === "function") {
      try {
        const pSnap = await methods.getDoc(privateRef);
        if (pSnap && (typeof pSnap.exists === "function" ? pSnap.exists() : pSnap.exists)) {
          prevPrivate = (typeof pSnap.data === "function" ? pSnap.data() : pSnap.data) || {};
        }
      } catch (_) {}
    }

    const prevNorm = normalizeWorkerVerification({
      ...prevDoc,
      ...(prevPrivate.workerVerification ? { workerVerification: prevPrivate.workerVerification } : {})
    });
    const previousStatus = prevNorm.status;
    const nowIso = new Date().toISOString();
    const nextHistory = [
      ...(Array.isArray(prevNorm.history) ? prevNorm.history : []),
      {
        previousStatus,
        newStatus: status,
        actionBy: adminUid,
        actionAt: nowIso,
        ...(cleanNote ? { note: cleanNote } : {})
      }
    ];

    const isNowVerified = status === "Verified";
    const verifiedAt = isNowVerified ? nowIso : null;
    const nextWv = {
      status,
      verifiedAt,
      verifiedBy: isNowVerified ? adminUid : prevNorm.verifiedBy,
      updatedAt: nowIso,
      updatedBy: adminUid,
      internalNote: cleanNote || prevNorm.internalNote || "",
      history: nextHistory
    };

    // Public /workers/{uid} stores ONLY minimal verification status + verifiedAt
    const workerUpdates = {
      isVerified: isNowVerified,
      ...(isNowVerified && (!prevDoc.status || prevDoc.status === "pending") ? { status: "active" } : {}),
      workerVerification: toMinimalPublicWorkerVerification(nextWv),
      updatedAt: nowIso
    };

    if (typeof methods.updateDoc === "function") {
      await methods.updateDoc(workerRef, workerUpdates);
    } else {
      await methods.setDoc(workerRef, workerUpdates, { merge: true });
    }

    // Store internal history, staff note & moderator UID strictly in /adminWorkerPrivate/{uid}
    if (typeof methods.setDoc === "function") {
      const privateUpdates = {
        workerId: uid,
        lastModeratedBy: adminUid,
        workerVerification: nextWv,
        updatedAt: nowIso
      };
      if (cleanNote) privateUpdates.adminNotes = cleanNote;
      await methods.setDoc(privateRef, privateUpdates, { merge: true });
    }

    // Sync public non-PII /verifiedBadges/{uid}
    const badgeRef = methods.doc(db, "verifiedBadges", uid);
    if (isNowVerified && typeof methods.setDoc === "function") {
      const badgeDoc = {
        uid,
        role: "worker",
        badgeType: "verified_professional",
        verified: true,
        verifiedAt: nowIso,
        updatedAt: nowIso
      };
      await methods.setDoc(badgeRef, badgeDoc);
      setCachedBadgeStatus(uid, badgeDoc);
    } else {
      setCachedBadgeStatus(uid, null);
      if (typeof methods.deleteDoc === "function") {
        try {
          await methods.deleteDoc(badgeRef);
        } catch {}
      } else if (typeof methods.setDoc === "function") {
        try {
          await methods.setDoc(badgeRef, { uid, role: "worker", badgeType: "verified_professional", verified: false, updatedAt: nowIso });
        } catch {}
      }
    }

    const auditAction = status === "Verified"
      ? "WORKER_BADGE_GRANTED"
      : status === "Revoked"
        ? "WORKER_BADGE_REVOKED"
        : status === "Rejected"
          ? "WORKER_VERIFICATION_REJECTED"
          : "WORKER_VERIFICATION_UPDATED";

    await recordAdminAuditLog({
      adminUid,
      action: auditAction,
      targetType: "worker",
      targetId: uid,
      result: "success",
      details: {
        previousStatus,
        newStatus: status,
        ...(cleanNote ? { note: cleanNote } : {})
      }
    });

    invalidateAdminStatsCache();
    return {
      success: true,
      error: null,
      previousStatus,
      newStatus: status,
      isVerified: isNowVerified,
      workerVerification: nextWv
    };
  } catch (err) {
    console.error("[JKFixHub Admin] Worker verification update failed:", err?.message || err);
    return { success: false, error: err?.message || "Failed to update worker verification." };
  }
}

/**
 * Admin: Safe, idempotent, dry-run-first backfill & reconciliation of public
 * `/verifiedBadges/{uid}` and `/workers/{uid}.workerVerification` for pre-existing verified workers.
 *
 * - Strictly restricted to authorized active admins (`isSessionAuthorizedAdmin()` + Firestore rules).
 * - Defaults to `dryRun: true` (preview only, zero writes).
 * - Only creates public badge docs for active verified workers whose `workerVerification.status` is not revoked/rejected.
 * - Cleans up orphaned `/verifiedBadges/{uid}` for revoked/rejected/deleted/unverified workers and repairs stale `isVerified: true`.
 * - Never writes PII into `/verifiedBadges/{uid}` and logs one immutable audit record when executed (`dryRun: false`).
 */
export async function backfillAdminVerifiedWorkerBadges(adminUid, { dryRun = true } = {}) {
  if (!isSessionAuthorizedAdmin()) {
    return { success: false, error: "Access unavailable. This area is restricted to authorized administrators." };
  }

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.getDocs !== "function" || typeof methods.collection !== "function") {
      return { success: false, error: "Firestore database unavailable." };
    }

    const nowIso = new Date().toISOString();
    const [workersSnap, badgesSnap] = await Promise.all([
      methods.getDocs(methods.collection(db, "workers")),
      methods.getDocs(methods.collection(db, "verifiedBadges"))
    ]);

    const existingBadges = new Map();
    if (badgesSnap && typeof badgesSnap.forEach === "function") {
      badgesSnap.forEach((d) => {
        existingBadges.set(d.id, typeof d.data === "function" ? d.data() : d);
      });
    }

    const summary = {
      dryRun: Boolean(dryRun),
      totalWorkersScanned: 0,
      alreadySynced: 0,
      badgesToCreate: [],
      workerMetaToBackfill: [],
      staleBadgesToDelete: [],
      staleFlagsToRepair: []
    };

    const workersList = [];
    if (workersSnap && typeof workersSnap.forEach === "function") {
      workersSnap.forEach((d) => {
        workersList.push({ id: d.id, data: (typeof d.data === "function" ? d.data() : d) || {} });
      });
    }

    for (const w of workersList) {
      summary.totalWorkersScanned++;
      const uid = w.id;
      const data = w.data;
      const wv = data.workerVerification;
      const hasExplicitWv = Boolean(wv && typeof wv === "object" && typeof wv.status === "string" && wv.status.trim());
      const explicitStatus = hasExplicitWv ? wv.status.trim() : null;
      // NEVER auto-verify legacy docs lacking explicit workerVerification.status === "Verified"
      const isEffectivelyVerified =
        data.status === "active" &&
        isWorkerOfficiallyVerified(data) &&
        hasExplicitWv &&
        explicitStatus === "Verified";

      if (data.status === "active" && data.isVerified === true && !hasExplicitWv) {
        summary.manualReviewRequired = summary.manualReviewRequired || [];
        summary.manualReviewRequired.push(uid);
        continue;
      }

      const badgeDoc = existingBadges.get(uid);
      const hasValidBadge = Boolean(
        badgeDoc &&
        badgeDoc.verified === true &&
        badgeDoc.role === "worker" &&
        badgeDoc.badgeType === "verified_professional" &&
        badgeDoc.uid === uid
      );

      if (isEffectivelyVerified) {
        let mutated = false;
        if (!hasValidBadge) {
          summary.badgesToCreate.push(uid);
          mutated = true;
          if (!dryRun && typeof methods.setDoc === "function") {
            const newBadge = {
              uid,
              role: "worker",
              badgeType: "verified_professional",
              verified: true,
              verifiedAt: wv?.verifiedAt || data.updatedAt || data.createdAt || nowIso,
              updatedAt: nowIso
            };
            await methods.setDoc(methods.doc(db, "verifiedBadges", uid), newBadge);
            setCachedBadgeStatus(uid, newBadge);
          }
        }
        if (!hasExplicitWv) {
          // NEVER auto-verify legacy workers missing explicit workerVerification.status == "Verified"
          summary.manualReviewRequired = summary.manualReviewRequired || [];
          summary.manualReviewRequired.push(uid);
        }
        if (!mutated) summary.alreadySynced++;
      } else {
        let mutated = false;
        const explicitStatus = hasExplicitWv ? wv.status.trim() : null;
        if (data.isVerified === true && (data.status === "deleted" || data.status === "rejected" || (hasExplicitWv && explicitStatus !== "Verified"))) {
          summary.staleFlagsToRepair.push(uid);
          mutated = true;
          if (!dryRun && typeof methods.updateDoc === "function") {
            await methods.updateDoc(methods.doc(db, "workers", uid), {
              isVerified: false,
              updatedAt: nowIso
            });
            if (typeof methods.setDoc === "function") {
              await methods.setDoc(methods.doc(db, "adminWorkerPrivate", uid), {
                workerId: uid,
                lastModeratedBy: adminUid,
                updatedAt: nowIso
              }, { merge: true });
            }
          }
        }
        if (badgeDoc && badgeDoc.role === "worker") {
          summary.staleBadgesToDelete.push(uid);
          mutated = true;
          if (!dryRun) {
            setCachedBadgeStatus(uid, null);
            if (typeof methods.deleteDoc === "function") {
              await methods.deleteDoc(methods.doc(db, "verifiedBadges", uid));
            }
          }
        }
        if (!mutated) summary.alreadySynced++;
      }
    }

    if (!dryRun) {
      await recordAdminAuditLog({
        adminUid,
        action: "WORKER_BADGES_BACKFILL_EXECUTED",
        targetType: "verifiedBadges",
        targetId: "worker_backfill",
        result: "success",
        details: {
          totalWorkersScanned: summary.totalWorkersScanned,
          badgesCreated: summary.badgesToCreate.length,
          workerMetaBackfilled: summary.workerMetaToBackfill.length,
          staleBadgesDeleted: summary.staleBadgesToDelete.length,
          staleFlagsRepaired: summary.staleFlagsToRepair.length
        }
      });
      invalidateAdminStatsCache();
    }

    return { success: true, error: null, ...summary };
  } catch (err) {
    console.error("[JKFixHub Admin] Worker badges backfill failed:", err?.message || err);
    return { success: false, error: err?.message || "Failed to backfill verified worker badges." };
  }
}

/**
 * Loads the canonical platform control configuration (/platformConfig/public) for administration.
 */
export async function getAdminPlatformConfig() {
  if (!isSessionAuthorizedAdmin()) return normalizePlatformConfig(null);

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.doc !== "function" || typeof methods.getDoc !== "function") {
      return normalizePlatformConfig(null);
    }

    const snap = await methods.getDoc(methods.doc(db, "platformConfig", "public"));
    const exists = snap && (typeof snap.exists === "function" ? snap.exists() : Boolean(snap.exists));
    const data = exists ? (typeof snap.data === "function" ? snap.data() : snap.data) : null;
    const normalized = normalizePlatformConfig(data);
    setCachedPlatformConfig(normalized);
    return normalized;
  } catch (err) {
    console.warn("[JKFixHub Admin] Platform config fetch failed:", err?.message || err);
    return normalizePlatformConfig(null);
  }
}

/**
 * Updates /platformConfig/public with validated operational controls and records immutable audit trail.
 */
export async function updateAdminPlatformConfig(patch, adminUid, { actionType = "PLATFORM_CONFIG_UPDATED", summary = "" } = {}) {
  if (!isSessionAuthorizedAdmin()) {
    return { success: false, error: "Access unavailable. This area is restricted to authorized administrators." };
  }
  if (!patch || typeof patch !== "object") {
    return { success: false, error: "Configuration patch is required." };
  }

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.doc !== "function" || typeof methods.setDoc !== "function") {
      return { success: false, error: "Firestore unavailable." };
    }

    const configRef = methods.doc(db, "platformConfig", "public");
    let current = normalizePlatformConfig(null);
    if (typeof methods.getDoc === "function") {
      try {
        const snap = await methods.getDoc(configRef);
        const exists = snap && (typeof snap.exists === "function" ? snap.exists() : Boolean(snap.exists));
        if (exists) {
          current = normalizePlatformConfig(typeof snap.data === "function" ? snap.data() : snap.data);
        }
      } catch (_) {}
    }

    const merged = normalizePlatformConfig({
      ...current,
      ...patch,
      updatedAt: new Date().toISOString()
    });

    // Write ONLY minimal public operational fields (never internal secrets or admin PII)
    const publicPayload = {
      maintenanceMode: merged.maintenanceMode,
      maintenanceMessage: merged.maintenanceMessage,
      maintenanceStart: merged.maintenanceStart,
      maintenanceEnd: merged.maintenanceEnd,
      customerRegistrationEnabled: merged.customerRegistrationEnabled,
      workerRegistrationEnabled: merged.workerRegistrationEnabled,
      newRequestsEnabled: merged.newRequestsEnabled,
      newRequestsPauseMessage: merged.newRequestsPauseMessage,
      publicBannerEnabled: merged.publicBannerEnabled,
      publicBannerMessage: merged.publicBannerMessage,
      publicBannerLinkUrl: merged.publicBannerLinkUrl,
      publicBannerLinkLabel: merged.publicBannerLinkLabel,
      heroHeadline: merged.heroHeadline,
      heroSubtitle: merged.heroSubtitle,
      heroCoverageText: merged.heroCoverageText,
      heroCtaLabel: merged.heroCtaLabel,
      supportEmail: merged.supportEmail,
      supportInstagramUrl: merged.supportInstagramUrl,
      supportWhatsapp: merged.supportWhatsapp,
      supportHelpNote: merged.supportHelpNote,
      bookingCustomerPhoneOptInEnabled: merged.bookingCustomerPhoneOptInEnabled,
      workerContactHandoffEnabled: merged.workerContactHandoffEnabled,
      reviewsEnabled: merged.reviewsEnabled,
      reportsEnabled: merged.reportsEnabled,
      defaultTheme: merged.defaultTheme,
      privacyUrl: merged.privacyUrl,
      termsUrl: merged.termsUrl,
      deleteAccountUrl: merged.deleteAccountUrl,
      featuredWorkerIds: merged.featuredWorkerIds,
      minStartingRate: merged.minStartingRate,
      maxStartingRate: merged.maxStartingRate,
      sponsorAds: merged.sponsorAds,
      sponsorTrackingEnabled: merged.sponsorTrackingEnabled,
      sponsoredWorkers: merged.sponsoredWorkers,
      activeSeasonalPreset: merged.activeSeasonalPreset,
      emergencyFilterEnabled: merged.emergencyFilterEnabled,
      defaultLaunchDistrict: merged.defaultLaunchDistrict,
      quickServices: merged.quickServices,
      services: merged.services,
      disabledServices: merged.disabledServices,
      districts: merged.districts,
      disabledDistricts: merged.disabledDistricts,
      updatedAt: merged.updatedAt
    };

    await methods.setDoc(configRef, publicPayload, { merge: true });
    setCachedPlatformConfig(publicPayload);
    invalidatePlatformConfigCache();

    // Build concise previous vs new snapshot for audit log
    const prevSnapshot = {};
    const nextSnapshot = {};
    for (const key of Object.keys(patch)) {
      if (key === "services") {
        prevSnapshot.disabledServices = current.disabledServices;
        nextSnapshot.disabledServices = merged.disabledServices;
        nextSnapshot.totalServices = merged.services.length;
      } else if (key === "districts") {
        prevSnapshot.disabledDistricts = current.disabledDistricts;
        nextSnapshot.disabledDistricts = merged.disabledDistricts;
      } else {
        prevSnapshot[key] = current[key];
        nextSnapshot[key] = merged[key];
      }
    }

    await recordAdminAuditLog({
      adminUid,
      action: actionType,
      targetType: "platform_config",
      targetId: "public",
      result: "success",
      details: {
        previousValues: prevSnapshot,
        newValues: nextSnapshot,
        summary: summary || actionType
      }
    });

    invalidateAdminStatsCache();
    return { success: true, error: null, config: publicPayload };
  } catch (err) {
    console.error("[JKFixHub Admin] Platform config update failed:", err?.message || err);
    return { success: false, error: err?.message || "Failed to update platform configuration." };
  }
}

/**
 * Updates safe non-credential public profile details for a worker from the Admin Panel.
 */
export async function updateAdminWorkerProfile(workerId, updates, adminUid) {
  if (!isSessionAuthorizedAdmin()) {
    return { success: false, error: "Access unavailable. This area is restricted to authorized administrators." };
  }
  const targetId = String(workerId || "").trim();
  if (!targetId) {
    return { success: false, error: "Worker ID is required." };
  }

  const trimmedName = String(updates?.name || "").trim();
  if (!validatePersonName(trimmedName)) {
    return { success: false, error: "Enter a valid worker name (2–80 characters)." };
  }
  const selectedService = String(updates?.service || "").trim();
  const selectedDistrict = String(updates?.district || "").trim();
  const selectedExperience = String(updates?.experience || "").trim().slice(0, 60);
  if (!selectedService || !selectedDistrict) {
    return { success: false, error: "Service and district are required." };
  }

  const cachedCfg = getCachedPlatformConfig();
  const rateCheck = validateStartingRate(updates?.startingRateType || "none", updates?.startingRateAmount, {
    minStartingRate: cachedCfg?.minStartingRate,
    maxStartingRate: cachedCfg?.maxStartingRate
  });
  if (!rateCheck.valid) {
    return { success: false, error: rateCheck.error || "Invalid starting rate settings." };
  }

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.doc !== "function") {
      return { success: false, error: "Firestore unavailable." };
    }

    const nowIso = new Date().toISOString();
    const clearVal = typeof methods.deleteField === "function" ? methods.deleteField() : null;
    const workerPayload = {
      name: trimmedName,
      service: selectedService,
      district: selectedDistrict,
      experience: selectedExperience || "1 year",
      startingRateType: rateCheck.type,
      startingRateAmount: rateCheck.amount !== null ? rateCheck.amount : clearVal,
      updatedAt: nowIso
    };

    const workerRef = methods.doc(db, "workers", targetId);
    if (typeof methods.updateDoc === "function") {
      await methods.updateDoc(workerRef, workerPayload);
    } else if (typeof methods.setDoc === "function") {
      await methods.setDoc(workerRef, workerPayload, { merge: true });
    }
    if (typeof methods.setDoc === "function") {
      try {
        await methods.setDoc(methods.doc(db, "adminWorkerPrivate", targetId), {
          workerId: targetId,
          lastModeratedBy: adminUid,
          updatedAt: nowIso
        }, { merge: true });
      } catch (_) {}
    }

    try {
      const userRef = methods.doc(db, "users", targetId);
      if (typeof methods.getDoc === "function") {
        const uSnap = await methods.getDoc(userRef);
        const exists = uSnap && (typeof uSnap.exists === "function" ? uSnap.exists() : Boolean(uSnap.exists));
        if (exists && typeof methods.updateDoc === "function") {
          await methods.updateDoc(userRef, {
            name: trimmedName,
            service: selectedService,
            district: selectedDistrict,
            updatedAt: nowIso
          });
        }
      }
    } catch (_) {}

    invalidatePublicWorkersCache();
    invalidateAdminStatsCache();

    await recordAdminAuditLog({
      adminUid,
      action: "WORKER_PROFILE_EDITED",
      targetType: "worker",
      targetId,
      result: "success",
      details: {
        name: trimmedName,
        service: selectedService,
        district: selectedDistrict,
        startingRateType: rateCheck.type,
        startingRateAmount: rateCheck.amount
      }
    });

    return {
      success: true,
      error: null,
      profile: {
        name: trimmedName,
        service: selectedService,
        district: selectedDistrict,
        experience: selectedExperience || "1 year",
        startingRateType: rateCheck.type,
        startingRateAmount: rateCheck.amount
      }
    };
  } catch (err) {
    console.error("[JKFixHub Admin] Update worker profile failed:", err?.message || err);
    return { success: false, error: "Failed to update worker profile." };
  }
}

/**
 * Updates safe non-credential profile details for a customer from the Admin Panel.
 */
export async function updateAdminCustomerProfile(customerId, updates, adminUid) {
  if (!isSessionAuthorizedAdmin()) {
    return { success: false, error: "Access unavailable. This area is restricted to authorized administrators." };
  }
  const targetId = String(customerId || "").trim();
  if (!targetId) {
    return { success: false, error: "Customer ID is required." };
  }

  const trimmedName = String(updates?.name || "").trim();
  if (!validatePersonName(trimmedName)) {
    return { success: false, error: "Enter a valid customer name (2–80 characters)." };
  }
  const selectedDistrict = String(updates?.district || "").trim();
  const cleanLocality = String(updates?.locality || "").trim().slice(0, 120);

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.doc !== "function") {
      return { success: false, error: "Firestore unavailable." };
    }

    const nowIso = new Date().toISOString();
    const userRef = methods.doc(db, "users", targetId);
    const payload = {
      name: trimmedName,
      district: selectedDistrict,
      locality: cleanLocality,
      updatedAt: nowIso,
      lastModeratedBy: adminUid
    };

    if (typeof methods.updateDoc === "function") {
      await methods.updateDoc(userRef, payload);
    } else if (typeof methods.setDoc === "function") {
      await methods.setDoc(userRef, payload, { merge: true });
    }

    invalidateAdminStatsCache();

    await recordAdminAuditLog({
      adminUid,
      action: "CUSTOMER_PROFILE_EDITED",
      targetType: "customer",
      targetId,
      result: "success",
      details: {
        name: trimmedName,
        district: selectedDistrict,
        locality: cleanLocality
      }
    });

    return {
      success: true,
      error: null,
      profile: { name: trimmedName, district: selectedDistrict, locality: cleanLocality }
    };
  } catch (err) {
    console.error("[JKFixHub Admin] Update customer profile failed:", err?.message || err);
    return { success: false, error: "Failed to update customer profile." };
  }
}

/**
 * Permanently deletes a test or spam worker document (+ badge & user profile) from Firestore.
 */
export async function deleteAdminWorker(workerId, adminUid, reason = "Removed by administrator") {
  if (!isSessionAuthorizedAdmin()) {
    return { success: false, error: "Access unavailable. This area is restricted to authorized administrators." };
  }
  const targetId = String(workerId || "").trim();
  if (!targetId) {
    return { success: false, error: "Worker ID is required." };
  }

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.doc !== "function" || typeof methods.deleteDoc !== "function") {
      return { success: false, error: "Firestore delete unavailable." };
    }

    const workerRef = methods.doc(db, "workers", targetId);
    let prevName = "";
    if (typeof methods.getDoc === "function") {
      try {
        const snap = await methods.getDoc(workerRef);
        const exists = snap && (typeof snap.exists === "function" ? snap.exists() : Boolean(snap.exists));
        if (exists) {
          const data = typeof snap.data === "function" ? snap.data() : snap.data;
          prevName = data?.name || "";
        }
      } catch (_) {}
    }

    await methods.deleteDoc(workerRef);

    try {
      await methods.deleteDoc(methods.doc(db, "verifiedBadges", targetId));
    } catch (_) {}
    try {
      await methods.deleteDoc(methods.doc(db, "adminWorkerPrivate", targetId));
    } catch (_) {}
    clearCachedBadgeStatus(targetId);

    try {
      await methods.deleteDoc(methods.doc(db, "users", targetId));
    } catch (_) {}

    invalidatePublicWorkersCache();
    invalidateAdminStatsCache();

    await recordAdminAuditLog({
      adminUid,
      action: "WORKER_DELETED",
      targetType: "worker",
      targetId,
      result: "success",
      details: {
        workerName: prevName || targetId,
        reason: String(reason || "Removed by administrator").slice(0, 300)
      }
    });

    return { success: true, error: null };
  } catch (err) {
    console.error("[JKFixHub Admin] Worker deletion failed:", err?.message || err);
    return { success: false, error: "Failed to delete worker record." };
  }
}

/**
 * Permanently deletes a spam/fake review from Firestore and recalculates worker ratings.
 */
export async function deleteAdminReview(reviewId, adminUid, reason = "Deleted by administrator") {
  if (!isSessionAuthorizedAdmin()) {
    return { success: false, error: "Access unavailable. This area is restricted to authorized administrators." };
  }
  const targetId = String(reviewId || "").trim();
  if (!targetId) {
    return { success: false, error: "Review ID is required." };
  }

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.doc !== "function" || typeof methods.deleteDoc !== "function") {
      return { success: false, error: "Firestore delete unavailable." };
    }

    const revRef = methods.doc(db, "reviews", targetId);
    let prevData = null;
    if (typeof methods.getDoc === "function") {
      try {
        const snap = await methods.getDoc(revRef);
        const exists = snap && (typeof snap.exists === "function" ? snap.exists() : Boolean(snap.exists));
        if (exists) {
          prevData = typeof snap.data === "function" ? snap.data() : snap.data;
        }
      } catch (_) {}
    }

    await methods.deleteDoc(revRef);

    const workerUid = prevData?.workerUid || (prevData?.workerId != null ? String(prevData.workerId) : null);
    invalidatePublicWorkersCache();
    invalidateWorkerReviewsCache(workerUid);
    const updatedRating = workerUid ? await recalculateWorkerRatingInFirestore(workerUid) : null;
    invalidateAdminStatsCache();

    await recordAdminAuditLog({
      adminUid,
      action: "REVIEW_DELETED",
      targetType: "review",
      targetId,
      result: "success",
      details: {
        customerName: prevData?.customerName || "",
        ...(workerUid ? { workerUid } : {}),
        ...(updatedRating ? { newWorkerRating: updatedRating.rating, newReviewCount: updatedRating.reviewCount } : {}),
        reason: String(reason || "Deleted by administrator").slice(0, 300)
      }
    });

    return { success: true, error: null, updatedRating };
  } catch (err) {
    console.error("[JKFixHub Admin] Review deletion failed:", err?.message || err);
    return { success: false, error: "Failed to delete review." };
  }
}

/**
 * Fetches all platform announcements for admin management (draft, published, paused, archived, expired).
 */
export async function getAdminAnnouncements() {
  if (!isSessionAuthorizedAdmin()) return [];

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.getDocs !== "function") return [];

    const snap = await methods.getDocs(methods.collection(db, "announcements"));
    const nowMs = Date.now();
    const list = [];
    snap.forEach((doc) => {
      const data = typeof doc.data === "function" ? doc.data() : doc.data;
      const item = { id: doc.id, ...data };
      // Compute effective display status if published item has passed expiry
      if (item.status === "published" && item.expiresAtMs && nowMs >= item.expiresAtMs) {
        item.effectiveStatus = "expired";
      } else {
        item.effectiveStatus = item.status || "draft";
      }
      list.push(item);
    });
    list.sort((a, b) => getTimestampMillis(b.updatedAt || b.createdAt) - getTimestampMillis(a.updatedAt || a.createdAt));
    return list;
  } catch (err) {
    console.warn("[JKFixHub Admin] Announcements fetch failed:", err?.message || err);
    return [];
  }
}

/**
 * Creates a new platform announcement and records audit log.
 */
export async function createAdminAnnouncement(payload, adminUid) {
  if (!isSessionAuthorizedAdmin()) {
    return { success: false, error: "Access unavailable. This area is restricted to authorized administrators." };
  }

  const title = String(payload?.title || "").trim();
  const message = String(payload?.message || "").trim();
  const audience = ["customers", "workers", "everyone"].includes(payload?.audience) ? payload.audience : "everyone";
  const visibility = ["signed_in", "public"].includes(payload?.visibility) ? payload.visibility : "signed_in";
  const priority = ["normal", "important", "urgent"].includes(payload?.priority) ? payload.priority : "normal";
  const status = ["draft", "published", "paused", "archived"].includes(payload?.status) ? payload.status : "draft";

  if (title.length < 3 || title.length > 140) {
    return { success: false, error: "Title must be between 3 and 140 characters." };
  }
  if (message.length < 5 || message.length > 2000) {
    return { success: false, error: "Message must be between 5 and 2000 characters." };
  }

  const nowIso = new Date().toISOString();
  const publishAtMs = payload?.publishAt ? Date.parse(payload.publishAt) : Date.now();
  if (Number.isNaN(publishAtMs)) {
    return { success: false, error: "Invalid publish date." };
  }

  let expiresAt = null;
  let expiresAtMs = NO_EXPIRY_MS;
  if (payload?.expiresAt && String(payload.expiresAt).trim()) {
    expiresAtMs = Date.parse(payload.expiresAt);
    if (Number.isNaN(expiresAtMs)) {
      return { success: false, error: "Invalid expiry date." };
    }
    if (expiresAtMs <= publishAtMs) {
      return { success: false, error: "Expiry date must be after publish date." };
    }
    expiresAt = new Date(expiresAtMs).toISOString();
  }

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.addDoc !== "function") {
      return { success: false, error: "Firestore unavailable." };
    }

    const docData = {
      title,
      message,
      audience,
      visibility,
      priority,
      status,
      publishAt: new Date(publishAtMs).toISOString(),
      publishAtMs,
      expiresAt,
      expiresAtMs,
      createdAt: nowIso,
      updatedAt: nowIso,
      createdBy: adminUid,
      updatedBy: adminUid
    };

    const ref = await methods.addDoc(methods.collection(db, "announcements"), docData);
    await recordAdminAuditLog({
      adminUid,
      action: status === "published" ? "ANNOUNCEMENT_PUBLISHED" : "ANNOUNCEMENT_CREATED",
      targetType: "announcement",
      targetId: ref?.id || "new",
      result: "success",
      details: { title, audience, visibility, priority, status }
    });

    invalidateAdminStatsCache();
    return { success: true, error: null, id: ref?.id, announcement: { id: ref?.id, ...docData } };
  } catch (err) {
    console.error("[JKFixHub Admin] Announcement create failed:", err?.message || err);
    return { success: false, error: err?.message || "Failed to create announcement." };
  }
}

/**
 * Edits an existing platform announcement and records audit log.
 */
export async function updateAdminAnnouncement(announcementId, payload, adminUid) {
  if (!isSessionAuthorizedAdmin()) {
    return { success: false, error: "Access unavailable. This area is restricted to authorized administrators." };
  }
  if (!announcementId) {
    return { success: false, error: "Announcement ID is required." };
  }

  const title = String(payload?.title || "").trim();
  const message = String(payload?.message || "").trim();
  const audience = ["customers", "workers", "everyone"].includes(payload?.audience) ? payload.audience : "everyone";
  const visibility = ["signed_in", "public"].includes(payload?.visibility) ? payload.visibility : "signed_in";
  const priority = ["normal", "important", "urgent"].includes(payload?.priority) ? payload.priority : "normal";
  const status = ["draft", "published", "paused", "archived", "expired"].includes(payload?.status) ? payload.status : "draft";

  if (title.length < 3 || title.length > 140) {
    return { success: false, error: "Title must be between 3 and 140 characters." };
  }
  if (message.length < 5 || message.length > 2000) {
    return { success: false, error: "Message must be between 5 and 2000 characters." };
  }

  const publishAtMs = payload?.publishAt ? Date.parse(payload.publishAt) : Date.now();
  if (Number.isNaN(publishAtMs)) {
    return { success: false, error: "Invalid publish date." };
  }

  let expiresAt = null;
  let expiresAtMs = NO_EXPIRY_MS;
  if (payload?.expiresAt && String(payload.expiresAt).trim()) {
    expiresAtMs = Date.parse(payload.expiresAt);
    if (Number.isNaN(expiresAtMs)) {
      return { success: false, error: "Invalid expiry date." };
    }
    if (expiresAtMs <= publishAtMs) {
      return { success: false, error: "Expiry date must be after publish date." };
    }
    expiresAt = new Date(expiresAtMs).toISOString();
  }

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.doc !== "function") {
      return { success: false, error: "Firestore unavailable." };
    }

    const ref = methods.doc(db, "announcements", String(announcementId));
    let prevStatus = "draft";
    if (typeof methods.getDoc === "function") {
      try {
        const snap = await methods.getDoc(ref);
        if (snap && (typeof snap.exists === "function" ? snap.exists() : snap.exists)) {
          prevStatus = (typeof snap.data === "function" ? snap.data() : snap.data)?.status || "draft";
        }
      } catch (_) {}
    }

    const updates = {
      title,
      message,
      audience,
      visibility,
      priority,
      status,
      publishAt: new Date(publishAtMs).toISOString(),
      publishAtMs,
      expiresAt,
      expiresAtMs,
      updatedAt: new Date().toISOString(),
      updatedBy: adminUid
    };

    if (typeof methods.updateDoc === "function") {
      await methods.updateDoc(ref, updates);
    } else if (typeof methods.setDoc === "function") {
      await methods.setDoc(ref, updates, { merge: true });
    }

    await recordAdminAuditLog({
      adminUid,
      action: "ANNOUNCEMENT_EDITED",
      targetType: "announcement",
      targetId: String(announcementId),
      result: "success",
      details: { title, audience, visibility, priority, previousStatus: prevStatus, newStatus: status }
    });

    invalidateAdminStatsCache();
    return { success: true, error: null };
  } catch (err) {
    console.error("[JKFixHub Admin] Announcement update failed:", err?.message || err);
    return { success: false, error: err?.message || "Failed to update announcement." };
  }
}

/**
 * Transitions an announcement's status (published, paused, archived, draft) with audit log.
 */
export async function updateAdminAnnouncementStatus(announcementId, status, adminUid) {
  if (!isSessionAuthorizedAdmin()) {
    return { success: false, error: "Access unavailable. This area is restricted to authorized administrators." };
  }
  const allowed = ["draft", "published", "paused", "archived", "expired"];
  if (!announcementId || !allowed.includes(status)) {
    return { success: false, error: "Invalid announcement status update." };
  }

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.doc !== "function") {
      return { success: false, error: "Firestore unavailable." };
    }

    const ref = methods.doc(db, "announcements", String(announcementId));
    let prev = {};
    if (typeof methods.getDoc === "function") {
      try {
        const snap = await methods.getDoc(ref);
        if (snap && (typeof snap.exists === "function" ? snap.exists() : snap.exists)) {
          prev = (typeof snap.data === "function" ? snap.data() : snap.data) || {};
        }
      } catch (_) {}
    }

    if (prev.status === status) {
      return { success: true, error: null, alreadyInState: true };
    }

    const nowIso = new Date().toISOString();
    const updates = {
      status,
      updatedAt: nowIso,
      updatedBy: adminUid
    };
    if (status === "published" && !prev.publishAt) {
      updates.publishAt = nowIso;
      updates.publishAtMs = Date.now();
    }

    if (typeof methods.updateDoc === "function") {
      await methods.updateDoc(ref, updates);
    } else if (typeof methods.setDoc === "function") {
      await methods.setDoc(ref, updates, { merge: true });
    }

    await recordAdminAuditLog({
      adminUid,
      action: `ANNOUNCEMENT_${status.toUpperCase()}`,
      targetType: "announcement",
      targetId: String(announcementId),
      result: "success",
      details: {
        title: prev.title || null,
        previousStatus: prev.status || "draft",
        newStatus: status
      }
    });

    invalidateAdminStatsCache();
    return { success: true, error: null };
  } catch (err) {
    console.error("[JKFixHub Admin] Announcement status change failed:", err?.message || err);
    return { success: false, error: err?.message || "Failed to change announcement status." };
  }
}

/**
 * Aggregates live Firebase collections for the Admin Analytics Dashboard.
 * Never fabricates statistics and never exposes private PII in aggregated metrics.
 */
export async function getAdminAnalyticsData(options = {}) {
  const empty = {
    totalCustomers: 0,
    activeCustomers: 0,
    suspendedCustomers: 0,
    totalWorkers: 0,
    verifiedWorkers: 0,
    pendingWorkerApprovals: 0,
    suspendedWorkers: 0,
    totalRequests: 0,
    pendingRequests: 0,
    acceptedRequests: 0,
    completedRequests: 0,
    rejectedRequests: 0,
    cancelledRequests: 0,
    serviceBreakdown: [],
    districtBreakdown: [],
    recentReports: [],
    recentAuditLogs: [],
    completionRate: 0
  };

  if (!isSessionAuthorizedAdmin()) return empty;

  const forceRefresh = Boolean(options?.forceRefresh);
  try {
    const [customers, workers, requests, reports, auditLogs] = await Promise.all([
      getAdminCustomers({ forceRefresh }),
      getAdminWorkers({ forceRefresh }),
      getAdminRequests({ forceRefresh }),
      getAdminReports({ forceRefresh }),
      getAdminAuditLogs({ forceRefresh })
    ]);

    const serviceCounts = new Map();
    const districtCounts = new Map();

    let pendingRequests = 0;
    let acceptedRequests = 0;
    let completedRequests = 0;
    let rejectedRequests = 0;
    let cancelledRequests = 0;

    for (const r of requests) {
      const st = String(r.status || "Pending");
      if (st === "Pending") pendingRequests++;
      else if (st === "Accepted") acceptedRequests++;
      else if (st === "Completed") completedRequests++;
      else if (st === "Rejected") rejectedRequests++;
      else if (st === "Cancelled") cancelledRequests++;

      const svc = (r.service || "Unspecified").trim();
      serviceCounts.set(svc, (serviceCounts.get(svc) || 0) + 1);

      const dist = (r.district || "Unspecified").trim();
      districtCounts.set(dist, (districtCounts.get(dist) || 0) + 1);
    }

    const serviceBreakdown = [...serviceCounts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count);

    const districtBreakdown = [...districtCounts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count);

    const suspendedCustomers = customers.filter((c) => c.status === "suspended").length;
    const verifiedWorkers = workers.filter((w) => isWorkerOfficiallyVerified(w) && w.status !== "suspended").length;
    const pendingWorkerApprovals = workers.filter((w) => !isWorkerOfficiallyVerified(w) || w.status === "pending").length;
    const suspendedWorkers = workers.filter((w) => w.status === "suspended").length;

    const resolvedTotal = completedRequests + rejectedRequests + cancelledRequests;
    const completionRate = resolvedTotal > 0 ? Math.round((completedRequests / resolvedTotal) * 100) : 0;

    const sortedReports = [...reports].sort(
      (a, b) => getTimestampMillis(b.createdAt) - getTimestampMillis(a.createdAt)
    );

    return {
      totalCustomers: customers.length,
      activeCustomers: customers.length - suspendedCustomers,
      suspendedCustomers,
      totalWorkers: workers.length,
      verifiedWorkers,
      pendingWorkerApprovals,
      suspendedWorkers,
      totalRequests: requests.length,
      pendingRequests,
      acceptedRequests,
      completedRequests,
      rejectedRequests,
      cancelledRequests,
      serviceBreakdown,
      districtBreakdown,
      recentReports: sortedReports.slice(0, 6).map((r) => ({
        id: r.id,
        targetType: r.targetType || "general",
        reason: r.reason || "Safety report",
        status: r.status || "open",
        createdAt: r.createdAt || null
      })),
      recentAuditLogs: auditLogs.slice(0, 8),
      completionRate
    };
  } catch (err) {
    console.warn("[JKFixHub Admin] Analytics aggregation failed:", err?.message || err);
    return empty;
  }
}

// Short-term in-memory cache + in-flight deduplication for public worker discovery (Spark read quota protection)
const PUBLIC_WORKERS_CACHE_TTL_MS = 60000;
let cachedPublicWorkers = null;
let publicWorkersCachedAt = 0;
let publicWorkersInFlight = null;
let publicWorkersGeneration = 0;
const publicWorkerPageCache = new Map();
const publicWorkerPageInFlight = new Map();

function clonePublicWorkers(list) {
  if (!Array.isArray(list)) return [];
  return list.map((w) => ({
    ...w,
    ratingDistribution: w?.ratingDistribution
      ? { ...w.ratingDistribution }
      : { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 }
  }));
}

/**
 * Invalidates the in-memory public workers discovery cache and any in-flight fetch.
 * Called automatically on review mutations so verified ratings refresh immediately.
 */
export function invalidatePublicWorkersCache() {
  publicWorkersGeneration += 1;
  cachedPublicWorkers = null;
  publicWorkersCachedAt = 0;
  publicWorkersInFlight = null;
  publicWorkerPageCache.clear();
  publicWorkerPageInFlight.clear();
}

function sanitizePublicWorkerRecord(docId, data) {
  if (!docId || !data || typeof data !== "object" || Array.isArray(data)) return null;

  // Strict public discovery gating: matches firestore.rules GET & LIST identically.
  // Legacy records missing workerVerification.status === "Verified" are excluded until verified.
  if (
    !isWorkerOfficiallyVerified(data) ||
    data.status !== "active" ||
    data.workerVerification?.status !== "Verified"
  ) return null;

  // Malformed profile checks: must have valid string name, service, and district
  if (typeof data.name !== "string" || !data.name.trim()) return null;
  if (typeof data.service !== "string" || !data.service.trim()) return null;
  if (typeof data.district !== "string" || !data.district.trim()) return null;

  const name = data.name.trim();
  const service = data.service.trim();
  const district = data.district.trim();
  const initials = typeof data.initials === "string" && data.initials.trim()
    ? data.initials.trim()
    : name.split(/\s+/).map((p) => p[0]).filter(Boolean).slice(0, 2).join("").toUpperCase() || "SP";
  const experience = typeof data.experience === "string" && data.experience.trim() ? data.experience.trim() : "Experienced";
  const availability = typeof data.availability === "string" && data.availability.trim() ? data.availability.trim() : "Available";
  const storedVwCount = typeof data.verifiedWorkCount === "number"
    ? data.verifiedWorkCount
    : (typeof data.reviewCount === "number" && data.reviewCount > 0 ? data.reviewCount : 0);
  const storedUvCount = typeof data.unverifiedCount === "number" && data.unverifiedCount > 0 ? data.unverifiedCount : 0;
  const parsedStoredRating = Number(data.verifiedWorkAverage ?? data.rating);
  const hasValidStoredRating = storedVwCount > 0 && !Number.isNaN(parsedStoredRating) && parsedStoredRating >= 1 && parsedStoredRating <= 5;
  const rating = hasValidStoredRating ? Math.round(parsedStoredRating * 10) / 10 : null;
  const reviewCount = hasValidStoredRating ? storedVwCount : 0;
  const isVerified = isWorkerOfficiallyVerified(data);
  const status = "active";
  const services = Array.isArray(data.services) && data.services.length
    ? data.services.join(", ")
    : service;
  const about = typeof data.about === "string" && data.about.trim()
    ? data.about.trim()
    : `${experience} specialist providing reliable ${service.toLowerCase()} services in ${district}.`;
  const { startingRateType, startingRateAmount } = normalizeStartingRateFields(data);

  return {
    id: docId,
    uid: docId,
    name,
    initials,
    service,
    services,
    district,
    experience,
    availability,
    startingRateType,
    startingRateAmount,
    rating,
    reviewCount,
    verifiedWorkCount: reviewCount,
    verifiedWorkAverage: rating,
    unverifiedCount: storedUvCount,
    ratingDistribution: data.ratingDistribution || { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 },
    isVerified,
    status,
    about,
    isDemo: false
  };
}

/**
 * Bounded, district/service-aware cursor-paginated public worker discovery.
 * Uses authoritative pre-aggregated rating fields on each /workers doc (ZERO global /reviews download!).
 * Never applies a narrow server-side service filter unless strictServiceFilter is true so
 * multi-service workers remain discoverable when filtering by secondary trades.
 */
export async function fetchPublicWorkersPage({
  district = "",
  service = "",
  strictServiceFilter = false,
  pageSize = PUBLIC_WORKERS_DEFAULT_PAGE_SIZE,
  cursor = null,
  forceRefresh = false,
  throwOnError = false
} = {}) {
  const safePageSize = Math.max(1, Math.min(PUBLIC_WORKERS_MAX_PAGE_SIZE, Number(pageSize) || PUBLIC_WORKERS_DEFAULT_PAGE_SIZE));
  const cleanDistrict = typeof district === "string" ? district.trim() : "";
  const cleanService = typeof service === "string" ? service.trim() : "";
  const cursorKey = cursor?.id || (typeof cursor === "string" ? cursor : "");
  const cacheKey = `${cleanDistrict.toLowerCase()}|${strictServiceFilter ? cleanService.toLowerCase() : ""}|${safePageSize}|${cursorKey}`;

  try {
    if (!forceRefresh && !cursor) {
      const cached = publicWorkerPageCache.get(cacheKey);
      if (cached && cached.generation === publicWorkersGeneration && Date.now() - cached.cachedAt < PUBLIC_WORKERS_CACHE_TTL_MS) {
        return {
          workers: clonePublicWorkers(cached.workers),
          hasMore: cached.hasMore,
          nextCursor: cached.nextCursor,
          pageSize: safePageSize
        };
      }
      const inFlight = publicWorkerPageInFlight.get(cacheKey);
      if (inFlight && inFlight.generation === publicWorkersGeneration) {
        const shared = await inFlight.promise;
        return { ...shared, workers: clonePublicWorkers(shared.workers) };
      }
    }

    const reqGeneration = publicWorkersGeneration;
    const promise = (async () => {
      const { db } = await initializeFirestoreClient();
      const methods = await getFirestoreMethods();
      if (!db || !methods || typeof methods.getDocs !== "function" || typeof methods.collection !== "function") {
        throw new Error("Firestore client or methods unavailable.");
      }
      if (typeof methods.query !== "function" || typeof methods.where !== "function") {
        throw new Error("Query constraints unavailable.");
      }

      const constraints = [
        methods.where("isVerified", "==", true),
        methods.where("status", "==", "active"),
        methods.where("workerVerification.status", "==", "Verified")
      ];
      if (cleanDistrict) {
        constraints.push(methods.where("district", "==", cleanDistrict));
      }
      if (strictServiceFilter && cleanService) {
        constraints.push(methods.where("service", "==", cleanService));
      }
      if (cursor && typeof methods.startAfter === "function") {
        constraints.push(methods.startAfter(cursor));
      }
      if (typeof methods.limit === "function") {
        constraints.push(methods.limit(safePageSize + 1));
      }

      const q = methods.query(methods.collection(db, "workers"), ...constraints);
      const snap = await methods.getDocs(q);
      const rawDocs = [];
      snap.forEach((doc) => {
        if (!doc || typeof doc.id !== "string" || !doc.id.trim()) return;
        rawDocs.push(doc);
      });

      const hasMore = rawDocs.length > safePageSize;
      const pageDocs = hasMore ? rawDocs.slice(0, safePageSize) : rawDocs;
      const nextCursor = hasMore ? pageDocs[pageDocs.length - 1] : null;
      const workers = [];
      for (const doc of pageDocs) {
        const data = typeof doc.data === "function" ? doc.data() : doc.data;
        const sanitized = sanitizePublicWorkerRecord(doc.id, data);
        if (sanitized) workers.push(sanitized);
      }

      if (!cursor && reqGeneration === publicWorkersGeneration) {
        publicWorkerPageCache.set(cacheKey, {
          workers: clonePublicWorkers(workers),
          hasMore,
          nextCursor,
          cachedAt: Date.now(),
          generation: reqGeneration
        });
      }
      return { workers, hasMore, nextCursor, pageSize: safePageSize };
    })();

    if (!forceRefresh && !cursor) {
      publicWorkerPageInFlight.set(cacheKey, { promise, generation: reqGeneration });
    }
    try {
      const result = await promise;
      return { ...result, workers: clonePublicWorkers(result.workers) };
    } finally {
      const entry = publicWorkerPageInFlight.get(cacheKey);
      if (entry && entry.promise === promise) {
        publicWorkerPageInFlight.delete(cacheKey);
      }
    }
  } catch (err) {
    console.warn("[JKFixHub Discovery] Paginated workers fetch notice:", err?.message || err);
    if (throwOnError) throw err;
    return { workers: [], hasMore: false, nextCursor: null, pageSize: safePageSize };
  }
}

async function fetchPublicWorkersUncached({ district = "", service = "", pageSize = PUBLIC_WORKERS_MAX_PAGE_SIZE } = {}) {
  const page = await fetchPublicWorkersPage({
    district,
    service,
    strictServiceFilter: false,
    pageSize: Math.min(PUBLIC_WORKERS_MAX_PAGE_SIZE, Number(pageSize) || PUBLIC_WORKERS_MAX_PAGE_SIZE),
    cursor: null,
    forceRefresh: true,
    throwOnError: true
  });
  return page.workers;
}

/**
 * Loads real worker profiles from Firestore /workers collection for public customer discovery.
 * Uses a 60-second in-memory TTL cache and in-flight promise deduplication to protect Spark read quota.
 * Sanitizes data to never expose private worker information (phone numbers, email).
 * Filters out suspended or inactive accounts.
 * @returns {Promise<Array<object>>}
 */
export async function getPublicWorkers({ throwOnError = false, forceRefresh = false } = {}) {
  try {
    if (!forceRefresh && cachedPublicWorkers && Date.now() - publicWorkersCachedAt < PUBLIC_WORKERS_CACHE_TTL_MS) {
      return clonePublicWorkers(cachedPublicWorkers);
    }

    if (forceRefresh) {
      publicWorkersGeneration += 1;
    }

    const requestGeneration = publicWorkersGeneration;
    let fetchPromise = !forceRefresh ? publicWorkersInFlight : null;
    if (!fetchPromise) {
      fetchPromise = fetchPublicWorkersUncached()
        .then((workers) => {
          if (requestGeneration === publicWorkersGeneration) {
            cachedPublicWorkers = clonePublicWorkers(workers);
            publicWorkersCachedAt = Date.now();
          }
          return workers;
        })
        .finally(() => {
          if (publicWorkersInFlight === fetchPromise) {
            publicWorkersInFlight = null;
          }
        });
      if (!forceRefresh) {
        publicWorkersInFlight = fetchPromise;
      }
    }

    const workers = await fetchPromise;
    return clonePublicWorkers(workers);
  } catch (err) {
    console.warn("[JKFixHub Discovery] Real workers fetch notice:", err?.message || err);
    if (throwOnError) throw err;
    return [];
  }
}

/**
 * Resolves a single public worker profile for ?worker=<uid> deep-linking.
 * Checks warm in-memory discovery cache first (0 reads), falling back to a single getDoc read.
 * Returns { status: "found" | "pending_verification" | "not_found" | "invalid" | "error", worker: object|null }.
 *
 * @param {string} workerId
 * @returns {Promise<{ status: string, worker: object|null }>}
 */
export async function getPublicWorkerById(workerId) {
  if (!isValidWorkerShareUid(workerId)) {
    return { status: "invalid", worker: null };
  }
  const cleanId = String(workerId).trim();

  if (cachedPublicWorkers && Date.now() - publicWorkersCachedAt < PUBLIC_WORKERS_CACHE_TTL_MS) {
    const cachedHit = cachedPublicWorkers.find((w) => String(w.id) === cleanId || String(w.uid) === cleanId);
    if (cachedHit) {
      return { status: "found", worker: { ...cachedHit } };
    }
  }

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.doc !== "function" || typeof methods.getDoc !== "function") {
      return { status: "error", worker: null };
    }

    const docSnap = await methods.getDoc(methods.doc(db, "workers", cleanId));
    const exists = docSnap && (typeof docSnap.exists === "function" ? docSnap.exists() : docSnap.exists);
    if (!exists) {
      return { status: "not_found", worker: null };
    }

    const data = docSnap.data() || {};
    if (!isWorkerOfficiallyVerified(data) || data.status !== "active") {
      return { status: "pending_verification", worker: null };
    }

    const sanitized = sanitizePublicWorkerRecord(cleanId, data);
    if (!sanitized) {
      return { status: "not_found", worker: null };
    }

    try {
      const reviewMeta = await getWorkerFirestoreReviewsWithMeta(cleanId);
      if (reviewMeta?.summary) {
        sanitized.rating = reviewMeta.summary.rating ?? sanitized.rating;
        sanitized.reviewCount = reviewMeta.summary.reviewCount ?? sanitized.reviewCount;
        sanitized.verifiedWorkCount = reviewMeta.summary.verifiedWorkCount ?? sanitized.verifiedWorkCount;
        sanitized.verifiedWorkAverage = reviewMeta.summary.verifiedWorkAverage ?? sanitized.verifiedWorkAverage;
        sanitized.unverifiedCount = reviewMeta.summary.unverifiedCount ?? sanitized.unverifiedCount;
        sanitized.ratingDistribution = reviewMeta.summary.distribution || sanitized.ratingDistribution;
      }
    } catch (_) {}

    return { status: "found", worker: sanitized };
  } catch (err) {
    if (err?.code === "permission-denied") {
      return { status: "pending_verification", worker: null };
    }
    console.warn("[JKFixHub DeepLink] Worker profile lookup error:", err?.message || err);
    return { status: "error", worker: null };
  }
}

/**
 * Creates a real service request document in Cloud Firestore /requests/{requestId}.
 * Initial status is strictly "Pending".
 *
 * @param {object} requestData
 * @param {string} requestData.customerId - Authenticated customer UID.
 * @param {string} requestData.customerName - Customer name.
 * @param {string} requestData.workerUid - Assigned worker UID.
 * @param {string} [requestData.workerId] - Worker ID (matches workerUid).
 * @param {string} requestData.workerName - Assigned worker name.
 * @param {string} requestData.service - Requested service category.
 * @param {string} requestData.district - Operational district.
 * @param {string} requestData.problemDescription - Description of the issue.
 * @param {string} requestData.customerLocation - Customer location/area.
 * @param {string} [requestData.preferredTime] - Preferred timing.
 * @param {string} [requestData.status] - Initial status (must be "Pending").
 * @param {string} [requestData.createdAt] - Creation timestamp.
 * @returns {Promise<{ success: boolean, requestId: string|null, request: object|null, error: string|null }>}
 */
export async function createFirestoreServiceRequest(requestData) {
  const customerId = requestData?.customerId || requestData?.customerUid;
  const workerUid = requestData?.workerUid || requestData?.workerId;
  const problemDescription = requestData?.problemDescription || requestData?.description;
  const customerLocation = requestData?.customerLocation || requestData?.location || "";
  const customerName = requestData?.customerName;
  const workerName = requestData?.workerName;
  const workerId = requestData?.workerId || workerUid;
  const service = requestData?.service;
  const district = requestData?.district;
  const preferredTime = requestData?.preferredTime || "As soon as possible";
  const status = requestData?.status || "Pending";
  const createdAt = requestData?.createdAt || new Date().toISOString();

  if (!customerId || !workerUid || !customerName || !service || !problemDescription) {
    return {
      success: false,
      requestId: null,
      request: null,
      error: "Missing required service request fields."
    };
  }

  const generateId = () => `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
  const finalRequestId = requestData.requestId || requestData.id || generateId();

  const docPayload = {
    id: finalRequestId,
    requestId: finalRequestId,
    customerId: String(customerId),
    customerName: String(customerName).trim(),
    workerUid: String(workerUid),
    workerId: String(workerId || workerUid),
    workerName: String(workerName).trim(),
    service: String(service).trim(),
    district: String(district).trim(),
    problemDescription: String(problemDescription).trim(),
    description: String(problemDescription).trim(),
    customerLocation: String(customerLocation || "").trim(),
    location: String(customerLocation || "").trim(),
    preferredTime: String(preferredTime),
    status: "Pending",
    createdAt,
    submittedAt: createdAt,
    updatedAt: createdAt
  };

  const sharedCustomerPhone = normalizeIndianPhone(requestData?.customerSharedPhone);
  if (sharedCustomerPhone) {
    docPayload.customerSharedPhone = sharedCustomerPhone.e164;
  }

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();

    if (db && methods && typeof methods.collection === "function" && typeof methods.setDoc === "function") {
      const docRef = methods.doc(db, "requests", finalRequestId);
      await methods.setDoc(docRef, docPayload);

      return {
        success: true,
        requestId: finalRequestId,
        request: docPayload,
        error: null
      };
    }

    return {
      success: false,
      requestId: null,
      request: null,
      error: "Service request database is unavailable. Please check your connection and try again."
    };
  } catch (err) {
    console.warn("[JKFixHub Request] Direct Firestore write encountered:", err?.message || err);
    if (err?.code === "permission-denied") {
      return {
        success: false,
        requestId: null,
        request: null,
        error: "Permission denied. Ensure you are authenticated as a customer."
      };
    }
    return {
      success: false,
      requestId: null,
      request: null,
      error: err?.message || "Failed to submit service request. Please try again."
    };
  }
}

/**
 * Loads service requests assigned to a worker from Cloud Firestore /requests.
 * Queries where workerUid == workerUid to satisfy Firestore Security Rules.
 *
 * @param {string} workerUid - Authenticated worker's UID.
 * @returns {Promise<Array<object>>}
 */
export async function getWorkerFirestoreRequests(workerUid) {
  if (!workerUid || typeof workerUid !== "string") return [];

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();

    if (!db || !methods || typeof methods.collection !== "function") return [];

    const colRef = methods.collection(db, "requests");
    const queryConstraints = [methods.where("workerUid", "==", workerUid)];
    if (typeof methods.orderBy === "function" && typeof methods.limit === "function") {
      queryConstraints.push(methods.orderBy("createdAt", "desc"), methods.limit(50));
    } else if (typeof methods.limit === "function") {
      queryConstraints.push(methods.limit(50));
    }
    const q = methods.query(colRef, ...queryConstraints);

    const snapshot = await methods.getDocs(q);
    const requests = [];

    snapshot.forEach((doc) => {
      const data = doc.data();
      if (!data) return;
      requests.push({
        id: doc.id,
        requestId: data.requestId || doc.id,
        ...data
      });
    });

    requests.sort((a, b) => {
      const timeA = parseAnyTimestampMs(a.createdAt);
      const timeB = parseAnyTimestampMs(b.createdAt);
      return timeB - timeA;
    });

    return requests;
  } catch (err) {
    console.warn("[JKFixHub Worker Dashboard] Requests fetch error:", err?.message || err);
    return [];
  }
}

/**
 * Loads service requests submitted by a customer from Cloud Firestore /requests.
 * Queries where customerId == customerUid to satisfy Firestore Security Rules.
 *
 * @param {string} customerUid - Authenticated customer's UID.
 * @returns {Promise<Array<object>>}
 */
/**
 * Cursor-paginated customer requests loader (newest first, deterministic cursor).
 * Ensures older requests never vanish behind a silent limit(50) cap.
 */
export async function getCustomerFirestoreRequestsPage(customerUid, { pageSize = 25, cursor = null } = {}) {
  if (!customerUid || typeof customerUid !== "string") {
    return { requests: [], hasMore: false, nextCursor: null, fromFirestore: false };
  }
  const safeSize = Math.max(1, Math.min(50, Number(pageSize) || 25));
  const { db } = await initializeFirestoreClient();
  const methods = await getFirestoreMethods();
  if (!db || !methods || typeof methods.collection !== "function") {
    return { requests: [], hasMore: false, nextCursor: null, fromFirestore: false };
  }
  const colRef = methods.collection(db, "requests");
  const constraints = [methods.where("customerId", "==", customerUid)];
  if (typeof methods.orderBy === "function") {
    constraints.push(methods.orderBy("createdAt", "desc"));
  }
  if (cursor && typeof methods.startAfter === "function") {
    constraints.push(methods.startAfter(cursor));
  }
  if (typeof methods.limit === "function") {
    constraints.push(methods.limit(safeSize + 1));
  }
  const snapshot = await methods.getDocs(methods.query(colRef, ...constraints));
  const rawDocs = [];
  snapshot.forEach((doc) => { if (doc && doc.id) rawDocs.push(doc); });
  const hasMore = rawDocs.length > safeSize;
  const pageDocs = hasMore ? rawDocs.slice(0, safeSize) : rawDocs;
  const nextCursor = hasMore ? pageDocs[pageDocs.length - 1] : null;
  const requests = pageDocs.map((doc) => {
    const data = doc.data() || {};
    return { id: doc.id, requestId: data.requestId || doc.id, ...data };
  });
  return { requests, hasMore, nextCursor, fromFirestore: true };
}

/**
 * Admin cursor-paginated loader for requests, reports, reviews, workers, or customers
 * so active jobs, open reports, and older records never disappear behind limit(100).
 */
export async function getAdminCollectionPage(collectionName, { pageSize = 50, cursor = null, orderByField = "createdAt" } = {}) {
  const allowed = new Set(["requests", "reports", "reviews", "workers", "users"]);
  if (!isSessionAuthorizedAdmin() || !allowed.has(collectionName)) {
    return { items: [], hasMore: false, nextCursor: null };
  }
  const safeSize = Math.max(1, Math.min(100, Number(pageSize) || 50));
  const { db } = await initializeFirestoreClient();
  const methods = await getFirestoreMethods();
  if (!db || !methods || typeof methods.collection !== "function") {
    return { items: [], hasMore: false, nextCursor: null };
  }
  const colRef = methods.collection(db, collectionName);
  const constraints = [];
  if (orderByField && typeof methods.orderBy === "function") {
    constraints.push(methods.orderBy(orderByField, "desc"));
  }
  if (cursor && typeof methods.startAfter === "function") {
    constraints.push(methods.startAfter(cursor));
  }
  if (typeof methods.limit === "function") {
    constraints.push(methods.limit(safeSize + 1));
  }
  const q = constraints.length && typeof methods.query === "function"
    ? methods.query(colRef, ...constraints)
    : colRef;
  const snap = await methods.getDocs(q);
  const rawDocs = [];
  snap.forEach((d) => { if (d && d.id) rawDocs.push(d); });
  const hasMore = rawDocs.length > safeSize;
  const pageDocs = hasMore ? rawDocs.slice(0, safeSize) : rawDocs;
  const nextCursor = hasMore ? pageDocs[pageDocs.length - 1] : null;
  const items = pageDocs.map((d) => ({ id: d.id, ...(typeof d.data === "function" ? d.data() : d.data) }));
  return { items, hasMore, nextCursor };
}

export async function getCustomerFirestoreRequests(customerUid, { limitCount = REQUESTS_FETCH_LIMIT } = {}) {
  if (!customerUid || typeof customerUid !== "string") return [];
  const safeLimit = Math.max(1, Math.min(100, Number(limitCount) || REQUESTS_FETCH_LIMIT));
  const dedupKey = `${customerUid}:${safeLimit}`;
  if (customerRequestsInFlight.has(dedupKey)) {
    const shared = await customerRequestsInFlight.get(dedupKey);
    return shared.map((r) => ({ ...r }));
  }

  const fetchPromise = (async () => {
    try {
      const { db } = await initializeFirestoreClient();
      const methods = await getFirestoreMethods();

      if (!db || !methods || typeof methods.collection !== "function") return [];

      const colRef = methods.collection(db, "requests");
      const constraints = [methods.where("customerId", "==", customerUid)];
      if (typeof methods.orderBy === "function" && typeof methods.limit === "function") {
        constraints.push(methods.orderBy("createdAt", "desc"), methods.limit(safeLimit));
      } else if (typeof methods.limit === "function") {
        constraints.push(methods.limit(safeLimit));
      }
      const q = methods.query(colRef, ...constraints);

      const snapshot = await methods.getDocs(q);
      const requests = [];

      snapshot.forEach((doc) => {
        const data = doc.data();
        if (!data) return;
        requests.push({
          id: doc.id,
          requestId: data.requestId || doc.id,
          ...data
        });
      });

      requests.sort((a, b) => {
        const timeA = parseAnyTimestampMs(a.createdAt);
        const timeB = parseAnyTimestampMs(b.createdAt);
        return timeB - timeA;
      });

      return requests;
    } catch (err) {
      console.warn("[JKFixHub Customer] Requests fetch error:", err?.message || err);
      return [];
    }
  })();

  customerRequestsInFlight.set(dedupKey, fetchPromise);
  try {
    const res = await fetchPromise;
    return res.map((r) => ({ ...r }));
  } finally {
    if (customerRequestsInFlight.get(dedupKey) === fetchPromise) {
      customerRequestsInFlight.delete(dedupKey);
    }
  }
}

/**
 * Updates the status of a service request in Cloud Firestore.
 * Enforces strict finite-state machine transitions:
 * - Worker: Pending -> Accepted, Pending -> Rejected, Accepted -> Completed
 * - Customer: Pending -> Cancelled
 * Rejects invalid jumps or replaying already resolved requests.
 *
 * @param {string} requestId - Request document ID.
 * @param {"Accepted"|"Rejected"|"Cancelled"|"Completed"} newStatus - Target status.
 * @param {string} actorUid - Authenticated UID of the actor.
 * @returns {Promise<{ success: boolean, requestId: string, status: string|null, error: string|null }>}
 */
export async function updateFirestoreRequestStatus(requestId, newStatus, actorUid) {
  if (!requestId || !newStatus || !actorUid) {
    return { success: false, requestId, status: null, error: "Missing required parameters." };
  }

  if (!["Accepted", "Rejected", "Cancelled", "Completed"].includes(newStatus)) {
    return { success: false, requestId, status: null, error: `Invalid status transition to ${newStatus}.` };
  }

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();

    if (!db || !methods || typeof methods.doc !== "function" || typeof methods.getDoc !== "function") {
      return { success: false, requestId, status: null, error: "Firestore client unavailable." };
    }

    const docRef = methods.doc(db, "requests", requestId);
    const docSnap = await methods.getDoc(docRef);

    if (!docSnap.exists()) {
      return { success: false, requestId, status: null, error: `Request #${requestId} not found.` };
    }

    const currentData = docSnap.data();

    // Authorization checks
    if (newStatus === "Accepted" || newStatus === "Rejected" || newStatus === "Completed") {
      if (currentData.workerUid !== actorUid) {
        return {
          success: false,
          requestId,
          status: currentData.status,
          error: "Unauthorized: You are not the worker assigned to this request."
        };
      }
    } else if (newStatus === "Cancelled") {
      if (currentData.customerId !== actorUid) {
        return {
          success: false,
          requestId,
          status: currentData.status,
          error: "Unauthorized: You are not the customer who created this request."
        };
      }
    }

    // Idempotency: Already in requested state
    if (currentData.status === newStatus) {
      return { success: true, requestId, status: newStatus, error: null };
    }

    // State machine guard:
    // - Worker completing must transition from an active accepted status
    // - Worker accepting/rejecting or customer cancelling must transition from "Pending"
    if (newStatus === "Completed") {
      if (!isActiveJobStatus(currentData.status)) {
        return {
          success: false,
          requestId,
          status: currentData.status,
          error: `Cannot complete request in "${currentData.status}" status. Request must be "Accepted" before completion.`
        };
      }
    } else {
      if (currentData.status !== "Pending") {
        return {
          success: false,
          requestId,
          status: currentData.status,
          error: `Cannot transition request from "${currentData.status}" to "${newStatus}". Only Pending requests can be updated.`
        };
      }
    }

    const nowIso = new Date().toISOString();
    const updatePayload = {
      status: newStatus,
      updatedAt: nowIso
    };
    if (newStatus === "Accepted") {
      updatePayload.acceptedAt = nowIso;
    } else if (newStatus === "Rejected") {
      updatePayload.rejectedAt = nowIso;
    } else if (newStatus === "Completed") {
      updatePayload.completedAt = nowIso;
      if (currentData.workerContactShared === true || "workerSharedPhone" in currentData) {
        const clearVal = typeof methods.deleteField === "function" ? methods.deleteField() : null;
        updatePayload.workerContactShared = false;
        updatePayload.workerSharedPhone = clearVal;
        updatePayload.contactSharedAt = clearVal;
      }
    } else if (newStatus === "Cancelled") {
      updatePayload.cancelledAt = nowIso;
    }

    await methods.updateDoc(docRef, updatePayload);

    if (newStatus === "Completed" || newStatus === "Cancelled") {
      try {
        const chatDocRef = methods.doc(db, "chats", requestId);
        const chatSnap = await methods.getDoc(chatDocRef);
        if (chatSnap && (typeof chatSnap.exists === "function" ? chatSnap.exists() : chatSnap.exists)) {
          await methods.updateDoc(chatDocRef, {
            status: "archived",
            closedReason: newStatus,
            archivedAt: nowIso
          });
        }
      } catch (_) {
        // Non-fatal if chat document was not initialized
      }
    }

    return {
      success: true,
      requestId,
      status: newStatus,
      error: null
    };
  } catch (err) {
    console.warn("[JKFixHub Request Lifecycle] Status update error:", err?.message || err);
    if (err?.code === "permission-denied") {
      let friendlyError = "Permission denied. You are not authorized to update this request.";
      if (newStatus === "Cancelled") {
        friendlyError = "Unable to cancel request. It may have already been accepted or is no longer pending.";
      } else if (newStatus === "Accepted" || newStatus === "Rejected") {
        friendlyError = "Unable to update request. It may have already been cancelled or is not assigned to you.";
      } else if (newStatus === "Completed") {
        friendlyError = "Unable to complete request. Only the assigned professional can complete an accepted request.";
      }
      return {
        success: false,
        requestId,
        status: null,
        error: friendlyError
      };
    }
    return {
      success: false,
      requestId,
      status: null,
      error: err?.message || "Failed to update request status in Firestore."
    };
  }
}

/**
 * Allows the assigned worker on an active Accepted/in_progress request to
 * explicitly enable or revoke direct WhatsApp & Call contact sharing.
 *
 * @param {string} requestId
 * @param {string} actorUid
 * @param {boolean} shareEnabled
 * @param {string|null} [rawPhone]
 * @returns {Promise<{ success: boolean, requestId: string, shared: boolean, phone?: string|null, error: string|null }>}
 */
export async function updateFirestoreWorkerContactShare(requestId, actorUid, shareEnabled, rawPhone = null) {
  if (!requestId || !actorUid) {
    return {
      success: false,
      requestId: requestId || "",
      shared: false,
      error: "Missing request or account details."
    };
  }

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.doc !== "function" || typeof methods.getDoc !== "function") {
      return {
        success: false,
        requestId,
        shared: false,
        error: "Firestore is not available right now."
      };
    }

    const docRef = methods.doc(db, "requests", requestId);
    const docSnap = await methods.getDoc(docRef);
    if (!docSnap || !(typeof docSnap.exists === "function" ? docSnap.exists() : docSnap.exists)) {
      return {
        success: false,
        requestId,
        shared: false,
        error: "Service request not found."
      };
    }

    const currentData = docSnap.data();
    if (currentData.workerUid !== actorUid) {
      return {
        success: false,
        requestId,
        shared: false,
        error: "Unauthorized: Only the assigned professional can manage contact sharing."
      };
    }

    if (!isActiveJobStatus(currentData.status)) {
      return {
        success: false,
        requestId,
        shared: false,
        error: `Direct contact sharing is only available on active accepted requests (current: ${currentData.status || "Pending"}).`
      };
    }

    const enable = Boolean(shareEnabled);
    const nowIso = new Date().toISOString();

    if (enable) {
      let normalized = normalizeIndianPhone(rawPhone);
      if (!normalized) {
        const userSnap = await methods.getDoc(methods.doc(db, "users", actorUid));
        const userExists = userSnap && (typeof userSnap.exists === "function" ? userSnap.exists() : userSnap.exists);
        if (userExists) {
          const uData = userSnap.data() || {};
          normalized = normalizeIndianPhone(uData.phone || uData.whatsapp || uData.contactPhone || null);
        }
      }

      if (!normalized) {
        return {
          success: false,
          requestId,
          shared: false,
          error: "Add a valid 10-digit Indian phone number to your profile before sharing WhatsApp & Call."
        };
      }

      await methods.updateDoc(docRef, {
        workerContactShared: true,
        workerSharedPhone: normalized.e164,
        contactSharedAt: nowIso,
        updatedAt: nowIso
      });

      return {
        success: true,
        requestId,
        shared: true,
        phone: normalized.e164,
        error: null
      };
    }

    const clearVal = typeof methods.deleteField === "function" ? methods.deleteField() : null;
    await methods.updateDoc(docRef, {
      workerContactShared: false,
      workerSharedPhone: clearVal,
      contactSharedAt: clearVal,
      updatedAt: nowIso
    });

    return {
      success: true,
      requestId,
      shared: false,
      phone: null,
      error: null
    };
  } catch (err) {
    console.warn("[JKFixHub Contact Handoff] Toggle error:", err?.message || err);
    if (err?.code === "permission-denied") {
      return {
        success: false,
        requestId,
        shared: false,
        error: "Permission denied. Only the assigned worker on an accepted request can update contact sharing."
      };
    }
    return {
      success: false,
      requestId,
      shared: false,
      error: err?.message || "Failed to update direct contact sharing setting."
    };
  }
}

// ==========================================
// #REALTIME_REQUEST_SUBSCRIPTIONS
// ==========================================

const activeRequestSubscriptions = new Map();
const activeChatSubscriptions = new Map();
const chatLastObservedMs = new Map();
let localChatSeq = 0;
const activeWorkerSubscriptions = new Map();

/**
 * Returns total count of active real-time listeners across requests, chats, and worker dashboards.
 * @returns {number}
 */
export function getActiveFirestoreListenersCount() {
  return activeRequestSubscriptions.size + activeChatSubscriptions.size + activeWorkerSubscriptions.size;
}

/**
 * Subscribes to real-time updates for a single request document in Cloud Firestore.
 * Automatically cleans up any previous listener for the same requestId to prevent duplication.
 *
 * @param {string} requestId - Request document ID.
 * @param {Function} onUpdate - Callback invoked with doc data on change.
 * @param {Function} [onError] - Optional error callback.
 * @returns {Promise<Function>} Resolves to an unsubscribe function.
 */
export async function subscribeToFirestoreRequest(requestId, onUpdate, onError) {
  if (!requestId || typeof onUpdate !== "function") {
    return () => {};
  }

  // Deduplicate: Clean up existing listener for this requestId if any
  if (activeRequestSubscriptions.has(requestId)) {
    try {
      const oldUnsub = activeRequestSubscriptions.get(requestId);
      if (typeof oldUnsub === "function") oldUnsub();
    } catch (err) {
      console.warn(`[JKFixHub Realtime] Error cleaning up previous listener for ${requestId}:`, err);
    }
    activeRequestSubscriptions.delete(requestId);
  }

  let isCleanedUp = false;

  const cleanup = (actualUnsubscribe) => {
    if (isCleanedUp) return;
    isCleanedUp = true;
    activeRequestSubscriptions.delete(requestId);
    if (typeof actualUnsubscribe === "function") {
      try {
        actualUnsubscribe();
      } catch (err) {
        console.warn(`[JKFixHub Realtime] Error during unsubscribe for ${requestId}:`, err);
      }
    }
  };

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();

    if (!db || !methods || typeof methods.doc !== "function" || typeof methods.onSnapshot !== "function") {
      console.warn("[JKFixHub Realtime] Firestore onSnapshot method unavailable.");
      return () => {};
    }

    const docRef = methods.doc(db, "requests", requestId);

    const actualUnsubscribe = methods.onSnapshot(
      docRef,
      (docSnap) => {
        if (isCleanedUp || !docSnap) return;
        const exists = typeof docSnap.exists === "function" ? docSnap.exists() : Boolean(docSnap.data);
        if (exists) {
          const rawData = typeof docSnap.data === "function" ? docSnap.data() : docSnap;
          if (rawData) {
            onUpdate({
              id: docSnap.id || requestId,
              requestId: rawData.requestId || docSnap.id || requestId,
              ...rawData
            });
          }
        }
      },
      (err) => {
        console.warn(`[JKFixHub Realtime] Error listening to request ${requestId}:`, err?.message || err);
        if (typeof onError === "function") onError(err);
      }
    );

    const unsubWrapper = () => cleanup(actualUnsubscribe);

    if (isCleanedUp) {
      if (typeof actualUnsubscribe === "function") actualUnsubscribe();
      return () => {};
    }

    activeRequestSubscriptions.set(requestId, unsubWrapper);
    return unsubWrapper;
  } catch (err) {
    console.warn(`[JKFixHub Realtime] Failed to subscribe to request ${requestId}:`, err?.message || err);
    return () => {};
  }
}

/**
 * Stops and clears any active Firestore subscription for a specific worker.
 * @param {string} workerUid
 */
export function unsubscribeWorkerFirestoreRequests(workerUid) {
  if (!workerUid) return;
  const workerKey = String(workerUid);
  if (activeWorkerSubscriptions.has(workerKey)) {
    try {
      const unsub = activeWorkerSubscriptions.get(workerKey);
      if (typeof unsub === "function") unsub();
    } catch (err) {
      console.warn(`[JKFixHub Worker Realtime] Error stopping listener for ${workerKey}:`, err);
    }
    activeWorkerSubscriptions.delete(workerKey);
  }
}

/**
 * Subscribes to real-time updates for service requests assigned to an authenticated worker.
 * Queries Firestore /requests where workerUid == workerUid.
 * Deduplicates active listeners for the worker and returns an unsubscribe function.
 *
 * @param {string} workerUid - Authenticated worker UID.
 * @param {Function} onUpdate - Callback invoked with Array<object> of updated requests.
 * @param {Function} [onError] - Optional callback invoked on listener errors or permission failures.
 * @returns {Promise<Function>} Resolves to an unsubscribe function.
 */
export async function subscribeToWorkerFirestoreRequests(workerUid, onUpdate, onError) {
  if (!workerUid || typeof onUpdate !== "function") {
    return () => {};
  }

  const workerKey = String(workerUid);

  // Deduplicate: Clean up existing listener for this worker if any
  unsubscribeWorkerFirestoreRequests(workerKey);

  let isCleanedUp = false;

  const cleanup = (actualUnsubscribe) => {
    if (isCleanedUp) return;
    isCleanedUp = true;
    activeWorkerSubscriptions.delete(workerKey);
    if (typeof actualUnsubscribe === "function") {
      try {
        actualUnsubscribe();
      } catch (err) {
        console.warn(`[JKFixHub Worker Realtime] Error during unsubscribe for ${workerKey}:`, err);
      }
    }
  };

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();

    if (
      !db ||
      !methods ||
      typeof methods.collection !== "function" ||
      typeof methods.query !== "function" ||
      typeof methods.where !== "function" ||
      typeof methods.onSnapshot !== "function"
    ) {
      console.warn("[JKFixHub Worker Realtime] Firestore onSnapshot or query methods unavailable.");
      if (typeof onError === "function") {
        onError(new Error("Real-time requests service is currently unavailable."));
      }
      return () => {};
    }

    const colRef = methods.collection(db, "requests");
    const queryConstraints = [methods.where("workerUid", "==", workerKey)];
    if (typeof methods.orderBy === "function" && typeof methods.limit === "function") {
      queryConstraints.push(methods.orderBy("createdAt", "desc"), methods.limit(50));
    } else if (typeof methods.limit === "function") {
      queryConstraints.push(methods.limit(50));
    }
    const q = methods.query(colRef, ...queryConstraints);

    const actualUnsubscribe = methods.onSnapshot(
      q,
      (snapshot) => {
        if (isCleanedUp || !snapshot) return;
        const requests = [];
        if (typeof snapshot.forEach === "function") {
          snapshot.forEach((doc) => {
            const data = typeof doc.data === "function" ? doc.data() : doc;
            if (!data) return;
            requests.push({
              id: doc.id,
              requestId: data.requestId || doc.id,
              ...data
            });
          });
        }
        requests.sort((a, b) => {
          if (a.status === "Pending" && b.status !== "Pending") return -1;
          if (a.status !== "Pending" && b.status === "Pending") return 1;
          return parseAnyTimestampMs(b.createdAt) - parseAnyTimestampMs(a.createdAt);
        });
        onUpdate(requests);
      },
      (err) => {
        console.warn(`[JKFixHub Worker Realtime] Error listening to requests for worker ${workerKey}:`, err?.message || err);
        if (typeof onError === "function") onError(err);
      }
    );

    const unsubWrapper = () => cleanup(actualUnsubscribe);

    if (isCleanedUp) {
      if (typeof actualUnsubscribe === "function") actualUnsubscribe();
      return () => {};
    }

    activeWorkerSubscriptions.set(workerKey, unsubWrapper);
    return unsubWrapper;
  } catch (err) {
    console.warn(`[JKFixHub Worker Realtime] Failed to subscribe to worker ${workerKey}:`, err?.message || err);
    if (typeof onError === "function") onError(err);
    return () => {};
  }
}

/**
 * Retrieves a single service request by its ID from Firestore /requests/{requestId}.
 *
 * @param {string} requestId - Unique ID of request.
 * @returns {Promise<object|null>}
 */
export async function getFirestoreRequestById(requestId) {
  if (!requestId) return null;
  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.doc !== "function" || typeof methods.getDoc !== "function") {
      return null;
    }
    const docRef = methods.doc(db, "requests", requestId);
    const snap = await methods.getDoc(docRef);
    if (!snap || (typeof snap.exists === "function" ? !snap.exists() : !snap.exists)) {
      return null;
    }
    const data = typeof snap.data === "function" ? snap.data() : snap;
    return {
      id: snap.id || requestId,
      requestId: data.requestId || snap.id || requestId,
      ...data
    };
  } catch (err) {
    console.warn(`[JKFixHub Chat] Error fetching request #${requestId}:`, err?.message || err);
    return null;
  }
}

/**
 * Ensures a private Firestore conversation document exists under /chats/{chatId}.
 * The chatId is deterministically requestId.
 *
 * @param {object} requestData - The service request document.
 * @param {string} actorUid - Authenticated UID (customer or worker).
 * @returns {Promise<{ success: boolean, conversation: object|null, error: string|null }>}
 */
export async function getOrCreateFirestoreConversation(requestData, actorUid) {
  if (!requestData || !requestData.id) {
    return { success: false, conversation: null, error: "Invalid request data for chat." };
  }

  const chatId = String(requestData.id);
  const customerId = requestData.customerId || requestData.customerUid;
  const workerUid = requestData.workerUid || requestData.workerId;

  if (!customerId || !workerUid) {
    return { success: false, conversation: null, error: "Missing customer or worker identifier." };
  }

  if (actorUid && actorUid !== customerId && actorUid !== workerUid) {
    return { success: false, conversation: null, error: "Unauthorized: You are not a participant in this conversation." };
  }

  const conversationPayload = {
    id: chatId,
    requestId: chatId,
    customerId,
    customerUid: customerId,
    customerName: requestData.customerName || "Customer",
    workerId: workerUid,
    workerUid,
    workerName: requestData.workerName || "Worker",
    service: requestData.service || "",
    district: requestData.district || "",
    participants: [customerId, workerUid],
    status: "active",
    createdAt: requestData.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();

    if (!db || !methods || typeof methods.doc !== "function" || typeof methods.getDoc !== "function" || typeof methods.setDoc !== "function") {
      return { success: false, conversation: null, error: "Firestore service is unavailable." };
    }

    const docRef = methods.doc(db, "chats", chatId);
    const docSnap = await methods.getDoc(docRef);

    if (docSnap && (typeof docSnap.exists === "function" ? docSnap.exists() : docSnap.exists)) {
      const data = typeof docSnap.data === "function" ? docSnap.data() : docSnap;
      return {
        success: true,
        conversation: {
          id: docSnap.id || chatId,
          ...data
        },
        error: null
      };
    }

    await methods.setDoc(docRef, conversationPayload);
    return {
      success: true,
      conversation: conversationPayload,
      error: null
    };
  } catch (err) {
    console.warn(`[JKFixHub Chat] Conversation get/create error for ${chatId}:`, err?.message || err);
    return {
      success: false,
      conversation: null,
      error: "Failed to access or create chat conversation."
    };
  }
}

/**
 * Writes a new chat message into /chats/{chatId}/messages/{messageId}.
 *
 * @param {object} params
 * @param {string} params.chatId - The conversation ID (requestId).
 * @param {string} params.text - The message body.
 * @param {string} params.senderUid - The sender UID (must equal auth UID).
 * @param {string} params.senderName - The sender's display name.
 * @param {"customer"|"worker"} params.senderRole - The sender's role.
 * @returns {Promise<{ success: boolean, message: object|null, error: string|null }>}
 */
export async function sendFirestoreChatMessage({ chatId, text, senderUid, senderName, senderRole }) {
  if (!chatId || !text || !senderUid) {
    return { success: false, message: null, error: "Missing required chat message parameters." };
  }

  const trimmedText = String(text).trim();
  if (!trimmedText || trimmedText.length > 1000) {
    return { success: false, message: null, error: "Message must be between 1 and 1,000 characters." };
  }

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();

    if (!db || !methods || typeof methods.collection !== "function" || typeof methods.addDoc !== "function") {
      return { success: false, message: null, error: "Firestore service is unavailable." };
    }

    try {
      const request = await getFirestoreRequestById(chatId);
      if (request && request.status !== "Accepted") {
        return {
          success: false,
          message: null,
          error: `Cannot send message. Service request is ${request.status || "closed"}.`
        };
      }
    } catch (_) {
    }

    const { createdAtIso, clientSeq } = buildNextOutgoingTimestamps({
      lastObservedMs: chatLastObservedMs.get(chatId) || 0,
      localSeq: localChatSeq
    });
    localChatSeq = clientSeq;
    chatLastObservedMs.set(chatId, parseAnyTimestampMs(createdAtIso));

    const messagePayload = {
      chatId,
      senderId: senderUid,
      senderUid: senderUid,
      senderName: senderName || "User",
      senderRole: senderRole || "customer",
      text: trimmedText,
      createdAt: createdAtIso,
      clientSeq
    };
    if (typeof methods.serverTimestamp === "function") {
      messagePayload.serverCreatedAt = methods.serverTimestamp();
    }

    const messagesCol = methods.collection(db, "chats", chatId, "messages");
    const docRef = await methods.addDoc(messagesCol, messagePayload);

    try {
      if (typeof methods.updateDoc === "function") {
        const chatDocRef = methods.doc(db, "chats", chatId);
        await methods.updateDoc(chatDocRef, {
          updatedAt: createdAtIso,
          lastMessageText: trimmedText
        });
      }
    } catch (_) {}

    return {
      success: true,
      message: {
        id: docRef.id,
        ...messagePayload
      },
      error: null
    };
  } catch (err) {
    console.warn(`[JKFixHub Chat] Error sending message to ${chatId}:`, err?.message || err);
    return {
      success: false,
      message: null,
      error: "Failed to send message."
    };
  }
}

/**
 * Subscribes to real-time chat messages for /chats/{chatId}/messages.
 *
 * @param {string} chatId - Conversation ID.
 * @param {Function} onUpdate - Callback with sorted Array of message objects.
 * @param {Function} [onError] - Callback on error.
 * @returns {Promise<Function>} Unsubscribe function.
 */
export async function subscribeToFirestoreChatMessages(chatId, onUpdate, onError) {
  if (!chatId || typeof onUpdate !== "function") {
    return () => {};
  }

  if (activeChatSubscriptions.has(chatId)) {
    try {
      const prev = activeChatSubscriptions.get(chatId);
      if (typeof prev === "function") prev();
    } catch (err) {
      console.warn(`[JKFixHub Chat] Error cleaning up previous listener for ${chatId}:`, err);
    }
    activeChatSubscriptions.delete(chatId);
  }

  let isCleanedUp = false;

  const cleanup = (actualUnsubscribe) => {
    if (isCleanedUp) return;
    isCleanedUp = true;
    activeChatSubscriptions.delete(chatId);
    if (typeof actualUnsubscribe === "function") {
      try {
        actualUnsubscribe();
      } catch (err) {
        console.warn(`[JKFixHub Chat] Error during chat unsubscribe for ${chatId}:`, err);
      }
    }
  };

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();

    if (!db || !methods || typeof methods.collection !== "function" || typeof methods.onSnapshot !== "function") {
      if (typeof onError === "function") {
        onError(new Error("Firestore service is unavailable."));
      }
      return () => {};
    }

    const messagesCol = methods.collection(db, "chats", chatId, "messages");
    const messagesQuery =
      typeof methods.query === "function" &&
      typeof methods.orderBy === "function" &&
      typeof methods.limit === "function"
        ? methods.query(messagesCol, methods.orderBy("createdAt", "desc"), methods.limit(100))
        : messagesCol;

    const actualUnsubscribe = methods.onSnapshot(
      messagesQuery,
      (snapshot) => {
        if (isCleanedUp || !snapshot) return;
        const messages = [];
        let maxSeenMs = chatLastObservedMs.get(chatId) || 0;
        if (typeof snapshot.forEach === "function") {
          snapshot.forEach((doc) => {
            let data = null;
            if (typeof doc.data === "function") {
              try {
                data = doc.data({ serverTimestamps: "estimate" });
              } catch (_) {
                data = doc.data();
              }
            } else {
              data = doc;
            }
            if (data) {
              const hasPendingWrites = Boolean(doc.metadata && doc.metadata.hasPendingWrites);
              const canonicalMs =
                parseAnyTimestampMs(data.serverCreatedAt) ||
                parseAnyTimestampMs(data.sentAt) ||
                parseAnyTimestampMs(data.timestamp) ||
                parseAnyTimestampMs(data.createdAt);
              if (!hasPendingWrites && canonicalMs > maxSeenMs) {
                maxSeenMs = canonicalMs;
              }
              messages.push({
                id: doc.id,
                ...data,
                _hasPendingWrites: hasPendingWrites
              });
            }
          });
        }
        if (maxSeenMs > 0) {
          chatLastObservedMs.set(chatId, maxSeenMs);
        }
        const sorted = sortChatMessages(messages);
        onUpdate(sorted);
      },
      (err) => {
        console.warn(`[JKFixHub Chat] Error listening to messages for ${chatId}:`, err?.message || err);
        if (typeof onError === "function") onError(err);
      }
    );

    const unsubWrapper = () => cleanup(actualUnsubscribe);

    if (isCleanedUp) {
      if (typeof actualUnsubscribe === "function") actualUnsubscribe();
      return () => {};
    }

    activeChatSubscriptions.set(chatId, unsubWrapper);
    return unsubWrapper;
  } catch (err) {
    console.warn(`[JKFixHub Chat] Failed to subscribe to chat ${chatId}:`, err?.message || err);
    if (typeof onError === "function") onError(err);
    return () => {};
  }
}

/**
 * Unsubscribes all active Firestore real-time listeners across the application.
 * Called on user logout or session reset.
 */
export function unsubscribeAllFirestoreListeners() {
  for (const [id, unsub] of activeRequestSubscriptions.entries()) {
    try {
      if (typeof unsub === "function") unsub();
    } catch (err) {
      console.warn(`[JKFixHub Realtime] Error cleaning up listener for ${id}:`, err);
    }
  }
  activeRequestSubscriptions.clear();

  for (const [id, unsub] of activeChatSubscriptions.entries()) {
    try {
      if (typeof unsub === "function") unsub();
    } catch (err) {
      console.warn(`[JKFixHub Chat] Error cleaning up chat listener for ${id}:`, err);
    }
  }
  activeChatSubscriptions.clear();
  chatLastObservedMs.clear();
  localChatSeq = 0;

  for (const [id, unsub] of activeWorkerSubscriptions.entries()) {
    try {
      if (typeof unsub === "function") unsub();
    } catch (err) {
      console.warn(`[JKFixHub Worker Realtime] Error cleaning up worker listener for ${id}:`, err);
    }
  }
  activeWorkerSubscriptions.clear();

  if (typeof activeAdminCustomersUnsub === "function") {
    try { activeAdminCustomersUnsub(); } catch (_) {}
    activeAdminCustomersUnsub = null;
  }
}

// ==========================================
// #SAFETY_REPORTS_PERSISTENCE
// ==========================================

/**
 * Creates and persists a Trust & Safety report in Cloud Firestore /reports collection.
 * Validates reporter identity, target type, and sanitized report content.
 *
 * @param {object} reportData
 * @param {string} reportData.reporterUid - Authenticated reporter UID.
 * @param {string} reportData.targetType - "worker" | "customer" | "review" | "message"
 * @param {string} reportData.targetId - ID of the reported entity
 * @param {string} reportData.reason - Incident reason code
 * @param {string} reportData.description - Detailed incident explanation
 * @returns {Promise<{ success: boolean, reportId: string|null, report: object|null, error: string|null }>}
 */
export async function createFirestoreReport(reportData) {
  const reporterUid = reportData?.reporterUid || reportData?.reporterId;
  const targetType = reportData?.targetType;
  const targetId = reportData?.targetId;
  const reason = reportData?.reason;
  const description = reportData?.description;

  if (!reporterUid || !targetType || !targetId || !reason || !description) {
    return {
      success: false,
      reportId: null,
      report: null,
      error: "Missing required safety report fields."
    };
  }

  const allowedTargetTypes = ["worker", "customer", "review", "message", "chat"];
  if (!allowedTargetTypes.includes(targetType)) {
    return {
      success: false,
      reportId: null,
      report: null,
      error: "Invalid report target type."
    };
  }

  const cleanTargetId = String(targetId).trim();
  if (cleanTargetId === String(reporterUid)) {
    return {
      success: false,
      reportId: null,
      report: null,
      error: "You cannot report your own account."
    };
  }

  if (cleanTargetId.length === 0 || cleanTargetId.length > 128 || /[/\\.\0]/.test(cleanTargetId)) {
    return {
      success: false,
      reportId: null,
      report: null,
      error: "Invalid target identifier."
    };
  }

  const cleanDescription = String(description).trim();
  if (cleanDescription.length < 5 || cleanDescription.length > 2000) {
    return {
      success: false,
      reportId: null,
      report: null,
      error: "Report description must be between 5 and 2,000 characters."
    };
  }

  const generateId = () => `rep-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
  const finalReportId = reportData.id || reportData.reportId || generateId();

  const docPayload = {
    id: finalReportId,
    reportId: finalReportId,
    reporterUid: String(reporterUid),
    reporterId: String(reporterUid),
    targetType: String(targetType),
    targetId: String(targetId).trim(),
    reason: String(reason).trim(),
    description: cleanDescription,
    status: "open",
    createdAt: new Date().toISOString(),
    resolvedAt: null,
    resolvedBy: null
  };

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();

    if (db && methods && typeof methods.collection === "function" && typeof methods.setDoc === "function") {
      const docRef = methods.doc(db, "reports", finalReportId);
      await methods.setDoc(docRef, docPayload);

      return {
        success: true,
        reportId: finalReportId,
        report: docPayload,
        error: null
      };
    }

    return {
      success: false,
      reportId: null,
      report: null,
      error: "Trust & Safety database is unavailable. Please check your connection and try again."
    };
  } catch (err) {
    console.warn("[JKFixHub Report] Direct Firestore write encountered:", err?.message || err);
    if (err?.code === "permission-denied") {
      return {
        success: false,
        reportId: null,
        report: null,
        error: "Permission denied. Ensure you are signed in to submit a safety report."
      };
    }
    return {
      success: false,
      reportId: null,
      report: null,
      error: err?.message || "Failed to submit safety report. Please try again."
    };
  }
}

// ==========================================
// #CUSTOMER_REVIEWS_PERSISTENCE
// ==========================================

/**
 * Safely checks whether a review document already exists in /reviews.
 * Note: Under /reviews/{reviewId} allow-read rules (`resource.data.status == "published"`),
 * reading a non-existent doc throws `permission-denied`, so absence must fail open to `null`
 * and let `setDoc` enforce `allow create` rules atomically.
 * @param {object} methods
 * @param {object} reviewRef
 * @returns {Promise<object|null>}
 */
async function readExistingReviewDocSafely(methods, reviewRef) {
  try {
    const snap = await methods.getDoc(reviewRef);
    return snap.exists() ? snap.data() : null;
  } catch {
    return null;
  }
}

/**
 * Creates and persists a customer review in Cloud Firestore /reviews collection.
 * Enforces that:
 * - Reviewer is the authenticated customer who created the request.
 * - Underlying service request authoritatively has status "Completed".
 * - Exactly one review per request (idempotent / duplicate prevention).
 * - Rating is strictly bounded between 1 and 5.
 *
 * @param {object} reviewData
 * @param {string} reviewData.customerId - Authenticated customer UID.
 * @param {string} reviewData.requestId - ID of the completed service request.
 * @param {number} reviewData.rating - Integer rating 1 to 5.
 * @param {string} reviewData.text - Review commentary.
 * @returns {Promise<{ success: boolean, reviewId: string|null, review: object|null, error: string|null }>}
 */
export async function createFirestoreReview(reviewData) {
  const customerId = reviewData?.customerId || reviewData?.customerUid;
  const requestId = reviewData?.requestId;
  const rating = Number(reviewData?.rating);
  const text = typeof reviewData?.text === "string" ? reviewData.text.trim() : "";
  const tags = sanitizeReviewTags(reviewData?.tags);

  if (!customerId || !requestId || !Number.isInteger(rating) || rating < 1 || rating > 5 || text.length > 1200) {
    return {
      success: false,
      reviewId: null,
      review: null,
      error: "Missing or invalid review fields (rating must be an integer between 1 and 5)."
    };
  }

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();

    if (!db || !methods || typeof methods.doc !== "function" || typeof methods.getDoc !== "function" || typeof methods.setDoc !== "function") {
      return {
        success: false,
        reviewId: null,
        review: null,
        error: "Reviews database is unavailable. Please check your connection and try again."
      };
    }

    // 1. Authoritatively fetch the underlying service request from Firestore
    const reqRef = methods.doc(db, "requests", requestId);
    const reqSnap = await methods.getDoc(reqRef);

    if (!reqSnap.exists()) {
      return {
        success: false,
        reviewId: null,
        review: null,
        error: `Service request #${requestId} not found.`
      };
    }

    const requestDoc = reqSnap.data();

    // 2. Ownership check: caller must be the customer on the request
    if (requestDoc.customerId !== customerId) {
      return {
        success: false,
        reviewId: null,
        review: null,
        error: "Unauthorized: You can only submit reviews for your own service requests."
      };
    }

    // 2b. Self-review prevention: caller cannot be the assigned worker
    if (requestDoc.workerUid === customerId || (requestDoc.workerId && String(requestDoc.workerId) === String(customerId))) {
      return {
        success: false,
        reviewId: null,
        review: null,
        error: "Workers cannot submit reviews for their own service requests."
      };
    }

    // 3. Completion check: request must be Completed
    if (requestDoc.status !== "Completed") {
      return {
        success: false,
        reviewId: null,
        review: null,
        error: `Reviews can only be submitted for completed service requests. Current status: "${requestDoc.status}".`
      };
    }

    // 4. Duplicate check: verify no review exists under canonical requestId OR legacy rev-<requestId>
    const finalReviewId = requestId;
    const reviewRef = methods.doc(db, "reviews", finalReviewId);
    const existingReview = await readExistingReviewDocSafely(methods, reviewRef);

    if (existingReview) {
      return {
        success: false,
        reviewId: finalReviewId,
        review: existingReview,
        error: "A review has already been submitted for this service request."
      };
    }

    const legacyReview = await readExistingReviewDocSafely(methods, methods.doc(db, "reviews", `rev-${finalReviewId}`));
    if (legacyReview) {
      return {
        success: false,
        reviewId: `rev-${finalReviewId}`,
        review: legacyReview,
        error: "A review has already been submitted for this service request."
      };
    }

    const workerId = requestDoc.workerUid || (requestDoc.workerId ? String(requestDoc.workerId) : null) || reviewData.workerId || null;
    const workerName = requestDoc.workerName || reviewData.workerName || "Service Professional";
    const customerName = requestDoc.customerName || reviewData.customerName || "Customer";
    const nowIso = new Date().toISOString();
    const nowMs = Date.now();

    const docPayload = {
      id: finalReviewId,
      reviewId: finalReviewId,
      reviewType: "verified_work",
      requestId,
      customerId: String(customerId),
      customerName: String(customerName).trim(),
      workerUid: String(workerId),
      workerId: String(workerId),
      workerName: String(workerName).trim(),
      service: requestDoc.service || null,
      district: requestDoc.district || null,
      verifiedService: true,
      rating,
      text,
      tags,
      status: "published",
      createdAt: nowIso,
      createdAtMs: nowMs,
      updatedAt: null,
      editedAt: null,
      editCount: 0,
      editHistory: [],
      moderationHistory: [],
      workerReply: null,
      workerReplyAt: null,
      workerReplyUpdatedAt: null
    };

    await methods.setDoc(reviewRef, docPayload);
    invalidatePublicWorkersCache();
    invalidateWorkerReviewsCache(String(workerId));

    return {
      success: true,
      reviewId: finalReviewId,
      review: docPayload,
      error: null
    };
  } catch (err) {
    console.warn("[JKFixHub Review] Direct Firestore write encountered:", err?.message || err);
    if (err?.code === "permission-denied") {
      return {
        success: false,
        reviewId: null,
        review: null,
        error: "Permission denied. Reviews may only be submitted by the active verified customer for completed requests."
      };
    }
    return {
      success: false,
      reviewId: null,
      review: null,
      error: err?.message || "Failed to submit review. Please try again."
    };
  }
}

/**
 * Creates an Unverified Experience Review (general feedback without a completed service request).
 * Uses canonical deterministic document ID `unv-${workerUid}-${customerId}` so each active
 * authenticated customer can submit at most one unverified experience review per worker.
 * Strictly sets `reviewType: "unverified_experience"`, `verifiedService: false`, `requestId: null`.
 * Server-side enforced by `isValidUnverifiedReviewCreation()` in firestore.rules.
 */
export async function createFirestoreUnverifiedReview(reviewData) {
  const customerId = reviewData?.customerId || reviewData?.customerUid;
  const workerUid = reviewData?.workerUid || reviewData?.workerId;
  const rating = Number(reviewData?.rating);
  const text = typeof reviewData?.text === "string" ? reviewData.text.trim() : "";
  const tags = sanitizeReviewTags(reviewData?.tags);

  if (!customerId || !workerUid || !Number.isInteger(rating) || rating < 1 || rating > 5 || text.length > 1200) {
    return {
      success: false,
      reviewId: null,
      review: null,
      error: "Missing or invalid review fields (rating must be an integer between 1 and 5)."
    };
  }

  if (String(customerId) === String(workerUid)) {
    return {
      success: false,
      reviewId: null,
      review: null,
      error: "Workers cannot submit reviews for themselves."
    };
  }

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.doc !== "function" || typeof methods.getDoc !== "function" || typeof methods.setDoc !== "function") {
      return {
        success: false,
        reviewId: null,
        review: null,
        error: "Reviews database is unavailable. Please check your connection and try again."
      };
    }

    const cleanWorkerUid = String(workerUid).trim();
    const cleanCustomerId = String(customerId).trim();
    const finalReviewId = `unv-${cleanWorkerUid}-${cleanCustomerId}`;
    const reviewRef = methods.doc(db, "reviews", finalReviewId);

    const existingReview = await readExistingReviewDocSafely(methods, reviewRef);
    if (existingReview) {
      return {
        success: false,
        reviewId: finalReviewId,
        review: existingReview,
        error: "You have already submitted an unverified experience review for this worker."
      };
    }

    let workerName = reviewData.workerName || "Service Professional";
    let service = reviewData.service || null;
    let district = reviewData.district || null;
    try {
      const workerSnap = await methods.getDoc(methods.doc(db, "workers", cleanWorkerUid));
      if (!workerSnap.exists()) {
        return {
          success: false,
          reviewId: null,
          review: null,
          error: "Worker profile not found."
        };
      }
      const wData = workerSnap.data() || {};
      workerName = wData.name || workerName;
      service = wData.service || service;
      district = wData.district || district;
    } catch {}

    const customerName = reviewData.customerName || "Customer";
    const nowIso = new Date().toISOString();
    const nowMs = Date.now();

    const docPayload = {
      id: finalReviewId,
      reviewId: finalReviewId,
      reviewType: "unverified_experience",
      requestId: null,
      customerId: cleanCustomerId,
      customerName: String(customerName).trim(),
      workerUid: cleanWorkerUid,
      workerId: cleanWorkerUid,
      workerName: String(workerName).trim(),
      service,
      district,
      verifiedService: false,
      rating,
      text,
      tags,
      status: "published",
      createdAt: nowIso,
      createdAtMs: nowMs,
      updatedAt: null,
      editedAt: null,
      editCount: 0,
      editHistory: [],
      moderationHistory: [],
      workerReply: null,
      workerReplyAt: null,
      workerReplyUpdatedAt: null
    };

    await methods.setDoc(reviewRef, docPayload);
    invalidatePublicWorkersCache();
    invalidateWorkerReviewsCache(cleanWorkerUid);

    return {
      success: true,
      reviewId: finalReviewId,
      review: docPayload,
      error: null
    };
  } catch (err) {
    console.warn("[JKFixHub Review] Unverified review write error:", err?.message || err);
    if (err?.code === "permission-denied") {
      return {
        success: false,
        reviewId: null,
        review: null,
        error: "Permission denied. Only active signed-in customers can submit one general feedback review per worker."
      };
    }
    return {
      success: false,
      reviewId: null,
      review: null,
      error: err?.message || "Failed to submit feedback. Please try again."
    };
  }
}

/**
 * Looks up an existing Unverified Experience Review by a customer for a worker.
 */
export async function getFirestoreUnverifiedReview(workerUid, customerId) {
  if (!workerUid || !customerId) return null;
  return getFirestoreReviewById(`unv-${String(workerUid).trim()}-${String(customerId).trim()}`);
}

/**
 * Updates a customer's own published review within the 24-hour edit window.
 * Preserves an append-only editHistory audit trail and keeps ownership/worker identity immutable.
 * Server-side enforced by isValidCustomerReviewEdit() in firestore.rules.
 */
export async function updateFirestoreCustomerReview(reviewId, { rating, text = "", tags = [], customerId }) {
  const numRating = Number(rating);
  const cleanText = typeof text === "string" ? text.trim() : "";
  const cleanTags = sanitizeReviewTags(tags);

  if (!reviewId || !customerId || !Number.isInteger(numRating) || numRating < 1 || numRating > 5 || cleanText.length > 1200) {
    return { success: false, review: null, error: "Invalid review edit parameters." };
  }

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.doc !== "function" || typeof methods.getDoc !== "function" || typeof methods.updateDoc !== "function") {
      return { success: false, review: null, error: "Reviews database unavailable." };
    }

    const reviewRef = methods.doc(db, "reviews", String(reviewId));
    const snap = await methods.getDoc(reviewRef);
    if (!snap.exists()) {
      return { success: false, review: null, error: "Review not found." };
    }

    const prev = snap.data() || {};
    if (prev.customerId !== customerId) {
      return { success: false, review: null, error: "You can only edit your own review." };
    }
    if (prev.status !== "published") {
      return { success: false, review: null, error: "Moderated or hidden reviews cannot be edited." };
    }

    const createdMs = typeof prev.createdAtMs === "number"
      ? prev.createdAtMs
      : (prev.createdAt ? Date.parse(String(prev.createdAt)) : NaN);
    if (Number.isNaN(createdMs) || Date.now() > createdMs + REVIEW_EDIT_WINDOW_MS) {
      return { success: false, review: null, error: "The 24-hour edit window for this review has expired." };
    }

    const prevHistory = Array.isArray(prev.editHistory) ? prev.editHistory : [];
    if (prevHistory.length >= 10) {
      return { success: false, review: null, error: "Maximum number of edits reached for this review." };
    }

    const nowIso = new Date().toISOString();
    const nextHistory = [
      ...prevHistory,
      {
        previousRating: prev.rating,
        previousText: prev.text || "",
        previousTags: Array.isArray(prev.tags) ? prev.tags : [],
        editedAt: nowIso
      }
    ];

    const updates = {
      rating: numRating,
      text: cleanText,
      tags: cleanTags,
      editedAt: nowIso,
      updatedAt: nowIso,
      editCount: nextHistory.length,
      editHistory: nextHistory
    };

    await methods.updateDoc(reviewRef, updates);
    invalidatePublicWorkersCache();
    invalidateWorkerReviewsCache(prev.workerUid || (prev.workerId != null ? String(prev.workerId) : null));

    return {
      success: true,
      review: { id: snap.id, ...prev, ...updates },
      error: null
    };
  } catch (err) {
    console.warn("[JKFixHub Review] Customer review edit error:", err?.message || err);
    if (err?.code === "permission-denied") {
      return { success: false, review: null, error: "Edit denied. Reviews can only be edited by the author within 24 hours of submission." };
    }
    return { success: false, review: null, error: err?.message || "Failed to update review." };
  }
}

// Short-term per-worker reviews TTL cache + in-flight dedup (protects Spark read quota)
const WORKER_REVIEWS_CACHE_TTL_MS = 45000;
const workerReviewsCache = new Map();
const workerReviewsInFlight = new Map();
const workerReviewsGeneration = new Map();
let globalWorkerReviewsGeneration = 0;

function isLegacyWorkerIdentifier(targetId) {
  return /^\d+$/.test(targetId) || /^(?:demo-worker-|worker-)\d+$/i.test(targetId);
}

function getWorkerReviewsGen(targetId) {
  return workerReviewsGeneration.get(targetId) || 0;
}

function cloneWorkerReviewsResult(entry) {
  return {
    reviews: Array.isArray(entry?.reviews) ? entry.reviews.map((r) => ({ ...r })) : [],
    fromFirestore: Boolean(entry?.fromFirestore)
  };
}

/**
 * Invalidates the per-worker reviews TTL cache and in-flight requests.
 * Call with a workerId after submitting, editing, moderating, or replying to a review,
 * or without arguments to clear all cached worker review lists.
 * @param {string|number|null} [workerId]
 */
export function invalidateWorkerReviewsCache(workerId = null) {
  if (workerId !== null && workerId !== undefined && String(workerId).trim()) {
    const key = String(workerId).trim();
    workerReviewsGeneration.set(key, getWorkerReviewsGen(key) + 1);
    workerReviewsCache.delete(key);
    workerReviewsInFlight.delete(key);
    return;
  }
  globalWorkerReviewsGeneration += 1;
  workerReviewsCache.clear();
  workerReviewsInFlight.clear();
  workerReviewsGeneration.clear();
}

async function fetchWorkerReviewsUncached(targetId, { includeLegacyQuery = false } = {}) {
  const { db } = await initializeFirestoreClient();
  const methods = await getFirestoreMethods();

  if (!db || !methods || typeof methods.collection !== "function" || typeof methods.getDocs !== "function") {
    return { reviews: [], fromFirestore: false };
  }

  const colRef = methods.collection(db, "reviews");
  const collectedById = new Map();

  const collectSnap = (snap) => {
    if (!snap || typeof snap.forEach !== "function") return;
    snap.forEach((doc) => {
      const data = typeof doc.data === "function" ? doc.data() : doc;
      if (!data) return;
      if (String(data.workerUid) === targetId || String(data.workerId) === targetId) {
        if (data.status === "published") {
          collectedById.set(doc.id, { id: doc.id, ...data });
        }
      }
    });
  };

  if (typeof methods.query === "function" && typeof methods.where === "function") {
    const primaryConstraints = [
      methods.where("workerUid", "==", targetId),
      methods.where("status", "==", "published")
    ];
    if (typeof methods.orderBy === "function" && typeof methods.limit === "function") {
      primaryConstraints.push(methods.orderBy("createdAt", "desc"), methods.limit(REVIEWS_MAX_PAGE_SIZE));
    } else if (typeof methods.limit === "function") {
      primaryConstraints.push(methods.limit(REVIEWS_MAX_PAGE_SIZE));
    }
    const qPrimary = methods.query(colRef, ...primaryConstraints);
    const primarySnap = await methods.getDocs(qPrimary);
    collectSnap(primarySnap);

    // Only run the legacy workerId query when targetId looks like a legacy ID or explicitly requested
    if (includeLegacyQuery === true || isLegacyWorkerIdentifier(targetId)) {
      try {
        const legacyConstraints = [
          methods.where("workerId", "==", targetId),
          methods.where("status", "==", "published")
        ];
        if (typeof methods.orderBy === "function" && typeof methods.limit === "function") {
          legacyConstraints.push(methods.orderBy("createdAt", "desc"), methods.limit(REVIEWS_MAX_PAGE_SIZE));
        } else if (typeof methods.limit === "function") {
          legacyConstraints.push(methods.limit(REVIEWS_MAX_PAGE_SIZE));
        }
        const qLegacy = methods.query(colRef, ...legacyConstraints);
        const legacySnap = await methods.getDocs(qLegacy);
        collectSnap(legacySnap);
      } catch {
        // Legacy fallback non-fatal
      }
    }
  } else {
    const allSnap = await methods.getDocs(colRef);
    collectSnap(allSnap);
  }

  const reviews = Array.from(collectedById.values());
  reviews.sort((a, b) => {
    const aTime = typeof a.createdAtMs === "number" ? a.createdAtMs : (Date.parse(a.createdAt || 0) || 0);
    const bTime = typeof b.createdAtMs === "number" ? b.createdAtMs : (Date.parse(b.createdAt || 0) || 0);
    return bTime - aTime;
  });
  return { reviews, fromFirestore: true };
}

/**
 * Loads published customer reviews for a given worker from Cloud Firestore with metadata
 * indicating whether the result came from an authoritative live Firestore query.
 * Uses a 45-second per-worker TTL cache + in-flight deduplication and avoids redundant
 * legacy workerId queries unless targetId is a legacy ID or includeLegacyQuery is true.
 *
 * @param {string|number} workerId
 * @param {{ forceRefresh?: boolean, includeLegacyQuery?: boolean }} [options]
 * @returns {Promise<{ reviews: Array<object>, fromFirestore: boolean }>}
 */
export async function getWorkerFirestoreReviewsWithMeta(
  workerId,
  { forceRefresh = false, includeLegacyQuery = false } = {}
) {
  if (!workerId) return { reviews: [], fromFirestore: false };
  const targetId = String(workerId).trim();
  if (!targetId) return { reviews: [], fromFirestore: false };

  try {
    if (!forceRefresh && !includeLegacyQuery) {
      const cached = workerReviewsCache.get(targetId);
      if (cached && Date.now() - cached.cachedAt < WORKER_REVIEWS_CACHE_TTL_MS) {
        return cloneWorkerReviewsResult(cached);
      }
      const inFlight = workerReviewsInFlight.get(targetId);
      if (inFlight) {
        return cloneWorkerReviewsResult(await inFlight);
      }
    } else if (forceRefresh) {
      workerReviewsGeneration.set(targetId, getWorkerReviewsGen(targetId) + 1);
      workerReviewsCache.delete(targetId);
    }

    const reqGlobalGen = globalWorkerReviewsGeneration;
    const reqWorkerGen = getWorkerReviewsGen(targetId);
    const fetchPromise = fetchWorkerReviewsUncached(targetId, { includeLegacyQuery })
      .then((res) => {
        if (
          res.fromFirestore &&
          reqGlobalGen === globalWorkerReviewsGeneration &&
          reqWorkerGen === getWorkerReviewsGen(targetId)
        ) {
          workerReviewsCache.set(targetId, {
            reviews: res.reviews.map((r) => ({ ...r })),
            fromFirestore: true,
            cachedAt: Date.now()
          });
        }
        return res;
      })
      .finally(() => {
        if (workerReviewsInFlight.get(targetId) === fetchPromise) {
          workerReviewsInFlight.delete(targetId);
        }
      });

    if (!forceRefresh && !includeLegacyQuery) {
      workerReviewsInFlight.set(targetId, fetchPromise);
    }

    return cloneWorkerReviewsResult(await fetchPromise);
  } catch (err) {
    console.warn("[JKFixHub Review] Worker reviews fetch error:", err?.message || err);
    throw err;
  }
}

/**
 * Paginated worker reviews loader (cursor-based, deterministic newest-first order).
 * Returns { reviews, fromFirestore, hasMore, nextCursor, isPartialPage }.
 * IMPORTANT: Callers MUST NOT treat a partial page (hasMore === true || Boolean(cursor))
 * as a complete worker rating average — display authoritative pre-aggregated worker ratings!
 */
export async function getWorkerFirestoreReviewsPage(
  workerId,
  { pageSize = REVIEWS_DEFAULT_PAGE_SIZE, cursor = null, forceRefresh = false } = {}
) {
  if (!workerId) return { reviews: [], fromFirestore: false, hasMore: false, nextCursor: null, isPartialPage: false };
  const targetId = String(workerId).trim();
  if (!targetId) return { reviews: [], fromFirestore: false, hasMore: false, nextCursor: null, isPartialPage: false };
  const safeSize = Math.max(1, Math.min(REVIEWS_MAX_PAGE_SIZE, Number(pageSize) || REVIEWS_DEFAULT_PAGE_SIZE));

  const { db } = await initializeFirestoreClient();
  const methods = await getFirestoreMethods();
  if (!db || !methods || typeof methods.collection !== "function" || typeof methods.getDocs !== "function") {
    return { reviews: [], fromFirestore: false, hasMore: false, nextCursor: null, isPartialPage: false };
  }

  const colRef = methods.collection(db, "reviews");
  const constraints = [
    methods.where("workerUid", "==", targetId),
    methods.where("status", "==", "published")
  ];
  if (typeof methods.orderBy === "function") {
    constraints.push(methods.orderBy("createdAt", "desc"));
  }
  if (cursor && typeof methods.startAfter === "function") {
    constraints.push(methods.startAfter(cursor));
  }
  if (typeof methods.limit === "function") {
    constraints.push(methods.limit(safeSize + 1));
  }

  const snap = await methods.getDocs(methods.query(colRef, ...constraints));
  const rawDocs = [];
  if (snap && typeof snap.forEach === "function") {
    snap.forEach((d) => {
      if (d && d.id) rawDocs.push(d);
    });
  }
  const hasMore = rawDocs.length > safeSize;
  const pageDocs = hasMore ? rawDocs.slice(0, safeSize) : rawDocs;
  const nextCursor = hasMore ? pageDocs[pageDocs.length - 1] : null;
  const reviews = pageDocs.map((d) => {
    const data = typeof d.data === "function" ? d.data() : d;
    return { id: d.id, ...data };
  }).filter((r) => r && r.status === "published");

  if (!cursor && !hasMore && forceRefresh !== undefined) {
    workerReviewsCache.set(targetId, {
      reviews: reviews.map((r) => ({ ...r })),
      fromFirestore: true,
      cachedAt: Date.now()
    });
  }

  return {
    reviews,
    fromFirestore: true,
    hasMore,
    nextCursor,
    isPartialPage: Boolean(hasMore || cursor)
  };
}

/**
 * Loads published customer reviews for a given worker from Cloud Firestore.
 * @param {string|number} workerId
 * @returns {Promise<Array<object>>}
 */
export async function getWorkerFirestoreReviews(workerId) {
  const { reviews } = await getWorkerFirestoreReviewsWithMeta(workerId);
  return reviews;
}

/**
 * Adds or updates a worker reply to a customer review in Cloud Firestore.
 * @param {string} reviewId
 * @param {string} replyText
 * @param {string} workerUid
 * @returns {Promise<{ success: boolean, error: string|null }>}
 */
/**
 * Fetches and calculates authoritative client-side rating aggregation for a worker
 * without requiring Cloud Functions or Blaze billing.
 *
 * @param {string|number} workerId
 * @returns {Promise<{ rating: number|null, reviewCount: number, average: number, displayRating: string, reviews: Array<object> }>}
 */
export async function getAggregatedFirestoreWorkerRating(workerId) {
  const reviews = await getWorkerFirestoreReviews(workerId);
  const { calculateWorkerRating } = await import("./store.js");
  const summary = calculateWorkerRating(reviews);
  return {
    ...summary,
    reviews
  };
}

export async function addFirestoreWorkerReviewReply(reviewId, replyText, workerUid) {
  if (!reviewId || !replyText || !workerUid) {
    return { success: false, error: "Missing required parameters." };
  }

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();

    if (!db || !methods || typeof methods.doc !== "function" || typeof methods.updateDoc !== "function") {
      return { success: false, error: "Reviews database unavailable." };
    }

    const reviewRef = methods.doc(db, "reviews", String(reviewId));
    const nowIso = new Date().toISOString();
    let existingReplyAt = null;
    if (typeof methods.getDoc === "function") {
      try {
        const snap = await methods.getDoc(reviewRef);
        if (snap.exists()) {
          const data = snap.data() || {};
          if (data.workerReply && data.workerReplyAt) {
            existingReplyAt = data.workerReplyAt;
          }
        }
      } catch {}
    }

    const payload = existingReplyAt
      ? {
          workerReply: String(replyText).trim(),
          workerReplyAt: existingReplyAt,
          workerReplyUpdatedAt: nowIso,
          updatedAt: nowIso
        }
      : {
          workerReply: String(replyText).trim(),
          workerReplyAt: nowIso,
          updatedAt: nowIso
        };

    await methods.updateDoc(reviewRef, payload);
    invalidateWorkerReviewsCache(workerUid);

    return { success: true, error: null };
  } catch (err) {
    console.warn("[JKFixHub Review] Worker reply update error:", err?.message || err);
    return { success: false, error: err?.message || "Failed to update review reply." };
  }
}

/**
 * Fetches a single review by its review document ID from Cloud Firestore.
 * @param {string} reviewId
 * @returns {Promise<object|null>}
 */
export async function getFirestoreReviewById(reviewId) {
  if (!reviewId) return null;

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();

    if (!db || !methods || typeof methods.doc !== "function" || typeof methods.getDoc !== "function") {
      return null;
    }

    const reviewRef = methods.doc(db, "reviews", String(reviewId));
    const snap = await methods.getDoc(reviewRef);
    if (!snap.exists()) return null;

    const data = typeof snap.data === "function" ? snap.data() : snap;
    return { id: snap.id, ...data };
  } catch (err) {
    console.warn("[JKFixHub Review] Fetch review by ID error:", err?.message || err);
    return null;
  }
}

/**
 * Fetches a review associated with a service request ID from Cloud Firestore.
 * Checks direct ID matches (requestId, rev-<requestId>) and queries by requestId field.
 * @param {string} requestId
 * @returns {Promise<object|null>}
 */
export async function getFirestoreReviewByRequestId(requestId) {
  if (!requestId) return null;

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();

    if (!db || !methods) return null;

    // 1. Direct document lookups (common ID patterns)
    if (typeof methods.doc === "function" && typeof methods.getDoc === "function") {
      const directRef = methods.doc(db, "reviews", String(requestId));
      const directSnap = await methods.getDoc(directRef);
      if (directSnap.exists()) {
        const data = typeof directSnap.data === "function" ? directSnap.data() : directSnap;
        return { id: directSnap.id, ...data };
      }

      const revRef = methods.doc(db, "reviews", `rev-${requestId}`);
      const revSnap = await methods.getDoc(revRef);
      if (revSnap.exists()) {
        const data = typeof revSnap.data === "function" ? revSnap.data() : revSnap;
        return { id: revSnap.id, ...data };
      }
    }

    // 2. Query by requestId field fallback
    if (typeof methods.collection === "function" && typeof methods.getDocs === "function") {
      const colRef = methods.collection(db, "reviews");
      let snapshot;
      if (typeof methods.query === "function" && typeof methods.where === "function") {
        const q = methods.query(colRef, methods.where("requestId", "==", String(requestId)));
        snapshot = await methods.getDocs(q);
      } else {
        snapshot = await methods.getDocs(colRef);
      }

      let match = null;
      if (snapshot && typeof snapshot.forEach === "function") {
        snapshot.forEach((doc) => {
          if (!match) {
            const data = typeof doc.data === "function" ? doc.data() : doc;
            if (data && String(data.requestId) === String(requestId)) {
              match = { id: doc.id, ...data };
            }
          }
        });
      }
      if (match) return match;
    }

    return null;
  } catch (err) {
    console.warn("[JKFixHub Review] Fetch review by requestId error:", err?.message || err);
    return null;
  }
}

/**
 * Loads reviews submitted by a given customer from Cloud Firestore.
 * @param {string} customerUid
 * @returns {Promise<Array<object>>}
 */
export async function getCustomerFirestoreReviews(customerUid) {
  if (!customerUid) return [];

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();

    if (!db || !methods || typeof methods.collection !== "function") return [];

    const colRef = methods.collection(db, "reviews");
    let snapshot;
    if (typeof methods.query === "function" && typeof methods.where === "function") {
      const q = methods.query(
        colRef,
        methods.where("customerId", "==", String(customerUid))
      );
      snapshot = await methods.getDocs(q);
    } else {
      snapshot = await methods.getDocs(colRef);
    }

    const reviews = [];
    if (snapshot && typeof snapshot.forEach === "function") {
      snapshot.forEach((doc) => {
        const data = typeof doc.data === "function" ? doc.data() : doc;
        if (!data) return;
        if (String(data.customerId) === String(customerUid)) {
          reviews.push({ id: doc.id, ...data });
        }
      });
    }

    reviews.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
    return reviews;
  } catch (err) {
    console.warn("[JKFixHub Review] Customer reviews fetch error:", err?.message || err);
    return [];
  }
}

/**
 * Fetches bounded account deletion queue jobs for Admin review.
 */
export async function getAdminDeletionJobs(options = {}) {
  return runCachedAdminListFetch("deletionJobs", async () => {
    try {
      const { db } = await initializeFirestoreClient();
      const methods = await getFirestoreMethods();
      if (!db || !methods || typeof methods.collection !== "function" || typeof methods.getDocs !== "function") {
        return null;
      }
      const colRef = methods.collection(db, "deletionJobs");
      const q = typeof methods.query === "function" && typeof methods.limit === "function"
        ? methods.query(colRef, methods.limit(100))
        : colRef;
      const snap = await methods.getDocs(q);
      const list = [];
      snap.forEach((doc) => {
        const d = typeof doc.data === "function" ? doc.data() : doc;
        if (d) {
          list.push({
            id: doc.id,
            ...d,
            status: d.status || d.state || "pending"
          });
        }
      });
      list.sort((a, b) => getTimestampMillis(b.requestedAt || b.createdAt || b.updatedAt) - getTimestampMillis(a.requestedAt || a.createdAt || a.updatedAt));
      return list;
    } catch (err) {
      console.warn("[JKFixHub Admin] Deletion jobs fetch failed:", err?.message || err);
      return [];
    }
  }, options);
}

/**
 * Updates an account deletion job's moderation/manual resolution status and records an audit log.
 */
export async function updateAdminDeletionJobStatus(jobId, nextStatus, adminUid, note = "") {
  if (!isSessionAuthorizedAdmin()) {
    return { success: false, error: "Access unavailable. This area is restricted to authorized administrators." };
  }
  const targetId = String(jobId || "").trim();
  const allowedStatuses = ["pending", "in_progress", "completed", "rejected"];
  if (!targetId || !allowedStatuses.includes(nextStatus)) {
    return { success: false, error: "Invalid deletion job status update." };
  }

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.doc !== "function") {
      return { success: false, error: "Firestore unavailable." };
    }

    const jobRef = methods.doc(db, "deletionJobs", targetId);
    const nowIso = new Date().toISOString();
    const isResolved = nextStatus === "completed" || nextStatus === "rejected";
    const updates = {
      status: nextStatus,
      adminNote: String(note || "").trim().slice(0, 400),
      resolvedAt: isResolved ? nowIso : null,
      resolvedBy: isResolved ? adminUid : null,
      updatedAt: nowIso
    };

    if (typeof methods.updateDoc === "function") {
      await methods.updateDoc(jobRef, updates);
    } else if (typeof methods.setDoc === "function") {
      await methods.setDoc(jobRef, updates, { merge: true });
    }

    invalidateAdminStatsCache();
    await recordAdminAuditLog({
      adminUid,
      action: "DELETION_JOB_UPDATED",
      targetType: "deletion_job",
      targetId,
      result: "success",
      details: {
        newStatus: nextStatus,
        ...(updates.adminNote ? { adminNote: updates.adminNote } : {})
      }
    });

    return { success: true, error: null, updates };
  } catch (err) {
    console.error("[JKFixHub Admin] Deletion job update failed:", err?.message || err);
    return { success: false, error: err?.message || "Failed to update deletion request status." };
  }
}

/**
 * Fetches recent chat room metadata (up to 50) for Admin Trust & Safety moderation.
 */
export async function getAdminChats(options = {}) {
  return runCachedAdminListFetch("chats", async () => {
    try {
      const { db } = await initializeFirestoreClient();
      const methods = await getFirestoreMethods();
      if (!db || !methods || typeof methods.collection !== "function" || typeof methods.getDocs !== "function") {
        return null;
      }
      const colRef = methods.collection(db, "chats");
      const q = typeof methods.query === "function" && typeof methods.limit === "function"
        ? methods.query(colRef, methods.limit(50))
        : colRef;
      const snap = await methods.getDocs(q);
      const list = [];
      snap.forEach((doc) => {
        const d = typeof doc.data === "function" ? doc.data() : doc;
        if (d) {
          list.push({ id: doc.id, ...d });
        }
      });
      list.sort((a, b) => getTimestampMillis(b.lastMessageAt || b.updatedAt || b.createdAt) - getTimestampMillis(a.lastMessageAt || a.updatedAt || a.createdAt));
      return list.slice(0, 50);
    } catch (err) {
      console.warn("[JKFixHub Admin] Chats fetch failed:", err?.message || err);
      return [];
    }
  }, options);
}

/**
 * Freezes or unfreezes a chat room to halt abusive messaging while preserving history.
 */
export async function updateAdminChatFreezeStatus(chatId, shouldFreeze, adminUid, reason = "") {
  if (!isSessionAuthorizedAdmin()) {
    return { success: false, error: "Access unavailable. This area is restricted to authorized administrators." };
  }
  const targetId = String(chatId || "").trim();
  if (!targetId) {
    return { success: false, error: "Chat ID is required." };
  }

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.doc !== "function") {
      return { success: false, error: "Firestore unavailable." };
    }

    const nowIso = new Date().toISOString();
    const cleanReason = String(reason || "").trim().slice(0, 300);
    const updates = shouldFreeze
      ? {
          isFrozen: true,
          frozenReason: cleanReason || "Paused by moderator for safety review.",
          frozenAt: nowIso,
          frozenBy: adminUid,
          updatedAt: nowIso
        }
      : {
          isFrozen: false,
          frozenReason: "",
          frozenAt: null,
          frozenBy: null,
          updatedAt: nowIso
        };

    const chatRef = methods.doc(db, "chats", targetId);
    if (typeof methods.updateDoc === "function") {
      await methods.updateDoc(chatRef, updates);
    } else if (typeof methods.setDoc === "function") {
      await methods.setDoc(chatRef, updates, { merge: true });
    }

    invalidateAdminStatsCache();
    await recordAdminAuditLog({
      adminUid,
      action: shouldFreeze ? "CHAT_FROZEN" : "CHAT_UNFROZEN",
      targetType: "chat",
      targetId,
      result: "success",
      details: {
        isFrozen: Boolean(shouldFreeze),
        ...(cleanReason ? { reason: cleanReason } : {})
      }
    });

    return { success: true, error: null, updates };
  } catch (err) {
    console.error("[JKFixHub Admin] Chat freeze update failed:", err?.message || err);
    return { success: false, error: err?.message || "Failed to update chat moderation status." };
  }
}

/**
 * Reassigns a Pending/Accepted service request to another approved active worker.
 * Always scrubs previous worker contact-sharing fields so old phone info never leaks.
 */
export async function reassignAdminRequest(requestId, targetWorker, adminUid, { keepStatus = false, reason = "" } = {}) {
  if (!isSessionAuthorizedAdmin()) {
    return { success: false, error: "Access unavailable. This area is restricted to authorized administrators." };
  }
  const cleanReqId = String(requestId || "").trim();
  const newWorkerUid = String(targetWorker?.workerUid || targetWorker?.uid || targetWorker?.id || "").trim();
  const newWorkerName = String(targetWorker?.name || "").trim();
  if (!cleanReqId || !newWorkerUid) {
    return { success: false, error: "Request ID and target worker are required." };
  }

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.doc !== "function" || typeof methods.updateDoc !== "function") {
      return { success: false, error: "Firestore client unavailable." };
    }

    const requestRef = methods.doc(db, "requests", cleanReqId);
    let prev = {};
    if (typeof methods.getDoc === "function") {
      try {
        const snap = await methods.getDoc(requestRef);
        if (snap && (typeof snap.exists === "function" ? snap.exists() : snap.exists)) {
          prev = (typeof snap.data === "function" ? snap.data() : snap.data) || {};
        }
      } catch (_) {}
    }

    const nowIso = new Date().toISOString();
    const clearVal = typeof methods.deleteField === "function" ? methods.deleteField() : null;
    const nextStatus = keepStatus && ["Pending", "Accepted"].includes(prev.status) ? prev.status : "Pending";
    const cleanReason = String(reason || "Admin reassigned request").trim().slice(0, 300);

    const updates = {
      workerUid: newWorkerUid,
      workerId: newWorkerUid,
      workerName: newWorkerName || prev.workerName || "Assigned Worker",
      status: nextStatus,
      workerContactShared: false,
      workerSharedPhone: clearVal,
      contactSharedAt: clearVal,
      adminNotes: cleanReason,
      updatedAt: nowIso,
      lastModeratedBy: adminUid
    };

    await methods.updateDoc(requestRef, updates);
    invalidateAdminStatsCache();

    await recordAdminAuditLog({
      adminUid,
      action: "REQUEST_REASSIGNED",
      targetType: "request",
      targetId: cleanReqId,
      result: "success",
      details: {
        previousWorkerUid: prev.workerUid || null,
        previousWorkerName: prev.workerName || null,
        newWorkerUid,
        newWorkerName: updates.workerName,
        previousStatus: prev.status || "Unknown",
        newStatus: nextStatus,
        reason: cleanReason
      }
    });

    return {
      success: true,
      error: null,
      updates: {
        workerUid: newWorkerUid,
        workerId: newWorkerUid,
        workerName: updates.workerName,
        status: nextStatus,
        workerContactShared: false,
        workerSharedPhone: null,
        contactSharedAt: null,
        adminNotes: cleanReason,
        updatedAt: nowIso
      }
    };
  } catch (err) {
    console.error("[JKFixHub Admin] Request reassign failed:", err?.message || err);
    return { success: false, error: err?.message || "Failed to reassign request." };
  }
}

/**
 * Fetches admin-only private worker notes & strikes from /adminWorkerNotes (up to 100).
 * Never called on public pages.
 */
export async function getAdminWorkerNotes(options = {}) {
  return runCachedAdminListFetch("adminWorkerNotes", async () => {
    try {
      const { db } = await initializeFirestoreClient();
      const methods = await getFirestoreMethods();
      if (!db || !methods || typeof methods.collection !== "function" || typeof methods.getDocs !== "function") {
        return null;
      }
      const colRef = methods.collection(db, "adminWorkerNotes");
      const q = typeof methods.query === "function" && typeof methods.limit === "function"
        ? methods.query(colRef, methods.limit(100))
        : colRef;
      const snap = await methods.getDocs(q);
      const list = [];
      snap.forEach((doc) => {
        const d = typeof doc.data === "function" ? doc.data() : doc;
        if (d) {
          list.push({
            id: doc.id,
            note: typeof d.note === "string" ? d.note : "",
            strikes: Number.isInteger(d.strikes) ? d.strikes : 0,
            lastReason: typeof d.lastReason === "string" ? d.lastReason : "",
            updatedAt: d.updatedAt || null,
            updatedBy: d.updatedBy || null
          });
        }
      });
      return list;
    } catch (err) {
      console.warn("[JKFixHub Admin] Worker notes fetch failed:", err?.message || err);
      return [];
    }
  }, options);
}

/**
 * Creates or updates strictly admin-only private notes & strike counter (0–3) for a worker.
 * Never writes private notes or strikes to public /workers/{workerId}.
 */
export async function upsertAdminWorkerNote(workerId, payload, adminUid) {
  if (!isSessionAuthorizedAdmin()) {
    return { success: false, error: "Access unavailable. This area is restricted to authorized administrators." };
  }
  const targetId = String(workerId || "").trim();
  if (!targetId) {
    return { success: false, error: "Worker ID is required." };
  }

  const rawStrikes = Number(payload?.strikes ?? 0);
  if (!Number.isInteger(rawStrikes) || rawStrikes < 0 || rawStrikes > 3) {
    return { success: false, error: "Strikes must be a whole number between 0 and 3." };
  }

  const note = String(payload?.note || "").trim().slice(0, 2000);
  const lastReason = String(payload?.lastReason || "").trim().slice(0, 400);
  const nowIso = new Date().toISOString();

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.doc !== "function" || typeof methods.setDoc !== "function") {
      return { success: false, error: "Firestore unavailable." };
    }

    const ref = methods.doc(db, "adminWorkerNotes", targetId);
    let prevStrikes = 0;
    if (typeof methods.getDoc === "function") {
      try {
        const snap = await methods.getDoc(ref);
        if (snap && (typeof snap.exists === "function" ? snap.exists() : snap.exists)) {
          const prev = (typeof snap.data === "function" ? snap.data() : snap.data) || {};
          if (Number.isInteger(prev.strikes)) prevStrikes = prev.strikes;
        }
      } catch (_) {}
    }

    const docData = {
      note,
      strikes: rawStrikes,
      lastReason,
      updatedAt: nowIso,
      updatedBy: adminUid
    };

    await methods.setDoc(ref, docData, { merge: false });
    invalidateAdminStatsCache();

    await recordAdminAuditLog({
      adminUid,
      action: prevStrikes !== rawStrikes ? "WORKER_STRIKE_UPDATED" : "WORKER_NOTE_UPDATED",
      targetType: "worker_note",
      targetId,
      result: "success",
      details: {
        previousStrikes: prevStrikes,
        newStrikes: rawStrikes,
        ...(lastReason ? { reason: lastReason } : {})
      }
    });

    return { success: true, error: null, record: { id: targetId, ...docData } };
  } catch (err) {
    console.error("[JKFixHub Admin] Worker note save failed:", err?.message || err);
    return { success: false, error: err?.message || "Failed to save private note." };
  }
}

/**
 * Records a throttled sponsor click (max 1 write per sponsor per browser per IST day).
 * Zero writes on impressions/page load. Safe on Spark plan.
 */
export async function recordSponsorClick(sponsorId) {
  const cleanId = String(sponsorId || "").trim();
  if (!/^[a-zA-Z0-9_-]{2,48}$/.test(cleanId)) return { recorded: false, reason: "invalid_id" };
  const cfg = getCachedPlatformConfig();
  if (cfg && cfg.sponsorTrackingEnabled === false) return { recorded: false, reason: "disabled" };

  const dayKey = getIstDateKey();
  const storageKey = `jkfixhub_spclick_${cleanId}_${dayKey}`;
  try {
    if (typeof localStorage !== "undefined" && localStorage.getItem(storageKey) === "1") {
      return { recorded: false, reason: "throttled" };
    }
    if (typeof localStorage !== "undefined") localStorage.setItem(storageKey, "1");
  } catch (_) {}

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.doc !== "function") return { recorded: false, reason: "offline" };
    const ref = methods.doc(db, "sponsorClicks", cleanId);
    const ts = typeof methods.serverTimestamp === "function" ? methods.serverTimestamp() : new Date().toISOString();

    if (typeof methods.updateDoc === "function" && typeof methods.increment === "function") {
      try {
        await methods.updateDoc(ref, { clicks: methods.increment(1), updatedAt: ts });
        return { recorded: true };
      } catch (_) {
        if (typeof methods.setDoc === "function") {
          await methods.setDoc(ref, { clicks: 1, updatedAt: ts });
          return { recorded: true };
        }
      }
    } else if (typeof methods.setDoc === "function") {
      await methods.setDoc(ref, { clicks: 1, updatedAt: ts });
      return { recorded: true };
    }
    return { recorded: false, reason: "unavailable" };
  } catch (_) {
    return { recorded: false, reason: "failed" };
  }
}

/**
 * Admin-only bounded fetch of /sponsorClicks counters (up to 50).
 * Never called on public storefront.
 */
export async function getAdminSponsorClicks(options = {}) {
  return runCachedAdminListFetch("sponsorClicks", async () => {
    try {
      const { db } = await initializeFirestoreClient();
      const methods = await getFirestoreMethods();
      if (!db || !methods || typeof methods.collection !== "function" || typeof methods.getDocs !== "function") {
        return null;
      }
      const colRef = methods.collection(db, "sponsorClicks");
      const q = typeof methods.query === "function" && typeof methods.limit === "function"
        ? methods.query(colRef, methods.limit(50))
        : colRef;
      const snap = await methods.getDocs(q);
      const list = [];
      snap.forEach((doc) => {
        const d = typeof doc.data === "function" ? doc.data() : doc;
        if (d) {
          list.push({
            id: doc.id,
            clicks: Number.isInteger(d.clicks) ? d.clicks : 0,
            updatedAt: d.updatedAt || null
          });
        }
      });
      return list;
    } catch (err) {
      console.warn("[JKFixHub Admin] Sponsor clicks fetch failed:", err?.message || err);
      return [];
    }
  }, options);
}

/**
 * Subscribes to live chat room metadata (/chats/{chatId}) so moderation freezes apply immediately.
 */
export async function subscribeToFirestoreChatDoc(chatId, onUpdate, onError) {
  if (!chatId || typeof onUpdate !== "function") return () => {};
  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.doc !== "function" || typeof methods.onSnapshot !== "function") {
      return () => {};
    }
    const ref = methods.doc(db, "chats", String(chatId));
    return methods.onSnapshot(
      ref,
      (snap) => {
        if (!snap) return;
        const exists = typeof snap.exists === "function" ? snap.exists() : Boolean(snap.data);
        if (!exists) return;
        const data = typeof snap.data === "function" ? snap.data() : snap;
        if (data) onUpdate({ id: snap.id || String(chatId), ...data });
      },
      (err) => {
        if (typeof onError === "function") onError(err);
      }
    );
  } catch (_) {
    return () => {};
  }
}

/**
 * V36 — Creates a new immutable versioned estimate (/estimates/${requestId}-v${version}).
 * Optionally supersedes an older UNACCEPTED "sent" estimate (never touches accepted quotes).
 */
export async function createFirestoreEstimate({
  requestId, customerId, workerUid, version,
  labourInr, partsInr, visitChargeInr, scope, validUntil,
  disclaimer = "Estimate only — not a final bill. Final cost may change if scope changes. Pay worker directly (zero commission).",
  supersedeEstimateId = null
}) {
  if (!requestId || !customerId || !workerUid || !Number.isInteger(Number(version))) {
    return { success: false, estimate: null, error: "Invalid estimate parameters." };
  }
  const safeVer = Number(version);
  const estimateId = `${String(requestId).trim()}-v${safeVer}`;
  const labour = Number(labourInr);
  const parts = Number(partsInr);
  const visit = Number(visitChargeInr);
  const totalInr = labour + parts + visit;
  const nowIso = new Date().toISOString();

  const payload = {
    id: estimateId,
    requestId: String(requestId).trim(),
    version: safeVer,
    customerId: String(customerId).trim(),
    workerUid: String(workerUid).trim(),
    labourInr: labour,
    partsInr: parts,
    visitChargeInr: visit,
    totalInr,
    scope: String(scope || "").trim(),
    validUntil: null, // populated below as strict Firestore Timestamp
    isEstimate: true,
    disclaimer: String(disclaimer || "").slice(0, 200),
    status: "sent",
    createdAt: nowIso,
    updatedAt: nowIso,
    decidedAt: null,
    decidedBy: null
  };

  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.setDoc !== "function") {
      return { success: false, estimate: null, error: "Database unavailable." };
    }
    // Enforce strict Firestore Timestamp expiry (rules reject strings/past expiry!)
    const validDate = validUntil instanceof Date
      ? validUntil
      : new Date(typeof validUntil === "string" || typeof validUntil === "number" ? validUntil : Date.now() + 48 * 3600000);
    payload.validUntil = (methods.Timestamp && typeof methods.Timestamp.fromDate === "function")
      ? methods.Timestamp.fromDate(validDate)
      : validDate;

    const headRef = methods.doc(db, "estimateHeads", payload.requestId);
    const headPayload = {
      requestId: payload.requestId,
      workerUid: payload.workerUid,
      customerId: payload.customerId,
      currentVersion: safeVer,
      activeEstimateId: estimateId,
      updatedAt: nowIso
    };

    // Atomic batch: supersede prior unaccepted "sent" estimate + write new version + advance authoritative /estimateHeads/{requestId}
    if (typeof methods.writeBatch === "function") {
      const batch = methods.writeBatch(db);
      if (supersedeEstimateId) {
        batch.update(methods.doc(db, "estimates", String(supersedeEstimateId)), {
          status: "superseded",
          updatedAt: nowIso
        });
      }
      batch.set(methods.doc(db, "estimates", estimateId), payload);
      batch.set(headRef, headPayload);
      await batch.commit();
    } else {
      if (supersedeEstimateId && typeof methods.updateDoc === "function") {
        await methods.updateDoc(methods.doc(db, "estimates", String(supersedeEstimateId)), {
          status: "superseded",
          updatedAt: nowIso
        });
      }
      await methods.setDoc(methods.doc(db, "estimates", estimateId), payload);
      await methods.setDoc(headRef, headPayload);
    }
    return { success: true, estimate: { ...payload, validUntil: validDate.toISOString() }, error: null };
  } catch (err) {
    return { success: false, estimate: null, error: err?.message || "Failed to send estimate." };
  }
}

/**
 * V36 — Customer explicit decision ("accepted" or "declined") on a pending "sent" estimate.
 * Accepted & declined versions become immutable in Firestore rules.
 */
export async function decideFirestoreEstimate({ estimateId, decision, actorUid }) {
  if (!estimateId || !actorUid || !["accepted", "declined"].includes(decision)) {
    return { success: false, error: "Invalid estimate decision." };
  }
  const nowIso = new Date().toISOString();
  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.updateDoc !== "function") {
      return { success: false, error: "Database unavailable." };
    }
    await methods.updateDoc(methods.doc(db, "estimates", String(estimateId)), {
      status: decision,
      decidedAt: nowIso,
      decidedBy: String(actorUid),
      updatedAt: nowIso
    });
    return { success: true, decidedAt: nowIso, error: null };
  } catch (err) {
    return { success: false, error: err?.code === "permission-denied" ? "This estimate can no longer be updated." : (err?.message || "Failed to save decision.") };
  }
}

/**
 * V36 — Loads bounded version history of estimates for a single request (newest first).
 */
export async function getFirestoreEstimatesForRequest(requestId, { limitCount = 20 } = {}) {
  if (!requestId) return [];
  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.collection !== "function") return [];
    const colRef = methods.collection(db, "estimates");
    const constraints = [methods.where("requestId", "==", String(requestId).trim())];
    if (typeof methods.orderBy === "function" && typeof methods.limit === "function") {
      constraints.push(methods.orderBy("version", "desc"), methods.limit(Math.min(50, limitCount)));
    } else if (typeof methods.limit === "function") {
      constraints.push(methods.limit(Math.min(50, limitCount)));
    }
    const snap = await methods.getDocs(methods.query(colRef, ...constraints));
    const list = [];
    snap.forEach((d) => {
      const data = typeof d.data === "function" ? d.data() : d.data;
      if (data) list.push({ id: d.id, ...data });
    });
    list.sort((a, b) => Number(b.version || 0) - Number(a.version || 0));
    return list;
  } catch (err) {
    console.warn("[JKFixHub Estimates] Fetch notice:", err?.message || err);
    return [];
  }
}

/**
 * V36 — Customer one-time confirmation of a worker-completed repair (separate from worker completion).
 */
export async function confirmCustomerRequestCompletion({ requestId, note = "" }) {
  if (!requestId) return { success: false, error: "Request ID required." };
  const nowIso = new Date().toISOString();
  const cleanNote = String(note || "").trim().slice(0, 400);
  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.updateDoc !== "function") {
      return { success: false, error: "Database unavailable." };
    }
    const payload = {
      customerConfirmedCompletion: true,
      customerConfirmedAt: nowIso,
      updatedAt: nowIso
    };
    if (cleanNote) payload.customerCompletionNote = cleanNote;
    await methods.updateDoc(methods.doc(db, "requests", String(requestId).trim()), payload);
    return { success: true, confirmedAt: nowIso, error: null };
  } catch (err) {
    return { success: false, error: err?.code === "permission-denied" ? "Only the customer can confirm a completed repair once." : (err?.message || "Failed to confirm completion.") };
  }
}

/**
 * V37 — Cursor-paginated worker requests loader so older jobs are never lost.
 */
export async function getWorkerFirestoreRequestsPage(workerUid, { pageSize = 25, cursor = null } = {}) {
  if (!workerUid || typeof workerUid !== "string") return { requests: [], hasMore: false, nextCursor: null };
  const safeSize = Math.max(1, Math.min(50, Number(pageSize) || 25));
  const { db } = await initializeFirestoreClient();
  const methods = await getFirestoreMethods();
  if (!db || !methods || typeof methods.collection !== "function") return { requests: [], hasMore: false, nextCursor: null };
  const colRef = methods.collection(db, "requests");
  const constraints = [methods.where("workerUid", "==", workerUid)];
  if (typeof methods.orderBy === "function") constraints.push(methods.orderBy("createdAt", "desc"));
  if (cursor && typeof methods.startAfter === "function") constraints.push(methods.startAfter(cursor));
  if (typeof methods.limit === "function") constraints.push(methods.limit(safeSize + 1));
  const snap = await methods.getDocs(methods.query(colRef, ...constraints));
  const rawDocs = [];
  snap.forEach((d) => { if (d && d.id) rawDocs.push(d); });
  const hasMore = rawDocs.length > safeSize;
  const pageDocs = hasMore ? rawDocs.slice(0, safeSize) : rawDocs;
  const nextCursor = hasMore ? pageDocs[pageDocs.length - 1] : null;
  const requests = pageDocs.map((d) => ({ id: d.id, requestId: d.data()?.requestId || d.id, ...(d.data() || {}) }));
  return { requests, hasMore, nextCursor };
}

/**
 * V37 — Updates worker's timed availability or approximate service coverage/radius
 * (strictly public-safe allowlisted keys — never exact home address or GPS).
 */
export async function updateWorkerAvailabilityAndCoverage(workerUid, updates = {}) {
  if (!workerUid) return { success: false, error: "Worker ID required." };
  const allowed = {};
  if (["Available", "Busy", "Offline", "Off-duty"].includes(updates.availability)) {
    allowed.availability = updates.availability;
  }
  if (updates.availabilityUntil === null || typeof updates.availabilityUntil === "string") {
    allowed.availabilityUntil = updates.availabilityUntil;
  }
  if (Array.isArray(updates.serviceAreas)) {
    allowed.serviceAreas = updates.serviceAreas.map((s) => String(s || "").trim().slice(0, 40)).filter(Boolean).slice(0, 10);
  }
  if (updates.serviceRadiusKm === null || (Number.isInteger(Number(updates.serviceRadiusKm)) && Number(updates.serviceRadiusKm) >= 1 && Number(updates.serviceRadiusKm) <= 50)) {
    allowed.serviceRadiusKm = updates.serviceRadiusKm === null ? null : Number(updates.serviceRadiusKm);
  }
  if (Object.keys(allowed).length === 0) return { success: false, error: "No valid fields to update." };
  allowed.updatedAt = new Date().toISOString();
  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.updateDoc !== "function") return { success: false, error: "Database unavailable." };
    await methods.updateDoc(methods.doc(db, "workers", String(workerUid)), allowed);
    invalidatePublicWorkersCache();
    return { success: true, updates: allowed, error: null };
  } catch (err) {
    return { success: false, error: err?.message || "Could not update availability or service area." };
  }
}

/**
 * V38 — FixPassport Private Household History CRUD (strictly owner-scoped, bounded limit 50).
 */
export async function getUserFixPassports(ownerUid, { limitCount = 50 } = {}) {
  if (!ownerUid || typeof ownerUid !== "string") return [];
  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.collection !== "function") return [];
    const colRef = methods.collection(db, "fixPassports");
    const constraints = [methods.where("ownerUid", "==", ownerUid)];
    if (typeof methods.orderBy === "function") constraints.push(methods.orderBy("updatedAt", "desc"));
    if (typeof methods.limit === "function") constraints.push(methods.limit(Math.min(50, limitCount)));
    const snap = await methods.getDocs(methods.query(colRef, ...constraints));
    const list = [];
    snap.forEach((d) => { if (d && d.id) list.push({ id: d.id, ...(d.data() || {}) }); });
    return list;
  } catch (err) {
    console.warn("[JKFixHub FixPassport] Fetch notice:", err?.message || err);
    return [];
  }
}

export async function saveFixPassport(passport) {
  if (!passport?.id || !passport?.ownerUid) return { success: false, error: "Invalid FixPassport." };
  const nowIso = new Date().toISOString();
  const payload = {
    id: String(passport.id),
    ownerUid: String(passport.ownerUid),
    name: String(passport.name || "").trim().slice(0, 80),
    applianceType: String(passport.applianceType || "").trim().slice(0, 60),
    brand: passport.brand ? String(passport.brand).trim().slice(0, 60) : null,
    model: passport.model ? String(passport.model).trim().slice(0, 60) : null,
    manualEntries: Array.isArray(passport.manualEntries) ? passport.manualEntries.slice(0, 50) : [],
    reminderDays: Number.isInteger(passport.reminderDays) ? passport.reminderDays : null,
    createdAt: passport.createdAt || nowIso,
    updatedAt: nowIso
  };
  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.setDoc !== "function") return { success: false, error: "Database unavailable." };
    await methods.setDoc(methods.doc(db, "fixPassports", payload.id), payload);
    return { success: true, passport: payload, error: null };
  } catch (err) {
    return { success: false, error: err?.message || "Could not save FixPassport." };
  }
}

export async function linkCompletedJobToPassport({ passportId, ownerUid, request, acceptedEstimate = null }) {
  if (!passportId || !ownerUid || !request?.id) return { success: false, error: "Invalid link parameters." };
  const nowIso = new Date().toISOString();
  const linkPayload = {
    requestId: String(request.id),
    passportId: String(passportId),
    ownerUid: String(ownerUid),
    service: String(request.service || "Service").slice(0, 60),
    workerName: String(request.workerName || "Verified Technician").slice(0, 80),
    summary: String(request.problemDescription || request.description || "Completed platform repair").slice(0, 300),
    acceptedEstimateInr: acceptedEstimate && Number.isFinite(Number(acceptedEstimate.totalInr)) ? Number(acceptedEstimate.totalInr) : null,
    customerConfirmed: request.customerConfirmedCompletion === true,
    linkedAt: nowIso
  };
  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.setDoc !== "function") return { success: false, error: "Database unavailable." };
    await methods.setDoc(methods.doc(db, "fixPassports", String(passportId), "links", String(request.id)), linkPayload);
    return { success: true, link: linkPayload, error: null };
  } catch (err) {
    return { success: false, error: err?.message || "Could not link completed job." };
  }
}

export async function getPassportLinks(passportId) {
  if (!passportId) return [];
  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.collection !== "function") return [];
    const snap = await methods.getDocs(methods.collection(db, "fixPassports", String(passportId), "links"));
    const out = [];
    snap.forEach((d) => { if (d && d.id) out.push({ id: d.id, ...(d.data() || {}) }); });
    return out;
  } catch (_) { return []; }
}

export async function setFixPassportShare({ requestId, ownerUid, workerUid, passport, selectedEntries = [], revoked = false }) {
  if (!requestId || !ownerUid || !workerUid || !passport?.id) return { success: false, error: "Invalid share parameters." };
  const nowIso = new Date().toISOString();
  const sharePayload = {
    id: String(requestId),
    requestId: String(requestId),
    ownerUid: String(ownerUid),
    workerUid: String(workerUid),
    passportId: String(passport.id),
    applianceType: String(passport.applianceType || "").slice(0, 60),
    brand: passport.brand ? String(passport.brand).slice(0, 60) : null,
    model: passport.model ? String(passport.model).slice(0, 60) : null,
    selectedEntries: (Array.isArray(selectedEntries) ? selectedEntries : []).slice(0, 20),
    revoked: Boolean(revoked),
    createdAt: nowIso,
    updatedAt: nowIso
  };
  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.setDoc !== "function") return { success: false, error: "Database unavailable." };
    await methods.setDoc(methods.doc(db, "fixPassportShares", String(requestId)), sharePayload);
    return { success: true, share: sharePayload, error: null };
  } catch (err) {
    return { success: false, error: err?.message || "Could not update share record." };
  }
}

export async function revokeFixPassportShare(requestId) {
  if (!requestId) return { success: false, error: "Request ID required." };
  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.deleteDoc !== "function") return { success: false, error: "Database unavailable." };
    await methods.deleteDoc(methods.doc(db, "fixPassportShares", String(requestId)));
    return { success: true, error: null };
  } catch (err) {
    return { success: false, error: err?.message || "Could not revoke share." };
  }
}

export async function deleteFixPassport(passportId) {
  if (!passportId) return { success: false, error: "Passport ID required." };
  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (!db || !methods || typeof methods.deleteDoc !== "function") return { success: false, error: "Database unavailable." };
    const links = await getPassportLinks(passportId);
    for (const lk of links) {
      try { await methods.deleteDoc(methods.doc(db, "fixPassports", String(passportId), "links", String(lk.id))); } catch (_) {}
    }
    await methods.deleteDoc(methods.doc(db, "fixPassports", String(passportId)));
    return { success: true, error: null };
  } catch (err) {
    return { success: false, error: err?.message || "Could not delete FixPassport." };
  }
}

export async function deleteAllUserFixPassports(ownerUid) {
  const list = await getUserFixPassports(ownerUid);
  let deleted = 0;
  for (const p of list) {
    const res = await deleteFixPassport(p.id);
    if (res.success) deleted++;
  }
  try {
    const { db } = await initializeFirestoreClient();
    const methods = await getFirestoreMethods();
    if (db && methods && typeof methods.query === "function" && typeof methods.where === "function") {
      const shSnap = await methods.getDocs(methods.query(methods.collection(db, "fixPassportShares"), methods.where("ownerUid", "==", ownerUid)));
      const docs = [];
      shSnap.forEach((d) => docs.push(d.id));
      for (const id of docs) {
        try { await methods.deleteDoc(methods.doc(db, "fixPassportShares", id)); } catch (_) {}
      }
    }
  } catch (_) {}
  return { deleted };
}
