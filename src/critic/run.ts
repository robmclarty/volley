/**
 * Critic invocation: a read-only session (`claude_cli`, or a local or
 * `openrouter` model with volley's read tools) returning a schema-validated
 * structured verdict. The
 * harness — not the critic — writes the run's `feedback.md` and `verdict`.
 *
 * The critic prefilter (`--critic-prefilter`) is a second seat of this kind:
 * the seat-tournament spec's cheap first judge after a green check, which
 * sends work back without paying the critic when it can. It goes through the
 * same calls, tools, permission list, prompt, schema and degradation ladder,
 * on its own model and effort, so `CriticSeatKind` is how a call here tells
 * the two apart.
 */
import { z } from 'zod';
import { model_call } from 'fascicle';
import type {
  Engine,
  FallbackOutcome,
  GenerateOptions,
  GenerateResult,
  RetryOutcome,
  RunContext,
  Step,
  StreamChunk,
  Tool,
} from 'fascicle';
import {
  CRITIC_ALLOWED_TOOLS,
  CRITIC_DISALLOWED_TOOLS,
  lean_seat_call,
  settings_args,
} from '../claude_cli_permissions.js';
import { ignores_effort } from '../config.js';
import { accumulate } from '../cost.js';
import { seat_base_url } from '../engine.js';
import { prewarm_ollama_model } from '../prewarm.js';
import { error_kind, phase_error } from '../types.js';
import type { CauseKind, DegradeCause, EffortRung, LoopState, PhaseRecord, ResolvedConfig } from '../types.js';
import type { ToolSet } from '../workspace_tools.js';
import { build_root } from '../worktree.js';
import { compose_critic_prompt, resolve_critic_prompt } from './prompt.js';
import { read_only_tools, workspace_inventory } from './tools.js';

/** A critic that holds tools isn't constrain-decoded, so nothing stops it
 * answering null for the feedback or the unmet list, as GLM did on approving.
 * Both fields allow null and read it as empty, so that answer is a verdict
 * rather than a schema failure that ends the run. fascicle sends the schema's
 * input side, so the model sees each field as its type or null, still
 * required; `.describe()` comes last so the description stays on the field. */
export const verdict_schema = z.object({
  verdict: z.enum(['approved', 'changes_requested']),
  feedback: z
    .string()
    .nullable()
    .transform((feedback) => feedback ?? '')
    .describe(
      'Free-form markdown for the builder. Concrete and actionable. ' +
        'Will be passed verbatim into the next iteration.',
    ),
  unmet_criteria: z
    .array(z.string())
    .nullable()
    .transform((unmet) => unmet ?? [])
    .describe(
      'The specific acceptance criteria judged unmet, verbatim. Empty when approved.',
    ),
  // Optional, unlike the rest: only a run with a tester has a test to judge.
  test_findings: z
    .array(z.string())
    .nullable()
    .optional()
    .describe(
      "Problems with the tester's test, one per entry: a criterion it leaves out, or an " +
        'assertion a wrong implementation would pass. Empty or omitted when no tester ' +
        'ran or its test is sound.',
    ),
});

export type VerdictOutput = z.infer<typeof verdict_schema>;

/** Which read-only judge a call is for: the critic, or the prefilter that
 * judges before it (`--critic-prefilter`). Both take the critic's provider,
 * URL, tools, permission list, prompt and schema; only the model and effort
 * differ. */
export type CriticSeatKind = 'critic' | 'prefilter';

/** The model a judge of `seat`'s kind runs: the prefilter's own, else the
 * critic's. */
export function critic_seat_model(config: ResolvedConfig, seat: CriticSeatKind): string {
  return seat === 'prefilter' && config.critic_prefilter !== null
    ? config.critic_prefilter.model
    : config.critic_model;
}

/** The effort a judge of `seat`'s kind runs at, or null to pass none: the
 * prefilter's own, which is never the critic's, else `critic_effort`. */
function critic_seat_effort(config: ResolvedConfig, seat: CriticSeatKind): EffortRung | null {
  return seat === 'prefilter' ? (config.critic_prefilter?.effort ?? null) : config.critic_effort;
}

