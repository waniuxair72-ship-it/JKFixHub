// ============================================================================
// #POSTER_MAKER — Offline Canvas PNG Generator (4 Formats × 4 Themes)
// ============================================================================
// 100% browser-side Canvas rendering with local pure-JS QR encoding.
// Zero external APIs or CDNs; works completely offline on Firebase Spark plan.
// ============================================================================

import { encodeQrMatrix } from "./qr-encoder.js";

export const POSTER_FORMATS = Object.freeze({
  poster: { id: "poster", label: "A4 Shop Poster (1240×1754)", width: 1240, height: 1754 },
  status: { id: "status", label: "WhatsApp Status (1080×1920)", width: 1080, height: 1920 },
  square: { id: "square", label: "Square Post (1080×1080)", width: 1080, height: 1080 },
  card: { id: "card", label: "Visiting Card / Sticker (1050×600)", width: 1050, height: 600 }
});

export const POSTER_THEMES = Object.freeze({
  obsidian: {
    id: "obsidian",
    label: "Brand Dark (Obsidian & Vermilion)",
    bg: "#090A0D",
    card: "#12151C",
    ink: "#F4EFE6",
    muted: "#B8B2A6",
    accent: "#D9381E",
    accentInk: "#FFFFFF",
    border: "rgba(244, 239, 230, 0.16)",
    qrDark: "#090A0D",
    isBw: false
  },
  ivory: {
    id: "ivory",
    label: "Warm Paper (Ivory & Vermilion)",
    bg: "#F4EFE6",
    card: "#FFFFFF",
    ink: "#111215",
    muted: "#4B4A45",
    accent: "#D9381E",
    accentInk: "#FFFFFF",
    border: "rgba(17, 18, 21, 0.14)",
    qrDark: "#111215",
    isBw: false
  },
  indigo: {
    id: "indigo",
    label: "Clean Teal (Soft Off-White)",
    bg: "#F6F7F4",
    card: "#FFFFFF",
    ink: "#141917",
    muted: "#58635E",
    accent: "#0E7C66",
    accentInk: "#FFFFFF",
    border: "#DFE4DE",
    qrDark: "#141917",
    isBw: false
  },
  bw: {
    id: "bw",
    label: "Black & White Photocopy (Ink-Saver)",
    bg: "#FFFFFF",
    card: "#FFFFFF",
    ink: "#000000",
    muted: "#222222",
    accent: "#000000",
    accentInk: "#FFFFFF",
    border: "#000000",
    qrDark: "#000000",
    isBw: true
  }
});

