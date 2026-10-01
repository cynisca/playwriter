// Unit tests for bench/snapshot-block.ts — both isSnapshotLine and
// transformOutput. Imports the real module (not a copy of the regex).

import { describe, it, expect } from "vitest";
import { isSnapshotLine, transformOutput } from "../bench/snapshot-block.ts";
import { tokens } from "../bench/measure.ts";

describe("isSnapshotLine", () => {
  it("recognizes a leaf line", () => {
    expect(isSnapshotLine('- role=link[name="X"]')).toBe(true);
  });

  it("recognizes a container line", () => {
    expect(isSnapshotLine("- banner:")).toBe(true);
  });

  it("recognizes an indented child line", () => {
    expect(isSnapshotLine('    - role=button[name="Save"]')).toBe(true);
  });

  it("recognizes a [log]-prefixed first line", () => {
    expect(isSnapshotLine('[log] - role=link[name="X"]')).toBe(true);
  });

  it("rejects plain console output", () => {
    expect(isSnapshotLine("[log] hello world")).toBe(false);
  });

  it("rejects the playwriter Console output: header", () => {
    expect(isSnapshotLine("Console output:")).toBe(false);
  });

  it("rejects empty lines", () => {
    expect(isSnapshotLine("")).toBe(false);
    expect(isSnapshotLine("   ")).toBe(false);
  });

  it("rejects lines that start with - but no space (not a snapshot list)", () => {
    expect(isSnapshotLine("--flag")).toBe(false);
  });
});

describe("transformOutput", () => {
  const upper = (s: string) => s.toUpperCase();
  const identity = (s: string) => s;

  it("returns empty output and zero tokens for empty input", () => {
    const r = transformOutput("", upper);
    expect(r.out).toBe("");
    expect(r.baselineToks).toBe(0);
    expect(r.candidateToks).toBe(0);
  });

  it("passes non-snapshot text through unchanged with zero tokens", () => {
    const input = "Console output:\nhello world\nsome other line";
    const r = transformOutput(input, upper);
    expect(r.out).toBe(input);
    expect(r.baselineToks).toBe(0);
    expect(r.candidateToks).toBe(0);
  });

  it("transforms a single snapshot block and reports token counts", () => {
    const block = '- banner:\n  - link "Home"\n  - link "About"';
    const r = transformOutput(block, upper);
    expect(r.out).toBe(block.toUpperCase());
    expect(r.baselineToks).toBe(tokens(block));
    expect(r.candidateToks).toBe(tokens(block.toUpperCase()));
    expect(r.baselineToks).toBeGreaterThan(0);
  });

  it("preserves the [log] prefix on the first line of a snapshot block", () => {
    const input = '[log] - banner:\n  - link "Home"';
    const r = transformOutput(input, upper);
    // The clean block (without [log] prefix) is what's transformed.
    const clean = '- banner:\n  - link "Home"';
    expect(r.out).toBe("[log] " + clean.toUpperCase());
    expect(r.baselineToks).toBe(tokens(clean));
    expect(r.candidateToks).toBe(tokens(clean.toUpperCase()));
  });

  it("passes header and footer through unchanged around a snapshot block", () => {
    const header = "Console output:";
    const block = '- banner:\n  - link "Home"';
    const footer = "done.";
    const input = `${header}\n${block}\n${footer}`;
    const r = transformOutput(input, upper);
    expect(r.out).toBe(`${header}\n${block.toUpperCase()}\n${footer}`);
    expect(r.baselineToks).toBe(tokens(block));
    expect(r.candidateToks).toBe(tokens(block.toUpperCase()));
  });

  it("transforms two separate snapshot blocks independently", () => {
    const blockA = '- banner:\n  - link "Home"';
    const blockB = '- main:\n  - heading "Title"';
    const input = `${blockA}\nplain text between\n${blockB}`;
    const r = transformOutput(input, upper);
    expect(r.out).toBe(
      `${blockA.toUpperCase()}\nplain text between\n${blockB.toUpperCase()}`,
    );
    expect(r.baselineToks).toBe(tokens(blockA) + tokens(blockB));
    expect(r.candidateToks).toBe(
      tokens(blockA.toUpperCase()) + tokens(blockB.toUpperCase()),
    );
  });

  it("identity transform leaves output unchanged with equal token counts", () => {
    const input = 'header\n- banner:\n  - link "Home"\nfooter';
    const r = transformOutput(input, identity);
    expect(r.out).toBe(input);
    expect(r.baselineToks).toBe(r.candidateToks);
    expect(r.baselineToks).toBeGreaterThan(0);
  });

  it("empty-string transform replaces the snapshot block with an empty line", () => {
    const block = '- banner:\n  - link "Home"';
    const input = `before\n${block}\nafter`;
    const r = transformOutput(input, () => "");
    // The block is replaced by a single empty line (one entry pushed to out).
    expect(r.out).toBe("before\n\nafter");
    expect(r.baselineToks).toBe(tokens(block));
    expect(r.candidateToks).toBe(0);
  });

  it("transform that adds content yields candidateToks > baselineToks", () => {
    const block = "- banner:";
    const input = block;
    const padded = (s: string) => s + "\nextra extra extra extra extra";
    const r = transformOutput(input, padded);
    expect(r.candidateToks).toBeGreaterThan(r.baselineToks);
  });

  it("strips a single trailing newline from the transform output", () => {
    const block = "- banner:";
    const r = transformOutput(block, (s) => s + "\n");
    // The trailing \n added by the transform should be stripped.
    expect(r.out).toBe(block);
  });

  it("preserves blank lines between non-snapshot text", () => {
    const input = "header\n\nfooter";
    const r = transformOutput(input, upper);
    expect(r.out).toBe(input);
  });

  it("preserves a trailing newline structure across mixed input", () => {
    // Trailing newline => split produces a trailing "" which is non-snapshot
    // and passes through, so the output should also end with "\n".
    const input = "- banner:\n";
    const r = transformOutput(input, upper);
    expect(r.out).toBe("- BANNER:\n");
  });

  it("treats a [log] prefix only on the first line of the block", () => {
    // Only the first line carries the [log] prefix in real playwriter
    // output. The wrapper should preserve it on output and apply the
    // transform to the cleaned block.
    const input = '[log] - banner:\n  - link "Home"\n  - link "About"';
    const clean = '- banner:\n  - link "Home"\n  - link "About"';
    const r = transformOutput(input, identity);
    expect(r.out).toBe("[log] " + clean);
    expect(r.baselineToks).toBe(tokens(clean));
    expect(r.candidateToks).toBe(tokens(clean));
  });

  it("handles back-to-back blocks separated by a single non-snapshot line", () => {
    const a = "- banner:";
    const b = "- main:";
    const input = `${a}\n\n${b}`; // blank line breaks the block run
    const r = transformOutput(input, upper);
    expect(r.out).toBe(`${a.toUpperCase()}\n\n${b.toUpperCase()}`);
    expect(r.baselineToks).toBe(tokens(a) + tokens(b));
    expect(r.candidateToks).toBe(tokens(a.toUpperCase()) + tokens(b.toUpperCase()));
  });

  it("counts tokens against the cleaned (no [log]) block, not the prefixed string", () => {
    const input = '[log] - banner:';
    const clean = '- banner:';
    const r = transformOutput(input, identity);
    expect(r.baselineToks).toBe(tokens(clean));
    expect(r.candidateToks).toBe(tokens(clean));
    // Sanity: tokens of the [log]-prefixed line would be larger.
    expect(tokens(input)).toBeGreaterThan(r.baselineToks);
  });
});
