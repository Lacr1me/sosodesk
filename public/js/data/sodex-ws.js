/**
 * SoSoDesk — Browser-Safe SoDEX Real-Time WebSocket Client (`sodex-ws.js`)
 *
 * Streams live market data directly from unsigned SoDEX Perps & Spot gateways:
 *   - `allTicker`    (1000ms push: last price, 24h change, volume, best bid/ask)
 *   - `allMarkPrice` (1000ms push, Perps only: mark, index, OI, hourly funding rate)
 *   - `l2Book`       (500ms push, active symbol: 20-level sorted bid/ask depth)
 *   - `trade`        (real-time push, active symbol: individual execution prints)
 *
 * Resilience & Testability:
 * - Pure protocol parsers (`parseWsMessage`) and in-place delta mergers
 *   (`applyTickerDeltas`, `applyMarkPriceDeltas`) have zero side effects and are
 *   verified deterministically in `tests/sodex-ws.test.mjs`.
 * - `createSodexLiveStream` accepts an injectable `WebSocketImpl`, runs 15s
 *   `{"op":"ping"}` heartbeats, detects 40s silent stalls, and reconnects with
 *   bounded exponential backoff (1s -> 2s -> 4s -> 8s -> 15s max).
 */

import { computeBasisBps, computeFundingApr, normalizeOrderbook } from "../analytics-core.js";

export const SODEX_WS_ENDPOINTS = Object.freeze({
  mainnet: Object.freeze({
    perps: "wss://mainnet-gw.sodex.dev/ws/perps",
    spot: "wss://mainnet-gw.sodex.dev/ws/spot"
  }),
  testnet: Object.freeze({
    perps: "wss://testnet-gw.sodex.dev/ws/perps",
    spot: "wss://testnet-gw.sodex.dev/ws/spot"
  })
});

