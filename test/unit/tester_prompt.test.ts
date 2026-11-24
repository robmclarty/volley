import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { run } from 'fascicle';
import { DEFAULT_GATE_PATTERNS } from '../../src/changes.js';
import { parse_items } from '../../src/contract/index.js';
import {
  compose_red_first_prompt,
  compose_tester_prompt,
  resolve_red_first_prompt,
  resolve_tester_prompt,
  tester_presets_dir,
} from '../../src/tester/prompt.js';
import type { RedFirstPromptInput } from '../../src/tester/prompt.js';
import { make_tester_step, red_first_prompt, tester_canary, tester_prompt } from '../../src/tester/run.js';
import { parse_test_plan } from '../../src/tester/schema.js';
import { writable_gate_patterns } from '../../src/tester/tools.js';
import { temp_workspace, test_config } from '../helpers/harness.js';
import { mock_engine } from '../helpers/mock_engine.js';
import type { ContractItem, CriticProvider, ResolvedConfig } from '../../src/types.js';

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

describe('the tester prompt', () => {
  it('ships its preset with the package', () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '../../package.json'), 'utf8')) as {
      files: string[];
    };
    expect(pkg.files).toContain('src/tester/presets');
    expect(readFileSync(join(tester_presets_dir(), 'tester.md'), 'utf8')).toContain(
      'You are the tester inside the volley harness',
    );
  });

  it("is the preset and the tools its seat holds: volley's own, or the CLI's", () => {
    const preset = readFileSync(join(tester_presets_dir(), 'tester.md'), 'utf8').trimEnd();
    const local = resolve_tester_prompt('ollama');
    expect(local.startsWith(`${preset}\n\n`)).toBe(true);
    expect(local).toContain('write_file(path, content) and edit_file(path, old_str, new_str)');
    expect(local).toContain('You cannot run commands');
    const claude = resolve_tester_prompt('claude_cli');
    expect(claude.startsWith(`${preset}\n\n`)).toBe(true);
    expect(claude).toContain('Read, Grep and Glob');
    expect(claude).not.toContain('write_file');
  });

  it('composes from the criteria, where it may write, the check and the inventory', () => {
    const prompt = compose_tester_prompt({
      criteria: 'balance() sums the postings',
      writable: ['**/test/**', '**/*.test.*'],
      check: 'node --test',
      inventory: 'src/ledger.js (12 bytes)',
    });
    expect(prompt).toContain('ACCEPTANCE CRITERIA\n-------------------\nbalance() sums the postings');
    expect(prompt).toContain('  **/test/**\n  **/*.test.*');
    expect(prompt).toContain('except package.json, *.config.* files and\nanything under .github/');
    expect(prompt).toContain('`node --test` runs once you finish. It must fail then, on your test.');
    expect(prompt).toContain('WORKSPACE FILE INVENTORY\n------------------------\nsrc/ledger.js (12 bytes)');
    expect(compose_tester_prompt({ criteria: 'c', writable: [], check: 'auto', inventory: '' })).toContain(
      'checkride, found by --check auto runs once you finish',
    );
  });

  it("reads the run's criteria, gate and build root", () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      writeFileSync(join(workspace, 'ledger.js'), 'x');
      const prompt = tester_prompt(
        test_config({ workspace, criteria: 'the books balance', check: 'node --test' }),
      );
      expect(prompt).toContain('the books balance');
      expect(prompt).toContain('ledger.js (1 bytes)');
      for (const pattern of writable_gate_patterns(DEFAULT_GATE_PATTERNS)) {
        expect(prompt).toContain(`  ${pattern}\n`);
      }
      expect(prompt).not.toContain('**/package.json');
    } finally {
      cleanup();
    }
  });
});

