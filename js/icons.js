// ============================================================================
// #ICONS — Unified Minimal Inline-SVG Icon System (Phase 7)
// ============================================================================
// Pure DOM (createElementNS), zero innerHTML, zero external fonts/CDNs.
// Consistent viewBox="0 0 24 24", stroke="currentColor", stroke-width="1.8".
// ============================================================================

const SVG_NS = "http://www.w3.org/2000/svg";

const ICON_PATHS = Object.freeze({
  "all-grid": [
    ["rect", { x: "3", y: "3", width: "7", height: "7", rx: "1.5" }],
    ["rect", { x: "14", y: "3", width: "7", height: "7", rx: "1.5" }],
    ["rect", { x: "3", y: "14", width: "7", height: "7", rx: "1.5" }],
    ["rect", { x: "14", y: "14", width: "7", height: "7", rx: "1.5" }]
  ],
  electrician: [
    ["path", { d: "M13 2 4 14h7l-1 8 10-12h-7l0-8z" }]
  ],
  plumber: [
    ["path", { d: "M12 2.7s6 6.8 6 11.3a6 6 0 0 1-12 0C6 9.5 12 2.7 12 2.7z" }],
    ["path", { d: "M9.5 14.5a2.5 2.5 0 0 0 2.5 2.5" }]
  ],
  geyser: [
    ["path", { d: "M12 3c1.5 2.5 4.5 4.8 4.5 8.5a4.5 4.5 0 0 1-9 0c0-1.6.7-3 1.7-4.2.2 1.2.9 2 1.8 2.2-.2-2.4.1-4.6 1-6.5z" }],
    ["path", { d: "M7 20h10" }]
  ],
  carpenter: [
    ["path", { d: "m14 7 3 3-9.5 9.5a2.1 2.1 0 0 1-3-3L14 7z" }],
    ["path", { d: "m12 5 2-2 7 7-2 2" }],
    ["path", { d: "m17 4 3 3" }]
  ],
  painter: [
    ["path", { d: "M19 3H7a2 2 0 0 0-2 2v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2z" }],
    ["path", { d: "M21 6.5h1v5h-9v2" }],
    ["rect", { x: "11", y: "13.5", width: "4", height: "7.5", rx: "1" }]
  ],
  appliance: [
    ["path", { d: "M9 3v5" }],
    ["path", { d: "M15 3v5" }],
    ["path", { d: "M6 8h12v4a6 6 0 0 1-12 0V8z" }],
    ["path", { d: "M12 18v3" }]
  ],
  washing: [
    ["rect", { x: "4", y: "3", width: "16", height: "18", rx: "2.5" }],
    ["circle", { cx: "12", cy: "13", r: "4.5" }],
    ["circle", { cx: "8", cy: "6.5", r: "0.75" }],
    ["line", { x1: "12", y1: "6.5", x2: "16", y2: "6.5" }]
  ],
  fridge: [
    ["rect", { x: "5", y: "2.5", width: "14", height: "19", rx: "2" }],
    ["line", { x1: "5", y1: "10", x2: "19", y2: "10" }],
    ["line", { x1: "9", y1: "6", x2: "9", y2: "8" }],
    ["line", { x1: "9", y1: "13", x2: "9", y2: "16" }]
  ],
  tv: [
    ["rect", { x: "3", y: "6", width: "18", height: "12", rx: "2" }],
    ["path", { d: "m8 2 4 4 4-4" }],
    ["path", { d: "M8 21h8" }]
  ],
  mason: [
    ["rect", { x: "3", y: "4", width: "8", height: "5", rx: "0.8" }],
    ["rect", { x: "13", y: "4", width: "8", height: "5", rx: "0.8" }],
    ["rect", { x: "3", y: "11", width: "5", height: "5", rx: "0.8" }],
    ["rect", { x: "10", y: "11", width: "11", height: "5", rx: "0.8" }],
    ["rect", { x: "3", y: "18", width: "10", height: "3", rx: "0.8" }],
    ["rect", { x: "15", y: "18", width: "6", height: "3", rx: "0.8" }]
  ],
  search: [
    ["circle", { cx: "11", cy: "11", r: "7.5" }],
    ["line", { x1: "20", y1: "20", x2: "16.5", y2: "16.5" }]
  ],
  sliders: [
    ["line", { x1: "4", y1: "6", x2: "20", y2: "6" }],
    ["line", { x1: "4", y1: "12", x2: "20", y2: "12" }],
    ["line", { x1: "4", y1: "18", x2: "20", y2: "18" }],
    ["circle", { cx: "8", cy: "6", r: "2", fill: "currentColor" }],
    ["circle", { cx: "16", cy: "12", r: "2", fill: "currentColor" }],
    ["circle", { cx: "10", cy: "18", r: "2", fill: "currentColor" }]
  ],
  clock: [
    ["circle", { cx: "12", cy: "12", r: "9" }],
    ["polyline", { points: "12 7 12 12 15.5 14" }]
  ],
  pin: [
    ["path", { d: "M12 21s-6.5-5.8-6.5-11a6.5 6.5 0 0 1 13 0c0 5.2-6.5 11-6.5 11z" }],
    ["circle", { cx: "12", cy: "10", r: "2.3" }]
  ],
  "shield-check": [
    ["path", { d: "M12 3 4.5 6v5.5c0 4.8 3.2 8.7 7.5 9.8 4.3-1.1 7.5-5 7.5-9.8V6L12 3z" }],
    ["path", { d: "m8.8 12.2 2.2 2.2 4.3-4.6" }]
  ],
  star: [
    ["polygon", { points: "12 2.8 14.9 8.6 21.3 9.5 16.6 14 17.7 20.4 12 17.4 6.3 20.4 7.4 14 2.7 9.5 9.1 8.6 12 2.8" }]
  ],
  "arrow-right": [
    ["line", { x1: "5", y1: "12", x2: "19", y2: "12" }],
    ["polyline", { points: "13 6 19 12 13 18" }]
  ],
  download: [
    ["path", { d: "M12 3v12" }],
    ["polyline", { points: "7 10 12 15 17 10" }],
    ["path", { d: "M4 19h16" }]
  ],
  share: [
    ["circle", { cx: "18", cy: "5", r: "2.5" }],
    ["circle", { cx: "6", cy: "12", r: "2.5" }],
    ["circle", { cx: "18", cy: "19", r: "2.5" }],
    ["line", { x1: "8.2", y1: "10.8", x2: "15.8", y2: "6.2" }],
    ["line", { x1: "8.2", y1: "13.2", x2: "15.8", y2: "17.8" }]
  ],
  globe: [
    ["circle", { cx: "12", cy: "12", r: "9" }],
    ["ellipse", { cx: "12", cy: "12", rx: "4", ry: "9" }],
    ["line", { x1: "3.5", y1: "9.5", x2: "20.5", y2: "9.5" }],
    ["line", { x1: "3.5", y1: "14.5", x2: "20.5", y2: "14.5" }]
  ],
  phone: [
    ["path", { d: "M21 16.5v3a2 2 0 0 1-2.2 2A19 19 0 0 1 2.5 5.2 2 2 0 0 1 4.5 3h3a2 2 0 0 1 2 1.7c.2 1 .5 1.9.9 2.8a2 2 0 0 1-.5 2.1L8.5 11a15.5 15.5 0 0 0 4.5 4.5l1.4-1.4a2 2 0 0 1 2.1-.5c.9.4 1.8.7 2.8.9a2 2 0 0 1 1.7 2z" }]
  ],
  message: [
    ["path", { d: "M21 12a8 8 0 0 1-8 8H5l-2 2v-10a8 8 0 0 1 18 0z" }]
  ],
  "check-circle": [
    ["circle", { cx: "12", cy: "12", r: "9" }],
    ["path", { d: "m8.5 12.3 2.4 2.4 4.8-5" }]
  ],
  sun: [
    ["circle", { cx: "12", cy: "12", r: "4" }],
    ["path", { d: "M12 2.5v2.2M12 19.3v2.2M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6" }]
  ],
  moon: [
    ["path", { d: "M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" }]
  ],
  "auto-theme": [
    ["circle", { cx: "12", cy: "12", r: "8.5" }],
    ["path", { d: "M12 3.5a8.5 8.5 0 0 1 0 17V3.5z", fill: "currentColor" }]
  ],
  sparkle: [
    ["path", { d: "M12 3l1.9 5.3L19.2 10l-5.3 1.9L12 17.2l-1.9-5.3L4.8 10l5.3-1.7L12 3z" }],
    ["path", { d: "M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16z" }]
  ],
  wrench: [
    ["path", { d: "M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.5-3.5a5.5 5.5 0 0 1-7.4 7.4L7.2 19.8a2.1 2.1 0 0 1-3-3l6.6-6.6a5.5 5.5 0 0 1 7.4-7.4l-3.5 3.5z" }]
  ],
  info: [
    ["circle", { cx: "12", cy: "12", r: "9" }],
    ["line", { x1: "12", y1: "11", x2: "12", y2: "16" }],
    ["circle", { cx: "12", cy: "7.8", r: "0.7", fill: "currentColor" }]
  ],
  alert: [
    ["path", { d: "M10.3 3.9 2.4 17.6A2 2 0 0 0 4.1 20.5h15.8a2 2 0 0 0 1.7-2.9L13.7 3.9a2 2 0 0 0-3.4 0z" }],
    ["line", { x1: "12", y1: "9", x2: "12", y2: "13.5" }],
    ["circle", { cx: "12", cy: "16.8", r: "0.7", fill: "currentColor" }]
  ],
  clipboard: [
    ["rect", { x: "5", y: "5", width: "14", height: "16", rx: "2" }],
    ["rect", { x: "9", y: "3", width: "6", height: "4", rx: "1" }],
    ["line", { x1: "8.5", y1: "11.5", x2: "15.5", y2: "11.5" }],
    ["line", { x1: "8.5", y1: "15.5", x2: "13.5", y2: "15.5" }]
  ],
  user: [
    ["circle", { cx: "12", cy: "8", r: "4" }],
    ["path", { d: "M4.5 20a7.5 7.5 0 0 1 15 0" }]
  ],
  key: [
    ["circle", { cx: "8", cy: "14", r: "4.5" }],
    ["path", { d: "M11.5 10.5 20 3" }],
    ["path", { d: "M16 6.5 18.5 9" }]
  ],
  rupee: [
    ["path", { d: "M6 4h12" }],
    ["path", { d: "M6 9h12" }],
    ["path", { d: "M6 13h4a4.5 4.5 0 0 0 0-9" }],
    ["path", { d: "m6 13 8 7" }]
  ],
  "wifi-off": [
    ["path", { d: "M2 2l20 20" }],
    ["path", { d: "M8.5 16.5a5 5 0 0 1 7 0" }],
    ["path", { d: "M5 13a10 10 0 0 1 5.2-2.6" }],
    ["path", { d: "M15 10.8a10 10 0 0 1 4 2.2" }],
    ["circle", { cx: "12", cy: "20", r: "0.75", fill: "currentColor" }]
  ],
  users: [
    ["path", { d: "M16 20v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" }],
    ["circle", { cx: "9", cy: "7", r: "3.5" }],
    ["path", { d: "M22 20v-2a4 4 0 0 0-3-3.8" }],
    ["path", { d: "M15.5 3.6a3.5 3.5 0 0 1 0 6.8" }]
  ],
  handshake: [
    ["path", { d: "m11 17 2 2a1.8 1.8 0 0 0 2.5 0l4.5-4.5a3 3 0 0 0-4.2-4.2L14 12" }],
    ["path", { d: "m13 7-2-2a1.8 1.8 0 0 0-2.5 0L4 9.5a3 3 0 0 0 4.2 4.2L10 12" }]
  ],
  trending: [
    ["polyline", { points: "3 17 9 11 13 15 21 7" }],
    ["polyline", { points: "15 7 21 7 21 13" }]
  ],
  mountain: [
    ["path", { d: "m3 19 6-11 4 7 3-4 5 8H3z" }]
  ]
});

