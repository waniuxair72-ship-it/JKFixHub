// ============================================================================
// #ADMIN_CR7 — Private Admin-Only CR7 #7 GOAT Mode, Match Scoreboard & 2s SFX
// ============================================================================
// NEVER loaded on index.html or public legal pages.
// Original pure inline SVG #7 crest + Web Audio 2.0s Stadium Roar synth.
// Optional user-uploaded clip stays privately in IndexedDB (never pushed/synced).
// ============================================================================

import { triggerCelebration } from "./fx-celebrations.js";

const KEYS = Object.freeze({
  skin: "jkfixhub_admin_cr7_skin",
  muted: "jkfixhub_admin_cr7_muted",
  goals: "jkfixhub_admin_cr7_goals",
  visible: "jkfixhub_admin_cr7_card_visible"
});

const SFX_DB_NAME = "jkfixhub_admin_sfx";
const SFX_STORE_NAME = "clips";
const SFX_KEY = "siuuu";
export const MAX_SFX_BYTES = 1024 * 1024; // 1 MB
export const SFX_DURATION_SEC = 2.0;

export const DEFAULT_CR7_GOALS = 991;
export const CR7_TARGET_GOALS = 1000;

let sharedAudioCtx = null;

function getAudioContext() {
  if (typeof window === "undefined") return null;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new Ctx();
  }
  if (sharedAudioCtx.state === "suspended" && typeof sharedAudioCtx.resume === "function") {
    sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

function openSfxDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(SFX_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SFX_STORE_NAME)) {
        db.createObjectStore(SFX_STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("Could not open SFX database"));
  });
}

export async function saveCustomSfxBlob(blob) {
  const db = await openSfxDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SFX_STORE_NAME, "readwrite");
    tx.objectStore(SFX_STORE_NAME).put(blob, SFX_KEY);
    tx.oncomplete = () => { db.close(); resolve(true); };
    tx.onerror = () => { db.close(); reject(tx.error || new Error("Failed to save custom clip")); };
  });
}

export async function loadCustomSfxBlob() {
  try {
    const db = await openSfxDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(SFX_STORE_NAME, "readonly");
      const req = tx.objectStore(SFX_STORE_NAME).get(SFX_KEY);
      req.onsuccess = () => { db.close(); resolve(req.result || null); };
      req.onerror = () => { db.close(); resolve(null); };
    });
  } catch (_) {
    return null;
  }
}

export async function deleteCustomSfxBlob() {
  try {
    const db = await openSfxDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(SFX_STORE_NAME, "readwrite");
      tx.objectStore(SFX_STORE_NAME).delete(SFX_KEY);
      tx.oncomplete = () => { db.close(); resolve(true); };
      tx.onerror = () => { db.close(); resolve(false); };
    });
  } catch (_) {
    return false;
  }
}

/**
 * Synthesizes a crisp 2.0-second Stadium Roar celebration locally via Web Audio API.
 * Layers: (1) Low impact boom, (2) Filtered crowd roar swell, (3) Bright brass/chime chord hit.
 */
