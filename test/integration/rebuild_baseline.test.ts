/**
 * A full run given the revision its task began from (`OrchestratorDeps.baseline`),
 * in a worktree that already holds a committed first attempt: the case a
 * send-back makes, where volley used to take the worktree as its seed and
 * report every item the first attempt met as `cannot_verify` (item 8 of
 * `research/specs/volley-spec-runciter-0.5.1.md`). A mock engine answers
 * every seat and shows what each was handed; the seed checkout, the tester's
 * seed check, the verifier's copy and the harness's re-runs are real, against
 * a git workspace with an install that git doesn't track.
 *
 * With a baseline the build root is past, the contract seat and the tester
 * read a checkout of it with the install linked in, a `pass` is checked
 * against it, and the change set is measured from it. With none given, or one
 * the build root isn't past, every seed is the one it was.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EXIT_CONFIG_ERROR, exit_code_for_error } from '../../src/exit_codes.js';
import { run_volley } from '../../src/orchestrator.js';
import type { OrchestratorDeps } from '../../src/orchestrator.js';
import type { TestsOutput } from '../../src/tester/run.js';
import type { ReportOutput } from '../../src/verifier/run.js';
import type { ChangeSet, RedFirstRecord, ResolvedConfig, RunResult } from '../../src/types.js';
import { iteration_dir, run_state_dir } from '../../src/workspace.js';
import { silent_renderer, temp_git_workspace, test_config } from '../helpers/harness.js';
import { mock_engine, prompt_text } from '../helpers/mock_engine.js';
import type { MockCall, MockEngine, MockReply } from '../helpers/mock_engine.js';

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

const SEED_TALLY = "export function count_words(text) {\n  throw new Error('not implemented');\n}\n";
const BUILT_TALLY = 'export function count_words(text) {\n  return (text.match(/[A-Za-z]+/g) ?? []).length;\n}\n';

/** Exits 0 only when the build's `count_words` counts two words: it throws
 * on the base, and passes on the first attempt. */
const COUNTS_TWO = `node --input-type=module -e "import { count_words } from './src/tally.js'; process.exit(count_words('hello world') === 2 ? 0 : 1)"`;
/** Exits 0 only where the install is: the untracked `node_modules`. */
const INSTALL_THERE = 'test -f node_modules/dep/marker.txt';

/** The first attempt's own kept test, which the first run left behind. */
const FIRST_TEST = 'test/first_attempt.test.sh';
const NEW_TEST = 'test/counts.test.sh';
const GUARD_TEST = 'test/install.test.sh';

type Seat = 'contract' | 'tester' | 'builder' | 'review' | 'verifier';

function seat_of(call: MockCall): Seat {
  const system = typeof call.opts.system === 'string' ? call.opts.system : '';
  if (system.startsWith('You are the contract writer')) return 'contract';
  if (system.startsWith('You are the tester')) return 'tester';
  if (system.startsWith('You are the verifier')) return 'verifier';
  if (system.startsWith('You are the reviewer')) return 'review';
  return 'builder';
}

type Fixture = {
  workspace: string;
  /** The commit the task began from: the seed, with no `count_words`. */
  base: string;
  /** The first attempt's commit, which is the worktree's HEAD. */
  head: string;
  config: ResolvedConfig;
  cleanup: () => void;
};

/** A worktree after a send-back: the base commit holds a stub, an install git
 * ignores sits beside it, and a first attempt that meets the goal is
 * committed on top with the test its run kept. */
function fixture(overrides: Partial<ResolvedConfig> = {}): Fixture {
  const made = temp_git_workspace();
  write(made.workspace, '.gitignore', 'node_modules/\n');
  write(made.workspace, 'README.md', 'the seed\n');
  write(made.workspace, 'src/tally.js', SEED_TALLY);
  git(made.workspace, ['add', '-A']);
  git(made.workspace, ['commit', '-q', '-m', 'seed']);
  const base = git(made.workspace, ['rev-parse', 'HEAD']);
  write(made.workspace, 'node_modules/dep/marker.txt', 'installed\n');
  write(made.workspace, 'src/tally.js', BUILT_TALLY);
  write(made.workspace, FIRST_TEST, `${COUNTS_TWO}\n`);
  git(made.workspace, ['add', '-A']);
  git(made.workspace, ['commit', '-q', '-m', 'first attempt']);
  const head = git(made.workspace, ['rev-parse', 'HEAD']);
  const state_dir = realpathSync(mkdtempSync(join(tmpdir(), 'volley-rebuild-state-')));
  const config = test_config({
    workspace: made.workspace,
    state_dir,
    prompt: 'write count_words',
    criteria: '',
    verify: 'always',
    critic_preset: 'none',
    critic_provider: 'lmstudio',
    critic_model: 'qwen',
    allow_unsandboxed_builder: true,
    // Green on the base and on the first attempt, so the seed gate goes on.
    check: 'test -f README.md',
    check_resolved: 'command',
    max_iterations: 1,
    ...overrides,
  });
  mkdirSync(run_state_dir(config), { recursive: true });
  return {
    workspace: made.workspace,
    base,
    head,
    config,
    cleanup: () => {
      rmSync(state_dir, { recursive: true, force: true });
      made.cleanup();
    },
  };
}

