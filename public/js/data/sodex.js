/**
 * SoSoDesk — Browser-Safe SoDEX Public REST v1 Adapter (`sodex.js`)
 *
 * Transport Notes:
 * - Connects directly from the browser (`Access-Control-Allow-Origin: *` verified
 *   on both mainnet and testnet gateways) using unsigned public read endpoints.
 * - Used for initial market-universe hydration, 1h ATR(14) klines, initial recent
 *   trades backfill, read-only wallet inspection, and automatic fallback if
 *   WebSockets are unavailable (`sodex-ws.js`).
 */

import { computeBasisBps, computeFundingApr, normalizeOrderbook } from "../analytics-core.js";

/** Official unsigned public REST gateways for SoDEX Mainnet and Testnet. */
export const SODEX_ENDPOINTS = Object.freeze({
  mainnet: "https://mainnet-gw.sodex.dev/api/v1",
  testnet: "https://testnet-gw.sodex.dev/api/v1"
});

function num(value, fallback = 0) {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function nullableNum(value) {
  return num(value, null);
}

function networkBase(network = "mainnet") {
  if (!Object.hasOwn(SODEX_ENDPOINTS, network)) throw new TypeError("Invalid SoDEX network");
  return SODEX_ENDPOINTS[network];
}

function marketSegment(marketType = "perp") {
  if (marketType === "perp") return "perps";
  if (marketType === "spot") return "spot";
  throw new TypeError("Invalid market type");
}

const SYMBOL = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

function marketPath(symbol, marketType, network) {
  if (typeof symbol !== "string" || !SYMBOL.test(symbol)) throw new TypeError("Invalid market symbol");
  return `${networkBase(network)}/${marketSegment(marketType)}/markets/${symbol}`;
}

async function fetchJson(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(url, { headers: { accept: "application/json" }, signal: controller.signal, redirect: "error" });
    if (!response.ok) throw new Error(`SoDEX HTTP ${response.status}`);
    const body = await response.json();
    if (body?.code !== 0 || body.data == null) throw new Error("SoDEX response unavailable");
    return { data: body.data, timestamp: body.timestamp ?? null };
  } finally {
    clearTimeout(timeout);
  }
}

function rowsOf(data) {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.list)) return data.list;
  if (Array.isArray(data?.balances)) return data.balances;
  return [];
}

function normalizeMarketRow(row, marketType, markRow) {
  const isSpot = marketType === "spot";
  const lastPrice = num(row.lastPx ?? row.lastPrice ?? row.price);
  const markPrice = num(markRow?.markPrice ?? row.markPrice, lastPrice);
  const indexPrice = isSpot
    ? markPrice
    : nullableNum(markRow?.indexPrice ?? row.indexPrice);
  const openInterestBase = isSpot ? 0 : num(markRow?.openInterest ?? row.openInterest);
  const fundingRateHourly = isSpot ? 0 : nullableNum(markRow?.fundingRate) ?? nullableNum(row.fundingRate);
  const baseAsset = row.symbol.split(/[-_]/, 1)[0];

  return {
    symbol: String(row.symbol || ""),
    marketType,
    base: (isSpot ? baseAsset.replace(/^v(?=[A-Z])/, "") : baseAsset).toUpperCase(),
    lastPrice,
    markPrice,
    indexPrice,
    openInterestBase,
    openInterestUsd: num(openInterestBase * markPrice),
    fundingRateHourly,
    fundingApr: computeFundingApr(fundingRateHourly),
    nextFundingTime: nullableNum(markRow?.nextFundingTime ?? row.nextFundingTime),
    changePct24h: num(row.changePct),
    change24h: num(row.change),
    highPrice: num(row.highPx),
    lowPrice: num(row.lowPx),
    volume24h: num(row.volume),
    quoteVolume24hUsd: num(row.quoteVolume),
    vwap: num(row.vwap),
    bidPrice: num(row.bidPx),
    bidSize: num(row.bidSz),
    askPrice: num(row.askPx),
    askSize: num(row.askSz),
    openTime: nullableNum(row.openTime),
    closeTime: nullableNum(row.closeTime),
    basisBps: computeBasisBps(markPrice, indexPrice)
  };
}

