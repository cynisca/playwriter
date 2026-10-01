import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { emitActionResult } from "../bench/actions.ts";

describe("emitActionResult", () => {
  let stdoutWrites: string[];
  let stderrWrites: string[];
  let stdoutSpy: any;
  let stderrSpy: any;

  beforeEach(() => {
    stdoutWrites = [];
    stderrWrites = [];
    stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(((chunk: any) => {
      stdoutWrites.push(typeof chunk === "string" ? chunk : chunk.toString());
      return true;
    }) as any);
    stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(((chunk: any) => {
      stderrWrites.push(typeof chunk === "string" ? chunk : chunk.toString());
      return true;
    }) as any);
  });

  afterEach(() => {
    stdoutSpy.mockRestore();
    stderrSpy.mockRestore();
  });

  describe("success cases", () => {
    it("writes `ok url=X\\n` when url is present", () => {
      emitActionResult({ ok: true, url: "https://example.com/" });
      expect(stdoutWrites).toEqual(["ok url=https://example.com/\n"]);
      expect(stderrWrites).toEqual([]);
    });

    it("prefers url over role when both are present", () => {
      emitActionResult({ ok: true, url: "https://example.com/", role: "button" });
      expect(stdoutWrites).toEqual(["ok url=https://example.com/\n"]);
    });

    it("writes `ok role=X\\n` when only role is present", () => {
      emitActionResult({ ok: true, role: "textbox" });
      expect(stdoutWrites).toEqual(["ok role=textbox\n"]);
      expect(stderrWrites).toEqual([]);
    });

    it("writes `ok\\n` when neither url nor role is present", () => {
      emitActionResult({ ok: true });
      expect(stdoutWrites).toEqual(["ok\n"]);
      expect(stderrWrites).toEqual([]);
    });

    it("ok line ends with a single newline", () => {
      emitActionResult({ ok: true, url: "https://x.test/" });
      const out = stdoutWrites.join("");
      expect(out.endsWith("\n")).toBe(true);
      expect(out.endsWith("\n\n")).toBe(false);
    });

    it("uses stdout, not stderr, for ok results", () => {
      emitActionResult({ ok: true, role: "link" });
      expect(stdoutWrites.length).toBe(1);
      expect(stderrWrites.length).toBe(0);
    });
  });

  describe("error cases", () => {
    it("emits cross-role ambiguous error with --role hint and roles list", () => {
      emitActionResult({
        ok: false,
        error: "ambiguous across roles",
        roles: ["button", "link"],
      });
      expect(stdoutWrites).toEqual([]);
      expect(stderrWrites.length).toBe(1);
      const msg = stderrWrites[0];
      expect(msg).toContain("error: ambiguous across roles");
      expect(msg).toContain("--role");
      expect(msg).toContain("button");
      expect(msg).toContain("link");
      expect(msg.endsWith("\n")).toBe(true);
    });

    it("emits within-role ambiguous error with role and count", () => {
      emitActionResult({
        ok: false,
        error: "ambiguous",
        role: "button",
        count: 3,
      });
      expect(stdoutWrites).toEqual([]);
      expect(stderrWrites.length).toBe(1);
      const msg = stderrWrites[0];
      expect(msg).toContain("error: ambiguous");
      expect(msg).toContain("role=button");
      expect(msg).toContain("count=3");
    });

    it("emits `error: not found\\n` for not-found", () => {
      emitActionResult({ ok: false, error: "not found" });
      expect(stderrWrites).toEqual(["error: not found\n"]);
      expect(stdoutWrites).toEqual([]);
    });

    it("emits a generic error verbatim when no role/roles supplied", () => {
      emitActionResult({ ok: false, error: "timeout" });
      expect(stderrWrites).toEqual(["error: timeout\n"]);
    });

    it("falls back to `unknown` when error is missing", () => {
      emitActionResult({ ok: false });
      expect(stderrWrites).toEqual(["error: unknown\n"]);
    });

    it("uses stderr, not stdout, for error results", () => {
      emitActionResult({ ok: false, error: "boom" });
      expect(stderrWrites.length).toBe(1);
      expect(stdoutWrites.length).toBe(0);
    });

    it("omits count detail when role is present but count is absent", () => {
      emitActionResult({ ok: false, error: "click failed", role: "button" });
      const msg = stderrWrites[0];
      expect(msg).toContain("role=button");
      expect(msg).not.toContain("count=");
    });

    it("does not treat a single-element roles array as cross-role ambiguity", () => {
      // roles.length > 1 is required to trigger the cross-role branch
      emitActionResult({
        ok: false,
        error: "weird",
        roles: ["button"],
        role: "button",
      });
      const msg = stderrWrites[0];
      expect(msg).not.toContain("--role to disambiguate");
      expect(msg).toContain("role=button");
    });
  });

  describe("not-found diagnostics", () => {
    it("names the roles it tried", () => {
      emitActionResult({ ok: false, error: "not found", triedRoles: ["button", "link"], candidates: [] });
      expect(stderrWrites[0]).toContain("tried roles: button, link");
    });

    it("lists the names that are present", () => {
      emitActionResult({
        ok: false,
        error: "not found",
        triedRoles: ["button"],
        url: "https://example.com/",
        candidates: ["button: Sign in", "button: Sign up"],
        candidateTotal: 12,
        nearMatch: false,
      });
      const all = stderrWrites.join("");
      expect(all).toContain("names present (12 total)");
      expect(all).toContain("button: Sign in");
      expect(all).toContain("button: Sign up");
      expect(all).toContain("--role to narrow");
    });

    it("says the names are similar when a near match was found", () => {
      emitActionResult({
        ok: false,
        error: "not found",
        triedRoles: ["button"],
        candidates: ["button: Continue with Google"],
        candidateTotal: 3,
        nearMatch: true,
      });
      expect(stderrWrites.join("")).toContain("similar names present (3 total)");
    });

    it("explains an empty page instead of printing an empty list", () => {
      emitActionResult({
        ok: false,
        error: "not found",
        triedRoles: ["button"],
        url: "https://example.com/",
        candidates: [],
        candidateTotal: 0,
      });
      const all = stderrWrites.join("");
      expect(all).toContain("no elements of those roles on https://example.com/");
      expect(all).toContain("iframe");
    });

    it("stays quiet for a not-found with no diagnostics attached", () => {
      // Older result payloads have no candidates field; must not crash or
      // print a bogus empty-page line.
      emitActionResult({ ok: false, error: "not found" });
      expect(stderrWrites).toEqual(["error: not found\n"]);
    });
  });

  describe("undefined result", () => {
    it("writes nothing when result is undefined", () => {
      emitActionResult(undefined);
      expect(stdoutWrites).toEqual([]);
      expect(stderrWrites).toEqual([]);
    });
  });
});
