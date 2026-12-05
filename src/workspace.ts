/**
 * Workspace lifecycle: run-state initialization, stale-run
 * backup rotation, path helpers, and optional git checkpoints.
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { command_env } from './engine.js';
import { sign_config } from './trust.js';
import { check_error, config_error } from './types.js';
import type { ResolvedConfig } from './types.js';

/** A run id names the run's `volley/<run id>` branch and its state directory,
 * so it is held to what both take without quoting: letters, digits, `-`, and
 * `_`, starting with a letter or digit, so it never reads as an option and
 * never climbs out of the directory it names. */
export const RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/** The root each run's state sits under when `--state-dir` names none:
 * `$XDG_STATE_HOME/volley`, else `<home>/.local/state/volley`. A relative
 * `XDG_STATE_HOME` is ignored, as the XDG spec says. `home` is the host's by
 * default; the sandbox passes its container's to spell the same root inside. */
export function default_state_root(
  env: Readonly<Record<string, string | undefined>>,
  home: string = homedir(),
): string {
  const xdg = env['XDG_STATE_HOME'];
  const base = xdg !== undefined && isAbsolute(xdg) ? xdg : join(home, '.local', 'state');
  return join(base, 'volley');
}

/** What locates a run's state, as a structural subset of `ResolvedConfig` so a
 * resume can find a run before it has a whole config. */
export type StateLocation = Pick<ResolvedConfig, 'workspace' | 'state_dir' | 'run_id'>;

/** Where a run keeps its config, summary, trajectory, feedback, verdict, and
 * iterations: `<state_dir>/<run_id>/` under its state root, or, in the layout
 * older runs used (`state_dir` null), `<workspace>/.volley/`. */
export function run_state_dir(run: StateLocation): string {
  return run.state_dir === null ? join(run.workspace, '.volley') : join(run.state_dir, run.run_id);
}

export function state_path(run: StateLocation, ...parts: string[]): string {
  return join(run_state_dir(run), ...parts);
}

export function iteration_dir(run: StateLocation, iteration: number): string {
  return state_path(run, 'iterations', String(iteration).padStart(3, '0'));
}

/** A state root that sits inside `root` (the build root), as the path from
 * there in git's `/`-separated vocabulary, or null when it sits outside. A
 * root inside the tree would otherwise pass for the builder's work: listed in
 * the changes the critic reads, and committed by every `--git` checkpoint.
 * The legacy `.volley/` (`state_dir` null) is excluded by name already. */
export function state_root_within(root: string, state_dir: string | null): string | null {
  if (state_dir === null) return null;
  const path = relative(resolve(root), resolve(state_dir));
  if (path === '' || path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path)) return null;
  return path.split(sep).join('/');
}

/** `path` spelled the one way the filesystem knows it: the real path of its
 * nearest existing ancestor, symlinks followed and, where the filesystem
 * folds case, its case as stored, with the segments that don't exist yet
 * appended as written. */
export function canonical_path(path: string, hops = 0): string {
  const absolute = resolve(path);
  try {
    return realpathSync.native(absolute);
  } catch {
    // A link to what doesn't exist yet is judged by where it points, so a
    // directory made through it later lands where this said it would.
    const link = dangling_link(absolute);
    if (link !== null && hops < MAX_LINK_HOPS) return canonical_path(resolve(dirname(absolute), link), hops + 1);
    const parent = dirname(absolute);
    return parent === absolute ? absolute : join(canonical_path(parent, hops), basename(absolute));
  }
}

/** As many links as `canonical_path` follows before it stops, as the kernel
 * does at a loop. */
const MAX_LINK_HOPS = 40;

/** What the link at `path` points at, or null when `path` isn't a link. */
function dangling_link(path: string): string | null {
  try {
    return lstatSync(path).isSymbolicLink() ? readlinkSync(path) : null;
  } catch {
    return null;
  }
}

/** The platforms whose usual filesystems fold case, where `/Work` and `/work`
 * name one directory. */
