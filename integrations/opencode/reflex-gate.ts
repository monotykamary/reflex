// Installed by Reflex (Settings → Routing → Permission Guard).
// Queries reflexd's local gate.sock on OpenCode tool.execute.before so
// overnight guardrails and Guided Defer apply inside Reflex terminals.
// Strictly inert outside Reflex terminals (HC_TERMINAL_ID / HERDR_PANE_ID).
// @ts-nocheck
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

function realHome() {
  return (process.env.HOME || os.homedir()).replace(/\/\.reflex\/profiles\/[^/]+\/[^/]+\/home$/, "");
}

function normalizeProfile(raw) {
  const s = typeof raw === "string" ? raw.trim() : "";
  const m = /^[^[\]]+\[([^\]]*)\]$/.exec(s);
  return m ? m[1].trim() : s;
}

function gateSocket() {
  if (process.env.REFLEX_GATE_SOCKET) return process.env.REFLEX_GATE_SOCKET;
  const data = process.env.REFLEX_DATA || path.join(realHome(), "Library", "Application Support", "Reflex");
  return path.join(data, "gate.sock");
}

function bridgeDir() {
  return process.env.REFLEX_GATE_BRIDGE || path.join(realHome(), ".reflex", "gate");
}

function readBridgeState(dir) {
  const f = path.join(dir, "bridge.json");
  if (!fs.existsSync(f)) return null;
  try {
    const b = JSON.parse(fs.readFileSync(f, "utf8"));
    if (!b || typeof b !== "object") return null;
    if (Date.now() / 1000 - Number(b.ts || 0) > 15) return null;
    return b;
  } catch {
    return null;
  }
}

