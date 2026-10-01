// Shared types used across fixtures, bench, transforms, and accuracy.

import type { Page } from 'playwright';

type AriaRole = Parameters<Page['getByRole']>[0];

export interface Fixture {
  id: string;            // e.g. "01-simple-landing"
  title: string;
  description: string;
  // Static fixture: filename inside fixtures/pages/, served by the local
  // fixture server. Accuracy is verified against the live DOM via headless
  // Playwright + getByRole.
  file?: string;
  // Live fixture: navigate playwriter directly to this URL when freezing the
  // baseline. Used for authenticated SPAs (Cloud Console, ASC) where static
  // HTML capture loses all interactivity. Accuracy is verified structurally
  // (parser-based) — must-locate items must remain present in the candidate
  // snapshot, but no live DOM round-trip is attempted.
  liveUrl?: string;
}

export interface SnapshotNode {
  role: string;          // "button", "link", "banner", "text", etc.
  name?: string;         // accessible name when present
  attrs: Record<string, string>; // id, ref-suffix like ">> nth=0", etc.
  children: SnapshotNode[];
  // Raw line preserved so transforms can fall back to text-level edits if
  // the parser can't fully model an exotic line.
  raw: string;
}

export interface SnapshotTree {
  roots: SnapshotNode[];
}

export interface Metrics {
  bytes: number;
  tokens: number;        // tiktoken cl100k_base
  wallMs: number;        // end-to-end (only meaningful for live runs)
  nodeCount: number;     // interactive nodes in serialized output
}

export interface MustLocateItem {
  role: AriaRole;
  name: string;
  note?: string;
}

export interface AccuracyResult {
  fixtureId: string;
  total: number;
  presentInSnapshot: number;
  resolvableOnPage: number;
  missingFromSnapshot: MustLocateItem[];
  unresolvable: MustLocateItem[];
  pct: number;           // resolvableOnPage / total
}

export type Transform = (raw: string) => string;

export interface RunResult {
  fixtureId: string;
  output: string;
  metrics: Metrics;
  accuracy: AccuracyResult;
}