export type CriticDeps = {
  engine: Engine;
  config: ResolvedConfig;
  /** Which judge this is; absent, the critic. */
  seat?: CriticSeatKind;
  on_chunk: (chunk: StreamChunk) => void;
  /** Tools to hand the critic's tool-bearing call in place of volley's reads;
   * absent, it gets those. A `claude_cli` critic reads through the CLI's own
   * tools and never takes these. The critic takes no approval handler, since
   * nothing it reads with should ever ask. */
  tools?: ReadonlyArray<Tool>;
  /** Which set `tools` is, so the harness append names the reads the critic
   * holds; absent, volley's own. */
  tool_set?: ToolSet;
};

/** Read-only tool wiring per provider. The claude_cli critic is confined at
 * the CLI permission layer (allowlist + explicit disallow, and the settings
 * blocks that keep its reads in the build root); every other critic,
 * local or `openrouter`, gets volley's own workspace-scoped read-only tools (or
 * the set the caller injected in their place) and no write path at all.
 *
 * The providers also enforce `verdict_schema` by different paths, the first
 * two verified live. The claude_cli critic compiles the schema for
 * `claude --json-schema`; that only works because fascicle 0.14.0's
 * `compile_schema` strips the top-level `$schema`/`$id` that zod v4 stamps (the
 * CLI rejects them) — `live_smoke` asserts a structured verdict comes back, so a
 * future fascicle regression there fails loudly rather than silently. The local
 * (ollama/lmstudio) critic instead gets Ollama **constrained decode** —
 * fascicle's ai_sdk default whenever a `schema` is passed — so the verdict is
 * structurally guaranteed at decode time, with no prompt-parse-repair;
 * `live_local_builder` exercises that path. Unchanged in v3: on ai_sdk
 * constrained decode needs no wiring, and under the deferred native flip it
 * would move to `provider_options.ollama.format` (parked). An `openrouter`
 * critic rides fascicle's native OpenAI-compatible core, which has no
 * constrained decode: the schema travels in the prompt, and the reply is parsed
 * and repaired. */
function critic_tool_options(
  config: ResolvedConfig,
  tools?: ReadonlyArray<Tool>,
): Pick<GenerateOptions<VerdictOutput>, 'tools' | 'provider_options' | 'max_steps'> {
  if (config.critic_provider === 'claude_cli') {
    return {
      provider_options: {
        claude_cli: {
          allowed_tools: [...CRITIC_ALLOWED_TOOLS],
          extra_args: ['--disallowedTools', CRITIC_DISALLOWED_TOOLS, ...settings_args()],
        },
      },
    };
  }
  // Read the builder's actual output: under `--worktree` that lives in
  // the worktree, so the local critic's read tools resolve through the same
  // re-pointed containment root as the builder's writes.
  return {
    tools:
      tools === undefined
        ? read_only_tools(build_root(config.workspace, config.worktree))
        : [...tools],
    max_steps: CRITIC_MAX_STEPS,
  };
}

/** The local critic's step budget for its tool-bearing call: reads plus the
 * verdict. Set explicitly rather than inherited from fascicle's engine default
 * (also 10), so a change to that default can't move it silently. */
export const CRITIC_MAX_STEPS = 10;

/** Degradation ladder rung 1: how many times a local critic's call
 * is retried on a provider stream death before the ladder moves on. Capped at
 * one — the qwen3.6/Ollama tool-XML parser death is stochastic, so a same-call
 * retry often passes; past one attempt the failure is not transient and the
 * tool-less fallback must take over. */
export const MAX_CRITIC_RETRIES = 1;

/** Is this critic failure the transient provider stream death the ladder
 * retries? Every provider but `claude_cli` (that path is proven and its
 * retries cost real money), and fascicle's typed `provider_error` only (no
 * message string-matching). A user abort never gets here: `retry` and
 * `fallback` pass control-flow signals through untouched, and `retry` checks the
 * signal before every attempt, so an abort stays exit-130. */
function is_retryable_critic_error(config: ResolvedConfig, err: unknown): boolean {
  if (config.critic_provider === 'claude_cli') return false;
  return error_kind(err) === 'provider_error';
}

/** Did a schema call end without a verdict because the tool loop ran out —
 * its step budget spent, or its last turn a tool call — rather than because
 * the response was cut off or blocked? fascicle throws
 * `incomplete_generation_error` for every such finish; only these two are
 * fixed by taking the tools away. Matched on `kind` and `finish_reason`. */