export function playBuiltInStadiumRoar() {
  try {
    const ctx = getAudioContext();
    if (!ctx) return false;
    const t0 = ctx.currentTime;

    const master = ctx.createGain();
    master.gain.setValueAtTime(0.001, t0);
    master.gain.linearRampToValueAtTime(0.48, t0 + 0.04);
    master.gain.setValueAtTime(0.46, t0 + 1.45);
    master.gain.exponentialRampToValueAtTime(0.001, t0 + SFX_DURATION_SEC);
    master.connect(ctx.destination);

    // 1. Low-end impact boom (0.0s -> 0.35s, 130Hz -> 42Hz)
    const kick = ctx.createOscillator();
    const kickGain = ctx.createGain();
    kick.type = "sine";
    kick.frequency.setValueAtTime(130, t0);
    kick.frequency.exponentialRampToValueAtTime(42, t0 + 0.35);
    kickGain.gain.setValueAtTime(0.9, t0);
    kickGain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.38);
    kick.connect(kickGain);
    kickGain.connect(master);
    kick.start(t0);
    kick.stop(t0 + 0.4);

    // 2. Filtered pink-ish crowd roar swell (0.05s -> 2.0s)
    const len = Math.floor(ctx.sampleRate * SFX_DURATION_SEC);
    const noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    let lastOut = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      lastOut = (lastOut + 0.06 * white) / 1.06;
      data[i] = lastOut * 2.4;
    }
    const noise = ctx.createBufferSource();
    noise.buffer = noiseBuf;
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.Q.setValueAtTime(0.9, t0);
    bp.frequency.setValueAtTime(380, t0 + 0.05);
    bp.frequency.linearRampToValueAtTime(980, t0 + 0.65);
    bp.frequency.exponentialRampToValueAtTime(420, t0 + SFX_DURATION_SEC);
    const roarGain = ctx.createGain();
    roarGain.gain.setValueAtTime(0.001, t0);
    roarGain.gain.linearRampToValueAtTime(0.65, t0 + 0.45);
    roarGain.gain.setValueAtTime(0.6, t0 + 1.15);
    roarGain.gain.exponentialRampToValueAtTime(0.001, t0 + SFX_DURATION_SEC);
    noise.connect(bp);
    bp.connect(roarGain);
    roarGain.connect(master);
    noise.start(t0 + 0.04);
    noise.stop(t0 + SFX_DURATION_SEC);

    // 3. Subtle stadium brass/chime chord hit (C4, G4, E5)
    const chordFilter = ctx.createBiquadFilter();
    chordFilter.type = "lowpass";
    chordFilter.frequency.setValueAtTime(2200, t0);
    chordFilter.frequency.exponentialRampToValueAtTime(900, t0 + 1.3);
    const chordGain = ctx.createGain();
    chordGain.gain.setValueAtTime(0.001, t0);
    chordGain.gain.linearRampToValueAtTime(0.24, t0 + 0.05);
    chordGain.gain.exponentialRampToValueAtTime(0.001, t0 + 1.35);
    chordFilter.connect(chordGain);
    chordGain.connect(master);
    [261.63, 392.0, 659.25].forEach((freq) => {
      const osc = ctx.createOscillator();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(freq, t0 + 0.02);
      osc.connect(chordFilter);
      osc.start(t0 + 0.02);
      osc.stop(t0 + 1.4);
    });
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Plays custom IndexedDB clip (capped strictly at 2.0s with 1.7s->2.0s fade-out),
 * or falls back gracefully to built-in 2.0s Stadium Roar Web Audio synth.
 * Respects CR7 Mute toggle (does NOT silence on prefers-reduced-motion).
 */
export async function playSiuuuSfx({ showToast = null, isPreview = false } = {}) {
  const state = getCr7State();
  if (state.muted) {
    if (isPreview && typeof showToast === "function") {
      showToast("Unmute CR7 celebrations to preview sound.");
    }
    return { played: false, reason: "muted" };
  }

  const customBlob = await loadCustomSfxBlob();
  if (customBlob && typeof URL !== "undefined" && typeof URL.createObjectURL === "function" && typeof Audio !== "undefined") {
    let objUrl = "";
    try {
      objUrl = URL.createObjectURL(customBlob);
      const audio = new Audio(objUrl);
      audio.volume = 0.85;
      let cleaned = false;
      let fadeTimer = null;
      let stopTimer = null;

      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        if (fadeTimer) clearInterval(fadeTimer);
        if (stopTimer) clearTimeout(stopTimer);
        try { audio.pause(); } catch (_) {}
        try { URL.revokeObjectURL(objUrl); } catch (_) {}
      };

      audio.addEventListener("ended", cleanup, { once: true });
      audio.addEventListener("error", cleanup, { once: true });

      const playRes = audio.play();
      if (playRes && typeof playRes.then === "function") {
        await playRes;
      }

      // Smooth fade-out between 1.7s -> 2.0s and hard cap stop at 2.0s
      const fadeStart = setTimeout(() => {
        if (cleaned) return;
        const startVol = audio.volume;
        const steps = 6;
        let idx = 0;
        fadeTimer = setInterval(() => {
          idx++;
          audio.volume = Math.max(0, startVol * (1 - idx / steps));
          if (idx >= steps && fadeTimer) clearInterval(fadeTimer);
        }, 50);
      }, 1700);
      stopTimer = setTimeout(() => {
        clearTimeout(fadeStart);
        cleanup();
      }, 2000);

      return { played: true, source: "custom" };
    } catch (_) {
      if (objUrl) {
        try { URL.revokeObjectURL(objUrl); } catch (_) {}
      }
      // Graceful fallback to built-in synth
      const ok = playBuiltInStadiumRoar();
      return { played: ok, source: "synth-fallback" };
    }
  }

  const ok = playBuiltInStadiumRoar();
  return { played: ok, source: "synth" };
}

