/**
 * SoSoDesk — Standalone Printable Daily Client Brief (`brief-exporter.js`)
 *
 * Generates a self-contained A4 HTML deliverable with embedded inline CSS and
 * funding dispersion SVG so analysts can either Print-to-PDF in a new tab
 * (`openPrintableBrief`) or download a portable `.html` archive (`downloadBriefHtml`).
 *
 * Security invariant:
 * - Every dynamic value interpolated into the template MUST pass through `esc()`
 *   to prevent HTML/script injection inside the exported standalone document.
 */

import { renderFundingDispersionBars } from "./charts.js";

/** HTML-escapes dynamic strings before template interpolation. */
function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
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

export function buildDailyBriefHtml({ generatedAt, regime, intel, markets, tickets, network, overallMode, sodexMode }) {
  const dateUtc = (generatedAt || new Date().toISOString()).slice(0, 10);
  const topSetups = (markets || []).slice(0, 5);
  const fundingSvg = renderFundingDispersionBars(markets || []);
  const etf5d = intel?.etfBtcHistory?.flow5dUsd;
  const fomc = intel?.fomc;
  const nextEv = intel?.macroEvents?.nextHighImpactEvent;

  const setupRows = topSetups.map((m) => `
    <tr>
      <td><strong>${esc(m.symbol)}</strong> <span class="badge">${esc(m.marketType.toUpperCase())}</span></td>
      <td class="r"><strong>${esc(m.compositeScore)}</strong></td>
      <td class="r">${esc(fmtPx(m.markPrice))}</td>
      <td class="r ${m.changePct24h >= 0 ? "pos" : "neg"}">${m.changePct24h >= 0 ? "+" : ""}${m.changePct24h.toFixed(2)}%</td>
      <td class="r">${m.marketType === "perp" ? (Number.isFinite(m.fundingApr) ? `${m.fundingApr >= 0 ? "+" : ""}${m.fundingApr.toFixed(2)}%` : "n/a") : "—"}</td>
      <td class="r">${Number.isFinite(m.basisBps) ? `${m.basisBps.toFixed(1)} bps` : "—"}</td>
      <td class="r">${m.marketType === "perp" ? esc(fmtUsd(m.openInterestUsd)) : "Spot"}</td>
      <td class="c">${esc(m.depthTier)}</td>
    </tr>`).join("");

  const ticketRows = (tickets || []).length
    ? tickets.slice(0, 8).map((t) => {
        const pnl = t.status === "closed" ? t.realizedPnlUsd : t.livePnlUsd;
        const rMult = t.status === "closed" ? t.realizedR : t.liveR;
        return `
          <tr>
            <td><strong>${esc(t.symbol)}</strong> (${esc(t.status)})</td>
            <td class="${t.side === "long" ? "pos" : "neg"}">${esc(t.side.toUpperCase())}</td>
            <td class="r">${esc(fmtPx(t.entryPrice))}</td>
            <td class="r">${esc(fmtPx(t.stopPrice))} / ${esc(fmtPx(t.targetPrice))}</td>
            <td class="r">${esc(fmtUsd(t.notionalUsd))}</td>
            <td class="r ${pnl >= 0 ? "pos" : "neg"}">${esc(fmtUsd(pnl, true))} (${Number.isFinite(rMult) ? `${rMult >= 0 ? "+" : ""}${rMult.toFixed(2)}R` : "--"})</td>
            <td>${esc(t.gateSummary || "")}${t.overrideReason ? ` · Override: ${esc(t.overrideReason)}` : ""}</td>
          </tr>`;
      }).join("")
    : `<tr><td colspan="7" style="color:#64748B;">No paper tickets logged in this session.</td></tr>`;

  const provEntries = Object.entries(intel?.provenance || {}).map(([k, v]) => `
    <tr>
      <td><code>${esc(k)}</code></td>
      <td><code>${esc(v.endpoint || "--")}</code></td>
      <td>${esc(v.mode || overallMode || "snapshot")}</td>
      <td>${esc(v.fetchedAt || generatedAt)}</td>
    </tr>`).join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>SoSoDesk Daily Client Brief — ${esc(dateUtc)}</title>
<style>
  @page { size: A4; margin: 14mm; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: "Segoe UI", -apple-system, BlinkMacSystemFont, Arial, sans-serif; color: #0A0F1C; background: #F6F7F9; font-size: 12px; line-height: 1.45; }
  .sheet { max-width: 820px; margin: 18px auto; background: #FFFFFF; border: 1px solid #CBD5E1; border-radius: 10px; padding: 28px 32px; }
  .toolbar { max-width: 820px; margin: 14px auto 0; display: flex; justify-content: space-between; align-items: center; }
  .btn { padding: 7px 14px; border-radius: 6px; border: 1px solid #FF4F20; background: #FF4F20; color: #FFFFFF; font-weight: 600; font-size: 12px; cursor: pointer; }
  header { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #0A0F1C; padding-bottom: 12px; margin-bottom: 16px; }
  h1 { font-size: 20px; letter-spacing: -0.02em; }
  .meta { font-family: Consolas, monospace; font-size: 11px; color: #475569; text-align: right; }
  h2 { font-size: 13px; text-transform: uppercase; letter-spacing: 0.05em; color: #FF4F20; margin: 18px 0 8px; }
  .kpi-row { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; }
  .kpi { background: #F8FAFC; border: 1px solid #E2E8F0; border-radius: 8px; padding: 10px 12px; }
  .kpi span { display: block; font-size: 10px; color: #64748B; text-transform: uppercase; font-weight: 600; }
  .kpi strong { display: block; font-size: 16px; margin-top: 3px; }
  table { width: 100%; border-collapse: collapse; margin-top: 6px; }
  th, td { padding: 6px 7px; border-bottom: 1px solid #E2E8F0; text-align: left; font-variant-numeric: tabular-nums; }
  th { font-size: 10px; text-transform: uppercase; color: #64748B; }
  .r { text-align: right; }
  .c { text-align: center; }
  .pos { color: #059669; font-weight: 600; }
  .neg { color: #DC2626; font-weight: 600; }
  .badge { font-size: 9px; background: #F1F5F9; padding: 1px 4px; border-radius: 3px; color: #475569; }
  .chart-frame { border: 1px solid #E2E8F0; border-radius: 8px; padding: 10px 12px; background: #FFFFFF; }
  code { font-family: Consolas, monospace; font-size: 10.5px; background: #F1F5F9; padding: 1px 4px; border-radius: 3px; }
  footer { margin-top: 20px; padding-top: 10px; border-top: 1px solid #CBD5E1; font-size: 10.5px; color: #64748B; display: flex; justify-content: space-between; }
  @media print {
    body { background: #FFFFFF; }
    .toolbar { display: none; }
    .sheet { border: none; margin: 0; padding: 0; max-width: none; }
  }
</style>
</head>
<body>
  <div class="toolbar">
    <span style="font-weight:700;">SoSoDesk Client Deliverable Preview</span>
    <button class="btn" onclick="window.print()">Print / Save as PDF</button>
  </div>
  <article class="sheet">
    <header>
      <div>
        <h1>SoSoDesk Daily Client Brief</h1>
        <div style="color:#475569; margin-top:3px;">SoSoValue Macro/ETF Intelligence · SoDEX ${esc(network || "Mainnet")} Execution Costs</div>
      </div>
      <div class="meta">
        <div>Date: ${esc(dateUtc)} UTC</div>
        <div>Mode: SoDEX ${esc(sodexMode || "Live")} · SoSoValue ${esc(overallMode || "snapshot")}</div>
      </div>
    </header>

    <h2>1. Market Regime &amp; Macro Drivers</h2>
    <div class="kpi-row">
      <div class="kpi">
        <span>Regime Score</span>
        <strong>${esc(regime?.score ?? "--")} / 100 · ${esc(regime?.label || "--")}</strong>
      </div>
      <div class="kpi">
        <span>US BTC Spot ETF (5D)</span>
        <strong class="${etf5d >= 0 ? "pos" : "neg"}">${esc(fmtUsd(etf5d, true))}</strong>
      </div>
      <div class="kpi">
        <span>FOMC Next Path</span>
        <strong>${(() => { const p = Number.isFinite(fomc?.holdOddsPct) ? fomc.holdOddsPct : fomc?.likeliestOddsPct; return Number.isFinite(p) ? `${esc(p.toFixed(1))}% (${esc(fomc?.likeliestRange || "--")} bps)` : "--"; })()}</strong>
      </div>
      <div class="kpi">
        <span>48h Macro Event</span>
        <strong>${nextEv ? `${esc(nextEv.name)} (${Number.isFinite(nextEv.hoursAway) ? `${esc(nextEv.hoursAway.toFixed(1))}h` : "--"})` : "Clear"}</strong>
      </div>
    </div>

    <h2>2. Top 5 Ranked SoDEX Setups (Opportunity × Tradeability)</h2>
    <table>
      <thead>
        <tr><th>Market</th><th class="r">Score</th><th class="r">Mark</th><th class="r">24h</th><th class="r">Fund APR</th><th class="r">Basis</th><th class="r">OI</th><th class="c">Depth</th></tr>
      </thead>
      <tbody>${setupRows}</tbody>
    </table>

    <h2>3. Perp Funding APR Dispersion</h2>
    <div class="chart-frame">${fundingSvg}</div>

    <h2>4. Paper Journal &amp; Risk-Gate Audit Trail</h2>
    <table>
      <thead>
        <tr><th>Ticket</th><th>Side</th><th class="r">Entry</th><th class="r">SL / TP</th><th class="r">Notional</th><th class="r">P&amp;L (R)</th><th>Audit</th></tr>
      </thead>
      <tbody>${ticketRows}</tbody>
    </table>

    <h2>5. Data Provenance</h2>
    <table>
      <thead><tr><th>Domain</th><th>Endpoint</th><th>Mode</th><th>Fetched (UTC)</th></tr></thead>
      <tbody>${provEntries}</tbody>
    </table>

    <footer>
      <span>Decision support only, not financial advice. Zero mainnet orders executed.</span>
      <span>Generated by SoSoDesk</span>
    </footer>
  </article>
</body>
</html>`;
}

export function openPrintableBrief(payload) {
  const html = buildDailyBriefHtml(payload);
  const win = window.open("", "_blank");
  if (!win) {
    downloadBriefHtml(payload);
    return;
  }
  win.document.open();
  win.document.write(html);
  win.document.close();
}

export function downloadBriefHtml(payload) {
  const html = buildDailyBriefHtml(payload);
  const dateUtc = (payload.generatedAt || new Date().toISOString()).slice(0, 10);
  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `SoSoDesk-Daily-Brief-${dateUtc}.html`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
