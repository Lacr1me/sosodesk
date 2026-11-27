#!/usr/bin/env node
/**
 * Capture a committed offline baseline for SoSoDesk.
 * SoSoValue fallback payloads come from functions/_lib/soso-snapshot.js (the same
 * module used by the proxy). Public SoDEX market data is fetched live without an
 * API key and trimmed to the most liquid rows for a compact committed snapshot.
 */

import { randomUUID } from "node:crypto";
import { mkdir, open, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SOSO_SNAPSHOT, SOSO_SNAPSHOT_GENERATED_AT } from "../functions/_lib/soso-snapshot.js";
import { normalizeOrderbook } from "../public/js/analytics-core.js";
import { SODEX_ENDPOINTS } from "../public/js/data/sodex.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const OUTPUT = path.join(ROOT, "public", "data", "snapshot.json");
const SODEX_MAINNET = SODEX_ENDPOINTS.mainnet;

async function fetchSodexData(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(url, { redirect: "error", headers: { accept: "application/json" }, signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.json();
    if (!body || body.code !== 0) throw new Error("SoDEX nonzero response code");
    if (new URL(url).pathname.endsWith("/orderbook")) {
      if (!Array.isArray(body.data?.bids) || !Array.isArray(body.data?.asks)) throw new Error("Missing orderbook sides");
      return body.data;
    }
    const rows = Array.isArray(body.data) ? body.data : body.data?.list;
    if (!Array.isArray(rows)) throw new Error("Missing market rows");
    return rows.filter((row) => row && typeof row === "object");
  } finally {
    clearTimeout(timeout);
  }
}

function numeric(value) {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return 0;
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function topByQuoteVolume(rows, count = 25) {
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => typeof row.symbol === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(row.symbol) &&
      numeric(row.lastPx ?? row.lastPrice ?? row.price ?? row.markPrice) > 0)
    .sort((a, b) => numeric(b.quoteVolume) - numeric(a.quoteVolume))
    .slice(0, count);
}

function validCandle(row) {
  const [t, o, h, l, c] = [row.t, row.o, row.h, row.l, row.c].map(numeric);
  return t > 0 && l > 0 && l <= Math.min(o, c) && h >= Math.max(o, c);
}

async function writeSnapshot(output, snapshot) {
  await mkdir(path.dirname(output), { recursive: true });
  // Concurrent requests for the static snapshot must see the old or new JSON,
  // never a partly written document. Stage alongside the destination for rename.
  const staged = `${output}.${randomUUID()}.tmp`;
  const file = await open(staged, "wx");
  try {
    try { await file.writeFile(`${JSON.stringify(snapshot, null, 2)}\n`, "utf8"); }
    finally { await file.close(); }
    await rename(staged, output);
  } catch (error) {
    await unlink(staged).catch(() => {});
    throw error;
  }
}

/** The optional sink lets callers inspect a capture without replacing the offline baseline. */
export async function captureSnapshot({ output = OUTPUT, save = writeSnapshot } = {}) {
  const endpoints = {
    perpTickers: `${SODEX_MAINNET}/perps/markets/tickers`,
    perpMarkPrices: `${SODEX_MAINNET}/perps/markets/mark-prices`,
    spotTickers: `${SODEX_MAINNET}/spot/markets/tickers`,
    btcOrderbook: `${SODEX_MAINNET}/perps/markets/BTC-USD/orderbook?limit=20`,
    btcKlines: `${SODEX_MAINNET}/perps/markets/BTC-USD/klines?interval=1h&limit=48`
  };

  const results = await Promise.allSettled(Object.values(endpoints).map(fetchSodexData));
  const names = Object.keys(endpoints);
  const errors = results
    .map((result, index) => ({ key: names[index], result }))
    .filter(({ result }) => result.status === "rejected")
    .map(({ key, result }) => ({ endpoint: key, error: result.reason instanceof Error ? result.reason.message : "fetch failed" }));

  if (errors.length) throw new Error(`Incomplete SoDEX capture: ${errors.map((e) => `${e.endpoint}: ${e.error}`).join("; ")}`);
  const [perps, marks, spot, book, bars] = results.map((r) => r.value);
  const topPerps = topByQuoteVolume(perps);
  const spotTickers = topByQuoteVolume(spot);
  const keptPerpSymbols = new Set(topPerps.map((item) => item.symbol));
  const perpMarkPrices = marks.filter((row) => keptPerpSymbols.has(row.symbol) && numeric(row.markPrice) > 0 && numeric(row.indexPrice) > 0);
  const completeMarks = new Set(perpMarkPrices.map((row) => row.symbol));
  const candles = bars.filter(validCandle)
    .sort((a, b) => Number(a.t) - Number(b.t))
    .filter((row, i, sorted) => i === 0 || Number(row.t) !== Number(sorted[i - 1].t));
  if (!topPerps.length) throw new Error("Unusable SoDEX capture: perpTickers");
  if (!spotTickers.length) throw new Error("Unusable SoDEX capture: spotTickers");
  if (completeMarks.size !== keptPerpSymbols.size) throw new Error("Unusable SoDEX capture: perpMarkPrices");
  if (normalizeOrderbook(book.bids, book.asks)?.midPrice == null) throw new Error("Unusable SoDEX capture: btcOrderbook");
  // ATR(14) needs a prior close plus 14 distinct hourly bars.
  if (candles.length < 15) throw new Error("Unusable SoDEX capture: btcKlines");

  const generatedAt = new Date().toISOString();
  const snapshot = {
    generatedAt,
    sosoGeneratedAt: SOSO_SNAPSHOT_GENERATED_AT,
    soso: SOSO_SNAPSHOT,
    sodex: {
      network: "mainnet",
      endpoint: SODEX_MAINNET,
      fetchedAt: generatedAt,
      perpTickers: topPerps,
      perpMarkPrices,
      spotTickers,
      orderbooks: {
        "BTC-USD": book
      },
      klines: {
        "BTC-USD": {
          interval: "1h",
          candles
        }
      },
      captureErrors: errors
    }
  };

  await save(output, snapshot);
  return { output, errors, snapshot };
}

const invokedAs = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedAs && path.relative(invokedAs, fileURLToPath(import.meta.url)) === "") {
  captureSnapshot()
    .then(({ output }) => {
      console.log(`snapshot written: ${output}`);
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : "snapshot capture failed");
      process.exitCode = 1;
    });
}
