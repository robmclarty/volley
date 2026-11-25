/**
 * The builder's shell under Landlock, the state root out of reach (D55
 * (landlock-in-container)): inside the container, `--verify always` is taken
 * once the kernel's Landlock is read, refused by name with exit 5 without it,
 * and each builder shell command then starts through the launcher, which never
 * runs a command unconfined; a run without the flag starts its shell as it
 * always has (C2 (baseline-holds)).
 *
 * The last block runs the launcher in the real hardened container, opt-in as
 * `test/integration/sandbox.test.ts` is: VOLLEY_SANDBOX_TEST=1 with a volley
 * image built from this tree.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { run } from 'fascicle';
import type { Tool } from 'fascicle';
import { make_builder_step } from '../../src/builder.js';
import { resolve_config } from '../../src/config.js';
import { exit_code_for_error } from '../../src/exit_codes.js';
import type { LandlockProbe } from '../../src/landlock.js';
import { probe_landlock } from '../../src/landlock.js';
import { SANDBOX_STATE_ROOT, sandbox_run_args } from '../../src/sandbox.js';
import { temp_git_workspace, test_config } from '../helpers/harness.js';
import { mock_engine } from '../helpers/mock_engine.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

const CONTAINED = { VOLLEY_CONTAINED: '1' };
const WITH_LANDLOCK = (): LandlockProbe => ({ ok: true, abi: 6 });
const WITHOUT_LANDLOCK = (): LandlockProbe => ({ ok: false, reason: 'no Landlock in this kernel (errno 38)' });

function refusal(run: () => unknown): { message: string; exit: number } {
  try {
    run();
  } catch (err) {
    return { message: err instanceof Error ? err.message : String(err), exit: exit_code_for_error(err) };
  }
  throw new Error('expected a refusal');
}

function places(): { workspace: string; state_dir: string; cleanup: () => void } {
  const made = temp_git_workspace();
  const state_dir = mkdtempSync(join(tmpdir(), 'volley-landlock-state-'));
  return {
    ...made,
    state_dir,
    cleanup: () => {
      rmSync(state_dir, { recursive: true, force: true });
      made.cleanup();
    },
  };
}

function local_run(workspace: string, state_dir: string) {
  return {
    prompt: 'do it',
    workspace,
    criteria: 'it is done',
    state_dir,
    verify: 'always' as const,
    builder_provider: 'ollama' as const,
    builder_model: 'qwen3-coder:30b',
    critic_provider: 'ollama' as const,
    critic_model: 'qwen3:8b',
  };
}

describe('--verify always inside the container', () => {
  it('is taken where the kernel has Landlock, and refused by name with exit 5 where it has none', () => {
    const p = places();
    try {
      const raw = local_run(p.workspace, p.state_dir);
      expect(resolve_config(raw, { env: CONTAINED, landlock_probe: WITH_LANDLOCK }).verify).toBe('always');
      expect(refusal(() => resolve_config(raw, { env: CONTAINED, landlock_probe: WITHOUT_LANDLOCK }))).toEqual({
        message: expect.stringMatching(
          /--verify always inside the container needs Landlock .*no Landlock in this kernel \(errno 38\)/,
        ),
        exit: 5,
      });
    } finally {
      p.cleanup();
    }
  });

  it("refuses a claude_cli builder there, whose shell is Claude Code's own", () => {
    const p = places();
    try {
      const raw = { ...local_run(p.workspace, p.state_dir), builder_provider: 'claude_cli' as const, builder_model: 'opus' };
      expect(
        refusal(() =>
          resolve_config(raw, { env: { ...CONTAINED, VOLLEY_AUTH_MODE: 'api_key' }, landlock_probe: WITH_LANDLOCK }),
        ),
      ).toEqual({
        message: expect.stringContaining("a claude_cli builder's shell is Claude Code's own"),
        exit: 5,
      });
    } finally {
      p.cleanup();
    }
  });

  it('reads no Landlock for a run without the flag', () => {
    const p = places();
    try {
      const { verify: _verify, ...today } = local_run(p.workspace, p.state_dir);
      const unread = (): LandlockProbe => {
        throw new Error('Landlock read for a run without --verify always');
      };
      expect(resolve_config(today, { env: CONTAINED, landlock_probe: unread }).verify).toBeUndefined();
    } finally {
      p.cleanup();
    }
  });
});

/** The bash tool the builder's call carries under `config`. */
async function builder_bash(config: ReturnType<typeof test_config>): Promise<Tool> {
  const engine = mock_engine(() => ({ content: 'built' }));
  await run(make_builder_step({ engine, config, on_chunk: () => undefined }), 'build it', {
    install_signal_handlers: false,
  });
  const bash = engine.calls[0]?.opts.tools?.find((tool) => tool.name === 'bash');
  if (bash === undefined) throw new Error('the builder has no bash tool');
  return bash;
}

type BashResult = { exit_code: number | null; stdout: string; stderr: string };

