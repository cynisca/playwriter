// Live end-to-end suite for the refactored `pwl` pipeline. Gated behind the
// PWL_LIVE env flag so it is SKIPPED in normal and CI runs (it needs a real
// relay, a connected Chrome extension, and the `pwl` binary on PATH).
//
//   Run it with:
//     PWL_LIVE=1 npx vitest run tests/integration-pipeline.test.ts
//
// Assumptions when PWL_LIVE is set:
//   - `pwl` resolves on PATH (npm link / the bin/ launcher).
//   - The playwriter relay is up (or pwl can cold-boot it) and the Chrome
//     extension is connected/green so navigations actually land in a tab.
//
// Each test uses a unique CLAUDE_CODE_SESSION_ID so the forked relay gives it
// its own tab, and cleans up the tab (`pwl session close <id>`) afterward.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { start as startFixtures } from "../fixtures/server.ts";

const pExecFile = promisify(execFile);
const LIVE = !!process.env.PWL_LIVE;

// Local fixture server (started only for live runs) so form/DOM tests don't
// depend on flaky external pages like httpbin.
let fixtures: Awaited<ReturnType<typeof startFixtures>> | undefined;

// Run `pwl <args>` with an overridden session id (and the rest of the parent
// env). Returns stdout/stderr/exit code without throwing on non-zero exit so
// individual tests can assert on failures too.
async function pwl(
  args: string[],
  sessionId: string,
  timeoutMs = 60000,
): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await pExecFile("pwl", args, {
      timeout: timeoutMs,
      env: { ...process.env, CLAUDE_CODE_SESSION_ID: sessionId, PLAYWRITER_SESSION: "" },
      maxBuffer: 16 * 1024 * 1024,
    });
    return { code: 0, stdout, stderr };
  } catch (e: any) {
    return {
      code: typeof e.code === "number" ? e.code : 1,
      stdout: e.stdout ?? "",
      stderr: e.stderr ?? String(e?.message ?? e),
    };
  }
}

// Unique-enough ids so concurrent/previous runs don't collide.
const uniq = (label: string) => `pwl-it-${label}-${process.pid}-${Date.now()}`;

const createdSessions = new Set<string>();
function track(id: string): string {
  createdSessions.add(id);
  return id;
}

beforeAll(async () => {
  if (!LIVE) return;
  fixtures = await startFixtures();
});

afterAll(async () => {
  if (!LIVE) return;
  // Close in parallel — each `session close` spawns a playwriter process, so
  // sequential cleanup of many sessions blows the hook timeout.
  await Promise.all(
    [...createdSessions].map((id) => pwl(["session", "close", id], id).catch(() => {})),
  );
  await fixtures?.stop().catch(() => {});
}, 60000);

