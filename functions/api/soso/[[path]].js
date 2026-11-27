/**
 * SoSoDesk — Hardened SoSoValue OpenAPI v1 Proxy (`/api/soso/*`)
 *
 * Deployment & Sharing:
 * - Executed natively by Cloudflare Pages Functions (`onRequest`) in production
 *   and imported directly by `scripts/dev-server.mjs` and `tests/proxy.test.mjs`
 *   so local dev, CI tests, and production enforce identical security rules.
 *
 * Security & Resilience Design:
 * 1. Method lock: GET only (non-GET returns 405 before touching upstream).
 * 2. Strict allowlist: exactly 8 path regexes; rejects traversal (`..`, `%`, `//`)
 *    and unknown routes with 403.
 * 3. Query allowlist: strips every query parameter not explicitly permitted per route.
 * 4. Secret isolation: server key (`env.SOSO_API_KEY`) is attached only to outbound
 *    upstream requests and never reflected in headers or error payloads; BYOK keys
 *    bypass shared edge/KV caches to prevent cross-tenant leakage.
 * 5. 3-tier availability fallback: Cloudflare Cache API -> Live Upstream (8s timeout)
 *    -> Cloudflare KV `last-good:<path>` -> bundled static snapshot (`soso-snapshot.js`).
 */

import { getSosoSnapshotData, SOSO_SNAPSHOT_GENERATED_AT } from "../../_lib/soso-snapshot.js";

export const SOSO_UPSTREAM_BASE = "https://openapi.sosovalue.com/openapi/v1";

/**
 * Frozen allowlist of permitted SoSoValue v1 GET endpoints.
 * Order and TTLs (seconds) are asserted by `tests/proxy.test.mjs` to protect
 * the 10,000 calls/month free tier from accidental over-polling.
 */
export const SOSO_ENDPOINTS = Object.freeze([
  Object.freeze({
    key: "etfs/summary-history",
    pattern: /^etfs\/summary-history$/,
    ttlSec: 300,
    queryAllowlist: Object.freeze(["symbol", "country_code", "limit", "start_date", "end_date"])
  }),
  Object.freeze({ key: "indices", pattern: /^indices$/, ttlSec: 600, queryAllowlist: Object.freeze([]) }),
  Object.freeze({ key: "indices/market-snapshot", pattern: /^indices\/[a-zA-Z0-9_-]{2,24}\/market-snapshot$/, ttlSec: 300, queryAllowlist: Object.freeze([]) }),
  Object.freeze({ key: "indices/constituents", pattern: /^indices\/[a-zA-Z0-9_-]{2,24}\/constituents$/, ttlSec: 600, queryAllowlist: Object.freeze([]) }),
  Object.freeze({ key: "news/pick", pattern: /^news\/pick$/, ttlSec: 120, queryAllowlist: Object.freeze(["page", "page_size", "language", "category"]) }),
  Object.freeze({ key: "news/hot", pattern: /^news\/hot$/, ttlSec: 120, queryAllowlist: Object.freeze(["page", "page_size", "language"]) }),
  Object.freeze({ key: "macro/events", pattern: /^macro\/events$/, ttlSec: 1800, queryAllowlist: Object.freeze([]) }),
  Object.freeze({ key: "macro/fomc-probabilities", pattern: /^macro\/fomc-probabilities$/, ttlSec: 1800, queryAllowlist: Object.freeze([]) })
]);

export const SOSO_ALLOWLIST_COUNT = SOSO_ENDPOINTS.length;

function jsonResponse(status, payload, extraHeaders = {}) {
  const headers = new Headers({
    "content-type": "application/json;charset=utf-8",
    "access-control-allow-origin": "*",
    vary: "x-soso-api-key",
    ...extraHeaders
  });
  return new Response(JSON.stringify(payload), { status, headers });
}

