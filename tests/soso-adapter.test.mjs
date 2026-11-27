import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { fetchDeskIntelligence, fetchHealth, fetchIndexConstituents, normalizeFomc, normalizeMacroEvents } from "../public/js/data/soso.js";
import { evaluateRiskGate } from "../public/js/analytics-core.js";
import symbolMap, { lookupSymbolMeta, SYMBOL_MAP } from "../public/js/data/symbol-map.js";
import { SOSO_SNAPSHOT, SOSO_SNAPSHOT_GENERATED_AT } from "../functions/_lib/soso-snapshot.js";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test("fetchIndexConstituents fetches sector holdings on demand and normalizes slugs to tickers", async () => {
  const seenUrls = [];
  globalThis.fetch = async (url) => {
    seenUrls.push(String(url));
    return new Response(JSON.stringify({
      ok: true,
      mode: "live",
      endpoint: "/openapi/v1/indices/ssiai/constituents",
      fetchedAt: "2026-11-25T00:00:00.000Z",
      ttlSec: 600,
      data: [
        { currency_id: "1", symbol: "fetch-ai", weight: 0.054 },
        { currency_id: "2", symbol: "bittensor", weight: 0.323 },
        { currency_id: "3", symbol: "worldcoin", weight: 0.203 },
        { currency_id: "4", symbol: "venice-token", weight: 0.121 }
      ]
    }), { status: 200, headers: { "content-type": "application/json" } });
  };

  const res = await fetchIndexConstituents("ssiai");
  assert.equal(seenUrls[0], "/api/soso/indices/ssiai/constituents");
  assert.equal(res.ticker, "ssiai");
  assert.equal(res.provenance.mode, "live");
  // Sorted descending by weight with slugs normalized to trading tickers
  assert.deepEqual(
    res.constituents.map((c) => [c.symbol, Number(c.weightPct.toFixed(1))]),
    [["TAO", 32.3], ["WLD", 20.3], ["VVV", 12.1], ["FET", 5.4]]
  );
});

test("fetchIndexConstituents rejects invalid sector tickers before issuing fetch", async () => {
  let called = false;
  globalThis.fetch = async () => { called = true; throw new Error("should not run"); };
  const res = await fetchIndexConstituents("../bad");
  assert.equal(called, false);
  assert.deepEqual(res.constituents, []);
});

function envelope(path, data, mode = "live") {
  return Response.json({ ok: true, mode, endpoint: `/openapi/v1/${path}`, data, ttlSec: 600, fetchedAt: SOSO_SNAPSHOT_GENERATED_AT });
}

test("B-7: a likely hike is not a hold; without a current target only the forecast is known", () => {
  const forecast = {
    rate_ranges: ["375-400", "325-350", "350-375"],
    meetings: [{ meeting_date: "2026-12-09", probabilities: ["70", "10", "20"] }]
  };
  for (const key of ["current_rate_range", "current_range", "current_target_range"]) {
    const result = normalizeFomc({ ...forecast, [key]: "350 \u2013 375" });
    assert.deepEqual([result.holdOddsPct, result.cutOddsPct, result.hikeOddsPct, result.biasScore], [20, 10, 70, 30]);
    assert.equal(result.likeliestRange, "375-400");
    assert.equal(result.likeliestOddsPct, 70);
  }
  const unknown = normalizeFomc(forecast);
  assert.deepEqual([unknown.holdOddsPct, unknown.cutOddsPct, unknown.hikeOddsPct, unknown.biasScore], [null, null, null, 50]);
  assert.deepEqual([unknown.likeliestRange, unknown.likeliestOddsPct], ["375-400", 70]);
});

