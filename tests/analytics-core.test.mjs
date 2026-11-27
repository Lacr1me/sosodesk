import test from "node:test";
import assert from "node:assert/strict";

import {
  GATE_THRESHOLDS,
  computeBasisBps,
  computeFundingApr,
  computeFundingCost,
  walkOrderbookVwap,
  computeAtr14,
  computePositionSizing,
  computeRegimeScore,
  computeOpportunityAndTradeability,
  evaluateRiskGate,
  buildRationale,
  repriceJournalEntry
} from "../public/js/analytics-core.js";

test("computeBasisBps computes basis points and rejects invalid inputs", () => {
  assert.equal(computeBasisBps(101, 100), 100);
  assert.equal(computeBasisBps(99.5, 100), -50);
  assert.equal(computeBasisBps(100, 0), null);
  assert.equal(computeBasisBps("bad", 100), null);
});

test("B-6: the basis gate compares the unrounded magnitude on either side of zero", () => {
  for (const [mark, expected, status] of [
    [100.3, 30, "pass"], [99.7, -30, "pass"],
    [100.30004, 30.004, "warn"], [99.69996, -30.004, "warn"]
  ]) {
    const basisBps = computeBasisBps(mark, 100);
    assert.equal(basisBps, expected);
    assert.equal(evaluateRiskGate({ ...goodGateInput(), basisBps }).checks.find((c) => c.id === "basis").status, status);
  }
});

test("computeFundingApr annualizes hourly decimal funding as a percentage", () => {
  assert.equal(computeFundingApr(0.0000125), 10.95);
  assert.equal(computeFundingApr(-0.0000125), -10.95);
  assert.equal(computeFundingApr("bad").toFixed(2), "n/a");
  assert.equal(computeFundingApr(0.01, 24), 24);
});

test("computeFundingCost applies long-pays / short-receives positive funding semantics", () => {
  const longCost = computeFundingCost(10000, 0.0000125, "long", 8);
  assert.equal(longCost.usd, -1);
  assert.equal(longCost.bps, -1);
  assert.equal(longCost.direction, "pay");

  const shortCost = computeFundingCost(10000, 0.0000125, "short", 8);
  assert.equal(shortCost.usd, 1);
  assert.equal(shortCost.bps, 1);
  assert.equal(shortCost.direction, "receive");

  const neutral = computeFundingCost(10000, 0, "short", 8);
  assert.equal(neutral.usd, 0);
  assert.equal(neutral.direction, "neutral");
});

test("walkOrderbookVwap walks a multi-level string book with exact quote weighting", () => {
  const asks = [["100", "2"], ["101", "3"], ["102", "10"]];
  const result = walkOrderbookVwap(asks, 300, 100);
  const expectedBase = 2 + 100 / 101;
  const expectedVwap = 300 / expectedBase;
  assert.ok(Math.abs(result.vwap - expectedVwap) < 1e-9);
  assert.ok(Math.abs(result.slippageBps - ((expectedVwap - 100) / 100) * 10000) < 1e-9);
  assert.equal(result.filledUsd, 300);
  assert.equal(result.unfilledUsd, 0);
  assert.equal(result.depthWithin1PctUsd, 503);
  assert.equal(result.sufficientDepth, false);
});

test("walkOrderbookVwap detects sufficient depth, partial fills, and empty books", () => {
  const asks = [[100, 2], [101, 3], [102, 10]];
  const deepSmallTicket = walkOrderbookVwap(asks, 50, 100);
  assert.equal(deepSmallTicket.unfilledUsd, 0);
  assert.equal(deepSmallTicket.sufficientDepth, true);

  const partial = walkOrderbookVwap(asks, 2000, 100);
  assert.equal(partial.filledUsd, 1523);
  assert.equal(partial.unfilledUsd, 477);
  assert.equal(partial.sufficientDepth, false);

  const empty = walkOrderbookVwap([], 100, 100);
  assert.equal(empty.vwap, null);
  assert.equal(empty.slippageBps, null);
  assert.equal(empty.filledUsd, 0);
  assert.equal(empty.unfilledUsd, 100);

  const invalid = walkOrderbookVwap([[0, 1], [-1, 2], [100, -1]], 100, 100);
  assert.equal(invalid.vwap, null);
  assert.equal(invalid.unfilledUsd, 100);
});

