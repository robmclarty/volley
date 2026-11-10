import { describe, expect, it } from 'vitest';
import { incomplete_generation_error, provider_error, schema_validation_error } from 'fascicle';
import { resolve_config } from '../../src/config.js';
import { verdict_schema } from '../../src/critic/run.js';
import { is_local_critic, is_tool_loop_builder, preflight } from '../../src/preflight.js';
import type { PreflightProbes } from '../../src/preflight.js';
import { EXIT_CONFIG_ERROR, EXIT_SUCCESS } from '../../src/exit_codes.js';
import { create_renderer } from '../../src/render/renderer.js';
import type { ResolvedConfig } from '../../src/types.js';
import { temp_git_workspace, temp_workspace } from '../helpers/harness.js';
import { approve_reply, mock_engine, prompt_text } from '../helpers/mock_engine.js';
import type { MockCall, MockReply } from '../helpers/mock_engine.js';

function base(workspace: string) {
  return { prompt: 'do it', workspace, criteria: 'it is done' };
}

/** A renderer that captures its lines so error messages can be asserted. */
function capturing_renderer() {
  const out: string[] = [];
  const renderer = create_renderer({
    mode: 'default',
    show_thinking: true,
    color: false,
    max_cost_usd: null,
    write: (text) => out.push(text),
  });
  return { renderer, output: () => out.join('') };
}

/** Every probe green — including a canary engine whose critic seat answers —
 * so only the config under test decides the code. A fresh mock engine per
 * consultation keeps `calls` logs from bleeding across tests. */
const ALL_GREEN: PreflightProbes = {
  toolchain_missing: () => [],
  worktree_creatable: () => ({ ok: true, detail: 'ws' }),
  endpoint_reachable: async () => true,
  checkride_doctor: () => true,
  claude_version: () => '2.1.316 (Claude Code)\n',
  canary_engine: () => mock_engine(() => approve_reply()),
};

function claude_config(workspace: string): ResolvedConfig {
  return resolve_config(base(workspace));
}

/** A resolved local-builder config (fully local, so the contained claude_cli auth
 * gate does not apply). The critic seat is `lmstudio`, not `ollama`, so the
 * canary path skips the ollama-only prewarm's real fetch (as the critic_retry
 * tests do). `worktree` is applied post-resolve so a test need not stand up a
 * git repo just to exercise the (injected) worktree probe. */
function local_config(workspace: string, opts: { worktree?: boolean } = {}): ResolvedConfig {
  const config = resolve_config(
    { ...base(workspace), builder_provider: 'ollama', critic_provider: 'lmstudio' },
    { env: { VOLLEY_CONTAINED: '1' } },
  );
  config.worktree = opts.worktree ?? false;
  return config;
}

/** A resolved config with both seats on OpenRouter, contained, so the
 * containment preflight applies to its builder. */
function openrouter_config(workspace: string): ResolvedConfig {
  return resolve_config(
    { ...base(workspace), builder_provider: 'openrouter', critic_provider: 'openrouter' },
    { env: { VOLLEY_CONTAINED: '1', OPENROUTER_API_KEY: 'sk-or-test' } },
  );
}

describe('is_tool_loop_builder', () => {
  it('is true for every provider that runs volley\'s tool loop, local or hosted', () => {
    expect(is_tool_loop_builder('ollama')).toBe(true);
    expect(is_tool_loop_builder('lmstudio')).toBe(true);
    expect(is_tool_loop_builder('openrouter')).toBe(true);
    expect(is_tool_loop_builder('claude_cli')).toBe(false);
  });
});

describe('is_local_critic', () => {
  it('is true only for the local providers', () => {
    expect(is_local_critic('ollama')).toBe(true);
    expect(is_local_critic('lmstudio')).toBe(true);
    expect(is_local_critic('openrouter')).toBe(false);
    expect(is_local_critic('claude_cli')).toBe(false);
  });
});

describe('preflight — all-Claude path never exits 5 from containment', () => {
  it('skips the containment checks even when the probes would fail', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer } = capturing_renderer();
      const code = await preflight(claude_config(workspace), renderer, {}, {
        toolchain_missing: () => ['pnpm'],
        worktree_creatable: () => ({ ok: false, detail: 'no repo' }),
        endpoint_reachable: async () => false,
        claude_version: () => null,
      });
      expect(code).toBe(EXIT_SUCCESS);
    } finally {
      cleanup();
    }
  });
});

