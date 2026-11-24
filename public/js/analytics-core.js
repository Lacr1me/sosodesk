/**
 * SoSoDesk — pure analytics engine.
 * Zero DOM dependencies; every exported helper is finite-number safe and runs
 * identically in browsers, Cloudflare Pages Functions, and Node.js tests.
 */

export const GATE_THRESHOLDS = Object.freeze({
  minDepthMultiple: 5,
  maxSlippageBps: 15,
  maxAbsFundingApr: 35,
  maxAbsBasisBps: 30,
  eventWindowHours: 48,
  maxLeverage: 5,
  maxRiskPct: 2,
  maxQuoteAgeSec: 60
});

function finite(value, fallback = null) {
  if (value === null || value === undefined || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function round(value, digits = 2) {
  if (!Number.isFinite(value)) return value;
  const scale = 10 ** digits;
  return Math.round((value + Number.EPSILON) * scale) / scale;
}

function cleanSmall(value, digits = 10) {
  if (!Number.isFinite(value)) return 0;
  const rounded = round(value, digits);
  return Math.abs(rounded) < 1e-10 ? 0 : rounded;
}

function formatUsd(value, signed = false) {
  const n = finite(value, 0);
  const sign = signed ? (n < 0 ? "-" : n > 0 ? "+" : "") : (n < 0 ? "-" : "");
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  return `${sign}$${abs.toFixed(2)}`;
}

function formatPrice(value) {
  const n = finite(value, 0);
  if (Math.abs(n) >= 1000) return `$${n.toLocaleString("en-US", { maximumFractionDigits: 1 })}`;
  if (Math.abs(n) >= 10) return `$${n.toFixed(2)}`;
  if (Math.abs(n) >= 1) return `$${n.toFixed(3)}`;
  return `$${n.toFixed(5)}`;
}

export function computeBasisBps(markPrice, indexPrice) {
  const mark = finite(markPrice);
  const index = finite(indexPrice);
  if (mark === null || index === null || index <= 0) return null;
  return round(((mark - index) / index) * 10000, 2);
}

export function computeFundingApr(fundingRateHourly, periodsPerYear = 8760) {
  const rate = finite(fundingRateHourly, 0);
  const periods = finite(periodsPerYear, 0);
  if (!Number.isFinite(rate) || !Number.isFinite(periods)) return 0;
  return rate * periods * 100;
}

export function computeFundingCost(notionalUsd, fundingRateHourly, side, hours = 8) {
  const notional = finite(notionalUsd, 0);
  const rate = finite(fundingRateHourly, 0);
  const hrs = finite(hours, 0);
  const normalizedSide = String(side || "").toLowerCase() === "short" ? "short" : "long";
  let usd = 0;
  if (notional > 0 && hrs !== 0 && rate !== 0) {
    usd = notional * rate * hrs * (normalizedSide === "short" ? 1 : -1);
  }
  usd = cleanSmall(usd, 12);
  const bps = notional > 0 ? cleanSmall((usd / notional) * 10000, 12) : 0;
  const direction = usd < 0 ? "pay" : usd > 0 ? "receive" : "neutral";
  return { usd, bps, direction };
}

function parseLevel(level) {
  if (!Array.isArray(level) || level.length < 2) return null;
  const price = finite(level[0]);
  const qty = finite(level[1]);
  if (price === null || qty === null || price <= 0 || qty <= 0) return null;
  return { price, qty, quoteUsd: price * qty };
}

export function walkOrderbookVwap(levels, notionalUsd, midPrice) {
  const target = finite(notionalUsd, 0);
  const mid = finite(midPrice, 0);
  const parsed = Array.isArray(levels) ? levels.map(parseLevel).filter(Boolean) : [];

  let depthWithin1PctUsd = 0;
  if (mid > 0) {
    for (const level of parsed) {
      if (Math.abs(level.price - mid) / mid <= 0.01) depthWithin1PctUsd += level.quoteUsd;
    }
  }
  depthWithin1PctUsd = cleanSmall(depthWithin1PctUsd, 10);

  if (!(target > 0) || parsed.length === 0) {
    return {
      vwap: null,
      slippageBps: null,
      filledUsd: 0,
      unfilledUsd: target > 0 ? cleanSmall(target, 10) : 0,
      depthWithin1PctUsd,
      sufficientDepth: false
    };
  }

  let remaining = target;
  let totalQuote = 0;
  let totalBase = 0;

  for (const level of parsed) {
    if (remaining <= 0) break;
    const quoteConsumed = Math.min(level.quoteUsd, remaining);
    const baseConsumed = quoteConsumed / level.price;
    totalQuote += quoteConsumed;
    totalBase += baseConsumed;
    remaining -= quoteConsumed;
    if (Math.abs(remaining) < 1e-9) remaining = 0;
  }

  const filledUsd = cleanSmall(totalQuote, 10);
  const unfilledUsd = cleanSmall(Math.max(0, target - totalQuote), 10);
  const vwap = totalBase > 0 ? totalQuote / totalBase : null;
  const slippageBps = mid > 0 && vwap !== null ? Math.abs(vwap - mid) / mid * 10000 : null;

  return {
    vwap,
    slippageBps,
    filledUsd,
    unfilledUsd,
    depthWithin1PctUsd,
    sufficientDepth: unfilledUsd === 0 && depthWithin1PctUsd >= target * GATE_THRESHOLDS.minDepthMultiple
  };
}

function normalizeCandle(candle) {
  if (!candle || typeof candle !== "object") return null;
  const t = finite(candle.t);
  const o = finite(candle.o);
  const h = finite(candle.h);
  const l = finite(candle.l);
  const c = finite(candle.c);
  if ([t, o, h, l, c].some((v) => v === null) || h < l) return null;
  return { t, o, h, l, c };
}

export function computeAtr14(klines, period = 14) {
  const candles = (Array.isArray(klines) ? klines : [])
    .map(normalizeCandle)
    .filter(Boolean)
    .sort((a, b) => a.t - b.t);
  const p = Math.max(1, Math.floor(finite(period, 14) || 14));

  if (candles.length < 2) return { atr: null, atrPct: null, candlesUsed: candles.length };

  const trueRanges = [];
  for (let i = 1; i < candles.length; i += 1) {
    const current = candles[i];
    const previousClose = candles[i - 1].c;
    trueRanges.push(Math.max(
      current.h - current.l,
      Math.abs(current.h - previousClose),
      Math.abs(current.l - previousClose)
    ));
  }

  const used = trueRanges.slice(-p);
  const atr = used.reduce((sum, value) => sum + value, 0) / used.length;
  const lastClose = candles[candles.length - 1].c;
  return {
    atr,
    atrPct: lastClose > 0 ? (atr / lastClose) * 100 : null,
    candlesUsed: candles.length
  };
}

function invalidSizing(side, reason, equityUsd = 0, riskPct = 0) {
  return {
    valid: false,
    reason,
    side,
    equityUsd: finite(equityUsd, 0) || 0,
    riskPct: finite(riskPct, 0) || 0,
    maxLossUsd: 0,
    stopDistanceUsd: 0,
    stopDistancePct: 0,
    stopPrice: 0,
    targetPrice: 0,
    rawNotionalUsd: 0,
    notionalUsd: 0,
    baseQty: 0,
    leverage: 0,
    cappedBy: "none"
  };
}

export function computePositionSizing({
  equityUsd,
  riskPct,
  entryPrice,
  atr,
  stopAtrMultiple = 1.5,
  side = "short",
  targetR = 2.0,
  maxLeverage = 5,
  depthCapUsd = Infinity
} = {}) {
  const normalizedSide = String(side || "short").toLowerCase() === "long" ? "long" : "short";
  const equity = finite(equityUsd);
  const risk = finite(riskPct);
  const entry = finite(entryPrice);
  const atrValue = finite(atr);
  const atrMultiple = finite(stopAtrMultiple);
  const rMultiple = finite(targetR);
  const leverageCapMultiple = finite(maxLeverage);
  const depthCap = depthCapUsd === Infinity ? Infinity : finite(depthCapUsd);

  if (equity === null || equity <= 0) return invalidSizing(normalizedSide, "invalid_equity", equityUsd, riskPct);
  if (risk === null || risk <= 0) return invalidSizing(normalizedSide, "invalid_risk_pct", equity, riskPct);
  if (entry === null || entry <= 0) return invalidSizing(normalizedSide, "invalid_entry_price", equity, risk);
  if (atrValue === null || atrValue <= 0) return invalidSizing(normalizedSide, "invalid_atr", equity, risk);
  if (atrMultiple === null || atrMultiple <= 0) return invalidSizing(normalizedSide, "invalid_stop_multiple", equity, risk);
  if (rMultiple === null || rMultiple <= 0) return invalidSizing(normalizedSide, "invalid_target_r", equity, risk);
  if (leverageCapMultiple === null || leverageCapMultiple <= 0) return invalidSizing(normalizedSide, "invalid_leverage_cap", equity, risk);
  if (depthCap === null || depthCap < 0) return invalidSizing(normalizedSide, "invalid_depth_cap", equity, risk);

  const initialMaxLossUsd = equity * (risk / 100);
  const stopDistanceUsd = atrValue * atrMultiple;
  const initialBaseQty = initialMaxLossUsd / stopDistanceUsd;
  const rawNotionalUsd = initialBaseQty * entry;
  const leverageCapUsd = equity * leverageCapMultiple;

  let notionalUsd = rawNotionalUsd;
  let cappedBy = "none";
  if (leverageCapUsd < notionalUsd - 1e-10) {
    notionalUsd = leverageCapUsd;
    cappedBy = "leverage";
  }
  if (depthCap < notionalUsd - 1e-10) {
    notionalUsd = depthCap;
    cappedBy = "depth";
  }
  notionalUsd = Math.max(0, notionalUsd);

  const baseQty = entry > 0 ? notionalUsd / entry : 0;
  const leverage = equity > 0 ? notionalUsd / equity : 0;
  const maxLossUsd = baseQty * stopDistanceUsd;
  const stopDistancePct = entry > 0 ? (stopDistanceUsd / entry) * 100 : 0;
  const stopPrice = normalizedSide === "long" ? entry - stopDistanceUsd : entry + stopDistanceUsd;
  const targetPrice = normalizedSide === "long"
    ? entry + stopDistanceUsd * rMultiple
    : entry - stopDistanceUsd * rMultiple;

  return {
    valid: notionalUsd > 0 && baseQty > 0,
    reason: notionalUsd > 0 && baseQty > 0 ? null : "zero_notional_after_caps",
    side: normalizedSide,
    equityUsd: equity,
    riskPct: risk,
    maxLossUsd: cleanSmall(maxLossUsd, 10),
    stopDistanceUsd,
    stopDistancePct,
    stopPrice,
    targetPrice,
    rawNotionalUsd,
    notionalUsd: cleanSmall(notionalUsd, 10),
    baseQty: cleanSmall(baseQty, 12),
    leverage: cleanSmall(leverage, 12),
    cappedBy
  };
}

export function computeRegimeScore({
  etf5dNetInflowUsd,
  fomcCutOrHoldBias,
  nextHighImpactEventHours,
  ssiAvg24hPct
} = {}) {
  const etfFlow = clamp(50 + (finite(etf5dNetInflowUsd, 0) || 0) / 1e7, 0, 100);
  const fomcPath = clamp(finite(fomcCutOrHoldBias, 50) ?? 50, 0, 100);
  const hours = finite(nextHighImpactEventHours);
  const eventRisk = hours === null ? 100 : clamp((hours / GATE_THRESHOLDS.eventWindowHours) * 100, 0, 100);
  const ssiBreadth = clamp(50 + (finite(ssiAvg24hPct, 0) || 0) * 10, 0, 100);

  const weighted = 0.35 * etfFlow + 0.25 * fomcPath + 0.20 * eventRisk + 0.20 * ssiBreadth;
  const score = clamp(Math.round(weighted), 0, 100);
  const label = score >= 70 ? "Risk-On" : score >= 55 ? "Constructive" : score >= 40 ? "Neutral-Defensive" : "Defensive";
  const bias = score >= 55 ? "long" : score < 40 ? "short" : "neutral";

  return {
    score,
    label,
    bias,
    factors: {
      etfFlow: round(etfFlow, 2),
      fomcPath: round(fomcPath, 2),
      eventRisk: round(eventRisk, 2),
      ssiBreadth: round(ssiBreadth, 2)
    }
  };
}

function logScaleScore(value, floor, ceiling) {
  const v = finite(value, 0) || 0;
  if (v <= 0) return 0;
  const minLog = Math.log10(floor);
  const maxLog = Math.log10(ceiling);
  return clamp(((Math.log10(v) - minLog) / (maxLog - minLog)) * 100, 0, 100);
}

function depthTierForVolume(volumeUsd) {
  const volume = finite(volumeUsd, 0) || 0;
  if (volume >= 25_000_000) return "Deep";
  if (volume >= 5_000_000) return "Adequate";
  if (volume >= 1_000_000) return "Moderate";
  if (volume >= 100_000) return "Watch";
  return "Thin";
}

export function computeOpportunityAndTradeability({
  changePct24h,
  fundingApr,
  basisBps,
  openInterestUsd,
  quoteVolume24hUsd,
  regimeBias,
  newsMentions = 0,
  ssiMomentumPct = 0,
  isSpot = false
} = {}) {
  const change = clamp(finite(changePct24h, 0) || 0, -25, 25);
  const ssiMomentum = clamp(finite(ssiMomentumPct, 0) || 0, -25, 25);
  const funding = finite(fundingApr, 0) || 0;
  const basis = finite(basisBps, 0) || 0;
  const openInterest = finite(openInterestUsd, 0) || 0;
  const quoteVolume = finite(quoteVolume24hUsd, 0) || 0;
  const mentions = clamp(Math.floor(finite(newsMentions, 0) || 0), 0, 10);
  const bias = ["long", "short", "neutral"].includes(regimeBias) ? regimeBias : "neutral";

  const directionalMomentum = change * 0.7 + ssiMomentum * 0.3;
  const suggestedSide = directionalMomentum < -0.15 ? "short" : directionalMomentum > 0.15 ? "long" : (bias === "short" ? "short" : "long");
  const momentumDirection = directionalMomentum < -0.15 ? "short" : directionalMomentum > 0.15 ? "long" : suggestedSide;
  const alignedWithRegime = bias === "neutral" || momentumDirection === bias;

  const momentumComponent = clamp(Math.abs(directionalMomentum) / 8, 0, 1) * 42;
  const ssiComponent = clamp(Math.abs(ssiMomentum) / 6, 0, 1) * 12;
  const newsComponent = mentions;
  const participationComponent = logScaleScore(Math.max(openInterest, quoteVolume / 4), 10_000, 25_000_000) * 0.18;
  const alignmentAdjustment = alignedWithRegime ? 8 : -8;
  const crowdingPenalty = isSpot
    ? clamp(Math.abs(basis) / 8, 0, 10)
    : clamp(Math.abs(funding) / 5, 0, 16) + clamp(Math.abs(basis) / 8, 0, 10);

  const opportunityScore = clamp(Math.round(
    25 + momentumComponent + ssiComponent + newsComponent + participationComponent + alignmentAdjustment - crowdingPenalty
  ), 0, 100);

  const volumeScore = logScaleScore(quoteVolume, 10_000, 50_000_000);
  const oiScore = isSpot ? 55 : logScaleScore(openInterest, 10_000, 25_000_000);
  const tradeabilityPenalty = isSpot
    ? clamp(Math.abs(basis) / 10, 0, 8)
    : clamp(Math.abs(funding) / 4, 0, 20) + clamp(Math.abs(basis) / 5, 0, 12);
  const tradeabilityScore = clamp(Math.round(volumeScore * 0.68 + oiScore * 0.22 + 10 - tradeabilityPenalty), 0, 100);
  const compositeScore = clamp(Math.round(opportunityScore * 0.55 + tradeabilityScore * 0.45), 0, 100);
  const depthTier = depthTierForVolume(quoteVolume);

  let missReason = null;
  if (depthTier === "Thin") missReason = "insufficient liquidity";
  else if (tradeabilityScore < 45) missReason = "weak tradeability";
  else if (opportunityScore < 40) missReason = "no clear opportunity";
  else if (!isSpot && Math.abs(funding) > 60) missReason = "crowded funding positioning";
  const tradeable = missReason === null;

  return {
    opportunityScore,
    tradeabilityScore,
    compositeScore,
    suggestedSide,
    depthTier,
    tradeable,
    missReason
  };
}

function check(id, label, status, valueText, detail) {
  return { id, label, status, valueText, detail };
}

function formatPct(value, digits = 2) {
  const n = finite(value);
  return n === null ? "n/a" : `${n.toFixed(digits)}%`;
}

function formatBps(value, digits = 1) {
  const n = finite(value);
  return n === null ? "n/a" : `${n.toFixed(digits)} bps`;
}

export function evaluateRiskGate({
  sizing,
  orderbookWalk,
  fundingApr,
  basisBps,
  nextEvent,
  regime,
  side,
  quoteAgeSec
} = {}) {
  const normalizedSide = String(side || sizing?.side || "short").toLowerCase() === "long" ? "long" : "short";
  const checks = [];

  const notional = finite(sizing?.notionalUsd, 0) || 0;
  const depthUsd = finite(orderbookWalk?.depthWithin1PctUsd, 0) || 0;
  const unfilledUsd = finite(orderbookWalk?.unfilledUsd, 0) || 0;
  const depthMultiple = notional > 0 ? depthUsd / notional : 0;
  let depthStatus = "fail";
  if (orderbookWalk?.sufficientDepth === true && unfilledUsd === 0) depthStatus = "pass";
  else if (unfilledUsd === 0 && depthMultiple >= 2) depthStatus = "warn";
  checks.push(check(
    "depth",
    "Orderbook depth",
    depthStatus,
    `${depthMultiple.toFixed(2)}x within 1%`,
    depthStatus === "pass"
      ? `Depth is at least ${GATE_THRESHOLDS.minDepthMultiple}x ticket notional and the book walk fills completely.`
      : unfilledUsd > 0
        ? `Book walk leaves ${formatUsd(unfilledUsd)} unfilled at the requested notional.`
        : `Depth within 1% is ${formatUsd(depthUsd)} versus ${formatUsd(notional)} ticket notional.`
  ));

  const slippage = finite(orderbookWalk?.slippageBps);
  const slippageStatus = slippage === null ? "fail" : slippage <= GATE_THRESHOLDS.maxSlippageBps ? "pass" : slippage <= 25 ? "warn" : "fail";
  checks.push(check(
    "slippage",
    "VWAP slippage",
    slippageStatus,
    formatBps(slippage),
    slippage === null ? "No executable VWAP could be computed from the current book." : `Projected VWAP impact versus mid is ${formatBps(slippage)}.`
  ));

  const funding = finite(fundingApr);
  const adverseFunding = funding === null ? null : (normalizedSide === "long" ? funding : -funding);
  const fundingStatus = adverseFunding === null
    ? "fail"
    : adverseFunding <= GATE_THRESHOLDS.maxAbsFundingApr
      ? "pass"
      : adverseFunding <= 60
        ? "warn"
        : "fail";
  checks.push(check(
    "funding",
    "Funding carry",
    fundingStatus,
    funding === null ? "n/a" : `${funding >= 0 ? "+" : ""}${funding.toFixed(2)}% APR`,
    adverseFunding !== null && adverseFunding <= 0
      ? "Current funding is received rather than paid for this side."
      : `Adverse annualized funding for a ${normalizedSide} is ${formatPct(adverseFunding)}.`
  ));

  const basis = finite(basisBps);
  const absBasis = basis === null ? null : Math.abs(basis);
  const basisStatus = absBasis === null ? "fail" : absBasis <= GATE_THRESHOLDS.maxAbsBasisBps ? "pass" : absBasis <= 60 ? "warn" : "fail";
  checks.push(check(
    "basis",
    "Mark/index basis",
    basisStatus,
    formatBps(basis),
    absBasis === null ? "Basis is unavailable because mark or index price is missing." : `Absolute mark/index dislocation is ${formatBps(absBasis)}.`
  ));

  const eventHours = finite(nextEvent?.hoursAway);
  const eventStatus = eventHours !== null && eventHours <= GATE_THRESHOLDS.eventWindowHours ? "warn" : "pass";
  checks.push(check(
    "eventWindow",
    "Macro event window",
    eventStatus,
    eventHours === null ? "none inside 48h" : `${eventHours.toFixed(1)}h`,
    eventStatus === "warn"
      ? `${nextEvent?.name || "High-impact macro event"} is inside the ${GATE_THRESHOLDS.eventWindowHours}h caution window.`
      : "No high-impact macro event is inside the 48h caution window."
  ));

  const regimeBias = regime?.bias === "long" || regime?.bias === "short" || regime?.bias === "neutral" ? regime.bias : "neutral";
  const aligned = regimeBias === "neutral" || normalizedSide === regimeBias;
  checks.push(check(
    "regimeAlign",
    "Regime alignment",
    aligned ? "pass" : "warn",
    `${normalizedSide} vs ${regimeBias}`,
    aligned ? "Trade direction is aligned with, or neutral to, the current regime." : "Trade direction is counter to the current regime bias."
  ));

  const leverage = finite(sizing?.leverage, Infinity);
  const riskPct = finite(sizing?.riskPct, Infinity);
  const riskPass = sizing?.valid === true && leverage <= GATE_THRESHOLDS.maxLeverage && riskPct <= GATE_THRESHOLDS.maxRiskPct;
  checks.push(check(
    "riskCap",
    "Leverage & risk cap",
    riskPass ? "pass" : "fail",
    `${Number.isFinite(leverage) ? leverage.toFixed(2) : "n/a"}x · ${Number.isFinite(riskPct) ? riskPct.toFixed(2) : "n/a"}%`,
    riskPass
      ? `Leverage is within ${GATE_THRESHOLDS.maxLeverage}x and risk is within ${GATE_THRESHOLDS.maxRiskPct}% of equity.`
      : "Sizing is invalid or exceeds leverage/risk-per-trade caps."
  ));

  const quoteAge = finite(quoteAgeSec);
  const fresh = quoteAge !== null && quoteAge >= 0 && quoteAge <= GATE_THRESHOLDS.maxQuoteAgeSec;
  const staleBlocked = !fresh;
  checks.push(check(
    "freshness",
    "Quote freshness",
    fresh ? "pass" : "fail",
    quoteAge === null ? "invalid" : `${quoteAge.toFixed(0)}s old`,
    fresh ? "Quotes are inside the 60s freshness limit." : "Quotes are stale or unavailable; ticket confirmation is hard-blocked."
  ));

  const passCount = checks.filter((item) => item.status === "pass").length;
  const warnCount = checks.filter((item) => item.status === "warn").length;
  const failCount = checks.filter((item) => item.status === "fail").length;
  const requiresOverride = warnCount > 0 || failCount > 0;
  const summaryLabel = staleBlocked
    ? "Blocked — stale quote"
    : failCount > 0
      ? "Fail — override required"
      : warnCount > 0
        ? "Pass with warnings"
        : "Pass — all checks clear";

  return { checks, passCount, warnCount, failCount, staleBlocked, requiresOverride, summaryLabel };
}

export function buildRationale({
  symbol,
  side,
  regime,
  etf5dUsd,
  sizing,
  orderbookWalk,
  fundingApr,
  nextEvent
} = {}) {
  const normalizedSide = String(side || sizing?.side || "short").toUpperCase();
  const eventText = nextEvent && finite(nextEvent.hoursAway) !== null
    ? `${nextEvent.name || "high-impact macro event"} in ${Number(nextEvent.hoursAway).toFixed(1)}h`
    : "no high-impact event inside 48h";
  const slippageText = finite(orderbookWalk?.slippageBps) !== null ? `${Number(orderbookWalk.slippageBps).toFixed(1)} bps` : "unavailable";
  const depthText = formatUsd(orderbookWalk?.depthWithin1PctUsd || 0);
  const fundingText = finite(fundingApr) !== null ? `${Number(fundingApr) >= 0 ? "+" : ""}${Number(fundingApr).toFixed(2)}% APR` : "funding unavailable";

  return `${symbol || "Asset"} ${normalizedSide}: regime ${regime?.score ?? "n/a"}/100 (${regime?.label || "unknown"}) with US BTC ETF 5-day net flow ${formatUsd(etf5dUsd || 0, true)}. ATR sizing uses ${formatUsd(sizing?.notionalUsd || 0)} notional (${Number(sizing?.leverage || 0).toFixed(2)}x), stop ${formatPrice(sizing?.stopPrice || 0)}, target ${formatPrice(sizing?.targetPrice || 0)}, and max loss ${formatUsd(sizing?.maxLossUsd || 0)}. Orderbook walk slippage is ${slippageText} with ${depthText} depth within 1%; funding is ${fundingText}. Macro overlay: ${eventText}.`;
}

export function repriceJournalEntry(entry, liveMarkPrice) {
  const mark = finite(liveMarkPrice);
  const side = String(entry?.side || entry?.sizing?.side || "long").toLowerCase() === "short" ? "short" : "long";
  const entryPrice = finite(entry?.entryPrice);
  const qty = finite(entry?.baseQty ?? entry?.quantity ?? entry?.sizing?.baseQty, 0) || 0;
  const stopPrice = finite(entry?.stopPrice ?? entry?.sizing?.stopPrice);
  const targetPrice = finite(entry?.targetPrice ?? entry?.sizing?.targetPrice);
  const notional = finite(entry?.notionalUsd ?? entry?.sizing?.notionalUsd, entryPrice !== null ? Math.abs(entryPrice * qty) : 0) || 0;

  if (mark === null || mark <= 0 || entryPrice === null || entryPrice <= 0 || qty <= 0) {
    return { liveMarkPrice: mark, unrealizedPnlUsd: 0, unrealizedR: 0, unrealizedPct: 0, hitStatus: "open" };
  }

  const unrealizedPnlUsd = cleanSmall((side === "long" ? mark - entryPrice : entryPrice - mark) * qty, 10);
  const unrealizedPct = notional > 0 ? (unrealizedPnlUsd / notional) * 100 : 0;
  const stopDistanceRisk = stopPrice !== null ? Math.abs(entryPrice - stopPrice) * qty : 0;
  const maxLoss = Math.abs(finite(entry?.maxLossUsd ?? entry?.sizing?.maxLossUsd, stopDistanceRisk) || 0);
  const unrealizedR = maxLoss > 0 ? unrealizedPnlUsd / maxLoss : 0;

  let hitStatus = "open";
  if (side === "long") {
    if (stopPrice !== null && mark <= stopPrice) hitStatus = "stop_hit";
    else if (targetPrice !== null && mark >= targetPrice) hitStatus = "target_hit";
  } else {
    if (stopPrice !== null && mark >= stopPrice) hitStatus = "stop_hit";
    else if (targetPrice !== null && mark <= targetPrice) hitStatus = "target_hit";
  }

  return {
    liveMarkPrice: mark,
    unrealizedPnlUsd,
    unrealizedR: cleanSmall(unrealizedR, 10),
    unrealizedPct: cleanSmall(unrealizedPct, 10),
    hitStatus
  };
}
