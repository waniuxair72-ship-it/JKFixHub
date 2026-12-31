// ============================================================================
// #PASS_CARDS — Offline Digital Job Pass & Worker QR Visiting Card PNGs
// ============================================================================
// Reuses js/qr-encoder.js (pure local ISO/IEC 18004) and js/worker-share.js.
// Zero external APIs or CDNs; 100% CSP & Spark-plan safe.
// ============================================================================

import { encodeQrMatrix } from "./qr-encoder.js";
import { buildWorkerProfileUrl, formatStartingRate } from "./worker-share.js";
import { isWorkerOfficiallyVerified } from "./membership-schema.js";

function drawRoundedRect(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function wrapText(ctx, text, maxWidth, maxLines = 2) {
  const words = String(text || "").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines = [];
  let cur = words[0];
  for (let i = 1; i < words.length; i++) {
    const next = `${cur} ${words[i]}`;
    if (ctx.measureText(next).width <= maxWidth) {
      cur = next;
    } else {
      lines.push(cur);
      cur = words[i];
      if (lines.length === maxLines - 1) break;
    }
  }
  lines.push(cur);
  return lines.slice(0, maxLines);
}

function drawSafeQr(ctx, url, boxX, boxY, boxSize, darkColor = "#10231E", borderColor = "#BE6E25") {
  drawRoundedRect(ctx, boxX, boxY, boxSize, boxSize, 22);
  ctx.fillStyle = "#FFFDF7";
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = borderColor;
  ctx.stroke();

  try {
    const qr = encodeQrMatrix(url, { ecc: "M", quietZone: 4 });
    const inner = boxSize - 36;
    const cell = Math.max(3, Math.floor(inner / qr.size));
    const px = cell * qr.size;
    const sx = Math.round(boxX + (boxSize - px) / 2);
    const sy = Math.round(boxY + (boxSize - px) / 2);
    ctx.fillStyle = darkColor;
    for (let r = 0; r < qr.size; r++) {
      for (let c = 0; c < qr.size; c++) {
        if (qr.modules[r * qr.size + c]) {
          ctx.fillRect(sx + c * cell, sy + r * cell, cell, cell);
        }
      }
    }
    return { ok: true, version: qr.version, size: qr.size };
  } catch (_) {
    ctx.fillStyle = "#17241F";
    ctx.font = "700 22px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("QR link too long", boxX + boxSize / 2, boxY + boxSize / 2);
    return { ok: false, version: 0, size: 0 };
  }
}

function getJobPassStatusColors(rawStatus) {
  const s = String(rawStatus || "Pending").toLowerCase();
  if (s === "accepted" || s === "in_progress") return { bg: "#254C3B", fg: "#B9E7C9" };
  if (s === "completed") return { bg: "#D9EADA", fg: "#15352D" };
  if (s === "cancelled" || s === "rejected") return { bg: "#4B2927", fg: "#FFC1B9" };
  return { bg: "#493920", fg: "#F6CC7F" };
}

/**
 * Renders Customer Digital Job Pass (1080×1350 PNG) in Saffron & Pine.
 * Never includes private phone numbers, emails, or addresses in the pass/QR.
 */
export function renderJobPassCanvas(canvas, request = {}) {
  const W = 1080;
  const H = 1350;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");

  const reqId = String(request.requestId || request.id || "JK-PASS").trim();
  const workerUid = String(request.workerUid || request.workerId || "").trim();
  const qrUrl = (workerUid && buildWorkerProfileUrl(workerUid)) || (typeof window !== "undefined" ? window.location.origin + "/JKFixHub/" : "https://waniuxair72-ship-it.github.io/JKFixHub/");

  // Deep Pine background + Copper top rule
  ctx.fillStyle = "#10231E";
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#E5A564";
  ctx.fillRect(0, 0, W, 16);

  // Inner Pine surface card
  drawRoundedRect(ctx, 64, 72, W - 128, H - 144, 32);
  ctx.fillStyle = "#18332A";
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = "#4A6559";
  ctx.stroke();

  const cx = W / 2;
  let y = 132;

  // Header brand
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  drawRoundedRect(ctx, cx - 165, y - 34, 68, 68, 16);
  ctx.fillStyle = "#10231E";
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = "#E5A564";
  ctx.stroke();
  ctx.font = "900 30px system-ui, -apple-system, sans-serif";
  ctx.fillStyle = "#F0F3E9";
  ctx.fillText("JK", cx - 131, y + 1);
  ctx.textAlign = "left";
  ctx.font = "800 40px Georgia, serif";
  ctx.fillStyle = "#F0F3E9";
  ctx.fillText("FixHub Pass", cx - 78, y + 1);

  y += 78;
  // Status Pill (authentic status colors, zero invented statuses)
  const rawStatus = String(request.status || "Pending");
  const statusText = rawStatus.toUpperCase();
  const sCol = getJobPassStatusColors(rawStatus);
  ctx.font = "800 22px system-ui, -apple-system, sans-serif";
  const pw = Math.min(720, ctx.measureText(statusText).width + 64);
  drawRoundedRect(ctx, cx - pw / 2, y, pw, 52, 26);
  ctx.fillStyle = sCol.bg;
  ctx.fill();
  ctx.textAlign = "center";
  ctx.fillStyle = sCol.fg;
  ctx.fillText(statusText, cx, y + 27);

  y += 98;
  ctx.font = "600 24px ui-monospace, SFMono-Regular, monospace";
  ctx.fillStyle = "#C3D0C5";
  ctx.fillText(`REF: #${reqId.slice(0, 18)}`, cx, y);

  y += 66;
  ctx.font = "700 54px Georgia, serif";
  ctx.fillStyle = "#F0F3E9";
  wrapText(ctx, request.workerName || "Assigned Specialist", W - 220, 2).forEach((line) => {
    ctx.fillText(line, cx, y);
    y += 64;
  });

  y += 10;
  ctx.font = "600 32px system-ui, -apple-system, sans-serif";
  ctx.fillStyle = "#F2B579";
  ctx.fillText(`${request.service || "Local Service"} · ${request.district || "Shopian"}`, cx, y);

  y += 58;
  ctx.font = "500 25px system-ui, -apple-system, sans-serif";
  ctx.fillStyle = "#C3D0C5";
  ctx.fillText("Final price agreed directly with professional", cx, y);

  // QR Box (public worker profile link only)
  const qrSize = 440;
  const qrY = 670;
  const qrInfo = drawSafeQr(ctx, qrUrl, Math.round(cx - qrSize / 2), qrY, qrSize, "#10231E", "#E5A564");

  ctx.font = "700 26px system-ui, -apple-system, sans-serif";
  ctx.fillStyle = "#F0F3E9";
  ctx.fillText("SCAN TO VIEW WORKER PROFILE", cx, qrY + qrSize + 52);

  // Footer
  ctx.strokeStyle = "#4A6559";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(120, H - 150);
  ctx.lineTo(W - 120, H - 150);
  ctx.stroke();

  ctx.font = "600 24px system-ui, -apple-system, sans-serif";
  ctx.fillStyle = "#C3D0C5";
  ctx.fillText("@jkfixhub  ·  jkfixhub@gmail.com", cx, H - 108);

  return { width: W, height: H, qrOk: qrInfo.ok, qrVersion: qrInfo.version };
}

/**
 * Renders Worker QR Visiting Card (1050×600 PNG).
 * Themes: "dark" (Saffron & Pine Deep Pine) or "light" (Print Ivory ink-saver).
 */
export function renderWorkerVisitingCardCanvas(canvas, worker = {}, { theme = "dark" } = {}) {
  const W = 1050;
  const H = 600;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");

  const isLight = theme === "light";
  const bg = isLight ? "#F7F5EE" : "#10231E";
  const card = isLight ? "#FFFDF7" : "#18332A";
  const ink = isLight ? "#17241F" : "#F0F3E9";
  const muted = isLight ? "#4D5D54" : "#C3D0C5";
  const accent = isLight ? "#8F4712" : "#E5A564";
  const stripColor = isLight ? "#173D33" : "#E5A564";
  const verifiedInk = isLight ? "#25674E" : "#B9E7C9";
  const border = isLight ? "#D1D7CC" : "#4A6559";
  const qrBorder = isLight ? "#BE6E25" : "#E5A564";

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  drawRoundedRect(ctx, 28, 28, W - 56, H - 56, isLight ? 16 : 24);
  ctx.fillStyle = card;
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = border;
  ctx.stroke();

  // Left Saffron & Pine accent strip clipped cleanly inside rounded card
  ctx.save();
  drawRoundedRect(ctx, 28, 28, W - 56, H - 56, isLight ? 16 : 24);
  ctx.clip();
  ctx.fillStyle = stripColor;
  ctx.fillRect(28, 28, 14, H - 56);
  ctx.restore();

  const uid = String(worker.workerUid || worker.uid || worker.id || "").trim();
  const profileUrl = (uid && buildWorkerProfileUrl(uid)) || "https://waniuxair72-ship-it.github.io/JKFixHub/";
  const qrSize = 310;
  const qrX = W - 28 - qrSize - 42;
  const qrY = Math.round((H - qrSize) / 2 - 14);
  const qrInfo = drawSafeQr(ctx, profileUrl, qrX, qrY, qrSize, "#10231E", qrBorder);

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = "700 20px system-ui, -apple-system, sans-serif";
  ctx.fillStyle = ink;
  ctx.fillText("SCAN TO VIEW PROFILE", qrX + qrSize / 2, qrY + qrSize + 28);

  const lx = 74;
  const maxW = qrX - lx - 36;
  let ly = 82;

  // Brand lockup
  drawRoundedRect(ctx, lx, ly - 24, 48, 48, 12);
  ctx.fillStyle = isLight ? "#173D33" : "#10231E";
  ctx.fill();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = isLight ? "#BE6E25" : "#E5A564";
  ctx.stroke();
  ctx.font = "800 21px Georgia, serif";
  ctx.fillStyle = "#FFFDF7";
  ctx.fillText("JK", lx + 24, ly + 1);

  ctx.textAlign = "left";
  ctx.font = "700 28px Georgia, serif";
  ctx.fillStyle = ink;
  ctx.fillText("FixHub", lx + 62, ly + 1);

  ly += 64;
  const verified = isWorkerOfficiallyVerified(worker);
  ctx.font = "800 18px system-ui, -apple-system, sans-serif";
  ctx.fillStyle = verified ? verifiedInk : accent;
  ctx.fillText(verified ? "✓ VERIFIED SPECIALIST" : "LOCAL SPECIALIST", lx, ly);

  ly += 52;
  ctx.font = "700 44px Georgia, serif";
  ctx.fillStyle = ink;
  wrapText(ctx, worker.name || "Technician Name", maxW, 2).forEach((line) => {
    ctx.fillText(line, lx, ly);
    ly += 50;
  });

  ly += 8;
  ctx.font = "600 26px system-ui, -apple-system, sans-serif";
  ctx.fillStyle = muted;
  ctx.fillText(`${worker.service || "Local Service"} · ${worker.district || "Shopian"}`, lx, ly);

  const rateText = formatStartingRate(worker);
  if (rateText) {
    ly += 48;
    ctx.font = "700 21px system-ui, -apple-system, sans-serif";
    const rw = Math.min(maxW, ctx.measureText(rateText).width + 32);
    drawRoundedRect(ctx, lx, ly - 18, rw, 38, 10);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = accent;
    ctx.fillText(rateText, lx + 16, ly + 2);
  }

  if (worker.bio) {
    ly += 46;
    ctx.font = "500 20px system-ui, -apple-system, sans-serif";
    ctx.fillStyle = muted;
    wrapText(ctx, worker.bio, maxW, 2).forEach((line) => {
      ctx.fillText(line, lx, ly);
      ly += 26;
    });
  }

  ctx.font = "600 19px system-ui, -apple-system, sans-serif";
  ctx.fillStyle = muted;
  ctx.fillText("@jkfixhub · Book direct on JKFixHub", lx, H - 62);

  return { width: W, height: H, qrOk: qrInfo.ok, qrVersion: qrInfo.version };
}

export function buildVisitingCardCaption(worker = {}) {
  const uid = String(worker.workerUid || worker.uid || worker.id || "").trim();
  const url = uid ? buildWorkerProfileUrl(uid) : "";
  const rate = formatStartingRate(worker, { includeNoneLabel: true });
  return [
    `*${worker.name || "JKFixHub Specialist"}*`,
    `${worker.service || "Local Service"} · ${worker.district || "Shopian"}`,
    `Starting Rate: ${rate}`,
    url ? `Direct profile & booking: ${url}` : "",
    "— JKFixHub"
  ].filter(Boolean).join("\n");
}

export function downloadCanvasPng(canvas, filename = "jkfixhub-pass.png") {
  return new Promise((resolve, reject) => {
    if (!canvas || typeof canvas.toBlob !== "function") {
      reject(new Error("Canvas export unavailable."));
      return;
    }
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("Could not create PNG."));
        return;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.hidden = true;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      resolve({ size: blob.size, filename });
    }, "image/png");
  });
}