describe('preflight — the Claude Code version behind a claude_cli seat', () => {
  async function dry_run(
    config: (workspace: string) => ResolvedConfig,
    printed: string | null,
  ): Promise<{ code: number; output: string; consulted: boolean }> {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer, output } = capturing_renderer();
      let consulted = false;
      const code = await preflight(config(workspace), renderer, {}, {
        ...ALL_GREEN,
        claude_version: () => {
          consulted = true;
          return printed;
        },
      });
      return { code, output: output(), consulted };
    } finally {
      cleanup();
    }
  }

  it('names the version and warns about nothing on a current CLI', async () => {
    const { code, output } = await dry_run(claude_config, '2.1.316 (Claude Code)\n');
    expect(code).toBe(EXIT_SUCCESS);
    expect(output).toContain('claude: 2.1.316');
    expect(output).not.toContain('ignores the block');
  });

  it('warns, without failing, that a CLI before 2.1.314 ignores the write block', async () => {
    const { code, output } = await dry_run(claude_config, '2.1.300 (Claude Code)\n');
    expect(code).toBe(EXIT_SUCCESS);
    expect(output).toContain('ignores the block on writes outside the build root (needs 2.1.314)');
    expect(output).toContain('not under bypassPermissions');
    expect(output).not.toContain('block on reads');
  });

  it('warns about both blocks on a CLI before 2.1.257', async () => {
    const { code, output } = await dry_run(claude_config, '2.1.200 (Claude Code)\n');
    expect(code).toBe(EXIT_SUCCESS);
    expect(output).toContain('block on writes');
    expect(output).toContain('block on reads outside the build root (needs 2.1.257)');
  });

  it('warns, without failing, when the version cannot be read', async () => {
    const { code, output } = await dry_run(claude_config, null);
    expect(code).toBe(EXIT_SUCCESS);
    expect(output).toContain('could not read the Claude Code version');
  });

  it('never asks when neither seat runs on claude_cli', async () => {
    const { consulted, output } = await dry_run((ws) => local_config(ws), '2.1.200 (Claude Code)\n');
    expect(consulted).toBe(false);
    expect(output).not.toContain('claude:');
  });
});

describe('preflight — worktree fate prediction', () => {
  /** The prediction is provider-independent, so these drive the all-Claude
   * config: no containment probes run, only the fate line. */
  function worktree_config(workspace: string, discard = false): ResolvedConfig {
    const config = claude_config(workspace);
    config.worktree = true;
    config.discard_worktree = discard;
    return config;
  }

  it('warns that a --worktree run without --git integrates nothing, and says where the work lands', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer, output } = capturing_renderer();
      const code = await preflight(worktree_config(workspace), renderer, {}, ALL_GREEN);
      expect(code).toBe(EXIT_SUCCESS);
      expect(output()).toContain('will NOT be integrated');
      expect(output()).toContain('volley/<run id>');
      expect(output()).toMatch(/warning:/);
    } finally {
      cleanup();
    }
  });

  it('predicts the squash-merge instead when --git is on', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer, output } = capturing_renderer();
      const config = worktree_config(workspace);
      config.git_checkpoints = true;
      const code = await preflight(config, renderer, {}, ALL_GREEN);
      expect(code).toBe(EXIT_SUCCESS);
      expect(output()).toContain('squash-merges');
      expect(output()).not.toContain('will NOT be integrated');
    } finally {
      cleanup();
    }
  });

  it('predicts a clean discard for the sweep’s throw-away mode', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer, output } = capturing_renderer();
      const code = await preflight(worktree_config(workspace, true), renderer, {}, ALL_GREEN);
      expect(code).toBe(EXIT_SUCCESS);
      expect(output()).toContain('thrown away');
      expect(output()).not.toContain('will NOT be integrated');
    } finally {
      cleanup();
    }
  });

  it('says nothing about a worktree when --worktree is off', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer, output } = capturing_renderer();
      const code = await preflight(claude_config(workspace), renderer, {}, ALL_GREEN);
      expect(code).toBe(EXIT_SUCCESS);
      expect(output()).not.toContain('worktree');
    } finally {
      cleanup();
    }
  });
});

