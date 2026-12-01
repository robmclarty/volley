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

  it('denies each sealed root beside the state root, on either host, and none without one', () => {
    const sealed = { ...full, sealed_roots: ['/data/runs'] };
    expect(check_confinement(sealed, {}, 'darwin')?.('pnpm', ['test'])).toEqual(
      seatbelt_argv(['/state/volley', '/data/runs'], 'pnpm', ['test']),
    );
    expect(check_confinement(sealed, {}, 'linux')?.('sh', ['-c', 'true'])).toEqual(
      landlock_exec_argv(landlock_launcher(), ['/state/volley', '/data/runs'], 'sh', ['-c', 'true']),
    );
    // What the caller names beside (the hidden copies' root under acp) comes last.
    expect(check_confinement(sealed, {}, 'darwin', ['/beside'])?.('sh', [])).toEqual(
      seatbelt_argv(['/state/volley', '/data/runs', '/beside'], 'sh', []),
    );
    // Sealed roots alone confine nothing: only a full run's commands are held.
    expect(check_confinement({ state_dir: '/s', sealed_roots: ['/data/runs'] }, {}, 'darwin')).toBeUndefined();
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

  it("keeps a command out of a sibling run's hidden tests when the runs' directory is sealed", () => {
    const parent = mkdtempSync(join(tmpdir(), 'volley-seatbelt-runs-'));
    try {
      const workspace = join(parent, 'ws');
      const runs = join(parent, 'runs');
      const state = join(runs, 'r2', 'volley');
      const sibling = join(runs, 'r1', 'volley', 'tests', 'hidden', 'S1.test.sh');
      mkdirSync(workspace);
      mkdirSync(state, { recursive: true });
      mkdirSync(join(sibling, '..'), { recursive: true });
      writeFileSync(sibling, 'SIBLING-CANARY\n');
      writeFileSync(join(runs, 'r1', 'volley', 'ledger.jsonl'), 'LEDGER-CANARY\n');
      const script = [
        `cat "${sibling}"`,
        `cat "${join(runs, 'r1', 'volley', 'ledger.jsonl')}"`,
        `ls "${runs}"`,
        `cp "${sibling}" "${workspace}/copy"`,
        `echo built > "${workspace}/built.txt" && echo WORKSPACE:ok`,
        'echo DONE',
      ].join('\n');
      const run = (config: Parameters<typeof check_confinement>[0]): string => {
        const launch = check_confinement(config, {}, 'darwin')?.('/bin/sh', ['-c', script]);
        if (launch === undefined) throw new Error('no confinement');
        const res = spawnSync(launch.file, launch.args, { cwd: workspace, encoding: 'utf8' });
        return `${res.stdout}${res.stderr}`;
      };
      // The state root alone, as a run outside the protocol denies: the sibling reads.
      expect(run({ verify: 'always', state_dir: state })).toContain('SIBLING-CANARY');
      rmSync(join(workspace, 'copy'), { force: true });
      const sealed = run({ verify: 'always', state_dir: state, sealed_roots: [runs] });
      expect(sealed).not.toContain('SIBLING-CANARY');
      expect(sealed).not.toContain('LEDGER-CANARY');
      expect(sealed.match(/Operation not permitted/g)?.length ?? 0).toBeGreaterThanOrEqual(4);
      expect(sealed).toContain('WORKSPACE:ok');
      expect(sealed).toContain('DONE');
      expect(existsSync(join(workspace, 'copy'))).toBe(false);
      // The probe tries each denied root, not the first alone.
      expect(probe_seatbelt({ deny: [state, runs], workspace })).toEqual({ ok: true });
    } finally {
      rmSync(parent, { recursive: true, force: true });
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
