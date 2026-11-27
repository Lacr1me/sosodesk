# SoSoDesk

**Your one-person on-chain crypto desk: SoSoValue tells you *what is happening*, SoDEX tells you *what it costs to act*, and SoSoDesk produces a risk-sized, gate-checked trade ticket and a client-ready daily brief.**

Built for **Build Your One-Person On-Chain Finance Business with SoSoValue — Wave 3 (AKINDO)**.

---

## Terminal Previews

![SoSoDesk Carbon Dark](docs/screenshots/sosodesk-dark.png)

![SoSoDesk Paper Light](docs/screenshots/sosodesk-light.png)

---

## Why SoSoDesk?

Solo crypto analysts, newsletter operators, and independent desk managers face two recurring gaps:
1. Macro, ETF, and index signals live separately from real on-chain orderbook liquidity, slippage, funding carry, and basis costs.
2. Turning daily research into a disciplined, repeatable risk decision — and packaging that research into a deliverable you can send to clients or subscribers — still requires manual spreadsheets.

**SoSoDesk** closes the entire workflow in one zero-dependency web workspace:

```text
SoSoValue (Macro · ETF · SSI · News) ──────────────┐
                                                   ├─▶ Market Regime (0–100) ─▶ Ranked 140+ Market Screener
SoDEX WS v1 + REST (Perps · Spot · L2 · Trades) ───┘                                       │
                                                                                           ▼
  Client Daily Brief (A4 Print / PDF) ◀─ Paper Journal (Live P&L) ◀─ 8-Check Risk Gate ◀─ ATR(14) Ticket Builder
```

---

## Key Features

- **Market Regime & Macro Intelligence (SoSoValue OpenAPI v1):**
  - Composite 0–100 Regime Gauge decomposed into 4 transparent sub-scores: US BTC Spot ETF 5-day flow (`35%`), FOMC target-rate path (`25%`), 48h high-impact macro event window (`20%`), and SSI sector breadth (`20%`).
  - Dual-axis SVG chart pairing 14 sessions of US Spot ETF flows against BTC mark price.
  - Interactive heatmap and on-demand constituent weight breakdown across all **5 flagship SSI sectors** (`SSI MAG7`, `SSI PayFi`, `SSI Layer 1`, `SSI DeFi`, `SSI AI`), paired with asset-linked `/news/pick` catalysts.
- **140+ Live Markets Screener (SoDEX Real-Time WebSocket v1 + REST v1):**
  - Streams `140+ live markets` across SoDEX Mainnet Perps and Spot CLOB (including tokenized equities) or Testnet directly in the browser via dual unsigned WebSockets (`wss://mainnet-gw.sodex.dev/ws/perps` and `/ws/spot`), pushing 1s `allTicker` and `allMarkPrice` updates, 500ms `l2Book` depth frames, and real-time `trade` prints.
  - Built-in stream resilience: Pause/Resume toggle, rolling `ticks/min` throughput telemetry, 15s ping heartbeats, 40s per-channel stall recovery with bounded reconnect backoff, and automatic 5s REST fallback.
  - Ranks every market by **Opportunity × Tradeability**, surfacing Mark Price, 24h %, annualized Funding APR, Mark/Index Basis (bps), Open Interest, and Depth Tier.
  - Treats **"No Tradeable Setup Today"** as a valid outcome, surfacing the 3 closest misses with their exact failed check.
- **ATR(14) Risk-Sized Ticket Builder & 4-Tab Live Microstructure Pane:**
  - Pulls live 1h klines to compute `ATR(14)`, sets `Stop = k × ATR`, and automatically calculates base quantity, notional size, leverage, and 2R target from user equity and max risk %.
  - Walks the live 500ms SoDEX L2 bid/ask orderbook at the exact ticket notional to compute quote-weighted VWAP, slippage in bps, depth multiple within 1%, and 8h funding carry.
  - Interactive **4-tab live microstructure pane**:
    - **L2 Depth:** cumulative orderbook depth SVG with live VWAP fill marker.
    - **Order Book:** 12-level live bid/ask ladder (6 asks / 6 bids + live spread) with ticket fill-sweep highlighting.
    - **Trades:** real-time execution print tape with side indicators and UTC timestamps.
    - **48h Price:** 48-hour price SVG with Entry, Stop, and 2R Target overlays.
- **8-Check Risk Gate & Human-in-the-Loop Audit Trail:**
  1. L2 Depth ≥ 5× notional
  2. VWAP Slippage ≤ 15 bps
  3. Adverse Funding APR ≤ 35%
  4. |Mark − Index Basis| ≤ 30 bps
  5. 48h High-Impact Macro Event Window
  6. Regime Direction Alignment
  7. Max Loss (≤ 2% risk) & Leverage Cap (≤ 5×)
  8. Quote Freshness ≤ 60s (**hard block** when stale; forces live refresh)
  - Confirming a ticket with any warning or failure requires an explicit written override reason (`≥ 6` chars), logged permanently into the Paper Journal audit trail.
