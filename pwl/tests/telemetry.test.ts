import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  record,
  readAll,
  clear,
  isDisabled,
  logPath,
  hostnameFromUrl,
  aggregate,
  classifyExecError,
  sanitizeExecError,
  suggestPrimitive,
  detectOpKinds,
  detectHostFromCode,
  type TelemetryRecord,
} from "../bench/telemetry.ts";

let tmpRoot: string;
let logFile: string;

beforeEach(() => {
  tmpRoot = mkdtempSync(join(tmpdir(), "pwl-telemetry-test-"));
  logFile = join(tmpRoot, "log.jsonl");
  process.env.PWL_TELEMETRY_PATH = logFile;
  delete process.env.PWL_NO_TELEMETRY;
});

afterEach(() => {
  rmSync(tmpRoot, { recursive: true, force: true });
  delete process.env.PWL_TELEMETRY_PATH;
  delete process.env.PWL_NO_TELEMETRY;
});

const sample = (over: Partial<TelemetryRecord> = {}): TelemetryRecord => ({
  v: 1,
  ts: Date.now(),
  cmd: "click",
  ok: true,
  wallMs: 100,
  ...over,
});

describe("logPath", () => {
  it("respects PWL_TELEMETRY_PATH override", () => {
    expect(logPath()).toBe(logFile);
  });
});

describe("isDisabled", () => {
  it("is false by default", () => {
    expect(isDisabled()).toBe(false);
  });

  it("respects PWL_NO_TELEMETRY=1", () => {
    process.env.PWL_NO_TELEMETRY = "1";
    expect(isDisabled()).toBe(true);
  });

  it("respects PWL_NO_TELEMETRY=true", () => {
    process.env.PWL_NO_TELEMETRY = "true";
    expect(isDisabled()).toBe(true);
  });

  it("ignores other PWL_NO_TELEMETRY values", () => {
    process.env.PWL_NO_TELEMETRY = "0";
    expect(isDisabled()).toBe(false);
  });
});

describe("record + readAll round-trip", () => {
  it("appends a record and reads it back", () => {
    record(sample({ cmd: "click", role: "button" }));
    const all = readAll();
    expect(all).toHaveLength(1);
    expect(all[0].cmd).toBe("click");
    expect(all[0].role).toBe("button");
  });

  it("appends multiple records preserving order", () => {
    record(sample({ cmd: "goto" }));
    record(sample({ cmd: "click" }));
    record(sample({ cmd: "fill" }));
    const all = readAll();
    expect(all.map((r) => r.cmd)).toEqual(["goto", "click", "fill"]);
  });

  it("creates the parent directory if missing", () => {
    process.env.PWL_TELEMETRY_PATH = join(tmpRoot, "deep", "nested", "log.jsonl");
    record(sample());
    const all = readAll();
    expect(all).toHaveLength(1);
  });

  it("does not write when disabled", () => {
    process.env.PWL_NO_TELEMETRY = "1";
    record(sample());
    expect(readAll()).toEqual([]);
  });

  it("never throws on a write failure", () => {
    // Force an unwritable path: a directory where the file should be.
    process.env.PWL_TELEMETRY_PATH = tmpRoot; // tmpRoot is a directory
    expect(() => record(sample())).not.toThrow();
  });

  it("readAll returns empty when file missing", () => {
    expect(readAll()).toEqual([]);
  });

  it("readAll skips malformed lines", () => {
    writeFileSync(
      logFile,
      [
        JSON.stringify(sample({ cmd: "click" })),
        "not json",
        JSON.stringify(sample({ cmd: "fill" })),
        "{partial",
      ].join("\n") + "\n",
    );
    const all = readAll();
    expect(all).toHaveLength(2);
    expect(all.map((r) => r.cmd)).toEqual(["click", "fill"]);
  });

  it("readAll skips records with unknown schema version", () => {
    writeFileSync(
      logFile,
      [JSON.stringify({ ...sample(), v: 99 }), JSON.stringify(sample())].join("\n") + "\n",
    );
    expect(readAll()).toHaveLength(1);
  });
});

describe("clear", () => {
  it("deletes the log file", () => {
    record(sample());
    expect(readAll()).toHaveLength(1);
    clear();
    expect(readAll()).toEqual([]);
  });

  it("is a no-op when the log file is absent", () => {
    expect(() => clear()).not.toThrow();
  });
});

