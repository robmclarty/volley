/**
 * runciter's run protocol, `runciter.run/1` (runciter's spec §5.4), as volley
 * speaks it: the `RunInput` runciter writes on a run child's stdin, the
 * `RunOutput` the child writes on its stdout, and the two mappings between them
 * and a volley run.
 *
 * runciter used to reach volley only through a `volley` kind in its own repo,
 * which pinned volley's version range, read its `summary.json`, and broke each
 * time volley moved (move 1's Frame). With the protocol spoken here, runciter's
 * `process` kind runs volley with no adapter. The schemas are volley's own copy,
 * transcribed field for field from runciter's `src/protocol/`, with no
 * dependency on runciter (D10): a builder shouldn't need its host to build, and
 * runciter's conformance test is what checks the two copies agree.
 *
 * The mappings follow what runciter's `volley` kind did, so a task runs the
 * same either way: the prompt is the pre-prompt, the body and then
 * `context.md`, which carries the task and its feedback (D24); the check is the stage's verify, as
 * runciter's own verify reads it (D25); and the state goes in the run directory,
 * never the workspace runciter diffs (D26).
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import {
  EXIT_CHECK_ERROR,
  EXIT_CRITIC_ERROR,
  EXIT_INTERRUPTED,
  exit_code_for_error,
  exit_code_for_status,
} from '../exit_codes.js';
import { evidence_text, format_attention } from '../attention.js';
import type { AttentionReason } from '../attention.js';
import { items_from_lines } from '../contract/index.js';
import { format_item } from '../render/index.js';
import type { RunSummary } from '../summary.js';
import { config_error } from '../types.js';
import type { ContractItem, NeedsPersonReason, RunStatus, VerifySummary, VolleyConfig } from '../types.js';

/** The protocol's name and version; every `RunInput` and `RunOutput` carries
 * it. */
export const RUN_PROTOCOL = 'runciter.run/1';

/** The fail reasons a runner may report (runciter's `RUNNER_FAIL_REASONS`,
 * ten as of runciter 0.5.1). runciter assigns the rest of its vocabulary
 * itself. An older runciter refuses the last two as a `protocol_error`. */
const RUNNER_FAIL_REASONS = [
  'not_passed',
  'iterations_exhausted',
  'builder_error',
  'check_error',
  'critic_error',
  'gate_edit_blocked',
  'interrupted',
  'cost_cap',
  'needs_person',
  'seed_red',
] as const;

export type RunnerFailReason = (typeof RUNNER_FAIL_REASONS)[number];

/** How a run child executes, as runciter names it (§5.5). */
const RUNNER_KINDS = ['process', 'module', 'prompt', 'volley', 'acp', 'cli', 'command', 'noop'] as const;

/** The most a `RunOutput`'s summary and detail may hold. */
export const SUMMARY_MAX_CHARS = 4000;
const DETAIL_MAX_CHARS = 4000;

/** A lesson's statement, as runciter records it. */
const STATEMENT_MAX_CHARS = 1000;

/** How long an attention entry's kind, and its place and fact, may be
 * (runciter 0.5.1's decision 146). The list itself has no cap on the wire:
 * runciter keeps the first 20 and notes the rest (its decision 148). */
export const ATTENTION_KIND_MAX_CHARS = 64;
export const ATTENTION_TEXT_MAX_CHARS = 500;

const id = z.string().min(1);
const path = z.string().min(1);
const gate = z.enum(['auto', 'human']);
const workspace_kind = z.enum(['scratch', 'worktree']);

/** `RunInput` (§5.4). A key this schema doesn't know is dropped, not refused,
 * so volley keeps working against a newer runciter. */
