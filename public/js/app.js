/**
 * SoSoDesk — Main Real-Time Interactive Terminal Controller (v3)
 *
 * Architectural Overview:
 * - Zero external UI frameworks; pure native browser ES modules.
 * - Combines two live data transports:
 *     1. SoDEX public WebSockets (`sodex-ws.js`) for sub-second market deltas
 *        (`allTicker`, `allMarkPrice`), 500ms L2 order book frames (`l2Book`),
 *        and execution prints (`trade`), with automatic 5s REST fallback.
 *     2. Same-origin `/api/soso/*` proxy (`soso.js`) for SoSoValue macro, ETF,
 *        SSI sector indices, on-demand sector constituents, and news catalysts
 *        on a 120s tiered polling schedule to respect free API quotas.
 * - Security hygiene: every API-sourced string is inserted via `textContent` or
 *   escaped helpers, and external links enforce `https://` + `noopener noreferrer`.
 */

import {
  computeRegimeScore,
  computeBasisBps,
  computeFundingApr,
  computeFundingCost,
  walkOrderbookVwap,
  computeAtr14,
  computePositionSizing,
  computeOpportunityAndTradeability,
  evaluateRiskGate,
  buildRationale,
  repriceJournalEntry
} from "./analytics-core.js";

import {
  fetchMarkets,
  fetchOrderbook,
  fetchKlines,
  fetchTrades,
  fetchWalletBalances
} from "./data/sodex.js";
import {
  createSodexLiveStream,
  applyTickerDeltas,
  applyMarkPriceDeltas
} from "./data/sodex-ws.js";
import {
  fetchHealth,
  fetchDeskIntelligence,
  fetchIndexConstituents
} from "./data/soso.js";
import { lookupSymbolMeta } from "./data/symbol-map.js";
import {
  renderRegimeGauge,
  renderEtfBtcDualChart,
  renderOrderbookDepthChart,
  renderKlineStopChart,
  renderFundingDispersionBars
} from "./charts.js";
import {
  loadJournal,
  appendTicket,
  closeTicket,
  deleteTicket,
  clearJournal,
  downloadJson
} from "./journal-store.js";
import { openPrintableBrief, downloadBriefHtml } from "./brief-exporter.js";
import {
  createCustomSelect,
  closeAllCustomMenus,
  initCustomTooltips,
  createModalController,
  enhanceClearableInput,
  enhancePasswordToggle
} from "./ui-menus.js";

/* ==================== CONSTANTS & PERSISTENCE KEYS ==================== */

const BYOK_STORAGE = "sosodesk.byok.v1";
const THEME_STORAGE = "sosodesk.theme.v1";
const SAMPLE_WALLET = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const SOSO_POLL_INTERVAL_MS = 120_000; // 2-minute cadence stays well inside 10,000 calls/month free tier
const MAX_TRADE_ROWS = 40;
const OVERRIDE_MIN_CHARS = 6;

/** Human-friendly error copy mapped from `analytics-core.js` sizing failure codes. */
const SIZING_ERROR_LABELS = Object.freeze({
  invalid_equity: "Enter valid equity",
  invalid_risk_pct: "Enter valid risk %",
  invalid_stop_multiple: "Enter valid stop multiple",
  invalid_entry_price: "Waiting for quote",
  invalid_atr: "Waiting for ATR",
  zero_notional_after_caps: "Depth too thin for size"
});

/** Resolves initial theme from `?theme=light|dark`, persisted localStorage, or Dark default. */
function initialTheme() {
  const qp = new URLSearchParams(window.location.search).get("theme");
  if (qp === "light" || qp === "dark") return qp;
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE);
    if (saved === "light" || saved === "dark") return saved;
  } catch { /* ignore private-mode storage restrictions */ }
  return "dark";
}

/* ==================== CENTRAL APPLICATION STATE ==================== */

const state = {
  theme: initialTheme(),
  view: "desk",
  network: "mainnet",
  byokKey: loadByokKey(),
  health: null,
  intel: null,
  regime: null,
  marketsRaw: [],
  marketsBySymbol: new Map(), // O(1) lookup for WebSocket delta patching
  marketsScored: [],
  marketsFetchedAt: null,
  marketCounts: { perps: 0, spot: 0 },
  filterType: "all",
  tradeableOnly: true,
  searchQuery: "",
  sortBy: "compositeScore",
  sortDir: "desc",
  selectedSymbol: null,
  selectedSsi: "ssimag7",
  constituentsLoading: new Set(), // Tracks in-flight on-demand SSI constituent requests
  ticketSide: "short",
  ticketChartMode: "depth",
  equityUsd: 10000,
  riskPct: 1.0,
  stopAtrMultiple: 1.5,
  orderbook: null,
  klines: null,
  btcKlines: null,
  trades: [],
  quoteFetchedMs: 0,
  lastSizing: null,
  lastWalk: null,
  lastGate: null,
  lastFundingCost: null,
  lastAtr: null,
  lastRationale: "",
  journal: loadJournal(),
  clearJournalArmed: false,
  walletData: null,
  streamStatus: { state: "connecting", network: "mainnet", perpConnected: false, spotConnected: false, ticksPerMin: 0 },
  sosoNextSyncMs: Date.now() + SOSO_POLL_INTERVAL_MS,
  sosoSyncInFlight: false,
  prevPrices: { btc: null, eth: null, tk: null, obMid: null },
  lastTicketPaintMs: 0,
  lastEtfLivePx: null
};

let liveStream = null;
let pendingBookFrame = null;
let clearJournalTimer = null;
let ssiSelectMenu = null;
let tooltipController = null;
let modalController = null;
let searchInputControl = null;
let walletInputControl = null;
let byokToggleControl = null;

/* ==================== THEME, STORAGE & DOM HELPERS ==================== */

function applyTheme(theme) {
  state.theme = theme === "light" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", state.theme);
  const lbl = $("theme-label");
  if (lbl) lbl.textContent = state.theme === "dark" ? "Dark" : "Light";
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", state.theme === "dark" ? "#0a0a0a" : "#ffffff");
  try { window.localStorage.setItem(THEME_STORAGE, state.theme); } catch { /* ignore */ }
}

function loadByokKey() {
  try { return window.localStorage.getItem(BYOK_STORAGE) || ""; } catch { return ""; }
}

function saveByokKey(key) {
  try {
    if (key) window.localStorage.setItem(BYOK_STORAGE, key);
    else window.localStorage.removeItem(BYOK_STORAGE);
  } catch { /* ignore */ }
}

function $(id) { return document.getElementById(id); }

/**
 * Safe DOM element builder.
 * Always writes string children via `createTextNode` and `text` via `textContent`
 * to prevent HTML injection from third-party API payloads.
 */
function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null) continue;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = String(v);
    else node.setAttribute(k, String(v));
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child == null) continue;
    node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
}

/**
 * Triggers a zero-reflow 550ms green/red flash animation on a numeric cell when a
 * live price ticks up or down. Forces reflow only on the single flashed node to
 * restart the CSS keyframe cleanly if back-to-back ticks occur.
 */
function flash(node, dir) {
  if (!node || (dir !== "up" && dir !== "down")) return;
  node.classList.remove("tick-up", "tick-down");
  void node.offsetWidth;
  node.classList.add(dir === "up" ? "tick-up" : "tick-down");
  clearTimeout(node._flashT);
  node._flashT = setTimeout(() => node.classList.remove("tick-up", "tick-down"), 600);
}

/* ==================== NUMBER, DATE & URL FORMATTERS ==================== */

function fmtUsd(v, signed = false) {
  if (!Number.isFinite(v)) return "--";
  const sign = signed ? (v > 0 ? "+" : v < 0 ? "-" : "") : (v < 0 ? "-" : "");
  const abs = Math.abs(v);
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  return `${sign}$${abs.toFixed(2)}`;
}

function fmtPx(v, withDollar = true) {
  if (!Number.isFinite(v)) return "--";
  const prefix = withDollar ? "$" : "";
  if (v >= 1000) return `${prefix}${v.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}`;
  if (v >= 10) return `${prefix}${v.toFixed(2)}`;
  if (v >= 1) return `${prefix}${v.toFixed(3)}`;
  if (v >= 0.01) return `${prefix}${v.toFixed(4)}`;
  return `${prefix}${v.toFixed(5)}`;
}

function fmtQty(v) {
  if (!Number.isFinite(v)) return "--";
  if (v >= 10000) return `${(v / 1000).toFixed(1)}K`;
  if (v >= 1000) return v.toLocaleString("en-US", { maximumFractionDigits: 1 });
  if (v >= 10) return v.toFixed(2);
  if (v >= 0.1) return v.toFixed(3);
  return v.toFixed(4);
}

function fmtUtcTime(ms) {
  if (!Number.isFinite(ms)) return "--:--:--";
  try { return new Date(ms).toISOString().slice(11, 19); } catch { return "--:--:--"; }
}

/** Rejects `javascript:` / `data:` / non-HTTPS links before attaching to `<a href>`. */
function safeHttpsUrl(url) {
  if (typeof url !== "string") return null;
  const trimmed = url.trim();
  return trimmed.startsWith("https://") ? trimmed : null;
}