async function queryBridge(dir, payload, timeoutMs = 18000) {
  const b = readBridgeState(dir);
  // Deny-only harness: only away hard-never blocks act on opencode.
  if (!b || b.mode === "off" || !b.away) return null;
  const reqDir = path.join(dir, "req");
  const resDir = path.join(dir, "res");
  fs.mkdirSync(reqDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(resDir, { recursive: true, mode: 0o700 });
  const id = `${Date.now()}-${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
  const reqTmp = path.join(reqDir, `${id}.tmp`);
  const reqPath = path.join(reqDir, `${id}.json`);
  const resPath = path.join(resDir, `${id}.json`);
  try {
    fs.writeFileSync(reqTmp, JSON.stringify(payload), { mode: 0o600 });
    fs.renameSync(reqTmp, reqPath);
    const started = Date.now();
    const deadline = started + timeoutMs;
    let lastCheck = started;
    while (Date.now() < deadline) {
      if (fs.existsSync(resPath)) {
        try {
          const txt = fs.readFileSync(resPath, "utf8").trim();
          return txt ? JSON.parse(txt) : null;
        } catch {
          return null;
        }
      }
      const now = Date.now();
      if (now - lastCheck >= 500) {
        lastCheck = now;
        if (!readBridgeState(dir)) return null;
      }
      const step = now - started < 500 ? 15 : 50;
      await new Promise((r) => setTimeout(r, Math.max(1, Math.min(step, deadline - now))));
    }
  } catch {
    return null;
  } finally {
    for (const p of [reqTmp, reqPath, resPath]) {
      try { fs.unlinkSync(p); } catch {}
    }
  }
  return null;
}

async function queryGate(sock, payload, timeoutMs = 18000) {
  if (fs.existsSync(sock)) return querySocket(sock, payload, timeoutMs);
  const bdir = bridgeDir();
  if (fs.existsSync(path.join(bdir, "bridge.json"))) return queryBridge(bdir, payload, timeoutMs);
  if (process.env.REFLEX_GATE_SOCKET || fs.existsSync(path.dirname(sock))) return querySocket(sock, payload, timeoutMs);
  return null;
}

async function querySocket(sock, payload, timeoutMs = 18000) {
  // Stay inside the original request lifetime. Feed hints never wait for a restart.
  const deadline = Date.now() + timeoutMs;
  let delay = 50;
  while (Date.now() < deadline) {
    const result = await queryOnce(sock, payload, Math.max(1, deadline - Date.now()));
    if (result !== undefined || payload.op === "hint") return result;
    await new Promise(resolve => setTimeout(resolve, Math.max(0, Math.min(delay, deadline - Date.now()))));
    delay = Math.min(400, 2 * delay);
  }
  return null;
}

function queryOnce(sock, payload, timeoutMs) {
  return new Promise((resolve) => {
    let buf = "";
    let settled = false;
    const done = (v) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { s.destroy(); } catch {}
      resolve(v);
    };
    const s = net.connect({ path: sock });
    const timer = setTimeout(() => done(null), timeoutMs);
    s.on("connect", () => s.write(JSON.stringify(payload) + "\n"));
    s.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const nl = buf.indexOf("\n");
      if (nl >= 0) {
        try { done(JSON.parse(buf.slice(0, nl))); } catch { done(null); }
      }
    });
    s.on("end", () => {
      if (!buf.trim()) return done(undefined);
      try { done(JSON.parse(buf.trim())); } catch { done(null); }
    });
    s.on("error", err => done(["ENOENT", "ECONNREFUSED", "ECONNRESET", "EPIPE"].includes(err.code) ? undefined : null));
  });
}

function extractUserText(output) {
  const parts = Array.isArray(output?.parts) ? output.parts : [];
  const texts = [];
  for (const p of parts) {
    if (p && p.type === "text" && typeof p.text === "string" && p.text.trim()) {
      texts.push(p.text.trim());
    }
  }
  if (texts.length > 0) return texts.join("\n").slice(0, 600);
  const msg = output?.message;
  if (typeof msg?.text === "string" && msg.text.trim()) return msg.text.trim().slice(0, 600);
  return "";
}

export const ReflexGatePlugin = async ({ directory, client }) => {
  // Strictly inert outside a Reflex-managed terminal.
  const pane = process.env.HC_TERMINAL_ID || process.env.HERDR_PANE_ID || "";
  if (!pane) return {};

  const lastUserBySession = new Map();
  let lastUserFallback = "";

  // A server can host multiple sessions. Only follow a foreground root
  // that received a prompt in this plugin, never a child or an error.
  let foreground = "";
  let labeledSession = "";
  const hcPane = process.env.HC_TERMINAL_ID || "";
  const pending = new Set();
  const publishSession = async (sid) => {
    if (!sid || sid === labeledSession || !/^[\w.:-]+$/.test(hcPane) || !/^[a-zA-Z0-9._-]+$/.test(sid)) return;
    if (client?.session?.get) {
      try {
        const { data } = await client.session.get({ path: { id: sid }, query: { directory } });
        if (data?.id !== sid || data.parentID) return;
      } catch {
        return;
      }
    }
    labeledSession = sid;
    execFile("hc", ["label", hcPane, "reflex.session=" + sid], { timeout: 2000 }, () => {});
  };
  return {
    event: async ({ event }) => {
      const sid = event?.properties?.sessionID;
      if (!sid || sid !== foreground) return;
      if (event.type === "session.error") { foreground = ""; return; }
      if (event.type !== "session.idle" || !client?.session?.promptAsync || pending.has(sid)) return;
      pending.add(sid);
      try {
        const { data } = await client.session.get({ path: { id: sid }, query: { directory } });
        if (data?.id !== sid || data.parentID || foreground !== sid) return;
        const feed = await import(path.join(realHome(), ".local/lib/reflex/turn.mjs"));
        await feed.handoff(pane, "opencode", sid, async reason => {
          if (foreground !== sid) return false;
          const result = await client.session.promptAsync({
            path: { id: sid }, query: { directory },
            body: { parts: [{ type: "text", text: reason }] },
          });
          return result?.response?.ok === true && !result.error;
        });
      } catch {
        // A disconnected server leaves the feed entry pending.
      } finally { pending.delete(sid); }
    },
    "chat.message": async (input, output) => {
      const txt = extractUserText(output);
      if (!txt) return;
      lastUserFallback = txt;
      const sid = typeof input?.sessionID === "string" ? input.sessionID : "";
      if (sid) {
        foreground = sid;
        void publishSession(sid);
        if (lastUserBySession.size >= 32) {
          const oldest = lastUserBySession.keys().next().value;
          if (oldest !== undefined) lastUserBySession.delete(oldest);
        }
        lastUserBySession.set(sid, txt);
      }
    },
    "tool.execute.before": async (input, output) => {
      const tool = input?.tool || "";
      if (tool !== "bash") return;
      const cmd = output?.args?.command || "";
      if (typeof cmd !== "string" || !cmd.trim()) return;

      const sock = gateSocket();

      const sid = typeof input?.sessionID === "string" ? input.sessionID : "";
      const resp = await queryGate(sock, {
        harness: "opencode",
        pane,
        profile: normalizeProfile(process.env.REFLEX_HARNESS_PROFILE || ""),
        session: sid,
        cwd: directory || process.cwd(),
        tool: "bash",
        command: cmd,
        reason: output?.args?.description || "",
        lastUserInput: (sid && lastUserBySession.get(sid)) || lastUserFallback,
      });
      if (resp && resp.decision === "deny") {
        throw new Error(resp.reason || "Blocked by Reflex permission gate.");
      }
    },
  };
};

export default ReflexGatePlugin;