export const run_input_schema = z.object({
  protocol: z.literal(RUN_PROTOCOL),
  run_id: id,
  task: z.object({
    id,
    title: z.string(),
    body: z.string(),
    criteria: z.string(),
    labels: z.array(z.string()),
    priority: z.number().int(),
    repo_path: z.string().nullable(),
  }),
  pipeline: z.object({ id, hash: id }),
  /** `verify` is `none`, `auto`, or a shell command. */
  stage: z.object({
    id,
    label: z.string(),
    gate,
    workspace: workspace_kind,
    verify: z.string(),
  }),
  /** `config` is the agent's normalized frontmatter, and `prompt` its body. */
  agent: z.object({
    id,
    hash: id,
    runner: z.enum(RUNNER_KINDS),
    config: z.record(z.string(), z.unknown()),
    prompt: z.string(),
    pre_prompt: z.string().optional(),
  }),
  /** `path` is the child's cwd, and writable. The branch fields are set for
   * worktrees only. */
  workspace: z.object({
    kind: workspace_kind,
    path,
    branch: z.string().nullable(),
    base_branch: z.string().nullable(),
    base_commit: z.string().nullable(),
  }),
  /** Writable; artifacts go in `<run_dir>/artifacts/`. */
  run_dir: path,
  context: z.object({ markdown_path: path, pack_path: path }),
  /** The context pack's feedback section, also inlined in `context.md`. */
  feedback: z.string().nullable(),
  budget: z.object({
    max_cost_usd: z.number().positive().nullable(),
    timeout_ms: z.number().positive(),
  }),
});

export type RunciterRunInput = z.output<typeof run_input_schema>;

const text = z.string().min(1);

const artifact_schema = z.strictObject({
  name: text,
  path: text,
  media_type: text.optional(),
  title: z.string().optional(),
});

export type RunArtifact = z.output<typeof artifact_schema>;

/** Something the run says a person should look at: the kind of thing in the
 * runner's own word, where it is, and the fact. Strict, each string non-empty
 * and within its cap, as runciter holds it; one string over its cap refuses
 * the whole output there. */
const attention_entry_schema = z.strictObject({
  kind: text.max(ATTENTION_KIND_MAX_CHARS),
  where: text.max(ATTENTION_TEXT_MAX_CHARS),
  fact: text.max(ATTENTION_TEXT_MAX_CHARS),
});

export type RunAttention = z.output<typeof attention_entry_schema>;

/** `RunOutput` (§5.4). Strict: a misspelled or unknown key is runciter's
 * `protocol_error`, so a field is never silently lost. */
export const run_output_schema = z
  .strictObject({
    protocol: z.literal(RUN_PROTOCOL),
    status: z.enum(['passed', 'failed']),
    summary: text.max(SUMMARY_MAX_CHARS),
    /** Required when failed. */
    fail_reason: z.enum(RUNNER_FAIL_REASONS).optional(),
    detail: z.string().max(DETAIL_MAX_CHARS).optional(),
    /** Each path relative to `<run_dir>/artifacts`. */
    artifacts: z.array(artifact_schema).optional(),
    proposed: z
      .strictObject({
        title: z.string().optional(),
        body: z.string().optional(),
        criteria: z.string().optional(),
        labels: z.array(z.string()).optional(),
      })
      .optional(),
    follow_ups: z
      .array(
        z.strictObject({
          title: text,
          body: z.string().optional(),
          labels: z.array(z.string()).optional(),
        }),
      )
      .optional(),
    lessons: z
      .array(
        z.strictObject({
          statement: text.max(STATEMENT_MAX_CHARS),
          scope: z
            .strictObject({
              stage: z.string().optional(),
              agent: z.string().optional(),
              labels: z.array(z.string()).optional(),
            })
            .optional(),
        }),
      )
      .optional(),
    usage: z
      .strictObject({
        cost_usd: z.number().nonnegative().optional(),
        cost_source: z.enum(['reported', 'estimated']).optional(),
        input_tokens: z.number().int().nonnegative().optional(),
        output_tokens: z.number().int().nonnegative().optional(),
      })
      .optional(),
    /** What a person should look at, on a pass or a failure. A passed run
     * that carries any is held at an `auto` gate. */
    attention: z.array(attention_entry_schema).optional(),
    /** The agent's session id; runciter stores it and doesn't use it yet. */
    session_ref: z.string().optional(),
    /** Runner-specific; runciter stores it verbatim in `data.json`. */
    data: z.unknown().optional(),
  })
  .refine((output) => output.status === 'passed' || output.fail_reason !== undefined, {
    message: 'is required when status is failed',
    path: ['fail_reason'],
  });

export type RunciterRunOutput = z.output<typeof run_output_schema>;

/** What the agent's argv set, as `VolleyConfig` names it, with `--run-id`
 * beside it. Its `check`, `state_dir` and `run_id` win over what the input
 * would give; everything else it sets passes through. */
export type ProtocolFlags = Partial<VolleyConfig> & { run_id?: string };

