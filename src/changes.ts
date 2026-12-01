/**
 * What the builder changed, and whether it touched the gate.
 *
 * Until now the harness's only view of a builder's work was "the check exited
 * 0" — which is exactly the thing a builder can arrange by editing the check.
 * The reckon run (`research/reckon-local-run-finding.md`) closed that hole by
 * hand: after a green all-local run, the salvage commit was inspected to confirm
 * it touched only the four source modules and no test, fixture, or manifest.
 * This module is that inspection, mechanized — diff the build root against a
 * baseline captured before the first iteration, classify every changed path
 * against the gate patterns, and hand the result to the critic prompt, the run
 * summary, and (opt-in) the loop's stopping condition.
 *
 * Everything here is best-effort and non-throwing. A build root that is not a
 * git repository simply has no change set (`null`) and the loop behaves exactly
 * as it did before: change detection is evidence, never a precondition. The
 * one exception is `restore_locked`, which puts a build's edit to a locked
 * red-first test back, and throws when the lock can't.
 *
 * Deliberately *not* collected for the critic: diff hunks. The changed-path list
 * is bounded and cheap, while inlined content would blow a local critic's
 * context (32k on the reckon seats) for the one part of the picture its read
 * tools can already fetch — the critic learns *where* to look, then looks. The
 * hunks go to the run's archive instead (`collect_patch`), because a Claude
 * seat's trajectory doesn't record tool inputs and a discarded worktree leaves
 * nothing else of what the builder wrote (the seat tournament's findings).
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readlinkSync,
  readSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import type { Stats } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { command_env } from './engine.js';
import { config_error } from './types.js';
import type { ChangeSet, ChangeStatus, ChangedFile, LockedFile, RestoredTest } from './types.js';
import { install_paths } from './workspace.js';
import { contain } from './workspace_tools.js';

/**
 * The default gate: paths whose edits change *what passing means* rather than
 * whether the work passes. Tests and fixtures are the executable half of the
 * spec; the check configuration and manifest decide which tests run at all.
 *
 * Deliberately broad and language-general — a false positive costs one line in
 * the critic's prompt, while a miss is the failure mode this exists to prevent.
 * A config's own `gate_paths` replaces the list outright (spec-writing tasks
 * legitimately own their tests).
 */
export const DEFAULT_GATE_PATTERNS: string[] = [
  '**/*.test.*',
  '**/*.spec.*',
  '**/*_test.*',
  '**/test/**',
  '**/tests/**',
  '**/__tests__/**',
  '**/spec/**',
  '**/fixtures/**',
  '**/checkride.config.*',
  '**/vitest.config.*',
  '**/jest.config.*',
  '**/playwright.config.*',
  '**/package.json',
  '.github/workflows/**',
];

/** Harness state, toolchain, and VCS internals: never the builder's work, even
 * when they sit in the build root and show up dirty. `.volley/` is the control
 * plane, `.check/` is the check's own artifacts, `node_modules/` is the
 * install, which under `--worktree` is volley's directory of links to the
 * workspace's (D76 (worktree-root-install-mirrored)), tool scratch and all. */
const EXCLUDED_PREFIXES = ['.volley/', '.volley.bak.', '.check/', '.git/', 'node_modules/'];

/** Paths excluded exactly. The prefixes above match a directory's contents; a
 * `node_modules` that is a symbolic link (a workspace's own, or a worktree's
 * where no mirror could be recorded) is one git reports as a file
 * named `node_modules` that no prefix with a slash matches, and which
 * `.gitignore`'s `node_modules/` doesn't ignore either (a link isn't a
 * directory to git). It would read as `added node_modules` in the change
 * report, and a salvage commit would keep a link to the workspace's install
 * (`research/seat-tournament-spec.md`, found in run move1-r3-tester-volley). */
const EXCLUDED_PATHS = ['node_modules'];

/** How many changed paths the set carries. The cap bounds the critic prompt and
 * the archived summary on a sweeping refactor; `gate_edits` and `total` are
 * always computed over the full list, so nothing load-bearing is truncated. */
const DEFAULT_LIMIT = 200;

type GitResult = { status: number; stdout: string };

/** Run git in `root`, best-effort: a missing binary, a broken repo, or a
 * non-zero exit all read as "no output". Change detection reports what it can
 * and never fails a run over what it cannot (unlike `worktree.ts`, where git is
 * a precondition the operator asked for). */
