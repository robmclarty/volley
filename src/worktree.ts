/**
 * Git-worktree orchestration: isolate a builder run's
 * *effects* on a per-run branch checked out into a sibling worktree, then tear
 * the whole thing down when the run ends. The worktree lifecycle wraps the
 * fascicle loop — it is not itself a loop — so these are straight-line git
 * subprocess calls and the flow's no-loops rule is unaffected.
 *
 * Teardown is not one behaviour but three, decided by `worktree_fate` and
 * predicted out loud by `report_worktree_fate` before any model spend: a
 * converged `--worktree --git` run *integrates* (the orchestrator squash-merges,
 * then the branch is discarded), a `--discard-worktree` run *discards*, and a
 * plain `--worktree` run *salvages* — its work was never integrated and lives
 * nowhere else, so teardown commits it onto the run branch and keeps the branch
 * instead of force-deleting the build. Everything that did not converge still
 * discards wholesale.
 */
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { command_env } from './engine.js';
import { check_error, config_error } from './types.js';
import {
  MODULES_SCRATCH,
  backup_stamp,
  commit_identity,
  is_recorded_mirror,
  link_install_entries,
  linked_modules_pathspec,
  package_dirs,
  record_mirrors,
} from './workspace.js';

/** A live worktree: the checked-out path and the branch it holds. */
export type WorktreeHandle = {
  path: string;
  branch: string;
};

/** The sibling directory a run's worktree is checked out into — one per
 * workspace, alongside it so it never nests inside the repo's own tree. */
export function worktree_path(workspace: string): string {
  return `${resolve(workspace)}.worktree`;
}

/** The per-run branch name (one named branch per phase). Derived from the
 * run id so it is stable across a resume. */
export function worktree_branch(run_id: string): string {
  return `volley/${run_id}`;
}

/**
 * The directory the builder's *effects* land in: the run's worktree
 * when `--worktree` is on, else the workspace itself. This is the containment
 * root the builder/critic file tools resolve through `contain()` and the
 * `bash` tool's cwd — re-pointing it moves writes into the worktree without
 * disturbing the workspace. The check, the change report, and the checkpoints
 * follow it there; the run's state stays wherever `state_dir` puts it.
 */
export function build_root(workspace: string, worktree: boolean): string {
  return worktree ? worktree_path(workspace) : workspace;
}

/** The variable pnpm 11 reads to decide whether `pnpm exec` and `pnpm run`
 * check that dependencies are current before they run. */
const PNPM_VERIFY_DEPS_VAR = 'pnpm_config_verify_deps_before_run';

/**
 * The variables the check and the builder's shell need when the build root's
 * `node_modules` is the workspace's, mirrored in by `create_worktree`, and
 * none otherwise. pnpm 11 records the project root in
 * `node_modules/.pnpm-workspace-state-v1.json`; in the worktree the root is
 * another path, so `pnpm exec` judges the dependencies out of date and runs
 * `pnpm install`, which asks to purge the modules directory, which is
 * volley's mirror of the workspace's. With no TTY it aborts and the check exits 1 before it runs (seen on
 * volley 0.12.0 itself, in a `--worktree` run of a pnpm 11 repo). Turning the
 * verification off for these processes lets `pnpm exec` run against the
 * install as it stands.
 *
 * Asked of the disk, after the worktree exists: only volley's mirror of the
 * workspace's own `node_modules` counts (`linked_modules`), so a worktree
 * with a real install is left alone, and so is every run without
 * `--worktree`. A workspace whose `node_modules` is itself a link elsewhere
 * counts too: the mirror's links lead to the same place, and pnpm's state
 * file still records the workspace's root.
 */
export function linked_modules_env(workspace: string, worktree: boolean): Record<string, string> {
  return linked_install_env(linked_modules(workspace, worktree));
}

/** The same variables for a caller that already holds the answer: the real
 * path of the install a tree's `node_modules` links to, or null when it links
 * to none. The verifier's copy and the seed's checkout are such trees. */
export function linked_install_env(linked: string | null): Record<string, string> {
  return linked === null ? {} : { [PNPM_VERIFY_DEPS_VAR]: 'false' };
}

