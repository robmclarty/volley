/**
 * The reasons a person might want to look at a full run, as its verdict lists
 * them (D64 (attention-reasons) in
 * `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/`,
 * keyframes D13 (caller-sets-the-threshold)).
 *
 * The need came from the review leads: a lead no command reproduces goes to
 * the run's ledger and never sends work back, so a design shortcut could end
 * `satisfied` with nothing raised, and the seed-form re-run of a changed
 * standing test (step 53) was one more fact a caller had to know to go and
 * find. A caller that wants a person in the mix needs one list to read.
 *
 * The set is small and fixed, and each entry is a fact the harness saw or a
 * lead with a file and line (keyframes P5 (attention-is-scarce)), since a
 * signal that fires on most runs gets ignored:
 *
 * - `standing_test`: the gate is red with the seed's form of a gate file the
 *   build changed put back (D63 (standing-tests-in-seed-form)).
 * - `review_lead`: a review lead, on scope or structure as every one is, that
 *   the verifier did not turn into a confirmed failure.
 * - `cannot_verify`: a contract item no reproduced command stands for.
 * - `contract_changed`: an item amended during the run.
 * - `dependency_manifest`: the build changed a file that names what the
 *   project depends on.
 *
 * volley sets no threshold. Nothing here stops a run or moves its status or
 * its exit code: the caller (runciter, plumbbob or a person) chooses per task
 * whether to stop for a reason or run on. `volley ledger mark` records
 * whether a person looked and whether it was worth it, by which the set is
 * tuned on real runs (`./use_ledger.ts`).
 *
 * Everything here is a pure function of what a run already recorded. No
 * model is called and nothing is read from disk.
 */
import type { LedgerEntry } from './ledger.js';
import type { StandingTests } from './standing_tests.js';
import type { ContractAmendment } from './types.js';

/** The fixed set, in the order a verdict lists them. */
export const ATTENTION_KINDS = [
  'standing_test',
  'review_lead',
  'cannot_verify',
  'contract_changed',
  'dependency_manifest',
] as const;

export type AttentionKind = (typeof ATTENTION_KINDS)[number];

/** Where a person looks for a reason: a file and line in the build, a
 * contract item's id, or a path (a file of the build, or one in the run's
 * state directory). Exactly one form is set. */
export type AttentionEvidence =
  | { file: string; line: number }
  | { item: string }
  | { path: string };

/** One reason to look: its kind, where to look, and the fact in a line. */
export type AttentionReason = { kind: AttentionKind; evidence: AttentionEvidence; text: string };

/** Where the seed-form re-run's evidence is, from the run's state directory
 * (`archive_verdict` in `./verdict.ts` writes it). */
export const STANDING_EVIDENCE_PATH = 'evidence/standing-tests.json';

/** File names that say what a project depends on, across the ecosystems a
 * build is likely to be in: the manifest a person edits and the lockfile a
 * tool writes from it. */
const MANIFEST_NAMES: ReadonlySet<string> = new Set([
  'package.json',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'deno.json',
  'deno.lock',
  'pyproject.toml',
  'poetry.lock',
  'uv.lock',
  'Pipfile',
  'Pipfile.lock',
  'setup.py',
  'setup.cfg',
  'Cargo.toml',
  'Cargo.lock',
  'go.mod',
  'go.sum',
  'Gemfile',
  'Gemfile.lock',
  'composer.json',
  'composer.lock',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'Package.swift',
  'Package.resolved',
  'mix.exs',
  'mix.lock',
]);

/** Python's requirements files go by a pattern, not one name. */
const REQUIREMENTS = /^requirements([-_.][\w.-]+)?\.(txt|in)$/;

/** Whether `path` names a dependency manifest or its lockfile, wherever in
 * the tree it sits. An installed package's own manifest never reaches here:
 * the change set leaves `node_modules/` out. */
