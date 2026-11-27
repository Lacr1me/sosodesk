# Changelog — SoSoDesk (SoSoValue Buildathon)

## Wave 3 — v3 Real-Time Terminal Release (2026-11-27)

### Added
- **SoDEX Real-Time WebSocket v1 Client (`public/js/data/sodex-ws.js`):** Dual unsigned browser WebSockets (`/ws/perps` and `/ws/spot`, Mainnet & Testnet) streaming 1s `allTicker` / `allMarkPrice`, 500ms `l2Book`, and live `trade` execution prints, complete with Pause/Resume toggle, rolling `ticks/min` telemetry, 15s ping heartbeats, 40s per-channel stall recovery with bounded exponential reconnect backoff, and automatic 5s REST fallback.
- **4-Tab Live Microstructure Pane (`public/index.html`, `public/js/app.js`, `public/js/charts.js`):** Upgraded the ticket inspector to 4 live views — `L2 Depth` SVG with VWAP fill marker, 12-level `Order Book` ladder (6 asks / 6 bids + live spread) with ticket fill-sweep highlighting, real-time `Trades` execution tape, and `48h Price` SVG with Entry/Stop/Target overlays.
- **5-Sector On-Demand SSI Constituents (`public/js/data/soso.js`, `public/js/data/symbol-map.js`):** Added interactive heatmap tiles and on-demand constituent weight loading for all 5 flagship SoSoValue sectors (`SSI MAG7`, `SSI PayFi`, `SSI Layer 1`, `SSI DeFi`, `SSI AI`) with canonical upstream ticker normalization and strict invalid-ticker rejection.
- **Carbon Dark / Paper Light Themes & Custom Accessible UI Controls (`public/js/ui-menus.js`, `public/css/menus.css`, `public/css/styles.css`):** Added persistent Dark/Light terminal themes and zero-dependency accessible custom comboboxes, dropdown menus, and positioned tooltips with full keyboard and ARIA support.
- **Expanded 5-Suite Zero-Dependency Test Coverage (`tests/`):** Added `tests/sodex-ws.test.mjs`, `tests/soso-adapter.test.mjs`, and `tests/ui-menus.test.mjs` alongside expanded `tests/analytics-core.test.mjs` and `tests/proxy.test.mjs` — **88 passing tests** (plus 1 optional Miniflare `workerd` integration skip in zero-dependency mode).

### Hardened & Changed
- **Proxy, Dev Server & Snapshot Reliability (`functions/api/soso/[[path]].js`, `scripts/dev-server.mjs`, `scripts/capture-snapshot.mjs`):** Enforced raw and decoded path-traversal blocking (`%2e%2e`, `%2f`, `\`, `\0`), per-request cold-fetch isolation on Cloudflare Pages, strict BYOK cache/KV isolation, `containsSecret()` zero-leak guards, automatic `.dev.vars` loading in local dev server, and atomic snapshot writes requiring ascending `>= 15` hourly candles and an uncrossed BTC orderbook.
- **Financial Edge Guards (`public/js/analytics-core.js`):** Added shared `normalizeOrderbook()` rejecting crossed or one-sided books from supplying synthetic mid-prices, chronological-order-invariant `ATR(14)`, display-safe missing-funding sentinel (`UNAVAILABLE_APR`) and `"unknown"` funding-carry direction, and aligned Node engine requirement (`>=20.0.0`).

---

## Wave 3 — Initial Release (2026-11-25)

### Added
- **Market Regime Engine (`analytics-core.js`):** 0–100 weighted Regime score combining US BTC Spot ETF 5D net flow, FOMC target-rate probabilities, 48h high-impact macro event window, and SoSoValue SSI index breadth.
- **SoSoValue Proxy (`functions/api/soso/[[path]].js`, `/api/health`):** Strict GET allowlist across 8 official SoSoValue v1 endpoints, tiered cache TTL (`120s` news / `300s` ETF & SSI / `600s` constituents / `1800s` macro), optional Cloudflare KV last-good layer, BYOK header relay, and committed snapshot fallback.
- **SoDEX Live Screener & Execution Engine:** Direct browser integration with SoDEX Mainnet and Testnet; Opportunity × Tradeability ranking, Mark/Index basis in bps, annualized funding APR, and `"No Tradeable Setup Today"` 3-closest-misses state.
- **ATR(14) Risk-Sized Ticket Builder & L2 Depth Walk:** Automated stop/size/leverage calculation from 1h SoDEX klines, exact bid/ask L2 orderbook walk for VWAP & slippage bps, 8h funding carry math, and L2 Depth / 48h Price SVG charts.
- **8-Check Risk Gate & Human-in-the-Loop Audit Trail:** Automated checks for depth multiple, slippage cap, funding crowding, basis deviation, 48h event risk, regime alignment, leverage/risk cap, and 60s quote freshness hard block; mandatory written override reason logged to `localStorage` Paper Journal.
- **Paper Journal & Client Daily Brief Exporter:** Live mark-to-market P&L re-pricing, stop/target hit indicators, JSON ledger export, and 1-click A4 printable HTML/PDF Client Daily Brief.
- **Read-Only Wallet Inspector & Method View:** Unsigned SoDEX EVM/Perps balance inspection with 1-click *Use as Desk Equity* and full formula/endpoint transparency view.
- **Verification Suite:** Zero-dependency `node:test` unit and security guard tests (`tests/analytics-core.test.mjs`, `tests/proxy.test.mjs`).

### Planned (Wave 4 Roadmap)
- Optional Cloudflare Workers AI free-tier natural-language brief executive summary layer.
- Verified SoDEX EIP-712 structured order preview once typed-data schemas are published.
- Wallet-vs-SSI portfolio exposure delta overlay.