/** The files pnpm writes beside an install to record the project's root:
 * `-v1` since pnpm 10.x, unversioned before it. */
const PNPM_STATE_FILES = ['.pnpm-workspace-state-v1.json', '.pnpm-workspace-state.json'];

/** Whether `root` holds a pnpm install: its `node_modules` carries the file
 * in which pnpm records where the project is. */
export function holds_pnpm_install(root: string): boolean {
  return PNPM_STATE_FILES.some((name) => existsSync(join(root, 'node_modules', name)));
}

/**
 * The same variables for a command that runs in a copy of a tree, or in a
 * seat's copy: set when the tree's `node_modules` links to an install
 * (`linked`, non-null) or holds a pnpm install of its own, and none
 * otherwise (D25 (copied-install-not-reverified) in
 * `.plumbbob/builds/2026-11-28-runciter-0-5-1-say-what-volley-knows-on-the-wire/`).
 * A copy is the same install at another path, so the root pnpm recorded no
 * longer matches, and `pnpm run` or `pnpm exec` installs again before it
 * runs: with no network, as in a seat's sandbox, that fails, and with one it
 * rewrites the copy's install under the command being judged. `root` is the
 * tree or its copy, since both hold the same file. On a live run through
 * runciter (2026-11-30), whose worktree holds a real install, the
 * verifier's `pnpm vitest` reached for the network and was denied. A build
 * root's own check runs where the install was made and takes none of this.
 */
export function copied_install_env(root: string, linked: string | null): Record<string, string> {
  return linked !== null || holds_pnpm_install(root) ? { [PNPM_VERIFY_DEPS_VAR]: 'false' } : {};
}

/** The real path of the workspace's `node_modules` when the worktree's
 * `node_modules` is volley's own way to it, and null otherwise: no
 * `--worktree`, a real install in the worktree, a directory a build made in
 * the mirror's place, or a link the builder pointed somewhere else. Volley's
 * way is the mirror `create_worktree` makes and records, a real directory of
 * links to the install's entries (D76 (worktree-root-install-mirrored)), or,
 * where no record could be written, one link to the whole install. */
export function linked_modules(workspace: string, worktree: boolean): string | null {
  if (!worktree) return null;
  try {
    const path = worktree_path(workspace);
    const modules = join(path, 'node_modules');
    const real = realpathSync(join(resolve(workspace), 'node_modules'));
    if (lstatSync(modules).isSymbolicLink()) return realpathSync(modules) === real ? real : null;
    return is_recorded_mirror(path, 'node_modules') ? real : null;
  } catch {
    return null;
  }
}

/** What becomes of a *successful* `--worktree` run's effects. Any other
 * outcome — cost cap, budget, interrupt, error — always discards: an abandoned
 * phase's branch is thrown away wholesale, as it always has been. */
export type WorktreeFate = 'none' | 'integrate' | 'salvage' | 'discard';

/** The config fields the fate turns on, as a structural subset of
 * `ResolvedConfig` so the decision is testable without a whole config. */
export type WorktreeFateConfig = {
  worktree: boolean;
  git_checkpoints: boolean;
  discard_worktree: boolean;
};

/**
 * Which of the three outcomes a converged run gets:
 *
 * - `integrate` — `--worktree --git`: the phase branch's checkpoints squash-merge
 *   onto the workspace branch (`integrate_worktree`), then teardown discards it.
 * - `discard` — `--discard-worktree`: the effects go away with the branch. What
 *   `volley matrix` sweeps with: isolate the effects, keep only verdicts.
 * - `salvage` — `--worktree` alone: nothing integrates, and the worktree holds the
 *   run's only copy of its work, so teardown commits that onto the run branch and
 *   keeps it rather than force-deleting a green run's build.
 *
 * `--git` wins over `--discard-worktree`, so the documented `--worktree --git`
 * integrate path is untouched by asking for a throw-away run.
 */
export function worktree_fate(config: WorktreeFateConfig): WorktreeFate {
  if (!config.worktree) return 'none';
  if (config.git_checkpoints) return 'integrate';
  if (config.discard_worktree) return 'discard';
  return 'salvage';
}

