#!/usr/bin/env node
// First-party TestFlight waitlist server for reflex.farm.
// Zero dependencies (Node 20+ / 22+ built-ins only). Listens on 127.0.0.1:8787 behind Caddy.

import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";

const MAX_BODY_BYTES = 16 * 1024;
const DEFAULT_RATE_LIMIT_MAX = 10;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;

function stripControlChars(value) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim();
}

export function isValidEmail(raw) {
  if (typeof raw !== "string") return false;
  const email = raw.trim().toLowerCase();
  if (email.length < 3 || email.length > 254) return false;
  if (/[\s\u0000-\u001f\u007f]/.test(email)) return false;
  const parts = email.split("@");
  if (parts.length !== 2) return false;
  const [local, domain] = parts;
  if (!local || local.length > 64 || local.startsWith(".") || local.endsWith(".") || local.includes("..")) {
    return false;
  }
  if (!domain || domain.length > 253 || domain.startsWith(".") || domain.endsWith(".") || domain.includes("..")) {
    return false;
  }
  const labels = domain.split(".");
  if (labels.length < 2) return false;
  const tld = labels[labels.length - 1];
  if (tld.length < 2 || !/^[a-z0-9-]+$/i.test(tld)) return false;
  for (const label of labels) {
    if (!label || label.length > 63 || label.startsWith("-") || label.endsWith("-") || !/^[a-z0-9-]+$/i.test(label)) {
      return false;
    }
  }
  return /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/i.test(local);
}

function sanitizeList(input, { maxItems, maxLength }) {
  const rawList = Array.isArray(input) ? input : typeof input === "string" ? [input] : [];
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    if (typeof item !== "string") continue;
    const cleaned = stripControlChars(item).slice(0, maxLength);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= maxItems) break;
  }
  return out;
}

function isDuoEntry(devices) {
  return Array.isArray(devices) && devices.some((d) => typeof d === "string" && /duo/i.test(d));
}

function safeTokenEqual(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string") return false;
  if (!provided || !expected) return false;
  const a = crypto.createHash("sha256").update(provided, "utf8").digest();
  const b = crypto.createHash("sha256").update(expected, "utf8").digest();
  const sameDigest = crypto.timingSafeEqual(a, b);
  return sameDigest && provided.length === expected.length;
}

