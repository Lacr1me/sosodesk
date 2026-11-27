/**
 * SoSoDesk — bundled SoSoValue fallback snapshot.
 * Values follow the documented SoSoValue v1 response `data` shapes (not the outer
 * `{ code, message, data }` wrapper). This module is imported by the Cloudflare
 * Pages Function and by scripts/capture-snapshot.mjs.
 */

export const SOSO_SNAPSHOT_GENERATED_AT = "2026-11-25T06:00:00.000Z";

// The snapshot is shared by all requests in a warm isolate. A consumer must not
// be able to mutate tomorrow's fallback by sorting today's returned array.
function freezeCapture(value) {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) freezeCapture(child);
    Object.freeze(value);
  }
  return value;
}

export const SOSO_SNAPSHOT = freezeCapture({
  "etfs/summary-history": [
    { date: "2026-11-25", total_net_inflow: -38400000, total_value_traded: 2918400000, total_net_assets: 59864000000, cum_net_inflow: 13421000000 },
    { date: "2026-11-24", total_net_inflow: -52100000, total_value_traded: 3382200000, total_net_assets: 60218000000, cum_net_inflow: 13459400000 },
    { date: "2026-11-23", total_net_inflow: 17600000, total_value_traded: 2546100000, total_net_assets: 60493000000, cum_net_inflow: 13511500000 },
    { date: "2026-11-20", total_net_inflow: -44800000, total_value_traded: 3157400000, total_net_assets: 60175000000, cum_net_inflow: 13493900000 },
    { date: "2026-11-19", total_net_inflow: -25100000, total_value_traded: 2799600000, total_net_assets: 60641000000, cum_net_inflow: 13538700000 },
    { date: "2026-11-18", total_net_inflow: 82400000, total_value_traded: 3012800000, total_net_assets: 60922000000, cum_net_inflow: 13563800000 },
    { date: "2026-11-17", total_net_inflow: -16200000, total_value_traded: 2478300000, total_net_assets: 60396000000, cum_net_inflow: 13481400000 },
    { date: "2026-11-16", total_net_inflow: 28700000, total_value_traded: 2384500000, total_net_assets: 60728000000, cum_net_inflow: 13497600000 },
    { date: "2026-11-13", total_net_inflow: -93600000, total_value_traded: 3641200000, total_net_assets: 59983000000, cum_net_inflow: 13468900000 },
    { date: "2026-11-12", total_net_inflow: 41300000, total_value_traded: 2867300000, total_net_assets: 61146000000, cum_net_inflow: 13562500000 },
    { date: "2026-11-11", total_net_inflow: 12900000, total_value_traded: 2315900000, total_net_assets: 60891000000, cum_net_inflow: 13521200000 },
    { date: "2026-11-10", total_net_inflow: -68500000, total_value_traded: 3268800000, total_net_assets: 60437000000, cum_net_inflow: 13508300000 },
    { date: "2026-11-09", total_net_inflow: 105200000, total_value_traded: 3420500000, total_net_assets: 61254000000, cum_net_inflow: 13576800000 },
    { date: "2026-11-06", total_net_inflow: 76800000, total_value_traded: 2981400000, total_net_assets: 60782000000, cum_net_inflow: 13471600000 }
  ],

  "macro/fomc-probabilities": {
    // The capture records forecasts, not the prevailing target at capture time.
    current_rate_range: null,
    rate_ranges: ["300-325", "325-350", "350-375", "375-400", "400-425", "425-450"],
    meetings: [
      { meeting_date: "2026-12-09", probabilities: ["0.0", "18.5", "61.4", "20.1", "0.0", null] },
      { meeting_date: "2027-01-27", probabilities: ["5.2", "30.8", "48.7", "15.3", "0.0", "0.0"] },
      { meeting_date: "2027-03-17", probabilities: ["12.4", "35.6", "38.9", "12.4", "0.7", null] },
      { meeting_date: "2027-04-28", probabilities: ["18.8", "37.2", "32.5", "10.4", "1.1", null] }
    ],
    as_of: 1795586400000
  },

  "macro/events": [
    { date: "2026-11-26", events: ["US Core PCE Price Index (Oct)", "US GDP Second Estimate (Q3)", "US Initial Jobless Claims"] },
    { date: "2026-11-27", events: ["US Black Friday Retail Sales Commentary", "ECB Financial Stability Review"] },
    { date: "2026-12-01", events: ["US ISM Manufacturing PMI", "Fed Chair Powell Speech"] },
    { date: "2026-12-04", events: ["US Nonfarm Payrolls", "US Unemployment Rate"] },
    { date: "2026-12-09", events: ["FOMC Interest Rate Decision", "FOMC Press Conference"] }
  ],

  "indices": ["ssimag7", "ssipayfi", "ssilayer1", "ssidefi", "ssiai"],

  "indices/ssimag7/market-snapshot": { price: 21.84, change_pct_24h: -0.0068, roi_7d: 0.0142, roi_1m: 0.057, roi_3m: 0.214, roi_1y: 0.182, ytd: -0.118 },
  "indices/ssipayfi/market-snapshot": { price: 16.27, change_pct_24h: 0.0041, roi_7d: 0.0228, roi_1m: 0.083, roi_3m: 0.167, roi_1y: 0.236, ytd: 0.094 },
  "indices/ssilayer1/market-snapshot": { price: 18.93, change_pct_24h: -0.0117, roi_7d: -0.0084, roi_1m: 0.031, roi_3m: 0.126, roi_1y: 0.098, ytd: -0.162 },
  "indices/ssidefi/market-snapshot": { price: 12.46, change_pct_24h: -0.0189, roi_7d: -0.0265, roi_1m: -0.014, roi_3m: 0.082, roi_1y: 0.044, ytd: -0.231 },
  "indices/ssiai/market-snapshot": { price: 9.72, change_pct_24h: 0.0136, roi_7d: 0.0419, roi_1m: 0.118, roi_3m: 0.294, roi_1y: 0.387, ytd: 0.143 },

  "indices/ssimag7/constituents": [
    { currency_id: "1673723677362319867", symbol: "btc", weight: 0.31 },
    { currency_id: "1673723677362319868", symbol: "eth", weight: 0.24 },
    { currency_id: "1673723677362319869", symbol: "sol", weight: 0.12 },
    { currency_id: "1673723677362319870", symbol: "xrp", weight: 0.08 },
    { currency_id: "1673723677362319871", symbol: "bnb", weight: 0.08 },
    { currency_id: "1673723677362319872", symbol: "doge", weight: 0.06 },
    { currency_id: "1673723677362319873", symbol: "link", weight: 0.05 },
    { currency_id: "1673723677362319874", symbol: "avax", weight: 0.06 }
  ],

  "news/pick": {
    page: 1,
    page_size: 20,
    total: 3,
    list: [
      {
        id: "pick-20261125-etf-outflows",
        title: "US spot Bitcoin ETFs post fifth straight mixed session as five-day net outflows reach $142.8M",
        source_link: "https://sosovalue.com/research/us-spot-bitcoin-etf-flows-2026-11-25",
        release_time: 1795582800000,
        content: "<p>US spot Bitcoin ETF flows remain uneven heading into the Core PCE release.</p>",
        author: "SoSoValue Research",
        author_description: "ETF flow desk",
        author_avatar_url: "",
        nick_name: "SoSoValue Research",
        is_blue_verified: 1,
        verified_type: "Business",
        category: 2,
        feature_image: "",
        matched_currencies: [{ symbol: "btc" }],
        tags: ["ETF", "BTC", "Flows"],
        media_info: [],
        quote_info: null
      },
      {
        id: "pick-20261125-sodex-depth",
        title: "On-chain CLOB liquidity concentrates in majors while long-tail perpetual funding stays elevated",
        source_link: "https://sosovalue.com/research/onchain-clob-liquidity-2026-11-25",
        release_time: 1795579200000,
        content: "<p>Orderbook depth remains concentrated in BTC, ETH, and SOL pairs.</p>",
        author: "Desk Notes",
        author_description: "Market microstructure analyst",
        author_avatar_url: "",
        nick_name: "Desk Notes",
        is_blue_verified: 0,
        verified_type: "Business",
        category: 2,
        feature_image: "",
        matched_currencies: [{ symbol: "btc" }, { symbol: "eth" }, { symbol: "sol" }],
        tags: ["SoDEX", "Liquidity", "Funding"],
        media_info: [],
        quote_info: null
      },
      {
        id: "pick-20261125-fedwatch",
        title: "FedWatch pricing leans toward a December hold as traders wait for Core PCE",
        source_link: "https://sosovalue.com/research/fedwatch-december-hold-2026-11-25",
        release_time: 1795575600000,
        content: "<p>Rate probabilities continue to favor no change at the December FOMC meeting.</p>",
        author: "Macro Radar",
        author_description: "Macro strategist",
        author_avatar_url: "",
        nick_name: "Macro Radar",
        is_blue_verified: 1,
        verified_type: "Business",
        category: 3,
        feature_image: "",
        matched_currencies: [],
        tags: ["FOMC", "Macro", "PCE"],
        media_info: [],
        quote_info: null
      }
    ]
  },

  "news/hot": {
    page: 1,
    page_size: 20,
    total: 4,
    list: [
      {
        id: 2026112501,
        title: "Bitcoin steadies near $60,000 as traders reduce leverage before US Core PCE",
        source_link: "https://sosovalue.xyz/news/cluster/2026112501",
        release_time: 1795585200000,
        content: "<p>Bitcoin consolidated while perpetual funding cooled across major venues.</p>",
        author: "SoSoValue News",
        nick_name: "SoSoValue News",
        tags: ["BTC", "Macro", "PCE"]
      },
      {
        id: 2026112502,
        title: "US spot Bitcoin ETF five-day net flow stands at approximately negative $142.8 million",
        source_link: "https://sosovalue.xyz/news/cluster/2026112502",
        release_time: 1795581600000,
        content: "<p>ETF flow data showed continued but moderating redemptions.</p>",
        author: "SoSoValue News",
        nick_name: "SoSoValue News",
        tags: ["ETF", "BTC"]
      },
      {
        id: 2026112503,
        title: "AI-linked crypto indexes outperform while DeFi breadth remains weak",
        source_link: "https://sosovalue.xyz/news/cluster/2026112503",
        release_time: 1795578000000,
        content: "<p>SSI AI outperformed the broader complex over the latest 24-hour session.</p>",
        author: "SoSoValue News",
        nick_name: "SoSoValue News",
        tags: ["SSI", "AI", "DeFi"]
      },
      {
        id: 2026112504,
        title: "Tokenized equity markets see thin overnight books ahead of the US holiday session",
        source_link: "https://sosovalue.xyz/news/cluster/2026112504",
        release_time: 1795574400000,
        content: "<p>Liquidity thinned across tokenized equity pairs before the holiday-shortened week.</p>",
        author: "SoSoValue News",
        nick_name: "SoSoValue News",
        tags: ["Tokenized Stocks", "Liquidity"]
      }
    ]
  }
});

