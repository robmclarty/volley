import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { command_env } from '../../src/engine.js';
import { holdout_score, resolve_holdout, run_holdout, score_build } from '../../src/holdout.js';
import type { HoldoutPlace } from '../../src/holdout.js';
import { error_kind } from '../../src/types.js';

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

describe('score_build', () => {
  it('runs the holdout in a throwaway copy, so the build root keeps nothing it wrote', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'volley-holdout-build-')));
    const state = realpathSync(mkdtempSync(join(tmpdir(), 'volley-holdout-state-')));
    try {
      mkdirSync(join(root, 'src'));
      writeFileSync(join(root, 'src', 'ledger.txt'), 'balanced\n');
      writeFileSync(join(root, '.env.local'), 'ignored, and copied too\n');
      symlinkSync('src/ledger.txt', join(root, 'link'));
      const scratch = join(state, 'holdout-root');
      const run = await score_build({
        command:
          'test "$(pwd -P)" = "$VOLLEY_BUILD_ROOT" && test "$(cat link)" = balanced && test -f .env.local && ' +
          'mkdir -p test .cache && echo dropped > test/dropped.test.txt && echo over > src/ledger.txt && ' +
          'rm .env.local && echo \'{"passed": 1, "total": 1}\'',
        build_root: root,
        scratch,
        env: command_env(process.env),
        abort: new AbortController().signal,
      });
      expect(run.result).toMatchObject({ ran: true, ok: true, passed: 1, total: 1 });
      expect(readFileSync(join(root, 'src', 'ledger.txt'), 'utf8')).toBe('balanced\n');
      expect(existsSync(join(root, '.env.local'))).toBe(true);
      expect(existsSync(join(root, 'test'))).toBe(false);
      expect(existsSync(join(root, '.cache'))).toBe(false);
      expect(existsSync(scratch)).toBe(false);

      // A build root that can't be copied is a failed run of it, not a throw.
      const lost = await score_build({
        command: 'true',
        build_root: join(root, 'missing'),
        scratch,
        env: command_env(process.env),
        abort: new AbortController().signal,
      });
      expect(lost.result).toMatchObject({ ran: true, ok: false, passed: null });
      expect(lost.line).toContain('its copy of the build root could not be made');
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(state, { recursive: true, force: true });
    }
  });
});

