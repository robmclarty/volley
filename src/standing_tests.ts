/**
 * A standing test the builder changed, re-run in its seed form (D63
 * (standing-tests-in-seed-form)): under `--verify always`, when a build
 * changed or deleted a gate file that was on the seed, the harness runs the
 * gate check once more, with no model call, on a throwaway copy of the build
 * with those files put back as the seed had them.
 *
 * The need came from an audit of the tests ported in Anthropic's Messages API
 * migration (`https://anthropic.com/research/migrating-api-to-rust`), which
 * found more than 100 weakened assertions. volley locks the tester's tests,
 * but an edit to a test that was there before the run was only reported by
 * path (keyframes D5 (gate-edits-reported)), and a green gate over a test the
 * builder rewrote says nothing of what the test used to hold. The seed's own
 * tests are the cheapest oracle a run has.
 *
 * What the re-run shows is a report, never a refusal (keyframes P2
 * (report-not-refuse)): a goal that changes behaviour has to change the tests
 * that held the old behaviour, and that reads red here just as a weakened
 * assertion does. So a red re-run is named in the verdict with its files and
 * the tail of its output, a green one is kept as an edit that changed nothing
 * the seed's tests saw, and neither moves the status or the exit code (D64
 * (attention-reasons)).
 *
 * Nothing here throws for what the build did. A file git can't give back, or
 * a copy that can't be made, is a re-run that didn't happen, with why.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { with_build_copy } from './build_copy.js';
import type { CopyOptions } from './build_copy.js';
import { clear_way, matches_any } from './changes.js';
import { command_env } from './engine.js';
import type { CheckResult } from './types.js';
import { contain } from './workspace_tools.js';

/** The directory under the run's state where a red re-run's output is kept. */
export const STANDING_TESTS_DIR = 'standing_tests';

/** How much of a red re-run's output the verdict carries: its last lines,
 * within a size a summary can hold. The whole of it is in the archive. */
const TAIL_LINES = 40;
const TAIL_CHARS = 4000;

/**
 * What the seed-form re-run showed, as the verdict keeps it.
 *
 * - `red`: the gate fails with the seed's files put back while the build's
 *   own gate is green, so the build's edit changed what the gate checks.
 * - `green`: the gate passes either way, so the edit changed nothing the
 *   seed's tests saw.
 * - `not_run`: the re-run couldn't be made, and `reason` says why.
 */
export type StandingTests = {
  outcome: 'red' | 'green' | 'not_run';
  /** The gate files that were on the seed and the build changed or deleted,
   * each put back as the seed had it, as paths from the build root. */
  files: string[];
  /** Which checks failed in the seed form: checkride's slots by name. */
  failing_slots: string[];
  exit_code: number | null;
  /** The tail of a red re-run's output, else null. */
  tail: string | null;
  /** Where a red re-run's whole output is kept, as a path from the run's
   * state directory, else null. */
  output: string | null;
  /** Why a re-run that didn't happen didn't, else null. */
  reason: string | null;
};

/** One gate file as the seed had it. */
type SeedFile = { path: string; content: Buffer; executable: boolean };

type GitOutput = { status: number; stdout: Buffer };

/** Run git in `root` and keep what it printed as bytes, since a fixture may
 * hold any. A missing binary or a non-zero exit reads as a failure the
 * caller names, never a throw. */
function git(root: string, args: string[]): GitOutput {
  try {
    const result = spawnSync('git', args, { cwd: root, env: command_env(process.env), maxBuffer: 64 * 1024 * 1024 });
    return { status: result.status ?? -1, stdout: result.stdout ?? Buffer.alloc(0) };
  } catch {
    return { status: -1, stdout: Buffer.alloc(0) };
  }
}

export type ChangedOptions = {
  /** The build root. */
  root: string;
  /** The run's baseline commit: the seed. */
  baseline: string;
  gate_patterns: string[];
  /** A state root inside `root`, relative to it: the harness's files. */
  excluded_dir?: string | null;
};

/**
 * The gate files that were on the seed and that the build changed or
 * deleted, sorted. A rename reads as its old path deleted, since that is the
 * path the seed's test stood at; a file the build added was never on the
 * seed and is no standing test. The tester's own tests are new files, so
 * none is here.
 */
export function changed_standing_files(options: ChangedOptions): string[] {
  const listed = git(options.root, [
    'diff',
    '--name-status',
    '--no-renames',
    '--relative',
    '-z',
    options.baseline,
    '--',
    '.',
  ]);
  if (listed.status !== 0) return [];
  const tokens = listed.stdout.toString('utf8').split('\0');
  const excluded = options.excluded_dir ?? null;
  const paths: string[] = [];
  for (let index = 0; index + 1 < tokens.length; index += 2) {
    const letter = (tokens[index] ?? '').charAt(0);
    const path = tokens[index + 1] ?? '';
    if (path.length === 0 || (letter !== 'M' && letter !== 'T' && letter !== 'D')) continue;
    if (excluded !== null && path.startsWith(`${excluded}/`)) continue;
    if (matches_any(path, options.gate_patterns)) paths.push(path);
  }
  return paths.toSorted();
}

/** A file as the seed had it, or why git can't give it back. Only a plain
 * file can be put back: a link or a submodule on the seed is refused by
 * name. */
function seed_file(root: string, baseline: string, path: string): SeedFile | { refused: string } {
  const entry = git(root, ['ls-tree', '-z', baseline, '--', `./${path}`]).stdout.toString('utf8');
  const [mode, kind, sha] = (entry.split('\t')[0] ?? '').split(' ');
  if (mode === undefined || kind !== 'blob' || sha === undefined || !mode.startsWith('100')) {
    return { refused: `${path} is not a plain file on the seed` };
  }
  const blob = git(root, ['cat-file', 'blob', sha]);
  if (blob.status !== 0) return { refused: `git could not read ${path} as the seed had it` };
  return { path, content: blob.stdout, executable: mode === '100755' };
}

