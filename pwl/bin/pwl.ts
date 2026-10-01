#!/usr/bin/env -S npx tsx
// pwl — playwriter wrapper that runs the canonical snapshot-format pipeline.
//
// Two modes:
//   1. Pass-through:    pwl <playwriter-args>
//      Forwards to playwriter; transforms any snapshot-shaped block in stdout.
//      Output is bounded by playwriter's 10K-char executor truncation.
//
//   2. Snapshot:        pwl -s <id> snapshot [--url=URL]
//      Explicit snapshot via fs.writeFileSync, bypassing the 10K truncation.
//      Returns the full transformed snapshot.
//
// Flags:
//   --raw                 skip transforms (verbatim output)
//   --pipeline=a+b+c      override the canonical pipeline

import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, existsSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve as resolvePath } from 'node:path'
import { compose } from '../transforms/index.ts'
import { tokens } from '../bench/measure.ts'
import { applyQuery, type QueryOpts } from '../bench/query.ts'
import { extractFlag, extractValuedFlag } from '../bench/cli-args.ts'
import { transformOutput } from '../bench/snapshot-block.ts'
import { resolveSession as resolveSessionImpl, relayExecute } from '../bench/relay.ts'
import {
  record as recordTelemetry,
  readAll as readTelemetry,
  clear as clearTelemetry,
  hostnameFromUrl,
  aggregate as aggregateTelemetry,
  logPath as telemetryLogPath,
  classifyExecError,
  sanitizeExecError,
  detectOpKinds,
  detectHostFromCode,
  suggestPrimitive,
  type TelemetryRecord,
} from '../bench/telemetry.ts'
import {
  buildClickCode,
  buildFillCode,
  buildGotoCode,
  buildPressCode,
  buildWaitCode,
  buildUrlCode,
  buildScreenshotCode,
  buildIndexedActionsCode,
  buildIndexedActCode,
  emitActionResult,
  type ActionResult,
  type IndexedActionSnapshot,
} from '../bench/actions.ts'

function fail(msg: string, code = 1): never {
  process.stderr.write(`[pwl] ${msg}\n`)
  process.exit(code)
}

// Parse a short duration like "90s", "30m", "2h", "1d" → milliseconds.
// Returns null on a malformed value.
function parseDuration(s: string): number | null {
  const m = /^(\d+)(s|m|h|d)$/.exec(s.trim())
  if (!m) return null
  const n = Number(m[1])
  const unit = { s: 1e3, m: 60e3, h: 3600e3, d: 86400e3 }[m[2]]!
  return n * unit
}

// Thin wrapper binding the CLI's `fail` (process.exit(1)) into the extracted
// session resolver. See bench/relay.ts for precedence rules.
function resolveSession(label: string, sFlag: string | undefined): string {
  return resolveSessionImpl(label, sFlag, fail)
}

const CANONICAL = [
  'collapse-passthrough',
  'drop-redundant-names',
  'drop-redundant-ids',
  'prune-empty-leaves',
  'truncate-text',
  'compact-format',
]

const DEFAULT_PROFILE_PATH = join(homedir(), '.config', 'pwl', 'default-profile')

function readDefaultProfile(): string | null {
  if (!existsSync(DEFAULT_PROFILE_PATH)) return null
  const key = readFileSync(DEFAULT_PROFILE_PATH, 'utf8').trim()
  return key || null
}

function writeDefaultProfile(key: string): void {
  mkdirSync(join(homedir(), '.config', 'pwl'), { recursive: true })
  writeFileSync(DEFAULT_PROFILE_PATH, `${key}\n`)
}

function clearDefaultProfile(): void {
  rmSync(DEFAULT_PROFILE_PATH, { force: true })
}

function reportDelta(baselineToks: number, candidateToks: number): void {
  if (baselineToks === 0) return
  const delta = baselineToks - candidateToks
  const pct = (delta / baselineToks) * 100
  process.stderr.write(`[pwl] snapshot ${baselineToks}→${candidateToks} tok (-${pct.toFixed(1)}%, saved ${delta})\n`)
}

interface PassThroughOutcome {
  code: number
  baselineToks?: number
  candidateToks?: number
  stdoutTokens?: number
  stderr?: string // captured so failures record WHY, not just "exit"
}

