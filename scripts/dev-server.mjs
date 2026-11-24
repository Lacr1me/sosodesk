#!/usr/bin/env node
/**
 * SoSoDesk — local zero-dependency development server.
 * Serves public/ and routes /api/health plus /api/soso/* through the exact same
 * handler implementations used by Cloudflare Pages Functions.
 */

import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { handleHealthRequest } from "../functions/api/health.js";
import { handleSosoRequest } from "../functions/api/soso/[[path]].js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, "..");
export const PUBLIC_ROOT = path.join(PROJECT_ROOT, "public");

export const MIME_TYPES = Object.freeze({
  ".html": "text/html;charset=utf-8",
  ".css": "text/css;charset=utf-8",
  ".js": "text/javascript;charset=utf-8",
  ".mjs": "text/javascript;charset=utf-8",
  ".json": "application/json;charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png"
});

function parseDevVars(text) {
  const vars = {};
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const equalsAt = line.indexOf("=");
    if (equalsAt <= 0) continue;
    const key = line.slice(0, equalsAt).trim();
    let value = line.slice(equalsAt + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) vars[key] = value;
  }
  return vars;
}

export async function loadDevVars(rootDir = PROJECT_ROOT) {
  try {
    return parseDevVars(await readFile(path.join(rootDir, ".dev.vars"), "utf8"));
  } catch {
    return {};
  }
}

function nodeHeadersToWeb(headers) {
  const webHeaders = new Headers();
  for (const [key, value] of Object.entries(headers || {})) {
    if (value === undefined) continue;
    webHeaders.set(key, Array.isArray(value) ? value.join(",") : String(value));
  }
  return webHeaders;
}

function toWebRequest(req, port) {
  const host = req.headers.host || `localhost:${port}`;
  const url = new URL(req.url || "/", `http://${host}`);
  return new Request(url, {
    method: req.method || "GET",
    headers: nodeHeadersToWeb(req.headers)
  });
}

async function sendWebResponse(res, webResponse) {
  const headers = {};
  webResponse.headers.forEach((value, key) => {
    headers[key] = value;
  });
  const body = Buffer.from(await webResponse.arrayBuffer());
  res.writeHead(webResponse.status, headers);
  res.end(body);
}

function safeStaticPath(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  const requestPath = decoded === "/" ? "/index.html" : decoded;
  const withoutLeadingSlash = requestPath.replace(/^\/+/, "");
  const resolved = path.resolve(PUBLIC_ROOT, withoutLeadingSlash);
  const rootWithSep = path.resolve(PUBLIC_ROOT) + path.sep;
  if (resolved !== path.resolve(PUBLIC_ROOT) && !resolved.startsWith(rootWithSep)) return null;
  return resolved;
}

async function serveStatic(req, res, pathname) {
  const filePath = safeStaticPath(pathname);
  if (!filePath) {
    res.writeHead(403, { "content-type": "application/json;charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: "Forbidden" }));
    return;
  }

  try {
    const fileStat = await stat(filePath);
    if (!fileStat.isFile()) throw new Error("not_file");
    const body = await readFile(filePath);
    const type = MIME_TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream";
    res.writeHead(200, {
      "content-type": type,
      "content-length": body.length,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    });
    res.end(req.method === "HEAD" ? undefined : body);
  } catch {
    res.writeHead(404, { "content-type": "application/json;charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: "Not found" }));
  }
}

export function createDevServer({ port = Number(process.env.PORT) || 8788, env = process.env } = {}) {
  return http.createServer(async (req, res) => {
    try {
      const rawPath = String(req.url || "/").split("?")[0];
      const pathname = new URL(req.url || "/", `http://${req.headers.host || `localhost:${port}`}`).pathname;
      if (pathname === "/api/health" || rawPath === "/api/health") {
        const webRequest = toWebRequest(req, port);
        return await sendWebResponse(res, await handleHealthRequest(webRequest, env));
      }
      if (rawPath === "/api/soso" || rawPath.startsWith("/api/soso/")) {
        const webRequest = toWebRequest(req, port);
        return await sendWebResponse(res, await handleSosoRequest(webRequest, env));
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { "content-type": "application/json;charset=utf-8", allow: "GET, HEAD" });
        res.end(JSON.stringify({ ok: false, error: "Method not allowed" }));
        return;
      }
      return await serveStatic(req, res, pathname);
    } catch {
      res.writeHead(500, { "content-type": "application/json;charset=utf-8" });
      res.end(JSON.stringify({ ok: false, error: "Internal server error" }));
    }
  });
}

async function main() {
  const port = Number(process.env.PORT) || 8788;
  const devVars = await loadDevVars(PROJECT_ROOT);
  const env = { ...devVars, ...process.env };
  const server = createDevServer({ port, env });
  server.listen(port, () => {
    console.log(`SoSoDesk dev server listening on http://localhost:${port}`);
  });
}

const invokedAs = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedAs === fileURLToPath(import.meta.url)) {
  main();
}
