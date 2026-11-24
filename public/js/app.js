/**
 * SoSoDesk — Main Interactive Terminal Controller (SoSoValue Native Dark + Light)
 * Pure vanilla ES modules. Zero external UI dependencies.
 * All API-sourced text is rendered safely via textContent / escaped DOM builders.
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

import { fetchMarkets, fetchOrderbook, fetchKlines, fetchWalletBalances } from "./data/sodex.js";
import { fetchHealth, fetchDeskIntelligence } from "./data/soso.js";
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

const BYOK_STORAGE = "sosodesk.byok.v1";
const THEME_STORAGE = "sosodesk.theme.v1";
const SAMPLE_WALLET = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";

function initialTheme() {
  const qp = new URLSearchParams(window.location.search).get("theme");
  if (qp === "light" || qp === "dark") return qp;
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE);
    if (saved === "light" || saved === "dark") return saved;
  } catch { /* ignore */ }
  return "dark";
}

const state = {
  theme: initialTheme(),
  view: "desk",
  network: "mainnet",
  byokKey: loadByokKey(),
  health: null,
  intel: null,
  regime: null,
  marketsRaw: [],
  marketsScored: [],
  marketsFetchedAt: null,
  marketCounts: { perps: 0, spot: 0 },
  filterType: "all",
  tradeableOnly: true,
  searchQuery: "",
  selectedSymbol: null,
  selectedSsi: "ssimag7",
  ticketSide: "short",
  ticketChartMode: "depth",
  equityUsd: 10000,
  riskPct: 1.0,
  stopAtrMultiple: 1.5,
  orderbook: null,
  klines: null,
  btcKlines: null,
  quoteFetchedMs: 0,
  lastSizing: null,
  lastWalk: null,
  lastGate: null,
  lastFundingCost: null,
  lastAtr: null,
  lastRationale: "",
  journal: loadJournal(),
  walletData: null
};

function applyTheme(theme) {
  state.theme = theme === "light" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", state.theme);
  const lbl = $("theme-label");
  if (lbl) lbl.textContent = state.theme === "dark" ? "Dark" : "Light";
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

function fmtUsd(v, signed = false) {
  if (!Number.isFinite(v)) return "--";
  const sign = signed ? (v > 0 ? "+" : v < 0 ? "-" : "") : (v < 0 ? "-" : "");
  const abs = Math.abs(v);
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  return `${sign}$${abs.toFixed(2)}`;
}

function fmtPx(v) {
  if (!Number.isFinite(v)) return "--";
  if (v >= 1000) return `$${v.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}`;
  if (v >= 10) return `$${v.toFixed(2)}`;
  if (v >= 1) return `$${v.toFixed(3)}`;
  return `$${v.toFixed(4)}`;
}

function fmtQty(v) {
  if (!Number.isFinite(v)) return "--";
  if (v >= 1000) return v.toLocaleString("en-US", { maximumFractionDigits: 1 });
  if (v >= 10) return v.toFixed(2);
  if (v >= 0.1) return v.toFixed(3);
  return v.toFixed(4);
}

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

function showBanner(msg) {
  const banner = $("status-banner");
  if (!msg) { banner.classList.add("hidden"); return; }
  $("status-banner-text").textContent = msg;
  banner.classList.remove("hidden");
}

function switchView(viewName) {
  state.view = viewName;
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

function openModal(id) { $(id)?.classList.remove("hidden"); }
function closeModal(id) { $(id)?.classList.add("hidden"); }
function closeAllModals() {
  document.querySelectorAll(".modal-backdrop").forEach((m) => m.classList.add("hidden"));
}

/* ==================== DATA LOADING ==================== */

async function loadAllData() {
  showBanner("");
  $("provenance-label").textContent = "Syncing...";

  try {
    const [healthRes, intelRes, mktRes] = await Promise.all([
      fetchHealth(state.byokKey).catch(() => ({ ok: true, sosoMode: "snapshot", sosoConfigured: false })),
      fetchDeskIntelligence(state.byokKey),
      fetchMarkets(state.network)
    ]);

    state.health = healthRes;
    state.intel = intelRes;
    state.marketsRaw = mktRes.markets || [];
    state.marketsFetchedAt = mktRes.fetchedAt;
    state.marketCounts = mktRes.counts || {
      perps: state.marketsRaw.filter((m) => m.marketType === "perp").length,
      spot: state.marketsRaw.filter((m) => m.marketType === "spot").length
    };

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

    scoreMarkets();
    updateTelemetryAndProvenance();
    renderMacroStrip();
    renderSsiHeatmapAndConstituents();
    renderLinkedNews();
    renderScreener();
    renderBottomTickerTape();

    const prevStillExists = state.marketsScored.find((m) => m.symbol === state.selectedSymbol);
    const initial = prevStillExists || state.marketsScored.find((m) => m.tradeable) || state.marketsScored[0];
    if (initial) {
      if (!prevStillExists) {
        state.ticketSide = initial.suggestedSide || (state.regime.bias === "long" ? "long" : "short");
      }
      await selectMarket(initial.symbol);
    }

    loadBtcHistoryForEtfChart();
    renderJournals();
    renderBriefPreview();
  } catch (err) {
    showBanner(`Data sync warning: ${err.message || "Network unavailable"} — Retry or inspect API Settings.`);
  }
}

async function loadBtcHistoryForEtfChart() {
  try {
    const k = await fetchKlines("BTC-USD", "perp", state.network, "1d", 14);
    if (k?.candles?.length) {
      state.btcKlines = [...k.candles].sort((a, b) => a.t - b.t).map((c) => Number(c.c));
      renderEtfChart();
    }
  } catch { /* non-fatal */ }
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

    return { ...m, basisBps, fundingApr, newsMentions: mentions, ...scores };
  }).sort((a, b) => b.compositeScore - a.compositeScore);
}

