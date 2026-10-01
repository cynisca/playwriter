import { describe, it, expect } from "vitest";
import { bytes, tokens, timer, nodeCount, measure } from "../bench/measure.ts";
import { parse } from "../bench/snapshot-tree.ts";

describe("measure.bytes", () => {
  it("counts ASCII byte length", () => {
    expect(bytes("hello")).toBe(5);
    expect(bytes("")).toBe(0);
  });

  it("counts multi-byte UTF-8 correctly", () => {
    // "é" = 2 bytes in UTF-8.
    expect(bytes("é")).toBe(2);
  });
});

describe("measure.tokens", () => {
  it("returns 0 for empty string", () => {
    expect(tokens("")).toBe(0);
  });

  it("returns positive for non-empty", () => {
    expect(tokens("hello world")).toBeGreaterThan(0);
  });

  it("longer strings produce more tokens (roughly)", () => {
    const a = tokens("hi");
    const b = tokens("the quick brown fox jumps over the lazy dog");
    expect(b).toBeGreaterThan(a);
  });
});

describe("measure.timer", () => {
  it("returns elapsed ms >= 0", () => {
    const t = timer();
    const ms = t.stop();
    expect(ms).toBeGreaterThanOrEqual(0);
  });
});

describe("measure.nodeCount", () => {
  it("counts interactive nodes (excludes text)", () => {
    const input = [
      `- main:`, // 1
      `    - role=button[name="A"]`, // 2
      `    - role=link[name="B"]`, // 3
      `    - text: "ignored"`,
      `- banner:`, // 4
      `    - role=link[name="C"]`, // 5
    ].join("\n");
    const t = parse(input);
    expect(nodeCount(t)).toBe(5);
  });

  it("returns 0 on empty tree", () => {
    expect(nodeCount(parse(""))).toBe(0);
  });
});

describe("measure.measure", () => {
  it("returns all four metric fields", () => {
    const input = `- role=button[name="X"]`;
    const t = parse(input);
    const m = measure(input, t, 12.5);
    expect(m.bytes).toBe(input.length);
    expect(m.tokens).toBeGreaterThan(0);
    expect(m.wallMs).toBe(12.5);
    expect(m.nodeCount).toBe(1);
  });
});