const CASE_FOLDING_PLATFORMS: ReadonlySet<NodeJS.Platform> = new Set(['darwin', 'win32']);

/**
 * Whether `path` is `root` or lies anywhere below it, as the filesystem sees
 * them rather than as they are spelled: both are canonicalized
 * (`canonical_path`), so a path reached through a symlink is judged by where
 * it lands, and on darwin and win32 they are compared without regard to case.
 * What every refusal to put something hidden (a holdout's files, its record,
 * a sweep's holdout results) inside the workspace or the build root asks.
 * Unlike `state_root_within`, equality counts as inside.
 */
export function path_inside(root: string, path: string, platform: NodeJS.Platform = process.platform): boolean {
  const fold = CASE_FOLDING_PLATFORMS.has(platform) ? (p: string): string => p.toLowerCase() : (p: string): string => p;
  const rel = relative(fold(canonical_path(root)), fold(canonical_path(path)));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** The entries of a `node_modules` that a tool writes its own scratch into
 * (vitest's `.vite-temp`, vite's `.vite`, the `.cache` many tools share).
 * Where volley makes a `node_modules` of links to an install, these are left
 * out, so a tool that writes there writes beside the links and never through
 * one into the install. */
export const MODULES_SCRATCH: ReadonlySet<string> = new Set(['.vite', '.vite-temp', '.cache']);

/** Make `dest` a `node_modules` of links to the install at `install`: a real
 * directory with one link for each of the install's entries, a scope
 * directory and pnpm's `.pnpm` store each linked whole, and none for the
 * scratch entries (`MODULES_SCRATCH`). vitest's `node_modules/.vite-temp`,
 * say, is then made in `dest`, where the one running it may write, and
 * nothing is written through a link into the user's install. A worktree's
 * root `node_modules` is made this way (D76 (worktree-root-install-mirrored))
 * and so is a throwaway copy's (D73 (gate-command-in-the-copy)). Throws what
 * the filesystem throws. */
export function link_install_entries(install: string, dest: string): void {
  mkdirSync(dest);
  for (const name of readdirSync(install)) {
    if (MODULES_SCRATCH.has(name)) continue;
    symlinkSync(join(install, name), join(dest, name));
  }
}

/**
 * The `node_modules` under `root` that are an install and never the run's
 * work, as paths from it (D71 (worktree-links-workspace-modules)): the
 * root's and each workspace package's when it is a link, and each directory
 * volley itself mirrored into a worktree (`record_mirrors`). A `--worktree`
 * run mirrors the workspace's root install and each package's into the
 * worktree as a directory of links (D76 (worktree-root-install-mirrored)),
 * and none may reach a commit, the change report or the patch.
 * `.gitignore`'s `node_modules/` covers a mirrored directory but not a link,
 * which git doesn't see as a directory, and a repo with no ignore rule covers
 * neither, so the rule asks the disk and the record and not the ignore file.
 *
 * Any other real `node_modules` directory is the repo's own business, in a
 * plain run and in a worktree alike: what a builder writes there is left to
 * the repo's ignore rules, as it always was. So is a mirror that holds a
 * tracked file. A package is a directory with a tracked `package.json`.
 */
export function install_paths(root: string): string[] {
  const candidates = ['node_modules', ...package_dirs(root).map((pkg) => `${pkg}/node_modules`)];
  const linked = candidates.filter((path) => is_symlink(join(root, path)));
  return [...new Set([...linked, ...mirrored_paths(root)])];
}

/** The file, in a worktree's own git directory, that lists the package
 * `node_modules` volley mirrored into it. It sits outside the build root, so
 * a build can't add a directory of its own to the list. */
const MIRROR_RECORD = 'volley-mirrors.json';

/** One mirrored `node_modules`: where it was made, from the worktree's root,
 * and the directory's identity on disk, which a rename keeps. `born` is when
 * the directory was made: Linux hands a removed directory's inode number to
 * the next one made, so the number alone can't tell a mirror from a directory
 * a build made in its place. A record from before `born` has none. */
type MirrorEntry = { path: string; dev: string; ino: string; born?: string };
type DirectoryIdentity = { dev: string; ino: string; born: string };

/** Whether the directory with `identity` is the one `entry` recorded. */
function same_directory(entry: MirrorEntry, identity: DirectoryIdentity): boolean {
  if (entry.dev !== identity.dev || entry.ino !== identity.ino) return false;
  return entry.born === undefined || entry.born === identity.born;
}

/** The git directory of the linked worktree at `root`, read from its `.git`
 * file, or null when `root` is not one: a plain repository, whose `.git` is a
 * directory, or no repository at all. */
function worktree_git_dir(root: string): string | null {
  try {
    const dot_git = join(root, '.git');
    if (!lstatSync(dot_git).isFile()) return null;
    const named = /^gitdir: (.+)$/m.exec(readFileSync(dot_git, 'utf8'));
    return named?.[1] === undefined ? null : resolve(root, named[1].trim());
  } catch {
    return null;
  }
}

/** The identity of the real directory at `path`, or null when there is none
 * there: nothing, a file, or a link. */
function directory_identity(path: string): DirectoryIdentity | null {
  try {
    const entry = lstatSync(path, { bigint: true });
    return entry.isDirectory()
      ? { dev: String(entry.dev), ino: String(entry.ino), born: String(entry.birthtimeNs) }
      : null;
  } catch {
    return null;
  }
}

/**
 * Record the `node_modules` volley mirrored into the worktree at `root`, the
 * root's and each package's, each a path from it, replacing any earlier record. Only what is
 * recorded here counts as a mirror (`install_paths`), so a run without
 * `--worktree` has none. Returns false when the record can't be written, in
 * which case the mirrors are judged by the repo's ignore rules alone.
 */
export function record_mirrors(root: string, paths: readonly string[]): boolean {
  const git_dir = worktree_git_dir(root);
  if (git_dir === null) return false;
  const entries: MirrorEntry[] = paths.flatMap((path) => {
    const identity = directory_identity(join(root, path));
    return identity === null ? [] : [{ path, ...identity }];
  });
  try {
    write_atomic(join(git_dir, MIRROR_RECORD), `${JSON.stringify(entries, null, 2)}\n`);
    return true;
  } catch {
    return false;
  }
}

/** Whether the directory at `path`, from the worktree's root, is the one
 * volley made there and recorded (`record_mirrors`), by its identity on disk:
 * a directory a build made in its place is not. */
export function is_recorded_mirror(root: string, path: string): boolean {
  const identity = directory_identity(join(root, path));
  if (identity === null) return false;
  return recorded_mirrors(root).some((entry) => entry.path === path && same_directory(entry, identity));
}

/** The record `record_mirrors` wrote for the worktree at `root`; empty when
 * there is none or it can't be read. */
function recorded_mirrors(root: string): MirrorEntry[] {
  const git_dir = worktree_git_dir(root);
  if (git_dir === null) return [];
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(git_dir, MIRROR_RECORD), 'utf8'));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is MirrorEntry =>
        typeof entry === 'object' &&
        entry !== null &&
        typeof (entry as MirrorEntry).path === 'string' &&
        typeof (entry as MirrorEntry).dev === 'string' &&
        typeof (entry as MirrorEntry).ino === 'string' &&
        ['string', 'undefined'].includes(typeof (entry as MirrorEntry).born),
    );
  } catch {
    return [];
  }
}