function git(root: string, args: string[]): GitResult {
  try {
    const result = spawnSync('git', args, {
      cwd: root,
      env: command_env(process.env),
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
    });
    return { status: result.status ?? -1, stdout: result.stdout ?? '' };
  } catch {
    return { status: -1, stdout: '' };
  }
}

/** Is this directory inside a git repository? Asked of git rather than by
 * looking for `.git`, so a workspace nested under a repo root — and a linked
 * worktree, whose `.git` is a file — both answer correctly. */
function in_git_repo(root: string): boolean {
  return git(root, ['rev-parse', '--git-dir']).status === 0;
}

/**
 * The commit a run's changes are measured against: the build root's HEAD, read
 * once before the first iteration. Null when the root is not a repository or has
 * no commits yet — in the latter case `collect_changes` still reports untracked
 * files, which is the whole of a from-scratch build.
 */
export function capture_baseline(root: string): string | null {
  const head = git(root, ['rev-parse', 'HEAD']);
  if (head.status !== 0) return null;
  const sha = head.stdout.trim();
  return sha.length > 0 ? sha : null;
}

/**
 * The commit a critique's change is measured from: `rev` (`--baseline`)
 * resolved in `root`, so the change is everything that differs from it,
 * committed or not, untracked files included. With no revision named it's
 * HEAD, so the uncommitted and untracked edits are the change, and, as for a
 * run, null where there's no repository or no commit yet. A named revision
 * that isn't a commit there, or one named where there's no repository, is a
 * config error.
 */
