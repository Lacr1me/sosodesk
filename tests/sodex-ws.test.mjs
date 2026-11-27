import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { computeAtr14, computeFundingApr, computeFundingCost, evaluateRiskGate, walkOrderbookVwap } from "../public/js/analytics-core.js";
import { SODEX_ENDPOINTS, fetchMarkets, fetchOrderbook, fetchKlines, fetchTrades, fetchWalletBalances } from "../public/js/data/sodex.js";
import { captureSnapshot } from "../scripts/capture-snapshot.mjs";

import {
  SODEX_WS_ENDPOINTS,
  parseWsMessage,
  applyTickerDeltas,
  applyMarkPriceDeltas,
  createSodexLiveStream
} from "../public/js/data/sodex-ws.js";

test("parseWsMessage decodes allTicker, allMarkPrice, l2Book, trade, and heartbeats", () => {
  assert.deepEqual(parseWsMessage('{"op":"pong"}', "perp"), { kind: "pong" });
  assert.equal(parseWsMessage("not-json", "perp"), null);

  const ticker = parseWsMessage(JSON.stringify({
    channel: "allTicker",
    type: "update",
    data: [{ s: "BTC-USD", c: "60120.5", p: "-120", P: -1.45, q: "142000000", a: "60121", b: "60120", E: 1795563676871 }]
  }), "perp");
  assert.equal(ticker.kind, "tickers");
  assert.equal(ticker.items[0].symbol, "BTC-USD");
  assert.equal(ticker.items[0].lastPrice, 60120.5);
  assert.equal(ticker.items[0].changePct24h, -1.45);

  const mark = parseWsMessage(JSON.stringify({
    channel: "allMarkPrice",
    type: "update",
    data: [{ s: "SOL-USD", oi: "5661.05", p: "69.83", i: "69.87", r: "0.0000125", T: 1795564800000 }]
  }), "perp");
  assert.equal(mark.kind, "markPrices");
  assert.equal(mark.items[0].markPrice, 69.83);
  assert.equal(mark.items[0].openInterestBase, 5661.05);

  const ob = parseWsMessage(JSON.stringify({
    channel: "l2Book",
    type: "snapshot",
    data: {
      s: "BTC-USD",
      u: 99,
      E: 1795563676920,
      b: [["59804", "1.2"], ["59805", "2.5"]],
      a: [["59808", "3.0"], ["59806", "1.5"]]
    }
  }), "perp");
  assert.equal(ob.kind, "orderbook");
  assert.equal(ob.bids[0][0], 59805); // sorted descending
  assert.equal(ob.asks[0][0], 59806); // sorted ascending
  assert.equal(ob.midPrice, 59805.5);
  assert.ok(Math.abs(ob.spreadBps - (1 / 59805.5) * 10000) < 1e-6);

  const trade = parseWsMessage(JSON.stringify({
    channel: "trade",
    type: "update",
    data: [{ s: "BTC-USD", S: "SELL", p: "59805", q: "0.5", T: 1795563677358, t: 18056103 }]
  }), "perp");
  assert.equal(trade.kind, "trades");
  assert.equal(trade.items[0].side, "sell");
  assert.equal(trade.items[0].notionalUsd, 29902.5);
});

test("applyTickerDeltas and applyMarkPriceDeltas merge live prices and emit tick directions", () => {
  const markets = new Map([
    ["BTC-USD", { symbol: "BTC-USD", marketType: "perp", markPrice: 60000, indexPrice: 60000, lastPrice: 60000, openInterestBase: 100, openInterestUsd: 6_000_000, fundingRateHourly: 0, fundingApr: 0, basisBps: 0, changePct24h: -2 }],
    ["vBTC_vUSDC", { symbol: "vBTC_vUSDC", marketType: "spot", markPrice: 60000, indexPrice: 60000, lastPrice: 60000, changePct24h: -2 }]
  ]);

  const markChanges = applyMarkPriceDeltas(markets, [
    { symbol: "BTC-USD", markPrice: 60060, indexPrice: 60000, openInterestBase: 110, fundingRateHourly: 0.0000125, nextFundingTime: 100 }
  ]);
  assert.equal(markChanges.get("BTC-USD").dir, "up");
  assert.equal(markets.get("BTC-USD").basisBps, 10);
  assert.equal(markets.get("BTC-USD").fundingApr, 10.95);
  assert.equal(markets.get("BTC-USD").openInterestUsd, 110 * 60060);

  const spotChanges = applyTickerDeltas(markets, [
    { symbol: "vBTC_vUSDC", lastPrice: 59950, change24h: -50, changePct24h: -2.1, highPrice: null, lowPrice: null, volume24h: null, quoteVolume24hUsd: 500000, vwap: null, bidPrice: 59949, bidSize: 1, askPrice: 59951, askSize: 1 }
  ]);
  assert.equal(spotChanges.get("vBTC_vUSDC").dir, "down");
  assert.equal(markets.get("vBTC_vUSDC").markPrice, 59950);
});