const atrCandlesAscending = [
  { t: 1, o: 10, h: 11, l: 9, c: 10 },
  { t: 2, o: 10, h: 12, l: 9.5, c: 11 },
  { t: 3, o: 11, h: 12.5, l: 10.5, c: 12 },
  { t: 4, o: 12, h: 13, l: 11, c: 12.5 }
];

test("computeAtr14 is order-invariant because it sorts ascending internally", () => {
  const newestFirst = atrCandlesAscending.slice().reverse();
  const a = computeAtr14(newestFirst, 3);
  const b = computeAtr14(atrCandlesAscending, 3);
  assert.ok(Math.abs(a.atr - (2.5 + 2 + 2) / 3) < 1e-12);
  assert.equal(a.atr, b.atr);
  assert.equal(a.candlesUsed, 4);
  assert.ok(Math.abs(a.atrPct - (((2.5 + 2 + 2) / 3) / 12.5) * 100) < 1e-12);
});

test("computeAtr14 handles insufficient candles safely", () => {
  assert.deepEqual(computeAtr14([], 14), { atr: null, atrPct: null, candlesUsed: 0 });
  assert.deepEqual(computeAtr14([{ t: 1, o: 1, h: 2, l: 1, c: 1.5 }], 14), { atr: null, atrPct: null, candlesUsed: 1 });
});

test("computePositionSizing calculates uncapped long stop, target, quantity and leverage", () => {
  const sizing = computePositionSizing({
    equityUsd: 10000,
    riskPct: 1,
    entryPrice: 100,
    atr: 2,
    stopAtrMultiple: 1.5,
    side: "long",
    targetR: 2
  });
  assert.equal(sizing.valid, true);
  assert.equal(sizing.maxLossUsd, 100);
  assert.equal(sizing.stopDistanceUsd, 3);
  assert.ok(Math.abs(sizing.baseQty - 100 / 3) < 1e-9);
  assert.ok(Math.abs(sizing.notionalUsd - (100 / 3) * 100) < 1e-7);
  assert.equal(sizing.stopPrice, 97);
  assert.equal(sizing.targetPrice, 106);
  assert.equal(sizing.cappedBy, "none");
});

test("computePositionSizing scales max loss when leverage or depth caps bind", () => {
  const leverageCapped = computePositionSizing({ equityUsd: 1000, riskPct: 10, entryPrice: 100, atr: 1, side: "short", maxLeverage: 5 });
  assert.equal(leverageCapped.notionalUsd, 5000);
  assert.equal(leverageCapped.cappedBy, "leverage");
  assert.equal(leverageCapped.leverage, 5);
  assert.equal(leverageCapped.maxLossUsd, 75);
  assert.equal(leverageCapped.stopPrice, 101.5);
  assert.equal(leverageCapped.targetPrice, 97);

  const depthCapped = computePositionSizing({ equityUsd: 1000, riskPct: 10, entryPrice: 100, atr: 1, side: "short", maxLeverage: 5, depthCapUsd: 1000 });
  assert.equal(depthCapped.notionalUsd, 1000);
  assert.equal(depthCapped.cappedBy, "depth");
  assert.equal(depthCapped.maxLossUsd, 15);
});

test("computePositionSizing rejects invalid input without NaN or Infinity", () => {
  const invalid = computePositionSizing({ equityUsd: 0, riskPct: 1, entryPrice: 100, atr: 2 });
  assert.equal(invalid.valid, false);
  assert.equal(invalid.reason, "invalid_equity");
  for (const value of Object.values(invalid)) {
    if (typeof value === "number") assert.ok(Number.isFinite(value));
  }
});

test("computeRegimeScore produces weighted clamped factors, label, and bias", () => {
  const regime = computeRegimeScore({
    etf5dNetInflowUsd: 100_000_000,
    fomcCutOrHoldBias: 80,
    nextHighImpactEventHours: 24,
    ssiAvg24hPct: 1
  });
  assert.equal(regime.factors.etfFlow, 60);
  assert.equal(regime.factors.fomcPath, 80);
  assert.equal(regime.factors.eventRisk, 50);
  assert.equal(regime.factors.ssiBreadth, 60);
  assert.equal(regime.score, 63);
  assert.equal(regime.label, "Constructive");
  assert.equal(regime.bias, "long");

  const defensive = computeRegimeScore({ etf5dNetInflowUsd: -500_000_000, fomcCutOrHoldBias: 0, nextHighImpactEventHours: 0, ssiAvg24hPct: -5 });
  assert.equal(defensive.score, 0);
  assert.equal(defensive.label, "Defensive");
  assert.equal(defensive.bias, "short");
});

