/**
 * The flow of `./flow.ts` built for drawing, not running. `pnpm diagram` hands
 * this module to fascicle's `fascicle-diagram`, and `test/unit/flow_diagram.test.ts`
 * holds the `flow.ts` header and the README's copy to what it draws. The engine
 * is a stub that is never called, and the config is resolved from placeholders
 * with an empty environment, so drawing needs no credentials, no runtime, and
 * nothing from the caller's shell.
 */
import { make_stub_engine } from 'fascicle/testing';
import type { Step } from 'fascicle';
import { resolve_config } from './config.js';
import { build_flow, build_full_flow } from './flow.js';
import type { LoopOutcome } from './flow.js';
import { create_renderer } from './render/renderer.js';
import type { ResolvedConfig, RunInput } from './types.js';

/** The run's flow, as `volley run` builds it with no new flag. */
export function flow(): Step<RunInput, LoopOutcome> {
  const config = resolve_config(
    { prompt: 'draw the flow', workspace: '.', criteria: 'none' },
    { env: {} },
  );
  const renderer = create_renderer({
    mode: 'quiet',
    show_thinking: false,
    color: false,
    max_cost_usd: null,
    write: () => {},
  });
  const engine = make_stub_engine([]);
  return build_flow(
    {
      seats: { builder: { engine }, critic: { engine } },
      config,
      renderer,
      bash_executor: null,
      baseline: null,
    },
    null,
  );
}

/** The full run's flow, as `volley run --verify always` builds it: the
 * contract seat, the red-first tests, then the round loop with the verifier
 * after the hidden tests and no critic. */
export function full_flow(): Step<RunInput, LoopOutcome> {
  // Resolving a full run checks its state root on disk, which drawing never
  // needs, so the run's config is resolved and set to what a full run's
  // resolves to: verify always, with no critic.
  const config: ResolvedConfig = {
    ...resolve_config({ prompt: 'draw the full run', workspace: '.', criteria: 'none' }, { env: {} }),
    verify: 'always',
    critic_preset: 'none',
  };
  const renderer = create_renderer({
    mode: 'quiet',
    show_thinking: false,
    color: false,
    max_cost_usd: null,
    write: () => {},
  });
  const engine = make_stub_engine([]);
  return build_full_flow(
    {
      seats: { builder: { engine }, critic: { engine }, verifier: { engine } },
      config,
      renderer,
      bash_executor: null,
      baseline: null,
      seed_engine: () => ({ engine, dispose: async () => {} }),
    },
    null,
  );
}