test("createSodexLiveStream subscribes, switches active symbol cleanly, and supports pause/resume", (t) => {
  const created = [];
  class FakeWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 1;
      this.sent = [];
      created.push(this);
    }
    send(payload) { this.sent.push(JSON.parse(payload)); }
    close() { this.readyState = 3; }
    emitOpen() { this.onopen?.(); }
    emitMessage(obj) { this.onmessage?.({ data: JSON.stringify(obj) }); }
  }

  let receivedBook = null;
  let receivedTrades = [];
  let lastStatus = null;
  const stream = createSodexLiveStream({
    network: "mainnet",
    WebSocketImpl: FakeWebSocket,
    onStatus: (s) => { lastStatus = s; },
    onOrderbook: (ob) => { receivedBook = ob; },
    onTrades: (ts) => { receivedTrades.push(...ts); }
  });
  t.after(() => stream.close());

  stream.start();
  assert.equal(created.length, 2);
  assert.equal(created[0].url, SODEX_WS_ENDPOINTS.mainnet.perps);
  assert.equal(created[1].url, SODEX_WS_ENDPOINTS.mainnet.spot);

  created[0].emitOpen();
  created[1].emitOpen();
  assert.notEqual(lastStatus.state, "live");
  created[0].emitMessage({ channel: "ticker", data: { s: "BTC-USD", c: 60000 } });
  created[1].emitMessage({ channel: "ticker", data: { s: "vBTC_vUSDC", c: 60000 } });
  assert.notEqual(lastStatus.state, "live");
  created[0].emitMessage({ channel: "markPrice", data: { s: "BTC-USD", p: 60000 } });
  assert.equal(lastStatus.state, "live");

  stream.setActiveSymbol("BTC-USD", "perp");
  assert.ok(created[0].sent.some((m) => m.op === "subscribe" && m.params.channel === "l2Book" && m.params.symbol === "BTC-USD"));
  assert.deepEqual(created[0].sent.find((m) => m.op === "subscribe" && m.params.channel === "trade")?.params,
    { channel: "trade", symbols: ["BTC-USD"] });

  created[0].emitMessage({
    channel: "l2Book",
    data: { s: "BTC-USD", u: 1, E: 1000, b: [["60000", "2"]], a: [["60001", "2"]] }
  });
  assert.equal(receivedBook.symbol, "BTC-USD");
  assert.equal(receivedBook.midPrice, 60000.5);

  created[0].emitMessage({
    channel: "trade",
    data: [{ s: "BTC-USD", S: "BUY", p: "60001", q: "0.25", T: 1001, t: 7 }]
  });
  assert.equal(receivedTrades.length, 1);
  assert.equal(receivedTrades[0].side, "buy");

  // Switching symbol unsubscribes BTC-USD and subscribes ETH-USD
  stream.setActiveSymbol("ETH-USD", "perp");
  assert.ok(created[0].sent.some((m) => m.op === "unsubscribe" && m.params.channel === "l2Book" && m.params.symbol === "BTC-USD"));
  assert.ok(created[0].sent.some((m) => m.op === "subscribe" && m.params.channel === "l2Book" && m.params.symbol === "ETH-USD"));

  stream.pause();
  assert.equal(stream.isPaused(), true);
  assert.equal(lastStatus.state, "paused");

  stream.close();
});

/** Virtual time advances to each due callback. No network, sleeps or global clock patches. */
function harness(t, options = {}) {
  let time = 1000;
  let nextId = 0;
  const timers = new Map();
  const sockets = [];
  const add = (fn, delay, interval) => {
    const id = nextId++;
    timers.set(id, { fn, due: time + delay, interval });
    return id;
  };
  const clock = {
    setInterval: (fn, ms) => add(fn, ms, ms), setTimeout: (fn, ms) => add(fn, ms, 0),
    clearInterval: (id) => timers.delete(id), clearTimeout: (id) => timers.delete(id)
  };
  function advance(ms) {
    const end = time + ms;
    for (;;) {
      const next = [...timers].sort((a, b) => a[1].due - b[1].due)[0];
      if (!next || next[1].due > end) break;
      const [id, task] = next;
      time = task.due;
      if (task.interval) task.due += task.interval;
      else timers.delete(id);
      task.fn();
    }
    time = end;
  }
  class Socket {
    constructor(url) { this.url = url; this.readyState = 0; this.sent = []; sockets.push(this); }
    open() { this.readyState = 1; this.onopen?.(); }
    send(text) { assert.equal(this.readyState, 1); this.sent.push(JSON.parse(text)); }
    receive(frame) { this.onmessage?.({ data: JSON.stringify(frame) }); }
    close() { this.readyState = 3; }
  }
  const stream = createSodexLiveStream({ clock, now: () => time, random: () => 0.5, WebSocketImpl: Socket, ...options });
  t.after(() => stream.close());
  return { stream, advance, sockets, timers };
}