function is_step_exhaustion(err: unknown): boolean {
  if (error_kind(err) !== 'incomplete_generation_error') return false;
  const finish = (err as { finish_reason?: unknown }).finish_reason;
  return finish === 'max_steps' || finish === 'tool_calls';
}

/** Does this failure send a local critic to the tool-less rung? A stream death
 * the retry rung gave up on, or step exhaustion, which no retry would fix. A
 * `length` or `content_filter` finish is neither, and stays fatal. */
function is_degradable_critic_error(config: ResolvedConfig, err: unknown): boolean {
  if (config.critic_provider === 'claude_cli') return false;
  return error_kind(err) === 'provider_error' || is_step_exhaustion(err);
}

/** fascicle's `provider_error.cause_kind` is `... | undefined`; fold the
 * missing case into `'unknown'` so a recorded retry always names a cause. */
function retry_cause_kind_of(err: unknown): CauseKind {
  const cause = (err as { cause_kind?: unknown }).cause_kind;
  return cause === 'provider_5xx' || cause === 'network' ? cause : 'unknown';
}

/** Bookkeeping stamped onto a critic record by the degradation ladder: how many
 * tool-bearing retries preceded this verdict, the last retry's cause, and — on the
 * tool-less rung — the `critic_degraded` mark. */
type LadderMark = {
  retries: number;
  retry_cause_kind: CauseKind | undefined;
  critic_degraded?: boolean;
  degrade_cause?: DegradeCause;
};

/** The critic's findings about the tester's test, for its record, when it
 * named any. */
function test_findings_of(verdict: VerdictOutput): { test_findings?: string[] } {
  const findings = verdict.test_findings ?? [];
  return findings.length > 0 ? { test_findings: findings } : {};
}

/** The ladder bookkeeping a judge's record carries, critic or prefilter. */
function stamp_mark(
  record: PhaseRecord | null,
  mark: LadderMark,
  verdict: VerdictOutput,
): PhaseRecord | null {
  if (record === null) return null;
  return {
    ...record,
    retries: mark.retries,
    ...(mark.retry_cause_kind !== undefined ? { retry_cause_kind: mark.retry_cause_kind } : {}),
    ...(mark.critic_degraded === true ? { critic_degraded: true } : {}),
    ...(mark.degrade_cause !== undefined ? { degrade_cause: mark.degrade_cause } : {}),
    ...test_findings_of(verdict),
  };
}

/** Fold a successful critic `generate` result into loop state, stamping the
 * ladder bookkeeping onto the critic record. Shared by the tool-bearing path and
 * the tool-less fallback so both shape the record identically (the fallback just
 * adds `critic_degraded: true`). */
function finalize_critic(
  state: LoopState,
  result: GenerateResult<VerdictOutput>,
  model: string,
  mark: LadderMark,
  duration_ms: number,
): LoopState {
  const next = accumulate(state, 'critic', result, model, duration_ms);
  return {
    ...next,
    critic: stamp_mark(next.critic, mark, result.content),
    verdict: result.content.verdict,
    feedback: result.content.feedback,
    unmet_criteria: result.content.unmet_criteria,
  };
}

/** Fold a prefilter's result into loop state. Its record carries its verdict
 * and the ladder's marks as the critic's does. A rejection is the iteration's
 * verdict, feedback and unmet criteria, which the next build hears as a
 * critic's; an approval sets none of them, so only the critic after it can
 * approve the run. */
function finalize_prefilter(
  state: LoopState,
  result: GenerateResult<VerdictOutput>,
  model: string,
  mark: LadderMark,
  duration_ms: number,
): LoopState {
  const next = accumulate(state, 'prefilter', result, model, duration_ms);
  const record = stamp_mark(next.prefilter, mark, result.content);
  const prefilter = record === null ? null : { ...record, verdict: result.content.verdict };
  if (result.content.verdict === 'approved') return { ...next, prefilter };
  return {
    ...next,
    prefilter,
    verdict: result.content.verdict,
    feedback: result.content.feedback,
    unmet_criteria: result.content.unmet_criteria,
  };
}

