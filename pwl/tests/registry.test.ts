import { describe, it, expect } from 'vitest';
import { compose, listTransforms, transforms } from '../transforms/index.ts';

describe('transforms registry', () => {
  it('lists registered transforms', () => {
    expect(listTransforms()).toContain('compact-format');
  });

  it('compose([]) is identity', () => {
    const id = compose([]);
    const sample = '- role=button[name="X"]\n- banner:';
    expect(id(sample)).toBe(sample);
  });

  it('compose(["compact-format"]) applies the transform', () => {
    const fn = compose(['compact-format']);
    expect(fn('- role=button[name="Save"]')).toBe('- button "Save"');
  });

  it('throws on unknown transform name', () => {
    expect(() => compose(['does-not-exist'])).toThrow(/Unknown transform/);
  });

  it('applies transforms left-to-right', () => {
    // Use two custom transforms via direct registry mutation in a local copy.
    // We rely on order via a synthetic test: register two test transforms
    // by composing on the public API. Since the registry is the source of
    // truth, verify order using the existing compact-format twice (idempotent
    // wouldn't prove order). Instead, register temporary transforms.
    const original = { ...transforms };
    try {
      (transforms as Record<string, (s: string) => string>)['append-a'] = (
        s,
      ) => s + 'A';
      (transforms as Record<string, (s: string) => string>)['append-b'] = (
        s,
      ) => s + 'B';
      const ab = compose(['append-a', 'append-b']);
      const ba = compose(['append-b', 'append-a']);
      expect(ab('x')).toBe('xAB');
      expect(ba('x')).toBe('xBA');
    } finally {
      // restore
      for (const k of Object.keys(transforms)) {
        if (!(k in original)) delete (transforms as Record<string, unknown>)[k];
      }
    }
  });
});