describe("the contained builder's shell", () => {
  it('starts every command through the launcher, which shuts it out of the state root or runs nothing', async () => {
    const p = places();
    try {
      vi.stubEnv('VOLLEY_CONTAINED', '1');
      mkdirSync(join(p.state_dir, 'test-run-id'), { recursive: true });
      writeFileSync(join(p.state_dir, 'test-run-id', 'hidden.test.mjs'), 'HIDDEN-CANARY\n');
      const config = test_config({
        workspace: p.workspace,
        builder_provider: 'ollama',
        builder_model: 'qwen3-coder:30b',
        verify: 'always',
        state_dir: p.state_dir,
      });
      const bash = await builder_bash(config);
      const marker = join(p.workspace, 'ran.txt');
      const out = (await bash.execute(
        { command: `echo ran > "${marker}"; cat "${join(p.state_dir, 'test-run-id', 'hidden.test.mjs')}"` },
        {} as never,
      )) as BashResult;
      expect(out.stdout).not.toContain('HIDDEN-CANARY');
      if (probe_landlock().ok) {
        // Confined: the command ran, and the state root was out of reach.
        expect(existsSync(marker)).toBe(true);
        expect(out.stderr).toContain('Permission denied');
      } else {
        // No Landlock here: the launcher refused, and nothing ran.
        expect(out.exit_code).toBe(126);
        expect(out.stderr).toContain('volley landlock: this kernel has no Landlock');
        expect(existsSync(marker)).toBe(false);
      }
    } finally {
      p.cleanup();
    }
  });

  it('starts its shell as it does today in a run without --verify always', async () => {
    const p = places();
    try {
      vi.stubEnv('VOLLEY_CONTAINED', '1');
      const config = test_config({
        workspace: p.workspace,
        builder_provider: 'ollama',
        builder_model: 'qwen3-coder:30b',
        state_dir: p.state_dir,
      });
      const out = (await (await builder_bash(config)).execute({ command: 'echo "$0" ran; exit 4' }, {} as never)) as BashResult;
      expect(out).toMatchObject({ exit_code: 4, stdout: '/bin/sh ran\n' });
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

describe.runIf(docker_ready())('the launcher in the hardened container (real docker run)', () => {
  it(
    "shuts a builder command out of the run's state and the hidden copies, and leaves volley its own reach",
    () => {
      const { workspace, cleanup } = temp_git_workspace();
      const state_root = mkdtempSync(join(tmpdir(), 'volley-landlock-live-'));
      mkdirSync(join(state_root, 'run-1'));
      writeFileSync(join(state_root, 'run-1', 'hidden.test.mjs'), 'HIDDEN-CANARY\n');
      const launch = `python3 -I /opt/volley/src/landlock_launch.py --deny ${SANDBOX_STATE_ROOT} --`;
      const root = SANDBOX_STATE_ROOT;
      try {
        const script = [
          // volley itself, unconfined: makes a hidden copy under the state root.
          `mkdir -p ${root}/.hidden-runs/copy && cp ${root}/run-1/hidden.test.mjs ${root}/.hidden-runs/copy/`,
          'echo "ABI:$(python3 -I /opt/volley/src/landlock_launch.py --abi)"',
          // The builder's command, confined.
          `${launch} /bin/sh -c '` +
            `cat ${root}/run-1/hidden.test.mjs; cat ${root}/.hidden-runs/copy/hidden.test.mjs; ` +
            `ls ${root}; ln -s ${root}/run-1/hidden.test.mjs /tmp/l; cat /tmp/l; ` +
            `echo planted > ${root}/run-1/planted; ` +
            'echo built > /workspace/built.txt && echo "WORKSPACE:ok"; head -c 4 /etc/passwd; echo; echo "DONE"' +
            `' 2>&1`,
          // Docker Desktop's macOS file share, which Landlock can't see through.
          'grep -q " /workspace fakeowner " /proc/mounts && echo "SHARE:fakeowner" || echo "SHARE:native"',
          `[ -e ${root}/run-1/planted ] && echo "PLANT:written" || echo "PLANT:refused"`,
        ].join('\n');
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
        expect(res.status, out).toBe(0);
        expect(out).toMatch(/ABI:[1-9]/);
        expect(out).not.toContain('HIDDEN-CANARY');
        expect(out.match(/Permission denied/g)?.length ?? 0).toBeGreaterThanOrEqual(5);
        expect(out).toContain('root');
        expect(out).toContain('DONE');
        expect(out).toContain('PLANT:refused');
        // On a native mount the builder works in its workspace; on Docker
        // Desktop's share it can't, which the startup probe refuses by name.
        const native = out.includes('SHARE:native');
        expect(out.includes('WORKSPACE:ok')).toBe(native);
        // (The share still lets the file be made, empty, before the write is refused.)
        const built = join(workspace, 'built.txt');
        expect(existsSync(built) && readFileSync(built, 'utf8') === 'built\n').toBe(native);
      } finally {
        rmSync(state_root, { recursive: true, force: true });
        cleanup();
      }
    },
    120_000,
  );
});
