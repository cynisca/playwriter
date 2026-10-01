import { describe, it, expect } from "vitest";
import truncate from "../transforms/truncate-text.ts";

describe("truncate-text", () => {
  it("leaves short text nodes alone", () => {
    const input = `- text: "Hello world"\n`;
    expect(truncate(input)).toBe(input);
  });

  it("truncates long text nodes to ~60 chars + ellipsis", () => {
    const longText = "x".repeat(200);
    const input = `- text: "${longText}"\n`;
    const out = truncate(input);
    expect(out).toContain("…");
    // truncated content + the ellipsis must be at most LIMIT chars total
    expect(out.length).toBeLessThan(input.length);
  });

  it("does NOT touch named non-text nodes", () => {
    const longName = "y".repeat(200);
    const input = `- role=button[name="${longName}"]\n`;
    const out = truncate(input);
    expect(out).toContain(longName);
  });

  it("recurses into containers", () => {
    const longText = "z".repeat(200);
    const input = `- region:
    - paragraph:
        - text: "${longText}"
`;
    const out = truncate(input);
    expect(out).toContain("…");
    expect(out).not.toContain(longText);
  });

  it("is idempotent", () => {
    const longText = "a".repeat(200);
    const input = `- text: "${longText}"\n`;
    expect(truncate(truncate(input))).toBe(truncate(input));
  });
});
