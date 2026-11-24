/**
 * SoSoDesk — browser-safe SoDEX public REST adapter.
 * No API key is required for these unsigned market and wallet read endpoints.
 */

import { computeBasisBps, computeFundingApr } from "../analytics-core.js";

export const SODEX_ENDPOINTS = Object.freeze({
  mainnet: "https://mainnet-gw.sodex.dev/api/v1",
  testnet: "https://testnet-gw.sodex.dev/api/v1"
});

function num(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function nullableNum(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function networkBase(network = "mainnet") {
  return SODEX_ENDPOINTS[network] || SODEX_ENDPOINTS.mainnet;
}

function marketSegment(marketType = "perp") {
  return String(marketType).toLowerCase() === "spot" ? "spot" : "perps";
}

async function fetchJson(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(url, { headers: { accept: "application/json" }, signal: controller.signal });
    if (!response.ok) throw new Error(`SoDEX HTTP ${response.status}`);
    const body = await response.json();
    if (!body || body.code !== 0) throw new Error("SoDEX response unavailable");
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
  const markPrice = isSpot
    ? num(row.markPrice ?? row.lastPx)
    : num(markRow?.markPrice ?? row.markPrice ?? row.lastPx);
  const indexPrice = isSpot
    ? markPrice
    : num(markRow?.indexPrice ?? row.indexPrice ?? row.markPrice ?? row.lastPx);
  const openInterestBase = isSpot ? 0 : num(markRow?.openInterest ?? row.openInterest);
  const fundingRateHourly = isSpot ? 0 : num(markRow?.fundingRate ?? row.fundingRate);

  return {
    symbol: String(row.symbol || ""),
    marketType,
    base: String(row.symbol || "").split(/[-_]/)[0].replace(/^v/i, "").toUpperCase(),
    lastPrice,
    markPrice,
    indexPrice,
    openInterestBase,
    openInterestUsd: openInterestBase * markPrice,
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

  const marksBySymbol = new Map(perpMarks.map((row) => [String(row.symbol || ""), row]));
  const markets = [
    ...perpTickers.map((row) => normalizeMarketRow(row, "perp", marksBySymbol.get(String(row.symbol || "")))),
    ...spotTickers.map((row) => normalizeMarketRow(row, "spot", null))
  ].filter((row) => row.symbol);

  return {
    markets,
    fetchedAt: new Date().toISOString(),
    endpoint: base,
    network: SODEX_ENDPOINTS[network] ? network : "mainnet",
    counts: { perps: perpTickers.length, spot: spotTickers.length }
  };
}

function normalizeLevels(levels) {
  return (Array.isArray(levels) ? levels : [])
    .map((level) => {
      if (!Array.isArray(level) || level.length < 2) return null;
      const price = nullableNum(level[0]);
      const qty = nullableNum(level[1]);
      return price !== null && qty !== null && price > 0 && qty > 0 ? [price, qty] : null;
    })
    .filter(Boolean);
}

export async function fetchOrderbook(symbol, marketType = "perp", network = "mainnet", limit = 20) {
  const base = networkBase(network);
  const segment = marketSegment(marketType);
  const safeLimit = Math.max(1, Math.min(100, Math.floor(num(limit, 20))));
  const endpoint = `${base}/${segment}/markets/${encodeURIComponent(symbol)}/orderbook?limit=${safeLimit}`;
  const { data } = await fetchJson(endpoint);
  const bids = normalizeLevels(data?.bids);
  const asks = normalizeLevels(data?.asks);
  const bestBid = bids.length ? bids[0][0] : null;
  const bestAsk = asks.length ? asks[0][0] : null;
  const midPrice = bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : (bestBid ?? bestAsk);

  return {
    bids,
    asks,
    midPrice,
    blockHeight: nullableNum(data?.blockHeight),
    blockTime: nullableNum(data?.blockTime),
    updateId: nullableNum(data?.updateID ?? data?.updateId),
    fetchedAt: new Date().toISOString(),
    endpoint
  };
}

export async function fetchKlines(symbol, marketType = "perp", network = "mainnet", interval = "1h", limit = 48) {
  const base = networkBase(network);
  const segment = marketSegment(marketType);
  const safeLimit = Math.max(1, Math.min(500, Math.floor(num(limit, 48))));
  const safeInterval = encodeURIComponent(interval || "1h");
  const endpoint = `${base}/${segment}/markets/${encodeURIComponent(symbol)}/klines?interval=${safeInterval}&limit=${safeLimit}`;
  const { data } = await fetchJson(endpoint);
  const candles = rowsOf(data).map((row) => ({
    t: num(row.t),
    o: num(row.o),
    h: num(row.h),
    l: num(row.l),
    c: num(row.c),
    v: num(row.v),
    q: num(row.q),
    n: num(row.n)
  })).filter((row) => row.t > 0 && row.o > 0 && row.h > 0 && row.l > 0 && row.c > 0);

  return { candles, fetchedAt: new Date().toISOString(), endpoint };
}

function normalizeBalance(row) {
  if (!row || typeof row !== "object") return null;
  const asset = row.asset || row.symbol || row.currency || row.token || "USDC";
  const balance = num(row.balance ?? row.available ?? row.amount ?? row.total ?? row.quantity);
  const usdValue = num(row.usdValue ?? row.usd_value ?? row.valueUsd ?? row.value_usd ?? row.notionalUsd ?? balance);
  return { ...row, asset, symbol: asset, balance, usdValue };
}

function extractBalances(data) {
  if (Array.isArray(data)) return data.map(normalizeBalance).filter(Boolean);
  if (Array.isArray(data?.balances)) return data.balances.map(normalizeBalance).filter(Boolean);
  if (Array.isArray(data?.list)) return data.list.map(normalizeBalance).filter(Boolean);
  return [];
}

async function fetchJsonLenient(url) {
  try {
    return await fetchJson(url);
  } catch {
    return { data: null, timestamp: null };
  }
}

export async function fetchWalletBalances(address, network = "mainnet") {
  const base = networkBase(network);
  const normalizedAddress = String(address || "").trim();
  if (!/^0x[a-fA-F0-9]{40}$/.test(normalizedAddress)) throw new Error("Invalid EVM address");

  const subaccountsEndpoint = `${base}/user/${encodeURIComponent(normalizedAddress)}/subaccounts`;
  const evmEndpoint = `${base}/user/${encodeURIComponent(normalizedAddress)}/evm-balances`;
  const perpEndpoint = `${base}/perps/accounts/${encodeURIComponent(normalizedAddress)}/balances`;
  const [evm, perp] = await Promise.all([
    fetchJsonLenient(evmEndpoint),
    fetchJsonLenient(perpEndpoint)
  ]);

  const evmBalances = extractBalances(evm.data);
  const perpBalances = extractBalances(perp.data);
  const totalUsdEst = [...evmBalances, ...perpBalances].reduce((sum, row) => sum + (Number.isFinite(row.usdValue) ? row.usdValue : 0), 0);

  return {
    address: normalizedAddress,
    network: SODEX_ENDPOINTS[network] ? network : "mainnet",
    perpBalances,
    evmBalances,
    totalUsdEst,
    fetchedAt: new Date().toISOString(),
    endpoint: subaccountsEndpoint
  };
}
