// ============================================================================
// #QR_ENCODER — Pure Local ISO/IEC 18004 QR Code Generator (Model 2, Byte Mode)
// ============================================================================
// Zero external dependencies, zero CDN/network calls, 100% CSP & offline safe.
// Supports Versions 1–10 with Error Correction Level M (default) and Q.
// ============================================================================

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(function initGaloisField() {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ res[0];
    res.copyWithin(0, 1);
    res[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) {
        res[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return res;
}

// ISO/IEC 18004 EC block tables for Versions 1–10:
// [ecPerBlock, g1Blocks, g1DataCw, g2Blocks, g2DataCw]
const EC_TABLE = {
  M: [
    null,
    [10, 1, 16, 0, 0],   // V1
    [16, 1, 28, 0, 0],   // V2
    [26, 1, 44, 0, 0],   // V3
    [18, 2, 32, 0, 0],   // V4
    [24, 2, 43, 0, 0],   // V5
    [16, 4, 27, 0, 0],   // V6
    [18, 4, 31, 0, 0],   // V7
    [22, 2, 38, 2, 39],  // V8
    [22, 3, 36, 2, 37],  // V9
    [26, 4, 43, 1, 44]   // V10
  ],
  Q: [
    null,
    [13, 1, 13, 0, 0],   // V1
    [22, 1, 22, 0, 0],   // V2
    [18, 2, 17, 0, 0],   // V3
    [26, 2, 24, 0, 0],   // V4
    [18, 2, 15, 2, 16],  // V5
    [24, 4, 19, 0, 0],   // V6
    [18, 2, 14, 4, 15],  // V7
    [22, 4, 18, 2, 19],  // V8
    [20, 4, 16, 4, 17],  // V9
    [24, 6, 19, 2, 20]   // V10
  ]
};

const ALIGNMENT_POS = [
  null,
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50]
];

const REMAINDER_BITS = [0, 0, 7, 7, 7, 7, 7, 0, 0, 0, 0];
const ECC_FORMAT_BITS = { M: 0, Q: 3 }; // L=1, M=0, Q=3, H=2

function utf8Bytes(str) {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(str);
  }
  const out = [];
  for (let i = 0; i < str.length; i++) {
    let c = str.charCodeAt(i);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
  }
  return new Uint8Array(out);
}

function getTotalDataCw(version, ecc) {
  const [, g1b, g1d, g2b, g2d] = EC_TABLE[ecc][version];
  return g1b * g1d + g2b * g2d;
}

function pickVersion(byteLen, ecc) {
  for (let v = 1; v <= 10; v++) {
    const countBits = v <= 9 ? 8 : 16;
    const totalBits = 4 + countBits + byteLen * 8;
    const capBits = getTotalDataCw(v, ecc) * 8;
    if (totalBits <= capBits) return v;
  }
  return -1;
}

function buildCodewords(bytes, version, ecc) {
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  pushBits(0b0100, 4); // Byte mode indicator
  pushBits(bytes.length, version <= 9 ? 8 : 16);
  for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);

  const totalDataCw = getTotalDataCw(version, ecc);
  const maxBits = totalDataCw * 8;
  const termLen = Math.min(4, maxBits - bits.length);
  pushBits(0, termLen);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataCw = new Uint8Array(totalDataCw);
  const writtenBytes = bits.length / 8;
  for (let i = 0; i < writtenBytes; i++) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j];
    dataCw[i] = b;
  }
  const pads = [0xec, 0x11];
  for (let i = writtenBytes, p = 0; i < totalDataCw; i++, p++) {
    dataCw[i] = pads[p % 2];
  }

  const [ecPerBlock, g1b, g1d, g2b, g2d] = EC_TABLE[ecc][version];
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;

  for (let i = 0; i < g1b; i++) {
    const blk = dataCw.slice(offset, offset + g1d);
    offset += g1d;
    dataBlocks.push(blk);
    ecBlocks.push(rsEncode(blk, ecPerBlock));
  }
  for (let i = 0; i < g2b; i++) {
    const blk = dataCw.slice(offset, offset + g2d);
    offset += g2d;
    dataBlocks.push(blk);
    ecBlocks.push(rsEncode(blk, ecPerBlock));
  }

  const maxDataLen = Math.max(g1d, g2d);
  const out = [];
  for (let col = 0; col < maxDataLen; col++) {
    for (let b = 0; b < dataBlocks.length; b++) {
      if (col < dataBlocks[b].length) out.push(dataBlocks[b][col]);
    }
  }
  for (let col = 0; col < ecPerBlock; col++) {
    for (let b = 0; b < ecBlocks.length; b++) {
      out.push(ecBlocks[b][col]);
    }
  }
  return out;
}