function timeAgo(ts) {
  if (!ts) return "--";
  const ms = typeof ts === "number" ? ts : Date.parse(ts);
  if (!Number.isFinite(ms)) return "--";
  const sec = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.round(sec / 60)}m`;
  if (sec < 86400) return `${Math.round(sec / 3600)}h`;
  return `${Math.round(sec / 86400)}d`;
}

function pluralize(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}

function showBanner(msg) {
  const banner = $("status-banner");
  if (!banner) return;
  if (!msg) { banner.classList.add("hidden"); return; }
  $("status-banner-text").textContent = msg;
  banner.classList.remove("hidden");
}

/* ==================== VIEW NAVIGATION & MODAL FOCUS ==================== */

function switchView(viewName) {
  state.view = viewName;
  closeAllCustomMenus();
  tooltipController?.hide(true);
  document.querySelectorAll(".view-section").forEach((sec) => {
    sec.classList.toggle("hidden", sec.id !== `view-${viewName}`);
  });
  document.querySelectorAll(".rail-item").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === viewName);
  });
  if (viewName === "method") {
    $("chart-funding-bars").innerHTML = renderFundingDispersionBars(state.marketsScored);
  }
  if (viewName === "journal") {
    renderJournals();
  }
}

function openModal(id, focusEl = null) {
  if (modalController) {
    modalController.open(id, focusEl);
    return;
  }
  const modal = $(id);
  if (!modal) return;
  modal.classList.remove("hidden");
  const target = focusEl || modal.querySelector("input:not([disabled]), button[data-close-modal]");
  if (target) requestAnimationFrame(() => target.focus());
}

function closeModal(id) {
  const onClosed = id === "modal-settings" ? () => byokToggleControl?.reset() : null;
  if (modalController) {
    modalController.close(id, { onClosed });
    return;
  }
  $(id)?.classList.add("hidden");
  onClosed?.();
}

function closeAllModals() {
  if (modalController) {
    modalController.closeAll({ onClosed: () => byokToggleControl?.reset() });
    return;
  }
  document.querySelectorAll(".modal-backdrop").forEach((m) => m.classList.add("hidden"));
  byokToggleControl?.reset();
}

/* ==================== LIVE STREAM STATUS & 1-SECOND CLOCK ==================== */

/**
 * Mirrors WebSocket connection telemetry onto the single `html[data-stream]` CSS
 * hook plus text badges across telemetry, screener, ticket, and provenance pills.
 */
function applyStreamStatus(status) {
  state.streamStatus = status;
  const st = status?.state || "connecting";
  document.documentElement.dataset.stream = st;

  const pill = $("ws-status-pill");
  if (pill) {
    pill.setAttribute(
      "data-tooltip",
      `SoDEX ${status.network} WebSocket · Perps: ${status.perpConnected ? "live" : "off"} · Spot: ${status.spotConnected ? "live" : "off"}`
    );
    tooltipController?.refresh(pill);
  }

  const labelMap = {
    live: "Live",
    connecting: "Connecting",
    reconnecting: "Reconnecting",
    polling: "REST Poll",
    paused: "Paused",
    closed: "Offline"
  };
  const statusLbl = $("ws-status-label");
  if (statusLbl) statusLbl.textContent = labelMap[st] || "Live";

  const rateEl = $("ws-tick-rate");
  if (rateEl) rateEl.textContent = st === "paused" ? "paused" : `${status.ticksPerMin ?? 0}/min`;

  const toggleBtn = $("btn-stream-toggle");
  const toggleLbl = $("stream-toggle-label");
  if (toggleBtn) toggleBtn.setAttribute("aria-pressed", String(st === "paused"));
  if (toggleLbl) toggleLbl.textContent = st === "paused" ? "Resume" : "Pause";

  const tkWsLbl = $("tk-ws-label");
  if (tkWsLbl) {
    tkWsLbl.textContent = st === "live" ? "WS 500ms"
      : st === "paused" ? "Paused"
      : st === "reconnecting" ? "Reconnecting"
      : "REST 5s";
  }

  const scrLive = $("screener-live-tag");
  if (scrLive) {
    scrLive.replaceChildren(
      el("span", { class: "ws-dot", "aria-hidden": "true" }),
      st === "live" ? "Live · 1s" : st === "paused" ? "Paused" : "Polling"
    );
  }

  // Keep the right-side provenance label synchronized with paused/live stream status.
  if (state.intel || state.marketsRaw.length) {
    updateProvenanceLabel();
  }

  const firstChip = $("tk-provenance-chips")?.firstElementChild;
  if (firstChip && state.quoteFetchedMs) {
    const bookSourceLabel = st === "live" ? "SoDEX WS l2Book" : "SoDEX REST book";
    const quoteAgeDisplaySec = Math.round(Math.max(0, (Date.now() - state.quoteFetchedMs) / 1000));
    firstChip.textContent = `${bookSourceLabel} · ${quoteAgeDisplaySec}s`;
  }
}

/** Updates the 1s UTC clock, next SoSoValue sync countdown, and ticket quote age. */
function updateClockAndFreshness() {
  const clockEl = $("tele-clock");
  if (clockEl) clockEl.textContent = `${fmtUtcTime(Date.now())} UTC`;

  const cdEl = $("soso-sync-countdown");
  if (cdEl) {
    if (state.sosoSyncInFlight) {
      cdEl.textContent = "sync";
      cdEl.classList.add("is-syncing");
    } else {
      cdEl.classList.remove("is-syncing");
      const remSec = Math.max(0, Math.ceil((state.sosoNextSyncMs - Date.now()) / 1000));
      cdEl.textContent = `${remSec}s`;
    }
  }

  const quoteEl = $("gate-quote-age");
  if (quoteEl && state.quoteFetchedMs) {
    const ageSec = Math.max(0, Date.now() - state.quoteFetchedMs) / 1000;
    quoteEl.textContent = ageSec < 10 ? `Quote ${ageSec.toFixed(1)}s` : `Quote ${Math.round(ageSec)}s`;
    quoteEl.classList.toggle("is-stale", ageSec > 60);
    // Immediately lock confirmation if the quote ages past the 60s hard gate.
    if (ageSec > 60 && state.lastGate && !state.lastGate.staleBlocked) {
      recomputeAndRenderTicket(true);
    }
  }
}

function initLiveStream() {
  if (liveStream) liveStream.close();
  liveStream = createSodexLiveStream({
    network: state.network,
    onStatus: (status) => applyStreamStatus(status),
    onTickers: (items) => handleLiveMarketDeltas(applyTickerDeltas(state.marketsBySymbol, items)),
    onMarkPrices: (items) => handleLiveMarketDeltas(applyMarkPriceDeltas(state.marketsBySymbol, items)),
    onOrderbook: (ob) => handleLiveOrderbookFrame(ob),
    onTrades: (newTrades) => handleLiveTrades(newTrades)
  });
  liveStream.start();
}

/* ==================== DATA LOADING & TIERED SYNC ==================== */

/** Full bootstrap / manual refresh across proxy health, SoSoValue intel, and SoDEX REST markets. */
async function loadAllData() {
  showBanner("");
  const refreshBtn = $("btn-refresh-all");
  refreshBtn?.classList.add("spinning");
  $("provenance-label").textContent = "Syncing...";
  state.sosoSyncInFlight = true;
  updateClockAndFreshness();

  try {
    const [healthRes, intelRes, mktRes] = await Promise.all([
      fetchHealth(state.byokKey).catch(() => ({ ok: true, sosoMode: "snapshot", sosoConfigured: false })),
      fetchDeskIntelligence(state.byokKey),
      fetchMarkets(state.network)
    ]);

    // Preserve any extra SSI sector constituents already loaded on demand in this session.
    const prevConstituents = state.intel?.constituentsMap || {};
    state.health = healthRes;
    state.intel = {
      ...intelRes,
      constituentsMap: { ...prevConstituents, ...(intelRes.constituentsMap || {}) }
    };
    state.sosoNextSyncMs = Date.now() + SOSO_POLL_INTERVAL_MS;
    state.marketsRaw = mktRes.markets || [];
    state.marketsBySymbol = new Map(state.marketsRaw.map((m) => [m.symbol, m]));
    state.marketsFetchedAt = mktRes.fetchedAt;
    state.marketCounts = mktRes.counts || {
      perps: state.marketsRaw.filter((m) => m.marketType === "perp").length,
      spot: state.marketsRaw.filter((m) => m.marketType === "spot").length
    };

    recomputeRegime();
    scoreMarkets();
    updateTelemetryAndProvenance(false);
    renderMacroStrip();
    renderSsiHeatmapAndConstituents();
    renderLinkedNews();
    renderScreener();
    renderBottomTickerTape();

    const prevStillExists = state.marketsScored.find((m) => m.symbol === state.selectedSymbol);
    const initial = prevStillExists || state.marketsScored.find((m) => m.tradeable) || state.marketsScored[0];
    if (initial) {
      if (!prevStillExists) {
        state.ticketSide = initial.marketType === "spot"
          ? "long"
          : (initial.suggestedSide || (state.regime.bias === "long" ? "long" : "short"));
      }
      await selectMarket(initial.symbol);
    }

    loadBtcHistoryForEtfChart();
    renderJournals();
    renderBriefPreview();
  } catch (err) {
    showBanner(`Data sync warning: ${err.message || "Network unavailable"} — Retry or inspect API Settings.`);
  } finally {
    state.sosoSyncInFlight = false;
    refreshBtn?.classList.remove("spinning");
    updateClockAndFreshness();
  }
}

/** Background tiered refresh for SoSoValue macro/ETF/SSI/news without disrupting active ticket input. */
async function syncSoSoIntelligence() {
  if (state.sosoSyncInFlight || document.hidden || liveStream?.isPaused()) return;
  state.sosoSyncInFlight = true;
  updateClockAndFreshness();
  try {
    const [healthRes, intelRes] = await Promise.all([
      fetchHealth(state.byokKey).catch(() => state.health),
      fetchDeskIntelligence(state.byokKey)
    ]);
    if (healthRes) state.health = healthRes;
    if (intelRes) {
      const prevConstituents = state.intel?.constituentsMap || {};
      state.intel = {
        ...intelRes,
        constituentsMap: { ...prevConstituents, ...(intelRes.constituentsMap || {}) }
      };
      recomputeRegime();
      scoreMarkets();
      updateTelemetryAndProvenance(false);
      renderMacroStrip();
      renderSsiHeatmapAndConstituents();
      renderLinkedNews();
      renderBriefPreview();
    }
  } catch {
    // Non-fatal background poll error; keep previous intelligence visible.
  } finally {
    state.sosoSyncInFlight = false;
    state.sosoNextSyncMs = Date.now() + SOSO_POLL_INTERVAL_MS;
    updateClockAndFreshness();
  }
}

/**
 * Automatic 5s REST fallback when WebSocket sockets are blocked by a corporate proxy
 * or temporarily reconnecting. No-ops whenever the live WebSocket stream is healthy.
 */
async function pollRestFallback() {
  if (document.hidden || liveStream?.isPaused()) return;
  if (state.streamStatus.state === "live") return;
  try {
    const mktRes = await fetchMarkets(state.network);
    const changes = new Map();
    for (const fresh of mktRes.markets || []) {
      const existing = state.marketsBySymbol.get(fresh.symbol);
      if (!existing) continue;
      const prevPrice = existing.markPrice || existing.lastPrice || 0;
      Object.assign(existing, fresh);
      const nextPrice = existing.markPrice || existing.lastPrice || 0;
      const dir = nextPrice > prevPrice ? "up" : nextPrice < prevPrice ? "down" : "flat";
      changes.set(fresh.symbol, { prevPrice, nextPrice, dir });
    }
    handleLiveMarketDeltas(changes);

    const active = state.marketsBySymbol.get(state.selectedSymbol);
    if (active) {
      const ob = await fetchOrderbook(active.symbol, active.marketType, state.network, 20);
      handleLiveOrderbookFrame({
        ...ob,
        symbol: active.symbol,
        marketType: active.marketType,
        bestBid: ob.bids?.[0]?.[0] ?? null,
        bestAsk: ob.asks?.[0]?.[0] ?? null,
        spreadBps: ob.bids?.[0]?.[0] && ob.asks?.[0]?.[0] && ob.midPrice
          ? ((ob.asks[0][0] - ob.bids[0][0]) / ob.midPrice) * 10000
          : null
      });
    }
  } catch { /* silent retry next cycle */ }
}

/** On-demand loader so selecting PayFi / Layer 1 / DeFi / AI fetches authentic holdings. */
async function ensureSectorConstituents(ticker) {
  const key = String(ticker || "").toLowerCase();
  if (!key || !state.intel) return;
  if (Object.prototype.hasOwnProperty.call(state.intel.constituentsMap || {}, key)) return;
  if (state.constituentsLoading.has(key)) return;

  state.constituentsLoading.add(key);
  renderSsiHeatmapAndConstituents();
  try {
    const res = await fetchIndexConstituents(key, state.byokKey);
    if (!state.intel.constituentsMap) state.intel.constituentsMap = {};
    state.intel.constituentsMap[key] = res.constituents || [];
  } catch {
    if (!state.intel.constituentsMap) state.intel.constituentsMap = {};
    state.intel.constituentsMap[key] = [];
  } finally {
    state.constituentsLoading.delete(key);
    renderSsiHeatmapAndConstituents();
  }
}

function recomputeRegime() {
  const intelRes = state.intel || {};
  const etf5d = Number(intelRes?.etfBtcHistory?.flow5dUsd ?? 0);
  const fomcBias = Number(intelRes?.fomc?.biasScore ?? 50);
  const nextEventHours = intelRes?.macroEvents?.nextHighImpactEvent?.hoursAway ?? null;
  const ssiList = intelRes?.ssiIndices || [];
  const ssiAvg = ssiList.length
    ? ssiList.reduce((acc, s) => acc + Number(s.changePct24h || 0), 0) / ssiList.length
    : 0;

  state.regime = computeRegimeScore({
    etf5dNetInflowUsd: etf5d,
    fomcCutOrHoldBias: fomcBias,
    nextHighImpactEventHours: nextEventHours,
    ssiAvg24hPct: ssiAvg
  });
}

async function loadBtcHistoryForEtfChart() {
  try {
    const k = await fetchKlines("BTC-USD", "perp", state.network, "1d", 14);
    if (k?.candles?.length) {
      state.btcKlines = [...k.candles].sort((a, b) => a.t - b.t).map((c) => Number(c.c));
      renderEtfChart();
    }
  } catch { /* non-fatal; ETF chart falls back to synthetic BTC anchor */ }
}

function countNewsMentions(symbol) {
  const meta = lookupSymbolMeta(symbol);
  const items = state.intel?.newsPick || [];
  if (!items.length || !meta?.newsKeywords?.length) return 0;
  let hits = 0;
  for (const item of items) {
    const hay = `${item.title || ""} ${(item.tags || []).join(" ")}`.toLowerCase();
    if (meta.newsKeywords.some((kw) => hay.includes(kw.toLowerCase()))) hits += 1;
  }
  return hits;
}

function scoreMarkets() {
  const ssiMap = new Map((state.intel?.ssiIndices || []).map((s) => [s.ticker.toLowerCase(), s]));
  const mag7 = ssiMap.get("ssimag7");
  const baseSsiMom = Number(mag7?.changePct24h ?? 0);

  state.marketsScored = state.marketsRaw.map((m) => {
    const isSpot = m.marketType === "spot";
    const basisBps = computeBasisBps(m.markPrice, m.indexPrice);
    const fundingApr = isSpot ? 0 : computeFundingApr(m.fundingRateHourly);
    const mentions = countNewsMentions(m.symbol);
    const scores = computeOpportunityAndTradeability({
      changePct24h: m.changePct24h,
      fundingApr,
      basisBps,
      openInterestUsd: m.openInterestUsd,
      quoteVolume24hUsd: m.quoteVolume24hUsd,
      regimeBias: state.regime?.bias || "neutral",
      newsMentions: mentions,
      ssiMomentumPct: baseSsiMom,
      isSpot
    });

    Object.assign(m, { basisBps, fundingApr, newsMentions: mentions }, scores);
    return m;
  }).sort((a, b) => b.compositeScore - a.compositeScore);
}

/* ==================== LIVE WEBSOCKET DELTA HANDLERS ==================== */

/**
 * Applies incoming 1000ms WebSocket ticker/mark deltas directly to visible DOM cells
 * without destroying table rows, focus state, or scroll offsets.
 */
function handleLiveMarketDeltas(changes) {
  if (!changes || !changes.size) return;

  patchScreenerLiveCells(changes);

  if (changes.has("BTC-USD") || changes.has("ETH-USD")) {
    updateTelemetryAndProvenance(true);
  }
  patchBottomTickerTape(changes);

  const selChange = state.selectedSymbol ? changes.get(state.selectedSymbol) : null;
  if (selChange) {
    const market = state.marketsBySymbol.get(state.selectedSymbol);
    if (market) updateTicketLiveHeader(market, selChange.dir);
  }

  // Update the latest point on the ETF vs BTC curve when BTC moves by at least $10.
  if (changes.has("BTC-USD") && state.btcKlines?.length) {
    const btcPx = state.marketsBySymbol.get("BTC-USD")?.markPrice;
    if (Number.isFinite(btcPx) && (!state.lastEtfLivePx || Math.abs(btcPx - state.lastEtfLivePx) >= 10)) {
      state.lastEtfLivePx = btcPx;
      state.btcKlines[state.btcKlines.length - 1] = btcPx;
      renderEtfChart();
    }
  }

  if (state.journal.some((j) => j.status === "open" && changes.has(j.symbol))) {
    renderJournals();
  }
}

/** Throttles 500ms L2 book frames to animation frames (~4Hz max) to keep UI buttery smooth. */
function handleLiveOrderbookFrame(ob) {
  if (!ob || ob.symbol !== state.selectedSymbol) return;
  state.orderbook = ob;
  state.quoteFetchedMs = Date.now();

  if (pendingBookFrame) return;
  pendingBookFrame = requestAnimationFrame(() => {
    pendingBookFrame = null;
    const now = Date.now();
    if (now - state.lastTicketPaintMs < 240) return;
    state.lastTicketPaintMs = now;
    recomputeAndRenderTicket(true);
  });
}

function handleLiveTrades(newTrades) {
  if (!Array.isArray(newTrades) || !newTrades.length) return;
  const freshIds = new Set();
  const existingIds = new Set(state.trades.map((t) => t.id));
  const incoming = [];
  for (const t of newTrades) {
    if (t.symbol !== state.selectedSymbol) continue;
    if (!existingIds.has(t.id)) {
      freshIds.add(t.id);
      incoming.push(t);
    }
  }
  if (!incoming.length) return;
  incoming.sort((a, b) => b.timeMs - a.timeMs);
  state.trades = [...incoming, ...state.trades].slice(0, MAX_TRADE_ROWS);
  state.quoteFetchedMs = Date.now();
  renderLiveTradesTape(freshIds);
  if (state.ticketChartMode === "trades") {
    const stat = $("tk-vwap-summary");
    if (stat) stat.textContent = `${state.trades.length} prints · Last ${fmtUtcTime(state.trades[0].timeMs)}`;
  }
}

/* ==================== MARKET SELECTION ==================== */

async function selectMarket(symbol) {
  const market = state.marketsBySymbol.get(symbol) || state.marketsScored.find((m) => m.symbol === symbol);
  if (!market) return;
  const isSwitch = state.selectedSymbol !== symbol;
  state.selectedSymbol = symbol;

  // Spot CLOB markets only support Long direction; prevent carrying Short from a Perp.
  if (market.marketType === "spot" && state.ticketSide === "short") {
    state.ticketSide = "long";
  }

  if (isSwitch) {
    state.prevPrices.tk = null;
    state.prevPrices.obMid = null;
    state.trades = [];
    renderLiveTradesTape();
  }

  renderScreenerSelection();
  renderLinkedNews();

  $("tk-symbol").textContent = market.symbol;
  $("tk-spot-tag").classList.toggle("hidden", market.marketType !== "spot");
  updateDirectionButtons(market);
  updateTicketLiveHeader(market, "flat");
  if (isSwitch && (state.ticketChartMode === "depth" || state.ticketChartMode === "kline")) {
    $("chart-ticket-visual").innerHTML = `<div class="skeleton" style="height:100%;"></div>`;
  }

  const link = $("link-open-sodex");
  link.href = state.network === "testnet"
    ? `https://testnet.sodex.com/trade/${encodeURIComponent(market.symbol)}`
    : `https://sodex.com/trade/${encodeURIComponent(market.symbol)}`;

  liveStream?.setActiveSymbol(market.symbol, market.marketType);

  try {
    const [ob, kl, tr] = await Promise.all([
      fetchOrderbook(market.symbol, market.marketType, state.network, 20),
      fetchKlines(market.symbol, market.marketType, state.network, "1h", 48),
      fetchTrades(market.symbol, market.marketType, state.network, 25).catch(() => ({ trades: [] }))
    ]);
    // Ignore stale response if the user clicked another market while requests were in flight.
    if (state.selectedSymbol !== symbol) return;

    const bestBid = ob.bids?.[0]?.[0] ?? null;
    const bestAsk = ob.asks?.[0]?.[0] ?? null;
    state.orderbook = {
      ...ob,
      symbol: market.symbol,
      marketType: market.marketType,
      bestBid,
      bestAsk,
      spreadBps: bestBid && bestAsk && ob.midPrice ? ((bestAsk - bestBid) / ob.midPrice) * 10000 : null
    };
    state.klines = kl;
    if (tr?.trades?.length && !state.trades.length) {
      state.trades = tr.trades.slice(0, MAX_TRADE_ROWS);
      renderLiveTradesTape();
    }
    state.quoteFetchedMs = Date.now();
    recomputeAndRenderTicket(false);
    updateClockAndFreshness();
  } catch (err) {
    showBanner(`SoDEX orderbook/klines unreachable for ${market.symbol}: ${err.message}`);
  }
}