function queryInteger(params, key, fallback) {
  if (!params.has(key)) return fallback;
  const values = params.getAll(key);
  if (values.length !== 1 || !/^\d+$/.test(values[0])) return null;
  const value = Number(values[0]);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function isoDay(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().startsWith(value);
}

function etfHistory(rows, params) {
  // These aggregate rows have no per-row asset or jurisdiction: the capture
  // is specifically the US spot BTC series, newest session first.
  if (params.getAll("symbol").some((v) => v.toUpperCase() !== "BTC") ||
      params.getAll("country_code").some((v) => v.toUpperCase() !== "US")) return [];
  const starts = params.getAll("start_date");
  const ends = params.getAll("end_date");
  if (![...starts, ...ends].every(isoDay)) return [];
  const limit = queryInteger(params, "limit", rows.length);
  if (limit === null) return [];
  return rows.filter(({ date }) => starts.every((v) => date >= v) && ends.every((v) => date <= v)).slice(0, limit);
}

function newsPage(capture, params) {
  const page = queryInteger(params, "page", capture.page);
  const size = queryInteger(params, "page_size", capture.page_size);
  if (page === null || size === null) {
    return { page: page ?? capture.page, page_size: size ?? capture.page_size, total: 0, list: [] };
  }
  const categories = params.getAll("category");
  const matches = params.getAll("language").some((v) => v.toLowerCase() !== "en")
    ? []
    : capture.list.filter((row) => categories.every((v) => row.category != null && String(row.category) === v));
  const start = (page - 1) * size;
  return { page, page_size: size, total: matches.length, list: matches.slice(start, start + size) };
}

export function getSosoSnapshotData(endpointPath, query) {
  if (!endpointPath || typeof endpointPath !== "string") return null;
  const normalized = endpointPath
    .replace(/^\/+/, "")
    .replace(/^openapi\/v1\//, "")
    .replace(/^indices\/([a-z0-9_-]{2,24})\//i, (_, ticker) => `indices/${ticker.toLowerCase()}/`);
  if (!Object.hasOwn(SOSO_SNAPSHOT, normalized)) return null;
  const capture = SOSO_SNAPSHOT[normalized];
  if (!query) return capture;
  const params = new URLSearchParams(query);
  if (normalized === "etfs/summary-history") return etfHistory(capture, params);
  if (normalized === "news/pick" || normalized === "news/hot") return newsPage(capture, params);
  return capture;
}
