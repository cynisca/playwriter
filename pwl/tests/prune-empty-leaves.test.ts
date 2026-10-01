import { describe, it, expect } from "vitest";
import prune from "../transforms/prune-empty-leaves.ts";

describe("prune-empty-leaves", () => {
  it("drops a nameless leaf with no attrs", () => {
    const input = `- list:
    - role=link[name="Home"]
    - link
    - role=link[name="About"]
`;
    const out = prune(input);
    expect(out).toContain('role=link[name="Home"]');
    expect(out).toContain('role=link[name="About"]');
    expect(out).not.toMatch(/^\s*-\s+link\s*$/m);
  });

  it("keeps a nameless leaf that has a non-nth attr", () => {
    const input = `- cell:
    - role=link[id="up_123"]
`;
    const out = prune(input);
    expect(out).toContain('role=link[id="up_123"]');
  });

  it("keeps text nodes regardless of name", () => {
    const input = `- region:
    - text: "Hello"
`;
    const out = prune(input);
    expect(out).toContain('text: "Hello"');
  });

  it("keeps named leaves", () => {
    const input = `- role=button[name="Save"]\n`;
    const out = prune(input);
    expect(out).toContain('role=button[name="Save"]');
  });

  it("recursively removes empty containers left after pruning", () => {
    const input = `- region:
    - generic:
        - link
        - link
`;
    const out = prune(input);
    // generic had only nameless empty links; both pruned, generic becomes
    // childless and itself unaddressable → also pruned. region likewise.
    expect(out).toBe("");
  });

  it("preserves a container whose children include named leaves", () => {
    const input = `- region:
    - link
    - role=link[name="Home"]
`;
    const out = prune(input);
    expect(out).toContain("region:");
    expect(out).toContain('role=link[name="Home"]');
  });

  it("is idempotent", () => {
    const input = `- list:
    - role=link[name="Home"]
    - link
`;
    expect(prune(prune(input))).toBe(prune(input));
  });
});
