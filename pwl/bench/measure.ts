// Metrics utilities: bytes, tokens, wall timer, node counts.

import { performance } from "node:perf_hooks";
import { createRequire } from "node:module";
import type { Metrics, SnapshotTree, SnapshotNode } from "../types.ts";
import { walk } from "./snapshot-tree.ts";

type TokenEncoder = {
  encode(s: string): { length: number };
  free(): void;
};

const require = createRequire(import.meta.url);

// Initialize encoder once and reuse. cl100k_base matches GPT-4 / 3.5-turbo.
// In the consolidated playwriter workspace, tiktoken may not be installed yet;
// browser control should not fail because an exact telemetry counter is missing.
let _enc: TokenEncoder | null = null;
let _encoderUnavailable = false;
function enc(): TokenEncoder | null {
  if (_enc || _encoderUnavailable) return _enc;
  try {
    const { get_encoding } = require("tiktoken") as {
      get_encoding(name: "cl100k_base"): TokenEncoder;
    };
    _enc = get_encoding("cl100k_base");
  } catch {
    _encoderUnavailable = true;
  }
  return _enc;
}

export function disposeEncoder(): void {
  if (_enc) {
    _enc.free();
    _enc = null;
  }
}

export function bytes(s: string): number {
  return Buffer.byteLength(s, "utf8");
}

export function tokens(s: string): number {
  if (s.length === 0) return 0;
  return enc()?.encode(s).length ?? Math.ceil(s.length / 4);
}

export function timer(): { stop(): number } {
  const start = performance.now();
  return {
    stop() {
      return performance.now() - start;
    },
  };
}

export function nodeCount(tree: SnapshotTree): number {
  let n = 0;
  walk(tree, (node: SnapshotNode) => {
    if (node.role !== "text") n++;
  });
  return n;
}

export function measure(
  output: string,
  tree: SnapshotTree,
  wallMs: number,
): Metrics {
  return {
    bytes: bytes(output),
    tokens: tokens(output),
    wallMs,
    nodeCount: nodeCount(tree),
  };
}