describe("hostnameFromUrl", () => {
  it("extracts hostname from a full URL", () => {
    expect(hostnameFromUrl("https://example.com/path?q=1")).toBe("example.com");
  });

  it("returns undefined for invalid URLs", () => {
    expect(hostnameFromUrl("not a url")).toBeUndefined();
  });

  it("returns undefined for an undefined input", () => {
    expect(hostnameFromUrl(undefined)).toBeUndefined();
  });

  it("preserves subdomain", () => {
    expect(hostnameFromUrl("https://console.cloud.google.com/billing")).toBe(
      "console.cloud.google.com",
    );
  });
});

describe("aggregate", () => {
  it("returns zeroes for an empty list", () => {
    const s = aggregate([]);
    expect(s.records).toBe(0);
    expect(s.byCommand).toEqual({});
  });

  it("counts calls per command", () => {
    const s = aggregate([
      sample({ cmd: "click", ok: true }),
      sample({ cmd: "click", ok: false, error: "not found" }),
      sample({ cmd: "fill", ok: true }),
    ]);
    expect(s.byCommand.click.count).toBe(2);
    expect(s.byCommand.click.okPct).toBe(50);
    expect(s.byCommand.fill.count).toBe(1);
    expect(s.byCommand.fill.okPct).toBe(100);
  });

  it("computes average wall time per command", () => {
    const s = aggregate([
      sample({ cmd: "click", wallMs: 100 }),
      sample({ cmd: "click", wallMs: 300 }),
    ]);
    expect(s.byCommand.click.avgWallMs).toBe(200);
  });

  it("aggregates snapshot token reductions", () => {
    const s = aggregate([
      sample({ cmd: "snapshot", tokensRaw: 1000, tokensOut: 700 }),
      sample({ cmd: "snapshot", tokensRaw: 2000, tokensOut: 1300 }),
    ]);
    expect(s.snapshot.count).toBe(2);
    expect(s.snapshot.totalRaw).toBe(3000);
    expect(s.snapshot.totalOut).toBe(2000);
    expect(s.snapshot.pct).toBeCloseTo(-33.33, 1);
  });

  it("groups errors and sorts by count desc", () => {
    const s = aggregate([
      sample({ ok: false, error: "ambiguous", cmd: "click" }),
      sample({ ok: false, error: "ambiguous", cmd: "click" }),
      sample({ ok: false, error: "not found", cmd: "fill" }),
    ]);
    expect(s.errors[0].error).toBe("ambiguous");
    expect(s.errors[0].count).toBe(2);
    expect(s.errors[0].byCmd.click).toBe(2);
    expect(s.errors[1].error).toBe("not found");
  });

  it("ranks top hosts by count", () => {
    const s = aggregate([
      sample({ host: "a.com" }),
      sample({ host: "b.com" }),
      sample({ host: "a.com" }),
    ]);
    expect(s.topHosts[0]).toEqual({ host: "a.com", count: 2 });
    expect(s.topHosts[1]).toEqual({ host: "b.com", count: 1 });
  });

  it("ignores snapshot records missing token data", () => {
    const s = aggregate([sample({ cmd: "snapshot" })]);
    expect(s.snapshot.count).toBe(0);
  });

  it("aggregates raw command stats with opKinds", () => {
    const s = aggregate([
      sample({ cmd: "raw", argTokens: 100, stdoutTokens: 50, opKinds: ["goto", "click"] }),
      sample({ cmd: "raw", argTokens: 200, stdoutTokens: 80, opKinds: ["click", "evaluate"] }),
      sample({ cmd: "click" }), // non-raw should be ignored by raw stats
    ]);
    expect(s.raw.count).toBe(2);
    expect(s.raw.totalArgTokens).toBe(300);
    expect(s.raw.totalStdoutTokens).toBe(130);
    expect(s.raw.opKindCounts).toEqual([
      { op: "click", count: 2 },
      { op: "goto", count: 1 },
      { op: "evaluate", count: 1 },
    ]);
  });

  it("counts errKind occurrences across failed records", () => {
    const s = aggregate([
      sample({ ok: false, errKind: "timeout" }),
      sample({ ok: false, errKind: "timeout" }),
      sample({ ok: false, errKind: "spawn" }),
      sample({ ok: true }), // ok records ignored even if errKind set
    ]);
    expect(s.errKinds).toEqual([
      { kind: "timeout", count: 2 },
      { kind: "spawn", count: 1 },
    ]);
  });
});