/* ==================== RENDERERS ==================== */

function updateProvenanceLabel() {
  const dot = $("provenance-dot");
  const label = $("provenance-label");
  if (!dot || !label) return;
  const mode = state.intel?.overallMode || "snapshot";
  const isPaused = state.streamStatus.state === "paused";
  const sodexLive = state.marketsRaw.length > 0 && state.marketsFetchedAt;
  const sodexText = isPaused ? "SoDEX Paused" : (sodexLive ? "SoDEX Live" : "SoDEX Snap");
  const sosoText = mode === "live" ? "Live" : mode === "cached" ? "Cached" : "Snapshot";
  dot.className = `dot ${!isPaused && (mode === "live" || mode === "cached") ? "dot-pos" : "dot-warn"}`;
  label.textContent = `${sodexText} · SoSoValue ${sosoText}`;
}

function updateTelemetryAndProvenance(withFlash = false) {
  const totalVol = state.marketsScored.reduce((s, m) => s + Number(m.quoteVolume24hUsd || 0), 0);
  const btc = state.marketsBySymbol.get("BTC-USD") || state.marketsScored.find((m) => m.symbol === "BTC-USD");
  const eth = state.marketsBySymbol.get("ETH-USD") || state.marketsScored.find((m) => m.symbol === "ETH-USD");

  $("tele-vol").textContent = fmtUsd(totalVol);
  $("tele-markets").textContent = `${state.marketCounts.perps}P / ${state.marketCounts.spot}S`;

  const setTeleCoin = (id, key, row) => {
    const host = $(id);
    if (!host) return;
    if (!row) { host.textContent = "--"; return; }
    const prev = state.prevPrices[key];
    const cur = row.markPrice;
    const sign = row.changePct24h >= 0 ? "+" : "";
    host.textContent = `${fmtPx(cur)} (${sign}${row.changePct24h.toFixed(2)}%)`;
    host.className = `num ${row.changePct24h >= 0 ? "text-pos" : "text-neg"}`;
    if (withFlash && prev !== null && cur !== prev) {
      flash(host, cur > prev ? "up" : "down");
    }
    state.prevPrices[key] = cur;
  };
  setTeleCoin("tele-btc", "btc", btc);
  setTeleCoin("tele-eth", "eth", eth);
  $("tele-regime").textContent = state.regime ? `${state.regime.score}/100 · ${state.regime.label}` : "--";

  updateProvenanceLabel();
  const mode = state.intel?.overallMode || "snapshot";
  document.documentElement.dataset.network = state.network;
  $("network-label").textContent = state.network === "mainnet" ? "SoDEX Mainnet" : "SoDEX Testnet";
  $("wallet-network-chip").textContent = state.network === "mainnet" ? "SoDEX Mainnet" : "SoDEX Testnet";
  $("footer-telemetry").textContent = `SoDEX ${state.network} WS · SoSoValue ${mode} · Decision support only, no mainnet execution`;
}

function renderMacroStrip() {
  const reg = state.regime;
  const intel = state.intel;
  if (!reg || !intel) return;

  const badge = $("regime-badge");
  badge.textContent = reg.label;
  badge.className = `tag ${reg.score >= 60 ? "tag-pos" : reg.score >= 40 ? "tag-warn" : "tag-neg"}`;
  $("chart-regime-gauge").innerHTML = renderRegimeGauge(reg.score, reg.label);

  const factorsHost = $("regime-factors");
  factorsHost.replaceChildren();
  [
    ["ETF", reg.factors.etfFlow],
    ["FOMC", reg.factors.fomcPath],
    ["Event", reg.factors.eventRisk],
    ["SSI", reg.factors.ssiBreadth]
  ].forEach(([name, val]) => {
    factorsHost.appendChild(
      el("div", { class: "mini-factor" }, [
        el("span", { text: name }),
        el("strong", { class: "num", text: Math.round(val) })
      ])
    );
  });

  const kpiGrid = $("macro-kpi-grid");
  kpiGrid.replaceChildren();
  const etf = intel.etfBtcHistory || {};
  const fomc = intel.fomc || {};
  const ev = intel.macroEvents?.nextHighImpactEvent;
  const topSsi = [...(intel.ssiIndices || [])].sort((a, b) => (b.changePct24h ?? -999) - (a.changePct24h ?? -999))[0];
  const btcRow = state.marketsBySymbol.get("BTC-USD");
  const btcChg = btcRow ? btcRow.changePct24h : 0;

  const makeCell = ({ label, chip, provKey, valText, valTitle = null, valClass = "", footLeft, footRight, alert = false }) => {
    return el("div", { class: `strip-cell${alert ? " alert" : ""}` }, [
      el("div", { class: "strip-head" }, [
        el("span", { text: label }),
        el("button", {
          class: "src-chip chip-btn",
          type: "button",
          "data-prov": provKey,
          "data-tooltip": `Inspect ${label} provenance`,
          text: chip
        })
      ]),
      el("div", { class: `kpi-val num ${valClass}`, "data-tooltip": valTitle, text: valText }),
      el("div", { class: "kpi-foot" }, [el("span", { text: footLeft }), el("span", { class: "text-muted", text: footRight })])
    ]);
  };

  kpiGrid.appendChild(makeCell({
    label: "US BTC Spot ETF (5D)",
    chip: "/etfs",
    provKey: "etf",
    valText: fmtUsd(etf.flow5dUsd, true),
    valClass: (etf.flow5dUsd ?? 0) >= 0 ? "text-pos" : "text-neg",
    footLeft: `1D: ${fmtUsd(etf.flow1dUsd, true)}`,
    footRight: `${intel.provenance?.etf?.mode || "snap"} · ${timeAgo(intel.provenance?.etf?.fetchedAt)}`
  }));

  const fomcPct = Number.isFinite(fomc.holdOddsPct) ? fomc.holdOddsPct : fomc.likeliestOddsPct;
  kpiGrid.appendChild(makeCell({
    label: "FOMC Next Path",
    chip: "/fomc",
    provKey: "fomc",
    valText: Number.isFinite(fomcPct) ? `${fomcPct.toFixed(1)}%` : "--",
    footLeft: fomc.likeliestRange ? `${fomc.likeliestRange} bps` : "--",
    footRight: fomc.meetingDate || "--"
  }));

  const evHoursText = ev && Number.isFinite(ev.hoursAway) ? ev.hoursAway.toFixed(1) : null;
  kpiGrid.appendChild(makeCell({
    label: "48h Event Window",
    chip: "/macro",
    provKey: "macro",
    valText: ev ? ev.name : "Clear",
    valTitle: ev ? `${ev.name} (${ev.date}, T-${evHoursText ?? "--"}h)` : null,
    valClass: ev ? "text-warn" : "text-pos",
    footLeft: ev ? `T-${evHoursText ?? "--"}h` : "No Tier-1 event",
    footRight: ev ? "High Impact" : "48h window",
    alert: Boolean(ev && ev.hoursAway <= 48)
  }));

  const ssiRelBps = topSsi ? Math.round((Number(topSsi.changePct24h || 0) - btcChg) * 100) : null;
  kpiGrid.appendChild(makeCell({
    label: "Top SSI Sector (24h)",
    chip: "/indices",
    provKey: "indices",
    valText: topSsi ? topSsi.label : "--",
    valClass: (topSsi?.changePct24h ?? 0) >= 0 ? "text-pos" : "text-neg",
    footLeft: topSsi ? `${topSsi.changePct24h >= 0 ? "+" : ""}${Number(topSsi.changePct24h).toFixed(2)}%` : "--",
    footRight: ssiRelBps != null ? `${ssiRelBps >= 0 ? "+" : ""}${ssiRelBps} bps vs BTC` : "--"
  }));

  renderEtfChart();
}

