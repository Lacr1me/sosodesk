/**
 * SoSoDesk — SoSoValue Native Terminal SVG Charts (Theme-Aware Dark & Light)
 * Uses CSS custom properties for grid/ink so Dark/Light switching is instantaneous!
 * Every color carries a hex fallback so the same SVG renders inside the standalone brief.
 * Ticket micro-pane charts (depth / kline) render at 520x264 with width/height 100% and
 * preserveAspectRatio "meet", matching the live pane aspect ratio across desktop & zoom scales.
 */

const C = {
  pos: "var(--chart-pos, #089554)",
  neg: "var(--chart-neg, #da2e21)",
  line: "var(--chart-line, #ff4f20)",
  warn: "var(--warn, #d97706)",
  grid: "var(--chart-grid, #f0f0f0)",
  zero: "var(--chart-zero, #d4d4d4)",
  axis: "var(--chart-axis, #737373)",
  ink: "var(--ink-primary, #0a0a0a)",
  inkSub: "var(--ink-secondary, #525252)",
  surface: "var(--bg-surface, #ffffff)"
};
const FONT_MONO = "'IBM Plex Mono', 'Cascadia Mono', Consolas, monospace";
const FONT_SANS = "Lato, 'IBM Plex Sans', 'Segoe UI', sans-serif";
const FONT_DISPLAY = "'Space Grotesk', Lato, 'Segoe UI', sans-serif";

