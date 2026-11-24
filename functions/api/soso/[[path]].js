/**
 * SoSoDesk — strict SoSoValue v1 proxy for Cloudflare Pages Functions.
 * The exported handleSosoRequest function is intentionally environment-neutral so
 * scripts/dev-server.mjs and tests/proxy.test.mjs use the exact same allowlist,
 * query filtering, caching, upstream, and snapshot fallback behavior.
 */

import { getSosoSnapshotData } from "../../_lib/soso-snapshot.js";

export const SOSO_UPSTREAM_BASE = "https://openapi.sosovalue.com/openapi/v1";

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
    ...extraHeaders
  });
  return new Response(JSON.stringify(payload), { status, headers });
}

function extractPath(request) {
  let pathname;
  try {
    pathname = new URL(request.url).pathname;
  } catch {
    return null;
  }
  const prefix = "/api/soso/";
  if (!pathname.startsWith(prefix)) return null;
  return pathname.slice(prefix.length);
}

function matchEndpoint(path) {
  if (!path || path.includes("..") || path.includes("%") || path.includes("//")) return null;
  return SOSO_ENDPOINTS.find((endpoint) => endpoint.pattern.test(path)) || null;
}

function filteredQuery(searchParams, allowlist) {
  const allowed = new Set(allowlist);
  const filtered = new URLSearchParams();
  for (const [key, value] of searchParams.entries()) {
    if (allowed.has(key)) filtered.append(key, value);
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

function liveEnvelope(path, ttlSec, data, mode = "live") {
  return {
    ok: true,
    mode,
    endpoint: `/openapi/v1/${path}`,
    fetchedAt: new Date().toISOString(),
    ttlSec,
    data
  };
}

function fallbackEnvelope(path, ttlSec, data, fallbackReason) {
  return {
    ok: true,
    mode: "snapshot",
    fallbackReason,
    endpoint: `/openapi/v1/${path}`,
    fetchedAt: new Date().toISOString(),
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
    if (body && body.code === 0) return { hit: true, data: body.data ?? null };
  } catch {
    // Cache failures must never break proxy availability.
  }
  return { hit: false, data: null };
}

async function writeCacheData(cache, cacheKey, ttlSec, data) {
  if (!cache) return;
  const body = JSON.stringify({ code: 0, message: "success", data });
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

async function writeKvLastGood(env, path, data) {
  const kv = env && env.SOSO_CACHE;
  if (!kv || typeof kv.put !== "function") return;
  await kv.put(kvKey(path), JSON.stringify({ endpoint: `/openapi/v1/${path}`, data, storedAt: new Date().toISOString() }));
}

async function readKvLastGood(env, path) {
  const kv = env && env.SOSO_CACHE;
  if (!kv || typeof kv.get !== "function") return { hit: false, data: null };
  try {
    let value;
    try {
      value = await kv.get(kvKey(path), { type: "json" });
    } catch {
      value = await kv.get(kvKey(path));
    }
    if (typeof value === "string") value = JSON.parse(value);
    if (value && typeof value === "object" && Object.prototype.hasOwnProperty.call(value, "data")) {
      return { hit: true, data: value.data };
    }
    if (value !== null && value !== undefined) return { hit: true, data: value };
  } catch {
    // Last-good storage is an availability enhancement, never a hard dependency.
  }
  return { hit: false, data: null };
}

async function fetchUpstream(upstreamUrl, apiKey) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    return await fetch(upstreamUrl, {
      method: "GET",
      headers: {
        accept: "application/json",
        "x-soso-api-key": apiKey
      },
      signal: controller.signal
    });
  } finally {
    clearTimeout(timeout);
  }
}

function responseHeaders(mode, ttlSec, usingServerKey) {
  return {
    "x-sosodesk-mode": mode,
    "cache-control": usingServerKey && mode !== "snapshot" ? `public, max-age=${ttlSec}` : "no-store"
  };
}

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
  const apiKey = byokKey || serverKey;
  const usingServerKey = !byokKey && Boolean(serverKey);
  const cacheKey = upstreamUrl;
  const cache = usingServerKey ? getDefaultCache() : null;

  if (!apiKey) {
    const kvFallback = await readKvLastGood(env, path);
    const data = kvFallback.hit ? kvFallback.data : getSosoSnapshotData(path);
    return jsonResponse(200, fallbackEnvelope(path, endpoint.ttlSec, data, "missing_key"), responseHeaders("snapshot", endpoint.ttlSec, usingServerKey));
  }

  if (cache) {
    const cached = await readCacheData(cache, cacheKey);
    if (cached.hit) {
      return jsonResponse(200, liveEnvelope(path, endpoint.ttlSec, cached.data, "cached"), responseHeaders("cached", endpoint.ttlSec, usingServerKey));
    }
  }

  try {
    const upstream = await fetchUpstream(upstreamUrl, apiKey);
    if (!upstream.ok) throw new Error(`upstream_status_${upstream.status}`);
    const body = await upstream.json();
    if (!body || body.code !== 0) throw new Error("upstream_nonzero_code");

    if (cache) schedule(waitUntil, writeCacheData(cache, cacheKey, endpoint.ttlSec, body.data));
    if (usingServerKey && env.SOSO_CACHE) schedule(waitUntil, writeKvLastGood(env, path, body.data));

    return jsonResponse(200, liveEnvelope(path, endpoint.ttlSec, body.data, "live"), responseHeaders("live", endpoint.ttlSec, usingServerKey));
  } catch {
    const kvFallback = usingServerKey ? await readKvLastGood(env, path) : { hit: false, data: null };
    const data = kvFallback.hit ? kvFallback.data : getSosoSnapshotData(path);
    return jsonResponse(200, fallbackEnvelope(path, endpoint.ttlSec, data, "upstream_error"), responseHeaders("snapshot", endpoint.ttlSec, usingServerKey));
  }
}

export async function onRequest(context) {
  const env = context && context.env ? context.env : {};
  const waitUntil = context && typeof context.waitUntil === "function"
    ? (promise) => context.waitUntil(promise)
    : undefined;
  return handleSosoRequest(context.request, env, waitUntil);
}
