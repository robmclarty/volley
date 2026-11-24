/**
 * The review seat: one fresh, read-only session over a change, after the
 * build, for what running can't see (`research/specs/volley-spec-v4.md`,
 * part 5). It is a seat of its own, apart from the verifier, so that reading
 * the diff stays apart from running the product (D18 (review-own-seat) in
 * `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/`).
 * It takes the seats' provider, URL and effort, and their model unless
 * `--review-model` names one (D39 (verify-seat-flags)).
 *
 * It changes nothing (keyframes C1 (only-the-builder-changes-the-build)): it
 * reads a throwaway copy of the build, never the build, with read tools
 * alone. A `claude_cli` seat runs under its own permission list
 * (`REVIEW_ALLOWED_TOOLS`, `REVIEW_DISALLOWED_TOOLS`) in the session
 * directory of the engine it is handed, so the caller builds that engine on
 * the copy; every other seat gets volley's read tools, rooted at the copy.
 *
 * What it finds are leads, not verdicts, and none of them goes to a builder:
 * the harness keeps only a lead on a line the change added, and the outcome
 * carries them to the caller alone, which hands them to the verifier to
 * reproduce or records them (step 29). Nothing here writes to the build or
 * the run.
 */
import { model_call } from 'fascicle';
import type { Engine, GenerateOptions, GenerateResult, RunContext, Step, StreamChunk, Tool } from 'fascicle';
import { with_build_copy } from '../build_copy.js';
import type { CopyOptions, CopyOutcome } from '../build_copy.js';
import {
  lean_seat_call,
  REVIEW_ALLOWED_TOOLS,
  REVIEW_DISALLOWED_TOOLS,
  settings_args,
} from '../claude_cli_permissions.js';
import { seat_base_url } from '../engine.js';
import { prewarm_ollama_model } from '../prewarm.js';
import type { ContractItem, ResolvedConfig } from '../types.js';
import { read_only_tools } from '../workspace_tools.js';
import type { ToolSet } from '../workspace_tools.js';
import { compose_review_prompt, resolve_review_prompt } from './prompt.js';
import { introduced_lines, keep_introduced, review_schema } from './schema.js';
import type { DroppedLead, Lead, ReviewOutput } from './schema.js';

/** The seat's step budget on a tool-loop provider: reading around the diff,
 * then the leads. Its own constant, so a change to another seat's or
 * fascicle's default can't move it. */
const REVIEW_MAX_STEPS = 30;

/** The prefix of the seat's private directory, so a leftover says whose it
 * was. */
const COPY_PREFIX = 'volley-review-';

/** The model the review seat runs: `--review-model`, else the seats'. */
export function review_model(config: ResolvedConfig): string {
  return config.review_model ?? config.critic_model;
}

type ReviewStepDeps = {
  /** The engine the seat's call goes through. A `claude_cli` seat reads in
   * this engine's session directory, so the caller builds it on the copy. */
  engine: Engine;
  config: ResolvedConfig;
  /** The seat's copy of the build: its tools' root. Never the build. */
  copy_root: string;
  on_chunk: (chunk: StreamChunk) => void;
  /** Tools in place of volley's reads, as the critic takes them. A
   * `claude_cli` seat reads through the CLI's own and never takes these. */
  tools?: ReadonlyArray<Tool>;
  /** Which set `tools` is, so the system prompt names what the seat holds;
   * absent, volley's own. */
  tool_set?: ToolSet;
};

/** The seat's tool wiring for its provider: the CLI's read-only list, or
 * volley's read tools rooted at the copy. */
function review_tool_options(
  deps: ReviewStepDeps,
): Pick<GenerateOptions<ReviewOutput>, 'tools' | 'provider_options' | 'max_steps' | 'tool_error_policy'> {
  if (deps.config.critic_provider === 'claude_cli') {
    return {
      provider_options: {
        claude_cli: {
          allowed_tools: [...REVIEW_ALLOWED_TOOLS],
          extra_args: ['--disallowedTools', REVIEW_DISALLOWED_TOOLS, ...settings_args()],
        },
      },
    };
  }
  return {
    tools: deps.tools === undefined ? read_only_tools(deps.copy_root) : [...deps.tools],
    max_steps: REVIEW_MAX_STEPS,
    // A read that misses is the seat's to route around, not the run's end.
    tool_error_policy: 'feed_back',
  };
}

/** The review seat's model boundary: one session whose content is its leads
 * as given. */
type ReviewStep = Step<string, GenerateResult<ReviewOutput>>;

/** The seat's one call: its system prompt, its reads, the lead schema and
 * the seats' effort, in the lean session under `--lean-seats`. */
function make_review_step(deps: ReviewStepDeps): ReviewStep {
  const { config } = deps;
  return model_call(
    lean_seat_call('review', config.lean_seats, {
      engine: deps.engine,
      id: 'review',
      description: 'model call: one read-only session over the change, for leads on the lines it adds',
      provider: config.critic_provider,
      model: review_model(config),
      system: resolve_review_prompt(config.critic_provider, deps.tool_set),
      schema: review_schema,
      on_chunk: deps.on_chunk,
      ...(config.critic_effort !== null ? { effort: config.critic_effort } : {}),
      ...review_tool_options(deps),
    }),
  );
}

export type ReviewDeps = Omit<CopyOptions, 'prefix'> &
  Pick<ReviewStepDeps, 'config' | 'on_chunk' | 'tools' | 'tool_set'> & {
    /** An engine for a session in the seat's copy, and how to let it go. */
    engine_for: (copy_root: string) => { engine: Engine; dispose: () => Promise<void> };
  };

export type ReviewInput = {
  /** What the build is for, in the caller's words. */
  goal: string;
  /** The contract's items. */
  items: readonly ContractItem[];
  /** The change, as a unified diff from the run's baseline. */
  patch: string;
};

/** What the seat's session came to: the leads the harness kept, the ones it
 * dropped with why, and the call's result, for the caller to record its
 * usage, cost and timing. */
export type ReviewOutcome = { leads: Lead[]; dropped: DroppedLead[]; result: GenerateResult<ReviewOutput> };

/**
 * Run the review seat's session over a throwaway copy of `deps.build_root`
 * and hold its leads to the lines `input.patch` adds. A copy that can't be
 * made is a refusal, with no model call. A failure of the call itself
 * propagates as the engine threw it, after the copy and the session's engine
 * are gone.
 */
export async function run_review(
  deps: ReviewDeps,
  input: ReviewInput,
  ctx: RunContext,
): Promise<CopyOutcome<ReviewOutcome>> {
  const { config } = deps;
  // The cold-load guard every Ollama seat takes, on the seats' server.
  if (config.critic_provider === 'ollama') {
    await prewarm_ollama_model(seat_base_url('ollama', config.critic_url, process.env), review_model(config), ctx.abort);
  }
  const prompt = compose_review_prompt({ goal: input.goal, items: input.items, diff: input.patch });
  const ran = await with_build_copy({ ...deps, prefix: COPY_PREFIX }, async (copy) => {
    const { engine, dispose } = deps.engine_for(copy.root);
    try {
      return await ctx.call(make_review_step({ ...deps, engine, copy_root: copy.root }), prompt);
    } finally {
      await dispose();
    }
  });
  if (!ran.ok) return { ok: false, reason: `the review seat's copy was refused: ${ran.reason}` };
  const { kept, dropped } = keep_introduced(ran.value.content.leads, introduced_lines(input.patch));
  return { ok: true, value: { leads: kept, dropped, result: ran.value } };
}