/** The tool-less fallback's prompt: the normal critic prompt plus a notice that
 * read tools are gone this pass and a paths+sizes workspace inventory, so
 * the critic still judges from the criteria, the raw check artifacts already in
 * the prompt, and the file layout — grounded, just shallower. */
export function toolless_critic_prompt(config: ResolvedConfig, tool_prompt: string): string {
  return [
    tool_prompt,
    '',
    'NOTE: file-read tools are unavailable for this review. Judge from the',
    'acceptance criteria, the deterministic check output above, and the workspace',
    'file inventory below (paths and sizes only — file contents are not shown).',
    '',
    'WORKSPACE FILE INVENTORY',
    '------------------------',
    workspace_inventory(build_root(config.workspace, config.worktree)),
  ].join('\n');
}

/** What the critic arm answers with: the call that produced the verdict, and
 * how the ladder reached it. */
export type CriticAnswer = {
  result: GenerateResult<VerdictOutput>;
  mark: LadderMark;
};

/** The critic's model boundary: the whole degradation ladder behind one step
 * (composed in `../flow.ts`). */
export type CriticStep = Step<string, CriticAnswer>;

/** One critic call returning the validated verdict in its `GenerateResult`. */
export type CriticCall = Step<string, GenerateResult<VerdictOutput>>;

/** What both of the critic's calls share, its effort included when one is set
 * (`critic_effort`); unset, no effort is passed, as before there was one. A
 * prefilter's calls are the same but for its own model and effort. */
function critic_call_config(deps: CriticDeps) {
  const { config } = deps;
  const seat = deps.seat ?? 'critic';
  const effort = critic_seat_effort(config, seat);
  return {
    engine: deps.engine,
    provider: config.critic_provider,
    model: critic_seat_model(config, seat),
    system: resolve_critic_prompt(config, deps.tool_set),
    schema: verdict_schema,
    on_chunk: deps.on_chunk,
    ...(effort !== null ? { effort } : {}),
  };
}

/** Rung 1's leaf: the critic with its read tools (or the CLI's read-only
 * allowlist). A prefilter's is `prefilter_tools`, under the same tools and
 * list. Under `--lean-seats` either runs in the lean session of its own seat
 * kind. */
export function make_critic_tools_step(deps: CriticDeps): CriticCall {
  return model_call(
    lean_seat_call(deps.seat ?? 'critic', deps.config.lean_seats, {
      ...critic_call_config(deps),
      id: `${deps.seat ?? 'critic'}_tools`,
      description: 'model call with read-only workspace tools',
      ...critic_tool_options(deps.config, deps.tools),
    }),
  );
}

/** Rung 2's leaf: the same critic with no tools at all, so nothing enters
 * Ollama's broken tool parser; constrained decode (`schema`) still guarantees
 * the verdict. A prefilter's is `prefilter_toolless`. */
export function make_critic_toolless_step(deps: CriticDeps): CriticCall {
  return model_call({
    ...critic_call_config(deps),
    id: `${deps.seat ?? 'critic'}_toolless`,
    description: 'model call judging from the check output and a file list',
  });
}

/** What the retry rung knew about the error that ended it: the attempt it
 * died on, and the cause of the stream death it last retried. fascicle's
 * `retry` rethrows that error untouched, so the fallback's projection looks it
 * up here to count the retries behind a degraded verdict. */
type LadderTrace = { attempt: number; retried_cause: CauseKind | undefined };

const ladder_traces = new WeakMap<object, LadderTrace>();

/** The ladder's retry predicate for this run's critic provider: stream deaths
 * only. It also traces every failure it sees, so a degraded verdict can say how
 * many retries preceded it and why. A first attempt starts a fresh critique, so
 * it forgets the last one's retries. */
export function critic_retryable(
  config: ResolvedConfig,
): (err: unknown, attempt: number) => boolean {
  let retried_cause: CauseKind | undefined;
  return (err, attempt) => {
    if (attempt === 1) retried_cause = undefined;
    if (typeof err === 'object' && err !== null) {
      ladder_traces.set(err, { attempt, retried_cause });
    }
    const retryable = is_retryable_critic_error(config, err);
    if (retryable) retried_cause = retry_cause_kind_of(err);
    return retryable;
  };
}

/** The ladder's fallback predicate: a stream death the retry rung gave up on,
 * or step exhaustion, which it never retries. */