/**
 * Fetches and joins Perp tickers, Perp mark-prices (funding + OI + index), and Spot
 * tickers into a single normalized array of market rows for the Desk Screener.
 * Uses `Promise.allSettled` so a partial spot/perp outage still displays live data.
 */
export async function fetchMarkets(network = "mainnet") {
  const base = networkBase(network);
  const perpTickersUrl = `${base}/perps/markets/tickers`;
  const perpMarksUrl = `${base}/perps/markets/mark-prices`;
  const spotTickersUrl = `${base}/spot/markets/tickers`;

  const [perpTickersR, perpMarksR, spotTickersR] = await Promise.allSettled([
    fetchJson(perpTickersUrl),
    fetchJson(perpMarksUrl),
    fetchJson(spotTickersUrl)
  ]);

  const perpTickers = perpTickersR.status === "fulfilled" ? rowsOf(perpTickersR.value.data) : [];
  const perpMarks = perpMarksR.status === "fulfilled" ? rowsOf(perpMarksR.value.data) : [];
  const spotTickers = spotTickersR.status === "fulfilled" ? rowsOf(spotTickersR.value.data) : [];
  if (!perpTickers.length && !spotTickers.length) {
    throw new Error("SoDEX markets unavailable");
  }

  const valid = (row) => typeof row?.symbol === "string" && SYMBOL.test(row.symbol);
  const marksBySymbol = new Map(perpMarks.filter(valid).map((row) => [row.symbol, row]));
  const markets = [
    ...perpTickers.filter(valid).map((row) => normalizeMarketRow(row, "perp", marksBySymbol.get(row.symbol))),
    ...spotTickers.filter(valid).map((row) => normalizeMarketRow(row, "spot", null))
  ].filter((row) => row.markPrice > 0);
  if (!markets.length) throw new Error("SoDEX markets unavailable");
  const perps = markets.filter((row) => row.marketType === "perp").length;

  return {
    markets,
    fetchedAt: new Date().toISOString(),
    endpoint: base,
    network,
    counts: { perps, spot: markets.length - perps }
  };
}

export async function fetchOrderbook(symbol, marketType = "perp", network = "mainnet", limit = 20) {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(num(limit, 20))));
  const endpoint = `${marketPath(symbol, marketType, network)}/orderbook?limit=${safeLimit}`;
  const { data } = await fetchJson(endpoint);
  const book = normalizeOrderbook(data?.bids, data?.asks);
  if (!book) throw new Error("Invalid SoDEX orderbook");

  return {
    ...book,
    blockHeight: nullableNum(data?.blockHeight),
    blockTime: nullableNum(data?.blockTime),
    updateId: nullableNum(data?.updateID ?? data?.updateId),
    fetchedAt: new Date().toISOString(),
    endpoint
  };
}

export async function fetchKlines(symbol, marketType = "perp", network = "mainnet", interval = "1h", limit = 48) {
  if (typeof interval !== "string" || !/^[1-9]\d{0,2}[smhdwM]$/.test(interval)) throw new TypeError("Invalid kline interval");
  const safeLimit = Math.max(1, Math.min(500, Math.floor(num(limit, 48))));
  const endpoint = `${marketPath(symbol, marketType, network)}/klines?interval=${interval}&limit=${safeLimit}`;
  const { data } = await fetchJson(endpoint);
  const candles = rowsOf(data).filter(Boolean).map((row) => ({
    t: num(row.t),
    o: num(row.o),
    h: num(row.h),
    l: num(row.l),
    c: num(row.c),
    v: num(row.v),
    q: num(row.q),
    n: num(row.n)
  })).filter((row) => row.t > 0 && row.o > 0 && row.h >= row.l && row.l > 0 && row.c > 0).sort((a, b) => a.t - b.t);

  return { candles, fetchedAt: new Date().toISOString(), endpoint };
}

