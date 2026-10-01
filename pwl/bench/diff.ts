// Tree-edit semantic diff between two snapshots.
//
// Identity model: each node is identified by its full path —
// `role[:name]/role[:name]/.../role[:name]`. Two nodes are "the same" iff
// they share the same path. Reordering a sibling shifts no path; renaming
// an ancestor flips identity for its entire subtree (treated as
// remove+add).
//
// Output format:
//
//   + button "New tag" @ main/form
//   - link "Cancel" @ main
//   = 37 unchanged
//
// Plus / minus only emit when paths differ between prev and curr. The
// "= N unchanged" trailer suppresses the bulk of the page so the agent
// can ignore non-changes. Empty diff (only "= N unchanged") means the
// page state is identical.

import type { SnapshotNode, SnapshotTree } from "../types.ts";
import { parse } from "./snapshot-tree.ts";

interface PathEntry {
  pathSegments: string[]; // ancestor segments, each `role` or `role:name`
  role: string;
  name?: string;
}

function ownSegment(role: string, name?: string): string {
  return name !== undefined ? `${role}:${name}` : role;
}

function pathKey(entry: PathEntry): string {
  return [...entry.pathSegments, ownSegment(entry.role, entry.name)].join("/");
}

function collectPaths(tree: SnapshotTree): Map<string, PathEntry> {
  const out = new Map<string, PathEntry>();
  const visit = (node: SnapshotNode, ancestors: string[]): void => {
    if (node.role === "text") return; // text content is descriptive, not addressable
    const entry: PathEntry = {
      pathSegments: ancestors,
      role: node.role,
      name: node.name,
    };
    const key = pathKey(entry);
    // Disambiguate identical paths (same role+name as a sibling) by index.
    if (out.has(key)) {
      let i = 2;
      while (out.has(`${key}#${i}`)) i++;
      out.set(`${key}#${i}`, entry);
    } else {
      out.set(key, entry);
    }
    const childAncestors = [...ancestors, ownSegment(node.role, node.name)];
    for (const c of node.children) visit(c, childAncestors);
  };
  for (const r of tree.roots) visit(r, []);
  return out;
}

function formatLine(entry: PathEntry, marker: "+" | "-"): string {
  const name = entry.name !== undefined ? ` "${entry.name}"` : "";
  const ctx = entry.pathSegments.length > 0 ? ` @ ${entry.pathSegments.join("/")}` : "";
  return `${marker} ${entry.role}${name}${ctx}`;
}

export interface DiffStats {
  added: number;
  removed: number;
  unchanged: number;
}

export function computeDiff(prev: string, curr: string): { output: string; stats: DiffStats } {
  const prevPaths = collectPaths(parse(prev));
  const currPaths = collectPaths(parse(curr));

  const lines: string[] = [];
  let added = 0;
  let removed = 0;
  let unchanged = 0;

  for (const [key, entry] of currPaths) {
    if (prevPaths.has(key)) {
      unchanged++;
    } else {
      lines.push(formatLine(entry, "+"));
      added++;
    }
  }
  for (const [key, entry] of prevPaths) {
    if (!currPaths.has(key)) {
      lines.push(formatLine(entry, "-"));
      removed++;
    }
  }
  if (unchanged > 0) lines.push(`= ${unchanged} unchanged`);

  const output = lines.length === 0 ? "" : lines.join("\n") + "\n";
  return { output, stats: { added, removed, unchanged } };
}