/** The run branch as a *prediction* can name it: `--dry-run` resolves its own
 * run id, which is not the id the real run will get, so the notice names the
 * pattern and the post-run report names the branch. */
const RUN_BRANCH_PATTERN = 'volley/<run id>';

export type WorktreeNotice = { level: 'info' | 'warn'; message: string };

/**
 * What this run will do with its effects, in one line, said before any model
 * spend — the same predict-at-dry-run/warn-at-run-start shape as the local-critic
 * seat canary and the `num_ctx` guard. `salvage` is a warning, not an
 * info line: `--worktree` without `--git` integrates nothing, and it is the one
 * fate an operator is likely to have configured by accident.
 */
export function worktree_notice(config: WorktreeFateConfig): WorktreeNotice | null {
  const fate = worktree_fate(config);
  if (fate === 'none') return null;
  if (fate === 'integrate') {
    return {
      level: 'info',
      message:
        'worktree: --worktree --git — a successful run squash-merges its run branch onto the ' +
        'workspace branch at teardown; any other outcome is discarded.',
    };
  }
  if (fate === 'discard') {
    return {
      level: 'info',
      message:
        'worktree: --discard-worktree — the run builds in an isolated worktree whose effects are ' +
        'thrown away at teardown, converged or not. Verdicts only; no branch is kept.',
    };
  }
  return {
    level: 'warn',
    message:
      'worktree: --worktree without --git — a successful run will NOT be integrated into the ' +
      'workspace branch, and the builder writes only inside the sibling worktree, so your working ' +
      `tree stays as it is. The run's work is committed onto its own branch (${RUN_BRANCH_PATTERN}) ` +
      'at teardown and left there for `git switch` / `git cherry-pick`. Add --git to squash-merge ' +
      'it onto the workspace branch instead, or --discard-worktree to throw it away deliberately.',
  };
}

/** The renderer channels a notice writes through — structurally satisfied by
 * `Renderer`, so this module stays independent of the render layer. */
export type NoticeSink = {
  info: (message: string) => void;
  warn: (message: string) => void;
};

/** Emit the run's worktree fate on the channel its severity deserves (nothing at
 * all when `--worktree` is off). Called from the `--dry-run` preflight and again
 * at run start, so the outcome is predicted whether or not the operator dry-ran. */
export function report_worktree_fate(config: WorktreeFateConfig, sink: NoticeSink): void {
  const notice = worktree_notice(config);
  if (notice === null) return;
  if (notice.level === 'warn') {
    sink.warn(notice.message);
    return;
  }
  sink.info(notice.message);
}

type GitResult = { status: number; stdout: string; stderr: string };

/** Run git in `cwd`. A missing git binary is a precondition failure (like the
 * missing-repo guard); a non-zero exit is left to the caller to interpret. */
