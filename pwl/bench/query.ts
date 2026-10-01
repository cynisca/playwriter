// Query-scoped snapshot filters. Run AFTER the canonical transform pipeline
// to surface only the part of the page the agent cares about, dropping the
// rest. Two modes:
//
//   --find=<term>       prune tree to paths leading to nodes whose role or
//                       name contains <term> (case-insensitive substring).
//   --in=<role[:name]>  first matching container; emit only its subtree.

import type { SnapshotNode, SnapshotTree } from "../types.ts";
import { parse, serialize } from "./snapshot-tree.ts";
import compactFormat from "../transforms/compact-format.ts";

export interface QueryOpts {
  find?: string;
  in?: string;
}

function matchesTerm(node: SnapshotNode, term: string): boolean {
  const t = term.toLowerCase();
  const name = node.name?.toLowerCase() ?? "";
  return name.includes(t) || node.role.toLowerCase().includes(t);
}

function pruneToMatches(tree: SnapshotTree, term: string): SnapshotTree {
  function walk(node: SnapshotNode): SnapshotNode | null {
    const keptChildren = node.children
      .map(walk)
      .filter((c): c is SnapshotNode => c !== null);
    if (matchesTerm(node, term) || keptChildren.length > 0) {
      return { ...node, children: keptChildren };
    }
    return null;
  }
  const roots = tree.roots
    .map(walk)
    .filter((c): c is SnapshotNode => c !== null);
  return { roots };
}

function inSpec(tree: SnapshotTree, spec: string): SnapshotTree {
  const colonIdx = spec.indexOf(":");
  const wantRole = colonIdx >= 0 ? spec.slice(0, colonIdx) : spec;
  const wantName = colonIdx >= 0 ? spec.slice(colonIdx + 1) : null;
  function search(node: SnapshotNode): SnapshotNode | null {
    const roleMatch = node.role === wantRole;
    const nameMatch = wantName === null || node.name === wantName;
    if (roleMatch && nameMatch) return node;
    for (const c of node.children) {
      const found = search(c);
      if (found) return found;
    }
    return null;
  }
  for (const r of tree.roots) {
    const found = search(r);
    if (found) return { roots: [found] };
  }
  return { roots: [] };
}

export function applyQuery(input: string, opts: QueryOpts): string {
  if (!opts.find && !opts.in) return input;
  const tree = parse(input);
  const result: SnapshotTree = opts.in
    ? inSpec(tree, opts.in)
    : pruneToMatches(tree, opts.find!);
  // serializer round-trips to canonical `role=ROLE[name="X"]`; the wrapper
  // pipeline previously rewrote that to compact form, so re-compact here so
  // the query output stays consistent with the surrounding pipeline.
  return compactFormat(serialize(result));
}