export function getCr7State() {
  const safeGet = (k, fallback) => {
    try { const v = localStorage.getItem(k); return v === null ? fallback : v; } catch (_) { return fallback; }
  };
  const rawGoals = Number(safeGet(KEYS.goals, String(DEFAULT_CR7_GOALS)));
  const goals = Number.isInteger(rawGoals) && rawGoals >= 0 && rawGoals <= 2000 ? rawGoals : DEFAULT_CR7_GOALS;
  return {
    skinEnabled: safeGet(KEYS.skin, "0") === "1",
    muted: safeGet(KEYS.muted, "0") === "1",
    goals,
    cardVisible: safeGet(KEYS.visible, "1") !== "0"
  };
}

export function setCr7Skin(enabled) {
  const on = Boolean(enabled);
  try { localStorage.setItem(KEYS.skin, on ? "1" : "0"); } catch (_) {}
  if (typeof document !== "undefined") {
    if (on) document.documentElement.setAttribute("data-admin-skin", "cr7");
    else document.documentElement.removeAttribute("data-admin-skin");
  }
  return on;
}

export function setCr7Muted(muted) {
  const m = Boolean(muted);
  try { localStorage.setItem(KEYS.muted, m ? "1" : "0"); } catch (_) {}
  return m;
}

export function setCr7Goals(val) {
  const n = Math.max(0, Math.min(2000, Math.round(Number(val) || 0)));
  try { localStorage.setItem(KEYS.goals, String(n)); } catch (_) {}
  return n;
}

export function setCr7CardVisible(visible) {
  const v = Boolean(visible);
  try { localStorage.setItem(KEYS.visible, v ? "1" : "0"); } catch (_) {}
  return v;
}

export function applySavedCr7Skin() {
  const state = getCr7State();
  if (typeof document !== "undefined") {
    if (state.skinEnabled) document.documentElement.setAttribute("data-admin-skin", "cr7");
    else document.documentElement.removeAttribute("data-admin-skin");
  }
  return state;
}

export function buildSevenCrestSvg(className = "admin-cr7-crest") {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 64 64");
  svg.setAttribute("class", className);
  svg.setAttribute("aria-hidden", "true");

  const shield = document.createElementNS(ns, "path");
  shield.setAttribute("d", "M32 4L56 14v18c0 14.5-10.2 24.4-24 28-13.8-3.6-24-13.5-24-28V14L32 4z");
  shield.setAttribute("fill", "#0D1A15");
  shield.setAttribute("stroke", "#D4AF37");
  shield.setAttribute("stroke-width", "3");

  const star = document.createElementNS(ns, "polygon");
  star.setAttribute("points", "32,12 34,17 39,17 35,20 36.5,25 32,22 27.5,25 29,20 25,17 30,17");
  star.setAttribute("fill", "#D4AF37");

  const seven = document.createElementNS(ns, "path");
  seven.setAttribute("d", "M22 29h21l-12 22h-6.5l9.5-16.5H22V29z");
  seven.setAttribute("fill", "#F2D06B");

  svg.append(shield, star, seven);
  return svg;
}

export function triggerSiuuuCelebration(reasonText = "Champion Energy!", { force = false, showToast = null } = {}) {
  const state = getCr7State();
  if (state.muted && !force) {
    if (typeof showToast === "function") showToast(`SIUUU! ${reasonText}`);
    return null;
  }
  playSiuuuSfx({ showToast, isPreview: false }).catch(() => {});
  return triggerCelebration({
    title: "SIUUU!",
    subtitle: reasonText,
    variant: "siuuu",
    durationMs: 2400,
    crestSvgNode: buildSevenCrestSvg("admin-cr7-crest-lg")
  });
}

function getRoadFillClass(goals) {
  const pct = Math.min(100, Math.round((goals / CR7_TARGET_GOALS) * 100));
  if (pct >= 100) return "p-100";
  if (pct >= 99) return "p-99";
  if (pct >= 98) return "p-98";
  if (pct >= 97) return "p-97";
  if (pct >= 95) return "p-95";
  if (pct >= 90) return "p-90";
  if (pct >= 80) return "p-mid";
  return "p-low";
}