/**
 * Where each recorded mirror is now, as paths from `root`. A mirror is the
 * directory volley made, known by its identity on disk and not by its path:
 * one whose package the build renamed or moved is found where it went, among
 * the untracked `node_modules` git lists, so its links to the workspace's
 * install stay out of the report and out of a commit there too. A directory
 * made in a mirror's place is not the mirror and is not named. Neither is a
 * mirror with a tracked file under it.
 */
function mirrored_paths(root: string): string[] {
  const recorded = recorded_mirrors(root);
  if (recorded.length === 0) return [];
  const same = (path: string, entry: MirrorEntry): boolean => {
    const identity = directory_identity(join(root, path));
    return identity !== null && same_directory(entry, identity);
  };
  const found: string[] = [];
  const moved: MirrorEntry[] = [];
  for (const entry of recorded) {
    if (same(entry.path, entry)) found.push(entry.path);
    else moved.push(entry);
  }
  if (moved.length > 0) {
    for (const path of untracked_modules_dirs(root)) {
      if (moved.some((entry) => same(path, entry))) found.push(path);
    }
  }
  const tracked = tracked_under(root, found);
  return found.filter((path) => !tracked.some((file) => file.startsWith(`${path}/`)));
}

/** Each `node_modules` below the top level of `root` that holds an untracked
 * file the repo doesn't ignore, as paths from it. None when git can't list
 * them. */
