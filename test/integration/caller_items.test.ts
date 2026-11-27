/**
 * `volley run --verify always --items <file>`: a caller's items from a file,
 * in keyframes form (a `keyframes context` slice) or as plain lines (a
 * plumbbob step's `proof:` lines). Each becomes an item with its text as the
 * file has it, the contract seat is handed them and adds only what the goal
 * still lacks, and `--json` returns a result per caller item in the caller's
 * order. The full run goes through `run_volley` on the mock engine; the
 * refusals go through the CLI as a child process.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { load_items_file, merge_flags } from '../../src/cli.js';
import { resolve_config } from '../../src/config.js';
import { EXIT_CONFIG_ERROR } from '../../src/exit_codes.js';
import { run_volley } from '../../src/orchestrator.js';
import type { TestsOutput } from '../../src/tester/run.js';
import type { ContractItem, VolleyConfig } from '../../src/types.js';
import { run_state_dir } from '../../src/workspace.js';
import { cli_env, spawn_cli } from '../helpers/cli.js';
import { silent_renderer, temp_git_workspace, test_config } from '../helpers/harness.js';
import { mock_engine, prompt_text } from '../helpers/mock_engine.js';
import type { MockCall, MockReply } from '../helpers/mock_engine.js';

const tool_ctx = { abort: new AbortController().signal, tool_call_id: 't', step_index: 0 } as const;

/** A `keyframes context` slice as it prints: headings, a principle, a
 * wrapped scenario with its sub-lines, a constraint, and a decision. Its
 * items are out of id order, as a slice of a longer plan can be. */
const KEYFRAMES_SLICE = [
  '## Principles',
  '',
  '- **P1 (fail-before-spend)**: A run that can\'t succeed stops at config or preflight, before any',
  '  model call costs money.',
  '  - because: a run spends fast.',
  '',
  '## Scenarios',
  '',
  '- **S4 (balance-prints)**: `reckon balance` prints each account\'s balance, one per',
  '  line, in the ledger\'s order.',
  '  - because: the report is read top to bottom.',
  '  - held-by: file:test/balance.test.ts#"prints each balance"',
  '- **S2 (post-records)**: `reckon post` appends one entry to the ledger.',
  '',
  '## Constraints',
  '',
  '- **C1 (no-network)**: No command opens a network connection.',
  '',
  '## Decisions',
  '',
  '- **D3 (plain-text)**: The ledger is plain text.',
  '',
].join('\n');

/** A plumbbob step's `proof:` lines, as a caller would copy them out. */
const PROOF_LINES = [
  '    - proof: `pnpm exec vitest run test/a.test.ts` passes; the flag is refused off the full run',
  '',
  '- the summary names every item, in order',
  '',
].join('\n');

let dir = '';

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'volley-items-')));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function items_file(name: string, text: string): string {
  const path = join(dir, name);
  writeFileSync(path, text);
  return path;
}