const perpTicker = { channel: "allTicker", data: [{ s: "BTC-USD", c: 100 }] };
const spotTicker = { channel: "allTicker", data: [{ s: "vBTC_vUSDC", c: 100 }] };
const perpMark = { channel: "allMarkPrice", data: [{ s: "BTC-USD", p: 100 }] };
const bookFrame = (s) => ({ channel: "l2Book", data: { s, b: [[99, 10]], a: [[101, 10]] } });

test("protocol isolates channels; missing or nonfinite fields never erase a REST seed", () => {
  assert.deepEqual(parseWsMessage({ op: "unsubscribe", success: true, result: { channel: "trade" } }),
    { kind: "ack", op: "unsubscribe", success: true, channel: "trade" });
  for (const invalid of [null, "null", "[]", { channel: "unknown", data: {} },
    { channel: "trade", data: [{ s: "BTC-USD", p: 0, q: 4 }] }, { channel: "l2Book", data: { s: "BTC-USD" } }]) {
    assert.equal(parseWsMessage(invalid), null);
  }
  assert.equal(parseWsMessage({ channel: "allMarkPrice", data: { s: "spot" } }, "spot"), null);
  const row = { symbol: "BTC-USD", marketType: "perp", markPrice: 100, indexPrice: 100, openInterestBase: 5, changePct24h: 2 };
  const map = new Map([[row.symbol, row]]);
  const { items } = parseWsMessage({ channel: "ticker", data: { s: row.symbol, c: "105", P: null, a: " " } });
  applyTickerDeltas(map, items);
  assert.equal(row.markPrice, 100);
  assert.equal(row.lastPrice, 105);
  assert.equal(row.changePct24h, 2);
  assert.equal(row.askPrice, undefined);
  const delta = applyMarkPriceDeltas(map, [
    { symbol: row.symbol, markPrice: 110 }, { symbol: row.symbol, markPrice: 102, indexPrice: NaN }
  ]);
  assert.deepEqual(delta.get(row.symbol), { prevPrice: 100, nextPrice: 102, dir: "up" });
  assert.equal(row.indexPrice, 100);
  assert.equal(row.openInterestUsd, 510);
  assert.equal(row.basisBps, 200);
  assert.equal(applyTickerDeltas(map, [{ symbol: row.symbol, marketType: "spot", lastPrice: 1 }]).size, 0);
});

test("reconnect delay grows with jitter, stays bounded, and resets after market data", (t) => {
  const { stream, sockets, advance } = harness(t);
  stream.start();
  stream.start();
  sockets[1].open();
  let perp = sockets[0];
  for (const delay of [900, 1800, 3600, 7200, 13500, 13500]) {
    perp.open();
    perp.onclose();
    assert.equal(stream.getStatus().state, "reconnecting"); // REST covers a single missing leg.
    const count = sockets.length;
    advance(delay - 1);
    assert.equal(sockets.length, count);
    advance(1);
    assert.equal(sockets.length, count + 1);
    perp = sockets.at(-1);
    sockets[1].receive({ channel: "ticker", data: { s: "vBTC_vUSDC", c: 100 } });
  }
  perp.open();
  perp.receive({ channel: "markPrice", data: { s: "BTC-USD", p: 100 } });
  perp.onerror();
  const count = sockets.length;
  advance(900);
  assert.equal(sockets.length, count + 1);
});

test("heartbeats recover silent sockets and stuck handshakes without disrupting a healthy peer", (t) => {
  const { stream, sockets, advance } = harness(t);
  stream.start();
  sockets[0].open();
  advance(15000);
  assert.deepEqual(sockets[0].sent.at(-1), { op: "ping" });
  sockets[0].receive({ op: "ping" });
  assert.deepEqual(sockets[0].sent.at(-1), { op: "pong" });
  sockets[0].receive({ op: "pong" });
  sockets[0].receive({ channel: "ticker", data: { s: "BTC-USD", c: 100 } });
  sockets[0].receive(perpMark);
  advance(30000);
  assert.equal(sockets[0].readyState, 1);
  assert.equal(sockets[1].readyState, 3);
  advance(900);
  assert.equal(sockets[2].url, SODEX_WS_ENDPOINTS.mainnet.spot);
  sockets[2].open();
  advance(15000);
  assert.equal(sockets[0].readyState, 3);
  assert.equal(sockets[2].readyState, 1);
});