export function buildMatchScoreboard({ bookings = 0, completed = 0, squad = 0, sponsors = 0, motm = "—", showToast = null, onRefresh } = {}) {
  const state = getCr7State();
  if (!state.cardVisible) {
    const mini = document.createElement("div");
    mini.className = "admin-compact-bar";
    const showBtn = document.createElement("button");
    showBtn.type = "button";
    showBtn.className = "admin-btn-subtle";
    showBtn.id = "adminCr7ShowCardBtn";
    showBtn.textContent = "Show Match Card & #7 Road to 1,000";
    showBtn.onclick = () => { setCr7CardVisible(true); if (onRefresh) onRefresh(); };
    mini.appendChild(showBtn);
    return mini;
  }

  const wrap = document.createElement("div");
  wrap.className = "admin-match-card";
  wrap.id = "adminCr7MatchCard";

  // Left: JKFixHub Match Scoreboard
  const left = document.createElement("section");
  left.className = "admin-match-panel";
  const lHead = document.createElement("div");
  lHead.className = "admin-preset-head";
  lHead.append(
    Object.assign(document.createElement("strong"), { textContent: "JKFixHub Pilot Scoreboard" }),
    Object.assign(document.createElement("span"), { className: "admin-status-pill active", textContent: "LIVE" })
  );
  const grid = document.createElement("div");
  grid.className = "admin-scoreboard-grid";
  [
    { n: bookings, l: "Goals (Bookings)" },
    { n: completed, l: "Wins (Done)" },
    { n: squad, l: "Squad (Active)" },
    { n: sponsors, l: "Sponsors (Ads)" }
  ].forEach((b) => {
    const box = document.createElement("div");
    box.className = "admin-score-box";
    box.append(
      Object.assign(document.createElement("strong"), { textContent: String(b.n) }),
      Object.assign(document.createElement("span"), { textContent: b.l })
    );
    grid.appendChild(box);
  });
  const motmEl = document.createElement("div");
  motmEl.className = "admin-cell-sub";
  motmEl.textContent = `Man of the Match: ${motm}`;
  left.append(lHead, grid, motmEl);

  // Right: CR7 #7 Road to 1,000 + Private 2.0s SFX controls
  const right = document.createElement("section");
  right.className = "admin-match-panel is-cr7";
  const rHead = document.createElement("div");
  rHead.className = "admin-preset-head";
  const rTitle = document.createElement("strong");
  rTitle.textContent = "CR7 #7 · Road to 1,000";
  const hideBtn = document.createElement("button");
  hideBtn.type = "button";
  hideBtn.className = "admin-table-btn";
  hideBtn.textContent = "Hide";
  hideBtn.onclick = () => { setCr7CardVisible(false); if (onRefresh) onRefresh(); };
  rHead.append(rTitle, hideBtn);

  const numEl = document.createElement("div");
  numEl.className = "admin-road-num";
  numEl.id = "adminCr7GoalsDisplay";
  numEl.textContent = `${state.goals} / ${CR7_TARGET_GOALS}`;

  const track = document.createElement("div");
  track.className = "admin-road-track";
  const fill = document.createElement("div");
  fill.className = `admin-road-fill ${getRoadFillClass(state.goals)}`;
  track.appendChild(fill);

  const sub = document.createElement("div");
  sub.className = "admin-cell-sub";
  sub.textContent = "Official senior goals — 991 as of Dec 16, 2026 vs Al-Fayha (edit as he scores!)";

  const controls = document.createElement("div");
  controls.className = "admin-table-actions";

  const syncGoals = (next) => {
    const clean = setCr7Goals(next);
    numEl.textContent = `${clean} / ${CR7_TARGET_GOALS}`;
    fill.className = `admin-road-fill ${getRoadFillClass(clean)}`;
    if (clean === CR7_TARGET_GOALS) triggerSiuuuCelebration("1,000 Official Senior Goals!", { showToast });
  };

  const minusBtn = Object.assign(document.createElement("button"), { type: "button", className: "admin-table-btn", textContent: "-1" });
  minusBtn.onclick = () => syncGoals(getCr7State().goals - 1);
  const plusBtn = Object.assign(document.createElement("button"), { type: "button", id: "adminCr7PlusBtn", className: "admin-table-btn approve", textContent: "+1 Goal" });
  plusBtn.onclick = () => {
    const n = getCr7State().goals + 1;
    syncGoals(n);
    if (n < CR7_TARGET_GOALS) triggerSiuuuCelebration(`Goal #${n}!`, { showToast });
  };
  const siuBtn = Object.assign(document.createElement("button"), { type: "button", id: "adminCr7CelebrateBtn", className: "admin-table-btn", textContent: "Celebrate SIUUU!" });
  siuBtn.onclick = () => triggerSiuuuCelebration("Private Admin Tribute — #7", { showToast });

  const skinBtn = Object.assign(document.createElement("button"), { type: "button", id: "adminCr7SkinToggleBtn", className: "admin-table-btn", textContent: state.skinEnabled ? "Gold Skin: ON" : "Gold Skin: OFF" });
  skinBtn.onclick = () => {
    const on = setCr7Skin(!getCr7State().skinEnabled);
    skinBtn.textContent = on ? "Gold Skin: ON" : "Gold Skin: OFF";
  };

  const muteBtn = Object.assign(document.createElement("button"), { type: "button", id: "adminCr7MuteToggleBtn", className: "admin-table-btn", textContent: state.muted ? "FX: Muted" : "FX: ON" });
  muteBtn.onclick = () => {
    const m = setCr7Muted(!getCr7State().muted);
    muteBtn.textContent = m ? "FX: Muted" : "FX: ON";
  };

  controls.append(minusBtn, plusBtn, siuBtn, skinBtn, muteBtn);

  // Private 2.0s SFX Row (Default Stadium Roar + Local IndexedDB Custom Clip)
  const sfxBox = document.createElement("div");
  sfxBox.className = "admin-cr7-sfx-box";
  const sfxStatus = document.createElement("div");
  sfxStatus.className = "admin-cr7-sfx-status";
  sfxStatus.id = "adminCr7SfxStatus";
  sfxStatus.textContent = "Sound: Default 2s Stadium Roar";

  const sfxActions = document.createElement("div");
  sfxActions.className = "admin-table-actions";

  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.id = "adminCr7SfxFileInput";
  fileInput.accept = "audio/mpeg,audio/wav,audio/ogg,audio/mp4,audio/webm";
  fileInput.hidden = true;

  const chooseBtn = Object.assign(document.createElement("button"), { type: "button", id: "adminCr7ChooseClipBtn", className: "admin-table-btn", textContent: "Choose Clip" });
  const testBtn = Object.assign(document.createElement("button"), { type: "button", id: "adminCr7TestSfxBtn", className: "admin-table-btn", textContent: "Test SFX" });
  const resetBtn = Object.assign(document.createElement("button"), { type: "button", id: "adminCr7ResetSfxBtn", className: "admin-table-btn", textContent: "Reset Default", hidden: true });

  const refreshSfxLabel = async () => {
    const clip = await loadCustomSfxBlob();
    if (clip) {
      sfxStatus.textContent = "Sound: Custom Clip (max 2.0s)";
      resetBtn.hidden = false;
    } else {
      sfxStatus.textContent = "Sound: Default 2s Stadium Roar";
      resetBtn.hidden = true;
    }
  };
  refreshSfxLabel();

  chooseBtn.onclick = () => fileInput.click();
  fileInput.onchange = async () => {
    const file = fileInput.files && fileInput.files[0];
    fileInput.value = "";
    if (!file) return;
    if (!/^audio\//i.test(file.type || "")) {
      showToast?.("Choose a valid audio file (MP3, WAV, OGG, M4A, WebM).");
      return;
    }
    if (file.size > MAX_SFX_BYTES) {
      showToast?.("Clip is too large — maximum 1 MB allowed.");
      return;
    }
    try {
      await saveCustomSfxBlob(file);
      await refreshSfxLabel();
      showToast?.("Private custom clip saved on this device.");
    } catch (_) {
      showToast?.("Could not save clip in browser storage.");
    }
  };
  testBtn.onclick = () => {
    playSiuuuSfx({ showToast, isPreview: true }).catch(() => {});
  };
  resetBtn.onclick = async () => {
    await deleteCustomSfxBlob();
    await refreshSfxLabel();
    showToast?.("Reverted to default 2s Stadium Roar.");
  };

  const sfxNote = document.createElement("p");
  sfxNote.className = "admin-cr7-sfx-note";
  sfxNote.textContent = "Your custom clip stays privately on this device (not uploaded to GitHub or Firestore). First 2.0s plays with fade-out.";

  sfxActions.append(chooseBtn, testBtn, resetBtn, fileInput);
  sfxBox.append(sfxStatus, sfxActions, sfxNote);

  right.append(rHead, numEl, track, sub, controls, sfxBox);
  wrap.append(left, right);
  return wrap;
}