describe('load_items_file', () => {
  it("keeps a keyframes slice's S and C items with their ids, slugs and text, in the slice's order, and passes over the rest", () => {
    const items = load_items_file(items_file('slice.md', KEYFRAMES_SLICE));
    expect(items).toEqual([
      {
        id: 'S4',
        kind: 'S',
        slug: 'balance-prints',
        text: '`reckon balance` prints each account\'s balance, one per line, in the ledger\'s order.',
        source: 'caller',
      },
      { id: 'S2', kind: 'S', slug: 'post-records', text: '`reckon post` appends one entry to the ledger.', source: 'caller' },
      { id: 'C1', kind: 'C', slug: 'no-network', text: 'No command opens a network connection.', source: 'caller' },
    ]);
  });

  it('makes each plain line an item, its text as written but for the list marker', () => {
    const items = load_items_file(items_file('proof.txt', PROOF_LINES));
    expect(items.map((item) => [item.id, item.text])).toEqual([
      ['S1', 'proof: `pnpm exec vitest run test/a.test.ts` passes; the flag is refused off the full run'],
      ['S2', 'the summary names every item, in order'],
    ]);
    expect(items.every((item) => item.source === 'caller')).toBe(true);
  });

  it('keeps a plain line that opens with C: as a constraint, its text the rest of the line, in the caller\'s order beside the S items (D69 (caller-constraint-lines))', () => {
    const items = load_items_file(
      items_file(
        'mixed.txt',
        [
          '- the totals print, one per line',
          '- C: `pnpm check` still passes',
          'C:the README still reads `the seed`',
          '- the summary names every item',
          '',
        ].join('\n'),
      ),
    );
    expect(items.map((item) => [item.id, item.kind, item.text])).toEqual([
      ['S1', 'S', 'the totals print, one per line'],
      ['C1', 'C', '`pnpm check` still passes'],
      ['C2', 'C', 'the README still reads `the seed`'],
      ['S2', 'S', 'the summary names every item'],
    ]);
    expect(new Set(items.map((item) => item.slug)).size).toBe(4);
    // A file with no such line reads as it did: every line a scenario.
    expect(load_items_file(items_file('plain.txt', PROOF_LINES)).every((item) => item.kind === 'S')).toBe(true);
  });

  it('refuses a file that holds no item, a keyframes file with no S or C item, and a file that cannot be read', () => {
    expect(() => load_items_file(items_file('blank.txt', '\n  \n'))).toThrow(/--items .*blank\.txt holds no item/);
    expect(() => load_items_file(items_file('decisions.md', '- **D1 (one)**: a decision.\n'))).toThrow(
      /decisions\.md holds no item/,
    );
    expect(() => load_items_file(join(dir, 'missing.md'))).toThrow(/--items could not be read: .*missing\.md/);
  });

  it('becomes the run\'s caller items through the flags, and is refused off the full run', () => {
    const made = temp_git_workspace();
    try {
      const path = items_file('slice.md', KEYFRAMES_SLICE);
      const base = { prompt: 'p', workspace: made.workspace } as VolleyConfig;
      const merged = merge_flags(base, { items: path, verify: 'always' });
      const config = resolve_config(
        { ...merged, critic_provider: 'lmstudio', critic_model: 'qwen', allow_unsandboxed_builder: true },
        { env: {} },
      );
      expect(config.caller_items?.map((item) => item.id)).toEqual(['S4', 'S2', 'C1']);
      expect(() => resolve_config(merge_flags({ ...base, criteria: 'c' }, { items: path }), { env: {} })).toThrow(
        /--items \(caller_items\) applies only with --verify always/,
      );
      expect(() => merge_flags(base, { items: path, criteria: 'c' })).toThrow(/--items and --criteria/);
    } finally {
      made.cleanup();
    }
  });
});

/** Which seat a call is, by its system prompt. */
function seat_of(call: MockCall): string {
  const system = typeof call.opts.system === 'string' ? call.opts.system : '';
  for (const seat of ['contract writer', 'tester', 'verifier', 'reviewer']) {
    if (system.startsWith(`You are the ${seat}`)) return seat;
  }
  return call.role;
}

