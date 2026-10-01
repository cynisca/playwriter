// Local-only invocation telemetry for `pwl`. Each invocation appends one
// JSON line to ~/.cache/pwl/telemetry.jsonl. The wrapper records command
// metadata (no page content, no fill values, no full URLs). Disabled by
// setting PWL_NO_TELEMETRY=1 in the environment.
//
// Schema: see TelemetryRecord. Each record carries an explicit `v` so we
// can evolve the schema without breaking historical reads.

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

export interface TelemetryRecord {
  v: 1;
  ts: number; // ms since epoch
  cmd: string; // click | fill | goto | press | wait | url | screenshot | snapshot | raw | session | stats | unknown
  session?: string;
  flags?: Record<string, string | true>;
  ok: boolean;
  error?: string;
  errKind?: "timeout" | "spawn" | "exit" | "missing-output" | "action" | "no-browser" | "relay-down";
  role?: string;
  count?: number;
  argTokens?: number;
  stdoutTokens?: number;
  stderrTokens?: number;
  tokensRaw?: number; // pre-pipeline (snapshot only)
  tokensOut?: number; // post-pipeline (snapshot only)
  wallMs: number;
  host?: string;
  opKinds?: string[]; // raw only: detected playwright methods in -e code
}

// Classify a pExecFile rejection so the telemetry log distinguishes
// "playwriter binary missing" from "child timed out" from "child exited
// non-zero". `e.killed && signal === SIGTERM` is node's signature for
// the execFile timeout firing; ENOENT means spawn never reached the
// binary; anything else is a non-zero exit from playwriter itself.
export function classifyExecError(e: any): "timeout" | "spawn" | "exit" | "no-browser" | "relay-down" {
  if (!e) return "exit";
  if (e.code === "ENOENT" || e.code === "EACCES") return "spawn";
  if (e.killed && (e.signal === "SIGTERM" || e.signal === "SIGKILL")) return "timeout";
  const stderr = typeof e.stderr === "string" ? e.stderr : "";
  const message = typeof e.message === "string" ? e.message : "";
  const text = `${stderr}\n${message}`;
  // Relay unreachable: the direct-relay client's fetch (and its boot retry)
  // failed. These are connection-layer failures, distinct from a non-zero
  // playwriter exit — surface them so a down/bouncing relay is obvious.
  if (/fetch failed|ECONNREFUSED|ECONNRESET|relay HTTP 5\d\d|socket hang up/i.test(text)) {
    return "relay-down";
  }
  // Extension disconnected: the lazy-create path couldn't find a connected
  // browser. The single most likely failure in real use (idle/closed
  // extension), so it gets its own kind rather than hiding in "exit".
  if (/No browser connected|Extension not connected|EXTENSION_NOT_CONNECTED/i.test(text)) {
    return "no-browser";
  }
  // playwriter's eval sandbox enforces its own 30s execution cap and reports
  // "Error executing code: Code execution timed out after 30000ms" on stderr
  // before exiting non-zero. Surface those as 'timeout' so pwl stats
  // distinguishes them from generic non-zero exits.
  if (/Code execution timed out after \d+ms/.test(text)) {
    return "timeout";
  }
  return "exit";
}

// Node's execFile rejection wraps the child's command + stderr into a single
// `Command failed: <full argv>\n<stderr>` string on e.message. For `pwl` that
// argv contains the entire generated -e JS payload (often >300 tokens), which
// then ends up echoed into our stderr and the telemetry `error` field — wasted
// tokens on every action failure. Prefer e.stderr (the actual playwriter error)
// and strip the command-echo prefix when falling back to e.message.
export function sanitizeExecError(e: any): string {
  const stderr: string = e?.stderr ? String(e.stderr).trim() : "";
  const fallback: string =
    typeof e?.message === "string" ? e.message : typeof e === "string" ? e : "";
  let msg: string = stderr || fallback;
  // Single-line "Command failed: playwriter ..." prefix (no embedded JS) — strip it.
  msg = msg.replace(/^Command failed: [^\n]*\n?/, "");
  // Multi-line case: the message starts with "Command failed: playwriter -s N -e <huge JS code...>"
  // followed by the real error. The JS code echo can be hundreds of tokens.
  // Fall back to last 5 non-empty lines, which contain the actual playwright error.
  const lines = msg.split("\n").map((l) => l.trimEnd()).filter((l) => l.length > 0);
  const pwlHint = lines.find((line) => line.startsWith("[pwl] "));
  const errorLine = lines.find((line) => line.startsWith("Error executing code:"));
  if (pwlHint && errorLine) {
    msg = `${errorLine}\n${pwlHint}`;
  } else if (lines.length > 5) msg = lines.slice(-5).join("\n");
  else msg = lines.join("\n");
  if (msg.length > 400) msg = msg.slice(0, 400);
  return msg || "unknown error";
}