test("computeOpportunityAndTradeability is deterministic, finite, and caps news weight", () => {
  const input = {
    changePct24h: -4,
    fundingApr: 12,
    basisBps: 12,
    openInterestUsd: 2_000_000,
    quoteVolume24hUsd: 8_000_000,
    regimeBias: "short",
    newsMentions: 10,
    ssiMomentumPct: -1,
    isSpot: false
  };
  const a = computeOpportunityAndTradeability(input);
  const b = computeOpportunityAndTradeability({ ...input, newsMentions: 100 });
  assert.deepEqual(a, b);
  assert.equal(a.suggestedSide, "short");
  assert.equal(a.depthTier, "Adequate");
  assert.equal(typeof a.tradeable, "boolean");
  for (const key of ["opportunityScore", "tradeabilityScore", "compositeScore"]) {
    assert.ok(Number.isFinite(a[key]));
    assert.ok(a[key] >= 0 && a[key] <= 100);
  }

  const thin = computeOpportunityAndTradeability({ ...input, quoteVolume24hUsd: 1000 });
  assert.equal(thin.depthTier, "Thin");
  assert.equal(thin.tradeable, false);
  assert.equal(thin.missReason, "insufficient liquidity");
});

function goodGateInput() {
  return {
    sizing: { valid: true, notionalUsd: 100, leverage: 1, riskPct: 1 },
    orderbookWalk: { sufficientDepth: true, depthWithin1PctUsd: 500, unfilledUsd: 0, slippageBps: 10 },
    fundingApr: 10,
    basisBps: 20,
    nextEvent: null,
    regime: { bias: "long" },
    side: "long",
    quoteAgeSec: 10
  };
}

test("evaluateRiskGate returns exactly 8 deterministic checks in order and can pass all", () => {
  const gate = evaluateRiskGate(goodGateInput());
  assert.deepEqual(gate.checks.map((c) => c.id), ["depth", "slippage", "funding", "basis", "eventWindow", "regimeAlign", "riskCap", "freshness"]);
  assert.equal(gate.checks.length, 8);
  assert.equal(gate.passCount, 8);
  assert.equal(gate.warnCount, 0);
  assert.equal(gate.failCount, 0);
  assert.equal(gate.staleBlocked, false);
  assert.equal(gate.requiresOverride, false);
});

test("evaluateRiskGate classifies warn bands for depth, slippage, funding, basis, event, and regime", () => {
  const input = goodGateInput();
  input.orderbookWalk = { sufficientDepth: false, depthWithin1PctUsd: 300, unfilledUsd: 0, slippageBps: 20 };
  input.fundingApr = 45;
  input.basisBps = 40;
  input.nextEvent = { name: "US Core PCE", hoursAway: 24 };
  input.regime = { bias: "short" };
  const gate = evaluateRiskGate(input);
  const statuses = Object.fromEntries(gate.checks.map((c) => [c.id, c.status]));
  assert.equal(statuses.depth, "warn");
  assert.equal(statuses.slippage, "warn");
  assert.equal(statuses.funding, "warn");
  assert.equal(statuses.basis, "warn");
  assert.equal(statuses.eventWindow, "warn");
  assert.equal(statuses.regimeAlign, "warn");
  assert.equal(gate.warnCount, 6);
  assert.equal(gate.requiresOverride, true);
});

test("evaluateRiskGate hard stale-blocks invalid or >60s quotes", () => {
  const stale = evaluateRiskGate({ ...goodGateInput(), quoteAgeSec: 61 });
  assert.equal(stale.checks.at(-1).status, "fail");
  assert.equal(stale.staleBlocked, true);
  assert.equal(stale.summaryLabel, "Blocked — stale quote");

  const invalid = evaluateRiskGate({ ...goodGateInput(), quoteAgeSec: Number.NaN });
  assert.equal(invalid.staleBlocked, true);
});

test("evaluateRiskGate fails thin/unfilled depth, missing slippage, and leverage/risk cap breaches", () => {
  const input = goodGateInput();
  input.orderbookWalk = { sufficientDepth: false, depthWithin1PctUsd: 100, unfilledUsd: 5, slippageBps: null };
  input.sizing = { valid: true, notionalUsd: 100, leverage: 6, riskPct: 3 };
  const gate = evaluateRiskGate(input);
  const statuses = Object.fromEntries(gate.checks.map((c) => [c.id, c.status]));
  assert.equal(statuses.depth, "fail");
  assert.equal(statuses.slippage, "fail");
  assert.equal(statuses.riskCap, "fail");
  assert.ok(gate.failCount >= 3);
});