test("B-2: rejected subscriptions reconnect and neither acknowledgments nor pongs keep a stalled leg live", (t) => {
  const { stream, sockets, advance } = harness(t);
  const ticker = { channel: "ticker", data: { s: "BTC-USD", c: 100 } };
  stream.start();
  const first = sockets.slice();
  for (const socket of first) {
    socket.open();
    socket.receive({ op: "pong" });
    socket.receive({ op: "subscribe", success: false, result: { channel: "allTicker" } });
    socket.receive({ op: "pong" });
    assert.equal(socket.readyState, 3);
  }
  assert.equal(stream.getStatus().state, "reconnecting");
  advance(900);
  const peers = sockets.slice(2);
  assert.equal(peers.length, 2);
  for (const socket of peers) {
    socket.open();
    socket.receive({ op: "subscribe", success: true, result: { channel: "allTicker" } });
    socket.receive({ op: "pong" });
  }
  assert.notEqual(stream.getStatus().state, "live");
  peers[0].receive(ticker);
  assert.notEqual(stream.getStatus().state, "live");
  peers[1].receive(ticker);
  assert.notEqual(stream.getStatus().state, "live");
  peers[0].receive(perpMark);
  assert.equal(stream.getStatus().state, "live");
  for (let i = 0; i < 3; i++) {
    peers[0].receive(ticker);
    peers[0].receive(perpMark);
    peers[1].receive({ op: "pong" });
    advance(15000);
  }
  assert.equal(peers[0].readyState, 1);
  assert.equal(peers[1].readyState, 3);
  assert.equal(stream.getStatus().state, "reconnecting");
  advance(900);
  sockets.at(-1).open();
  sockets.at(-1).receive(ticker);
  assert.equal(stream.getStatus().state, "live");
});

for (const [kind, missing] of [["perp", "allMarkPrice"], ["spot", "l2Book"], ["perp", "l2Book"]]) {
  test(`B-2: loss of ${kind} ${missing} reconnects only that socket despite continuing tickers`, (t) => {
    const states = [];
    const { stream, advance, sockets } = harness(t, { onStatus: ({ state }) => states.push(state) });
    const symbol = kind === "perp" ? "BTC-USD" : "vBTC_vUSDC";
    const peer = kind === "perp" ? "spot" : "perp";
    stream.setActiveSymbol(symbol, kind);
    stream.start();
    const legs = { perp: sockets[0], spot: sockets[1] };
    sockets.forEach((s) => s.open());
    function flow(omit) {
      legs.perp.receive(perpTicker);
      legs.spot.receive(spotTicker);
      if (omit !== "allMarkPrice") legs.perp.receive(perpMark);
      if (omit !== "l2Book") legs[kind].receive(bookFrame(symbol));
      else {
        legs[kind].receive(bookFrame("OLD-SYMBOL"));
        legs[peer].receive(bookFrame(symbol));
      }
    }
    flow();
    assert.equal(states.at(-1), "live");
    for (let i = 0; i < 4; i++) {
      advance(10000);
      flow(missing);
      assert.equal(stream.getStatus().state, "live");
    }
    advance(1);
    assert.equal(stream.getStatus().state, "reconnecting");
    advance(4999); // First heartbeat past the 40s deadline.
    assert.equal(states.at(-1), "reconnecting");
    assert.equal(legs[kind].readyState, 3);
    assert.equal(legs[peer].readyState, 1);
    advance(900);
    assert.equal(sockets.length, 3);
    assert.equal(sockets[2].url, legs[kind].url);
    legs[kind] = sockets[2];
    legs[kind].open();
    flow(missing);
    assert.equal(stream.getStatus().state, "reconnecting");
    flow();
    assert.equal(stream.getStatus().state, "live");
    assert.equal(states.at(-1), "live");
  });
}

test("B-2: no trades are required for liveness and a symbol switch starts a fresh book grace period", (t) => {
  const states = [];
  const { stream, advance, sockets } = harness(t, { onStatus: ({ state }) => states.push(state) });
  stream.start();
  const [perp, spot] = sockets;
  perp.open();
  spot.open();
  stream.setActiveSymbol("BTC-USD", "perp");
  function periodic() {
    perp.receive(perpTicker);
    spot.receive(spotTicker);
    perp.receive(perpMark);
  }
  periodic();
  perp.receive(bookFrame("BTC-USD"));
  assert.equal(states.at(-1), "live");
  states.length = 0;
  for (let i = 0; i < 7; i++) {
    advance(10000);
    periodic();
    perp.receive(bookFrame("BTC-USD"));
    assert.equal(stream.getStatus().state, "live");
  }
  advance(20000); // The previous book is already 20s old at the switch.
  periodic();
  stream.setActiveSymbol("ETH-USD", "perp");
  for (let i = 0; i < 4; i++) {
    advance(10000);
    periodic();
    assert.equal(stream.getStatus().state, "live");
  }
  perp.receive(bookFrame("ETH-USD"));
  assert.ok(states.every((state) => state === "live"));
  assert.equal(sockets.length, 2);
});

