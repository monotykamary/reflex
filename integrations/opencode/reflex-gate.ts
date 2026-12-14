// Installed by Reflex (Settings → Routing → Permission Guard).
// Queries reflexd's local gate.sock on OpenCode tool.execute.before so
// overnight guardrails and Guided Defer apply inside Reflex terminals.
// Strictly inert outside Reflex terminals (HC_TERMINAL_ID / HERDR_PANE_ID).
// @ts-nocheck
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

async function queryGate(sock, payload, timeoutMs = 18000) {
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

export const ReflexGatePlugin = async ({ directory }) => {
  // Strictly inert outside a Reflex-managed terminal.
  const pane = process.env.HC_TERMINAL_ID || process.env.HERDR_PANE_ID || "";
  if (!pane) return {};

  const lastUserBySession = new Map();
  let lastUserFallback = "";

  return {
    "chat.message": async (input, output) => {
      const txt = extractUserText(output);
      if (!txt) return;
      lastUserFallback = txt;
      const sid = typeof input?.sessionID === "string" ? input.sessionID : "";
      if (sid) {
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
