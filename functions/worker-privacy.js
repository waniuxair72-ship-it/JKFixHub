/**
 * Strict Public Worker Document Allowlist & Privacy Guards (Cloud Functions)
 * Guarantees privileged backend writers never leak private/internal metadata
 * or unknown fields onto public /workers/{workerId} documents.
 */

const ALLOWED_PUBLIC_WORKER_KEYS = new Set([
  "id", "uid", "name", "initials", "service", "services",
  "district", "serviceAreas", "serviceRadiusKm",
  "experience", "availability", "availabilityUntil",
  "startingRateType", "startingRateAmount", "about",
  "rating", "reviewCount", "verifiedWorkCount",
  "verifiedWorkAverage", "unverifiedCount",
  "ratingDistribution", "ratingUpdatedAt",
  "isVerified", "status", "workerVerification",
  "createdAt", "updatedAt", "deletedAt"
]);

const ALLOWED_PUBLIC_WV_KEYS = new Set(["status", "verifiedAt"]);
const ALLOWED_WV_STATUSES = new Set(["Not Verified", "Pending", "Verified", "Rejected", "Revoked"]);

function toMinimalPublicWorkerVerification(wv) {
  const status = typeof wv?.status === "string" && ALLOWED_WV_STATUSES.has(wv.status.trim())
    ? wv.status.trim()
    : "Not Verified";
  return {
    status,
    verifiedAt: status === "Verified" ? (wv?.verifiedAt || null) : null
  };
}

function assertPublicWorkerWriteAllowed(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Invalid public worker update payload.");
  }
  for (const key of Object.keys(payload)) {
    if (!ALLOWED_PUBLIC_WORKER_KEYS.has(key)) {
      throw new Error(`Disallowed public worker field: '${key}'`);
    }
  }
  if ("workerVerification" in payload && payload.workerVerification !== undefined) {
    const wv = payload.workerVerification;
    if (!wv || typeof wv !== "object" || Array.isArray(wv)) {
      throw new Error("workerVerification must be a map.");
    }
    for (const k of Object.keys(wv)) {
      if (!ALLOWED_PUBLIC_WV_KEYS.has(k)) {
        throw new Error(`Disallowed public workerVerification field: '${k}'`);
      }
    }
    if (!ALLOWED_WV_STATUSES.has(wv.status)) {
      throw new Error(`Invalid public workerVerification status: '${wv.status}'`);
    }
  }
}

module.exports = {
  ALLOWED_PUBLIC_WORKER_KEYS,
  ALLOWED_PUBLIC_WV_KEYS,
  ALLOWED_WV_STATUSES,
  toMinimalPublicWorkerVerification,
  assertPublicWorkerWriteAllowed
};
