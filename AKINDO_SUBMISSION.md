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
Macro, ETF, and index intelligence lives in research dashboards while real execution costs — L2 orderbook depth, VWAP slippage, funding carry, and mark/index basis — live in exchange books. Turning daily market intelligence into disciplined, risk-sized trade tickets and a publishable client deliverable typically takes hours of manual spreadsheets.

### Solution & Workflow
1. **Market Regime & Macro Intelligence (SoSoValue OpenAPI v1):** Aggregates US BTC Spot ETF 5-day flows (`/etfs/summary-history`), FOMC target-rate probabilities (`/macro/fomc-probabilities`), 48h high-impact macro event windows (`/macro/events`), all **5 flagship SoSoValue SSI sectors** (`SSI MAG7`, `SSI PayFi`, `SSI Layer 1`, `SSI DeFi`, `SSI AI`) with heatmap tiles and on-demand constituent weight loading (`/indices`, `/market-snapshot`, `/constituents`), and asset-linked catalysts (`/news/pick`, with `/news/hot` also allowlisted at the proxy) into a transparent 0–100 Regime score and dual-axis ETF-vs-BTC chart.
2. **140+ Live Markets Screener (SoDEX WebSocket v1 + REST v1):** Streams `140+ live markets` across SoDEX Mainnet Perps and Spot CLOB (including tokenized equities) and Testnet directly in the browser via dual unsigned WebSockets (`sodex-ws.js`: 1s `allTicker` and `allMarkPrice`, Pause/Resume toggle, rolling `ticks/min` telemetry, 15s heartbeat / 40s per-channel stall recovery + automatic 5s REST fallback), computing Mark/Index basis (bps), annualized funding APR, open interest, and liquidity depth tiers. Treats *"No Tradeable Setup Today"* as a deliberate outcome with the 3 closest misses.
3. **ATR(14) Risk-Sized Ticket Builder & 4-Tab Live Microstructure Pane:** Computes `ATR(14)` from live 1h SoDEX klines, auto-sizes notional and base quantity from user equity & risk %, walks live 500ms `l2Book` bids/asks to measure exact VWAP slippage and depth multiple, computes 8h funding carry, and renders a **4-tab live microstructure pane**: `L2 Depth` (SVG with VWAP fill marker), `Order Book` (12-level live bid/ask ladder with fill highlight), `Trades` (real-time execution print tape), and `48h Price` (price SVG with Entry/Stop/Target overlays).
4. **8-Check Risk Gate & Human-in-the-Loop Audit Trail:** Enforces Depth, Slippage, Funding Crowding, Basis Deviation, 48h Event Window, Regime Alignment, Leverage/Max-Loss Caps, and a 60s Quote Freshness hard block. Any warning or failure requires an explicit written override reason (`≥ 6` chars) logged permanently to the Paper Journal.
5. **Live Re-Priced Paper Journal & Client Daily Brief Deliverable:** Open paper tickets mark-to-market live against streaming SoDEX mark prices; one click exports an A4 print/PDF-ready **Daily Client Brief** with endpoint-level data provenance.
6. **Read-Only Wallet Inspector, Themes & Accessible Controls:** Queries unsigned SoDEX EVM & Perps balances for any EVM address to sync account equity without custody or signing risk. Ships with bespoke **Carbon Dark / Paper Light** themes and zero-dependency accessible custom comboboxes, dropdown menus, and tooltips (`ui-menus.js`, `menus.css`).

### Security & Quota Architecture
- SoSoValue `x-soso-api-key` stays strictly server-side behind a Cloudflare Pages Function (`/api/soso/[[path]]`) with an 8-endpoint GET-only allowlist, strict raw/decoded path-traversal rejection, tiered cache TTLs (`120s`–`1800s`), optional KV last-good caching, BYOK cache isolation, and snapshot fallback.
- Zero paid LLMs, zero mainnet order signing, zero user funds held.

