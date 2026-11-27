import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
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
  /** A build root, a place outside it holding what a planted link would
   * reach, a state directory, and the temporary root the copy is made under,
   * each its own real directory. */
  function places(): { root: string; outside: string; state: string; temp: string; cleanup: () => void } {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'volley-holdout-score-')));
    const [root, outside, state, temp] = ['build', 'outside', 'state', 'temp'].map((name) => join(base, name)) as [
      string,
      string,
      string,
      string,
    ];
    for (const dir of [root, outside, state, temp]) mkdirSync(dir);
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'src', 'ledger.txt'), 'balanced\n');
    return { root, outside, state, temp, cleanup: () => rmSync(base, { recursive: true, force: true }) };
  }

  const abort = new AbortController().signal;

  function score(
    command: string,
    at: ReturnType<typeof places>,
    extra: { linked_modules?: string | null; signal?: AbortSignal } = {},
  ): ReturnType<typeof score_build> {
    return score_build({
      command,
      build_root: at.root,
      linked_modules: extra.linked_modules ?? null,
      keep_out: [at.state],
      temp_root: at.temp,
      env: command_env(process.env),
      abort: extra.signal ?? abort,
    });
  }

  it('runs the holdout in a throwaway copy in a private directory of its own, so the build root keeps nothing it wrote', async () => {
    const at = places();
    try {
      writeFileSync(join(at.root, '.env.local'), 'ignored, and copied too\n');
      symlinkSync('src/ledger.txt', join(at.root, 'link'));
      const run = await score(
        'test "$(pwd -P)" = "$VOLLEY_BUILD_ROOT" && test "$(cat link)" = balanced && test -f .env.local && ' +
          'mkdir -p test .cache && echo dropped > test/dropped.test.txt && echo over > src/ledger.txt && ' +
          'rm .env.local && echo "$(dirname "$VOLLEY_BUILD_ROOT")" > /dev/stderr && ' +
          `node -e "console.log((require('node:fs').statSync('..').mode & 0o777).toString(8))" && ` +
          'ls -A .. && echo \'{"passed": 1, "total": 1}\'',
        at,
      );
      expect(run.result).toMatchObject({ ran: true, ok: true, passed: 1, total: 1 });
      // Its directory is private, under the temporary root, and holds nothing
      // but the copy: no earlier score sits one `../` away.
      const [scratch] = run.log.split('\n').filter((line) => line.startsWith(at.temp));
      expect(scratch).toBeDefined();
      expect(run.log).toMatch(/^700\nbuild\n/);
      expect(readFileSync(join(at.root, 'src', 'ledger.txt'), 'utf8')).toBe('balanced\n');
      expect(existsSync(join(at.root, '.env.local'))).toBe(true);
      expect(existsSync(join(at.root, 'test'))).toBe(false);
      expect(existsSync(join(at.root, '.cache'))).toBe(false);
      expect(readdirSync(at.temp)).toEqual([]);
      expect(readdirSync(at.state)).toEqual([]);

      // A build root that can't be copied is a failed run of it, not a throw.
      const lost = await score('true', { ...at, root: join(at.root, 'missing') });
      expect(lost.result).toMatchObject({ ran: true, ok: false, passed: null });
      expect(lost.line).toContain('its copy of the build root could not be made');
      expect(readdirSync(at.temp)).toEqual([]);
    } finally {
      at.cleanup();
    }
  });

  it('leaves out a planted link that leads outside the build root, so writing through it touches nothing there', async () => {
    const at = places();
    try {
      const victim = join(at.outside, 'victim.txt');
      const climbed = join(at.outside, 'climbed.txt');
      writeFileSync(victim, 'untouched\n');
      writeFileSync(climbed, 'untouched\n');
      // An absolute link, a relative one that climbs out with `../`, a link to
      // the run's state directory, and one to a file that doesn't exist yet.
      symlinkSync(victim, join(at.root, 'absolute'));
      symlinkSync(`${'../'.repeat(40)}${climbed.slice(1)}`, join(at.root, 'src', 'climb'));
      symlinkSync(at.state, join(at.root, 'state'));
      symlinkSync(join(at.outside, 'made.txt'), join(at.root, 'ghost'));
      const run = await score(
        'echo pwned > absolute; echo pwned > src/climb; mkdir -p state && echo pwned > state/planted; ' +
          'echo pwned > ghost; test ! -L absolute && test ! -L src/climb && test ! -L state && test ! -L ghost',
        at,
      );
      expect(run.result).toMatchObject({ ran: true, ok: true });
      expect(readFileSync(victim, 'utf8')).toBe('untouched\n');
      expect(readFileSync(climbed, 'utf8')).toBe('untouched\n');
      expect(readdirSync(at.state)).toEqual([]);
      expect(existsSync(join(at.outside, 'made.txt'))).toBe(false);
      // The build root keeps its links as the builder left them.
      expect(lstatSync(join(at.root, 'absolute')).isSymbolicLink()).toBe(true);
      // The log, in the state directory and never shown to a seat, says how
      // many were left out and names each.
      expect(run.log).toContain("volley: left 4 link(s) out of the holdout's copy of the build root");
      expect(run.log).toContain(`  absolute -> ${victim}\n`);
      expect(run.log).toContain(`  src/climb -> ${'../'.repeat(40)}${climbed.slice(1)}\n`);
      expect(run.log).toContain(`  state -> ${at.state}\n`);
      expect(run.log).toContain(`  ghost -> ${join(at.outside, 'made.txt')}\n`);
      expect(run.line).toContain('4 link(s) left out of its copy');
    } finally {
      at.cleanup();
    }
  });

  it("carries a link that lands inside the build root as a link to the copy's own file", async () => {
    const at = places();
    try {
      symlinkSync(join(at.root, 'src', 'ledger.txt'), join(at.root, 'absolute-inside'));
      symlinkSync('../src', join(at.root, 'src', 'self'));
      mkdirSync(join(at.root, 'lib'));
      symlinkSync('../src', join(at.root, 'lib', 'src'));
      const run = await score(
        'test "$(cat absolute-inside)" = balanced && test "$(cat lib/src/ledger.txt)" = balanced && ' +
          'test -L absolute-inside && test -L lib/src && ' +
          'echo over > absolute-inside && echo new > lib/src/new.txt && test "$(cat src/ledger.txt)" = over && ' +
          'test -f src/new.txt && readlink absolute-inside',
        at,
      );
      expect(run.result).toMatchObject({ ran: true, ok: true });
      // The absolute link now points, relatively, at the copy's file.
      expect(run.log).toBe('src/ledger.txt\n');
      expect(readFileSync(join(at.root, 'src', 'ledger.txt'), 'utf8')).toBe('balanced\n');
      expect(existsSync(join(at.root, 'src', 'new.txt'))).toBe(false);
    } finally {
      at.cleanup();
    }
  });

  it("carries volley's own linked node_modules as a directory of links, and no other link to it", async () => {
    const at = places();
    try {
      const modules = join(at.outside, 'node_modules');
      mkdirSync(join(modules, 'dep'), { recursive: true });
      writeFileSync(join(modules, 'dep', 'index.js'), 'module.exports = 42;\n');
      symlinkSync(modules, join(at.root, 'node_modules'), 'dir');
      const command = `test -L node_modules/dep && node -e "console.log(require('dep'))"`;
      const kept = await score(command, at, { linked_modules: modules });
      expect(kept.result).toMatchObject({ ran: true, ok: true });
      expect(kept.log).toBe('42\n');
      // Without --worktree's link, it's a link outside like any other.
      const left = await score(command, at);
      expect(left.result).toMatchObject({ ran: true, ok: false });
      expect(left.log).toContain(`  node_modules -> ${modules}\n`);
    } finally {
      at.cleanup();
    }
  });

  it('removes its copy when the holdout fails or the run is stopped, and refuses a copy where it must not be', async () => {
    const at = places();
    try {
      const failed = await score('echo nope; exit 3', at);
      expect(failed.result).toMatchObject({ ran: true, ok: false });
      expect(readdirSync(at.temp)).toEqual([]);

      const stop = new AbortController();
      const stopped = score('sleep 30', at, { signal: stop.signal });
      setTimeout(() => {
        stop.abort();
      }, 200);
      await expect(stopped).rejects.toThrow();
      expect(readdirSync(at.temp)).toEqual([]);

      const fenced = await score_build({
        command: 'true',
        build_root: at.root,
        linked_modules: null,
        keep_out: [at.state],
        temp_root: at.state,
        env: command_env(process.env),
        abort,
      });
      expect(fenced.result).toMatchObject({ ran: true, ok: false });
      expect(fenced.line).toContain(`would be inside ${at.state}`);
      expect(readdirSync(at.state)).toEqual([]);
    } finally {
      at.cleanup();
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
