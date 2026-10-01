// Drop leaf nodes that carry no name and no addressable attrs. These show up
// on real pages as decorative or invisible interactive elements (e.g. an
// empty `link` wrapping a logo image). They are not findable by the agent
// — `getByRole('link', {name: ...})` requires a name — so removing them
// loses no actionable signal.
//
// We KEEP a leaf if it has a name OR an attr other than `nth` (e.g. `id`,
// `data-testid`), since those can still be the target of a locator.
// Idempotent.

import type { Transform, SnapshotNode } from "../types.ts";
import { parse, serialize } from "../bench/snapshot-tree.ts";

function isAddressable(n: SnapshotNode): boolean {
  if (n.children.length > 0) return true;
  if (n.role === "text") return true;
  if (n.name && n.name.length > 0) return true;
  for (const k of Object.keys(n.attrs)) {
    if (k !== "nth") return true;
  }
  return false;
}

function prune(nodes: SnapshotNode[]): SnapshotNode[] {
  const out: SnapshotNode[] = [];
  for (const node of nodes) {
    const children = prune(node.children);
    const next = { ...node, children };
    if (!isAddressable(next)) continue;
    out.push(next);
  }
  return out;
}

const transform: Transform = (raw: string): string => {
  const tree = parse(raw);
  return serialize({ roots: prune(tree.roots) });
};

export default transform;
