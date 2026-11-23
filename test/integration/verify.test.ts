/**
 * `run_verify` (`volley verify`): the contract seat, the verifier and the
 * harness's tally, once, over a build already made, with no builder. A mock
 * engine answers both seats, told apart by the schema each call carries, and
 * shows that nothing else was asked of it; the check, the seed checkout, the
 * verifier's copy and the harness's re-runs are real, against a git
 * workspace.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolve_config } from '../../src/config.js';
import { draft_schema } from '../../src/contract/run.js';
import { make_contract, parse_items } from '../../src/contract/schema.js';
import {
  EXIT_BUDGET_EXHAUSTED,
  EXIT_CONFIG_ERROR,
  EXIT_CRITIC_ERROR,
  EXIT_SUCCESS,
  exit_code_for_error,
  exit_code_for_status,
} from '../../src/exit_codes.js';
import { run_verify } from '../../src/orchestrator.js';
import type { VerifyDeps } from '../../src/orchestrator.js';
import type { Contract, ResolvedConfig, RunResult, VolleyConfig } from '../../src/types.js';
import { report_schema } from '../../src/verifier/run.js';
import type { ReportOutput } from '../../src/verifier/run.js';
import type { DraftOutput } from '../../src/contract/run.js';
import { silent_renderer, temp_git_workspace } from '../helpers/harness.js';
import { mock_engine, prompt_text } from '../helpers/mock_engine.js';
import type { MockCall, MockEngine, MockReply } from '../helpers/mock_engine.js';

/** The test file's own state root (`test/setup.ts`). */
const STATE_HOME = process.env['XDG_STATE_HOME'] ?? '';

const GOAL = 'parse returns an empty list for empty input';

function git(repo: string, args: string[]): string {
  const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function write(repo: string, path: string, content: string): void {
  mkdirSync(join(repo, path, '..'), { recursive: true });
  writeFileSync(join(repo, path), content);
}

/** A repo whose base commit is the seed, a parser, and whose working tree is
 * the build: the parser handles empty input, and a file only the build has. */
function built_repo(): { workspace: string; base: string; cleanup: () => void } {
  const { workspace, cleanup } = temp_git_workspace();
  write(workspace, 'src/parse.mjs', 'export const parse = (s) => s.split(",");\n');
  git(workspace, ['add', '-A']);
  git(workspace, ['commit', '-q', '-m', 'seed']);
  const base = git(workspace, ['rev-parse', 'HEAD']);
  write(workspace, 'src/parse.mjs', 'export const parse = (s) => (s === "" ? [] : s.split(","));\n');
  write(workspace, 'src/only_in_build.mjs', 'export const empty = [];\n');
  git(workspace, ['add', '-A']);
  git(workspace, ['commit', '-q', '-m', 'build']);
  return { workspace, base, cleanup };
}

/** A verify's config: the seats on a local provider, its shell let run on
 * the host, as a verifier off `claude_cli` must be. */
function verify_config(workspace: string, raw: Partial<VolleyConfig> = {}, run_id?: string): ResolvedConfig {
  return resolve_config(
    {
      workspace,
      prompt: GOAL,
      check: 'test -f src/parse.mjs',
      critic_provider: 'lmstudio',
      critic_model: 'qwen',
      allow_unsandboxed_builder: true,
      ...raw,
    } as VolleyConfig,
    {
      mode: 'verify',
      env: { XDG_STATE_HOME: STATE_HOME },
      ...(run_id !== undefined ? { run_id } : {}),
    },
  );
}

const DRAFT: DraftOutput = {
  items: [
    { kind: 'S', slug: 'empty-input-empty-list', text: '`parse("")` returns an empty list.' },
    { kind: 'C', slug: 'parser-module-stays', text: '`src/parse.mjs` still exists.' },
  ],
};

const PASSES: ReportOutput = {
  results: [
    { item: 'S1', status: 'pass', command: 'grep -q \'s === ""\' src/parse.mjs', saw: 'The guard is there.' },
    { item: 'C1', status: 'pass', command: 'test -f src/parse.mjs', saw: 'The file is there.' },
  ],
  findings: [],
};

/** S1 fails, and its command fails in every clean copy: a confirmed fail. */
const FAILS: ReportOutput = {
  results: [
    { item: 'S1', status: 'fail', command: 'grep -q "never there" src/parse.mjs', saw: 'No such guard.' },
    { item: 'C1', status: 'pass', command: 'test -f src/parse.mjs', saw: 'The file is there.' },
  ],
  findings: [],
};

/** Which seat a call is, by the schema it carries; a call with none would be
 * a builder's. */
function seat_of(call: MockCall): 'contract' | 'verifier' | 'builder' | 'other' {
  if (call.opts.schema === undefined) return 'builder';
  if (call.opts.schema === draft_schema) return 'contract';
  if (call.opts.schema === report_schema) return 'verifier';
  return 'other';
}

/** An engine whose contract seat drafts `draft` and whose verifier reports
 * `report`. */
function seats(report: ReportOutput, draft: DraftOutput = DRAFT, contract_reply?: MockReply): MockEngine {
  return mock_engine((call) => {
    if (seat_of(call) === 'contract') return contract_reply ?? { content: draft, cost_usd: 0.01 };
    return { content: report, cost_usd: 0.02 };
  });
}

async function verify(
  config: ResolvedConfig,
  engine: MockEngine,
  deps: Partial<VerifyDeps> = {},
): Promise<RunResult> {
  return run_verify(config, {
    renderer: silent_renderer(),
    engine,
    install_signal_handlers: false,
    env: { ...process.env, VOLLEY_ALLOW_UNSANDBOXED_BUILDER: '1' },
    ...deps,
  });
}

function caught(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => null,
    (err: unknown) => err,
  );
}

