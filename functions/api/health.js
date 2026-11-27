/**
 * SoSoDesk — Proxy Health Endpoint (`/api/health`)
 *
 * Shared between Cloudflare Pages Functions (`onRequest`) and the local Node.js
 * development server (`scripts/dev-server.mjs`) so both environments expose the
 * exact same contract.
 *
 * Security invariant:
 * - Reports configuration booleans (`sosoConfigured`, `sosoMode`) only.
 * - Never echoes, logs, or hashes `env.SOSO_API_KEY` or the BYOK header value.
 */

import { SOSO_ALLOWLIST_COUNT } from "./soso/[[path]].js";

/** Builds a non-cacheable CORS JSON response for health checks. */
function jsonResponse(status, payload, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: new Headers({
      "content-type": "application/json;charset=utf-8",
      "access-control-allow-origin": "*",
      "cache-control": "no-store",
      ...extraHeaders
    })
  });
}

/**
 * Environment-neutral GET handler.
 * Returns `sosoMode: "live"` if either the server Secret (`env.SOSO_API_KEY`)
 * or a caller-supplied BYOK header (`x-soso-api-key`) is non-empty; otherwise
 * returns `sosoMode: "snapshot"` to signal fallback mode to the frontend.
 */
export async function handleHealthRequest(request, env = {}) {
  if (request.method !== "GET") {
    return jsonResponse(405, { ok: false, error: "Method not allowed" }, { allow: "GET" });
  }

  const byok = request.headers.get("x-soso-api-key")?.trim();
  const configured = Boolean(byok || (typeof env.SOSO_API_KEY === "string" && env.SOSO_API_KEY.trim()));

  return jsonResponse(200, {
    ok: true,
    sosoConfigured: configured,
    sosoMode: configured ? "live" : "snapshot",
    allowlistCount: SOSO_ALLOWLIST_COUNT,
    timestamp: new Date().toISOString()
  });
}

/** Cloudflare Pages Functions entry point. */
export function onRequest({ request, env }) {
  return handleHealthRequest(request, env);
}