function contract_reply(): MockReply {
  return {
    content: {
      items: [
        { kind: 'S', slug: 'counts-two', text: "count_words('hello world') returns 2." },
        { kind: 'C', slug: 'install-kept', text: 'The installed dependency is still there.' },
      ],
    },
    cost_usd: 0.01,
  };
}

/** What a seat read through its own tools, kept for the test to look at. */
type Seen = { tally: string | null; readme: string | null };

async function look(seen: Seen, opts: MockCall['opts']): Promise<void> {
  const read = (opts.tools ?? []).find((tool) => tool.name === 'read_file');
  if (read === undefined) return;
  seen.tally = JSON.stringify(await read.execute({ path: 'src/tally.js' }, tool_ctx));
  seen.readme = JSON.stringify(await read.execute({ path: 'README.md' }, tool_ctx));
}

/** The tester: a test for S1 that needs `count_words`, and a guard for C1
 * that needs the install. `s1_path` is where S1's test goes. */
function tester_reply(seen: Seen, s1_path = NEW_TEST): MockReply {
  let content: TestsOutput = { tests: [], untested: [] };
  return {
    get content() {
      return content;
    },
    cost_usd: 0.02,
    effect: async (opts) => {
      await look(seen, opts);
      const tools = Object.fromEntries((opts.tools ?? []).map((tool) => [tool.name, tool]));
      await tools['write_file']?.execute({ path: s1_path, content: `# the rebuild's own\n${COUNTS_TWO}\n` }, tool_ctx);
      await tools['write_file']?.execute({ path: GUARD_TEST, content: `${INSTALL_THERE}\n` }, tool_ctx);
      content = {
        tests: [
          { item: 'S1', files: [s1_path], command: `sh ${s1_path}`, checks: 'count_words on two words' },
          { item: 'C1', files: [GUARD_TEST], command: `sh ${GUARD_TEST}`, checks: 'the install' },
        ],
        untested: [],
      };
    },
  };
}

function report(): ReportOutput {
  return {
    results: [
      { item: 'S1', status: 'pass', command: COUNTS_TWO, saw: 'exit 0' },
      { item: 'C1', status: 'pass', command: INSTALL_THERE, saw: 'the marker is there' },
    ],
    findings: [],
  };
}

type Run = { result: RunResult; engine: MockEngine; contract: Seen; tester: Seen; warned: string[] };

/** One full run whose builder changes nothing: the first attempt is the
 * build. */
async function run(f: Fixture, deps: Partial<OrchestratorDeps> = {}, s1_path = NEW_TEST): Promise<Run> {
  const contract: Seen = { tally: null, readme: null };
  const tester: Seen = { tally: null, readme: null };
  const warned: string[] = [];
  const engine = mock_engine((call) => {
    const seat = seat_of(call);
    if (seat === 'contract') {
      return {
        ...contract_reply(),
        effect: (opts) => look(contract, opts),
      };
    }
    if (seat === 'tester') return tester_reply(tester, s1_path);
    if (seat === 'review') return { content: { leads: [] }, cost_usd: 0.005 };
    if (seat === 'verifier') return { content: report(), cost_usd: 0.03 };
    return { content: 'nothing left to do', cost_usd: 0.1 };
  });
  const quiet = silent_renderer();
  const renderer = {
    ...quiet,
    warn: (message: string) => {
      warned.push(message);
      quiet.warn(message);
    },
  };
  const result = await run_volley(f.config, { renderer, engine, install_signal_handlers: false, ...deps }, null);
  return { result, engine, contract, tester, warned };
}

function read_json<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

function red_first(f: Fixture): RedFirstRecord {
  return read_json<RedFirstRecord>(join(run_state_dir(f.config), 'tests', 'red_first.json'));
}