async function passThroughMode(
  args: string[],
  transform: ((s: string) => string) | null,
  mapStdout: (s: string) => string = (s) => s,
): Promise<PassThroughOutcome> {
  // Pipe stderr (instead of inheriting) so we can record the failure reason in
  // telemetry, then write it straight back through so the agent still sees it.
  const child = spawn('playwriter', args, { stdio: ['inherit', 'pipe', 'pipe'] })
  let buf = ''
  let errBuf = ''
  child.stdout.on('data', (c: Buffer) => (buf += c.toString('utf8')))
  child.stderr.on('data', (c: Buffer) => {
    const s = c.toString('utf8')
    errBuf += s
    process.stderr.write(s)
  })
  await new Promise<void>((res) => child.on('close', () => res()))
  if (transform) {
    const { out: transformed, baselineToks, candidateToks } = transformOutput(buf, transform)
    const out = mapStdout(transformed)
    process.stdout.write(out)
    reportDelta(baselineToks, candidateToks)
    return { code: child.exitCode ?? 0, baselineToks, candidateToks, stdoutTokens: tokens(out), stderr: errBuf }
  }
  const out = mapStdout(buf)
  process.stdout.write(out)
  return { code: child.exitCode ?? 0, stdoutTokens: tokens(out), stderr: errBuf }
}

interface SnapshotOutcome {
  code: number
  tokensRaw?: number
  tokensOut?: number
  host?: string
  errKind?: TelemetryRecord['errKind']
  error?: string
}

async function snapshotMode(
  session: string,
  url: string | undefined,
  transform: ((s: string) => string) | null,
  query: QueryOpts,
): Promise<SnapshotOutcome> {
  const tmp = join(tmpdir(), `pwl-${process.pid}-${Date.now()}.txt`)
  const tmpJs = JSON.stringify(tmp)
  const goto = url ? `await page.goto(${JSON.stringify(url)}, {waitUntil: "domcontentloaded", timeout: 25000}); ` : ''
  const code = `${goto}require("fs").writeFileSync(${tmpJs}, await snapshot({page, showDiffSinceLastCall: false}))`
  try {
    await relayExecute(session, code)
  } catch (e: any) {
    const sanitized = sanitizeExecError(e)
    process.stderr.write(`[pwl] playwriter failed: ${sanitized}\n`)
    return {
      code: typeof e.code === 'number' ? e.code : 1,
      host: hostnameFromUrl(url),
      errKind: classifyExecError(e),
      error: sanitized.slice(0, 200),
    }
  }
  if (!existsSync(tmp)) {
    process.stderr.write(`[pwl] expected snapshot at ${tmp} but file is missing\n`)
    return { code: 2, host: hostnameFromUrl(url), errKind: 'missing-output', error: 'snapshot file missing' }
  }
  const raw = readFileSync(tmp, 'utf8')
  unlinkSync(tmp)
  let out = transform ? transform(raw) : raw
  out = applyQuery(out, query)
  process.stdout.write(out)
  const tokensRaw = tokens(raw)
  const tokensOut = tokens(out)
  if (transform) reportDelta(tokensRaw, tokensOut)
  return { code: 0, tokensRaw, tokensOut, host: hostnameFromUrl(url) }
}

type ActionKind = 'click' | 'fill' | 'goto' | 'press' | 'wait'
const ACTION_KINDS: ActionKind[] = ['click', 'fill', 'goto', 'press', 'wait']

async function runJsonCommand<T>(
  session: string,
  buildCode: (tmp: string) => string,
  timeoutMs?: number,
): Promise<{ code: number; result?: T; errKind?: TelemetryRecord['errKind']; error?: string }> {
  const tmp = join(tmpdir(), `pwl-action-${process.pid}-${Date.now()}.json`)
  try {
    await relayExecute(session, buildCode(tmp), timeoutMs)
  } catch (error: unknown) {
    const sanitized = sanitizeExecError(error)
    const errorCode = (error as { code?: unknown } | null)?.code
    process.stderr.write(`[pwl] playwriter failed: ${sanitized}\n`)
    return {
      code: typeof errorCode === 'number' ? errorCode : 1,
      errKind: classifyExecError(error),
      error: sanitized.slice(0, 200),
    }
  }
  if (!existsSync(tmp)) {
    process.stderr.write(`[pwl] action result missing at ${tmp}\n`)
    return { code: 2, errKind: 'missing-output', error: 'action result missing' }
  }
  const result = JSON.parse(readFileSync(tmp, 'utf8')) as T
  unlinkSync(tmp)
  return { code: 0, result }
}