test("B-8: date-only caution runs from 48h before UTC midnight through the event day; timed releases stay exact", () => {
  const check = (nextEvent) => evaluateRiskGate({ nextEvent }).checks.find((c) => c.id === "eventWindow").status;
  const { nextHighImpactEvent } = normalizeMacroEvents(SOSO_SNAPSHOT["macro/events"], Date.parse("2026-12-09T14:00:00Z"));
  assert.equal(nextHighImpactEvent.name, "FOMC Interest Rate Decision");
  const end = Date.parse("2026-12-09T23:59:59Z");
  assert.equal(nextHighImpactEvent.timestampUtc, end);
  assert.equal(nextHighImpactEvent.hoursAway, 0);
  assert.equal(check(nextHighImpactEvent), "warn");

  const day = { date: "2026-12-09", events: ["FOMC Interest Rate Decision"] };
  for (const [now, hours, status] of [
    ["2026-12-06T23:59:59.999Z", (48 * 3_600_000 + 1) / 3_600_000, "pass"],
    ["2026-12-07T00:00:00Z", 48, "warn"],
    ["2026-12-07T21:00:00Z", 27, "warn"],
    ["2026-12-09T00:00:00Z", 0, "warn"],
    ["2026-12-09T14:00:00Z", 0, "warn"],
    ["2026-12-09T23:59:59Z", 0, "warn"]
  ]) {
    const event = normalizeMacroEvents([day], Date.parse(now)).nextHighImpactEvent;
    assert.equal(event.timestampUtc, end);
    assert.equal(event.hoursAway, hours, now);
    assert.equal(check(event), status, now);
  }
  const past = normalizeMacroEvents([day], Date.parse("2026-12-10T00:00:00Z"));
  assert.equal(past.events[0].hoursAway, -1 / 3600);
  assert.equal(past.nextHighImpactEvent, null);
  assert.equal(check(past.nextHighImpactEvent), "pass");

  const release = Date.parse("2026-12-09T19:00:00Z");
  for (const timed of [
    { ...day, events: [{ name: "FOMC decision", time: "19:00Z" }] },
    { ...day, time: "19:00" },
    { ...day, date: "2026-12-09T14:00:00-05:00" }
  ]) {
    for (const [delta, status] of [[-1, "warn"], [0, "warn"], [1, "pass"]]) {
      const until = 48 * 3_600_000 + delta;
      const event = normalizeMacroEvents([timed], release - until).nextHighImpactEvent;
      assert.equal(event.timestampUtc, release);
      assert.equal(event.hoursAway, until / 3_600_000);
      assert.equal(check(event), status);
    }
  }
  const mixed = normalizeMacroEvents([{ ...day, time: "19:00" }, day], Date.parse("2026-12-07T00:00:00Z"));
  assert.equal(check(mixed.nextHighImpactEvent), "warn", "a later timed release must not mask date-only caution");
});

test("invalid identifiers never trigger either the proxy or the static fallback", async () => {
  const calls = [];
  globalThis.fetch = async (...args) => { calls.push(args); throw new Error("unreachable"); };
  for (const ticker of [null, {}, ["ssiai"], "x", "x".repeat(25), "SSIai", "ssiai ", " news", "other/sector", "%61i", "x\0x"]) {
    const result = await fetchIndexConstituents(ticker, "demo-credential");
    assert.deepEqual(result.constituents, []);
  }
  assert.equal(calls.length, 0);
});

test("sector-specific slugs, zero weights and numeric identifiers survive normalization", async () => {
  const sectors = {
    ssimag7: [["bitcoin", "BTC"], ["ethereum", "ETH"], ["solana", "SOL"]],
    ssipayfi: [["bitcoin-cash", "BCH"], ["stellar", "XLM"], ["ripple", "XRP"]],
    ssilayer1: [["avalanche", "AVAX"], ["near-protocol", "NEAR"], ["hedera", "HBAR"]],
    ssidefi: [["uniswap", "UNI"], ["pancakeswap", "CAKE"], ["lido-dao", "LDO"]]
  };
  globalThis.fetch = async (url, init) => {
    const [, ticker] = /\/indices\/([^/]+)\/constituents$/.exec(url);
    assert.equal(init.headers["x-soso-api-key"], "demo-credential");
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    return envelope(`indices/${ticker}/constituents`, [
      null, { symbol: "bad", weight: -1 }, { symbol: "unknown" },
      ...sectors[ticker].map(([symbol], i) => ({ symbol, currency_id: i, weight: i / 4 }))
    ], "cached");
  };
  for (const [ticker, entries] of Object.entries(sectors)) {
    const result = await fetchIndexConstituents(ticker, "  demo-credential  ");
    assert.equal(result.provenance.mode, "cached");
    assert.deepEqual(result.constituents.map((row) => row.symbol), entries.map(([, symbol]) => symbol).reverse());
    assert.deepEqual(result.constituents.map((row) => row.weightPct), [50, 25, 0]);
    assert.equal(result.constituents.at(-1).currencyId, "0");
  }
});

