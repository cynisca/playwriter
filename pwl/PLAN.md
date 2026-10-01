# playwriter-lean — benchmark suite plan

Goal: every snapshot/format/transform change ships with measured deltas on
**token count, latency, and accuracy** against a frozen fixture corpus.

## Layout

```
fixtures/
  server.ts          Hono server :17345 serving fixtures/pages
  manifest.ts        typed Fixture[] registry
  pages/             frozen single-file HTML fixtures
  capture.ts         one-shot helper to freeze a live URL (manual)
bench/
  measure.ts         bytes / tokens (tiktoken cl100k) / wallMs / nodeCount
  snapshot-tree.ts   parse playwriter indented snapshot ↔ tree, re-serialize
  run-baseline.ts    drive playwriter against fixtures, save baselines/
  run-candidate.ts   apply named transform pipeline, measure + verify
  report.ts          render results/<ts>/report.md (matrix)
transforms/
  index.ts           registry + pipeline composer
  compact-format.ts  drop `role=` prefix; rewrite [name="X"] → "X"
accuracy/
  must-locate.ts     fixtureId → MustLocateItem[]
  verify.ts          headless playwright verifier
baselines/<id>/      snapshot.txt + metrics.json (frozen)
results/<ts>/        report.md + per-fixture diffs
types.ts             shared types
```

## Decisions (locked)

- **Tokenizer:** tiktoken `cl100k_base` (close enough for English; can swap later).
- **Live-page tier:** skipped for now.
- **Fixture freshness:** freeze, re-capture only on demand via `capture.ts`.
- **Baseline source:** real `playwriter` CLI subprocess against fixture URLs
  (so we measure the actual output the agent sees).
- **Candidate transforms:** pure string-in / string-out, internally use the
  parsed `SnapshotTree` for tree-level edits.
- **Accuracy verifier:** vanilla Playwright (independent of playwriter), drives
  fixture pages headless, asserts each must-locate item is (a) present in the
  candidate snapshot text and (b) resolvable via `getByRole(role,{name})` on
  the live page.

## Sequence

1. Scaffold + fixture server + 2 synthetic fixtures.
2. Parser + measure utility.
3. Accuracy harness for the 2 synthetic fixtures.
4. First transform: `compact-format`. Validate harness end-to-end.
5. Add fixtures 3–10 (incl. captures of cloud billing, ASC, Meta Ads).
6. From here every transform PR ships with a row in the report.