export async function fetchTrades(symbol, marketType = "perp", network = "mainnet", limit = 25) {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(num(limit, 25))));
  const endpoint = `${marketPath(symbol, marketType, network)}/trades?limit=${safeLimit}`;
  const { data } = await fetchJson(endpoint);
  const trades = rowsOf(data).filter(Boolean).map((row) => {
    const price = nullableNum(row.p ?? row.price);
    const qty = nullableNum(row.q ?? row.qty ?? row.size);
    if (!(price > 0 && qty > 0) || !Number.isFinite(price * qty) || (row.s && row.s !== symbol)) return null;
    const sideRaw = String(row.S ?? row.side ?? "").toUpperCase();
    return {
      id: String(row.t ?? row.id ?? `${symbol}-${row.T ?? row.time}-${price}-${qty}-${sideRaw}`),
      symbol: String(row.s || symbol),
      marketType,
      side: sideRaw === "SELL" ? "sell" : "buy",
      price,
      qty,
      notionalUsd: price * qty,
      timeMs: nullableNum(row.T ?? row.time) ?? Date.now()
    };
  }).filter(Boolean).sort((a, b) => b.timeMs - a.timeMs);

  return { trades, fetchedAt: new Date().toISOString(), endpoint };
}

function normalizeBalance(row) {
  if (!row || typeof row !== "object" || (Object.getPrototypeOf(row) !== Object.prototype && Object.getPrototypeOf(row) !== null)) {
    throw new Error("Malformed SoDEX balance row");
  }
  const valuesFor = (keys) => keys.filter((key) => Object.hasOwn(row, key)).map((key) => row[key]);
  const balance = valuesFor(["balance", "available", "amount", "total", "quantity"]).map(nullableNum).find(Number.isFinite);
  const assets = valuesFor(["asset", "symbol", "currency", "token"]);
  const usdValues = valuesFor(["usdValue", "usd_value", "valueUsd", "value_usd", "notionalUsd"]).map(nullableNum);
  if (balance === undefined || assets.some((v) => typeof v !== "string" || !v.trim()) || usdValues.includes(null)) {
    throw new Error("Malformed SoDEX balance row");
  }
  const asset = assets[0]?.trim() ?? "USDC";
  // Token units are not dollars. Only dollar-denominated balances can be
  // estimated without a quote; leave unpriced volatile assets out of total equity.
  const estimate = /^(?:v?usdc|usdt|usd)$/i.test(asset) ? balance : 0;
  const usdValue = usdValues[0] ?? estimate;
  return { ...row, asset, symbol: asset, balance, usdValue };
}

async function loadBalances(url) {
  const { data } = await fetchJson(url);
  if (![data, data?.list, data?.balances].some(Array.isArray)) throw new Error("Invalid SoDEX balance list");
  return rowsOf(data).map(normalizeBalance);
}

export async function fetchWalletBalances(address, network = "mainnet") {
  const base = networkBase(network);
  const normalizedAddress = String(address || "").trim();
  if (!/^0x[a-fA-F0-9]{40}$/.test(normalizedAddress)) throw new Error("Invalid EVM address");

  const evmEndpoint = `${base}/user/${encodeURIComponent(normalizedAddress)}/evm-balances`;
  const perpEndpoint = `${base}/perps/accounts/${encodeURIComponent(normalizedAddress)}/balances`;
  const [evm, perp] = await Promise.allSettled([
    loadBalances(evmEndpoint),
    loadBalances(perpEndpoint)
  ]);

  const errors = [];
  if (evm.status === "rejected") errors.push("evm");
  if (perp.status === "rejected") errors.push("perp");
  if (errors.length === 2) throw new Error("SoDEX wallet balances unavailable");
  const evmBalances = evm.value ?? [];
  const perpBalances = perp.value ?? [];
  const partialFailure = errors.length > 0;
  const totalUsdEst = partialFailure ? null : nullableNum([...evmBalances, ...perpBalances].reduce((sum, row) => sum + row.usdValue, 0));

  return {
    address: normalizedAddress,
    network,
    perpBalances,
    evmBalances,
    totalUsdEst,
    partialFailure,
    errors,
    fetchedAt: new Date().toISOString(),
    endpoint: `${perpEndpoint}, ${evmEndpoint}`
  };
}
