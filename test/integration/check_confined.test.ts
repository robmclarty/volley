/**
 * The full run's gate check with the state root out of reach (D56
 * (check-holds-no-hidden)): a check whose test prints a file under the state
 * root, run through the real check phase. Under `--verify always` it can't
 * read the file, on macOS under `sandbox-exec` and on Linux under step 48's
 * Landlock launcher, and the check otherwise runs as it does today; a host
 * where neither holds is refused at startup by name with exit 5; and a run
 * without the flag runs its check as it does today (C2 (baseline-holds)).
 *
 * The last block runs the check's argv in the real hardened container,
 * opt-in as `test/integration/landlock.test.ts` is: VOLLEY_SANDBOX_TEST=1 with
 * a volley image built from this tree.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { run, step } from 'fascicle';
import { resolve_config } from '../../src/config.js';
import type { ResolveOptions } from '../../src/config.js';
import { exit_code_for_error } from '../../src/exit_codes.js';
import { landlock_exec_argv, probe_landlock } from '../../src/landlock.js';
import type { LandlockProbe } from '../../src/landlock.js';
import { initial_state } from '../../src/loop_state.js';
import { check_confinement, check_phase } from '../../src/phases.js';
import { SANDBOX_STATE_ROOT, sandbox_run_args } from '../../src/sandbox.js';
import type { SeatbeltProbe } from '../../src/seatbelt.js';
import type { CheckResult, ResolvedConfig } from '../../src/types.js';
import { silent_renderer, temp_git_workspace, test_config } from '../helpers/harness.js';

const CANARY = 'HIDDEN-CANARY-49';

/** Whether this host can hold a check at all: macOS, or Linux with Landlock. */
const holds_here =
  process.platform === 'darwin' || (process.platform === 'linux' && probe_landlock().ok);

type Places = { workspace: string; state_dir: string; hidden: string; cleanup: () => void };

function places(): Places {
  const made = temp_git_workspace();
  const state_dir = realpathSync(mkdtempSync(join(tmpdir(), 'volley-check-state-')));
  mkdirSync(join(state_dir, 'run-1', 'tests'), { recursive: true });
  const hidden = join(state_dir, 'run-1', 'tests', 'item-1.test.mjs');
  writeFileSync(hidden, `// ${CANARY}\n`);
  return {
    workspace: made.workspace,
    state_dir,
    hidden,
    cleanup: () => {
      rmSync(state_dir, { recursive: true, force: true });
      made.cleanup();
    },
  };
}

/** The check phase over `config`, as the loop runs it. */
async function check_of(config: ResolvedConfig): Promise<CheckResult> {
  const deps = { config, renderer: silent_renderer(), baseline: null };
  const state = await run(step('check', (s: ReturnType<typeof initial_state>, ctx) => check_phase(deps, s, ctx)), initial_state(), {
    install_signal_handlers: false,
  });
  if (state.check === null) throw new Error('the check left no result');
  return state.check;
}

/** A check whose "test" prints the hidden test, then does the work a check
 * does: writes its report in the workspace and exits as the tests did. */
function leaking_check(p: Places, exit: number): string {
  return (
    `cat "${p.hidden}"; ls "${p.state_dir}/run-1/tests"; ` +
    `echo report > .check-report.txt && echo "REPORT:ok"; echo "HOME:$HOME"; exit ${String(exit)}`
  );
}

function config_for(p: Places, overrides: Partial<ResolvedConfig> = {}): ResolvedConfig {
  return test_config({
    workspace: p.workspace,
    state_dir: p.state_dir,
    verify: 'always',
    check_resolved: 'command',
    check: leaking_check(p, 0),
    ...overrides,
  });
}