function extractPath(request) {
  // A URL parser would silently erase certain raw dot segments and backslashes.
  const match = /^https?:\/\/[^/?#\\\s]+\/api\/soso\/([^?#]*)(?:\?[^#]*)?$/.exec(request.url);
  return match?.[1] ?? null;
}

function matchEndpoint(path) {
  // No legal path needs an escape: rejecting every '%' covers multiple decoding passes.
  if (!path || /[%\\\x00-\x20\x7f]/.test(path) || path.includes("..") || path.includes("//")) return null;
  return SOSO_ENDPOINTS.find((endpoint) => endpoint.pattern.test(path)) || null;
}

function filteredQuery(searchParams, allowlist) {
  const filtered = new URLSearchParams();
  for (const key of allowlist) {
    for (const value of searchParams.getAll(key)) filtered.append(key, value);
  }
  return filtered;
}

function upstreamUrlFor(path, searchParams, endpoint) {
  const query = filteredQuery(searchParams, endpoint.queryAllowlist);
  const suffix = query.toString();
  return `${SOSO_UPSTREAM_BASE}/${path}${suffix ? `?${suffix}` : ""}`;
}

function getDefaultCache() {
  try {
    return typeof globalThis.caches !== "undefined" && globalThis.caches && globalThis.caches.default
      ? globalThis.caches.default
      : null;
  } catch {
    return null;
  }
}

function schedule(waitUntil, promise) {
  const safePromise = Promise.resolve(promise).catch(() => undefined);
  if (typeof waitUntil === "function") {
    waitUntil(safePromise);
  } else if (waitUntil && typeof waitUntil.waitUntil === "function") {
    waitUntil.waitUntil(safePromise);
  }
  return safePromise;
}

function liveEnvelope(path, ttlSec, data, mode = "live", fetchedAt = new Date().toISOString()) {
  return {
    ok: true,
    mode,
    endpoint: `/openapi/v1/${path}`,
    fetchedAt,
    ttlSec,
    data
  };
}

function fallbackEnvelope(path, ttlSec, data, fallbackReason, fetchedAt = SOSO_SNAPSHOT_GENERATED_AT) {
  return {
    ok: true,
    mode: "snapshot",
    fallbackReason,
    endpoint: `/openapi/v1/${path}`,
    fetchedAt,
    ttlSec,
    data
  };
}

async function readCacheData(cache, cacheKey) {
  if (!cache) return { hit: false, data: null };
  try {
    const cached = await cache.match(cacheKey);
    if (!cached) return { hit: false, data: null };
    const body = await cached.json();
    if (body?.code === 0 && Object.hasOwn(body, "data")) return { hit: true, data: body.data, fetchedAt: body.storedAt };
  } catch {
    // Cache failures must never break proxy availability.
  }
  return { hit: false, data: null };
}

async function writeCacheData(cache, cacheKey, ttlSec, data, storedAt) {
  if (!cache) return;
  const body = JSON.stringify({ code: 0, storedAt, data });
  const response = new Response(body, {
    status: 200,
    headers: {
      "content-type": "application/json;charset=utf-8",
      "cache-control": `public, max-age=${ttlSec}`
    }
  });
  await cache.put(cacheKey, response);
}

function kvKey(path) {
  return `last-good:${path}`;
}

async function writeKvLastGood(env, path, data, query, storedAt) {
  const kv = env && env.SOSO_CACHE;
  if (!kv || typeof kv.put !== "function") return;
  await kv.put(kvKey(path), JSON.stringify({ endpoint: `/openapi/v1/${path}`, query, data, storedAt }));
}

async function readKvLastGood(env, path, query) {
  const kv = env && env.SOSO_CACHE;
  if (!kv || typeof kv.get !== "function") return { hit: false, data: null };
  try {
    let value = await kv.get(kvKey(path), { type: "json" });
    if (typeof value === "string") value = JSON.parse(value);
    // Legacy entries without a query are only valid for the unfiltered resource.
    if (value && Object.hasOwn(value, "data") && (value.query ?? "") === query) {
      return { hit: true, data: value.data, fetchedAt: value.storedAt };
    }
  } catch {
    // Last-good storage is an availability enhancement, never a hard dependency.
  }
  return { hit: false, data: null };
}

function containsSecret(value, keys) {
  if (typeof value === "string") return keys.some((key) => key && value.includes(key));
  return value !== null && typeof value === "object" && Object.entries(value).some(
    ([name, item]) => containsSecret(name, keys) || containsSecret(item, keys)
  );
}

async function fetchUpstream(upstreamUrl, apiKey, keys, requestSignal) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timeout = setTimeout(abort, 8000);
  if (requestSignal?.aborted) abort();
  else requestSignal?.addEventListener("abort", abort, { once: true });
  try {
    // Cloudflare workerd rejects redirect:"error"; "manual" prevents following
    // any redirect (never forwarding x-soso-api-key) and !response.ok rejects 3xx.
    const response = await fetch(upstreamUrl, {
      method: "GET",
      redirect: "manual",
      headers: {
        accept: "application/json",
        "x-soso-api-key": apiKey
      },
      signal: controller.signal
    });
    if (!response.ok) throw new Error("Upstream unavailable");
    // Keep the abort deadline active while reading the body as well as the headers.
    const body = await response.json();
    if (body?.code !== 0 || !Object.hasOwn(body, "data") || containsSecret(body.data, keys)) {
      throw new Error("Invalid upstream payload");
    }
    return body.data;
  } finally {
    clearTimeout(timeout);
    requestSignal?.removeEventListener("abort", abort);
  }
}