test("ticks/min counts batch cardinality and expires idle data exactly at 60s", (t) => {
  const { stream, sockets, advance } = harness(t);
  stream.start();
  sockets.forEach((s) => s.open());
  sockets[0].receive({ channel: "allTicker", data: Array.from({ length: 42 }, (_, n) => ({ s: `M${n}-USD`, c: 1 })) });
  advance(5000);
  sockets[0].receive({ channel: "trade", data: [{ s: "BTC-USD", p: 2, q: 3 }] });
  sockets[0].receive({ op: "pong" });
  assert.equal(stream.getStatus().lastMessageMs, 6000);
  assert.equal(stream.getStatus().ticksPerMin, 43);
  stream.pause(); // No frames arrive to drive pruning.
  advance(54999);
  assert.equal(stream.getStatus().ticksPerMin, 43);
  advance(1);
  assert.equal(stream.getStatus().ticksPerMin, 1);
  advance(5000);
  assert.equal(stream.getStatus().ticksPerMin, 0);
});

test("network switches, pause and close invalidate already queued events and retries", (t) => {
  const seen = [];
  const { stream, sockets, timers, advance } = harness(t, { onTickers: (items) => seen.push(...items) });
  stream.start();
  sockets.forEach((s) => s.open());
  stream.setActiveSymbol("BTC-USD", "perp");
  stream.setActiveSymbol("vBTC_vUSDC", "spot");
  assert.deepEqual(sockets[0].sent.slice(-2), [
    { op: "unsubscribe", params: { channel: "l2Book", symbol: "BTC-USD" } },
    { op: "unsubscribe", params: { channel: "trade", symbols: ["BTC-USD"] } }
  ]);
  const [lateOpen, lateMessage, lateClose] = [sockets[1].onopen, sockets[1].onmessage, sockets[1].onclose];
  sockets[0].onclose();
  const lateRetry = [...timers.values()].find((timer) => !timer.interval).fn;
  stream.setNetwork("testnet");
  lateRetry();
  lateOpen();
  lateMessage({ data: JSON.stringify({ channel: "ticker", data: { s: "old", c: 1 } }) });
  lateClose();
  assert.deepEqual(seen, []);
  assert.deepEqual(sockets.slice(2).map((s) => s.url), [SODEX_WS_ENDPOINTS.testnet.perps, SODEX_WS_ENDPOINTS.testnet.spot]);
  assert.equal(stream.getStatus().lastMessageMs, null);
  sockets[2].onerror();
  stream.pause();
  stream.setNetwork("mainnet");
  advance(120000);
  assert.equal(sockets.length, 4);
  assert.equal(timers.size, 0);
  stream.resume();
  stream.resume();
  assert.equal(sockets.length, 6);
  sockets[4].open();
  assert.deepEqual(sockets[4].sent, [
    { op: "subscribe", params: { channel: "allTicker" } }, { op: "subscribe", params: { channel: "allMarkPrice" } }
  ]);
  stream.close();
  stream.start();
  stream.resume();
  stream.setNetwork("testnet");
  assert.equal(timers.size, 0);
  assert.equal(sockets.length, 6);
  assert.equal(stream.getStatus().state, "closed");
});

test("REST polling mode without WebSocket needs no background timers", (t) => {
  const { stream, timers } = harness(t, { WebSocketImpl: null });
  stream.start();
  assert.equal(stream.getStatus().state, "polling");
  stream.pause();
  stream.resume();
  assert.equal(timers.size, 0);
});

test("REST validates all path components before fetch", async (t) => {
  const mock = t.mock.method(globalThis, "fetch", async () => { throw new Error("unexpected network"); });
  for (const promise of [fetchOrderbook("../BTC"), fetchKlines("BTC-USD", "perp", "mainnet", "1h?extra"),
    fetchTrades("BTC-USD", "other"), fetchWalletBalances("invalid"), fetchMarkets("constructor")]) {
    await assert.rejects(promise);
  }
  assert.equal(mock.mock.callCount(), 0);
});

