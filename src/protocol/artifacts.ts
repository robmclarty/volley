/**
 * What protocol mode hands runciter as artifacts: files copied into
 * `<run_dir>/artifacts/`, where runciter's drawer serves them and a later
 * run's context can read them (D26, D4 (artifacts-by-name)).
 *
 * Anything listed is as good as shown to the next builder, so the copy is by
 * a fixed list of names under the run's state directory, never a walk of a
 * directory: the contract, the verdict as a person reads it, the conflict
 * note a build wrote, the seed-form re-run's evidence when a reason points at
 * it, and the critic's last feedback. A list of names can't reach a hidden
 * test, which lives beside them under `tests/hidden/` (keyframes C12
 * (hidden-holdout), C2 (nothing-hidden-leaves)), and a copier that walks a
 * directory can.
 *
 * No copy follows a link, at the file or at any directory on the way to it:
 * the builder and the check can reach the run directory, and a `contract.md`
 * linked to a hidden test or a credentials file would otherwise put its
 * bytes in the artifacts. A copy that fails costs that artifact, never the
 * run's output.
 */
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { STANDING_EVIDENCE_PATH } from '../attention.js';
import { TEST_CONFLICT_FILE } from '../builder.js';
import { HIDDEN_RUNS_DIR } from '../hidden_tests.js';
import { CRITIC_FEEDBACK_ARTIFACT, needs_person_noted, verdict_report } from './runciter_run.js';
import type { RunArtifact, VerdictOfRun } from './runciter_run.js';
import type { SeedGateKept } from '../types.js';

/** Where a warning goes: the run's renderer. */
type Warn = (message: string) => void;

/** `O_NOFOLLOW`, where the platform has one. */
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;

function message_of(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Whether a path from the state directory lies in a hidden test's home:
 * `tests/hidden/` or a hidden run's private directory. No name on the list
 * does, and this says so where a later name could. */
function in_hidden(relative: string): boolean {
  const parts = relative.split(/[/\\]/);
  return parts.includes(HIDDEN_RUNS_DIR) || parts.some((part, n) => part === 'tests' && parts[n + 1] === 'hidden');
}

/** A regular file's text, never through a link at its own path; null when
 * there's no file there. */
function read_unfollowed(path: string): string | null {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | NOFOLLOW);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`${path} isn't a regular file`);
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

/** The text of the file at `relative` under `root`, never through a link at
 * any directory on the way or at the file, and never from a hidden test's
 * home; null when there's no file there. */
function read_under(root: string, relative: string): string | null {
  if (in_hidden(relative)) throw new Error(`${relative} is where hidden tests are kept, so it is never copied`);
  const parts = relative.split(/[/\\]/);
  let dir = root;
  for (const part of parts.slice(0, -1)) {
    dir = join(dir, part);
    let link: boolean;
    try {
      link = lstatSync(dir).isSymbolicLink();
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
    if (link) throw new Error(`${dir} is a link, so nothing under it is read`);
  }
  return read_unfollowed(join(root, ...parts));
}

function write_unfollowed(path: string, content: string): void {
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | NOFOLLOW, 0o644);
  try {
    writeFileSync(fd, content);
  } finally {
    closeSync(fd);
  }
}

const CONTRACT_ARTIFACT: RunArtifact = {
  name: 'contract.md',
  path: 'contract.md',
  media_type: 'text/markdown',
  title: 'Contract',
};

const VERDICT_ARTIFACT: RunArtifact = {
  name: 'verdict.md',
  path: 'verdict.md',
  media_type: 'text/markdown',
  title: 'Verdict',
};

const CONFLICT_ARTIFACT: RunArtifact = {
  name: 'test-conflict.md',
  path: 'test-conflict.md',
  media_type: 'text/markdown',
  title: "The build's conflict note",
};

const STANDING_ARTIFACT: RunArtifact = {
  name: 'standing-tests.json',
  path: 'standing-tests.json',
  media_type: 'application/json',
  title: "The gate re-run with the seed's tests",
};

/** What a seed gate's file is, by its name. */
function media_type_of(name: string): string {
  if (name.endsWith('.json')) return 'application/json';
  return name.endsWith('.md') ? 'text/markdown' : 'text/plain';
}

/** Copy one source's text into the artifacts, to its artifact when it
 * landed, warning and listing nothing when it didn't. */
function copy_out(dir: string, source: Source, warn: Warn): { text: string | null; artifact: RunArtifact | null } {
  let text: string | null;
  try {
    text = source.text();
  } catch (err) {
    warn(`${source.what} isn't read, so it isn't listed: ${message_of(err)}`);
    return { text: null, artifact: null };
  }
  if (text === null) return { text: null, artifact: null };
  try {
    mkdirSync(dirname(join(dir, source.artifact.path)), { recursive: true });
    write_unfollowed(join(dir, source.artifact.path), text);
    return { text, artifact: source.artifact };
  } catch (err) {
    warn(`${source.what} couldn't be copied to ${dir}, so it isn't listed: ${message_of(err)}`);
    return { text, artifact: null };
  }
}

