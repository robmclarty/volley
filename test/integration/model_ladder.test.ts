/**
 * The model and effort ladder (`--ladder`) through the whole flow, on the mock
 * engine: which model and effort each build calls, what each iteration and the
 * run's summary record, the line each build prints, a resume picking up at the
 * rung it reached, and the calls it leaves alone, which must be today's with
 * no ladder and `--effort-ladder`'s with an effort-only one (C4).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { aborted_error } from 'fascicle';
import { resolve_config } from '../../src/config.js';
import { load_resume_state } from '../../src/iteration.js';
import { run_volley } from '../../src/orchestrator.js';
import type { Renderer } from '../../src/render/renderer.js';
import type { ResolvedConfig } from '../../src/types.js';
import { silent_renderer, temp_workspace, test_config } from '../helpers/harness.js';
import { approve_reply, mock_engine, reject_reply } from '../helpers/mock_engine.js';
import type { MockCall } from '../helpers/mock_engine.js';

const MODEL_LADDER = [
  { model: 'haiku', effort: 'high' },
  { model: 'sonnet', effort: 'high' },
  { model: 'opus', effort: 'high' },
] as const;

function archived(workspace: string, iteration: number): Record<string, unknown> {
  const dir = String(iteration).padStart(3, '0');
  return JSON.parse(
    readFileSync(join(workspace, '.volley', 'iterations', dir, 'summary.json'), 'utf8'),
  ) as Record<string, unknown>;
}

function run_summary(workspace: string): { comparison: Record<string, unknown> } {
  return JSON.parse(readFileSync(join(workspace, '.volley', 'summary.json'), 'utf8')) as {
    comparison: Record<string, unknown>;
  };
}

/** Each call as the engine got it, functions and signals aside, in order: the
 * bytes a provider would be handed. */
function wire(calls: MockCall[]): string[] {
  return calls.map((call) => JSON.stringify({ role: call.role, opts: call.opts }));
}

/** A run rejected `rejections` times, then approved, recording every call. */
async function rejected_then_approved(config: ResolvedConfig, rejections: number) {
  let critiques = 0;
  const engine = mock_engine((call) => {
    if (call.role === 'builder') return { content: 'built', cost_usd: 0.1 };
    critiques += 1;
    return critiques <= rejections ? reject_reply('not yet') : approve_reply();
  });
  const rung_lines: string[] = [];
  const renderer: Renderer = {
    ...silent_renderer(),
    rung: (iteration, rung, climbed) =>
      rung_lines.push(`${String(iteration)} ${String(rung.model)}@${String(rung.effort)} ${String(climbed)}`),
  };
  const result = await run_volley(config, { renderer, engine, install_signal_handlers: false });
  return { result, engine, rung_lines };
}