function change_set(f: Fixture): ChangeSet {
  return read_json<{ changes: ChangeSet }>(join(iteration_dir(f.config, 1), 'summary.json')).changes;
}

function call_of(engine: MockEngine, seat: Seat): MockCall | undefined {
  return engine.calls.find((call) => seat_of(call) === seat);
}

function item_statuses(result: RunResult): Array<[string, string]> {
  return (result.verify?.items ?? []).map((item) => [item.id, item.status]);
}

describe('a full run given a baseline its worktree is past', () => {
  it('seeds the contract seat and the tester from a checkout of the baseline, with the install linked in', async () => {
    const f = fixture();
    try {
      const { result, engine, contract, tester } = await run(f, { baseline: f.base });

      // The contract seat's inventory and its reads are the base's: no first
      // attempt, and no test the first run kept.
      const contract_prompt = prompt_text(call_of(engine, 'contract'));
      expect(contract_prompt).toContain('src/tally.js');
      expect(contract_prompt).not.toContain(FIRST_TEST);
      expect(contract.tally).toContain('not implemented');
      // So are the tester's, in its copy of that checkout.
      expect(prompt_text(call_of(engine, 'tester'))).not.toContain(FIRST_TEST);
      expect(tester.tally).toContain('not implemented');

      // The seed check ran on the base: S1's test fails there for want of the
      // build, where on the worktree it would pass and be rejected. C1's
      // guard needs the install, and passed, so the install was linked in.
      const record = red_first(f);
      expect(record.rejected).toEqual([]);
      const by_item = Object.fromEntries(record.accepted.map((test) => [test.item, test]));
      expect(by_item['S1']?.seen_to_fail).toBe(true);
      expect(by_item['S1']?.seed).toMatchObject({ kind: 'exited', exit_code: 1 });
      expect(by_item['C1']?.seen_to_fail).toBe(false);
      expect(by_item['C1']?.seed).toMatchObject({ kind: 'exited', exit_code: 0 });
      // Both were placed beside the first attempt's own test, which stays.
      expect(result.tester_files).toEqual([NEW_TEST, GUARD_TEST].toSorted());
      expect(readFileSync(join(f.workspace, FIRST_TEST), 'utf8')).toBe(`${COUNTS_TWO}\n`);

      // Nothing was committed, and the worktree's tracked files are as they were.
      expect(git(f.workspace, ['status', '--porcelain', '--untracked-files=no'])).toBe('');
      expect(git(f.workspace, ['rev-parse', 'HEAD'])).toBe(f.head);
    } finally {
      f.cleanup();
    }
  });

  it('reports the items the first attempt meets as passed, not cannot_verify', async () => {
    const f = fixture();
    try {
      const { result } = await run(f, { baseline: f.base });

      expect(result.status).toBe('satisfied');
      expect(item_statuses(result)).toEqual([
        ['S1', 'pass'],
        ['C1', 'pass'],
      ]);
      expect(result.verify?.unverified).toEqual([]);
      // S1's command was tried on the base, where it fails, so it needs the build.
      const s1 = read_json<Record<string, unknown>>(join(run_state_dir(f.config), 'evidence', 'S1.json'));
      expect(s1['check']).toMatchObject({ outcome: 'reproduced', on_seed: { kind: 'exited', exit_code: 1 } });
    } finally {
      f.cleanup();
    }
  });

  it("measures the change set from the baseline, so it holds the first attempt", async () => {
    const f = fixture();
    try {
      await run(f, { baseline: f.base });

      const changes = change_set(f);
      expect(changes.baseline).toBe(f.base);
      const paths = changes.files.map((file) => file.path);
      expect(paths).toContain('src/tally.js');
      expect(paths).toContain(FIRST_TEST);
      // The first attempt's kept test is a build file here, and a gate edit
      // as any test the build adds is (D21 (change-set-is-the-tasks)).
      expect(changes.gate_edits).toContain(FIRST_TEST);
      // This run's own tests are still the tester's, not the build's.
      expect(changes.gate_edits).not.toContain(NEW_TEST);
    } finally {
      f.cleanup();
    }
  });

  it('takes the baseline for a worktree at that commit with a tracked file changed', async () => {
    const f = fixture();
    try {
      // An uncommitted second edit on top of the first attempt, judged from HEAD.
      write(f.workspace, 'README.md', 'the seed, edited\n');
      const { contract, tester } = await run(f, { baseline: f.head });

      // The seats read the checkout: the README as committed, not as edited.
      expect(contract.readme).toContain('the seed');
      expect(contract.readme).not.toContain('edited');
      expect(tester.readme).not.toContain('edited');
      // The change is what differs from that commit: the edit, and nothing
      // the commit already held.
      const paths = change_set(f).files.map((file) => file.path);
      expect(paths).toContain('README.md');
      expect(paths).not.toContain('src/tally.js');
    } finally {
      f.cleanup();
    }
  });

  it('stands a test down as untested when its path is taken, names it, and goes on', async () => {
    const f = fixture();
    try {
      // The tester, writing against the base, picks the path the first
      // attempt's kept test already holds (D16 (taken-path-stands-down)).
      const { result, warned } = await run(f, { baseline: f.base }, FIRST_TEST);

      expect(result.status).toBe('satisfied');
      const record = red_first(f);
      expect(record.accepted.map((test) => test.item)).toEqual(['C1']);
      expect(record.untested).toEqual([
        { item: 'S1', reason: expect.stringContaining(`${FIRST_TEST} is already in the build root with other content`) },
      ]);
      expect(warned.some((line) => line.includes('the test for S1 was stood down') && line.includes(FIRST_TEST))).toBe(true);
      // The first attempt's file is as it was, and is not listed as this run's.
      expect(readFileSync(join(f.workspace, FIRST_TEST), 'utf8')).toBe(`${COUNTS_TWO}\n`);
      expect(result.tester_files).toEqual([GUARD_TEST]);
      // The verifier still judged the item.
      expect(item_statuses(result)).toContainEqual(['S1', 'pass']);
    } finally {
      f.cleanup();
    }
  });

  it('refuses a baseline that names no commit, before any state is written', async () => {
    const f = fixture();
    try {
      rmSync(run_state_dir(f.config), { recursive: true, force: true });
      const failed = await run(f, { baseline: 'no-such-revision' }).then(
        () => null,
        (err: unknown) => err,
      );
      expect(failed).not.toBeNull();
      expect(exit_code_for_error(failed)).toBe(EXIT_CONFIG_ERROR);
      expect(String((failed as Error).message)).toContain('no-such-revision');
      expect(existsSync(run_state_dir(f.config))).toBe(false);
    } finally {
      f.cleanup();
    }
  });
});

