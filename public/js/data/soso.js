/**
 * SoSoDesk — browser-safe SoSoValue OpenAPI proxy adapter and normalizers.
 *
 * Architecture & Security Boundary:
 * - Never calls `openapi.sosovalue.com` directly from the browser (which would
 *   expose the API key or fail CORS). Every request flows through the same-origin
 *   `/api/soso/*` Cloudflare Pages Function (or `scripts/dev-server.mjs` locally).
 * - If the proxy is unreachable (e.g. offline static hosting), falls back cleanly
 *   to `/data/snapshot.json` while marking provenance `mode: "snapshot"`.
 * - Optional user-supplied BYOK keys are sent only via the `x-soso-api-key`
 *   request header and are never persisted server-side.
 */

/** Cache TTL reference (seconds) mirrored from `functions/api/soso/[[path]].js`. */
const SOSO_TTL = Object.freeze({
  "etfs/summary-history": 300,
  indices: 600,
  "indices/market-snapshot": 300,
  "indices/constituents": 600,
  "news/pick": 120,
  "news/hot": 120,
  "macro/events": 1800,
  "macro/fomc-probabilities": 1800
});

/** Human-readable display labels for SoSoValue SSI sector index tickers. */
const INDEX_LABELS = Object.freeze({
  ssimag7: "SSI MAG7",
  ssipayfi: "SSI PayFi",
  ssilayer1: "SSI Layer 1",
  ssidefi: "SSI DeFi",
  ssiai: "SSI AI",
  ssirwa: "SSI RWA",
  ssicefi: "SSI CeFi",
  ssimeme: "SSI Meme",
  ssidepin: "SSI DePIN",
  ssilayer2: "SSI Layer 2",
  ssisocialfi: "SSI SocialFi",
  ssigamefi: "SSI GameFi",
  ssinft: "SSI NFT"
});

/** Flagship 5 SSI sectors pinned to the 2+3 treemap heatmap on the Desk view. */
const PRIORITY_INDICES = Object.freeze(["ssimag7", "ssipayfi", "ssilayer1", "ssidefi", "ssiai"]);
const INDEX_TICKER = /^[a-z0-9_-]{2,24}$/;

/**
 * Upstream `/indices/{ticker}/constituents` returns CoinGecko-style slug names
 * (e.g. `"bitcoin"`, `"bittensor"`, `"bitcoin-cash"`). Map common slugs across
 * MAG7, PayFi, Layer 1, DeFi, and AI indices to concise trading tickers.
 */
const CONSTITUENT_TICKERS = Object.freeze({
  bitcoin: "BTC",
  ethereum: "ETH",
  "binance-coin": "BNB",
  binancecoin: "BNB",
  solana: "SOL",
  xrp: "XRP",
  ripple: "XRP",
  dogecoin: "DOGE",
  hyperliquid: "HYPE",
  chainlink: "LINK",
  avalanche: "AVAX",
  cardano: "ADA",
  sui: "SUI",
  tron: "TRX",
  stellar: "XLM",
  "bitcoin-cash": "BCH",
  litecoin: "LTC",
  ecash: "XEC",
  safepal: "SFP",
  "trust-wallet": "TWT",
  hedera: "HBAR",
  "hedera-hashgraph": "HBAR",
  toncoin: "TON",
  polkadot: "DOT",
  near: "NEAR",
  "near-protocol": "NEAR",
  aptos: "APT",
  aave: "AAVE",
  uniswap: "UNI",
  ethena: "ENA",
  jupiter: "JUP",
  pancakeswap: "CAKE",
  "lido-dao": "LDO",
  maker: "MKR",
  sky: "SKY",
  bittensor: "TAO",
  worldcoin: "WLD",
  "venice-token": "VVV",
  render: "RENDER",
  "render-token": "RENDER",
  "fetch-ai": "FET",
  "artificial-superintelligence-alliance": "FET",
  "akash-network": "AKT",
  "virtuals-protocol": "VIRTUAL",
  "internet-computer": "ICP",
  "the-graph": "GRT"
});

/** Memoized static offline fallback snapshot promise so it is fetched at most once. */
let snapshotPromise = null;

function num(value, fallback = 0) {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function nullableNum(value) {
  return num(value, null);
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function headersFor(byokKey) {
  const headers = { accept: "application/json" };
  const key = String(byokKey || "").trim();
  if (key) headers["x-soso-api-key"] = key;
  return headers;
}

function queryString(params = {}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params || {})) {
    if (value !== undefined && value !== null && value !== "") query.set(key, String(value));
  }
  const text = query.toString();
  return text ? `?${text}` : "";
}

