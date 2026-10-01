import { describe, it, expect } from "vitest";
import drop from "../transforms/drop-redundant-ids.ts";

describe("drop-redundant-ids", () => {
  it("drops id when node has a name", () => {
    const input = `- role=button[name="Save"][id="save-btn"]\n`;
    const out = drop(input);
    expect(out).not.toContain("save-btn");
    expect(out).toContain('role=button[name="Save"]');
  });

  it("drops data-testid when node has a name", () => {
    const input = `- role=button[name="Save"][data-testid="save"]\n`;
    const out = drop(input);
    expect(out).not.toContain("data-testid");
  });

  it("keeps id when node has NO name (fallback locator)", () => {
    const input = `- role=link[id="up_123"]\n`;
    const out = drop(input);
    expect(out).toContain('id="up_123"');
  });

  it("preserves nth attr alongside named id-bearing nodes", () => {
    const input = `- role=link[name="hide"][id="x"] >> nth=0\n`;
    const out = drop(input);
    expect(out).not.toContain('id="x"');
    expect(out).toContain("nth=0");
  });

  it("preserves non-id attrs", () => {
    const input = `- role=button[name="Save"][aria-pressed="true"]\n`;
    const out = drop(input);
    expect(out).toContain('aria-pressed="true"');
  });

  it("recurses into containers", () => {
    const input = `- region:
    - role=button[name="Save"][id="x"]
`;
    const out = drop(input);
    expect(out).not.toContain('id="x"');
  });

  it("is idempotent", () => {
    const input = `- role=button[name="Save"][id="save-btn"]\n`;
    expect(drop(drop(input))).toBe(drop(input));
  });
});
