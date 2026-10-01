# AGENTS.md — agent onboarding for `pwl`

You're working on `~/playwriter-fork/pwl`, the token-efficiency layer bundled
inside the local `playwriter` fork. This file is the fastest path to
understanding the wrapper — read it before doing anything non-trivial.

## Instant agent use

For browser automation, use `pwl` first:

```bash
pwl --help                                # quick command reference
pwl profile list                         # choose profile if more than one
pwl profile use <key>                    # save the default profile once
pwl --profile <key> goto https://example.com
pwl snapshot --find="Sign in"
pwl click "Sign in"
pwl fill "Email" "me@example.com"
pwl press Enter
pwl url
pwl screenshot ./shot.png
```

Omit `-s` unless debugging: `pwl` derives the session from
`CLAUDE_CODE_SESSION_ID`, and the fork lazily creates one dedicated Chrome tab
per agent. A saved default profile from `pwl profile use <key>` is applied
automatically. Same-profile parallel agents can all create their own tabs. If a
different profile has no active Playwriter tab while another profile still has
one, Chrome can reject the first attach; `pwl` names the blocking session IDs.
Close only sessions you own with `pwl session close <id>`, or ask before closing
another agent's session. If Codex reports `fetch failed`, `ECONNREFUSED`, or `Operation not
permitted`, rerun the same `pwl` command with escalation and request a
persistent prefix rule for `["pwl"]`.

## What this project is, in one paragraph

`pwl` is a thin CLI wrapper around the sibling `playwriter` package that runs a canonical
snapshot-format pipeline and exposes action primitives so coding agents
can drive a real Chrome (with the user's logins/extensions) using ~33%
fewer tokens than raw `playwriter -e`. The repo also contains the
benchmark harness, transform library, fixture corpus, and accuracy
verifier that gate every change. The user is `cynisca` / `fahimzahur` —
indie iOS dev — and `pwl` is intended to be the default browser-automation
tool for Codex sessions on his machine.

Source of truth: `~/playwriter-fork`. The historical `~/playwriter-lean`
folder has been folded into this `pwl/` package.

## Current state (head)

- **Headline (synthetic):** −33% tokens aggregate, 100% locator-resolvability
  across 5 fixtures (4 static + 1 live GCP billing).
- **Headline (real-world):** −63.9% on snapshot tokens over 319 invocations
  in the user's actual usage (per `pwl stats`, 2026-05). Synthetic numbers
  are a regression floor; production wins are larger because real pages are
  noisier than frozen fixtures.
- **Lookup benchmark:** GitHub `--find` queries −88.9%; HN −79.9% (5/5
  accuracy).
- **Multi-step:** login scenario −71.5% total tokens vs raw `-e`.
- **285 tests passing** across the test suite, with 8 skipped browser-only cases.
- Skill `~/.claude/skills/playwriter/SKILL.md` v1.14.0 directs Codex
  to use `pwl` exclusively.
- **Forked playwriter.** `pwl` now wraps the cynisca fork of `playwriter`
  (`github.com/cynisca/playwriter`, cloned at `~/playwriter-fork`, linked at
  `/opt/homebrew/bin/playwriter`); `pwl` depends on it. The fork makes **each
  session own its own dedicated Chrome tab** (lazily created, tracked by a
  stable Page reference, all sharing ONE browser context → shared
  cookies/logins, isolated navigation). The human's own tab is never touched.
  Sessions auto-create for any string id; an idle reaper closes own-tab
  sessions after `PLAYWRITER_SESSION_TTL_MS` (default 15m); `session close
  <id>` closes a tab on demand; ScopedFS is relaxed to the user's home dir.
  Opt-out to legacy "drive the first existing tab" via
  `PLAYWRITER_ATTACH_ACTIVE=true`. See the "Forking playwriter for own-tab
  sessions" ADR in `NEXT_STEPS.md`.
- **Parallel agents are free.** `pwl` derives the session from
  `CLAUDE_CODE_SESSION_ID`, so each agent automatically gets its own session →
  its own tab. **Agents just omit `-s`** — no pool, no lease, no coordination.
  The entire lease/pool system was deleted (`bench/lease.ts`,
  `tests/lease.test.ts` are gone), replaced by `bench/relay.ts` (the
  direct-relay client).
- **Multiple Chrome profiles.** `pwl profile list` shows stable profile keys.
  When more than one profile is connected, agents pass `--profile <key>` or set
  `PWL_PROFILE=<key>`; the fork binds the auto-created session to that profile
  and keeps later calls on the same profile. Same-profile parallelism works;
  cross-profile first attach may require closing active sessions in the other
  profile first.
- **Direct-relay client.** `pwl` talks to the relay over HTTP
  (`POST http://127.0.0.1:19988/cli/execute`) instead of spawning a
  `playwriter` process per call — faster. Management commands (`session
  new/list/reset/close`) still pass through to the `playwriter` CLI.

