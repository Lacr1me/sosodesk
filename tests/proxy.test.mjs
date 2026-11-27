import test, { afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { handleSosoRequest, SOSO_ENDPOINTS, onRequest as proxyRoute } from "../functions/api/soso/[[path]].js";
import { handleHealthRequest, onRequest as healthRoute } from "../functions/api/health.js";
import { getSosoSnapshotData, SOSO_SNAPSHOT_GENERATED_AT } from "../functions/_lib/soso-snapshot.js";
import { createDevServer } from "../scripts/dev-server.mjs";

const SECRET = "soso_secret_test_12345";
const originalFetch = globalThis.fetch;
const originalCaches = globalThis.caches;

beforeEach(() => {
  globalThis.fetch = async () => { throw new Error("No external transport in tests"); };
});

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

test("raw request targets are checked before any normalization or credential access", async () => {
  const forbidden = ["unused/../indices", "x/%2e%2e/indices", "news%2fpick", "news\\pick",
    "news//pick", "indices\0", "indices%00", "indi%63es", "indices/%252f/constituents"];
  const env = { get SOSO_API_KEY() { assert.fail("credential accessed before route validation"); } };
  for (const path of forbidden) {
    const response = await handleSosoRequest({ method: "GET", url: `https://desk.test/api/soso/${path}` }, env);
    assert.equal(response.status, 403, JSON.stringify(path));
    assert.deepEqual(await response.json(), { ok: false, error: "Endpoint not in allowlist" });
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
  const denied = await proxyRoute({ request: { method: "HEAD" }, env });
  assert.equal(denied.status, 405);
  assert.equal(denied.headers.get("allow"), "GET");
  assert.equal(denied.headers.get("x-sosodesk-mode"), "snapshot");
});

test("each route exposes exactly its query schema and freezes its policy", async () => {
  const cases = [
    ["etfs/summary-history", ["symbol", "country_code", "limit", "start_date", "end_date"]],
    ["indices", []], ["indices/II/market-snapshot", []], ["indices/I_2-3/constituents", []],
    ["news/pick", ["page", "page_size", "language", "category"]], ["news/hot", ["page", "page_size", "language"]],
    ["macro/events", []], ["macro/fomc-probabilities", []]
  ];
  const params = new URLSearchParams([...new Set(cases.flatMap(([, names]) => names).concat("unknown"))].map((name) => [name, "1"]));
  const calls = [];
  globalThis.fetch = async (url) => { calls.push(new URL(url)); return upstreamSuccess([]); };
  assert.ok(Object.isFrozen(SOSO_ENDPOINTS));
  for (const [i, [path, fields]] of cases.entries()) {
    assert.ok(Object.isFrozen(SOSO_ENDPOINTS[i]) && Object.isFrozen(SOSO_ENDPOINTS[i].queryAllowlist));
    assert.deepEqual(SOSO_ENDPOINTS[i].queryAllowlist, fields);
    const response = await handleSosoRequest(new Request(`https://desk.test/api/soso/${path}?${params}`), { SOSO_API_KEY: SECRET });
    assert.equal(response.headers.get("x-sosodesk-mode"), "live");
    assert.deepEqual([...calls[i].searchParams.keys()], fields);
  }
});

test("cache and KV failures neither mask live data nor prevent a bundled fallback", async () => {
  const fail = async () => { throw new Error("storage unavailable"); };
  globalThis.caches = { default: { match: fail, put: fail } };
  const env = { SOSO_API_KEY: SECRET, SOSO_CACHE: { get: fail, put: fail } };
  const work = [];
  const req = new Request("https://desk.test/api/soso/indices");
  globalThis.fetch = async () => upstreamSuccess(["live"]);
  assert.deepEqual((await (await handleSosoRequest(req, env, (p) => work.push(p))).json()).data, ["live"]);
  assert.equal(work.length, 2);
  await Promise.all(work);
  globalThis.fetch = fail;
  const response = await handleSosoRequest(req, env);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual((await response.json()).data, getSosoSnapshotData("indices"));
});

test("health and bundled data expose only the frozen public contract", async () => {
  const request = new Request("https://desk.test/api/health", { headers: { "x-soso-api-key": SECRET } });
  const response = await healthRoute({ request });
  const body = JSON.parse(await assertSecretAbsent(response));
  assert.deepEqual(Object.keys(body).sort(), ["allowlistCount", "ok", "sosoConfigured", "sosoMode", "timestamp"]);
  assert.equal(body.sosoConfigured, true);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  const rejected = await handleHealthRequest(new Request(request.url, { method: "POST" }));
  assert.equal(rejected.status, 405);
  assert.equal(rejected.headers.get("allow"), "GET");
  assert.deepEqual(await rejected.json(), { ok: false, error: "Method not allowed" });
  const data = getSosoSnapshotData("///openapi/v1/indices/SSIMAG7/constituents");
  assert.equal(data, getSosoSnapshotData("indices/ssimag7/constituents"));
  assert.ok(Object.isFrozen(data[0]));
  assert.equal(getSosoSnapshotData("__proto__"), null);
});

test("BYOK and missing-key traffic never probe shared cache or KV, even on failures", async () => {
  let storageReads = 0;
  globalThis.caches = { get default() { storageReads++; return null; } };
  const env = { get SOSO_CACHE() { storageReads++; return null; } };
  const url = "https://desk.test/api/soso/macro/events";
  const noKey = await handleSosoRequest(new Request(url), env);
  assert.equal((await noKey.json()).fallbackReason, "missing_key");
  env.SOSO_API_KEY = SECRET;
  const key = "tenant-credential-45239";
  const request = new Request(url, { headers: { "x-soso-api-key": key } });
  for (const echoed of [key, SECRET]) {
    let options;
    globalThis.fetch = async (_, init) => {
      options = init;
      return upstreamSuccess({ rows: [{ credential: echoed }] });
    };
    const fallback = await handleSosoRequest(request, env);
    assert.equal(options.headers["x-soso-api-key"], key);
    assert.equal(options.redirect, "manual");
    const text = await assertSecretAbsent(fallback);
    assert.ok(!text.includes(key));
    assert.equal(JSON.parse(text).fallbackReason, "upstream_error");
    assert.equal(JSON.parse(text).fetchedAt, SOSO_SNAPSHOT_GENERATED_AT);
    assert.equal(fallback.headers.get("cache-control"), "no-store");
  }
  assert.equal(storageReads, 0);
});

test("concurrent cold requests keep filtered upstream URLs and BYOK storage isolated", async () => {
  const issued = [];
  let release;
  const barrier = new Promise((resolve) => { release = resolve; });
  globalThis.fetch = async (url, init) => {
    const sequence = issued.push([String(url), init.headers["x-soso-api-key"]]);
    await barrier;
    return upstreamSuccess({ sequence });
  };
  const writes = [];
  const persisted = [];
  const env = { SOSO_API_KEY: SECRET, SOSO_CACHE: { put: async (...args) => persisted.push(args) } };
  const base = "https://desk.test/api/soso/news/pick?";
  const read = (query, byok) => handleSosoRequest(new Request(base + query, {
    headers: byok ? { "x-soso-api-key": byok } : {}
  }), env, { waitUntil: (promise) => writes.push(promise) });
  const responses = Promise.all([
    read("page=1&language=en"), read("language=en&bad=evil&page=1"), read("page=2"),
    read("page=1&language=en", "tenant-secret"), read("page=1&language=en", "tenant-secret")
  ]);
  await new Promise((resolve) => setImmediate(resolve));
  release();
  const list = await responses;
  const bodies = await Promise.all(list.map((r) => r.json()));
  assert.equal(issued.length, 5);
  assert.deepEqual(issued[bodies[0].data.sequence - 1], issued[bodies[1].data.sequence - 1]);
  assert.equal(new Set(bodies.map((b) => b.data.sequence)).size, 5);
  assert.equal(list[3].headers.get("cache-control"), "no-store");
  await Promise.all(writes);
  assert.equal(persisted.length, 3);
  for (const [key, value] of persisted) {
    assert.equal(key, "last-good:news/pick");
    assert.ok(!value.includes(SECRET) && !value.includes("tenant-secret"));
  }
  await read("page=1&language=en");
  assert.equal(issued.length, 6);
});

test("B-1: disconnecting one cold Pages request cannot cancel or stall its overlapping peer", { timeout: 2000 }, async () => {
  const client = new AbortController();
  const upstream = [];
  globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
  globalThis.fetch = (_, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    upstream.push({ signal, resolve });
  });
  const url = "https://desk.test/api/soso/indices";
  const env = { SOSO_API_KEY: SECRET };
  const run = (signal) => proxyRoute({ request: new Request(url, { signal }), env, waitUntil() {} });
  const a = run(client.signal);
  await new Promise((resolve) => setImmediate(resolve));
  const b = run();
  await new Promise((resolve) => setImmediate(resolve));
  client.abort();
  assert.equal(upstream.length, 2, "each cold request owns its fetch");
  assert.equal(upstream[0].signal.aborted, true);
  assert.equal(upstream[1].signal.aborted, false);
  upstream[1].resolve(upstreamSuccess(["peer"]));
  const peer = await (await b).json();
  assert.equal(peer.ok, true);
  assert.equal(peer.mode, "live");
  assert.deepEqual(peer.data, ["peer"]);
  assert.equal((await (await a).json()).fallbackReason, "upstream_error");
});

test("B-1 workerd integration: abort the first HTTP client while two cold origin reads overlap", async (t) => {
  let Miniflare;
  try {
    ({ Miniflare } = await import("miniflare"));
  } catch (err) {
    if (err.code !== "ERR_MODULE_NOT_FOUND" || !err.message.includes("Cannot find package 'miniflare'")) throw err;
    return t.skip("Miniflare not installed; the Pages handler unit test still runs");
  }
  function latch() {
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    return { promise, resolve };
  }
  const root = fileURLToPath(new URL("../", import.meta.url));
  const modules = await Promise.all(["functions/api/soso/[[path]].js", "functions/_lib/soso-snapshot.js"].map(async (name) => ({
    type: "ESModule", path: join(root, name), contents: await readFile(join(root, name), "utf8")
  })));
  const entered = [latch(), latch()], reply = [latch(), latch()];
  let reads = 0;
  const mf = new Miniflare({
    host: "127.0.0.1", port: 0, compatibilityDate: "2025-06-30", modulesRoot: root,
    modules: [{
      type: "ESModule", path: join(root, "pages-unit-entry.mjs"),
      contents: `import { onRequest } from "./functions/api/soso/[[path]].js";
        export default { fetch(request, env, ctx) { return onRequest({ request, env, waitUntil: p => ctx.waitUntil(p) }); } };`
    }, ...modules],
    bindings: { SOSO_API_KEY: SECRET },
    outboundService: async () => {
      const id = reads++;
      entered[id].resolve();
      await reply[id].promise;
      return upstreamSuccess([id]);
    }
  });
  const a = new AbortController(), b = new AbortController();
  let timer;
  try {
    const url = new URL("/api/soso/indices", await mf.ready);
    const overlap = async () => {
      const disconnected = originalFetch(url, { signal: a.signal }).then(() => false, (err) => err.name === "AbortError");
      await entered[0].promise;
      const peer = originalFetch(url, { signal: b.signal }).then((r) => r.json());
      await Promise.race([entered[1].promise, peer.then(() => assert.fail("peer completed without its own read"))]);
      a.abort();
      assert.equal(await disconnected, true);
      reply[1].resolve(); // A's origin stays blocked until teardown.
      const envelope = await peer;
      assert.equal(envelope.mode, "live");
      assert.deepEqual(envelope.data, [1]);
    };
    await Promise.race([overlap(), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("peer missed its deadline")), 7000);
    })]);
  } finally {
    clearTimeout(timer);
    a.abort();
    b.abort();
    for (const gate of reply) gate.resolve();
    await mf.dispose();
  }
});

