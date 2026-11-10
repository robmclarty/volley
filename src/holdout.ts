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
 * workspace, and never change the run's status or exit code. So it runs in a
 * throwaway copy of the build root: whatever it writes there, a cache, a
 * results file, a test it drops, is gone before the next seat, change list,
 * gate-edit guard or checkpoint looks. A holdout that can't start or runs past
 * its time is recorded as a failed run of it, never thrown, so it can't end a
 * run whose builder did good work (P3). Its raw output is archived in the
 * run's state directory, which `resolve_holdout` holds outside the workspace,
 * along with every path the command names, before anything is spent (P1).
 */
import {
  accessSync,
  constants,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { spawn_capture } from './check/checkride.js';
import { config_error } from './types.js';
import type { HoldoutResult, LoopState, ResolvedConfig } from './types.js';
import { iteration_dir, state_path } from './workspace.js';
import { worktree_path } from './worktree.js';

/** How long one holdout may run before it's stopped and recorded as failed:
 * long enough for a few hundred cases and a differential run, short enough
 * that a hung one doesn't hold the run for good. */
const HOLDOUT_TIMEOUT_MS = 20 * 60 * 1000;

/** The holdout's raw output, in each iteration's archive. */
const HOLDOUT_LOG = 'holdout.log';

/** The throwaway copy of the build root the holdout runs in, in the run's
 * state directory, made fresh for each run of it and removed after. */
const HOLDOUT_ROOT = 'holdout-root';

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
  /** The absolute directory the holdout runs in: its cwd and its
   * `VOLLEY_BUILD_ROOT`. */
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

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** A holdout that didn't run to its end: ran, failed, no score, and why. */
function not_run(reason: string, started: number): HoldoutRun {
  return {
    result: { ran: true, ok: false, ...NO_SCORE, duration_ms: Date.now() - started },
    log: `volley: the holdout did not run to its end: ${reason}\n`,
    line: `holdout: failed, ${reason}`,
  };
}

/** Run the holdout to its end in `build_root`. Exit 0 is a pass, and the last
 * line of stdout may carry the score. One that can't start, or runs past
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
    return not_run(
      stop.signal.aborted
        ? `it ran past ${seconds(timeout_ms)} and was stopped`
        : `it could not start: ${message(err)}`,
      started,
    );
  } finally {
    clearTimeout(timer);
    options.abort.removeEventListener('abort', on_abort);
  }
}

/** Copy the build root, git state and ignored files included, cloning each
 * file where the filesystem can, and leaving out what a copy can't hold: a
 * socket, a pipe, a device. Links are copied as links. */
function copy_build(from: string, to: string): void {
  cpSync(from, to, {
    recursive: true,
    mode: constants.COPYFILE_FICLONE,
    verbatimSymlinks: true,
    preserveTimestamps: true,
    filter: (source) => {
      const entry = lstatSync(source);
      return entry.isFile() || entry.isDirectory() || entry.isSymbolicLink();
    },
  });
}

/** Run the holdout over a throwaway copy of the build root, made in `scratch`
 * and removed when it ends, so nothing it writes outlives it: the build root
 * stays as the builder left it, for the next seat, the change list, the
 * gate-edit guard and any checkpoint. Its `VOLLEY_BUILD_ROOT` and working
 * directory are the copy. A copy that can't be made is a failed run of it. */
export async function score_build(options: HoldoutOptions & { scratch: string }): Promise<HoldoutRun> {
  const { scratch, build_root, ...rest } = options;
  const started = Date.now();
  rmSync(scratch, { recursive: true, force: true });
  try {
    try {
      copy_build(build_root, scratch);
    } catch (err) {
      return not_run(`its copy of the build root could not be made: ${message(err)}`, started);
    }
    return await run_holdout({ ...rest, build_root: scratch });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Where `score_build` copies the build root for this run: inside the run's
 * state directory, which `resolve_holdout` holds outside the workspace and
 * the build root. */
export function holdout_scratch(config: ResolvedConfig): string {
  return state_path(config, HOLDOUT_ROOT);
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

/** One shell word, as the shell would hand it to a program: quotes removed,
 * escapes undone, and `$NAME` and `${NAME}` expanded. `unreadable` when it
 * holds what can't be read before it runs: a command substitution, an
 * expansion with a modifier, or `$VOLLEY_BUILD_ROOT`, which names the build
 * the holdout scores, not a file of its own. */
type Word = { text: string; unreadable: boolean };

/** A word, or one of the shell's operators, which end a word wherever they
 * stand outside quotes. */
type ShellToken = { kind: 'word'; word: Word } | { kind: 'op'; op: string };

const OPERATOR_CHARS = new Set([';', '&', '|', '(', ')', '<', '>']);

/** The operators two characters long. */
const PAIRED_OPERATORS = new Set(['&&', '||', ';;', '>>', '<<', '>&', '<&', '>|', '&>']);

/** `$NAME` or `${NAME}` at `at` in `command`, expanded from `env`, with the
 * index after it; an unset name is empty, as in the shell. `literal` for a
 * `$` that starts no expansion, and null for one volley can't read before it
 * runs: `$(…)`, `${…:-…}` and the like, and `$VOLLEY_BUILD_ROOT`. */
function expansion(
  command: string,
  at: number,
  env: Readonly<Record<string, string | undefined>>,
): { value: string; next: number } | 'literal' | null {
  const rest = command.slice(at);
  const named = /^\$\{([A-Za-z_]\w*)\}/.exec(rest) ?? /^\$([A-Za-z_]\w*)/.exec(rest);
  if (named?.[1] !== undefined) {
    if (named[1] === 'VOLLEY_BUILD_ROOT') return null;
    return { value: env[named[1]] ?? '', next: at + named[0].length };
  }
  const after = command[at + 1];
  return after === '(' || after === '{' ? null : 'literal';
}

/** A command split as `sh` would split it: words on whitespace and on its
 * operators (`; & | ( ) < >`, and a newline as `;`), quotes honoured, `#`
 * starting a comment at a word's start. Good enough to find the paths a
 * command names; nothing is run. */
function shell_tokens(command: string, env: Readonly<Record<string, string | undefined>>): ShellToken[] {
  const tokens: ShellToken[] = [];
  let text = '';
  let started = false;
  let unreadable = false;
  const end_word = (): void => {
    if (started) tokens.push({ kind: 'word', word: { text, unreadable } });
    text = '';
    started = false;
    unreadable = false;
  };
  const dollar = (at: number): number => {
    const found = expansion(command, at, env);
    started = true;
    if (found === null || found === 'literal') {
      unreadable ||= found === null;
      text += '$';
      return at + 1;
    }
    text += found.value;
    return found.next;
  };
  let i = 0;
  while (i < command.length) {
    const c = command.charAt(i);
    if (c === '\\') {
      if (command[i + 1] !== '\n') text += command.charAt(i + 1);
      started = true;
      i += 2;
    } else if (c === "'") {
      const close = command.indexOf("'", i + 1);
      const stop = close === -1 ? command.length : close;
      text += command.slice(i + 1, stop);
      started = true;
      i = stop + 1;
    } else if (c === '"') {
      started = true;
      i += 1;
      while (i < command.length && command[i] !== '"') {
        const d = command.charAt(i);
        if (d === '\\' && '"\\$`\n'.includes(command.charAt(i + 1))) {
          text += command.charAt(i + 1);
          i += 2;
        } else if (d === '$') {
          i = dollar(i);
        } else {
          unreadable ||= d === '`';
          text += d;
          i += 1;
        }
      }
      i += 1;
    } else if (c === '$') {
      i = dollar(i);
    } else if (c === '`') {
      unreadable = true;
      started = true;
      text += c;
      i += 1;
    } else if (c === '#' && !started) {
      const newline = command.indexOf('\n', i);
      i = newline === -1 ? command.length : newline;
    } else if (c === '\n' || OPERATOR_CHARS.has(c)) {
      end_word();
      const pair = command.slice(i, i + 2);
      const op = c === '\n' ? ';' : PAIRED_OPERATORS.has(pair) ? pair : c;
      tokens.push({ kind: 'op', op });
      i += c === '\n' ? 1 : op.length;
    } else if (/\s/.test(c)) {
      end_word();
      i += 1;
    } else {
      text += c;
      started = true;
      i += 1;
    }
  }
  end_word();
  return tokens;
}

/** Words that keep the next word in command position. */
const COMMAND_PREFIXES = new Set([
  '!',
  '{',
  'if',
  'then',
  'else',
  'elif',
  'do',
  'while',
  'until',
  'exec',
  'command',
  'time',
  'nohup',
]);

/** Shell builtins and reserved words, which no PATH lookup finds. */
const SHELL_BUILTINS = new Set([
  '.',
  ':',
  '[',
  '[[',
  '}',
  'alias',
  'break',
  'cd',
  'continue',
  'done',
  'echo',
  'esac',
  'eval',
  'exit',
  'export',
  'false',
  'fi',
  'getopts',
  'hash',
  'kill',
  'local',
  'printf',
  'pwd',
  'read',
  'readonly',
  'return',
  'set',
  'shift',
  'source',
  'test',
  'times',
  'trap',
  'true',
  'type',
  'ulimit',
  'umask',
  'unset',
  'wait',
]);

/** Commands whose bare words name a script or a task, not a path: `npm test`
 * runs the `test` script, whatever `test/` holds. */
const SCRIPT_RUNNERS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'deno', 'make', 'just', 'cargo', 'go']);

/** Interpreters whose first word that isn't an option is the script they
 * run. */
const INTERPRETERS = new Set(['node', 'python', 'python3', 'sh', 'bash', 'zsh', 'tsx', 'ruby', 'perl', 'php']);

/** Options after which an interpreter's next word is code or a module, not a
 * script. */
const INLINE_OPTIONS = new Set([
  '-c',
  '-e',
  '-p',
  '-m',
  '-r',
  '--eval',
  '--print',
  '--require',
  '--import',
  '--loader',
]);

/** Reserved words of shell forms whose words the walk below can't place:
 * loops and cases. */
const UNPLACEABLE = new Set(['for', 'case', 'select', 'function']);

/** One word as the command uses it: `command` for a program it runs, `script`
 * for the script an interpreter runs, `task` for a script runner's bare
 * script name, `operand` for anything else, a redirection's target included. */
type Placed = { word: Word; role: 'command' | 'script' | 'task' | 'operand' };

/** Whether the tokens define a shell function, `name() …`, whose name a
 * later command runs though no PATH holds it. */
function defines_function(tokens: ShellToken[]): boolean {
  return tokens.some(
    (token, i) =>
      token.kind === 'word' &&
      tokens[i + 1]?.kind === 'op' &&
      (tokens[i + 1] as { op: string }).op === '(' &&
      tokens[i + 2]?.kind === 'op' &&
      (tokens[i + 2] as { op: string }).op === ')',
  );
}

/** The command's words, each placed in its simple command. `placeable` is
 * false when the command holds a loop, a case or a function, whose words this
 * walk doesn't follow. */
function placed_words(tokens: ShellToken[]): { words: Placed[]; placeable: boolean } {
  const words: Placed[] = [];
  let placeable = !defines_function(tokens);
  let at_command = true;
  let runner: 'script' | 'interpreter' | 'other' = 'other';
  let script_due = false;
  let redirect = false;
  for (const token of tokens) {
    if (token.kind === 'op') {
      if (/^[<>]|^&>$/.test(token.op)) {
        redirect = true;
      } else {
        at_command = true;
        runner = 'other';
        script_due = false;
      }
      continue;
    }
    const { word } = token;
    if (redirect) {
      redirect = false;
      words.push({ word, role: 'operand' });
    } else if (at_command && /^[A-Za-z_]\w*=/.test(word.text)) {
      // An assignment before the command: its value may be a path.
      words.push({ word: { ...word, text: word.text.slice(word.text.indexOf('=') + 1) }, role: 'operand' });
    } else if (at_command) {
      placeable &&= !UNPLACEABLE.has(word.text);
      words.push({ word, role: 'command' });
      if (COMMAND_PREFIXES.has(word.text)) continue;
      at_command = false;
      const name = basename(word.text);
      runner = SCRIPT_RUNNERS.has(name) ? 'script' : INTERPRETERS.has(name) ? 'interpreter' : 'other';
      script_due = runner === 'interpreter';
    } else if (runner === 'script' && !word.text.includes('/') && !word.text.startsWith('-')) {
      words.push({ word, role: 'task' });
    } else if (script_due && !word.text.startsWith('-')) {
      script_due = false;
      words.push({ word, role: 'script' });
    } else {
      script_due &&= !INLINE_OPTIONS.has(word.text);
      words.push({ word, role: 'operand' });
    }
  }
  return { words, placeable };
}

/** Characters that end a path inside a word. */
const PATH_STOP = String.raw`\s'"\x60;&|()<>{}\[\],=`;

/** A path that starts inside a word, as code passed to `-c` or `-e` names
 * one: `/`, `~/`, `./` or `../` at the word's start or after a character no
 * path holds. */
const EMBEDDED_PATH = new RegExp(String.raw`(?<![^${PATH_STOP}])(?:~|\.{1,2})?/[^${PATH_STOP}]*`, 'g');

/** A leading `~` read as the home directory, as the shell reads it. */
function home(path: string): string {
  return path === '~' || path.startsWith('~/') ? join(homedir(), path.slice(1)) : path;
}

/** The spellings of a path in a word: the word itself, the value after an
 * `=` in it, and each path that starts inside it. */
function spellings(text: string): string[] {
  const found = new Set([text]);
  if (text.includes('=')) found.add(text.slice(text.indexOf('=') + 1));
  for (const match of text.matchAll(EMBEDDED_PATH)) found.add(match[0]);
  return [...found].filter((spelling) => spelling !== '').map(home);
}

/** Where `spelling` could point: as written when absolute, else against
 * volley's working directory and against the workspace, where the build is.
 * The first that exists inside a root, file or directory, or null. */
function named_path(spelling: string, cwd: string, workspace: string, roots: string[]): string | null {
  const candidates = isAbsolute(spelling) ? [spelling] : [resolve(cwd, spelling), resolve(workspace, spelling)];
  return candidates.find((path) => existsSync(path) && roots.some((root) => inside(root, path))) ?? null;
}

/** Whether `name` is a program on `search_path`. */
function on_path(name: string, search_path: string): boolean {
  return search_path
    .split(delimiter)
    .filter((dir) => dir !== '')
    .some((dir) => {
      const path = join(dir, name);
      try {
        accessSync(path, constants.X_OK);
        return statSync(path).isFile();
      } catch {
        return false;
      }
    });
}

/** Why the program or script a placed word names can't run, or null when it
 * can or volley can't tell: a bare command not on PATH, or an absolute
 * program or interpreter's script that doesn't exist. A relative one runs
 * against the build, which the builder may yet make, so it isn't judged. */
function missing(placed: Placed, search_path: string): string | null {
  const { text } = placed.word;
  if (placed.role === 'command' && !text.includes('/')) {
    if (SHELL_BUILTINS.has(text) || COMMAND_PREFIXES.has(text) || UNPLACEABLE.has(text)) return null;
    return on_path(text, search_path) ? null : `${text}, which isn't a program on PATH`;
  }
  if (placed.role !== 'command' && placed.role !== 'script') return null;
  const path = home(text);
  return isAbsolute(path) && !existsSync(path) ? `${text}, which doesn't exist` : null;
}

/** Where a run is, as `resolve_holdout` reads it. */
export type HoldoutPlace = {
  workspace: string;
  worktree: boolean;
  /** The resolved state root, or null for the legacy `<workspace>/.volley/`. */
  state_dir: string | null;
  cwd: string;
  /** Whether volley runs inside its sandbox container. */
  contained: boolean;
  /** The environment the holdout will run with: its `$NAME`s and its PATH. */
  env: Readonly<Record<string, string | undefined>>;
};

/**
 * `--holdout` (config `holdout`), resolved before any spend: a command, or
 * null when unset. Refused inside the sandbox, where the builder can read and
 * rewrite the run's state; when the run's state directory, where its output is
 * archived, lies inside the workspace or the build root; when any word of the
 * command names an existing path inside either; and when the program it runs,
 * or an interpreter's script given by absolute path, isn't there.
 *
 * The command is split as `sh` splits it (on whitespace and `; & | ( ) < >`,
 * quotes honoured, `$NAME` expanded from the holdout's environment). Each
 * word, the value after an `=` in it, and each path that starts inside it
 * (`/`, `~/`, `./`, `../`) is taken as written when absolute, else against
 * volley's working directory and the workspace; a file or directory inside is
 * refused. The workspace itself may be named. Two kinds of bare word aren't
 * paths: the program a command runs, and a script runner's script or task
 * (`npm test`, `make check`). A word through `$VOLLEY_BUILD_ROOT` names the
 * build, and one with a command substitution can't be read before it runs, so
 * both are left alone. A seat can read anything inside, so the holdout's files
 * go elsewhere, and the command reaches the build through `$VOLLEY_BUILD_ROOT`
 * or the working directory it runs in.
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
  if (place.contained) {
    throw config_error(
      '--holdout (holdout) is refused inside the sandbox: the holdout would sit in the container ' +
        "beside the builder's shell, and the builder can read and rewrite the run's state, where its " +
        'output and score are kept. Run volley on the host to score a run with a holdout',
    );
  }
  const roots = place.worktree ? [workspace, worktree_path(workspace)] : [workspace];
  const state = place.state_dir ?? join(workspace, '.volley');
  if (roots.some((root) => inside(root, state))) {
    throw config_error(
      `--holdout (holdout) needs the run's state outside the workspace, since the holdout's output ` +
        `is archived there and a seat can read the workspace: ${state} is inside ${workspace}. ` +
        'Pass --state-dir with a path outside it, or leave --state-dir unset for the default root',
    );
  }
  const { words, placeable } = placed_words(shell_tokens(command, place.env));
  for (const { word, role } of words) {
    if (word.unreadable || ((role === 'command' || role === 'task') && !word.text.includes('/'))) continue;
    for (const spelling of spellings(word.text)) {
      const path = named_path(spelling, place.cwd, workspace, roots);
      if (path !== null) {
        throw config_error(
          `--holdout (holdout) names ${spelling}, which is ${path}, inside the workspace, where a seat ` +
            `can read it. Keep the holdout's files outside ${workspace} and name them by a path there, ` +
            'and reach the build through $VOLLEY_BUILD_ROOT or the working directory the holdout runs in',
        );
      }
    }
  }
  if (!placeable) return command;
  for (const placed of words) {
    const why = placed.word.unreadable ? null : missing(placed, place.env['PATH'] ?? '');
    if (why !== null) {
      throw config_error(
        `--holdout (holdout) runs ${why}, so every iteration would record a failed holdout and no ` +
          'score. Check the command, and the path of the holdout script it runs',
      );
    }
  }
  return command;
}
