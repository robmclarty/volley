/**
 * The hidden share of a run's red-first tests: a third of the accepted tests,
 * by default, never enter the workspace, and run only in a throwaway copy of
 * the build once its gate is green
 * (`research/specs/volley-spec-v4.md`, part 2; D19 (hidden-third) in
 * `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/`).
 * A seat that can see a hidden check can build to it, and it stops measuring
 * (keyframes C12 (hidden-holdout)); once the visible tests are green, a low
 * hidden count is the sign of code shaped to the tests it saw (D46
 * (first-green-hidden)). Of a failed hidden test the next builder hears its
 * item's id and text, and nothing else: not its path, its body or its
 * output.
 *
 * - **Which are hidden.** The share rounds down, with at least one hidden
 *   once three or more are accepted, and the tests are ranked by a hash of a
 *   seed and each item's id, so the same seed hides the same tests on a
 *   resume (D44 (share-rounds-down)). The seed is in the archive.
 * - **Where they are.** Their files are kept under the run's state
 *   directory (`tests/hidden/`, listed in `tests/hidden.json`), each written
 *   by rename (D14 (atomic-verdict-writes)) and read back by hash. A
 *   `claude_cli` builder's session can't read the state root (D42
 *   (host-builder-sandboxed)), and the copies they run in sit under it too,
 *   not in the per-user temporary directory that sandbox reads freely
 *   (`spike-01-hidden-test-home.md`).
 * - **How they run.** Each alone, in a fresh copy of the build root with its
 *   files written over whatever the build left at their paths, with the
 *   check's environment and no model call. Exit 0 passes; anything else
 *   fails it, the build's fault as far as the harness can tell, a test whose
 *   files the build kept from being written included. A copy that can't be
 *   made, or a hidden file whose copy no longer matches its hash, is the
 *   harness's failure, and throws.
 *
 * Under `volley acp` a person stands where the container would, so each
 * hidden test asks before it runs, on a prompt that names its item's id and
 * nothing of its command, path or files (D62 (hidden-test-asks-by-id)); one
 * they reject never ran, and fails as a test that couldn't start. Its copy
 * is made in a root of its own beside the state root
 * (`hidden_copies_root`), which every other command of the run is denied,
 * and the test itself starts with the state root out of reach (D61
 * (hidden-copies-own-root)): under the state root's deny it couldn't read
 * its own working directory.
 *
 * The commands run the builder's code, with the reach the check has. That is
 * the holdout's trust, and it is what keeps this module out of reach of a
 * seat, not out of reach of the builder's code at the moment it runs.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { run_in_copy, with_build_copy } from './build_copy.js';
import type { CommandLaunch, CopyRun } from './build_copy.js';
import { clear_way } from './changes.js';
import type {
  AcceptedTest,
  ContractItem,
  HiddenOutcome,
  HiddenRun,
  HiddenShare,
  HiddenTest,
  LockedFile,
} from './types.js';
import { keep_in_run, write_atomic } from './workspace.js';
import { contain } from './workspace_tools.js';

/** The share hidden when `--hidden-share` isn't set (D19 (hidden-third)). */
export const DEFAULT_HIDDEN_SHARE = 1 / 3;

/** The hidden share's record, under the run's state directory. */
export const HIDDEN_FILE = join('tests', 'hidden.json');

/** Where the hidden files are kept, under the run's state directory. */
const HIDDEN_DIR = join('tests', 'hidden');

/** The suffix a kept file takes, so nothing that runs `*.test.*` under the
 * state directory runs it, as the lock's copies take it. */
const ARCHIVED_SUFFIX = '.archived';

/** Where the hidden runs' private directories go, under the state root, so
 * the builder's sandbox keeps them out of reach with the rest of it. */
export const HIDDEN_RUNS_DIR = '.hidden-runs';

/** What the root of the hidden copies under `volley acp` adds to the state
 * root's name. */
const HIDDEN_COPIES_SUFFIX = '-hidden-runs';

/** Where a hidden test's copies are made under `volley acp`: a directory
 * beside the state root, named after it, so it is outside the state root,
 * which a hidden test is denied there, and one path every other command can
 * be denied (D61 (hidden-copies-own-root)). */
export function hidden_copies_root(state_root: string): string {
  return join(dirname(state_root), `${basename(state_root)}${HIDDEN_COPIES_SUFFIX}`);
}

/** What a rejected hidden test's record says in place of its output. */
const REJECTED_WHEN_ASKED = 'it asked to run and was rejected';

/** The prefix of a hidden run's private directory, so a leftover says whose
 * it was. */
const COPY_PREFIX = 'volley-hidden-';

/** How long one hidden test may run before it is stopped and fails, as long
 * as a test on the seed may. */
const HIDDEN_TIMEOUT_MS = 5 * 60_000;

/** The most of a run's output the archive keeps: its tail. */
const OUTPUT_TAIL_CHARS = 4_000;

/** Floating-point slack for a share that should land on a whole count
 * (`6 * (1 / 3)`). */
const EPSILON = 1e-9;