## Architecture (top-down)

```
~/playwriter-fork/pwl/
├── bin/
│   ├── pwl          # bash wrapper that resolves symlinks + execs tsx pwl.ts
│   └── pwl.ts       # CLI entry — argv parsing, dispatch, telemetry hooks
├── bench/
│   ├── actions.ts          # JS code generators for primitives + emitActionResult
│   ├── cli-args.ts         # extractFlag, extractValuedFlag (pure)
│   ├── snapshot-block.ts   # transformOutput for pass-through mode (pure)
│   ├── query.ts            # --find / --in tree filters (pure)
│   ├── diff.ts             # path-based identity; UNUSED (see "Dropped features")
│   ├── snapshot-tree.ts    # parser/serializer for the indented snapshot format
│   ├── measure.ts          # tokens (tiktoken cl100k), bytes, timer, nodeCount
│   ├── telemetry.ts        # local JSONL log + aggregation
│   ├── relay.ts            # direct-relay HTTP client (POST /cli/execute)
│   ├── run-baseline.ts     # freezes baselines/<id>/snapshot.txt
│   ├── run-candidate.ts    # applies transform pipeline to baselines, accuracy-verifies
│   ├── run-scenario.ts     # multi-step task benchmark (login flow)
│   ├── run-lookup.ts       # query-snapshot benchmark (lookup tasks)
│   └── scenarios/          # scenario specs
├── transforms/
│   ├── index.ts                    # registry + compose()
│   ├── compact-format.ts           # drop role= prefix, [name="X"] → "X"
│   ├── collapse-passthrough.ts     # drop single-child structural wrappers
│   ├── drop-redundant-names.ts     # drop container name == sum of descendant names
│   ├── drop-redundant-ids.ts       # drop id when name present (id is fallback only)
│   ├── prune-empty-leaves.ts       # drop nameless leaves with no addressable attrs
│   └── truncate-text.ts            # cap text node content (PWL_TEXT_LIMIT, default 60)
├── accuracy/
│   ├── must-locate.ts   # per-fixture map of {role,name} items that MUST resolve
│   └── verify.ts        # full (DOM-resolution) and structural verifiers
├── fixtures/
│   ├── server.ts        # Hono on :17345 serving fixtures/pages/
│   ├── manifest.ts      # Fixture[] registry
│   ├── pages/           # frozen single-file HTML fixtures (static)
│   └── capture.ts       # one-shot tool to freeze a live URL → static HTML
├── tests/               # vitest suite, 275 tests (incl. relay-client +
│                        # integration-pipeline)
├── baselines/<id>/      # frozen baseline outputs (committed)
├── results/             # bench reports (gitignored)
├── types.ts             # shared types (Fixture, SnapshotNode/Tree, Metrics, etc.)
├── README.md            # user-facing
├── PLAN.md              # original spec
├── NEXT_STEPS.md        # backlog + decision log; READ THIS BEFORE PROPOSING NEW WORK
└── AGENTS.md            # this file
```

## How `pwl` actually works (one diagram in words)

```
agent runs:  pwl click "Sign in"        (no -s — session = CLAUDE_CODE_SESSION_ID)
   │
   ├─→ bin/pwl (bash)  resolves symlinks, execs npx tsx bin/pwl.ts
   │
   ├─→ bin/pwl.ts      resolveSession(argv,env) → session id; argv → dispatch
   │       │
   │       ├─ buildClickCode(...)  builds a JS string for the eval sandbox
   │       │                        which writes a JSON result to /tmp/pwl-action-...json
   │       │
   │       └─ POST     http://127.0.0.1:19988/cli/execute  { session, code }
   │                       │
   │                       └─→ relay (fork) → lazily owns a tab for `session`
   │                                          → Chrome extension → CDP → that tab
   │                                                                        │
   │                                                                        ▼
   │                                                                 click happens
   │
   └─→ pwl.ts reads tmp JSON, emits "ok url=..." or "error: ...", writes telemetry
```

