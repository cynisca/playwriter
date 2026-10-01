// Lookup benchmark: compare the cost of one full snapshot vs N targeted
// `--find` snapshots for a list of lookups the agent might want to do on
// the same page. Designed to evaluate Tier-1 #2 (query-scoped snapshots).
//
// Usage:
//   PLAYWRITER_SESSION=5 tsx bench/run-lookup.ts

import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { start as startServer } from "../fixtures/server.ts";
import { tokens, disposeEncoder } from "./measure.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RESULTS = join(ROOT, "results");

const PWL = join(ROOT, "bin", "pwl");

interface LookupTask {
  fixtureFile: string;
  fixtureId: string;
  description: string;
  lookups: Array<{ term: string; expectedSubstring: string }>;
}

const TASKS: LookupTask[] = [
  {
    fixtureFile: "04-github-home.html",
    fixtureId: "04-github-home",
    description: "GitHub home — 5 nav lookups",
    lookups: [
      { term: "Sign in", expectedSubstring: 'link "Sign in"' },
      { term: "Pricing", expectedSubstring: 'link "Pricing"' },
      { term: "Open Source", expectedSubstring: 'button "Open Source"' },
      { term: "Enterprise", expectedSubstring: 'button "Enterprise"' },
      { term: "Skip to content", expectedSubstring: 'link "Skip to content"' },
    ],
  },
  {
    fixtureFile: "03-hackernews.html",
    fixtureId: "03-hackernews",
    description: "Hacker News — 5 nav lookups",
    lookups: [
      { term: "submit", expectedSubstring: 'link "submit"' },
      { term: "ask", expectedSubstring: 'link "ask"' },
      { term: "comments", expectedSubstring: 'link "comments"' },
      { term: "login", expectedSubstring: 'link "login"' },
      { term: "new", expectedSubstring: 'link "new"' },
    ],
  },
];

async function runPwl(args: string[]): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const child = spawn(PWL, args, { stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (c: Buffer) => (stdout += c.toString("utf8")));
  child.stderr.on("data", (c: Buffer) => (stderr += c.toString("utf8")));
  const exitCode: number = await new Promise((res) =>
    child.on("close", (code) => res(code ?? 0)),
  );
  return { stdout, stderr, exitCode };
}

function pct(curr: number, base: number): string {
  if (base === 0) return "n/a";
  return `${((curr - base) / base * 100).toFixed(1)}%`;
}

async function runTask(task: LookupTask, session: string, url: string): Promise<string> {
  console.log(`\n▶ ${task.description}`);
  // Navigate + warm baseline once
  const baseline = await runPwl(["-s", session, "snapshot", `--url=${url}`]);
  if (baseline.exitCode !== 0) {
    console.error(`  baseline failed: ${baseline.stderr}`);
    return "";
  }
  const baselineToks = tokens(baseline.stdout);
  console.log(`  full snapshot: ${baselineToks} tok`);

  let queryTotal = 0;
  let correct = 0;
  const lines: string[] = [];
  lines.push(`# ${task.description}`);
  lines.push(``);
  lines.push(`| lookup | full tokens | query tokens | found? | delta |`);
  lines.push(`|---|---|---|---|---|`);

  for (const lookup of task.lookups) {
    const r = await runPwl(["-s", session, "snapshot", `--find=${lookup.term}`]);
    const queryToks = tokens(r.stdout);
    const found = r.stdout.includes(lookup.expectedSubstring);
    if (found) correct++;
    queryTotal += queryToks;
    lines.push(
      `| ${lookup.term} | ${baselineToks} | ${queryToks} | ${found ? "✓" : "✗"} | ${pct(queryToks, baselineToks)} |`,
    );
    console.log(
      `  --find="${lookup.term}": ${queryToks} tok ${found ? "✓" : "✗"}`,
    );
  }

  // Comparison: agent does ALL lookups
  // Mode A: 1 full snapshot, find them mentally — cost = baselineToks
  // Mode B: N filtered snapshots — cost = queryTotal
  const totalSavings = pct(queryTotal, baselineToks);
  lines.push(``);
  lines.push(`## Aggregate (${task.lookups.length} lookups on the same page)`);
  lines.push(``);
  lines.push(`| approach | tokens | accuracy |`);
  lines.push(`|---|---|---|`);
  lines.push(`| full snapshot once (mode A) | ${baselineToks} | n/a |`);
  lines.push(`| ${task.lookups.length}× --find (mode B) | ${queryTotal} | ${correct}/${task.lookups.length} |`);
  lines.push(`| **delta** | **${totalSavings}** | **${correct === task.lookups.length ? "100%" : `${(correct / task.lookups.length * 100).toFixed(0)}%`}** |`);
  console.log(
    `  total: full=${baselineToks} tok | ${task.lookups.length}× query=${queryTotal} tok (${totalSavings}), accuracy ${correct}/${task.lookups.length}`,
  );

  return lines.join("\n") + "\n";
}

async function main() {
  const session = process.env.PLAYWRITER_SESSION;
  if (!session) {
    console.error("PLAYWRITER_SESSION not set");
    process.exit(1);
  }

  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const outRoot = join(RESULTS, `lookup-${ts}`);
  mkdirSync(outRoot, { recursive: true });

  const server = await startServer();
  const reports: string[] = [];
  try {
    for (const task of TASKS) {
      const url = server.url(task.fixtureFile);
      const md = await runTask(task, session, url);
      if (md) {
        const dir = join(outRoot, task.fixtureId);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "report.md"), md);
        reports.push(md);
      }
    }
    writeFileSync(join(outRoot, "report.md"), reports.join("\n---\n\n"));
    console.log(`\nreports under ${outRoot}/`);
  } finally {
    await server.stop();
    disposeEncoder();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