describe('the tester call', () => {
  async function tester_call(overrides: Partial<ResolvedConfig>, workspace: string) {
    const engine = mock_engine(() => ({ content: 'wrote test/ledger.test.js' }));
    const config = test_config({ workspace, tester: true, critic_model: 'critic-model', ...overrides });
    await run(make_tester_step({ engine, config, on_chunk: () => undefined }), 'write it', {
      install_signal_handlers: false,
    });
    const [call] = engine.calls;
    if (call === undefined) throw new Error('no call');
    return call.opts;
  }

  it("runs on the critic's provider and model at the critic's effort, with volley's tester tools", async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const opts = await tester_call(
        { critic_provider: 'ollama' as CriticProvider, critic_effort: 'high' },
        workspace,
      );
      expect(opts).toMatchObject({ provider: 'ollama', model: 'critic-model', effort: 'high' });
      expect(opts.system).toBe(resolve_tester_prompt('ollama'));
      expect(opts.tools?.map((tool) => tool.name)).toEqual([
        'read_file',
        'search_files',
        'list_files',
        'write_file',
        'edit_file',
      ]);
      expect(opts).toMatchObject({ tool_error_policy: 'feed_back', max_tool_calls_per_step: 1 });
      expect(opts.provider_options).toBeUndefined();
    } finally {
      cleanup();
    }
  });

  it('takes --tester-model over the critic, and sends no effort when the critic has none', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const opts = await tester_call({ tester_model: 'tester-model' }, workspace);
      expect(opts.model).toBe('tester-model');
      expect(opts).not.toHaveProperty('effort');
    } finally {
      cleanup();
    }
  });

  it('on claude_cli, runs under its own permission list in the default mode, with no tools of volley', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const opts = await tester_call({ critic_provider: 'claude_cli' }, workspace);
      expect(opts.tools).toBeUndefined();
      const claude = (opts.provider_options as { claude_cli: { allowed_tools: string[]; extra_args: string[] } })
        .claude_cli;
      expect(claude.allowed_tools[0]).toBe('Read(/**)');
      expect(claude.allowed_tools).toContain('Edit(/**/test/**)');
      expect(claude.allowed_tools).not.toContain('Edit(/**/package.json)');
      expect(claude.extra_args.slice(0, 2)).toEqual([
        '--disallowedTools',
        'Bash,NotebookEdit,Edit(/**/package.json),Edit(/**/*.config.*),Edit(/**/.github/**)',
      ]);
      expect(claude.extra_args).toContain('--settings');
      expect(claude.extra_args).not.toContain('--permission-mode');
    } finally {
      cleanup();
    }
  });
});

describe('tester_canary', () => {
  it('asks for a read through read tools only, so a dry run writes nothing', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const engine = mock_engine(() => ({ content: 'canary' }));
      const config = test_config({ workspace, tester: true, critic_provider: 'lmstudio' });
      expect(await tester_canary(engine, config, {})).toEqual({ outcome: 'ok' });
      expect(engine.calls[0]?.opts.tools?.map((tool) => tool.name)).toEqual([
        'read_file',
        'search_files',
        'list_files',
      ]);
    } finally {
      cleanup();
    }
  });

  it('reports a failed call, naming why', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const engine = mock_engine(() => ({ content: '', error: new Error('model not found') }));
      const config = test_config({ workspace, tester: true, critic_provider: 'lmstudio' });
      expect(await tester_canary(engine, config, {})).toEqual({
        outcome: 'failed',
        detail: 'model not found',
      });
    } finally {
      cleanup();
    }
  });
});

describe('the red-first tester prompt', () => {
  it('ships its preset with the package, beside the tester it replaces', () => {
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

  it("is its own preset and the tools its seat holds, and not today's tester's", () => {
    const preset = readFileSync(join(tester_presets_dir(), 'red_first.md'), 'utf8').trimEnd();
    const local = resolve_red_first_prompt('ollama');
    expect(local.startsWith(`${preset}\n\n`)).toBe(true);
    expect(local).toContain('write only new');
    expect(local).toContain('You cannot run commands');
    const claude = resolve_red_first_prompt('claude_cli');
    expect(claude.startsWith(`${preset}\n\n`)).toBe(true);
    expect(claude).toContain('Read, Grep and Glob');
    expect(claude).not.toContain('write_file');
    expect(resolve_tester_prompt('ollama')).not.toContain(preset);
    expect(local).not.toContain(readFileSync(join(tester_presets_dir(), 'tester.md'), 'utf8').trimEnd());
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
