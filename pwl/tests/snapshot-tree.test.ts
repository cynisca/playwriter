import { describe, it, expect } from "vitest";
import { parse, serialize, walk } from "../bench/snapshot-tree.ts";
import type { SnapshotNode } from "../types.ts";

function collect(tree: ReturnType<typeof parse>): SnapshotNode[] {
  const out: SnapshotNode[] = [];
  walk(tree, (n) => out.push(n));
  return out;
}

describe("snapshot-tree.parse", () => {
  it("parses a flat list of leaves", () => {
    const input = [
      `- role=link[name="Home"]`,
      `- role=button[name="Sign in"]`,
    ].join("\n");
    const t = parse(input);
    expect(t.roots).toHaveLength(2);
    expect(t.roots[0].role).toBe("link");
    expect(t.roots[0].name).toBe("Home");
    expect(t.roots[1].role).toBe("button");
    expect(t.roots[1].name).toBe("Sign in");
  });

  it("parses a nested container with named child", () => {
    const input = [
      `- banner:`,
      `    - navigation "Global":`,
      `      - role=link[name="Pricing"]`,
    ].join("\n");
    const t = parse(input);
    expect(t.roots).toHaveLength(1);
    const banner = t.roots[0];
    expect(banner.role).toBe("banner");
    expect(banner.children).toHaveLength(1);
    const nav = banner.children[0];
    expect(nav.role).toBe("navigation");
    expect(nav.name).toBe("Global");
    expect(nav.children[0].role).toBe("link");
    expect(nav.children[0].name).toBe("Pricing");
  });

  it("parses mixed leaves + containers as siblings", () => {
    const input = [
      `- role=link[name="Skip"]`,
      `- main:`,
      `    - role=button[name="OK"]`,
      `- role=link[name="Bottom"]`,
    ].join("\n");
    const t = parse(input);
    expect(t.roots).toHaveLength(3);
    expect(t.roots[0].role).toBe("link");
    expect(t.roots[1].role).toBe("main");
    expect(t.roots[1].children).toHaveLength(1);
    expect(t.roots[2].name).toBe("Bottom");
  });

  it("parses a text node", () => {
    const input = `- text: "hello world"`;
    const t = parse(input);
    expect(t.roots[0].role).toBe("text");
    expect(t.roots[0].name).toBe("hello world");
  });

  it("parses attrs: id, nth, multiple bracket groups", () => {
    const input = [
      `- role=button[name="Search"] [id="search-input"]`,
      `- role=link[name="Pricing"] >> nth=0`,
      `- role=input[name="Email"] [id="em"] [data-testid="t1"]`,
    ].join("\n");
    const t = parse(input);
    const [a, b, c] = t.roots;
    expect(a.attrs.id).toBe("search-input");
    expect(a.name).toBe("Search");
    expect(b.attrs.nth).toBe("0");
    expect(b.name).toBe("Pricing");
    expect(c.attrs.id).toBe("em");
    expect(c.attrs["data-testid"]).toBe("t1");
  });

  it("handles inconsistent indent (mixed 2 and 4 spaces)", () => {
    const input = [
      `- main:`,
      `  - region "X"`, // 2-space step
      `      - role=link[name="A"]`, // 6-space (4 deeper than parent's 2)
      `      - role=link[name="B"]`,
      `  - role=button[name="C"]`, // back to depth 1
    ].join("\n");
    const t = parse(input);
    expect(t.roots).toHaveLength(1);
    const main = t.roots[0];
    expect(main.children).toHaveLength(2);
    const region = main.children[0];
    expect(region.role).toBe("region");
    expect(region.name).toBe("X");
    expect(region.children).toHaveLength(2);
    expect(region.children[0].name).toBe("A");
    expect(region.children[1].name).toBe("B");
    expect(main.children[1].role).toBe("button");
    expect(main.children[1].name).toBe("C");
  });

  it("round-trips a non-trivial sample (parse → serialize → re-parse equal)", () => {
    const input = [
      `- role=link[name="Skip to content"]`,
      `- banner:`,
      `    - role=link[name="Homepage"]`,
      `    - navigation "Global":`,
      `        - list:`,
      `            - listitem:`,
      `                - role=button[name="Platform"]`,
      `    - role=button[name="Search"] [id="search-input"]`,
      `- main:`,
      `    - region "Heading":`,
      `        - role=link[name="Pricing"] >> nth=0`,
      `        - text: "Some text"`,
    ].join("\n");

    const t1 = parse(input);
    const s = serialize(t1);
    const t2 = parse(s);

    const norm = (n: SnapshotNode): unknown => ({
      role: n.role,
      name: n.name,
      attrs: n.attrs,
      children: n.children.map(norm),
    });
    expect(t2.roots.map(norm)).toEqual(t1.roots.map(norm));
  });

  it("walk visits every node with correct depth", () => {
    const input = [
      `- a:`,
      `  - b:`,
      `    - role=c[name="x"]`,
      `  - role=d[name="y"]`,
    ].join("\n");
    const t = parse(input);
    const seen: Array<[string, number]> = [];
    walk(t, (n, d) => seen.push([n.role, d]));
    expect(seen).toEqual([
      ["a", 0],
      ["b", 1],
      ["c", 2],
      ["d", 1],
    ]);
  });

  it("preserves node.raw verbatim", () => {
    const exotic = `- weird-thing[foo="bar"] >> something-unmodeled`;
    const t = parse(exotic);
    expect(t.roots[0].raw).toBe(exotic);
  });
});

describe("snapshot-tree.serialize", () => {
  it("produces parseable output for a simple tree", () => {
    const t = parse(`- role=button[name="Hi"]`);
    const s = serialize(t);
    expect(s.trim()).toBe(`- role=button[name="Hi"]`);
  });

  it("indents children consistently", () => {
    const t = parse([`- main:`, `    - role=button[name="X"]`].join("\n"));
    const s = serialize(t);
    expect(s).toContain("- main:");
    expect(s).toMatch(/^  - role=button\[name="X"\]$/m);
  });
});
