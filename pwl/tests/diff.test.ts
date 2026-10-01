import { describe, it, expect } from "vitest";
import { computeDiff } from "../bench/diff.ts";

const SAMPLE_BEFORE = `- banner:
  - heading "Welcome"
  - link "Home"
  - link "Sign in"
- main:
  - heading "Pricing"
  - link "Get started"
`;

describe("computeDiff", () => {
  it("returns only `= N unchanged` when snapshots are identical", () => {
    const { output, stats } = computeDiff(SAMPLE_BEFORE, SAMPLE_BEFORE);
    expect(stats.added).toBe(0);
    expect(stats.removed).toBe(0);
    expect(stats.unchanged).toBeGreaterThan(0);
    expect(output).toMatch(/^= \d+ unchanged\n$/);
  });

  it("flags an added leaf with +", () => {
    const after = `- banner:
  - heading "Welcome"
  - link "Home"
  - link "Sign in"
  - button "Sign up"
- main:
  - heading "Pricing"
  - link "Get started"
`;
    const { output, stats } = computeDiff(SAMPLE_BEFORE, after);
    expect(stats.added).toBe(1);
    expect(stats.removed).toBe(0);
    expect(output).toContain('+ button "Sign up" @ banner');
  });

  it("flags a removed leaf with -", () => {
    const after = `- banner:
  - heading "Welcome"
  - link "Home"
- main:
  - heading "Pricing"
  - link "Get started"
`;
    const { output, stats } = computeDiff(SAMPLE_BEFORE, after);
    expect(stats.added).toBe(0);
    expect(stats.removed).toBe(1);
    expect(output).toContain('- link "Sign in" @ banner');
  });

  it("flags a renamed leaf as both add and remove", () => {
    const after = `- banner:
  - heading "Welcome"
  - link "Home"
  - link "Log in"
- main:
  - heading "Pricing"
  - link "Get started"
`;
    const { output, stats } = computeDiff(SAMPLE_BEFORE, after);
    expect(stats.added).toBe(1);
    expect(stats.removed).toBe(1);
    expect(output).toContain('+ link "Log in"');
    expect(output).toContain('- link "Sign in"');
  });

  it("does not include text nodes in the diff", () => {
    const before = `- region:
  - text: "old"
`;
    const after = `- region:
  - text: "new"
`;
    const { stats } = computeDiff(before, after);
    expect(stats.added).toBe(0);
    expect(stats.removed).toBe(0);
  });

  it("disambiguates identical paths by index when multiple siblings share role+name", () => {
    const before = `- list:
  - link "Home"
  - link "Home"
`;
    const after = `- list:
  - link "Home"
`;
    const { stats } = computeDiff(before, after);
    expect(stats.removed).toBe(1);
  });

  it("changing an ancestor's name flips identity for descendants", () => {
    const before = `- navigation "Primary":
  - link "Home"
`;
    const after = `- navigation "Footer":
  - link "Home"
`;
    const { stats } = computeDiff(before, after);
    // navigation: name change → both navigations differ; the link's path
    // also differs (prefixed by a different ancestor name). So 2 added + 2 removed.
    expect(stats.added).toBe(2);
    expect(stats.removed).toBe(2);
  });

  it("emits empty output when only unchanged with stats.unchanged > 0", () => {
    const { output, stats } = computeDiff(SAMPLE_BEFORE, SAMPLE_BEFORE);
    // output is just the trailer
    expect(output.split("\n").filter(Boolean)).toHaveLength(1);
    expect(stats.unchanged).toBeGreaterThan(5);
  });
});