const PANE_W = 520;
const PANE_H = 264;

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtUsdCompact(v) {
  if (!Number.isFinite(v)) return "--";
  const sign = v < 0 ? "-" : v > 0 ? "+" : "";
  const abs = Math.abs(v);
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(1)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(abs >= 1e7 ? 0 : 1)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(0)}K`;
  return `${sign}$${abs.toFixed(0)}`;
}

const fmtUsdAbs = (v) => fmtUsdCompact(Math.abs(v)).replace("+", "");

function fmtPx(v) {
  if (!Number.isFinite(v)) return "--";
  if (v >= 1000) return `$${v.toLocaleString("en-US", { maximumFractionDigits: 1 })}`;
  if (v >= 10) return `$${v.toFixed(2)}`;
  if (v >= 1) return `$${v.toFixed(3)}`;
  return `$${v.toFixed(4)}`;
}

const f1 = (n) => n.toFixed(1);
const clamp01 = (n) => Math.max(0, Math.min(1, n));

function monoText(x, y, content, { anchor = "start", size = 10, color = C.axis, weight = 500 } = {}) {
  return `<text class="ax-mono" x="${f1(x)}" y="${f1(y)}" text-anchor="${anchor}" font-size="${size}" font-weight="${weight}" font-family="${FONT_MONO}" style="fill:${color}">${esc(content)}</text>`;
}

function paneSvgOpen(label) {
  return `<svg width="100%" height="100%" viewBox="0 0 ${PANE_W} ${PANE_H}" preserveAspectRatio="xMidYMid meet" style="display:block;" role="img" aria-label="${esc(label)}">`;
}

/** Catmull-Rom spline -> cubic Bezier path, clamped so the curve never overshoots the plot box. */
function smoothPath(pts, yMin, yMax) {
  if (pts.length < 2) return "";
  const clampY = (y) => Math.max(yMin, Math.min(yMax, y));
  let d = `M ${f1(pts[0][0])},${f1(pts[0][1])}`;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const p0 = pts[i - 1] || pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] || p2;
    const c1x = p1[0] + (p2[0] - p0[0]) / 6;
    const c1y = clampY(p1[1] + (p2[1] - p0[1]) / 6);
    const c2x = p2[0] - (p3[0] - p1[0]) / 6;
    const c2y = clampY(p2[1] - (p3[1] - p1[1]) / 6);
    d += ` C ${f1(c1x)},${f1(c1y)} ${f1(c2x)},${f1(c2y)} ${f1(p2[0])},${f1(p2[1])}`;
  }
  return d;
}

/** Push label y-positions apart so no two labels overlap, staying inside [lo, hi]. */
function declutter(items, gap, lo, hi) {
  const sorted = [...items].sort((a, b) => a.y - b.y);
  for (let i = 0; i < sorted.length; i += 1) {
    sorted[i].y = Math.max(lo, sorted[i].y);
    if (i > 0 && sorted[i].y - sorted[i - 1].y < gap) sorted[i].y = sorted[i - 1].y + gap;
  }
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    if (sorted[i].y > hi) sorted[i].y = hi;
    if (i < sorted.length - 1 && sorted[i + 1].y - sorted[i].y < gap) sorted[i].y = sorted[i + 1].y - gap;
  }
  return sorted;
}

/**
 * 1. Compact Semi-Circular Market Regime Gauge (fits inside SoSoValue KPI strip)
 */
export function renderRegimeGauge(score, label) {
  const s = Number.isFinite(score) ? Math.max(0, Math.min(100, Math.round(score))) : 50;
  const cx = 53;
  const cy = 50;
  const r = 40;
  const rad = Math.PI * (1 - s / 100);
  const ex = cx + r * Math.cos(rad);
  const ey = cy - r * Math.sin(rad);
  const strokeColor = s >= 65 ? C.pos : s >= 50 ? C.line : s >= 35 ? C.warn : C.neg;
  const arcPath = s <= 0
    ? ""
    : `<path d="M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${f1(ex)} ${f1(ey)}" fill="none" stroke-width="7" stroke-linecap="round" style="stroke:${strokeColor}"/>`;

  return `
    <svg width="106" height="60" viewBox="0 0 106 60" preserveAspectRatio="xMidYMid meet" style="display:block; width:100%; height:auto;" role="img" aria-label="Market Regime Score ${s} out of 100 ${esc(label || "")}">
      <path d="M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}" fill="none" stroke-width="7" stroke-linecap="round" style="stroke:var(--chart-track, #e5e5e5)"/>
      ${arcPath}
      <circle cx="${f1(ex)}" cy="${f1(ey)}" r="4" stroke-width="2" style="fill:${C.ink}; stroke:${C.surface}"/>
      <text x="${cx}" y="45" text-anchor="middle" font-size="19" font-weight="700" letter-spacing="-0.02em" font-family="${FONT_DISPLAY}" style="fill:${C.ink}">${s}</text>
      ${monoText(13, 59, "0", { anchor: "middle", size: 8.5 })}
      ${monoText(93, 59, "100", { anchor: "middle", size: 8.5 })}
    </svg>`;
}

/**
 * 2. US Spot ETF Daily Flows vs BTC Mark — SoSoValue Distribution Histogram Style
 * Green inflow / red outflow bars on a true-proportion zero axis, smoothed #FF4F20 BTC curve.
 */
export function renderEtfBtcDualChart(etfSeries, btcSeries) {
  const rows = Array.isArray(etfSeries) ? etfSeries.slice(-14) : [];
  if (!rows.length) {
    return `<div class="empty-inline">No ETF flow history available.</div>`;
  }

  const W = 680;
  const H = 172;
  const left = 54;
  const right = 612;
  const top = 12;
  const bottom = 140;
  const plotW = right - left;
  const plotH = bottom - top;

  const flows = rows.map((r) => Number(r.netInflowUsd ?? r.total_net_inflow ?? 0) || 0);
  const posMax = Math.max(0, ...flows);
  const negMax = Math.max(0, ...flows.map((f) => -f));
  const span = Math.max(50e6, posMax + negMax);
  const posR = Math.max(posMax, span * 0.18) * 1.12;
  const negR = Math.max(negMax, span * 0.18) * 1.12;
  const scale = plotH / (posR + negR);
  const zeroY = top + posR * scale;

  let prices = Array.isArray(btcSeries) && btcSeries.length >= 2
    ? btcSeries.slice(-rows.length).map((p) => Number(p))
    : [];
  if (prices.length !== rows.length) {
    const anchor = prices.length ? prices[prices.length - 1] : 60000;
    prices = rows.map((_, i) => {
      const cumShift = flows.slice(i).reduce((a, b) => a + b, 0) / 1.8e9;
      return Math.max(1, anchor * (1 - cumShift * 0.08));
    });
    prices[prices.length - 1] = anchor;
  }
  const minPx = Math.min(...prices) * 0.992;
  const maxPx = Math.max(...prices) * 1.008;
  const pxSpan = Math.max(1, maxPx - minPx);

  const step = plotW / rows.length;
  const barW = Math.max(8, Math.min(24, step * 0.58));

  const bars = rows.map((r, i) => {
    const f = flows[i];
    const x = left + i * step + (step - barW) / 2;
    const h = Math.max(1.5, Math.abs(f) * scale);
    const y = f >= 0 ? zeroY - h : zeroY;
    const color = f >= 0 ? C.pos : C.neg;
    return `<rect class="etf-bar" x="${f1(x)}" y="${f1(y)}" width="${f1(barW)}" height="${f1(h)}" rx="1.5" style="fill:${color}"><title>${esc(r.date)}: ${fmtUsdCompact(f)}</title></rect>`;
  }).join("");

  const lineTop = top + 6;
  const lineBottom = bottom - 6;
  const pts = prices.map((p, i) => [
    left + i * step + step / 2,
    lineBottom - ((p - minPx) / pxSpan) * (lineBottom - lineTop)
  ]);
  const curve = smoothPath(pts, top, bottom);
  const lastPt = pts[pts.length - 1];
  const lastPx = prices[prices.length - 1];

  const gridYs = [top, (top + zeroY) / 2, (zeroY + bottom) / 2, bottom];
  const grid = gridYs.map((y) => `<line x1="${left}" y1="${f1(y)}" x2="${right}" y2="${f1(y)}" stroke-width="1" stroke-dasharray="2 3" style="stroke:${C.grid}"/>`).join("");

  const leftAxis = [
    monoText(left - 8, top + 3.5, fmtUsdCompact(posR), { anchor: "end" }),
    monoText(left - 8, zeroY + 3.5, "0", { anchor: "end", color: C.inkSub, weight: 600 }),
    monoText(left - 8, bottom + 3.5, fmtUsdCompact(-negR), { anchor: "end" })
  ].join("");

  const pillW = 62;
  const pillH = 16;
  const pillY = Math.max(top - 4, Math.min(bottom - pillH + 4, lastPt[1] - pillH / 2));
  const pillMid = pillY + pillH / 2;
  const rightAxis = [
    { y: top + 3.5, v: maxPx },
    { y: (top + bottom) / 2 + 3.5, v: (maxPx + minPx) / 2 },
    { y: bottom + 3.5, v: minPx }
  ]
    .filter((l) => Math.abs(l.y - 3.5 - pillMid) > 13)
    .map((l) => monoText(right + 6, l.y, fmtPx(l.v), { size: 9.5, color: C.line }))
    .join("");

  const labelIdxs = Array.from(new Set([0, Math.floor((rows.length - 1) / 3), Math.floor(((rows.length - 1) * 2) / 3), rows.length - 1]));
  const xLabels = labelIdxs.map((idx) => {
    const x = left + idx * step + step / 2;
    const raw = String(rows[idx].date || "");
    const shortDate = raw.length >= 10 ? raw.slice(5, 10) : raw;
    const isLast = idx === rows.length - 1;
    const anchor = idx === 0 && rows.length > 1 ? "start" : isLast && rows.length > 1 ? "end" : "middle";
    const ax = anchor === "start" ? x - barW / 2 : anchor === "end" ? x + barW / 2 : x;
    return monoText(ax, 161, shortDate, { anchor, color: isLast ? C.ink : C.axis, weight: isLast ? 600 : 400 });
  }).join("");

  return `
    <svg width="100%" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" style="display:block; height:auto;" role="img" aria-label="US Spot ETF daily flows versus BTC price">
      <defs>
        <filter id="sdLineGlow" filterUnits="userSpaceOnUse" x="0" y="0" width="${W}" height="${H}">
          <feGaussianBlur stdDeviation="2.4"/>
        </filter>
      </defs>
      ${grid}
      ${leftAxis}
      ${bars}
      <line x1="${left}" y1="${f1(zeroY)}" x2="${right}" y2="${f1(zeroY)}" stroke-width="1" style="stroke:${C.zero}"/>
      <path d="${curve}" fill="none" stroke-width="4" stroke-linecap="round" opacity="0.32" filter="url(#sdLineGlow)" style="stroke:${C.line}"/>
      <path d="${curve}" fill="none" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" style="stroke:${C.line}"/>
      <line x1="${f1(lastPt[0])}" y1="${f1(lastPt[1])}" x2="${right + 4}" y2="${f1(pillMid)}" stroke-width="1" stroke-dasharray="2 2" style="stroke:${C.line}"/>
      <circle cx="${f1(lastPt[0])}" cy="${f1(lastPt[1])}" r="7" opacity="0.2" style="fill:${C.line}"/>
      <circle cx="${f1(lastPt[0])}" cy="${f1(lastPt[1])}" r="3.6" stroke-width="1.8" style="fill:${C.line}; stroke:${C.surface}"/>
      ${rightAxis}
      <rect x="${right + 4}" y="${f1(pillY)}" width="${pillW}" height="${pillH}" rx="3" style="fill:${C.line}"/>
      ${monoText(right + 4 + pillW / 2, pillMid + 3.4, fmtPx(lastPx), { anchor: "middle", size: 9.5, color: "#ffffff", weight: 600 })}
      ${xLabels}
    </svg>`;
}

/**
 * 3. L2 Orderbook Cumulative Depth — bid/ask stepped areas, spread band, cumulative
 * notional gridlines, side totals, and the SoSoValue orange VWAP fill marker.
 * Sized for the fixed-height live micro pane (re-rendered on every 500ms l2Book frame).
 */
export function renderOrderbookDepthChart({ bids = [], asks = [], midPrice = 0, notionalUsd = 0, side = "short", vwap = null }) {
  const normSide = (levels, desc) => (Array.isArray(levels) ? levels : [])
    .map((l) => [Number(l[0]), Number(l[1])])
    .filter(([p, q]) => Number.isFinite(p) && Number.isFinite(q) && p > 0 && q > 0)
    .sort((a, b) => desc ? b[0] - a[0] : a[0] - b[0])
    .slice(0, 20);

  const b = normSide(bids, true);
  const a = normSide(asks, false);
  if (!b.length && !a.length) {
    return `<div class="empty-inline">Orderbook unavailable for this market.</div>`;
  }

  const bestBid = b[0]?.[0] ?? null;
  const bestAsk = a[0]?.[0] ?? null;
  const mid = Number.isFinite(midPrice) && midPrice > 0
    ? midPrice
    : ((bestBid ?? bestAsk) + (bestAsk ?? bestBid)) / 2;
  const spreadBps = bestBid !== null && bestAsk !== null && mid > 0 ? ((bestAsk - bestBid) / mid) * 10000 : null;

  let cumB = 0;
  const bidPts = b.map(([p, q]) => { cumB += p * q; return { p, cum: cumB }; });
  let cumA = 0;
  const askPts = a.map(([p, q]) => { cumA += p * q; return { p, cum: cumA }; });

  const minP = bidPts.length ? bidPts[bidPts.length - 1].p : mid * 0.995;
  const maxP = askPts.length ? askPts[askPts.length - 1].p : mid * 1.005;
  const halfSpan = Math.max(mid * 0.0005, Math.max(mid - minP, maxP - mid));
  const loP = mid - halfSpan;
  const hiP = mid + halfSpan;
  const maxCum = Math.max(100, cumB, cumA) * 1.16;

  const W = PANE_W;
  const left = 10;
  const right = W - 10;
  const top = 30;
  const base = 228;
  const plotH = base - top;
  const xOf = (p) => left + clamp01((p - loP) / (hiP - loP)) * (right - left);
  const yOf = (c) => base - (Math.min(c, maxCum) / maxCum) * plotH;
  const join = (coords) => coords.map(([x, y]) => `${f1(x)},${f1(y)}`).join(" ");

  let bidPoly = "";
  let bidArea = "";
  if (bidPts.length) {
    const rev = [...bidPts].reverse();
    const coords = [];
    rev.forEach((pt, idx) => {
      const x = xOf(pt.p);
      const y = yOf(pt.cum);
      if (idx === 0) coords.push([left, y]);
      coords.push([x, y]);
      if (idx < rev.length - 1) coords.push([x, yOf(rev[idx + 1].cum)]);
    });
    const lastX = xOf(bidPts[0].p);
    coords.push([lastX, base]);
    bidPoly = join(coords);
    bidArea = `M ${left},${base} L ${coords.map(([x, y]) => `${f1(x)},${f1(y)}`).join(" L ")} L ${f1(lastX)},${base} Z`;
  }

  let askPoly = "";
  let askArea = "";
  if (askPts.length) {
    const coords = [];
    const firstX = xOf(askPts[0].p);
    coords.push([firstX, base]);
    askPts.forEach((pt, idx) => {
      const x = xOf(pt.p);
      const y = yOf(pt.cum);
      coords.push([x, y]);
      if (idx < askPts.length - 1) coords.push([xOf(askPts[idx + 1].p), y]);
    });
    coords.push([right, yOf(askPts[askPts.length - 1].cum)]);
    askPoly = join(coords);
    askArea = `M ${f1(firstX)},${base} L ${coords.map(([x, y]) => `${f1(x)},${f1(y)}`).join(" L ")} L ${right},${base} Z`;
  }

  const gridSvg = [1 / 3, 2 / 3, 1].map((frac) => {
    const y = base - frac * plotH;
    const labelY = frac === 1 ? y + 11 : y - 4;
    return `<line x1="${left}" y1="${f1(y)}" x2="${right}" y2="${f1(y)}" stroke-width="1" stroke-dasharray="2 3" style="stroke:${C.grid}"/>`
      + monoText(right - 2, labelY, fmtUsdAbs(maxCum * frac), { anchor: "end", size: 9, color: C.axis, weight: 400 });
  }).join("");

  const spreadBand = bestBid !== null && bestAsk !== null && bestAsk > bestBid
    ? `<rect x="${f1(xOf(bestBid))}" y="${top}" width="${f1(Math.max(1, xOf(bestAsk) - xOf(bestBid)))}" height="${plotH}" opacity="0.10" style="fill:${C.axis}"/>`
    : "";

  const fillP = Number.isFinite(vwap) && vwap > 0 ? vwap : mid;
  const fillX = xOf(fillP);
  const tagText = notionalUsd > 0 ? `${fmtUsdAbs(notionalUsd)} Fill` : "Fill";
  const boxW = Math.max(54, tagText.length * 6.1 + 14);
  const boxX = side === "short" ? Math.max(left + 2, fillX - boxW - 6) : Math.min(right - boxW - 2, fillX + 6);
  const boxY = top + 4;

  return `
    ${paneSvgOpen("L2 order book cumulative depth chart")}
      <defs>
        <linearGradient id="sdBidFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" style="stop-color:${C.pos}; stop-opacity:0.32"/>
          <stop offset="100%" style="stop-color:${C.pos}; stop-opacity:0.03"/>
        </linearGradient>
        <linearGradient id="sdAskFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" style="stop-color:${C.neg}; stop-opacity:0.30"/>
          <stop offset="100%" style="stop-color:${C.neg}; stop-opacity:0.03"/>
        </linearGradient>
      </defs>
      ${monoText(left, 15, `Bids ${fmtUsdAbs(cumB)}`, { color: C.pos, weight: 600 })}
      ${spreadBps !== null ? monoText(W / 2, 15, `Spread ${spreadBps.toFixed(1)} bps`, { anchor: "middle", color: C.inkSub }) : ""}
      ${monoText(right, 15, `Asks ${fmtUsdAbs(cumA)}`, { anchor: "end", color: C.neg, weight: 600 })}
      ${gridSvg}
      ${spreadBand}
      <line x1="0" y1="${base}" x2="${W}" y2="${base}" stroke-width="1" style="stroke:var(--border, #e5e5e5)"/>
      <line x1="${f1(xOf(mid))}" y1="${top}" x2="${f1(xOf(mid))}" y2="${base}" stroke-width="1" stroke-dasharray="3 3" style="stroke:${C.zero}"/>
      ${bidArea ? `<path d="${bidArea}" style="fill:url(#sdBidFill)"/><polyline fill="none" stroke-width="1.6" stroke-linejoin="round" points="${bidPoly}" style="stroke:${C.pos}"/>` : ""}
      ${askArea ? `<path d="${askArea}" style="fill:url(#sdAskFill)"/><polyline fill="none" stroke-width="1.6" stroke-linejoin="round" points="${askPoly}" style="stroke:${C.neg}"/>` : ""}
      <line x1="${f1(fillX)}" y1="${top}" x2="${f1(fillX)}" y2="${base}" stroke-width="1.6" style="stroke:${C.line}"/>
      <circle cx="${f1(fillX)}" cy="${base}" r="3" style="fill:${C.line}"/>
      <rect x="${f1(boxX)}" y="${boxY}" width="${f1(boxW)}" height="17" rx="3" style="fill:${C.line}"/>
      ${monoText(boxX + boxW / 2, boxY + 12, tagText, { anchor: "middle", color: "#ffffff", weight: 600 })}
      ${monoText(left + 2, 248, fmtPx(loP))}
      ${monoText(W / 2, 248, `Mid ${fmtPx(mid)}`, { anchor: "middle", color: C.ink, weight: 600 })}
      ${monoText(right - 2, 248, fmtPx(hiP), { anchor: "end" })}
    </svg>`;
}

/**
 * 4. 48h Price Area Chart with Stop, Target & Entry levels, high/low readout and time ticks.
 */
export function renderKlineStopChart({ candles = [], entryPrice, stopPrice, targetPrice }) {
  const sorted = [...candles]
    .map((c) => ({ t: Number(c.t), c: Number(c.c) }))
    .filter((c) => Number.isFinite(c.c) && c.c > 0)
    .sort((a, b) => a.t - b.t);
  if (sorted.length < 2) {
    return `<div class="empty-inline">Insufficient kline history for price chart.</div>`;
  }

  const closes = sorted.map((x) => x.c);
  const hiClose = Math.max(...closes);
  const loClose = Math.min(...closes);
  const firstClose = closes[0];
  const lastClose = closes[closes.length - 1];
  const chgPct = firstClose > 0 ? ((lastClose - firstClose) / firstClose) * 100 : 0;

  const allVals = closes.concat([entryPrice, stopPrice, targetPrice].filter(Number.isFinite));
  const minV = Math.min(...allVals) * 0.996;
  const maxV = Math.max(...allVals) * 1.004;
  const span = Math.max(1e-9, maxV - minV);

  const W = PANE_W;
  const left = 10;
  const right = 426;
  const top = 28;
  const bottom = 228;
  const plotH = bottom - top;
  const yOf = (v) => bottom - ((v - minV) / span) * plotH;
  const xStep = (right - left) / (sorted.length - 1);

  const pts = sorted.map((pt, i) => [left + i * xStep, yOf(pt.c)]);
  const ptStr = pts.map(([x, y]) => `${f1(x)},${f1(y)}`);
  const area = `M ${left},${bottom} L ${ptStr.join(" L ")} L ${right},${bottom} Z`;
  const lastPt = pts[pts.length - 1];

  const levels = [
    { val: stopPrice, color: C.neg, label: "SL", dash: "3 3" },
    { val: targetPrice, color: C.pos, label: "TP", dash: "3 3" },
    { val: entryPrice, color: C.axis, label: "EN", dash: "1 3" }
  ].filter((l) => Number.isFinite(l.val));
  const placed = declutter(levels.map((l) => ({ ...l, y: yOf(l.val) + 3.5 })), 15, top + 4, bottom + 3);

  const levelSvg = levels.map((l) => {
    const y = yOf(l.val);
    return `<line x1="${left}" y1="${f1(y)}" x2="${right}" y2="${f1(y)}" stroke-width="1.1" stroke-dasharray="${l.dash}" style="stroke:${l.color}"/>`;
  }).join("") + placed.map((l) => monoText(right + 6, l.y, `${l.label} ${fmtPx(l.val)}`, { color: l.color, weight: 600 })).join("");

  const gridSvg = [top, (top + bottom) / 2].map((y) => `<line x1="${left}" y1="${f1(y)}" x2="${right}" y2="${f1(y)}" stroke-width="1" stroke-dasharray="2 3" style="stroke:${C.grid}"/>`).join("");
  const n = sorted.length;
  const midX = left + Math.floor((n - 1) / 2) * xStep;

  return `
    ${paneSvgOpen("48h price history with stop, target and entry levels")}
      <defs>
        <linearGradient id="sdKlineArea" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" style="stop-color:${C.line}; stop-opacity:0.22"/>
          <stop offset="100%" style="stop-color:${C.line}; stop-opacity:0.01"/>
        </linearGradient>
      </defs>
      ${monoText(left, 15, `H ${fmtPx(hiClose)}   L ${fmtPx(loClose)}`, { color: C.inkSub })}
      ${monoText(right, 15, `${chgPct >= 0 ? "+" : ""}${chgPct.toFixed(2)}% ${n}h`, { anchor: "end", color: chgPct >= 0 ? C.pos : C.neg, weight: 600 })}
      ${gridSvg}
      <line x1="${left}" y1="${bottom}" x2="${right}" y2="${bottom}" stroke-width="1" style="stroke:var(--border, #e5e5e5)"/>
      <path d="${area}" style="fill:url(#sdKlineArea)"/>
      <polyline fill="none" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" points="${ptStr.join(" ")}" style="stroke:${C.line}"/>
      ${levelSvg}
      <circle cx="${f1(lastPt[0])}" cy="${f1(lastPt[1])}" r="7" opacity="0.18" style="fill:${C.line}"/>
      <circle cx="${f1(lastPt[0])}" cy="${f1(lastPt[1])}" r="3.4" stroke-width="1.6" style="fill:${C.line}; stroke:${C.surface}"/>
      ${monoText(left, 248, `-${n}h`)}
      ${n >= 6 ? monoText(midX, 248, `-${n - Math.floor((n - 1) / 2) - 1}h`, { anchor: "middle" }) : ""}
      ${monoText(right, 248, `Now ${fmtPx(lastClose)}`, { anchor: "end", color: C.ink, weight: 600 })}
    </svg>`;
}

/**
 * 5. Funding APR Dispersion Horizontal Bars
 */
export function renderFundingDispersionBars(markets = []) {
  const perps = markets
    .filter((m) => m.marketType === "perp" && Number.isFinite(m.fundingApr))
    .sort((a, b) => b.fundingApr - a.fundingApr);
  if (!perps.length) {
    return `<div class="empty-inline">No funding dispersion data available.</div>`;
  }
  const sample = perps.length <= 8 ? perps : [...perps.slice(0, 4), ...perps.slice(-4)];
  const maxAbs = Math.max(15, ...sample.map((m) => Math.abs(m.fundingApr)));

  const W = 460;
  const rowH = 24;
  const H = sample.length * rowH + 14;
  const midX = 250;
  const maxBar = 140;

  const rowsSvg = sample.map((m, i) => {
    const y = 8 + i * rowH;
    const len = Math.max(3, (Math.abs(m.fundingApr) / maxAbs) * maxBar);
    const isPos = m.fundingApr >= 0;
    const bx = isPos ? midX : midX - len;
    const fill = isPos ? C.line : C.pos;
    const pctStr = `${isPos ? "+" : ""}${m.fundingApr.toFixed(1)}%`;
    return `
      <line x1="4" y1="${y + rowH - 2}" x2="${W - 4}" y2="${y + rowH - 2}" stroke-width="1" style="stroke:var(--border-subtle, #f5f5f5)"/>
      <text x="4" y="${y + 13}" font-size="11" font-weight="700" font-family="${FONT_SANS}" style="fill:${C.ink}">${esc(m.symbol)}</text>
      <rect x="${f1(bx)}" y="${y + 4}" width="${f1(len)}" height="11" rx="2" style="fill:${fill}"/>
      ${monoText(W - 4, y + 13, pctStr, { anchor: "end", size: 10.5, color: fill, weight: 600 })}`;
  }).join("");

  return `
    <svg width="100%" viewBox="0 0 ${W} ${H}" style="display:block; height:auto;" role="img" aria-label="Funding APR dispersion chart">
      <line x1="${midX}" y1="4" x2="${midX}" y2="${H - 4}" stroke-width="1" stroke-dasharray="3 3" style="stroke:${C.zero}"/>
      ${rowsSvg}
    </svg>`;
}
