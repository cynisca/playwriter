import { describe, it, expect } from 'vitest';
import compact from '../transforms/compact-format.ts';

describe('compact-format', () => {
  it('rewrites basic role=link[name="X"] → link "X"', () => {
    expect(compact('- role=link[name="Skip to content"]')).toBe(
      '- link "Skip to content"',
    );
  });

  it('preserves trailing bracket attribute groups verbatim', () => {
    expect(
      compact('- role=button[name="Search or jump to…"] [id="search-input"]'),
    ).toBe('- button "Search or jump to…" [id="search-input"]');
  });

  it('rewrites bare role=ROLE (no name) → ROLE', () => {
    expect(compact('- role=separator')).toBe('- separator');
  });

  it('leaves unnamed container `banner:` unchanged', () => {
    expect(compact('- banner:')).toBe('- banner:');
  });

  it('leaves named container `navigation "Global":` unchanged', () => {
    expect(compact('  - navigation "Global":')).toBe('  - navigation "Global":');
  });

  it('leaves text: lines unchanged', () => {
    expect(compact('  - text: "Hello world"')).toBe('  - text: "Hello world"');
  });

  it('preserves >> nth=N fragments', () => {
    expect(compact('- role=button[name="Save"] >> nth=0')).toBe(
      '- button "Save" >> nth=0',
    );
  });

  it('handles escaped quotes inside name', () => {
    expect(compact('- role=button[name="Say \\"hi\\""]')).toBe(
      '- button "Say \\"hi\\""',
    );
  });

  it('preserves indentation', () => {
    expect(compact('      - role=button[name="Platform"]')).toBe(
      '      - button "Platform"',
    );
  });

  it('is idempotent', () => {
    const input = [
      '- role=link[name="Skip to content"]',
      '- banner:',
      '    - role=link[name="Homepage"]',
      '      - navigation "Global":',
      '        - role=button[name="Platform"]',
      '- role=button[name="Search or jump to…"] [id="search-input"]',
      '  - text: "Welcome"',
      '- role=button[name="Save"] >> nth=0',
    ].join('\n');
    const once = compact(input);
    const twice = compact(once);
    expect(twice).toBe(once);
  });

  it('whole-snapshot transform matches expected output exactly', () => {
    const input = [
      '- role=link[name="Skip to content"]',
      '- banner:',
      '    - role=link[name="Homepage"]',
      '      - navigation "Global":',
      '        - role=button[name="Platform"]',
      '        - role=button[name="Solutions"]',
      '- role=button[name="Search or jump to…"] [id="search-input"]',
      '  - text: "Welcome"',
      '- role=separator',
      '- role=button[name="Save"] >> nth=0',
    ].join('\n');
    const expected = [
      '- link "Skip to content"',
      '- banner:',
      '    - link "Homepage"',
      '      - navigation "Global":',
      '        - button "Platform"',
      '        - button "Solutions"',
      '- button "Search or jump to…" [id="search-input"]',
      '  - text: "Welcome"',
      '- separator',
      '- button "Save" >> nth=0',
    ].join('\n');
    expect(compact(input)).toBe(expected);
  });

  it('strictly shrinks a realistic 50-line sample', () => {
    const lines: string[] = [];
    for (let i = 0; i < 25; i++) {
      lines.push(`- role=button[name="Item ${i}"]`);
      lines.push(`  - role=link[name="Detail ${i}"] [id="d${i}"]`);
    }
    const input = lines.join('\n');
    const output = compact(input);
    expect(output.length).toBeLessThan(input.length);
    expect(input.split('\n').length).toBe(50);
    expect(output.split('\n').length).toBe(50);
  });
});