test("B-10: missing-key, server-error and BYOK-error snapshots honor ETF and news filters", async () => {
  globalThis.fetch = async () => new Response(null, { status: 503 });
  for (const [env, headers, reason] of [
    [{}, {}, "missing_key"],
    [{ SOSO_API_KEY: SECRET }, {}, "upstream_error"],
    [{}, { "x-soso-api-key": SECRET }, "upstream_error"]
  ]) {
    async function read(resource) {
      const res = await proxyRoute({ env, request: new Request(`https://desk.test/api/soso/${resource}`, { headers }) });
      const body = await res.json();
      assert.equal(body.mode, "snapshot");
      assert.equal(body.fallbackReason, reason);
      return body.data;
    }
    const etf = "etfs/summary-history?";
    for (const query of ["symbol=ETH", "country_code=HK", "start_date=2025-01-01&end_date=2025-01-31", "limit=0"]) {
      assert.deepEqual(await read(etf + query), [], query);
    }
    const sessions = await read(etf + "symbol=BTC&country_code=US&start_date=2026-11-20&end_date=2026-11-24&limit=2");
    assert.deepEqual(sessions.map((r) => r.date), ["2026-11-24", "2026-11-23"]);
    assert.deepEqual((await read(etf + "start_date=2026-11-20&end_date=2026-11-20")).map((r) => r.date), ["2026-11-20"]);
    for (const feed of ["news/pick", "news/hot"]) {
      const captured = getSosoSnapshotData(feed).list;
      const page = await read(`${feed}?page=2&page_size=1&language=en`);
      assert.deepEqual(page, { page: 2, page_size: 1, total: captured.length, list: [captured[1]] });
      for (const query of ["page=200", "language=zh", "category=999"]) {
        assert.deepEqual((await read(`${feed}?${query}`)).list, [], `${feed}: ${query}`);
      }
    }
    const macro = await read("news/pick?page_size=1&category=3");
    assert.equal(macro.total, 1);
    assert.deepEqual(macro.list.map((r) => r.category), [3]);
  }
});

