import { readFileSync } from 'node:fs';
import { describe as describe_flow } from 'fascicle';
import { describe, expect, it } from 'vitest';
import { flow, full_flow } from '../../src/diagram.js';

/** The last paragraph of `src/flow.ts`'s header comment, which is the diagram. */
function read_header_diagram(): string {
  const source = readFileSync(new URL('../../src/flow.ts', import.meta.url), 'utf8');
  const header = source.slice(0, source.indexOf('\n */'));
  const lines = header.split('\n');
  return lines.slice(lines.lastIndexOf(' *') + 1).join('\n');
}

/** The full run's tree in `src/flow.ts`'s header: the lines between the
 * paragraph that ends "Drawn the same way:" and the next blank comment
 * line. */
function read_header_full_diagram(): string {
  const source = readFileSync(new URL('../../src/flow.ts', import.meta.url), 'utf8');
  const lines = source.slice(0, source.indexOf('\n */')).split('\n');
  const start = lines.findIndex((line) => line.endsWith('Drawn the same way:')) + 2;
  expect(start, 'src/flow.ts has no "Drawn the same way:" paragraph').toBeGreaterThan(1);
  const end = lines.indexOf(' *', start);
  return lines.slice(start, end).join('\n');
}

const README_MARKER = '<!-- flow diagram: pnpm diagram -->';

/** The fenced block that follows the README's flow-diagram marker. */
function read_readme_diagram(): string {
  const readme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
  const at = readme.indexOf(README_MARKER);
  expect(at, `README.md is missing ${README_MARKER}`).toBeGreaterThanOrEqual(0);
  const block = /^\s*```text\n([\s\S]*?)\n```/.exec(readme.slice(at + README_MARKER.length));
  expect(block, `no \`\`\`text block follows ${README_MARKER}`).not.toBeNull();
  return block?.[1] ?? '';
}

describe('flow diagram', () => {
  it('the header diagram in src/flow.ts matches the flow', () => {
    expect(read_header_diagram()).toBe(describe_flow.diagram(flow(), { prefix: ' *   ' }));
  });

  it("the full run's header diagram in src/flow.ts matches the full flow", () => {
    expect(read_header_full_diagram()).toBe(describe_flow.diagram(full_flow(), { prefix: ' *   ' }));
  });

  it("the README's diagram matches the flow", () => {
    expect(read_readme_diagram()).toBe(describe_flow.diagram(flow()));
  });
});