/** Where protocol mode keeps the run's state under the run directory: volley
 * makes `<run_dir>/volley/<run_id>/` of it, outside the workspace (D26). */
const STATE_ROOT = 'volley';

/** The critic's last feedback, as an artifact in `<run_dir>/artifacts/` (D26). */
export const CRITIC_FEEDBACK_ARTIFACT: RunArtifact = {
  name: 'critic-feedback.md',
  path: 'critic-feedback.md',
  media_type: 'text/markdown',
  title: 'Critic feedback',
};

function is_record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Whether a `package.json`'s text declares a `check` script. Text that isn't
 * a JSON object declares none. */
function has_check_script(package_json: string | null): boolean {
  if (package_json === null) return false;
  try {
    const parsed: unknown = JSON.parse(package_json);
    return is_record(parsed) && is_record(parsed['scripts']) && typeof parsed['scripts']['check'] === 'string';
  } catch {
    return false;
  }
}

function read_package_json(workspace: string): string | null {
  try {
    return readFileSync(join(workspace, 'package.json'), 'utf8');
  } catch {
    return null;
  }
}

/** The check a stage's `verify` names, read as runciter's own verify reads it,
 * so volley converges on the gate runciter checks afterwards (D25): `none` and a
 * command pass through, and `auto` is `pnpm check` when the workspace's
 * `package.json` has a check script, else `none`. volley's own `auto` would look
 * for checkride instead, and could pass where runciter's verify fails. */
export function check_from_verify(verify: string, package_json: string | null): string {
  if (verify !== 'auto') return verify;
  return has_check_script(package_json) ? 'pnpm check' : 'none';
}

/** The text of the input's `context.md`. Unreadable, the input is bad, which
 * protocol mode reports as a contract violation. */
function read_context(input: RunciterRunInput): string {
  try {
    return readFileSync(input.context.markdown_path, 'utf8');
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw config_error(
      `the RunInput's context.markdown_path can't be read: ${input.context.markdown_path} (${reason})`,
    );
  }
}

/** The person's `pre_prompt`, the agent's body, then `context.md`, each
 * trimmed, blank parts left out, as runciter's `volley` kind wrote
 * `prompt.md` (D24). An older runciter sends no `pre_prompt`, and gets the
 * prompt it always did. */
function prompt_of(input: RunciterRunInput): string {
  return [input.agent.pre_prompt ?? '', input.agent.prompt, read_context(input)]
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .join('\n\n');
}

/** Each line of the task's criteria as one of the caller's items, its text
 * as runciter gave it but for its list marker, for the full run's contract
 * seat to keep first and only fill the gaps around. Criteria that are blank
 * give none; a line the item form can't hold is a bad input, named. */
export function criteria_items(criteria: string): ContractItem[] {
  const read = items_from_lines(criteria, 'caller');
  if (!read.ok) throw config_error(`the RunInput's task.criteria can't be read as items: ${read.reason}`);
  return read.value;
}

/**
 * The volley config a `RunInput` asks for, over what the agent's argv set
 * (`flags`), and the run id to resolve it with. The input sets the prompt
 * (D24), the criteria, the workspace, and the cost cap when runciter gives one;
 * the argv's `check`, `state_dir` and `run_id` win over the stage's verify
 * (D25), `<run_dir>/volley` and the input's `run_id` (D26). Under the argv's
 * `--verify always` each line of the criteria is also one of the caller's
 * items, which the contract keeps as they are; without it the config is
 * what it always was. With them comes what the run seals
 * (`sealed_roots_of`), for `resolve_config` to hold every guard to, and
 * `workspace.base_commit` as the run's `baseline` when runciter set one: the
 * commit the task's worktree began from, which a full run in a worktree past
 * it takes every seed from (D9 (base-is-the-seed)). The spec calls it
 * `task.base_commit`; the field is on `workspace`. `budget.timeout_ms` is ignored: runciter
 * stops the run itself, with SIGTERM.
 */