export const QR_SIZE_FACTORS = Object.freeze({
  compact: 0.84,
  standard: 1.0,
  large: 1.14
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

function drawQrModules(ctx, qr, qrBoxX, qrBoxY, qrBoxSize, theme) {
  drawRoundedRect(ctx, qrBoxX, qrBoxY, qrBoxSize, qrBoxSize, theme.isBw ? 8 : 24);
  ctx.fillStyle = "#FFFFFF";
  ctx.fill();
  ctx.lineWidth = theme.isBw ? 4 : 4;
  ctx.strokeStyle = theme.accent;
  ctx.stroke();

  const innerTarget = qrBoxSize - 44;
  const cell = Math.max(3, Math.floor(innerTarget / qr.size));
  const actualPx = cell * qr.size;
  const startX = Math.round(qrBoxX + (qrBoxSize - actualPx) / 2);
  const startY = Math.round(qrBoxY + (qrBoxSize - actualPx) / 2);
  ctx.fillStyle = theme.qrDark;
  for (let r = 0; r < qr.size; r++) {
    for (let c = 0; c < qr.size; c++) {
      if (qr.modules[r * qr.size + c]) {
        ctx.fillRect(startX + c * cell, startY + r * cell, cell, cell);
      }
    }
  }
}

export function getPosterWarnings(options = {}) {
  const warnings = [];
  const url = String(options.url || "").trim();
  const title = String(options.title || "").trim();
  const sub = String(options.subtitle || "").trim();
  if (url.length > 130) {
    warnings.push("Link is long — QR dots will be smaller. Use a shorter link for best scanning.");
  }
  if (title.length > 42) {
    warnings.push("Headline is long — keeping it under 40 characters looks cleaner on print.");
  }
  if (sub.length > 96) {
    warnings.push("Subline is long — shorter text fits better on cards and stickers.");
  }
  return warnings;
}

export function buildPosterCaption(options = {}) {
  const title = String(options.title || "JKFixHub Local Services").trim();
  const sub = String(options.subtitle || "Trusted local repair helpers in Shopian & J&K.").trim();
  const offer = String(options.offerPill || options.couponCode || "").trim();
  const phone = String(options.phone || "").trim();
  const url = String(options.url || "").trim();

  const lines = [`*${title}*`, sub];
  if (offer) lines.push(`Offer / Rate: ${offer}`);
  if (phone) lines.push(`Call / WhatsApp: ${phone}`);
  if (url) lines.push(`Link dekhein ya QR scan karein: ${url}`);
  lines.push("— JKFixHub (Shopian, J&K)");
  return lines.join("\n");
}

/**
 * Draws a crisp Poster / WhatsApp Status / Square Post / Visiting Card PNG onto `canvas`.
 */
export function renderPosterCanvas(canvas, options = {}) {
  const fmt = POSTER_FORMATS[options.format] || POSTER_FORMATS.poster;
  const theme = POSTER_THEMES[options.theme] || POSTER_THEMES.obsidian;
  const url = String(options.url || "").trim();
  if (!url) throw new Error("Enter a valid website or profile link to create the QR code.");

  const qr = encodeQrMatrix(url, { ecc: "M", quietZone: 4 });
  const qrScale = QR_SIZE_FACTORS[options.qrSize] || 1.0;
  const warnings = getPosterWarnings(options);

  const W = fmt.width;
  const H = fmt.height;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");

  // Background
  ctx.fillStyle = theme.bg;
  ctx.fillRect(0, 0, W, H);

  // Horizontal layout for Visiting Card / Sticker (1050×600)
  if (fmt.id === "card") {
    const pad = 34;
    drawRoundedRect(ctx, pad, pad, W - pad * 2, H - pad * 2, theme.isBw ? 8 : 26);
    ctx.fillStyle = theme.card;
    ctx.fill();
    ctx.lineWidth = theme.isBw ? 4 : 3;
    ctx.strokeStyle = theme.border;
    ctx.stroke();

    // Accent strip left edge
    ctx.fillStyle = theme.accent;
    ctx.fillRect(pad, pad, 14, H - pad * 2);

    const qrBase = Math.round(Math.min(340, 290 * qrScale));
    const qrX = W - pad - qrBase - 36;
    const qrY = Math.round((H - qrBase) / 2 - 14);
    drawQrModules(ctx, qr, qrX, qrY, qrBase, theme);

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = "700 20px system-ui, -apple-system, Segoe UI, sans-serif";
    ctx.fillStyle = theme.ink;
    ctx.fillText("SCAN QR", qrX + qrBase / 2, qrY + qrBase + 28);

    // Left text block
    const lx = pad + 44;
    const maxLW = qrX - lx - 36;
    let ly = pad + 56;

    // Brand mark
    drawRoundedRect(ctx, lx, ly, 50, 50, 12);
    ctx.fillStyle = theme.isBw ? "#000000" : "#090A0D";
    ctx.fill();
    ctx.font = "900 22px system-ui, -apple-system, Segoe UI, sans-serif";
    ctx.fillStyle = "#FFFFFF";
    ctx.textAlign = "center";
    ctx.fillText("JK", lx + 25, ly + 26);

    ctx.textAlign = "left";
    ctx.font = "800 30px system-ui, -apple-system, Segoe UI, sans-serif";
    ctx.fillStyle = theme.ink;
    ctx.fillText("FixHub", lx + 64, ly + 26);
    ly += 80;

    const badgeText = String(options.badge || "SHOPIAN · J&K").toUpperCase().slice(0, 32);
    ctx.font = "700 18px system-ui, -apple-system, Segoe UI, sans-serif";
    ctx.fillStyle = theme.accent;
    ctx.fillText(badgeText, lx, ly);
    ly += 46;

    const headline = String(options.title || "Trusted Local Repairs").trim();
    ctx.font = "800 42px system-ui, -apple-system, Segoe UI, sans-serif";
    ctx.fillStyle = theme.ink;
    wrapLines(ctx, headline, maxLW, 2).forEach((line) => {
      ctx.fillText(line, lx, ly);
      ly += 50;
    });

    const subtitle = String(options.subtitle || "Electrician, Plumber & Home Repairs").trim();
    ly += 6;
    ctx.font = "500 24px system-ui, -apple-system, Segoe UI, sans-serif";
    ctx.fillStyle = theme.muted;
    wrapLines(ctx, subtitle, maxLW, 2).forEach((line) => {
      ctx.fillText(line, lx, ly);
      ly += 32;
    });

    const pillText = String(options.offerPill || (options.couponCode ? `CODE: ${options.couponCode.toUpperCase()}` : "")).trim();
    if (pillText) {
      ly += 16;
      ctx.font = "700 20px system-ui, -apple-system, Segoe UI, sans-serif";
      const pw = Math.min(maxLW, ctx.measureText(pillText).width + 32);
      drawRoundedRect(ctx, lx, ly - 18, pw, 38, 10);
      ctx.strokeStyle = theme.accent;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = theme.accent;
      ctx.fillText(pillText, lx + 16, ly + 2);
    }

    const footerContact = String(options.phone || "@jkfixhub · jkfixhub@gmail.com").trim();
    ctx.font = "600 20px system-ui, -apple-system, Segoe UI, sans-serif";
    ctx.fillStyle = theme.muted;
    ctx.fillText(footerContact, lx, H - pad - 34);

    return { width: W, height: H, qrVersion: qr.version, qrSize: qr.size, warnings };
  }

  // Vertical & Square Layouts (poster, status, square)
  const isStatus = fmt.id === "status";
  const isSquare = fmt.id === "square";

  ctx.fillStyle = theme.accent;
  ctx.fillRect(0, 0, W, isSquare ? 12 : 16);

  const padX = isSquare ? 54 : (isStatus ? 72 : 84);
  const cardTop = isSquare ? 48 : (isStatus ? 90 : 84);
  const cardH = H - (isSquare ? 96 : (isStatus ? 180 : 168));
  const cardW = W - padX * 2;
  drawRoundedRect(ctx, padX, cardTop, cardW, cardH, theme.isBw ? 8 : 34);
  ctx.fillStyle = theme.card;
  ctx.fill();
  ctx.lineWidth = theme.isBw ? 4 : 3;
  ctx.strokeStyle = theme.border;
  ctx.stroke();

  const cx = W / 2;
  let y = cardTop + (isSquare ? 54 : (isStatus ? 100 : 88));

  // Brand Lockup
  const markSize = isSquare ? 58 : (isStatus ? 82 : 76);
  drawRoundedRect(ctx, cx - (isSquare ? 124 : 176), y, markSize, markSize, 16);
  ctx.fillStyle = theme.isBw ? "#000000" : "#090A0D";
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = theme.accent;
  ctx.stroke();

  ctx.font = `900 ${isSquare ? 26 : 34}px system-ui, -apple-system, Segoe UI, sans-serif`;
  ctx.fillStyle = "#FFFFFF";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("JK", cx - (isSquare ? 124 : 176) + markSize / 2, y + markSize / 2 + 1);

  ctx.textAlign = "left";
  ctx.font = `800 ${isSquare ? 36 : 44}px system-ui, -apple-system, Segoe UI, sans-serif`;
  ctx.fillStyle = theme.ink;
  ctx.fillText("FixHub", cx - (isSquare ? 124 : 176) + markSize + 18, y + markSize / 2 + 1);

  y += markSize + (isSquare ? 30 : 48);

  // Badge Pill
  const badgeText = String(options.badge || options.district || "SHOPIAN · JAMMU & KASHMIR").toUpperCase().slice(0, 40);
  ctx.font = `800 ${isSquare ? 19 : 24}px system-ui, -apple-system, Segoe UI, sans-serif`;
  const bw = Math.min(cardW - 80, ctx.measureText(badgeText).width + 54);
  drawRoundedRect(ctx, cx - bw / 2, y, bw, isSquare ? 42 : 54, 28);
  ctx.fillStyle = theme.accent;
  ctx.fill();
  ctx.textAlign = "center";
  ctx.fillStyle = theme.accentInk;
  ctx.fillText(badgeText, cx, y + (isSquare ? 22 : 28));

  y += isSquare ? 82 : 108;

  // Headline
  const headline = String(options.title || "Trusted Local Repairs").trim();
  ctx.font = `800 ${isSquare ? 52 : (isStatus ? 70 : 66)}px system-ui, -apple-system, Segoe UI, sans-serif`;
  ctx.fillStyle = theme.ink;
  wrapLines(ctx, headline, cardW - 100, 2).forEach((line) => {
    ctx.fillText(line, cx, y);
    y += isSquare ? 62 : (isStatus ? 84 : 78);
  });

  // Subline
  const subtitle = String(options.subtitle || "Scan to view profile & send a service request.").trim();
  y += isSquare ? 6 : 12;
  ctx.font = `500 ${isSquare ? 26 : (isStatus ? 35 : 32)}px system-ui, -apple-system, Segoe UI, sans-serif`;
  ctx.fillStyle = theme.muted;
  wrapLines(ctx, subtitle, cardW - 120, isSquare ? 2 : 3).forEach((line) => {
    ctx.fillText(line, cx, y);
    y += isSquare ? 34 : 46;
  });

  // Offer / Rate Pill or Coupon Code
  const coupon = String(options.couponCode || "").trim().toUpperCase();
  const offerPill = String(options.offerPill || "").trim();
  const pillDisplay = coupon ? `CODE: ${coupon}` : offerPill;
  if (pillDisplay) {
    y += isSquare ? 14 : 24;
    ctx.font = `800 ${isSquare ? 24 : 28}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    const cw = Math.min(cardW - 110, ctx.measureText(pillDisplay).width + 64);
    drawRoundedRect(ctx, cx - cw / 2, y, cw, isSquare ? 50 : 64, 16);
    ctx.fillStyle = theme.isBw ? "#FFFFFF" : theme.bg;
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = theme.accent;
    ctx.stroke();
    ctx.fillStyle = theme.accent;
    ctx.fillText(pillDisplay, cx, y + (isSquare ? 26 : 33));
    y += isSquare ? 60 : 80;
  }

  // QR Box scaled by compact/standard/large
  const baseQrSize = isSquare ? 370 : (isStatus ? 620 : 570);
  const maxAvailable = Math.max(240, cardTop + cardH - y - (isSquare ? 130 : 210));
  const qrBoxSize = Math.min(maxAvailable, Math.round(baseQrSize * qrScale));
  const qrBoxY = Math.max(y + 14, cardTop + cardH - qrBoxSize - (isSquare ? 138 : (isStatus ? 240 : 212)));
  drawQrModules(ctx, qr, Math.round(cx - qrBoxSize / 2), qrBoxY, qrBoxSize, theme);

  // Caption & URL
  let fy = qrBoxY + qrBoxSize + (isSquare ? 34 : 50);
  ctx.font = `700 ${isSquare ? 22 : 28}px system-ui, -apple-system, Segoe UI, sans-serif`;
  ctx.fillStyle = theme.ink;
  ctx.fillText("SCAN WITH PHONE CAMERA", cx, fy);

  fy += isSquare ? 28 : 40;
  ctx.font = `500 ${isSquare ? 18 : 21}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.fillStyle = theme.muted;
  const shortUrl = url.length > 54 ? `${url.slice(0, 51)}...` : url;
  ctx.fillText(shortUrl, cx, fy);

  // Footer
  const footerY = cardTop + cardH - (isSquare ? 34 : 50);
  ctx.strokeStyle = theme.border;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(padX + 54, footerY - (isSquare ? 26 : 34));
  ctx.lineTo(W - padX - 54, footerY - (isSquare ? 26 : 34));
  ctx.stroke();

  const phoneLine = String(options.phone || "").trim();
  const footerText = phoneLine ? `${phoneLine}  ·  @jkfixhub` : "@jkfixhub  ·  jkfixhub@gmail.com";
  ctx.font = `600 ${isSquare ? 20 : 24}px system-ui, -apple-system, Segoe UI, sans-serif`;
  ctx.fillStyle = theme.muted;
  ctx.fillText(footerText, cx, footerY);

  return { width: W, height: H, qrVersion: qr.version, qrSize: qr.size, warnings };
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