describe('preflight — the builder ladder', () => {
  it("names each rung's model on the builder's provider, and probes the endpoint they share once", async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer, output } = capturing_renderer();
      const config = resolve_config(
        {
          ...base(workspace),
          builder_provider: 'ollama',
          builder_model: 'qwen3:32b',
          critic_provider: 'lmstudio',
          ladder: ['qwen3:8b@low', 'qwen3:32b'],
        },
        { env: { VOLLEY_CONTAINED: '1' } },
      );
      const probed: string[] = [];
      const code = await preflight(config, renderer, {}, {
        ...ALL_GREEN,
        endpoint_reachable: async (url) => {
          probed.push(url);
          return true;
        },
      });
      expect(code).toBe(EXIT_SUCCESS);
      expect(output()).toContain(
        'builder rung 1: qwen3:8b@low (model: qwen3:8b, effort: low, ignored on this provider)',
      );
      expect(output()).toContain(
        "builder rung 2: qwen3:32b (model: qwen3:32b, effort: the provider's; the top rung, repeating)",
      );
      expect(probed.filter((url) => url.includes('11434'))).toHaveLength(1);
    } finally {
      cleanup();
    }
  });

  it('says nothing of a ladder when the run set none', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer, output } = capturing_renderer();
      expect(await preflight(claude_config(workspace), renderer, {}, ALL_GREEN)).toBe(EXIT_SUCCESS);
      expect(output()).not.toContain('builder rung');
    } finally {
      cleanup();
    }
  });
});

describe('preflight — containment checks for a local builder', () => {
  it('exits 0 when the toolchain, worktree, and endpoint are all present', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer, output } = capturing_renderer();
      const config = local_config(workspace, { worktree: true });
      const code = await preflight(config, renderer, { VOLLEY_MODEL_HOST: 'host.docker.internal' }, ALL_GREEN);
      expect(code).toBe(EXIT_SUCCESS);
      expect(output()).toContain('host.docker.internal');
    } finally {
      cleanup();
    }
  });

  it('exits 5 when the toolchain is missing', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer, output } = capturing_renderer();
      const code = await preflight(local_config(workspace), renderer, {}, {
        ...ALL_GREEN,
        toolchain_missing: () => ['pnpm', 'git'],
      });
      expect(code).toBe(EXIT_CONFIG_ERROR);
      expect(output()).toMatch(/missing toolchain.*pnpm, git/);
    } finally {
      cleanup();
    }
  });

  it('checks an openrouter builder the same way, since it gets the same bash', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer, output } = capturing_renderer();
      const code = await preflight(openrouter_config(workspace), renderer, { VOLLEY_CONTAINED: '1' }, {
        ...ALL_GREEN,
        toolchain_missing: () => ['pnpm'],
      });
      expect(code).toBe(EXIT_CONFIG_ERROR);
      expect(output()).toContain('containment: inside the sandbox container');
      expect(output()).toMatch(/missing toolchain.*pnpm/);
    } finally {
      cleanup();
    }
  });

  it('exits 5 when a requested worktree is not creatable', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer } = capturing_renderer();
      const code = await preflight(local_config(workspace, { worktree: true }), renderer, {}, {
        ...ALL_GREEN,
        worktree_creatable: () => ({ ok: false, detail: 'not a git work tree' }),
      });
      expect(code).toBe(EXIT_CONFIG_ERROR);
    } finally {
      cleanup();
    }
  });

  it('does not consult the worktree probe when --worktree is off', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer } = capturing_renderer();
      let consulted = false;
      const code = await preflight(local_config(workspace), renderer, {}, {
        ...ALL_GREEN,
        worktree_creatable: () => {
          consulted = true;
          return { ok: false, detail: 'should not be reached' };
        },
      });
      expect(code).toBe(EXIT_SUCCESS);
      expect(consulted).toBe(false);
    } finally {
      cleanup();
    }
  });

  it("exits 5 when the builder's model endpoint is unreachable", async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer, output } = capturing_renderer();
      const code = await preflight(local_config(workspace), renderer, { VOLLEY_MODEL_HOST: 'host.docker.internal' }, {
        ...ALL_GREEN,
        endpoint_reachable: async () => false,
      });
      expect(code).toBe(EXIT_CONFIG_ERROR);
      expect(output()).toMatch(/builder model endpoint unreachable.*host\.docker\.internal/);
    } finally {
      cleanup();
    }
  });
});