`resolveSession` precedence: explicit `-s <id>` > `PLAYWRITER_SESSION` env
> `CLAUDE_CODE_SESSION_ID`. So each agent gets a distinct session → a distinct
own-tab session in the relay, with no coordination.

For `pwl snapshot`: same shape but the eval writes the snapshot text to a
tmp file (bypassing playwriter's 10K-char stdout truncation). `pwl` reads
it back, runs the canonical pipeline + any `--find`/`--in` filter, prints.

For pass-through eval (`pwl -e 'foo'`): same direct-relay POST. For
management commands (`pwl session list/new/reset/close`): `pwl` shells out to
the `playwriter` CLI, captures stdout, runs `transformOutput` to detect
snapshot-shaped blocks and transform only those, leaves everything else alone.

For multiple Chrome profiles, run `pwl profile list` and copy the `KEY` column.
Use that key with `pwl --profile <key> ...` or `PWL_PROFILE=<key> pwl ...`.
`pwl` forwards the key to the fork as `PLAYWRITER_EXTENSION_ID`, and the relay
stores it in the session metadata on first use.

In Codex's restricted sandbox, the local relay's `127.0.0.1:19988` connection
may need escalated command permission. If `pwl` fails with `fetch failed`,
`ECONNREFUSED`, or `Operation not permitted`, rerun the exact command with
escalation and ask for a persistent prefix rule of `["pwl"]`.

## The canonical pipeline

In `bin/pwl.ts` the `CANONICAL` array is:
```
collapse-passthrough → drop-redundant-names → drop-redundant-ids
  → prune-empty-leaves → truncate-text → compact-format
```

Each transform is `(raw: string) => string` and idempotent. Order matters:
collapse runs first because it changes tree shape; compact-format runs
last because it's purely cosmetic line-level edits. All transforms
preserve must-locate accuracy at 100% on the fixture corpus.

To override: `pwl --pipeline=a+b+c <args>` or `pwl --raw <args>` for none.

## Action primitives

Stateless subcommands; exit 0 on success, 1 on error. Action-style commands
emit `ok ...` on stdout, `error: ...` on stderr. Value-returning commands
(`url`, `screenshot`) emit just the value on stdout — no `ok` prefix —
because the value *is* the result the agent wants.

- `pwl click "<name>" [--role=R] [--first]`
- `pwl fill <name> <value>`
- `pwl goto <url>`
- `pwl press <Key>` (e.g. `Enter`, `Control+A`)
- `pwl wait "<name>" [--role=R] [--timeout=ms]` (event-driven `loc.waitFor`)
- `pwl url` — prints current `page.url()` on stdout
- `pwl screenshot [path] [--full-page]` — writes PNG; default path
  `./pwl-screenshot-<ts>.png`; prints the saved path on stdout

Cross-role ambiguity is treated as a hard error — pass `--role=...` to
pick. The role priority for `click` is
`button > link > tab > menuitem > checkbox > switch > radio`. For `fill`
it's `textbox > searchbox > combobox`.

## Telemetry

Every invocation appends one `v: 1` JSON line to
`~/.cache/pwl/telemetry.jsonl`. Disabled by `PWL_NO_TELEMETRY=1`. Schema
in `bench/telemetry.ts`. **Not captured:** snapshot content, fill values,
full URLs (hostname only).

```bash
pwl stats                # rolled-up summary
pwl telemetry            # show log path
pwl telemetry clear      # wipe
```

`pwl stats` is the first thing to check if you want to know real usage
patterns vs the synthetic benchmarks.

## How to evaluate any new change

This project ships behind hard numbers. Every Tier-1 change in
`NEXT_STEPS.md` carries:
1. A spec sketch (interface + behavior).
2. An eval method (what to measure, against what corpus).
3. Numerical success criteria (e.g. "≥80% reduction on representative
   pairs", "100% must-locate accuracy preserved").
4. Risks / pitfalls.

If proposing a feature: write the eval method first, run it, then decide.
If something can't be measured, that's a strong signal to defer until you
have a way to measure it.

## Pinned decisions (read these before relitigating)

### Dropped features

`NEXT_STEPS.md` has full ADRs. Short list:

- **`--diff` (tree-edit semantic diff).** Built and reverted. Numbers were
  great in synthetic benches (−95%) but the feature had a wrong-answer
  hazard (textbox values aren't part of AX-tree node names → `--diff`
  after `pwl fill` returns "= N unchanged", misleading the agent), it
  introduced cross-call state that broke `pwl snapshot`'s purity, and the
  win was concentrated where it least mattered. `bench/diff.ts` and its
  8 tests remain in the repo for a possible future ambiguity-detector
  that uses path-based identity statelessly.

- **`--near` and `--exact` query flags.** Built then dropped. `--near`
  had no realistic use case `--find` couldn't already cover (path
  context already shows surroundings). `--exact` was a band-aid for
  substring noise in `--find` that `--in=<role>` solves more cleanly.
  Final query API: `--find` and `--in`, two flags total.

- **Polling-based `wait`.** First implementation polled `getByRole().count()`
  every 100ms in a while loop. Replaced with event-driven
  `locator.waitFor()` after the simplify pass.

### Held principles

- **Stateless per call.** `pwl` invocations are pure functions of argv +
  page state. No cross-call cache files, no daemon state. The one
  exception is telemetry append, which never changes behavior.
- **Predictability over efficiency.** When given a choice between a 5%
  speedup with a sharp edge and the slower-but-obvious version, pick the
  obvious one. Coding agents prize reliability.
- **Honest reporting.** Limitations get documented (textbox values
  invisible to AX tree, the ScopedFS sandbox — now relaxed to `$HOME`,
  restorable to cwd via `PLAYWRITER_SCOPED_FS=cwd`, etc.). Don't hide
  trade-offs behind synthetic benchmark numbers.
- **Keep the fork a thin diff.** The cynisca `playwriter` fork should stay a
  small, reviewable delta over upstream `remorses/playwriter` (own-tab
  sessions, lazy creation, reaper, ScopedFS relax) so we can rebase on
  upstream. Resist piling pwl-specific logic into the fork; it belongs in
  `pwl`.

### Active design tensions

- **Settle delay heuristic.** Click/goto/press race
  `waitForLoadState("networkidle", {timeout: 300})` against a 300ms cap.
  This is a guess; some pages need more, some less. If we see a wave of
  "post-action snapshot caught the page mid-render" issues in telemetry,
  this is the first dial to turn.
- **Substring matching in `--find`.** Easy mode for "I know what I'm
  looking for" but generates noise on common substrings. Recommend `--in`
  in the docs as the precision tool. A stricter `--equals` flag is
  tracked in NEXT_STEPS Tier 2 if telemetry shows real demand.
- **No `pwl download` primitive yet.** With the relaxed ScopedFS,
  `download.saveAs("/Users/me/...")` now works for paths under `$HOME`, so
  the old extract-cookies-then-curl workaround is mostly unnecessary — but
  still applies under `PLAYWRITER_SCOPED_FS=cwd` or for paths outside `$HOME`.
  Worth a first-class primitive if it shows up in `pwl stats` as a recurring
  pain point.

## How to add things

### A new transform

1. Create `transforms/<name>.ts` exporting `default: Transform`
   (`(raw: string) => string`). Must be idempotent.
2. Register in `transforms/index.ts`.
3. Add `tests/<name>.test.ts` covering the idempotence property and at
   least one realistic-input snapshot.
4. `npx tsx bench/run-candidate.ts --candidate=<name>` against existing
   baselines.
5. If it makes the canonical pipeline better, add to `CANONICAL` in
   `bin/pwl.ts` (and update README). If it's situational, leave out and
   document.

### A new fixture

1. **Static fixture** (SSR page that survives without external assets):
   `npx tsx fixtures/capture.ts <url> <slug>`, then add an entry to
   `fixtures/manifest.ts` with `file: "<slug>.html"`.
   **Live fixture** (authenticated SPA where static capture loses
   interactivity): add an entry with `liveUrl: "https://..."` instead of
   `file`. The baseline runner will navigate playwriter directly to it.
2. Add must-locate items to `accuracy/must-locate.ts` — the critical
   interactive elements an agent would need to reach.
3. Re-freeze baselines: `PLAYWRITER_SESSION=<id> npx tsx
   bench/run-baseline.ts --only=<id>`.

### A new scenario (multi-step task benchmark)

1. Create `bench/scenarios/<id>.ts` exporting `Scenario` (see
   `bench/scenarios/types.ts`).
2. Register in `bench/run-scenario.ts`'s `SCENARIOS` array.
3. Run: `PLAYWRITER_SESSION=<id> npx tsx bench/run-scenario.ts`.

## Where to find data

- `baselines/` — frozen snapshot per fixture (committed). Re-freeze with
  `bench/run-baseline.ts`.
- `results/` — bench output dirs, gitignored. Latest is the most recent
  `results/<timestamp-ish>/`.
- `~/.cache/pwl/telemetry.jsonl` — real-usage data.
- `NEXT_STEPS.md` — backlog with eval criteria + ADR-style decisions on
  dropped features.

## Common pitfalls when working on this project

- **Don't run `pwl` benchmarks against a session that has the user's
  active workflow tabs.** With own-tab sessions this is mostly handled — a
  benchmark `PLAYWRITER_SESSION=<id>` gets its own tab and won't touch the
  human's. Just don't reuse an id another agent is driving, and never set
  `PLAYWRITER_ATTACH_ACTIVE=true` for a benchmark (it would drive the user's
  active tab).
- **`pwl snapshot --diff` does not exist.** It was reverted. If you find
  references to it anywhere, delete them.
- **`waitForTimeout(150)` is no longer in actions.ts.** Replaced with
  networkidle race. If you reintroduce it, you're regressing the
  simplify pass.
- **`isPresent` in `accuracy/verify.ts` is a parser-based structural
  check, not substring.** An earlier version did `name.includes(term)`
  which had false positives. Don't revert.
- **The `compact-format` transform must run inside `applyQuery` after
  serialization.** The parser-serializer round-trip emits canonical-form
  leaves; without re-applying compact-format the query output would be
  inconsistent with the surrounding pipeline.
- **Telemetry must never break the surrounding command.** All
  `recordTelemetry` calls go through a try/catch that swallows. Don't
  remove the swallow.

## Skill location and update flow

The Codex skill is at `~/.claude/skills/playwriter/SKILL.md`. The
current version is `1.13.0`. **Skills load at session start, not on disk
change** — agents in a running session keep whatever version was loaded.
After updating the skill, restart sessions to pick up changes.

A self-identifying line at the top of the skill makes it easy to verify
the loaded version: ask the agent "what version of the playwriter skill
are you using?" and they'll quote it.

If you change the skill, also update:
- This file's "Current state" section if version changed
- The on-disk version in `version: <x.y.z>` frontmatter
- Add a one-liner in `NEXT_STEPS.md` if it's a behavior change

## Quick triage commands

```bash
# Health check
cd ~/playwriter-fork/pwl && npx vitest run    # all tests
npx tsc --noEmit -p .                         # typecheck

# What does my session have?
head -3 ~/.claude/skills/playwriter/SKILL.md  # disk version
pwl profile list                               # connected Chrome profiles
pwl session list                               # active agent sessions
pwl stats                                      # real usage telemetry

# Reproduce the headline numbers
PLAYWRITER_SESSION=<id> npx tsx bench/run-baseline.ts
PLAYWRITER_SESSION=<id> npx tsx bench/run-candidate.ts \
  --candidate=collapse-passthrough+drop-redundant-names+drop-redundant-ids+prune-empty-leaves+truncate-text+compact-format
PLAYWRITER_SESSION=<id> npx tsx bench/run-scenario.ts
PLAYWRITER_SESSION=<id> npx tsx bench/run-lookup.ts

# Reset state
pwl telemetry clear
rm -rf results/
```

## When in doubt

1. Read `NEXT_STEPS.md` — it has the full backlog with eval criteria and
   ADR-style decision records for everything we considered and dropped.
2. Run `pwl stats` to see what's actually happening with real usage.
3. The synthetic benchmarks are signposts, not ground truth — they catch
   regressions but real-world numbers come from `pwl stats`.
4. If you're tempted to add a feature with cross-call state (caches,
   daemons), reread the `--diff` ADR first.
