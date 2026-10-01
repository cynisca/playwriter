// Run scenarios in both `current` (raw -e) and `primitives` modes, report
// per-step + total tokens of stdout/stderr to compare the agent's IO cost.
//
// Usage:
//   PLAYWRITER_SESSION=5 tsx bench/run-scenario.ts [--only=<scenarioId>]

import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { start as startServer } from '../fixtures/server.ts'
import { tokens, disposeEncoder } from './measure.ts'
import { createScenario as createLoginScenario } from './scenarios/01-login.ts'
import type { Scenario, ScenarioStep } from './scenarios/types.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const RESULTS = join(ROOT, 'results')

interface StepResult {
  description: string
  argv: string[]
  exitCode: number
  stdout: string
  stderr: string
  argTokens: number // tokens spent encoding the command itself (agent input cost)
  outTokens: number // tokens of stdout (what the agent reads back)
  errTokens: number // tokens of stderr (also visible to the agent)
  totalTokens: number // argTokens + outTokens + errTokens
  wallMs: number
}

function pwlBin(): string {
  return join(ROOT, 'bin', 'pwl')
}

async function runStep(step: ScenarioStep, session: string): Promise<StepResult> {
  const argv = ['-s', session, ...step.command]
  const start = performance.now()
  const child = spawn(pwlBin(), argv, {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PWL_NO_TIPS: '1' },
  })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (c: Buffer) => (stdout += c.toString('utf8')))
  child.stderr.on('data', (c: Buffer) => (stderr += c.toString('utf8')))
  const exitCode: number = await new Promise((res) => child.on('close', (code) => res(code ?? 0)))
  const argTokens = tokens(argv.join(' '))
  const outTokens = tokens(stdout)
  const errTokens = tokens(stderr)
  return {
    description: step.description,
    argv,
    exitCode,
    stdout,
    stderr,
    argTokens,
    outTokens,
    errTokens,
    totalTokens: argTokens + outTokens + errTokens,
    wallMs: performance.now() - start,
  }
}

function sumTokens(results: StepResult[]): {
  argTokens: number
  outTokens: number
  errTokens: number
  totalTokens: number
  wallMs: number
} {
  const arg = results.reduce((a, r) => a + r.argTokens, 0)
  const out = results.reduce((a, r) => a + r.outTokens, 0)
  const err = results.reduce((a, r) => a + r.errTokens, 0)
  const ms = results.reduce((a, r) => a + r.wallMs, 0)
  return { argTokens: arg, outTokens: out, errTokens: err, totalTokens: arg + out + err, wallMs: ms }
}

function formatPct(curr: number, base: number): string {
  if (base === 0) return 'n/a'
  const delta = ((curr - base) / base) * 100
  return `${delta > 0 ? '+' : ''}${delta.toFixed(1)}%`
}