/**
 * How many of `accepted` tests are hidden at `share`: rounded down, with at
 * least one once three or more are accepted and the share is above 0, and
 * never more than there are (D44 (share-rounds-down)).
 */
export function hidden_count(accepted: number, share: number): number {
  if (accepted <= 0 || share <= 0) return 0;
  const rounded = Math.floor(accepted * share + EPSILON);
  const floor = accepted >= 3 ? 1 : 0;
  return Math.min(accepted, Math.max(rounded, floor));
}

/** A fresh seed for the choice, recorded with it. */
export function new_hidden_seed(): string {
  return randomBytes(8).toString('hex');
}

function rank(seed: string, item: string): string {
  return createHash('sha256').update(`${seed}\n${item}`).digest('hex');
}

/**
 * Split the accepted tests into the visible and the hidden at `share`: the
 * tests whose hash of the seed and their item's id ranks lowest are hidden,
 * so the same seed always hides the same items. Both lists keep the order
 * the tests came in.
 */
export function split_hidden<T extends { item: string }>(
  tests: readonly T[],
  share: number,
  seed: string,
): { visible: T[]; hidden: T[] } {
  const count = hidden_count(tests.length, share);
  const chosen = new Set(
    tests
      .map((test) => ({ item: test.item, key: rank(seed, test.item) }))
      .toSorted((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .slice(0, count)
      .map((ranked) => ranked.item),
  );
  return {
    visible: tests.filter((test) => !chosen.has(test.item)),
    hidden: tests.filter((test) => chosen.has(test.item)),
  };
}

function sha256(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

/**
 * Keep the hidden tests under the run's state directory: each file at
 * `tests/hidden/<its path>.archived`, and `tests/hidden.json` naming the
 * share, the seed and each test's item, command and files by hash, all
 * written by rename. Each test carries its item's text, the one thing of it
 * a builder may hear. A path that would land outside the folder throws.
 */
export function hide_tests(
  run_dir: string,
  hidden: readonly AcceptedTest[],
  items: readonly ContractItem[],
  choice: { share: number; seed: string },
): HiddenShare {
  const text_of = new Map(items.map((item) => [item.id, item.text]));
  const tests = hidden.map((test): HiddenTest => {
    const files = test.files.map((file): LockedFile => {
      const copy = join(HIDDEN_DIR, `${file.path}${ARCHIVED_SUFFIX}`);
      keep_in_run(
        run_dir,
        HIDDEN_DIR,
        copy,
        file.content,
        `the test for ${test.item} can't be hidden: ${file.path} leaves the build root`,
      );
      return { item: test.item, path: file.path, sha256: sha256(file.content), copy };
    });
    return { item: test.item, text: text_of.get(test.item) ?? '', command: test.command, files };
  });
  mkdirSync(join(run_dir, 'tests'), { recursive: true });
  write_atomic(
    join(run_dir, HIDDEN_FILE),
    `${JSON.stringify({ share: choice.share, seed: choice.seed, tests }, null, 2)}\n`,
  );
  return { share: choice.share, seed: choice.seed, tests, archive: HIDDEN_FILE };
}

/** A hidden file's content, read back from its kept copy and held to its
 * hash. A copy that's gone or changed means the hidden test can't be
 * trusted to be the one the seed check accepted, and throws. */
function kept_content(run_dir: string, file: LockedFile): Buffer {
  let content: Buffer;
  try {
    content = readFileSync(contain(run_dir, file.copy));
  } catch {
    throw new Error(`the hidden copy of ${file.path} is gone from the run folder, so the test for ${file.item} can't run`);
  }
  if (sha256(content) !== file.sha256) {
    throw new Error(`the hidden copy of ${file.path} no longer matches its hash, so the test for ${file.item} can't run`);
  }
  return content;
}

/** A hidden test's files, each read back from its kept copy and held to its
 * hash, as a run of it takes them: the host half's run (D57
 * (fallback-on-a-mac)) hands them to the container it runs the test in. */
export function kept_hidden_files(run_dir: string, test: HiddenTest): Array<{ path: string; content: Buffer }> {
  return test.files.map((file) => ({ path: file.path, content: kept_content(run_dir, file) }));
}

/** Write a hidden test's files into the copy, over whatever the build left
 * at their paths or in their way. */
export function write_hidden_files(copy_root: string, files: ReadonlyArray<{ path: string; content: Buffer }>): void {
  for (const file of files) {
    const target = contain(copy_root, file.path);
    clear_way(copy_root, relative(copy_root, target));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file.content, { flag: 'wx' });
  }
}

export type HiddenRunOptions = {
  /** The build to copy, which is never written. */
  build_root: string;
  linked_modules: string | null;
  /** Where a copy must not be: the workspace and the run's own folder. */
  keep_out: string[];
  /** Roots no git state is taken from, though the copies sit in one: the
   * run's denied roots, the state root among them (`CopyOptions.no_git_from`). */
  no_git_from?: string[];
  /** The run's state directory, where the hidden files are kept. */
  run_dir: string;
  /** Where each copy's private directory is made: under the state root, or
   * under `volley acp` in the root beside it (`hidden_copies_root`). */
  temp_root: string;
  /** The whole environment each command runs with: the check's. */
  env: Readonly<Record<string, string>>;
  abort: AbortSignal;
  timeout_ms?: number;
  /** Asked before each test runs, with its item's id and nothing else of
   * it, as `volley acp` asks a person. Anything short of a yes keeps the
   * test from running, and it fails as one that couldn't start. Absent, no
   * test asks. */
  allow?: (item: string) => Promise<boolean>;
  /** Starts each test's command confined, the state root out of reach and
   * its own copy in it. Absent, it starts as it always has. */
  confine?: CommandLaunch;
};

/** One hidden test's run, with what it printed, for the archive alone. */
export type HiddenTestRun = HiddenOutcome & { command: string; output: string };

function tail(text: string): string {
  return text.length <= OUTPUT_TAIL_CHARS ? text : text.slice(text.length - OUTPUT_TAIL_CHARS);
}

export function outcome_of(test: Pick<HiddenTest, 'item' | 'command'>, run: CopyRun): HiddenTestRun {
  const base = { item: test.item, command: test.command, duration_ms: run.duration_ms };
  switch (run.kind) {
    case 'exited':
      return {
        ...base,
        passed: run.exit_code === 0,
        ended: 'exited',
        exit_code: run.exit_code,
        output: tail(`${run.stdout}${run.stderr}`),
      };
    case 'timed_out':
      return { ...base, passed: false, ended: 'timed_out', exit_code: null, output: '' };
    case 'not_started':
      return { ...base, passed: false, ended: 'not_started', exit_code: null, output: run.error };
  }
}

/**
 * Run each hidden test alone over a fresh copy of the build root, its files
 * written in, in the order the tests were kept. Nothing reaches the build.
 * A copy that can't be made throws, naming why, as does a kept file that is
 * gone or changed; nothing the commands do throws.
 */
export async function run_hidden(share: HiddenShare, options: HiddenRunOptions): Promise<HiddenTestRun[]> {
  const timeout_ms = options.timeout_ms ?? HIDDEN_TIMEOUT_MS;
  mkdirSync(options.temp_root, { recursive: true });
  const runs: HiddenTestRun[] = [];
  for (const test of share.tests) {
    if (options.allow !== undefined && !(await options.allow(test.item))) {
      runs.push(outcome_of(test, { kind: 'not_started', error: REJECTED_WHEN_ASKED, duration_ms: 0 }));
      continue;
    }
    const files = kept_hidden_files(options.run_dir, test);
    const ran = await with_build_copy(
      {
        build_root: options.build_root,
        linked_modules: options.linked_modules,
        keep_out: options.keep_out,
        ...(options.no_git_from !== undefined ? { no_git_from: options.no_git_from } : {}),
        prefix: COPY_PREFIX,
        temp_root: options.temp_root,
      },
      async (copy): Promise<HiddenTestRun> => {
        try {
          write_hidden_files(copy.root, files);
        } catch (err) {
          const error = `its files could not be written over the build: ${err instanceof Error ? err.message : String(err)}`;
          return outcome_of(test, { kind: 'not_started', error, duration_ms: 0 });
        }
        const run = await run_in_copy({
          command: test.command,
          cwd: copy.root,
          env: options.env,
          abort: options.abort,
          timeout_ms,
          ...(options.confine !== undefined ? { confine: options.confine } : {}),
        });
        return outcome_of(test, run);
      },
    );
    if (!ran.ok) throw new Error(`the hidden test for ${test.item} had no copy of the build to run in: ${ran.reason}`);
    runs.push(ran.value);
  }
  return runs;
}

/**
 * The round's hidden run as the run's state holds it, with its raw record
 * archived at `iterations/NNN/hidden.json` in the run's state directory, by
 * rename: each test's item, command, how it ended and the tail of what it
 * printed. The state keeps the counts, the failed items and each outcome,
 * and no output.
 */
export function archive_hidden_run(run_dir: string, iteration: number, runs: readonly HiddenTestRun[]): HiddenRun {
  const log = join('iterations', String(iteration).padStart(3, '0'), 'hidden.json');
  mkdirSync(dirname(join(run_dir, log)), { recursive: true });
  write_atomic(join(run_dir, log), `${JSON.stringify({ iteration, tests: runs }, null, 2)}\n`);
  const results = runs.map(({ item, passed, ended, exit_code, duration_ms }): HiddenOutcome => ({
    item,
    passed,
    ended,
    exit_code,
    duration_ms,
  }));
  return {
    passed: results.filter((result) => result.passed).length,
    total: results.length,
    failed_items: results.filter((result) => !result.passed).map((result) => result.item),
    results,
    log,
  };
}

/** The items whose hidden test failed in `run`, each with its text: all a
 * builder hears of the hidden tests. */
export function failed_hidden_items(
  share: HiddenShare | undefined,
  run: HiddenRun | null,
): Array<{ id: string; text: string }> {
  if (share === undefined || run === null) return [];
  const failed = new Set(run.failed_items);
  return share.tests.filter((test) => failed.has(test.item)).map((test) => ({ id: test.item, text: test.text }));
}
