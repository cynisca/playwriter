// Apply a transform pipeline to frozen baselines and measure the deltas.
//
// Usage:
//   tsx bench/run-candidate.ts --candidate=compact-format
//   tsx bench/run-candidate.ts --candidate=a+b+c [--only=<fixtureId>]

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { fixtures } from "../fixtures/manifest.ts";
import { start as startServer } from "../fixtures/server.ts";
import { compose } from "../transforms/index.ts";
import { parse } from "./snapshot-tree.ts";
import { measure, timer, disposeEncoder } from "./measure.ts";
import { verify, verifyStructural, closeBrowser } from "../accuracy/verify.ts";
import { mustLocate } from "../accuracy/must-locate.ts";
import type { Metrics, AccuracyResult } from "../types.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BASELINES = join(ROOT, "baselines");
const RESULTS = join(ROOT, "results");

interface Row {
  id: string;
  baseline: Metrics;
  candidate: Metrics;
  accuracy: AccuracyResult;
  output: string;
}

function pct(curr: number, base: number): string {
  if (base === 0) return "n/a";
  const delta = ((curr - base) / base) * 100;
  const sign = delta > 0 ? "+" : "";
  return `${sign}${delta.toFixed(1)}%`;
}

function renderReport(candidateName: string, rows: Row[], ts: string): string {
  const lines: string[] = [];
  lines.push(`# Candidate: \`${candidateName}\``);
  lines.push(``);
  lines.push(`_Run: ${ts}_`);
  lines.push(``);
  lines.push(`| fixture | bytes | tokens | nodes | accuracy |`);
  lines.push(`|---|---|---|---|---|`);
  for (const r of rows) {
    const b = r.baseline;
    const c = r.candidate;
    const acc = `${r.accuracy.resolvableOnPage}/${r.accuracy.total} (${(r.accuracy.pct * 100).toFixed(0)}%)`;
    const flag = r.accuracy.pct < 1 ? " ⚠" : "";
    lines.push(
      `| ${r.id} | ${b.bytes}→${c.bytes} (${pct(c.bytes, b.bytes)}) | ${b.tokens}→${c.tokens} (${pct(c.tokens, b.tokens)}) | ${b.nodeCount}→${c.nodeCount} | ${acc}${flag} |`,
    );
  }

  const totalB = rows.reduce(
    (a, r) => ({ bytes: a.bytes + r.baseline.bytes, tokens: a.tokens + r.baseline.tokens }),
    { bytes: 0, tokens: 0 },
  );
  const totalC = rows.reduce(
    (a, r) => ({ bytes: a.bytes + r.candidate.bytes, tokens: a.tokens + r.candidate.tokens }),
    { bytes: 0, tokens: 0 },
  );
  lines.push(
    `| **total** | **${totalB.bytes}→${totalC.bytes} (${pct(totalC.bytes, totalB.bytes)})** | **${totalB.tokens}→${totalC.tokens} (${pct(totalC.tokens, totalB.tokens)})** |  |  |`,
  );

  const failures = rows.filter((r) => r.accuracy.pct < 1);
  if (failures.length) {
    lines.push(``);
    lines.push(`## Accuracy regressions`);
    for (const r of failures) {
      lines.push(``);
      lines.push(`### ${r.id}`);
      if (r.accuracy.missingFromSnapshot.length) {
        lines.push(`Missing from snapshot text:`);
        for (const m of r.accuracy.missingFromSnapshot) {
          lines.push(`- \`${m.role}\` "${m.name}"`);
        }
      }
      if (r.accuracy.unresolvable.length) {
        lines.push(`Unresolvable on live page:`);
        for (const m of r.accuracy.unresolvable) {
          lines.push(`- \`${m.role}\` "${m.name}"`);
        }
      }
    }
  }

  return lines.join("\n") + "\n";
}

async function main() {
  const { values } = parseArgs({
    options: {
      candidate: { type: "string" },
      only: { type: "string" },
    },
    strict: false,
  });
  const candidateName = values.candidate as string | undefined;
  if (!candidateName) {
    console.error("Usage: tsx bench/run-candidate.ts --candidate=name1[+name2+...]");
    process.exit(1);
  }
  const pipeline = candidateName.split("+").filter(Boolean);
  const transform = compose(pipeline);

  const only = values.only as string | undefined;
  const targets = only ? fixtures.filter((f) => f.id === only) : fixtures;

  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const outRoot = join(RESULTS, ts);
  mkdirSync(outRoot, { recursive: true });

  const server = await startServer();

  try {
    type Stage1 = {
      fix: (typeof targets)[number];
      output: string;
      baseline: Metrics;
      candidate: Metrics;
    };
    const stage1: Stage1[] = [];
    for (const fix of targets) {
      const baseDir = join(BASELINES, fix.id);
      let baselineText: string;
      let baselineMetrics: Metrics;
      try {
        baselineText = readFileSync(join(baseDir, "snapshot.txt"), "utf8");
        baselineMetrics = JSON.parse(readFileSync(join(baseDir, "metrics.json"), "utf8"));
      } catch {
        console.error(`  no baseline for ${fix.id} — run \`tsx bench/run-baseline.ts\` first`);
        continue;
      }
      const t = timer();
      const output = transform(baselineText);
      const transformMs = t.stop();
      const candidateMetrics = measure(output, parse(output), transformMs);
      stage1.push({ fix, output, baseline: baselineMetrics, candidate: candidateMetrics });
    }

    const accuracies = await Promise.all(
      stage1.map((s) => {
        const items = mustLocate[s.fix.id];
        if (!items) {
          throw new Error(`No must-locate entry for fixture id: ${s.fix.id}`);
        }
        if (s.fix.liveUrl) {
          return Promise.resolve(
            verifyStructural({ fixtureId: s.fix.id, snapshotText: s.output, items }),
          );
        }
        return verify({
          fixtureId: s.fix.id,
          fixtureUrl: server.url(s.fix.file!),
          snapshotText: s.output,
          items,
        });
      }),
    );

    const rows: Row[] = [];
    for (let i = 0; i < stage1.length; i++) {
      const s = stage1[i];
      const accuracy = accuracies[i];
      const dir = join(outRoot, s.fix.id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "output.txt"), s.output);
      writeFileSync(join(dir, "metrics.json"), JSON.stringify(s.candidate, null, 2));
      writeFileSync(join(dir, "accuracy.json"), JSON.stringify(accuracy, null, 2));
      rows.push({ id: s.fix.id, baseline: s.baseline, candidate: s.candidate, accuracy, output: s.output });

      const accFlag = accuracy.pct < 1 ? " ⚠" : "";
      console.log(
        `[${s.fix.id}] ${s.baseline.bytes}→${s.candidate.bytes}B (${pct(s.candidate.bytes, s.baseline.bytes)}), ${s.baseline.tokens}→${s.candidate.tokens} tok (${pct(s.candidate.tokens, s.baseline.tokens)}), accuracy ${(accuracy.pct * 100).toFixed(0)}%${accFlag}`,
      );
    }

    const report = renderReport(candidateName, rows, ts);
    writeFileSync(join(outRoot, "report.md"), report);
    console.log(`\nreport: ${join(outRoot, "report.md")}`);
  } finally {
    await closeBrowser();
    await server.stop();
    disposeEncoder();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
