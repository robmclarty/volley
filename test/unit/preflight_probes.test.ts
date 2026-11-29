/**
 * The preflight's own probes, and the lines a full run adds to a dry run.
 *
 * `preflight.test.ts` hands the preflight a stand-in for every probe, so the
 * real ones (git, the PATH, `claude --version`, a fetch) ran only in a
 * spawned CLI, where a coverage run can't see them. Each probe decides
 * whether a run is refused before any spend (P1 (fail-before-spend)), and a
 * wrong one refuses a machine that could have run. These run the real probes
 * against a temp directory, a PATH of the test's own and a loopback server.
 */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EXIT_CONFIG_ERROR, EXIT_SUCCESS } from '../../src/exit_codes.js';
import { preflight, verifier_reach_line, verifier_sandbox_refusal } from '../../src/preflight.js';
import type { PreflightProbes } from '../../src/preflight.js';
import { create_renderer } from '../../src/render/renderer.js';
import type { ResolvedConfig } from '../../src/types.js';
import { temp_git_workspace, temp_workspace, test_config } from '../helpers/harness.js';
import { close_servers, start_server } from '../helpers/http_server.js';

const CURRENT_CLAUDE = '9.9.9 (Claude Code)\n';

/** Every probe a stand-in. A test deletes the one it wants real. */
function stand_ins(): PreflightProbes {
  return {
    toolchain_missing: () => [],
    worktree_creatable: () => ({ ok: true, detail: 'ws' }),
    endpoint_reachable: async () => true,
    checkride_doctor: () => true,
    claude_version: () => CURRENT_CLAUDE,
  };
}

async function dry_run(
  config: ResolvedConfig,
  probes: PreflightProbes,
  env: Record<string, string | undefined> = {},
): Promise<{ code: number; output: string }> {
  const out: string[] = [];
  const renderer = create_renderer({
    mode: 'default',
    show_thinking: true,
    color: false,
    max_cost_usd: null,
    write: (text) => out.push(text),
  });
  const code = await preflight(config, renderer, env, probes);
  return { code, output: out.join('') };
}

/** A local builder beside a Claude critic: the containment checks apply and
 * no canary runs. */
function local_builder(workspace: string, overrides: Partial<ResolvedConfig> = {}): ResolvedConfig {
  return test_config({
    workspace,
    builder_provider: 'ollama',
    builder_model: 'local',
    allow_unsandboxed_builder: true,
    ...overrides,
  });
}

/** A directory holding an executable `name` that runs `script` under sh. */
function bin_with(tools: Record<string, string>): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'volley-preflight-bin-'));
  for (const [name, script] of Object.entries(tools)) {
    writeFileSync(join(dir, name), `#!/bin/sh\n${script}\n`);
    chmodSync(join(dir, name), 0o755);
  }
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await close_servers();
});

describe('the worktree probe, on a real directory', () => {
  async function probed(workspace: string): Promise<{ code: number; output: string }> {
    const { worktree_creatable: _stand_in, ...probes } = stand_ins();
    return dry_run(local_builder(workspace, { worktree: true }), probes);
  }

  it('refuses a workspace that is not a git repository, naming it', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { code, output } = await probed(workspace);
      expect(code).toBe(EXIT_CONFIG_ERROR);
      expect(output).toContain('preflight: worktree not creatable:');
      expect(output).toContain('is not a git repository');
    } finally {
      cleanup();
    }
  });

  it('refuses a directory whose .git is not a repository git can read', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      mkdirSync(join(workspace, '.git'));
      const { code, output } = await probed(workspace);
      expect(code).toBe(EXIT_CONFIG_ERROR);
      expect(output).toContain('is not a git work tree');
    } finally {
      cleanup();
    }
  });

  it('passes a git work tree and creates nothing in it', async () => {
    const { workspace, cleanup } = temp_git_workspace();
    try {
      const { code, output } = await probed(workspace);
      expect(code).toBe(EXIT_SUCCESS);
      expect(output).toContain('worktree: creatable (');
    } finally {
      cleanup();
    }
  });
});

