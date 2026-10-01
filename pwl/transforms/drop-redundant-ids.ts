// Drop `id` and `data-testid` attrs on nodes that already have a name. The
// agent locates named elements via `getByRole(role, {name})`; the id is only
// needed as a fallback for nameless elements. Idempotent.

import type { Transform, SnapshotNode } from "../types.ts";
import { parse, serialize } from "../bench/snapshot-tree.ts";

const REDUNDANT_KEYS = ["id", "data-testid"];

function rewrite(node: SnapshotNode): SnapshotNode {
  let attrs = node.attrs;
  if (node.name && node.name.length > 0) {
    let changed = false;
    const next: Record<string, string> = {};
    for (const [k, v] of Object.entries(attrs)) {
      if (REDUNDANT_KEYS.includes(k)) {
        changed = true;
        continue;
      }
      next[k] = v;
    }
    if (changed) attrs = next;
  }
  return { ...node, attrs, children: node.children.map(rewrite) };
}

const transform: Transform = (raw: string): string => {
  const tree = parse(raw);
  return serialize({ roots: tree.roots.map(rewrite) });
};

export default transform;
