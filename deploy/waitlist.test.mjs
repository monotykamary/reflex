import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createWaitlistServer } from "./waitlist-server.mjs";

async function startTestServer(opts = {}) {
  const instance = createWaitlistServer(opts);
  await new Promise((resolve) => instance.server.listen(0, "127.0.0.1", resolve));
  const { port } = instance.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  return { ...instance, baseUrl };
}

describe("TestFlight waitlist server", () => {
  it("handles health, stats, valid signup, deduplication, and persistence across restart", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "reflex-waitlist-"));
    try {
      const s1 = await startTestServer({ dataDir: tmpDir, adminToken: "" });
      try {
        // Health
        const health = await fetch(`${s1.baseUrl}/api/health`);
        assert.equal(health.status, 200);
        assert.deepEqual(await health.json(), { ok: true });

        // Empty stats
        const stats0 = await fetch(`${s1.baseUrl}/api/waitlist/stats`);
        assert.equal(stats0.status, 200);
        assert.deepEqual(await stats0.json(), { count: 0, duoCount: 0, ok: true });

        // Valid signup with mixed-case email & iPhone Duo
        const r1 = await fetch(`${s1.baseUrl}/api/waitlist`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: "  Alice.Builder@iCloud.com ",
            devices: ["iPhone Duo", "iPad"],
            harnesses: ["Claude Code", "agy"],
            note: "Testing clamshell KeyDeck",
            firstName: "Alice",
            lastName: "Builder",
          }),
        });
        assert.equal(r1.status, 201);
        const j1 = await r1.json();
        assert.equal(j1.ok, true);
        assert.equal(j1.alreadyRegistered, false);
        assert.equal(j1.position, 1);
        assert.equal(j1.total, 1);

        // Duplicate idempotency (different casing)
        const rDup = await fetch(`${s1.baseUrl}/api/waitlist`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: "alice.builder@icloud.com",
            devices: ["iPhone 18 / Pro"],
          }),
        });
        assert.equal(rDup.status, 200);
        const jDup = await rDup.json();
        assert.equal(jDup.ok, true);
        assert.equal(jDup.alreadyRegistered, true);
        assert.equal(jDup.position, 1);
        assert.equal(jDup.total, 1);

        // Second non-Duo signup
        const r2 = await fetch(`${s1.baseUrl}/api/waitlist`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: "bob@example.org",
            devices: ["iPhone 18 / Pro"],
            harnesses: ["Codex"],
          }),
        });
        assert.equal(r2.status, 201);
        const j2 = await r2.json();
        assert.equal(j2.position, 2);
        assert.equal(j2.total, 2);

        // Stats after 2 signups (1 Duo)
        const stats1 = await fetch(`${s1.baseUrl}/api/waitlist/stats`);
        assert.deepEqual(await stats1.json(), { count: 2, duoCount: 1, ok: true });
      } finally {
        await s1.close();
      }

      // Restart fresh server against the exact same dataDir
      const s2 = await startTestServer({ dataDir: tmpDir, adminToken: "secret-token-123" });
      try {
        const statsAfter = await fetch(`${s2.baseUrl}/api/waitlist/stats`);
        assert.deepEqual(await statsAfter.json(), { count: 2, duoCount: 1, ok: true });

        // Duplicate check survives restart
        const dupAfter = await fetch(`${s2.baseUrl}/api/waitlist`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: "ALICE.BUILDER@ICLOUD.COM",
            devices: ["iPhone Duo"],
          }),
        });
        assert.equal(dupAfter.status, 200);
        const jDupAfter = await dupAfter.json();
        assert.equal(jDupAfter.alreadyRegistered, true);
        assert.equal(jDupAfter.position, 1);
        assert.equal(jDupAfter.total, 2);

        // New signup increments cleanly to position 3
        const r3 = await fetch(`${s2.baseUrl}/api/waitlist`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: "carol@duo.dev",
            devices: ["iPhone Duo"],
          }),
        });
        assert.equal(r3.status, 201);
        const j3 = await r3.json();
        assert.equal(j3.position, 3);
        assert.equal(j3.total, 3);

        const statsFinal = await fetch(`${s2.baseUrl}/api/waitlist/stats`);
        assert.deepEqual(await statsFinal.json(), { count: 3, duoCount: 2, ok: true });
      } finally {
        await s2.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("rejects invalid emails and missing devices, and drops honeypot silently", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "reflex-waitlist-val-"));
    const srv = await startTestServer({ dataDir: tmpDir, adminToken: "" });
    try {
      for (const badEmail of ["", "not-an-email", "a@b", "bad email@example.com", "foo@bar..com", "@example.com"]) {
        const res = await fetch(`${srv.baseUrl}/api/waitlist`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: badEmail, devices: ["iPhone Duo"] }),
        });
        assert.equal(res.status, 400, `Expected 400 for email: ${badEmail}`);
        const body = await res.json();
        assert.equal(body.ok, false);
      }

      const noDevices = await fetch(`${srv.baseUrl}/api/waitlist`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "valid@icloud.com", devices: [] }),
      });
      assert.equal(noDevices.status, 400);

      // Honeypot returns 200 silently without saving
      const botRes = await fetch(`${srv.baseUrl}/api/waitlist`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "bot@spam.example",
          devices: ["iPhone Duo"],
          company: "Automated Scraper Inc.",
        }),
      });
      assert.equal(botRes.status, 200);
      const botJson = await botRes.json();
      assert.equal(botJson.ok, true);

      const stats = await fetch(`${srv.baseUrl}/api/waitlist/stats`);
      assert.deepEqual(await stats.json(), { count: 0, duoCount: 0, ok: true });
      assert.equal(fs.existsSync(srv.filePath), false);
    } finally {
      await srv.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("enforces per-IP rate limiting (10/min)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "reflex-waitlist-rl-"));
    const srv = await startTestServer({ dataDir: tmpDir, rateLimitMax: 10, rateLimitWindowMs: 60_000 });
    try {
      for (let i = 1; i <= 10; i++) {
        const res = await fetch(`${srv.baseUrl}/api/waitlist`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Forwarded-For": "203.0.113.42",
          },
          body: JSON.stringify({ email: `user${i}@example.com`, devices: ["iPhone Duo"] }),
        });
        assert.equal(res.status, 201);
      }

      // 11th request from same IP -> 429
      const limited = await fetch(`${srv.baseUrl}/api/waitlist`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": "203.0.113.42",
        },
        body: JSON.stringify({ email: "user11@example.com", devices: ["iPhone Duo"] }),
      });
      assert.equal(limited.status, 429);
      assert.ok(Number(limited.headers.get("retry-after")) >= 1);

      // Different IP is unaffected
      const otherIp = await fetch(`${srv.baseUrl}/api/waitlist`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": "198.51.100.7",
        },
        body: JSON.stringify({ email: "other@example.com", devices: ["iPad"] }),
      });
      assert.equal(otherIp.status, 201);
    } finally {
      await srv.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("protects export endpoint and emits App Store Connect TestFlight CSV", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "reflex-waitlist-exp-"));
    try {
      // Unconfigured token -> 503
      const sUnconfigured = await startTestServer({ dataDir: tmpDir, adminToken: "" });
      try {
        const r503 = await fetch(`${sUnconfigured.baseUrl}/api/waitlist/export`);
        assert.equal(r503.status, 503);
      } finally {
        await sUnconfigured.close();
      }

      const token = "tf-admin-token-9f8e7d6c";
      const srv = await startTestServer({ dataDir: tmpDir, adminToken: token });
      try {
        await fetch(`${srv.baseUrl}/api/waitlist`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: "tom@reflex.farm",
            devices: ["iPhone Duo"],
            firstName: "Tom",
            lastName: "Nguyen",
          }),
        });
        await fetch(`${srv.baseUrl}/api/waitlist`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: "jane@example.com",
            devices: ["iPhone 18 / Pro"],
            firstName: '=CMD("calc")',
            lastName: 'Doe, "Jr."',
          }),
        });

        // Missing auth -> 401
        const rNoAuth = await fetch(`${srv.baseUrl}/api/waitlist/export`);
        assert.equal(rNoAuth.status, 401);

        // Wrong token (different length & same length) -> 401
        const rBadLen = await fetch(`${srv.baseUrl}/api/waitlist/export`, {
          headers: { Authorization: "Bearer short" },
        });
        assert.equal(rBadLen.status, 401);

        const rBadSameLen = await fetch(`${srv.baseUrl}/api/waitlist/export`, {
          headers: { Authorization: "Bearer tf-admin-token-00000000" },
        });
        assert.equal(rBadSameLen.status, 401);

        // Valid JSON export
        const rJson = await fetch(`${srv.baseUrl}/api/waitlist/export`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        assert.equal(rJson.status, 200);
        const exported = await rJson.json();
        assert.equal(exported.ok, true);
        assert.equal(exported.count, 2);
        assert.equal(exported.duoCount, 1);
        assert.equal(exported.entries.length, 2);
        assert.equal(exported.entries[0].email, "tom@reflex.farm");

        // Valid TestFlight CSV export
        const rCsv = await fetch(`${srv.baseUrl}/api/waitlist/export?format=csv`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        assert.equal(rCsv.status, 200);
        assert.match(rCsv.headers.get("content-type") || "", /text\/csv/i);
        const csvText = await rCsv.text();
        const rows = csvText.trim().split("\r\n");
        assert.equal(rows[0], "First Name,Last Name,Email");
        assert.equal(rows[1], "Tom,Nguyen,tom@reflex.farm");
        assert.equal(rows[2], `"'=CMD(""calc"")","Doe, ""Jr.""",jane@example.com`);
      } finally {
        await srv.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