describe("classifyExecError", () => {
  it("returns 'spawn' for ENOENT", () => {
    expect(classifyExecError({ code: "ENOENT" })).toBe("spawn");
  });
  it("returns 'spawn' for EACCES", () => {
    expect(classifyExecError({ code: "EACCES" })).toBe("spawn");
  });
  it("returns 'timeout' when child was killed by SIGTERM", () => {
    expect(classifyExecError({ killed: true, signal: "SIGTERM" })).toBe("timeout");
  });
  it("returns 'timeout' when child was killed by SIGKILL", () => {
    expect(classifyExecError({ killed: true, signal: "SIGKILL" })).toBe("timeout");
  });
  it("returns 'exit' for plain non-zero exit", () => {
    expect(classifyExecError({ code: 1 })).toBe("exit");
  });
  it("returns 'timeout' for playwriter's eval sandbox timeout in stderr", () => {
    expect(
      classifyExecError({ code: 1, stderr: "Error executing code: Code execution timed out after 30000ms\n  at ..." }),
    ).toBe("timeout");
  });
  it("returns 'timeout' for the eval timeout even when only e.message carries it", () => {
    expect(
      classifyExecError({ code: 1, message: "Command failed: ...\nError executing code: Code execution timed out after 30000ms" }),
    ).toBe("timeout");
  });
  it("returns 'exit' for null/undefined input", () => {
    expect(classifyExecError(null)).toBe("exit");
    expect(classifyExecError(undefined)).toBe("exit");
  });
});

describe("sanitizeExecError", () => {
  it("prefers e.stderr over e.message when present", () => {
    const e = { stderr: "page.goto: Timeout 25000ms exceeded.", message: "Command failed: playwriter -s 1 -e <huge JS>..." };
    expect(sanitizeExecError(e)).toBe("page.goto: Timeout 25000ms exceeded.");
  });
  it("strips single-line 'Command failed: ...' prefix from e.message", () => {
    const e = { message: "Command failed: playwriter -s 1 -e foo\nactual error here" };
    expect(sanitizeExecError(e)).toBe("actual error here");
  });
  it("keeps only the last 5 non-empty lines when message contains an embedded JS dump", () => {
    const noise = Array.from({ length: 30 }, (_, i) => `    const line${i} = ${i};`).join("\n");
    const e = { message: `Command failed: playwriter -s 1 -e \n${noise}\npage.click: Timeout 5000ms exceeded.\n  - waiting for locator\n  - 1 retries` };
    const out = sanitizeExecError(e);
    expect(out.split("\n").length).toBeLessThanOrEqual(5);
    expect(out).toContain("page.click: Timeout 5000ms exceeded.");
    expect(out).not.toContain("const line0");
  });
  it("preserves pwl hints when trimming long Playwright stacks", () => {
    const stack = Array.from({ length: 12 }, (_, i) => `    at frame${i}`).join("\n");
    const e = {
      message:
        `Error executing code: browserContext.newPage: Protocol error (Target.createTarget): Debugger is not attached\n` +
        `${stack}\n` +
        `[pwl] Selected profile b@example.com has no active Playwriter tab. Close: pwl session close other-agent`,
    };
    const out = sanitizeExecError(e);
    expect(out).toContain("Target.createTarget");
    expect(out).toContain("[pwl] Selected profile b@example.com");
    expect(out).not.toContain("at frame0");
  });
  it("caps output at 400 characters", () => {
    const e = { stderr: "x".repeat(2000) };
    expect(sanitizeExecError(e).length).toBeLessThanOrEqual(400);
  });
  it("returns 'unknown error' for empty input", () => {
    expect(sanitizeExecError({})).toBe("unknown error");
    expect(sanitizeExecError(null)).toBe("unknown error");
  });
  it("preserves a short, JS-free error verbatim (minus the prefix)", () => {
    const e = { message: "Command failed: playwriter -s 1 -e page.url()\nElement is not visible" };
    expect(sanitizeExecError(e)).toBe("Element is not visible");
  });
});

