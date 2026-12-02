import { linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse_items } from '../../src/contract/index.js';
import type { Contract, ContractItem, FailureRecord } from '../../src/types.js';
import {
  archive_verdict,
  type CheckedReport,
  fold_failures,
  run_verdict,
  type RunVerdictInput,
  tally_verdict,
} from '../../src/verdict.js';
import { write_atomic } from '../../src/workspace.js';

type Result = CheckedReport['results'][number];
type CheckedFinding = CheckedReport['findings'][number];

function item(id: string, slug: string): ContractItem {
  return { id, kind: id.charAt(0) as ContractItem['kind'], slug, text: `the ${slug} holds`, source: 'contract' };
}

const contract: Contract = {
  items: [item('S1', 'balance-report'), item('S2', 'add-entry'), item('C1', 'no-network')],
  amendments: [],
};

const exited = (exit_code: number): { kind: 'exited'; exit_code: number; output: string; duration_ms: number } => ({
  kind: 'exited',
  exit_code,
  output: `exit ${String(exit_code)}\n`,
  duration_ms: 5,
});

function pass(id: string): Result {
  return { item: id, status: 'pass', claimed: 'pass', command: `check ${id}`, saw: 'it held', check: { outcome: 'reproduced', attempts: [exited(0)] } };
}

function fail(id: string): Result {
  return {
    item: id,
    status: 'fail',
    claimed: 'fail',
    command: `check ${id}`,
    saw: 'it broke',
    check: { outcome: 'confirmed', attempts: [exited(1), exited(1)] },
  };
}

function unverified(id: string): Result {
  return { item: id, status: 'cannot_verify', claimed: 'cannot_verify', saw: 'no way to run it', check: { outcome: 'not_run' } };
}

/** A pass the seat could not run and the harness did. */
function handed_over(id: string): Result {
  return { ...pass(id), claimed: 'cannot_verify', handed_over: true };
}

function finding(slug: string, outcome: 'confirmed' | 'refuted'): CheckedFinding {
  const check: CheckedFinding['check'] =
    outcome === 'confirmed'
      ? { outcome: 'confirmed', attempts: [exited(1), exited(1)] }
      : { outcome: 'refuted', attempts: [exited(0)], reason: 'it exited 0 in a clean copy, so the item holds there' };
  return { slug, text: `${slug} is wrong`, command: `show ${slug}`, saw: 'wrong', check };
}

function report(results: Result[], findings: CheckedFinding[] = []): CheckedReport {
  return { results, findings, refuted: [] };
}

