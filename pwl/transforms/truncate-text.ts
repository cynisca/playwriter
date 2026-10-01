// Truncate `text:` node content past N chars. Long text nodes are usually
// descriptive content (alt text, paragraphs) — agents rarely need to read
// them in full to drive the UI. Short text nodes are likely labels and we
// keep them intact.
//
// Threshold defaults to 60; override via PWL_TEXT_LIMIT env var.
// Idempotent (truncated text won't be re-truncated since it ends with `…`).

import type { Transform, SnapshotNode } from "../types.ts";
import { parse, serialize } from "../bench/snapshot-tree.ts";

const LIMIT = Number(process.env.PWL_TEXT_LIMIT ?? 60);
const ELLIPSIS = "…";

function rewrite(node: SnapshotNode): SnapshotNode {
  if (node.role === "text" && node.name && node.name.length > LIMIT) {
    return { ...node, name: node.name.slice(0, LIMIT - 1) + ELLIPSIS };
  }
  return { ...node, children: node.children.map(rewrite) };
}

const transform: Transform = (raw: string): string => {
  const tree = parse(raw);
  return serialize({ roots: tree.roots.map(rewrite) });
};

export default transform;
