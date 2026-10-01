// Relay client — talk to the long-running playwriter relay directly instead of
// spawning a `playwriter` node process per call (saves a full node cold-start
// on every action). The relay enforces the timeout and runs the code in the
// session's executor; our -e payloads still write their result to a tmp file
// that we read back, so the result protocol is unchanged.
//
// Extracted from bin/pwl.ts so the session-resolution + relay-execute logic is
// pure and importable for tests. Behavior is identical to the inlined version:
// the only seam is that `resolveSession` takes the `fail` callback (so the CLI
// keeps its process.exit(1) semantics) and `ensureRelay` takes the relay-boot
// exec function (so tests don't spawn a real `playwriter`).

import { execFile } from "node:child_process";
import { promisify } from "node:util";

const pExecFile = promisify(execFile);

// Resolve the relay base URL at call time so tests can point PLAYWRITER_RELAY_URL
// at a dummy host. Mirrors the original `RELAY_URL` const but is read lazily so
// env changes between calls are honored.
export function relayUrl(): string {
  return process.env.PLAYWRITER_RELAY_URL ?? "http://127.0.0.1:19988";
}

async function relayPost(path: string, payload: unknown): Promise<Response> {
  return fetch(`${relayUrl()}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
}

async function relayGet(path: string): Promise<Response> {
  return fetch(`${relayUrl()}${path}`);
}

interface ExtensionStatus {
  extensionId: string;
  stableKey?: string;
  activeTargets: number;
  profile?: { email?: string };
}

interface SessionStatus {
  id: string | number;
  extensionId: string | null;
  profile?: { email?: string } | null;
}

interface ExtensionsStatusPayload {
  extensions: ExtensionStatus[];
}

interface SessionsPayload {
  sessions: SessionStatus[];
}

async function readRelayJson<T>(path: string): Promise<T | null> {
  try {
    const response = await relayGet(path);
    if (!response.ok) return null;
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

async function buildProfileConflictHint(extensionId: string): Promise<string | null> {
  const status = await readRelayJson<ExtensionsStatusPayload>("/extensions/status");
  const extensions = status?.extensions || [];
  const target = extensions.find((extension) => {
    return extension.extensionId === extensionId || extension.stableKey === extensionId;
  });
  if (!target || target.activeTargets > 0) return null;

  const blockingExtensions = extensions.filter((extension) => {
    return (extension.stableKey || extension.extensionId) !== (target.stableKey || target.extensionId) && extension.activeTargets > 0;
  });
  if (blockingExtensions.length === 0) return null;

  const blockingExtensionIds = new Set(
    blockingExtensions.map((extension) => {
      return extension.stableKey || extension.extensionId;
    }),
  );
  const sessionsPayload = await readRelayJson<SessionsPayload>("/cli/sessions");
  const sessionsToClose = (sessionsPayload?.sessions || []).filter((session) => {
    return !!session.extensionId && blockingExtensionIds.has(session.extensionId);
  });
  const profileLabel = target.profile?.email || extensionId;
  if (sessionsToClose.length === 0) {
    return `Selected profile ${profileLabel} has no active Playwriter tab, while another Chrome profile does. Close Playwriter tabs in the other profile, then retry.`;
  }
  const blockingSessionIds = sessionsToClose
    .map((session) => {
      return String(session.id);
    })
    .join(", ");
  return `Selected profile ${profileLabel} has no active Playwriter tab, while another Chrome profile does. Close blocking session(s), then retry. Sessions: ${blockingSessionIds}. Command: pwl session close <id>`;
}

// Resolve the session a command targets. Precedence:
//   1. explicit -s <id>        — power-user override
//   2. PLAYWRITER_SESSION env   — explicit pin
//   3. CLAUDE_CODE_SESSION_ID   — each Claude Code agent gets its own session
//                                 (and, via the forked relay, its own tab)
// The forked playwriter lazily creates a session + dedicated tab for ANY id,
// so distinct agents are isolated automatically — no pool, no lease.
//
// `fail` is injected so the CLI can keep its `process.exit(1)` behavior while
// tests can pass a throwing stub.
export function resolveSession(
  label: string,
  sFlag: string | undefined,
  fail: (msg: string) => never,
): string {
  // Pick the first source that's actually set — treat empty/whitespace as
  // unset so an exported-but-empty PLAYWRITER_SESSION="" falls through to the
  // agent id rather than counting as a (blank) session.
  const s = [sFlag, process.env.PLAYWRITER_SESSION, process.env.CLAUDE_CODE_SESSION_ID]
    .map((v) => v?.trim())
    .find((v): v is string => !!v);
  if (!s) {
    fail(
      `${label} needs a session: pass -s <id>, set PLAYWRITER_SESSION, ` +
        `or run inside Claude Code (CLAUDE_CODE_SESSION_ID is used automatically)`,
    );
  }
  return s;
}

// Boot the relay (idempotent) by invoking the playwriter CLI once, then wait
// for the port. Only hit on a cold ECONNREFUSED. The exec function is injectable
// so tests don't spawn a real `playwriter`.
export async function ensureRelay(
  exec: (cmd: string, args: string[]) => Promise<unknown> = (cmd, args) => pExecFile(cmd, args),
): Promise<void> {
  try {
    await exec("playwriter", ["session", "list"]);
  } catch {
    // ignore — the call's purpose is the side effect of starting the relay
  }
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`${relayUrl()}/cli/sessions`);
      if (r.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((res) => setTimeout(res, 100));
  }
}

// Run code in `session` via the relay. Throws an execFile-shaped Error on
// failure so the existing sanitize/classify error handling keeps working
// unchanged (relay timeout text matches the "timed out" classifier).
//
// `ensure` is injectable so tests can exercise the cold-relay retry without
// spawning a real `playwriter`; production callers use the default.
export async function relayExecute(
  session: string,
  code: string,
  timeoutMs = 30000,
  ensure: () => Promise<void> = ensureRelay,
): Promise<void> {
  // Optional profile pin so a brand-new session resolves to a specific Chrome
  // profile instead of the relay's "exactly one active extension" fallback,
  // which is ambiguous (and fails) when multiple profiles are connected at
  // once. Unset by default — zero behavior change for single-profile use.
  const extensionId = process.env.PWL_PROFILE?.trim() || undefined;
  const payload = { sessionId: session, code, timeout: timeoutMs, cwd: process.cwd(), extensionId };
  let res: Response;
  try {
    res = await relayPost("/cli/execute", payload);
  } catch {
    await ensure();
    res = await relayPost("/cli/execute", payload);
  }
  let result: any = {};
  try {
    result = await res.json();
  } catch {
    // non-JSON body
  }
  if (!res.ok || result?.isError) {
    const msg = String(result?.text || result?.error || `relay HTTP ${res.status}`);
    const hint =
      extensionId && /Debugger is not attached|Target\.createTarget|canceled_by_user/i.test(msg)
        ? await buildProfileConflictHint(extensionId)
        : null;
    const message = hint ? `${msg}\n\n[pwl] ${hint}` : msg;
    const err: any = new Error(message);
    err.stderr = message;
    err.code = res.ok ? 1 : res.status;
    throw err;
  }
}
