# Next Steps

State at HEAD: 6 transforms shipped, 5 fixtures, 285 tests plus 8 skipped,
`pwl` CLI (now a direct-relay client over the cynisca `playwriter` fork),
skill v1.14.0.
Aggregate **−33% tokens, 100% accuracy**. Each agent's session derives from
`CLAUDE_CODE_SESSION_ID` and owns its own Chrome tab — no pool, no lease.

Below is the prioritized backlog. Each Tier-1 item has a spec, eval method,
and success criteria so we can decide objectively whether to ship.

---

## Tier 1 — do next, biggest ROI

### 1. Action primitives (`pwl click`, `pwl fill`, `pwl goto`)

**Why:** Today an agent doing observe→act→observe burns 3 calls and 2 full
snapshots per action. Primitives collapse this into 1 call returning a
1-line ok/fail. The single biggest token win available; everything else
is incremental.

**Spec sketch:**
```bash
pwl -s 5 click "Sign in"                    # role inferred (button|link)
pwl -s 5 click "Save" --role=button         # explicit role to disambiguate
pwl -s 5 fill "Email" "user@example.com"
pwl -s 5 goto https://example.com
pwl -s 5 press Enter                        # keyboard
pwl -s 5 wait "Sign out"                    # wait until role+name present

# All return: "ok" + optional one-line context (new URL, etc.) on success;
# "error: <reason>" with exit code 1 on failure. Time elapsed → stderr.
```

Each primitive internally does:
1. Locate via `getByRole(role, {name})` (with role inference if not given).
2. If 0 or >1 matches → return "error: ambiguous|not found".
3. Perform action.
4. Wait for one of: navigation, network idle, mutation settle (configurable).
5. Print short summary; do **not** dump a snapshot.

The agent only calls `pwl snapshot` when it actually needs to observe
(e.g. unknown page, post-action verification of a non-obvious change).

**Eval method:**
- Build a "task scenario" benchmark: a sequence of high-level steps
  (login to fixture, navigate to billing, click an account).
- Measure **total tokens** the agent's tool stream consumes across the
  whole task — both input arguments and tool outputs.
- Two implementations: `current` (raw `-e` with snapshots between actions)
  vs `primitives` (this work).
- Add `bench/scenarios/` with ≥3 scripted tasks: login-form, hackernews-nav,
  github-search.

**Success criteria:**
- `primitives` pipeline saves **≥70% tokens** on the scenario benchmark vs `current`.
- 100% functional correctness (every action that worked in `current` works
  in `primitives`, same end state).
- Per-call latency overhead **<300ms** vs raw `pwl -e click()`.

**Risks:**
- Wait heuristic (when is the action "done"?) is the hard part. Conservative
  default: 500ms quiet period, configurable via `--wait=<ms>` or
  `--wait=navigate|networkidle|none`.
- Role inference: ambiguous when a name matches both a `button` and a `link`.
  Default to button > link > textbox > checkbox. Override via `--role`.

---

### 2. Query-scoped snapshots (`--find`, `--near`, `--in`)

**Why:** Most "what's on this page" calls are searches, not dumps. The
agent rarely needs to read 5K tokens of nav chrome to find one button.
Returning just the matches collapses this from 5000 → ~50 tokens.

**Spec sketch:**
```bash
pwl -s 5 snapshot --find="sign in"        # nodes whose role or name match (case-insensitive)
pwl -s 5 snapshot --near="Email"          # matched element + immediate siblings + parent
pwl -s 5 snapshot --in="navigation"       # subtree under named container
pwl -s 5 snapshot --in="navigation:Primary"  # role:name precision
```

Implementation: tree-aware filter that runs after the canonical pipeline.
For `--find`: walk parsed tree, keep matching nodes; emit each with a
"breadcrumb" (parent role+name chain) for context.

**Eval method:**
- Add a "search task" scenario per fixture: list of 5 lookups per page
  (e.g. for HN: find "submit", find "ask", find first story title).
- Measure tokens emitted per lookup with full snapshot vs `--find`.

**Success criteria:**
- `--find` reduces tokens **≥85%** on lookup tasks.
- 100% of lookups still surface the correct element.
- Falsely matched elements (matching a substring inside an unrelated
  word) below 5% of returned nodes.