export function buildPilotInsightsCard({ workers = [], requests = [], ads = [], todayKey = "", onJump } = {}) {
  const insights = [];
  const missingRate = workers.filter((w) => !w.startingRateType || w.startingRateType === "none").length;
  if (missingRate > 0) {
    insights.push({ text: `${missingRate} worker(s) still missing a starting rate (₹).`, btn: "Open Workers", go: () => onJump?.("workers") });
  }
  const pendingWorkers = workers.filter((w) => !w.isVerified && w.status === "pending").length;
  if (pendingWorkers > 0) {
    insights.push({ text: `${pendingWorkers} new worker(s) waiting for approval.`, btn: "Review Now", go: () => onJump?.("workers", { pill: "pending" }) });
  }
  const staleCount = requests.filter((r) => {
    if (String(r.status) !== "Pending") return false;
    const t = new Date(r.createdAt || r.submittedAt || 0).getTime();
    return t > 0 && (Date.now() - t) / 3600000 >= 24;
  }).length;
  if (staleCount > 0) {
    insights.push({ text: `${staleCount} booking(s) waiting 24h+ for a response.`, btn: "Fix Bookings", go: () => onJump?.("requests", { chip: "stale", staleOnly: true }) });
  }
  const activeCountByTrade = new Map();
  workers.filter((w) => w.status === "active").forEach((w) => {
    const k = String(w.service || "Other");
    activeCountByTrade.set(k, (activeCountByTrade.get(k) || 0) + 1);
  });
  const demandByTrade = new Map();
  requests.forEach((r) => {
    const k = String(r.service || "Other");
    demandByTrade.set(k, (demandByTrade.get(k) || 0) + 1);
  });
  for (const [trade, reqCnt] of demandByTrade.entries()) {
    const supply = activeCountByTrade.get(trade) || 0;
    if (reqCnt >= 1 && supply <= 1) {
      insights.push({ text: `Supply gap: ${trade} has ${reqCnt} booking(s) but only ${supply} active worker(s).`, btn: "View Trade", go: () => onJump?.("workers", { service: trade }) });
      break;
    }
  }
  const expSoon = (ads || []).filter((ad) => {
    if (!ad.expiresAt || !todayKey || ad.active === false) return false;
    const diff = Math.round((Date.parse(`${ad.expiresAt}T00:00:00Z`) - Date.parse(`${todayKey}T00:00:00Z`)) / 86400000);
    return diff >= 0 && diff <= 3;
  }).length;
  if (expSoon > 0) {
    insights.push({ text: `${expSoon} shop ad(s) expiring within 3 days.`, btn: "Extend Ads", go: () => onJump?.("sponsor-cards") });
  }

  const card = document.createElement("section");
  card.className = "admin-control-card";
  card.id = "adminPilotInsightsCard";
  card.appendChild(Object.assign(document.createElement("h3"), { textContent: "Pilot Insights" }));

  const list = document.createElement("div");
  list.className = "admin-insights-list";
  if (insights.length === 0) {
    list.appendChild(Object.assign(document.createElement("div"), { className: "admin-cell-sub", textContent: "Everything looks balanced right now." }));
  } else {
    insights.forEach((ins) => {
      const row = document.createElement("div");
      row.className = "admin-insight-row";
      row.appendChild(Object.assign(document.createElement("span"), { textContent: ins.text }));
      const btn = Object.assign(document.createElement("button"), { type: "button", className: "admin-table-btn", textContent: ins.btn });
      btn.onclick = ins.go;
      row.appendChild(btn);
      list.appendChild(row);
    });
  }
  card.appendChild(list);
  return card;
}