/** Both seats on LM Studio (no ollama-only prewarm fetch from the canary),
 * each with a URL of its own unless the test says otherwise. */
function seat_config(
  workspace: string,
  urls: { builder_url?: string; critic_url?: string },
): ResolvedConfig {
  return resolve_config(
    {
      ...base(workspace),
      builder_provider: 'lmstudio',
      critic_provider: 'lmstudio',
      ...urls,
    },
    { env: { VOLLEY_CONTAINED: '1' } },
  );
}

/** An endpoint probe that records every URL it is asked about. */
function recording_probe(answer: (url: string) => boolean = () => true) {
  const probed: string[] = [];
  const endpoint_reachable = async (url: string): Promise<boolean> => {
    probed.push(url);
    return answer(url);
  };
  return { probed, endpoint_reachable };
}

describe("preflight — each seat's own model endpoint", () => {
  it("probes each seat's own URL, crossed to the host gateway when contained", async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer, output } = capturing_renderer();
      const probe = recording_probe();
      const config = seat_config(workspace, {
        builder_url: 'http://localhost:11522/v1',
        critic_url: 'http://127.0.0.1:11523/v1',
      });
      const code = await preflight(config, renderer, { VOLLEY_MODEL_HOST: 'host.docker.internal' }, {
        ...ALL_GREEN,
        endpoint_reachable: probe.endpoint_reachable,
      });
      expect(code).toBe(EXIT_SUCCESS);
      expect(probe.probed).toEqual([
        'http://host.docker.internal:11522/v1',
        'http://host.docker.internal:11523/v1',
      ]);
      expect(output()).toContain('endpoint: http://host.docker.internal:11522/v1');
      expect(output()).toContain('builder model endpoint: reachable (http://host.docker.internal:11522/v1)');
      expect(output()).toContain('critic model endpoint: reachable (http://host.docker.internal:11523/v1)');
    } finally {
      cleanup();
    }
  });

  it('probes a server both seats share once', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer, output } = capturing_renderer();
      const probe = recording_probe();
      // The env-var fallback and the critic's own spelling of it are one server.
      const config = seat_config(workspace, { critic_url: 'http://box:1234/v1/' });
      const code = await preflight(config, renderer, { VOLLEY_LMSTUDIO_URL: 'http://box:1234/v1' }, {
        ...ALL_GREEN,
        endpoint_reachable: probe.endpoint_reachable,
      });
      expect(code).toBe(EXIT_SUCCESS);
      expect(probe.probed).toEqual(['http://box:1234/v1']);
      expect(output()).toContain('builder and critic model endpoint: reachable');
    } finally {
      cleanup();
    }
  });

  it("exits 5 naming the critic when its endpoint is down, before the canary spends anything", async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer, output } = capturing_renderer();
      const probe = recording_probe((url) => !url.includes('gpu-box'));
      let canary_consulted = false;
      // A claude_cli builder has no endpoint; the local critic's is still probed.
      const config = resolve_config({
        ...base(workspace),
        critic_provider: 'lmstudio',
        critic_url: 'http://gpu-box:1234/v1',
      });
      const code = await preflight(config, renderer, {}, {
        ...ALL_GREEN,
        endpoint_reachable: probe.endpoint_reachable,
        canary_engine: () => {
          canary_consulted = true;
          return mock_engine(() => approve_reply());
        },
      });
      expect(code).toBe(EXIT_CONFIG_ERROR);
      expect(probe.probed).toEqual(['http://gpu-box:1234/v1']);
      expect(output()).toContain('critic model endpoint unreachable: http://gpu-box:1234/v1');
      expect(canary_consulted).toBe(false);
    } finally {
      cleanup();
    }
  });
});

