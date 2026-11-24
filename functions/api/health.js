/**
 * SoSoDesk — health endpoint shared by Cloudflare Pages Functions and the local
 * zero-dependency development server. It reports configuration booleans only and
 * never returns or logs any portion of an API key.
 */

import { SOSO_ALLOWLIST_COUNT } from "./soso/[[path]].js";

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

export async function handleHealthRequest(request, env = {}) {
  if (request.method !== "GET") {
    return jsonResponse(405, { ok: false, error: "Method not allowed" }, { allow: "GET" });
  }

  const serverConfigured = typeof env.SOSO_API_KEY === "string" && env.SOSO_API_KEY.trim().length > 0;
  const byokConfigured = Boolean((request.headers.get("x-soso-api-key") || "").trim());
  const configured = serverConfigured || byokConfigured;

  return jsonResponse(200, {
    ok: true,
    sosoConfigured: configured,
    sosoMode: configured ? "live" : "snapshot",
    allowlistCount: SOSO_ALLOWLIST_COUNT,
    timestamp: new Date().toISOString()
  });
}

export async function onRequest(context) {
  return handleHealthRequest(context.request, context && context.env ? context.env : {});
}