describe('tally_verdict', () => {
  it("counts a pass the verifier handed over as a pass, and says whose run it rests on", () => {
    const verdict = tally_verdict({
      contract,
      report: report([pass('S1'), pass('S2'), handed_over('C1')]),
      gate_green: true,
      hidden: null,
    });
    expect(verdict.status).toBe('satisfied');
    expect(verdict.counts).toMatchObject({ pass: 3, cannot_verify: 0 });
    expect(verdict.reasons).toEqual(["a pass the verifier handed over, on the harness's run of its command and not the seat's: C1"]);
    // One that did not hold is not verified, and is named as any other is.
    const held_back = tally_verdict({
      contract,
      report: report([pass('S1'), pass('S2'), { ...unverified('C1'), handed_over: true }]),
      gate_green: true,
      hidden: null,
    });
    expect(held_back.status).toBe('satisfied_unverified');
    expect(held_back.reasons).toEqual(['not verified: C1']);
  });

  it('is satisfied when the gate is green, hidden tests pass and every pass reproduced', () => {
    const verdict = tally_verdict({
      contract,
      report: report([pass('S1'), pass('S2'), pass('C1')]),
      gate_green: true,
      hidden: { passed: 2, total: 2, failed_items: [] },
    });
    expect(verdict.status).toBe('satisfied');
    expect(verdict.counts).toEqual({ pass: 3, fail: 0, cannot_verify: 0, no_result: 0, findings_confirmed: 0 });
    expect(verdict.unverified).toEqual([]);
    expect(verdict.failures).toEqual([]);
  });

  it('is satisfied_unverified with an item at cannot_verify or with no result, and names them', () => {
    const verdict = tally_verdict({ contract, report: report([pass('S1'), unverified('S2')]), gate_green: true, hidden: null });
    expect(verdict.status).toBe('satisfied_unverified');
    expect(verdict.unverified).toEqual(['S2', 'C1']);
    expect(verdict.items.map((entry) => entry.status)).toEqual(['pass', 'cannot_verify', 'no_result']);
  });

  it('is failed on a red gate even when every item passed', () => {
    const verdict = tally_verdict({ contract, report: report([pass('S1'), pass('S2'), pass('C1')]), gate_green: false, hidden: null });
    expect(verdict.status).toBe('failed');
    expect(verdict.reasons).toEqual(['the gate is red']);
  });

  it('is failed on a confirmed item fail, a confirmed finding, or a failed hidden test', () => {
    const on_item = tally_verdict({ contract, report: report([fail('S1'), pass('S2'), pass('C1')]), gate_green: true, hidden: null });
    expect(on_item.status).toBe('failed');
    const on_finding = tally_verdict({
      contract,
      report: report([pass('S1'), pass('S2'), pass('C1')], [finding('leaks-temp-files', 'confirmed')]),
      gate_green: true,
      hidden: null,
    });
    expect(on_finding.status).toBe('failed');
    const on_hidden = tally_verdict({
      contract,
      report: report([pass('S1'), pass('S2'), pass('C1')]),
      gate_green: true,
      hidden: { passed: 1, total: 2, failed_items: ['S2'] },
    });
    expect(on_hidden.status).toBe('failed');
    expect(on_hidden.reasons).toEqual(['1 of 2 hidden tests failed']);
  });

  it('takes the harness\'s status, never the claim: a refuted finding and an unreproduced pass fail nothing', () => {
    const refuted_pass: Result = {
      item: 'S1',
      status: 'cannot_verify',
      claimed: 'pass',
      command: 'check S1',
      saw: 'it held',
      check: { outcome: 'not_reproduced', attempts: [exited(1)], reason: 'the pass was not reproduced' },
    };
    const verdict = tally_verdict({
      contract,
      report: report([refuted_pass, pass('S2'), pass('C1')], [finding('flaky', 'refuted')]),
      gate_green: true,
      hidden: null,
    });
    expect(verdict.status).toBe('satisfied_unverified');
    expect(verdict.unverified).toEqual(['S1']);
    expect(verdict.counts.findings_confirmed).toBe(0);
  });

  it('records each confirmed failure with the part that raised it', () => {
    const verdict = tally_verdict({
      contract,
      report: report([fail('S1'), pass('S2'), pass('C1')], [finding('leaks-temp-files', 'confirmed'), finding('from-a-lead', 'confirmed')]),
      gate_green: true,
      hidden: { passed: 0, total: 1, failed_items: ['S2'] },
      lead_slugs: new Set(['from-a-lead']),
    });
    expect(verdict.failures.map((record) => [record.source, record.subject, record.gone_at_end])).toEqual([
      ['contract_item', 'S1', false],
      ['beyond_contract', 'leaks-temp-files', false],
      ['review_lead', 'from-a-lead', false],
      ['hidden_test', 'S2', false],
    ]);
  });
});

describe('fold_failures', () => {
  it('marks a failure gone once a round no longer holds it open, and keeps its rounds', () => {
    const first = fold_failures([], 1, [
      { source: 'contract_item', subject: 'S1', command: 'check S1' },
      { source: 'hidden_test', subject: 'S2', command: null },
    ]);
    const second = fold_failures(first, 2, [{ source: 'hidden_test', subject: 'S2', command: null }]);
    expect(second).toEqual<FailureRecord[]>([
      { key: 'contract_item:S1', source: 'contract_item', subject: 'S1', command: 'check S1', first_round: 1, last_round: 1, gone_at_end: true },
      { key: 'hidden_test:S2', source: 'hidden_test', subject: 'S2', command: null, first_round: 1, last_round: 2, gone_at_end: false },
    ]);
    expect(first[0]?.gone_at_end).toBe(false);
  });

  it('carries the record through the tally, so a fixed failure reads as gone at the end', () => {
    const round_one = tally_verdict({ contract, report: report([fail('S1'), pass('S2'), pass('C1')]), gate_green: true, hidden: null });
    const round_two = tally_verdict({
      contract,
      report: report([pass('S1'), pass('S2'), pass('C1')]),
      gate_green: true,
      hidden: null,
      round: 2,
      history: round_one.failures,
    });
    expect(round_two.status).toBe('satisfied');
    expect(round_two.failures).toEqual([expect.objectContaining({ subject: 'S1', source: 'contract_item', gone_at_end: true })]);
  });
});