export function is_dependency_manifest(path: string): boolean {
  const name = path.split('/').at(-1) ?? path;
  return MANIFEST_NAMES.has(name) || REQUIREMENTS.test(name) || name.endsWith('.csproj');
}

/** What the reasons are read from: all of it on the run's record already. */
export type AttentionInput = {
  /** The last round's tally, as much of it as the reasons read; null when no
   * round reached the verifier. */
  verdict: {
    items: ReadonlyArray<{ id: string; slug: string; status: string }>;
    standing_tests?: StandingTests;
    amendments?: readonly ContractAmendment[];
  } | null;
  /** The run's lead ledger: every review lead that never became a confirmed
   * failure. */
  ledger: readonly LedgerEntry[];
  /** The paths the build changed from the run's baseline. */
  changed: readonly string[];
};

/** How a few files read in a line: the first by name, the rest counted. */
function named(files: readonly string[]): string {
  const LISTED = 3;
  const more = files.length - LISTED;
  return files.slice(0, LISTED).join(', ') + (more > 0 ? ` (+${String(more)} more)` : '');
}

/**
 * The run's attention reasons, in the fixed order of the kinds: one for a
 * red seed-form re-run, one per ledger lead, one per item not verified, one
 * per amendment and one per changed manifest. An empty list is a run with
 * nothing raised. A green seed-form re-run, or one that could not be made,
 * raises nothing: the first changed nothing the seed's tests saw, and the
 * second is no fact about the build.
 */
export function attention_reasons(input: AttentionInput): AttentionReason[] {
  const reasons: AttentionReason[] = [];
  const standing = input.verdict?.standing_tests;
  if (standing?.outcome === 'red') {
    reasons.push({
      kind: 'standing_test',
      evidence: { path: STANDING_EVIDENCE_PATH },
      text: `the gate is red with the seed's form of ${named(standing.files)} put back: the goal asked for that, or a standing test was weakened`,
    });
  }
  for (const lead of input.ledger) {
    reasons.push({
      kind: 'review_lead',
      evidence: { file: lead.file, line: lead.line },
      text: `${lead.slug}: ${lead.text} (${lead.reason === 'not_confirmed' ? 'the verifier tried it and the harness did not confirm it' : 'the verifier did not reproduce it'})`,
    });
  }
  for (const item of input.verdict?.items ?? []) {
    if (item.status !== 'cannot_verify' && item.status !== 'no_result') continue;
    reasons.push({
      kind: 'cannot_verify',
      evidence: { item: item.id },
      text:
        item.status === 'cannot_verify'
          ? `${item.id} (${item.slug}) stands at cannot_verify: no reproduced command shows it holds`
          : `${item.id} (${item.slug}) got no result from the verifier`,
    });
  }
  for (const amendment of input.verdict?.amendments ?? []) {
    reasons.push({
      kind: 'contract_changed',
      evidence: { item: amendment.id },
      text: `${amendment.id} was amended during the run, because ${amendment.reason}: was "${amendment.before}", now "${amendment.after}"`,
    });
  }
  for (const path of [...new Set(input.changed)].filter(is_dependency_manifest).toSorted()) {
    reasons.push({
      kind: 'dependency_manifest',
      evidence: { path },
      text: `the build changed ${path}, which names what the project depends on`,
    });
  }
  return reasons;
}

/** Where a reason points, as a line names it and a person types it into an
 * editor: `path:line` for a file and line, the item's id, or the path (D11
 * (where-as-typed) in the runciter 0.5.1 build). */
export function evidence_text(evidence: AttentionEvidence): string {
  if ('file' in evidence) return `${evidence.file}:${String(evidence.line)}`;
  return 'item' in evidence ? evidence.item : evidence.path;
}

/** One reason as stderr and a runciter summary print it. */
export function format_attention(reason: AttentionReason): string {
  return `${reason.kind} at ${evidence_text(reason.evidence)}: ${reason.text}`;
}