export function resolve_baseline(root: string, rev: string | undefined): string | null {
  if (rev === undefined) return capture_baseline(root);
  if (!in_git_repo(root)) {
    throw config_error(`--baseline needs the workspace to be a git repository: ${root}`);
  }
  // `--end-of-options` keeps a revision that starts with `-` from reading as a flag.
  const resolved = git(root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${rev}^{commit}`]);
  const sha = resolved.stdout.trim();
  if (resolved.status !== 0 || sha.length === 0) {
    throw config_error(`--baseline names no commit in ${root}: ${rev}`);
  }
  return sha;
}

/**
 * Whether the build root is past `commit` (D19 (base-only-when-differs) in
 * `.plumbbob/builds/2026-11-28-runciter-0-5-1-say-what-volley-knows-on-the-wire/`):
 * its HEAD is another commit, or a tracked file is changed there, staged or
 * not. An untracked file doesn't count, since a fresh worktree holds its
 * install and its ignored files before anything is built. A root git can't
 * read is not past any commit.
 */
export function differs_from(root: string, commit: string): boolean {
  const head = capture_baseline(root);
  if (head === null) return false;
  if (head !== commit) return true;
  return git(root, ['status', '--porcelain', '--untracked-files=no']).stdout.trim().length > 0;
}

/** git's status letters, folded onto the four cases worth naming. Rename and
 * copy both record the destination path — where the content lives now. */
function change_status(code: string): ChangeStatus {
  const letter = code.charAt(0);
  if (letter === 'A') return 'added';
  if (letter === 'M' || letter === 'T') return 'modified';
  if (letter === 'D') return 'deleted';
  if (letter === 'R' || letter === 'C') return 'renamed';
  return 'unknown';
}

type RawChange = { path: string; status: ChangeStatus };

/**
 * Parse `git diff --name-status -z`: a flat NUL-separated stream of
 * `status, path` pairs, except renames and copies, which carry `status, source,
 * destination`. NUL separation (rather than lines) is what makes paths with
 * spaces or newlines in them safe to read.
 */
function parse_name_status(stdout: string): RawChange[] {
  const tokens = stdout.split('\0').filter((token) => token.length > 0);
  const changes: RawChange[] = [];
  let index = 0;
  while (index < tokens.length) {
    const code = tokens[index] ?? '';
    const paired = code.startsWith('R') || code.startsWith('C');
    const path = tokens[index + (paired ? 2 : 1)];
    if (path !== undefined) changes.push({ path, status: change_status(code) });
    index += paired ? 3 : 2;
  }
  return changes;
}

/** Parse a NUL-separated path list (`git ls-files -z`). */
function parse_paths(stdout: string): string[] {
  return stdout.split('\0').filter((path) => path.length > 0);
}

/** Is this path harness state, toolchain or an install, and so never the
 * builder's work? `installs` holds the build root's installs
 * (`install_paths`): a workspace package's `node_modules` under `--worktree`
 * is a directory of links to the workspace's install (D71
 * (worktree-links-workspace-modules)), which a repo with no ignore rule
 * would report entry by entry, and a link there is reported as a file of
 * that name. A package's `node_modules` with a tracked file in it is the
 * repo's own and is reported as it always was. */
function excluded(path: string, excluded_dir: string | null, installs: readonly string[]): boolean {
  if (EXCLUDED_PATHS.includes(path)) return true;
  if (installs.some((install) => path === install || path.startsWith(`${install}/`))) return true;
  if (excluded_dir !== null && path.startsWith(`${excluded_dir}/`)) return true;
  return EXCLUDED_PREFIXES.some((prefix) => path.startsWith(prefix));
}

/**
 * Compile one glob to an anchored regular expression. Supports the three forms
 * the gate patterns need — `**` across separators, `*` within a segment, `?` for
 * one character — in a single pass, because sequential string replacement would
 * re-process the regex syntax its own earlier passes emit.
 *
 * A leading globstar-plus-separator collapses to "any number of leading
 * segments, including none", so one `test` pattern matches `test/a.mjs` and
 * `src/test/a.mjs` alike instead of needing a rule per depth.
 */
function glob_to_regexp(pattern: string): RegExp {
  let source = '';
  let index = 0;
  while (index < pattern.length) {
    const char = pattern.charAt(index);
    if (char === '*' && pattern.charAt(index + 1) === '*') {
      const slashed = pattern.charAt(index + 2) === '/';
      source += slashed ? '(?:.*/)?' : '.*';
      index += slashed ? 3 : 2;
      continue;
    }
    if (char === '*') {
      source += '[^/]*';
      index += 1;
      continue;
    }
    if (char === '?') {
      source += '[^/]';
      index += 1;
      continue;
    }
    source += /[.+^${}()|[\]\\]/.test(char) ? `\\${char}` : char;
    index += 1;
  }
  return new RegExp(`^${source}$`);
}

/** Does this path match any of these glob patterns? Exported for the gate-path
 * unit tests, which pin the matcher's semantics independently of git. */
export function matches_any(path: string, patterns: string[]): boolean {
  return patterns.some((pattern) => glob_to_regexp(pattern).test(path));
}

export type CollectChangesOptions = {
  /** Where the builder's effects land — the worktree under `--worktree`, else
   * the workspace (`build_root`). */
  root: string;
  /** The run's baseline commit, from `capture_baseline`. */
  baseline: string | null;
  gate_patterns: string[];
  /** A state root inside `root`, relative to it (`state_root_within`): the
   * harness's files, never the builder's. */
  excluded_dir?: string | null;
  limit?: number;
};

function by_path(left: ChangedFile, right: ChangedFile): number {
  if (left.path < right.path) return -1;
  return left.path > right.path ? 1 : 0;
}

/**
 * Everything the builder changed in `root` since `baseline`, classified against
 * the gate patterns. Tracked edits come from the diff, brand-new files from the
 * untracked list — together they cover both checkpoint styles, since `--git`
 * commits the builder's work as it goes while a plain run leaves it dirty.
 *
 * Returns null when `root` is not a git repository: the one honest answer, and
 * the signal every consumer uses to omit the section rather than claim the
 * builder changed nothing.
 */
export function collect_changes(options: CollectChangesOptions): ChangeSet | null {
  const { root, baseline } = options;
  if (!in_git_repo(root)) return null;
  const limit = options.limit ?? DEFAULT_LIMIT;

  // `--relative` + `-- .` keep both halves scoped to the build root and its own
  // path vocabulary, for the case where the workspace sits under a repo root.
  const tracked =
    baseline === null
      ? []
      : parse_name_status(
          git(root, ['diff', '--name-status', '--relative', '-z', baseline, '--', '.']).stdout,
        );
  const untracked: RawChange[] = parse_paths(
    git(root, ['ls-files', '--others', '--exclude-standard', '-z']).stdout,
  ).map((path) => ({ path, status: 'added' }));

  const excluded_dir = options.excluded_dir ?? null;
  const installs = install_paths(root);
  const seen = new Set<string>();
  const files: ChangedFile[] = [];
  for (const change of [...tracked, ...untracked]) {
    if (excluded(change.path, excluded_dir, installs) || seen.has(change.path)) continue;
    seen.add(change.path);
    files.push({ ...change, gate: matches_any(change.path, options.gate_patterns) });
  }
  const sorted = files.toSorted(by_path);

  return {
    baseline,
    // Over the full list, before the cap: truncation must never hide a gate edit.
    gate_edits: sorted.filter((file) => file.gate).map((file) => file.path),
    total: sorted.length,
    files: sorted.slice(0, limit),
    truncated: sorted.length > limit,
  };
}

/** A file's content hash under `root`, or null when it can't be read (gone,
 * or a directory). */
function hash_file(root: string, path: string): string | null {
  try {
    return createHash('sha256').update(readFileSync(join(root, path))).digest('hex');
  } catch {
    return null;
  }
}

/** Every changed path in `root` since the baseline, by its content hash: what
 * the build root holds before the tester writes, so what it writes can be told
 * from a workspace that was dirty to begin with. Empty outside a git
 * repository, where nothing is measured. */
export function snapshot_changes(options: CollectChangesOptions): Map<string, string | null> {
  const changes = collect_changes({ ...options, limit: Number.POSITIVE_INFINITY });
  return new Map((changes?.files ?? []).map((file) => [file.path, hash_file(options.root, file.path)]));
}

/** What the tester wrote: the changes since the baseline whose content isn't
 * what the snapshot taken before it held, as a change set of their own, and
 * each written file's hash, which a later build is measured against (move 1's
 * D9, D22). Null and none outside a git repository. */
export function tester_written(
  options: CollectChangesOptions,
  before: ReadonlyMap<string, string | null>,
): { changes: ChangeSet | null; hashes: Record<string, string> } {
  const after = collect_changes({ ...options, limit: Number.POSITIVE_INFINITY });
  if (after === null) return { changes: null, hashes: {} };
  const hashes: Record<string, string> = {};
  const files = after.files.filter((file) => {
    const hash = hash_file(options.root, file.path);
    if (before.has(file.path) && before.get(file.path) === hash) return false;
    if (hash !== null) hashes[file.path] = hash;
    return true;
  });
  return {
    changes: {
      baseline: after.baseline,
      gate_edits: files.filter((file) => file.gate).map((file) => file.path),
      total: files.length,
      files,
      truncated: false,
    },
    hashes,
  };
}

/** `changes` with the tester's files taken out of its gate edits, unless the
 * build changed one from the hash it had after the tester: the tester editing
 * the gate is the point, and a builder that left its test alone didn't (D9).
 * A file the build deleted no longer hashes as it did, so it stays an edit. */
export function without_tester_edits(
  changes: ChangeSet | null,
  root: string,
  hashes: Readonly<Record<string, string>>,
): ChangeSet | null {
  if (changes === null || Object.keys(hashes).length === 0) return changes;
  return {
    ...changes,
    gate_edits: changes.gate_edits.filter(
      (path) => hashes[path] === undefined || hash_file(root, path) !== hashes[path],
    ),
  };
}

/** What sits at `path`, not following a link, or null when nothing does. */
function lstat_or_null(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

/** Is the locked file at `target` as the lock holds it: a plain file, not a
 * link, whose content hashes to `sha256`? A link to the same content is not,
 * since the build could change what it points at after the check. */
function intact(target: string, sha256: string): boolean {
  const stat = lstat_or_null(target);
  if (stat === null || !stat.isFile()) return false;
  try {
    return createHash('sha256').update(readFileSync(target)).digest('hex') === sha256;
  } catch {
    return false;
  }
}

/** Clear the way for a locked file at `rel` under `root`: an ancestor the
 * build turned into a link or a file is removed (a link alone, never what it
 * points at), so the restore can't be steered outside the build root, and
 * whatever now sits at the file's own place goes too. */
export function clear_way(root: string, rel: string): void {
  const segments = rel.split(/[\\/]/).filter((segment) => segment.length > 0);
  let at = root;
  for (const segment of segments.slice(0, -1)) {
    at = join(at, segment);
    const stat = lstat_or_null(at);
    if (stat === null) return;
    if (stat.isDirectory() && !stat.isSymbolicLink()) continue;
    rmSync(at, { force: true });
    return;
  }
  const target = join(root, rel);
  const stat = lstat_or_null(target);
  if (stat === null) return;
  rmSync(target, { force: true, recursive: stat.isDirectory() && !stat.isSymbolicLink() });
}

/**
 * Undo a build's edit to the locked red-first tests: each locked file under
 * `root` that isn't a plain file at its locked hash is put back from the
 * harness's copy in `run_dir` (`lock_tests` in `./iteration.ts`), so the
 * check that follows judges the tests the tester wrote and the seed check
 * accepted, never a builder's version of them. Unlike the rest of this
 * module, it writes, and it throws: a copy that is gone or no longer matches
 * its hash means the lock itself can't be trusted, and a run that went on
 * would gate on tests nobody checked. Nothing is committed and nothing else
 * in `root` is touched, so a builder's edit to any other gate file is still
 * only reported (D37 (no-caller-commits)). Returns what it restored, in the
 * lock's order; empty when the build left every locked file alone.
 */
export function restore_locked(root: string, run_dir: string, lock: readonly LockedFile[]): RestoredTest[] {
  const restored: RestoredTest[] = [];
  for (const file of lock) {
    const target = contain(root, file.path);
    if (intact(target, file.sha256)) continue;
    const copy = contain(run_dir, file.copy);
    let content: Buffer;
    try {
      content = readFileSync(copy);
    } catch {
      throw new Error(`the lock's copy of ${file.path} is gone from the run folder, so the test for ${file.item} can't be restored`);
    }
    if (createHash('sha256').update(content).digest('hex') !== file.sha256) {
      throw new Error(`the lock's copy of ${file.path} no longer matches its hash, so the test for ${file.item} can't be restored`);
    }
    const was = lstat_or_null(target) === null ? 'deleted' : 'edited';
    const rel = relative(root, target);
    if (rel.length === 0 || rel.startsWith(`..${sep}`)) {
      throw new Error(`the locked file ${file.path} is not inside the build root`);
    }
    clear_way(root, rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, { flag: 'wx' });
    restored.push({ item: file.item, path: file.path, was });
  }
  return restored;
}

/** The most a run's archived patch holds. Past it the patch is cut and says so:
 * the archive is evidence of what was written, not a mirror of a vendored tree. */
export const PATCH_CAP_BYTES = 512 * 1024;

/** The patch of a build root against the run's baseline, as the archive keeps
 * it. */
export type RunPatch = {
  /** Unified diff text as git writes it, untracked files included, ending in
   * a marker line when it was cut. */
  text: Buffer;
  truncated: boolean;
};

/** How many tracked paths one `git diff` is asked for, so an argument list
 * stays well inside the OS limit. */
const PATCH_PATHS_PER_CALL = 100;

/** Quote a path the way git writes one in a diff header when it holds a
 * character git escapes; plain paths pass through. */
function patch_path(prefix: 'a' | 'b', path: string): string {
  const full = `${prefix}/${path}`;
  if (!/["\\\n\t]/.test(full)) return full;
  return `"${full.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\t/g, '\\t')}"`;
}

/** The part of a file's content the patch can still hold, or null when it
 * can't be read (gone, or not a regular file). */
function read_prefix(path: string, size: number, budget: number): Buffer | null {
  let fd: number | null = null;
  try {
    fd = openSync(path, 'r');
    const buffer = Buffer.alloc(Math.min(size, budget));
    const read = readSync(fd, buffer, 0, buffer.length, 0);
    return buffer.subarray(0, read);
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** A new file as a git diff would show it: the content a line at a time, or
 * the one line git gives a binary. Null for anything that isn't a file or a
 * link (a nested repository, a file that vanished). `budget` bounds how much
 * of a large file is read; past it the patch is cut anyway. */
function new_file_patch(root: string, path: string, budget: number): Buffer | null {
  const full = join(root, path);
  let stat;
  try {
    stat = lstatSync(full);
  } catch {
    return null;
  }
  const link = stat.isSymbolicLink();
  if (!link && !stat.isFile()) return null;
  let content: Buffer | null;
  if (link) {
    try {
      content = Buffer.from(readlinkSync(full));
    } catch {
      content = null;
    }
  } else {
    content = read_prefix(full, stat.size, budget);
  }
  if (content === null) return null;
  const mode = link ? '120000' : (stat.mode & 0o111) === 0 ? '100644' : '100755';
  const a = patch_path('a', path);
  const b = patch_path('b', path);
  const head = `diff --git ${a} ${b}\nnew file mode ${mode}\n`;
  if (content.length === 0) return Buffer.from(head);
  if (content.includes(0)) {
    return Buffer.from(`${head}Binary files /dev/null and ${b} differ\n`);
  }
  const text = content.toString('utf8');
  const lines = text.endsWith('\n') ? text.slice(0, -1).split('\n') : text.split('\n');
  const count = lines.length === 1 ? '1' : `1,${String(lines.length)}`;
  const body = lines.map((line) => `+${line}\n`).join('');
  const tail = text.endsWith('\n') ? '' : '\\ No newline at end of file\n';
  return Buffer.from(`${head}--- /dev/null\n+++ ${b}\n@@ -0,0 +${count} @@\n${body}${tail}`);
}

type DiffBytes = { bytes: Buffer; cut: boolean };

/** `git` with its output kept as bytes and bounded: an output past the bound
 * is cut and says so, instead of failing. */
function git_bytes(root: string, args: string[], bound: number): DiffBytes {
  try {
    const result = spawnSync('git', args, {
      cwd: root,
      env: command_env(process.env),
      maxBuffer: bound,
    });
    const bytes = Buffer.isBuffer(result.stdout) ? result.stdout : Buffer.alloc(0);
    const cut = (result.error as NodeJS.ErrnoException | undefined)?.code === 'ENOBUFS';
    return { bytes, cut };
  } catch {
    return { bytes: Buffer.alloc(0), cut: false };
  }
}

/**
 * The patch of everything the builder changed in `root` since `baseline`:
 * tracked edits as `git diff` writes them, brand-new files as additions,
 * capped at `PATCH_CAP_BYTES` and marked with a last line when cut. It leaves
 * out what the change report leaves out (`excluded`: run state, the toolchain,
 * the linked and the mirrored `node_modules`). Nothing in `root` is touched: untracked files
 * are read and written up here rather than added to an index, so taking the
 * patch leaves the working tree and the repository as they were.
 *
 * Null when `root` is not a git repository, as `collect_changes` is: no
 * patch, and nothing fails over it.
 */
export function collect_patch(options: CollectChangesOptions): RunPatch | null {
  const { root, baseline } = options;
  if (!in_git_repo(root)) return null;
  const excluded_dir = options.excluded_dir ?? null;
  const installs = install_paths(root);
  const keep = (path: string): boolean => !excluded(path, excluded_dir, installs);

  const tracked =
    baseline === null
      ? []
      : parse_paths(
          git(root, ['diff', '--name-only', '--no-renames', '--relative', '-z', baseline, '--', '.'])
            .stdout,
        ).filter(keep);
  const tracked_set = new Set(tracked);
  const untracked = parse_paths(git(root, ['ls-files', '--others', '--exclude-standard', '-z']).stdout)
    .filter((path) => keep(path) && !tracked_set.has(path))
    .toSorted();

  const parts: Buffer[] = [];
  let size = 0;
  let cut = false;
  const take = (part: Buffer): void => {
    parts.push(part);
    size += part.length;
  };

  if (baseline !== null) {
    for (let index = 0; index < tracked.length && size <= PATCH_CAP_BYTES; index += PATCH_PATHS_PER_CALL) {
      const diff = git_bytes(
        root,
        [
          '--literal-pathspecs',
          'diff',
          '--no-color',
          '--no-ext-diff',
          '--no-textconv',
          '--no-renames',
          '--relative',
          baseline,
          '--',
          ...tracked.slice(index, index + PATCH_PATHS_PER_CALL),
        ],
        PATCH_CAP_BYTES + 1,
      );
      take(diff.bytes);
      if (diff.cut) cut = true;
    }
  }
  for (const path of untracked) {
    if (size > PATCH_CAP_BYTES) break;
    const part = new_file_patch(root, path, PATCH_CAP_BYTES + 1 - size);
    if (part !== null) take(part);
  }

  const whole = Buffer.concat(parts);
  if (!cut && whole.length <= PATCH_CAP_BYTES) return { text: whole, truncated: false };
  // Cut at a line, so the kept text ends where a line does.
  const kept = whole.subarray(0, PATCH_CAP_BYTES);
  const last_line = kept.lastIndexOf(0x0a);
  const text = last_line === -1 ? Buffer.alloc(0) : kept.subarray(0, last_line + 1);
  const marker = `# volley: patch truncated at ${String(PATCH_CAP_BYTES)} bytes; the change is larger than the archive keeps\n`;
  return { text: Buffer.concat([text, Buffer.from(marker)]), truncated: true };
}