describe.runIf(holds_here)('the gate check under --verify always, on this host', () => {
  it("can't read a file under the state root, by any route the test takes", async () => {
    const p = places();
    try {
      const check = `${leaking_check(p, 0)}; ln -s "${p.hidden}" leak; cat leak; cp "${p.hidden}" copied`;
      const result = await check_of(config_for(p, { check }));
      expect(result.log).not.toContain(CANARY);
      expect(existsSync(join(p.workspace, 'copied'))).toBe(false);
      expect(result.log).toMatch(process.platform === 'darwin' ? /Operation not permitted/ : /Permission denied/);
    } finally {
      p.cleanup();
    }
  });

  it('otherwise runs as it does today: in the workspace, with its environment, its exit code its own', async () => {
    const p = places();
    try {
      const green = await check_of(config_for(p));
      expect(green).toMatchObject({ ran: true, runner: 'command', ok: true, exit_code: 0 });
      expect(green.log).toContain('REPORT:ok');
      expect(green.log).toContain(`HOME:${process.env['HOME'] ?? ''}`);
      expect(readFileSync(join(p.workspace, '.check-report.txt'), 'utf8')).toBe('report\n');
      const red = await check_of(config_for(p, { check: leaking_check(p, 3) }));
      expect(red).toMatchObject({ ok: false, exit_code: 3 });
      expect(red.log).not.toContain(CANARY);
    } finally {
      p.cleanup();
    }
  });
});

describe('a run without --verify always', () => {
  it('runs its check as it does today, unconfined', async () => {
    const p = places();
    try {
      const { verify: _verify, ...rest } = config_for(p);
      const today: ResolvedConfig = rest;
      expect(check_confinement(today)).toBeUndefined();
      const result = await check_of(today);
      // Today's check reads what volley's own user can: the leak D56 closes
      // under the flag.
      expect(result.log).toContain(CANARY);
      expect(result).toMatchObject({ ok: true, exit_code: 0 });
    } finally {
      p.cleanup();
    }
  });
});

function refusal(go: () => unknown): { message: string; exit: number } {
  try {
    go();
  } catch (err) {
    return { message: err instanceof Error ? err.message : String(err), exit: exit_code_for_error(err) };
  }
  throw new Error('expected a refusal');
}

const HOLDS = (): SeatbeltProbe => ({ ok: true });
const FAILS = (): SeatbeltProbe => ({ ok: false, reason: 'sandbox_apply: Operation not permitted' });
const LANDLOCK = (): LandlockProbe => ({ ok: true, abi: 6 });
const NO_LANDLOCK = (): LandlockProbe => ({ ok: false, reason: 'no Landlock in this kernel (errno 38)' });
const UNREAD = (): never => {
  throw new Error('probed for a run that needs no confinement');
};

/** A full run on the host: a claude_cli builder, the one D42
 * (host-builder-sandboxed) holds there. */
function host_run(p: Places) {
  return {
    prompt: 'do it',
    workspace: p.workspace,
    criteria: 'it is done',
    state_dir: p.state_dir,
    verify: 'always' as const,
    check: 'true',
    builder_provider: 'claude_cli' as const,
    builder_model: 'opus',
    critic_provider: 'claude_cli' as const,
    critic_model: 'haiku',
  };
}

function resolved(raw: Parameters<typeof resolve_config>[0], options: ResolveOptions) {
  return resolve_config(raw, { env: {}, ...options });
}