function renderEtfChart() {
  const series = state.intel?.etfBtcHistory?.series || [];
  const btcRow = state.marketsBySymbol.get("BTC-USD");
  $("etf-sessions-tag").textContent = `${series.length || 0} Sessions`;
  $("etf-btc-legend").textContent = btcRow ? `BTC (${fmtPx(btcRow.markPrice)})` : "BTC";
  const btcAnchorSeries = state.btcKlines || (btcRow ? [btcRow.markPrice] : []);
  $("chart-etf-btc").innerHTML = renderEtfBtcDualChart(series, btcAnchorSeries);
}

function renderSsiHeatmapAndConstituents() {
  const indices = state.intel?.ssiIndices || [];
  const select = $("ssi-index-select");
  if (!indices.some((i) => i.ticker === state.selectedSsi) && indices[0]) {
    state.selectedSsi = indices[0].ticker;
  }

  const richOptions = indices.map((idx) => {
    const chg = Number(idx.changePct24h);
    const hasChg = Number.isFinite(chg);
    return {
      value: idx.ticker,
      label: idx.label,
      meta: hasChg ? `${chg >= 0 ? "+" : ""}${chg.toFixed(2)}%` : null,
      metaTone: hasChg ? (chg >= 0 ? "pos" : "neg") : ""
    };
  });

  if (ssiSelectMenu) {
    ssiSelectMenu.setOptions(richOptions, state.selectedSsi);
  } else {
    select.replaceChildren();
    indices.forEach((idx) => {
      const opt = el("option", { value: idx.ticker, text: idx.label });
      if (idx.ticker === state.selectedSsi) opt.selected = true;
      select.appendChild(opt);
    });
  }

  const heatHost = $("ssi-heatmap-grid");
  heatHost.replaceChildren();
  indices.slice(0, 5).forEach((idx) => {
    const chg = Number(idx.changePct24h || 0);
    const isPos = chg >= 0;
    const absChg = Math.abs(chg);
    const step = absChg < 0.5 ? "1" : absChg < 1.2 ? "2" : absChg < 2.5 ? "3" : "4";
    const tile = el("button", {
      type: "button",
      "data-step": step,
      "data-tooltip": `${idx.label} · ${isPos ? "+" : ""}${chg.toFixed(2)}% (24h)`,
      class: `heat-tile ${isPos ? "pos" : "neg"}${idx.ticker === state.selectedSsi ? " active" : ""}`
    }, [
      el("span", { class: "heat-name", text: idx.label.replace(/^SSI\s+/i, "") }),
      el("span", { class: `heat-pct num ${isPos ? "text-pos" : "text-neg"}`, text: `${isPos ? "+" : ""}${chg.toFixed(2)}%` })
    ]);
    tile.addEventListener("click", () => {
      state.selectedSsi = idx.ticker;
      select.value = idx.ticker;
      ssiSelectMenu?.syncValue(idx.ticker);
      renderSsiHeatmapAndConstituents();
      ensureSectorConstituents(idx.ticker);
    });
    heatHost.appendChild(tile);
  });

  const listHost = $("ssi-constituents-list");
  listHost.replaceChildren();
  const key = String(state.selectedSsi || "").toLowerCase();
  const cmap = state.intel?.constituentsMap || {};

  if (state.constituentsLoading.has(key)) {
    listHost.appendChild(el("div", { class: "skeleton", style: "height:108px;" }));
    return;
  }

  if (!Object.prototype.hasOwnProperty.call(cmap, key)) {
    ensureSectorConstituents(key);
    listHost.appendChild(el("div", { class: "skeleton", style: "height:108px;" }));
    return;
  }

  const rows = cmap[key] || [];
  if (!rows.length) {
    listHost.appendChild(el("div", { class: "empty-inline", text: "No constituent breakdown available for this sector." }));
    return;
  }

  const maxW = Math.max(10, ...rows.map((r) => Number(r.weightPct || 0)));
  rows.slice(0, 6).forEach((item, i) => {
    const fill = el("div", { class: "bar-fill" });
    fill.style.width = `${Math.max(5, (Number(item.weightPct || 0) / maxW) * 100)}%`;
    fill.style.background = i === 0 ? "#FF4F20" : i === 1 ? "#FB7142" : "#6B7280";
    listHost.appendChild(
      el("div", { class: "ssi-row" }, [
        el("span", { class: "ssi-sym", text: String(item.symbol || "").toUpperCase() }),
        el("div", { class: "bar-track" }, [fill]),
        el("span", { class: "ssi-pct num", text: `${Number(item.weightPct || 0).toFixed(1)}%` })
      ])
    );
  });
}

function renderLinkedNews() {
  const host = $("linked-news-list");
  host.replaceChildren();
  const sym = state.selectedSymbol || "BTC-USD";
  $("news-card-title").textContent = `Linked Catalysts · ${sym}`;

  const meta = lookupSymbolMeta(sym);
  const allNews = state.intel?.newsPick || [];
  const matched = meta?.newsKeywords?.length
    ? allNews.filter((n) => {
        const hay = `${n.title || ""} ${(n.tags || []).join(" ")}`.toLowerCase();
        return meta.newsKeywords.some((kw) => hay.includes(kw.toLowerCase()));
      })
    : [];
  const display = (matched.length ? matched : allNews).slice(0, 4);

  if (!display.length) {
    host.appendChild(el("div", { class: "empty-inline", text: "No linked catalysts in current feed." }));
    return;
  }

  display.forEach((item) => {
    const safeUrl = safeHttpsUrl(item.sourceUrl);
    const headline = safeUrl
      ? el("a", { class: "news-headline", href: safeUrl, target: "_blank", rel: "noopener noreferrer", text: item.title })
      : el("div", { class: "news-headline", text: item.title });
    const firstTag = (item.tags && item.tags[0]) || (matched.length ? meta?.base : "Macro") || "Feed";
    host.appendChild(
      el("div", { class: "news-item" }, [
        headline,
        el("div", { class: "news-meta" }, [
          el("span", { class: "tag tag-accent", text: String(firstTag) }),
          el("span", { text: `${timeAgo(item.releaseTime)} ago` }),
          el("span", { text: item.source || "SoSoValue Pick" })
        ])
      ])
    );
  });
}

function getFilteredMarkets() {
  const q = state.searchQuery.trim().toLowerCase();
  const filtered = state.marketsScored.filter((m) => {
    if (state.filterType !== "all" && m.marketType !== state.filterType) return false;
    if (state.tradeableOnly && !m.tradeable) return false;
    if (q && !m.symbol.toLowerCase().includes(q)) return false;
    return true;
  });

  const dir = state.sortDir === "asc" ? 1 : -1;
  const field = state.sortBy;
  return filtered.slice().sort((a, b) => {
    const av = Number(a[field]);
    const bv = Number(b[field]);
    const aVal = Number.isFinite(av) ? av : -Infinity;
    const bVal = Number.isFinite(bv) ? bv : -Infinity;
    if (aVal !== bVal) return (aVal - bVal) * dir;
    return b.compositeScore - a.compositeScore;
  });
}

function updateSortButtons() {
  document.querySelectorAll(".th-sort-btn[data-sort]").forEach((btn) => {
    const isActive = btn.dataset.sort === state.sortBy;
    btn.classList.toggle("active", isActive);
    btn.classList.toggle("asc", isActive && state.sortDir === "asc");
    btn.classList.toggle("desc", isActive && state.sortDir === "desc");
    const th = btn.closest("th");
    if (th) {
      th.setAttribute("aria-sort", isActive ? (state.sortDir === "asc" ? "ascending" : "descending") : "none");
    }
  });
}

function renderScreener() {
  const total = state.marketsScored.length;
  updateSortButtons();

  document.querySelectorAll("#market-type-filter .u-tab").forEach((btn) => {
    const f = btn.dataset.filter;
    if (f === "all") btn.textContent = `All (${total})`;
    if (f === "perp") btn.textContent = `Perps (${state.marketCounts.perps})`;
    if (f === "spot") btn.textContent = `Spot (${state.marketCounts.spot})`;
  });

  const rows = getFilteredMarkets();
  const tbody = $("screener-tbody");
  const noSetup = $("no-setup-box");
  const tableWrap = $("screener-table-wrap");

  if (!rows.length) {
    tableWrap.classList.add("hidden");
    noSetup.classList.remove("hidden");
    const missesHost = $("closest-misses-list");
    missesHost.replaceChildren();
    const q = state.searchQuery.trim();
    const titleEl = $("no-setup-title");
    const resetBtn = $("btn-show-all-markets");

    // Distinguish an unmatched search query from genuinely zero tradeable markets.
    if (q) {
      if (titleEl) titleEl.textContent = `No matching markets for "${q}"`;
      if (resetBtn) resetBtn.textContent = "Clear Search";
      missesHost.appendChild(el("div", { class: "empty-inline", text: "Try another ticker or clear the search filter." }));
      return;
    }

    if (titleEl) titleEl.textContent = "No Tradeable Setup Today";
    if (resetBtn) resetBtn.textContent = "Show All Markets";
    state.marketsScored
      .filter((m) => state.filterType === "all" || m.marketType === state.filterType)
      .slice(0, 3)
      .forEach((m) => {
        missesHost.appendChild(
          el("div", { class: "closest-row" }, [
            el("strong", { text: `${m.symbol} (Score ${m.compositeScore})` }),
            el("span", { class: "tag tag-warn", text: m.missReason || `${m.depthTier} depth` })
          ])
        );
      });
    return;
  }

  tableWrap.classList.remove("hidden");
  noSetup.classList.add("hidden");
  tbody.replaceChildren();

  rows.slice(0, 40).forEach((m, idx) => {
    const scoreCls = m.compositeScore >= 75 ? "score-hi" : m.compositeScore >= 50 ? "score-mid" : "score-lo";
    const depthCls = m.depthTier === "Deep" ? "tag-pos"
      : m.depthTier === "Adequate" ? "tag-accent"
      : m.depthTier === "Watch" ? "tag-warn"
      : m.depthTier === "Thin" ? "tag-neg" : "";

    const tr = el("tr", {
      class: m.symbol === state.selectedSymbol ? "selected" : "",
      "data-sym": m.symbol,
      tabindex: "0"
    }, [
      el("td", { text: String(idx + 1) }),
      el("td", {}, [
        el("div", { class: "sym-cell" }, [
          el("span", { class: "sym-name", text: m.symbol }),
          el("span", { class: "sym-sub", text: m.marketType.toUpperCase() })
        ])
      ]),
      el("td", {}, [el("span", { class: `score-badge ${scoreCls}`, text: m.compositeScore })]),
      el("td", { class: "num", "data-col": "mark", text: fmtPx(m.markPrice) }),
      el("td", { class: `num ${m.changePct24h >= 0 ? "text-pos" : "text-neg"}`, "data-col": "chg", text: `${m.changePct24h >= 0 ? "+" : ""}${m.changePct24h.toFixed(2)}%` }),
      el("td", {
        class: m.marketType === "spot" ? "text-muted" : "num",
        "data-col": "funding",
        text: m.marketType === "spot" ? "—" : (Number.isFinite(m.fundingApr) ? `${m.fundingApr >= 0 ? "+" : ""}${m.fundingApr.toFixed(2)}%` : "n/a")
      }),
      el("td", { class: "num", "data-col": "basis", text: Number.isFinite(m.basisBps) ? `${m.basisBps.toFixed(1)} bps` : "—" }),
      el("td", {
        class: m.marketType === "spot" ? "text-muted" : "num",
        "data-col": "oi",
        text: m.marketType === "spot" ? "Spot CLOB" : fmtUsd(m.openInterestUsd)
      }),
      el("td", {}, [el("span", { class: `tag ${depthCls}`, text: m.depthTier })])
    ]);

    tr.addEventListener("click", () => selectMarket(m.symbol));
    tr.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); selectMarket(m.symbol); }
    });
    tbody.appendChild(tr);
  });
}