describe('the toolchain probe, on the real PATH', () => {
  async function probed(workspace: string): Promise<{ code: number; output: string }> {
    const { toolchain_missing: _stand_in, ...probes } = stand_ins();
    return dry_run(local_builder(workspace), probes);
  }

  it('finds node, pnpm and git where the tests themselves run', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { code, output } = await probed(workspace);
      expect(code).toBe(EXIT_SUCCESS);
      expect(output).toContain('toolchain: node, pnpm, git present');
    } finally {
      cleanup();
    }
  });

  it('names every tool a PATH with none of them lacks, and a tool that exits non-zero', async () => {
    const { workspace, cleanup } = temp_workspace();
    const empty = bin_with({});
    const broken = bin_with({ node: 'exit 0', pnpm: 'exit 3', git: 'exit 0' });
    try {
      vi.stubEnv('PATH', empty.dir);
      const none = await probed(workspace);
      expect(none.code).toBe(EXIT_CONFIG_ERROR);
      expect(none.output).toContain('preflight: missing toolchain in the sandbox: node, pnpm, git');

      vi.stubEnv('PATH', [broken.dir, '/bin', '/usr/bin'].join(delimiter));
      const one = await probed(workspace);
      expect(one.code).toBe(EXIT_CONFIG_ERROR);
      expect(one.output).toContain('preflight: missing toolchain in the sandbox: pnpm\n');
    } finally {
      empty.cleanup();
      broken.cleanup();
      cleanup();
    }
  });
});

describe('the Claude Code version probe, on a real binary', () => {
  async function probed(env: Record<string, string | undefined>): Promise<{ code: number; output: string }> {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { claude_version: _stand_in, ...probes } = stand_ins();
      return await dry_run(test_config({ workspace }), probes, env);
    } finally {
      cleanup();
    }
  }

  it('reads the version off the binary VOLLEY_CLAUDE_BIN names', async () => {
    const bin = bin_with({ claude: 'echo "9.9.9 (Claude Code)"' });
    try {
      const { code, output } = await probed({ VOLLEY_CLAUDE_BIN: join(bin.dir, 'claude') });
      expect(code).toBe(EXIT_SUCCESS);
      expect(output).toContain('claude: 9.9.9');
    } finally {
      bin.cleanup();
    }
  });

  it('warns, and still passes, when the binary fails or is not there', async () => {
    const bin = bin_with({ claude: 'exit 1' });
    const empty = bin_with({});
    try {
      const failing = await probed({ VOLLEY_CLAUDE_BIN: join(bin.dir, 'claude') });
      expect(failing.code).toBe(EXIT_SUCCESS);
      expect(failing.output).toContain('could not read the Claude Code version');

      // No VOLLEY_CLAUDE_BIN, or an empty one: `claude` off the PATH, which has none.
      vi.stubEnv('PATH', empty.dir);
      for (const env of [{}, { VOLLEY_CLAUDE_BIN: '' }]) {
        const absent = await probed(env);
        expect(absent.code).toBe(EXIT_SUCCESS);
        expect(absent.output).toContain('could not read the Claude Code version');
      }
    } finally {
      bin.cleanup();
      empty.cleanup();
    }
  });
});

describe('the endpoint probe, on a real socket', () => {
  it('takes any answer as reachable, a 404 included, and a closed port as not', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { endpoint_reachable: _stand_in, ...probes } = stand_ins();
      const server = await start_server((_req, res) => {
        res.statusCode = 404;
        res.end();
      });
      const up = await dry_run(local_builder(workspace, { builder_url: server.origin }), probes);
      expect(up.code).toBe(EXIT_SUCCESS);
      expect(up.output).toContain(`builder model endpoint: reachable (${server.origin}`);
      expect(server.requests.length).toBe(1);

      await close_servers();
      const down = await dry_run(local_builder(workspace, { builder_url: server.origin }), probes);
      expect(down.code).toBe(EXIT_CONFIG_ERROR);
      expect(down.output).toContain(`preflight: builder model endpoint unreachable: ${server.origin}`);
    } finally {
      cleanup();
    }
  });
});

