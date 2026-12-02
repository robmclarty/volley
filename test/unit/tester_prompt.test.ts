import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_GATE_PATTERNS } from '../../src/changes.js';
import { parse_items } from '../../src/contract/index.js';
import { compose_red_first_prompt, resolve_red_first_prompt, tester_presets_dir } from '../../src/tester/prompt.js';
import type { RedFirstPromptInput } from '../../src/tester/prompt.js';
import { red_first_prompt } from '../../src/tester/run.js';
import { parse_test_plan } from '../../src/tester/schema.js';
import { writable_gate_patterns } from '../../src/tester/tools.js';
import { temp_workspace, test_config } from '../helpers/harness.js';
import type { ContractItem } from '../../src/types.js';

function items_of(markdown: string): ContractItem[] {
  const parsed = parse_items(markdown, 'contract');
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.value;
}

const ITEMS = items_of(
  [
    '- **S1 (balance-prints-total)**: `node cli.js balance` prints the total of every posting.',
    '- **C1 (tests-stay-green)**: `node --test` exits 0.',
  ].join('\n'),
);

describe('the red-first tester prompt', () => {
  it('ships its preset with the package', () => {
    const preset = readFileSync(join(tester_presets_dir(), 'red_first.md'), 'utf8');
    expect(preset).toContain('You are the tester inside the volley harness');
    expect(preset).toContain('one test for each contract item');
    // The rules the harness holds it to are the ones it is told.
    expect(preset).toContain('exit 0 means the item holds');
    expect(preset).toContain("A scenario's test must fail there");
    expect(preset).toContain('Never change a file the seed already has');
    expect(preset).toContain('never share a file between two tests');
    expect(preset).toContain('List an item as untested, with the reason');
  });

  it('is told its files stay in the build, and not to write a test they would break', () => {
    const preset = readFileSync(join(tester_presets_dir(), 'red_first.md'), 'utf8');
    expect(preset).toContain(
      'every kept test is placed in the build, the builder cannot delete it, and the verifier tries each contract item with all of them there',
    );
    expect(preset).toContain('So never write a test your own files would break');
    expect(preset).toContain('put no file where such an item would count it against the build');
    expect(preset).toContain('Do not test an item like that by listing the tree for unexpected files');
    // A kept test is part of the work, and is written as one the project keeps.
    expect(preset).toContain('A kept test is part of the work. It stays in the project when the run ends');
    expect(preset).toContain('Write each one as a test the project would keep');
    // The way out is the untested list, never a weak test.
    expect(preset).toContain("list the item as untested and say that the run's own test files would decide it");
  });

  it('is told never to pin a file to its seed text, and to leave an item about the change to the diff', () => {
    const preset = readFileSync(join(tester_presets_dir(), 'red_first.md'), 'utf8');
    expect(preset).toContain('Never pin a file to the text it has on the seed');
    expect(preset).toContain('do not copy a seed file into a fixture');
    expect(preset).toContain('List the item as untested and say the diff decides it');
    expect(preset).toContain("it is about what the change may touch, which only a copy of the seed's files could test");
  });

  it('is its own preset and the tools its seat holds', () => {
    const preset = readFileSync(join(tester_presets_dir(), 'red_first.md'), 'utf8').trimEnd();
    const local = resolve_red_first_prompt('ollama');
    expect(local.startsWith(`${preset}\n\n`)).toBe(true);
    expect(local).toContain('write only new');
    expect(local).toContain('You cannot run commands');
    const claude = resolve_red_first_prompt('claude_cli');
    expect(claude.startsWith(`${preset}\n\n`)).toBe(true);
    expect(claude).toContain('Read, Grep and Glob');
    expect(claude).not.toContain('write_file');
  });

  it('composes from the contract, where it may write and the seed inventory, and nothing else', () => {
    const input: RedFirstPromptInput = {
      items: ITEMS,
      writable: ['**/test/**', '**/*.test.*'],
      inventory: 'cli.js (40 bytes)',
    };
    // No field carries a goal, criteria, a check's output, feedback or a build.
    expect(Object.keys(input).toSorted()).toEqual(['inventory', 'items', 'writable']);
    expect(compose_red_first_prompt(input)).toBe(
      [
        'CONTRACT',
        '--------',
        '- **S1 (balance-prints-total)**: `node cli.js balance` prints the total of every posting.',
        '- **C1 (tests-stay-green)**: `node --test` exits 0.',
        '',
        'WHERE YOU MAY WRITE',
        '-------------------',
        'New files whose paths match these patterns, except package.json, *.config.* files',
        'and anything under .github/:',
        '  **/test/**',
        '  **/*.test.*',
        '',
        'SEED FILE INVENTORY',
        '-------------------',
        'cli.js (40 bytes)',
        '',
        'Write one test for each of the 2 items now, or list it as untested.',
      ].join('\n'),
    );
    expect(compose_red_first_prompt({ ...input, items: ITEMS.slice(0, 1) })).toContain(
      'Write one test for the 1 item now, or list it as untested.',
    );
  });

  it("reads the seed and the run's gate, and neither its criteria nor its check", () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      writeFileSync(join(workspace, 'cli.js'), 'x');
      const config = test_config({
        workspace,
        verify: 'always',
        criteria: 'CRITERIA-ONLY-TEXT',
        check: 'CHECK-ONLY-COMMAND',
      });
      const prompt = red_first_prompt(config, workspace, ITEMS);
      expect(prompt).toContain('- **S1 (balance-prints-total)**');
      expect(prompt).toContain('cli.js (1 bytes)');
      for (const pattern of writable_gate_patterns(DEFAULT_GATE_PATTERNS)) {
        expect(prompt).toContain(`  ${pattern}\n`);
      }
      expect(prompt).not.toContain('**/package.json');
      expect(prompt).not.toContain('CRITERIA-ONLY-TEXT');
      expect(prompt).not.toContain('CHECK-ONLY-COMMAND');
    } finally {
      cleanup();
    }
  });
});