function renderReport(scen: Scenario, current: StepResult[], primitives: StepResult[]): string {
  const c = sumTokens(current)
  const p = sumTokens(primitives)
  const lines: string[] = []
  lines.push(`# Scenario: \`${scen.id}\` — ${scen.description}`)
  const currentVerified = current.at(-1)?.stdout.includes(scen.expectedFinalOutput) ?? false
  const primitivesVerified = primitives.at(-1)?.stdout.includes(scen.expectedFinalOutput) ?? false
  lines.push(``)
  lines.push(`Verified final state: current=${currentVerified}, primitives=${primitivesVerified}`)
  lines.push(``)
  lines.push(`## current (raw \`-e\` style)`)
  lines.push(`| step | argv tok | stdout tok | stderr tok | step total | wall ms | exit |`)
  lines.push(`|---|---|---|---|---|---|---|`)
  for (const r of current) {
    lines.push(
      `| ${r.description} | ${r.argTokens} | ${r.outTokens} | ${r.errTokens} | ${r.totalTokens} | ${r.wallMs.toFixed(0)} | ${r.exitCode} |`,
    )
  }
  lines.push(
    `| **total** | **${c.argTokens}** | **${c.outTokens}** | **${c.errTokens}** | **${c.totalTokens}** | **${c.wallMs.toFixed(0)}** |  |`,
  )
  lines.push(``)
  lines.push(`## primitives (\`pwl click\`/\`fill\`/\`goto\`)`)
  lines.push(`| step | argv tok | stdout tok | stderr tok | step total | wall ms | exit |`)
  lines.push(`|---|---|---|---|---|---|---|`)
  for (const r of primitives) {
    lines.push(
      `| ${r.description} | ${r.argTokens} | ${r.outTokens} | ${r.errTokens} | ${r.totalTokens} | ${r.wallMs.toFixed(0)} | ${r.exitCode} |`,
    )
  }
  lines.push(
    `| **total** | **${p.argTokens}** | **${p.outTokens}** | **${p.errTokens}** | **${p.totalTokens}** | **${p.wallMs.toFixed(0)}** |  |`,
  )
  lines.push(``)
  lines.push(`## delta`)
  lines.push(``)
  lines.push(`| metric | current | primitives | delta |`)
  lines.push(`|---|---|---|---|`)
  lines.push(`| total tokens | ${c.totalTokens} | ${p.totalTokens} | ${formatPct(p.totalTokens, c.totalTokens)} |`)
  lines.push(`| stdout tokens | ${c.outTokens} | ${p.outTokens} | ${formatPct(p.outTokens, c.outTokens)} |`)
  lines.push(`| wall ms | ${c.wallMs.toFixed(0)} | ${p.wallMs.toFixed(0)} | ${formatPct(p.wallMs, c.wallMs)} |`)
  return lines.join('\n') + '\n'
}

async function main() {
  const session = process.env.PLAYWRITER_SESSION
  if (!session) {
    console.error('PLAYWRITER_SESSION not set')
    process.exit(1)
  }
  const { values } = parseArgs({ options: { only: { type: 'string' } }, strict: false })
  const only = values.only as string | undefined

  const ts = new Date().toISOString().replace(/[:.]/g, '-')
  const outRoot = join(RESULTS, `scenario-${ts}`)
  mkdirSync(outRoot, { recursive: true })

  const server = await startServer()
  try {
    const scenarios: Scenario[] = [createLoginScenario({ fixtureUrl: server.url('02-login-form.html') })]
    const targets = only ? scenarios.filter((scenario) => scenario.id === only) : scenarios
    for (const scen of targets) {
      console.log(`\n▶ ${scen.id} — ${scen.description}`)
      const currentSession = `${session}-current`
      const primitivesSession = `${session}-primitives`
      await runStep({ description: 'warm session', command: ['url'] }, currentSession)
      await runStep({ description: 'warm session', command: ['url'] }, primitivesSession)
      const current: StepResult[] = []
      for (const step of scen.current) {
        const r = await runStep(step, currentSession)
        current.push(r)
        console.log(
          `  current  · ${step.description}: ${r.totalTokens} tok, ${r.wallMs.toFixed(0)}ms, exit=${r.exitCode}`,
        )
      }
      const primitives: StepResult[] = []
      for (const step of scen.primitives) {
        const r = await runStep(step, primitivesSession)
        primitives.push(r)
        console.log(
          `  prim     · ${step.description}: ${r.totalTokens} tok, ${r.wallMs.toFixed(0)}ms, exit=${r.exitCode}`,
        )
      }
      const currentVerified =
        current.every((result) => result.exitCode === 0) &&
        (current.at(-1)?.stdout.includes(scen.expectedFinalOutput) ?? false)
      const primitivesVerified =
        primitives.every((result) => result.exitCode === 0) &&
        (primitives.at(-1)?.stdout.includes(scen.expectedFinalOutput) ?? false)
      if (!currentVerified || !primitivesVerified) {
        throw new Error(
          `Scenario ${scen.id} failed final-state verification: current=${currentVerified}, primitives=${primitivesVerified}`,
        )
      }
      const report = renderReport(scen, current, primitives)
      const dir = join(outRoot, scen.id)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'report.md'), report)
      writeFileSync(join(dir, 'raw.json'), JSON.stringify({ current, primitives }, null, 2))
      console.log(`  report → ${join(dir, 'report.md')}`)
    }
  } finally {
    await server.stop()
    disposeEncoder()
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
