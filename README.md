# SoSoDesk

**Your one-person on-chain crypto desk: SoSoValue tells you *what is happening*, SoDEX tells you *what it costs to act*, and SoSoDesk produces a risk-sized, gate-checked trade ticket and a client-ready daily brief.**

Built for **Build Your One-Person On-Chain Finance Business with SoSoValue — Wave 3 (AKINDO)**.

---

## Why SoSoDesk?

Solo crypto analysts, newsletter operators, and independent desk managers face two recurring gaps:
1. Macro/ETF/SSI signals live separately from real on-chain orderbook liquidity, slippage, funding carry, and basis costs.
2. Turning research into a disciplined, repeatable risk decision — and packaging that daily research into a deliverable you can send to clients or subscribers — still requires manual spreadsheets.

**SoSoDesk** closes the entire workflow in one zero-dependency web workspace:

```text
SoSoValue (Macro · ETF · SSI · News) ─┐
                                      ├─▶ Market Regime (0–100) ─▶ Ranked 146-Market Screener
SoDEX CLOB (Perps · Spot · L2 Book)  ─┘                                       │
                                                                              ▼
  Client Daily Brief (A4 Print / PDF) ◀─ Paper Journal (Live P&L) ◀─ 8-Check Risk Gate ◀─ ATR(14) Ticket Builder
```

---

## Key Features

- **Market Regime & Macro Intelligence (SoSoValue OpenAPI v1):**
  - Composite 0–100 Regime Gauge decomposed into 4 transparent sub-scores: US BTC Spot ETF 5-day flow (`35%`), FOMC target-rate path (`25%`), 48h high-impact macro event window (`20%`), and SSI sector breadth (`20%`).
  - Dual-axis SVG chart pairing 14 sessions of US Spot ETF flows against BTC price.
  - Interactive SoSoValue Index (`SSI`) constituent breakdown (`ssimag7` etc.) and asset-linked `/news/pick` catalysts.
- **146-Market Live Screener (SoDEX REST v1):**
  - Streams live SoDEX Mainnet (`100` perps + `46` spot markets including tokenized equities) or Testnet directly from the browser (`CORS: *`).
  - Ranks every market by **Opportunity × Tradeability**, surfacing Mark Price, 24h %, annualized Funding APR, Mark/Index Basis (bps), Open Interest, and Depth Tier.
  - Treats **"No Tradeable Setup Today"** as a valid outcome, surfacing the 3 closest misses with their exact failed check.
- **ATR(14) Risk-Sized Ticket Builder & Real L2 Orderbook Walk:**
  - Pulls live 1h klines to compute `ATR(14)`, sets `Stop = k × ATR`, and automatically calculates base quantity, notional size, leverage, and 2R target from user equity and max risk %.
  - Walks the live SoDEX L2 bid/ask orderbook at the exact ticket notional to compute quote-weighted VWAP, slippage in bps, depth multiple within 1%, and 8h funding carry.
  - Toggleable **L2 Orderbook Depth SVG** (with fill marker) and **48h Price + Stop/Target SVG**.
- **8-Check Risk Gate & Human-in-the-Loop Audit Trail:**
  1. L2 Depth ≥ 5× notional
  2. VWAP Slippage ≤ 15 bps
  3. Adverse Funding APR ≤ 35%
  4. |Mark − Index Basis| ≤ 30 bps
  5. 48h High-Impact Macro Event Window
  6. Regime Direction Alignment
  7. Max Loss (≤ 2% risk) & Leverage Cap (≤ 5×)
  8. Quote Freshness ≤ 60s (**hard block** when stale; forces live refresh)
  - Confirming a ticket with any warning/failure requires an explicit written override reason (`≥ 6` chars), logged permanently into the Paper Journal audit trail.
- **Paper Journal (Live Mark-to-Market) & Client Daily Brief Exporter:**
  - Open tickets automatically re-price against live SoDEX mark prices with unrealized USD, R-multiple, and Stop/Target hit status.
  - One-click **Daily Client Brief** generates a standalone A4 printable HTML / PDF report with Regime metrics, Top 5 setups, Funding APR dispersion SVG, logged tickets, and an endpoint provenance table.
- **Read-Only SoDEX Wallet Inspector:**
  - Paste any EVM address (or click *Use Sample Address*) to query unsigned SoDEX perp & EVM balances and sync total equity straight into the Ticket Builder.
- **Zero Paid LLM & Zero Custody Risk:**
  - 100% deterministic, auditable scoring & rationale formulas. No mainnet order signing, no deposits required.

---

## API Integration & Caching Architecture

| Provider | Endpoints | Transport & Tiered Cache | Purpose |
| --- | --- | --- | --- |
| **SoSoValue OpenAPI v1** | `/etfs/summary-history`, `/macro/fomc-probabilities`, `/macro/events`, `/indices`, `/indices/{t}/market-snapshot`, `/indices/{t}/constituents`, `/news/pick`, `/news/hot` | Cloudflare Pages Function `/api/soso/[[path]]` (strict GET allowlist, tiered TTL `120s`–`1800s`, optional KV last-good, committed snapshot fallback) | Protects `SOSO_API_KEY` server-side while keeping free-tier usage well inside 10,000 calls/month |
| **SoDEX REST v1** | `/perps/markets/tickers`, `/perps/markets/mark-prices`, `/perps/markets/{s}/orderbook`, `/perps/markets/{s}/klines`, `/spot/markets/tickers`, `/perps/accounts/{addr}/balances`, `/user/{addr}/evm-balances` | Direct browser `fetch` (`CORS: *`) | Live market discovery, real L2 book walk, ATR(14) volatility, unsigned wallet reads |

Every metric carries a clickable provenance chip displaying the exact endpoint, live/cached/snapshot mode, and UTC fetch timestamp.

---

## Quick Start (Local Development)

Requires **Node.js ≥ 20** (zero `npm install` needed).

```bash
# 1. Optional: supply your free SoSoValue API key (https://sosovalue.com)
#    Without a key, SoSoDesk runs live SoDEX + clearly-badged SoSoValue snapshot fallback.
export SOSO_API_KEY="your_free_sosovalue_key"   # PowerShell: $env:SOSO_API_KEY="your_key"

# 2. Run unit & security guard tests
node --test tests/*.test.mjs

# 3. Start local dev server (serves public/ + /api/health + /api/soso/*)
node scripts/dev-server.mjs
# Open http://127.0.0.1:8788
```

You can also paste a free SoSoValue key directly in the UI via **API Settings (BYOK)** — it stays in browser `localStorage` only and is forwarded via request header to `/api/soso/*` without server persistence.

---

## Deploy to Cloudflare Pages (`$0` Free Tier)

1. Connect this GitHub repository in **Cloudflare Pages** (Framework preset: *None*, Build output directory: `public`).
2. Add environment secret **`SOSO_API_KEY`** under *Settings → Environment variables*.
3. *(Optional)* Bind a free KV namespace named **`SOSO_CACHE`** for cross-PoP last-good caching.
4. Verify `GET https://<your-site>.pages.dev/api/health` returns `{"ok":true,"sosoMode":"live"}`.

---

## Disclaimer

SoSoDesk is an analytical and decision-support tool only and does not constitute financial or investment advice. No real mainnet trades or wallet signatures are executed.
