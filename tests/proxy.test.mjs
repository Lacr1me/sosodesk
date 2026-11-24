import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { handleSosoRequest, SOSO_ENDPOINTS } from "../functions/api/soso/[[path]].js";
import { handleHealthRequest } from "../functions/api/health.js";

const SECRET = "soso_secret_test_12345";
const originalFetch = globalThis.fetch;
const originalCaches = globalThis.caches;

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalCaches === undefined) delete globalThis.caches;
  else globalThis.caches = originalCaches;
});

function upstreamSuccess(data = { ok: true }) {
  return new Response(JSON.stringify({ code: 0, message: "success", data }), {
    status: 200,
    headers: { "content-type": "application/json" }
  });
}

async function assertSecretAbsent(response) {
  const text = await response.clone().text();
  assert.equal(text.includes(SECRET), false);
  for (const [name, value] of response.headers.entries()) {
    assert.equal(name.toLowerCase().includes("api-key"), false);
    assert.equal(value.includes(SECRET), false);
  }
  return text;
}

test("proxy passes allowlisted GET upstream with filtered query and never echoes server key", async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return upstreamSuccess({ rows: 14 });
  };

  const request = new Request("http://localhost/api/soso/etfs/summary-history?evil=1&symbol=BTC&country_code=US&limit=14&start_date=2026-11-01&end_date=2026-11-25&debug=true");
  const response = await handleSosoRequest(request, { SOSO_API_KEY: SECRET });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-sosodesk-mode"), "live");
  const body = JSON.parse(await response.text());
  assert.equal(body.ok, true);
  assert.equal(body.mode, "live");
  assert.equal(body.endpoint, "/openapi/v1/etfs/summary-history");
  assert.equal(body.ttlSec, 300);
  assert.deepEqual(body.data, { rows: 14 });

  assert.equal(calls.length, 1);
  const upstreamUrl = new URL(calls[0].url);
  assert.equal(upstreamUrl.origin + upstreamUrl.pathname, "https://openapi.sosovalue.com/openapi/v1/etfs/summary-history");
  assert.equal(upstreamUrl.searchParams.get("symbol"), "BTC");
  assert.equal(upstreamUrl.searchParams.get("country_code"), "US");
  assert.equal(upstreamUrl.searchParams.get("limit"), "14");
  assert.equal(upstreamUrl.searchParams.get("evil"), null);
  assert.equal(upstreamUrl.searchParams.get("debug"), null);
  assert.equal(calls[0].init.headers["x-soso-api-key"], SECRET);

  const safeText = JSON.stringify(body) + JSON.stringify([...response.headers.entries()]);
  assert.equal(safeText.includes(SECRET), false);
});

test("proxy strips every query parameter on endpoints with no query allowlist", async () => {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return upstreamSuccess(["ssimag7"]);
  };
  const response = await handleSosoRequest(new Request("http://localhost/api/soso/indices?symbol=BTC&page=99"), { SOSO_API_KEY: SECRET });
  assert.equal(response.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0], "https://openapi.sosovalue.com/openapi/v1/indices");
});

test("proxy rejects traversal, encoded traversal, double slashes, and non-allowlisted endpoints with 403", async () => {
  const forbiddenPaths = [
    "/api/soso/../../etc/passwd",
    "/api/soso/%2e%2e/%2e%2e/etc/passwd",
    "/api/soso//etfs/summary-history",
    "/api/soso/currencies",
    "/api/soso/indices/ssimag7/market-snapshot/extra",
    "/api/soso/news/pick/../../secret"
  ];
  for (const path of forbiddenPaths) {
    const response = await handleSosoRequest(new Request(`http://localhost${path}`), {});
    assert.equal(response.status, 403, path);
    const body = await response.json();
    assert.deepEqual(body, { ok: false, error: "Endpoint not in allowlist" });
  }
});

test("proxy rejects non-GET methods with 405 before touching upstream", async () => {
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    return upstreamSuccess();
  };
  for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
    const response = await handleSosoRequest(new Request("http://localhost/api/soso/indices", { method }), { SOSO_API_KEY: SECRET });
    assert.equal(response.status, 405);
    assert.equal(response.headers.get("allow"), "GET");
    const body = await response.json();
    assert.equal(body.ok, false);
  }
  assert.equal(called, false);
});

test("proxy returns bundled snapshot fallback when no key is configured", async () => {
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    throw new Error("must not be called");
  };
  const response = await handleSosoRequest(new Request("http://localhost/api/soso/etfs/summary-history?symbol=BTC&country_code=US"), {});
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-sosodesk-mode"), "snapshot");
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.mode, "snapshot");
  assert.equal(body.fallbackReason, "missing_key");
  assert.equal(body.ttlSec, 300);
  assert.equal(Array.isArray(body.data), true);
  assert.equal(body.data.length, 14);
  assert.equal(called, false);
});

