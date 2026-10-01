import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resolveSession,
  relayExecute,
  ensureRelay,
  relayUrl,
} from "../bench/relay.ts";

// These tests exercise the relay client extracted from bin/pwl.ts. `fetch` is
// stubbed via vi.stubGlobal so no real relay is contacted, and `ensureRelay`'s
// exec is injected so no real `playwriter` is spawned.

const DUMMY_RELAY = "http://relay.test:9999";

// A throwing stand-in for the CLI's `fail` (which calls process.exit(1)). Lets
// us assert resolveSession's failure path without killing the test process.
const throwingFail = (msg: string): never => {
  throw new Error(`FAIL: ${msg}`);
};

let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  savedEnv = {
    PLAYWRITER_SESSION: process.env.PLAYWRITER_SESSION,
    CLAUDE_CODE_SESSION_ID: process.env.CLAUDE_CODE_SESSION_ID,
    PLAYWRITER_RELAY_URL: process.env.PLAYWRITER_RELAY_URL,
    PWL_PROFILE: process.env.PWL_PROFILE,
  };
  delete process.env.PLAYWRITER_SESSION;
  delete process.env.CLAUDE_CODE_SESSION_ID;
  delete process.env.PWL_PROFILE;
  process.env.PLAYWRITER_RELAY_URL = DUMMY_RELAY;
});

afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("relayUrl", () => {
  it("respects PLAYWRITER_RELAY_URL override", () => {
    expect(relayUrl()).toBe(DUMMY_RELAY);
  });

  it("defaults to the local relay when unset", () => {
    delete process.env.PLAYWRITER_RELAY_URL;
    expect(relayUrl()).toBe("http://127.0.0.1:19988");
  });
});

describe("resolveSession", () => {
  it("prefers the explicit -s flag over everything", () => {
    process.env.PLAYWRITER_SESSION = "env-pinned";
    process.env.CLAUDE_CODE_SESSION_ID = "agent-id";
    expect(resolveSession("click", "explicit", throwingFail)).toBe("explicit");
  });

  it("falls back to PLAYWRITER_SESSION when no flag is given", () => {
    process.env.PLAYWRITER_SESSION = "env-pinned";
    process.env.CLAUDE_CODE_SESSION_ID = "agent-id";
    expect(resolveSession("click", undefined, throwingFail)).toBe("env-pinned");
  });

  it("falls back to CLAUDE_CODE_SESSION_ID when nothing else is set", () => {
    process.env.CLAUDE_CODE_SESSION_ID = "agent-id";
    expect(resolveSession("snapshot", undefined, throwingFail)).toBe("agent-id");
  });

  it("PLAYWRITER_SESSION takes precedence over CLAUDE_CODE_SESSION_ID", () => {
    process.env.PLAYWRITER_SESSION = "pinned";
    process.env.CLAUDE_CODE_SESSION_ID = "agent-id";
    expect(resolveSession("url", undefined, throwingFail)).toBe("pinned");
  });

  it("calls fail with a helpful message when no session is resolvable", () => {
    const fail = vi.fn(throwingFail);
    expect(() => resolveSession("goto", undefined, fail)).toThrow(/FAIL:/);
    expect(fail).toHaveBeenCalledTimes(1);
    const msg = fail.mock.calls[0][0];
    expect(msg).toContain("goto needs a session");
    expect(msg).toContain("PLAYWRITER_SESSION");
    expect(msg).toContain("CLAUDE_CODE_SESSION_ID");
  });

  it("treats an empty-string flag/env as absent and falls through", () => {
    // "" is falsy → the nullish-coalescing chain skips it. With nothing else
    // set this lands on fail.
    const fail = vi.fn(throwingFail);
    expect(() => resolveSession("click", "", fail)).toThrow();
    expect(fail).toHaveBeenCalledTimes(1);
  });
});