async function fetchJson(url, byokKey) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(url, {
      headers: headersFor(byokKey), redirect: "error", mode: "same-origin",
      cache: byokKey ? "no-store" : "default", signal: controller.signal
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
}

function snapshotKey(path) {
  return String(path).replace(/indices\/([^/]+)\//i, (match, ticker) => `indices/${ticker.toLowerCase()}/`);
}

async function loadSnapshot() {
  if (!snapshotPromise) {
    snapshotPromise = fetchJson("/data/snapshot.json").catch(() => {
      snapshotPromise = null;
      return null;
    });
  }
  return snapshotPromise;
}

function syntheticSnapshotEnvelope(path, data, generatedAt) {
  const dynamicKey = path.startsWith("indices/") && path.endsWith("/market-snapshot") ? "indices/market-snapshot"
    : path.startsWith("indices/") && path.endsWith("/constituents") ? "indices/constituents"
      : path;
  return {
    ok: true,
    mode: "snapshot",
    fallbackReason: "upstream_error",
    endpoint: `/openapi/v1/${path}`,
    fetchedAt: generatedAt || new Date().toISOString(),
    ttlSec: SOSO_TTL[dynamicKey] || 300,
    data
  };
}

async function fetchSosoEndpoint(path, params, byokKey) {
  try {
    const envelope = await fetchJson(`/api/soso/${path}${queryString(params)}`, byokKey);
    if (envelope?.ok !== true || !["live", "cached", "snapshot"].includes(envelope.mode) || !Object.hasOwn(envelope, "data")) {
      throw new Error("Invalid proxy envelope");
    }
    return envelope;
  } catch {
    const snapshot = await loadSnapshot();
    const key = snapshotKey(path);
    const data = snapshot?.soso && Object.prototype.hasOwnProperty.call(snapshot.soso, key)
      ? snapshot.soso[key]
      : null;
    return syntheticSnapshotEnvelope(path, data, snapshot?.sosoGeneratedAt || snapshot?.generatedAt);
  }
}

function provenanceOf(envelope) {
  return {
    mode: envelope?.mode || "snapshot",
    endpoint: envelope?.endpoint || "/openapi/v1/unknown",
    fetchedAt: envelope?.fetchedAt || null,
    ttlSec: envelope?.ttlSec ?? null
  };
}

function normalizeEtfHistory(data) {
  const series = (Array.isArray(data) ? data : []).filter(Boolean).map((row) => ({
    date: String(row.date || ""),
    netInflowUsd: num(row.total_net_inflow),
    totalNetAssetsUsd: num(row.total_net_assets),
    totalValueTradedUsd: num(row.total_value_traded),
    cumNetInflowUsd: num(row.cum_net_inflow)
  })).filter((row) => /^\d{4}-\d{2}-\d{2}$/.test(row.date)).sort((a, b) => a.date.localeCompare(b.date)).slice(-14);
  return {
    series,
    days: series,
    history: series,
    flow5dUsd: series.slice(-5).reduce((sum, row) => sum + row.netInflowUsd, 0),
    flow1dUsd: series.at(-1)?.netInflowUsd ?? 0
  };
}

function rateBounds(label) {
  const match = typeof label === "string" && /^\s*(\d+(?:\.\d+)?)\s*[-\u2013\u2014]\s*(\d+(?:\.\d+)?)\s*$/.exec(label);
  if (!match) return null;
  const low = Number(match[1]), high = Number(match[2]);
  return Number.isFinite(high) && high > low ? [low, high] : null;
}

export function normalizeFomc(data) {
  const ranges = Array.isArray(data?.rate_ranges) ? data.rate_ranges : [];
  const meetings = Array.isArray(data?.meetings) ? data.meetings : [];
  const next = meetings[0] || null;
  const odds = Array.isArray(next?.probabilities) ? next.probabilities : [];
  const probabilities = ranges.map((range, index) => ({
    range,
    index,
    pct: nullableNum(odds[index])
  }));
  const distribution = probabilities.filter((row) => row.pct !== null && row.pct > 0 && row.pct <= 100);
  const likeliest = distribution.reduce((best, row) => (best === null || row.pct > best.pct ? row : best), null);
  const current = rateBounds(data?.current_rate_range ?? data?.current_range ?? data?.current_target_range ??
    next?.current_rate_range ?? next?.current_range ?? next?.current_target_range);
  let hold = 0, cut = 0, hike = 0;
  let classified = Boolean(current && likeliest);
  if (classified) {
    for (const { range, pct } of probabilities) {
      const bounds = rateBounds(range);
      if (!bounds || (pct !== null && (pct < 0 || pct > 100))) { classified = false; break; }
      if (bounds[0] === current[0] && bounds[1] === current[1]) {
        if (pct === null) { classified = false; break; }
        hold += pct;
      } else if (bounds[1] <= current[0]) cut += pct ?? 0;
      else if (bounds[0] >= current[1]) hike += pct ?? 0;
      else { classified = false; break; }
    }
  }

  return {
    meetingDate: next?.meeting_date || null,
    likeliestRange: likeliest ? likeliest.range : null,
    likeliestOddsPct: likeliest?.pct ?? null,
    holdOddsPct: classified ? hold : null,
    cutOddsPct: classified ? cut : null,
    hikeOddsPct: classified ? hike : null,
    biasScore: classified ? clamp(45 + hold * 0.35 + cut * 0.25 - hike * 0.35, 0, 100) : 50,
    distribution,
    asOf: data?.as_of ?? null
  };
}

const HIGH_IMPACT_RE = /fomc|interest rate|cpi|pce|gdp|payroll|unemployment|powell|nonfarm/i;

function eventWindowUtc(dateString, releaseTime) {
  const match = /^(\d{4}-\d{2}-\d{2})(?:T(.+))?$/.exec(String(dateString || ""));
  if (!match) return null;
  const date = match[1];
  const midnight = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(midnight) || !new Date(midnight).toISOString().startsWith(date)) return null;
  const time = releaseTime ?? match[2];
  if (time == null) return { startMs: midnight, endMs: Date.parse(`${date}T23:59:59Z`) };
  if (typeof time !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?$/.test(time)) return null;
  const ms = Date.parse(`${date}T${time}${/Z|[+-]/.test(time) ? "" : "Z"}`);
  return Number.isFinite(ms) ? { startMs: ms, endMs: ms } : null;
}

export function normalizeMacroEvents(data, nowMs = Date.now()) {
  const flattened = [];
  for (const day of Array.isArray(data) ? data : []) {
    for (const event of Array.isArray(day?.events) ? day.events : []) {
      const name = typeof event === "string" ? event : event?.name;
      const window = eventWindowUtc(day.date, event?.time ?? day.time);
      if (!window || typeof name !== "string" || !name) continue;
      const { startMs, endMs } = window;
      flattened.push({
        name: String(name),
        date: String(day.date),
        timestampUtc: endMs,
        // Signed distance to the nearest possible release instant; zero throughout an untimed event day.
        hoursAway: (clamp(nowMs, startMs, endMs) - nowMs) / 3_600_000,
        highImpact: HIGH_IMPACT_RE.test(String(name))
      });
    }
  }
  const events = flattened
    .filter((event) => event.hoursAway >= -6)
    .sort((a, b) => a.hoursAway - b.hoursAway || a.timestampUtc - b.timestampUtc);
  const nextHighImpactEvent = events.find((event) => event.highImpact && event.hoursAway >= 0) || null;
  return { events, nextHighImpactEvent };
}

function normalizeSsiSnapshot(ticker, data) {
  return {
    ticker,
    label: Object.hasOwn(INDEX_LABELS, ticker) ? INDEX_LABELS[ticker] : ticker.toUpperCase(),
    price: num(data?.price),
    changePct24h: num(data?.change_pct_24h) * 100,
    roi7d: num(data?.roi_7d) * 100,
    roi1m: num(data?.roi_1m) * 100,
    raw: data || null
  };
}

/**
 * Converts SoSoValue `/indices/{ticker}/constituents` payload into sorted weight rows.
 * Unknown slugs are shortened cleanly (upper-cased, hyphen stripped) so UI labels stay compact.
 */
function normalizeConstituents(data) {
  return (Array.isArray(data) ? data : []).filter(Boolean).map((row) => {
    const rawSym = String(row.symbol || "").trim().toLowerCase();
    const mapped = Object.hasOwn(CONSTITUENT_TICKERS, rawSym)
      ? CONSTITUENT_TICKERS[rawSym] : rawSym.split("-")[0].toUpperCase();
    return {
      currencyId: String(row.currency_id ?? ""),
      symbol: mapped,
      weightPct: num(row.weight, -1) * 100
    };
  }).filter((row) => row.symbol && row.weightPct >= 0 && row.weightPct <= 100).sort((a, b) => b.weightPct - a.weightPct);
}

/** Normalizes `/news/pick` and `/news/hot` feed items into a consistent display model. */
function normalizeNews(data) {
  return (Array.isArray(data?.list) ? data.list : []).filter(Boolean).map((row) => ({
    id: String(row.id ?? ""),
    title: String(row.title || ""),
    source: String(row.nick_name || row.author || "SoSoValue"),
    sourceUrl: String(row.source_link || ""),
    releaseTime: num(row.release_time),
    tags: Array.isArray(row.tags) ? row.tags.map(String) : []
  })).filter((row) => row.id || row.title);
}

/**
 * Derives the conservative aggregate data mode across all fetched envelopes:
 * any fallback downgrades the overall badge to `"snapshot"`; otherwise `"cached"`
 * or `"live"`.
 */
function deriveOverallMode(envelopes) {
  const modes = envelopes.map((envelope) => envelope?.mode || "snapshot");
  if (modes.includes("snapshot")) return "snapshot";
  if (modes.includes("cached")) return "cached";
  return "live";
}

/** Queries `/api/health` to inspect proxy key configuration without revealing secrets. */
export async function fetchHealth(byokKey) {
  return fetchJson("/api/health", byokKey);
}

/**
 * Fetches constituent weights for any selected SSI sector index on demand
 * (e.g. `ssipayfi`, `ssilayer1`, `ssidefi`, `ssiai`) so switching heatmap tiles
 * displays authentic sector holdings rather than reusing MAG7 weights.
 */
export async function fetchIndexConstituents(ticker, byokKey) {
  const safeTicker = typeof ticker === "string" ? ticker : "";
  if (!INDEX_TICKER.test(safeTicker)) {
    return { ticker: safeTicker, constituents: [], provenance: provenanceOf(null) };
  }
  const envelope = await fetchSosoEndpoint(`indices/${safeTicker}/constituents`, {}, byokKey);
  return {
    ticker: safeTicker,
    constituents: normalizeConstituents(envelope?.data),
    provenance: provenanceOf(envelope)
  };
}

/**
 * Loads the complete SoSoValue macro, ETF, SSI index, and news intelligence bundle
 * needed to score the Market Regime gauge and populate the Desk workspace.
 */
export async function fetchDeskIntelligence(byokKey) {
  const requests = {
    etf: ["etfs/summary-history", { symbol: "BTC", country_code: "US", limit: 14 }],
    fomc: ["macro/fomc-probabilities", {}],
    macro: ["macro/events", {}],
    indices: ["indices", {}],
    news: ["news/pick", { page: 1, page_size: 20, language: "en" }]
  };

  const entries = await Promise.all(
    Object.entries(requests).map(async ([key, [path, params]]) => [key, await fetchSosoEndpoint(path, params, byokKey)])
  );
  const primary = Object.fromEntries(entries);

  // Pin flagship 5 SSI sectors in deterministic order; append extras only if fewer than 5 exist.
  const indexData = Array.isArray(primary.indices.data) ? primary.indices.data : [];
  const availableLower = new Set(indexData.filter((t) => typeof t === "string").map((t) => t.toLowerCase()).filter((t) => INDEX_TICKER.test(t)));
  const prioritized = PRIORITY_INDICES.filter((t) => !availableLower.size || availableLower.has(t));
  const extras = [...availableLower].filter((t) => !prioritized.includes(t));
  const tickers = [...prioritized, ...extras].slice(0, 5);
  const [constituentsEnvelope, ...snapshotEnvelopes] = await Promise.all([
    fetchSosoEndpoint("indices/ssimag7/constituents", {}, byokKey),
    ...tickers.map((ticker) => fetchSosoEndpoint(`indices/${ticker}/market-snapshot`, {}, byokKey))
  ]);

  const ssiIndices = tickers.map((ticker, index) => normalizeSsiSnapshot(ticker, snapshotEnvelopes[index]?.data));
  const constituentsMap = { ssimag7: normalizeConstituents(constituentsEnvelope?.data) };
  const allEnvelopes = [...Object.values(primary), ...snapshotEnvelopes, constituentsEnvelope];

  return {
    etfBtcHistory: normalizeEtfHistory(primary.etf.data),
    fomc: normalizeFomc(primary.fomc.data),
    macroEvents: normalizeMacroEvents(primary.macro.data),
    ssiIndices,
    constituentsMap,
    newsPick: normalizeNews(primary.news.data),
    provenance: {
      etf: provenanceOf(primary.etf),
      fomc: provenanceOf(primary.fomc),
      macro: provenanceOf(primary.macro),
      indices: provenanceOf(primary.indices),
      news: provenanceOf(primary.news)
    },
    overallMode: deriveOverallMode(allEnvelopes),
    fetchedAt: new Date().toISOString()
  };
}