function patchScreenerLiveCells(changes) {
  const tbody = $("screener-tbody");
  if (!tbody) return;
  for (const [sym, delta] of changes.entries()) {
    const m = state.marketsBySymbol.get(sym);
    if (!m) continue;
    const tr = tbody.querySelector(`tr[data-sym="${CSS.escape(sym)}"]`);
    if (!tr) continue;

    const markTd = tr.querySelector('td[data-col="mark"]');
    if (markTd) {
      const nextText = fmtPx(m.markPrice);
      if (markTd.textContent !== nextText) {
        markTd.textContent = nextText;
        flash(markTd, delta.dir);
      }
    }

    const chgTd = tr.querySelector('td[data-col="chg"]');
    if (chgTd) {
      const nextChg = `${m.changePct24h >= 0 ? "+" : ""}${m.changePct24h.toFixed(2)}%`;
      if (chgTd.textContent !== nextChg) {
        chgTd.textContent = nextChg;
        chgTd.className = `num ${m.changePct24h >= 0 ? "text-pos" : "text-neg"}`;
        flash(chgTd, delta.dir);
      }
    }

    if (m.marketType !== "spot") {
      const fundTd = tr.querySelector('td[data-col="funding"]');
      if (fundTd) {
        const nextFund = Number.isFinite(m.fundingApr) ? `${m.fundingApr >= 0 ? "+" : ""}${m.fundingApr.toFixed(2)}%` : "n/a";
        if (fundTd.textContent !== nextFund) fundTd.textContent = nextFund;
      }
      const basisTd = tr.querySelector('td[data-col="basis"]');
      if (basisTd) {
        const nextBasis = Number.isFinite(m.basisBps) ? `${m.basisBps.toFixed(1)} bps` : "—";
        if (basisTd.textContent !== nextBasis) basisTd.textContent = nextBasis;
      }
      const oiTd = tr.querySelector('td[data-col="oi"]');
      if (oiTd) {
        const nextOi = fmtUsd(m.openInterestUsd);
        if (oiTd.textContent !== nextOi) oiTd.textContent = nextOi;
      }
    }
  }
}

function renderScreenerSelection() {
  document.querySelectorAll("#screener-tbody tr").forEach((tr) => {
    tr.classList.toggle("selected", tr.dataset.sym === state.selectedSymbol);
  });
}

function renderBottomTickerTape() {
  const host = $("bottom-ticker-tape");
  host.replaceChildren();
  const picks = ["BTC-USD", "ETH-USD", "SOL-USD", "HYPE-USD", "SUI-USD", "LINK-USD", "vBTC_vUSDC"];
  const rows = picks.map((s) => state.marketsBySymbol.get(s)).filter(Boolean);
  const display = rows.length ? rows : state.marketsScored.slice(0, 6);
  display.forEach((m) => {
    const sign = m.changePct24h >= 0 ? "+" : "";
    host.appendChild(
      el("span", { class: "tape-item", "data-tape-sym": m.symbol }, [
        el("strong", { text: m.symbol.replace("-USD", "") }),
        el("span", { class: "num", "data-tape-px": "1", text: fmtPx(m.markPrice) }),
        el("span", { class: `num ${m.changePct24h >= 0 ? "text-pos" : "text-neg"}`, "data-tape-chg": "1", text: `${sign}${m.changePct24h.toFixed(2)}%` })
      ])
    );
  });
}

function patchBottomTickerTape(changes) {
  const host = $("bottom-ticker-tape");
  if (!host) return;
  for (const [sym, delta] of changes.entries()) {
    const item = host.querySelector(`.tape-item[data-tape-sym="${CSS.escape(sym)}"]`);
    if (!item) continue;
    const m = state.marketsBySymbol.get(sym);
    if (!m) continue;
    const pxEl = item.querySelector("[data-tape-px]");
    const chgEl = item.querySelector("[data-tape-chg]");
    if (pxEl) {
      const txt = fmtPx(m.markPrice);
      if (pxEl.textContent !== txt) {
        pxEl.textContent = txt;
        flash(pxEl, delta.dir);
      }
    }
    if (chgEl) {
      const sign = m.changePct24h >= 0 ? "+" : "";
      chgEl.textContent = `${sign}${m.changePct24h.toFixed(2)}%`;
      chgEl.className = `num ${m.changePct24h >= 0 ? "text-pos" : "text-neg"}`;
    }
  }
}

/* ==================== TICKET BUILDER, LADDER, TRADES & 8-CHECK GATE ==================== */

function updateDirectionButtons(market) {
  const isSpot = market?.marketType === "spot";
  const longBtn = $("btn-side-long");
  const shortBtn = $("btn-side-short");
  if (isSpot && state.ticketSide === "short") state.ticketSide = "long";
  if (longBtn) longBtn.className = `dir-btn${state.ticketSide === "long" ? " active-long" : ""}`;
  if (shortBtn) {
    shortBtn.disabled = isSpot;
    if (isSpot) shortBtn.setAttribute("data-tooltip", "Spot CLOB supports Long only");
    else shortBtn.removeAttribute("data-tooltip");
    shortBtn.className = `dir-btn${!isSpot && state.ticketSide === "short" ? " active-short" : ""}`;
  }
}

function updateTicketLiveHeader(market, dir = "flat") {
  if (!market) return;
  const px = state.orderbook?.symbol === market.symbol && state.orderbook?.midPrice
    ? state.orderbook.midPrice
    : market.markPrice;

  const pxEl = $("tk-live-price");
  if (pxEl) {
    const prev = state.prevPrices.tk;
    const nextText = fmtPx(px);
    if (pxEl.textContent !== nextText) {
      pxEl.textContent = nextText;
      const effDir = dir !== "flat" ? dir : (prev !== null && px !== prev ? (px > prev ? "up" : "down") : "flat");
      if (effDir !== "flat") flash(pxEl, effDir);
    }
    state.prevPrices.tk = px;
  }

  const chgEl = $("tk-live-chg");
  if (chgEl) {
    const chg = Number(market.changePct24h || 0);
    chgEl.textContent = `${chg >= 0 ? "+" : ""}${chg.toFixed(2)}%`;
    chgEl.className = `chg-pill num ${chg >= 0 ? "text-pos" : "text-neg"}`;
  }

  const ob = state.orderbook?.symbol === market.symbol ? state.orderbook : null;
  const bestBid = ob?.bestBid ?? ob?.bids?.[0]?.[0] ?? market.bidPrice;
  const bestAsk = ob?.bestAsk ?? ob?.asks?.[0]?.[0] ?? market.askPrice;
  const spreadBps = ob?.spreadBps ?? (bestBid > 0 && bestAsk > 0 ? ((bestAsk - bestBid) / ((bestAsk + bestBid) / 2)) * 10000 : null);

  const spEl = $("tk-live-spread");
  if (spEl) spEl.textContent = Number.isFinite(spreadBps) ? `${spreadBps.toFixed(1)} bps` : "--";
  const bidEl = $("tk-live-bid");
  if (bidEl) bidEl.textContent = bestBid > 0 ? fmtPx(bestBid, false) : "--";
  const askEl = $("tk-live-ask");
  if (askEl) askEl.textContent = bestAsk > 0 ? fmtPx(bestAsk, false) : "--";
}

/**
 * Renders the 12-level real-time order book ladder (6 asks descending, spread bar,
 * 6 bids descending). Highlights every price level consumed by the ticket's notional
 * fill with `.is-fill` so slippage is visible directly on the book.
 */
function renderOrderbookLadder(ob, sizing, side) {
  const asksHost = $("ob-asks");
  const bidsHost = $("ob-bids");
  if (!asksHost || !bidsHost || !ob) return;

  const rawAsks = (ob.asks || []).slice(0, 6);
  const rawBids = (ob.bids || []).slice(0, 6);

  let cumA = 0;
  let cumNotionalA = 0;
  const askLevels = rawAsks.map(([p, q]) => {
    cumA += q;
    const prevNotional = cumNotionalA;
    cumNotionalA += p * q;
    const isFill = side === "long" && sizing?.valid && sizing.notionalUsd > 0 && prevNotional < sizing.notionalUsd;
    return { p, q, cum: cumA, isFill };
  });

  let cumB = 0;
  let cumNotionalB = 0;
  const bidLevels = rawBids.map(([p, q]) => {
    cumB += q;
    const prevNotional = cumNotionalB;
    cumNotionalB += p * q;
    const isFill = side === "short" && sizing?.valid && sizing.notionalUsd > 0 && prevNotional < sizing.notionalUsd;
    return { p, q, cum: cumB, isFill };
  });

  const maxCum = Math.max(1e-9, cumA, cumB);

  // Reverse asks so the highest ask sits at the top and best ask hugs the spread bar.
  const askDisplay = askLevels.slice().reverse();
  asksHost.replaceChildren();
  for (let i = 0; i < 6 - askDisplay.length; i += 1) {
    asksHost.appendChild(el("div", { class: "ob-row ask is-empty" }, [
      el("span", { class: "ob-px", text: "--" }),
      el("span", { class: "ob-sz", text: "--" }),
      el("span", { class: "ob-cum", text: "--" })
    ]));
  }
  askDisplay.forEach((lvl) => {
    const pct = Math.max(4, Math.min(100, (lvl.cum / maxCum) * 100)).toFixed(1);
    const row = el("div", { class: `ob-row ask${lvl.isFill ? " is-fill" : ""}` }, [
      el("span", { class: "ob-px", text: fmtPx(lvl.p, false) }),
      el("span", { class: "ob-sz", text: fmtQty(lvl.q) }),
      el("span", { class: "ob-cum", text: fmtQty(lvl.cum) })
    ]);
    row.style.setProperty("--depth-pct", `${pct}%`);
    asksHost.appendChild(row);
  });

  bidsHost.replaceChildren();
  bidLevels.forEach((lvl) => {
    const pct = Math.max(4, Math.min(100, (lvl.cum / maxCum) * 100)).toFixed(1);
    const row = el("div", { class: `ob-row bid${lvl.isFill ? " is-fill" : ""}` }, [
      el("span", { class: "ob-px", text: fmtPx(lvl.p, false) }),
      el("span", { class: "ob-sz", text: fmtQty(lvl.q) }),
      el("span", { class: "ob-cum", text: fmtQty(lvl.cum) })
    ]);
    row.style.setProperty("--depth-pct", `${pct}%`);
    bidsHost.appendChild(row);
  });
  for (let i = bidLevels.length; i < 6; i += 1) {
    bidsHost.appendChild(el("div", { class: "ob-row bid is-empty" }, [
      el("span", { class: "ob-px", text: "--" }),
      el("span", { class: "ob-sz", text: "--" }),
      el("span", { class: "ob-cum", text: "--" })
    ]));
  }

  const midEl = $("ob-mid");
  if (midEl && Number.isFinite(ob.midPrice)) {
    const prevMid = state.prevPrices.obMid;
    const nextTxt = fmtPx(ob.midPrice);
    if (midEl.textContent !== nextTxt) {
      midEl.textContent = nextTxt;
      if (prevMid !== null && ob.midPrice !== prevMid) {
        flash(midEl, ob.midPrice > prevMid ? "up" : "down");
      }
    }
    state.prevPrices.obMid = ob.midPrice;
  }

  const spreadEl = $("ob-spread-bps");
  if (spreadEl) {
    spreadEl.textContent = Number.isFinite(ob.spreadBps) ? `Spread ${ob.spreadBps.toFixed(1)} bps` : "Spread --";
  }
}