function responseHeaders(mode, ttlSec, usingServerKey) {
  return {
    "x-sosodesk-mode": mode,
    "cache-control": usingServerKey && mode !== "snapshot" ? `public, max-age=${ttlSec}` : "no-store"
  };
}

// Workerd owns pending I/O per request. Share only completed Cache/KV values.
async function loadServerData(env, path, ttl, url, key, waitUntil, signal, allowLastGood) {
  const cache = getDefaultCache();
  const cached = await readCacheData(cache, url);
  if (cached.hit && !containsSecret(cached, [key])) {
    return liveEnvelope(path, ttl, cached.data, "cached", cached.fetchedAt);
  }
  const query = new URL(url).search;
  try {
    const data = await fetchUpstream(url, key, [key], signal);
    const body = liveEnvelope(path, ttl, data);
    if (cache) schedule(waitUntil, writeCacheData(cache, url, ttl, data, body.fetchedAt));
    if (env.SOSO_CACHE) schedule(waitUntil, writeKvLastGood(env, path, data, query, body.fetchedAt));
    return body;
  } catch {
    if (allowLastGood && !signal?.aborted) {
      const saved = await readKvLastGood(env, path, query);
      if (saved.hit && !containsSecret(saved, [key])) {
        return fallbackEnvelope(path, ttl, saved.data, "upstream_error", saved.fetchedAt);
      }
    }
    return null;
  }
}

/**
 * Main proxy handler:
 * - Validates HTTP method and allowlisted endpoint path.
 * - Resolves API credentials (BYOK header takes precedence over `env.SOSO_API_KEY`).
 * - Serves edge cache when using the shared server key; otherwise fetches upstream
 *   with an 8s abort timeout and falls back safely to KV or static snapshot on failure.
 */
export async function handleSosoRequest(request, env = {}, waitUntil) {
  if (request.method !== "GET") {
    return jsonResponse(405, { ok: false, error: "Method not allowed" }, {
      allow: "GET",
      "x-sosodesk-mode": "snapshot",
      "cache-control": "no-store"
    });
  }

  const path = extractPath(request);
  const endpoint = matchEndpoint(path);
  if (!endpoint) {
    return jsonResponse(403, { ok: false, error: "Endpoint not in allowlist" }, {
      "x-sosodesk-mode": "snapshot",
      "cache-control": "no-store"
    });
  }

  const requestUrl = new URL(request.url);
  const upstreamUrl = upstreamUrlFor(path, requestUrl.searchParams, endpoint);
  const byokKey = (request.headers.get("x-soso-api-key") || "").trim();
  const serverKey = typeof env.SOSO_API_KEY === "string" ? env.SOSO_API_KEY.trim() : "";
  const keys = [byokKey, serverKey].filter(Boolean);
  if (containsSecret(path, keys) || containsSecret([...new URL(upstreamUrl).searchParams.values()], keys)) {
    return jsonResponse(403, { ok: false, error: "Endpoint not in allowlist" }, responseHeaders("snapshot", 0, false));
  }
  const ttl = endpoint.ttlSec;
  let body;
  if (byokKey) {
    try {
      body = liveEnvelope(path, ttl, await fetchUpstream(upstreamUrl, byokKey, keys, request.signal));
    } catch {
      body = null;
    }
  } else if (serverKey) {
    // Hot news does not forward category. Its last-good upstream page cannot
    // establish a category-filtered page; use the complete local capture instead.
    const allowLastGood = !(path === "news/hot" && requestUrl.searchParams.has("category"));
    body = await loadServerData(env, path, ttl, upstreamUrl, serverKey, waitUntil, request.signal, allowLastGood);
  }
  if (!body) {
    const data = getSosoSnapshotData(path, requestUrl.searchParams);
    body = fallbackEnvelope(path, ttl, data, byokKey || serverKey ? "upstream_error" : "missing_key");
  }
  return jsonResponse(200, body, responseHeaders(body.mode, ttl, !byokKey && Boolean(serverKey)));
}

/** Cloudflare Pages Functions catch-all entry point for `/api/soso/*`. */
export async function onRequest(context) {
  return handleSosoRequest(context.request, context.env, context);
}
