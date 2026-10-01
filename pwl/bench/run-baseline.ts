// Drive playwriter against each fixture and freeze the output as baseline.
//
// Requirements:
//   - playwriter installed globally (`npm i -g playwriter`)
//   - PLAYWRITER_SESSION env var set (run `playwriter session new` once,
//     click the extension green on the new tab, export the id).
//
// Usage:
//   tsx bench/run-baseline.ts [--only=<fixtureId>]

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";

const pExecFile = promisify(execFile);
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { parseArgs } from "node:util";

import { fixtures } from "../fixtures/manifest.ts";
import { start as startServer } from "../fixtures/server.ts";
import { parse } from "./snapshot-tree.ts";
import { measure, timer, disposeEncoder } from "./measure.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BASELINES = join(ROOT, "baselines");

async function main() {
  const session = process.env.PLAYWRITER_SESSION;
  if (!session) {
    console.error(
      "PLAYWRITER_SESSION not set. Run `playwriter session new`, click the\n" +
        "extension on the new tab, then `export PLAYWRITER_SESSION=<id>`.",
    );
    process.exit(1);
  }

  const { values } = parseArgs({
    options: { only: { type: "string" } },
    strict: false,
  });
  const only = values.only as string | undefined;
  const targets = only ? fixtures.filter((f) => f.id === only) : fixtures;
  if (targets.length === 0) {
    console.error(`No fixtures match --only=${only}`);
    process.exit(1);
  }

  const server = await startServer();
  console.log(`fixture server up`);

  try {
    for (const fix of targets) {
      if (!fix.file && !fix.liveUrl) {
        throw new Error(`Fixture ${fix.id} has neither file nor liveUrl`);
      }
      const url = fix.liveUrl ?? server.url(fix.file!);
      const tmp = join(tmpdir(), `pwl-baseline-${fix.id}.txt`);
      // Mirror the runtime goto-detach recovery: SPA redirects (Next.js
      // middleware, auth gates) detach the initial frame and throw, but
      // the navigation completes. Wait for DCL on the post-redirect frame
      // before snapshotting so live fixtures like superwall actually freeze.
      // Mirror the runtime detach recovery: SPA redirects (Next.js
      // middleware, auth gates) detach the initial frame mid-goto, but
      // the navigation lands. Don't wait for DCL on the new frame — the
      // JS ctx is briefly unusable across the swap. snapshot() reads
      // the AX tree directly and works fine. Tiny grace pause lets the
      // accessibility tree finish populating after the swap.
      // Mirror the runtime detach recovery: SPA redirects (Next.js
      // middleware, auth gates) detach the initial frame mid-goto, but
      // the navigation lands. Don't wait for DCL on the new frame — the
      // JS ctx is briefly unusable across the swap. snapshot() reads
      // the AX tree directly and works fine. Tiny grace pause lets the
      // accessibility tree finish populating after the swap.
      // showDiffSinceLastCall:false forces a full snapshot — sessions
      // reused across baselines otherwise return "No changes since…".
      const code = `try { await page.goto(${JSON.stringify(url)}, {waitUntil: "domcontentloaded", timeout: 25000}); } catch (e) { const m = String(e && e.message || e); if (!/Frame (was|has been) detached|frame got detached/i.test(m)) throw e; await page.waitForTimeout(2000); } require("fs").writeFileSync(${JSON.stringify(tmp)}, await snapshot({page, showDiffSinceLastCall: false}))`;

      console.log(`\n[${fix.id}] navigating + snapshotting…`);
      const t = timer();
      await pExecFile("playwriter", ["-s", session, "-e", code, "--timeout", "30000"]);
      const wallMs = t.stop();

      if (!existsSync(tmp)) {
        console.error(`  expected snapshot at ${tmp} but file is missing`);
        process.exit(2);
      }
      const output = readFileSync(tmp, "utf8");
      const tree = parse(output);
      const metrics = measure(output, tree, wallMs);

      const dir = join(BASELINES, fix.id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "snapshot.txt"), output);
      writeFileSync(
        join(dir, "metrics.json"),
        JSON.stringify(metrics, null, 2),
      );
      console.log(
        `  ${metrics.bytes}B / ${metrics.tokens} tok / ${metrics.nodeCount} nodes / ${metrics.wallMs.toFixed(0)}ms`,
      );
    }
  } finally {
    await server.stop();
    disposeEncoder();
  }

  console.log(`\nbaselines saved under ${BASELINES}/`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