describe('resolve_holdout', () => {
  /** A workspace holding a holdout someone left in it, and a place outside. */
  function places(): { workspace: string; outside: string; place: HoldoutPlace; cleanup: () => void } {
    const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'volley-holdout-ws-')));
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'volley-holdout-out-')));
    mkdirSync(join(workspace, 'holdout'));
    writeFileSync(join(workspace, 'holdout', 'cases.py'), '');
    mkdirSync(join(workspace, 'my dir'));
    writeFileSync(join(workspace, 'my dir', 'run.js'), '');
    writeFileSync(join(workspace, 'hidden.py'), '');
    mkdirSync(join(workspace, 'test'));
    writeFileSync(join(outside, 'holdout.mjs'), '');
    mkdirSync(join(outside, 'cases'));
    return {
      workspace,
      outside,
      place: {
        workspace,
        worktree: false,
        state_dir: join(outside, 'state'),
        cwd: outside,
        contained: false,
        env: { PATH: process.env['PATH'], WS: workspace, OUT: outside },
      },
      cleanup: () => {
        rmSync(workspace, { recursive: true, force: true });
        rmSync(outside, { recursive: true, force: true });
      },
    };
  }

  function refusal(command: string, place: HoldoutPlace): string {
    try {
      resolve_holdout(command, place);
    } catch (err) {
      expect(error_kind(err)).toBe('config_error');
      return String(err);
    }
    return 'accepted';
  }

  it('refuses a state directory that lands inside the workspace however it is spelled, and takes one outside', () => {
    const { workspace, outside, place, cleanup } = places();
    try {
      const command = `node ${outside}/holdout.mjs`;
      const refused = 'needs the run\'s state outside the workspace';
      // Through a link outside that leads in, to a directory or to none yet.
      mkdirSync(join(workspace, '.state'));
      symlinkSync(join(workspace, '.state'), join(outside, 'state-link'));
      symlinkSync(join(workspace, 'later'), join(outside, 'later-link'));
      expect(refusal(command, { ...place, state_dir: join(outside, 'state-link') })).toContain(refused);
      expect(refusal(command, { ...place, state_dir: join(outside, 'later-link', 'runs') })).toContain(refused);
      // The workspace itself.
      expect(refusal(command, { ...place, state_dir: workspace })).toContain(refused);
      // Spelled in another case, which macOS's filesystem takes as the same.
      if (process.platform === 'darwin') {
        expect(refusal(command, { ...place, state_dir: join(workspace.toUpperCase(), 'state') })).toContain(refused);
        expect(refusal(`node ${workspace.toUpperCase()}/hidden.py`, place)).toContain('inside the workspace, where a seat');
      }
      // A path outside, its temporary directory spelled either way.
      expect(resolve_holdout(command, place)).toBe(command);
      expect(resolve_holdout(command, { ...place, workspace: workspace.replace(/^\/private\//, '/') })).toBe(command);
    } finally {
      cleanup();
    }
  });

  it('refuses each way of naming a path inside the workspace, from either working directory', () => {
    const { workspace, place, cleanup } = places();
    try {
      for (const cwd of [workspace, place.cwd]) {
        for (const command of [
          // A bare word that names a directory.
          'pytest holdout',
          'cd $WS && pytest holdout',
          // A quoted path with a space in it.
          'node "$WS/my dir/run.js"',
          "node '" + workspace + "/my dir/run.js'",
          // Shell punctuation stuck to the word.
          'node $WS/hidden.py;echo',
          '(python3 $WS/hidden.py)',
          'python3<hidden.py',
          'cat hidden.py|python3',
          // A path inside code handed to an interpreter.
          `python3 -c "exec(open('$WS/hidden.py').read())"`,
          // An option's value, an assignment, a program by path.
          'node $OUT/holdout.mjs --cases=holdout',
          'CASES=${WS}/holdout node $OUT/holdout.mjs',
          '$WS/hidden.py',
          // A path inside a command substitution is still a path it names.
          'node $(echo $WS/hidden.py)',
        ]) {
          expect(refusal(command, { ...place, cwd }), command).toContain('inside the workspace, where a seat');
        }
      }
    } finally {
      cleanup();
    }
  });

  it('takes the program a command runs, a runner\'s script, and the build by $VOLLEY_BUILD_ROOT', () => {
    const { workspace, outside, place, cleanup } = places();
    try {
      for (const command of [
        // `test` is a program and a script name here, not the workspace's test/.
        `test -d ${workspace} && node ${outside}/holdout.mjs`,
        `cd ${outside} && npm test`,
        `cd ${outside} && pnpm run test`,
        `node ${outside}/holdout.mjs --root="$VOLLEY_BUILD_ROOT" "$VOLLEY_BUILD_ROOT/src" > /dev/null 2>&1`,
        `python3 -m pytest ${outside}/cases -q --rootdir=$VOLLEY_BUILD_ROOT`,
        `f() { node ${outside}/holdout.mjs; }; f`,
        `for f in ${outside}/cases/*; do echo $f; done`,
      ]) {
        expect(resolve_holdout(command, place), command).toBe(command);
      }
    } finally {
      cleanup();
    }
  });

  it('refuses a program that is not on PATH, or a script that is not there, before any spend', () => {
    const { outside, place, cleanup } = places();
    try {
      expect(refusal('volley-no-such-holdout-runner --all', place)).toContain(
        "runs volley-no-such-holdout-runner, which isn't a program on PATH",
      );
      expect(refusal(`node ${outside}/typo/holdout.mjs`, place)).toContain(
        `runs ${outside}/typo/holdout.mjs, which doesn't exist`,
      );
      expect(refusal(`cd ${outside} && /no/such/bin/holdout`, place)).toContain("which doesn't exist");
      expect(refusal(`node ${outside}/typo.mjs`, place)).toContain('Check the command');
      // A script relative to the build may be the builder's to make.
      expect(resolve_holdout('node holdout-made-by-the-build.mjs', place)).not.toBeNull();
    } finally {
      cleanup();
    }
  });

  it('refuses any holdout inside the sandbox, where the builder can reach its record', () => {
    const { outside, place, cleanup } = places();
    try {
      expect(refusal(`node ${outside}/holdout.mjs`, { ...place, contained: true })).toContain(
        '--holdout (holdout) is refused inside the sandbox',
      );
    } finally {
      cleanup();
    }
  });
});
