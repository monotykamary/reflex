// Installed by Reflex (Settings → Routing → Permission Guard).
// Queries reflexd's local gate.sock on OpenCode tool.execute.before so
// overnight guardrails and Guided Defer apply inside Reflex terminals.
// Strictly inert outside Reflex terminals (HC_TERMINAL_ID / HERDR_PANE_ID).
// @ts-nocheck
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

function gateSocket() {
  if (process.env.REFLEX_GATE_SOCKET) return process.env.REFLEX_GATE_SOCKET;
  const data = process.env.REFLEX_DATA || path.join(os.homedir(), "Library", "Application Support", "Reflex");
  return path.join(data, "gate.sock");
}

function queryGate(sock, payload) {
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
    const timer = setTimeout(() => done(null), 18000);
    s.on("connect", () => s.write(JSON.stringify(payload) + "\n"));
    s.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const nl = buf.indexOf("\n");
      if (nl >= 0) {
        try { done(JSON.parse(buf.slice(0, nl))); } catch { done(null); }
      }
    });
    s.on("end", () => {
      if (!buf.trim()) return done(null);
      try { done(JSON.parse(buf.trim())); } catch { done(null); }
    });
    s.on("error", () => done(null));
  });
}

export const ReflexGatePlugin = async ({ directory }) => {
  // Strictly inert outside a Reflex-managed terminal.
  const pane = process.env.HC_TERMINAL_ID || process.env.HERDR_PANE_ID || "";
  if (!pane) return {};

  return {
    "tool.execute.before": async (input, output) => {
      const tool = input?.tool || "";
      if (tool !== "bash") return;
      const cmd = output?.args?.command || "";
      if (typeof cmd !== "string" || !cmd.trim()) return;

      const sock = gateSocket();
      if (!fs.existsSync(sock)) return;

      const resp = await queryGate(sock, {
        harness: "opencode",
        pane,
        profile: process.env.REFLEX_HARNESS_PROFILE || "",
        session: input?.sessionID || "",
        cwd: directory || process.cwd(),
        tool: "bash",
        command: cmd,
        reason: output?.args?.description || "",
      });
      if (resp && resp.decision === "deny") {
        throw new Error(resp.reason || "Blocked by Reflex permission gate.");
      }
    },
  };
};

export default ReflexGatePlugin;
