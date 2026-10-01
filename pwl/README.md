# pwl

Token-efficient CLI wrapper and benchmark suite for evaluating snapshot-format transforms on top of
[`playwriter`](https://github.com/remorses/playwriter). Every change ships with
measured deltas on **bytes / tokens / accuracy** against a frozen fixture corpus.

## Current numbers

Canonical pipeline (`pnpm run bench:canonical`) against 6 fixtures:

| fixture | bytes | tokens | accuracy |
|---|---|---|---|
| 01-simple-landing | 930→467 (−50%) | 227→140 (−38%) | 10/10 |
| 02-login-form | 430→303 (−30%) | 111→85 (−23%) | 7/7 |
| 03-hackernews | 23152→9862 (−57%) | 5060→3042 (−40%) | 8/8 |
| 04-github-home | 17463→10425 (−40%) | 3187→2342 (−27%) | 9/9 |
| 05-gcp-billing _(live)_ | 20017→9369 (−53%) | 2846→2039 (−28%) | 13/13 |
| 06-superwall-dashboard | 2157→1294 (−40%) | 426→379 (−11%) | 6/6 |
| **total** | **64149→31720 (−51%)** | **11857→8027 (−32%)** | **53/53** |

Every must-locate element still appears in the candidate snapshot. For static
fixtures we also verify each item resolves as a Playwright locator on the
live page; for live fixtures (authenticated SPAs) we use structural-only
verification — see "Fixture kinds" below.

## Transforms

- **`compact-format`** — drops `role=` prefix; rewrites `[name="X"]` → `"X"`.
- **`collapse-passthrough`** — collapses single-child structural wrappers
  (`listitem`, `list`, `generic`, `group`, `none`, `presentation`, plus
  layout-table roles `layouttable`, `layouttablerow`, `layouttablecell`,
  `table`, `rowgroup`, `row`, `cell`).
- **`drop-redundant-names`** — when a container's accessible name is the
  concatenation of its descendants' names, drop the container name.
- **`drop-redundant-ids`** — drops `id` and `data-testid` attrs on nodes
  that already have a name (id is only needed as a fallback locator for
  nameless elements).
- **`prune-empty-leaves`** — removes leaves with no name and no addressable
  attrs; cascades through containers that become empty.
- **`truncate-text`** — caps `text:` node content past N chars (default 60,
  override `PWL_TEXT_LIMIT`).

## Fixture kinds

A fixture is either **static** or **live**, declared in `fixtures/manifest.ts`:

- **Static** (`file`): single-file HTML in `fixtures/pages/`, served from the
  local fixture HTTP server. Use for SSR pages whose key interactive elements
  survive without their original CSS/JS. Accuracy verification is rigorous —
  every must-locate item must resolve via `getByRole(role,{name})` against the
  re-served fixture.
- **Live** (`liveUrl`): playwriter navigates directly to the URL when freezing
  the baseline. Use for authenticated SPAs (Cloud Console, ASC, Meta Ads
  Library). The trust contract: playwriter found the items when freezing the
  baseline, so the {role,name} pairs are valid; transforms must not drop them.
  No live DOM round-trip is attempted.

## The `pwl` wrapper CLI

`pwl` is a drop-in replacement for `playwriter` that runs the canonical
pipeline on snapshot output. Token deltas are reported on stderr.

```bash
# install once
cd ~/playwriter-fork/pwl && npm install && npm link

# pass-through: forwards to playwriter, transforms detected snapshot blocks
pwl -s 5 -e 'await page.goto("https://example.com"); console.log(await snapshot({page}))'

# explicit snapshot mode (bypasses playwriter's 10K-char stdout truncation —
# uses fs.writeFileSync inside the eval, so the agent gets the FULL transformed
# snapshot regardless of size):
pwl -s 5 snapshot --url=https://news.ycombinator.com
pwl -s 5 snapshot                 # snapshot whatever's already loaded

# navigation and wait primitives
pwl -s 5 goto https://example.com
pwl -s 5 press Enter
pwl -s 5 wait "Welcome back" --timeout=5000  # event-driven waitFor()

# default interaction path — observe immediately before every click or fill
pwl -s 5 actions --find="Email"
# 7ce21a40:e3  fill|click  textbox "Email"
pwl -s 5 act 7ce21a40:e3 fill "user@example.com"
pwl -s 5 actions --find="Sign in"
pwl -s 5 act b816728f:e7 click

# compatibility escape hatches when the indexed table cannot express an action
pwl -s 5 click "Save" --role=button
pwl -s 5 fill Email "user@example.com"

# value-returning primitives — emit just the value on stdout (no "ok ..." prefix).
pwl -s 5 url                                  # prints current page URL
pwl -s 5 screenshot                           # saves to ./pwl-screenshot-<ts>.png
pwl -s 5 screenshot ./shot.png --full-page    # explicit path, full page

# profile selection when more than one Chrome profile has Playwriter connected
pwl profile list                              # copy a KEY from the table
pwl --profile <key> goto https://example.com  # agent session auto-creates in that profile

# escape hatches
pwl --raw <args>                  # verbatim, no transform
pwl --pipeline=compact-format <args>   # custom pipeline override
```

When a raw `pwl -s N -e <code>` call is a one-liner equivalent of a
primitive (e.g. `page.url()`, `page.goto("...")`, `page.screenshot({path:...})`,
or a bare `getByRole().click()` / `.fill()`), `pwl` prints a one-line tip
on stderr after the call:

```
[pwl] tip: `pwl url` — same effect, fewer tokens
```

The call itself is unchanged. Silence the tips with `PWL_NO_TIPS=1`.

Real-world output:

```
$ pwl -s 5 snapshot --url=https://news.ycombinator.com
- list:
  - link "Hacker News"
  - link "new"
  ...
[pwl] snapshot 5060→3042 tok (-39.9%, saved 2018)
```

### Query-scoped snapshots

Filter the snapshot to just what you care about — usually 90%+ smaller.

```bash
pwl -s 5 snapshot --find="sign in"        # prune to paths matching role or name
pwl -s 5 snapshot --in=navigation         # subtree under a role
pwl -s 5 snapshot --in=navigation:Primary # role:name precision
```

`--find` is case-insensitive substring match. If a common substring catches
incidental matches (e.g. `--find=comments` matches "62 comments" links),
narrow with `--in=<role>` instead.

Lookup benchmark (5 nav lookups per fixture, full snapshot once vs 5 `--find`):

| fixture | full | 5× find | delta | accuracy |
|---|---|---|---|---|
| github-home | 2342 | 260 | **−88.9%** | 5/5 |
| hackernews | 3042 | 610 | **−79.9%** | 5/5 |

Per-individual-lookup deltas: **−86% to −99.7%**. HN's aggregate dips because
`--find=comments` substring-matched all "62 comments" / "141 comments" links;
unique terms hit −99%+. Run yourself: `PLAYWRITER_SESSION=5 npx tsx bench/run-lookup.ts`.

**Cross-role ambiguity:** `click` / `fill` refuse if more than one role
matches the name (e.g. both a button and a link named "Save"). The error
message lists the matched roles; pass `--role=...` to disambiguate. Within a
single role, multiple matches also error unless `--first` is set.

**Indexed actions are the default:** run `actions` immediately before every
routine click or fill and use `act` with the returned ref. Use name-based
`click` / `fill`, guessed selectors, or raw Playwright only when the table
cannot express the required operation. Use `snapshot` for hierarchy,
surrounding text, and non-interactive content.

**Indexed-action freshness:** every `actions` call replaces the previous table
for that page. `act` rejects refs from an older generation, after a URL change,
when the target's accessible role/name changed, or when its saved locator no
longer resolves uniquely. Refresh the table after navigation or a meaningful
UI update. Use `snapshot` instead when you need page hierarchy or surrounding
non-interactive content to decide what to do.

### Local telemetry

Every `pwl` invocation appends a single JSON line to
`~/.cache/pwl/telemetry.jsonl` so you can see real usage patterns over
time. **Local only — nothing leaves the machine.** Disable with
`PWL_NO_TELEMETRY=1`.

```bash
pwl stats                # rolled-up summary by command/host/error
pwl telemetry            # show log path + how to disable/clear
pwl telemetry clear      # wipe the log
```

What's captured per call: command, session, wall time, exit/ok, token
counts, role/count for actions, hostname (not full URL) for navigations,
flags used. **Not captured:** snapshot content, fill values, full URLs.

Sample `pwl stats` output:

```
[pwl] 3 calls over 0.0 days (/Users/.../telemetry.jsonl)

by command:
  snapshot       1   100% ok   avg 1086ms
  click          1   100% ok   avg 341ms
  raw            1   100% ok   avg 468ms

snapshot tokens (real-world):
  raw:       131
  out:       85
  delta:     -35.1%  over 1 snapshots

top hosts:
  localhost                                2
```

### Multi-step task savings (scenario benchmark)

Login scenario (4 actions + verify), measured tokens of stdout/stderr/argv
combined across all steps:

| metric | current `-e` style | primitives | delta |
|---|---|---|---|
| total tokens | 490 | 200 | **−59.2%** |
| stdout tokens | 266 | 102 | **−61.7%** |
| wall ms | 3803 | 2879 | **−24.3%** |

Bigger wins on dense pages where snapshot dumps dominate. Run scenarios
yourself: `PLAYWRITER_SESSION=5 pnpm exec tsx bench/run-scenario.ts`. The
harness uses separate warmed sessions for each arm, disables CLI tips, and
fails unless both arms reach the expected final page state.

## Setup

```bash
cd ~/playwriter-fork/pwl
npm install
npx playwright install chromium   # for the accuracy verifier
```

You also need the `playwriter` **fork** installed globally. `pwl` depends on
the cynisca fork (own-tab-per-session, lazy sessions, relaxed ScopedFS), cloned
at `~/playwriter-fork` and linked at `/opt/homebrew/bin/playwriter`. The old
`~/playwriter-lean` path is a compatibility symlink to `~/playwriter-fork/pwl`:
```bash
git clone https://github.com/cynisca/playwriter ~/playwriter-fork
cd ~/playwriter-fork && npm install && npm link
```

## Sessions and parallelism

A "session" is one Chrome tab. With the fork, **each session lazily creates and
owns its own dedicated tab** (all sharing one browser context → shared
cookies/logins, isolated navigation), so concurrent runs don't clobber each
other. Sessions auto-create for any string id — no `session new` needed.

`pwl` derives the session from `CLAUDE_CODE_SESSION_ID` (precedence: explicit
`-s <id>` > `PLAYWRITER_SESSION` env > `CLAUDE_CODE_SESSION_ID`), so each Claude
Code agent automatically gets its own tab. **Agents just omit `-s`** — no pool,
no lease, no coordination. A finished session's tab is auto-reaped after 15 min
idle (`PLAYWRITER_SESSION_TTL_MS`); `playwriter session close <id>` frees one on
demand. `PLAYWRITER_ATTACH_ACTIVE=true` reverts to the legacy "drive the first
existing tab" behavior.

### Browser Profiles

If exactly one Chrome profile has the Playwriter extension connected, agents can
keep omitting `-s` and `--profile`; the relay selects it automatically. If
multiple profiles are connected, run:

```bash
pwl profile list
```

Then copy the `KEY` for the profile you want and pass it on any command:

```bash
pwl --profile <key> snapshot --url=https://example.com
PWL_PROFILE=<key> pwl click "Sign in"
```

`--profile` is a `pwl` convenience over the fork's `--browser` /
`PLAYWRITER_EXTENSION_ID` support. The key is stable per extension install, so
two Chrome profiles signed into the same Google account still remain distinct.
Once a session is born in a profile, the fork stores that profile binding in the
session metadata; later calls for that same session keep using the same profile.

In Codex's restricted sandbox, localhost relay access may require running `pwl`
with escalated command permission. If a `pwl` command fails with a localhost
network error such as `fetch failed` or `Operation not permitted`, rerun it with
approval and request a persistent prefix rule for `["pwl"]`.

For the benchmark runners below, set a fixed session id so the corpus is
reproducible (click the extension icon green on the target tab once):

```bash
export PLAYWRITER_SESSION=5
```

## Workflow

```bash
# Freeze baselines from current playwriter (run once, or after upstream upgrade)
npx tsx bench/run-baseline.ts

# Try a candidate transform pipeline
npx tsx bench/run-candidate.ts --candidate=compact-format

# Run the canonical pipeline (current best)
npx tsx bench/run-candidate.ts \
  --candidate=collapse-passthrough+drop-redundant-names+prune-empty-leaves+truncate-text+compact-format

# Limit to a single fixture while iterating
npx tsx bench/run-candidate.ts --candidate=compact-format --only=02-login-form
```

Each candidate run writes `results/<timestamp>/report.md` with a per-fixture
matrix of bytes / tokens / accuracy deltas.

## Tests

```bash
npm test           # vitest run, all modules
npm run test:watch
```

## Adding a new transform

1. Create `transforms/<name>.ts` exporting a default `Transform`
   (`(raw: string) => string`).
2. Register it in `transforms/index.ts`.
3. Add a `tests/<name>.test.ts` covering at minimum the idempotence property and
   one realistic-input snapshot test.
4. Run the bench: `npx tsx bench/run-candidate.ts --candidate=<name>`.

## Adding a new fixture

1. Either author a synthetic HTML page in `fixtures/pages/` or capture a live
   one: `npx tsx fixtures/capture.ts <url> <slug>`.
2. Add an entry to `fixtures/manifest.ts`.
3. Add must-locate items to `accuracy/must-locate.ts` (the critical interactive
   elements an agent would need to reach).
4. Re-freeze baselines: `npx tsx bench/run-baseline.ts --only=<id>`.

## Layout

See `PLAN.md` for the full design rationale. Quick reference:

```
fixtures/    server + manifest + frozen pages + capture helper
bench/       parser, metrics, baseline runner, candidate runner, report
transforms/  registry + individual transforms
accuracy/    must-locate registry + headless-Playwright verifier
baselines/   frozen baseline outputs (committed)
results/     per-run reports (gitignored)
types.ts     shared types
```