function git(cwd: string, args: string[]): GitResult {
  const result = spawnSync('git', args, { cwd, env: command_env(process.env), encoding: 'utf8' });
  if (result.error !== undefined) {
    throw config_error(`git is required for --worktree but could not run: ${String(result.error)}`);
  }
  return { status: result.status ?? -1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

/** Run git and throw on a non-zero exit, surfacing git's own diagnostics. */
function git_ok(cwd: string, args: string[]): GitResult {
  const result = git(cwd, args);
  if (result.status !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim();
    throw check_error(`git ${args.join(' ')} failed: ${detail}`);
  }
  return result;
}

/** Best-effort git for teardown: swallows both spawn and exit failures so the
 * idempotent trio never throws out of a run's `finally`. Still reports what it
 * can — a spawn failure reads as a non-zero exit with no output — so the salvage
 * path can interrogate the repo without reintroducing a throw. */
function git_quiet(cwd: string, args: string[]): GitResult {
  try {
    const result = spawnSync('git', args, { cwd, env: command_env(process.env), encoding: 'utf8' });
    return { status: result.status ?? -1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
  } catch {
    // Teardown is cleanup; never mask the run's real outcome.
    return { status: -1, stdout: '', stderr: '' };
  }
}

function branch_exists(repo: string, branch: string): boolean {
  return git(repo, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]).status === 0;
}

/**
 * Check `branch` out into a fresh worktree at `worktree_path(workspace)`.
 *
 * Rotate-on-conflict: a leftover worktree directory or branch from a
 * crashed run is renamed aside under a `.bak.<stamp>` name — never destroyed —
 * before the fresh one is created, mirroring `.volley.bak.<stamp>`.
 */
export function create_worktree(options: {
  workspace: string;
  branch: string;
  base?: string;
  log?: (message: string) => void;
  warn?: (message: string) => void;
}): WorktreeHandle {
  const repo = resolve(options.workspace);
  if (!existsSync(join(repo, '.git'))) {
    throw config_error(`--worktree requires the workspace to be a git repository: ${repo}`);
  }
  const path = worktree_path(repo);
  const base = options.base ?? 'HEAD';
  const log = options.log ?? (() => {});

  // Preserve a leftover directory (possibly dirty), then drop its now-dangling
  // registration so `worktree add` sees a clean slate.
  if (existsSync(path)) {
    const backup = `${path}.bak.${backup_stamp()}`;
    renameSync(path, backup);
    git(repo, ['worktree', 'prune']);
    log(`worktree: rotated existing ${path} aside to ${backup}`);
  }
  // Preserve a leftover branch's commits rather than clobbering with `-B`.
  if (branch_exists(repo, options.branch)) {
    const backup_branch = `${options.branch}.bak.${backup_stamp()}`;
    git_ok(repo, ['branch', '-m', options.branch, backup_branch]);
    log(`worktree: rotated existing branch ${options.branch} aside to ${backup_branch}`);
  }

  git_ok(repo, ['worktree', 'add', '-b', options.branch, path, base]);

  link_installs(repo, path, log, options.warn ?? log);

  return { path, branch: options.branch };
}

/**
 * Give the worktree at `path` the workspace's installs, where it has none of
 * its own. The toolchain rides along: `node_modules` is untracked, so a fresh
 * checkout has none. The workspace's root install is mirrored in
 * (`mirror_root_install`), so the deterministic check (which runs at the
 * build root) and the builder's `bash` can run the project toolchain without
 * a per-run re-install, and each package's is mirrored too
 * (`mirror_package_modules`). The mirrors are recorded (`record_mirrors`), so
 * the change report, the patch and volley's commits leave out exactly the
 * directories made here and no other, and `linked_modules` knows the root's
 * for the workspace's install.
 *
 * With no record the root's mirror would be a directory nothing can tell
 * from a build's own, so it is taken back and the install linked whole, as
 * it was before D76 (worktree-root-install-mirrored): the gate and the seats
 * still run, and a sandboxed tool's scratch write in `node_modules` fails.
 */
function link_installs(repo: string, path: string, log: (message: string) => void, warn: (message: string) => void): void {
  const modules = join(repo, 'node_modules');
  const root_mirror = join(path, 'node_modules');
  const wanted = existsSync(modules) && !existsSync(root_mirror) && !is_link(root_mirror);
  const root_made = wanted && mirror_root_install(modules, root_mirror, warn);
  const mirrored = mirror_package_modules(repo, path, log, warn);
  const recorded = record_mirrors(path, [
    ...(root_made ? ['node_modules'] : []),
    ...mirrored.map((pkg) => `${pkg}/node_modules`),
  ]);
  if (recorded && root_made) log(`worktree: linked node_modules from ${repo}`);
  if (wanted && !(recorded && root_made)) {
    try {
      rmSync(root_mirror, { recursive: true, force: true });
      symlinkSync(modules, root_mirror, 'dir');
      log(`worktree: linked node_modules from ${repo}`);
    } catch (err) {
      warn(`worktree: could not link node_modules from ${repo}: ${error_text(err)}`);
    }
  }
  if (!recorded && (mirrored.length > 0 || root_made)) {
    warn(
      `worktree: could not record the mirrored node_modules of ${[...(root_made ? ['the root'] : []), ...mirrored].join(', ')}, ` +
        "so the root's is one link to the workspace's install, and the repo's ignore rules alone keep a package's " +
        'out of the change report and the commits',
    );
  }
}

/**
 * Make the worktree's root `node_modules` at `dest`: a real directory with
 * one link for each entry of the workspace's install at `modules`, less the
 * scratch entries (D76 (worktree-root-install-mirrored)). A tool run at the
 * build root writes its temporary files in `node_modules` (vitest loads its
 * config through `node_modules/.vite-temp`). Through one link to the whole
 * install that write lands in the workspace's, outside a sandboxed builder's
 * reach: in the three storium runs of 2026-11-26 the builder could not load
 * `vitest.config.ts`. In a directory of the build root's own it lands in the
 * build root. False, with a warning, when it can't be made; what was made of
 * it is left for the caller to take back.
 */
function mirror_root_install(modules: string, dest: string, warn: (message: string) => void): boolean {
  try {
    link_install_entries(modules, dest);
    return true;
  } catch (err) {
    warn(`worktree: could not mirror node_modules from ${modules}: ${error_text(err)}`);
    return false;
  }
}

/**
 * Mirror each workspace package's own `node_modules` into the worktree, at
 * the same path, beside the root's mirror (D71
 * (worktree-links-workspace-modules)). In storium, a pnpm workspace, the
 * `examples/*` packages each hold one, which a fresh checkout lacks, so the
 * gate's example typecheck could not find the package and was red on the
 * seed. The mirror is a real directory with an entry for each of the
 * workspace's, and not one link to the whole: such a directory holds links
 * written relative to where it sits (`storium -> ../../..`, the workspace's
 * root package), and read through a link to it they land in the workspace,
 * so the examples would be checked against the user's tree and not the
 * run's build. `mirror_entries` says what each entry becomes.
 *
 * A package with no install is left alone, and so is one whose checkout
 * already has a `node_modules`. What can't be made is named in a warning,
 * before the seed gate runs, and so is a link to a path the checkout doesn't
 * hold; the run goes on, and the seed gate says what that leaves red. The
 * mirrors hold the workspace's installs, not the run's work: a reset makes
 * them again, a salvage leaves them out of its commit, and teardown removes
 * them and nothing they point at.
 *
 * `repo` is the tree whose installs are mirrored and `path` the tree they
 * are mirrored into: the workspace and its worktree, or the build root and a
 * checkout of the seed. Returns the packages mirrored.
 */
export function mirror_package_modules(
  repo: string,
  path: string,
  log: (message: string) => void,
  warn: (message: string) => void,
): string[] {
  const mirrored: string[] = [];
  let workspace = repo;
  try {
    workspace = realpathSync(repo);
  } catch {
    // Judged as spelled when the real path can't be read.
  }
  for (const pkg of package_dirs(repo)) {
    const modules = join(repo, pkg, 'node_modules');
    if (!existsSync(modules)) continue;
    const mirror = join(path, pkg, 'node_modules');
    if (existsSync(mirror) || is_link(mirror)) continue;
    let missed: string[];
    let absent: string[];
    try {
      mkdirSync(mirror);
      ({ missed, absent } = mirror_entries(modules, mirror, { workspace, worktree: path }, 'modules'));
    } catch (err) {
      warn(`worktree: could not mirror ${pkg}/node_modules from ${repo}: ${error_text(err)}`);
      continue;
    }
    mirrored.push(pkg);
    if (missed.length > 0) {
      warn(
        `worktree: could not mirror ${String(missed.length)} entr${missed.length === 1 ? 'y' : 'ies'} of ` +
          `${pkg}/node_modules from ${repo}: ${missed.join(', ')}`,
      );
    }
    if (absent.length > 0) {
      warn(
        `worktree: ${String(absent.length)} link${absent.length === 1 ? '' : 's'} in ${pkg}/node_modules ` +
          `point${absent.length === 1 ? 's' : ''} at a path the checkout does not hold, untracked or ignored in ` +
          `${repo}, and resolve${absent.length === 1 ? 's' : ''} only once the build makes it: ${absent.join(', ')}`,
      );
    }
  }
  if (mirrored.length > 0) {
    log(`worktree: mirrored node_modules for ${String(mirrored.length)} workspace package(s): ${mirrored.join(', ')}`);
  }
  return mirrored;
}

/** What `mirror_entries` is reading: a package's `node_modules`, a scope
 * directory in it (`@scope`), or its `.bin`. */
type MirrorLevel = 'modules' | 'scope' | 'bin';

/**
 * Make, in the directory `to` in the worktree, an entry for each one in the
 * workspace's directory `from`, and return the ones that couldn't be made
 * (`missed`), each with why, and the links made to a path the worktree
 * doesn't hold (`absent`), each with that path.
 *
 * - A link whose real target lies inside the workspace and outside every
 *   `node_modules` is a workspace package (`storium -> ../../..`). It is made
 *   as a relative link to the same path under the worktree, so it resolves
 *   to the run's build of that package. A target the checkout lacks, since
 *   the workspace holds it untracked or ignored (a build output, a vendored
 *   directory), is linked the same way and named as absent: the link
 *   resolves once the build makes the path, and never to the user's copy.
 * - Any other link is made as a link to its real target, which for pnpm is
 *   the package in the root install's store.
 * - `.bin` is made a directory and its files are copied: its shims find
 *   their targets from where they sit (`$basedir/../../../node_modules/...`),
 *   which in the worktree goes through the root's mirrored `node_modules`.
 * - A scope directory is made a directory, and its entries follow these
 *   rules.
 * - The scratch entries a tool writes into (`MODULES_SCRATCH`) are left out,
 *   so the tool makes its own in the worktree and writes nothing into the
 *   workspace's.
 * - Anything else, a real directory or a file, is linked to as a whole.
 */
function mirror_entries(
  from: string,
  to: string,
  roots: { workspace: string; worktree: string },
  level: MirrorLevel,
): { missed: string[]; absent: string[] } {
  const missed: string[] = [];
  const absent: string[] = [];
  for (const name of readdirSync(from)) {
    if (level === 'modules' && MODULES_SCRATCH.has(name)) continue;
    const source = join(from, name);
    const dest = join(to, name);
    try {
      const entry = lstatSync(source);
      if (entry.isSymbolicLink()) {
        const target = realpathSync(source);
        const within = relative(roots.workspace, target);
        const outside = within === '..' || within.startsWith(`..${sep}`) || isAbsolute(within);
        const package_link = !outside && !within.split(sep).includes('node_modules');
        symlinkSync(package_link ? relative(dirname(dest), join(roots.worktree, within)) || '.' : target, dest);
        if (package_link && !existsSync(join(roots.worktree, within))) {
          absent.push(`${name} -> ${within.split(sep).join('/')}`);
        }
      } else if (level === 'modules' && entry.isDirectory() && (name === '.bin' || name.startsWith('@'))) {
        mkdirSync(dest);
        const inner = mirror_entries(source, dest, roots, name === '.bin' ? 'bin' : 'scope');
        missed.push(...inner.missed.map((miss) => `${name}/${miss}`));
        absent.push(...inner.absent.map((gone) => `${name}/${gone}`));
      } else if (level === 'bin' && entry.isFile()) {
        copyFileSync(source, dest);
      } else {
        symlinkSync(source, dest);
      }
    } catch (err) {
      missed.push(`${name} (${error_text(err)})`);
    }
  }
  return { missed, absent };
}

function error_text(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function is_link(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Return the run's worktree to the seed: the commit `seed` checked out as it
 * was, with everything a build left since thrown away, tracked or not,
 * ignored or not, and any checkpoint commit dropped from the run branch. A
 * mirrored `node_modules`, the root's or a package's, is a real directory in
 * the build root, which a build can write into, empty or delete, so it goes
 * with the rest and is made again from the workspace's (`link_installs`), as
 * it was when the worktree was made. Only the mirror's links go: git's clean
 * removes a link and never what it points at. A full run's restart calls it, so a
 * fresh builder starts from what the first one did.
 *
 * Only ever the worktree: the harness never resets the caller's workspace
 * (D37 (no-caller-commits) in
 * `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/`).
 * A build can delete the checkout's `.git` file, and git run there would then
 * find whatever repository holds the directory, so the reset is refused
 * unless git names the worktree itself as the top of its tree, on the run's
 * own branch.
 */
export function reset_worktree(options: {
  workspace: string;
  branch: string;
  seed: string;
  log?: (message: string) => void;
  warn?: (message: string) => void;
}): void {
  const path = worktree_path(options.workspace);
  if (!existsSync(path)) {
    throw check_error(`the run's worktree is gone from ${path}, so it can't go back to the seed`);
  }
  const top = git(path, ['rev-parse', '--show-toplevel']);
  const head = git(path, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const at_top = top.status === 0 && realpathSync(top.stdout.trim()) === realpathSync(path);
  if (!at_top || head.stdout.trim() !== options.branch) {
    throw check_error(
      `${path} is no longer the run's worktree on ${options.branch}, so it is left as it is, with no reset; ` +
        'check what the build did to its .git file or its branch',
    );
  }
  git_ok(path, ['reset', '--hard', '--quiet', options.seed]);
  git_ok(path, ['clean', '-ffdxq']);
  const log = options.log ?? (() => {});
  link_installs(resolve(options.workspace), path, log, options.warn ?? log);
}

/** What a teardown left behind. Both fields are null on the discarding path —
 * branch and checkout are gone, which is the point. */
export type TeardownOutcome = {
  /** The run branch teardown kept, holding work that was never integrated, for a
   * `git switch` / `git cherry-pick`. Null when the branch was deleted (nothing
   * was salvaged, or the run committed nothing worth keeping). */
  salvaged_branch: string | null;
  /** The checkout teardown refused to delete because its work could not be
   * committed (a stale index lock, a broken repo): the files are
   * still on disk, and the next run rotates them aside rather than destroying
   * them. Null whenever the checkout was removed. */
  kept_path: string | null;
};

/**
 * Tear the worktree down with the idempotent trio: remove the worktree,
 * delete its branch, prune the registration. Each step tolerates the target
 * already being gone, so a second teardown — or teardown of a worktree that
 * was never created — is a safe no-op.
 *
 * `salvage` flips the trio from *discard* to *keep* for the one case that has no
 * other copy of its work: a converged run whose effects were never integrated
 * (`--worktree` without `--git` — there are no checkpoint commits and no squash
 * merge, so `branch -D` plus a `--force` removal would eat the build). Teardown
 * then commits the checkout's state onto the run branch, skips the `branch -D`,
 * and removes only the checkout. Failed and integrated runs keep discarding:
 * nothing is left to save.
 */
export function teardown_worktree(options: {
  workspace: string;
  branch: string;
  salvage?: boolean;
}): TeardownOutcome {
  const repo = resolve(options.workspace);
  const path = worktree_path(repo);
  const outcome: TeardownOutcome =
    options.salvage === true
      ? salvage_worktree(repo, path, options.branch)
      : { salvaged_branch: null, kept_path: null };
  // Salvage that could not commit: the work exists only in this directory, so
  // leave the whole worktree standing rather than removing what holds it.
  if (outcome.kept_path !== null) return outcome;

  git_quiet(repo, ['worktree', 'remove', '--force', path]);
  if (outcome.salvaged_branch === null) {
    git_quiet(repo, ['branch', '-D', options.branch]);
  }
  git_quiet(repo, ['worktree', 'prune']);
  // If git left the directory behind (already detached from the repo), clear it.
  if (existsSync(path)) {
    try {
      rmSync(path, { recursive: true, force: true });
    } catch {
      // Best effort; a lingering directory does not fail the run.
    }
  }
  return outcome;
}

/**
 * Commit whatever the run left in the worktree onto the run's own branch, so an
 * unintegrated success survives its teardown. Reports the branch when it ends up
 * carrying commits the workspace branch does not — a run that changed nothing
 * leaves no branch behind — or the checkout path when the commit did not land,
 * which is teardown's signal to keep its hands off the directory.
 */
function salvage_worktree(repo: string, path: string, branch: string): TeardownOutcome {
  if (existsSync(path)) {
    // The root's mirrored `node_modules` and each package's stay
    // out of the commit and out of the dirty check below: they're the
    // workspace's installs, not the run's work.
    const linked = linked_modules_pathspec(path);
    git_quiet(path, ['add', '-A', ...(linked.length === 0 ? [] : ['--', ':/', ...linked])]);
    git_quiet(path, [
      ...commit_identity(path),
      'commit',
      '-m',
      `volley: salvage unintegrated worktree (${branch})`,
      '--no-verify',
    ]);
    if (worktree_dirty(path, linked)) return { salvaged_branch: null, kept_path: path };
  }
  return { salvaged_branch: branch_ahead(repo, branch) ? branch : null, kept_path: null };
}

/** Uncommitted or untracked changes still in the checkout — i.e. the salvage
 * commit did not land. A git call that fails outright reads as clean: teardown's
 * existing guards already cope with a checkout git cannot speak for. */
function worktree_dirty(path: string, excluded: string[]): boolean {
  const status = git_quiet(path, [
    'status',
    '--porcelain',
    ...(excluded.length === 0 ? [] : ['--', ':/', ...excluded]),
  ]);
  return status.status === 0 && status.stdout.trim().length > 0;
}

/** Does `branch` carry commits the workspace's HEAD does not? The run branch is
 * cut from HEAD, so this asks "did the run commit anything?" — and answers false
 * for a branch that does not exist, which keeps teardown idempotent. */
function branch_ahead(repo: string, branch: string): boolean {
  const ahead = git_quiet(repo, ['rev-list', '--count', `HEAD..${branch}`]);
  return ahead.status === 0 && Number(ahead.stdout.trim()) > 0;
}

export type WorktreeOptions<T> = {
  enabled: boolean;
  workspace: string;
  branch: string;
  log?: (message: string) => void;
  /** Where a package's `node_modules` that couldn't be mirrored is named;
   * `log` unless given. */
  warn?: (message: string) => void;
  /** Consulted with the body's value on a clean exit: `true` means this run's
   * work was never integrated, so teardown must salvage it onto the run branch
   * instead of discarding it. Never consulted when the body throws — a
   * failed run's branch is thrown away wholesale. */
  salvage?: (value: T) => boolean;
};

/** The body's value plus what teardown left behind. */
export type WorktreeOutcome<T> = TeardownOutcome & { value: T };

/**
 * Run `body` with the run's worktree lifecycle around it: when enabled, create
 * the worktree first and guarantee teardown on every exit path; when disabled,
 * this is a transparent pass-through so the default path is byte-for-byte
 * unchanged.
 *
 * The discarding teardown stays in the `finally` — it is what a throw, an abort,
 * or a non-salvaging exit gets. A *salvaging* teardown has to run inside the
 * `try` instead, because its outcome (the surviving branch) is part of this
 * call's return value; `discard_on_exit` hands the responsibility over so the
 * two never both fire and `branch -D` the branch salvage just kept.
 */
export async function with_worktree<T>(
  options: WorktreeOptions<T>,
  body: () => Promise<T>,
): Promise<WorktreeOutcome<T>> {
  if (!options.enabled) {
    return { value: await body(), salvaged_branch: null, kept_path: null };
  }
  create_worktree({
    workspace: options.workspace,
    branch: options.branch,
    ...(options.log !== undefined ? { log: options.log } : {}),
    ...(options.warn !== undefined ? { warn: options.warn } : {}),
  });
  let discard_on_exit = true;
  try {
    const value = await body();
    if (options.salvage?.(value) !== true) {
      return { value, salvaged_branch: null, kept_path: null };
    }
    discard_on_exit = false;
    return {
      value,
      ...teardown_worktree({
        workspace: options.workspace,
        branch: options.branch,
        salvage: true,
      }),
    };
  } finally {
    if (discard_on_exit) {
      teardown_worktree({ workspace: options.workspace, branch: options.branch });
    }
  }
}