test("edge writes become independent cached envelopes; KV never substitutes another query variant", async () => {
  const rows = new Map();
  const kv = new Map();
  const pending = [];
  const env = { SOSO_API_KEY: SECRET, SOSO_CACHE: { put: (k, v) => kv.set(k, v), get: (k) => kv.get(k) } };
  globalThis.caches = { default: { match: (url) => rows.get(url)?.clone(), put: (url, res) => rows.set(url, res) } };
  const read = (symbol) => proxyRoute({ request: new Request(`https://desk.test/api/soso/etfs/summary-history?symbol=${symbol}`),
    env, waitUntil(promise) { pending.push(promise); } });
  globalThis.fetch = async () => upstreamSuccess({ symbol: "BTC" });
  const live = await (await read("BTC")).json();
  await Promise.all(pending);
  assert.equal(rows.size, 1);
  assert.equal([...rows.values()][0].headers.get("cache-control"), "public, max-age=300");
  globalThis.fetch = async () => { throw new Error(SECRET); };
  assert.deepEqual(await (await read("BTC")).json(), { ...live, mode: "cached" });
  rows.clear();
  assert.deepEqual(await (await read("BTC")).json(), { ...live, mode: "snapshot", fallbackReason: "upstream_error" });
  const other = await (await read("ETH")).json();
  assert.notDeepEqual(other.data, live.data);
  assert.equal(other.fetchedAt, SOSO_SNAPSHOT_GENERATED_AT);
});

