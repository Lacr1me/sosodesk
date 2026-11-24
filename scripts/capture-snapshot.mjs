#!/usr/bin/env node
/**
 * Capture a committed offline baseline for SoSoDesk.
 * SoSoValue fallback payloads come from functions/_lib/soso-snapshot.js (the same
 * module used by the proxy). Public SoDEX market data is fetched live without an
 * API key and trimmed to the most liquid rows for a compact committed snapshot.
 */

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SOSO_SNAPSHOT, SOSO_SNAPSHOT_GENERATED_AT } from "../functions/_lib/soso-snapshot.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const OUTPUT = path.join(ROOT, "public", "data", "snapshot.json");
const SODEX_MAINNET = "https://mainnet-gw.sodex.dev/api/v1";

async function fetchSodexData(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(url, { headers: { accept: "application/json" }, signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.json();
    if (!body || body.code !== 0) throw new Error("SoDEX nonzero response code");
    return body.data;
  } finally {
    clearTimeout(timeout);
  }
}

function numeric(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function topByQuoteVolume(rows, count = 25) {
  return (Array.isArray(rows) ? rows : [])
    .slice()
    .sort((a, b) => numeric(b.quoteVolume) - numeric(a.quoteVolume))
    .slice(0, count);
}

function settledValue(result, fallback) {
  return result.status === "fulfilled" ? result.value : fallback;
}

export async function captureSnapshot() {
  const endpoints = {
    perpTickers: `${SODEX_MAINNET}/perps/markets/tickers`,
    perpMarkPrices: `${SODEX_MAINNET}/perps/markets/mark-prices`,
    spotTickers: `${SODEX_MAINNET}/spot/markets/tickers`,
    btcOrderbook: `${SODEX_MAINNET}/perps/markets/BTC-USD/orderbook?limit=20`,
    btcKlines: `${SODEX_MAINNET}/perps/markets/BTC-USD/klines?interval=1h&limit=48`
  };

  const results = await Promise.allSettled(Object.values(endpoints).map(fetchSodexData));
  const [perpTickersR, perpMarkPricesR, spotTickersR, btcOrderbookR, btcKlinesR] = results;
  const errors = results
    .map((result, index) => ({ key: Object.keys(endpoints)[index], result }))
    .filter(({ result }) => result.status === "rejected")
    .map(({ key, result }) => ({ endpoint: key, error: result.reason instanceof Error ? result.reason.message : "fetch failed" }));

  const snapshot = {
    generatedAt: new Date().toISOString(),
    sosoGeneratedAt: SOSO_SNAPSHOT_GENERATED_AT,
    soso: SOSO_SNAPSHOT,
    sodex: {
      network: "mainnet",
      endpoint: SODEX_MAINNET,
      fetchedAt: new Date().toISOString(),
      perpTickers: topByQuoteVolume(settledValue(perpTickersR, []), 25),
      perpMarkPrices: settledValue(perpMarkPricesR, []).filter((row) => {
        const kept = new Set(topByQuoteVolume(settledValue(perpTickersR, []), 25).map((item) => item.symbol));
        return kept.has(row.symbol);
      }),
      spotTickers: topByQuoteVolume(settledValue(spotTickersR, []), 25),
      orderbooks: {
        "BTC-USD": settledValue(btcOrderbookR, { blockHeight: null, bids: [], asks: [] })
      },
      klines: {
        "BTC-USD": {
          interval: "1h",
          candles: settledValue(btcKlinesR, [])
        }
      },
      captureErrors: errors
    }
  };

  await mkdir(path.dirname(OUTPUT), { recursive: true });
  await writeFile(OUTPUT, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
  return { output: OUTPUT, errors, snapshot };
}

const invokedAs = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedAs === fileURLToPath(import.meta.url)) {
  captureSnapshot()
    .then(({ output, errors }) => {
      console.log(`snapshot written: ${output}`);
      if (errors.length) console.log(`partial capture warnings: ${errors.length}`);
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : "snapshot capture failed");
      process.exitCode = 1;
    });
}