function num(value, fallback = null) {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function decodeFrame(rawText) {
  try {
    return typeof rawText === "string" ? JSON.parse(rawText) : rawText;
  } catch {
    return null;
  }
}

/** Control frames are distinct from market updates, so a pong never counts as a tick. */
export function parseWsMessage(rawText, marketType = "perp") {
  const msg = decodeFrame(rawText);
  if (!msg || typeof msg !== "object") return null;
  if (msg.op === "pong") return { kind: "pong" };
  if (msg.op === "subscribe" || msg.op === "unsubscribe") {
    return { kind: "ack", op: msg.op, success: msg.success === true, channel: msg.result?.channel ?? msg.params?.channel ?? null };
  }

  const ch = msg.channel;
  const data = msg.data;
  if (!ch || data == null) return null;

  if (ch === "allTicker" || ch === "ticker") {
    const rows = Array.isArray(data) ? data : [data];
    const items = rows.map((r) => {
      if (typeof r?.s !== "string" || !r.s) return null;
      return {
        symbol: String(r.s),
        marketType,
        lastPrice: num(r.c),
        change24h: num(r.p),
        changePct24h: num(r.P),
        openPrice: num(r.o),
        highPrice: num(r.h),
        lowPrice: num(r.l),
        volume24h: num(r.v),
        quoteVolume24hUsd: num(r.q),
        vwap: num(r.w),
        askPrice: num(r.a),
        askSize: num(r.A),
        bidPrice: num(r.b),
        bidSize: num(r.B),
        eventTime: num(r.E)
      };
    }).filter((item) => item && tickerFields.some((field) => item[field] !== null));
    return items.length ? { kind: "tickers", marketType, items } : null;
  }

  if (ch === "allMarkPrice" || ch === "markPrice") {
    if (marketType !== "perp") return null;
    const rows = Array.isArray(data) ? data : [data];
    const items = rows.map((r) => {
      if (typeof r?.s !== "string" || !r.s) return null;
      return {
        symbol: String(r.s),
        marketType: "perp",
        markPrice: num(r.p),
        indexPrice: num(r.i),
        openInterestBase: num(r.oi),
        fundingRateHourly: num(r.r),
        nextFundingTime: num(r.T),
        eventTime: num(r.E)
      };
    }).filter((item) => item && markFields.some((field) => item[field] !== null));
    return items.length ? { kind: "markPrices", marketType: "perp", items } : null;
  }

  if (ch === "l2Book") {
    const symbol = data.s;
    if (typeof symbol !== "string" || !symbol) return null;
    const book = normalizeOrderbook(data.b, data.a);
    if (!book) return null;
    return {
      kind: "orderbook",
      marketType,
      symbol,
      ...book,
      updateId: num(data.u),
      eventTime: num(data.E),
      fetchedAt: new Date().toISOString()
    };
  }

  if (ch === "trade") {
    const rows = Array.isArray(data) ? data : [data];
    const items = rows.map((r) => {
      if (typeof r?.s !== "string" || !r.s) return null;
      const price = num(r.p);
      const qty = num(r.q);
      if (!(price > 0 && qty > 0) || !Number.isFinite(price * qty)) return null;
      const sideRaw = String(r.S || "").toUpperCase();
      return {
        id: String(r.t ?? `${r.s}-${r.T ?? r.E}-${price}-${qty}-${sideRaw}`),
        symbol: String(r.s),
        marketType,
        side: sideRaw === "SELL" ? "sell" : "buy",
        price,
        qty,
        notionalUsd: price * qty,
        timeMs: num(r.T) ?? num(r.E) ?? Date.now()
      };
    }).filter(Boolean);
    return items.length ? { kind: "trades", marketType, items } : null;
  }

  return null;
}

const tickerFields = [
  "lastPrice", "change24h", "changePct24h", "openPrice", "highPrice", "lowPrice",
  "volume24h", "quoteVolume24hUsd", "vwap", "bidPrice", "askPrice", "bidSize", "askSize"
];
const markFields = ["markPrice", "indexPrice", "openInterestBase", "fundingRateHourly", "nextFundingTime"];
const CHANNEL_STALL_MS = 40_000;

/** Rows are shared by the UI's ordered array and symbol Map; patch them in place.
 * Missing fields mean "unchanged", not zero. A batch reports first-to-final direction. */
function merge(marketsMap, items, marks) {
  const changes = new Map();
  if (!marketsMap || !Array.isArray(items)) return changes;
  for (const item of items) {
    const row = marketsMap.get(item?.symbol);
    if (!row || (item.marketType && row.marketType !== item.marketType) || (marks && row.marketType !== "perp")) continue;
    const prevPrice = changes.get(item.symbol)?.prevPrice ?? (row.markPrice || row.lastPrice || 0);
    let updated = false;
    for (const field of marks ? markFields : tickerFields) {
      const value = item[field];
      if (!Number.isFinite(value) || (field.endsWith("Price") && value <= 0)) continue;
      row[field] = value;
      updated = true;
    }
    if (!updated) continue;
    if (!marks && row.lastPrice > 0) {
      if (row.marketType === "spot") row.markPrice = row.indexPrice = row.lastPrice;
      else if (!(row.markPrice > 0)) row.markPrice = row.lastPrice;
    }
    if (row.marketType === "perp") {
      row.openInterestUsd = num(row.openInterestBase * row.markPrice, 0);
      if (marks && Number.isFinite(item.fundingRateHourly)) row.fundingApr = computeFundingApr(item.fundingRateHourly);
    }
    row.basisBps = computeBasisBps(row.markPrice, row.indexPrice);
    const nextPrice = row.markPrice || row.lastPrice || 0;
    const dir = nextPrice > prevPrice ? "up" : nextPrice < prevPrice ? "down" : "flat";
    changes.set(item.symbol, { prevPrice, nextPrice, dir });
  }
  return changes;
}

export function applyTickerDeltas(marketsMap, tickerItems) {
  return merge(marketsMap, tickerItems, false);
}

export function applyMarkPriceDeltas(marketsMap, markItems) {
  return merge(marketsMap, markItems, true);
}

/**
 * Live dual-socket manager (Perps + Spot) with heartbeat, exponential backoff reconnect,
 * dynamic symbol subscription switching, pause/resume, and rolling tick-rate telemetry.
 */
export function createSodexLiveStream({
  network = "mainnet",
  onStatus = () => {},
  onTickers = () => {},
  onMarkPrices = () => {},
  onOrderbook = () => {},
  onTrades = () => {},
  WebSocketImpl = globalThis.WebSocket,
  clock = globalThis,
  now = Date.now,
  random = Math.random
} = {}) {
  let currentNetwork = Object.hasOwn(SODEX_WS_ENDPOINTS, network) ? network : "mainnet";
  let running = false;
  let generation = 0;
  let paused = false;
  let closed = false;
  let activeSymbol = null;
  let activeMarketType = "perp";

  const sockets = { perp: null, spot: null };
  const connected = { perp: false, spot: false };
  const reconnecting = new Set();
  const retryCounts = { perp: 0, spot: 0 };
  const retryTimers = { perp: null, spot: null };
  const startedMs = { perp: 0, spot: 0 };
  const lastChannelMs = { perp: { tickers: null, markPrices: null }, spot: { tickers: null } };
  let activeBookStartedMs = null;
  let lastActiveBookMs = null;
  let awaitingBookRecovery = false;
  let lastMessageMs = null;
  const batches = [];
  let tickCount = 0;
  let head = 0;
  let pingTimer = null;

  function hasInitialData(kind) {
    return Object.values(lastChannelMs[kind]).every((ms) => ms !== null);
  }
  function ready(kind) {
    return connected[kind] && hasInitialData(kind) && !(awaitingBookRecovery && activeMarketType === kind);
  }
  function bookStalled(kind, time) {
    return activeSymbol !== null && activeMarketType === kind && activeBookStartedMs !== null &&
      time - (lastActiveBookMs ?? activeBookStartedMs) > CHANNEL_STALL_MS;
  }
  function stalled(kind, time) {
    return sockets[kind] !== null && (bookStalled(kind, time) ||
      Object.values(lastChannelMs[kind]).some((ms) => time - (ms ?? startedMs[kind]) > CHANNEL_STALL_MS));
  }

  // Count updates (one per symbol or print), not frames. Store only one count
  // per arrival time, and expire it even when no new messages arrive.
  function prune(time) {
    while (head < batches.length && batches[head].time <= time - 60000) tickCount -= batches[head++].count;
    if (head && head * 2 >= batches.length) {
      batches.splice(0, head);
      head = 0;
    }
  }
  function recordTick(count = 1) {
    const time = now();
    prune(time);
    const last = batches.at(-1);
    if (last?.time === time) last.count += count;
    else batches.push({ time, count });
    tickCount += count;
  }

  function getStatusPayload() {
    const time = now();
    prune(time);
    const dataStalled = stalled("perp", time) || stalled("spot", time);
    const state = closed ? "closed"
      : paused ? "paused"
      : !WebSocketImpl ? "polling"
      : dataStalled ? "reconnecting"
      : ready("perp") && ready("spot") ? "live"
      : (reconnecting.size ? "reconnecting" : "connecting");
    return {
      state,
      network: currentNetwork,
      perpConnected: connected.perp,
      spotConnected: connected.spot,
      ticksPerMin: tickCount,
      lastMessageMs
    };
  }

  function emitStatus() {
    onStatus(getStatusPayload());
  }

  function sendJson(kind, payload) {
    const ws = sockets[kind];
    if (connected[kind] && ws?.readyState === 1) {
      try { ws.send(JSON.stringify(payload)); } catch { /* ignore send race */ }
    }
  }

  function subscribeActiveOn(kind) {
    if (!connected[kind] || !activeSymbol || activeMarketType !== kind) return;
    activeBookStartedMs = now();
    lastActiveBookMs = null;
    sendJson(kind, { op: "subscribe", params: { channel: "l2Book", symbol: activeSymbol } });
    sendJson(kind, { op: "subscribe", params: { channel: "trade", symbols: [activeSymbol] } });
  }

  function unsubscribeActiveOn(kind, symbol) {
    if (!symbol) return;
    sendJson(kind, { op: "unsubscribe", params: { channel: "l2Book", symbol } });
    sendJson(kind, { op: "unsubscribe", params: { channel: "trade", symbols: [symbol] } });
  }

  function teardownSocket(kind) {
    if (retryTimers[kind] !== null) {
      clock.clearTimeout(retryTimers[kind]);
      retryTimers[kind] = null;
    }
    const ws = sockets[kind];
    sockets[kind] = null;
    connected[kind] = false;
    for (const channel of Object.keys(lastChannelMs[kind])) lastChannelMs[kind][channel] = null;
    if (activeMarketType === kind) activeBookStartedMs = lastActiveBookMs = null;
    if (ws) {
      try {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        ws.close();
      } catch { /* ignore */ }
    }
  }

  function connectSocket(kind) {
    if (!running || closed || paused || !WebSocketImpl) return;
    teardownSocket(kind);

    const url = SODEX_WS_ENDPOINTS[currentNetwork][kind === "spot" ? "spot" : "perps"];
    let ws;
    try {
      ws = new WebSocketImpl(url);
    } catch {
      scheduleReconnect(kind);
      return;
    }
    sockets[kind] = ws;
    startedMs[kind] = now();

    ws.onopen = () => {
      if (sockets[kind] !== ws || closed || paused) return;
      connected[kind] = true;
      startedMs[kind] = now();
      sendJson(kind, { op: "subscribe", params: { channel: "allTicker" } });
      if (kind === "perp") {
        sendJson(kind, { op: "subscribe", params: { channel: "allMarkPrice" } });
      }
      subscribeActiveOn(kind);
      emitStatus();
    };

    ws.onmessage = (event) => {
      if (sockets[kind] !== ws || closed || paused) return;
      const frame = decodeFrame(event.data);
      if (frame?.op === "ping") {
        lastMessageMs = now();
        sendJson(kind, { op: "pong" });
        return;
      }
      const parsed = parseWsMessage(frame, kind);
      if (!parsed) return;
      lastMessageMs = now();
      if (parsed.kind === "ack") {
        if (parsed.op === "subscribe" && !parsed.success) {
          teardownSocket(kind);
          scheduleReconnect(kind);
        }
        return;
      }
      if (parsed.kind === "pong") return;
      const wasUnhealthy = reconnecting.has(kind) || !ready(kind) || stalled(kind, lastMessageMs);
      const activeBook = parsed.kind === "orderbook" && parsed.symbol === activeSymbol && kind === activeMarketType;
      if (Object.hasOwn(lastChannelMs[kind], parsed.kind)) lastChannelMs[kind][parsed.kind] = lastMessageMs;
      if (activeBook) {
        lastActiveBookMs = lastMessageMs;
        awaitingBookRecovery = false;
      }
      const recovered = wasUnhealthy && ready(kind) && !stalled(kind, lastMessageMs);
      // Any market frame resets the backoff, but only healthy channels end recovery.
      retryCounts[kind] = 0;
      if (recovered) reconnecting.delete(kind);
      if (parsed.kind === "tickers") {
        recordTick(parsed.items.length);
        onTickers(parsed.items, kind);
      } else if (parsed.kind === "markPrices") {
        recordTick(parsed.items.length);
        onMarkPrices(parsed.items);
      } else if (parsed.kind === "orderbook") {
        recordTick(1);
        if (activeBook) onOrderbook(parsed);
      } else if (parsed.kind === "trades") {
        recordTick(parsed.items.length);
        const matching = parsed.items.filter((t) => t.symbol === activeSymbol && t.marketType === activeMarketType);
        if (matching.length) onTrades(matching);
      }
      if (recovered) emitStatus();
    };

    ws.onerror = ws.onclose = () => {
      if (sockets[kind] !== ws) return;
      teardownSocket(kind);
      scheduleReconnect(kind);
    };
  }

  function scheduleReconnect(kind) {
    if (!running || closed || paused || retryTimers[kind] !== null) return;
    reconnecting.add(kind);
    retryCounts[kind] += 1;
    const ceiling = Math.min(15000, 1000 * 2 ** Math.min(4, retryCounts[kind] - 1));
    const delayMs = Math.round(ceiling * (0.8 + 0.2 * random()));
    const epoch = generation;
    retryTimers[kind] = clock.setTimeout(() => {
      if (epoch !== generation) return;
      retryTimers[kind] = null;
      connectSocket(kind);
    }, delayMs);
    emitStatus();
  }

  function startHeartbeat() {
    if (!running || !WebSocketImpl || pingTimer !== null) return;
    const epoch = generation;
    pingTimer = clock.setInterval(() => {
      if (!running || epoch !== generation) return;
      const time = now();
      for (const kind of ["perp", "spot"]) {
        if (stalled(kind, time)) {
          // A fresh subscription gets a grace period, but a known book outage
          // is not recovered until the replacement actually delivers that book.
          if (bookStalled(kind, time)) awaitingBookRecovery = true;
          teardownSocket(kind);
          scheduleReconnect(kind);
        } else if (connected[kind]) {
          sendJson(kind, { op: "ping" });
        }
      }
      emitStatus();
    }, 15_000);
  }

  function start() {
    if (running || closed) return;
    running = true;
    paused = false;
    connectSocket("perp");
    connectSocket("spot");
    startHeartbeat();
    emitStatus();
  }

  function stopTransports() {
    generation += 1;
    running = false;
    if (pingTimer !== null) clock.clearInterval(pingTimer);
    pingTimer = null;
    teardownSocket("perp");
    teardownSocket("spot");
    reconnecting.clear();
    awaitingBookRecovery = false;
    retryCounts.perp = retryCounts.spot = 0;
  }

  function pause() {
    if (closed || paused) return;
    paused = true;
    stopTransports();
    emitStatus();
  }

  function resume() {
    if (!paused || closed) return;
    start();
  }

  function setActiveSymbol(symbol, marketType = "perp") {
    if (closed || (symbol != null && (typeof symbol !== "string" || !/^[\w-]{1,64}$/.test(symbol)))) return;
    const nextType = String(marketType).toLowerCase() === "spot" ? "spot" : "perp";
    if (activeSymbol === symbol && activeMarketType === nextType) return;
    if (activeSymbol) unsubscribeActiveOn(activeMarketType, activeSymbol);
    activeSymbol = symbol || null;
    activeMarketType = nextType;
    activeBookStartedMs = lastActiveBookMs = null;
    awaitingBookRecovery = false;
    if (activeSymbol && !paused && !closed) {
      subscribeActiveOn(activeMarketType);
    }
  }

  function setNetwork(nextNetwork) {
    if (closed || nextNetwork === currentNetwork || !Object.hasOwn(SODEX_WS_ENDPOINTS, nextNetwork)) return;
    const restart = running;
    stopTransports();
    currentNetwork = nextNetwork;
    activeSymbol = null;
    batches.length = head = tickCount = 0;
    lastMessageMs = null;
    if (restart) start();
    else emitStatus();
  }

  function close() {
    if (closed) return;
    closed = true;
    paused = false;
    stopTransports();
    emitStatus();
  }

  return {
    start,
    pause,
    resume,
    setActiveSymbol,
    setNetwork,
    close,
    getStatus: getStatusPayload,
    isPaused: () => paused
  };
}