## 4. Wave 3 Progress Update (Changelog Summary)
- Shipped the full v3 production web terminal (`public/`), Cloudflare Pages Function proxy (`functions/api/soso/[[path]].js`, `/api/health`), pure deterministic analytics core (`public/js/analytics-core.js`), and expanded zero-dependency `node:test` verification suite (`5` suites under `tests/*.test.mjs`, **88 passing** unit, security, adapter, WebSocket, and UI tests + `1` optional Miniflare `workerd` skip).
- Integrated live **SoDEX WebSocket v1** streaming (`public/js/data/sodex-ws.js`: dual `/ws/perps` & `/ws/spot` streams, 1s `allTicker`/`allMarkPrice`, 500ms `l2Book`, live `trade` prints, Pause/Resume toggle, rolling `ticks/min` telemetry, 15s heartbeat / 40s per-channel stall recovery + automatic 5s REST fallback) alongside SoDEX REST v1 and SoSoValue OpenAPI v1 (8-route tiered-cache proxy + BYOK relay).
- Built the **4-tab live microstructure pane** (`L2 Depth`, 12-level `Order Book` ladder, real-time `Trades` tape, `48h Price`), on-demand constituent loading for all **5 flagship SSI sectors** (`SSI MAG7`, `SSI PayFi`, `SSI Layer 1`, `SSI DeFi`, `SSI AI`), bespoke **Carbon Dark / Paper Light** themes, and accessible custom menus/tooltips (`ui-menus.js`, `menus.css`).
- Delivered the 8-Check Risk Gate with 60s stale-quote hard block, audited override logging, live mark-to-market Paper Journal, read-only Wallet Inspector, and 1-click A4 Client Daily Brief HTML/PDF exporter.

## 5. 90-Second Demo Walkthrough Script
1. `0:00–0:15` — Open the live SoSoDesk URL: point out the top telemetry bar (`Live` WebSocket badge, `ticks/min`, Pause/Resume toggle, `SoDEX Live · SoSoValue Live` provenance pill), the horizontal **Market Regime Gauge + Macro/ETF KPI strip**, and the **140+ live markets** SoDEX Screener immediately visible above the fold alongside the ETF-vs-BTC dual SVG chart.
2. `0:15–0:30` — Show live-streaming Screener updates (Mark Price, 24h %, Funding APR, Basis, OI, Depth pills), switch SSI sectors from `SSI MAG7` to `SSI AI` via the heatmap or selector to demonstrate on-demand constituent weights and linked `/news/pick` catalysts, and click the top-ranked setup.
3. `0:30–0:55` — Walk the Ticket Builder: click `Demo $10K · 1% Risk`, show ATR(14) stop/size/leverage, cycle through the 4-tab microstructure pane (`L2 Depth` with VWAP fill marker, 12-level `Order Book` ladder, live `Trades` tape, and `48h Price`), and inspect all 8 Risk Gate traffic lights plus clickable provenance chips.
4. `0:55–1:12` — Click `Confirm Paper Ticket`, enter an override reason (`≥ 6` chars) if a warning is active, log the ticket, show it re-pricing live in Paper Journal, and briefly toggle Carbon Dark / Paper Light theme.
5. `1:12–1:25` — Click `Export Brief` → show the A4 Daily Client Brief (Regime, Top 5 Setups, Funding Dispersion SVG, Audited Tickets, Endpoint Provenance).
6. `1:25–1:30` — Briefly flash `Wallet` (read-only SoDEX balance lookup) and `Method` (formula, WebSocket/REST transport, and endpoint transparency).

## 6. Links Checklist (Fill Before Final Submit)
- **Public GitHub Repo:** `https://github.com/Lacr1me/sosodesk` *(fill after GitHub push / Cloudflare Pages deploy)*
- **Live Demo URL:** `https://sosodesk.pages.dev` *(fill after GitHub push / Cloudflare Pages deploy)*
- **Health Check Proof:** `https://sosodesk.pages.dev/api/health` *(verify `sosoMode: "live"` after Cloudflare Pages deploy)*
- **Demo Video Link:** *(optional 90s screen recording)*