describe("the Linux sandbox tools probe, on a PATH of the test's own", () => {
  const linux = { platform: 'linux' as const, claude_version: () => CURRENT_CLAUDE };

  it('passes where bwrap and socat are on the PATH, and names the ones that are not', () => {
    // Each PATH is one directory of the test's own, with a link to `sh` in
    // it, since a runner's /usr/bin may carry a real socat.
    const both = bin_with({ bwrap: 'exit 0', socat: 'exit 0' });
    const one = bin_with({ bwrap: 'exit 0' });
    const none = bin_with({});
    try {
      for (const bin of [both, one]) symlinkSync('/bin/sh', join(bin.dir, 'sh'));
      vi.stubEnv('PATH', both.dir);
      expect(verifier_sandbox_refusal('claude_cli', {}, linux)).toBeNull();

      vi.stubEnv('PATH', one.dir);
      const socat = verifier_sandbox_refusal('claude_cli', {}, linux);
      expect(socat).toMatch(/needs socat on Linux and WSL2, and it is not on the PATH/);

      // With no `sh` to ask, the probe reads both as missing.
      vi.stubEnv('PATH', none.dir);
      const neither = verifier_sandbox_refusal('claude_cli', {}, linux);
      expect(neither).toMatch(/needs bwrap and socat on Linux and WSL2, and they are not on the PATH/);
      expect(neither).toContain('install bubblewrap and socat');
    } finally {
      both.cleanup();
      one.cleanup();
      none.cleanup();
    }
  });

  it('asks nothing of the PATH off Linux, and nothing at all for a verifier off claude_cli', () => {
    const asked: string[] = [];
    const probes = {
      platform: 'darwin' as const,
      claude_version: () => CURRENT_CLAUDE,
      commands_missing: (tools: ReadonlyArray<string>) => {
        asked.push(...tools);
        return [...tools];
      },
    };
    expect(verifier_sandbox_refusal('claude_cli', {}, probes)).toBeNull();
    expect(verifier_sandbox_refusal('ollama', {}, { ...probes, claude_version: () => null })).toBeNull();
    expect(asked).toEqual([]);
    expect(verifier_sandbox_refusal('claude_cli', {}, { ...probes, claude_version: () => null })).toContain(
      'could not read the Claude Code version',
    );
    expect(verifier_sandbox_refusal('claude_cli', {}, { ...probes, platform: 'win32' })).toContain('WSL2');
  });
});