describe('a full run on the caller\'s items', () => {
  it('hands the seat the caller\'s items, keeps them word for word and first, and returns a result per item in their order', async () => {
    const made = temp_git_workspace();
    const state_dir = realpathSync(mkdtempSync(join(tmpdir(), 'volley-items-state-')));
    try {
      const workspace = made.workspace;
      writeFileSync(join(workspace, 'README.md'), 'the seed\n');
      spawnSync('git', ['add', '-A'], { cwd: workspace });
      spawnSync('git', ['commit', '-q', '-m', 'seed'], { cwd: workspace });

      // The caller's two items, out of id order, and one the goal still lacks.
      const caller: ContractItem[] = load_items_file(
        items_file(
          'items.md',
          [
            '- **S2 (beta-written)**: running the tool writes src/beta.txt',
            '- **S1 (alpha-written)**: running the tool writes src/alpha.txt',
            '',
          ].join('\n'),
        ),
      );
      const names: Record<string, string> = { S2: 'beta', S1: 'alpha', S3: 'gamma' };
      const ids = ['S2', 'S1', 'S3'];
      const feature = (id: string): string => `src/${names[id] ?? ''}.txt`;
      const config = test_config({
        workspace,
        state_dir,
        prompt: 'write the three files',
        criteria: '',
        verify: 'always',
        // The fixture's check is red until the build, by design (D67 (seed-gate-first)).
        seed_gate: 'red-ok',
        critic_preset: 'none',
        critic_provider: 'lmstudio',
        critic_model: 'qwen',
        allow_unsandboxed_builder: true,
        check: 'for f in test/*.test.sh; do sh "$f" || exit 1; done',
        check_resolved: 'command',
        max_iterations: 3,
        caller_items: caller,
      });
      mkdirSync(run_state_dir(config), { recursive: true });

      const engine = mock_engine((call): MockReply => {
        const seat = seat_of(call);
        // The seat restates one caller item, which is left out, and adds the
        // one the goal lacks.
        if (seat === 'contract writer') {
          return {
            content: {
              items: [
                { kind: 'S', slug: 'alpha-written', text: 'the tool writes alpha.' },
                { kind: 'S', slug: 'gamma-written', text: 'running the tool writes src/gamma.txt' },
              ],
            },
            cost_usd: 0.01,
          };
        }
        if (seat === 'tester') {
          let content: TestsOutput = { tests: [], untested: [] };
          return {
            get content() {
              return content;
            },
            cost_usd: 0.02,
            effect: async (opts) => {
              const tools = Object.fromEntries((opts.tools ?? []).map((tool) => [tool.name, tool]));
              for (const id of ids) {
                await tools['write_file']?.execute(
                  { path: `test/${names[id] ?? ''}.test.sh`, content: `test -f ${feature(id)}\n` },
                  tool_ctx,
                );
              }
              content = {
                tests: ids.map((id) => ({
                  item: id,
                  files: [`test/${names[id] ?? ''}.test.sh`],
                  command: `sh test/${names[id] ?? ''}.test.sh`,
                  checks: `the ${names[id] ?? ''} file`,
                })),
                untested: [],
              };
            },
          };
        }
        if (seat === 'reviewer') return { content: { leads: [] }, cost_usd: 0.005 };
        if (seat === 'verifier') {
          // Reported in an order of the verifier's own, which the result does
          // not take.
          return {
            content: {
              results: ['S3', 'S1', 'S2'].map((id) => ({
                item: id,
                status: 'pass',
                command: `test -f ${feature(id)}`,
                saw: 'the file is there',
              })),
              findings: [],
            },
            cost_usd: 0.03,
          };
        }
        return {
          content: 'built it',
          cost_usd: 0.1,
          effect: () => {
            mkdirSync(join(workspace, 'src'), { recursive: true });
            for (const id of ids) writeFileSync(join(workspace, feature(id)), `${names[id] ?? ''}\n`);
          },
        };
      });

      const result = await run_volley(config, { renderer: silent_renderer(), engine, install_signal_handlers: false });
      expect(result.status).toBe('satisfied');

      // The seat is handed the caller's items as they are.
      const contract_call = engine.calls.find((call) => seat_of(call) === 'contract writer');
      expect(prompt_text(contract_call)).toContain('- **S2 (beta-written)**: running the tool writes src/beta.txt');
      expect(prompt_text(contract_call)).toContain('- **S1 (alpha-written)**: running the tool writes src/alpha.txt');

      // The caller's items first, word for word and in their order, then the
      // one the seat added; its restatement is not there.
      const contract = readFileSync(join(run_state_dir(config), 'contract.md'), 'utf8');
      const lines = contract.split('\n').filter((line) => line.startsWith('- **'));
      expect(lines).toEqual([
        '- **S2 (beta-written)**: running the tool writes src/beta.txt',
        '- **S1 (alpha-written)**: running the tool writes src/alpha.txt',
        '- **S3 (gamma-written)**: running the tool writes src/gamma.txt',
      ]);

      // What --json prints: one result per item, the caller's in their order.
      const json = JSON.parse(JSON.stringify(result)) as typeof result;
      expect(json.verify?.items.map((item) => [item.id, item.slug, item.status])).toEqual([
        ['S2', 'beta-written', 'pass'],
        ['S1', 'alpha-written', 'pass'],
        ['S3', 'gamma-written', 'pass'],
      ]);
    } finally {
      rmSync(state_dir, { recursive: true, force: true });
      made.cleanup();
    }
  });
});

