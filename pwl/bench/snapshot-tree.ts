// Parser + serializer for playwriter's indented snapshot format.
//
// Format primer (real samples):
//   - role=link[name="Skip to content"]
//   - banner:
//       - role=link[name="Homepage"]
//         - navigation "Global":
//           - text: "Hello"
//   - main:
//       - region "Heading text"
//         - role=link[name="Pricing"] >> nth=0
//
// Indent step is variable; we treat indent as relative depth using a stack.
// Each line's "raw" is preserved verbatim (sans the leading "- ") so unknown
// shapes round-trip losslessly.

import type { SnapshotNode, SnapshotTree } from "../types.ts";

interface Line {
  indent: number;
  body: string; // text after "- "
  raw: string; // full original line
}

function tokenizeLines(input: string): Line[] {
  const out: Line[] = [];
  for (const raw of input.split(/\r?\n/)) {
    if (raw.trim() === "") continue;
    const m = raw.match(/^(\s*)-\s(.*)$/);
    if (!m) continue; // skip non-conforming lines
    out.push({ indent: m[1].length, body: m[2], raw });
  }
  return out;
}

function parseAttrs(rest: string): {
  attrs: Record<string, string>;
  consumed: string;
} {
  const attrs: Record<string, string> = {};
  let s = rest;
  // Peel suffix attrs ([k="v"] and >> nth=N) until none remain — they can
  // appear in any order, but always at the tail.
  while (true) {
    const trimmed = s.trim();
    const suffixBracket = trimmed.match(/^(.*)\s*\[([^=\]]+)=("([^"]*)"|([^\]]*))\]\s*$/s);
    const suffixNth = trimmed.match(/^(.*)\s*>>\s*nth=(\d+)\s*$/);
    if (suffixBracket) {
      const key = suffixBracket[2].trim();
      const val = suffixBracket[4] !== undefined ? suffixBracket[4] : suffixBracket[5];
      attrs[key] = val;
      s = suffixBracket[1];
      continue;
    }
    if (suffixNth) {
      attrs["nth"] = suffixNth[2];
      s = suffixNth[1];
      continue;
    }
    break;
  }
  return { attrs, consumed: s.trim() };
}

function parseBody(body: string): {
  role: string;
  name?: string;
  attrs: Record<string, string>;
  isContainer: boolean;
} {
  // Detect container by trailing ":". The colon may have attrs/name before it.
  // Examples we must handle:
  //   role=link[name="X"]
  //   role=link[name="X"] >> nth=0
  //   banner:
  //   navigation "Global":
  //   region "Heading text"          (named, may be a container without colon)
  //   text: "STRING"                 (text leaf — special)
  //   role=button[name="X"] [id="..."]

  // Special: text node.
  const textMatch = body.match(/^text:\s*"((?:[^"\\]|\\.)*)"\s*$/);
  if (textMatch) {
    return { role: "text", name: textMatch[1], attrs: {}, isContainer: false };
  }

  let s = body;
  let isContainer = false;
  // Strip trailing ":" if present (container marker).
  const colon = s.match(/^(.*):\s*$/);
  if (colon) {
    isContainer = true;
    s = colon[1];
  }

  // Peel attrs ([k="v"] groups and >> nth=N) from the tail.
  const { attrs, consumed } = parseAttrs(s);
  s = consumed;

  // Now s is one of:
  //   role=ROLE
  //   ROLE
  //   ROLE "NAME"
  //   role=ROLE "NAME"   (rare but tolerate)
  let role: string;
  let name: string | undefined;

  // role=ROLE form
  const roleEq = s.match(/^role=([A-Za-z][\w-]*)\s*(.*)$/);
  if (roleEq) {
    role = roleEq[1];
    const tail = roleEq[2].trim();
    if (tail) {
      const nm = tail.match(/^"((?:[^"\\]|\\.)*)"\s*$/);
      if (nm) name = nm[1];
    }
    // role= form often carries name in attrs (already extracted).
    if (name === undefined && attrs["name"] !== undefined) {
      name = attrs["name"];
      delete attrs["name"];
    }
    return { role, name, attrs, isContainer };
  }

  // bare ROLE [optional "NAME"]
  const bare = s.match(/^([A-Za-z][\w-]*)\s*(?:"((?:[^"\\]|\\.)*)")?\s*$/);
  if (bare) {
    role = bare[1];
    if (bare[2] !== undefined) name = bare[2];
    if (name === undefined && attrs["name"] !== undefined) {
      name = attrs["name"];
      delete attrs["name"];
    }
    return { role, name, attrs, isContainer };
  }

  // Fallback: unknown shape — keep whole thing as role.
  return { role: s.trim(), name: undefined, attrs, isContainer };
}

