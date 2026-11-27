/**
 * The seed check: each of the red-first tester's tests run alone on a copy of
 * the seed, before any build, with no model call
 * (`research/specs/volley-spec-v4.md`, part 2, "seen to fail"). The tester
 * has no shell, so it never saw its own test run; this is where the harness
 * finds out what each one is worth. On V1 no tester wrote a test a defective
 * build would fail (`research/detection-by-kind-plan.md`), and a test that
 * already passes on the seed is the cheapest case of that to catch.
 *
 * A test's command is written to exit 0 exactly when its item holds, so the
 * exit code decides, as it does for the verifier's commands (D27
 * (exit-code-reproduction) in
 * `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/`):
 *
 * - It exits non-zero: the test is accepted, seen to fail.
 * - It exits 0 and its item is a scenario (S): rejected, since it tests
 *   nothing new.
 * - It exits 0 and its item is a constraint (C): accepted as a guard, marked
 *   as never seen to fail, since a constraint usually says something must
 *   keep working (D38 (constraint-guards)).
 * - It exits 126 or 127 (the shell couldn't run it, or found no such
 *   command), can't start, runs past its time, or has no copy to run in:
 *   rejected as unrunnable, since the item was never tried. A command ended
 *   by a signal exited no code, which is not 0, and counts as failing, as it
 *   does in the reproduction check.
 *
 * Each test gets a fresh copy (`../build_copy.ts`) holding the seed and its
 * own files and no other test's, so one test can't lean on a file another
 * wrote, which matters once a share of them is kept out of the workspace
 * (D19 (hidden-third)). Nothing reaches the seed.
 *
 * `place_tests` is the other half: it writes the accepted tests' files into
 * the build root, the one write the harness makes there for the tester, so
 * only tests that passed this check reach the builder.
 *
 * Under `volley acp` the caller holds each command as it holds the builder's
 * (D60 (acp-tester-held)): `allow` asks a person before a test runs, and one
 * they reject never ran, so it is rejected as unrunnable; `confine` starts
 * each command with the state root out of reach. The tester's seat has no
 * prompt of its own there, and the harness ran what it wrote unasked. Off
 * acp neither is set, and a test starts as it always has.
 *
 * Nothing here throws for what a test's command did. Only a stop of the run
 * itself propagates, as it does from the check.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { type CommandLaunch, type CopyOptions, run_in_copy, with_build_copy } from '../build_copy.js';
import type { AcceptedTest, RejectedTest, SeedRun } from '../types.js';
import { contain } from '../workspace_tools.js';
import type { ItemTest, TestFile } from './schema.js';

/** How long one test may run on the seed before it is stopped and rejected
 * as unrunnable. A test may build the product before it tries it. */
const SEED_CHECK_TIMEOUT_MS = 5 * 60_000;

/** The most of a run's output kept on the record: its tail, where a failure
 * usually says what it was. */
const OUTPUT_TAIL_CHARS = 4_000;

/** The prefix of a seed run's private directory, so a leftover says whose it
 * was. */
const COPY_PREFIX = 'volley-seedcheck-';

/** `seed_root` is the seed the tests are tried on, which is never written:
 * each test gets its own copy of it. */
export type SeedCheckOptions = Omit<CopyOptions, 'prefix' | 'build_root'> & {
  seed_root: string;
  /** The whole environment each test's command runs with; nothing is merged
   * in. */
  env: Readonly<Record<string, string>>;
  /** The run's own signal: a stop while a test runs stops the run. */
  abort: AbortSignal;
  /** One test's limit; `SEED_CHECK_TIMEOUT_MS` unless the caller says. */
  timeout_ms?: number;
  /** Asked before each test's command runs, as `volley acp` asks a person.
   * Anything short of a yes keeps the test from running, and it is rejected
   * as unrunnable. Absent, no test asks. */
  allow?: (test: ItemTest) => Promise<boolean>;
  /** Starts each test's command confined, the state root out of reach.
   * Absent, it starts as it always has. */
  confine?: CommandLaunch;
};

/** What a rejected test's record says of its run: it never started. */
const REJECTED_WHEN_ASKED = 'it asked to run and was rejected';

/** What the seed check made of the tester's tests, each list in the order
 * the tests came in. */
export type SeedChecked = { accepted: AcceptedTest[]; rejected: RejectedTest[] };

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Write a test's files under `root`, each at its own path, never over a
 * file already there. */
function write_new_files(root: string, files: readonly TestFile[]): void {
  for (const file of files) {
    const target = contain(root, file.path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file.content, { flag: 'wx' });
  }
}

/** Run one test alone: a fresh copy of the seed, its files written in, then
 * its command from the copy's root. */
