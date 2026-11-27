/**
 * SoSoDesk — Canonical Static Symbol Metadata Map (`symbol-map.js`)
 *
 * Bridges SoDEX trading symbols (e.g. `BTC-USD`, `vBTC_vUSDC`) to SoSoValue
 * ETF categories, SSI sector index tags, and catalyst keyword matchers used by
 * `Linked Catalysts` and opportunity news-mention scoring.
 *
 * Maintenance note:
 * - Set `etfSymbol: null` where no US/HK spot ETF exists in SoSoValue v1.
 * - `lookupSymbolMeta()` resolves exact match -> case-insensitive match ->
 *   stripped base asset (dropping leading `v` for tokenized spot assets).
 */

export const SYMBOL_MAP = Object.freeze({
  "BTC-USD": Object.freeze({ base: "BTC", etfSymbol: "BTC", ssiTags: ["ssimag7", "ssilayer1"], newsKeywords: ["bitcoin", "btc", "etf"] }),
  "ETH-USD": Object.freeze({ base: "ETH", etfSymbol: "ETH", ssiTags: ["ssimag7", "ssilayer1"], newsKeywords: ["ethereum", "eth", "ether"] }),
  "SOL-USD": Object.freeze({ base: "SOL", etfSymbol: "SOL", ssiTags: ["ssimag7", "ssilayer1"], newsKeywords: ["solana", "sol"] }),
  "HYPE-USD": Object.freeze({ base: "HYPE", etfSymbol: null, ssiTags: ["ssidefi"], newsKeywords: ["hyperliquid", "hype"] }),
  "SUI-USD": Object.freeze({ base: "SUI", etfSymbol: null, ssiTags: ["ssilayer1"], newsKeywords: ["sui"] }),
  "LINK-USD": Object.freeze({ base: "LINK", etfSymbol: "LINK", ssiTags: ["ssimag7", "ssidefi"], newsKeywords: ["chainlink", "link"] }),
  "AVAX-USD": Object.freeze({ base: "AVAX", etfSymbol: "AVAX", ssiTags: ["ssimag7", "ssilayer1"], newsKeywords: ["avalanche", "avax"] }),
  "ARB-USD": Object.freeze({ base: "ARB", etfSymbol: null, ssiTags: ["ssilayer1"], newsKeywords: ["arbitrum", "arb"] }),
  "DOGE-USD": Object.freeze({ base: "DOGE", etfSymbol: "DOGE", ssiTags: ["ssimag7"], newsKeywords: ["dogecoin", "doge"] }),
  "XRP-USD": Object.freeze({ base: "XRP", etfSymbol: "XRP", ssiTags: ["ssimag7", "ssipayfi"], newsKeywords: ["xrp", "ripple"] }),
  "BNB-USD": Object.freeze({ base: "BNB", etfSymbol: null, ssiTags: ["ssimag7", "ssilayer1"], newsKeywords: ["bnb", "binance"] }),
  "AAVE-USD": Object.freeze({ base: "AAVE", etfSymbol: null, ssiTags: ["ssidefi"], newsKeywords: ["aave"] }),
  "UNI-USD": Object.freeze({ base: "UNI", etfSymbol: null, ssiTags: ["ssidefi"], newsKeywords: ["uniswap", "uni"] }),
  "OP-USD": Object.freeze({ base: "OP", etfSymbol: null, ssiTags: ["ssilayer1"], newsKeywords: ["optimism", "op"] }),
  "NEAR-USD": Object.freeze({ base: "NEAR", etfSymbol: null, ssiTags: ["ssilayer1", "ssiai"], newsKeywords: ["near protocol", "near"] }),
  "APT-USD": Object.freeze({ base: "APT", etfSymbol: null, ssiTags: ["ssilayer1"], newsKeywords: ["aptos", "apt"] }),
  "ADA-USD": Object.freeze({ base: "ADA", etfSymbol: null, ssiTags: ["ssilayer1"], newsKeywords: ["cardano", "ada"] }),
  "LTC-USD": Object.freeze({ base: "LTC", etfSymbol: "LTC", ssiTags: ["ssipayfi"], newsKeywords: ["litecoin", "ltc"] }),
  "DOT-USD": Object.freeze({ base: "DOT", etfSymbol: "DOT", ssiTags: ["ssilayer1"], newsKeywords: ["polkadot", "dot"] }),
  "TON-USD": Object.freeze({ base: "TON", etfSymbol: null, ssiTags: ["ssilayer1"], newsKeywords: ["toncoin", "ton"] }),
  "vBTC_vUSDC": Object.freeze({ base: "BTC", etfSymbol: "BTC", ssiTags: ["ssimag7", "ssilayer1"], newsKeywords: ["bitcoin", "btc", "tokenized bitcoin"] }),
  "vETH_vUSDC": Object.freeze({ base: "ETH", etfSymbol: "ETH", ssiTags: ["ssimag7", "ssilayer1"], newsKeywords: ["ethereum", "eth", "tokenized ether"] }),
  "vSOL_vUSDC": Object.freeze({ base: "SOL", etfSymbol: "SOL", ssiTags: ["ssimag7", "ssilayer1"], newsKeywords: ["solana", "sol", "tokenized solana"] }),
  "vTSLA_vUSDC": Object.freeze({ base: "TSLA", etfSymbol: null, ssiTags: [], newsKeywords: ["tesla", "tsla", "tokenized stock"] }),
  "vQQQ_vUSDC": Object.freeze({ base: "QQQ", etfSymbol: null, ssiTags: [], newsKeywords: ["nasdaq", "qqq", "tokenized stock"] })
});

const bySymbol = new Map();
const byBase = new Map();
for (const [symbol, meta] of Object.entries(SYMBOL_MAP)) {
  Object.freeze(meta.newsKeywords);
  Object.freeze(meta.ssiTags);
  bySymbol.set(symbol.toUpperCase(), meta);
  // Perp metadata precedes wrapped-spot metadata and is canonical for the base.
  if (!byBase.has(meta.base)) byBase.set(meta.base, meta);
}

export function lookupSymbolMeta(symbol) {
  if (typeof symbol !== "string") return null;
  const upper = symbol.trim().toUpperCase();
  const base = upper.split(/[-_]/, 1)[0];
  return bySymbol.get(upper) ?? byBase.get(base) ?? (base.startsWith("V") ? byBase.get(base.slice(1)) : null) ?? null;
}

export default SYMBOL_MAP;
