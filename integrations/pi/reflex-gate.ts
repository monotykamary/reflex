// Installed by Reflex (Settings → Routing → Permission Guard).
// Queries reflexd's local gate.sock before bash tool calls so overnight safety
// guardrails and Guided Defer work on pi too. Strictly inert outside Reflex
// terminals (HC_TERMINAL_ID / HERDR_PANE_ID) and fails open when reflexd is off.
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

function feedSocket() {
  if (process.env.REFLEX_FEED_SOCKET) return process.env.REFLEX_FEED_SOCKET;
  const data = process.env.REFLEX_DATA || path.join(realHome(), "Library", "Application Support", "Reflex");
  return path.join(data, "feed.sock");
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
  // Deny-only harness: only away hard-never blocks act on pi/pi-fabric.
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

export default function reflexGate(pi) {
  // Strictly inert outside a Reflex-managed terminal.
  const pane = process.env.HC_TERMINAL_ID || process.env.HERDR_PANE_ID || "";
  if (!pane) return;

  const rawProfile = process.env.REFLEX_HARNESS_PROFILE || "";
  const isPiFabric =
      rawProfile.startsWith("pi-fabric[") ||
      (typeof process.argv?.[1] === "string" && /(?:^|[/\\])pi-fabric(?:[/\\]|$)/.test(process.argv[1]));
  const harness = isPiFabric ? "pi-fabric" : "pi";
  const hcPane = process.env.HC_TERMINAL_ID || "";
  let labeledSession = "";
  const publishSession = (ctx) => {
    const sid = ctx?.sessionManager?.getSessionId?.();
    if (
      typeof sid !== "string" ||
      !sid ||
      sid === labeledSession ||
      !/^[\w.:-]+$/.test(hcPane) ||
      !/^[a-zA-Z0-9._-]+$/.test(sid)
    ) {
      return;
    }
    labeledSession = sid;
    execFile("hc", ["label", hcPane, "reflex.session=" + sid], { timeout: 2000 }, () => {});
  };
  pi.on("session_start", (_event, ctx) => publishSession(ctx));
  pi.on("agent_start", (_event, ctx) => publishSession(ctx));
  pi.on("agent_before_settle", async (event, ctx) => {
    publishSession(ctx);
    const last = event.lastAssistantMessage;
    if (event.aborted || ctx.signal?.aborted || last?.errorMessage ||
        ["aborted", "error"].includes(last?.stopReason)) return;
    const session = ctx.sessionManager?.getSessionId?.();
    const feed = await import(path.join(realHome(), ".local/lib/reflex/turn.mjs")).catch(() => null);
    return feed?.handoff(pane, harness, session, reason => {
      if (ctx.signal?.aborted || ctx.sessionManager.getSessionId() !== session) return;
      // Pi commits entries. Fabric's compatibility layer reads message.
      return {
        entries: [...(event.entries ?? []), {
          type: "custom_message", customType: "reflex-feed", content: reason, display: true,
        }],
        message: reason,
        continue: true,
      };
    });
  });

  pi.on("tool_call", async (event, ctx) => {
    const tool = event?.toolName || event?.tool || "";
    if (tool !== "bash") return;
    const cmd = event?.input?.command || event?.args?.command || "";
    if (typeof cmd !== "string" || !cmd.trim()) return;

    const sock = gateSocket();

    const sessionId = ctx?.sessionManager?.getSessionId?.() || "";
    const sessionFile = ctx?.sessionManager?.getSessionFile?.() || "";
    const cwd = ctx?.sessionManager?.getCwd?.() || ctx?.cwd || process.cwd();
    const resp = await queryGate(sock, {
      harness,
      pane,
      profile: normalizeProfile(rawProfile),
      session: typeof sessionId === "string" ? sessionId : "",
      transcriptPath: typeof sessionFile === "string" ? sessionFile : "",
      cwd,
      tool: "bash",
      command: cmd,
      reason: "",
    });
    if (resp && resp.decision === "deny") {
      return {
        block: true,
        reason: resp.reason || "Blocked by Reflex permission gate.",
      };
    }
  });

  // Zero-interrupt For You feed hint piggyback on tool results.
  pi.on("tool_result", async (event) => {
    const sock = feedSocket();
    if (!fs.existsSync(sock)) return;
    const resp = await queryGate(sock, { op: "hint", pane }, 150);
    if (!resp || !resp.hint) return;
    const content = Array.isArray(event?.content) ? [...event.content] : [];
    content.push({ type: "text", text: `\n${resp.hint}` });
    return { content };
  });
}
