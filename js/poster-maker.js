// ============================================================================
// #POSTER_MAKER — Offline Canvas PNG Generator (Print Poster & WA Status)
// ============================================================================
// 100% browser-side Canvas rendering with local pure-JS QR encoding.
// Zero external APIs or CDNs; works completely offline on Firebase Spark plan.
// ============================================================================

import { encodeQrMatrix } from "./qr-encoder.js";

export const POSTER_FORMATS = Object.freeze({
  poster: { id: "poster", label: "Shop Poster (A4 · 1240×1754)", width: 1240, height: 1754 },
  status: { id: "status", label: "WhatsApp Status (9:16 · 1080×1920)", width: 1080, height: 1920 }
});

export const POSTER_THEMES = Object.freeze({
  obsidian: {
    id: "obsidian",
    label: "Brand Obsidian & Vermilion",
    bg: "#090A0D",
    card: "#12151C",
    ink: "#F4EFE6",
    muted: "#B8B2A6",
    accent: "#D9381E",
    accentInk: "#FFFFFF",
    border: "rgba(244, 239, 230, 0.16)",
    qrDark: "#090A0D"
  },
  ivory: {
    id: "ivory",
    label: "Archival Ivory Light",
    bg: "#F4EFE6",
    card: "#FFFFFF",
    ink: "#111215",
    muted: "#4B4A45",
    accent: "#D9381E",
    accentInk: "#FFFFFF",
    border: "rgba(17, 18, 21, 0.14)",
    qrDark: "#111215"
  },
  indigo: {
    id: "indigo",
    label: "Clean Slate & Indigo",
    bg: "#F5F7FA",
    card: "#FFFFFF",
    ink: "#111827",
    muted: "#5A6577",
    accent: "#3B5BDB",
    accentInk: "#FFFFFF",
    border: "#E3E8EF",
    qrDark: "#111827"
  }
});

