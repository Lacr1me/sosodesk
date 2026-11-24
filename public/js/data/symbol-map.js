/**
 * SoSoDesk — canonical static symbol map for major SoDEX markets.
 * ETF symbols are null where no US/HK spot ETF category exists in SoSoValue v1.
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

export function lookupSymbolMeta(symbol) {
  if (!symbol) return null;
  if (SYMBOL_MAP[symbol]) return SYMBOL_MAP[symbol];
  const upper = String(symbol).toUpperCase();
  const key = Object.keys(SYMBOL_MAP).find((item) => item.toUpperCase() === upper);
  if (key) return SYMBOL_MAP[key];
  const base = String(symbol).split(/[-_]/)[0].replace(/^v/i, "").toUpperCase();
  const fallbackKey = Object.keys(SYMBOL_MAP).find((item) => SYMBOL_MAP[item].base === base);
  return fallbackKey ? SYMBOL_MAP[fallbackKey] : null;
}

export default SYMBOL_MAP;