export function parse(input: string): SnapshotTree {
  const lines = tokenizeLines(input);
  const tree: SnapshotTree = { roots: [] };

  // Stack frames: { node, indent }. Root frame is sentinel with indent = -1.
  type Frame = { node: SnapshotNode | null; indent: number };
  const stack: Frame[] = [{ node: null, indent: -1 }];

  for (const line of lines) {
    const parsed = parseBody(line.body);
    const node: SnapshotNode = {
      role: parsed.role,
      name: parsed.name,
      attrs: parsed.attrs,
      children: [],
      raw: line.raw,
    };

    // Pop stack until top has strictly smaller indent than this line.
    while (stack.length > 1 && stack[stack.length - 1].indent >= line.indent) {
      stack.pop();
    }
    const parent = stack[stack.length - 1];
    if (parent.node === null) {
      tree.roots.push(node);
    } else {
      parent.node.children.push(node);
    }
    stack.push({ node, indent: line.indent });
  }

  return tree;
}

function serializeNode(node: SnapshotNode, depth: number, indentStep = 2): string[] {
  const pad = " ".repeat(depth * indentStep);
  const isContainer = node.children.length > 0;
  const out: string[] = [];

  let head: string;
  if (node.role === "text") {
    head = `text: "${node.name ?? ""}"`;
  } else {
    // Decide rendering: if attrs are empty and name absent, use bare role.
    // If name present, prefer role=ROLE[name="NAME"] form for leaves
    // and ROLE "NAME" for containers (matches observed corpus).
    const attrParts: string[] = [];
    let nthSuffix = "";
    for (const [k, v] of Object.entries(node.attrs)) {
      if (k === "nth") nthSuffix = ` >> nth=${v}`;
      else attrParts.push(`[${k}="${v}"]`);
    }

    if (isContainer) {
      // ROLE [optional "NAME"]
      head = node.role;
      if (node.name !== undefined) head += ` "${node.name}"`;
      if (attrParts.length) head += " " + attrParts.join(" ");
      head += nthSuffix;
    } else {
      // leaf — role=ROLE[name="NAME"][...attrs] >> nth=N
      head = `role=${node.role}`;
      if (node.name !== undefined) head += `[name="${node.name}"]`;
      if (attrParts.length) head += attrParts.join("");
      head += nthSuffix;
    }
  }

  out.push(`${pad}- ${head}${isContainer ? ":" : ""}`);
  for (const c of node.children) {
    out.push(...serializeNode(c, depth + 1, indentStep));
  }
  return out;
}

export function serialize(tree: SnapshotTree): string {
  const lines: string[] = [];
  for (const r of tree.roots) lines.push(...serializeNode(r, 0));
  return lines.join("\n") + (lines.length ? "\n" : "");
}

export function walk(
  tree: SnapshotTree,
  fn: (node: SnapshotNode, depth: number) => void,
): void {
  const visit = (n: SnapshotNode, d: number) => {
    fn(n, d);
    for (const c of n.children) visit(c, d + 1);
  };
  for (const r of tree.roots) visit(r, 0);
}
