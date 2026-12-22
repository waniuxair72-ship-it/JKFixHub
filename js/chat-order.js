// ============================================================================
// #CHAT_ORDER — Canonical Timestamp Normalization & Deterministic Chat Ordering
// ============================================================================
// Pure zero-dependency helper (safe in browser ES modules & Node unit tests).
// Solves:
// 1. serverTimestamp() pending `null` jumping brand-new replies to year 1970.
// 2. Device clock skew (±minutes/hours) putting replies above earlier messages.
// 3. Mixed Firestore Timestamp / ISO string / epoch formats causing NaN order.
// 4. Unstable tie-breaking for same-millisecond rapid message bursts.
// ============================================================================

/**
 * Safely converts any Firestore Timestamp, Date, number, or ISO string to epoch ms.
 * Always returns a finite integer >= 0 (never NaN).
 */
export function parseAnyTimestampMs(value) {
  if (value === null || value === undefined || value === "") return 0;

  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) return 0;
    return value < 1e11 ? Math.floor(value * 1000) : Math.floor(value);
  }

  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) && ms >= 0 ? ms : 0;
  }

  if (typeof value === "object") {
    if (typeof value.toMillis === "function") {
      try {
        const ms = value.toMillis();
        return Number.isFinite(ms) && ms >= 0 ? ms : 0;
      } catch (_) {
        return 0;
      }
    }
    if (typeof value.toDate === "function") {
      try {
        const d = value.toDate();
        const ms = d instanceof Date ? d.getTime() : NaN;
        return Number.isFinite(ms) && ms >= 0 ? ms : 0;
      } catch (_) {
        return 0;
      }
    }
    const secs = typeof value.seconds === "number"
      ? value.seconds
      : (typeof value._seconds === "number" ? value._seconds : null);
    if (secs !== null && Number.isFinite(secs)) {
      const nanos = typeof value.nanoseconds === "number"
        ? value.nanoseconds
        : (typeof value._nanoseconds === "number" ? value._nanoseconds : 0);
      const ms = secs * 1000 + Math.floor((Number.isFinite(nanos) ? nanos : 0) / 1e6);
      return Number.isFinite(ms) && ms >= 0 ? ms : 0;
    }
    return 0;
  }

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return 0;
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) && ms >= 0 ? ms : 0;
  }

  return 0;
}

/**
 * Extracts canonical ordering info for one chat message.
 */
export function getMessageSortInfo(msg) {
  if (!msg || typeof msg !== "object") {
    return { ms: 0, hasServerTime: false, isPending: false, seq: null, id: "" };
  }
  const serverMs = parseAnyTimestampMs(msg.serverCreatedAt);
  const legacyMs =
    parseAnyTimestampMs(msg.sentAt) ||
    parseAnyTimestampMs(msg.timestamp) ||
    parseAnyTimestampMs(msg.createdAt);
  const isPending = Boolean(
    msg._hasPendingWrites === true ||
    (msg.serverCreatedAt === null && Object.prototype.hasOwnProperty.call(msg, "serverCreatedAt"))
  );
  const hasServerTime = serverMs > 0 && !isPending;
  const ms = serverMs > 0 ? serverMs : legacyMs;
  const seq = Number.isFinite(Number(msg.clientSeq)) ? Number(msg.clientSeq) : null;
  const id = String(msg.id || msg.messageId || "");
  return { ms, hasServerTime, isPending, seq, id };
}

/**
 * Deterministically sorts chat messages oldest -> newest.
 * - Confirmed server timestamps always lead canonical order (immune to device clock skew).
 * - Unconfirmed pending outgoing writes anchor strictly AFTER the latest confirmed message
 *   so serverTimestamp()===null never jumps a reply above earlier messages.
 * - Same-ms bursts break ties deterministically via clientSeq, then doc ID.
 */
