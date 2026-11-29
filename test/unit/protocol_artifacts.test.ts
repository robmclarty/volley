import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TEST_CONFLICT_FILE } from '../../src/builder.js';
import { keep_artifacts } from '../../src/protocol/artifacts.js';
import type { VerdictOfRun } from '../../src/protocol/runciter_run.js';
import type { VerifySummary } from '../../src/types.js';

// The artifacts protocol mode hands runciter (D4 (artifacts-by-name)): a
// fixed list of names under the run's state directory, copied into
// <run_dir>/artifacts/ without following a link, and never a hidden test
// (keyframes C12 (hidden-holdout), C2 (nothing-hidden-leaves)).

let root = '';
let state = '';
let run_dir = '';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'volley-artifacts-'));
  state = join(root, 'run', 'volley', '01JCZ7Q3V8M2K4T6R9X0B5N1HD');
  run_dir = join(root, 'run');
  mkdirSync(state, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function plant(relative: string, content: string): void {
  mkdirSync(dirname(join(state, relative)), { recursive: true });
  writeFileSync(join(state, relative), content);
}

const VERIFY: VerifySummary = {
  status: 'failed',
  contract_source: 'drafted',
  items: [{ id: 'S2', slug: 'burst', status: 'fail', command: 'pnpm test burst', saw: 'limit 10, wanted 100' }],
  counts: { pass: 0, fail: 1, cannot_verify: 0, no_result: 0, findings_confirmed: 0 },
  unverified: [],
  reasons: [],
  refuted: [],
  contract_cost_usd: 0.02,
  verifier_cost_usd: 0.05,
  files: { contract: 'contract.md', verdict: 'verdict.json', evidence: [] },
};

/** A full run that stopped for a person over a test conflict on S2. */
const STOPPED: VerdictOfRun = {
  status: 'needs_person',
  iterations_completed: 1,
  verify: VERIFY,
  needs_person: { reason: 'test_conflict', subjects: ['S2'], line: 'a build flagged a test as conflicting with the goal: S2' },
  attention: [],
};

const CONTRACT = '# Contract\n\n- **S2 (burst)**: a burst of 100 passes\n';
const NOTE = 'S2\n\nWhich limit is it, 10 or 100?\n';
const HIDDEN = 'HIDDEN-TEST-BODY: never leaves the state directory\n';

function keep(summary: VerdictOfRun = STOPPED): { kept: ReturnType<typeof keep_artifacts>; warnings: string[] } {
  const warnings: string[] = [];
  const kept = keep_artifacts(state, summary, run_dir, (message) => warnings.push(message));
  return { kept, warnings };
}

function artifacts_dir_files(): string[] {
  const dir = join(run_dir, 'artifacts');
  return existsSync(dir) ? readdirSync(dir).toSorted() : [];
}

describe('keep_artifacts', () => {
  it("lists the contract, the verdict and the build's conflict note on a stop for a person, each one copied", () => {
    plant('contract.md', CONTRACT);
    plant(join('iterations', '001', TEST_CONFLICT_FILE), NOTE);
    const { kept, warnings } = keep();
    expect(warnings).toEqual([]);
    expect(kept.artifacts.map((artifact) => artifact.path)).toEqual(['contract.md', 'verdict.md', 'test-conflict.md']);
    expect(kept.conflict_note).toBe(NOTE);
    expect(kept.feedback).toBeNull();
    const dir = join(run_dir, 'artifacts');
    expect(readFileSync(join(dir, 'contract.md'), 'utf8')).toBe(CONTRACT);
    expect(readFileSync(join(dir, 'test-conflict.md'), 'utf8')).toBe(NOTE);
    // The verdict as a person reads it, uncut.
    const verdict = readFileSync(join(dir, 'verdict.md'), 'utf8');
    expect(verdict).toContain('volley: needs_person after 1 round, 0 of 1 item pass.');
    expect(verdict).toContain('S2 (burst): fail, `pnpm test burst` showed: limit 10, wanted 100');
  });

  it('lists the contract of a run that stopped before its verifier, with no verdict to list', () => {
    plant('contract.md', CONTRACT);
    plant(join('iterations', '001', TEST_CONFLICT_FILE), NOTE);
    const { verify: _verify, ...unverified } = STOPPED;
    expect(keep(unverified).kept.artifacts.map((artifact) => artifact.path)).toEqual(['contract.md', 'test-conflict.md']);
  });

  it("takes the latest round's note when more than one round kept one", () => {
    plant(join('iterations', '001', TEST_CONFLICT_FILE), 'the first note\n');
    plant(join('iterations', '002', TEST_CONFLICT_FILE), NOTE);
    expect(keep().kept.conflict_note).toBe(NOTE);
  });

  it('lists the standing tests\' evidence only when a standing_test reason points at it', () => {
    plant(join('evidence', 'standing-tests.json'), '{"outcome":"red"}\n');
    const { needs_person: _needs_person, ...passing } = STOPPED;
    const quiet = keep({ ...passing, status: 'satisfied' });
    expect(quiet.kept.artifacts.map((artifact) => artifact.path)).toEqual(['verdict.md']);
    rmSync(join(run_dir, 'artifacts'), { recursive: true, force: true });
    const raised = keep({
      ...passing,
      status: 'satisfied',
      attention: [{ kind: 'standing_test', evidence: { path: 'evidence/standing-tests.json' }, text: 'red' }],
    });
    expect(raised.kept.artifacts.map((artifact) => artifact.path)).toEqual(['verdict.md', 'standing-tests.json']);
    expect(readFileSync(join(run_dir, 'artifacts', 'standing-tests.json'), 'utf8')).toBe('{"outcome":"red"}\n');
  });

  it("lists only the critic's feedback for a run with no contract and no verdict, as before", () => {
    plant('feedback.md', 'add a test for the burst case\n');
    const { kept } = keep({ status: 'success', iterations_completed: 2 });
    expect(kept.artifacts.map((artifact) => artifact.path)).toEqual(['critic-feedback.md']);
    expect(kept.feedback).toBe('add a test for the burst case\n');
    expect(artifacts_dir_files()).toEqual(['critic-feedback.md']);
  });

  it('does not follow a link at a source path, and says so', () => {
    plant(join('tests', 'hidden', 'S2.test.sh'), HIDDEN);
    symlinkSync(join(state, 'tests', 'hidden', 'S2.test.sh'), join(state, 'contract.md'));
    const { kept, warnings } = keep();
    expect(kept.artifacts.map((artifact) => artifact.path)).not.toContain('contract.md');
    expect(warnings.some((warning) => warning.startsWith('the contract'))).toBe(true);
    expect(artifacts_dir_files()).not.toContain('contract.md');
  });

  it('does not follow a link at a directory on the way to a source', () => {
    plant(join('tests', 'hidden', '001', TEST_CONFLICT_FILE), HIDDEN);
    mkdirSync(join(state, 'iterations'));
    symlinkSync(join(state, 'tests', 'hidden', '001'), join(state, 'iterations', '001'));
    const { kept, warnings } = keep();
    expect(kept.conflict_note).toBeNull();
    expect(kept.artifacts.map((artifact) => artifact.path)).not.toContain('test-conflict.md');
    expect(warnings.some((warning) => warning.includes('is a link'))).toBe(true);
  });

  it('copies nothing that came from a hidden test, with files planted where hidden tests are kept', () => {
    for (const relative of [
      join('tests', 'hidden', 'S2.test.sh.archived'),
      join('tests', 'hidden', 'contract.md'),
      join('tests', 'hidden', 'iterations', '001', TEST_CONFLICT_FILE),
      join('.hidden-runs', 'r1', 'contract.md'),
      join('.hidden-runs', 'r1', 'feedback.md'),
    ]) {
      plant(relative, HIDDEN);
    }
    plant('contract.md', CONTRACT);
    plant(join('iterations', '001', TEST_CONFLICT_FILE), NOTE);
    plant('feedback.md', 'the feedback\n');
    const { kept } = keep();
    expect(kept.artifacts).toHaveLength(4);
    for (const name of artifacts_dir_files()) {
      expect(readFileSync(join(run_dir, 'artifacts', name), 'utf8'), name).not.toContain('HIDDEN-TEST-BODY');
    }
  });
});