**Risks:**
- Substring matching is fuzzy. Document that `--find=login` matches
  `link "logout"` too. Add `--exact` flag for word-boundary matching.

---

### 3. Tree-edit semantic diff

**Why:** When the agent does observe→act→observe, the second snapshot
is mostly identical to the first. Playwriter has a `showDiffSinceLastCall`
mode that emits line-level diffs (~400 tokens for unchanged pages).
Element-level diffs would drop this to ~20 tokens for "added X,
removed Y, value of Z changed".

**Spec sketch:**
```bash
# pwl tracks the previous snapshot per (session, URL) and emits a diff:
pwl -s 5 snapshot --diff           # full first time; element-delta on subsequent
pwl -s 5 snapshot --diff=force     # always full snapshot
```

Diff format:
```
+button "New tag" @main/form
-link "Cancel" @main
~textbox "Email" value=""→"foo@bar.com"
=37 unchanged
```

**Eval method:**
- New `bench/diff-pairs/` with (snapshot1, snapshot2) pairs derived from
  scripted scenarios. Examples:
  - Login form unfilled → email filled
  - HN front page → reload (story titles shifted, structure same)
  - GCP billing → switch billing account (chrome same, content shifts)
- Measure: tokens to express the delta vs full second snapshot.

**Success criteria:**
- **≥80% token reduction** on representative same-page deltas.
- Diff emission preserves 100% of must-locate accuracy on the post-action
  state (every must-locate item is either present in the diff or
  explicitly "unchanged").

**Risks:**
- Element identity is fuzzy. We need a stable fingerprint: hash of
  (role + name + ancestor path). Identity flips when an ancestor renames.
- Diff state must be per-session, persisted between calls. Daemon mode
  makes this clean; without it, write to `~/.cache/pwl/last-snapshot/`.

---

### 4. DOM-mutation snapshot cache

**Why:** Many repeat snapshots return identical content because nothing
changed (agent took a non-DOM-mutating action, or just re-reading). We
can detect this cheaply via a `MutationObserver` and short-circuit.

**Spec sketch:**
- Inject a tiny script via the playwriter relay that increments
  `window.__pwl_mut` on every mutation.
- pwl reads `__pwl_mut` (cheap CDP eval) before snapshotting.
- If unchanged since last snapshot for this session+URL → return cached
  output instantly.
- Cache is invalidated on URL change.

**Eval method:**
- Run a synthetic agent loop: snapshot, no-op, snapshot, no-op, snapshot.
- Measure cold (no cache) vs warm (cache) wall time.

**Success criteria:**
- Warm-cache snapshot returns in **<50ms** (vs ~500-1000ms cold).
- Zero false-cache-hits (cached result equals fresh result for ≥99% of
  cache hits across the fixture corpus, validated by sampling).

**Risks:**
- Some pages have async timers that mutate the DOM constantly (animations,
  ads). Cache hit rate plummets. Mitigation: track mutation rate; if a
  page is "mutating constantly", skip the cache logic entirely.
- Injection must survive page navigation. Re-inject on `framenavigated`.

---

### 5. `pwl` daemon mode

**Why:** Each `pwl` invocation pays ~200ms for Node cold start + tsx
load + relay HTTP handshake. A long-lived daemon over a Unix socket
eliminates this entirely. Invariant savings on every call, no
behavior change.

**Spec sketch:**
- `pwl daemon start` — spawns a persistent Node process listening on
  `~/.pwl/daemon.sock`. Idempotent (no-op if running).
- `pwl daemon stop` / `pwl daemon status`.
- All other `pwl` commands first try the socket; fall back to direct
  exec if socket absent.
- Daemon holds: tiktoken encoder (warm), parsed transform pipeline,
  mutation cache (item 4), diff state (item 3).

**Eval method:**
- Time 100 sequential `pwl snapshot` calls (fixture loaded once at
  start) without daemon vs with daemon. Median ms.

**Success criteria:**
- **≥150ms saved** per call median.
- No behavior regression on the existing test/bench suite.
- Daemon survives `playwriter session reset` cleanly.

**Risks:**
- Concurrent invocations from multiple terminals. Daemon must be
  fully reentrant per session.
- Stale daemon after upgrades. Add version handshake; client kills
  daemon if version mismatch.