test("desk bundle pins flagship snapshots, aggregates provenance and computes ETF flow in date order", async () => {
  const calls = [];
  const flagships = ["ssimag7", "ssipayfi", "ssilayer1", "ssidefi", "ssiai"];
  globalThis.fetch = async (url, init) => {
    calls.push(String(url));
    assert.ok(url.startsWith("/api/"));
    assert.ok(!url.includes("byok-demo"));
    assert.equal(init.headers["x-soso-api-key"], "byok-demo");
    if (url === "/api/health") return Response.json({ ok: true, sosoMode: "live", sosoConfigured: true });
    const path = url.slice("/api/soso/".length).split("?")[0];
    let data = SOSO_SNAPSHOT[path];
    if (path === "indices") data = ["../news", "ssirwa", "ssiai", "ssidefi", "ssipayfi", "ssilayer1", "ssimag7", "ssiai"];
    if (path === "etfs/summary-history") data = [...data].reverse();
    if (path === "macro/events") data = [{ date: "2099-02-31", events: ["GDP invalid"] }, { date: "2099-03-01", events: ["US CPI"] }];
    return envelope(path, data, path.endsWith("ssiai/market-snapshot") ? "cached" : "live");
  };
  assert.equal((await fetchHealth("byok-demo")).sosoConfigured, true);
  const intel = await fetchDeskIntelligence("byok-demo");
  assert.deepEqual(intel.ssiIndices.map((row) => row.ticker), flagships);
  assert.equal(intel.ssiIndices.at(-1).label, "SSI AI");
  assert.ok(Math.abs(intel.ssiIndices.at(-1).changePct24h - 1.36) < 1e-12);
  assert.equal(intel.etfBtcHistory.flow5dUsd, -142800000);
  assert.equal(intel.etfBtcHistory.flow1dUsd, -38400000);
  assert.equal(intel.etfBtcHistory.series[0].date, "2026-11-06");
  assert.equal(intel.fomc.holdOddsPct, null);
  assert.equal(intel.fomc.biasScore, 50);
  assert.equal(intel.fomc.likeliestOddsPct, 61.4);
  assert.equal(intel.fomc.likeliestRange, "350-375");
  assert.equal(intel.macroEvents.nextHighImpactEvent.name, "US CPI");
  assert.equal(intel.newsPick[0].source, "SoSoValue Research");
  assert.equal(intel.constituentsMap.ssimag7[0].symbol, "BTC");
  assert.equal(intel.overallMode, "cached");
  assert.equal(intel.provenance.etf.fetchedAt, SOSO_SNAPSHOT_GENERATED_AT);
  assert.equal(calls.filter((url) => url.includes("market-snapshot")).length, 5);
  assert.equal(calls.filter((url) => url.includes("constituents")).length, 1);
});

test("shared offline capture is loaded once, without a BYOK header, and retains its capture time", async () => {
  const staticCalls = [];
  globalThis.fetch = async (url, init) => {
    if (url === "/data/snapshot.json") {
      staticCalls.push(init);
      return Response.json({ soso: SOSO_SNAPSHOT, sosoGeneratedAt: SOSO_SNAPSHOT_GENERATED_AT });
    }
    throw new Error("offline");
  };
  const intel = await fetchDeskIntelligence("tenant-key");
  assert.equal(intel.overallMode, "snapshot");
  assert.equal(intel.etfBtcHistory.series.length, 14);
  for (const source of Object.values(intel.provenance)) {
    assert.equal(source.mode, "snapshot");
    assert.equal(source.fetchedAt, SOSO_SNAPSHOT_GENERATED_AT);
  }
  assert.equal(staticCalls.length, 1);
  assert.equal(new Headers(staticCalls[0].headers).has("x-soso-api-key"), false);
});

test("symbol metadata resolves spot wrappers and base aliases without inherited object keys", () => {
  assert.equal(symbolMap, SYMBOL_MAP);
  assert.equal(lookupSymbolMeta(" vbtc_vusdc "), SYMBOL_MAP.vBTC_vUSDC);
  assert.equal(lookupSymbolMeta("ETH-USDT"), SYMBOL_MAP["ETH-USD"]);
  assert.equal(lookupSymbolMeta("vSOL_other"), SYMBOL_MAP["SOL-USD"]);
  for (const invalid of ["constructor", "__proto__", null, {}, ""]) assert.equal(lookupSymbolMeta(invalid), null);
  assert.ok(Object.isFrozen(lookupSymbolMeta("BTC").newsKeywords));
});
