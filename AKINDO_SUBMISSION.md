# AKINDO Wave 3 Submission Pack — SoSoDesk

Target Wave: **Build Your One-Person On-Chain Finance Business with SoSoValue — Wave 3**
URL: https://app.akindo.io/wave-hacks/JBEQXgN4Zi2jA3wA
Deadline: `2026-11-27 15:00 UTC` (`2026-11-27 23:00 CST`) — target submit by `18:00 CST`.

---

## 1. Project Name
`SoSoDesk`

## 2. Tagline (One-Liner)
`Your one-person crypto desk: SoSoValue tells you what's happening, SoDEX tells you what it costs to act, and SoSoDesk produces a risk-sized, gate-checked trade ticket and a client-ready daily brief.`

## 3. Project Overview (Copy-Paste to AKINDO)

SoSoDesk is a zero-dependency web workspace designed for independent crypto researchers, solo desk operators, and newsletter publishers running a one-person on-chain finance business.

### Problem
Macro/ETF/index intelligence lives in research dashboards while real execution costs — L2 orderbook depth, VWAP slippage, funding carry, and mark/index basis — live in exchange books. Turning daily market intelligence into disciplined, risk-sized trade tickets and a publishable client deliverable typically takes hours of manual spreadsheets.

### Solution & Workflow
1. **Market Regime & Macro Intelligence (SoSoValue OpenAPI v1):** Aggregates US BTC Spot ETF 5-day flows (`/etfs/summary-history`), FOMC target-rate probabilities (`/macro/fomc-probabilities`), 48h high-impact macro event windows (`/macro/events`), SoSoValue SSI index breadth & `ssimag7` constituents (`/indices`, `/market-snapshot`, `/constituents`), and curated catalysts (`/news/pick`, `/news/hot`) into a transparent 0–100 Regime score and dual-axis ETF-vs-BTC chart.
2. **146-Market Opportunity × Tradeability Screener (SoDEX REST v1):** Streams live SoDEX Mainnet (`100` perps + `46` spot CLOB markets) and Testnet directly from the browser (`CORS: *`), computing Mark/Index basis (bps), annualized funding APR, open interest, and liquidity depth tiers. Treats *"No Tradeable Setup Today"* as a deliberate outcome with the 3 closest misses.
3. **ATR(14) Risk-Sized Ticket Builder & Real L2 Walk:** Computes `ATR(14)` from live 1h SoDEX klines, auto-sizes notional and base quantity from user equity & risk %, walks live L2 bids/asks to measure exact VWAP slippage and depth multiple, and computes 8h funding carry.
4. **8-Check Risk Gate & Human-in-the-Loop Audit Trail:** Enforces Depth, Slippage, Funding Crowding, Basis Deviation, 48h Event Window, Regime Alignment, Leverage/Max-Loss Caps, and a 60s Quote Freshness hard block. Any warning/failure requires an explicit written override reason logged to the Paper Journal.
5. **Live Re-Priced Paper Journal & Client Daily Brief Deliverable:** Open paper tickets mark-to-market live against SoDEX tickers; one click exports an A4 print/PDF-ready **Daily Client Brief** with endpoint-level data provenance.
6. **Read-Only Wallet Inspector:** Queries unsigned SoDEX EVM & Perps balances for any EVM address to sync account equity without custody or signing risk.

### Security & Quota Architecture
- SoSoValue `x-soso-api-key` stays strictly server-side behind a Cloudflare Pages Function (`/api/soso/[[path]]`) with an 8-endpoint GET allowlist, tiered cache TTLs (`120s`–`1800s`), optional KV last-good caching, and snapshot fallback.
- Zero paid LLMs, zero mainnet order signing, zero user funds held.

## 4. Wave 3 Progress Update (Changelog Summary)
- Shipped full P0 + P1 production web application (`public/`), Cloudflare Pages Function proxy (`functions/api/soso/[[path]].js`, `/api/health`), pure deterministic analytics core (`public/js/analytics-core.js`), and zero-dependency `node:test` verification suite (`tests/`).
- Integrated live SoSoValue OpenAPI v1 (8 endpoints via tiered-cache proxy + BYOK relay) and live SoDEX REST v1 (Mainnet & Testnet tickers, mark prices, L2 orderbooks, 1h klines, unsigned wallet balances).
- Added 8-Check Risk Gate with 60s stale-quote hard block, audited override logging, live mark-to-market Paper Journal, and 1-click A4 Client Daily Brief HTML/PDF exporter.

## 5. 90-Second Demo Walkthrough Script
1. `0:00–0:15` — Open live SoSoDesk URL: point out `SoDEX Live · SoSoValue Live` provenance pill, Market Regime Gauge, 2×2 Macro/ETF drivers, and ETF-vs-BTC dual SVG chart.
2. `0:15–0:30` — Scroll to 146-Market SoDEX Screener: show live Mark, Funding APR, Basis, OI, Depth pills, `MAG7.ssi` constituents, and linked `/news/pick` catalysts; click top-ranked setup.
3. `0:30–0:55` — Walk Ticket Builder: click `Demo $10K · 1% Risk`, show ATR(14) stop/size/leverage, live L2 Orderbook Depth SVG with VWAP fill marker, toggle `48h Price & Stop`, and inspect all 8 Risk Gate traffic lights + clickable provenance chips.
4. `0:55–1:12` — Click `Confirm Paper Ticket`, enter override reason if an event warning is active, log ticket, and show it re-pricing live in Paper Journal.
5. `1:12–1:25` — Click `Export Brief` → show A4 Daily Client Brief (Regime, Top 5 Setups, Funding Dispersion SVG, Audited Tickets, Endpoint Provenance).
6. `1:25–1:30` — Briefly flash `Wallet` (read-only SoDEX balance lookup) and `Method` (formula & endpoint transparency).

## 6. Links Checklist (Fill Before Final Submit)
- **Public GitHub Repo:** `https://github.com/Lacr1me/sosodesk` *(create & push after Stage 10 verification)*
- **Live Demo URL:** `https://sosodesk.pages.dev` *(deploy via Cloudflare Pages with `SOSO_API_KEY`)*
- **Health Check Proof:** `https://sosodesk.pages.dev/api/health` (`sosoMode: "live"`)
- **Demo Video Link:** *(optional 90s screen recording)*
