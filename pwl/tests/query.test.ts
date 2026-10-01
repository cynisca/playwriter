import { describe, it, expect } from "vitest";
import { applyQuery } from "../bench/query.ts";

const SAMPLE = `- banner:
  - heading "Welcome"
  - link "Home"
  - link "Sign in"
  - button "Sign up"
- main:
  - heading "Pricing"
  - region:
    - link "Get started"
    - text: "free for 14 days"
- contentinfo:
  - link "Privacy"
  - link "Terms"
`;

describe("applyQuery", () => {
  it("returns input unchanged when no opts are set", () => {
    expect(applyQuery(SAMPLE, {})).toBe(SAMPLE);
  });

  describe("--find", () => {
    it("prunes the tree to paths containing matches", () => {
      const out = applyQuery(SAMPLE, { find: "sign in" });
      expect(out).toContain("banner:");
      expect(out).toContain('link "Sign in"');
      expect(out).not.toContain('link "Home"');
      expect(out).not.toContain("main:");
    });

    it("matches on role too", () => {
      const out = applyQuery(SAMPLE, { find: "heading" });
      expect(out).toContain('heading "Welcome"');
      expect(out).toContain('heading "Pricing"');
      expect(out).not.toContain('link "Home"');
    });

    it("returns multiple matches across the tree", () => {
      const out = applyQuery(SAMPLE, { find: "link" });
      expect(out).toContain('link "Home"');
      expect(out).toContain('link "Privacy"');
      expect(out).toContain('link "Get started"');
    });

    it("returns empty when no match", () => {
      const out = applyQuery(SAMPLE, { find: "nonexistent" });
      expect(out).toBe("");
    });

    it("is case-insensitive", () => {
      const out = applyQuery(SAMPLE, { find: "WELCOME" });
      expect(out).toContain('heading "Welcome"');
    });
  });

  describe("--in", () => {
    it("returns the subtree under a role", () => {
      const out = applyQuery(SAMPLE, { in: "contentinfo" });
      expect(out).toContain("contentinfo:");
      expect(out).toContain('link "Privacy"');
      expect(out).toContain('link "Terms"');
      expect(out).not.toContain("banner:");
      expect(out).not.toContain('heading "Welcome"');
    });

    it("supports role:name precision", () => {
      const dual = `- navigation "Primary":
  - link "Home"
- navigation "Footer":
  - link "Privacy"
`;
      const out = applyQuery(dual, { in: "navigation:Footer" });
      expect(out).toContain('navigation "Footer"');
      expect(out).toContain('link "Privacy"');
      expect(out).not.toContain('link "Home"');
    });

    it("returns empty when container missing", () => {
      const out = applyQuery(SAMPLE, { in: "dialog" });
      expect(out).toBe("");
    });
  });

  it("--in takes precedence over --find", () => {
    const out = applyQuery(SAMPLE, { in: "contentinfo", find: "Pricing" });
    expect(out).toContain("contentinfo:");
    expect(out).not.toContain("Pricing");
  });
});
