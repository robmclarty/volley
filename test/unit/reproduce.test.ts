import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { command_env } from '../../src/engine.js';
import { type ReproduceOptions, reproduce_report } from '../../src/verifier/index.js';
import type { VerifierReport } from '../../src/verifier/index.js';

/** A build holding one file, a place outside it where a command can count
 * its runs, and the temporary root copies are made under. */
function places(): { root: string; outside: string; temp: string; cleanup: () => void } {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'volley-reproduce-test-')));
  const root = join(base, 'root');
  const outside = join(base, 'outside');
  const temp = join(base, 'temp');
  for (const dir of [root, outside, temp]) mkdirSync(dir);
  writeFileSync(join(root, 'a.txt'), 'original\n');
  return { root, outside, temp, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

const abort = new AbortController().signal;

function options(at: ReturnType<typeof places>, extra: Partial<ReproduceOptions> = {}): ReproduceOptions {
  return {
    build_root: at.root,
    linked_modules: null,
    keep_out: [at.outside],
    temp_root: at.temp,
    env: command_env(process.env),
    abort,
    timeout_ms: 10_000,
    ...extra,
  };
}

/** A command that adds a line to `counter` each time it runs, then runs `rest`. */
function counted(counter: string, rest: string): string {
  return `echo run >> '${counter}'; ${rest}`;
}

function runs(counter: string): number {
  return existsSync(counter) ? readFileSync(counter, 'utf8').split('\n').filter(Boolean).length : 0;
}

function fail(item: string, command: string): VerifierReport {
  return { results: [{ item, status: 'fail', command, saw: 'it failed' }], findings: [] };
}

describe('reproduce_report: a fail', () => {
  it('is confirmed when its command exits non-zero in two clean copies', async () => {
    const at = places();
    try {
      const counter = join(at.outside, 'count');
      const checked = await reproduce_report(fail('S1', counted(counter, 'echo broken; exit 1')), options(at));
      const [result] = checked.results;
      expect(result?.status).toBe('fail');
      expect(result?.check.outcome).toBe('confirmed');
      expect(result?.check.outcome === 'confirmed' && result.check.attempts).toEqual([
        { kind: 'exited', exit_code: 1, output: 'broken\n', duration_ms: expect.any(Number) as number },
        { kind: 'exited', exit_code: 1, output: 'broken\n', duration_ms: expect.any(Number) as number },
      ]);
      expect(runs(counter)).toBe(2);
      expect(checked.refuted).toEqual([]);
    } finally {
      at.cleanup();
    }
  });

  it('gets a fresh copy for each run, so what the first run wrote is not seen by the second', async () => {
    const at = places();
    try {
      // Fails the first time it runs in a copy and passes after: in one reused
      // copy this would not fail twice.
      const command = 'if [ -f seen ]; then exit 0; fi; touch seen; echo x >> a.txt; exit 1';
      const checked = await reproduce_report(fail('S1', command), options(at));
      expect(checked.results[0]?.check.outcome).toBe('confirmed');
      expect(existsSync(join(at.root, 'seen'))).toBe(false);
      expect(readFileSync(join(at.root, 'a.txt'), 'utf8')).toBe('original\n');
      expect(readdirSync(at.temp)).toEqual([]);
    } finally {
      at.cleanup();
    }
  });

  it('runs in a copy of the build, which holds its files', async () => {
    const at = places();
    try {
      const checked = await reproduce_report(fail('S1', 'grep -q original a.txt && exit 3'), options(at));
      expect(checked.results[0]?.check.outcome).toBe('confirmed');
    } finally {
      at.cleanup();
    }
  });

  it('is refuted when its command exits 0 in a clean copy, stands as cannot_verify and is logged', async () => {
    const at = places();
    try {
      const counter = join(at.outside, 'count');
      const command = counted(counter, 'exit 0');
      const checked = await reproduce_report(fail('S2', command), options(at));
      const [result] = checked.results;
      expect(result).toMatchObject({ item: 'S2', claimed: 'fail', status: 'cannot_verify', command });
      expect(result?.check).toMatchObject({
        outcome: 'refuted',
        reason: 'it exited 0 in a clean copy, so the item holds there',
      });
      expect(runs(counter)).toBe(1);
      expect(checked.refuted).toEqual([
        { command, subject: 'S2', reason: 'it exited 0 in a clean copy, so the item holds there' },
      ]);
    } finally {
      at.cleanup();
    }
  });

  it('is refuted by exit 126, exit 127 and a timeout', async () => {
    const at = places();
    try {
      const report: VerifierReport = {
        results: [
          { item: 'S1', status: 'fail', command: 'exit 126', saw: 'x' },
          { item: 'S2', status: 'fail', command: 'no-such-command-volley-test', saw: 'x' },
          { item: 'S3', status: 'fail', command: 'sleep 5; exit 1', saw: 'x' },
        ],
        findings: [],
      };
      const checked = await reproduce_report(report, options(at, { timeout_ms: 300 }));
      expect(checked.results.map((result) => result.check.outcome)).toEqual(['refuted', 'refuted', 'refuted']);
      expect(checked.refuted.map((entry) => entry.reason)).toEqual([
        'it exited 126 in a clean copy: the shell could not run it',
        'it exited 127 in a clean copy: no such command',
        'in a clean copy it ran past 0.3s and was stopped',
      ]);
    } finally {
      at.cleanup();
    }
  });

  it('is refuted when the second run disagrees with the first', async () => {
    const at = places();
    try {
      // Fails on its first run anywhere and passes after, through a file
      // outside the copies: a flake, not a reproduction.
      const flag = join(at.outside, 'flag');
      const command = `if [ -f '${flag}' ]; then exit 0; fi; touch '${flag}'; exit 1`;
      const checked = await reproduce_report(fail('S1', command), options(at));
      const [result] = checked.results;
      expect(result?.status).toBe('cannot_verify');
      expect(result?.check).toMatchObject({
        outcome: 'refuted',
        reason: 'it exited 1 in one clean copy, then exited 0 in another, so it did not fail twice',
      });
      expect(result?.check.outcome === 'refuted' && result.check.attempts).toHaveLength(2);
    } finally {
      at.cleanup();
    }
  });

  it('offered again after it was refuted is dropped without a re-run, under any item or slug', async () => {
    const at = places();
    try {
      const counter = join(at.outside, 'count');
      const command = counted(counter, 'exit 0');
      const first = await reproduce_report(fail('S1', command), options(at));
      expect(runs(counter)).toBe(1);

      const again: VerifierReport = {
        results: [{ item: 'S3', status: 'fail', command: `  ${command}\n`, saw: 'it failed again' }],
        findings: [{ slug: 'same-thing', text: 'still broken', command, saw: 'it failed' }],
      };
      const second = await reproduce_report(again, options(at, { refuted: first.refuted }));
      expect(runs(counter)).toBe(1);
      expect(second.results[0]).toMatchObject({ status: 'cannot_verify', claimed: 'fail' });
      expect(second.results[0]?.check).toEqual({
        outcome: 'dropped',
        reason: 'refuted before, for S1: it exited 0 in a clean copy, so the item holds there',
      });
      expect(second.findings[0]?.check.outcome).toBe('dropped');
      expect(second.refuted).toEqual(first.refuted);
    } finally {
      at.cleanup();
    }
  });

  it('refuted early in a report drops a later fail with the same command', async () => {
    const at = places();
    try {
      const counter = join(at.outside, 'count');
      const command = counted(counter, 'exit 0');
      const report: VerifierReport = {
        results: [
          { item: 'S1', status: 'fail', command, saw: 'x' },
          { item: 'S2', status: 'fail', command, saw: 'x' },
        ],
        findings: [],
      };
      const checked = await reproduce_report(report, options(at));
      expect(checked.results.map((result) => result.check.outcome)).toEqual(['refuted', 'dropped']);
      expect(runs(counter)).toBe(1);
      expect(checked.refuted).toHaveLength(1);
    } finally {
      at.cleanup();
    }
  });

  it('leaves the refuted log it was handed as it was', async () => {
    const at = places();
    try {
      const prior = [{ command: 'old', subject: 'S9', reason: 'it exited 0 in a clean copy, so the item holds there' }];
      const checked = await reproduce_report(fail('S1', 'exit 0'), options(at, { refuted: prior }));
      expect(prior).toHaveLength(1);
      expect(checked.refuted.map((entry) => entry.command)).toEqual(['old', 'exit 0']);
    } finally {
      at.cleanup();
    }
  });

  it('is left unchecked, and not logged, when no copy can be made', async () => {
    const at = places();
    try {
      const checked = await reproduce_report(
        fail('S1', 'exit 1'),
        options(at, { temp_root: join(at.outside, 'missing') }),
      );
      const [result] = checked.results;
      expect(result?.status).toBe('cannot_verify');
      expect(result?.check.outcome).toBe('unchecked');
      expect(checked.refuted).toEqual([]);
    } finally {
      at.cleanup();
    }
  });
});

describe('reproduce_report: a finding beyond the contract', () => {
  it('is checked as a fail is: confirmed by two non-zero exits, refuted and logged by exit 0', async () => {
    const at = places();
    try {
      const report: VerifierReport = {
        results: [],
        findings: [
          { slug: 'crash', text: 'it crashes', command: 'exit 2', saw: 'crash' },
          { slug: 'phantom', text: 'it leaks', command: 'true', saw: 'leak' },
        ],
      };
      const checked = await reproduce_report(report, options(at));
      expect(checked.findings.map((finding) => finding.check.outcome)).toEqual(['confirmed', 'refuted']);
      expect(checked.refuted).toEqual([
        { command: 'true', subject: 'phantom', reason: 'it exited 0 in a clean copy, so the item holds there' },
      ]);
    } finally {
      at.cleanup();
    }
  });
});

describe('reproduce_report: a pass', () => {
  it('stands when its command exits 0 in a clean copy, run once', async () => {
    const at = places();
    try {
      const counter = join(at.outside, 'count');
      const report: VerifierReport = {
        results: [{ item: 'S1', status: 'pass', command: counted(counter, 'grep -q original a.txt'), saw: 'ok' }],
        findings: [],
      };
      const checked = await reproduce_report(report, options(at));
      expect(checked.results[0]).toMatchObject({ status: 'pass', claimed: 'pass', check: { outcome: 'reproduced' } });
      expect(runs(counter)).toBe(1);
    } finally {
      at.cleanup();
    }
  });

  it('becomes cannot_verify when its command does not exit 0 in a clean copy', async () => {
    const at = places();
    try {
      // Passes only where the seat left a file behind, which a clean copy hasn't.
      const report: VerifierReport = {
        results: [{ item: 'S1', status: 'pass', command: 'test -f built-by-the-verifier', saw: 'it is there' }],
        findings: [],
      };
      const checked = await reproduce_report(report, options(at));
      const [result] = checked.results;
      expect(result).toMatchObject({ item: 'S1', claimed: 'pass', status: 'cannot_verify' });
      expect(result?.check).toMatchObject({
        outcome: 'not_reproduced',
        reason: 'the pass was not reproduced: in a clean copy it exited 1',
      });
      expect(checked.refuted).toEqual([]);
    } finally {
      at.cleanup();
    }
  });

  it('becomes cannot_verify when it times out', async () => {
    const at = places();
    try {
      const report: VerifierReport = {
        results: [{ item: 'S1', status: 'pass', command: 'sleep 5', saw: 'ok' }],
        findings: [],
      };
      const checked = await reproduce_report(report, options(at, { timeout_ms: 300 }));
      expect(checked.results[0]).toMatchObject({ status: 'cannot_verify', check: { outcome: 'not_reproduced' } });
    } finally {
      at.cleanup();
    }
  });
});

describe('reproduce_report: a cannot_verify', () => {
  it('stays as the seat gave it, and nothing runs', async () => {
    const at = places();
    try {
      const counter = join(at.outside, 'count');
      const report: VerifierReport = {
        results: [{ item: 'C1', status: 'cannot_verify', command: counted(counter, 'exit 1'), saw: 'no way to watch it' }],
        findings: [],
      };
      const checked = await reproduce_report(report, options(at));
      expect(checked.results[0]).toMatchObject({ status: 'cannot_verify', claimed: 'cannot_verify', check: { outcome: 'not_run' } });
      expect(runs(counter)).toBe(0);
    } finally {
      at.cleanup();
    }
  });
});

describe('reproduce_report: a cannot_verify that hands its command over', () => {
  const handed = (item: string, command: string): VerifierReport => ({
    results: [{ item, status: 'cannot_verify', command, saw: 'no browser starts in the sandbox', hand_over: true }],
    findings: [],
  });

  it('is run by the harness once in a clean copy, and stands as a pass when it exits 0', async () => {
    const at = places();
    try {
      const counter = join(at.outside, 'count');
      const checked = await reproduce_report(handed('C1', counted(counter, 'grep -q original a.txt')), options(at));
      expect(checked.results[0]).toMatchObject({
        item: 'C1',
        status: 'pass',
        claimed: 'cannot_verify',
        handed_over: true,
        check: { outcome: 'reproduced' },
      });
      expect(runs(counter)).toBe(1);
    } finally {
      at.cleanup();
    }
  });

  it('stays cannot_verify when it does not exit 0, is never a fail, and refutes nothing', async () => {
    const at = places();
    try {
      const counter = join(at.outside, 'count');
      for (const rest of ['echo broken; exit 1', 'exit 127', 'kill -9 $$']) {
        const checked = await reproduce_report(handed('S1', counted(counter, rest)), options(at));
        expect(checked.results[0]).toMatchObject({
          status: 'cannot_verify',
          claimed: 'cannot_verify',
          handed_over: true,
          check: { outcome: 'not_reproduced' },
        });
        // Nothing unproved is logged against the command either.
        expect(checked.refuted).toEqual([]);
      }
      // One run each: a failure is not tried twice, since it is never confirmed.
      expect(runs(counter)).toBe(3);
    } finally {
      at.cleanup();
    }
  });

  it('must fail on the seed as any pass must: a scenario that holds there too is not verified, a constraint is a guard', async () => {
    const at = places();
    const seed = realpathSync(mkdtempSync(join(tmpdir(), 'volley-reproduce-seed-')));
    try {
      writeFileSync(join(at.root, 'built.txt'), 'the build\n');
      writeFileSync(join(seed, 'a.txt'), 'original\n');
      const with_seed = options(at, { seed: { root: seed, linked_modules: null } });
      // Needs the build: red on the seed.
      const needs = await reproduce_report(handed('S1', 'test -f built.txt'), with_seed);
      expect(needs.results[0]).toMatchObject({ status: 'pass', handed_over: true, check: { outcome: 'reproduced', on_seed: { exit_code: 1 } } });
      // Holds on the seed too.
      const scenario = await reproduce_report(handed('S2', 'test -f a.txt'), with_seed);
      expect(scenario.results[0]).toMatchObject({ status: 'cannot_verify', handed_over: true, check: { outcome: 'passes_on_seed' } });
      const constraint = await reproduce_report(handed('C1', 'test -f a.txt'), with_seed);
      expect(constraint.results[0]).toMatchObject({ status: 'pass', handed_over: true, check: { outcome: 'reproduced', guard: true } });
    } finally {
      at.cleanup();
      rmSync(seed, { recursive: true, force: true });
    }
  });

  it("starts as every re-run does, confined and asked for where the caller confines and asks", async () => {
    const at = places();
    try {
      const asked: string[] = [];
      const confined: string[] = [];
      const checked = await reproduce_report(
        handed('C1', 'true'),
        options(at, {
          allow: async (rerun) => {
            asked.push(`${rerun.on}: ${rerun.command}`);
            return true;
          },
          confine: (file, args) => {
            confined.push(file);
            return { file, args: [...args] };
          },
        }),
      );
      expect(checked.results[0]?.status).toBe('pass');
      expect(asked).toEqual(['build: true']);
      expect(confined).toHaveLength(1);
      // Rejected, it never runs and is not verified.
      const rejected = await reproduce_report(handed('C1', 'true'), options(at, { allow: async () => false }));
      expect(rejected.results[0]).toMatchObject({ status: 'cannot_verify', handed_over: true });
    } finally {
      at.cleanup();
    }
  });
});

describe("reproduce_report: a cannot_verify that names the run's own gate", () => {
  const cannot = (item: string, command: string): VerifierReport => ({
    results: [{ item, status: 'cannot_verify', command, saw: 'my sandbox refused a socket' }],
    findings: [],
  });
  const gate = (red_on_seed: boolean) => ({ names: (command: string) => command.trim() === 'pnpm check', red_on_seed });

  it('takes the gate the harness ran green, running nothing: a pass where the gate was red on the seed', async () => {
    const at = places();
    try {
      const checked = await reproduce_report(cannot('S1', 'pnpm check'), options(at, { gate: gate(true) }));
      expect(checked.results[0]).toMatchObject({
        item: 'S1',
        claimed: 'cannot_verify',
        status: 'pass',
        command: 'pnpm check',
        check: { outcome: 'gate', seed: 'red' },
      });
      expect(readdirSync(at.temp)).toEqual([]);
    } finally {
      at.cleanup();
    }
  });

  it('keeps a constraint as a guard and leaves a scenario not verified where the gate was green on the seed too', async () => {
    const at = places();
    try {
      const constraint = await reproduce_report(cannot('C1', 'pnpm check'), options(at, { gate: gate(false) }));
      expect(constraint.results[0]).toMatchObject({ status: 'pass', check: { outcome: 'gate', seed: 'green', guard: true } });
      const scenario = await reproduce_report(cannot('S1', 'pnpm check'), options(at, { gate: gate(false) }));
      expect(scenario.results[0]).toMatchObject({ status: 'cannot_verify', check: { outcome: 'gate', seed: 'green' } });
      expect(scenario.results[0]?.check.outcome === 'gate' && scenario.results[0].check.guard).toBeUndefined();
    } finally {
      at.cleanup();
    }
  });

  it('leaves every other cannot_verify as the seat gave it: another command, no command, or no green gate this round', async () => {
    const at = places();
    try {
      const other = await reproduce_report(cannot('C1', 'pnpm test'), options(at, { gate: gate(true) }));
      expect(other.results[0]).toMatchObject({ status: 'cannot_verify', check: { outcome: 'not_run' } });
      const none = await reproduce_report(
        { results: [{ item: 'C1', status: 'cannot_verify', saw: 'no way to try it' }], findings: [] },
        options(at, { gate: gate(true) }),
      );
      expect(none.results[0]).toMatchObject({ status: 'cannot_verify', check: { outcome: 'not_run' } });
      const no_gate = await reproduce_report(cannot('C1', 'pnpm check'), options(at));
      expect(no_gate.results[0]).toMatchObject({ status: 'cannot_verify', check: { outcome: 'not_run' } });
    } finally {
      at.cleanup();
    }
  });

  it("re-runs a fail that names the gate as any fail, so a seat's sandbox failure is refuted, never taken", async () => {
    const at = places();
    try {
      const gated = { names: () => true, red_on_seed: true };
      const checked = await reproduce_report(fail('C1', 'true'), options(at, { gate: gated }));
      expect(checked.results[0]).toMatchObject({ claimed: 'fail', status: 'cannot_verify', check: { outcome: 'refuted' } });
    } finally {
      at.cleanup();
    }
  });
});
