// Collapse single-child structural wrappers (listitem > listitem chains, list,
// generic, group, none) when they carry no name and no attrs — re-parent the
// only child at the wrapper's depth. Idempotent.
//
// Operates tree-level (parses, transforms, re-serializes) rather than via
// line regex, because depth changes ripple to descendants.

import type { Transform, SnapshotNode } from "../types.ts";
import { parse, serialize } from "../bench/snapshot-tree.ts";

const COLLAPSIBLE_ROLES = new Set([
  "listitem",
  "list",
  "generic",
  "group",
  "none",
  "presentation",
  "layouttable",
  "layouttablerow",
  "layouttablecell",
  "table",
  "rowgroup",
  "row",
  "cell",
]);

function isCollapsible(node: SnapshotNode): boolean {
  if (!COLLAPSIBLE_ROLES.has(node.role)) return false;
  if (node.name !== undefined) return false;
  if (Object.keys(node.attrs).length > 0) return false;
  if (node.children.length !== 1) return false;
  return true;
}

function collapse(nodes: SnapshotNode[]): SnapshotNode[] {
  const out: SnapshotNode[] = [];
  for (const node of nodes) {
    let curr = node;
    while (isCollapsible(curr)) {
      curr = curr.children[0];
    }
    curr = { ...curr, children: collapse(curr.children) };
    out.push(curr);
  }
  return out;
}

const transform: Transform = (raw: string): string => {
  const tree = parse(raw);
  const collapsed = { roots: collapse(tree.roots) };
  return serialize(collapsed);
};

export default transform;