export function input_to_config(
  input: RunciterRunInput,
  flags: ProtocolFlags = {},
): { config: VolleyConfig; run_id: string; sealed_roots: string[]; baseline?: string } {
  const { run_id: flag_run_id, ...argv } = flags;
  const max_cost_usd = input.budget.max_cost_usd ?? argv.max_cost_usd;
  const config: VolleyConfig = {
    ...argv,
    prompt: prompt_of(input),
    criteria: input.task.criteria,
    workspace: input.workspace.path,
    check: argv.check ?? check_from_verify(input.stage.verify, read_package_json(input.workspace.path)),
    state_dir: argv.state_dir ?? join(input.run_dir, STATE_ROOT),
    ...(max_cost_usd !== undefined ? { max_cost_usd } : {}),
  };
  if (argv.verify === 'always') {
    const caller_items = criteria_items(input.task.criteria);
    if (caller_items.length > 0) config.caller_items = caller_items;
  }
  const baseline = input.workspace.base_commit;
  return {
    config,
    run_id: flag_run_id ?? input.run_id,
    sealed_roots: sealed_roots_of(input),
    ...(baseline !== null ? { baseline } : {}),
  };
}

/** What a protocol run seals beside its state root: the run directory's
 * parent. runciter keeps every run there as a sibling, each with its hidden
 * tests and its marked ledger, so the whole of it is out of a seat's reach
 * and the check's (D18 (all-runs-out-of-reach) in
 * `.plumbbob/builds/2026-11-28-runciter-0-5-1-say-what-volley-knows-on-the-wire/`). */
function sealed_roots_of(input: Pick<RunciterRunInput, 'run_dir'>): string[] {
  return [dirname(resolve(input.run_dir))];
}

/** The fail reason for a run that ended on an error, by the phase the error
 * names, the way volley's own exit code names it (D28): 3, 4 and 6 are the
 * builder, the check and the critic. A tester's error exits as a builder's,
 * since runciter has no reason for a tester. */
function error_fail_reason(error: unknown): RunnerFailReason {
  const code = error === undefined ? exit_code_for_status('error') : exit_code_for_error(error);
  if (code === EXIT_CHECK_ERROR) return 'check_error';
  if (code === EXIT_CRITIC_ERROR) return 'critic_error';
  if (code === EXIT_INTERRUPTED) return 'interrupted';
  return 'builder_error';
}

/** An error's message, or nothing when there's no error or it says nothing. */
function error_detail(error: unknown): string | null {
  const message = error instanceof Error ? error.message : String(error);
  return error === undefined || message === '' ? null : cut(message, DETAIL_MAX_CHARS);
}

/** The fail reason for a run that didn't pass, by its status, or null for a
 * pass. A full run's four statuses map as their exit codes read (D31
 * (status-exit-codes)): the two `satisfied` ones pass, `not_converged` used
 * its rounds, and `needs_person` is runciter 0.5.1's word of the same name.
 * Any other status without a reason of its own, `tester_passed_early` among
 * them, is `not_passed`. */
export function fail_reason_of(status: RunStatus, error?: unknown): RunnerFailReason | null {
  switch (status) {
    case 'success':
    case 'satisfied':
    case 'satisfied_unverified':
      return null;
    case 'budget_exhausted':
    case 'not_converged':
      return 'iterations_exhausted';
    case 'cost_cap_reached':
      return 'cost_cap';
    case 'gate_edit_blocked':
      return 'gate_edit_blocked';
    case 'interrupted':
      return 'interrupted';
    case 'needs_person':
      return 'needs_person';
    case 'error':
      return error_fail_reason(error);
    default:
      return 'not_passed';
  }
}