interface ActionOutcome {
  code: number
  result?: ActionResult
  errKind?: TelemetryRecord['errKind']
  error?: string
}

async function actionMode(kind: ActionKind, session: string, args: string[]): Promise<ActionOutcome> {
  let buildCode: (tmp: string) => string
  switch (kind) {
    case 'click': {
      const { value: roleFlag, rest } = extractValuedFlag(args, 'role')
      const { value: firstFlag, rest: rest2 } = extractFlag(rest, 'first')
      const name = rest2.join(' ').trim()
      if (!name) fail('click requires a name argument')
      buildCode = (tmp) => buildClickCode({ name, role: roleFlag, tmp, acceptFirst: firstFlag !== undefined })
      break
    }
    case 'fill': {
      if (args.length < 2) fail('fill requires <name> <value>')
      const name = args[0]
      const value = args.slice(1).join(' ')
      buildCode = (tmp) => buildFillCode({ name, value, tmp })
      break
    }
    case 'goto': {
      const url = args[0]
      if (!url) fail('goto requires a URL')
      buildCode = (tmp) => buildGotoCode({ url, tmp })
      break
    }
    case 'press': {
      const key = args[0]
      if (!key) fail('press requires a key')
      buildCode = (tmp) => buildPressCode({ key, tmp })
      break
    }
    case 'wait': {
      const { value: roleFlag, rest } = extractValuedFlag(args, 'role')
      const { value: timeoutFlag, rest: rest2 } = extractValuedFlag(rest, 'timeout')
      const name = rest2.join(' ').trim()
      if (!name) fail('wait requires a name argument')
      buildCode = (tmp) =>
        buildWaitCode({
          name,
          role: roleFlag,
          timeoutMs: timeoutFlag ? Number(timeoutFlag) : undefined,
          tmp,
        })
      break
    }
  }
  const outcome = await runJsonCommand<ActionResult>(session, buildCode!)
  const code = outcome.result?.ok === false ? 1 : outcome.code
  const { result, errKind, error } = outcome
  emitActionResult(result)
  return { code, result, errKind, error }
}

function buildBaseRecord(cmd: string, session?: string): TelemetryRecord {
  return {
    v: 1,
    ts: Date.now(),
    cmd,
    session,
    ok: false,
    wallMs: 0,
  }
}

// Cheap token estimate (~4 chars/token). Used for the secondary argTokens
// metric so action commands don't pay the ~100ms tiktoken WASM init just to
// size their argv — real tiktoken stays reserved for snapshot/raw output token
// counts (the headline metric) where accuracy matters.
function estimateTokens(s: string): number {
  return s.length === 0 ? 0 : Math.ceil(s.length / 4)
}

function finishAndExit(rec: TelemetryRecord, code: number): never {
  // performance.now() is ms since the node process started, so wallMs now
  // includes module load (tsx transpile + import graph) — previously invisible
  // because timing began inside main(). Excludes only the ~30ms node-binary
  // launch + bash wrapper, which is small and constant.
  rec.wallMs = Math.round(performance.now())
  rec.ok = code === 0
  rec.argTokens = estimateTokens(process.argv.slice(2).join(' '))
  recordTelemetry(rec)
  process.exit(code)
}