---

## Tier 2 — solid wins, smaller scope

| idea | one-line spec | est. impact |
|---|---|---|
| **Inline-siblings transform** | `tablist: [Code · Plan · Collaborate]` instead of 5 lines | +3–8% tokens on nav-heavy pages |
| **Capture aria-state** | Emit `button "Toggle" pressed=true`, `tab "Code" selected=true` | −1 follow-up snapshot per state-checking task |
| **Confidence/ambiguity flags** | Pre-verify each emitted element; flag duplicates with `?` and missing with `!` | Eliminates strict-mode violations entirely |
| **Drop unique-name `>> nth=N`** | Only emit nth when name is duplicated in the snapshot | +1–2% |
| **URL/query trim in names** | `link "Pricing?utm=..."` → `link "Pricing"` | +2–4% on link-heavy pages |
| **Streaming output (SSE)** | First N elements stream while AX walk continues | −50% perceived latency |
| **Direct-CDP fallback for read-only** | Skip extension relay for snapshots when `:9222` is open | −30ms/call |
| **Token-budget pruning** | `--budget=500-tok` aggressively prunes (below-fold first) to fit ceiling | predictable token costs |
| **`pwl assert "role:name"`** | One-call presence check; no snapshot dumped | useful for verification flows |
| **Better screenshots (WebP @ q80)** | Replace PNG | ~5× smaller for visual debug |

## Tier 3 — exploratory, larger bets

| idea | one-line spec | rationale |
|---|---|---|
| **MCP server mode** | Ship `pwl` as an MCP server; Claude calls it as a tool, not bash | cleaner integration, structured types |
| **Recipe library** | First-class commands like `pwl gcp billing-report`, `pwl asc app-info <bundle>` | bypasses snapshots entirely for repeat workflows |
| **Action telemetry → locator cache** | Track which (URL × role × name) → CSS pairs work; hit cache before AX walk | self-healing speedup on repeat sites |
| **Pre-snapshot speculation** | After click/fill/goto, snapshot in background; return cached on next call | hides observe→act→observe latency |
| **Iframe descent** | Currently ignored; emit as `iframe[src=...]: <subtree>` | catches missed-element bugs |
| **In-viewport vs below-fold tag** | Two-pass output, viewport first then `[+47 below fold]` summary | −40% on long-page snapshots |
| **Stable element fingerprint (alongside `nth`)** | Hash of role+name+ancestor path; agent uses fingerprint as fallback if nth shifts | fewer "element not found" retries |
| **Decorative-image filter** | Drop `image "alt"` leaves whose alt is in a noise list (loading, icon, …) | +2–4% |

---

## Shipped: forking playwriter for own-tab sessions

**Problem.** Multiple agents driving the *same* Chrome tab clobber each other
— one navigates while another clicks. Not a low-level data race (temp files
are already `pid+ts`-keyed); a *logical* race over one stateful tab. The fix
is one tab per agent. This ADR records the whole arc, including two dead-end
lease designs, because the dead ends are the load-bearing lesson.

### v1 lease (skill v1.11.0) — exported env var, broken in production

v1 had agents run `export PLAYWRITER_SESSION=$(pwl session lease)` at task
start and hold the id, releasing at the end. **This does not work in Claude
Code.** Every Bash tool call is a fresh one-shot shell, so the exported env
var evaporates after that single command. The next `pwl click` had no session,
agents fell back to a shared default, and they clobbered each other anyway —
exactly the bug the feature was meant to fix (`pwl stats` showed agents
piling onto session 3). **Lesson: a lease the caller has to *hold* across
invocations is unusable when the process model gives each invocation a fresh
environment.**

### v2 lease (skill v1.12.0) — agent-keyed auto-leasing

v2 stopped asking the agent to hold anything: it keyed the lease on
`CLAUDE_CODE_SESSION_ID` (a stable per-agent id the harness re-injects into
every shell) and resolved a pool session automatically on every call
(`resolveForAgent` in `bench/lease.ts`), TTL-reclaimed, with no env var to
hold. The agent-id idea was sound and survives (see below). But provisioning a
pool still needed a **one-time manual green-click per tab**, and — the fatal
flaw — **it could not actually isolate agents at all.**

### The discovery: all playwriter sessions shared ONE tab

