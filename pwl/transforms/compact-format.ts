import type { Transform } from '../types.ts';

// Inner-name pattern allows \"-escapes so names with embedded quotes round-trip.
const NAME_INNER = String.raw`(?:\\.|[^"\\])*`;

const LEAF_WITH_NAME = new RegExp(
  String.raw`^(\s*-\s+)role=([A-Za-z][\w-]*)\[name="(${NAME_INNER})"\](.*)$`,
);

const LEAF_NO_NAME = new RegExp(
  String.raw`^(\s*-\s+)role=([A-Za-z][\w-]*)(\s.*|)$`,
);

const compact: Transform = (raw: string): string => {
  const lines = raw.split('\n');
  const out: string[] = [];
  for (const line of lines) {
    let m = line.match(LEAF_WITH_NAME);
    if (m) {
      const [, indent, role, name, rest] = m;
      out.push(`${indent}${role} "${name}"${rest}`);
      continue;
    }
    m = line.match(LEAF_NO_NAME);
    if (m) {
      const [, indent, role, rest] = m;
      out.push(`${indent}${role}${rest}`);
      continue;
    }
    out.push(line);
  }
  return out.join('\n');
};

export default compact;
