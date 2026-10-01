import { describe, it, expect } from "vitest";
import collapse from "../transforms/collapse-passthrough.ts";

describe("collapse-passthrough", () => {
  it("collapses listitem→link chains", () => {
    const input = `- list:
    - listitem:
        - role=link[name="Home"]
    - listitem:
        - role=link[name="Pricing"]
`;
    const out = collapse(input);
    expect(out).toContain('role=link[name="Home"]');
    expect(out).toContain('role=link[name="Pricing"]');
    expect(out).not.toContain("listitem");
    // outer `list` still has 2 children so it stays; only the listitem
    // wrappers (single child each) are collapsed.
    expect(out).toContain("- list:");
  });

  it("preserves named containers", () => {
    const input = `- navigation "Primary":
    - role=link[name="Home"]
`;
    const out = collapse(input);
    expect(out).toContain('navigation "Primary"');
  });

  it("does NOT collapse a wrapper with multiple children", () => {
    const input = `- list:
    - role=link[name="A"]
    - role=link[name="B"]
`;
    const out = collapse(input);
    expect(out).toContain("- list:");
  });

  it("does NOT collapse a wrapper with attrs", () => {
    const input = `- list:
    - listitem [id="x"]:
        - role=link[name="Home"]
`;
    const out = collapse(input);
    expect(out).toContain("listitem");
  });

  it("collapses chained wrappers in one pass", () => {
    const input = `- generic:
    - group:
        - listitem:
            - role=button[name="Go"]
`;
    const out = collapse(input);
    expect(out.trim()).toBe('- role=button[name="Go"]');
  });

  it("is idempotent", () => {
    const input = `- list:
    - listitem:
        - role=link[name="Home"]
`;
    expect(collapse(collapse(input))).toBe(collapse(input));
  });

  it("preserves text nodes inside structural wrappers", () => {
    const input = `- list:
    - listitem:
        - text: "Hello"
`;
    const out = collapse(input);
    expect(out).toContain('text: "Hello"');
  });
});