/** Put one seed file back in the copy at `root`, over whatever the build
 * left there: a link or a file in the way is removed first, never followed,
 * so nothing is written outside the copy. */
function put_back(root: string, file: SeedFile): void {
  const target = contain(root, file.path);
  clear_way(root, file.path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, file.content, { flag: 'wx' });
  chmodSync(target, file.executable ? 0o755 : 0o644);
}

/** The last lines of `text`, within the size the verdict carries. */
export function output_tail(text: string): string {
  const lines = text.trimEnd().split('\n').slice(-TAIL_LINES).join('\n');
  return lines.length > TAIL_CHARS ? lines.slice(-TAIL_CHARS) : lines;
}

/** What a red check printed, as much as the result holds: a command's log,
 * or checkride's digest, or else its failing slots' raw output. */
function check_output(check: CheckResult): string {
  if (check.log !== undefined && check.log.trim().length > 0) return check.log;
  if (check.digest !== undefined && check.digest.trim().length > 0) return check.digest;
  return check.detail.map((artifact) => `${artifact.slot}:\n${artifact.content}`).join('\n');
}

function not_run(files: string[], reason: string): StandingTests {
  return { outcome: 'not_run', files, failing_slots: [], exit_code: null, tail: null, output: null, reason };
}

export type SeedFormOptions = ChangedOptions & {
  /** How the throwaway copy of the build is made. */
  copy: CopyOptions;
  /** The gate check, run over `root` as a round's check runs over the build:
   * its command, its environment and its confinement. */
  run_check: (root: string) => Promise<CheckResult>;
  /** Keep a red re-run's output with the run, while the copy still stands,
   * and say where, as a path from the run's state directory. */
  archive: (check: CheckResult) => string;
  /** The run's own signal: a stop while the check runs stops the run. */
  abort: AbortSignal;
};

/**
 * Re-run the gate with the seed's form of every standing gate file the build
 * changed: null when the build changed none, else what the re-run showed.
 * The caller runs it only after the build's own gate went green, so a red
 * one here is red for the files put back and nothing else. A stop of the run
 * while the check runs propagates, as it does from the check; nothing else
 * the check does throws from here.
 */
export async function rerun_in_seed_form(options: SeedFormOptions): Promise<StandingTests | null> {
  const files = changed_standing_files(options);
  if (files.length === 0) return null;
  const seed: SeedFile[] = [];
  for (const path of files) {
    const file = seed_file(options.root, options.baseline, path);
    if ('refused' in file) return not_run(files, file.refused);
    seed.push(file);
  }
  const ran = await with_build_copy(options.copy, async (copy): Promise<StandingTests> => {
    try {
      seed.forEach((file) => {
        put_back(copy.root, file);
      });
    } catch (err) {
      return not_run(files, `a seed file could not be put back in the copy: ${err instanceof Error ? err.message : String(err)}`);
    }
    let check: CheckResult;
    try {
      check = await options.run_check(copy.root);
    } catch (err) {
      if (options.abort.aborted) throw err;
      // A check that can't start with the seed's files (its command gone
      // from a seed manifest, say) stops no run: the build's own gate ran.
      return not_run(files, `the check could not start on the copy: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!check.ran) return not_run(files, 'the check did not run on the copy');
    if (check.ok) {
      return { outcome: 'green', files, failing_slots: [], exit_code: check.exit_code, tail: null, output: null, reason: null };
    }
    return {
      outcome: 'red',
      files,
      failing_slots: [...check.failing_slots],
      exit_code: check.exit_code,
      tail: output_tail(check_output(check)),
      output: options.archive(check),
      reason: null,
    };
  });
  return ran.ok ? ran.value : not_run(files, `the copy was refused: ${ran.reason}`);
}

/** How the files read in a line: the first few by name, the rest counted. */
function named(files: readonly string[]): string {
  const LISTED = 5;
  const more = files.length - LISTED;
  return files.slice(0, LISTED).join(', ') + (more > 0 ? ` (+${String(more)} more)` : '');
}

/** The verdict's line for a re-run, or null when it has nothing to raise:
 * a green one changed nothing the seed's tests saw, and is kept on the
 * record alone. A red one is stated as the fact the harness saw, with both
 * readings of it, since the harness can't tell a weakened assertion from a
 * test the goal had to change. */
export function standing_reason(standing: StandingTests | null): string | null {
  if (standing === null || standing.outcome === 'green') return null;
  if (standing.outcome === 'not_run') {
    return `the seed's form of the gate files the build changed (${named(standing.files)}) was not re-run: ${standing.reason ?? 'no reason given'}`;
  }
  const failed =
    standing.failing_slots.length > 0
      ? `failing: ${standing.failing_slots.join(', ')}`
      : `exit ${String(standing.exit_code)}`;
  return (
    `the gate is red (${failed}) with the seed's form of the gate files the build changed put back: ${named(standing.files)}. ` +
    "The build's own gate is green, so its edit changed what the gate checks: " +
    'either the goal asked for that, or a standing test was weakened'
  );
}

/** The operator's one line for a re-run, as it happens. */
export function standing_line(standing: StandingTests): string {
  if (standing.outcome === 'green') {
    return `standing tests: the gate is green with the seed's form of ${named(standing.files)} put back, so the build's edit changed nothing the seed's tests saw`;
  }
  return `standing tests: ${standing_reason(standing) ?? ''}`;
}
