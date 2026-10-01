// Drop a container's accessible name when it is fully redundant with its
// descendants — i.e. the name is the concatenation (with arbitrary glue) of
// the descendants' own names. Common in HN-style table layouts where a
// `cell "X Y Z"` wraps `link "X" / link "Y" / link "Z"`.
//
// Conservative: a name is "redundant" only if EVERY non-empty descendant name
// (length ≥ 2) appears as a substring of the parent name. Idempotent.

import type { Transform, SnapshotNode, SnapshotTree } from "../types.ts";
import { parse, serialize } from "../bench/snapshot-tree.ts";

function descendantNames(node: SnapshotNode): string[] {
  const out: string[] = [];
  const visit = (n: SnapshotNode) => {
    if (n.name && n.name.length >= 2) out.push(n.name);
    for (const c of n.children) visit(c);
  };
  for (const c of node.children) visit(c);
  return out;
}

function shouldDropName(node: SnapshotNode): boolean {
  if (node.name === undefined || node.children.length === 0) return false;
  const names = descendantNames(node);
  if (names.length < 2) return false;
  return names.every((n) => node.name!.includes(n));
}

function rewrite(node: SnapshotNode): SnapshotNode {
  const children = node.children.map(rewrite);
  if (shouldDropName({ ...node, children })) {
    return { ...node, name: undefined, children };
  }
  return { ...node, children };
}

const transform: Transform = (raw: string): string => {
  const tree: SnapshotTree = parse(raw);
  return serialize({ roots: tree.roots.map(rewrite) });
};

export default transform;
