import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { command_env } from '../../src/engine.js';
import { holdout_score, run_holdout } from '../../src/holdout.js';

describe('holdout_score', () => {
  it('reads the score off the last non-empty line of stdout', () => {
    expect(holdout_score('case 1 ok\ncase 2 failed\n{"passed": 1, "total": 2}\n\n')).toEqual({
      passed: 1,
      total: 2,
      by: null,
    });
    expect(
      holdout_score('{"passed":3,"total":4,"by":{"errors":[1,2],"reading":[2,2],"bad":[1],"worse":"x"}}'),
    ).toEqual({ passed: 3, total: 4, by: { errors: [1, 2], reading: [2, 2] } });
  });

  it('has no score without a JSON object with numeric passed and total last', () => {
    const none = { passed: null, total: null, by: null };
    for (const stdout of [
      '',
      'all good',
      '{"passed": 1, "total": 2}\nthen a line after it',
      '{"passed": "1", "total": 2}',
      '{"passed": 1}',
      '[1, 2]',
      '{not json',
    ]) {
      expect(holdout_score(stdout)).toEqual(none);
    }
  });
});

describe('run_holdout', () => {
  function temp_root(): { root: string; cleanup: () => void } {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'volley-holdout-root-')));
    return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
  }

  const abort = new AbortController().signal;

  it('runs in the build root with the given environment and VOLLEY_BUILD_ROOT, exit 0 a pass', async () => {
    const { root, cleanup } = temp_root();
    try {
      const run = await run_holdout({
        command:
          'test "$(pwd -P)" = "$VOLLEY_BUILD_ROOT" && test -z "$ANTHROPIC_API_KEY" && ' +
          'echo "$MARK" && echo \'{"passed": 5, "total": 5}\'',
        build_root: root,
        env: { ...command_env({ ...process.env, ANTHROPIC_API_KEY: 'sk-test' }), MARK: 'marked' },
        abort,
      });
      expect(run.result).toMatchObject({ ran: true, ok: true, passed: 5, total: 5, by: null });
      expect(run.log).toContain('marked');
      expect(run.line).toMatch(/^holdout: 5\/5 passed \(exit 0, \d+\.\ds\)$/);
    } finally {
      cleanup();
    }
  });

  it('records a non-zero exit as a failed run, keeping its score', async () => {
    const { root, cleanup } = temp_root();
    try {
      const run = await run_holdout({
        command: 'echo \'{"passed": 2, "total": 5}\'; echo oops >&2; exit 1',
        build_root: root,
        env: command_env(process.env),
        abort,
      });
      expect(run.result).toMatchObject({ ran: true, ok: false, passed: 2, total: 5 });
      expect(run.log).toContain('oops');
      expect(run.line).toContain('holdout: 2/5 passed (exit 1');
    } finally {
      cleanup();
    }
  });

  it('records a holdout that times out or cannot start as ran and failed, never thrown', async () => {
    const { root, cleanup } = temp_root();
    try {
      const slow = await run_holdout({
        command: 'sleep 5',
        build_root: root,
        env: command_env(process.env),
        abort,
        timeout_ms: 100,
      });
      expect(slow.result).toEqual({
        ran: true,
        ok: false,
        passed: null,
        total: null,
        by: null,
        duration_ms: expect.any(Number) as number,
      });
      expect(slow.result.duration_ms).toBeLessThan(4000);
      expect(slow.log).toContain('it ran past 0.1s and was stopped');
      expect(slow.line).toBe('holdout: failed, it ran past 0.1s and was stopped');

      const nowhere = await run_holdout({
        command: 'true',
        build_root: join(root, 'missing'),
        env: command_env(process.env),
        abort,
      });
      expect(nowhere.result).toMatchObject({ ran: true, ok: false, passed: null });
      expect(nowhere.log).toContain('it could not start');

      const unknown = await run_holdout({
        command: 'volley-no-such-holdout-command',
        build_root: root,
        env: command_env(process.env),
        abort,
      });
      expect(unknown.result).toMatchObject({ ran: true, ok: false });
      expect(unknown.line).toContain('holdout: failed (exit 127');
    } finally {
      cleanup();
    }
  });

  it("stops with the run when the run's own signal fires", async () => {
    const { root, cleanup } = temp_root();
    try {
      const stop = new AbortController();
      const running = run_holdout({
        command: 'sleep 5',
        build_root: root,
        env: command_env(process.env),
        abort: stop.signal,
      });
      setTimeout(() => stop.abort(), 50);
      await expect(running).rejects.toThrow('aborted');
    } finally {
      cleanup();
    }
  });
});