test("REST joins partial market feeds and returns sorted, numeric book/candle/trade/wallet data", async (t) => {
  const called = [];
  const address = `0x${"a".repeat(40)}`;
  const book = { bids: [[98, 2], [100, 3], [0, 1]], asks: [[105, 3], ["102", "2"]], updateID: "5" };
  const bars = [2, 1].map((t) => ({ t, o: "100", h: "102", l: "99", c: "101" }));
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.ok(init.signal instanceof AbortSignal);
    called.push(String(url));
    const p = new URL(url).pathname;
    let data;
    if (p.endsWith("/spot/markets/tickers")) throw new Error("partial outage");
    else if (p.endsWith("/tickers")) data = [{ symbol: "BTC-USD", lastPx: "98", changePct: -2 }, null];
    else if (p.endsWith("/mark-prices")) data = [{ symbol: "BTC-USD", markPrice: "100", indexPrice: "99", openInterest: "5" }];
    else if (p.endsWith("/orderbook")) data = book;
    else if (p.endsWith("/klines")) data = bars;
    else if (p.endsWith("/trades")) data = [{ s: "BTC-USD", S: "SELL", p: "100", q: "2", T: 1000, t: 77 }];
    else if (p.endsWith("/evm-balances")) data = [{ asset: "ETH", balance: 1, usdValue: 3500 }, { asset: "BTC", balance: 1 }];
    else if (p.endsWith("/balances")) data = { balances: [{ asset: "USDC", balance: "125" }] };
    else throw new Error("unknown test route");
    return Response.json({ code: 0, data });
  });
  const markets = await fetchMarkets("testnet");
  assert.equal(markets.endpoint, SODEX_ENDPOINTS.testnet);
  assert.deepEqual(markets.counts, { perps: 1, spot: 0 });
  assert.equal(markets.markets[0].openInterestUsd, 500);
  assert.equal(markets.markets[0].changePct24h, -2);
  const ob = await fetchOrderbook("BTC-USD", "perp", "testnet", 1000);
  assert.equal(ob.midPrice, 101);
  assert.equal(ob.updateId, 5);
  assert.equal(ob.blockTime, null);
  assert.match(ob.endpoint, /limit=100$/);
  assert.deepEqual((await fetchKlines("BTC-USD")).candles.map((c) => c.t), [1, 2]);
  assert.deepEqual((await fetchTrades("BTC-USD")).trades[0], {
    id: "77", symbol: "BTC-USD", marketType: "perp", side: "sell", price: 100, qty: 2, notionalUsd: 200, timeMs: 1000
  });
  assert.equal((await fetchWalletBalances(address)).totalUsdEst, 3625);
  assert.equal(called.length, 8);
});

const btcBookPath = "/perps/markets/BTC-USD/orderbook";
const btcKlinesPath = "/perps/markets/BTC-USD/klines";
const crossedBook = { bids: [[100.01, 1000]], asks: [[99.99, 1000]] };

function captureFeeds() {
  const rows = Array.from({ length: 30 }, (_, i) => ({ symbol: `M${i}-USD`, lastPx: "100", quoteVolume: String(i) }));
  return {
    "/perps/markets/tickers": rows,
    "/perps/markets/mark-prices": rows.map(({ symbol }) => ({ symbol, markPrice: "100", indexPrice: "100" })),
    "/spot/markets/tickers": [{ symbol: "vBTC_vUSDC", lastPx: "100" }],
    [btcBookPath]: { bids: [[99, 10]], asks: [[101, 10]] },
    [btcKlinesPath]: Array.from({ length: 15 }, (_, i) => ({ t: i + 1, o: 100, h: 101, l: 99, c: 100 }))
  };
}

function captureTransport(feeds) {
  return async (url) => {
    const data = feeds[new URL(url).pathname.slice("/api/v1".length)];
    return data === undefined ? new Response(null, { status: 503 }) : Response.json({ code: 0, data });
  };
}

test("snapshot capture retains marks for the liquid subset on a complete capture", async (t) => {
  const feeds = captureFeeds();
  const rows = feeds["/perps/markets/tickers"];
  const bars = feeds[btcKlinesPath];
  feeds[btcKlinesPath] = [...bars].reverse().concat(bars[0], { ...bars[0], t: 16, l: 0 });
  t.mock.method(globalThis, "fetch", captureTransport(feeds));
  let document;
  const { errors, snapshot } = await captureSnapshot({ save: (_, captured) => { document = captured; } });
  assert.equal(document, snapshot);
  assert.deepEqual(errors, []);
  assert.equal(snapshot.sodex.perpTickers.length, 25);
  assert.equal(snapshot.sodex.perpTickers[0].symbol, "M29-USD");
  assert.deepEqual(new Set(snapshot.sodex.perpMarkPrices.map((m) => m.symbol)), new Set(rows.slice(5).map((m) => m.symbol)));
  assert.equal(snapshot.soso["etfs/summary-history"].length, 14);
  const { candles } = snapshot.sodex.klines["BTC-USD"];
  assert.deepEqual(candles.map((c) => c.t), bars.map((c) => c.t));
  assert.ok(computeAtr14(candles, 14).atr > 0);
});

async function captureBaseline(t) {
  const dir = await mkdtemp(join(tmpdir(), "sodex-capture-"));
  const output = join(dir, "snapshot.json");
  t.after(async () => {
    await unlink(output).catch((err) => { if (err.code !== "ENOENT") throw err; });
    await rmdir(dir);
  });
  const good = captureFeeds();
  const transport = t.mock.method(globalThis, "fetch", captureTransport(good));
  await captureSnapshot({ output });
  const before = await readFile(output);
  assert.equal(JSON.parse(before).sodex.perpTickers.length, 25);
  return {
    good,
    setFeeds: (feeds) => transport.mock.mockImplementation(captureTransport(feeds)),
    async assertPreserved(reason) {
      await assert.rejects(captureSnapshot({ output }), reason);
      assert.deepEqual(await readFile(output), before);
    }
  };
}