describe('preflight — critic-seat canary', () => {
  /** Builder stays claude_cli: the canary keys off the *critic* seat alone, so
   * it must run even when no containment preflight applies. `lmstudio` (not
   * `ollama`) skips the ollama-only prewarm's real fetch. */
  function canary_config(workspace: string): ResolvedConfig {
    return resolve_config({
      ...base(workspace),
      critic_provider: 'lmstudio',
      critic_model: 'local-critic',
    });
  }

  function stream_death(): Error {
    return new provider_error('stream interrupted: fetch failed', { cause_kind: 'network' });
  }

  /** A reply that throws instead of returning. `content` is never read — the
   * mock throws before it would. */
  function err_reply(error: unknown): MockReply {
    return { content: null, error };
  }

  /** A tool-bearing canary call carries `opts.tools` (the local read tools);
   * the tool-less rung drops them — same discriminant as the run-time ladder. */
  function is_tool_call(call: MockCall): boolean {
    return call.opts.tools !== undefined;
  }

  it('exits 0 on a pass: one tiny generate through the real tool wiring + verdict_schema', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer, output } = capturing_renderer();
      const engine = mock_engine(() => approve_reply());
      const code = await preflight(canary_config(workspace), renderer, {}, {
        ...ALL_GREEN,
        canary_engine: () => engine,
      });
      expect(code).toBe(EXIT_SUCCESS);
      expect(engine.calls).toHaveLength(1);
      const call = engine.calls[0] as MockCall;
      // The exact production wiring: workspace read tools + the verdict schema,
      // and a prompt that elicits a real tool call (a call that never
      // enters the tool parser could not fail).
      expect(is_tool_call(call)).toBe(true);
      expect(call.opts.schema).toBe(verdict_schema);
      expect(prompt_text(call)).toContain('read_file');
      expect(output()).toContain('critic canary: ok');
    } finally {
      cleanup();
    }
  });

  it('warns and predicts critic_degraded when tools die but the tool-less rung survives (exit 0)', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer, output } = capturing_renderer();
      const engine = mock_engine((call) =>
        is_tool_call(call) ? err_reply(stream_death()) : approve_reply(),
      );
      const code = await preflight(canary_config(workspace), renderer, {}, {
        ...ALL_GREEN,
        canary_engine: () => engine,
      });
      expect(code).toBe(EXIT_SUCCESS);
      expect(engine.calls).toHaveLength(2);
      expect(is_tool_call(engine.calls[1] as MockCall)).toBe(false);
      expect(output()).toMatch(/model 'local-critic' in the critic seat/);
      expect(output()).toContain('critic_degraded');
    } finally {
      cleanup();
    }
  });

  it('exits 5 naming model×seat when even the tool-less rung dies', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer, output } = capturing_renderer();
      const engine = mock_engine(() => err_reply(stream_death()));
      const code = await preflight(canary_config(workspace), renderer, {}, {
        ...ALL_GREEN,
        canary_engine: () => engine,
      });
      expect(code).toBe(EXIT_CONFIG_ERROR);
      expect(engine.calls).toHaveLength(2);
      expect(output()).toMatch(
        /critic canary failed — model 'local-critic' in the critic seat \(provider: lmstudio\)/,
      );
    } finally {
      cleanup();
    }
  });

  it('exits 5 on a non-provider error without trying the tool-less rung', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer } = capturing_renderer();
      const engine = mock_engine(() =>
        err_reply(new schema_validation_error('verdict did not validate', [], '{}')),
      );
      const code = await preflight(canary_config(workspace), renderer, {}, {
        ...ALL_GREEN,
        canary_engine: () => engine,
      });
      expect(code).toBe(EXIT_CONFIG_ERROR);
      expect(engine.calls).toHaveLength(1);
    } finally {
      cleanup();
    }
  });

  it('predicts the degraded ladder for a critic that runs out of steps (exit 0)', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer, output } = capturing_renderer();
      const engine = mock_engine((call) =>
        is_tool_call(call)
          ? err_reply(new incomplete_generation_error('max_steps', 'still reading'))
          : approve_reply(),
      );
      const code = await preflight(canary_config(workspace), renderer, {}, {
        ...ALL_GREEN,
        canary_engine: () => engine,
      });
      expect(code).toBe(EXIT_SUCCESS);
      expect(engine.calls).toHaveLength(2);
      expect(is_tool_call(engine.calls[1] as MockCall)).toBe(false);
      expect(output()).toContain("'max_steps'");
      expect(output()).toContain('critic_degraded');
    } finally {
      cleanup();
    }
  });

  it('exits 5 when a critic that runs out of steps dies tool-less too', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer } = capturing_renderer();
      const engine = mock_engine((call) =>
        is_tool_call(call)
          ? err_reply(new incomplete_generation_error('tool_calls', ''))
          : err_reply(stream_death()),
      );
      const code = await preflight(canary_config(workspace), renderer, {}, {
        ...ALL_GREEN,
        canary_engine: () => engine,
      });
      expect(code).toBe(EXIT_CONFIG_ERROR);
      expect(engine.calls).toHaveLength(2);
    } finally {
      cleanup();
    }
  });

  it('exits 5 on a cut-off verdict without trying the tool-less rung', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer } = capturing_renderer();
      const engine = mock_engine(() =>
        err_reply(new incomplete_generation_error('length', '{"verdict": "appr')),
      );
      const code = await preflight(canary_config(workspace), renderer, {}, {
        ...ALL_GREEN,
        canary_engine: () => engine,
      });
      expect(code).toBe(EXIT_CONFIG_ERROR);
      expect(engine.calls).toHaveLength(1);
    } finally {
      cleanup();
    }
  });

  it('provably skips the canary for a claude_cli critic', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer, output } = capturing_renderer();
      let consulted = false;
      const code = await preflight(claude_config(workspace), renderer, {}, {
        ...ALL_GREEN,
        canary_engine: () => {
          consulted = true;
          return mock_engine(() => approve_reply());
        },
      });
      expect(code).toBe(EXIT_SUCCESS);
      expect(consulted).toBe(false);
      expect(output()).not.toContain('critic canary');
    } finally {
      cleanup();
    }
  });

  it('skips the canary for an openrouter critic, whose calls cost money', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer, output } = capturing_renderer();
      let consulted = false;
      const code = await preflight(openrouter_config(workspace), renderer, {}, {
        ...ALL_GREEN,
        canary_engine: () => {
          consulted = true;
          return mock_engine(() => approve_reply());
        },
      });
      expect(code).toBe(EXIT_SUCCESS);
      expect(consulted).toBe(false);
      expect(output()).not.toContain('critic canary');
    } finally {
      cleanup();
    }
  });

  it('runs the canary after the containment checks when the builder is local too', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer, output } = capturing_renderer();
      const code = await preflight(local_config(workspace), renderer, {}, ALL_GREEN);
      expect(code).toBe(EXIT_SUCCESS);
      expect(output()).toContain('critic canary: ok');
    } finally {
      cleanup();
    }
  });
});

