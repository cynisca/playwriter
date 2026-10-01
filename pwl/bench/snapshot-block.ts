// Detect snapshot-shaped blocks in arbitrary stdout and run a transform
// pipeline only over those blocks, leaving non-snapshot text alone.
// Used by pwl pass-through mode to transform `[log] - role=...` blocks
// in playwriter's stdout.

import { tokens } from "./measure.ts";

export function isSnapshotLine(raw: string): boolean {
  // Strip an optional `[log]` prefix that playwriter adds to the first
  // line of each console.log call, then check for the indented list-item
  // marker that all snapshot lines start with.
  const s = raw.replace(/^\[log\]\s+/, "");
  return /^\s*-\s+/.test(s);
}

export interface TransformOutputResult {
  out: string;
  baselineToks: number;   // tokens of all snapshot blocks BEFORE transform
  candidateToks: number;  // tokens of all snapshot blocks AFTER transform
}

// Walk the input line-by-line. Contiguous runs of snapshot-shaped lines
// are joined, run through `transform`, and re-emitted with their original
// `[log] ` prefix (if any) preserved on the first line. Other lines pass
// through verbatim.
export function transformOutput(
  input: string,
  transform: (s: string) => string,
): TransformOutputResult {
  const lines = input.split("\n");
  const out: string[] = [];
  let baseline = 0;
  let candidate = 0;
  let i = 0;
  while (i < lines.length) {
    if (isSnapshotLine(lines[i])) {
      const start = i;
      while (i < lines.length && isSnapshotLine(lines[i])) i++;
      const block = lines.slice(start, i).join("\n");
      const hadLog = lines[start].startsWith("[log]");
      const blockClean = hadLog ? block.replace(/^\[log\]\s+/, "") : block;
      const transformed = transform(blockClean).replace(/\n$/, "");
      baseline += tokens(blockClean);
      candidate += tokens(transformed);
      out.push((hadLog ? "[log] " : "") + transformed);
    } else {
      out.push(lines[i]);
      i++;
    }
  }
  return { out: out.join("\n"), baselineToks: baseline, candidateToks: candidate };
}
