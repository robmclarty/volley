/**
 * The hidden holdout check (`--holdout`): a command the harness runs over the
 * build after every iteration that built, so a run carries a quality number no
 * seat produced. The first move-1 runs on reckon
 * (`research/move-1-ladder-and-tester-finding.md`) could rank arrangements of
 * seats only by what those seats said about their own work, the check they
 * could read and the critic's verdict; `research/seat-tournament-spec.md` ranks
 * them by a holdout no seat ever sees instead.
 *
 * It measures and never gates (P2): its command, its files, its output and its
 * result reach no prompt, no feedback, no tool result and no file in the
 * workspace, and never change the run's status or exit code. A holdout that
 * can't start or runs past its time is recorded as a failed run of it, never
 * thrown, so it can't end a run whose builder did good work (P3). Its raw
 * output is archived in the run's state directory, which `resolve_holdout`
 * holds outside the workspace, along with every path the command names, before
 * anything is spent (P1).
 */
import { existsSync, mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { spawn_capture } from './check/checkride.js';
import { config_error } from './types.js';
import type { HoldoutResult, LoopState, ResolvedConfig } from './types.js';
import { iteration_dir } from './workspace.js';
import { worktree_path } from './worktree.js';

/** How long one holdout may run before it's stopped and recorded as failed:
 * long enough for a few hundred cases and a differential run, short enough
 * that a hung one doesn't hold the run for good. */
const HOLDOUT_TIMEOUT_MS = 20 * 60 * 1000;

/** The holdout's raw output, in each iteration's archive. */
const HOLDOUT_LOG = 'holdout.log';

/** The score a holdout's last line of stdout reports, or nulls without one. */
type HoldoutScore = Pick<HoldoutResult, 'passed' | 'total' | 'by'>;

const NO_SCORE: HoldoutScore = { passed: null, total: null, by: null };

function is_count(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** The `by` map of a score line: each category whose value is a pair of
 * numbers, `[passed, total]`. Anything else in it is left out, and a `by`
 * that isn't an object is none. */
function score_by(value: unknown): Record<string, [number, number]> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const by: Record<string, [number, number]> = {};
  for (const [category, pair] of Object.entries(value)) {
    if (Array.isArray(pair) && pair.length === 2 && is_count(pair[0]) && is_count(pair[1])) {
      by[category] = [pair[0], pair[1]];
    }
  }
  return by;
}

/** The score in a holdout's stdout: its last non-empty line, when that is a
 * JSON object with numeric `passed` and `total`, and optionally `by`. */
export function holdout_score(stdout: string): HoldoutScore {
  const last = stdout
    .split('\n')
    .map((line) => line.trim())
    .findLast((line) => line !== '');
  if (last === undefined || !last.startsWith('{')) return NO_SCORE;
  let parsed: unknown;
  try {
    parsed = JSON.parse(last);
  } catch {
    return NO_SCORE;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return NO_SCORE;
  const { passed, total, by } = parsed as Record<string, unknown>;
  if (!is_count(passed) || !is_count(total)) return NO_SCORE;
  return { passed, total, by: score_by(by) };
}

export type HoldoutOptions = {
  command: string;
  /** The absolute build root: the holdout's cwd and its `VOLLEY_BUILD_ROOT`. */
  build_root: string;
  /** The check's environment, which the holdout runs with, plus
   * `VOLLEY_BUILD_ROOT`. */
  env: Readonly<Record<string, string>>;
  /** The run's own signal: a stop while the holdout runs stops the run. */
  abort: AbortSignal;
  timeout_ms?: number;
};

/** One run of the holdout: its record, its raw output for the archive, and
 * the line the operator is told on stderr. */
export type HoldoutRun = { result: HoldoutResult; log: string; line: string };

function score_text(result: HoldoutResult): string {
  return result.passed === null || result.total === null
    ? result.ok
      ? 'passed'
      : 'failed'
    : `${String(result.passed)}/${String(result.total)} passed`;
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

/** Run the holdout to its end in the build root. Exit 0 is a pass, and the
 * last line of stdout may carry the score. One that can't start, or runs past
 * `timeout_ms`, is recorded as ran and failed, with the reason as its log. A
 * stop of the run itself propagates, as it does from the check. */
export async function run_holdout(options: HoldoutOptions): Promise<HoldoutRun> {
  const timeout_ms = options.timeout_ms ?? HOLDOUT_TIMEOUT_MS;
  const stop = new AbortController();
  const on_abort = (): void => {
    stop.abort();
  };
  options.abort.addEventListener('abort', on_abort, { once: true });
  const timer = setTimeout(on_abort, timeout_ms);
  const started = Date.now();
  try {
    const proc = await spawn_capture('sh', ['-c', options.command], {
      cwd: options.build_root,
      env: { ...options.env, VOLLEY_BUILD_ROOT: options.build_root },
      abort: stop.signal,
    });
    const result: HoldoutResult = {
      ran: true,
      ok: proc.exit_code === 0,
      ...holdout_score(proc.stdout),
      duration_ms: Date.now() - started,
    };
    return {
      result,
      log: `${proc.stdout}${proc.stderr}`,
      line: `holdout: ${score_text(result)} (exit ${String(proc.exit_code)}, ${seconds(result.duration_ms)})`,
    };
  } catch (err) {
    if (options.abort.aborted) throw err;
    const reason = stop.signal.aborted
      ? `it ran past ${seconds(timeout_ms)} and was stopped`
      : `it could not start: ${err instanceof Error ? err.message : String(err)}`;
    return {
      result: { ran: true, ok: false, ...NO_SCORE, duration_ms: Date.now() - started },
      log: `volley: the holdout did not run to its end: ${reason}\n`,
      line: `holdout: failed, ${reason}`,
    };
  } finally {
    clearTimeout(timer);
    options.abort.removeEventListener('abort', on_abort);
  }
}

/** Whether the holdout scores this iteration: one is set, and the iteration
 * built, whatever its check and critic said. An iteration the tester ended
 * before any build has nothing to score. */
export function holdout_due(config: ResolvedConfig, s: LoopState): boolean {
  return config.holdout !== null && s.builder !== null;
}

/** Keep a holdout's raw output in the iteration's archive, in the run's state
 * directory, which `resolve_holdout` holds outside the workspace. */
export function archive_holdout_log(config: ResolvedConfig, iteration: number, log: string): string {
  const dir = iteration_dir(config, iteration);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, HOLDOUT_LOG);
  writeFileSync(path, log);
  return path;
}

/** `path` with its symlinks followed, as far up as it exists, so a path and
 * the root it's checked against are spelled one way. */
function real(path: string): string {
  if (existsSync(path)) return realpathSync(path);
  const parent = dirname(path);
  return parent === path ? path : join(real(parent), basename(path));
}

/** Whether `path` lies inside `root`, below it rather than at it. */
function inside(root: string, path: string): boolean {
  const rel = relative(real(root), real(path));
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** The words of a command that could be paths: each whitespace-separated
 * word, quotes stripped, and the value after an `=` in it, with a leading `~`
 * read as the home directory. A word with a `$` or a backquote can't be read
 * before it runs, so it's left alone. */
function path_words(command: string): string[] {
  return command
    .split(/\s+/)
    .flatMap((word) => (word.includes('=') ? [word, word.slice(word.indexOf('=') + 1)] : [word]))
    .map((word) => word.replace(/^['"]+|['"]+$/g, ''))
    .filter((word) => word !== '' && !/[$`]/.test(word))
    .map((word) => (word === '~' || word.startsWith('~/') ? join(homedir(), word.slice(1)) : word));
}

/** Where the command's `word` could point: as written when absolute, else
 * against volley's working directory and against the workspace, where the
 * holdout runs. A bare word with no `/` counts only as a file, so a command
 * name such as `test` doesn't read as the workspace's `test/` directory. */
function named_path(word: string, cwd: string, workspace: string, roots: string[]): string | null {
  const candidates = isAbsolute(word) ? [word] : [resolve(cwd, word), resolve(workspace, word)];
  return (
    candidates.find(
      (path) =>
        existsSync(path) &&
        (word.includes('/') || statSync(path).isFile()) &&
        roots.some((root) => inside(root, path)),
    ) ?? null
  );
}

/** Where a run is, as `resolve_holdout` reads it. */
export type HoldoutPlace = {
  workspace: string;
  worktree: boolean;
  /** The resolved state root, or null for the legacy `<workspace>/.volley/`. */
  state_dir: string | null;
  cwd: string;
};

/**
 * `--holdout` (config `holdout`), resolved before any spend: a command, or
 * null when unset. Refused when the run's state directory, where its output is
 * archived, lies inside the workspace or the build root, and when any word of
 * the command names an existing path inside either: a word taken as written
 * (`~` as the home directory), or resolved against volley's working directory
 * or the workspace, that is a file inside it, or, for a word with a `/`, a
 * file or directory inside it. The workspace itself may be named. A seat can
 * read anything inside, so the holdout's files go elsewhere, and the command
 * reaches the build through `$VOLLEY_BUILD_ROOT` or its working directory.
 */
export function resolve_holdout(value: unknown, place: HoldoutPlace): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.trim() === '') {
    throw config_error(
      '--holdout (holdout) takes a shell command, run in the build root after every iteration that ' +
        `built; got: ${JSON.stringify(value)}. Leave it unset for no holdout`,
    );
  }
  const command = value.trim();
  const { workspace } = place;
  const roots = place.worktree ? [workspace, worktree_path(workspace)] : [workspace];
  const state = place.state_dir ?? join(workspace, '.volley');
  if (roots.some((root) => inside(root, state))) {
    throw config_error(
      `--holdout (holdout) needs the run's state outside the workspace, since the holdout's output ` +
        `is archived there and a seat can read the workspace: ${state} is inside ${workspace}. ` +
        'Pass --state-dir with a path outside it, or leave --state-dir unset for the default root',
    );
  }
  for (const word of path_words(command)) {
    const path = named_path(word, place.cwd, workspace, roots);
    if (path !== null) {
      throw config_error(
        `--holdout (holdout) names ${word}, which is ${path}, inside the workspace, where a seat can ` +
          `read it. Keep the holdout's files outside ${workspace}, and reach the build through ` +
          '$VOLLEY_BUILD_ROOT or the working directory the holdout runs in',
      );
    }
  }
  return command;
}