describe('the model and effort ladder', () => {
  it("climbs one model a build that didn't end the run, on the builder's provider, the top rung repeating", async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = test_config({
        workspace,
        max_iterations: 4,
        builder_model: 'opus',
        ladder: [...MODEL_LADDER],
        critic_effort: 'high',
      });
      const { result, engine, rung_lines } = await rejected_then_approved(config, 3);
      expect(result.status).toBe('success');
      const builds = engine.calls.filter((c) => c.role === 'builder');
      expect(builds.map((c) => [c.opts.provider, c.opts.model, c.opts.effort])).toEqual([
        ['claude_cli', 'haiku', 'high'],
        ['claude_cli', 'sonnet', 'high'],
        ['claude_cli', 'opus', 'high'],
        ['claude_cli', 'opus', 'high'],
      ]);
      // The critic's seat is its own, whatever rung the builder is on.
      const critics = engine.calls.filter((c) => c.role === 'critic');
      expect(critics.map((c) => [c.opts.model, c.opts.effort])).toEqual(critics.map(() => ['opus', 'high']));
      expect(rung_lines).toEqual([
        '1 haiku@high null',
        '2 sonnet@high critic_rejected',
        '3 opus@high critic_rejected',
        '4 opus@high null',
      ]);

      const iterations = [1, 2, 3, 4].map((n) => archived(workspace, n));
      expect(iterations.map((it) => it['rung'])).toEqual(['high', 'high', 'high', 'high']);
      expect(iterations.map((it) => it['rung_model'])).toEqual(['haiku', 'sonnet', 'opus', 'opus']);
      expect(iterations.map((it) => it['climbed'])).toEqual([null, 'critic_rejected', 'critic_rejected', null]);
      // Each builder record names the model it ran on, which its cost is read against.
      expect(iterations.map((it) => (it['builder'] as Record<string, unknown>)['model'])).toEqual([
        'haiku',
        'sonnet',
        'opus',
        'opus',
      ]);

      const { comparison } = run_summary(workspace);
      expect(comparison['rungs']).toEqual(['high', 'high', 'high', 'high']);
      expect(comparison['rung_models']).toEqual(['haiku', 'sonnet', 'opus', 'opus']);
      // One effort throughout, but the model changed: that's a climb.
      expect(comparison['ladder_flat']).toBe(false);
    } finally {
      cleanup();
    }
  });

  it('names a failed check as the reason it climbed, and a bare model rung sends no effort', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = test_config({
        workspace,
        max_iterations: 3,
        check: 'test -f ok.txt',
        check_resolved: 'command',
        ladder: [
          { model: 'haiku', effort: null },
          { model: null, effort: 'max' },
        ],
      });
      // The first build leaves the check red; the second makes it pass.
      const engine = mock_engine((call, index) => {
        if (call.role === 'critic') return approve_reply();
        return {
          content: 'built',
          cost_usd: 0.1,
          effect: () => {
            if (index > 0) writeFileSync(join(workspace, 'ok.txt'), 'ok');
          },
        };
      });
      const result = await run_volley(config, {
        renderer: silent_renderer(),
        engine,
        install_signal_handlers: false,
      });
      expect(result.status).toBe('success');
      const calls = engine.calls.filter((c) => c.role === 'builder').map((c) => c.opts);
      expect(calls.map((opts) => opts.model)).toEqual(['haiku', config.builder_model]);
      expect(calls[0]).not.toHaveProperty('effort');
      expect(calls[1]?.effort).toBe('max');
      expect(archived(workspace, 1)).toMatchObject({ rung: null, rung_model: 'haiku', climbed: null });
      expect(archived(workspace, 2)).toMatchObject({ rung: 'max', rung_model: null, climbed: 'check_failed' });
      expect(run_summary(workspace).comparison).toMatchObject({
        rungs: [null, 'max'],
        rung_models: ['haiku', null],
        ladder_flat: false,
      });
    } finally {
      cleanup();
    }
  });

  it('climbs by model on a provider that ignores effort, and the summary says it climbed', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = test_config({
        workspace,
        max_iterations: 2,
        builder_provider: 'lmstudio',
        builder_model: 'qwen3:32b',
        allow_unsandboxed_builder: true,
        critic_provider: 'lmstudio',
        critic_model: 'qwen3:8b',
        ladder: [
          { model: 'qwen3:8b', effort: 'low' },
          { model: 'qwen3:32b', effort: 'high' },
        ],
        critic_effort: 'high',
      });
      const { result, engine } = await rejected_then_approved(config, 1);
      expect(result.status).toBe('success');
      const builds = engine.calls.filter((c) => c.role === 'builder');
      expect(builds.map((c) => [c.opts.provider, c.opts.model])).toEqual([
        ['lmstudio', 'qwen3:8b'],
        ['lmstudio', 'qwen3:32b'],
      ]);
      expect(archived(workspace, 1)).toMatchObject({ rung_model: 'qwen3:8b', effort_ignored: true });
      expect(run_summary(workspace).comparison).toMatchObject({
        rung_models: ['qwen3:8b', 'qwen3:32b'],
        ladder_flat: false,
      });
    } finally {
      cleanup();
    }
  });

  it('reads the rung model back, so a resumed run climbs from the rung it reached', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = test_config({
        workspace,
        run_id: 'model-ladder-run',
        max_iterations: 5,
        ladder: [...MODEL_LADDER],
        critic_effort: 'xhigh',
      });
      // Two builds rejected; the third dies on SIGINT.
      const engine_1 = mock_engine((call, index) => {
        if (call.role === 'critic') return reject_reply('not yet');
        return index < 4 ? { content: 'a pass', cost_usd: 0.1 } : { content: '', error: new aborted_error('sigint') };
      });
      await expect(
        run_volley(config, { renderer: silent_renderer(), engine: engine_1, install_signal_handlers: false }),
      ).rejects.toThrow();
      expect(engine_1.calls.filter((c) => c.role === 'builder').map((c) => c.opts.model)).toEqual([
        'haiku',
        'sonnet',
        'opus',
      ]);

      const resume = load_resume_state(workspace, 'model-ladder-run');
      expect(resume.state).toMatchObject({ builds: 2, rung: 'high', rung_model: 'sonnet' });
      expect(resume.raw_config.ladder).toEqual(['haiku@high', 'sonnet@high', 'opus@high']);
      const resumed = resolve_config(resume.raw_config, {
        run_id: resume.run_id,
        started_at: resume.started_at,
        state_dir: null,
        env: {},
      });
      expect(resumed.ladder).toEqual(MODEL_LADDER);
      expect(resumed.critic_effort).toBe('xhigh');
      const engine_2 = mock_engine((call) =>
        call.role === 'builder' ? { content: 'fixed', cost_usd: 0.1 } : approve_reply(),
      );
      const result = await run_volley(
        resumed,
        { renderer: silent_renderer(), engine: engine_2, install_signal_handlers: false },
        resume.state,
      );
      expect(result.status).toBe('success');
      // Build 3 again, on the third rung, not back on the first.
      const build = engine_2.calls.find((c) => c.role === 'builder')?.opts;
      expect([build?.model, build?.effort]).toEqual(['opus', 'high']);
      expect(archived(workspace, 3)).toMatchObject({ builds: 3, rung_model: 'opus', climbed: 'critic_rejected' });
    } finally {
      cleanup();
    }
  });
});

