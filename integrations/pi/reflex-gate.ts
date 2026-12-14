// Installed by Reflex (Settings → Routing → Permission Guard).
// Queries reflexd's local gate.sock before bash tool calls so overnight safety
// guardrails and Guided Defer work on pi too. Strictly inert outside Reflex
// terminals (HC_TERMINAL_ID / HERDR_PANE_ID) and fails open when reflexd is off.
// @ts-nocheck
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

function realHome() {
  return os.homedir().replace(/\/\.reflex\/profiles\/[^/]+\/[^/]+\/home$/, "");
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

  pi.on("tool_call", async (event, ctx) => {
    const tool = event?.toolName || event?.tool || "";
    if (tool !== "bash") return;
    const cmd = event?.input?.command || event?.args?.command || "";
    if (typeof cmd !== "string" || !cmd.trim()) return;

    const sock = gateSocket();

    const sessionId = ctx?.sessionManager?.getSessionId?.() || "";
    const sessionFile = ctx?.sessionManager?.getSessionFile?.() || "";
    const rawProfile = process.env.REFLEX_HARNESS_PROFILE || "";
    const isPiFabric =
      rawProfile.startsWith("pi-fabric[") ||
      (typeof process.argv?.[1] === "string" && /(?:^|[/\\])pi-fabric(?:[/\\]|$)/.test(process.argv[1]));
    const cwd = ctx?.sessionManager?.getCwd?.() || ctx?.cwd || process.cwd();
    const resp = await querySocket(sock, {
      harness: isPiFabric ? "pi-fabric" : "pi",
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
    const resp = await querySocket(sock, { op: "hint", pane }, 150);
    if (!resp || !resp.hint) return;
    const content = Array.isArray(event?.content) ? [...event.content] : [];
    content.push({ type: "text", text: `\n${resp.hint}` });
    return { content };
  });
}