function wrapLines(ctx, text, maxWidth, maxLines = 3) {
  const words = String(text || "").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines = [];
  let current = words[0];
  for (let i = 1; i < words.length; i++) {
    const next = `${current} ${words[i]}`;
    if (ctx.measureText(next).width <= maxWidth) {
      current = next;
    } else {
      lines.push(current);
      current = words[i];
      if (lines.length === maxLines - 1) break;
    }
  }
  lines.push(current);
  return lines.slice(0, maxLines);
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/**
 * Draws a crisp high-resolution Poster or WhatsApp Status PNG onto `canvas`.
 */
export function renderPosterCanvas(canvas, options = {}) {
  const fmt = POSTER_FORMATS[options.format] || POSTER_FORMATS.poster;
  const theme = POSTER_THEMES[options.theme] || POSTER_THEMES.obsidian;
  const url = String(options.url || "").trim();
  if (!url) throw new Error("A valid target URL is required to generate the QR code.");

  const qr = encodeQrMatrix(url, { ecc: "M", quietZone: 4 });
  const isStatus = fmt.id === "status";
  const W = fmt.width;
  const H = fmt.height;

  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");

  // Background
  ctx.fillStyle = theme.bg;
  ctx.fillRect(0, 0, W, H);

  // Subtle top accent bar
  ctx.fillStyle = theme.accent;
  ctx.fillRect(0, 0, W, isStatus ? 18 : 16);

  // Outer card frame
  const padX = isStatus ? 72 : 84;
  const cardTop = isStatus ? 90 : 84;
  const cardH = H - (isStatus ? 180 : 168);
  const cardW = W - padX * 2;
  drawRoundedRect(ctx, padX, cardTop, cardW, cardH, 36);
  ctx.fillStyle = theme.card;
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = theme.border;
  ctx.stroke();

  const cx = W / 2;
  let y = cardTop + (isStatus ? 105 : 92);

  // Brand lockup pill
  const markSize = isStatus ? 82 : 76;
  drawRoundedRect(ctx, cx - 180, y, markSize, markSize, 18);
  ctx.fillStyle = "#090A0D";
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = theme.accent;
  ctx.stroke();

  ctx.font = `900 ${isStatus ? 36 : 34}px system-ui, -apple-system, Segoe UI, sans-serif`;
  ctx.fillStyle = "#F4EFE6";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("JK", cx - 180 + markSize / 2, y + markSize / 2 + 1);

  ctx.textAlign = "left";
  ctx.font = `800 ${isStatus ? 46 : 44}px system-ui, -apple-system, Segoe UI, sans-serif`;
  ctx.fillStyle = theme.ink;
  ctx.fillText("FixHub", cx - 180 + markSize + 22, y + markSize / 2 + 1);

  y += markSize + (isStatus ? 56 : 48);

  // Eyebrow district tag
  const badgeText = String(options.badge || options.district || "SHOPIAN · JAMMU & KASHMIR").toUpperCase().slice(0, 40);
  ctx.font = `800 ${isStatus ? 26 : 24}px system-ui, -apple-system, Segoe UI, sans-serif`;
  const bw = Math.min(cardW - 80, ctx.measureText(badgeText).width + 64);
  drawRoundedRect(ctx, cx - bw / 2, y, bw, 56, 28);
  ctx.fillStyle = theme.accent;
  ctx.fill();
  ctx.textAlign = "center";
  ctx.fillStyle = theme.accentInk;
  ctx.fillText(badgeText, cx, y + 29);

  y += isStatus ? 118 : 104;

  // Headline
  const headline = String(options.title || "JKFixHub Local Services").trim();
  ctx.font = `800 ${isStatus ? 72 : 68}px system-ui, -apple-system, Segoe UI, sans-serif`;
  ctx.fillStyle = theme.ink;
  const headLines = wrapLines(ctx, headline, cardW - 120, 2);
  headLines.forEach((line) => {
    ctx.fillText(line, cx, y);
    y += isStatus ? 86 : 80;
  });

  // Subtitle / Offer
  const subtitle = String(options.subtitle || "Scan the QR code to view profile & request service directly.").trim();
  y += 14;
  ctx.font = `500 ${isStatus ? 36 : 33}px system-ui, -apple-system, Segoe UI, sans-serif`;
  ctx.fillStyle = theme.muted;
  const subLines = wrapLines(ctx, subtitle, cardW - 140, 3);
  subLines.forEach((line) => {
    ctx.fillText(line, cx, y);
    y += isStatus ? 48 : 44;
  });

  // Optional Coupon Pill
  const coupon = String(options.couponCode || "").trim().toUpperCase();
  if (coupon) {
    y += 28;
    const cLabel = `CODE: ${coupon}`;
    ctx.font = `800 ${isStatus ? 32 : 28}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    const cw = Math.min(cardW - 120, ctx.measureText(cLabel).width + 72);
    drawRoundedRect(ctx, cx - cw / 2, y, cw, 68, 16);
    ctx.fillStyle = theme.bg;
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = theme.accent;
    ctx.stroke();
    ctx.fillStyle = theme.accent;
    ctx.fillText(cLabel, cx, y + 35);
    y += 88;
  }

  // White QR container box
  const qrBoxSize = isStatus ? 640 : 590;
  const qrBoxY = Math.max(y + 24, cardTop + cardH - qrBoxSize - (isStatus ? 260 : 228));
  drawRoundedRect(ctx, cx - qrBoxSize / 2, qrBoxY, qrBoxSize, qrBoxSize, 28);
  ctx.fillStyle = "#FFFFFF";
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = theme.accent;
  ctx.stroke();

  const innerQrTarget = qrBoxSize - 56;
  const cell = Math.max(4, Math.floor(innerQrTarget / qr.size));
  const actualQrPx = cell * qr.size;
  const qrStartX = Math.round(cx - actualQrPx / 2);
  const qrStartY = Math.round(qrBoxY + (qrBoxSize - actualQrPx) / 2);
  ctx.fillStyle = theme.qrDark;
  for (let r = 0; r < qr.size; r++) {
    for (let c = 0; c < qr.size; c++) {
      if (qr.modules[r * qr.size + c]) {
        ctx.fillRect(qrStartX + c * cell, qrStartY + r * cell, cell, cell);
      }
    }
  }

  // Scan caption & URL
  let fy = qrBoxY + qrBoxSize + 54;
  ctx.font = `700 ${isStatus ? 32 : 28}px system-ui, -apple-system, Segoe UI, sans-serif`;
  ctx.fillStyle = theme.ink;
  ctx.fillText("SCAN WITH PHONE CAMERA", cx, fy);

  fy += 42;
  ctx.font = `500 ${isStatus ? 22 : 21}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.fillStyle = theme.muted;
  const shortUrl = url.length > 58 ? `${url.slice(0, 55)}...` : url;
  ctx.fillText(shortUrl, cx, fy);

  // Footer contact line
  const footerY = cardTop + cardH - 54;
  ctx.strokeStyle = theme.border;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(padX + 64, footerY - 38);
  ctx.lineTo(W - padX - 64, footerY - 38);
  ctx.stroke();

  ctx.font = `600 ${isStatus ? 26 : 24}px system-ui, -apple-system, Segoe UI, sans-serif`;
  ctx.fillStyle = theme.muted;
  ctx.fillText("@jkfixhub  ·  jkfixhub@gmail.com", cx, footerY);

  return { width: W, height: H, qrVersion: qr.version, qrSize: qr.size };
}

/**
 * Triggers a clean browser PNG download using canvas.toBlob() + object URL cleanup.
 */
export function downloadPosterPng(canvas, filename = "jkfixhub-poster.png") {
  return new Promise((resolve, reject) => {
    if (!canvas || typeof canvas.toBlob !== "function") {
      reject(new Error("Canvas export unavailable."));
      return;
    }
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("Could not generate PNG blob."));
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
