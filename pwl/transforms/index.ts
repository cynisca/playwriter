import type { Transform } from '../types.ts';
import compactFormat from './compact-format.ts';
import collapsePassthrough from './collapse-passthrough.ts';
import dropRedundantNames from './drop-redundant-names.ts';
import pruneEmptyLeaves from './prune-empty-leaves.ts';
import truncateText from './truncate-text.ts';
import dropRedundantIds from './drop-redundant-ids.ts';

export const transforms: Record<string, Transform> = {
  'compact-format': compactFormat,
  'collapse-passthrough': collapsePassthrough,
  'drop-redundant-names': dropRedundantNames,
  'prune-empty-leaves': pruneEmptyLeaves,
  'truncate-text': truncateText,
  'drop-redundant-ids': dropRedundantIds,
};

export function listTransforms(): string[] {
  return Object.keys(transforms);
}

export function compose(names: string[]): Transform {
  for (const n of names) {
    if (!(n in transforms)) {
      throw new Error(`Unknown transform: ${n}`);
    }
  }
  const fns = names.map((n) => transforms[n]);
  return (raw: string) => fns.reduce((acc, fn) => fn(acc), raw);
}