export function getTradeIconName(tradeValue) {
  const v = String(tradeValue || "").toLowerCase().trim();
  if (!v || v === "all") return "all-grid";
  if (v.includes("electric")) return "electrician";
  if (v.includes("plumb")) return "plumber";
  if (v.includes("heater") || v.includes("geyser")) return "geyser";
  if (v.includes("carpent")) return "carpenter";
  if (v.includes("paint")) return "painter";
  if (v.includes("washing")) return "washing";
  if (v.includes("refriger") || v.includes("fridge") || v.includes("ac")) return "fridge";
  if (v.includes("tv") || v.includes("electronic")) return "tv";
  if (v.includes("mason") || v.includes("civil")) return "mason";
  if (v.includes("appliance")) return "appliance";
  return "wrench";
}

export function createIcon(name, className = "p7-icon") {
  const spec = ICON_PATHS[name] || ICON_PATHS.wrench;
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  if (className) svg.setAttribute("class", className);

  for (const [tag, attrs] of spec) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, val] of Object.entries(attrs)) {
      node.setAttribute(k, val);
    }
    svg.appendChild(node);
  }
  return svg;
}

export function hydrateIcons(root = document) {
  if (!root || typeof root.querySelectorAll !== "function") return 0;
  let count = 0;
  root.querySelectorAll("[data-p7-icon]").forEach((el) => {
    const name = el.getAttribute("data-p7-icon");
    if (!name) return;
    const sizeClass = el.getAttribute("data-p7-icon-class") || "p7-icon";
    el.replaceChildren(createIcon(name, sizeClass));
    count++;
  });
  return count;
}

export function hasIcon(name) {
  return Boolean(ICON_PATHS[name]);
}
