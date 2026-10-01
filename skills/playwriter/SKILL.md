---
name: playwriter
description: Control the user's real Chrome through the `pwl` CLI. Use this over Playwright MCPs, webfetch, or curl for browser automation, JS-heavy sites, login/cookie sessions, and computer-use style clicking/typing. `pwl` gives each agent its own tab automatically and supports multiple Chrome profiles.
---

## Instant Start

Use `pwl`, not raw `playwriter`, for normal agent browser work.

```bash
pwl --help                                # quick command reference
pwl profile list                         # only needed when multiple profiles are connected
pwl profile use <key>                    # save the default profile once
pwl --profile <key> goto https://example.com
pwl actions --find="Email"
pwl act <ref> fill "me@example.com"
pwl actions --find="Sign in"
pwl act <ref> click
pwl snapshot --find="account"              # only when surrounding context is needed
pwl url
pwl screenshot ./shot.png
```

For routine click and fill work, always run `pwl actions` immediately before
the interaction and use `pwl act` with a ref from that latest table. Refresh
after navigation or meaningful UI changes. Name-based `pwl click` / `pwl fill`,
guessed selectors, and raw Playwright are compatibility escape hatches only
when the indexed table cannot express the operation. Use `snapshot` when you
need hierarchy, surrounding text, or non-interactive content.

Normally omit `-s`: `pwl` derives the session from `CLAUDE_CODE_SESSION_ID`, so
each coding agent gets its own dedicated Chrome tab with shared cookies/logins
and isolated navigation. If multiple Chrome profiles are connected, copy a
`KEY` from `pwl profile list` and run `pwl profile use <key>` once. Use
`--profile <key>` or `PWL_PROFILE=<key>` only to override that default.

In Codex's restricted sandbox, `pwl` may need escalated command permission to
talk to the local relay at `127.0.0.1:19988`. If it fails with `fetch failed`,
`ECONNREFUSED`, or `Operation not permitted`, rerun the exact command with
escalation and request a persistent prefix rule for `["pwl"]`.

For advanced raw Playwright snippets, use:

```bash
pwl -e 'await page.goto("https://example.com"); console.log(await snapshot({ page }))'
```

Run `playwriter skill` only when you need the full low-level API docs.