describe.skipIf(!LIVE)("pipeline (live)", () => {
  it(
    "isolates tabs per CLAUDE_CODE_SESSION_ID",
    async () => {
      const a = track(uniq("iso-a"));
      const b = track(uniq("iso-b"));

      const gA = await pwl(["goto", "https://example.com"], a);
      expect(gA.code, gA.stderr).toBe(0);
      const gB = await pwl(["goto", "https://example.net"], b);
      expect(gB.code, gB.stderr).toBe(0);

      // Session A must still be on example.com — B's navigation must not have
      // clobbered it. This is the core isolation guarantee.
      const urlA = await pwl(["url"], a);
      expect(urlA.code, urlA.stderr).toBe(0);
      expect(urlA.stdout).toContain("example.com");
      expect(urlA.stdout).not.toContain("example.net");

      const urlB = await pwl(["url"], b);
      expect(urlB.stdout).toContain("example.net");
    },
    120000,
  );

  it(
    "shares cookies/profile across two sessions' tabs (same BrowserContext)",
    async () => {
      // Two sessions get two distinct tabs, but those tabs live in ONE shared
      // browser profile — so a cookie set in session A's tab is visible from
      // session B's tab. This is the property that lets every agent reuse the
      // user's existing logins.
      const a = track(uniq("cookie-a"));
      const b = track(uniq("cookie-b"));
      // Cookie-name-safe marker (no separators — must survive document.cookie).
      const marker = `pwlshared${process.pid}x${Date.now()}`;

      // Session A: navigate example.com and set a cookie via document.cookie.
      // (context.addCookies uses browser-level Storage.setCookies which the
      // extension relay doesn't route; document.cookie is the real-page path.)
      const setJs =
        `await page.goto("https://example.com", { waitUntil: "domcontentloaded" }); ` +
        `await page.evaluate((m) => { document.cookie = m + "=1; path=/"; }, ${JSON.stringify(marker)}); "set"`;
      const setRes = await pwl(["-e", setJs], a);
      expect(setRes.code, setRes.stderr).toBe(0);

      // Session B (a DIFFERENT tab, same Chrome profile): navigate example.com
      // and read document.cookie — A's cookie is visible, proving shared
      // cookies/logins across the two sessions' tabs.
      const readJs =
        `await page.goto("https://example.com", { waitUntil: "domcontentloaded" }); ` +
        `const c = await page.evaluate(() => document.cookie); console.log("COOKIES:" + c);`;
      const readRes = await pwl(["-e", readJs], b);
      expect(readRes.code, readRes.stderr).toBe(0);
      expect(readRes.stdout).toContain(marker);
    },
    120000,
  );

  it(
    "lazily creates a tab for a never-before-seen string session id",
    async () => {
      // No `session new` first — a fresh arbitrary id should just work.
      const id = track(uniq("lazy"));
      const g = await pwl(["goto", "https://example.com"], id);
      expect(g.code, g.stderr).toBe(0);
      const u = await pwl(["url"], id);
      expect(u.stdout).toContain("example.com");
    },
    90000,
  );

  it(
    "returns non-empty transformed snapshot output",
    async () => {
      const id = track(uniq("snap"));
      const g = await pwl(["goto", "https://example.com"], id);
      expect(g.code, g.stderr).toBe(0);
      const snap = await pwl(["snapshot"], id);
      expect(snap.code, snap.stderr).toBe(0);
      expect(snap.stdout.trim().length).toBeGreaterThan(0);
      // example.com's heading + its link should survive the pipeline.
      expect(snap.stdout).toMatch(/Example Domain/i);
      expect(snap.stdout).toMatch(/link "/);
    },
    90000,
  );

  it(
    "clicks a link on a simple page",
    async () => {
      const id = track(uniq("click"));
      const g = await pwl(["goto", "https://example.com"], id);
      expect(g.code, g.stderr).toBe(0);
      // example.com's sole link (currently "Learn more").
      const click = await pwl(["click", "Learn more", "--role=link"], id);
      expect(click.code, click.stderr).toBe(0);
      expect(click.stdout).toMatch(/^ok/);
    },
    90000,
  );

  it(
    "fills a textbox on a form page",
    async () => {
      // Local login-form fixture (labeled Email/Password) — no external network.
      const id = track(uniq("fill"));
      const g = await pwl(["goto", fixtures!.url("02-login-form.html")], id);
      expect(g.code, g.stderr).toBe(0);
      const fill = await pwl(["fill", "Email", "ada@example.com"], id);
      // If the label-to-textbox mapping differs, surface the stderr for triage
      // rather than silently passing.
      expect(fill.code, fill.stderr).toBe(0);
      expect(fill.stdout).toMatch(/^ok/);
    },
    90000,
  );

  it(
    "re-creates a session cleanly after session close",
    async () => {
      const id = track(uniq("recreate"));
      const g1 = await pwl(["goto", "https://example.com"], id);
      expect(g1.code, g1.stderr).toBe(0);

      const close = await pwl(["session", "close", id], id);
      expect(close.code, close.stderr).toBe(0);

      // A fresh call under the same id should transparently re-create the tab.
      const g2 = await pwl(["goto", "https://example.net"], id);
      expect(g2.code, g2.stderr).toBe(0);
      const u = await pwl(["url"], id);
      expect(u.stdout).toContain("example.net");
    },
    120000,
  );

  it(
    "ScopedFS relaxed: -e can write to the user's home dir",
    async () => {
      const id = track(uniq("fs"));
      const marker = join(homedir(), `.pwl-test-${process.pid}-${Date.now()}`);
      const markerJs = JSON.stringify(marker);
      try {
        const code = `require("fs").writeFileSync(${markerJs}, "ok")`;
        const r = await pwl(["-e", code], id);
        expect(r.code, r.stderr).toBe(0);
        expect(existsSync(marker)).toBe(true);
      } finally {
        rmSync(marker, { force: true });
      }
    },
    90000,
  );
});
