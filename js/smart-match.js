// ============================================================================
// #SMART_MATCH — Pure Local Hinglish / English / Shopian Problem-to-Trade Matcher
// ============================================================================
// Zero paid API, zero network calls, zero extra Firestore reads.
// Maps directly to canonical trades used in js/search.js & js/fair-rate.js.
// ============================================================================

import { getFairRateEstimate } from "./fair-rate.js";

const TRADE_RULES = Object.freeze([
  {
    trade: "Geyser / Heater",
    filterVal: "Heater Repair",
    phrases: [
      "geyser garam nahi", "water heater", "heater kharab", "garam paani",
      "geyser leak", "immersion rod", "heating element", "geyser", "heater",
      "boiler", "bukhari", "gyser", "geaser", "heatar"
    ]
  },
  {
    trade: "Electrician",
    filterVal: "Electrician",
    phrases: [
      "mcb trip", "short circuit", "light gayi", "power cut", "voltage problem",
      "switch board", "bijli", "spark", "wiring", "wire", "switch", "socket",
      "mcb", "phase", "fuse", "current", "shock", "bulb", "electrition", "electrican"
    ]
  },
  {
    trade: "Plumber",
    filterVal: "Plumbing",
    phrases: [
      "nal leak", "pipe phat", "paani band", "motor leak", "water leak",
      "pipe burst", "flush kharab", "tanki leak", "tanki", "drainage", "drain",
      "tap", "nal", "pipe", "paani", "seepage", "flush", "sink", "toilet",
      "shower", "commode", "plumer", "plambing"
    ]
  },
  {
    trade: "Carpenter",
    filterVal: "Carpentry",
    phrases: [
      "darwaza", "kundi", "almari", "khidki", "door lock", "door hinge",
      "bed repair", "furniture", "wood", "wooden", "hinge", "cupboard",
      "cabinet", "table", "chair", "window", "lock", "carpenter", "lakdi"
    ]
  },
  {
    trade: "AC / Cooler",
    filterVal: "Refrigerator Repair",
    phrases: [
      "fridge cooling", "ac gas", "ac repair", "cooler kharab", "deep freezer",
      "refrigerator", "fridge", "freezer", "cooler", "cooling", "gas refill",
      "compressor", "ac "
    ]
  },
  {
    trade: "Appliance Repair",
    filterVal: "Appliance repair",
    phrases: [
      "washing machine", "spin nahi", "drain nahi", "microwave", "inverter",
      "battery", "mixer", "juicer", "fan", "pankha", "tv", "led", "remote",
      "ro filter", "purifier", "machine kharab", "appliance"
    ]
  },
  {
    trade: "Painter",
    filterVal: "Painter",
    phrases: [
      "wall crack", "whitewash", "distemper", "paint", "putty", "damp",
      "seelan", "rang", "primer", "painting", "polish"
    ]
  },
  {
    trade: "Mason / Civil",
    filterVal: "Mason",
    phrases: [
      "tile toot", "roof leak", "marble", "plaster", "cement", "brick",
      "masonry", "tile", "roof", "chhat", "flooring", "mistri", "raj mistri"
    ]
  }
]);

const URGENT_PHRASES = Object.freeze([
  "aaj", "abhi", "urgent", "emergency", "turant", "spark", "short circuit",
  "pipe burst", "phat gaya", "phat", "dhuan", "smoke", "paani bhar",
  "flood", "shock", "jaldi", "immediately", "asap"
]);

function normalizeText(raw) {
  return String(raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function editDistanceAtMostOne(a, b) {
  if (a === b) return true;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1 || Math.min(la, lb) < 4) return false;
  let i = 0;
  let j = 0;
  let diffs = 0;
  while (i < la && j < lb) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else {
      diffs++;
      if (diffs > 1) return false;
      if (la > lb) i++;
      else if (lb > la) j++;
      else { i++; j++; }
    }
  }
  return diffs + (la - i) + (lb - j) <= 1;
}

/**
 * Matches a customer's Hinglish/English problem query to a JKFixHub trade.
 * Never hijacks direct worker-name searches when `workers` list is provided.
 *
 * @param {string} rawQuery
 * @param {Array<object>} [workers]
 * @returns {{ trade: string, filterVal: string, urgent: boolean, matchedPhrase: string, confidence: "high"|"medium", rateRangeHint: string } | null}
 */
export function matchProblemToTrade(rawQuery, workers = []) {
  const q = normalizeText(rawQuery);
  if (q.length < 3) return null;

  // Never hijack an exact/prefix worker name search
  if (Array.isArray(workers) && workers.length > 0) {
    const matchesWorkerName = workers.some((w) => {
      const wn = normalizeText(w?.name || "");
      return wn && (wn === q || wn.startsWith(q) || wn.split(" ").some((part) => part.length >= 3 && part === q));
    });
    if (matchesWorkerName) return null;
  }

  const paddedQ = ` ${q} `;
  const words = q.split(" ").filter((w) => w.length >= 3);

  let best = null;
  for (const rule of TRADE_RULES) {
    for (const phrase of rule.phrases) {
      const pNorm = normalizeText(phrase);
      if (!pNorm) continue;
      if (paddedQ.includes(` ${pNorm} `) || q.includes(pNorm)) {
        const isMulti = pNorm.includes(" ");
        const score = (isMulti ? 100 : 50) + pNorm.length;
        if (!best || score > best.score) {
          best = { rule, matchedPhrase: phrase.trim(), confidence: isMulti || pNorm.length >= 5 ? "high" : "medium", score };
        }
      } else if (!pNorm.includes(" ") && words.some((w) => editDistanceAtMostOne(w, pNorm))) {
        const score = 30 + pNorm.length;
        if (!best || score > best.score) {
          best = { rule, matchedPhrase: phrase.trim(), confidence: "medium", score };
        }
      }
    }
  }

  if (!best) return null;

  const urgent = URGENT_PHRASES.some((up) => paddedQ.includes(` ${normalizeText(up)} `) || q.includes(normalizeText(up)));
  const scope = urgent ? "visit" : "repair";
  const rateEst = getFairRateEstimate(best.rule.trade, scope);

  return {
    trade: best.rule.trade,
    filterVal: best.rule.filterVal,
    urgent,
    matchedPhrase: best.matchedPhrase,
    confidence: best.confidence,
    rateRangeHint: rateEst.label
  };
}