describe('preflight — the tester seat', () => {
  /** A claude_cli builder and a local tester, opted out of the sandbox, with a
   * check for the test to fail. `lmstudio` skips the ollama-only prewarm. */
  function tester_config(workspace: string, extra: Record<string, unknown> = {}): ResolvedConfig {
    return resolve_config(
      {
        ...base(workspace),
        check: 'node --test',
        critic_provider: 'lmstudio',
        critic_model: 'local-critic',
        tester: 'on',
        allow_unsandboxed_builder: true,
        ...extra,
      },
      { env: {} },
    );
  }

  /** The critic's canary carries the verdict schema; the tester's doesn't. */
  function seat_reply(tester: MockReply): (call: MockCall) => MockReply {
    return (call) => (call.opts.schema === undefined ? tester : approve_reply());
  }

  it('names the seat and where it writes, and probes a local tester through read tools only', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer, output } = capturing_renderer();
      const engines: ReturnType<typeof mock_engine>[] = [];
      const code = await preflight(tester_config(workspace), renderer, {}, {
        ...ALL_GREEN,
        canary_engine: () => {
          const engine = mock_engine(seat_reply({ content: 'canary' }));
          engines.push(engine);
          return engine;
        },
      });
      expect(code).toBe(EXIT_SUCCESS);
      expect(output()).toContain('tester model: local-critic (provider: lmstudio');
      expect(output()).toContain('tester writes: **/*.test.*, **/*.spec.*');
      expect(output()).toContain('(not package.json, *.config.* or .github/)');
      expect(output()).toContain('critic and tester model endpoint: reachable');
      expect(output()).toContain("tester canary: ok (model 'local-critic' in the tester seat");
      const tester_calls = engines.flatMap((engine) => engine.calls).filter((call) => call.opts.schema === undefined);
      expect(tester_calls).toHaveLength(1);
      expect(tester_calls[0]?.opts.tools?.map((tool) => tool.name)).toEqual([
        'read_file',
        'search_files',
        'list_files',
      ]);
      expect(prompt_text(tester_calls[0])).toContain('Write nothing');
    } finally {
      cleanup();
    }
  });

  it('exits 5 naming the tester seat when its canary fails', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer, output } = capturing_renderer();
      const code = await preflight(tester_config(workspace, { tester_model: 'tiny' }), renderer, {}, {
        ...ALL_GREEN,
        canary_engine: () => mock_engine(seat_reply({ content: null, error: new Error('model not found') })),
      });
      expect(code).toBe(EXIT_CONFIG_ERROR);
      expect(output()).toContain(
        "preflight: tester canary failed — model 'tiny' in the tester seat (provider: lmstudio): model not found",
      );
    } finally {
      cleanup();
    }
  });

  it('names a claude_cli tester without a canary, and says when the tester is off', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer, output } = capturing_renderer();
      let consulted = false;
      const claude = resolve_config(
        { ...base(workspace), check: 'node --test', tester: 'on', tester_model: 'haiku' },
        { env: {} },
      );
      const code = await preflight(claude, renderer, {}, {
        ...ALL_GREEN,
        canary_engine: () => {
          consulted = true;
          return mock_engine(() => approve_reply());
        },
      });
      expect(code).toBe(EXIT_SUCCESS);
      expect(consulted).toBe(false);
      expect(output()).toContain('tester model: haiku (provider: claude_cli)');
      expect(output()).not.toContain('tester canary');

      const off = capturing_renderer();
      await preflight(claude_config(workspace), off.renderer, {}, ALL_GREEN);
      expect(off.output()).toContain('tester: off');
    } finally {
      cleanup();
    }
  });
});

