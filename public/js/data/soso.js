/**
 * SoSoDesk — browser-safe SoSoValue proxy adapter and normalizers.
 * Calls only the same-origin /api/soso/* proxy (plus optional BYOK header), never
 * openapi.sosovalue.com directly, and gracefully falls back to /data/snapshot.json.
 */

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

const PRIORITY_INDICES = Object.freeze(["ssimag7", "ssipayfi", "ssilayer1", "ssidefi", "ssiai"]);

const CONSTITUENT_TICKERS = Object.freeze({
  bitcoin: "BTC",
  ethereum: "ETH",
  "binance-coin": "BNB",
  solana: "SOL",
  xrp: "XRP",
  ripple: "XRP",
  dogecoin: "DOGE",
  hyperliquid: "HYPE",
  chainlink: "LINK",
  avalanche: "AVAX",
  cardano: "ADA",
  sui: "SUI",
  tron: "TRX"
});

let snapshotPromise = null;

function num(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function nullableNum(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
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
  const response = await fetch(url, { headers: headersFor(byokKey) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

function snapshotKey(path) {
  return String(path).replace(/indices\/([^/]+)\//i, (match, ticker) => `indices/${ticker.toLowerCase()}/`);
}

async function loadSnapshot() {
  if (!snapshotPromise) {
    snapshotPromise = fetch("/data/snapshot.json", { headers: { accept: "application/json" } })
      .then((response) => (response.ok ? response.json() : null))
      .catch(() => null);
  }
  const snapshot = await snapshotPromise;
  if (!snapshot) snapshotPromise = null;
  return snapshot;
}

function syntheticSnapshotEnvelope(path, data, generatedAt) {
  const dynamicKey = path.startsWith("indices/") && path.endsWith("/market-snapshot") ? "indices/market-snapshot"
    : path.startsWith("indices/") && path.endsWith("/constituents") ? "indices/constituents"
      : path;
  return {
    ok: true,
    mode: "snapshot",
    fallbackReason: "missing_key",
    endpoint: `/openapi/v1/${path}`,
    fetchedAt: generatedAt || new Date().toISOString(),
    ttlSec: SOSO_TTL[dynamicKey] || 300,
    data
  };
}

async function fetchSosoEndpoint(path, params, byokKey) {
  try {
    const envelope = await fetchJson(`/api/soso/${path}${queryString(params)}`, byokKey);
    if (!envelope || envelope.ok !== true) throw new Error("proxy unavailable");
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
  const rowsDesc = (Array.isArray(data) ? data : []).map((row) => ({
    date: String(row.date || ""),
    netInflowUsd: num(row.total_net_inflow),
    totalNetAssetsUsd: num(row.total_net_assets),
    totalValueTradedUsd: num(row.total_value_traded),
    cumNetInflowUsd: num(row.cum_net_inflow)
  })).filter((row) => row.date);
  const series = rowsDesc.slice().sort((a, b) => a.date.localeCompare(b.date)).slice(-14);
  return {
    series,
    days: series,
    history: series,
    flow5dUsd: rowsDesc.slice(0, 5).reduce((sum, row) => sum + row.netInflowUsd, 0),
    flow1dUsd: rowsDesc.length ? rowsDesc[0].netInflowUsd : 0
  };
}

function normalizeFomc(data) {
  const ranges = Array.isArray(data?.rate_ranges) ? data.rate_ranges : [];
  const meetings = Array.isArray(data?.meetings) ? data.meetings : [];
  const next = meetings[0] || null;
  if (!next) return { meetingDate: null, likeliestRange: null, holdOddsPct: null, biasScore: 50 };

  const distribution = ranges.map((range, index) => ({
    range,
    index,
    pct: nullableNum(Array.isArray(next.probabilities) ? next.probabilities[index] : null)
  })).filter((row) => row.pct !== null && row.pct > 0);
  const likeliest = distribution.reduce((best, row) => (best === null || row.pct > best.pct ? row : best), null);
  const holdOddsPct = likeliest ? likeliest.pct : null;
  const cutPct = likeliest ? distribution.filter((row) => row.index < likeliest.index).reduce((sum, row) => sum + row.pct, 0) : 0;
  const hikePct = likeliest ? distribution.filter((row) => row.index > likeliest.index).reduce((sum, row) => sum + row.pct, 0) : 0;
  const biasScore = clamp(45 + (holdOddsPct || 0) * 0.35 + cutPct * 0.25 - hikePct * 0.35, 0, 100);

  return {
    meetingDate: next.meeting_date || null,
    likeliestRange: likeliest ? likeliest.range : null,
    holdOddsPct,
    biasScore,
    distribution,
    asOf: data?.as_of ?? null
  };
}

const HIGH_IMPACT_RE = /fomc|interest rate|cpi|pce|gdp|payroll|unemployment|powell|nonfarm/i;

function eventTimestampUtc(dateString) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateString || ""));
  if (!match) return null;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 13, 30, 0);
}

function normalizeMacroEvents(data, nowMs = Date.now()) {
  const flattened = [];
  for (const day of Array.isArray(data) ? data : []) {
    const eventMs = eventTimestampUtc(day.date);
    if (eventMs === null) continue;
    for (const name of Array.isArray(day.events) ? day.events : []) {
      flattened.push({
        name: String(name),
        date: String(day.date),
        timestampUtc: eventMs,
        hoursAway: Math.round(((eventMs - nowMs) / 3_600_000) * 10) / 10,
        highImpact: HIGH_IMPACT_RE.test(String(name))
      });
    }
  }
  const events = flattened
    .filter((event) => event.hoursAway >= -6)
    .sort((a, b) => a.timestampUtc - b.timestampUtc);
  const nextHighImpactEvent = events.find((event) => event.highImpact && event.hoursAway >= 0) || null;
  return { events, nextHighImpactEvent };
}

function normalizeSsiSnapshot(ticker, data) {
  return {
    ticker,
    label: INDEX_LABELS[ticker.toLowerCase()] || ticker.toUpperCase(),
    price: num(data?.price),
    changePct24h: num(data?.change_pct_24h) * 100,
    roi7d: num(data?.roi_7d) * 100,
    roi1m: num(data?.roi_1m) * 100,
    raw: data || null
  };
}

function normalizeConstituents(data) {
  return (Array.isArray(data) ? data : []).map((row) => {
    const rawSym = String(row.symbol || "").trim().toLowerCase();
    return {
      currencyId: String(row.currency_id || ""),
      symbol: CONSTITUENT_TICKERS[rawSym] || rawSym.toUpperCase(),
      weightPct: num(row.weight) * 100
    };
  }).filter((row) => row.symbol).sort((a, b) => b.weightPct - a.weightPct);
}

function normalizeNews(data) {
  return (Array.isArray(data?.list) ? data.list : []).map((row) => ({
    id: String(row.id ?? ""),
    title: String(row.title || ""),
    source: String(row.nick_name || row.author || "SoSoValue"),
    sourceUrl: String(row.source_link || ""),
    releaseTime: num(row.release_time),
    tags: Array.isArray(row.tags) ? row.tags.map(String) : []
  })).filter((row) => row.id || row.title);
}

function deriveOverallMode(envelopes) {
  const modes = envelopes.map((envelope) => envelope?.mode || "snapshot");
  if (modes.includes("snapshot")) return "snapshot";
  if (modes.includes("cached")) return "cached";
  return "live";
}

export async function fetchHealth(byokKey) {
  return fetchJson("/api/health", byokKey);
}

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

  const indexData = Array.isArray(primary.indices.data) ? primary.indices.data : [];
  const availableLower = new Set(indexData.map((item) => String(item).toLowerCase()));
  const prioritized = PRIORITY_INDICES.filter((t) => !availableLower.size || availableLower.has(t));
  const extras = indexData.map((item) => String(item).toLowerCase()).filter((t) => !prioritized.includes(t));
  const tickers = [...prioritized, ...extras].slice(0, 5);
  const snapshotEnvelopes = await Promise.all(
    tickers.map((ticker) => fetchSosoEndpoint(`indices/${ticker}/market-snapshot`, {}, byokKey))
  );
  const constituentsEnvelope = await fetchSosoEndpoint("indices/ssimag7/constituents", {}, byokKey);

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
