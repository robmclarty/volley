/**
 * The full run's gate check on macOS, the state root out of reach (D56
 * (check-holds-no-hidden)): the Seatbelt profile, its argv, its probe, and
 * which confinement the check takes on each host. The live blocks run
 * `sandbox-exec` itself and only on macOS.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { run_checkride } from '../../src/check/checkride.js';
import { run_command_check } from '../../src/check/command.js';
import { exit_code_for_error } from '../../src/exit_codes.js';
import { landlock_exec_argv, landlock_launcher } from '../../src/landlock.js';
import { check_confinement } from '../../src/phases.js';
import {
  probe_seatbelt,
  refuse_unconfined_check,
  resolved_path,
  SANDBOX_EXEC,
  seatbelt_argv,
  seatbelt_profile,
} from '../../src/seatbelt.js';

function thrown(run: () => unknown): unknown {
  try {
    run();
  } catch (err) {
    return err;
  }
  throw new Error('expected a throw');
}

const on_mac = process.platform === 'darwin';

describe('the Seatbelt profile', () => {
  it('allows everything but the state root, and every write to the directories above it', () => {
    const profile = seatbelt_profile(['/Users/me/.local/state/volley']);
    expect(profile.split('\n')).toEqual([
      '(version 1)',
      '(allow default)',
      '(deny file-read* file-write* process-exec* (subpath "/Users/me/.local/state/volley"))',
      '(deny file-write* (literal "/Users/me/.local/state") (literal "/Users/me/.local") (literal "/Users/me") (literal "/Users") (literal "/"))',
    ]);
  });

  it('names a path both as written and as the kernel resolves it, made yet or not', () => {
    const real_tmp = realpathSync(tmpdir());
    const unmade = join(tmpdir(), 'volley-seatbelt-unmade', 'state');
    expect(resolved_path(unmade)).toBe(join(real_tmp, 'volley-seatbelt-unmade', 'state'));
    const profile = seatbelt_profile([unmade]);
    expect(profile).toContain(`(subpath "${join(real_tmp, 'volley-seatbelt-unmade', 'state')}")`);
    expect(profile).toContain(`(subpath "${unmade}")`);
  });

  it('quotes a path as a Scheme string, and needs a path to deny', () => {
    expect(seatbelt_profile(['/a "b"\\c'])).toContain('(subpath "/a \\"b\\"\\\\c")');
    const err = thrown(() => seatbelt_profile([]));
    expect(exit_code_for_error(err)).toBe(5);
  });

  it('starts the program under sandbox-exec with the profile inline', () => {
    expect(seatbelt_argv(['/s'], 'pnpm', ['exec', 'checkride'])).toEqual({
      file: SANDBOX_EXEC,
      args: ['-p', seatbelt_profile(['/s']), 'pnpm', 'exec', 'checkride'],
    });
  });

  it('refuses an unconfined check by name with exit 5', () => {
    const err = thrown(() => refuse_unconfined_check('a Seatbelt profile (sandbox-exec)', 'sandbox_apply: Operation not permitted'));
    expect(exit_code_for_error(err)).toBe(5);
    expect(err instanceof Error ? err.message : '').toMatch(
      /--verify always runs the gate check with the state root out of reach.*a Seatbelt profile \(sandbox-exec\), which doesn't hold: sandbox_apply/,
    );
  });
});

describe('the check confinement each host takes', () => {
  const full = { verify: 'always' as const, state_dir: '/state/volley' };

  it('is none for a run without --verify always, or one with no state root of its own', () => {
    expect(check_confinement({ state_dir: '/s' }, {}, 'darwin')).toBeUndefined();
    expect(check_confinement({ state_dir: '/s' }, {}, 'linux')).toBeUndefined();
    expect(check_confinement({ verify: 'always', state_dir: null }, {}, 'darwin')).toBeUndefined();
  });

  it('is sandbox-exec on macOS, the Landlock launcher on Linux and in the container', () => {
    expect(check_confinement(full, {}, 'darwin')?.('pnpm', ['test'])).toEqual(
      seatbelt_argv(['/state/volley'], 'pnpm', ['test']),
    );
    const landlock = landlock_exec_argv(landlock_launcher(), ['/state/volley'], 'sh', ['-c', 'true']);
    expect(check_confinement(full, {}, 'linux')?.('sh', ['-c', 'true'])).toEqual(landlock);
    expect(check_confinement(full, { VOLLEY_CONTAINED: '1' }, 'darwin')?.('sh', ['-c', 'true'])).toEqual(landlock);
  });

  it('refuses by name with exit 5 on a host with neither', () => {
    const err = thrown(() => check_confinement(full, {}, 'win32'));
    expect(exit_code_for_error(err)).toBe(5);
    expect(err instanceof Error ? err.message : '').toContain('only on macOS (sandbox-exec) or Linux (Landlock), not on win32');
  });
});

describe('a check runner under a confinement', () => {
  it('starts the command check through the rewrite, and checkride too', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'volley-confine-'));
    try {
      const seen = join(dir, 'argv.txt');
      const record = (file: string, args: readonly string[]) => ({
        file: 'sh',
        args: ['-c', `printf '%s\\n' "$@" > "${seen}"; exit 2`, 'sh', file, ...args],
      });
      await run_command_check({ command: 'echo hi', workspace: dir, confine: record });
      expect(readFileSync(seen, 'utf8')).toBe('sh\n-c\necho hi\n');
      await expect(run_checkride({ workspace: dir, confine: record })).rejects.toThrow(/checkride harness error/);
      expect(readFileSync(seen, 'utf8')).toBe('pnpm\nexec\ncheckride\n--json\n--digest\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe.runIf(on_mac)('sandbox-exec on this Mac', () => {
  function places(): { workspace: string; state: string; parent: string; hidden: string; cleanup: () => void } {
    const parent = mkdtempSync(join(tmpdir(), 'volley-seatbelt-'));
    const workspace = join(parent, 'ws');
    const state = join(parent, 'home', 'state', 'volley');
    mkdirSync(workspace);
    mkdirSync(join(state, 'run-1'), { recursive: true });
    const hidden = join(state, 'run-1', 'hidden.test.mjs');
    writeFileSync(hidden, 'HIDDEN-CANARY\n');
    return { workspace, state, parent, hidden, cleanup: () => rmSync(parent, { recursive: true, force: true }) };
  }

  it('shuts every route into the state root and leaves the workspace and the rest of the disk', () => {
    const p = places();
    try {
      const home = join(p.parent, 'home');
      const script = [
        `cat "${p.hidden}"`,
        `ls "${p.state}/run-1"`,
        `ln -s "${p.hidden}" "${p.workspace}/sym"; cat "${p.workspace}/sym"`,
        `ln "${p.hidden}" "${p.workspace}/hard"`,
        `cp "${p.hidden}" "${p.workspace}/copy"`,
        // Renaming a directory above the state root would carry it out of the rule.
        `mv "${home}" "${p.parent}/moved"; cat "${p.parent}/moved/state/volley/run-1/hidden.test.mjs"`,
        `mv "${join(home, 'state')}" "${home}/moved"`,
        `echo planted > "${p.state}/run-1/planted"`,
        `echo built > "${p.workspace}/built.txt" && echo WORKSPACE:ok`,
        `echo beside > "${home}/beside.txt" && echo BESIDE:ok`,
        'head -c 4 /etc/hosts; echo; echo DONE',
      ].join('\n');
      const launch = seatbelt_argv([p.state], '/bin/sh', ['-c', script]);
      const res = spawnSync(launch.file, launch.args, { cwd: p.workspace, encoding: 'utf8' });
      const out = `${res.stdout}${res.stderr}`;
      expect(out).not.toContain('HIDDEN-CANARY');
      expect(out.match(/Operation not permitted/g)?.length ?? 0).toBeGreaterThanOrEqual(7);
      expect(out).toContain('WORKSPACE:ok');
      expect(out).toContain('BESIDE:ok');
      expect(out).toContain('DONE');
      expect(existsSync(join(p.state, 'run-1', 'planted'))).toBe(false);
      expect(existsSync(p.hidden)).toBe(true);
    } finally {
      p.cleanup();
    }
  });

  it('probes as holding with the workspace in reach and the state root out of it', () => {
    const p = places();
    try {
      expect(probe_seatbelt({ deny: [p.state], workspace: p.workspace })).toEqual({ ok: true });
      // A workspace inside the denied root can't be read, so the check couldn't run.
      expect(probe_seatbelt({ deny: [p.state], workspace: join(p.state, 'run-1') })).toEqual({
        ok: false,
        reason: expect.stringContaining("can't read the workspace"),
      });
    } finally {
      p.cleanup();
    }
  });
});