describe('preflight — the critic prefilter', () => {
  function prefilter_config(workspace: string, extra: Record<string, unknown> = {}): ResolvedConfig {
    return resolve_config(
      {
        ...base(workspace),
        critic_provider: 'lmstudio',
        critic_model: 'local-critic',
        critic_prefilter: 'tiny-critic@low',
        ...extra,
      },
      { env: {} },
    );
  }

  it("names the seat with its effort, and probes it as the critic's canary, on its own model", async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer, output } = capturing_renderer();
      const engines: ReturnType<typeof mock_engine>[] = [];
      const code = await preflight(prefilter_config(workspace), renderer, {}, {
        ...ALL_GREEN,
        canary_engine: () => {
          const engine = mock_engine(() => approve_reply());
          engines.push(engine);
          return engine;
        },
      });
      expect(code).toBe(EXIT_SUCCESS);
      expect(output()).toContain('prefilter model: tiny-critic (provider: lmstudio');
      expect(output()).toContain('prefilter effort: low, ignored on this provider');
      expect(output()).toContain('critic and prefilter model endpoint: reachable');
      expect(output()).toContain("critic canary: ok (model 'local-critic' in the critic seat");
      expect(output()).toContain("prefilter canary: ok (model 'tiny-critic' in the prefilter seat");
      const calls = engines.flatMap((engine) => engine.calls);
      expect(calls.map((call) => call.opts.model)).toEqual(['local-critic', 'tiny-critic']);
      // The same wiring as the critic's: read tools and the verdict schema.
      expect(calls.every((call) => call.opts.schema === verdict_schema && call.opts.tools !== undefined)).toBe(true);
    } finally {
      cleanup();
    }
  });

  it('warns that a prefilter that dies with tools will degrade, and exits 5 when it dies tool-less too', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const death = (): MockReply => ({ content: null, error: new provider_error('stream interrupted', { cause_kind: 'network' }) });
      const degraded = capturing_renderer();
      const code = await preflight(prefilter_config(workspace), degraded.renderer, {}, {
        ...ALL_GREEN,
        canary_engine: () =>
          mock_engine((call) => (call.opts.model === 'tiny-critic' && call.opts.tools !== undefined ? death() : approve_reply())),
      });
      expect(code).toBe(EXIT_SUCCESS);
      expect(degraded.output()).toMatch(/prefilter canary: model 'tiny-critic' in the prefilter seat .* critic_degraded/);

      const failed = capturing_renderer();
      const failed_code = await preflight(prefilter_config(workspace), failed.renderer, {}, {
        ...ALL_GREEN,
        canary_engine: () => mock_engine((call) => (call.opts.model === 'tiny-critic' ? death() : approve_reply())),
      });
      expect(failed_code).toBe(EXIT_CONFIG_ERROR);
      expect(failed.output()).toContain("preflight: prefilter canary failed — model 'tiny-critic' in the prefilter seat");
    } finally {
      cleanup();
    }
  });

  it('names a claude_cli prefilter without a canary, and says when it is off', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer, output } = capturing_renderer();
      let consulted = false;
      const claude = resolve_config({ ...base(workspace), critic_prefilter: 'haiku' }, { env: {} });
      const code = await preflight(claude, renderer, {}, {
        ...ALL_GREEN,
        canary_engine: () => {
          consulted = true;
          return mock_engine(() => approve_reply());
        },
      });
      expect(code).toBe(EXIT_SUCCESS);
      expect(consulted).toBe(false);
      expect(output()).toContain('prefilter model: haiku (provider: claude_cli)');
      expect(output()).toContain("prefilter effort: the provider's");
      expect(output()).not.toContain('prefilter canary');

      const off = capturing_renderer();
      await preflight(claude_config(workspace), off.renderer, {}, ALL_GREEN);
      expect(off.output()).toContain('prefilter: off');
    } finally {
      cleanup();
    }
  });
});