function getFormatBits(ecc, mask) {
  const data = (ECC_FORMAT_BITS[ecc] << 3) | mask;
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function getVersionBits(version) {
  let rem = version << 12;
  for (let i = 17; i >= 12; i--) {
    if ((rem >>> i) & 1) rem ^= 0x1f25 << (i - 12);
  }
  return (version << 12) | rem;
}

function maskBit(mask, r, c) {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function buildBaseMatrix(version) {
  const dim = version * 4 + 17;
  const mod = new Uint8Array(dim * dim);
  const func = new Uint8Array(dim * dim);

  const setFunc = (r, c, dark) => {
    if (r < 0 || r >= dim || c < 0 || c >= dim) return;
    mod[r * dim + c] = dark ? 1 : 0;
    func[r * dim + c] = 1;
  };

  // Finder patterns + separators
  const drawFinder = (topR, leftC) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const rr = topR + dr;
        const cc = leftC + dc;
        if (rr < 0 || rr >= dim || cc < 0 || cc >= dim) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dark = inOuter && (
          dr === 0 || dr === 6 || dc === 0 || dc === 6 ||
          (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)
        );
        setFunc(rr, cc, dark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, dim - 7);
  drawFinder(dim - 7, 0);

  // Timing patterns
  for (let i = 8; i < dim - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  const pos = ALIGNMENT_POS[version];
  for (let i = 0; i < pos.length; i++) {
    for (let j = 0; j < pos.length; j++) {
      const cr = pos[i];
      const cc = pos[j];
      if (func[cr * dim + cc]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFunc(cr + dr, cc + dc, dark);
        }
      }
    }
  }

  // Reserve format info + dark module
  for (let i = 0; i <= 8; i++) {
    if (!func[8 * dim + i]) setFunc(8, i, false);
    if (!func[i * dim + 8]) setFunc(i, 8, false);
  }
  for (let i = dim - 8; i < dim; i++) {
    setFunc(8, i, false);
  }
  for (let i = dim - 7; i < dim; i++) {
    setFunc(i, 8, false);
  }
  setFunc(dim - 8, 8, true);

  // Version info (V7+)
  if (version >= 7) {
    const vBits = getVersionBits(version);
    for (let i = 0; i < 18; i++) {
      const bit = ((vBits >>> i) & 1) === 1;
      const a = dim - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunc(b, a, bit);
      setFunc(a, b, bit);
    }
  }

  return { dim, mod, func };
}

function applyFormatBits(mod, dim, ecc, mask) {
  const fmt = getFormatBits(ecc, mask);
  for (let i = 0; i <= 5; i++) mod[8 * dim + i] = (fmt >>> i) & 1;
  mod[8 * dim + 7] = (fmt >>> 6) & 1;
  mod[8 * dim + 8] = (fmt >>> 7) & 1;
  mod[7 * dim + 8] = (fmt >>> 8) & 1;
  for (let i = 9; i < 15; i++) mod[(14 - i) * dim + 8] = (fmt >>> i) & 1;

  for (let i = 0; i < 8; i++) mod[(dim - 1 - i) * dim + 8] = (fmt >>> i) & 1;
  for (let i = 8; i < 15; i++) mod[8 * dim + (dim - 15 + i)] = (fmt >>> i) & 1;
  mod[(dim - 8) * dim + 8] = 1;
}

function penaltyScore(mod, dim) {
  let score = 0;
  // Run length penalty
  for (let r = 0; r < dim; r++) {
    let run = 1;
    for (let c = 1; c < dim; c++) {
      if (mod[r * dim + c] === mod[r * dim + c - 1]) run++;
      else { if (run >= 5) score += 3 + (run - 5); run = 1; }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  for (let c = 0; c < dim; c++) {
    let run = 1;
    for (let r = 1; r < dim; r++) {
      if (mod[r * dim + c] === mod[(r - 1) * dim + c]) run++;
      else { if (run >= 5) score += 3 + (run - 5); run = 1; }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  // 2x2 block penalty
  for (let r = 0; r < dim - 1; r++) {
    for (let c = 0; c < dim - 1; c++) {
      const v = mod[r * dim + c];
      if (v === mod[r * dim + c + 1] && v === mod[(r + 1) * dim + c] && v === mod[(r + 1) * dim + c + 1]) {
        score += 3;
      }
    }
  }
  // Balance penalty
  let dark = 0;
  for (let i = 0; i < mod.length; i++) dark += mod[i];
  const pct = Math.abs((dark * 100) / mod.length - 50);
  score += Math.floor(pct / 5) * 10;
  return score;
}

/**
 * Encodes a string into a QR matrix with configurable quiet zone.
 * Throws descriptive Error for empty or oversized text (> version 10 capacity).
 */
export function encodeQrMatrix(text, { ecc = "M", quietZone = 4 } = {}) {
  const cleanText = typeof text === "string" ? text : "";
  if (!cleanText) throw new Error("QR text cannot be empty.");
  const level = ecc === "Q" ? "Q" : "M";
  const bytes = utf8Bytes(cleanText);
  const version = pickVersion(bytes.length, level);
  if (version === -1) {
    throw new Error(`QR payload too long (${bytes.length} bytes exceeds version 10 ${level} capacity).`);
  }

  const codewords = buildCodewords(bytes, version, level);
  const bitStream = [];
  for (let i = 0; i < codewords.length; i++) {
    for (let b = 7; b >= 0; b--) bitStream.push((codewords[i] >>> b) & 1);
  }
  for (let i = 0; i < REMAINDER_BITS[version]; i++) bitStream.push(0);

  const { dim, mod: baseMod, func } = buildBaseMatrix(version);

  // Place data bits in zig-zag order
  let bitIdx = 0;
  let upward = true;
  for (let rightCol = dim - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) rightCol = 5;
    for (let step = 0; step < dim; step++) {
      const r = upward ? dim - 1 - step : step;
      for (let lr = 0; lr < 2; lr++) {
        const c = rightCol - lr;
        if (!func[r * dim + c]) {
          baseMod[r * dim + c] = bitIdx < bitStream.length ? bitStream[bitIdx++] : 0;
        }
      }
    }
    upward = !upward;
  }

  let bestMask = 0;
  let bestScore = Infinity;
  let bestMod = null;

  for (let mask = 0; mask < 8; mask++) {
    const candidate = new Uint8Array(baseMod);
    for (let r = 0; r < dim; r++) {
      for (let c = 0; c < dim; c++) {
        if (!func[r * dim + c] && maskBit(mask, r, c)) {
          candidate[r * dim + c] ^= 1;
        }
      }
    }
    applyFormatBits(candidate, dim, level, mask);
    const sc = penaltyScore(candidate, dim);
    if (sc < bestScore) {
      bestScore = sc;
      bestMask = mask;
      bestMod = candidate;
    }
  }

  const qz = Math.max(0, Math.floor(Number(quietZone) || 0));
  const size = dim + qz * 2;
  const modules = new Uint8Array(size * size);
  for (let r = 0; r < dim; r++) {
    for (let c = 0; c < dim; c++) {
      modules[(r + qz) * size + (c + qz)] = bestMod[r * dim + c];
    }
  }

  return { size, dim, version, ecc: level, mask: bestMask, quietZone: qz, modules };
}

/**
 * Renders a QR matrix cleanly onto a Canvas element using integer pixel modules.
 */
export function renderQrToCanvas(canvas, text, { sizePx = 520, dark = "#090A0D", light = "#FFFFFF", ecc = "M", quietZone = 4 } = {}) {
  if (!canvas || typeof canvas.getContext !== "function") {
    throw new Error("Canvas element required.");
  }
  const qr = encodeQrMatrix(text, { ecc, quietZone });
  const cell = Math.max(2, Math.floor(sizePx / qr.size));
  const actualPx = cell * qr.size;
  canvas.width = actualPx;
  canvas.height = actualPx;

  const ctx = canvas.getContext("2d");
  ctx.fillStyle = light;
  ctx.fillRect(0, 0, actualPx, actualPx);
  ctx.fillStyle = dark;
  for (let r = 0; r < qr.size; r++) {
    for (let c = 0; c < qr.size; c++) {
      if (qr.modules[r * qr.size + c]) {
        ctx.fillRect(c * cell, r * cell, cell, cell);
      }
    }
  }
  return qr;
}
