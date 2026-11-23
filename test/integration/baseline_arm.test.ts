/**
 * `--critic none`, the plain single-builder arm keyframes C4 (baseline-arm-stays)
 * keeps while the v4 experiment runs (D26 (critic-none-baseline)): a builder
 * gated by the check alone. One iteration is arm one, more is arm two, a retry
 * on the check's output. These hold that the arm calls no critic, that the
 * check alone ends it, and that its builder call is the one a run with a
 * critic makes, so the comparison measures the critic and nothing else.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolve_config } from '../../src/config.js';
import { exit_code_for_status } from '../../src/exit_codes.js';
import { run_volley } from '../../src/orchestrator.js';
import { error_kind } from '../../src/types.js';
import type { ResolvedConfig } from '../../src/types.js';
import { silent_renderer, temp_workspace, test_config } from '../helpers/harness.js';
import { approve_reply, mock_engine, prompt_text } from '../helpers/mock_engine.js';
import type { MockEngine } from '../helpers/mock_engine.js';

/** A check that passes once `done.txt` exists, and says what's missing when it fails. */
const DONE_CHECK = 'test -f done.txt || { echo "MISSING done.txt"; exit 1; }';

/** Run `config` on a mock engine whose builder writes `done.txt` on build `writes_on` (from 1). */
async function run_arm(config: ResolvedConfig, writes_on: number) {
  let builds = 0;
  const engine = mock_engine((call) => {
    if (call.role !== 'builder') return approve_reply();
    builds += 1;
    const build = builds;
    return {
      content: 'built',
      cost_usd: 0.1,
      effect: () => {
        if (build >= writes_on) writeFileSync(join(config.workspace, 'done.txt'), 'done\n');
      },
    };
  });
  const result = await run_volley(config, {
    renderer: silent_renderer(),
    engine,
    install_signal_handlers: false,
  });
  return { result, engine };
}

/** The parts of a builder call that reach the model: what it says and how it runs. */
function builder_call(engine: MockEngine, index = 0) {
  const call = engine.calls.filter((c) => c.role === 'builder')[index];
  const opts = call?.opts;
  return {
    provider: opts?.provider,
    model: opts?.model,
    system: opts?.system,
    prompt: call === undefined ? undefined : prompt_text(call),
    provider_options: opts?.provider_options,
    tools: opts?.tools,
    schema: opts?.schema,
    effort: opts?.effort,
  };
}

describe('--critic none', () => {
  it('ends on a green check with exit 0, and no call carries a schema', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = test_config({
        workspace,
        critic_preset: 'none',
        check: DONE_CHECK,
        check_resolved: 'command',
        max_iterations: 1,
      });
      const { result, engine } = await run_arm(config, 1);

      expect(result.status).toBe('success');
      expect(exit_code_for_status(result.status)).toBe(0);
      expect(result.iterations_completed).toBe(1);
      expect(result.final_verdict).toBeNull();
      expect(engine.calls).toHaveLength(1);
      for (const call of engine.calls) expect(call.opts.schema).toBeUndefined();
    } finally {
      cleanup();
    }
  });

  it("sends a red check's output to the next builder, then ends on the green one", async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = test_config({
        workspace,
        critic_preset: 'none',
        check: DONE_CHECK,
        check_resolved: 'command',
        max_iterations: 3,
      });
      const { result, engine } = await run_arm(config, 2);

      expect(result.status).toBe('success');
      expect(result.iterations_completed).toBe(2);
      expect(engine.calls.map((c) => c.role)).toEqual(['builder', 'builder']);
      const second = builder_call(engine, 1).prompt;
      expect(second).toContain('PREVIOUS CHECK RESULT');
      expect(second).toContain('MISSING done.txt');
    } finally {
      cleanup();
    }
  });

  it('runs out of iterations on a check that stays red, calling no critic', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = test_config({
        workspace,
        critic_preset: 'none',
        check: DONE_CHECK,
        check_resolved: 'command',
        max_iterations: 2,
      });
      const { result, engine } = await run_arm(config, Number.POSITIVE_INFINITY);

      expect(result.status).toBe('budget_exhausted');
      expect(exit_code_for_status(result.status)).not.toBe(0);
      expect(result.iterations_completed).toBe(2);
      expect(engine.calls.every((c) => c.role === 'builder')).toBe(true);
    } finally {
      cleanup();
    }
  });

  it('makes the claude_cli builder call a run with a critic makes', async () => {
    const with_critic = temp_workspace();
    const without = temp_workspace();
    try {
      const shared = { check: DONE_CHECK, check_resolved: 'command' as const, max_iterations: 1 };
      const critic_run = await run_arm(test_config({ workspace: with_critic.workspace, ...shared }), 1);
      const none_run = await run_arm(
        test_config({ workspace: without.workspace, critic_preset: 'none', ...shared }),
        1,
      );

      expect(critic_run.result.status).toBe('success');
      expect(none_run.result.status).toBe('success');
      const base = builder_call(critic_run.engine);
      expect(base.provider).toBe('claude_cli');
      // The workspaces differ, so the prompt is compared with each one's path taken out.
      const blind = (call: ReturnType<typeof builder_call>, workspace: string) => ({
        ...call,
        prompt: call.prompt?.replaceAll(workspace, '<workspace>'),
      });
      expect(blind(builder_call(none_run.engine), without.workspace)).toEqual(
        blind(base, with_critic.workspace),
      );
    } finally {
      with_critic.cleanup();
      without.cleanup();
    }
  });
});

describe('--critic none, resolved', () => {
  /** The smallest run config, with `--critic none` and a command check. */
  function raw(workspace: string) {
    return { prompt: 'do it', workspace, criteria: 'it is done', critic: 'none', check: 'true' };
  }

  /** The config error `fn` throws. */
  function refusal(fn: () => unknown): string {
    try {
      fn();
    } catch (err) {
      expect(error_kind(err)).toBe('config_error');
      return (err as Error).message;
    }
    return expect.unreachable('should have been refused');
  }

  it('resolves to the none preset with no prompt file', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = resolve_config(raw(workspace), { env: {}, state_dir: null });
      expect(config.critic_preset).toBe('none');
      expect(config.critic_prompt_path).toBeNull();
    } finally {
      cleanup();
    }
  });

  it('refuses a run with nothing to gate it, a tester, a prefilter, or a critique', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const options = { env: {}, state_dir: null };
      expect(refusal(() => resolve_config({ ...raw(workspace), check: 'none' }, options))).toMatch(
        /--critic none needs a check/,
      );
      expect(
        refusal(() => resolve_config({ ...raw(workspace), critic_prefilter: 'haiku' }, options)),
      ).toMatch(/refuses --critic-prefilter/);
      expect(
        refusal(() => resolve_config({ ...raw(workspace), prompt: '' }, { ...options, mode: 'critique' })),
      ).toMatch(/critique refuses --critic none/);
    } finally {
      cleanup();
    }
  });

  it('asks nothing of a critic seat it never calls', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      // Contained, a claude_cli critic needs an API key; with no critic it needs none.
      const contained = resolve_config(
        { ...raw(workspace), builder_provider: 'ollama' },
        { env: { VOLLEY_CONTAINED: '1' }, state_dir: null },
      );
      expect(contained.critic_preset).toBe('none');
      // An openrouter critic needs its key; with no critic it needs none.
      const routed = resolve_config(
        { ...raw(workspace), critic_provider: 'openrouter' },
        { env: {}, state_dir: null },
      );
      expect(routed.critic_preset).toBe('none');
    } finally {
      cleanup();
    }
  });
});