function contract_of(markdown: string): Contract {
  const parsed = parse_items(markdown, 'caller');
  if (!parsed.ok) throw new Error(parsed.reason);
  const made = make_contract(parsed.value);
  if (!made.ok) throw new Error(made.reason);
  return made.value;
}

function read_json(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

describe('a verify of a build since --baseline', () => {
  it('calls the contract seat once and the verifier once, never a builder, and ends satisfied', async () => {
    const { workspace, base, cleanup } = built_repo();
    try {
      const engine = seats(PASSES);
      const result = await verify(verify_config(workspace, {}, 'verify-satisfied'), engine, { baseline: base });

      expect(engine.calls.map(seat_of)).toEqual(['contract', 'verifier']);
      expect(result).toMatchObject({ status: 'success', mode: 'verify', iterations_completed: 1 });
      expect(exit_code_for_status(result.status)).toBe(EXIT_SUCCESS);
      expect(result.verify).toMatchObject({
        status: 'satisfied',
        contract_source: 'drafted',
        items: [
          { id: 'S1', slug: 'empty-input-empty-list', status: 'pass' },
          { id: 'C1', slug: 'parser-module-stays', status: 'pass' },
        ],
        contract_cost_usd: 0.01,
        verifier_cost_usd: 0.02,
      });
      expect(result.total_cost_usd).toBeCloseTo(0.03);
      expect(result.builder_cost_usd).toBe(0);
    } finally {
      cleanup();
    }
  });

  it('shows the contract seat the seed and the verifier the build, and asks both the goal', async () => {
    const { workspace, base, cleanup } = built_repo();
    try {
      const engine = seats(PASSES);
      await verify(verify_config(workspace), engine, { baseline: base });

      const [contract, verifier] = engine.calls;
      if (contract === undefined || verifier === undefined) throw new Error('two calls expected');
      // The seed has no file the build added, so the contract seat can't see one.
      expect(prompt_text(contract)).toContain(GOAL);
      expect(prompt_text(contract)).toContain('src/parse.mjs');
      expect(prompt_text(contract)).not.toContain('only_in_build');
      expect(prompt_text(verifier)).toContain(GOAL);
      expect(prompt_text(verifier)).toContain('only_in_build');
      expect(prompt_text(verifier)).toContain('S1 (empty-input-empty-list)');
    } finally {
      cleanup();
    }
  });

  it('holds the contract, the verdict and one evidence file per item, and none in the workspace', async () => {
    const { workspace, base, cleanup } = built_repo();
    try {
      await verify(verify_config(workspace, {}, 'verify-archive'), seats(PASSES), { baseline: base });

      const dir = join(STATE_HOME, 'volley', 'verify-archive');
      for (const file of [
        'config.json',
        'summary.json',
        'trajectory.jsonl',
        'contract.md',
        'verdict.json',
        join('evidence', 'S1.json'),
        join('evidence', 'C1.json'),
        join('iterations', '001', 'check', 'check.log'),
      ]) {
        expect(existsSync(join(dir, file)), file).toBe(true);
      }
      expect(read_json(join(dir, 'config.json'))['mode']).toBe('verify');
      expect(read_json(join(dir, 'verdict.json'))['status']).toBe('satisfied');
      expect(read_json(join(dir, 'summary.json'))).toMatchObject({
        mode: 'verify',
        status: 'success',
        verify: { status: 'satisfied' },
        comparison: { builder_transport: null },
      });
      expect(readFileSync(join(dir, 'contract.md'), 'utf8')).toContain(
        '- **S1 (empty-input-empty-list)**: `parse("")` returns an empty list.',
      );
      expect(git(workspace, ['status', '--porcelain'])).toBe('');
    } finally {
      cleanup();
    }
  });
});

describe('a verify given --contract', () => {
  it('calls no contract seat, verifies against the items as given, and needs no baseline', async () => {
    const { workspace, cleanup } = built_repo();
    try {
      const engine = seats(PASSES);
      const contract = contract_of(
        [
          '# Contract',
          '',
          '- **S1 (empty-input-empty-list)**: `parse("")` returns an empty list.',
          '- **C1 (parser-module-stays)**: `src/parse.mjs` still exists.',
        ].join('\n'),
      );
      const result = await verify(verify_config(workspace), engine, { contract });

      expect(engine.calls.map(seat_of)).toEqual(['verifier']);
      expect(result.verify).toMatchObject({ status: 'satisfied', contract_source: 'given', contract_cost_usd: 0 });
    } finally {
      cleanup();
    }
  });
});

describe("a verify's outcome", () => {
  it('ends rejected, exit 2, on a confirmed fail, naming the item', async () => {
    const { workspace, base, cleanup } = built_repo();
    try {
      const result = await verify(verify_config(workspace), seats(FAILS), { baseline: base });
      expect(result).toMatchObject({ status: 'rejected', mode: 'verify' });
      expect(exit_code_for_status(result.status)).toBe(EXIT_BUDGET_EXHAUSTED);
      expect(result.verify).toMatchObject({
        status: 'failed',
        items: [{ id: 'S1', status: 'fail' }, { id: 'C1', status: 'pass' }],
        reasons: ['S1 (empty-input-empty-list) failed, reproduced'],
      });
    } finally {
      cleanup();
    }
  });

  it('ends success, exit 0, when a claimed fail does not reproduce, since only the harness confirms one', async () => {
    const { workspace, base, cleanup } = built_repo();
    try {
      const refuted: ReportOutput = {
        results: [
          { item: 'S1', status: 'fail', command: 'test -f src/parse.mjs', saw: 'Claimed a failure.' },
          { item: 'C1', status: 'pass', command: 'test -f src/parse.mjs', saw: 'The file is there.' },
        ],
        findings: [],
      };
      const result = await verify(verify_config(workspace), seats(refuted), { baseline: base });
      expect(result.status).toBe('success');
      expect(result.verify).toMatchObject({ status: 'satisfied_unverified', unverified: ['S1'] });
    } finally {
      cleanup();
    }
  });

  it('ends rejected when the gate is red, whatever the verifier says', async () => {
    const { workspace, base, cleanup } = built_repo();
    try {
      const config = verify_config(workspace, { check: 'test -f src/missing.mjs' });
      const result = await verify(config, seats(PASSES), { baseline: base });
      expect(result.status).toBe('rejected');
      expect(result.verify?.reasons).toEqual(['the gate is red']);
    } finally {
      cleanup();
    }
  });

  it('exits 6 when the contract seat fails, as a critic seat does', async () => {
    const { workspace, base, cleanup } = built_repo();
    try {
      const engine = seats(PASSES, DRAFT, { content: '', error: new Error('contract down') });
      const err = await caught(verify(verify_config(workspace, {}, 'contract-dies'), engine, { baseline: base }));
      expect(exit_code_for_error(err)).toBe(EXIT_CRITIC_ERROR);
      expect(engine.calls.map(seat_of)).toEqual(['contract']);
      expect(read_json(join(STATE_HOME, 'volley', 'contract-dies', 'summary.json'))['status']).toBe('error');
    } finally {
      cleanup();
    }
  });
});

describe('a verify that cannot start', () => {
  it('refuses no --baseline and no --contract, and a bad --baseline, before any state is written', async () => {
    const { workspace, cleanup } = built_repo();
    try {
      const none = await caught(verify(verify_config(workspace, {}, 'no-baseline'), seats(PASSES)));
      expect(exit_code_for_error(none)).toBe(EXIT_CONFIG_ERROR);
      expect((none as Error).message).toContain('volley verify needs --baseline');
      const bad = await caught(
        verify(verify_config(workspace, {}, 'bad-baseline'), seats(PASSES), { baseline: 'no-such-rev' }),
      );
      expect((bad as Error).message).toBe(`--baseline names no commit in ${workspace}: no-such-rev`);
      expect(existsSync(join(STATE_HOME, 'volley', 'no-baseline'))).toBe(false);
      expect(existsSync(join(STATE_HOME, 'volley', 'bad-baseline'))).toBe(false);
    } finally {
      cleanup();
    }
  });

  it('refuses a config resolved as a critique, and builder settings by name', async () => {
    const { workspace, cleanup } = built_repo();
    try {
      const critique = resolve_config(
        { workspace, criteria: 'c', check: 'none' } as VolleyConfig,
        { mode: 'critique', env: { XDG_STATE_HOME: STATE_HOME } },
      );
      await expect(verify(critique, seats(PASSES), { baseline: 'HEAD' })).rejects.toThrow(
        "run_verify needs a config resolved with mode 'verify'",
      );
      expect(() => verify_config(workspace, { builder_model: 'opus' })).toThrow(
        'volley verify refuses --builder-model (builder_model): a verify runs no builder and no loop',
      );
      expect(() => verify_config(workspace, { criteria: 'c' })).toThrow(
        'volley verify refuses --criteria (criteria): a verify judges by its contract, and runs no critic',
      );
    } finally {
      cleanup();
    }
  });

  it('refuses a verifier off claude_cli that nothing contains', () => {
    const { workspace, cleanup } = built_repo();
    try {
      expect(() =>
        resolve_config(
          { workspace, prompt: GOAL, critic_provider: 'lmstudio', critic_model: 'qwen' } as VolleyConfig,
          { mode: 'verify', env: { XDG_STATE_HOME: STATE_HOME } },
        ),
      ).toThrow("a verifier on 'lmstudio' runs the builder's code with a shell of its own");
    } finally {
      cleanup();
    }
  });
});
