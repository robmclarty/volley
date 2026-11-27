/**
 * The seed gate (D67 (seed-gate-first)): under `--verify always` the harness
 * runs the gate check once on the seed, before any seat is called. A red one
 * stops the run there by name, with exit 5 and its output kept with the run,
 * unless `--seed-gate red-ok` says the goal is to make the gate green. A run
 * with no gate and a resumed run check nothing.
 *
 * The need came from the real run real-items-1, which spent six rounds and a
 * restart on a gate that was red before the builder started.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aborted_error } from 'fascicle';
import type { RunContext } from 'fascicle';
import { describe, expect, it } from 'vitest';
import { resolve_config } from '../../src/config.js';
import { exit_code_for_error, EXIT_CONFIG_ERROR } from '../../src/exit_codes.js';
import { initial_state } from '../../src/loop_state.js';
import { run_volley } from '../../src/orchestrator.js';
import { seed_gate_phase } from '../../src/phases.js';
import { SEED_GATE_DIR } from '../../src/seed_gate.js';
import type { Renderer } from '../../src/render/renderer.js';
import { error_kind } from '../../src/types.js';
import type { ResolvedConfig } from '../../src/types.js';
import { run_state_dir } from '../../src/workspace.js';
import { silent_renderer, temp_git_workspace, test_config } from '../helpers/harness.js';
import { mock_engine } from '../helpers/mock_engine.js';
import type { MockCall } from '../helpers/mock_engine.js';

function git(workspace: string, args: string[]): void {
  const result = spawnSync('git', args, { cwd: workspace, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
}

type Fixture = {
  workspace: string;
  /** A file outside the workspace and the state root that the check appends
   * a line to each time it runs. */
  ran: string;
  config: ResolvedConfig;
  cleanup: () => void;
};

/** A seed with a README, and a check that passes once `built.txt` exists,
 * or always when `green` is set. */
function fixture(overrides: Partial<ResolvedConfig> = {}, green = false): Fixture {
  const made = temp_git_workspace();
  writeFileSync(join(made.workspace, 'README.md'), 'the seed\n');
  git(made.workspace, ['add', '-A']);
  git(made.workspace, ['commit', '-q', '-m', 'seed']);
  const state_dir = realpathSync(mkdtempSync(join(tmpdir(), 'volley-seed-gate-state-')));
  const log_dir = realpathSync(mkdtempSync(join(tmpdir(), 'volley-seed-gate-log-')));
  const ran = join(log_dir, 'ran.log');
  writeFileSync(ran, '');
  const config = test_config({
    workspace: made.workspace,
    state_dir,
    prompt: 'write built.txt',
    criteria: '',
    verify: 'always',
    critic_preset: 'none',
    critic_provider: 'lmstudio',
    critic_model: 'qwen',
    allow_unsandboxed_builder: true,
    check: `echo check >> ${ran}; echo "looked for built.txt"; ${green ? 'true' : 'test -f built.txt'}`,
    check_resolved: 'command',
    max_iterations: 1,
    ...overrides,
  });
  mkdirSync(run_state_dir(config), { recursive: true });
  return {
    workspace: made.workspace,
    ran,
    config,
    cleanup: () => {
      rmSync(state_dir, { recursive: true, force: true });
      rmSync(log_dir, { recursive: true, force: true });
      made.cleanup();
    },
  };
}

/** An engine whose first call stops the run, so a test can read which seat
 * the run reached first without scripting a whole run. */
function stopping_engine(): ReturnType<typeof mock_engine> {
  return mock_engine(() => ({ content: '', error: new aborted_error('stop at the first seat') }));
}

function is_contract_seat(call: MockCall | undefined): boolean {
  const system = typeof call?.opts.system === 'string' ? call.opts.system : '';
  return system.startsWith('You are the contract writer');
}

/** A renderer that keeps what it was told, to read the seed gate's lines. */
function listening_renderer(): { renderer: Renderer; said: string[] } {
  const said: string[] = [];
  return {
    said,
    renderer: {
      ...silent_renderer(),
      info: (message: string) => void said.push(`info: ${message}`),
      warn: (message: string) => void said.push(`warn: ${message}`),
    },
  };
}

function check_runs(f: Fixture): number {
  return readFileSync(f.ran, 'utf8').split('\n').filter((line) => line === 'check').length;
}