While debugging why two leased agents *still* collided, we found the root
cause was below `pwl` entirely. In upstream `remorses/playwriter`, a "session"
did **not** map to a distinct tab — every session drove the *same* active tab
(tab 0). Leasing distinct session ids was theater: agents A and B held
different lease files but both relays pointed at the one active tab. **No
amount of `pwl`-side bookkeeping can isolate agents when the layer underneath
collapses every session onto one tab.** The lease was solving the wrong layer.

### Decision: fork playwriter so each session owns a tab

We forked `playwriter` to `github.com/cynisca/playwriter` (cloned at
`~/playwriter-fork`, linked at `/opt/homebrew/bin/playwriter`) and made each
session **lazily create and own a dedicated tab**, tracked by Page reference in
the relay daemon, all sharing ONE browser context. Result: **shared cookies/logins,
isolated navigation**, and the human's own tab is never touched. With real
per-tab isolation in the substrate, the entire lease/pool apparatus becomes
unnecessary — there is nothing to ration, because tabs are created on demand
per session. `bench/lease.ts` and `tests/lease.test.ts` were **deleted**.

What survives from the lease work is the one good idea: **session =
`CLAUDE_CODE_SESSION_ID`.** `pwl`'s `resolveSession` precedence is now explicit
`-s <id>` > `PLAYWRITER_SESSION` env > `CLAUDE_CODE_SESSION_ID`. Each agent
therefore gets a distinct session → a distinct own-tab session in the relay,
**with no pool, no lease, no green-click-per-agent, and no coordination.**
Agents simply omit `-s`.

### Simplifications shipped alongside the fork

The fork's per-tab model unlocked three further simplifications, all guided by
the **single-user / high-trust** nature of the user's machine and the
**keep-the-fork-a-thin-diff** principle (the fork should stay a small,
rebaseable delta over upstream; pwl-specific logic stays in `pwl`):

- **Lazy session creation + arbitrary string ids.** The relay auto-creates a
  session on first use for *any* id — no `playwriter session new` required and
  string ids work. This is what lets `CLAUDE_CODE_SESSION_ID` (a UUID) be used
  directly as a session id with zero provisioning.
- **Tab lifecycle.** `playwriter session close <id>` closes a session's owned
  tab and drops it; an idle reaper in the relay closes own-tab sessions after
  `PLAYWRITER_SESSION_TTL_MS` idle (default 15m). A finished agent's tab
  auto-frees — no manual cleanup, no Stop hook required (the v2 follow-up).
- **Direct-relay client.** `pwl` now POSTs to
  `http://127.0.0.1:19988/cli/execute` instead of spawning a `playwriter`
  process per action — faster, no per-call Node/CLI cold start for the eval
  path. Management commands (`session new/list/reset/close`) still pass
  through to the `playwriter` CLI.
- **ScopedFS relaxed.** File ops inside `-e` are now allowed anywhere under
  the user's home dir (single-user/high-trust), not just cwd — so
  `download.saveAs("/Users/me/...")` works. `PLAYWRITER_SCOPED_FS=cwd`
  restores the old sandbox. Justified by the same single-user assumption that
  makes shared cookies acceptable.

**Opt-out.** `PLAYWRITER_ATTACH_ACTIVE=true` reverts to the upstream "drive
the first existing tab" behavior, for the rare case where you *want* to drive
the human's active tab.

**Still respects "stateless per call".** Session resolution is a pure function
of argv + env; the relay's own-tab tracking and reaper are infrastructure, not
the cross-call *answer* cache that sank `--diff`. A given session + page still
returns the same thing.

**Why fork rather than upstream a PR.** Own-tab-per-session is an opinionated
behavior change (it alters what "session" means); landing it upstream would be
a long negotiation. A thin fork we control lets us move now and rebase later;
the diff is deliberately small so that stays cheap.

## Dropped: tree-edit semantic diff

Built and reverted the same day. Recording the reasoning here so we don't
relitigate without new evidence.

**The pitch:** post-action snapshots are mostly identical to pre-action
ones; emit only the structural delta. The benchmark backed it up:
−94.7% to −95.3% per call.

**Why we pulled it:**