function renderLiveTradesTape(freshIds = new Set()) {
  const body = $("live-trades-body");
  if (!body) return;
  if (!state.trades.length) {
    body.replaceChildren(el("div", { class: "empty-inline", text: "Waiting for live executions..." }));
    return;
  }

  const notionals = state.trades.map((t) => t.notionalUsd).filter(Number.isFinite).sort((a, b) => a - b);
  const medianNotional = notionals.length ? notionals[Math.floor(notionals.length / 2)] : 0;

  body.replaceChildren();
  state.trades.forEach((t) => {
    const isLarge = medianNotional > 0 && t.notionalUsd >= medianNotional * 5;
    const isNew = freshIds.has(t.id);
    const cls = `tt-row ${t.side === "sell" ? "sell" : "buy"}${isNew ? " trade-row-new" : ""}${isLarge ? " is-large" : ""}`;
    body.appendChild(
      el("div", { class: cls }, [
        el("span", { class: "tt-px", text: fmtPx(t.price, false) }),
        el("span", { class: "tt-sz", text: fmtQty(t.qty) }),
        el("span", { class: "tt-time", text: fmtUtcTime(t.timeMs) })
      ])
    );
  });
}

/**
 * Re-runs deterministic ATR sizing, L2 VWAP order book walk, funding carry,
 * and the 8-check risk gate, then updates the entire right-hand Ticket inspector.
 */
function recomputeAndRenderTicket(fromLiveFrame = false) {
  const market = state.marketsBySymbol.get(state.selectedSymbol) || state.marketsScored.find((m) => m.symbol === state.selectedSymbol);
  if (!market || !state.orderbook) return;

  updateDirectionButtons(market);
  updateTicketLiveHeader(market, "flat");

  const atrInfo = computeAtr14(state.klines?.candles || [], 14);
  const effectiveAtr = Number.isFinite(atrInfo.atr) && atrInfo.atr > 0 ? atrInfo.atr : market.markPrice * 0.016;
  state.lastAtr = atrInfo;

  const mid = state.orderbook.midPrice || market.markPrice;
  const levels = state.ticketSide === "long" ? state.orderbook.asks : state.orderbook.bids;
  const prelimNotional = Number.isFinite(state.equityUsd) && state.equityUsd > 0 ? state.equityUsd * 0.5 : 5000;
  const prelimWalk = walkOrderbookVwap(levels, prelimNotional, mid);
  const depthCap = prelimWalk.depthWithin1PctUsd > 0 ? prelimWalk.depthWithin1PctUsd * 0.4 : Infinity;

  const sizing = computePositionSizing({
    equityUsd: state.equityUsd,
    riskPct: state.riskPct,
    entryPrice: mid,
    atr: effectiveAtr,
    stopAtrMultiple: state.stopAtrMultiple,
    side: state.ticketSide,
    targetR: 2.0,
    maxLeverage: 5,
    depthCapUsd: depthCap
  });

  const walk = walkOrderbookVwap(levels, sizing.notionalUsd, mid);
  const fundingCost = market.marketType === "perp"
    ? computeFundingCost(sizing.notionalUsd, market.fundingRateHourly, state.ticketSide, 8)
    : { usd: 0, bps: 0, direction: "neutral" };

  const quoteAgeSec = state.quoteFetchedMs ? Math.max(0, (Date.now() - state.quoteFetchedMs) / 1000) : 999;
  const quoteAgeDisplaySec = Math.round(quoteAgeSec);
  const gate = evaluateRiskGate({
    sizing,
    orderbookWalk: walk,
    fundingApr: market.fundingApr,
    basisBps: market.basisBps,
    nextEvent: state.intel?.macroEvents?.nextHighImpactEvent || null,
    regime: state.regime,
    side: state.ticketSide,
    quoteAgeSec
  });

  const rationale = buildRationale({
    symbol: market.symbol,
    side: state.ticketSide,
    regime: state.regime,
    etf5dUsd: state.intel?.etfBtcHistory?.flow5dUsd,
    sizing,
    orderbookWalk: walk,
    fundingApr: market.fundingApr,
    nextEvent: state.intel?.macroEvents?.nextHighImpactEvent || null
  });

  state.lastSizing = sizing;
  state.lastWalk = walk;
  state.lastGate = gate;
  state.lastFundingCost = fundingCost;
  state.lastRationale = rationale;

  const baseUnit = market.symbol.split(/[-_]/)[0];
  const friendlyErr = SIZING_ERROR_LABELS[sizing.reason] || "Invalid sizing";
  $("tk-base-qty").textContent = sizing.valid ? `${fmtQty(sizing.baseQty)} ${baseUnit}` : "--";
  $("tk-notional").textContent = sizing.valid ? `${fmtUsd(sizing.notionalUsd)} notional` : friendlyErr;
  $("tk-stop").textContent = sizing.valid ? fmtPx(sizing.stopPrice) : "--";
  $("tk-target").textContent = sizing.valid ? `TP ${fmtPx(sizing.targetPrice)} (2R)` : "--";
  $("tk-leverage").textContent = sizing.valid ? `${sizing.leverage.toFixed(2)}×` : "--";
  $("tk-max-loss").textContent = sizing.valid ? `Max loss ${fmtUsd(sizing.maxLossUsd)}` : "--";
  $("tk-slippage").textContent = Number.isFinite(walk.slippageBps) ? `${walk.slippageBps.toFixed(1)} bps` : "--";

  const fundEl = $("tk-funding-cost");
  if (market.marketType === "spot") {
    fundEl.textContent = "Spot · 0 funding";
    fundEl.className = "size-cell-sub text-muted";
  } else {
    fundEl.textContent = `8h Fund ${fmtUsd(fundingCost.usd, true)}`;
    fundEl.className = `size-cell-sub num ${Number.isFinite(fundingCost.usd) ? (fundingCost.usd >= 0 ? "text-pos" : "text-neg") : "text-muted"}`;
  }

  renderOrderbookLadder(state.orderbook, sizing, state.ticketSide);
  renderTicketVisualChart(sizing, walk, mid);

  const summaryTag = $("gate-summary-badge");
  summaryTag.textContent = gate.summaryLabel;
  summaryTag.className = `tag ${gate.failCount > 0 ? "tag-neg" : gate.warnCount > 0 ? "tag-warn" : "tag-pos"}`;

  const gateGrid = $("risk-gate-grid");
  gateGrid.replaceChildren();
  gate.checks.forEach((chk) => {
    const dotCls = chk.status === "pass" ? "dot-pos" : chk.status === "warn" ? "dot-warn" : "dot-neg";
    const rowCls = chk.status === "fail" ? "fail" : chk.status === "warn" ? "warn" : "";
    gateGrid.appendChild(
      el("div", { class: `gate-item ${rowCls}`, "data-tooltip": chk.detail || chk.label }, [
        el("span", { class: "gate-left" }, [el("span", { class: `dot ${dotCls}` }), el("span", { text: chk.label })]),
        el("span", { class: "gate-val", text: chk.valueText })
      ])
    );
  });

  $("tk-rationale").textContent = rationale;
  const bookSourceLabel = state.streamStatus.state === "live" ? "SoDEX WS l2Book" : "SoDEX REST book";
  if (!fromLiveFrame || !$("tk-provenance-chips").children.length) {
    const provRow = $("tk-provenance-chips");
    provRow.replaceChildren();
    [
      [`${bookSourceLabel} · ${quoteAgeDisplaySec}s`, "orderbook"],
      [`SoDEX /klines · ATR ${atrInfo.atrPct ? `${atrInfo.atrPct.toFixed(2)}%` : "est"}`, "klines"],
      [`SoSoValue /etfs · ${timeAgo(state.intel?.provenance?.etf?.fetchedAt)}`, "etf"],
      [`SoSoValue /macro · ${timeAgo(state.intel?.provenance?.macro?.fetchedAt)}`, "macro"]
    ].forEach(([txt, key]) => {
      provRow.appendChild(el("button", {
        class: "src-chip chip-btn",
        type: "button",
        "data-prov": key,
        "data-tooltip": "Inspect endpoint & timestamp",
        text: txt
      }));
    });
  } else {
    const firstChip = $("tk-provenance-chips").firstElementChild;
    if (firstChip) firstChip.textContent = `${bookSourceLabel} · ${quoteAgeDisplaySec}s`;
  }

  const confirmBtn = $("btn-confirm-ticket");
  if (gate.staleBlocked) {
    confirmBtn.disabled = false;
    confirmBtn.className = "btn btn-warn btn-lg";
    confirmBtn.textContent = `Refresh Stale Quote (${quoteAgeDisplaySec}s > 60s)`;
  } else if (!sizing.valid) {
    confirmBtn.className = "btn btn-primary btn-lg";
    confirmBtn.disabled = true;
    confirmBtn.textContent = friendlyErr;
  } else {
    confirmBtn.disabled = false;
    confirmBtn.className = "btn btn-primary btn-lg";
    const warns = gate.warnCount + gate.failCount;
    confirmBtn.textContent = warns > 0
      ? `Confirm Paper Ticket (${warns} Ack)`
      : "Confirm Paper Ticket (8/8 Pass)";
  }
}

function renderTicketVisualChart(sizing, walk, mid) {
  const micro = $("micro-module");
  if (micro) micro.dataset.activeChart = state.ticketChartMode;
  const host = $("chart-ticket-visual");
  const stat = $("tk-vwap-summary");

  if (state.ticketChartMode === "depth") {
    stat.textContent = walk.vwap != null
      ? `VWAP ${fmtPx(walk.vwap)} · Slip ${walk.slippageBps.toFixed(1)} bps`
      : "Book thin / unfilled";
    host.innerHTML = renderOrderbookDepthChart({
      bids: state.orderbook?.bids || [],
      asks: state.orderbook?.asks || [],
      midPrice: mid,
      notionalUsd: sizing.notionalUsd,
      side: state.ticketSide,
      vwap: walk.vwap
    });
  } else if (state.ticketChartMode === "kline") {
    stat.textContent = sizing.valid ? `SL ${fmtPx(sizing.stopPrice)} · TP ${fmtPx(sizing.targetPrice)}` : "48h Price";
    const candles = (state.klines?.candles || []).map((c) => ({ ...c }));
    if (candles.length && Number.isFinite(mid)) {
      candles[candles.length - 1].c = mid;
    }
    host.innerHTML = renderKlineStopChart({
      candles,
      entryPrice: mid,
      stopPrice: sizing.valid ? sizing.stopPrice : null,
      targetPrice: sizing.valid ? sizing.targetPrice : null
    });
  } else if (state.ticketChartMode === "book") {
    const bb = state.orderbook?.bestBid ?? state.orderbook?.bids?.[0]?.[0];
    const ba = state.orderbook?.bestAsk ?? state.orderbook?.asks?.[0]?.[0];
    stat.textContent = bb && ba ? `Best ${fmtPx(bb, false)} / ${fmtPx(ba, false)}` : "Live L2 Ladder";
  } else if (state.ticketChartMode === "trades") {
    stat.textContent = state.trades.length
      ? `${state.trades.length} prints · Last ${fmtUtcTime(state.trades[0].timeMs)}`
      : "Streaming trades...";
  }
}

/* ==================== JOURNALS & DAILY BRIEF ==================== */

function getEnrichedJournal() {
  return state.journal.map((entry) => {
    const liveMark = state.marketsBySymbol.get(entry.symbol)?.markPrice ?? entry.entryPrice;
    if (entry.status === "closed") {
      return { ...entry, liveMarkPrice: liveMark, livePnlUsd: entry.realizedPnlUsd ?? 0, liveR: entry.realizedR ?? 0, hitStatus: "closed" };
    }
    const repriced = repriceJournalEntry(entry, liveMark);
    return {
      ...entry,
      liveMarkPrice: repriced.liveMarkPrice,
      livePnlUsd: repriced.unrealizedPnlUsd,
      liveR: repriced.unrealizedR,
      hitStatus: repriced.hitStatus
    };
  });
}

function disarmClearJournal() {
  state.clearJournalArmed = false;
  if (clearJournalTimer) {
    clearTimeout(clearJournalTimer);
    clearJournalTimer = null;
  }
  const btn = $("btn-journal-clear");
  if (btn) {
    btn.textContent = "Clear Journal";
    btn.classList.remove("btn-warn");
  }
}