describe('a full run with no baseline, or one its worktree is not past', () => {
  /** What every seed was before a baseline could be given: the live tree for
   * the contract seat and the tester, HEAD for the verifier's seed and the
   * change set. */
  function expect_todays_seeds(f: Fixture, ran: Run): void {
    const { result, engine, contract, tester } = ran;
    // The contract seat and the tester read a copy of the worktree, first
    // attempt included.
    expect(prompt_text(call_of(engine, 'contract'))).toContain(FIRST_TEST);
    expect(contract.tally).toContain('[A-Za-z]');
    expect(tester.tally).toContain('[A-Za-z]');
    expect(contract.readme).toContain('the seed');
    // S1's test passes on that seed, so it is rejected as nothing new.
    const record = red_first(f);
    expect(record.rejected.map((test) => [test.item, test.rejected])).toEqual([['S1', 'nothing_new']]);
    // And its pass exits 0 on the verifier's seed too: not verified.
    expect(item_statuses(result)).toEqual([
      ['S1', 'cannot_verify'],
      ['C1', 'pass'],
    ]);
    expect(result.status).toBe('satisfied_unverified');
    // The change set is measured from HEAD, and holds no first attempt.
    const changes = change_set(f);
    expect(changes.baseline).toBe(f.head);
    expect(changes.files.map((file) => file.path)).not.toContain('src/tally.js');
  }

  it('leaves every seed what it was with none given', async () => {
    const f = fixture();
    try {
      expect_todays_seeds(f, await run(f));
    } finally {
      f.cleanup();
    }
  });

  it('leaves every seed what it was when the worktree is at the baseline, clean', async () => {
    const f = fixture();
    try {
      // Untracked files alone don't put a worktree past its baseline.
      write(f.workspace, 'notes.txt', 'untracked\n');
      expect_todays_seeds(f, await run(f, { baseline: f.head }));
    } finally {
      f.cleanup();
    }
  });

  it('ignores a baseline on a run without --verify always, even one that names no commit', async () => {
    const f = fixture();
    // Without the flag the config carries no `verify` at all.
    delete f.config.verify;
    try {
      const { result, engine } = await run(f, { baseline: 'no-such-revision' });
      expect(engine.calls.map(seat_of)).toEqual(['builder']);
      expect(result.status).toBe('success');
    } finally {
      f.cleanup();
    }
  });
});