test("buildRationale cites deterministic numbers and requires no LLM", () => {
  const text = buildRationale({
    symbol: "BTC-USD",
    side: "short",
    regime: { score: 63, label: "Constructive" },
    etf5dUsd: -142_800_000,
    sizing: { notionalUsd: 2000, leverage: 0.2, stopPrice: 61000, targetPrice: 57000, maxLossUsd: 100 },
    orderbookWalk: { slippageBps: 8.25, depthWithin1PctUsd: 25000 },
    fundingApr: 10.95,
    nextEvent: { name: "US Core PCE", hoursAway: 31.5 }
  });
  assert.match(text, /BTC-USD SHORT/);
  assert.match(text, /63\/100/);
  assert.match(text, /142\.80M/);
  assert.match(text, /8\.3 bps/);
  assert.match(text, /US Core PCE in 31\.5h/);
});

test("repriceJournalEntry computes long P&L, R, percent, and target/stop hits", () => {
  const entry = { side: "long", entryPrice: 100, baseQty: 2, notionalUsd: 200, stopPrice: 90, targetPrice: 120, maxLossUsd: 20 };
  const open = repriceJournalEntry(entry, 110);
  assert.equal(open.unrealizedPnlUsd, 20);
  assert.equal(open.unrealizedR, 1);
  assert.equal(open.unrealizedPct, 10);
  assert.equal(open.hitStatus, "open");
  assert.equal(repriceJournalEntry(entry, 120).hitStatus, "target_hit");
  assert.equal(repriceJournalEntry(entry, 89).hitStatus, "stop_hit");
});

test("repriceJournalEntry computes short P&L and hit states safely", () => {
  const entry = { side: "short", entryPrice: 100, baseQty: 2, notionalUsd: 200, stopPrice: 105, targetPrice: 90, maxLossUsd: 10 };
  const open = repriceJournalEntry(entry, 95);
  assert.equal(open.unrealizedPnlUsd, 10);
  assert.equal(open.unrealizedR, 1);
  assert.equal(open.hitStatus, "open");
  assert.equal(repriceJournalEntry(entry, 89).hitStatus, "target_hit");
  assert.equal(repriceJournalEntry(entry, 106).hitStatus, "stop_hit");
  assert.equal(repriceJournalEntry(entry, null).unrealizedPnlUsd, 0);
});

test("exported gate thresholds match the frozen contract", () => {
  assert.deepEqual(GATE_THRESHOLDS, {
    minDepthMultiple: 5,
    maxSlippageBps: 15,
    maxAbsFundingApr: 35,
    maxAbsBasisBps: 30,
    eventWindowHours: 48,
    maxLeverage: 5,
    maxRiskPct: 2,
    maxQuoteAgeSec: 60
  });
});

test("sizing preserves every UI failure code and never returns nonfinite numbers", () => {
  const input = { equityUsd: "10000", riskPct: 1, entryPrice: 100, atr: 2 };
  for (const [field, value, reason] of [
    ["equityUsd", "  ", "invalid_equity"], ["riskPct", false, "invalid_risk_pct"],
    ["entryPrice", Infinity, "invalid_entry_price"], ["atr", null, "invalid_atr"],
    ["stopAtrMultiple", [], "invalid_stop_multiple"], ["targetR", NaN, "invalid_target_r"],
    ["maxLeverage", -1, "invalid_leverage_cap"], ["depthCapUsd", -Infinity, "invalid_depth_cap"],
    ["depthCapUsd", 0, "zero_notional_after_caps"]
  ]) {
    const result = computePositionSizing({ ...input, [field]: value });
    assert.equal(result.valid, false, field);
    assert.equal(result.reason, reason);
    assert.equal(result.notionalUsd, 0);
    assert.ok(Object.values(result).every((v) => typeof v !== "number" || Number.isFinite(v)));
  }
  const tiny = computePositionSizing({ ...input, depthCapUsd: 1e-12 });
  assert.equal(tiny.valid, true);
  assert.equal(tiny.notionalUsd, 1e-12);
  assert.equal(tiny.baseQty, 1e-14);
  assert.ok(tiny.maxLossUsd > 0);
});