function renderJournals() {
  const enriched = getEnrichedJournal();
  const count = enriched.length;
  $("nav-journal-count").textContent = String(count);
  $("full-journal-summary").textContent = pluralize(count, "Ticket");

  const briefSummary = $("brief-ticket-summary");
  if (briefSummary) {
    briefSummary.replaceChildren(
      el("strong", { id: "brief-ticket-count", text: String(count) }),
      ` ${count === 1 ? "ticket" : "tickets"}`
    );
  }

  const clearBtn = $("btn-journal-clear");
  if (clearBtn) {
    clearBtn.disabled = count === 0;
    if (count === 0) disarmClearJournal();
  }

  const netPnl = enriched.reduce((sum, e) => sum + Number(e.livePnlUsd || 0), 0);
  const pnlBadge = $("desk-journal-pnl");
  pnlBadge.textContent = `Net ${fmtUsd(netPnl, true)}`;
  pnlBadge.className = `tag ${netPnl > 0 ? "tag-pos" : netPnl < 0 ? "tag-neg" : ""}`;

  const deskTbody = $("desk-journal-tbody");
  deskTbody.replaceChildren();
  if (!count) {
    deskTbody.appendChild(el("tr", {}, [
      el("td", { colspan: "6", class: "text-muted", text: "No paper tickets yet." })
    ]));
  } else {
    enriched.slice(0, 4).forEach((t) => {
      const statusLabel = t.status === "closed" ? "Closed" : t.hitStatus === "target_hit" ? "TP Hit" : t.hitStatus === "stop_hit" ? "SL Hit" : "Open";
      const statusCls = statusLabel === "Open" ? "tag-accent" : statusLabel === "TP Hit" ? "tag-pos" : statusLabel === "SL Hit" ? "tag-neg" : "";
      deskTbody.appendChild(el("tr", {}, [
        el("td", {}, [el("strong", { text: t.symbol }), document.createTextNode(" "), el("span", { class: `tag ${statusCls}`, text: statusLabel })]),
        el("td", { class: t.side === "long" ? "text-pos" : "text-neg", text: t.side === "long" ? "Long" : "Short" }),
        el("td", { class: "r", text: fmtPx(t.entryPrice) }),
        el("td", { class: "r", text: fmtPx(t.liveMarkPrice) }),
        el("td", { class: `r ${t.livePnlUsd >= 0 ? "text-pos" : "text-neg"}`, text: `${fmtUsd(t.livePnlUsd, true)} (${t.liveR >= 0 ? "+" : ""}${t.liveR.toFixed(2)}R)` }),
        el("td", { class: "r" }, [el("span", { class: `tag ${t.overrideReason ? "tag-warn" : "tag-pos"}`, text: t.overrideReason ? "Override" : "8/8" })])
      ]));
    });
  }

  const fullTbody = $("full-journal-tbody");
  fullTbody.replaceChildren();
  if (!count) {
    fullTbody.appendChild(el("tr", {}, [el("td", { colspan: "10", class: "text-muted", text: "No paper tickets yet." })]));
    return;
  }

  enriched.forEach((t) => {
    const actionsCell = el("td", { class: "r" });
    if (t.status === "open") {
      const closeBtn = el("button", { class: "btn btn-sm", type: "button", text: "Close" });
      closeBtn.addEventListener("click", () => {
        state.journal = closeTicket(t.id, t.liveMarkPrice, t.livePnlUsd, t.liveR);
        renderJournals();
        renderBriefPreview();
      });
      actionsCell.appendChild(closeBtn);
    } else {
      const delBtn = el("button", { class: "btn btn-sm", type: "button", text: "Remove" });
      delBtn.addEventListener("click", () => {
        state.journal = deleteTicket(t.id);
        renderJournals();
        renderBriefPreview();
      });
      actionsCell.appendChild(delBtn);
    }

    fullTbody.appendChild(el("tr", {}, [
      el("td", { class: "mono", text: (t.loggedAt || "").slice(5, 16).replace("T", " ") }),
      el("td", {}, [el("strong", { text: t.symbol })]),
      el("td", { class: t.side === "long" ? "text-pos" : "text-neg", text: t.side.toUpperCase() }),
      el("td", { class: "r", text: fmtPx(t.entryPrice) }),
      el("td", { class: "r", text: `${fmtPx(t.stopPrice)} / ${fmtPx(t.targetPrice)}` }),
      el("td", { class: "r", text: fmtPx(t.liveMarkPrice) }),
      el("td", { class: "r", text: fmtUsd(t.notionalUsd) }),
      el("td", { class: `r ${t.livePnlUsd >= 0 ? "text-pos" : "text-neg"}`, text: `${fmtUsd(t.livePnlUsd, true)} (${t.liveR >= 0 ? "+" : ""}${t.liveR.toFixed(2)}R)` }),
      el("td", { text: t.overrideReason ? `${t.gateSummary} · ${t.overrideReason}` : (t.gateSummary || "8/8 Pass") }),
      actionsCell
    ]));
  });
}

function renderBriefPreview() {
  const dateUtc = new Date().toISOString().slice(0, 10);
  $("brief-preview-date").textContent = `${dateUtc} UTC`;
  $("brief-preview-regime").textContent = state.regime ? `${state.regime.score} · ${state.regime.label}` : "--";
  const etfEl = $("brief-preview-etf");
  const flow = state.intel?.etfBtcHistory?.flow5dUsd;
  etfEl.textContent = fmtUsd(flow, true);
  etfEl.style.color = (flow ?? 0) >= 0 ? "var(--pos)" : "var(--neg)";
  const top = state.marketsScored[0];
  $("brief-preview-top").textContent = top ? `${top.symbol} (${top.compositeScore})` : "--";
}

/* ==================== MODALS & USER ACTIONS ==================== */

function updateOverrideCounter(len) {
  const elCount = $("override-char-count");
  if (!elCount) return;
  elCount.textContent = `${len} / ${OVERRIDE_MIN_CHARS} min`;
  elCount.classList.toggle("is-ok", len >= OVERRIDE_MIN_CHARS);
}

function openConfirmModal() {
  if (!state.lastGate || !state.lastSizing) return;
  if (state.lastGate.staleBlocked) { selectMarket(state.selectedSymbol); return; }
  if (!state.lastSizing.valid) return;

  const market = state.marketsBySymbol.get(state.selectedSymbol);
  const body = $("modal-confirm-body");
  body.replaceChildren(
    el("div", { class: "kv-list" }, [
      el("div", { class: "kv-box" }, [el("span", { text: "Market & Side" }), el("strong", { text: `${market.symbol} · ${state.ticketSide.toUpperCase()}` })]),
      el("div", { class: "kv-box" }, [el("span", { text: "Size & Leverage" }), el("strong", { text: `${fmtUsd(state.lastSizing.notionalUsd)} (${state.lastSizing.leverage.toFixed(2)}×)` })]),
      el("div", { class: "kv-box" }, [el("span", { text: "Entry / Stop / Target" }), el("strong", { text: `${fmtPx(state.orderbook.midPrice || market.markPrice)} / ${fmtPx(state.lastSizing.stopPrice)} / ${fmtPx(state.lastSizing.targetPrice)}` })]),
      el("div", { class: "kv-box" }, [el("span", { text: "Max Loss & Slippage" }), el("strong", { text: `${fmtUsd(state.lastSizing.maxLossUsd)} · ${state.lastWalk?.slippageBps?.toFixed(1) ?? "--"} bps` })])
    ]),
    el("div", { class: "settings-status", text: `Risk Gate: ${state.lastGate.summaryLabel}. Paper ledger only — no mainnet orders signed.` })
  );

  const overrideWrap = $("confirm-override-wrap");
  const overrideInput = $("input-override-reason");
  overrideInput.value = "";
  updateOverrideCounter(0);
  const needsReason = state.lastGate.requiresOverride;
  overrideWrap.classList.toggle("hidden", !needsReason);
  $("btn-submit-ticket").disabled = needsReason;
  openModal("modal-confirm", needsReason ? overrideInput : $("btn-submit-ticket"));
}

function submitConfirmedTicket() {
  const needsReason = state.lastGate?.requiresOverride;
  const reason = $("input-override-reason").value.trim();
  if (needsReason && reason.length < OVERRIDE_MIN_CHARS) return;

  const market = state.marketsBySymbol.get(state.selectedSymbol);
  const { entries } = appendTicket({
    symbol: market.symbol,
    marketType: market.marketType,
    network: state.network,
    side: state.ticketSide,
    entryPrice: state.orderbook.midPrice || market.markPrice,
    stopPrice: state.lastSizing.stopPrice,
    targetPrice: state.lastSizing.targetPrice,
    baseQty: state.lastSizing.baseQty,
    notionalUsd: state.lastSizing.notionalUsd,
    maxLossUsd: state.lastSizing.maxLossUsd,
    leverage: state.lastSizing.leverage,
    slippageBps: state.lastWalk?.slippageBps ?? null,
    gateSummary: state.lastGate.summaryLabel,
    gateChecks: state.lastGate.checks,
    overrideReason: needsReason ? reason : null,
    rationale: state.lastRationale
  });
  state.journal = entries;
  closeModal("modal-confirm");
  renderJournals();
  renderBriefPreview();
}

function openProvenanceModal(key) {
  const body = $("modal-prov-body");
  body.replaceChildren();
  const map = state.intel?.provenance || {};
  let info = map[key];
  if (key === "orderbook") {
    info = {
      endpoint: state.streamStatus.state === "live"
        ? `wss://${state.network}-gw.sodex.dev/ws/${state.orderbook?.marketType === "spot" ? "spot" : "perps"} · l2Book (${state.orderbook?.symbol})`
        : state.orderbook?.endpoint,
      mode: state.streamStatus.state === "live" ? "ws-live (500ms)" : "rest-live",
      fetchedAt: state.orderbook?.fetchedAt,
      detail: `Update #${state.orderbook?.updateId ?? state.orderbook?.blockHeight ?? "--"}`
    };
  } else if (key === "klines") {
    info = { endpoint: state.klines?.endpoint, mode: "live", fetchedAt: state.klines?.fetchedAt, detail: `ATR(14) over ${state.lastAtr?.candlesUsed ?? 0} candles` };
  } else if (key === "regime") {
    info = { endpoint: "Weighted: /etfs (35%) + /fomc (25%) + /macro (20%) + /indices (20%)", mode: state.intel?.overallMode, fetchedAt: state.intel?.fetchedAt };
  }
  const safeInfo = info || { endpoint: "/api/soso/*", mode: state.intel?.overallMode || "snapshot", fetchedAt: state.intel?.fetchedAt || "--" };
  body.appendChild(
    el("div", { class: "kv-list" }, [
      el("div", { class: "kv-box" }, [el("span", { text: "Domain" }), el("strong", { text: key })]),
      el("div", { class: "kv-box" }, [el("span", { text: "Mode" }), el("strong", { text: safeInfo.mode || "snapshot" })]),
      el("div", { class: "kv-box", style: "grid-column: 1 / -1;" }, [el("span", { text: "Endpoint" }), el("strong", { class: "mono", text: safeInfo.endpoint || "--" })]),
      el("div", { class: "kv-box", style: "grid-column: 1 / -1;" }, [el("span", { text: "Fetched (UTC)" }), el("strong", { class: "mono", text: `${safeInfo.fetchedAt || "--"}${safeInfo.detail ? ` · ${safeInfo.detail}` : ""}` })])
    ])
  );
  openModal("modal-provenance");
}

function openSettingsModal() {
  $("input-byok-key").value = state.byokKey;
  byokToggleControl?.reset();
  const h = state.health;
  $("settings-health-box").textContent = h
    ? `SoSoValue: ${h.ok ? h.sosoMode : "offline"} · SoDEX WS: ${state.streamStatus.state} (${state.streamStatus.ticksPerMin}/min)`
    : "Local static snapshot fallback";
  openModal("modal-settings", $("input-byok-key"));
}

async function handleWalletInspect() {
  const addr = $("input-wallet-addr").value.trim();
  if (!/^0x[a-fA-F0-9]{40}$/.test(addr)) {
    $("wallet-empty").textContent = "Enter a valid 42-character 0x EVM address.";
    $("wallet-empty").classList.remove("hidden");
    $("wallet-result").classList.add("hidden");
    return;
  }
  $("wallet-empty").textContent = "Querying unsigned SoDEX wallet endpoints...";
  $("wallet-empty").classList.remove("hidden");
  try {
    const res = await fetchWalletBalances(addr, state.network);
    state.walletData = res;
    $("wallet-empty").classList.add("hidden");
    $("wallet-result").classList.remove("hidden");
    $("wallet-total-usd").textContent = fmtUsd(res.totalUsdEst);

    // Disable "Use as Desk Equity" when balance is $0 instead of silently resetting to $10,000.
    const syncBtn = $("btn-use-wallet-equity");
    const hasEquity = Number.isFinite(res.totalUsdEst) && res.totalUsdEst >= 1;
    if (syncBtn) {
      syncBtn.disabled = !hasEquity;
      syncBtn.setAttribute(
        "data-tooltip",
        hasEquity
          ? "Copy this balance into Desk Equity"
          : (res.partialFailure ? "Partial wallet feed — retry before syncing" : "No positive balance to sync")
      );
      tooltipController?.refresh(syncBtn);
    }

    const renderList = (hostId, items) => {
      const host = $(hostId);
      host.replaceChildren();
      if (!items.length) {
        host.appendChild(el("div", { class: "empty-inline", text: "No balances found on this network." }));
        return;
      }
      items.forEach((b) => {
        host.appendChild(el("div", { class: "wallet-row" }, [
          el("strong", { text: b.asset || b.symbol || "USDC" }),
          el("span", { class: "mono", text: `${b.balance} (${fmtUsd(b.usdValue)})` })
        ]));
      });
    };
    renderList("wallet-perps-list", res.perpBalances || []);
    renderList("wallet-evm-list", res.evmBalances || []);
  } catch (err) {
    $("wallet-empty").textContent = `Wallet lookup failed: ${err.message}`;
  }
}