async function run_on_seed(test: ItemTest, options: SeedCheckOptions): Promise<SeedRun> {
  const timeout_ms = options.timeout_ms ?? SEED_CHECK_TIMEOUT_MS;
  if (options.allow !== undefined && !(await options.allow(test))) {
    return { kind: 'not_started', error: REJECTED_WHEN_ASKED, duration_ms: 0 };
  }
  const ran = await with_build_copy(
    {
      build_root: options.seed_root,
      linked_modules: options.linked_modules,
      keep_out: options.keep_out,
      prefix: COPY_PREFIX,
      ...(options.temp_root !== undefined ? { temp_root: options.temp_root } : {}),
    },
    async (copy): Promise<SeedRun> => {
      try {
        write_new_files(copy.root, test.files);
      } catch (err) {
        return { kind: 'not_started', error: `its files could not be written into the copy: ${message(err)}`, duration_ms: 0 };
      }
      const run = await run_in_copy({
        command: test.command,
        cwd: copy.root,
        env: options.env,
        abort: options.abort,
        timeout_ms,
        ...(options.confine !== undefined ? { confine: options.confine } : {}),
      });
      if (run.kind !== 'exited') return run;
      const output = `${run.stdout}${run.stderr}`;
      return {
        kind: 'exited',
        exit_code: run.exit_code,
        output: output.length <= OUTPUT_TAIL_CHARS ? output : output.slice(output.length - OUTPUT_TAIL_CHARS),
        duration_ms: run.duration_ms,
      };
    },
  );
  return ran.ok ? ran.value : { kind: 'no_copy', reason: ran.reason };
}

/** Why a run that never tried the item makes its test unrunnable, or null
 * when the test did run. */
function unrunnable(run: SeedRun, timeout_ms: number): string | null {
  switch (run.kind) {
    case 'exited':
      if (run.exit_code === 126) return 'its command exited 126 on the seed: the shell could not run it';
      if (run.exit_code === 127) return 'its command exited 127 on the seed: no such command';
      return null;
    case 'timed_out':
      return `its command ran past ${String(Math.round(timeout_ms / 100) / 10)}s on the seed and was stopped`;
    case 'not_started':
      return `its command could not start on the seed: ${run.error}`;
    case 'no_copy':
      return `it had no copy of the seed to run in: ${run.reason}`;
  }
}

/** One test's place after its run on the seed. */
function judge(test: ItemTest, seed: SeedRun, timeout_ms: number): { accepted: AcceptedTest } | { rejected: RejectedTest } {
  const why = unrunnable(seed, timeout_ms);
  if (why !== null) return { rejected: { ...test, seed, rejected: 'unrunnable', reason: why } };
  const passed = seed.kind === 'exited' && seed.exit_code === 0;
  if (!passed) return { accepted: { ...test, seed, seen_to_fail: true } };
  // An item's id opens on its kind: S for a scenario, C for a constraint.
  if (test.item.startsWith('C')) return { accepted: { ...test, seed, seen_to_fail: false } };
  return {
    rejected: {
      ...test,
      seed,
      rejected: 'nothing_new',
      reason: 'it passes on the seed, before any build, so it tests nothing new',
    },
  };
}

/**
 * The tester's tests, each run alone on a fresh copy of the seed and judged
 * by its exit code as the rules above say, one after the other in the order
 * given. Every test comes back in exactly one list, with how its run ended.
 */
export async function check_on_seed(tests: readonly ItemTest[], options: SeedCheckOptions): Promise<SeedChecked> {
  const timeout_ms = options.timeout_ms ?? SEED_CHECK_TIMEOUT_MS;
  const checked: SeedChecked = { accepted: [], rejected: [] };
  for (const test of tests) {
    const placed = judge(test, await run_on_seed(test, options), timeout_ms);
    if ('accepted' in placed) checked.accepted.push(placed.accepted);
    else checked.rejected.push(placed.rejected);
  }
  return checked;
}

/**
 * Write the accepted tests' files into `root`, the build root, and return
 * their paths. A file already there with the same content is left as it is,
 * so a second placement changes nothing. One already there with other
 * content is not the tester's to replace: that throws, naming the file,
 * before any file of that test is written.
 */
export function place_tests(root: string, tests: readonly ItemTest[]): string[] {
  const placed: string[] = [];
  for (const test of tests) {
    const fresh = test.files.filter((file) => {
      const target = contain(root, file.path);
      if (!existsSync(target)) return true;
      if (readFileSync(target, 'utf8') === file.content) return false;
      throw new Error(
        `the test for ${test.item} can't be placed: ${file.path} is already in the build root with other content. ` +
          'Move or remove that file, then run again.',
      );
    });
    write_new_files(root, fresh);
    placed.push(...test.files.map((file) => file.path));
  }
  return placed;
}