/** Copy the files a red seed gate kept into `<run_dir>/artifacts/seed-gate/`
 * (D5 (seed-red-is-an-output)), by the names the gate wrote, never a walk of
 * its directory. The gate ran before any seat, so no hidden test exists yet,
 * and the names are held to the same rules as every other copy. */
export function keep_seed_gate(kept: SeedGateKept, run_dir: string, warn: Warn): RunArtifact[] {
  const dir = join(run_dir, 'artifacts');
  const artifacts: RunArtifact[] = [];
  for (const name of kept.files) {
    if (name === '' || name.includes('/') || name.includes('\\') || name === '..' || name === '.') continue;
    const artifact: RunArtifact = {
      name: `seed-gate/${name}`,
      path: `seed-gate/${name}`,
      media_type: media_type_of(name),
      title: `The seed gate's ${name}`,
    };
    const copied = copy_out(dir, { artifact, text: () => read_under(kept.dir, name), what: `the seed gate's ${name}` }, warn);
    if (copied.artifact !== null) artifacts.push(copied.artifact);
  }
  return artifacts;
}

/** The path, from the run's state directory, of the latest iteration's
 * archived conflict note, or null when no iteration kept one. */
function conflict_note_path(state: string): string | null {
  let rounds: string[];
  try {
    rounds = readdirSync(join(state, 'iterations')).filter((name) => /^\d+$/.test(name));
  } catch {
    return null;
  }
  for (const round of rounds.toSorted().toReversed()) {
    const relative = join('iterations', round, TEST_CONFLICT_FILE);
    try {
      lstatSync(join(state, relative));
      return relative;
    } catch {
      // No note in this round.
    }
  }
  return null;
}

/** One artifact to hand over: its text, read from the state directory or
 * written by the harness, and how runciter lists it. */
type Source = { artifact: RunArtifact; text: () => string | null; what: string };

/** What a run hands runciter beside its summary: the critic's last feedback,
 * the conflict note's text for the detail, and the artifacts that landed. */
export type Kept = { feedback: string | null; conflict_note: string | null; artifacts: RunArtifact[] };

/**
 * Copy the run's artifacts into `<run_dir>/artifacts/` by name (D4
 * (artifacts-by-name)): the contract when the run wrote one, even a run
 * that stopped before its verifier, the verdict
 * as `verdict.md`, written from the verdict's text uncut, the conflict note
 * as `test-conflict.md` when the run stopped for a person over one, the
 * seed-form re-run's evidence when a `standing_test` reason points at it,
 * and the critic's last feedback, each read from `state`, the run's state
 * directory. Each is listed only once its copy landed.
 */
export function keep_artifacts(state: string, summary: VerdictOfRun, run_dir: string, warn: Warn): Kept {
  const read = (relative: string) => () => read_under(state, relative);
  const note_path = needs_person_noted(summary) ? conflict_note_path(state) : null;
  const standing = (summary.attention ?? []).some(
    (reason) => reason.kind === 'standing_test' && 'path' in reason.evidence && reason.evidence.path === STANDING_EVIDENCE_PATH,
  );
  const report = verdict_report(summary);
  const sources: Source[] = [
    { artifact: CONTRACT_ARTIFACT, text: read('contract.md'), what: 'the contract' },
    ...(report !== null ? [{ artifact: VERDICT_ARTIFACT, text: () => report, what: 'the verdict' }] : []),
    ...(note_path !== null ? [{ artifact: CONFLICT_ARTIFACT, text: read(note_path), what: "the build's conflict note" }] : []),
    ...(standing ? [{ artifact: STANDING_ARTIFACT, text: read(STANDING_EVIDENCE_PATH), what: 'the standing tests\' evidence' }] : []),
    { artifact: CRITIC_FEEDBACK_ARTIFACT, text: read('feedback.md'), what: "the critic's feedback" },
  ];

  const kept: Kept = { feedback: null, conflict_note: null, artifacts: [] };
  const dir = join(run_dir, 'artifacts');
  for (const source of sources) {
    const copied = copy_out(dir, source, warn);
    if (source.artifact === CRITIC_FEEDBACK_ARTIFACT) kept.feedback = copied.text;
    if (source.artifact === CONFLICT_ARTIFACT) kept.conflict_note = copied.text;
    if (copied.artifact !== null) kept.artifacts.push(copied.artifact);
  }
  return kept;
}