function getBriefPayload() {
  return {
    generatedAt: new Date().toISOString(),
    regime: state.regime,
    intel: state.intel,
    markets: state.marketsScored,
    tickets: getEnrichedJournal(),
    network: state.network === "mainnet" ? "Mainnet" : "Testnet",
    overallMode: state.intel?.overallMode || "snapshot",
    sodexMode: state.streamStatus.state === "paused"
      ? "Paused"
      : (state.marketsRaw.length > 0 && state.marketsFetchedAt
          ? (state.streamStatus.state === "live" ? "Live" : "REST")
          : "Snapshot")
  };
}

/** Validates numeric ticket parameter inputs immediately and highlights invalid boxes. */
function bindNumericParam(inputId, stateKey, minVal = 0.0001) {
  const input = $(inputId);
  if (!input) return;
  input.addEventListener("input", (e) => {
    const raw = String(e.target.value || "").trim();
    const val = raw === "" ? Number.NaN : Number(raw);
    const ok = Number.isFinite(val) && val >= minVal;
    input.closest(".param-box")?.classList.toggle("is-invalid", !ok);
    state[stateKey] = ok ? val : Number.NaN;
    recomputeAndRenderTicket();
  });
}

/* ==================== EVENT WIRING & BACKGROUND TIMERS ==================== */

function bindEvents() {
  tooltipController = initCustomTooltips();
  modalController = createModalController();
  ssiSelectMenu = createCustomSelect($("ssi-index-select"), {
    ariaLabel: "Select SSI index",
    minMenuWidth: 214
  });

  searchInputControl = enhanceClearableInput({
    input: $("screener-search"),
    clearBtn: $("btn-screener-search-clear"),
    kbdHint: $("screener-search-kbd"),
    onClear: () => {
      state.searchQuery = "";
      renderScreener();
    }
  });

  walletInputControl = enhanceClearableInput({
    input: $("input-wallet-addr"),
    clearBtn: $("btn-wallet-addr-clear"),
    onClear: () => {
      $("wallet-empty").textContent = "Enter an EVM address to inspect unsigned SoDEX balances.";
      $("wallet-empty").classList.remove("hidden");
      $("wallet-result").classList.add("hidden");
    }
  });

  byokToggleControl = enhancePasswordToggle({
    input: $("input-byok-key"),
    toggleBtn: $("btn-toggle-byok-vis")
  });

  document.documentElement.dataset.network = state.network;

  document.querySelectorAll(".rail-item").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });
  document.querySelector('[data-nav="desk"]').addEventListener("click", (e) => {
    e.preventDefault();
    switchView("desk");
  });

  $("btn-theme-toggle").addEventListener("click", () => {
    applyTheme(state.theme === "dark" ? "light" : "dark");
  });

  $("btn-stream-toggle")?.addEventListener("click", () => {
    if (!liveStream) return;
    if (liveStream.isPaused()) liveStream.resume();
    else liveStream.pause();
  });

  $("btn-network-toggle").addEventListener("click", () => {
    state.network = state.network === "mainnet" ? "testnet" : "mainnet";
    document.documentElement.dataset.network = state.network;
    state.selectedSymbol = null;
    state.trades = [];
    liveStream?.setNetwork(state.network);
    loadAllData();
  });
  $("btn-provenance-pill").addEventListener("click", openSettingsModal);
  $("btn-open-settings").addEventListener("click", openSettingsModal);
  $("btn-banner-settings").addEventListener("click", openSettingsModal);
  $("btn-banner-retry").addEventListener("click", loadAllData);
  $("btn-refresh-all").addEventListener("click", loadAllData);

  $("btn-demo-mode").addEventListener("click", () => {
    state.equityUsd = 10000;
    state.riskPct = 1.0;
    state.stopAtrMultiple = 1.5;
    $("input-equity").value = "10000";
    $("input-risk-pct").value = "1.0";
    $("input-atr-mult").value = "1.5";
    document.querySelectorAll(".param-box.is-invalid").forEach((elBox) => elBox.classList.remove("is-invalid"));
    state.filterType = "all";
    document.querySelectorAll("#market-type-filter .u-tab").forEach((b) => {
      b.classList.toggle("active", b.dataset.filter === "all");
    });
    state.searchQuery = "";
    $("screener-search").value = "";
    searchInputControl?.sync();
    state.tradeableOnly = true;
    $("tradeable-switch").classList.add("on");
    $("btn-tradeable-only").setAttribute("aria-pressed", "true");
    renderScreener();
    switchView("desk");
    const top = state.marketsScored.find((m) => m.tradeable) || state.marketsScored[0];
    if (top) selectMarket(top.symbol);
  });

  $("btn-export-brief-top").addEventListener("click", () => openPrintableBrief(getBriefPayload()));
  $("btn-preview-brief").addEventListener("click", () => openPrintableBrief(getBriefPayload()));
  $("btn-download-brief-html").addEventListener("click", () => downloadBriefHtml(getBriefPayload()));

  document.querySelectorAll("#market-type-filter .u-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#market-type-filter .u-tab").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.filterType = btn.dataset.filter;
      renderScreener();
    });
  });

  // Sortable screener column headers
  document.querySelectorAll(".th-sort-btn[data-sort]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const col = btn.dataset.sort;
      if (state.sortBy === col) {
        state.sortDir = state.sortDir === "desc" ? "asc" : "desc";
      } else {
        state.sortBy = col;
        state.sortDir = "desc";
      }
      renderScreener();
    });
  });

  $("btn-tradeable-only").addEventListener("click", () => {
    state.tradeableOnly = !state.tradeableOnly;
    $("tradeable-switch").classList.toggle("on", state.tradeableOnly);
    $("btn-tradeable-only").setAttribute("aria-pressed", String(state.tradeableOnly));
    renderScreener();
  });

  $("btn-show-all-markets").addEventListener("click", () => {
    if (state.searchQuery.trim()) {
      state.searchQuery = "";
      $("screener-search").value = "";
      searchInputControl?.sync();
    } else {
      state.tradeableOnly = false;
      $("tradeable-switch").classList.remove("on");
      $("btn-tradeable-only").setAttribute("aria-pressed", "false");
    }
    renderScreener();
  });

  $("screener-search").addEventListener("input", (e) => {
    state.searchQuery = e.target.value;
    renderScreener();
  });

  $("ssi-index-select").addEventListener("change", (e) => {
    state.selectedSsi = e.target.value;
    renderSsiHeatmapAndConstituents();
    ensureSectorConstituents(state.selectedSsi);
  });

  $("btn-side-long").addEventListener("click", () => { state.ticketSide = "long"; recomputeAndRenderTicket(); });
  $("btn-side-short").addEventListener("click", () => {
    const market = state.marketsBySymbol.get(state.selectedSymbol);
    if (market?.marketType === "spot") return;
    state.ticketSide = "short";
    recomputeAndRenderTicket();
  });

  bindNumericParam("input-equity", "equityUsd", 1);
  bindNumericParam("input-risk-pct", "riskPct", 0.01);
  bindNumericParam("input-atr-mult", "stopAtrMultiple", 0.1);

  document.querySelectorAll("#ticket-chart-tabs .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#ticket-chart-tabs .seg-btn").forEach((b) => {
        b.classList.remove("active");
        b.setAttribute("aria-selected", "false");
      });
      btn.classList.add("active");
      btn.setAttribute("aria-selected", "true");
      state.ticketChartMode = btn.dataset.chart;
      const micro = $("micro-module");
      if (micro) micro.dataset.activeChart = state.ticketChartMode;
      recomputeAndRenderTicket();
    });
  });

  $("btn-confirm-ticket").addEventListener("click", openConfirmModal);
  $("btn-export-ticket-json").addEventListener("click", () => {
    if (!state.lastSizing) return;
    downloadJson(`SoSoDesk-Ticket-${state.selectedSymbol}.json`, {
      generatedAt: new Date().toISOString(),
      symbol: state.selectedSymbol,
      network: state.network,
      side: state.ticketSide,
      sizing: state.lastSizing,
      orderbookWalk: state.lastWalk,
      riskGate: state.lastGate,
      rationale: state.lastRationale
    });
  });

  $("input-override-reason").addEventListener("input", (e) => {
    const len = e.target.value.trim().length;
    updateOverrideCounter(len);
    if (state.lastGate?.requiresOverride) {
      $("btn-submit-ticket").disabled = len < OVERRIDE_MIN_CHARS;
    }
  });
  $("btn-submit-ticket").addEventListener("click", submitConfirmedTicket);

  $("btn-save-byok").addEventListener("click", () => {
    state.byokKey = $("input-byok-key").value.trim();
    saveByokKey(state.byokKey);
    closeModal("modal-settings");
    loadAllData();
  });
  $("btn-clear-byok").addEventListener("click", () => {
    state.byokKey = "";
    saveByokKey("");
    $("input-byok-key").value = "";
    closeModal("modal-settings");
    loadAllData();
  });

  $("btn-open-full-journal").addEventListener("click", () => switchView("journal"));
  const exportLedger = () => downloadJson("SoSoDesk-Journal-Ledger.json", getEnrichedJournal());
  $("btn-export-ledger-desk").addEventListener("click", exportLedger);
  $("btn-journal-export").addEventListener("click", exportLedger);

  // Two-click safety guard prevents accidental journal wipe; auto-disarms after 3 seconds.
  $("btn-journal-clear").addEventListener("click", () => {
    if (!state.journal.length) return;
    if (!state.clearJournalArmed) {
      state.clearJournalArmed = true;
      const btn = $("btn-journal-clear");
      btn.textContent = "Confirm Clear?";
      btn.classList.add("btn-warn");
      clearJournalTimer = setTimeout(disarmClearJournal, 3000);
      return;
    }
    disarmClearJournal();
    state.journal = clearJournal();
    renderJournals();
    renderBriefPreview();
  });

  $("btn-wallet-sample").addEventListener("click", () => {
    $("input-wallet-addr").value = SAMPLE_WALLET;
    walletInputControl?.sync();
    handleWalletInspect();
  });
  $("btn-wallet-fetch").addEventListener("click", handleWalletInspect);
  $("btn-use-wallet-equity").addEventListener("click", () => {
    const total = state.walletData?.totalUsdEst;
    if (!Number.isFinite(total) || total < 1) return;
    const eq = Math.round(total);
    state.equityUsd = eq;
    $("input-equity").value = String(eq);
    $("input-equity").closest(".param-box")?.classList.remove("is-invalid");
    switchView("desk");
    recomputeAndRenderTicket();
  });

  document.addEventListener("click", (e) => {
    const provBtn = e.target.closest("[data-prov]");
    if (provBtn) { openProvenanceModal(provBtn.dataset.prov); return; }
    const closeBtn = e.target.closest("[data-close-modal]");
    if (closeBtn) { closeModal(closeBtn.dataset.closeModal); return; }
    if (e.target.classList.contains("modal-backdrop")) closeAllModals();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (ssiSelectMenu?.isOpen()) {
        ssiSelectMenu.close(false);
        return;
      }
      closeAllModals();
      return;
    }
    if (
      e.key === "/"
      && !modalController?.isAnyOpen()
      && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)
    ) {
      e.preventDefault();
      $("screener-search")?.focus();
    }
  });

  // 1s live UTC clock, quote freshness & SoSoValue sync countdown
  setInterval(() => {
    updateClockAndFreshness();
    if (!state.sosoSyncInFlight && Date.now() >= state.sosoNextSyncMs) {
      syncSoSoIntelligence();
    }
  }, 1000);

  // 5s REST fallback poll (executes only if WebSocket is unavailable)
  setInterval(pollRestFallback, 5000);

  // 3s live tick-rate badge refresh
  setInterval(() => {
    if (liveStream) applyStreamStatus(liveStream.getStatus());
  }, 3000);
}

/* ==================== BOOT ==================== */

applyTheme(state.theme);
bindEvents();
updateClockAndFreshness();
initLiveStream();
loadAllData();
