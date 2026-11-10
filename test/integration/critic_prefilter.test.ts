/**
 * The critic prefilter (`--critic-prefilter`) through the whole flow, on the
 * mock engine: a cheap judge of the critic's kind that rules first after a
 * green check. Its rejection goes to the next build with no critic called; its
 * approval hands the work to the critic, which decides; it never approves a
 * run by itself. Its spend, its record, the climb it causes, a resume after it,
 * its failure and its degradation on a local provider are each held here.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { provider_error } from 'fascicle';
import {
  CRITIC_ALLOWED_TOOLS,
  CRITIC_DISALLOWED_TOOLS,
  settings_args,
} from '../../src/claude_cli_permissions.js';
import { resolve_config } from '../../src/config.js';
import { exit_code_for_error, exit_code_for_status } from '../../src/exit_codes.js';
import { load_resume_state } from '../../src/iteration.js';
import { run_volley } from '../../src/orchestrator.js';
import { error_kind } from '../../src/types.js';
import type { PhaseError, ResolvedConfig } from '../../src/types.js';
import { silent_renderer, temp_workspace, test_config } from '../helpers/harness.js';
import { approve_reply, mock_engine, prompt_text, reject_reply } from '../helpers/mock_engine.js';
import type { MockCall, MockEngine, MockReply } from '../helpers/mock_engine.js';

/** The prefilter's model, apart from the critic's (`opus`), which is how the
 * mock engine tells the two schema calls apart. */
const PREFILTER = 'haiku';