export function sortChatMessages(messages) {
  if (!Array.isArray(messages) || messages.length <= 1) {
    return Array.isArray(messages) ? messages.slice() : [];
  }

  const meta = messages.map((msg, idx) => ({
    msg,
    idx,
    info: getMessageSortInfo(msg)
  }));

  let maxConfirmedMs = 0;
  let maxConfirmedServerMs = 0;
  for (const item of meta) {
    if (!item.info.isPending && item.info.ms > maxConfirmedMs) {
      maxConfirmedMs = item.info.ms;
    }
    if (item.info.hasServerTime && item.info.ms > maxConfirmedServerMs) {
      maxConfirmedServerMs = item.info.ms;
    }
  }

  // If thread mixes server-timed and legacy client-timed confirmed messages,
  // compare canonical server time when BOTH have it, and fall back to anchored ms otherwise.
  const anchorMs = Math.max(maxConfirmedServerMs, maxConfirmedMs);

  meta.sort((a, b) => {
    const ai = a.info;
    const bi = b.info;

    // Pending outgoing writes always stay at the tail behind confirmed history.
    if (ai.isPending !== bi.isPending) {
      return ai.isPending ? 1 : -1;
    }

    if (ai.isPending && bi.isPending) {
      const aEff = ai.ms > anchorMs ? ai.ms : anchorMs + 1;
      const bEff = bi.ms > anchorMs ? bi.ms : anchorMs + 1;
      if (ai.seq !== null && bi.seq !== null && ai.seq !== bi.seq) {
        return ai.seq - bi.seq;
      }
      if (aEff !== bEff) return aEff - bEff;
      if (ai.id !== bi.id) return ai.id.localeCompare(bi.id);
      return a.idx - b.idx;
    }

    // Both confirmed: compare canonical ms (serverCreatedAt preferred over legacy createdAt).
    if (ai.ms !== bi.ms) return ai.ms - bi.ms;

    // Tie-breakers for same-millisecond bursts.
    if (ai.seq !== null && bi.seq !== null && ai.seq !== bi.seq) {
      return ai.seq - bi.seq;
    }
    if (ai.id !== bi.id) return ai.id.localeCompare(bi.id);
    return a.idx - b.idx;
  });

  return meta.map((item) => item.msg);
}

/**
 * Generates monotonically increasing client fallback timestamp & sequence number
 * for outgoing messages so even legacy createdAt-only ordering & Firestore limit(100)
 * remain strictly ahead of every message the sender already saw on screen.
 */
export function buildNextOutgoingTimestamps({ lastObservedMs = 0, localSeq = 0, nowMs = Date.now() } = {}) {
  const safeNow = Number.isFinite(nowMs) && nowMs > 0 ? Math.floor(nowMs) : Date.now();
  const safeLast = Number.isFinite(lastObservedMs) && lastObservedMs > 0 ? Math.floor(lastObservedMs) : 0;
  const createdAtMs = safeLast > 0 ? Math.max(safeNow, safeLast + 1) : safeNow;
  const nextSeq = (Number.isFinite(localSeq) && localSeq >= 0 ? Math.floor(localSeq) : 0) + 1;
  return {
    createdAtMs,
    createdAtIso: new Date(createdAtMs).toISOString(),
    clientSeq: nextSeq
  };
}

/**
 * Safely formats a timestamp value as a short local clock time (e.g. "7:42 PM").
 * Never outputs "Invalid Date" or "NaN".
 */
export function formatSafeTimeLabel(value, fallback = "Just now") {
  const ms = parseAnyTimestampMs(value);
  if (!ms) return fallback;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return fallback;
  return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/**
 * Safely formats a timestamp value as a short local date+time string.
 * Never outputs "Invalid Date" or "NaN".
 */
export function formatSafeDateTimeLabel(value, fallback = "Recently") {
  const ms = parseAnyTimestampMs(value);
  if (!ms) return fallback;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return fallback;
  return d.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit"
  });
}