- **Paper Journal (Live Mark-to-Market) & Client Daily Brief Exporter:**
  - Open tickets automatically re-price against live streaming SoDEX mark prices with unrealized USD, R-multiple, and Stop/Target hit status.
  - One-click **Daily Client Brief** generates a standalone A4 printable HTML / PDF report with Regime metrics, Top 5 setups, Funding APR dispersion SVG, logged tickets, and an endpoint provenance table.
- **Read-Only SoDEX Wallet Inspector:**
  - Paste any EVM address (or click *Use Sample Address*) to query unsigned SoDEX perp & EVM balances and sync total equity straight into the Ticket Builder.
- **Bespoke Themes, Accessible Controls & Zero Custody Risk:**
  - Bespoke **Carbon Dark** and **Paper Light** terminal themes with accessible custom comboboxes, dropdown menus, and positioned tooltips (`public/js/ui-menus.js`, `public/css/menus.css`).
  - 100% deterministic, auditable scoring & rationale formulas. Zero paid LLM calls, zero mainnet order signing, zero deposits required.

---

## API Integration & Caching Architecture

| Provider | Endpoints / Channels | Transport & Caching | Purpose |
| --- | --- | --- | --- |
| **SoSoValue OpenAPI v1** | `/etfs/summary-history`, `/macro/fomc-probabilities`, `/macro/events`, `/indices`, `/indices/{t}/market-snapshot`, `/indices/{t}/constituents`, `/news/pick`, `/news/hot` *(all 8 allowlisted in proxy; Desk UI polls 7 routes using `/news/pick` for catalysts)* | Cloudflare Pages Function `/api/soso/[[path]]` (strict GET allowlist, tiered TTL `120s`–`1800s`, optional KV last-good, BYOK cache isolation, committed snapshot fallback) | Protects `SOSO_API_KEY` server-side while keeping free-tier usage well inside 10,000 calls/month |
| **SoDEX WebSocket v1** | `wss://mainnet-gw.sodex.dev/ws/perps` & `/ws/spot` (plus Testnet equivalents): `allTicker` (1s), `allMarkPrice` (1s, perps), `l2Book` (500ms), `trade` (live prints) | Direct browser WebSockets (`public/js/data/sodex-ws.js`) with Pause/Resume toggle, rolling `ticks/min` telemetry, 15s heartbeat / 40s per-channel stall recovery + automatic 5s REST fallback | Real-time mark/funding/basis screener updates, live L2 book walk, 12-level ladder, and execution tape |
| **SoDEX REST v1** | `/perps/markets/tickers`, `/perps/markets/mark-prices`, `/perps/markets/{s}/orderbook`, `/perps/markets/{s}/klines`, `/perps/markets/{s}/trades`, `/spot/markets/tickers`, `/perps/accounts/{addr}/balances`, `/user/{addr}/evm-balances` | Direct browser `fetch` (`CORS: *`) | Initial market universe bootstrap, ATR(14) 1h klines, unsigned wallet reads, and automatic 5s REST fallback |

Every metric carries a clickable provenance chip displaying the exact endpoint or stream channel, live/cached/snapshot mode, and UTC fetch timestamp.

---

## Quick Start (Local Development)

Requires **Node.js ≥ 20** (zero `npm install` needed).

```bash
# 1. Optional: supply your free SoSoValue API key (https://sosovalue.com)
#    scripts/dev-server.mjs automatically loads gitignored .dev.vars at startup,
#    or you can export SOSO_API_KEY in your shell.
#    Without a key, SoSoDesk runs live SoDEX + clearly-badged SoSoValue snapshot fallback.
export SOSO_API_KEY="your_free_sosovalue_key"   # PowerShell: $env:SOSO_API_KEY="your_key"

# 2. Run all 5 unit, security, WebSocket, adapter, and UI test suites
#    (88 passing tests + 1 optional Miniflare workerd integration test skipped in zero-dependency mode)
node --test tests/*.test.mjs

# 3. Start local dev server (serves public/ + /api/health + /api/soso/*)
node scripts/dev-server.mjs
# Open http://localhost:8788
```

Test coverage lives across 5 zero-dependency `node:test` suites under `tests/*.test.mjs`: `analytics-core.test.mjs`, `proxy.test.mjs`, `sodex-ws.test.mjs`, `soso-adapter.test.mjs`, and `ui-menus.test.mjs`.

You can also paste a free SoSoValue key directly in the UI via **API Key (BYOK)** — it stays in browser `localStorage` only and is forwarded via request header to `/api/soso/*` without server persistence or shared cache leakage.

---

## Deploy to Cloudflare Pages (`$0` Free Tier)

1. Connect this GitHub repository in **Cloudflare Pages** (Framework preset: *None*, Build output directory: `public`).
2. Add environment secret **`SOSO_API_KEY`** under *Settings → Environment variables*.
3. *(Optional)* Bind a free KV namespace named **`SOSO_CACHE`** for cross-PoP last-good caching.
4. Verify `GET https://<your-site>.pages.dev/api/health` returns `{"ok":true,"sosoMode":"live"}`.

---

## Disclaimer

SoSoDesk is an analytical and decision-support tool only and does not constitute financial or investment advice. No real mainnet trades or wallet signatures are executed.