describe('--verify always at startup, by host', () => {
  it('takes macOS where the Seatbelt profile holds, and refuses it by name with exit 5 where it does not', () => {
    const p = places();
    try {
      const raw = host_run(p);
      expect(resolved(raw, { platform: 'darwin', seatbelt_probe: HOLDS, landlock_probe: UNREAD }).verify).toBe('always');
      expect(refusal(() => resolved(raw, { platform: 'darwin', seatbelt_probe: FAILS, landlock_probe: UNREAD }))).toEqual({
        message: expect.stringMatching(
          /gate check with the state root out of reach.*a Seatbelt profile \(sandbox-exec\), which doesn't hold: sandbox_apply: Operation not permitted/,
        ),
        exit: 5,
      });
    } finally {
      p.cleanup();
    }
  });

  it('takes a Linux host where Landlock holds, and refuses it by name with exit 5 where it does not', () => {
    const p = places();
    try {
      const raw = host_run(p);
      expect(resolved(raw, { platform: 'linux', landlock_probe: LANDLOCK, seatbelt_probe: UNREAD }).verify).toBe('always');
      expect(refusal(() => resolved(raw, { platform: 'linux', landlock_probe: NO_LANDLOCK, seatbelt_probe: UNREAD }))).toEqual({
        message: expect.stringMatching(/needs Landlock \(Linux 5\.13 or later.*no Landlock in this kernel \(errno 38\)/),
        exit: 5,
      });
    } finally {
      p.cleanup();
    }
  });

  it('refuses a host with neither by name with exit 5', () => {
    const p = places();
    try {
      expect(refusal(() => resolved(host_run(p), { platform: 'win32', seatbelt_probe: UNREAD, landlock_probe: UNREAD }))).toEqual({
        message: expect.stringContaining('only on macOS (sandbox-exec) or Linux (Landlock), not on win32'),
        exit: 5,
      });
    } finally {
      p.cleanup();
    }
  });

  it('reads one Landlock probe in the container, for the builder shell and the check alike', () => {
    const p = places();
    try {
      const raw = { ...host_run(p), builder_provider: 'ollama' as const, builder_model: 'qwen3-coder:30b', critic_provider: 'ollama' as const, critic_model: 'qwen3:8b' };
      let probes = 0;
      const counted = (): LandlockProbe => {
        probes += 1;
        return { ok: true, abi: 6 };
      };
      const config = resolved(raw, { env: { VOLLEY_CONTAINED: '1' }, platform: 'darwin', landlock_probe: counted, seatbelt_probe: UNREAD });
      expect(config.verify).toBe('always');
      expect(probes).toBe(1);
    } finally {
      p.cleanup();
    }
  });

  it('probes nothing for a run without the flag', () => {
    const p = places();
    try {
      const { verify: _verify, ...today } = host_run(p);
      expect(resolved(today, { platform: 'win32', seatbelt_probe: UNREAD, landlock_probe: UNREAD }).verify).toBeUndefined();
    } finally {
      p.cleanup();
    }
  });
});

const IMAGE = process.env['VOLLEY_SANDBOX_TEST_IMAGE'] ?? 'volley-sandbox:latest';

function docker_ready(): boolean {
  if (process.env['VOLLEY_SANDBOX_TEST'] !== '1') return false;
  if (spawnSync('docker', ['info'], { encoding: 'utf8' }).status !== 0) return false;
  return spawnSync('docker', ['image', 'inspect', IMAGE], { encoding: 'utf8' }).status === 0;
}

describe.runIf(docker_ready())('the gate check in the hardened container (real docker run)', () => {
  it("starts through the launcher the check's confinement names, and can't read the run's state", () => {
    const { workspace, cleanup } = temp_git_workspace();
    const state_root = mkdtempSync(join(tmpdir(), 'volley-check-live-'));
    mkdirSync(join(state_root, 'run-1', 'tests'), { recursive: true });
    writeFileSync(join(state_root, 'run-1', 'tests', 'item-1.test.mjs'), `// ${CANARY}\n`);
    try {
      const check = `cat ${SANDBOX_STATE_ROOT}/run-1/tests/item-1.test.mjs; ls ${SANDBOX_STATE_ROOT}/run-1; echo CHECK:ran`;
      const launch = landlock_exec_argv('/opt/volley/src/landlock_launch.py', [SANDBOX_STATE_ROOT], 'sh', ['-c', check]);
      const quoted = [launch.file, ...launch.args].map((arg) => `'${arg.replace(/'/g, "'\\''")}'`).join(' ');
      // From a native mount: Docker Desktop's macOS share refuses every path
      // under Landlock, and the startup probe refuses a run there (step 48).
      const script = [`cd /tmp && ${quoted} 2>&1`, `sh -c '${check}' 2>&1 | sed 's/^/TODAY:/'`].join('\n');
      const args = sandbox_run_args({
        image: IMAGE,
        build_root: workspace,
        run_state: { root: state_root, run_id: 'run-1' },
        uid: process.getuid?.() ?? null,
        gid: process.getgid?.() ?? null,
        network: 'none',
        network_name: 'volley-sandbox-net',
        entrypoint: 'sh',
        command: ['-c', script],
      });
      const res = spawnSync('docker', args, { encoding: 'utf8', timeout: 60_000 });
      const out = `${res.stdout ?? ''}${res.stderr ?? ''}`;
      const [confined = '', today = ''] = out.split('TODAY:');
      expect(confined).not.toContain(CANARY);
      expect(confined.match(/Permission denied/g)?.length ?? 0).toBe(2);
      expect(confined).toContain('CHECK:ran');
      // The same check unconfined, as a run without the flag starts it.
      expect(today).toContain(CANARY);
    } finally {
      rmSync(state_root, { recursive: true, force: true });
      cleanup();
    }
  }, 120_000);
});