describe('run_verdict', () => {
  function record(subject: string, first_round: number, last_round: number, gone_at_end = false): FailureRecord {
    const key = `contract_item:${subject}`;
    return { key, source: 'contract_item', subject, command: `check ${subject}`, first_round, last_round, gone_at_end };
  }

  const ran_out: RunVerdictInput = {
    converged: false,
    last: 'failed',
    conflict: null,
    contradiction: null,
    failures: [],
    repeats: [],
    restart_after: null,
  };

  it("ends satisfied, or satisfied with items unverified, on the last round's tally when the guard accepted it", () => {
    expect(run_verdict({ ...ran_out, converged: true, last: 'satisfied' })).toEqual({
      status: 'satisfied',
      needs_person: null,
      reasons: [],
    });
    expect(run_verdict({ ...ran_out, converged: true, last: 'satisfied_unverified' }).status).toBe('satisfied_unverified');
  });

  it('is not converged when the rounds ran out on failures that kept changing, and names the ones open', () => {
    const failures = [record('S1', 4, 4, true), record('S2', 5, 5), record('S1', 1, 6)];
    expect(run_verdict({ ...ran_out, failures, restart_after: 3 })).toEqual({
      status: 'not_converged',
      needs_person: null,
      reasons: ['the rounds ran out with failures open: S2, S1'],
    });
    // A failure seen before the restart and again after it, but never twice
    // running, is one that kept changing (D41 (repeat-restarts)).
    expect(run_verdict({ ...ran_out, failures: [record('S1', 2, 6)], restart_after: 3 }).status).toBe('not_converged');
  });

  it('needs a person for the same failure again, after the restart or with no restart to take', () => {
    const failures = [record('S1', 2, 6), record('S2', 6, 6)];
    expect(run_verdict({ ...ran_out, failures, repeats: ['contract_item:S1'], restart_after: 3 })).toEqual({
      status: 'needs_person',
      needs_person: { reason: 'same_failure_again', subjects: ['S1'] },
      reasons: ['the same failure again after the restart: S1'],
    });
    expect(run_verdict({ ...ran_out, failures, repeats: ['contract_item:S1'] }).reasons).toEqual([
      'the same failure again in two rounds running: S1',
    ]);
    // A repeat that is gone at the end is no failure to rule on.
    const gone = [record('S1', 2, 5, true)];
    expect(run_verdict({ ...ran_out, failures: gone, repeats: ['contract_item:S1'] }).status).toBe('not_converged');
  });

  it('needs a person for a flagged test, named by its item or else its file, whatever the tally', () => {
    const conflict = { item: 'S2', file: 'test/s2.test.ts' };
    expect(run_verdict({ ...ran_out, converged: true, last: 'satisfied', conflict })).toEqual({
      status: 'needs_person',
      needs_person: { reason: 'test_conflict', subjects: ['S2'] },
      reasons: ['a build flagged a test as conflicting with the goal: S2'],
    });
    expect(run_verdict({ ...ran_out, conflict: { item: null, file: 'test/s2.test.ts' } }).needs_person).toEqual({
      reason: 'test_conflict',
      subjects: ['test/s2.test.ts'],
    });
  });

  it('needs a person for two items that contradict, and names both', () => {
    expect(run_verdict({ ...ran_out, contradiction: ['S1', 'C1'] })).toEqual({
      status: 'needs_person',
      needs_person: { reason: 'items_contradict', subjects: ['S1', 'C1'] },
      reasons: ['two items contradict: S1 and C1'],
    });
  });

  it('never ends satisfied on a failed or missing tally, whatever the guard said', () => {
    expect(run_verdict({ ...ran_out, converged: true, last: 'failed' }).status).toBe('not_converged');
    expect(run_verdict({ ...ran_out, converged: true, last: null }).status).toBe('not_converged');
  });
});

