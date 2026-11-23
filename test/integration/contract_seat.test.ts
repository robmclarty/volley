import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { run, step } from 'fascicle';
import type { Tool } from 'fascicle';
import { CONTRACT_ALLOWED_TOOLS, CONTRACT_DISALLOWED_TOOLS, settings_args } from '../../src/claude_cli_permissions.js';
import {
  contract_model,
  contract_prompt,
  draft_schema,
  make_contract_step,
  run_contract,
  with_seed_checkout,
} from '../../src/contract/run.js';
import type { ContractInput, ContractOutcome, DraftedItem } from '../../src/contract/run.js';
import { contract_item_schema, parse_items, print_items } from '../../src/contract/schema.js';
import type { ContractResult } from '../../src/contract/schema.js';
import type { ContractItem, ResolvedConfig } from '../../src/types.js';
import { temp_git_workspace, temp_workspace, test_config } from '../helpers/harness.js';
import { mock_engine, prompt_text } from '../helpers/mock_engine.js';
import type { MockEngine, MockReply } from '../helpers/mock_engine.js';

const GOAL = 'Add a `balance` command to the ledger CLI that prints the total of every posting.';

const tool_ctx = { abort: new AbortController().signal, tool_call_id: 't', step_index: 0 } as const;

function git(workspace: string, args: string[]): string {
  const result = spawnSync('git', args, { cwd: workspace, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function write(root: string, path: string, content: string): void {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), content);
}

/** A repository whose baseline holds the seed, with a build on top of it: one
 * committed file and one not yet committed, neither of which is in the
 * baseline. */
function built_workspace(): { workspace: string; baseline: string; cleanup: () => void } {
  const { workspace, cleanup } = temp_git_workspace();
  write(workspace, 'README.md', '# ledger\nRun `node cli.js`.\n');
  write(workspace, 'src/ledger.js', 'export const postings = [];\n');
  git(workspace, ['add', '-A']);
  git(workspace, ['commit', '-q', '-m', 'seed']);
  const baseline = git(workspace, ['rev-parse', 'HEAD']);
  write(workspace, 'src/balance_impl.js', 'export const balance = () => 42;\n');
  write(workspace, 'src/ledger.js', 'export const postings = [1];\n');
  git(workspace, ['add', '-A']);
  git(workspace, ['commit', '-q', '-m', 'the build']);
  write(workspace, 'src/uncommitted_impl.js', 'export const more = 1;\n');
  return { workspace, baseline, cleanup };
}

function caller_items(markdown: string): ContractItem[] {
  const parsed = parse_items(markdown, 'caller');
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.value;
}

const GIVEN = caller_items(
  [
    '- **S1 (balance-prints-total)**: `node cli.js balance` prints the total of every posting.',
    '- **C1 (tests-stay-green)**: `node --test` exits 0.',
  ].join('\n'),
);

function drafts(items: DraftedItem[], effect?: MockReply['effect']): MockReply {
  return { content: { items }, cost_usd: 0.04, ...(effect !== undefined ? { effect } : {}) };
}

const EMPTY_LEDGER: DraftedItem = {
  kind: 'S',
  slug: 'empty-ledger-prints-zero',
  text: '`node cli.js balance` on a ledger with no postings prints 0 and exits 0.',
};

/** The seat's session over `seed_root`, run as a caller's flow would run it. */
async function contract_of(
  engine: MockEngine,
  config: ResolvedConfig,
  seed_root: string,
  input: ContractInput,
): Promise<ContractResult<ContractOutcome>> {
  const seat = make_contract_step({ engine, config, seed_root, on_chunk: () => {} });
  const flow = step('contract', (given: ContractInput, ctx) => run_contract(seat, { config, seed_root }, given, ctx));
  return run(flow, input, { install_signal_handlers: false });
}

function local(workspace: string, overrides: Partial<ResolvedConfig> = {}): ResolvedConfig {
  return test_config({ workspace, critic_provider: 'lmstudio', critic_model: 'qwen', ...overrides });
}

describe('the seed checkout', () => {
  it("holds the baseline's files and none of the build's, with no git history", async () => {
    const { workspace, baseline, cleanup } = built_workspace();
    try {
      let seen = '';
      const outcome = await with_seed_checkout({ workspace, baseline }, async (seed_root) => {
        seen = seed_root;
        expect(readFileSync(join(seed_root, 'src/ledger.js'), 'utf8')).toBe('export const postings = [];\n');
        expect(readdirSync(seed_root).toSorted()).toEqual(['README.md', 'src']);
        expect(readdirSync(join(seed_root, 'src'))).toEqual(['ledger.js']);
        expect(existsSync(join(seed_root, '.git'))).toBe(false);
        return 'read';
      });
      expect(outcome).toEqual({ ok: true, value: 'read' });
      expect(seen.startsWith(workspace)).toBe(false);
      expect(existsSync(join(seen, '..'))).toBe(false);
    } finally {
      cleanup();
    }
  });

  it("leaves the workspace's index, HEAD and files as they were", async () => {
    const { workspace, baseline, cleanup } = built_workspace();
    try {
      git(workspace, ['add', 'src/uncommitted_impl.js']);
      const before = [git(workspace, ['status', '--porcelain']), git(workspace, ['rev-parse', 'HEAD'])];
      await with_seed_checkout({ workspace, baseline }, async () => {});
      expect([git(workspace, ['status', '--porcelain']), git(workspace, ['rev-parse', 'HEAD'])]).toEqual(before);
      expect(readFileSync(join(workspace, 'src/ledger.js'), 'utf8')).toBe('export const postings = [1];\n');
    } finally {
      cleanup();
    }
  });

  it('is gone after a body that throws, and the throw propagates', async () => {
    const { workspace, baseline, cleanup } = built_workspace();
    try {
      let seen = '';
      await expect(
        with_seed_checkout({ workspace, baseline }, async (seed_root) => {
          seen = seed_root;
          throw new Error('the seat died');
        }),
      ).rejects.toThrow('the seat died');
      expect(existsSync(seen)).toBe(false);
    } finally {
      cleanup();
    }
  });

  it('refuses a revision git cannot read, and a directory inside the workspace or a kept-out root', async () => {
    const { workspace, baseline, cleanup } = built_workspace();
    const elsewhere = temp_workspace();
    try {
      let ran = false;
      const body = async (): Promise<void> => {
        ran = true;
      };
      const missing = await with_seed_checkout({ workspace, baseline: 'f'.repeat(40) }, body);
      expect(missing).toMatchObject({ ok: false });
      expect(missing.ok ? '' : missing.reason).toContain(`git could not read ${'f'.repeat(40)}`);
      const inside = await with_seed_checkout({ workspace, baseline, temp_root: workspace }, body);
      expect(inside.ok ? '' : inside.reason).toContain('would be inside');
      const kept_out = await with_seed_checkout(
        { workspace, baseline, temp_root: elsewhere.workspace, keep_out: [elsewhere.workspace] },
        body,
      );
      expect(kept_out.ok ? '' : kept_out.reason).toContain('would be inside');
      expect(ran).toBe(false);
      expect(readdirSync(workspace).filter((name) => name.startsWith('volley-seed-'))).toEqual([]);
    } finally {
      elsewhere.cleanup();
      cleanup();
    }
  });
});

describe('the contract seat', () => {
  it('gets read-only tools on a checkout of the baseline, and cannot reach the build through them', async () => {
    const { workspace, baseline, cleanup } = built_workspace();
    try {
      const read: Record<string, string> = {};
      const engine = mock_engine(() =>
        drafts([EMPTY_LEDGER], async (opts) => {
          const tools = Object.fromEntries((opts.tools ?? []).map((tool: Tool) => [tool.name, tool]));
          read['names'] = Object.keys(tools).toSorted().join(',');
          const call = async (name: string, input: unknown): Promise<string> => {
            try {
              return String(await tools[name]?.execute(input, tool_ctx));
            } catch (err) {
              return `threw: ${err instanceof Error ? err.message : String(err)}`;
            }
          };
          read['seed'] = await call('read_file', { path: 'src/ledger.js' });
          read['build'] = await call('read_file', { path: 'src/balance_impl.js' });
          read['escape'] = await call('read_file', { path: join(workspace, 'src/balance_impl.js') });
          read['list'] = await call('list_files', {});
        }),
      );
      const outcome = await with_seed_checkout({ workspace, baseline }, (seed_root) =>
        contract_of(engine, local(workspace), seed_root, { goal: GOAL, caller: [] }),
      );
      expect(outcome).toMatchObject({ ok: true, value: { ok: true } });
      expect(read['names']).toBe('list_files,read_file,search_files');
      expect(read['seed']).toContain('export const postings = [];');
      expect(read['build']).not.toContain('42');
      expect(read['escape']).not.toContain('42');
      expect(read['list']).toContain('src/ledger.js');
      expect(read['list']).not.toContain('impl');
      const opts = engine.calls[0]?.opts;
      expect(opts?.provider_options).toBeUndefined();
      expect([opts?.max_steps, opts?.tool_error_policy]).toEqual([30, 'feed_back']);
      expect(opts?.schema).toBe(draft_schema);
    } finally {
      cleanup();
    }
  });

  it("holds the goal and the caller's items in its prompt, and no path of the build", async () => {
    const { workspace, baseline, cleanup } = built_workspace();
    try {
      const engine = mock_engine(() => drafts([EMPTY_LEDGER]));
      let seed = '';
      await with_seed_checkout({ workspace, baseline }, (seed_root) => {
        seed = seed_root;
        return contract_of(engine, local(workspace), seed_root, { goal: GOAL, caller: GIVEN });
      });
      expect(engine.calls).toHaveLength(1);
      const prompt = prompt_text(engine.calls[0]);
      expect(prompt).toContain(`GOAL\n----\n${GOAL}`);
      expect(prompt).toContain(print_items(GIVEN));
      expect(prompt).toContain('At most 10 items.');
      expect(prompt).toContain('README.md (');
      expect(prompt).toContain('src/ledger.js (28 bytes)');
      const system = String(engine.calls[0]?.opts.system);
      for (const text of [prompt, system]) {
        expect(text).not.toContain('balance_impl');
        expect(text).not.toContain('uncommitted_impl');
        expect(text).not.toContain(workspace);
        expect(text).not.toContain(seed);
      }
    } finally {
      cleanup();
    }
  });

  it("returns schema-valid items: the caller's first as they are, then the seat's, numbered on", async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const engine = mock_engine(() =>
        drafts([
          EMPTY_LEDGER,
          { kind: 'C', slug: 'Help Still Prints', text: '`node cli.js --help`\nexits 0 and lists `balance`.' },
        ]),
      );
      const outcome = await contract_of(engine, local(workspace), workspace, { goal: GOAL, caller: GIVEN });
      if (!outcome.ok) throw new Error(outcome.reason);
      const { contract, left_out, result } = outcome.value;
      expect(contract.items.slice(0, 2)).toEqual(GIVEN);
      expect(contract.items.slice(2)).toEqual([
        { id: 'S2', kind: 'S', source: 'contract', slug: EMPTY_LEDGER.slug, text: EMPTY_LEDGER.text },
        {
          id: 'C2',
          kind: 'C',
          source: 'contract',
          slug: 'help-still-prints',
          text: '`node cli.js --help` exits 0 and lists `balance`.',
        },
      ]);
      for (const item of contract.items) expect(contract_item_schema.safeParse(item).success).toBe(true);
      expect(parse_items(print_items(contract.items), 'caller')).toMatchObject({ ok: true });
      expect(contract.amendments).toEqual([]);
      expect(left_out).toEqual([]);
      expect(result?.cost?.total_usd).toBe(0.04);
    } finally {
      cleanup();
    }
  });

  it('only fills gaps: a draft that restates a caller item, or comes past the cap, is left out by name', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const restated: DraftedItem = {
        kind: 'S',
        slug: 'balance-prints-total',
        text: 'The balance command prints a different total.',
      };
      const second: DraftedItem = { kind: 'S', slug: 'bad-file-exits-two', text: '`node cli.js balance x` exits 2.' };
      const engine = mock_engine(() => drafts([restated, EMPTY_LEDGER, second]));
      const outcome = await contract_of(engine, local(workspace), workspace, { goal: GOAL, caller: GIVEN, cap: 3 });
      if (!outcome.ok) throw new Error(outcome.reason);
      expect(prompt_text(engine.calls[0])).toContain('At most 1 item.');
      expect(outcome.value.contract.items.map((item) => [item.id, item.source, item.text])).toEqual([
        ['S1', 'caller', GIVEN[0]?.text],
        ['C1', 'caller', GIVEN[1]?.text],
        ['S2', 'contract', EMPTY_LEDGER.text],
      ]);
      expect(outcome.value.left_out).toEqual([
        { item: restated, reason: "restates the caller's item (balance-prints-total)" },
        { item: second, reason: 'past the cap: the contract had room for 1 more' },
      ]);
    } finally {
      cleanup();
    }
  });

  it("makes no call when the caller's items fill the contract, and passes them through", async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const engine = mock_engine(() => drafts([EMPTY_LEDGER]));
      const outcome = await contract_of(engine, local(workspace), workspace, { goal: GOAL, caller: GIVEN, cap: 2 });
      expect(engine.calls).toHaveLength(0);
      expect(outcome).toEqual({
        ok: true,
        value: { contract: { items: GIVEN, amendments: [] }, left_out: [], result: null },
      });
    } finally {
      cleanup();
    }
  });

  it("keeps the caller's items alone when the seat finds no gap", async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const engine = mock_engine(() => drafts([]));
      const outcome = await contract_of(engine, local(workspace), workspace, { goal: GOAL, caller: GIVEN });
      expect(outcome).toMatchObject({ ok: true, value: { contract: { items: GIVEN }, left_out: [] } });
    } finally {
      cleanup();
    }
  });

  it("refuses, before any call, a caller's items that can't make a contract", async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const engine = mock_engine(() => drafts([EMPTY_LEDGER]));
      const outcome = await contract_of(engine, local(workspace), workspace, { goal: GOAL, caller: GIVEN, cap: 1 });
      expect(outcome).toEqual({
        ok: false,
        reason: 'a contract holds at most 1 items; refused: C1 (tests-stay-green)',
      });
      expect(engine.calls).toHaveLength(0);
    } finally {
      cleanup();
    }
  });

  it('refuses a contract with nothing in it, saying what was left out', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const nothing = await contract_of(mock_engine(() => drafts([])), local(workspace), workspace, {
        goal: GOAL,
        caller: [],
      });
      expect(nothing).toEqual({
        ok: false,
        reason: 'the contract seat drafted no item that could be kept and the caller gave none',
      });
      const unusable = await contract_of(
        mock_engine(() => drafts([{ kind: 'S', slug: 'says-nothing', text: ' ' }])),
        local(workspace),
        workspace,
        { goal: GOAL, caller: [] },
      );
      expect(unusable.ok ? '' : unusable.reason).toContain('(1 left out, the first: an item states something)');
    } finally {
      cleanup();
    }
  });

  it('lets a failed call propagate as the engine threw it', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const engine = mock_engine(() => ({ content: null, error: new Error('provider down') }));
      await expect(
        contract_of(engine, local(workspace), workspace, { goal: GOAL, caller: [] }),
      ).rejects.toThrow('provider down');
    } finally {
      cleanup();
    }
  });

  it("rides the critic's provider, model and effort, unless --contract-model names a model", async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const rides = local(workspace, { critic_effort: 'high' });
      expect(contract_model(rides)).toBe('qwen');
      const engine = mock_engine(() => drafts([EMPTY_LEDGER]));
      await contract_of(engine, rides, workspace, { goal: GOAL, caller: [] });
      const first = engine.calls[0]?.opts;
      expect([first?.provider, first?.model, first?.effort]).toEqual(['lmstudio', 'qwen', 'high']);

      const named = local(workspace, { contract_model: 'gemma' });
      expect(contract_model(named)).toBe('gemma');
      const second = mock_engine(() => drafts([EMPTY_LEDGER]));
      await contract_of(second, named, workspace, { goal: GOAL, caller: [] });
      expect([second.calls[0]?.opts.model, second.calls[0]?.opts.effort]).toEqual(['gemma', undefined]);
    } finally {
      cleanup();
    }
  });

  it('holds a claude_cli seat to scoped reads, with every write and Bash disallowed and no volley tool', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const engine = mock_engine(() => drafts([EMPTY_LEDGER]));
      const config = test_config({ workspace, critic_model: 'sonnet' });
      await contract_of(engine, config, workspace, { goal: GOAL, caller: [] });
      const opts = engine.calls[0]?.opts;
      expect(opts?.provider_options).toEqual({
        claude_cli: {
          allowed_tools: [...CONTRACT_ALLOWED_TOOLS],
          extra_args: ['--disallowedTools', CONTRACT_DISALLOWED_TOOLS, ...settings_args()],
        },
      });
      expect(opts?.tools).toBeUndefined();
      expect(opts?.max_steps).toBeUndefined();
      expect([opts?.provider, opts?.model]).toEqual(['claude_cli', 'sonnet']);
      expect(String(opts?.system)).toContain('Read the seed with Read, Grep and Glob');
    } finally {
      cleanup();
    }
  });

  it('composes its prompt from the seed it is given', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      write(workspace, 'cli.js', 'x');
      const prompt = contract_prompt(workspace, { goal: GOAL, caller: [], cap: 5 });
      expect(prompt).toContain('cli.js (1 bytes)');
      expect(prompt).toContain('At most 5 items.');
      expect(prompt).not.toContain(workspace);
    } finally {
      cleanup();
    }
  });
});