describe("suggestPrimitive", () => {
  it("returns null for empty / undefined input", () => {
    expect(suggestPrimitive(undefined)).toBeNull();
    expect(suggestPrimitive("")).toBeNull();
  });

  it("suggests `pwl url` for bare page.url()", () => {
    expect(suggestPrimitive("page.url()")).toBe("pwl url");
  });
  it("suggests `pwl url` for console.log(page.url())", () => {
    expect(suggestPrimitive("console.log(page.url())")).toBe("pwl url");
  });
  it("suggests `pwl url` even with a trailing semicolon", () => {
    expect(suggestPrimitive("page.url();")).toBe("pwl url");
  });

  it("suggests `pwl goto <url>` for a bare goto", () => {
    expect(suggestPrimitive('await page.goto("https://example.com")')).toBe(
      "pwl goto https://example.com",
    );
  });
  it("suggests `pwl goto` even when goto has an options object", () => {
    expect(
      suggestPrimitive('await page.goto("https://example.com", { waitUntil: "domcontentloaded" })'),
    ).toBe("pwl goto https://example.com");
  });

  it("suggests `pwl screenshot <path>` for a screenshot with a path", () => {
    expect(suggestPrimitive('await page.screenshot({ path: "/tmp/shot.png" })')).toBe(
      "pwl screenshot /tmp/shot.png",
    );
  });
  it("preserves --full-page when fullPage:true is set", () => {
    expect(
      suggestPrimitive('await page.screenshot({ path: "/tmp/shot.png", fullPage: true })'),
    ).toBe("pwl screenshot /tmp/shot.png --full-page");
  });
  it("does not suggest screenshot when no path is given (buffer-mode)", () => {
    expect(suggestPrimitive('await page.screenshot({ type: "jpeg" })')).toBeNull();
  });

  it("suggests an indexed action lookup for a bare getByRole().click()", () => {
    expect(
      suggestPrimitive('await page.getByRole("button", { name: "Save" }).click()'),
    ).toBe('pwl actions --find="Save"');
  });
  it("suggests an indexed action lookup for a bare getByRole().fill()", () => {
    expect(
      suggestPrimitive('await page.getByRole("textbox", { name: "Email" }).fill("a@b.com")'),
    ).toBe('pwl actions --find="Email"');
  });

  it("does not suggest anything for a multi-statement payload", () => {
    const code = `await page.goto("https://example.com"); await page.getByRole("button", { name: "Save" }).click()`;
    expect(suggestPrimitive(code)).toBeNull();
  });
  it("does not suggest anything for a multi-line block", () => {
    const code = `const x = page.url();\nconsole.log(x);`;
    expect(suggestPrimitive(code)).toBeNull();
  });
  it("does not suggest anything for chained ops the primitive can't model", () => {
    expect(
      suggestPrimitive('await page.getByRole("button", { name: "Save" }).first().click()'),
    ).toBeNull();
  });
});

describe("detectOpKinds", () => {
  it("returns undefined for empty input", () => {
    expect(detectOpKinds(undefined)).toBeUndefined();
    expect(detectOpKinds("")).toBeUndefined();
  });
  it("detects common playwright methods", () => {
    const ops = detectOpKinds(`await page.goto("https://x"); await page.getByRole("button").click();`);
    expect(ops).toContain("goto");
    expect(ops).toContain("getByRole");
    expect(ops).toContain("click");
  });
  it("dedups repeated method calls", () => {
    const ops = detectOpKinds(`await x.click(); await y.click();`);
    expect(ops?.filter((o) => o === "click").length).toBe(1);
  });
  it("returns undefined when no patterns match", () => {
    expect(detectOpKinds(`const x = 1 + 2;`)).toBeUndefined();
  });
});

describe("detectHostFromCode", () => {
  it("extracts hostname from page.goto literal", () => {
    expect(detectHostFromCode(`await page.goto("https://example.com/path")`)).toBe("example.com");
  });
  it("works with single quotes and backticks", () => {
    expect(detectHostFromCode(`page.goto('https://a.com')`)).toBe("a.com");
    expect(detectHostFromCode("page.goto(`https://b.com`)")).toBe("b.com");
  });
  it("returns undefined when no goto literal present", () => {
    expect(detectHostFromCode(`page.click("Submit")`)).toBeUndefined();
  });
  it("returns undefined for invalid url", () => {
    expect(detectHostFromCode(`page.goto("not a url")`)).toBeUndefined();
  });
});