test("proxy falls back to snapshot on upstream 429/nonzero/error without leaking secret-bearing upstream text", async () => {
  globalThis.fetch = async () => new Response(`rate limited for ${SECRET}`, {
    status: 429,
    headers: { "content-type": "text/plain" }
  });
  const response = await handleSosoRequest(new Request("http://localhost/api/soso/macro/events"), { SOSO_API_KEY: SECRET });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-sosodesk-mode"), "snapshot");
  const text = await assertSecretAbsent(response);
  const body = JSON.parse(text);
  assert.equal(body.mode, "snapshot");
  assert.equal(body.fallbackReason, "upstream_error");
  assert.equal(Array.isArray(body.data), true);

  globalThis.fetch = async () => new Response(JSON.stringify({ code: 400001, message: "bad request", data: null }), {
    status: 200,
    headers: { "content-type": "application/json" }
  });
  const response2 = await handleSosoRequest(new Request("http://localhost/api/soso/indices"), { SOSO_API_KEY: SECRET });
  assert.equal((await response2.json()).fallbackReason, "upstream_error");

  globalThis.fetch = async () => {
    throw new Error(`network failure ${SECRET}`);
  };
  const response3 = await handleSosoRequest(new Request("http://localhost/api/soso/news/hot"), { SOSO_API_KEY: SECRET });
  await assertSecretAbsent(response3);
});

test("proxy prefers KV last-good data on server-key upstream failure", async () => {
  globalThis.fetch = async () => {
    throw new Error("offline");
  };
  const env = {
    SOSO_API_KEY: SECRET,
    SOSO_CACHE: {
      get: async () => ({ data: { restored: true }, storedAt: "2026-11-25T00:00:00Z" }),
      put: async () => undefined
    }
  };
  const response = await handleSosoRequest(new Request("http://localhost/api/soso/macro/fomc-probabilities"), env);
  const body = await response.json();
  assert.equal(body.mode, "snapshot");
  assert.equal(body.fallbackReason, "upstream_error");
  assert.deepEqual(body.data, { restored: true });
});

test("proxy serves Cloudflare cache hits as mode cached without upstream call", async () => {
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    return upstreamSuccess({ wrong: true });
  };
  globalThis.caches = {
    default: {
      match: async () => new Response(JSON.stringify({ code: 0, message: "success", data: { cached: true } }), {
        status: 200,
        headers: { "content-type": "application/json" }
      }),
      put: async () => undefined
    }
  };
  const response = await handleSosoRequest(new Request("http://localhost/api/soso/indices"), { SOSO_API_KEY: SECRET });
  assert.equal(response.headers.get("x-sosodesk-mode"), "cached");
  const body = await response.json();
  assert.equal(body.mode, "cached");
  assert.deepEqual(body.data, { cached: true });
  assert.equal(called, false);
});

test("proxy uses BYOK header instead of server key and does not reflect it", async () => {
  const byok = "byok_secret_test_67890";
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return upstreamSuccess({ byok: true });
  };
  const response = await handleSosoRequest(new Request("http://localhost/api/soso/news/pick?page=1&page_size=20&rogue=yes", {
    headers: { "x-soso-api-key": byok }
  }), { SOSO_API_KEY: SECRET });
  assert.equal(response.status, 200);
  assert.equal(calls[0].init.headers["x-soso-api-key"], byok);
  const text = await response.text();
  assert.equal(text.includes(byok), false);
  assert.equal(text.includes(SECRET), false);
  const url = new URL(calls[0].url);
  assert.equal(url.searchParams.get("rogue"), null);
});

test("health reports snapshot/live configuration booleans without exposing keys", async () => {
  const noKey = await handleHealthRequest(new Request("http://localhost/api/health"), {});
  const noKeyBody = await noKey.json();
  assert.equal(noKey.status, 200);
  assert.equal(noKeyBody.ok, true);
  assert.equal(noKeyBody.sosoConfigured, false);
  assert.equal(noKeyBody.sosoMode, "snapshot");
  assert.equal(noKeyBody.allowlistCount, SOSO_ENDPOINTS.length);
  assert.equal(typeof noKeyBody.timestamp, "string");

  const live = await handleHealthRequest(new Request("http://localhost/api/health"), { SOSO_API_KEY: SECRET });
  const liveText = await live.text();
  assert.equal(liveText.includes(SECRET), false);
  const liveBody = JSON.parse(liveText);
  assert.equal(liveBody.sosoConfigured, true);
  assert.equal(liveBody.sosoMode, "live");
});

test("all eight frozen allowlist regexes are present with correct TTL ordering", () => {
  assert.equal(SOSO_ENDPOINTS.length, 8);
  assert.deepEqual(SOSO_ENDPOINTS.map((item) => item.ttlSec), [300, 600, 300, 600, 120, 120, 1800, 1800]);
  assert.equal(SOSO_ENDPOINTS[0].pattern.test("etfs/summary-history"), true);
  assert.equal(SOSO_ENDPOINTS[2].pattern.test("indices/ssimag7/market-snapshot"), true);
  assert.equal(SOSO_ENDPOINTS[3].pattern.test("indices/ssimag7/constituents"), true);
  assert.equal(SOSO_ENDPOINTS[7].pattern.test("macro/fomc-probabilities"), true);
});