test("the eight-second deadline includes JSON body consumption; a timed-out flight is retryable", async (t) => {
  let expire;
  const token = {};
  const nativeTimer = globalThis.setTimeout;
  const nativeClear = globalThis.clearTimeout;
  t.mock.method(globalThis, "setTimeout", (callback, delay, ...args) => {
    if (delay !== 8000) return nativeTimer(callback, delay, ...args);
    expire = callback;
    return token;
  });
  t.mock.method(globalThis, "clearTimeout", (id) => {
    if (id === token) expire = null;
    else nativeClear(id);
  });
  let bodyWasTimed = false;
  globalThis.fetch = async (_, { signal }) => ({
    ok: true,
    json: () => new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(new Error(SECRET)), { once: true });
      bodyWasTimed = typeof expire === "function";
      if (bodyWasTimed) expire();
      else reject(new Error("No deadline during body consumption"));
    })
  });
  const req = new Request("https://desk.test/api/soso/indices");
  const env = { SOSO_API_KEY: SECRET };
  const body = await (await handleSosoRequest(req, env)).json();
  assert.equal(body.fallbackReason, "upstream_error");
  assert.equal(bodyWasTimed, true);
  assert.equal(expire, null);
  globalThis.fetch = async () => upstreamSuccess(["recovered"]);
  assert.deepEqual((await (await handleSosoRequest(req, env)).json()).data, ["recovered"]);
});

test("loopback server preserves raw targets, API parity, HEAD semantics and static headers", async (t) => {
  const server = createDevServer({ env: {} });
  const ready = once(server, "listening");
  server.listen(0, "127.0.0.1");
  await ready;
  t.after(() => new Promise((resolve) => server.close(resolve)));
  function local(path, method = "GET") {
    return new Promise((resolve, reject) => {
      const req = httpRequest({ hostname: "127.0.0.1", port: server.address().port, method, path, agent: false }, (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("error", reject);
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString() }));
      });
      req.on("error", reject);
      req.end();
    });
  }
  for (const path of ["/folder/../index.html", "/a/%2e%2e/index.html", "/dir%5cfile", "/%00", "//escape",
    "/api/soso/nope/%2e%2e/indices", "/api/soso/news\\pick"]) {
    assert.equal((await local(path)).status, 403, path);
  }
  const get = await local("/");
  const head = await local("/", "HEAD");
  assert.equal(get.status, 200);
  assert.match(get.headers["content-type"], /text\/html/);
  assert.equal(get.headers["cache-control"], "no-store");
  assert.equal(get.headers["x-content-type-options"], "nosniff");
  assert.equal(head.status, 200);
  assert.equal(head.text, "");
  assert.equal(head.headers["content-length"], String(Buffer.byteLength(get.text)));
  const post = await local("/", "POST");
  assert.equal(post.status, 405);
  assert.equal(post.headers.allow, "GET, HEAD");
  assert.equal((await local("/api/health", "HEAD")).status, 405);
  assert.equal(JSON.parse((await local("/api/health")).text).sosoMode, "snapshot");
  assert.equal((await local("/api/soso")).status, 403);
  const api = await local("/api/soso/indices");
  assert.equal(api.headers["x-sosodesk-mode"], "snapshot");
  assert.deepEqual(JSON.parse(api.text).data, getSosoSnapshotData("indices"));
});