function renderStats(stats: ReturnType<typeof aggregateTelemetry>): string {
  if (stats.records === 0) return '[pwl] no telemetry yet\n'
  const days = stats.spanMs / (24 * 60 * 60 * 1000)
  const lines: string[] = []
  lines.push(`[pwl] ${stats.records} calls over ${days.toFixed(1)} days (${telemetryLogPath()})`)
  lines.push('')
  lines.push('by command:')
  const cmdEntries = Object.entries(stats.byCommand).sort((a, b) => b[1].count - a[1].count)
  for (const [cmd, s] of cmdEntries) {
    lines.push(
      `  ${cmd.padEnd(10)} ${String(s.count).padStart(5)}   ${s.okPct.toFixed(0)}% ok   avg ${s.avgWallMs.toFixed(0)}ms`,
    )
  }
  if (stats.snapshot.count > 0) {
    lines.push('')
    lines.push('snapshot tokens (real-world):')
    lines.push(`  raw:       ${stats.snapshot.totalRaw}`)
    lines.push(`  out:       ${stats.snapshot.totalOut}`)
    lines.push(`  delta:     ${stats.snapshot.pct.toFixed(1)}%  over ${stats.snapshot.count} snapshots`)
  }
  if (stats.raw.count > 0) {
    lines.push('')
    lines.push('raw -e (custom code):')
    lines.push(`  calls:        ${stats.raw.count}`)
    lines.push(
      `  argTokens:    ${stats.raw.totalArgTokens} (avg ${(stats.raw.totalArgTokens / stats.raw.count).toFixed(0)})`,
    )
    lines.push(
      `  stdoutTokens: ${stats.raw.totalStdoutTokens} (avg ${(stats.raw.totalStdoutTokens / stats.raw.count).toFixed(0)})`,
    )
    if (stats.raw.opKindCounts.length > 0) {
      const tops = stats.raw.opKindCounts
        .slice(0, 8)
        .map((o) => `${o.op}(${o.count})`)
        .join(', ')
      lines.push(`  ops:          ${tops}`)
    }
  }
  if (stats.errKinds.length > 0) {
    lines.push('')
    lines.push('error kinds:')
    for (const k of stats.errKinds) {
      lines.push(`  ${k.kind.padEnd(16)} ${k.count}`)
    }
  }
  if (stats.errors.length > 0) {
    lines.push('')
    lines.push('errors:')
    for (const e of stats.errors.slice(0, 8)) {
      const byCmd = Object.entries(e.byCmd)
        .sort((a, b) => b[1] - a[1])
        .map(([c, n]) => `${c} ${n}`)
        .join(', ')
      lines.push(`  ${e.error.padEnd(28)} ${String(e.count).padStart(4)}   (${byCmd})`)
    }
  }
  if (stats.sessions.length > 0) {
    lines.push('')
    lines.push('by session (agent):')
    for (const s of stats.sessions) {
      // Session ids are uuids/long — show a readable prefix.
      const id = s.session.length > 18 ? s.session.slice(0, 18) + '…' : s.session
      lines.push(`  ${id.padEnd(20)} ${String(s.count).padStart(5)}   ${s.okPct.toFixed(0)}% ok`)
    }
  }
  if (stats.topHosts.length > 0) {
    lines.push('')
    lines.push('top hosts:')
    for (const h of stats.topHosts) {
      lines.push(`  ${h.host.padEnd(40)} ${h.count}`)
    }
  }
  return lines.join('\n') + '\n'
}

function renderHelp(): string {
  return `pwl — compact Playwriter wrapper for coding agents

Use the user's real Chrome with existing logins/extensions. Each agent gets a
dedicated tab automatically from CLAUDE_CODE_SESSION_ID, so omit -s unless
debugging or sharing an explicit session.

Usage:
  pwl profile list
  pwl profile use <key>
  pwl profile current
  pwl profile clear
  pwl [--profile <key>] goto <url>
  pwl [--profile <key>] actions [--find <text>]
  pwl [--profile <key>] act <ref> click
  pwl [--profile <key>] act <ref> fill <value>
  pwl [--profile <key>] snapshot [--find <text>] [--in <role>] [--url <url>]
  Compatibility escape hatches:
  pwl [--profile <key>] click <name> [--role <role>] [--first]
  pwl [--profile <key>] fill <name> <value>
  pwl [--profile <key>] press <key>
  pwl [--profile <key>] wait <name> [--role <role>] [--timeout <ms>]
  pwl [--profile <key>] url
  pwl [--profile <key>] screenshot [path] [--full-page]
  pwl stats [--since=30m|2h|1d]
  pwl telemetry [clear]
  pwl -e '<playwright code>'

Common flow:
  pwl profile list                         # only needed with multiple profiles
  pwl profile use <key>                    # save preferred profile for agents
  pwl --profile <key> goto https://example.com
  pwl actions --find="Email"                # observe immediately before acting
  pwl act a1b2c3d4:e3 fill "me@example.com"
  pwl actions --find="Sign in"              # refresh after UI changes
  pwl act a1b2c3d4:e7 click
  pwl snapshot --find="account"              # only for surrounding context

Sandbox note:
  In Codex, if localhost relay access fails with fetch failed, ECONNREFUSED, or
  Operation not permitted, rerun the same pwl command with escalation and ask
  for a persistent prefix rule for ["pwl"].
`
}