describe('what a full run adds to the dry run', () => {
  const full = { verify: 'always' as const, state_dir: '/state/volley' };

  it('names the gate check confinement by platform, each verify seat, and what the verifier can reach', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = test_config({ workspace, ...full });
      const mac = await dry_run(config, { ...stand_ins(), platform: 'darwin', sandbox: { platform: 'darwin' } });
      expect(mac.code).toBe(EXIT_SUCCESS);
      expect(mac.output).toContain(
        'gate check: under a Seatbelt profile (sandbox-exec), the state root /state/volley out of reach',
      );
      expect(mac.output).toContain('contract model: opus (provider: claude_cli)');
      expect(mac.output).toContain('verifier model: opus (provider: claude_cli)');
      expect(mac.output).toContain('tester model: opus (provider: claude_cli)');
      // The reach line reads the machine it is on, not the stand-in platform.
      expect(mac.output).toContain(verifier_reach_line(config, {}));
      expect(verifier_reach_line(config, {}, 'darwin')).toBe('verifier network: localhost (any port); no other host');
      expect(verifier_reach_line(config, {}, 'linux')).toBe(
        "verifier network: its own commands' localhost; no other host",
      );
      expect(mac.output).not.toContain('critic model:');

      const linux = await dry_run(config, {
        ...stand_ins(),
        platform: 'linux',
        sandbox: { platform: 'linux', commands_missing: () => [] },
      });
      expect(linux.code).toBe(EXIT_SUCCESS);
      expect(linux.output).toContain('gate check: under Landlock, the state root /state/volley out of reach');
    } finally {
      cleanup();
    }
  });

  it("refuses, with exit 5, where a claude_cli verifier's sandbox can't hold it", async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const probes = { ...stand_ins(), sandbox: { platform: 'linux' as const, commands_missing: () => ['bwrap'] } };
      const run = await dry_run(test_config({ workspace, ...full }), probes);
      expect(run.code).toBe(EXIT_CONFIG_ERROR);
      expect(run.output).toContain("preflight: the claude_cli verifier can't be held here:");
      expect(run.output).toContain('needs bwrap on Linux');

      // A verify seats the same verifier, so it is refused the same way.
      const verify = await dry_run(test_config({ workspace, mode: 'verify' }), probes);
      expect(verify.code).toBe(EXIT_CONFIG_ERROR);
      expect(verify.output).toContain('builder: none (a verify drafts a contract and verifies the build once)');
    } finally {
      cleanup();
    }
  });

  it("says how a contained local builder's shell is held, and refuses a kernel with no Landlock", async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = local_builder(workspace, { ...full, critic_provider: 'openrouter', critic_model: 'vendor/c' });
      const contained = { VOLLEY_CONTAINED: '1', OPENROUTER_API_KEY: 'sk-or-test' };
      const asked: Array<{ deny: readonly string[]; workspace: string } | null> = [];

      const held = await dry_run(
        config,
        {
          ...stand_ins(),
          landlock: (reach) => {
            asked.push(reach);
            return { ok: true, abi: 6 };
          },
        },
        contained,
      );
      expect(held.code).toBe(EXIT_SUCCESS);
      expect(held.output).toContain('containment: inside the sandbox container (VOLLEY_CONTAINED)');
      expect(held.output).toContain('builder shell: under Landlock (ABI 6), the state root /state/volley out of reach');
      expect(held.output).toContain('gate check: under Landlock');
      expect(asked).toEqual([{ deny: ['/state/volley'], workspace }]);

      const none = await dry_run(
        config,
        { ...stand_ins(), landlock: () => ({ ok: false, reason: 'no Landlock in this kernel (errno 38)' }) },
        contained,
      );
      expect(none.code).toBe(EXIT_CONFIG_ERROR);
      expect(none.output).toContain('builder shell: no Landlock (no Landlock in this kernel (errno 38))');

      // Under `volley contain` the host half holds the hidden tests, so the
      // builder's container needs no Landlock and is never asked for it.
      const host_half = await dry_run(
        config,
        {
          ...stand_ins(),
          landlock: () => {
            throw new Error('the probe ran');
          },
        },
        { ...contained, VOLLEY_HIDDEN_HOST: 'builder' },
      );
      expect(host_half.code).toBe(EXIT_SUCCESS);
      expect(host_half.output).toContain('builder shell: as it always starts; the host half holds the hidden tests');
    } finally {
      cleanup();
    }
  });
});

describe('the lines for a run with no builder or no critic', () => {
  it('says a critique has no builder, and that --critic none leaves the check alone to gate', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const critique = await dry_run(test_config({ workspace, mode: 'critique' }), stand_ins());
      expect(critique.code).toBe(EXIT_SUCCESS);
      expect(critique.output).toContain('builder: none (a critique checks and critiques the change once)');
      expect(critique.output).not.toContain('builder max steps');

      const no_critic = await dry_run(test_config({ workspace, critic_preset: 'none' }), stand_ins());
      expect(no_critic.code).toBe(EXIT_SUCCESS);
      expect(no_critic.output).toContain('critic: none (--critic none: the check alone gates the run');
      expect(no_critic.output).not.toContain('critic model:');
    } finally {
      cleanup();
    }
  });

  it('passes a checkride workspace whose doctor is green, and says so', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = test_config({ workspace, check: 'checkride', check_resolved: 'checkride' });
      const { code, output } = await dry_run(config, stand_ins());
      expect(code).toBe(EXIT_SUCCESS);
      expect(output).toContain('checkride doctor: ok');
    } finally {
      cleanup();
    }
  });
});