describe('the seed gate under --verify always', () => {
  it('stops a run whose gate is red on the seed before any model call, with exit 5, naming the failure and where its output is', async () => {
    const f = fixture();
    try {
      const engine = stopping_engine();
      const failed = await run_volley(
        f.config,
        { renderer: silent_renderer(), engine, install_signal_handlers: false },
        null,
      ).then(
        () => null,
        (err: unknown) => err,
      );

      expect(error_kind(failed)).toBe('config_error');
      expect(exit_code_for_error(failed)).toBe(EXIT_CONFIG_ERROR);
      expect(engine.calls).toHaveLength(0);
      expect(check_runs(f)).toBe(1);

      const dir = join(run_state_dir(f.config), SEED_GATE_DIR);
      const message = (failed as Error).message;
      expect(message).toContain('the gate is red on the seed, before any build');
      expect(message).toContain('the check exited 1');
      expect(message).toContain(dir);
      expect(message).toContain('--seed-gate red-ok');
      // What the check printed is kept with the run.
      expect(readFileSync(join(dir, 'check.log'), 'utf8')).toContain('looked for built.txt');
      expect(readFileSync(join(dir, 'check.exit'), 'utf8').trim()).toBe('1');
    } finally {
      f.cleanup();
    }
  });

  it('goes on to the contract seat when the gate is green on the seed, and keeps no seed-gate archive', async () => {
    const f = fixture({}, true);
    try {
      const engine = stopping_engine();
      const heard = listening_renderer();
      await expect(
        run_volley(f.config, { renderer: heard.renderer, engine, install_signal_handlers: false }, null),
      ).rejects.toThrow();

      expect(check_runs(f)).toBe(1);
      expect(is_contract_seat(engine.calls[0])).toBe(true);
      expect(heard.said).toContain('info: seed gate: green');
      expect(existsSync(join(run_state_dir(f.config), SEED_GATE_DIR))).toBe(false);
    } finally {
      f.cleanup();
    }
  });

  it('goes on from a red gate under --seed-gate red-ok, and says so', async () => {
    const f = fixture({ seed_gate: 'red-ok' });
    try {
      const engine = stopping_engine();
      const heard = listening_renderer();
      const failed = await run_volley(
        f.config,
        { renderer: heard.renderer, engine, install_signal_handlers: false },
        null,
      ).then(
        () => null,
        (err: unknown) => err,
      );

      // The run got past the seed gate and stopped where the engine did.
      expect(error_kind(failed)).not.toBe('config_error');
      expect(is_contract_seat(engine.calls[0])).toBe(true);
      const warned = heard.said.find((line) => line.startsWith('warn: seed gate: red before any build'));
      expect(warned).toContain('the run goes on under --seed-gate red-ok');
      expect(warned).toContain(join(run_state_dir(f.config), SEED_GATE_DIR));
    } finally {
      f.cleanup();
    }
  });

  it('runs no seed gate when the run has no gate', async () => {
    const f = fixture({ check: 'none', check_resolved: 'none' });
    try {
      const engine = stopping_engine();
      await expect(
        run_volley(f.config, { renderer: silent_renderer(), engine, install_signal_handlers: false }, null),
      ).rejects.toThrow();
      expect(check_runs(f)).toBe(0);
      expect(is_contract_seat(engine.calls[0])).toBe(true);
    } finally {
      f.cleanup();
    }
  });

  it('resolves --seed-gate on the full run alone: stop is the default and left absent, red-ok is kept, anything else is refused', () => {
    const f = fixture();
    try {
      const raw = { prompt: 'do it', workspace: f.workspace, criteria: 'done' };
      const options = { state_dir: f.config.state_dir ?? '', env: {} };
      expect(resolve_config({ ...raw, verify: 'always' }, options).seed_gate).toBeUndefined();
      expect(resolve_config({ ...raw, verify: 'always', seed_gate: 'stop' }, options).seed_gate).toBeUndefined();
      expect(resolve_config({ ...raw, verify: 'always', seed_gate: 'red-ok' }, options).seed_gate).toBe('red-ok');
      expect(() => resolve_config({ ...raw, verify: 'always', seed_gate: 'maybe' as 'stop' }, options)).toThrow(
        /--seed-gate \(seed_gate\) takes stop or red-ok/,
      );
      // A run without the flag has no seed gate to set (C2 (baseline-holds)).
      expect(() => resolve_config({ ...raw, seed_gate: 'red-ok' }, options)).toThrow(
        /--seed-gate \(seed_gate\) applies only with --verify always/,
      );
    } finally {
      f.cleanup();
    }
  });

  it('runs no seed gate on a resumed run, which checked when it began', async () => {
    const f = fixture();
    try {
      const deps = { config: f.config, renderer: silent_renderer(), baseline: null };
      const state = initial_state();
      // Resumed, the phase returns before it touches the run's context.
      const after = await seed_gate_phase(deps, state, {} as RunContext, true);
      expect(after).toBe(state);
      expect(check_runs(f)).toBe(0);
    } finally {
      f.cleanup();
    }
  });
});