function csvCell(value, { neutralizeFormula = false } = {}) {
  let str = String(value ?? "").replace(/[\r\n]+/g, " ").trim();
  if (neutralizeFormula && /^[=+\-@\t]/.test(str)) {
    str = "'" + str;
  }
  if (/[",]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function extractClientIp(req) {
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) {
    const first = xff.split(",")[0].trim();
    if (first) return first;
  }
  const realIp = req.headers["x-real-ip"];
  if (typeof realIp === "string" && realIp.trim()) {
    return realIp.trim();
  }
  return req.socket?.remoteAddress || "unknown";
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Length": Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    req.on("data", (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        const err = new Error("Payload too large");
        err.statusCode = 413;
        reject(err);
        req.resume();
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        const err = new Error("Empty request body");
        err.statusCode = 400;
        reject(err);
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          const err = new Error("Request body must be a JSON object");
          err.statusCode = 400;
          reject(err);
          return;
        }
        resolve(parsed);
      } catch {
        const err = new Error("Malformed JSON body");
        err.statusCode = 400;
        reject(err);
      }
    });

    req.on("error", (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

export function createWaitlistServer(options = {}) {
  const dataDir = options.dataDir ?? process.env.WAITLIST_DATA_DIR ?? "/data";
  const filePath = path.join(dataDir, "waitlist.jsonl");
  const rateLimitMax = Number(options.rateLimitMax ?? process.env.WAITLIST_RATE_LIMIT_MAX ?? DEFAULT_RATE_LIMIT_MAX);
  const rateLimitWindowMs = Number(
    options.rateLimitWindowMs ?? process.env.WAITLIST_RATE_LIMIT_WINDOW_MS ?? DEFAULT_RATE_LIMIT_WINDOW_MS
  );
  const getAdminToken = () =>
    options.adminToken !== undefined ? options.adminToken : (process.env.WAITLIST_ADMIN_TOKEN ?? "");

  fs.mkdirSync(dataDir, { recursive: true });

  /** @type {Array<{position:number,email:string,devices:string[],harnesses:string[],note:string,firstName:string,lastName:string,createdAt:string}>} */
  const entries = [];
  /** @type {Map<string, typeof entries[number]>} */
  const entriesByEmail = new Map();
  let duoCount = 0;

  if (fs.existsSync(filePath)) {
    const raw = fs.readFileSync(filePath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const rec = JSON.parse(trimmed);
        if (!rec || typeof rec.email !== "string") continue;
        const email = rec.email.trim().toLowerCase();
        if (!isValidEmail(email) || entriesByEmail.has(email)) continue;
        const devices = sanitizeList(rec.devices ?? rec.device, { maxItems: 8, maxLength: 64 });
        const harnesses = sanitizeList(rec.harnesses, { maxItems: 10, maxLength: 48 });
        const entry = {
          position: entries.length + 1,
          email,
          devices,
          harnesses,
          note: stripControlChars(rec.note).slice(0, 400),
          firstName: stripControlChars(rec.firstName).slice(0, 80),
          lastName: stripControlChars(rec.lastName).slice(0, 80),
          createdAt: typeof rec.createdAt === "string" && rec.createdAt ? rec.createdAt : new Date().toISOString(),
        };
        entries.push(entry);
        entriesByEmail.set(email, entry);
        if (isDuoEntry(devices)) duoCount += 1;
      } catch {
        // Ignore corrupted/partial trailing line gracefully.
      }
    }
  }

  /** @type {Map<string, number[]>} */
  const ipBuckets = new Map();

  function checkRateLimit(ip) {
    const now = Date.now();
    const cutoff = now - rateLimitWindowMs;
    if (ipBuckets.size > 2048) {
      for (const [key, stamps] of ipBuckets) {
        const fresh = stamps.filter((ts) => ts > cutoff);
        if (fresh.length) ipBuckets.set(key, fresh);
        else ipBuckets.delete(key);
      }
    }
    const existing = (ipBuckets.get(ip) || []).filter((ts) => ts > cutoff);
    if (existing.length >= rateLimitMax) {
      ipBuckets.set(ip, existing);
      const retryAfterSec = Math.max(1, Math.ceil((existing[0] + rateLimitWindowMs - now) / 1000));
      return { allowed: false, retryAfterSec };
    }
    existing.push(now);
    ipBuckets.set(ip, existing);
    return { allowed: true, retryAfterSec: 0 };
  }

  let writeChain = Promise.resolve();
  function enqueueWrite(task) {
    const run = writeChain.then(task, task);
    writeChain = run.catch(() => {});
    return run;
  }

  async function appendRecordAtomic(record) {
    const line = JSON.stringify(record) + "\n";
    const fh = await fsp.open(filePath, "a", 0o600);
    try {
      await fh.writeFile(line, "utf8");
      await fh.sync();
    } finally {
      await fh.close();
    }
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const { pathname, searchParams } = url;
      const method = (req.method || "GET").toUpperCase();

      if (pathname === "/api/health") {
        if (method !== "GET" && method !== "HEAD") {
          return sendJson(res, 405, { ok: false, error: "Method not allowed" }, { Allow: "GET, HEAD" });
        }
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === "/api/waitlist/stats") {
        if (method !== "GET" && method !== "HEAD") {
          return sendJson(res, 405, { ok: false, error: "Method not allowed" }, { Allow: "GET, HEAD" });
        }
        return sendJson(res, 200, { count: entries.length, duoCount, ok: true });
      }

      if (pathname === "/api/waitlist/export") {
        if (method !== "GET") {
          return sendJson(res, 405, { ok: false, error: "Method not allowed" }, { Allow: "GET" });
        }
        const expectedToken = getAdminToken();
        if (!expectedToken) {
          return sendJson(res, 503, { ok: false, error: "Export not configured" });
        }
        const auth = req.headers.authorization || "";
        const match = /^Bearer\s+(.+)$/i.exec(auth);
        const providedToken = match ? match[1].trim() : "";
        if (!safeTokenEqual(providedToken, expectedToken)) {
          return sendJson(res, 401, { ok: false, error: "Unauthorized" }, { "WWW-Authenticate": "Bearer" });
        }

        const format = (searchParams.get("format") || "json").toLowerCase();
        if (format === "csv") {
          const lines = ["First Name,Last Name,Email"];
          for (const entry of entries) {
            lines.push(
              [
                csvCell(entry.firstName, { neutralizeFormula: true }),
                csvCell(entry.lastName, { neutralizeFormula: true }),
                csvCell(entry.email, { neutralizeFormula: false }),
              ].join(",")
            );
          }
          const csv = lines.join("\r\n") + "\r\n";
          res.writeHead(200, {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": 'attachment; filename="reflex-testflight-waitlist.csv"',
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Length": Buffer.byteLength(csv),
          });
          res.end(csv);
          return;
        }

        return sendJson(res, 200, {
          ok: true,
          count: entries.length,
          duoCount,
          entries,
        });
      }

      if (pathname === "/api/waitlist") {
        if (method !== "POST") {
          return sendJson(res, 405, { ok: false, error: "Method not allowed" }, { Allow: "POST" });
        }

        const ip = extractClientIp(req);
        const rl = checkRateLimit(ip);
        if (!rl.allowed) {
          return sendJson(
            res,
            429,
            { ok: false, error: "Too many requests. Please wait a minute and try again." },
            { "Retry-After": String(rl.retryAfterSec) }
          );
        }

        let body;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          const statusCode = err?.statusCode || 400;
          return sendJson(res, statusCode, { ok: false, error: err?.message || "Invalid request body" });
        }

        // Silent honeypot defense: bots filling hidden `company` get a plausible 200 with zero persistence.
        if (typeof body.company === "string" && body.company.trim().length > 0) {
          return sendJson(res, 200, {
            ok: true,
            alreadyRegistered: false,
            position: entries.length + 1,
            total: entries.length,
            duoCount,
          });
        }

        const rawEmail = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
        if (!isValidEmail(rawEmail)) {
          return sendJson(res, 400, { ok: false, error: "Please enter a valid Apple ID email address." });
        }

        const devices = sanitizeList(body.devices ?? body.device, { maxItems: 8, maxLength: 64 });
        if (devices.length === 0) {
          return sendJson(res, 400, { ok: false, error: "Please select at least one Apple device." });
        }

        const harnesses = sanitizeList(body.harnesses, { maxItems: 10, maxLength: 48 });
        const note = stripControlChars(body.note).slice(0, 400);
        const firstName = stripControlChars(body.firstName).slice(0, 80);
        const lastName = stripControlChars(body.lastName).slice(0, 80);

        const result = await enqueueWrite(async () => {
          const existing = entriesByEmail.get(rawEmail);
          if (existing) {
            return {
              status: 200,
              payload: {
                ok: true,
                alreadyRegistered: true,
                position: existing.position,
                total: entries.length,
                duoCount,
              },
            };
          }

          const record = {
            position: entries.length + 1,
            email: rawEmail,
            devices,
            harnesses,
            note,
            firstName,
            lastName,
            createdAt: new Date().toISOString(),
          };

          await appendRecordAtomic(record);
          entries.push(record);
          entriesByEmail.set(rawEmail, record);
          if (isDuoEntry(devices)) duoCount += 1;

          return {
            status: 201,
            payload: {
              ok: true,
              alreadyRegistered: false,
              position: record.position,
              total: entries.length,
              duoCount,
            },
          };
        });

        return sendJson(res, result.status, result.payload);
      }

      return sendJson(res, 404, { ok: false, error: "Not found" });
    } catch (err) {
      console.error("[waitlist] unexpected error:", err);
      if (!res.headersSent) {
        return sendJson(res, 500, { ok: false, error: "Internal server error" });
      }
      res.end();
    }
  });

  return {
    server,
    filePath,
    getStats: () => ({ count: entries.length, duoCount, ok: true }),
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const host = process.env.WAITLIST_HOST || "127.0.0.1";
  const port = Number(process.env.WAITLIST_PORT || "8787");
  const { server, filePath, getStats } = createWaitlistServer();

  server.listen(port, host, () => {
    const { count, duoCount } = getStats();
    console.log(`[waitlist] listening on http://${host}:${port} (${count} entries, ${duoCount} Duo) -> ${filePath}`);
  });

  const shutdown = (signal) => {
    console.log(`[waitlist] received ${signal}, shutting down`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}
