import { describe, it, expect } from "vitest";
import drop from "../transforms/drop-redundant-names.ts";

describe("drop-redundant-names", () => {
  it("drops the container name when descendants concatenate to it", () => {
    const input = `- cell "Hello World":
    - role=link[name="Hello"]
    - role=link[name="World"]
`;
    const out = drop(input);
    expect(out).not.toContain('cell "Hello World"');
    expect(out).toContain("cell:");
    expect(out).toContain('role=link[name="Hello"]');
    expect(out).toContain('role=link[name="World"]');
  });

  it("preserves unique container names not derivable from children", () => {
    const input = `- cell "Standalone label":
    - role=link[name="Click"]
    - role=link[name="Here"]
`;
    const out = drop(input);
    expect(out).toContain('cell "Standalone label"');
  });

  it("does not drop when only one descendant name", () => {
    const input = `- cell "Hello":
    - role=link[name="Hello"]
`;
    const out = drop(input);
    // single-descendant case is conservative — leaves the parent alone so
    // collapse-passthrough can subsume the chain instead.
    expect(out).toContain('cell "Hello"');
  });

  it("preserves leaves with names", () => {
    const input = `- role=link[name="Standalone"]\n`;
    const out = drop(input);
    expect(out).toContain('role=link[name="Standalone"]');
  });

  it("is idempotent", () => {
    const input = `- cell "A B C":
    - role=link[name="A"]
    - role=link[name="B"]
    - role=link[name="C"]
`;
    expect(drop(drop(input))).toBe(drop(input));
  });

  it("walks deeply: redundancy can come from grand-descendants", () => {
    const input = `- region "Foo Bar":
    - generic:
        - role=link[name="Foo"]
        - role=link[name="Bar"]
`;
    const out = drop(input);
    expect(out).not.toContain('region "Foo Bar"');
    expect(out).toContain("region:");
  });
});