async function selectMarket(symbol) {
  const market = state.marketsScored.find((m) => m.symbol === symbol);
  if (!market) return;
  state.selectedSymbol = symbol;

  renderScreenerSelection();
  renderLinkedNews();

  $("tk-symbol").textContent = market.symbol;
  $("tk-spot-tag").classList.toggle("hidden", market.marketType !== "spot");
  $("chart-ticket-visual").innerHTML = `<div class="skeleton" style="height:96px;"></div>`;

  const link = $("link-open-sodex");
  link.href = state.network === "testnet"
    ? `https://testnet.sodex.com/trade/${encodeURIComponent(market.symbol)}`
    : `https://sodex.com/trade/${encodeURIComponent(market.symbol)}`;

  try {
    const [ob, kl] = await Promise.all([
      fetchOrderbook(market.symbol, market.marketType, state.network, 20),
      fetchKlines(market.symbol, market.marketType, state.network, "1h", 48)
    ]);
    state.orderbook = ob;
    state.klines = kl;
    state.quoteFetchedMs = Date.now();
    recomputeAndRenderTicket();
  } catch (err) {
    showBanner(`SoDEX orderbook/klines unreachable for ${market.symbol}: ${err.message}`);
  }
}

/* ==================== RENDERERS ==================== */

function updateTelemetryAndProvenance() {
  const totalVol = state.marketsScored.reduce((s, m) => s + Number(m.quoteVolume24hUsd || 0), 0);
  const btc = state.marketsScored.find((m) => m.symbol === "BTC-USD");
  const eth = state.marketsScored.find((m) => m.symbol === "ETH-USD");

  $("tele-vol").textContent = fmtUsd(totalVol);
  $("tele-markets").textContent = `${state.marketCounts.perps}P / ${state.marketCounts.spot}S`;

  const setTeleCoin = (id, row) => {
    const host = $(id);
    if (!row) { host.textContent = "--"; return; }
    const sign = row.changePct24h >= 0 ? "+" : "";
    host.textContent = `${fmtPx(row.markPrice)} (${sign}${row.changePct24h.toFixed(2)}%)`;
    host.className = `num ${row.changePct24h >= 0 ? "text-pos" : "text-neg"}`;
  };
  setTeleCoin("tele-btc", btc);
  setTeleCoin("tele-eth", eth);
  $("tele-regime").textContent = state.regime ? `${state.regime.score}/100 · ${state.regime.label}` : "--";

  const dot = $("provenance-dot");
  const label = $("provenance-label");
  const mode = state.intel?.overallMode || "snapshot";
  const sodexLive = state.marketsRaw.length > 0 && state.marketsFetchedAt;
  dot.className = `dot ${mode === "live" || mode === "cached" ? "dot-pos" : "dot-warn"}`;
  label.textContent = `${sodexLive ? "SoDEX Live" : "SoDEX Snap"} · SoSoValue ${mode === "live" ? "Live" : mode === "cached" ? "Cached" : "Snapshot"}`;

  $("network-label").textContent = state.network === "mainnet" ? "SoDEX Mainnet" : "SoDEX Testnet";
  $("wallet-network-chip").textContent = state.network === "mainnet" ? "SoDEX Mainnet" : "SoDEX Testnet";
  $("footer-telemetry").textContent = `SoDEX ${state.network} · SoSoValue ${mode} · Decision support only, no mainnet execution`;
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
  const btcRow = state.marketsScored.find((m) => m.symbol === "BTC-USD");
  const btcChg = btcRow ? btcRow.changePct24h : 0;

  const makeCell = ({ label, chip, provKey, valText, valClass = "", footLeft, footRight, alert = false }) => {
    return el("div", { class: `strip-cell${alert ? " alert" : ""}` }, [
      el("div", { class: "strip-head" }, [
        el("span", { text: label }),
        el("button", { class: "src-chip chip-btn", type: "button", "data-prov": provKey, text: chip })
      ]),
      el("div", { class: `kpi-val num ${valClass}`, text: valText }),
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

  kpiGrid.appendChild(makeCell({
    label: "FOMC Next Path",
    chip: "/fomc",
    provKey: "fomc",
    valText: Number.isFinite(fomc.holdOddsPct) ? `${fomc.holdOddsPct.toFixed(1)}%` : "--",
    footLeft: fomc.likeliestRange ? `${fomc.likeliestRange} bps` : "--",
    footRight: fomc.meetingDate || "--"
  }));

  kpiGrid.appendChild(makeCell({
    label: "48h Event Window",
    chip: "/macro",
    provKey: "macro",
    valText: ev ? ev.name : "Clear",
    valClass: ev ? "text-warn" : "text-pos",
    footLeft: ev ? `T-${ev.hoursAway}h` : "No Tier-1 event",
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
  const btcRow = state.marketsScored.find((m) => m.symbol === "BTC-USD");
  $("etf-sessions-tag").textContent = `${series.length || 0} Sessions`;
  $("etf-btc-legend").textContent = btcRow ? `BTC (${fmtPx(btcRow.markPrice)})` : "BTC";
  const btcAnchorSeries = state.btcKlines || (btcRow ? [btcRow.markPrice] : []);
  $("chart-etf-btc").innerHTML = renderEtfBtcDualChart(series, btcAnchorSeries);
}

function renderSsiHeatmapAndConstituents() {
  const indices = state.intel?.ssiIndices || [];
  const select = $("ssi-index-select");
  select.replaceChildren();
  indices.forEach((idx) => {
    const opt = el("option", { value: idx.ticker, text: idx.label });
    if (idx.ticker === state.selectedSsi) opt.selected = true;
    select.appendChild(opt);
  });
  if (!indices.some((i) => i.ticker === state.selectedSsi) && indices[0]) {
    state.selectedSsi = indices[0].ticker;
  }

  // SoSoValue-style Sector Heatmap Grid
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
      class: `heat-tile ${isPos ? "pos" : "neg"}${idx.ticker === state.selectedSsi ? " active" : ""}`
    }, [
      el("span", { class: "heat-name", text: idx.label.replace(/^SSI\s+/i, "") }),
      el("span", { class: `heat-pct num ${isPos ? "text-pos" : "text-neg"}`, text: `${isPos ? "+" : ""}${Number(idx.changePct24h || 0).toFixed(2)}%` })
    ]);
    tile.addEventListener("click", () => {
      state.selectedSsi = idx.ticker;
      select.value = idx.ticker;
      renderSsiHeatmapAndConstituents();
    });
    heatHost.appendChild(tile);
  });

  // Constituents horizontal bar grid
  const listHost = $("ssi-constituents-list");
  listHost.replaceChildren();
  const cmap = state.intel?.constituentsMap || {};
  const rows = cmap[state.selectedSsi] || cmap.ssimag7 || [];
  if (!rows.length) {
    listHost.appendChild(el("div", { class: "empty-inline", text: "Constituents unavailable." }));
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
  const display = (matched.length ? matched : allNews).slice(0, 3);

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
  return state.marketsScored.filter((m) => {
    if (state.filterType !== "all" && m.marketType !== state.filterType) return false;
    if (state.tradeableOnly && !m.tradeable) return false;
    if (q && !m.symbol.toLowerCase().includes(q)) return false;
    return true;
  });
}

function renderScreener() {
  const total = state.marketsScored.length;
  $("screener-count-tag").textContent = `${total} SoDEX Markets`;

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

  rows.slice(0, 14).forEach((m, idx) => {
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
      el("td", { text: fmtPx(m.markPrice) }),
      el("td", { class: m.changePct24h >= 0 ? "text-pos" : "text-neg", text: `${m.changePct24h >= 0 ? "+" : ""}${m.changePct24h.toFixed(2)}%` }),
      el("td", {
        class: m.marketType === "spot" ? "text-muted" : "num",
        text: m.marketType === "spot" ? "—" : `${m.fundingApr >= 0 ? "+" : ""}${m.fundingApr.toFixed(2)}%`
      }),
      el("td", { class: "num", text: Number.isFinite(m.basisBps) ? `${m.basisBps.toFixed(1)} bps` : "—" }),
      el("td", {
        class: m.marketType === "spot" ? "text-muted" : "num",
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

function renderScreenerSelection() {
  document.querySelectorAll("#screener-tbody tr").forEach((tr) => {
    tr.classList.toggle("selected", tr.dataset.sym === state.selectedSymbol);
  });
}

function renderBottomTickerTape() {
  const host = $("bottom-ticker-tape");
  host.replaceChildren();
  const picks = ["BTC-USD", "ETH-USD", "SOL-USD", "HYPE-USD", "SUI-USD", "LINK-USD", "vBTC_vUSDC"];
  const rows = picks.map((s) => state.marketsScored.find((m) => m.symbol === s)).filter(Boolean);
  const display = rows.length ? rows : state.marketsScored.slice(0, 6);
  display.forEach((m) => {
    const sign = m.changePct24h >= 0 ? "+" : "";
    host.appendChild(
      el("span", { class: "tape-item" }, [
        el("strong", { text: m.symbol.replace("-USD", "") }),
        el("span", { text: fmtPx(m.markPrice) }),
        el("span", { class: m.changePct24h >= 0 ? "text-pos" : "text-neg", text: `${sign}${m.changePct24h.toFixed(2)}%` })
      ])
    );
  });
}

/* ==================== TICKET BUILDER & 8-CHECK GATE ==================== */

function recomputeAndRenderTicket() {
  const market = state.marketsScored.find((m) => m.symbol === state.selectedSymbol);
  if (!market || !state.orderbook) return;

  $("btn-side-long").className = `dir-btn${state.ticketSide === "long" ? " active-long" : ""}`;
  $("btn-side-short").className = `dir-btn${state.ticketSide === "short" ? " active-short" : ""}`;

  const atrInfo = computeAtr14(state.klines?.candles || [], 14);
  const effectiveAtr = Number.isFinite(atrInfo.atr) && atrInfo.atr > 0 ? atrInfo.atr : market.markPrice * 0.016;
  state.lastAtr = atrInfo;

  const mid = state.orderbook.midPrice || market.markPrice;
  const levels = state.ticketSide === "long" ? state.orderbook.asks : state.orderbook.bids;
  const prelimWalk = walkOrderbookVwap(levels, state.equityUsd * 0.5, mid);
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

  const quoteAgeSec = state.quoteFetchedMs ? Math.max(0, Math.round((Date.now() - state.quoteFetchedMs) / 1000)) : 999;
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
  $("tk-base-qty").textContent = sizing.valid ? `${fmtQty(sizing.baseQty)} ${baseUnit}` : "--";
  $("tk-notional").textContent = sizing.valid ? `${fmtUsd(sizing.notionalUsd)} notional` : (sizing.reason || "Invalid");
  $("tk-stop").textContent = sizing.valid ? fmtPx(sizing.stopPrice) : "--";
  $("tk-target").textContent = sizing.valid ? `TP ${fmtPx(sizing.targetPrice)} (2R)` : "--";
  $("tk-leverage").textContent = sizing.valid ? `${sizing.leverage.toFixed(2)}×` : "--";
  $("tk-max-loss").textContent = sizing.valid ? `Max loss ${fmtUsd(sizing.maxLossUsd)}` : "--";
  $("tk-slippage").textContent = Number.isFinite(walk.slippageBps) ? `${walk.slippageBps.toFixed(1)} bps` : "No fill";

  const fundEl = $("tk-funding-cost");
  if (market.marketType === "spot") {
    fundEl.textContent = "Spot · 0 funding";
    fundEl.className = "size-cell-sub text-muted";
  } else {
    fundEl.textContent = `8h Fund ${fmtUsd(fundingCost.usd, true)}`;
    fundEl.className = `size-cell-sub num ${fundingCost.usd >= 0 ? "text-pos" : "text-neg"}`;
  }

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
      el("div", { class: `gate-item ${rowCls}`, title: chk.detail || chk.label }, [
        el("span", { class: "gate-left" }, [el("span", { class: `dot ${dotCls}` }), el("span", { text: chk.label })]),
        el("span", { class: "gate-val", text: chk.valueText })
      ])
    );
  });

  $("tk-rationale").textContent = rationale;
  const provRow = $("tk-provenance-chips");
  provRow.replaceChildren();
  [
    [`SoDEX /orderbook · ${quoteAgeSec}s`, "orderbook"],
    [`SoDEX /klines · ATR ${atrInfo.atrPct ? `${atrInfo.atrPct.toFixed(2)}%` : "est"}`, "klines"],
    [`SoSoValue /etfs · ${timeAgo(state.intel?.provenance?.etf?.fetchedAt)}`, "etf"],
    [`SoSoValue /macro · ${timeAgo(state.intel?.provenance?.macro?.fetchedAt)}`, "macro"]
  ].forEach(([txt, key]) => {
    provRow.appendChild(el("button", { class: "src-chip chip-btn", type: "button", "data-prov": key, text: txt }));
  });

  const confirmBtn = $("btn-confirm-ticket");
  if (gate.staleBlocked) {
    confirmBtn.disabled = false;
    confirmBtn.className = "btn btn-warn btn-lg";
    confirmBtn.textContent = `Refresh Stale Quote (${quoteAgeSec}s > 60s)`;
  } else if (!sizing.valid) {
    confirmBtn.className = "btn btn-primary btn-lg";
    confirmBtn.disabled = true;
    confirmBtn.textContent = sizing.reason || "Invalid Sizing";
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
  } else {
    stat.textContent = `SL ${fmtPx(sizing.stopPrice)} · TP ${fmtPx(sizing.targetPrice)}`;
    host.innerHTML = renderKlineStopChart({
      candles: state.klines?.candles || [],
      entryPrice: mid,
      stopPrice: sizing.stopPrice,
      targetPrice: sizing.targetPrice
    });
  }
}

/* ==================== JOURNALS & BRIEF ==================== */

function getEnrichedJournal() {
  const markMap = new Map(state.marketsScored.map((m) => [m.symbol, m.markPrice]));
  return state.journal.map((entry) => {
    const liveMark = markMap.get(entry.symbol) ?? entry.entryPrice;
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

function renderJournals() {
  const enriched = getEnrichedJournal();
  $("nav-journal-count").textContent = String(enriched.length);
  $("brief-ticket-count").textContent = String(enriched.length);
  $("full-journal-summary").textContent = `${enriched.length} Tickets`;

  const netPnl = enriched.reduce((sum, e) => sum + Number(e.livePnlUsd || 0), 0);
  const pnlBadge = $("desk-journal-pnl");
  pnlBadge.textContent = `Net ${fmtUsd(netPnl, true)}`;
  pnlBadge.className = `tag ${netPnl > 0 ? "tag-pos" : netPnl < 0 ? "tag-neg" : ""}`;

  const deskTbody = $("desk-journal-tbody");
  deskTbody.replaceChildren();
  if (!enriched.length) {
    deskTbody.appendChild(el("tr", {}, [
      el("td", { colspan: "6", class: "text-muted", text: "No paper tickets logged yet — confirm a sized ticket to track live P&L." })
    ]));
  } else {
    enriched.slice(0, 3).forEach((t) => {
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
  if (!enriched.length) {
    fullTbody.appendChild(el("tr", {}, [el("td", { colspan: "10", class: "text-muted", text: "No paper tickets logged yet." })]));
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

/* ==================== MODALS & ACTIONS ==================== */

function openConfirmModal() {
  if (!state.lastGate || !state.lastSizing) return;
  if (state.lastGate.staleBlocked) { selectMarket(state.selectedSymbol); return; }

  const market = state.marketsScored.find((m) => m.symbol === state.selectedSymbol);
  const body = $("modal-confirm-body");
  body.replaceChildren(
    el("div", { class: "kv-list" }, [
      el("div", { class: "kv-box" }, [el("span", { text: "Market & Side" }), el("strong", { text: `${market.symbol} · ${state.ticketSide.toUpperCase()}` })]),
      el("div", { class: "kv-box" }, [el("span", { text: "Size & Leverage" }), el("strong", { text: `${fmtUsd(state.lastSizing.notionalUsd)} (${state.lastSizing.leverage.toFixed(2)}×)` })]),
      el("div", { class: "kv-box" }, [el("span", { text: "Entry / Stop / Target" }), el("strong", { text: `${fmtPx(state.orderbook.midPrice)} / ${fmtPx(state.lastSizing.stopPrice)} / ${fmtPx(state.lastSizing.targetPrice)}` })]),
      el("div", { class: "kv-box" }, [el("span", { text: "Max Loss & Slippage" }), el("strong", { text: `${fmtUsd(state.lastSizing.maxLossUsd)} · ${state.lastWalk?.slippageBps?.toFixed(1) ?? "--"} bps` })])
    ]),
    el("div", { class: "settings-status", text: `Risk Gate: ${state.lastGate.summaryLabel}. No real mainnet funds or order signatures are transmitted.` })
  );

  const overrideWrap = $("confirm-override-wrap");
  const overrideInput = $("input-override-reason");
  overrideInput.value = "";
  const needsReason = state.lastGate.requiresOverride;
  overrideWrap.classList.toggle("hidden", !needsReason);
  $("btn-submit-ticket").disabled = needsReason;
  openModal("modal-confirm");
}

function submitConfirmedTicket() {
  const needsReason = state.lastGate?.requiresOverride;
  const reason = $("input-override-reason").value.trim();
  if (needsReason && reason.length < 6) return;

  const market = state.marketsScored.find((m) => m.symbol === state.selectedSymbol);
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
    info = { endpoint: state.orderbook?.endpoint, mode: "live", fetchedAt: state.orderbook?.fetchedAt, detail: `Block #${state.orderbook?.blockHeight ?? "--"}` };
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
  const h = state.health;
  $("settings-health-box").textContent = h
    ? `Proxy Health: ${h.ok ? "OK" : "Down"} · Server Mode: ${h.sosoMode} · Allowlisted Endpoints: ${h.allowlistCount ?? 8}`
    : "Proxy Health: Local static fallback";
  openModal("modal-settings");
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
    overallMode: state.intel?.overallMode || "snapshot"
  };
}

/* ==================== EVENT WIRING ==================== */

function bindEvents() {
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

  $("btn-network-toggle").addEventListener("click", () => {
    state.network = state.network === "mainnet" ? "testnet" : "mainnet";
    state.selectedSymbol = null;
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
    state.tradeableOnly = true;
    $("tradeable-switch").classList.add("on");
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

  $("btn-tradeable-only").addEventListener("click", () => {
    state.tradeableOnly = !state.tradeableOnly;
    $("tradeable-switch").classList.toggle("on", state.tradeableOnly);
    $("btn-tradeable-only").setAttribute("aria-pressed", String(state.tradeableOnly));
    renderScreener();
  });

  $("btn-show-all-markets").addEventListener("click", () => {
    state.tradeableOnly = false;
    state.searchQuery = "";
    $("screener-search").value = "";
    $("tradeable-switch").classList.remove("on");
    renderScreener();
  });

  $("screener-search").addEventListener("input", (e) => {
    state.searchQuery = e.target.value;
    renderScreener();
  });

  $("ssi-index-select").addEventListener("change", (e) => {
    state.selectedSsi = e.target.value;
    renderSsiHeatmapAndConstituents();
  });

  $("btn-side-long").addEventListener("click", () => { state.ticketSide = "long"; recomputeAndRenderTicket(); });
  $("btn-side-short").addEventListener("click", () => { state.ticketSide = "short"; recomputeAndRenderTicket(); });

  $("input-equity").addEventListener("input", (e) => {
    const v = Number(e.target.value);
    if (Number.isFinite(v) && v > 0) { state.equityUsd = v; recomputeAndRenderTicket(); }
  });
  $("input-risk-pct").addEventListener("input", (e) => {
    const v = Number(e.target.value);
    if (Number.isFinite(v) && v > 0) { state.riskPct = v; recomputeAndRenderTicket(); }
  });
  $("input-atr-mult").addEventListener("input", (e) => {
    const v = Number(e.target.value);
    if (Number.isFinite(v) && v > 0) { state.stopAtrMultiple = v; recomputeAndRenderTicket(); }
  });

  document.querySelectorAll("#ticket-chart-tabs .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#ticket-chart-tabs .seg-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.ticketChartMode = btn.dataset.chart;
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
    if (state.lastGate?.requiresOverride) {
      $("btn-submit-ticket").disabled = e.target.value.trim().length < 6;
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
  $("btn-journal-clear").addEventListener("click", () => {
    state.journal = clearJournal();
    renderJournals();
    renderBriefPreview();
  });

  $("btn-wallet-sample").addEventListener("click", () => {
    $("input-wallet-addr").value = SAMPLE_WALLET;
    handleWalletInspect();
  });
  $("btn-wallet-fetch").addEventListener("click", handleWalletInspect);
  $("btn-use-wallet-equity").addEventListener("click", () => {
    const eq = Math.max(100, Math.round(state.walletData?.totalUsdEst || 10000));
    state.equityUsd = eq;
    $("input-equity").value = String(eq);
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
    if (e.key === "Escape") closeAllModals();
  });

  setInterval(() => {
    if (state.orderbook && state.selectedSymbol && state.view === "desk") {
      recomputeAndRenderTicket();
    }
  }, 5000);
}

/* ==================== BOOT ==================== */
applyTheme(state.theme);
bindEvents();
loadAllData();