1. **Wrong-answer hazard on the most common path.** The dominant reason
   to "snapshot after action" is to confirm a `pwl fill` worked. But
   textbox values aren't part of the AX-tree node `name` — they live
   elsewhere — so a diff after `fill` returns `= N unchanged`. An agent
   reading that concludes nothing happened, when in reality the form is
   filled. That's not a quiet inefficiency, it's a misleading return
   that can route the agent down the wrong branch.

2. **Hidden cross-call state.** `pwl snapshot` was a pure function: same
   inputs → same outputs. With `--diff`, the output depended on
   `~/.cache/pwl/snapshots/<session>.json` that the agent couldn't see.
   First call full, later calls deltas, navigation invalidates cache
   silently, parallel sessions could stomp each other. Agent reliability
   prizes predictability over efficiency.

3. **Win was concentrated where it least mattered.** The −95% number was
   real but tautological: the more nothing changes, the bigger the
   "saving". On substantive page changes (modal opens, content swaps)
   the diff has to emit the new content anyway and the win shrinks.
   The feature was best when it was least needed.

4. **Stateless equivalents already cover the real use cases:**
   - "What's in the modal?" → `pwl snapshot --in=dialog`
   - "Did the post-action page render?" → `pwl wait "..."` (returns ok/timeout)
   - "What's on this page?" → `pwl snapshot --find="..."` (90% reduction, stateless)
   - Action primitives already return ok/error per call.

**What we kept:** `bench/diff.ts` and its 8 unit tests. The path-based
identity logic (role[:name]/role[:name]/...) could power a future
"ambiguity detector" that flags duplicate role+name pairs in a snapshot
output — a strict-mode-violation early warning. If that lands, it'll be
a stateless transform on the current snapshot, not a cross-call diff.

## Process: how we evaluate

Each Tier-1 item ships as its own branch + PR with:
1. **Pre-implementation:** baseline measurement on the relevant scenario(s).
2. **Implementation + tests** (vitest, ≥80% line coverage on new code).
3. **Post-implementation:** rerun the bench. Report goes in `results/<ts>/report.md`.
4. **Decision:** if success criteria met → merge. If not → either revise
   the spec (with rationale in the PR) or drop the change with a note in
   this doc.

Bench scenarios beyond single-snapshot fixtures live under
`bench/scenarios/<id>.ts` — small driver scripts that play out a task
and dump tokens-per-step. We commit the scenario + its expected token
budget, so regressions show up as failing benchmarks.

## Order of operations

We tackle Tier 1 in priority order, gated on the previous shipping
cleanly:

1. ✅ **Action primitives** — shipped, refined, then sharpened. Login
   scenario −71.5% total tokens, full functional parity. Three follow-up
   fixes after a second-look review: cross-role ambiguity now errors
   loudly instead of silently picking the first matching role; settle
   delay replaced from a static `waitForTimeout(150)` with a 300ms-capped
   `waitForLoadState("networkidle")` race; `wait` rewritten on
   event-driven `locator.waitFor()` instead of a 100ms polling loop.
2. ✅ **Query-scoped snapshots** — shipped, then sharpened. Final API:
   `--find=<term>` (substring search) and `--in=<role[:name]>` (subtree
   scope). `--near` and `--exact` were dropped after a second-look:
   `--near` had no realistic use case `--find` couldn't cover (path
   context already shows surroundings); `--exact` was a band-aid for
   substring noise that `--in` solves more cleanly. Same lookup-bench
   numbers preserved (GitHub −88.9%, HN −79.9%, 100% accuracy).
3. ❌ **Tree-edit semantic diff** — built and reverted. Decision recorded
   below in "Dropped: tree-edit semantic diff". Short version: the
   benchmark wins were real but concentrated where they didn't matter
   (idle re-snapshots), the most common use case (verify a `fill` took)
   silently returned "= N unchanged" because textbox values aren't in
   the AX-tree node name, and the per-session cache file is invisible
   stateful behaviour that erodes agent reliability. `bench/diff.ts` and
   its 8 tests are kept around for a possible future ambiguity-detector
   feature (path-based identity is useful for flagging duplicate
   role+name pairs that would cause strict-mode violations).
4. DOM-mutation snapshot cache (clean win once we have a way to inject scripts).
5. Daemon mode (touches everything; do last so we're not refactoring it twice).