export function critic_degradable(config: ResolvedConfig): (err: unknown) => boolean {
  return (err) => is_degradable_critic_error(config, err);
}

/** Rung 1's projection: a verdict the tool-bearing critic produced, marked with
 * how many stream deaths it took and the last one's cause. */
export function with_retries(outcome: RetryOutcome<GenerateResult<VerdictOutput>>): CriticAnswer {
  const last = outcome.errors.at(-1);
  return {
    result: outcome.value,
    mark: {
      retries: outcome.attempts - 1,
      retry_cause_kind: last === undefined ? undefined : retry_cause_kind_of(last),
    },
  };
}

/** Rung 2's answer, marked degraded so it never passes silently as a full
 * critique. Why it degraded, and the retries before it, are the ladder's to
 * stamp (`with_fallback_cause`), since the tool-less call can't see them. */
export function as_degraded(result: GenerateResult<VerdictOutput>): CriticAnswer {
  return {
    result,
    mark: { retries: 0, retry_cause_kind: undefined, critic_degraded: true },
  };
}

/** The ladder's projection: the tool-less backup cannot see why it ran, so the
 * mark comes from the error that sent it there.
 *
 * - A stream death the retry rung gave up on: every retry was spent, and the
 *   cause is that error's own.
 * - Step exhaustion, never retried: the retries are the stream deaths before
 *   it, usually none, and the cause is the last of those.
 *
 * An error the retry rung never traced reads as one that spent every retry. */
export function with_fallback_cause(outcome: FallbackOutcome<CriticAnswer>): CriticAnswer {
  if (outcome.source === 'primary') return outcome.value;
  const err = outcome.primary_error;
  const trace =
    typeof err === 'object' && err !== null ? ladder_traces.get(err) : undefined;
  const retries = trace === undefined ? MAX_CRITIC_RETRIES : trace.attempt - 1;
  const exhausted = is_step_exhaustion(err);
  const retry_cause_kind = exhausted ? trace?.retried_cause : retry_cause_kind_of(err);
  return {
    ...outcome.value,
    mark: {
      ...outcome.value.mark,
      retries,
      retry_cause_kind,
      degrade_cause: exhausted ? 'step_exhaustion' : 'stream_error',
    },
  };
}

/** What the `--dry-run` canary learned about the critic seat:
 * `ok` — the tool-bearing call came back; `degraded` — the tool-bearing
 * call died on a provider stream error or ran out of steps, but a tool-less
 * pass survived, so a real run will likely finish via the fallback ladder
 * (`critic_degraded`);
 * `failed` — even the tool-less pass died, so the combo would fail a real run
 * degraded or not. */
export type CanaryOutcome =
  | { outcome: 'ok' }
  | { outcome: 'degraded'; detail: string }
  | { outcome: 'failed'; detail: string };

/** The canary must *elicit a real tool call*: the qwen3.6 death happens at
 * tool-markup emission inside Ollama's server-side parser, so a call that never
 * invokes a tool could not fail and would prove nothing. The target path need
 * not exist — a tool error is fed back and the model answers anyway; entering
 * the parser is the test. No token cap: the budget is behavioral (one tool call,
 * then an immediate one-word verdict), because a hard `max_tokens` could
 * truncate a thinking model mid-verdict and report `failed` for a combo that
 * works. A model that skips the tool and just answers passes stochastically —
 * acceptable: the canary is early warning, the ladder is the guarantee. */
const CANARY_PROMPT = [
  'CANARY CHECK — a tiny wiring probe, not a real review.',
  'First, call the read_file tool on the path "package.json".',
  'Whatever the tool returns (content or an error), immediately answer with',
  'verdict "approved", feedback exactly "canary", and empty unmet_criteria.',
].join('\n');

/** The canary's tool-less rung: same schema-constrained call, no tool ask. */
const CANARY_TOOLLESS_PROMPT = [
  'CANARY CHECK — a tiny wiring probe, not a real review.',
  'Answer with verdict "approved", feedback exactly "canary", and empty',
  'unmet_criteria.',
].join('\n');

