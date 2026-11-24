# Changelog — SoSoDesk (SoSoValue Buildathon)

## Wave 3 — Initial Release (2026-11-25)

### Added
- **Market Regime Engine (`analytics-core.js`):** 0–100 weighted Regime score combining US BTC Spot ETF 5D net flow, FOMC target-rate probabilities, 48h high-impact macro event window, and SoSoValue SSI index breadth.
- **SoSoValue Proxy (`functions/api/soso/[[path]].js`, `/api/health`):** Strict GET allowlist across 8 official SoSoValue v1 endpoints, tiered cache TTL (`120s` news / `300s` ETF & SSI / `600s` constituents / `1800s` macro), optional Cloudflare KV last-good layer, BYOK header relay, and committed snapshot fallback.
- **SoDEX Live Screener & Execution Engine:** Direct browser integration with SoDEX Mainnet (`100` perps + `46` spot markets) and Testnet; Opportunity × Tradeability ranking, Mark/Index basis in bps, annualized funding APR, and `"No Tradeable Setup Today"` 3-closest-misses state.
- **ATR(14) Risk-Sized Ticket Builder & L2 Depth Walk:** Automated stop/size/leverage calculation from 1h SoDEX klines, exact bid/ask L2 orderbook walk for VWAP & slippage bps, 8h funding carry math, and toggleable L2 Depth / 48h Price SVG charts.
- **8-Check Risk Gate & Human-in-the-Loop Audit Trail:** Automated checks for depth multiple, slippage cap, funding crowding, basis deviation, 48h event risk, regime alignment, leverage/risk cap, and 60s quote freshness hard block; mandatory written override reason logged to `localStorage` Paper Journal.
- **Paper Journal & Client Daily Brief Exporter:** Live mark-to-market P&L re-pricing, stop/target hit indicators, JSON ledger export, and 1-click A4 printable HTML/PDF Client Daily Brief.
- **Read-Only Wallet Inspector & Method View:** Unsigned SoDEX EVM/Perps balance inspection with 1-click *Use as Desk Equity* and full formula/endpoint transparency view.
- **Verification Suite:** Zero-dependency `node:test` unit and security guard tests (`tests/analytics-core.test.mjs`, `tests/proxy.test.mjs`).

### Planned (Wave 4 Roadmap)
- Optional Cloudflare Workers AI free-tier natural-language brief executive summary layer.
- Verified SoDEX EIP-712 structured order preview once typed-data schemas are published.
- Wallet-vs-SSI portfolio exposure delta overlay.