describe("relayExecute", () => {
  it("POSTs to <relay>/cli/execute with the expected JSON body", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: any) => okResponse());
    vi.stubGlobal("fetch", fetchMock);

    await relayExecute("sess-1", "page.url()", 12345);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${DUMMY_RELAY}/cli/execute`);
    expect(init.method).toBe("POST");
    expect(init.headers["content-type"]).toBe("application/json");
    const body = JSON.parse(init.body);
    expect(body.sessionId).toBe("sess-1");
    expect(body.code).toBe("page.url()");
    expect(body.timeout).toBe(12345);
    expect(typeof body.cwd).toBe("string");
  });

  it("defaults the timeout to 30000ms", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: any) => okResponse());
    vi.stubGlobal("fetch", fetchMock);
    await relayExecute("sess-1", "code");
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.timeout).toBe(30000);
  });

  it("pins a new session to the requested browser profile", async () => {
    process.env.PWL_PROFILE = "install:Chrome:profile-b";
    const fetchMock = vi.fn(async (_url: string, _init: any) => okResponse());
    vi.stubGlobal("fetch", fetchMock);

    await relayExecute("sess-1", "code");

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.extensionId).toBe("install:Chrome:profile-b");
  });

  it("resolves to void on a successful, non-error response", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => okResponse()));
    await expect(relayExecute("sess-1", "code")).resolves.toBeUndefined();
  });

  it("throws with result.text and code=1 when the body has isError:true", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(200, { isError: true, text: "page.click: Timeout 5000ms exceeded." })),
    );
    await expect(relayExecute("sess-1", "code")).rejects.toMatchObject({
      message: "page.click: Timeout 5000ms exceeded.",
      stderr: "page.click: Timeout 5000ms exceeded.",
      code: 1,
    });
  });

  it("adds a profile-conflict hint to debugger attach failures", async () => {
    process.env.PWL_PROFILE = "install:Chrome:profile-b";
    const fetchMock = vi.fn(async (url: string) => {
      if (url === `${DUMMY_RELAY}/cli/execute`) {
        return jsonResponse(200, {
          isError: true,
          text: "browserContext.newPage: Protocol error (Target.createTarget): Debugger is not attached",
        });
      }
      if (url === `${DUMMY_RELAY}/extensions/status`) {
        return jsonResponse(200, {
          extensions: [
            {
              extensionId: "conn-a",
              stableKey: "install:Chrome:profile-a",
              activeTargets: 1,
              profile: { email: "a@example.com" },
            },
            {
              extensionId: "conn-b",
              stableKey: "install:Chrome:profile-b",
              activeTargets: 0,
              profile: { email: "b@example.com" },
            },
          ],
        });
      }
      if (url === `${DUMMY_RELAY}/cli/sessions`) {
        return jsonResponse(200, {
          sessions: [{ id: "other-agent", extensionId: "install:Chrome:profile-a" }],
        });
      }
      return jsonResponse(404, {});
    });
    vi.stubGlobal("fetch", fetchMock);

    const err = await relayExecute("sess-1", "code").catch((e) => e);
    expect(err.message).toContain("Selected profile b@example.com has no active Playwriter tab");
    expect(err.message).toContain("Sessions: other-agent");
    expect(err.message).toContain("pwl session close <id>");
    expect(err.stderr).toBe(err.message);
  });

  it("throws with the HTTP status as code when res.ok is false", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(500, { error: "session not found" })),
    );
    const err = await relayExecute("sess-1", "code").catch((e) => e);
    expect(err.message).toBe("session not found");
    expect(err.code).toBe(500);
    expect(err.stderr).toBe("session not found");
  });

  it("falls back to 'relay HTTP <status>' when an error response has no text/error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(502, {})));
    const err = await relayExecute("sess-1", "code").catch((e) => e);
    expect(err.message).toBe("relay HTTP 502");
    expect(err.code).toBe(502);
  });

  it("tolerates a non-JSON success body (resolves void)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => {
          throw new Error("not json");
        },
      })),
    );
    await expect(relayExecute("sess-1", "code")).resolves.toBeUndefined();
  });

  it("surfaces a relay execution timeout as a classifiable error message", async () => {
    // The relay reports its own timeout in result.text; classifyExecError keys
    // off this exact phrasing to bucket it as a 'timeout'.
    const text = "Error executing code: Code execution timed out after 30000ms";
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(200, { isError: true, text })));
    const err = await relayExecute("sess-1", "code").catch((e) => e);
    expect(err.message).toContain("timed out after 30000ms");
  });

  it("retries once via the injected ensure when the first POST rejects (cold relay)", async () => {
    // First POST rejects with a connection refusal. The injected `ensure` stands
    // in for ensureRelay (so no real playwriter spawns), and the retry POST
    // succeeds. We assert ensure was called once and the call resolves.
    let postAttempts = 0;
    const fetchMock = vi.fn(async () => {
      postAttempts++;
      if (postAttempts === 1) throw new Error("ECONNREFUSED");
      return okResponse();
    });
    vi.stubGlobal("fetch", fetchMock);
    const ensure = vi.fn(async () => {});

    await expect(relayExecute("sess-1", "code", 30000, ensure)).resolves.toBeUndefined();
    expect(ensure).toHaveBeenCalledTimes(1);
    expect(postAttempts).toBe(2);
  });

  it("propagates the second failure if the retry POST also fails", async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    vi.stubGlobal("fetch", fetchMock);
    const ensure = vi.fn(async () => {});
    await expect(relayExecute("sess-1", "code", 30000, ensure)).rejects.toThrow(/ECONNREFUSED/);
  });
});

describe("ensureRelay", () => {
  it("does not throw when the injected exec fails, then succeeds once the probe is ok", async () => {
    const exec = vi.fn(async () => {
      throw new Error("playwriter missing");
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }) as any),
    );
    await expect(ensureRelay(exec)).resolves.toBeUndefined();
    expect(exec).toHaveBeenCalledWith("playwriter", ["session", "list"]);
  });

  it("invokes the injected exec to boot the relay (no real spawn)", async () => {
    const exec = vi.fn(async () => undefined);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }) as any),
    );
    await ensureRelay(exec);
    expect(exec).toHaveBeenCalledTimes(1);
  });
});

// ── helpers ──────────────────────────────────────────────────────────

function okResponse(): any {
  return jsonResponse(200, { isError: false, text: "" });
}

function jsonResponse(status: number, body: unknown): any {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}