function canary_detail(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * The `--dry-run` critic-seat canary: one tiny generate through the *real*
 * production tool wiring (`critic_tool_options`) and `verdict_schema`, $0 on a
 * local model. The caller (preflight) gates it to local critics only —
 * `claude_cli` is proven, and its calls and `openrouter`'s cost real money.
 *
 * A tool-bearing death is classified by the same discriminant as the run-time
 * ladder's fallback (a typed `provider_error`, or step exhaustion), then probed
 * tool-less exactly as rung 2 would run, so the canary *predicts the ladder*
 * instead of guessing:
 * tool-less survives → `degraded` (warn — the combo completes a real run,
 * marked); tool-less dies too → `failed` (the endpoint-down / model-missing
 * class that earns exit 5 because not even degradation would save it).
 */
export async function critic_canary(
  engine: Engine,
  config: ResolvedConfig,
  env: Record<string, string | undefined> = process.env,
  seat: CriticSeatKind = 'critic',
): Promise<CanaryOutcome> {
  const model = critic_seat_model(config, seat);
  // Same cold-load guard as the real critic phase: without it a disk-cold model
  // would die on the first-byte timeout and the canary would cry wolf.
  if (config.critic_provider === 'ollama') {
    await prewarm_ollama_model(seat_base_url('ollama', config.critic_url, env), model);
  }
  const base: Omit<GenerateOptions<VerdictOutput>, 'prompt' | 'tools' | 'provider_options'> = {
    provider: config.critic_provider,
    model,
    system: resolve_critic_prompt(config),
    schema: verdict_schema,
  };
  try {
    await engine.generate({
      ...base,
      prompt: CANARY_PROMPT,
      ...critic_tool_options(config),
    });
    return { outcome: 'ok' };
  } catch (err) {
    if (!is_degradable_critic_error(config, err)) {
      return { outcome: 'failed', detail: canary_detail(err) };
    }
    const tool_death = canary_detail(err);
    try {
      await engine.generate({ ...base, prompt: CANARY_TOOLLESS_PROMPT });
      return { outcome: 'degraded', detail: tool_death };
    } catch (fallback_err) {
      return { outcome: 'failed', detail: canary_detail(fallback_err) };
    }
  }
}

export type CriticRunDeps = {
  critic: CriticStep;
  config: ResolvedConfig;
  /** Which judge `critic` is; absent, the critic. A prefilter's call folds
   * into the state as `prefilter`, and fails as a phase of its own. */
  seat?: CriticSeatKind;
};

export async function run_critic(
  deps: CriticRunDeps,
  state: LoopState,
  ctx: RunContext,
): Promise<LoopState> {
  const { config } = deps;
  const seat = deps.seat ?? 'critic';
  const model = critic_seat_model(config, seat);
  if (state.check === null) {
    throw phase_error(seat, state.iteration, new Error('check phase did not run'));
  }
  const check = state.check;
  try {
    // Same cold-load guard as the builder: pre-load an Ollama critic model on
    // the critic seat's own server so a cold multi-GB load doesn't blow the real
    // call's first-byte timeout. Best-effort; when both seats share a server and
    // a model, the builder's warm-up already loaded it and this returns at once.
    if (config.critic_provider === 'ollama') {
      await prewarm_ollama_model(
        seat_base_url('ollama', config.critic_url, process.env),
        model,
        ctx.abort,
      );
    }
    const prompt = compose_critic_prompt({
      criteria: config.criteria,
      iteration: state.iteration,
      check,
      changes: state.changes,
      tester_paths: Object.keys(state.tester_hashes).toSorted(),
    });
    // The phase's duration spans every rung that ran, not just the call that
    // answered: a retried or degraded verdict took that long to get, and no one
    // result's `timing` covers the attempts before it.
    const started = Date.now();
    const { result, mark } = await ctx.call(deps.critic, prompt);
    const finalize = seat === 'prefilter' ? finalize_prefilter : finalize_critic;
    const critiqued = finalize(state, result, model, mark, Date.now() - started);
    // A critic effort its provider drops (ollama, lmstudio) is said on the record.
    if (critic_seat_effort(config, seat) === null || !ignores_effort(config.critic_provider)) return critiqued;
    const record = critiqued[seat];
    return record === null ? critiqued : { ...critiqued, [seat]: { ...record, effort_ignored: true } };
  } catch (err) {
    throw phase_error(seat, state.iteration, err);
  }
}