function untracked_modules_dirs(root: string): string[] {
  try {
    const listed = spawnSync('git', ['ls-files', '-z', '--others', '--exclude-standard'], {
      cwd: root,
      env: command_env(process.env),
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    if (listed.status !== 0 || typeof listed.stdout !== 'string') return [];
    const dirs = new Set<string>();
    for (const file of listed.stdout.split('\0')) {
      const parts = file.split('/');
      const at = parts.indexOf('node_modules');
      if (at > 0 && at < parts.length - 1) dirs.add(parts.slice(0, at + 1).join('/'));
    }
    return [...dirs];
  } catch {
    return [];
  }
}

/** The pathspec that keeps each install under `root` (`install_paths`) out of
 * volley's own commits, or none when `root` needs none. Without it
 * `git add -A` would commit the root's link to the workspace's absolute path,
 * and, in a repo with no ignore rule, every link of a mirrored package's
 * `node_modules`, wherever the build moved it. An install the repo already ignores is left off: git
 * stages nothing of it anyway, and an `add` whose pathspec names an ignored
 * path, exclusion or not, exits 1 (git 2.50), which a checkpoint reads as a
 * failure. */
export function linked_modules_pathspec(root: string): string[] {
  const installs = install_paths(root);
  const ignored = new Set(ignored_among(root, installs));
  return installs.filter((path) => !ignored.has(path)).map((path) => `:(exclude,literal)${path}`);
}

/** The ones of `paths`, from `root`, that the repo's ignore rules cover. None
 * when there are no paths or git can't say. */
function ignored_among(root: string, paths: string[]): string[] {
  if (paths.length === 0) return [];
  try {
    const checked = spawnSync('git', ['check-ignore', '-z', '--stdin'], {
      cwd: root,
      env: command_env(process.env),
      encoding: 'utf8',
      input: paths.map((path) => `${path}\0`).join(''),
    });
    if (typeof checked.stdout !== 'string') return [];
    return checked.stdout.split('\0').filter((path) => path !== '');
  } catch {
    return [];
  }
}

function is_symlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/** The tracked files under the directories `dirs`, as paths from `root`, each
 * directory read as written. None when there are no directories or git can't
 * list them. */
function tracked_under(root: string, dirs: string[]): string[] {
  if (dirs.length === 0) return [];
  try {
    const listed = spawnSync('git', ['--literal-pathspecs', 'ls-files', '-z', '--', ...dirs], {
      cwd: root,
      env: command_env(process.env),
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
    });
    if (listed.status !== 0 || typeof listed.stdout !== 'string') return [];
    return listed.stdout.split('\0').filter((file) => file !== '');
  } catch {
    return [];
  }
}

/**
 * The workspace's packages in the git tree at `root`, as paths from it: each
 * directory below the root with a tracked `package.json`, outside any
 * `node_modules`. A pnpm, npm or yarn workspace's packages are such
 * directories whatever globs name them, so nothing reads the workspace's own
 * config to find them. None when git can't list the tree.
 */
export function package_dirs(root: string): string[] {
  let listed: ReturnType<typeof spawnSync>;
  try {
    listed = spawnSync('git', ['ls-files', '-z', '--', ':(glob)**/package.json'], {
      cwd: root,
      env: command_env(process.env),
      encoding: 'utf8',
    });
  } catch {
    return [];
  }
  if (listed.status !== 0 || typeof listed.stdout !== 'string') return [];
  const dirs = listed.stdout
    .split('\0')
    .filter((file) => file !== '')
    .map((file) => dirname(file))
    .filter((dir) => dir !== '.' && !dir.split('/').includes('node_modules'));
  return [...new Set(dirs)].toSorted();
}

/** Filesystem-safe timestamp for `.bak.<stamp>` rotation names. Shared by the
 * run-state rotation here and the worktree rotation so both preserve
 * prior state under the same never-destroy naming. */
export function backup_stamp(date: Date = new Date()): string {
  return date.toISOString().replace(/[:.]/g, '-');
}

/** Write `text` to `path` by rename: into a temporary name beside it, then
 * renamed over it, so a reader sees the old file or the new one and never a
 * half-written one (D14 (atomic-verdict-writes) in
 * `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/`).
 * The temporary name sits in the same directory, so the rename never crosses
 * a filesystem. A write that fails leaves no temporary file behind. */
/** Keep `content` at `copy`, a path from `run_dir` under its `folder`, by
 * rename (D14 (atomic-verdict-writes)), its folders made as needed. A path
 * that would land outside `folder` throws `refusal`: the harness can't hold
 * the file there, so it can't be trusted to stay as written. */
export function keep_in_run(run_dir: string, folder: string, copy: string, content: string, refusal: string): void {
  const destination = join(run_dir, copy);
  if (relative(join(run_dir, folder), destination).startsWith('..')) throw new Error(refusal);
  mkdirSync(dirname(destination), { recursive: true });
  write_atomic(destination, content);
}

export function write_atomic(path: string, text: string): void {
  const temp = join(dirname(path), `.${basename(path)}.${String(process.pid)}.${randomBytes(4).toString('hex')}.tmp`);
  try {
    writeFileSync(temp, text);
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** Fresh-run initialization: rotate a stale state directory aside (a prior
 * `.volley/` becomes `.volley.bak.<stamp>`), then create the directory tree.
 * Under a state root each run has a directory of its own, so only a reused
 * `--run-id` ever finds one to rotate. An empty one is used as it is: that is
 * what a contained run is handed when its run directory is the mount, which
 * can't be renamed. Resume runs skip rotation (`preserve: true`). */
export function initialize_run_state(
  run: StateLocation,
  options: { preserve?: boolean } = {},
): void {
  const dir = run_state_dir(run);
  if (existsSync(dir) && options.preserve !== true && readdirSync(dir).length > 0) {
    renameSync(dir, `${dir}.bak.${backup_stamp()}`);
  }
  if (run.state_dir !== null && !existsSync(run.state_dir)) {
    // Trajectories hold prompts and tool output, so a root volley creates is
    // its user's alone, as the XDG spec asks of a state directory.
    mkdirSync(run.state_dir, { recursive: true, mode: 0o700 });
  }
  mkdirSync(join(dir, 'iterations'), { recursive: true });
}

/** Beside a run's `config.json`: this machine's signature over it
 * (`./trust.ts`), which a host-side resume checks before it trusts the
 * config. */
export const CONFIG_SIGNATURE = 'config.sig';

/** Record the run's config, signed when volley runs on the host. Returns
 * whether it was signed: inside the sandbox it never is, and on the host only
 * when the machine's key can't be read or created. A signature a reused run
 * directory held from before is removed rather than left to vouch for this
 * config. */
export function write_resolved_config(
  config: ResolvedConfig,
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  const record = {
    version: config.version,
    run_id: config.run_id,
    started_at: config.started_at,
    mode: config.mode,
    prompt: config.prompt,
    criteria: config.criteria,
    check: config.check,
    check_resolved: config.check_resolved,
    builder_model: config.builder_model,
    builder_provider: config.builder_provider,
    builder_url: config.builder_url,
    builder_max_steps: config.builder_max_steps,
    builder_max_tool_calls: config.builder_max_tool_calls,
    builder_max_output_tokens: config.builder_max_output_tokens,
    builder_trim_history: config.builder_trim_history,
    effort_ladder: config.effort_ladder,
    ladder: config.ladder,
    critic_model: config.critic_model,
    critic_provider: config.critic_provider,
    critic_url: config.critic_url,
    critic_effort: config.critic_effort,
    tester_model: config.tester_model,
    // Recorded only when on, so a run without it writes the record it did
    // before; a resumed lean run keeps its lean seats.
    ...(config.lean_seats ? { lean_seats: true } : {}),
    // Recorded only when on, as lean seats are; a resumed probed run keeps
    // its prober.
    ...(config.probe ? { probe: true } : {}),
    ...(config.lean ? { lean: true } : {}),
    ...(config.pin ? { pin: true } : {}),
    ...(config.spec ? { spec: true } : {}),
    ...(config.steps ? { steps: true } : {}),
    // Kept so a resumed run keeps scoring. The state directory is outside the
    // workspace whenever a holdout is set, so no seat reads it here.
    ...(config.holdout !== null ? { holdout: config.holdout } : {}),
    // Recorded only on the full run, so every other run writes the record it
    // did before, and a resumed full run resumes as one, with its seats'
    // models and its hidden share.
    ...(config.verify === 'always' ? { verify: config.verify } : {}),
    ...(config.hidden_share !== undefined ? { hidden_share: config.hidden_share } : {}),
    ...(config.contract_model !== undefined ? { contract_model: config.contract_model } : {}),
    ...(config.verifier_model !== undefined ? { verifier_model: config.verifier_model } : {}),
    ...(config.review_model !== undefined ? { review_model: config.review_model } : {}),
    ...(config.verifier_allow_hosts !== undefined ? { verifier_allow_hosts: config.verifier_allow_hosts } : {}),
    builder_permission_mode: config.builder_permission_mode,
    critic_preset: config.critic_preset,
    critic_prompt_path: config.critic_prompt_path,
    max_iterations: config.max_iterations,
    max_cost_usd: config.max_cost_usd,
    git_checkpoints: config.git_checkpoints,
    worktree: config.worktree,
    discard_worktree: config.discard_worktree,
    gate_paths: config.gate_paths,
    fail_on_gate_edit: config.fail_on_gate_edit,
    sandbox_image: config.sandbox_image,
    state_dir: config.state_dir,
    workspace: config.workspace,
  };
  const text = `${JSON.stringify(record, null, 2)}\n`;
  writeFileSync(state_path(config, 'config.json'), text);
  const signature = sign_config(text, env);
  if (signature === null) {
    rmSync(state_path(config, CONFIG_SIGNATURE), { force: true });
    return false;
  }
  writeFileSync(state_path(config, CONFIG_SIGNATURE), `${signature}\n`);
  return true;
}

/** The identity volley's own commits fall back to. git won't commit without a
 * name and an email, and the sandbox image carries no git config, so inside
 * it a checkpoint or a worktree's salvage commit failed outright; a machine
 * never set up for git can be the same. `.invalid` is reserved, so the email
 * can't reach anyone. */
const FALLBACK_IDENTITY: ReadonlyArray<readonly [string, string]> = [
  ['user.name', 'volley'],
  ['user.email', 'volley@volley.invalid'],
];

/** The `-c` flags that give a commit in `cwd` the fallback identity for each
 * part git has no value for. One the repo or the user configured wins, and so
 * does a `GIT_AUTHOR_*` or `GIT_COMMITTER_*` variable, which git ranks above
 * any config. Put them ahead of the subcommand. */
export function commit_identity(cwd: string): string[] {
  return FALLBACK_IDENTITY.flatMap(([key, value]) => {
    const set = spawnSync('git', ['config', '--get', key], {
      cwd,
      env: command_env(process.env),
      encoding: 'utf8',
    });
    return set.status === 0 && set.stdout.trim() !== '' ? [] : ['-c', `${key}=${value}`];
  });
}

/**
 * `--git`: commit everything under `root` after a phase (`git -C <root>`, run
 * here via the spawn `cwd`). `root` is the build root (`build_root`): the
 * workspace on the default path, or the per-run worktree under `--worktree`, so
 * checkpoints land on the worktree branch rather than the workspace's.
 * A checkpoint with nothing to commit is fine; a missing git binary or repo is
 * not. `excluded_dir` (from `state_root_within`) keeps a state root inside the
 * tree out of the commit; `:/` keeps the rest of the staging repo-wide, as a
 * bare `git add -A` is, and `literal` reads the path as written, wildcards and
 * all.
 */
export function git_checkpoint(root: string, message: string, excluded_dir: string | null = null): void {
  if (!existsSync(join(root, '.git'))) {
    // `.git` is a directory in the workspace and a file in a linked worktree;
    // existsSync accepts both.
    throw config_error(`git checkpoints require a git repository: ${root}`);
  }
  const excluded = [
    ...(excluded_dir === null ? [] : [`:(exclude,literal)${excluded_dir}`]),
    ...linked_modules_pathspec(root),
  ];
  const pathspec = excluded.length === 0 ? [] : ['--', ':/', ...excluded];
  const add = spawnSync('git', ['add', '-A', ...pathspec], { cwd: root, env: command_env(process.env) });
  if (add.error !== undefined || add.status !== 0) {
    throw check_error(`git add failed: ${add.stderr?.toString() ?? String(add.error)}`);
  }
  const commit = spawnSync('git', [...commit_identity(root), 'commit', '-m', message, '--no-verify'], {
    cwd: root,
    env: command_env(process.env),
  });
  // Exit 1 with "nothing to commit" is a no-op iteration, not a failure. So is
  // "nothing added to commit", which git says instead when the only untracked
  // files left are the state root `excluded_dir` kept out.
  if (commit.error !== undefined) {
    throw check_error(`git commit failed to start: ${String(commit.error)}`);
  }
  const out = `${commit.stdout?.toString() ?? ''}${commit.stderr?.toString() ?? ''}`;
  if (commit.status !== 0 && !/nothing (?:added )?to commit/.test(out)) {
    throw check_error(`git commit failed: ${out.trim()}`);
  }
}

/**
 * Integration — bring a successful `--worktree --git` run's effects onto the
 * workspace branch. The per-phase checkpoints on `branch` are the raw
 * audit/replay trail; here they collapse into a single squash commit
 * (`git merge --squash` then `commit`) on the workspace's current branch. The
 * shared object store makes this a local, fetch-free merge, and — because the
 * workspace branch never moved during the run (checkpoints went to the phase
 * branch) — it is conflict-free by construction. A run whose phase branch has no
 * new commits integrates to a no-op. Only successful runs integrate; an
 * abandoned run's branch is discarded wholesale by the teardown trio instead.
 */
export function integrate_worktree(workspace: string, branch: string, message: string): void {
  if (!existsSync(join(workspace, '.git'))) {
    throw config_error(`--worktree integration requires a git repository: ${workspace}`);
  }
  const squash = spawnSync('git', ['merge', '--squash', branch], {
    cwd: workspace,
    env: command_env(process.env),
    encoding: 'utf8',
  });
  if (squash.error !== undefined) {
    throw check_error(`git merge --squash failed to start: ${String(squash.error)}`);
  }
  if (squash.status !== 0) {
    throw check_error(
      `git merge --squash ${branch} failed: ${(squash.stderr || squash.stdout).trim()}`,
    );
  }
  const commit = spawnSync('git', [...commit_identity(workspace), 'commit', '-m', message, '--no-verify'], {
    cwd: workspace,
    env: command_env(process.env),
    encoding: 'utf8',
  });
  if (commit.error !== undefined) {
    throw check_error(`git commit failed to start: ${String(commit.error)}`);
  }
  // An empty phase branch stages nothing; "nothing to commit" is a no-op.
  const out = `${commit.stdout ?? ''}${commit.stderr ?? ''}`;
  if (commit.status !== 0 && !out.includes('nothing to commit')) {
    throw check_error(`git commit failed: ${out.trim()}`);
  }
}