describe('the calls a ladder leaves alone [C4 (claude-arm-unchanged)]', () => {
  it("with no ladder, sends the claude_cli builder today's call: its model, no effort, nothing added", async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = test_config({ workspace });
      const { result, engine } = await rejected_then_approved(config, 1);
      expect(result.status).toBe('success');
      const builds = engine.calls.filter((c) => c.role === 'builder');
      for (const { opts } of builds) {
        expect(opts.model).toBe(config.builder_model);
        expect(opts).not.toHaveProperty('effort');
        expect(Object.keys(opts).toSorted()).toEqual([
          'abort',
          'model',
          'on_chunk',
          'prompt',
          'provider',
          'provider_options',
          'system',
          'trajectory',
        ]);
      }
      for (const it of [1, 2].map((n) => archived(workspace, n))) {
        expect(it).toMatchObject({ rung: null, rung_model: null, climbed: null });
      }
      expect(run_summary(workspace).comparison).toMatchObject({
        rungs: [null, null],
        rung_models: [null, null],
        ladder_flat: true,
      });
    } finally {
      cleanup();
    }
  });

  it('with an effort-only --ladder, makes the very calls --effort-ladder makes', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const raw = { prompt: 'do it', workspace, criteria: 'it is done' };
      const ladder = resolve_config({ ...raw, ladder: ['low', 'high'] }, { env: {}, run_id: 'ladder', state_dir: null });
      const effort = resolve_config(
        { ...raw, effort_ladder: ['low', 'high'] },
        { env: {}, run_id: 'effort', state_dir: null },
      );
      const by_ladder = await rejected_then_approved(ladder, 2);
      const by_effort = await rejected_then_approved(effort, 2);
      expect(by_ladder.result.status).toBe('success');
      expect(by_ladder.engine.calls.map((c) => c.opts.effort)).toEqual(['low', 'high', 'high', 'high', 'high', 'high']);
      expect(wire(by_ladder.engine.calls)).toEqual(wire(by_effort.engine.calls));
      expect(by_ladder.rung_lines).toEqual(by_effort.rung_lines);
    } finally {
      cleanup();
    }
  });
});
