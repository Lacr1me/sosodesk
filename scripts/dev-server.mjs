#!/usr/bin/env node
/**
 * SoSoDesk — Local Zero-Dependency Development Server
 *
 * Purpose:
 * - Serves `public/` over HTTP (required because ES modules and `/api/soso/*`
 *   cannot run over `file://`).
 * - Routes `/api/health` and `/api/soso/*` through the exact same Web-API
 *   handlers deployed on Cloudflare Pages Functions (`functions/api/*`).
 * - Automatically reads `.dev.vars` (gitignored) at startup so developers can
 *   test live SoSoValue API keys locally without `wrangler` or `npm install`.
 *
 * Usage:
 *   PORT=8788 node scripts/dev-server.mjs
 */

import http from "node:http";
import { readFile, realpath, stat } from "node:fs/promises";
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
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2"
});

/** Minimal `.env` / `.dev.vars` parser supporting optional single/double quotes and `#` comments. */
function parseDevVars(text) {
  const vars = Object.create(null);
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const equalsAt = line.indexOf("=");
    if (equalsAt <= 0) continue;
    const key = line.slice(0, equalsAt).trim();
    let value = line.slice(equalsAt + 1).trim();
    const quoted = /^(["'])(.*?)\1\s*(?:#.*)?$/.exec(value);
    value = quoted ? quoted[2] : value.replace(/\s+#.*$/, "").trimEnd();
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) vars[key] = value;
  }
  return { ...vars };
}

/** Loads local `.dev.vars` if present; returns `{}` silently when absent. */
export async function loadDevVars(rootDir = PROJECT_ROOT) {
  try {
    return parseDevVars(await readFile(path.join(rootDir, ".dev.vars"), "utf8"));
  } catch {
    return {};
  }
}

/** Bridges Node's `http.IncomingMessage` headers into Fetch API `Headers`. */
function nodeHeadersToWeb(headers) {
  const webHeaders = new Headers();
  for (const [key, value] of Object.entries(headers || {})) {
    if (value === undefined) continue;
    webHeaders.set(key, Array.isArray(value) ? value.join(",") : String(value));
  }
  return webHeaders;
}

/** Preserve the wire path. Constructing a WHATWG Request here loses dot segments
 * before the shared proxy has a chance to reject them. Neither handler needs a body. */
function toHandlerRequest(req, port) {
  return { url: `http://localhost:${port}${req.url}`, method: req.method, headers: nodeHeadersToWeb(req.headers) };
}

/** Streams a Fetch API `Response` back over Node's `http.ServerResponse`. */
async function sendWebResponse(res, webResponse) {
  const headers = {};
  webResponse.headers.forEach((value, key) => {
    headers[key] = value;
  });
  const body = Buffer.from(await webResponse.arrayBuffer());
  res.writeHead(webResponse.status, headers);
  res.end(body);
}

/**
 * Resolves a request pathname inside `PUBLIC_ROOT` while preventing directory
 * traversal (`..`, null bytes, or prefix escapes outside `public/`).
 */
function safeStaticPath(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  // Reject alternate separators, device/stream names, and second-pass escapes.
  if (!decoded.startsWith("/") || /%2f/i.test(pathname) ||
      /[%\\:\x00-\x1f\x7f#]/.test(decoded) || decoded.includes("//") ||
      decoded.split("/").some((part) => part.startsWith(".") || /[. ]$/.test(part) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) return null;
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
    // Lexical containment alone does not constrain symlinks or Windows junctions.
    const [root, file] = await Promise.all([realpath(PUBLIC_ROOT), realpath(filePath)]);
    const relative = path.relative(root, file);
    if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      res.writeHead(403, { "content-type": "application/json;charset=utf-8" });
      res.end(JSON.stringify({ ok: false, error: "Forbidden" }));
      return;
    }
    const fileStat = await stat(file);
    if (!fileStat.isFile()) throw new Error("not_file");
    const body = req.method === "HEAD" ? null : await readFile(file);
    const type = MIME_TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream";
    res.writeHead(200, {
      "content-type": type,
      "content-length": body?.length ?? fileStat.size,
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
      res.setHeader("cache-control", "no-store");
      res.setHeader("x-content-type-options", "nosniff");
      const rawPath = String(req.url || "/").split("?")[0];
      if (rawPath === "/api/health") {
        const webRequest = toHandlerRequest(req, port);
        return await sendWebResponse(res, await handleHealthRequest(webRequest, env));
      }
      if (rawPath === "/api/soso" || rawPath.startsWith("/api/soso/")) {
        const webRequest = toHandlerRequest(req, port);
        return await sendWebResponse(res, await handleSosoRequest(webRequest, env));
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { "content-type": "application/json;charset=utf-8", allow: "GET, HEAD" });
        res.end(JSON.stringify({ ok: false, error: "Method not allowed" }));
        return;
      }
      return await serveStatic(req, res, rawPath);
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
  server.listen(port, "127.0.0.1", () => {
    console.log(`SoSoDesk dev server listening on http://localhost:${port}`);
  });
}

const invokedAs = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedAs && path.relative(invokedAs, fileURLToPath(import.meta.url)) === "") {
  main();
}