function cut(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/** `value` cut to `max`, or `fallback` when nothing is left of it. */
function cut_or(value: string, max: number, fallback: string): string {
  return value.trim() === '' ? fallback : cut(value, max);
}

/** The run's attention reasons as the `RunOutput` sends them, one entry a
 * reason and every one the run raised (D3 (cut-not-refuse)): its kind, where
 * to look as stderr prints it (D11 (where-as-typed)), and the fact. Each
 * string is cut to its cap rather than refused, since runciter refuses the
 * whole output for one string over it, and a string that would be empty is
 * the kind. runciter keeps the first 20 itself. */
export function attention_entries(reasons: readonly AttentionReason[]): RunAttention[] {
  return reasons.map((reason) => {
    const kind = cut_or(reason.kind, ATTENTION_KIND_MAX_CHARS, 'attention');
    return {
      kind,
      where: cut_or(evidence_text(reason.evidence), ATTENTION_TEXT_MAX_CHARS, kind),
      fact: cut_or(reason.text, ATTENTION_TEXT_MAX_CHARS, kind),
    };
  });
}

/** What a `needs_person` ending says when the run left it no line of its
 * own, by its reason, so a stop for a person is never an empty detail. */
const NEEDS_PERSON_FALLBACK: Readonly<Record<NeedsPersonReason, string>> = {
  test_conflict: 'a build flagged a test as conflicting with the goal',
  same_failure_again: 'the same failure came back',
  items_contradict: 'two items contradict',
  red_seed_unchanged: 'the check was red on the seed and the rounds left it red the same way',
};

/** As much of a run's summary as its verdict text and its artifacts read. */
export type VerdictOfRun = Pick<
  RunSummary,
  'status' | 'iterations_completed' | 'verify' | 'needs_person' | 'attention' | 'tester_files'
>;

/** The reasons whose call is in the note a build wrote: a flagged test, or
 * two items the note names as contradicting each other. */
const NOTED_REASONS: ReadonlySet<NeedsPersonReason> = new Set(['test_conflict', 'items_contradict']);

/** Whether a run's `needs_person` ending is one a build's conflict note
 * explains, so the note is worth reading for its detail. */
export function needs_person_noted(summary: VerdictOfRun): boolean {
  return summary.needs_person !== undefined && NOTED_REASONS.has(summary.needs_person.reason);
}

/** A `needs_person` output's detail (D2 (detail-states-the-call)): the
 * ending's one line, what stopped the run, then for a conflict the opening of
 * the note the build wrote, which holds its own question, cut to 4000
 * characters. Never empty: a run that left no line says what its reason is. */
function needs_person_detail(summary: RunSummary, note: string | null): string {
  const ending = summary.needs_person;
  const line =
    ending === undefined
      ? 'the run stopped for a person'
      : ending.line.trim() === ''
        ? NEEDS_PERSON_FALLBACK[ending.reason]
        : ending.line.trim();
  const body = note?.trim() ?? '';
  const noted = body === '' || !needs_person_noted(summary) ? line : `${line}\n\nThe build's note:\n\n${body}`;
  return cut(noted, DETAIL_MAX_CHARS);
}

function plural(n: number, noun: string): string {
  return `${String(n)} ${noun}${n === 1 ? '' : 's'}`;
}

/** How many test files the run left in the workspace, for a caller about to
 * commit it: the paths are the summary's `tester_files`, which `data`
 * carries. Empty when it left none. */
function kept_tests_line(tester_files: readonly string[]): string {
  if (tester_files.length === 0) return '';
  return `tests: the tester left ${plural(tester_files.length, 'test file')} in the workspace (data.tester_files lists them).`;
}

/** A full run's verdict as a `RunOutput`'s summary opens on it: the status,
 * the rounds, and how many items held, then one line per item with the
 * command that showed it and what it showed, as stderr ends on them, then
 * what kept the tally from `satisfied`, then how many test files the tester
 * left in the workspace, when it left any (D8 (kept-tests-on-the-record)),
 * then the run's attention reasons when it raised any, one a line. No critic
 * runs beside a verdict, so its feedback has no place here. */
function verdict_text(summary: VerdictOfRun, verdict: VerifySummary): string {
  const status_line =
    `volley: ${summary.status} after ${plural(summary.iterations_completed, 'round')}, ` +
    `${String(verdict.counts.pass)} of ${plural(verdict.items.length, 'item')} pass.`;
  const items = verdict.items.map(format_item);
  const reasons = verdict.reasons.map((reason) => `- ${reason}`);
  // The reasons a person might look, which moved nothing above them: runciter
  // owns the rule for whether a stage stops on one (D64 (attention-reasons)).
  const raised = summary.attention ?? [];
  const attention =
    raised.length === 0 ? '' : ['attention:', ...raised.map((reason) => `- ${format_attention(reason)}`)].join('\n');
  return [status_line, items.join('\n'), reasons.join('\n'), kept_tests_line(summary.tester_files ?? []), attention]
    .filter((part) => part !== '')
    .join('\n\n');
}

/** The `RunOutput` for a run the seed gate stopped before any seat (D5
 * (seed-red-is-an-output)): failed, `seed_red`, the refusal as the detail,
 * one line for a summary, zero cost, and the seed gate's files as its
 * artifacts. No run summary exists that early, so it carries no `data` and
 * no `attention`. */
export function seed_red_output(refusal: string, artifacts: RunArtifact[] = []): RunciterRunOutput {
  return {
    protocol: RUN_PROTOCOL,
    status: 'failed',
    summary: 'volley: the check was red on the seed, before any build, so nothing was built and no seat was called.',
    fail_reason: 'seed_red',
    detail: cut(refusal.trim() === '' ? 'the check was red on the seed' : refusal, DETAIL_MAX_CHARS),
    ...(artifacts.length === 0 ? {} : { artifacts }),
    lessons: [],
    usage: { cost_usd: 0, cost_source: 'estimated', input_tokens: 0, output_tokens: 0 },
  };
}

/** A full run's verdict as a person reads it, uncut, for the `verdict.md`
 * artifact (D4 (artifacts-by-name)); null for a run with no verdict. */
export function verdict_report(summary: VerdictOfRun): string | null {
  return summary.verify === undefined ? null : `${verdict_text(summary, summary.verify)}\n`;
}

/** What else goes into a `RunOutput` beside the summary: the critic's last
 * feedback (`feedback.md`), the artifacts copied into `<run_dir>/artifacts/`,
 * what threw, when the run ended on an error, and the text of the conflict
 * note a build wrote, when the run stopped for a person over it. */
export type OutputExtras = {
  feedback?: string | null;
  artifacts?: RunArtifact[];
  error?: unknown;
  conflict_note?: string | null;
};

/**
 * The `RunOutput` for a finished run (D12): `passed` on `success`, else
 * `failed` with a reason from runciter's vocabulary; a summary that is a status
 * line and then the critic's last feedback, cut to 4000 characters, never
 * empty; the run's totals as usage, an estimate, as Claude Code's cost is; the
 * summary whole as `data`; the artifacts it was handed; and no lessons. An
 * error's message is the detail, and a stop for a person's is the call it
 * asks for (D2 (detail-states-the-call)).
 *
 * A full run (`--verify always`) passes on `satisfied` and
 * `satisfied_unverified`, the two statuses that exit 0 (D31
 * (status-exit-codes)), and its summary is the verdict, item by item. Its
 * `data` is the same run summary, whose `verify` carries the verdict, each
 * item's command and what it showed, the refuted commands, and the paths of
 * the contract, verdict and evidence under `<run_dir>/volley/<run_id>/`, and
 * whose `attention` lists the reasons a person might look, which change
 * neither `status` nor `fail_reason` (C4 (no-threshold)). They also go at
 * the top level as `attention`, on a pass or a failure, whenever the run
 * raised any (D12 (attention-on-any-output)), since runciter reads them there
 * and stores `data` unread; of
 * the hidden tests it carries only counts and the failed items' ids, as
 * every other reader of the summary gets (keyframes C12 (hidden-holdout)).
 */
export function result_to_output(summary: RunSummary, extras: OutputExtras = {}): RunciterRunOutput {
  const reason = fail_reason_of(summary.status, extras.error);
  const status_line =
    `volley: ${summary.status} after ${plural(summary.iterations_completed, 'iteration')}, ` +
    `verdict ${summary.final_verdict ?? 'none'}.`;
  const feedback = extras.feedback?.trim() ?? '';
  const text =
    summary.verify !== undefined
      ? verdict_text(summary, summary.verify)
      : feedback === ''
        ? status_line
        : `${status_line}\n\n${feedback}`;
  const artifacts = extras.artifacts ?? [];
  const attention = attention_entries(summary.attention ?? []);
  const detail =
    reason === 'needs_person' ? needs_person_detail(summary, extras.conflict_note ?? null) : error_detail(extras.error);
  return {
    protocol: RUN_PROTOCOL,
    status: reason === null ? 'passed' : 'failed',
    summary: cut(text, SUMMARY_MAX_CHARS),
    ...(reason === null ? {} : { fail_reason: reason }),
    ...(detail === null ? {} : { detail }),
    ...(artifacts.length === 0 ? {} : { artifacts }),
    ...(attention.length === 0 ? {} : { attention }),
    lessons: [],
    usage: {
      cost_usd: summary.total_cost_usd,
      cost_source: 'estimated',
      input_tokens: summary.total_usage.input_tokens,
      output_tokens: summary.total_usage.output_tokens,
    },
    data: summary,
  };
}