async function main() {
  let argv = process.argv.slice(2)

  // A first-class flag is easier for agents than coordinating environment
  // variables. Strip it before normal command parsing, then use the same
  // profile pin for direct relay calls and pass-through playwriter calls.
  const { value: profileFlag, rest: argvWithoutProfile } = extractValuedFlag(argv, 'profile')
  if (profileFlag !== undefined) {
    if (!profileFlag.trim()) fail('--profile requires a browser key from `pwl profile list`')
    process.env.PWL_PROFILE = profileFlag.trim()
    argv = argvWithoutProfile
  }

  if (argv[0] === 'profile' && argv[1] === 'use') {
    const key = argv[2]?.trim()
    if (!key) fail('profile use requires a browser key from `pwl profile list`')
    writeDefaultProfile(key)
    process.stdout.write(`[pwl] default profile: ${key}\n`)
    process.stdout.write(`[pwl] saved at ${DEFAULT_PROFILE_PATH}\n`)
    process.exit(0)
  }

  if (argv[0] === 'profile' && argv[1] === 'current') {
    const key = process.env.PWL_PROFILE?.trim() || readDefaultProfile()
    process.stdout.write(key ? `${key}\n` : '[pwl] no default profile set\n')
    process.exit(key ? 0 : 1)
  }

  if (argv[0] === 'profile' && argv[1] === 'clear') {
    clearDefaultProfile()
    process.stdout.write(`[pwl] cleared default profile (${DEFAULT_PROFILE_PATH})\n`)
    process.exit(0)
  }

  if (profileFlag === undefined && !process.env.PWL_PROFILE?.trim()) {
    const defaultProfile = readDefaultProfile()
    if (defaultProfile) {
      process.env.PWL_PROFILE = defaultProfile
    }
  }

  // PWL_PROFILE pins new sessions to a specific Chrome profile (e.g.
  // "install:Chrome:abc123", copy-pasteable from `pwl profile list`'s KEY
  // column). relayExecute() reads it directly; for the
  // pass-through path (spawned `playwriter` subprocess) we forward it via
  // env since that process reads PLAYWRITER_EXTENSION_ID itself. Unset by
  // default — no behavior change for single-profile use.
  if (process.env.PWL_PROFILE?.trim() && !process.env.PLAYWRITER_EXTENSION_ID) {
    process.env.PLAYWRITER_EXTENSION_ID = process.env.PWL_PROFILE.trim()
  }

  if (argv.length === 0 || argv[0] === 'help' || argv[0] === '--help' || argv[0] === '-h') {
    process.stdout.write(renderHelp())
    process.exit(0)
  }

  if (argv[0] === 'profile' && argv[1] === 'list') {
    const defaultProfile = readDefaultProfile()
    const outcome = await passThroughMode(['browser', 'list', ...argv.slice(2)], null, (out) => {
      const mapped = out.replace(
        'Use with: playwriter session new [--browser <key>]',
        'Use with: pwl --profile <key> <command>  (or PWL_PROFILE=<key>)',
      )
      return defaultProfile ? `${mapped.trimEnd()}\n\nDefault profile: ${defaultProfile}\n` : mapped
    })
    process.exit(outcome.code)
  }

  // `pwl stats` and `pwl telemetry ...` short-circuit before flag parsing.
  if (argv[0] === 'stats') {
    // `pwl stats --since=30m|2h|1d` windows the report to recent activity, so a
    // live run isn't diluted by 40 days of history. Default: all history.
    const sinceArg = argv.find((a) => a.startsWith('--since='))?.slice('--since='.length)
    let records = readTelemetry()
    if (sinceArg) {
      const ms = parseDuration(sinceArg)
      if (ms == null) fail(`bad --since value: ${sinceArg} (use e.g. 30m, 2h, 1d)`)
      const cutoff = Date.now() - ms
      records = records.filter((r) => r.ts >= cutoff)
      process.stdout.write(`[pwl] window: last ${sinceArg} (${records.length} calls)\n`)
    }
    process.stdout.write(renderStats(aggregateTelemetry(records)))
    process.exit(0)
  }
  if (argv[0] === 'telemetry' && argv[1] === 'clear') {
    clearTelemetry()
    process.stdout.write(`[pwl] cleared ${telemetryLogPath()}\n`)
    process.exit(0)
  }
  if (argv[0] === 'telemetry') {
    process.stdout.write(`[pwl] telemetry log: ${telemetryLogPath()}\n`)
    process.stdout.write(`[pwl] disable with PWL_NO_TELEMETRY=1\n`)
    process.stdout.write(`[pwl] clear with: pwl telemetry clear\n`)
    process.exit(0)
  }

  const { value: rawFlag, rest: r1 } = extractFlag(argv, 'raw')
  const { value: pipelineFlag, rest: r2 } = extractValuedFlag(r1, 'pipeline')

  const isRaw = rawFlag !== undefined
  const pipelineNames = pipelineFlag ? pipelineFlag.split('+').filter(Boolean) : CANONICAL
  const transform = isRaw ? null : compose(pipelineNames)

  // value-returning subcommands: url, screenshot. Output the value on stdout
  // (URL string / saved path) rather than the standard "ok ..." action line —
  // these primitives exist specifically to return a value to the agent.
  for (const kind of ['url', 'screenshot'] as const) {
    const idx = r2.indexOf(kind)
    if (idx < 0) continue
    const before = r2.slice(0, idx)
    const after = r2.slice(idx + 1)
    const { value: sFlag, rest: bRest } = extractValuedFlag(before, 's')
    if (bRest.length) fail(`unknown args before '${kind}': ${bRest.join(' ')}`)
    const session = resolveSession(kind, sFlag)

    let buildCode: (tmp: string) => string
    let screenshotPath: string | undefined
    // Full-page captures can take much longer than the default eval timeout
    // on long pages (scrolling + stitching); give them extra headroom.
    let timeoutMs: number | undefined
    if (kind === 'url') {
      buildCode = (tmp) => buildUrlCode({ tmp })
    } else {
      const { value: fullPageFlag, rest: a1 } = extractFlag(after, 'full-page')
      const pathArg = a1[0]
      // The relay server is a long-running daemon with its own cwd, which may
      // not match the caller's shell — resolve relative paths against OUR
      // process.cwd() (this CLI invocation) before sending them over, so the
      // screenshot always lands where the caller expects it.
      screenshotPath = resolvePath(process.cwd(), pathArg ?? `pwl-screenshot-${Date.now()}.png`)
      const path = screenshotPath
      timeoutMs = fullPageFlag !== undefined ? 60000 : undefined
      buildCode = (tmp) => buildScreenshotCode({ path, fullPage: fullPageFlag !== undefined, tmp })
    }

    const outcome = await runJsonCommand<ActionResult>(session!, buildCode, timeoutMs)
    const code = outcome.result?.ok === false ? 1 : outcome.code
    const { result, errKind, error } = outcome
    // Never report success without the artifact actually on disk — a `result.ok`
    // from the executor only means the write call didn't throw, not that the
    // file is where we expect it (or survived, e.g. a caller-side cleanup race).
    if (kind === 'screenshot' && result?.ok && (!screenshotPath || !existsSync(screenshotPath))) {
      process.stderr.write(`error: screenshot reported success but file is missing at ${screenshotPath}\n`)
      finishAndExit(buildBaseRecord(kind, session), 1)
    }
    if (result?.ok) {
      const value = kind === 'url' ? result.url : result.path
      if (value) process.stdout.write(`${value}\n`)
    } else if (result) {
      process.stderr.write(`error: ${result.error ?? 'unknown'}\n`)
    }
    const rec = buildBaseRecord(kind, session)
    if (result) {
      rec.error = result.error
      rec.host = hostnameFromUrl(result.url)
      if (!result.ok) rec.errKind = 'action'
    } else if (errKind) {
      rec.errKind = errKind
      rec.error = error
    }
    finishAndExit(rec, code)
  }

  const actionsIdx = r2.indexOf('actions')
  if (actionsIdx >= 0) {
    const before = r2.slice(0, actionsIdx)
    const after = r2.slice(actionsIdx + 1)
    const { value: sFlag, rest: bRest } = extractValuedFlag(before, 's')
    const { value: findFlag, rest: aRest } = extractValuedFlag(after, 'find')
    if (bRest.length || aRest.length) fail(`unknown args: ${[...bRest, ...aRest].join(' ')}`)
    const session = resolveSession('actions', sFlag)
    const outcome = await runJsonCommand<IndexedActionSnapshot>(session, (tmp) => buildIndexedActionsCode({ tmp }))
    if (!outcome.result) {
      const rec = buildBaseRecord('actions', session)
      rec.errKind = outcome.errKind
      rec.error = outcome.error
      finishAndExit(rec, outcome.code)
    }
    const needle = findFlag?.toLowerCase()
    const matches = outcome.result.actions.filter((action) => {
      return !needle || action.name.toLowerCase().includes(needle) || action.role.toLowerCase().includes(needle)
    })
    process.stdout.write(
      matches
        .map((action) => {
          return `${action.ref}  ${action.operations.join('|')}  ${action.role} ${JSON.stringify(action.name)}\n`
        })
        .join(''),
    )
    const rec = buildBaseRecord('actions', session)
    if (findFlag !== undefined) rec.flags = { find: findFlag }
    finishAndExit(rec, outcome.code)
  }

  const actIdx = r2.indexOf('act')
  if (actIdx >= 0) {
    const before = r2.slice(0, actIdx)
    const after = r2.slice(actIdx + 1)
    const { value: sFlag, rest: bRest } = extractValuedFlag(before, 's')
    if (bRest.length) fail(`unknown args before 'act': ${bRest.join(' ')}`)
    const [ref, kind, ...values] = after
    if (!ref || !kind) fail('act needs <ref> and click|fill')
    const operation = (() => {
      if (kind === 'click' && values.length === 0) {
        return { kind: 'click' } as const
      }
      if (kind === 'fill' && values.length === 1) {
        return { kind: 'fill', value: values[0] } as const
      }
      fail(kind === 'fill' ? 'act <ref> fill needs exactly one value' : 'act supports click or fill')
    })()
    const session = resolveSession('act', sFlag)
    const outcome = await runJsonCommand<ActionResult>(session, (tmp) => buildIndexedActCode({ ref, operation, tmp }))
    const code = outcome.result?.ok === false ? 1 : outcome.code
    emitActionResult(outcome.result)
    const rec = buildBaseRecord('act', session)
    if (outcome.result && !outcome.result.ok) {
      rec.errKind = 'action'
      rec.error = outcome.result.error
    }
    if (outcome.errKind) {
      rec.errKind = outcome.errKind
      rec.error = outcome.error
    }
    finishAndExit(rec, code)
  }

  // action subcommands (click / fill / goto / press / wait)
  for (const kind of ACTION_KINDS) {
    const idx = r2.indexOf(kind)
    if (idx < 0) continue
    const before = r2.slice(0, idx)
    const after = r2.slice(idx + 1)
    const { value: sFlag, rest: bRest } = extractValuedFlag(before, 's')
    if (bRest.length) fail(`unknown args before '${kind}': ${bRest.join(' ')}`)
    const session = resolveSession(kind, sFlag)
    const { code, result, errKind, error } = await actionMode(kind as ActionKind, session!, after)
    const rec = buildBaseRecord(kind, session)
    if (result) {
      rec.error = result.error
      rec.role = result.role
      rec.count = result.count
      rec.host = hostnameFromUrl(result.url)
      if (!result.ok) rec.errKind = 'action'
    } else if (errKind) {
      rec.errKind = errKind
      rec.error = error
    }
    finishAndExit(rec, code)
  }

  // snapshot subcommand?
  const snapshotIdx = r2.indexOf('snapshot')
  if (snapshotIdx >= 0) {
    const before = r2.slice(0, snapshotIdx)
    const after = r2.slice(snapshotIdx + 1)
    const { value: sFlag, rest: bRest } = extractValuedFlag(before, 's')
    const { value: urlFlag, rest: a1 } = extractValuedFlag(after, 'url')
    const { value: findFlag, rest: a2 } = extractValuedFlag(a1, 'find')
    const { value: inFlag, rest: aRest } = extractValuedFlag(a2, 'in')
    if (bRest.length || aRest.length) fail(`unknown args: ${[...bRest, ...aRest].join(' ')}`)
    const session = resolveSession('snapshot', sFlag)
    const query: QueryOpts = { find: findFlag, in: inFlag }
    const outcome = await snapshotMode(session!, urlFlag, transform, query)
    const rec = buildBaseRecord('snapshot', session)
    rec.tokensRaw = outcome.tokensRaw
    rec.tokensOut = outcome.tokensOut
    rec.host = outcome.host
    if (outcome.errKind) rec.errKind = outcome.errKind
    if (outcome.error) rec.error = outcome.error
    if (findFlag !== undefined || inFlag !== undefined) {
      rec.flags = {}
      if (findFlag !== undefined) rec.flags.find = findFlag
      if (inFlag !== undefined) rec.flags.in = inFlag
    }
    finishAndExit(rec, outcome.code)
  }

  // pass-through (raw -e, session subcommands, etc.)
  const cmdName = r2[0] === 'session' ? 'session' : 'raw'
  const explicitSession = process.env.PLAYWRITER_SESSION ?? extractValuedFlag(r2, 's').value
  // Pull -e payload (if any) so we can attribute raw calls to a host
  // and record which playwright methods agents actually reach for.
  const eIdx = r2.indexOf('-e')
  const eCode = eIdx >= 0 && eIdx + 1 < r2.length ? r2[eIdx + 1] : undefined

  // Raw `-e` needs a session too. If none was given, derive one (agent id) and
  // splice `-s <id>` into the args forwarded to playwriter. `session`
  // subcommands and any already-pinned call pass through untouched.
  let session = explicitSession
  let forwardArgs = r2
  if (
    cmdName === 'session' &&
    r2[1] === 'new' &&
    process.env.PWL_PROFILE?.trim() &&
    !r2.some((a) => a === '--browser' || a.startsWith('--browser='))
  ) {
    forwardArgs = [...r2, '--browser', process.env.PWL_PROFILE.trim()]
  }
  if (!session && cmdName === 'raw' && eCode !== undefined) {
    session = resolveSession('raw -e', undefined)
    forwardArgs = ['-s', session, ...r2]
  }
  // playwriter's own default eval timeout is 10s, but every other path here
  // uses 30s (relayExecute's default). Raw `-e` therefore timed out at 10s on
  // work the primitives would have tolerated — e.g. waiting on a download.
  // Align the default, and let PWL_EVAL_TIMEOUT_MS override it. An explicit
  // --timeout from the caller always wins.
  //
  // Must also catch the `--timeout=N` equals-sign form, not just the
  // space-separated `--timeout N` one — missing it here used to append a
  // SECOND --timeout flag on top of the caller's, and goke (playwriter's arg
  // parser) rejects a repeated single-value option outright ("does not
  // accept multiple values"), so `pwl --timeout=60000 -e ...` failed 100% of
  // the time with a confusing goke stack trace instead of just working.
  const hasExplicitTimeout = forwardArgs.some((a) => a === '--timeout' || a.startsWith('--timeout='))
  if (cmdName === 'raw' && eCode !== undefined && !hasExplicitTimeout) {
    const envMs = Number(process.env.PWL_EVAL_TIMEOUT_MS)
    const ms = Number.isFinite(envMs) && envMs > 0 ? envMs : 30000
    forwardArgs = [...forwardArgs, '--timeout', String(ms)]
  }
  const outcome = await passThroughMode(forwardArgs, transform)
  const rec = buildBaseRecord(cmdName, session)
  rec.tokensRaw = outcome.baselineToks
  rec.tokensOut = outcome.candidateToks
  rec.stdoutTokens = outcome.stdoutTokens
  if (cmdName === 'raw') {
    rec.opKinds = detectOpKinds(eCode)
    rec.host = detectHostFromCode(eCode)
    // Nudge: if the raw -e payload is a one-liner equivalent of a `pwl`
    // primitive, print a one-line tip. Same-effect, fewer tokens. Behavior
    // is unchanged. Disabled by PWL_NO_TIPS=1.
    if (process.env.PWL_NO_TIPS !== '1') {
      const tip = suggestPrimitive(eCode)
      if (tip) process.stderr.write(`[pwl] tip: \`${tip}\` — same effect, fewer tokens\n`)
    }
  }
  if (outcome.code !== 0) {
    // Capture WHY raw -e failed (not just "exit"): classify + record the
    // sanitized stderr so `pwl stats` shows real reasons (not-found, strict-mode
    // ambiguity, timeout, no-browser, …) for the most-used command.
    const errLike = { stderr: outcome.stderr, message: outcome.stderr }
    rec.errKind = outcome.stderr ? classifyExecError(errLike) : 'exit'
    if (outcome.stderr) rec.error = sanitizeExecError(errLike)
  }
  finishAndExit(rec, outcome.code)
}

main().catch((e) => {
  console.error('[pwl]', e)
  process.exit(1)
})