test("B-3: failed, partial and unusable captures preserve the previous baseline byte for byte", async (t) => {
  const { good, setFeeds, assertPreserved } = await captureBaseline(t);
  for (const feeds of [
    {}, { ...good, "/spot/markets/tickers": undefined },
    { ...good, "/perps/markets/tickers": [] }, { ...good, "/spot/markets/tickers": [] },
    { ...good, "/perps/markets/mark-prices": [{ symbol: "unrelated", markPrice: 100, indexPrice: 100 }] },
    { ...good, [btcBookPath]: { bids: [], asks: [[101, 10]] } }
  ]) {
    setFeeds(feeds);
    await assertPreserved(/SoDEX capture/);
  }
  const bars = good[btcKlinesPath];
  for (const unusable of [
    [{ t: 1, c: "bad" }], [bars[0]],
    [...bars.slice(0, 14), { ...bars[0], t: "1" }],
    [...bars.slice(0, 14), { ...bars[14], c: 0 }]
  ]) {
    setFeeds({ ...good, [btcKlinesPath]: unusable });
    await assertPreserved(/Unusable SoDEX capture: btcKlines/);
  }
  setFeeds({ ...good, [btcBookPath]: crossedBook });
  await assertPreserved(/Unusable SoDEX capture: btcOrderbook/);
});

test("B-11: crossed REST and WS books fail both execution checks despite a mark fallback and cannot replace a snapshot", async (t) => {
  const { good, setFeeds, assertPreserved } = await captureBaseline(t);
  setFeeds({ ...good, [btcBookPath]: crossedBook });
  const ws = parseWsMessage({ channel: "l2Book", data: { s: "BTC-USD", b: crossedBook.bids, a: crossedBook.asks } });
  for (const book of [await fetchOrderbook("BTC-USD"), ws]) {
    assert.equal(book.midPrice, null);
    assert.equal(book.spreadBps, null);
    for (const [side, key] of [["long", "asks"], ["short", "bids"]]) {
      const levels = book[key];
      assert.deepEqual(levels, crossedBook[key]);
      assert.equal(levels.bookMidPrice, null);
      assert.equal(Object.getOwnPropertyDescriptor(levels, "bookMidPrice").enumerable, false);
      const walk = walkOrderbookVwap(levels, 1000, book.midPrice ?? 100);
      assert.deepEqual([walk.vwap, walk.slippageBps, walk.sufficientDepth], [null, null, false]);
      const gate = evaluateRiskGate({ sizing: { notionalUsd: 1000 }, orderbookWalk: walk, side });
      assert.deepEqual(gate.checks.slice(0, 2).map(({ status }) => status), ["fail", "fail"]);
    }
  }
  await assertPreserved(/Unusable SoDEX capture: btcOrderbook/);
  const locked = parseWsMessage({ channel: "l2Book", data: { s: "BTC-USD", b: [[100, 1]], a: [[100, 1]] } });
  assert.deepEqual([locked.midPrice, locked.spreadBps], [100, 0]);
});

test("B-4: neither REST nor WS can pass a one-sided book through the ticket's mark-price fallback", async (t) => {
  let sides;
  t.mock.method(globalThis, "fetch", async () => Response.json({ code: 0, data: sides }));
  for (const direction of ["long", "short"]) {
    const levels = [[100, 1000]];
    const bookSide = direction === "long" ? "asks" : "bids";
    for (const absent of [[], undefined]) {
      sides = direction === "long" ? { asks: levels, bids: absent } : { bids: levels, asks: absent };
      const ws = parseWsMessage({ channel: "l2Book", data: { s: "BTC-USD", a: sides.asks, b: sides.bids } });
      for (const book of [await fetchOrderbook("BTC-USD"), ws]) {
        assert.equal(book.midPrice, null);
        assert.equal(book.spreadBps, null);
        assert.deepEqual(book[bookSide], levels, "the real ladder remains visible");
        for (const mid of [book.midPrice, book.midPrice || 100]) {
          const walk = walkOrderbookVwap(book[bookSide], 1000, mid);
          assert.deepEqual([walk.vwap, walk.slippageBps, walk.depthWithin1PctUsd], [null, null, 0]);
          const gate = evaluateRiskGate({ sizing: { notionalUsd: 1000 }, orderbookWalk: walk, side: direction });
          assert.deepEqual(gate.checks.slice(0, 2).map((c) => c.status), ["fail", "fail"]);
        }
      }
    }
  }
});