describe('preflight — lean seats', () => {
  it('names each read-mostly seat that runs lean, the prefilter and the tester among them', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer, output } = capturing_renderer();
      const lean = resolve_config(
        { ...base(workspace), lean_seats: true, critic_prefilter: 'haiku', tester: 'on', check: 'node --test' },
        { env: {} },
      );
      expect(await preflight(lean, renderer, {}, ALL_GREEN)).toBe(EXIT_SUCCESS);
      expect(output()).toContain(
        'lean seats: the critic, prefilter and tester run in a smaller Claude Code session',
      );
      expect(output()).toContain("the builder's session is unchanged");

      const critic_only = capturing_renderer();
      const just_critic = resolve_config({ ...base(workspace), lean_seats: true }, { env: {} });
      await preflight(just_critic, critic_only.renderer, {}, ALL_GREEN);
      expect(critic_only.output()).toContain('lean seats: the critic runs in a smaller Claude Code session');
    } finally {
      cleanup();
    }
  });

  it('says nothing of lean seats with the flag off', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer, output } = capturing_renderer();
      await preflight(claude_config(workspace), renderer, {}, ALL_GREEN);
      expect(output()).not.toContain('lean seats');
    } finally {
      cleanup();
    }
  });
});

describe('preflight — gate posture', () => {
  it('says the default posture: watched, reported, not refused', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer, output } = capturing_renderer();
      const code = await preflight(claude_config(workspace), renderer, {}, ALL_GREEN);
      expect(code).toBe(EXIT_SUCCESS);
      expect(output()).toMatch(/gate: watching \d+ path pattern/);
      expect(output()).toContain('not refused');
    } finally {
      cleanup();
    }
  });

  it('predicts the halt when --fail-on-gate-edit is set on a git workspace', async () => {
    const { workspace, cleanup } = temp_git_workspace();
    try {
      const { renderer, output } = capturing_renderer();
      const config = claude_config(workspace);
      config.fail_on_gate_edit = true;
      expect(await preflight(config, renderer, {}, ALL_GREEN)).toBe(EXIT_SUCCESS);
      expect(output()).toContain('halts the run');
    } finally {
      cleanup();
    }
  });

  it('warns that --fail-on-gate-edit cannot fire outside a git repository', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer, output } = capturing_renderer();
      const config = claude_config(workspace);
      config.fail_on_gate_edit = true;
      // Still exit 0: the run is viable, just not the refusal that was asked for.
      expect(await preflight(config, renderer, {}, ALL_GREEN)).toBe(EXIT_SUCCESS);
      expect(output()).toMatch(/warning:/);
      expect(output()).toContain('will not fire');
    } finally {
      cleanup();
    }
  });

  it('says so when nothing is configured as the gate', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer, output } = capturing_renderer();
      const config = claude_config(workspace);
      config.gate_paths = [];
      expect(await preflight(config, renderer, {}, ALL_GREEN)).toBe(EXIT_SUCCESS);
      expect(output()).toContain('no gate paths configured');
    } finally {
      cleanup();
    }
  });
});

describe('preflight — checkride doctor gates both paths', () => {
  it('exits 5 when checkride doctor fails', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { renderer } = capturing_renderer();
      const config = claude_config(workspace);
      config.check_resolved = 'checkride';
      const code = await preflight(config, renderer, {}, { ...ALL_GREEN, checkride_doctor: () => false });
      expect(code).toBe(EXIT_CONFIG_ERROR);
    } finally {
      cleanup();
    }
  });
});