describe('archive_verdict', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  function run_dir(): string {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'volley-verdict-test-')));
    dirs.push(dir);
    return dir;
  }

  it('writes contract.md, verdict.json and one evidence file per item and per finding, and nothing else', () => {
    const dir = run_dir();
    const checked = report([fail('S1'), pass('S2'), unverified('C1')], [finding('leaks-temp-files', 'confirmed')]);
    const verdict = tally_verdict({ contract, report: checked, gate_green: true, hidden: { passed: 0, total: 1, failed_items: ['S1'] } });
    const files = archive_verdict(dir, contract, checked, verdict);

    expect(files.evidence).toEqual([
      join('evidence', 'S1.json'),
      join('evidence', 'S2.json'),
      join('evidence', 'C1.json'),
      join('evidence', 'finding-leaks-temp-files.json'),
    ]);
    expect(readdirSync(dir).toSorted()).toEqual(['contract.md', 'evidence', 'verdict.json']);
    expect(readdirSync(join(dir, 'evidence')).toSorted()).toEqual(['C1.json', 'S1.json', 'S2.json', 'finding-leaks-temp-files.json']);

    const parsed = parse_items(readFileSync(join(dir, 'contract.md'), 'utf8'), 'contract');
    expect(parsed).toEqual({ ok: true, value: contract.items });
    expect(JSON.parse(readFileSync(join(dir, 'verdict.json'), 'utf8'))).toEqual(verdict);
  });

  it('names, in each confirmed failure\'s evidence, the part that raised it and whether it was gone at the end', () => {
    const dir = run_dir();
    const checked = report([fail('S1'), pass('S2'), pass('C1')], [finding('leaks-temp-files', 'confirmed')]);
    const verdict = tally_verdict({ contract, report: checked, gate_green: true, hidden: { passed: 0, total: 1, failed_items: ['S1'] } });
    archive_verdict(dir, contract, checked, verdict);

    const s1 = JSON.parse(readFileSync(join(dir, 'evidence', 'S1.json'), 'utf8')) as Record<string, unknown>;
    expect(s1).toMatchObject({ item: 'S1', status: 'fail', claimed: 'fail', command: 'check S1', saw: 'it broke' });
    expect(s1['failures']).toEqual([
      expect.objectContaining({ source: 'contract_item', subject: 'S1', gone_at_end: false }),
      expect.objectContaining({ source: 'hidden_test', subject: 'S1', gone_at_end: false }),
    ]);
    const s2 = JSON.parse(readFileSync(join(dir, 'evidence', 'S2.json'), 'utf8')) as Record<string, unknown>;
    expect(s2['failures']).toEqual([]);
    const found = JSON.parse(readFileSync(join(dir, 'evidence', 'finding-leaks-temp-files.json'), 'utf8')) as Record<string, unknown>;
    expect(found['failures']).toEqual([expect.objectContaining({ source: 'beyond_contract', gone_at_end: false })]);
  });

  it('writes a second round\'s archive over the first, file by file, each by rename', () => {
    const dir = run_dir();
    const first = report([fail('S1'), pass('S2'), pass('C1')]);
    const round_one = tally_verdict({ contract, report: first, gate_green: true, hidden: null });
    archive_verdict(dir, contract, first, round_one);

    // A hard link keeps the first round's files' contents reachable: a write
    // in place would change what the link reads, a rename leaves it alone.
    const kept = ['verdict.json', 'contract.md', join('evidence', 'S1.json')].map((name) => {
      const path = join(dir, name);
      const link = join(dir, `${name.replace('/', '_')}.link`);
      linkSync(path, link);
      return { path, link, before: readFileSync(path, 'utf8'), inode: statSync(path).ino };
    });

    const second = report([pass('S1'), pass('S2'), pass('C1')]);
    const amended: Contract = {
      items: contract.items,
      amendments: [{ id: 'S1', before: 'old', after: 'the balance-report holds', reason: 'the goal said so' }],
    };
    const round_two = tally_verdict({ contract: amended, report: second, gate_green: true, hidden: null, round: 2, history: round_one.failures });
    archive_verdict(dir, amended, second, round_two);

    for (const file of kept) {
      expect(readFileSync(file.link, 'utf8')).toBe(file.before);
      expect(statSync(file.path).ino).not.toBe(file.inode);
    }
    const verdict = JSON.parse(readFileSync(join(dir, 'verdict.json'), 'utf8')) as Record<string, unknown>;
    expect(verdict).toMatchObject({ status: 'satisfied', round: 2 });
    expect(readFileSync(join(dir, 'contract.md'), 'utf8')).toContain('- S1, because the goal said so:');
    expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('numbers a second finding with the same slug rather than writing over the first', () => {
    const dir = run_dir();
    const checked = report([pass('S1'), pass('S2'), pass('C1')], [finding('dup', 'confirmed'), finding('dup', 'refuted')]);
    const files = archive_verdict(dir, contract, checked, tally_verdict({ contract, report: checked, gate_green: true, hidden: null }));
    expect(files.evidence.slice(3)).toEqual([join('evidence', 'finding-dup.json'), join('evidence', 'finding-dup-2.json')]);
  });
});

describe('write_atomic', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  function temp_dir(): string {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'volley-atomic-test-')));
    dirs.push(dir);
    return dir;
  }

  it('replaces the file whole and leaves no temporary file', () => {
    const dir = temp_dir();
    const path = join(dir, 'verdict.json');
    writeFileSync(path, 'old\n');
    write_atomic(path, 'new\n');
    expect(readFileSync(path, 'utf8')).toBe('new\n');
    expect(readdirSync(dir)).toEqual(['verdict.json']);
  });

  it('leaves what was there and no temporary file when the rename is refused', () => {
    const dir = temp_dir();
    // A directory that holds a file can't be renamed over.
    const target = join(dir, 'evidence');
    mkdirSync(join(target, 'inner'), { recursive: true });
    expect(() => write_atomic(target, 'new\n')).toThrow();
    expect(readdirSync(dir)).toEqual(['evidence']);
    expect(readdirSync(target)).toEqual(['inner']);
  });
});