test("B-5: missing perp funding stays unavailable across hydration, scoring and unrelated deltas; zero is real", async (t) => {
  const sym = "BTC-USD";
  let rate;
  t.mock.method(globalThis, "fetch", async (url) => {
    const data = url.includes("/spot/") ? [{ symbol: "vBTC_vUSDC", lastPx: 100 }]
      : url.includes("/mark-prices") ? [{ symbol: sym, markPrice: 100, indexPrice: 100, fundingRate: rate }]
      : [{ symbol: sym, lastPx: 100 }];
    return Response.json({ code: 0, data });
  });
  const fundingCheck = (apr) => evaluateRiskGate({ fundingApr: apr }).checks.find((c) => c.id === "funding").status;
  const screener = (apr) => `${apr >= 0 ? "+" : ""}${apr.toFixed(2)}%`;
  for (rate of [undefined, null, "", "0"]) {
    const { markets: [perp, spot] } = await fetchMarkets();
    const known = rate === "0";
    assert.equal(perp.fundingRateHourly, known ? 0 : null);
    assert.equal(spot.fundingApr, 0);
    const map = new Map([[sym, perp]]);
    for (const update of [
      () => {}, // REST poll renders the raw row without rescoring.
      () => { perp.fundingApr = computeFundingApr(perp.fundingRateHourly); },
      () => applyTickerDeltas(map, [{ symbol: sym, lastPrice: 101 }]),
      () => applyMarkPriceDeltas(map, parseWsMessage({ channel: "markPrice", data: { s: sym, i: 101 } }).items)
    ]) {
      update();
      assert.equal(fundingCheck(perp.fundingApr), known ? "pass" : "fail");
      assert.equal(screener(perp.fundingApr), known ? "+0.00%" : "n/a%");
      assert.equal(JSON.parse(JSON.stringify(perp)).fundingApr, known ? 0 : null);
      assert.equal(computeFundingCost(1000, perp.fundingRateHourly, "long").usd, known ? 0 : null);
    }
    applyMarkPriceDeltas(map, parseWsMessage({ channel: "markPrice", data: { s: sym, r: "0" } }).items);
    assert.equal(perp.fundingRateHourly, 0);
    assert.equal(perp.fundingApr, 0);
    applyMarkPriceDeltas(map, [{ symbol: sym, indexPrice: 102 }]);
    assert.equal(fundingCheck(perp.fundingApr), "pass");
  }
});

test("B-9: one unavailable wallet leg never yields syncable equity; confirmed empty legs do", async (t) => {
  const address = `0x${"2".repeat(40)}`;
  const funded = [{ asset: "USDC", balance: "300" }];
  const data = { evm: funded, perp: funded };
  let failure;
  t.mock.method(globalThis, "fetch", async (url) => {
    const leg = url.endsWith("evm-balances") ? "evm" : "perp";
    if (leg === failure) return new Response(null, { status: 503 });
    return Response.json({ code: 0, data: data[leg] });
  });
  for (failure of ["evm", "perp"]) {
    const result = await fetchWalletBalances(address);
    assert.equal(result.totalUsdEst, null);
    assert.equal(result.partialFailure, true);
    assert.deepEqual(result.errors, [failure]);
    assert.equal(result[failure === "evm" ? "perpBalances" : "evmBalances"][0].usdValue, 300);
  }
  failure = null;
  for (const malformed of [
    [null], [{}], [7], [[]], [...funded, null], [{ quantity: "NaN" }],
    [{ balance: 0, asset: " " }], [{ balance: 1, currency: null }],
    [{ amount: 1, usdValue: null }], [{ total: 1, usd_value: "Infinity" }]
  ]) {
    data.evm = malformed;
    const result = await fetchWalletBalances(address);
    assert.equal(result.totalUsdEst, null);
    assert.equal(result.partialFailure, true);
    assert.deepEqual(result.errors, ["evm"]);
    assert.deepEqual(result.evmBalances, []);
    assert.equal(result.perpBalances[0].usdValue, 300);
  }
  for (const confirmed of [[], { list: [] }, { balances: [] }]) {
    data.evm = data.perp = confirmed;
    const empty = await fetchWalletBalances(address);
    assert.equal(empty.totalUsdEst, 0);
    assert.equal(empty.partialFailure, false);
    assert.deepEqual(empty.errors, []);
  }
});

test("REST distinguishes transport failure from a successful empty wallet", async (t) => {
  const address = `0x${"1".repeat(40)}`;
  let code = 401;
  t.mock.method(globalThis, "fetch", async () => Response.json({ code, data: [] }));
  await assert.rejects(fetchWalletBalances(address), /unavailable/);
  await assert.rejects(fetchMarkets(), /unavailable/);
  code = 0;
  const wallet = await fetchWalletBalances(address);
  assert.equal(wallet.totalUsdEst, 0);
  assert.deepEqual(wallet.perpBalances, []);
  assert.deepEqual(wallet.evmBalances, []);
});

test("REST abort signal remains active through a stalled response body", async (t) => {
  let deadline;
  const realTimer = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (callback, delay, ...args) => {
    if (delay !== 10000) return realTimer(callback, delay, ...args);
    deadline = callback;
    return undefined;
  });
  let signal;
  t.mock.method(globalThis, "fetch", async (_, init) => {
    signal = init.signal;
    return { ok: true, json: async () => { deadline(); signal.throwIfAborted(); return { code: 0, data: [] }; } };
  });
  await assert.rejects(fetchTrades("BTC-USD"), { name: "AbortError" });
  assert.equal(signal.aborted, true);
});
