// ============================================================================
// #FAIR_RATE — Local Shopian Fair-Rate Estimator (Pure Local Data, 0 Reads)
// ============================================================================

export const FAIR_RATE_SCOPES = Object.freeze([
  { id: "visit", label: "Quick Inspection / Visit" },
  { id: "repair", label: "Standard Repair" },
  { id: "install", label: "Full Installation / Setup" }
]);

export const FAIR_RATE_GUIDE = Object.freeze({
  Electrician: { filterVal: "Electrician", visit: [150, 250], repair: [250, 600], install: [500, 1500] },
  Plumber: { filterVal: "Plumbing", visit: [150, 250], repair: [300, 750], install: [600, 1800] },
  Carpenter: { filterVal: "Carpentry", visit: [200, 300], repair: [350, 900], install: [800, 2500] },
  Painter: { filterVal: "Painter", visit: [200, 300], repair: [500, 1500], install: [2000, 6500] },
  "Appliance Repair": { filterVal: "Appliance repair", visit: [200, 350], repair: [350, 950], install: [450, 1200] },
  "Geyser / Heater": { filterVal: "Heater Repair", visit: [200, 300], repair: [350, 900], install: [600, 1400] },
  "AC / Cooler": { filterVal: "Refrigerator Repair", visit: [250, 400], repair: [450, 1400], install: [1000, 2500] },
  "Mason / Civil": { filterVal: "Mason", visit: [200, 350], repair: [600, 1800], install: [1500, 5000] },
  "General Handyman": { filterVal: "General Handyman", visit: [150, 250], repair: [250, 700], install: [500, 1500] }
});

export function getFairRateEstimate(tradeName, scopeId = "repair") {
  const row = FAIR_RATE_GUIDE[tradeName] || FAIR_RATE_GUIDE.Electrician;
  const bounds = row[scopeId] || row.repair;
  return {
    trade: tradeName,
    filterVal: row.filterVal,
    scope: scopeId,
    min: bounds[0],
    max: bounds[1],
    label: `₹${bounds[0].toLocaleString("en-IN")} – ₹${bounds[1].toLocaleString("en-IN")}`
  };
}

export function buildFairRateEstimatorNode({ onFindWorkers } = {}) {
  const wrap = document.createElement("div");
  wrap.className = "fx-rate-estimator-card";

  const tradeGrp = document.createElement("div");
  tradeGrp.className = "field";
  const tLbl = document.createElement("label");
  tLbl.htmlFor = "fxRateTradeSelect";
  tLbl.textContent = "Service / Trade";
  const tradeSel = document.createElement("select");
  tradeSel.id = "fxRateTradeSelect";
  Object.keys(FAIR_RATE_GUIDE).forEach((name) => {
    const o = document.createElement("option");
    o.value = name;
    o.textContent = name;
    tradeSel.appendChild(o);
  });
  tradeGrp.append(tLbl, tradeSel);

  const scopeGrp = document.createElement("div");
  scopeGrp.className = "field";
  const sLbl = document.createElement("label");
  sLbl.htmlFor = "fxRateScopeSelect";
  sLbl.textContent = "Job Size";
  const scopeSel = document.createElement("select");
  scopeSel.id = "fxRateScopeSelect";
  FAIR_RATE_SCOPES.forEach((sc) => {
    const o = document.createElement("option");
    o.value = sc.id;
    o.textContent = sc.label;
    o.selected = sc.id === "repair";
    scopeSel.appendChild(o);
  });
  scopeGrp.append(sLbl, scopeSel);

  const outBox = document.createElement("div");
  outBox.className = "fx-rate-output";
  const outNum = document.createElement("div");
  outNum.className = "fx-rate-range-num";
  outNum.id = "fxRateRangeOutput";
  const outNote = document.createElement("p");
  outNote.className = "fx-rate-disclaimer";
  outNote.textContent = "Approx. Shopian guidance — final quote agreed directly with the worker.";
  outBox.append(outNum, outNote);

  const findBtn = document.createElement("button");
  findBtn.type = "button";
  findBtn.className = "button primary";
  findBtn.id = "fxRateFindWorkersBtn";

  const sync = () => {
    const est = getFairRateEstimate(tradeSel.value, scopeSel.value);
    outNum.textContent = est.label;
    findBtn.textContent = `Find ${est.trade} Workers →`;
  };

  tradeSel.addEventListener("change", sync);
  scopeSel.addEventListener("change", sync);
  findBtn.addEventListener("click", () => {
    const est = getFairRateEstimate(tradeSel.value, scopeSel.value);
    if (typeof onFindWorkers === "function") onFindWorkers(est.filterVal, est.trade);
  });

  sync();
  wrap.append(tradeGrp, scopeGrp, outBox, findBtn);
  return wrap;
}