// A local critic's prewarm makes a real request: point it at a closed port so
// these tests never reach a developer's own Ollama.
beforeEach(() => {
  vi.stubEnv('VOLLEY_OLLAMA_URL', 'http://127.0.0.1:1');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function seat(call: MockCall): 'builder' | 'prefilter' | 'critic' {
  if (call.role === 'builder') return 'builder';
  return call.opts.model === PREFILTER ? 'prefilter' : 'critic';
}

function archived(workspace: string, iteration: number): Record<string, unknown> {
  const dir = String(iteration).padStart(3, '0');
  return JSON.parse(
    readFileSync(join(workspace, '.volley', 'iterations', dir, 'summary.json'), 'utf8'),
  ) as Record<string, unknown>;
}

function run_summary(workspace: string): Record<string, unknown> & { comparison: Record<string, unknown> } {
  return JSON.parse(readFileSync(join(workspace, '.volley', 'summary.json'), 'utf8')) as Record<
    string,
    unknown
  > & { comparison: Record<string, unknown> };
}

/** A run whose check passes once the builder has written `done.txt`. */
function prefilter_config(workspace: string, overrides: Partial<ResolvedConfig> = {}): ResolvedConfig {
  return test_config({
    workspace,
    check: 'test -f done.txt',
    check_resolved: 'command',
    critic_model: 'opus',
    critic_prefilter: { model: PREFILTER, effort: 'low' },
    max_iterations: 3,
    ...overrides,
  });
}

function builds(workspace: string): MockReply {
  return {
    content: 'built',
    cost_usd: 0.25,
    effect: () => writeFileSync(join(workspace, 'done.txt'), 'done\n'),
  };
}

/** The prefilter's replies in order, then the critic's, each a fresh copy. */
function judged(workspace: string, prefilter: MockReply[], critic: MockReply[]): MockEngine {
  let screens = 0;
  let critiques = 0;
  return mock_engine((call) => {
    const who = seat(call);
    if (who === 'builder') return builds(workspace);
    if (who === 'prefilter') {
      const reply = prefilter[Math.min(screens, prefilter.length - 1)] ?? approve_reply();
      screens += 1;
      return { ...reply, cost_usd: 0.01 };
    }
    const reply = critic[Math.min(critiques, critic.length - 1)] ?? approve_reply();
    critiques += 1;
    return reply;
  });
}

async function run(config: ResolvedConfig, engine: MockEngine, resume_from: Parameters<typeof run_volley>[2] = null) {
  return run_volley(config, { renderer: silent_renderer(), engine, install_signal_handlers: false }, resume_from);
}

describe('the critic prefilter', () => {
  it('sends the work back without calling the critic, its feedback in the next builder prompt', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const engine = judged(
        workspace,
        [reject_reply('the ledger never balances', ['books balance']), approve_reply()],
        [approve_reply()],
      );
      const result = await run(prefilter_config(workspace), engine);

      expect(result.status).toBe('success');
      expect(engine.calls.map(seat)).toEqual(['builder', 'prefilter', 'builder', 'prefilter', 'critic']);
      // The second build hears the prefilter's feedback as a critic's.
      const second_build = prompt_text(engine.calls[2]);
      expect(second_build).toContain('PREVIOUS CRITIC FEEDBACK');
      expect(second_build).toContain('the ledger never balances');

      // The prefilter's call is the critic's, on its own model and effort.
      const [screen, critic] = [engine.calls[1], engine.calls[4]];
      expect(screen?.opts.system).toBe(critic?.opts.system);
      expect(screen?.opts.schema).toBe(critic?.opts.schema);
      expect(prompt_text(screen)).toBe(prompt_text(engine.calls[3]).replace('ITERATION: 2', 'ITERATION: 1'));
      expect([screen?.opts.provider, screen?.opts.model, screen?.opts.effort]).toEqual(['claude_cli', PREFILTER, 'low']);
      expect([critic?.opts.model, critic?.opts.effort]).toEqual(['opus', undefined]);

      const first = archived(workspace, 1);
      expect(first['critic']).toBeNull();
      expect(first['prefilter']).toMatchObject({ provider: 'claude_cli', model: PREFILTER, verdict: 'changes_requested' });
      expect(first['verdict']).toBe('changes_requested');
      expect(first['unmet_criteria']).toEqual(['books balance']);
      expect(readFileSync(join(workspace, '.volley', 'iterations', '001', 'feedback.md'), 'utf8')).toBe(
        'the ledger never balances\n',
      );
      const second = archived(workspace, 2);
      expect(second['prefilter']).toMatchObject({ verdict: 'approved' });
      expect(second['critic']).toMatchObject({ model: 'opus' });
      expect(second['verdict']).toBe('approved');
    } finally {
      cleanup();
    }
  });

  it("hands an approval to the critic, whose verdict decides either way", async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const engine = judged(workspace, [approve_reply()], [reject_reply('missing the edge case'), approve_reply()]);
      const result = await run(prefilter_config(workspace), engine);

      expect(result.status).toBe('success');
      expect(engine.calls.map(seat)).toEqual(['builder', 'prefilter', 'critic', 'builder', 'prefilter', 'critic']);
      expect(prompt_text(engine.calls[3])).toContain('missing the edge case');
      const first = archived(workspace, 1);
      expect(first['prefilter']).toMatchObject({ verdict: 'approved' });
      expect(first['critic']).toMatchObject({ model: 'opus' });
      expect(first['verdict']).toBe('changes_requested');
      expect(archived(workspace, 2)['verdict']).toBe('approved');
    } finally {
      cleanup();
    }
  });

  it('never ends a run on success by its approval alone', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      // The critic always rejects: the prefilter's approvals win nothing.
      const engine = judged(workspace, [approve_reply()], [reject_reply('no')]);
      const result = await run(prefilter_config(workspace, { max_iterations: 2 }), engine);
      expect(result.status).toBe('budget_exhausted');
      expect(result.final_verdict).toBe('changes_requested');
      expect(engine.calls.map(seat)).toEqual(['builder', 'prefilter', 'critic', 'builder', 'prefilter', 'critic']);
    } finally {
      cleanup();
    }
  });

  it('stops on the cost cap after it, calling no critic, and never on success', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      // The build's $0.25 is under the cap; the prefilter's $0.01 crosses it.
      const engine = judged(workspace, [approve_reply()], [approve_reply()]);
      const result = await run(prefilter_config(workspace, { max_cost_usd: 0.255 }), engine);

      expect(result.status).toBe('cost_cap_reached');
      expect(exit_code_for_status(result.status)).toBe(7);
      expect(result.final_verdict).toBeNull();
      expect(engine.calls.map(seat)).toEqual(['builder', 'prefilter']);
      const first = archived(workspace, 1);
      expect(first['prefilter']).toMatchObject({ verdict: 'approved' });
      expect(first['critic']).toBeNull();
      expect(first['verdict']).toBeNull();
    } finally {
      cleanup();
    }
  });

  it('keeps its spend apart from the critic, in the run, its summary and its comparison', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const engine = judged(workspace, [reject_reply('again'), approve_reply()], [approve_reply()]);
      const result = await run(prefilter_config(workspace), engine);

      expect(result.builder_cost_usd).toBeCloseTo(0.5);
      expect(result.prefilter_cost_usd).toBeCloseTo(0.02);
      expect(result.critic_cost_usd).toBeCloseTo(0.05);
      expect(result.total_cost_usd).toBeCloseTo(0.57);
      expect(archived(workspace, 1)['iteration_cost_usd']).toBeCloseTo(0.26);
      const summary = run_summary(workspace);
      expect(summary['prefilter_cost_usd']).toBeCloseTo(0.02);
      expect(summary.comparison['prefilter_cost_usd']).toBeCloseTo(0.02);
      expect(summary.comparison['critic_cost_usd']).toBeCloseTo(0.05);
    } finally {
      cleanup();
    }
  });

  it('judges only after a green check: a red one goes to the critic as it always has', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      let critiques = 0;
      const engine = mock_engine((call) => {
        if (seat(call) === 'builder') {
          // The first build writes nothing, so its check is red.
          return engine.calls.filter((c) => c.role === 'builder').length === 1
            ? { content: 'tried', cost_usd: 0.25 }
            : builds(workspace);
        }
        if (seat(call) === 'prefilter') return approve_reply();
        critiques += 1;
        return critiques === 1 ? reject_reply('the check fails') : approve_reply();
      });
      const result = await run(prefilter_config(workspace), engine);
      expect(result.status).toBe('success');
      expect(engine.calls.map(seat)).toEqual(['builder', 'critic', 'builder', 'prefilter', 'critic']);
      expect(archived(workspace, 1)['prefilter']).toBeNull();
    } finally {
      cleanup();
    }
  });

  it('names its rejection as the reason the next build climbed', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const engine = judged(workspace, [reject_reply('weak'), approve_reply()], [reject_reply('still weak'), approve_reply()]);
      const result = await run(prefilter_config(workspace, { effort_ladder: ['low', 'medium', 'high'] }), engine);
      expect(result.status).toBe('success');
      const efforts = engine.calls.filter((c) => c.role === 'builder').map((c) => c.opts.effort);
      expect(efforts).toEqual(['low', 'medium', 'high']);
      expect([1, 2, 3].map((n) => archived(workspace, n)['climbed'])).toEqual([
        null,
        'prefilter_rejected',
        'critic_rejected',
      ]);
    } finally {
      cleanup();
    }
  });

  it('resumes after its rejection: the setting kept, its feedback carried, the climb read back', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = prefilter_config(workspace, {
        run_id: 'prefilter-run',
        max_iterations: 1,
        effort_ladder: ['low', 'high'],
      });
      const engine_1 = judged(workspace, [reject_reply('rebalance the ledger')], [approve_reply()]);
      const first = await run(config, engine_1);
      expect(first.status).toBe('budget_exhausted');
      expect(engine_1.calls.map(seat)).toEqual(['builder', 'prefilter']);

      const resume = load_resume_state(workspace, 'prefilter-run');
      expect(resume.raw_config.critic_prefilter).toBe(`${PREFILTER}@low`);
      expect(resume.state.feedback).toBe('rebalance the ledger\n');
      expect(resume.state.prefilter_cost_usd).toBeCloseTo(0.01);
      const resumed = resolve_config(
        { ...resume.raw_config, max_iterations: 2 },
        { run_id: resume.run_id, started_at: resume.started_at, state_dir: null, env: {} },
      );
      expect(resumed.critic_prefilter).toEqual({ model: PREFILTER, effort: 'low' });

      const engine_2 = judged(workspace, [approve_reply()], [approve_reply()]);
      const result = await run(resumed, engine_2, resume.state);
      expect(result.status).toBe('success');
      expect(engine_2.calls.map(seat)).toEqual(['builder', 'prefilter', 'critic']);
      expect(prompt_text(engine_2.calls[0])).toContain('rebalance the ledger');
      expect(engine_2.calls[0]?.opts.effort).toBe('high');
      expect(archived(workspace, 2)).toMatchObject({ climbed: 'prefilter_rejected', prefilter: { verdict: 'approved' } });
      expect(result.prefilter_cost_usd).toBeCloseTo(0.02);
    } finally {
      cleanup();
    }
  });

  it("fails as a phase of its own, which exits as the critic's does", async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const engine = mock_engine((call) => {
        if (seat(call) === 'builder') return builds(workspace);
        if (seat(call) === 'prefilter') return { content: null, error: new provider_error('overloaded') };
        return approve_reply();
      });
      let thrown: unknown = null;
      try {
        await run(prefilter_config(workspace), engine);
      } catch (err) {
        thrown = err;
      }
      expect(error_kind(thrown)).toBe('phase_error');
      expect((thrown as PhaseError).phase).toBe('prefilter');
      expect(exit_code_for_error(thrown)).toBe(6);
      // A claude_cli prefilter is never retried, as a claude_cli critic isn't.
      expect(engine.calls.map(seat)).toEqual(['builder', 'prefilter']);
    } finally {
      cleanup();
    }
  });

  it("judges on claude_cli under the critic's own permission list [C1 (read-only-critic)]", async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const engine = judged(workspace, [approve_reply()], [approve_reply()]);
      await run(prefilter_config(workspace), engine);
      const [screen, critic] = [engine.calls[1], engine.calls[2]];
      const expected = {
        claude_cli: {
          allowed_tools: [...CRITIC_ALLOWED_TOOLS],
          extra_args: ['--disallowedTools', CRITIC_DISALLOWED_TOOLS, ...settings_args()],
        },
      };
      expect(screen?.opts.provider_options).toEqual(expected);
      expect(critic?.opts.provider_options).toEqual(expected);
      expect(screen?.opts.tools).toBeUndefined();
    } finally {
      cleanup();
    }
  });

  it("reads through the critic's three read-only tools on a local provider, and degrades as the critic does", async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = prefilter_config(workspace, {
        critic_provider: 'ollama',
        critic_model: 'qwen3:32b',
        critic_prefilter: { model: PREFILTER, effort: 'low' },
      });
      const engine = mock_engine((call) => {
        if (seat(call) === 'builder') return builds(workspace);
        if (seat(call) === 'prefilter') {
          // Its tool-bearing stream dies, retried once, then it judges tool-less.
          return (call.opts.tools ?? []).length > 0
            ? { content: null, error: new provider_error('stream interrupted', { cause_kind: 'network' }) }
            : { ...approve_reply(), cost_usd: 0 };
        }
        return { ...approve_reply(), cost_usd: 0 };
      });
      const result = await run(config, engine);
      expect(result.status).toBe('success');

      const screens = engine.calls.filter((c) => seat(c) === 'prefilter');
      expect(screens.map((c) => (c.opts.tools ?? []).map((t) => t.name))).toEqual([
        ['read_file', 'search_files', 'list_files'],
        ['read_file', 'search_files', 'list_files'],
        [],
      ]);
      expect(screens.every((c) => c.opts.provider === 'ollama' && c.opts.provider_options === undefined)).toBe(true);
      const record = archived(workspace, 1)['prefilter'] as Record<string, unknown>;
      expect(record).toMatchObject({
        verdict: 'approved',
        critic_degraded: true,
        degrade_cause: 'stream_error',
        retries: 1,
        retry_cause_kind: 'network',
        effort_ignored: true,
      });
      // The critic after it ran in full, and isn't marked; nor is the run,
      // since the degraded approval never stood.
      expect(archived(workspace, 1)['critic']).not.toHaveProperty('critic_degraded');
      expect(run_summary(workspace).comparison).toMatchObject({
        critic_degraded: false,
        critic_degrade_causes: [],
      });
    } finally {
      cleanup();
    }
  });

  it('marks the run degraded when a degraded rejection of its stood as the verdict', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = prefilter_config(workspace, {
        critic_provider: 'ollama',
        critic_model: 'qwen3:32b',
        critic_prefilter: { model: PREFILTER, effort: null },
        max_iterations: 1,
      });
      const engine = mock_engine((call) => {
        if (seat(call) === 'builder') return builds(workspace);
        if (seat(call) === 'prefilter') {
          return (call.opts.tools ?? []).length > 0
            ? { content: null, error: new provider_error('stream interrupted', { cause_kind: 'network' }) }
            : { ...reject_reply('judged without tools'), cost_usd: 0 };
        }
        return { ...approve_reply(), cost_usd: 0 };
      });
      const result = await run(config, engine);
      expect(result.status).toBe('budget_exhausted');
      expect(engine.calls.some((c) => seat(c) === 'critic')).toBe(false);
      expect(archived(workspace, 1)['critic']).toBeNull();
      expect(run_summary(workspace).comparison).toMatchObject({
        final_verdict: 'changes_requested',
        critic_degraded: true,
        critic_degrade_causes: ['stream_error'],
      });
    } finally {
      cleanup();
    }
  });

  it('makes no call and writes no record with none set', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const engine = judged(workspace, [reject_reply('never asked')], [approve_reply()]);
      const result = await run(prefilter_config(workspace, { critic_prefilter: null }), engine);
      expect(result.status).toBe('success');
      expect(engine.calls.map(seat)).toEqual(['builder', 'critic']);
      expect(archived(workspace, 1)['prefilter']).toBeNull();
      expect(result.prefilter_cost_usd).toBe(0);
    } finally {
      cleanup();
    }
  });
});