describe('a test plan', () => {
  const test = {
    item: 'S1',
    files: [{ path: 'test/balance.test.js', content: 'assert' }],
    command: 'node --test test/balance.test.js',
    checks: 'runs `node cli.js balance` and compares the total',
  };

  it('holds a test naming one item, its files and how to run it, and an untested item with its reason', () => {
    const plan = { tests: [test], untested: [{ item: 'C1', reason: 'needs the network' }] };
    expect(parse_test_plan(plan)).toEqual({ ok: true, value: plan });
  });

  it('refuses a test with no command, no file, or a path that leaves the root, naming the entry', () => {
    expect(parse_test_plan({ tests: [{ ...test, command: ' ' }], untested: [] })).toEqual({
      ok: false,
      reason: 'tests[0] (S1).command: a test names the command that runs it',
    });
    expect(parse_test_plan({ tests: [{ ...test, files: [] }], untested: [] })).toEqual({
      ok: false,
      reason: 'tests[0] (S1).files: a test is at least one file',
    });
    for (const path of ['../outside.test.js', '/abs/x.test.js', 'test//x.test.js', '']) {
      const refused = parse_test_plan({ tests: [{ ...test, files: [{ path, content: '' }] }], untested: [] });
      expect(refused).toMatchObject({ ok: false });
      expect(refused.ok ? '' : refused.reason).toContain('tests[0] (S1).files.0.path');
    }
  });

  it('refuses an untested item with no reason, and an id that is no item id', () => {
    expect(parse_test_plan({ tests: [], untested: [{ item: 'C1', reason: '' }] })).toEqual({
      ok: false,
      reason: 'untested[0] (C1).reason: an untested item says why',
    });
    expect(parse_test_plan({ tests: [{ ...test, item: 'D1' }], untested: [] })).toMatchObject({ ok: false });
  });

  it('gives an item one place and a file one test', () => {
    expect(parse_test_plan({ tests: [test, test], untested: [] })).toEqual({
      ok: false,
      reason: 'tests[1] (S1).item: a second entry for the item S1',
    });
    expect(parse_test_plan({ tests: [test], untested: [{ item: 'S1', reason: 'r' }] })).toEqual({
      ok: false,
      reason: 'untested[0] (S1).item: a second entry for the item S1',
    });
    expect(parse_test_plan({ tests: [test, { ...test, item: 'S2' }], untested: [] })).toEqual({
      ok: false,
      reason: 'tests[1] (S2).files.0.path: test/balance.test.js already belongs to the test for S1',
    });
  });
});