test("ATR uses a prior close for gaps and the most recent period, without sorting caller data", () => {
  const bars = Object.freeze([
    { t: 3, o: 151, h: 154, l: 150, c: 151 },
    { t: 1, o: 100, h: 103, l: 98, c: 100 },
    { t: 2, o: 145, h: 150, l: 143, c: 148 },
    { t: 4, o: 150, h: 140, l: 150, c: 150 }
  ]);
  assert.equal(computeAtr14(bars, 1).atr, 6);
  assert.equal(computeAtr14(bars, 2).atr, 28);
  assert.equal(computeAtr14(bars).candlesUsed, 3);
  assert.deepEqual(computeAtr14(bars), computeAtr14([...bars].reverse()));
});

test("funding and basis handle both carry signs and non-price or overflowing inputs", () => {
  assert.deepEqual(computeFundingCost(10000, -0.0000125, "long"), { usd: 1, bps: 1, direction: "receive" });
  assert.deepEqual(computeFundingCost(10000, -0.0000125, "short"), { usd: -1, bps: -1, direction: "pay" });
  assert.equal(computeFundingCost(100, 0.01, "short", -1).direction, "neutral");
  for (const bad of [null, "  ", [], {}, true, Infinity, -2, 0]) {
    assert.equal(computeBasisBps(bad, 100), null);
  }
  assert.equal(computeBasisBps(Number.MAX_VALUE, Number.MIN_VALUE), null);
  assert.equal(computeFundingApr(Number.MAX_VALUE).toFixed(2), "n/a");
});

test("book walk counts liquidity past the fill and cannot round a tiny partial fill into a pass", () => {
  const book = [[100, 1], [99, 4], [98.99, 5], [101, 1], [100, 0]];
  const result = walkOrderbookVwap(book, 100, 100);
  assert.equal(result.vwap, 100);
  assert.equal(result.depthWithin1PctUsd, 597);
  assert.equal(result.sufficientDepth, true);
  assert.equal(walkOrderbookVwap([[100, 1]], 100 + 1e-11, 100).unfilledUsd > 0, true);
});

test("risk gate thresholds are inclusive, but quote age is not rounded down", () => {
  const input = goodGateInput();
  Object.assign(input, { fundingApr: 35, basisBps: -30, quoteAgeSec: 60 });
  Object.assign(input.sizing, { leverage: 5, riskPct: 2 });
  input.orderbookWalk.slippageBps = 15;
  assert.equal(evaluateRiskGate(input).passCount, 8);
  for (const quoteAgeSec of [60.000001, -1, Infinity, " ", null, NaN]) {
    assert.equal(evaluateRiskGate({ ...input, quoteAgeSec }).summaryLabel, "Blocked — stale quote");
  }
  for (const [field, value, id, expected] of [
    ["basisBps", -60, "basis", "warn"], ["basisBps", 60.01, "basis", "fail"],
    ["fundingApr", 60, "funding", "warn"], ["fundingApr", 61, "funding", "fail"],
    ["fundingApr", -100, "funding", "pass"], ["nextEvent", { hoursAway: 48 }, "eventWindow", "warn"],
    ["nextEvent", { hoursAway: 48.01 }, "eventWindow", "pass"]
  ]) {
    assert.equal(evaluateRiskGate({ ...input, [field]: value }).checks.find((check) => check.id === id).status, expected);
  }
  input.orderbookWalk.depthWithin1PctUsd = 1;
  assert.equal(evaluateRiskGate(input).checks[0].status, "fail", "a stale sufficientDepth flag cannot grant a pass");
});

test("journal R uses sized stop risk when an older ticket has no maxLoss; spot never recommends short", () => {
  const short = { entryPrice: 20, quantity: 3, sizing: { side: "short", stopPrice: 22, targetPrice: 16 } };
  assert.deepEqual(repriceJournalEntry(short, 22), {
    liveMarkPrice: 22, unrealizedPnlUsd: -6, unrealizedR: -1, unrealizedPct: -10, hitStatus: "stop_hit"
  });
  assert.equal(repriceJournalEntry(short, 16).unrealizedR, 2);
  assert.equal(computeOpportunityAndTradeability({ isSpot: true, regimeBias: "short", changePct24h: -20 }).suggestedSide, "long");
  assert.doesNotMatch(buildRationale({ regime: { score: NaN }, sizing: { leverage: Infinity } }), /NaN|Infinity/);
});