// Detect playwright methods in a raw -e snippet so the telemetry log
// can show which APIs agents actually reach for. Order is deterministic
// (sorted) and duplicates are dropped. Returns undefined if nothing
// matched so empty arrays don't litter the log.
const OP_PATTERNS: Array<[string, RegExp]> = [
  ["goto", /\bpage\.goto\(/],
  ["evaluate", /\bpage\.evaluate\(/],
  ["click", /\.click\(/],
  ["fill", /\.fill\(/],
  ["type", /\.type\(/],
  ["press", /\.press\(/],
  ["getByRole", /\bgetByRole\(/],
  ["getByText", /\bgetByText\(/],
  ["getByLabel", /\bgetByLabel\(/],
  ["getByTestId", /\bgetByTestId\(/],
  ["locator", /\.locator\(/],
  ["waitFor", /\.waitFor\(/],
  ["waitForSelector", /\bwaitForSelector\(/],
  ["waitForLoadState", /\bwaitForLoadState\(/],
  ["waitForURL", /\bwaitForURL\(/],
  ["screenshot", /\.screenshot\(/],
  ["snapshot", /\bsnapshot\(/],
  ["url", /\bpage\.url\(\)/],
  ["title", /\bpage\.title\(/],
  ["content", /\bpage\.content\(/],
];

export function detectOpKinds(code: string | undefined): string[] | undefined {
  if (!code) return undefined;
  const found: string[] = [];
  for (const [name, re] of OP_PATTERNS) {
    if (re.test(code)) found.push(name);
  }
  return found.length ? found : undefined;
}

// Best-effort URL extraction from a raw -e snippet so we attribute raw
// invocations to a host. Picks the first goto-like literal we see.
const URL_LITERAL = /\bpage\.goto\(\s*["'`]([^"'`]+)["'`]/;
export function detectHostFromCode(code: string | undefined): string | undefined {
  if (!code) return undefined;
  const m = URL_LITERAL.exec(code);
  return m ? hostnameFromUrl(m[1]) : undefined;
}

// Detect raw -e payloads that are one-liner equivalents of a `pwl` primitive
// and return the suggested replacement command. Used to print a one-line tip
// on stderr after the call completes — no behavior change, just a nudge.
//
// Conservative by design: returns null whenever the code looks like it does
// more than one thing (multiple statements, chained ops after a navigation,
// etc.). False positives here would erode trust in the tip.
export function suggestPrimitive(code: string | undefined): string | null {
  if (!code) return null;
  const trimmed = code.trim();
  // Strip a trailing semicolon so single-statement payloads with/without
  // one normalize. Anything more complex (multiple `;` or newlines with
  // multiple non-empty lines) is treated as multi-op → no suggestion.
  const body = trimmed.replace(/;\s*$/, "");
  const nonEmptyLines = body.split("\n").map((l) => l.trim()).filter((l) => l.length > 0 && !l.startsWith("//"));
  const isSingleStatement =
    nonEmptyLines.length === 1 && !nonEmptyLines[0].slice(0, -1).includes(";");
  if (!isSingleStatement) return null;
  const stmt = nonEmptyLines[0];

  // page.url() — optionally wrapped in console.log / await / return.
  if (/^(?:console\.log\(\s*)?(?:await\s+)?(?:return\s+)?page\.url\(\)\s*\)?$/.test(stmt)) {
    return "pwl url";
  }
  // page.goto("URL") — alone, no chained waitFor / extra options matter.
  const gotoMatch = /^await\s+page\.goto\(\s*["'`]([^"'`]+)["'`]\s*(?:,\s*\{[^}]*\}\s*)?\)$/.exec(stmt);
  if (gotoMatch) return `pwl goto ${gotoMatch[1]}`;
  // page.screenshot({ path: "X" }) — only when a path is given.
  const shotMatch = /^await\s+page\.screenshot\(\s*\{[^}]*\bpath:\s*["'`]([^"'`]+)["'`][^}]*\}\s*\)$/.exec(stmt);
  if (shotMatch) {
    const fullPage = /\bfullPage:\s*true\b/.test(stmt) ? " --full-page" : "";
    return `pwl screenshot ${shotMatch[1]}${fullPage}`;
  }
  // Indexed actions are the default interaction path. A raw role action can
  // only be replaced after observing the current table, so suggest that first
  // step instead of the legacy name-based primitive.
  const clickMatch = /^await\s+page\.getByRole\(\s*["'`][^"'`]+["'`]\s*,\s*\{\s*name:\s*["'`]([^"'`]+)["'`]\s*\}\s*\)\.click\(\s*\)$/.exec(stmt);
  if (clickMatch) return `pwl actions --find="${clickMatch[1]}"`;
  // page.getByRole("role", { name: "N" }).fill("V")
  const fillMatch = /^await\s+page\.getByRole\(\s*["'`][^"'`]+["'`]\s*,\s*\{\s*name:\s*["'`]([^"'`]+)["'`]\s*\}\s*\)\.fill\(\s*["'`][^"'`]*["'`]\s*\)$/.exec(stmt);
  if (fillMatch) return `pwl actions --find="${fillMatch[1]}"`;
  return null;
}

const DEFAULT_LOG_PATH = join(homedir(), ".cache", "pwl", "telemetry.jsonl");

function envPath(): string {
  return process.env.PWL_TELEMETRY_PATH ?? DEFAULT_LOG_PATH;
}

export function logPath(): string {
  return envPath();
}

export function isDisabled(): boolean {
  return process.env.PWL_NO_TELEMETRY === "1" || process.env.PWL_NO_TELEMETRY === "true";
}

// Best-effort append; never throws. Failure to write must not break the
// surrounding pwl command.
export function record(r: TelemetryRecord): void {
  if (isDisabled()) return;
  try {
    const path = envPath();
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, JSON.stringify(r) + "\n", "utf8");
  } catch {
    // swallow
  }
}

export function readAll(): TelemetryRecord[] {
  const path = envPath();
  if (!existsSync(path)) return [];
  const out: TelemetryRecord[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === "object" && parsed.v === 1) {
        out.push(parsed as TelemetryRecord);
      }
    } catch {
      // skip malformed lines (forward-compat with future schema)
    }
  }
  return out;
}

export function clear(): void {
  const path = envPath();
  rmSync(path, { force: true });
}

export function hostnameFromUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}

// ── Aggregation helpers used by `pwl stats` ──────────────────────────

export interface CommandStats {
  count: number;
  okCount: number;
  okPct: number;
  avgWallMs: number;
}

export interface SnapshotStats {
  count: number;
  totalRaw: number;
  totalOut: number;
  pct: number; // (out - raw) / raw * 100, negative is savings
}

export interface ErrorStats {
  error: string;
  count: number;
  byCmd: Record<string, number>;
}

export interface RawStats {
  count: number;
  totalArgTokens: number;
  totalStdoutTokens: number;
  opKindCounts: Array<{ op: string; count: number }>;
}

export interface Stats {
  records: number;
  spanMs: number; // span between first and last record
  byCommand: Record<string, CommandStats>;
  snapshot: SnapshotStats;
  raw: RawStats;
  errors: ErrorStats[];
  errKinds: Array<{ kind: string; count: number }>;
  topHosts: Array<{ host: string; count: number }>;
  // Per-session (per-agent) activity — confirms each agent drives its own
  // session and surfaces per-agent error rates during a multi-agent run.
  sessions: Array<{ session: string; count: number; okPct: number }>;
}

export function aggregate(records: TelemetryRecord[]): Stats {
  if (records.length === 0) {
    return {
      records: 0,
      spanMs: 0,
      byCommand: {},
      snapshot: { count: 0, totalRaw: 0, totalOut: 0, pct: 0 },
      raw: { count: 0, totalArgTokens: 0, totalStdoutTokens: 0, opKindCounts: [] },
      errors: [],
      errKinds: [],
      topHosts: [],
      sessions: [],
    };
  }

  const byCommand: Record<string, { count: number; okCount: number; wallMsSum: number }> = {};
  let snapCount = 0;
  let snapRaw = 0;
  let snapOut = 0;
  let rawCount = 0;
  let rawArgToks = 0;
  let rawStdoutToks = 0;
  const opMap = new Map<string, number>();
  const errKindMap = new Map<string, number>();
  const errorMap = new Map<string, { count: number; byCmd: Record<string, number> }>();
  const hostMap = new Map<string, number>();
  const sessionMap = new Map<string, { count: number; okCount: number }>();
  let firstTs = records[0].ts;
  let lastTs = records[0].ts;

  for (const r of records) {
    if (r.ts < firstTs) firstTs = r.ts;
    if (r.ts > lastTs) lastTs = r.ts;

    const cmd = r.cmd || "unknown";
    if (!byCommand[cmd]) byCommand[cmd] = { count: 0, okCount: 0, wallMsSum: 0 };
    byCommand[cmd].count++;
    if (r.ok) byCommand[cmd].okCount++;
    byCommand[cmd].wallMsSum += r.wallMs ?? 0;

    if (cmd === "snapshot" && r.tokensRaw != null && r.tokensOut != null) {
      snapCount++;
      snapRaw += r.tokensRaw;
      snapOut += r.tokensOut;
    }

    if (cmd === "raw") {
      rawCount++;
      rawArgToks += r.argTokens ?? 0;
      rawStdoutToks += r.stdoutTokens ?? 0;
      if (r.opKinds) {
        for (const op of r.opKinds) opMap.set(op, (opMap.get(op) ?? 0) + 1);
      }
    }

    if (!r.ok && r.errKind) {
      errKindMap.set(r.errKind, (errKindMap.get(r.errKind) ?? 0) + 1);
    }
    if (!r.ok && r.error) {
      const e = errorMap.get(r.error) ?? { count: 0, byCmd: {} };
      e.count++;
      e.byCmd[cmd] = (e.byCmd[cmd] ?? 0) + 1;
      errorMap.set(r.error, e);
    }

    if (r.host) hostMap.set(r.host, (hostMap.get(r.host) ?? 0) + 1);

    if (r.session) {
      const s = sessionMap.get(r.session) ?? { count: 0, okCount: 0 };
      s.count++;
      if (r.ok) s.okCount++;
      sessionMap.set(r.session, s);
    }
  }

  const cmdStats: Record<string, CommandStats> = {};
  for (const [cmd, v] of Object.entries(byCommand)) {
    cmdStats[cmd] = {
      count: v.count,
      okCount: v.okCount,
      okPct: v.count === 0 ? 0 : (v.okCount / v.count) * 100,
      avgWallMs: v.count === 0 ? 0 : v.wallMsSum / v.count,
    };
  }

  const errors: ErrorStats[] = [...errorMap.entries()]
    .map(([error, v]) => ({ error, count: v.count, byCmd: v.byCmd }))
    .sort((a, b) => b.count - a.count);

  const topHosts = [...hostMap.entries()]
    .map(([host, count]) => ({ host, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);

  const opKindCounts = [...opMap.entries()]
    .map(([op, count]) => ({ op, count }))
    .sort((a, b) => b.count - a.count);

  const errKinds = [...errKindMap.entries()]
    .map(([kind, count]) => ({ kind, count }))
    .sort((a, b) => b.count - a.count);

  return {
    records: records.length,
    spanMs: lastTs - firstTs,
    byCommand: cmdStats,
    snapshot: {
      count: snapCount,
      totalRaw: snapRaw,
      totalOut: snapOut,
      pct: snapRaw === 0 ? 0 : ((snapOut - snapRaw) / snapRaw) * 100,
    },
    raw: {
      count: rawCount,
      totalArgTokens: rawArgToks,
      totalStdoutTokens: rawStdoutToks,
      opKindCounts,
    },
    errors,
    errKinds,
    topHosts,
    sessions: [...sessionMap.entries()]
      .map(([session, v]) => ({ session, count: v.count, okPct: v.count === 0 ? 0 : (v.okCount / v.count) * 100 }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 12),
  };
}