describe('a caller\'s constraint line in a full run (D69 (caller-constraint-lines))', () => {
  it('counts a C line\'s pass that also passes on the seed as a guard, not as not verified', async () => {
    const made = temp_git_workspace();
    const state_dir = realpathSync(mkdtempSync(join(tmpdir(), 'volley-items-state-')));
    try {
      const workspace = made.workspace;
      writeFileSync(join(workspace, 'README.md'), 'the seed\n');
      spawnSync('git', ['add', '-A'], { cwd: workspace });
      spawnSync('git', ['commit', '-q', '-m', 'seed'], { cwd: workspace });

      const caller = load_items_file(
        items_file('items.txt', '- running the tool writes src/alpha.txt\n- C: the README still reads the seed\n'),
      );
      expect(caller.map((item) => item.id)).toEqual(['S1', 'C1']);
      const config = test_config({
        workspace,
        state_dir,
        prompt: 'write src/alpha.txt',
        criteria: '',
        verify: 'always',
        seed_gate: 'red-ok',
        critic_preset: 'none',
        critic_provider: 'lmstudio',
        critic_model: 'qwen',
        allow_unsandboxed_builder: true,
        check: 'test -f src/alpha.txt',
        check_resolved: 'command',
        max_iterations: 2,
        caller_items: caller,
      });
      mkdirSync(run_state_dir(config), { recursive: true });

      const engine = mock_engine((call): MockReply => {
        const seat = seat_of(call);
        if (seat === 'contract writer') return { content: { items: [] } };
        if (seat === 'tester') {
          return {
            content: {
              tests: [],
              untested: [
                { item: 'S1', reason: 'the verifier tries it' },
                { item: 'C1', reason: 'the verifier tries it' },
              ],
            },
          };
        }
        if (seat === 'reviewer') return { content: { leads: [] } };
        if (seat === 'verifier') {
          return {
            content: {
              results: [
                { item: 'S1', status: 'pass', command: 'test -f src/alpha.txt', saw: 'there' },
                // Exits 0 on the seed too: what a constraint says keeps working.
                { item: 'C1', status: 'pass', command: 'grep -q "the seed" README.md', saw: 'it does' },
              ],
              findings: [],
            },
          };
        }
        return {
          content: 'built it',
          effect: () => {
            mkdirSync(join(workspace, 'src'), { recursive: true });
            writeFileSync(join(workspace, 'src/alpha.txt'), 'alpha\n');
          },
        };
      });

      const result = await run_volley(config, { renderer: silent_renderer(), engine, install_signal_handlers: false });
      expect(result.status).toBe('satisfied');
      expect(result.verify?.items.map((item) => [item.id, item.status])).toEqual([
        ['S1', 'pass'],
        ['C1', 'pass'],
      ]);
      expect(result.verify?.unverified).toEqual([]);
      expect(result.verify?.reasons).toContain("a constraint's pass that exits 0 on the seed too, kept as a guard: C1");
    } finally {
      rmSync(state_dir, { recursive: true, force: true });
      made.cleanup();
    }
  });
});

describe('volley run --items, from the CLI', () => {
  it('refuses with exit 5 before any seat runs: off the full run, beside --criteria, past the cap, and for an empty file', async () => {
    const made = temp_git_workspace();
    try {
      const env = cli_env();
      const run = (args: string[]) =>
        spawn_cli(['run', '--workspace', made.workspace, '--prompt', 'p', '--check', 'none', ...args], env);
      const slice = items_file('slice.md', KEYFRAMES_SLICE);

      const off = await run(['--items', slice, '--criteria', 'c']);
      expect(off.status).toBe(EXIT_CONFIG_ERROR);
      expect(off.stderr).toContain('--items and --criteria');

      const not_full = await run(['--items', slice]);
      expect(not_full.status).toBe(EXIT_CONFIG_ERROR);
      expect(not_full.stderr).toContain('--items (caller_items) applies only with --verify always');

      const many = items_file('many.txt', Array.from({ length: 13 }, (_, n) => `criterion ${String(n + 1)}`).join('\n'));
      const capped = await run(['--items', many, '--verify', 'always']);
      expect(capped.status).toBe(EXIT_CONFIG_ERROR);
      expect(capped.stderr).toContain('refused: S13');

      const empty = await run(['--items', items_file('empty.txt', ''), '--verify', 'always']);
      expect(empty.status).toBe(EXIT_CONFIG_ERROR);
      expect(empty.stderr).toContain('holds no item');
    } finally {
      made.cleanup();
    }
  });
});
