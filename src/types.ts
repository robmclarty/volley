/**
 * Shared value and type contracts for volley.
 *
 * Type aliases are PascalCase; value-level identifiers are snake_case.
 * Fascicle's usage/cost types are used verbatim so summaries carry the
 * substrate's shapes, not a re-derivation.
 */
import type { EffortLevel, FinishReason, Throughput, UsageTotals } from 'fascicle';
import type { LeadOutcome, LedgerEntry, OpenLead } from './ledger.js';
import type { DroppedLead } from './review/schema.js';
import type { ArchivedFiles, CheckedReport, VerdictRecord } from './verdict.js';
import type { AttentionReason } from './attention.js';
import type { StandingTests } from './standing_tests.js';
import type { RecordedCommand, RegressionRun, RulingRecord } from './verifier/index.js';

export type Verdict = 'approved' | 'changes_requested';

/** One rung of the effort ladder, and the critic's effort: fascicle's
 * per-call `effort` levels less `none`, which on `claude_cli` sets nothing and
 * leaves Claude Code at its own default, possibly above `low`, so it can't
 * stand on a ladder that climbs. */
export type EffortRung = Exclude<EffortLevel, 'none'>;

/** One rung of the model and effort ladder (`--ladder`): a model, an effort,
 * or both. A null model is the builder's own (`builder_model`), and a null
 * effort passes none, so an effort-only rung is what `--effort-ladder` has
 * always been. A model rung stays on the builder's provider. */
export type LadderRung = { model: string | null; effort: EffortRung | null };

/** One run of the hidden holdout check (`--holdout`), as an iteration records
 * it. `passed`, `total` and `by` (category to `[passed, total]`) come from the
 * JSON object on the last line of its stdout, and are null without one.
 * Nothing of it ever reaches a seat. */
export type HoldoutResult = {
  ran: boolean;
  ok: boolean;
  passed: number | null;
  total: number | null;
  by: Record<string, [number, number]> | null;
  duration_ms: number;
};

/** A contract item's kind, keyframes' own letters: a scenario (`S`), an
 * outcome someone sees by running something, or a constraint (`C`), something
 * that must keep holding. */
export type ContractItemKind = 'S' | 'C';

/** Who wrote a contract item: the caller (a plumbbob step's proof, runciter's
 * criteria, a `keyframes context` slice), whose text passes through as it is,
 * or the contract seat, which only fills the gaps around those. */
export type ContractItemSource = 'caller' | 'contract';

/** One contract item, in keyframes form: `- **S1 (slug)**: text`. `kind` is
 * the letter `id` opens on. */
export type ContractItem = {
  id: string;
  kind: ContractItemKind;
  slug: string;
  text: string;
  source: ContractItemSource;
};

/** One change to an item during a run, on the record: its text before and
 * after, and why. */
export type ContractAmendment = {
  id: string;
  before: string;
  after: string;
  reason: string;
};

/** A run's contract: at most the cap of items, in order, and every amendment
 * made to them, oldest first. */
export type Contract = {
  items: ContractItem[];
  amendments: ContractAmendment[];
  /** Under `--spec`, the contract seat's brief for the builder: where the
   * work goes, in what steps, and the rules that are easy to miss. Shown
   * below the caller's own goal, never in place of it. */
  brief?: string;
  /** Under `--steps`, the build as the spec seat laid it out: each step one
   * builder session's work, in order. Steps a fix was laid out in after a
   * failed verified round follow them. */
  steps?: string[];
  /** How many of `steps` the first build's were, set once a fix's steps
   * are added. */
  build_steps?: number;
};

/** One step of a stepped build as the harness recorded it (`--steps`): what
 * the step asked, what the session said it did, the files the build had
 * changed by its end, and how the check stood. The next session reads these
 * in place of the sessions themselves. */
export type StepEntry = {
  /** The step's place in the contract's steps, from 1. */
  step: number;
  text: string;
  /** The session's own closing words, cut short, or '' when it gave none. */
  summary: string;
  /** Every file the build had changed when the step ended. */
  files: string[];
  check: 'green' | 'red' | 'not_run';
  round: number;
};

/** What the harness's tally makes of a round (`src/verdict.ts`), with no
 * model call. `satisfied`: the gate is green, every hidden test that ran
 * passed, every item's `pass` reproduced, and no confirmed failure is open.
 * `satisfied_unverified`: the same, with at least one item at
 * `cannot_verify`, which the run reports and doesn't refuse the build for.
 * `failed`: a red gate or a confirmed failure. The statuses a run ends on
 * past this one round come later. */
export type VerdictStatus = 'satisfied' | 'satisfied_unverified' | 'failed';

/** What a full run (`--verify always`) ends on, past its last round's tally
 * (`run_verdict` in `src/verdict.ts`): `satisfied` and `satisfied_unverified`
 * as the last round's tally had them, `not_converged` when the rounds ran out
 * on failures that kept changing, and `needs_person` when a person must rule
 * (D41 (repeat-restarts), D31 (status-exit-codes)). */
export type RunVerdictStatus = 'satisfied' | 'satisfied_unverified' | 'not_converged' | 'needs_person';

/** Why a full run stopped for a person: a build flagged a test as conflicting
 * with the goal, the same failure came back (after the restart, or in two
 * rounds running where there was no restart to take), or two items
 * contradict, or under `--seed-gate red-ok` the gate that was red on the
 * seed was red the same way after the half's first two rounds (D68
 * (red-seed-unchanged-stops)). */
export type NeedsPersonReason = 'test_conflict' | 'same_failure_again' | 'items_contradict' | 'red_seed_unchanged';

/** A `needs_person` ending, and what it names: the item or file a conflict
 * flagged, the failures' subjects that came back, or the two items. */
export type NeedsPerson = { reason: NeedsPersonReason; subjects: string[] };

/** The part that raised a confirmed failure: a hidden test, the verifier on
 * a contract item, a verifier finding beyond the contract, or a review lead
 * the verifier turned into a reproduced `fail`. */
export type FailureSource = 'hidden_test' | 'contract_item' | 'beyond_contract' | 'review_lead';

/** One confirmed failure across a run's rounds: what raised it, what it was
 * about (an item's id or a finding's slug), the command that showed it, the
 * rounds it was first and last seen open, and whether it was gone at the
 * end, that is, not open in the round the record was last folded with. */
export type FailureRecord = {
  key: string;
  source: FailureSource;
  subject: string;
  command: string | null;
  first_round: number;
  last_round: number;
  gone_at_end: boolean;
};

/** What the red check after the tester proves. `newly_red`: the baseline
 * check was green, or a checkride slot that passed then fails now, so the
 * tester's test is what failed. `baseline_red`: the gate was red before the
 * tester wrote anything, so the red check proves nothing about its test. */
export type TesterProof = 'newly_red' | 'baseline_red';

export type CriticPreset = 'reviewer' | 'optimizer' | 'researcher';

/** `--verify`: whether a run is the full one, with a contract, red-first
 * tests, a verifier and the harness's tally (`always`), or today's (`never`,
 * the default: D29 (verify-opt-in) in
 * `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/`). */
export type VerifySetting = 'always' | 'never';

/** `--seed-gate`: what a full run does when its gate is red on the seed,
 * before any build. `stop` ends the run there, before a seat is called;
 * `red-ok` goes on, for a goal that is to make the gate green (D67
 * (seed-gate-first)). */
export type SeedGateSetting = 'stop' | 'red-ok';

/** `--tester`, retired (D22 (retire-tester-prefilter)): `on` is refused,
 * naming the full run that replaced it, and `off` is what an older run's
 * config records, read so that it resumes. */
export type TesterSetting = 'on' | 'off';

/** Transport for the critic role. The critic is read-only + schema-constrained,
 * so it has always been able to run on a local model. `openrouter` reaches a
 * hosted model over one API key and takes the local critic's tools and
 * degradation ladder. */
export type CriticProvider = 'claude_cli' | 'ollama' | 'lmstudio' | 'openrouter';

/** Transport for the builder role. `claude_cli` is a full agentic Claude Code
 * session; every other provider runs the builder as a volley-driven tool loop
 * (write/exec tools supplied by the harness), whether its model is local
 * (`ollama`, `lmstudio`) or hosted (`openrouter`). */
export type BuilderProvider = 'claude_cli' | 'ollama' | 'lmstudio' | 'openrouter';

export type BuilderPermissionMode = 'acceptEdits' | 'bypassPermissions';

/** `auto`, `none`, or any shell command (the `string & {}` keeps the literal
 * hints in editor completions without collapsing the union). */
export type CheckMode = 'auto' | 'none' | (string & {});

export type CheckRunnerKind = 'checkride' | 'command' | 'none';

export type CostSource = 'provider_reported' | 'engine_derived' | 'unknown';

/** Fascicle's `provider_error.cause_kind` discriminant — why a provider call
 * died. Recorded alongside a critic retry so a degraded run says
 * *what* failed, not just that it retried. */
export type CauseKind = 'provider_5xx' | 'network' | 'unknown';

/** Why a local critic's verdict came from the tool-less fallback:
 * `stream_error`, the tool-bearing call kept dying on the provider's stream
 * after the bounded retry; `step_exhaustion`, it spent its step budget (or
 * stopped on a tool call) without producing a verdict. */
export type DegradeCause = 'stream_error' | 'step_exhaustion';

export type RunStatus =
  | 'running'
  | 'success'
  | 'budget_exhausted'
  /** A full run's endings (`RunVerdictStatus`, D31 (status-exit-codes)):
   * `success` and `budget_exhausted` are every other run's, and a full run
   * ends on these instead. `satisfied` and `satisfied_unverified` exit 0, as
   * `success` does, and `not_converged` exits 2, as `budget_exhausted` does. */
  | 'satisfied'
  | 'satisfied_unverified'
  | 'not_converged'
  | 'cost_cap_reached'
  /** The builder edited the gate that judges it, under `--fail-on-gate-edit`:
   * the run halts on the spot rather than iterating, because a check the builder
   * can rewrite is not evidence the work is done. */
  | 'gate_edit_blocked'
  /** The check passed right after the tester wrote its test, before any
   * build: the test is vacuous or the work is already done, and either way no
   * builder is paid to find out (move 1's D6, D17). */
  | 'tester_passed_early'
  /** A critique's other outcome: the critic requested changes, or the check
   * failed, on the one change it reviewed. A verify's too: its tally came to
   * `failed`, a red gate or a confirmed failure. A run never ends this way. */
  | 'rejected'
  /** A full run stopped for a person to rule (`NeedsPerson`): the builder
   * flagged a test as conflicting with the goal, rather than bend the work to
   * the test or the test to the work (D13 (conflict-by-file)), the same
   * failure came back after the restart (D41 (repeat-restarts)), or two items
   * contradict. */
  | 'needs_person'
  | 'interrupted'
  | 'error';

/** What a run does: the builder/critic loop (`run`), one check and one
 * critique of a change already made, with no builder at all (`critique`), or
 * the contract seat, the verifier and the harness's tally over a change
 * already made, again with no builder (`verify`). */
export type RunMode = 'run' | 'critique' | 'verify';

/** One item's place in a verify's verdict: what the harness's own runs
 * support, or `no_result` when the verifier gave none. */
export type VerifyItemStatus = 'pass' | 'fail' | 'cannot_verify' | 'no_result';

/** One item in a verdict as a person reads it: its status, the command
 * that showed it and what that command showed, both null where the verifier
 * gave none (a `no_result`, or a `cannot_verify` with no command). The
 * command and what it showed are the verifier's words, which the harness
 * re-ran but never rewrote. */
export type VerifyItem = {
  id: string;
  slug: string;
  status: VerifyItemStatus;
  command: string | null;
  saw: string | null;
};

/** A command the harness refuted: a `fail` it offered didn't reproduce, so
 * it never runs again (D27 (exit-code-reproduction)). `subject` is the item's
 * id or the finding's slug it was offered for. */
export type RefutedCommand = { command: string; subject: string; reason: string };

/** The hidden tests a full run ran at its first green gate: how many passed
 * of how many ran, and the iteration whose gate it was (D46
 * (first-green-hidden)). */
export type FirstGreenHidden = { iteration: number; passed: number; total: number };

/** What `volley verify` came to, as `--json` and `summary.json` carry it
 * beside the run's totals: the tally's status and reasons, each item with its
 * status, command and what it showed, where the contract came from, the
 * commands refuted, what each seat cost, and the archive's files, as paths
 * from the run's state directory. The whole tally, the failure record
 * included, is `verdict.json` there. */
export type VerifySummary = {
  status: VerdictStatus;
  /** `given`: `--contract` named the file and no contract seat ran.
   * `drafted`: the contract seat read a checkout of the baseline. */
  contract_source: 'given' | 'drafted';
  items: VerifyItem[];
  counts: { pass: number; fail: number; cannot_verify: number; no_result: number; findings_confirmed: number };
  unverified: string[];
  reasons: string[];
  /** Every command refuted so far, oldest first: a full run's across its
   * rounds. Additive. */
  refuted: RefutedCommand[];
  /** A full run's seed-form re-run of the gate, when the build changed a
   * gate file the seed had (D63 (standing-tests-in-seed-form)): the files
   * put back, whether the gate was red or green with them, and a red one's
   * output tail. Absent otherwise. It never moves `status`. Additive. */
  standing_tests?: StandingTests;
  contract_cost_usd: number;
  verifier_cost_usd: number;
  files: { contract: string; verdict: string; evidence: string[] };
};

/** User-facing configuration, before resolution (config file / flags). */
export type VolleyConfig = {
  prompt: string;
  workspace: string;
  criteria: string;
  check?: CheckMode;
  builder_model?: string;
  builder_provider?: BuilderProvider;
  builder_url?: string;
  builder_max_steps?: number;
  builder_max_tool_calls?: number;
  builder_max_output_tokens?: number;
  builder_trim_history?: number;
  effort_ladder?: EffortRung[];
  /** `--ladder`: rungs as `model`, `effort`, or `model@effort`. */
  ladder?: string[];
  allow_unsandboxed_builder?: boolean;
  critic_model?: string;
  critic_provider?: CriticProvider;
  critic_url?: string;
  critic_effort?: EffortRung;
  /** Retired: refused unless off, which an older run's config records. */
  tester?: TesterSetting;
  /** `--tester-model`: the full run's red-first tester's model. */
  tester_model?: string;
  /** `--verify`: `always` for the full run, `never` (the default) for
   * today's. */
  verify?: VerifySetting;
  /** `--verify-provider`, `--verify-url` and `--verify-model`: the wiring of
   * the full run's contract, tester, verifier and review seats, each
   * defaulting to the critic's value, since no critic runs beside them (D39
   * (verify-seat-flags)). Only with `--verify always`. */
  verify_provider?: CriticProvider;
  verify_url?: string;
  verify_model?: string;
  /** `--hidden-share`: the share of the accepted red-first tests kept out of
   * the workspace and run only after a green gate, from 0 to 1. A third
   * unless set; only with `--verify always`. */
  hidden_share?: number;
  /** `--seed-gate`: `stop` (the default) or `red-ok`; only with
   * `--verify always`. */
  seed_gate?: SeedGateSetting;
  /** `--contract-model`: the contract seat's model, where one runs. */
  contract_model?: string;
  /** `--verifier-model`: the verifier's model, where one runs. */
  verifier_model?: string;
  /** `--review-model`: the review seat's model, on the full run. */
  review_model?: string;
  /** `--verifier-allow-host`: LAN hosts a `claude_cli` verifier's shell may
   * reach, beside the run's own seat URLs'. */
  verifier_allow_hosts?: string[];
  /** Items the caller already has (runciter's criteria, one per line), which
   * the full run's contract seat keeps as they are and only fills the gaps
   * around. Only with `--verify always`. */
  caller_items?: ContractItem[];
  /** `--critic-prefilter`, retired: refused unless `off`. */
  critic_prefilter?: string;
  lean_seats?: boolean;
  /** `--probe`: with `--verify always` or `volley verify`, a prober's pass
   * beside the verifier's. */
  probe?: boolean;
  /** `--lean`: with `--verify always`, the lean run: no contract, tester,
   * review or verifier pass, and the prober alone sets the bar. */
  lean?: boolean;
  /** `--pin`: with `--lean`, a pinner before the first build. */
  pin?: boolean;
  /** `--spec`: with `--lean`, a spec seat before the first build. */
  spec?: boolean;
  /** `--steps`: with `--spec`, the build as steps, a fresh builder session each. */
  steps?: boolean;
  /** `--holdout`: a command no seat ever sees. */
  holdout?: string;
  builder_permission_mode?: BuilderPermissionMode;
  /** A preset, a path to a prompt file, or `none`: no critic, so a green
   * check ends the run (the plain single-builder arm, keyframes C4). */
  critic?: CriticPreset | 'none' | (string & {});
  max_iterations?: number;
  max_cost_usd?: number | null;
  git_checkpoints?: boolean;
  worktree?: boolean;
  discard_worktree?: boolean;
  gate_paths?: string[];
  fail_on_gate_edit?: boolean;
  sandbox_image?: string;
  state_dir?: string;
  verbose?: boolean;
  quiet?: boolean;
  json?: boolean;
  show_thinking?: boolean;
  dry_run?: boolean;
};

/** Fully resolved run configuration; the run's `config.json` mirrors this. */
export type ResolvedConfig = {
  version: 2;
  run_id: string;
  started_at: string;
  /** A run, a critique (`volley critique`) or a verify (`volley verify`). A
   * critique's or a verify's builder fields hold the defaults, untouched by
   * flags and the environment, since no builder is ever constructed, and its
   * loop settings are one round with nothing isolated or committed. */
  mode: RunMode;
  /** The task. A critique needs none, since a critic judges against the
   * criteria alone, so it's empty unless one was given to record. A verify's
   * is the goal the contract and the verifier read. */
  prompt: string;
  criteria: string;
  check: CheckMode;
  check_resolved: CheckRunnerKind;
  builder_model: string;
  builder_provider: BuilderProvider;
  /** The builder seat's own model server base URL (`--builder-url`), as given.
   * It is normalized, and crossed to the host LLM endpoint when contained, only
   * where it is used, because the crossing depends on where the run executes.
   * Null falls back to the provider's env var (`VOLLEY_OLLAMA_URL` /
   * `VOLLEY_LMSTUDIO_URL` / `VOLLEY_OPENROUTER_URL`), then its default, never to
   * the critic's URL. Only a provider volley reaches at a base URL (ollama,
   * lmstudio, openrouter) takes one. */
  builder_url: string | null;
  builder_max_steps: number;
  /** How many tool calls a tool-loop builder may make in one turn, reads
   * aside (`read_file`, `search_files`, `list_files` are `read_only` and
   * don't count); fascicle runs a turn's calls in order up to the first one
   * past the cap, drops the rest, and tells the model which it dropped. 1 by
   * default, since some model and runtime pairs return parallel calls badly;
   * raise it for a pair that handles them. Ignored by the `claude_cli`
   * builder. */
  builder_max_tool_calls: number;
  /** The most output tokens a tool-loop builder may generate in one turn,
   * reasoning included, or null to leave each turn to the provider's own
   * limit. 16384 by default on a local builder (ollama, lmstudio), null on
   * openrouter. A turn cut off at it before it made a tool call costs that
   * one step, not the session: fascicle feeds back that it hit the limit and
   * the loop goes on. Ignored by the `claude_cli` builder. */
  builder_max_output_tokens: number | null;
  /** The estimated request size, in tokens, above which a tool-loop builder's
   * turns send older tool results as one-line stubs (#7), or null to send
   * every turn whole. Null by default, until a long local session is shown
   * to run faster with it on. Ignored by the `claude_cli` builder. */
  builder_trim_history: number | null;
  /** The efforts the builder climbs (`--effort-ladder`): each build runs one
   * rung further up than the last, and the top rung repeats. Null, the
   * default, passes no effort at all, so the builder's call is today's. On
   * `ollama` and `lmstudio`, whose transports drop effort, every rung is the
   * same and the ladder is flat. */
  effort_ladder: EffortRung[] | null;
  /** The model and effort ladder (`--ladder`): each build runs one rung
   * further up than the last, and the top rung repeats, as on the effort
   * ladder. Null, the default, leaves every build on `builder_model` at
   * whatever `effort_ladder` says. Set with `effort_ladder`, it is refused. */
  ladder: LadderRung[] | null;
  /** Operator opt-out permitting a non-`claude_cli` builder to run without a
   * sandbox — it gets a real host bash. Refused by default. */
  allow_unsandboxed_builder: boolean;
  critic_model: string;
  critic_provider: CriticProvider;
  /** The critic seat's own model server base URL (`--critic-url`), as given;
   * resolved like `builder_url`, and null never falls back to the builder's. */
  critic_url: string | null;
  /** The critic's effort on every call (`--critic-effort`), apart from the
   * builder's ladder: `high` when a ladder is set and nothing names one, since
   * the critic is what makes a cheap build safe, else null, which passes no
   * effort, as before there was a ladder. */
  critic_effort: EffortRung | null;
  /** The full run's red-first tester's model: `--tester-model`, else the
   * critic's. Null on every other run. */
  tester_model: string | null;
  /** `always` on the full run (`--verify always`), whose tester is the
   * red-first one: a test per contract item, written in a throwaway copy of
   * the seed. Absent on every other run, as `contract_model` is, so that a
   * run without it resolves to the config it always did. */
  verify?: 'always';
  /** The share of the accepted red-first tests kept hidden on the full run
   * (`--hidden-share`), rounded down with at least one hidden once three are
   * accepted (D44 (share-rounds-down)). Absent on every other run, and on a
   * full run that leaves it at a third. */
  hidden_share?: number;
  /** Set when a full run goes on from a gate that is red on the seed
   * (`--seed-gate red-ok`). Absent on every other run, and on a full run that
   * stops there, which is the default (D67 (seed-gate-first)). */
  seed_gate?: 'red-ok';
  /** The contract seat's model (`--contract-model`); absent, the seat takes
   * the critic's. It is absent rather than null so that a run with no
   * contract seat resolves to the config it always did. */
  contract_model?: string;
  /** The verifier's model (`--verifier-model`); absent, the seat takes the
   * critic's. Absent rather than null, as `contract_model` is, so that a run
   * with no verifier resolves to the config it always did. */
  verifier_model?: string;
  /** The review seat's model (`--review-model`); absent, the seat takes the
   * seats' (D39 (verify-seat-flags)). Absent on every run without a review
   * seat, as `verifier_model` is. */
  review_model?: string;
  /** The LAN hosts named with `--verifier-allow-host`, each held to the LAN
   * (D53 (verifier-lan-only)); absent when none is named, as
   * `verifier_model` is. */
  verifier_allow_hosts?: string[];
  /** The caller's items, checked as a contract would hold them, which the
   * full run's contract seat keeps first and as they are. Absent on every
   * run without them, as `verifier_allow_hosts` is. */
  caller_items?: ContractItem[];
  /** `--lean-seats`: run the read-mostly seat, the critic, with the smaller
   * session the cache measurement supports. Off by default, so each seat's
   * call is today's. */
  lean_seats: boolean;
  /** `--probe`: on the wide verifier round, a second fresh session of the
   * verifier's seat tries to break the build against the goal's own words,
   * never shown the contract. Its findings are re-run and tallied as any
   * finding beyond the contract, go back to the builder without their
   * commands, and are the bar later rounds re-run. Off by default, so every run without the
   * flag makes the calls it made before. */
  probe: boolean;
  /** `--lean`: the lean run. Under `--verify always`, no contract is
   * drafted, no tester writes tests, and neither the review seat nor the
   * verifier's pass over items runs. A round is the builder, the gate and,
   * once, the prober; the findings the harness confirms are the bar, and
   * each later round re-runs them and adds none, until they pass or the
   * rounds run out. It is on only with `probe`. Off by default. */
  lean: boolean;
  /** `--pin`: before a lean run's first build, a session of the verifier's
   * seat over the code as it is writes checks of the behaviour beside the
   * change that the goal does not ask to change. The harness keeps those
   * that exit 0 there and re-runs them on every verified build; one that
   * stops passing sends the build back in words. A caller's constraints
   * (`--items`) are pinned in a lean run with or without it. Off by default. */
  pin: boolean;
  /** `--spec`: before a lean run's first build, the contract seat (the
   * seats' larger model) turns the caller's goal into items and a brief for
   * the builder, and the tester writes a failing test for each item, as in
   * the full run. The builder gets the goal whole, then the brief; the gate
   * and the hidden tests judge the items; the prober still attacks the build
   * against the goal's own words. Off by default. */
  spec: boolean;
  /** `--steps`: the spec seat also writes the build as steps, and the
   * builder gets one fresh session a step: the goal, the brief, its step and
   * a ledger of the steps before it, which the harness keeps. A session is
   * then as short as its step, so a small model on a server that can resume
   * only so much of a session never has to hold the whole build in one. The
   * rounds after the last step are the lean run's own. Off by default. */
  steps: boolean;
  /** The hidden holdout check (`--holdout`), or null: a command the harness
   * runs in the build root after every iteration that built, whose command,
   * files, output and result reach no seat and never change the run's status
   * or exit code. */
  holdout: string | null;
  builder_permission_mode: BuilderPermissionMode;
  /** `none` calls no critic: the check alone gates the run, and a green one
   * ends it (`--critic none`, the baseline arm keyframes C4 keeps). */
  critic_preset: CriticPreset | 'custom' | 'none';
  critic_prompt_path: string | null;
  max_iterations: number;
  max_cost_usd: number | null;
  git_checkpoints: boolean;
  /** Isolate the builder run's effects in a per-run git worktree: the
   * builder/critic file tools' containment root moves to the worktree, while
   * the run's state stays where `state_dir` puts it (the control plane). Off by
   * default; requires the workspace to be a git repository. */
  worktree: boolean;
  /** Throw a `--worktree` run's effects away at teardown even when it converged:
   * the run branch is force-deleted rather than kept, because only the
   * verdicts are wanted. This is what `volley matrix` sweeps with — one config,
   * many builder×critic seats, no per-seat commits or branches left anywhere.
   * Refused without `--worktree`; `--git` still wins, so a `--worktree --git`
   * run integrates exactly as it always has. */
  discard_worktree: boolean;
  /** Glob patterns naming the *gate*: the tests, fixtures, and check
   * configuration that decide whether the builder's work passes. An edit to one
   * is reported to the critic and recorded in the summary — and refused outright
   * under `fail_on_gate_edit`. Defaults to `DEFAULT_GATE_PATTERNS`; a config's
   * own list replaces it, because what counts as the gate is the task's call
   * (a test-writing task edits tests by design). */
  gate_paths: string[];
  /** Halt the run when the builder edits a `gate_paths` match, instead of
   * reporting it and continuing. Off by default: a gate edit is legitimate often
   * enough that refusing it by default would break honest tasks, and the mark on
   * the summary already makes it impossible to miss. */
  fail_on_gate_edit: boolean;
  /** Container image the local-builder Docker sandbox runs. Defaults to
   * volley's own `Dockerfile`-built image; `--sandbox-image <tag>` /
   * `VOLLEY_SANDBOX_IMAGE` override it. Meaningful only for a local builder —
   * the `claude_cli` path never uses Docker. */
  sandbox_image: string;
  /** The root that holds each run's state at `<state_dir>/<run_id>/`, as an
   * absolute path: `--state-dir`, else the default root,
   * `$XDG_STATE_HOME/volley` or `~/.local/state/volley`. `resolve_config`
   * always sets one. Null is the layout older runs used, `<workspace>/.volley/`,
   * rotated aside by the next fresh run: a run an older volley started
   * resumes in it, and a hand-built config can still ask for it. */
  state_dir: string | null;
  /** Directories beside the state root that a full run's seats and its
   * check are kept out of, each an absolute path, by every guard that keeps
   * them out of the state root (`denied_roots`). Under
   * `--protocol runciter.run/1` it is the run directory's parent, where
   * runciter keeps every run as a sibling: an earlier run's hidden tests
   * and marked ledger sit there, and a rebuild's check runs code a builder
   * wrote (D18 (all-runs-out-of-reach) in
   * `.plumbbob/builds/2026-11-28-runciter-0-5-1-say-what-volley-knows-on-the-wire/`,
   * keyframes C12 (hidden-holdout)). The workspace is never inside one.
   * Absent on every run outside the protocol, whose deny lists are what
   * they were. */
  sealed_roots?: string[];
  workspace: string;
  verbose: boolean;
  quiet: boolean;
  json: boolean;
  show_thinking: boolean;
};

/** One failing check slot's raw artifact, for the critic prompt. */
export type CheckArtifact = {
  slot: string;
  path: string | null;
  content: string;
  truncated: boolean;
};

export type CheckResult = {
  ran: boolean;
  runner: CheckRunnerKind;
  ok: boolean;
  exit_code: number | null;
  duration_ms: number;
  failing_slots: string[];
  detail: CheckArtifact[];
  /** Raw checkride summary JSON (when the runner is checkride). */
  summary?: unknown;
  /** checkride's capped excerpt of the failing slots (`.check/digest.md`),
   * when the check failed and checkride wrote one. */
  digest?: string;
  /** Captured combined output (when the runner is a shell command). */
  log?: string;
};

/** How one path changed between the run's baseline and the builder's output.
 * `renamed` covers git's rename/copy detection (the destination path is the one
 * recorded); `unknown` is any status git reports that none of these name. */
export type ChangeStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'unknown';

/** One path the builder changed, and whether that path is part of the *gate* —
 * the tests, fixtures, and check configuration that decide whether the work
 * passes. A gate edit is not misconduct by itself (some tasks are *about* the
 * tests); it is the fact that makes a green check prove less. */
export type ChangedFile = {
  path: string;
  status: ChangeStatus;
  gate: boolean;
};

/** What the builder changed since the run's baseline, as the harness sees it
 * (`src/changes.ts`). Null in `LoopState` when the build root is not a git
 * repository — change detection is evidence, never a precondition. */
export type ChangeSet = {
  /** The commit the changes are measured against — the build root's HEAD before
   * the first iteration. Null in a repository with no commits yet, where only
   * untracked files can be reported. */
  baseline: string | null;
  /** The changed paths, sorted, capped at the collection limit. */
  files: ChangedFile[];
  /** Every gate-matching path — computed over the *full* list before the cap,
   * so truncation can never hide a gate edit. */
  gate_edits: string[];
  /** How many paths changed in total, before the cap. */
  total: number;
  truncated: boolean;
};

/** Per-phase record for iteration summaries. */
export type PhaseRecord = {
  /** What the critic found wrong with the tester's test, when it found
   * anything. Critic-only. Additive. */
  test_findings?: string[];
  provider: string;
  model: string;
  session_id: string | null;
  /** Wall-clock of the phase's model work, the same measure for every provider
   * so an all-local run and an all-Claude run compare directly. The builder's is
   * fascicle's `GenerateResult.timing`: the whole call, every turn and the tools
   * between them. The critic's spans its whole degradation ladder, failed
   * attempts included, since no one result's timing covers the attempts before
   * it. Neither counts the Ollama prewarm. */
  duration_ms: number;
  usage: UsageTotals;
  cost_usd: number | null;
  cost_source: CostSource;
  /** How the phase's generate call ended. For a local builder,
   * `'max_steps'` is a budget cutoff surfaced as a warning, not an error. */
  finish_reason: FinishReason;
  /** Tool calls fascicle executed in this phase, and how many were recovered
   * from assistant text rather than returned structurally — the raw
   * counts behind the salvage-rate health metric. */
  tool_calls: number;
  salvaged_tool_calls: number;
  /** Turns the provider cut off at the output cap before they made a tool
   * call (`--builder-max-output-tokens`), each of which cost a step and went
   * on. Set on a builder record when any was; absent otherwise. Additive. */
  truncated_turns?: number;
  /** Provider-error retries that preceded this phase's successful call
   * — the local-critic degradation ladder's first rung: a stochastic
   * Ollama stream death is retried once before falling back. Set on the critic
   * record (0 when the first call succeeded); absent on the builder, which is
   * not retried this build. Additive — old summary consumers ignore it. */
  retries?: number;
  /** The `cause_kind` of the retried provider error, recorded with `retries`.
   * Absent when no retry happened. */
  retry_cause_kind?: CauseKind;
  /** This local-critic verdict was rendered by the tool-less fallback rung:
   * the tool-bearing critique kept dying on the provider's stream
   * even after the bounded retry, or ran out of steps before its verdict, so the
   * critic judged with no read access — grounded only by the criteria, the raw
   * check artifacts, and a workspace file inventory. Set (true) on a degraded
   * critic record; absent on a full critique and on the builder. Additive, and a
   * degraded verdict is *always* marked so it never passes silently as a full
   * one. */
  critic_degraded?: boolean;
  /** Why the verdict degraded, set with `critic_degraded`. Additive. */
  degrade_cause?: DegradeCause;
  /** The seat asked for an effort its provider drops (ollama, lmstudio), so
   * the call ran at the provider's own and a ladder there is flat. Set on a
   * builder record that ran at a rung and a critic record that ran at
   * `critic_effort`, when either was ignored; absent otherwise. Additive. */
  effort_ignored?: true;
  /** Output tokens per second over the model's own turns (tool execution and
   * retry backoff excluded), from fascicle's per-step timing. `basis` is
   * `decode` when every turn streamed, `blended` when any round trip counted
   * prefill and network too — always the case for `claude_cli`, whose rate
   * fascicle derives from the CLI's reported API time. Absent when no turn
   * carried timing. Additive.
   *
   * On Ollama, `decode` holds only while a turn's first chunk arrives as its
   * first token is generated. Ollama sends a tool call whole, so a turn whose
   * only output is a tool call dispatches nothing until generation ends, and
   * its tokens are divided by the last few milliseconds: a non-thinking seat's
   * rate reads far too high until robmclarty/fascicle#12 times those turns
   * another way. A thinking seat needs ai-sdk-ollama 4.3.0 or later, which
   * streams the reasoning even though volley never sets `think`. */
  throughput?: Throughput;
  /** Each turn of a builder session, in order, so a long session's growth
   * and where its time went can be read off the archive (#7). Set on a builder
   * record whose provider reported steps (every tool-loop builder); absent on
   * the critic and on a session with none. Additive. */
  steps?: BuilderStepRecord[];
};

/** Where a builder turn's prefill and decode times came from.
 * `ollama_reported`: Ollama's own `prompt_eval_duration` and `eval_duration`
 * (native transport). `ollama_derived`: prefill as `total_duration` less
 * `load_duration` and `eval_duration`, the ai_sdk transport's metadata, which
 * leaves `prompt_eval_duration` out; slightly high, since the total includes
 * Ollama's own overhead. `first_chunk`: prefill as the time to the first
 * streamed chunk, decode as the rest of the round trip. `none`: no split. */
export type StepTimingBasis = 'ollama_reported' | 'ollama_derived' | 'first_chunk' | 'none';

/** One turn of a builder session. */
export type BuilderStepRecord = {
  index: number;
  /** The whole request this turn sent, so the session's growth reads as the
   * sequence of these. */
  input_tokens: number;
  output_tokens: number;
  /** The turn's provider round trip, tool execution excluded. */
  duration_ms: number;
  prefill_ms?: number;
  decode_ms?: number;
  timing_basis: StepTimingBasis;
  finish_reason: FinishReason;
  truncated?: true;
  /** Each tool call the turn made, and how many characters its result put
   * into the transcript every later turn resends. */
  tool_calls: Array<{ name: string; output_chars: number }>;
};

export type HaltReason = 'cost_cap' | 'gate_edit' | 'test_conflict' | 'red_seed_unchanged' | null;

/** The checks that failed on the seed, as a full run under `--seed-gate
 * red-ok` keeps them to compare each round's against: checkride's failing
 * slots by name, or a command's exit code when it names none. */
export type SeedRed = { failing_slots: string[]; exit_code: number | null };

/** A build's flag that a test conflicts with the goal: the contract item it
 * named, or null when it named none the run has a test for, and where the
 * harness put the file it wrote, as a path from the run's state directory
 * (D13 (conflict-by-file)). `contradicts` is there when the file's first
 * line names two of the run's items: no build can hold both, so the flag is
 * that the two contradict, and the run says which. */
export type TestConflict = { item: string | null; file: string; contradicts?: [string, string] };

/** Why a build ran one rung up the ladder from the build before it: that
 * build's check failed, or its check passed and the critic sent it back. */
export type ClimbReason = 'check_failed' | 'critic_rejected';

/** Carry-state threaded through the fascicle loop. */
export type LoopState = {
  iteration: number;
  iteration_started_at: string;
  feedback: string | null;
  verdict: Verdict | null;
  unmet_criteria: string[];
  check: CheckResult | null;
  /** What the builder changed this iteration, measured against the run's
   * baseline (`src/changes.ts`). Null when the build root is not a git
   * repository, and before the first `build` step of a run. */
  changes: ChangeSet | null;
  builder: PhaseRecord | null;
  critic: PhaseRecord | null;
  /** Where a tester's session folds as it returns, before its record goes
   * where it belongs: the full run's red-first tester leaves it null, since
   * its record is `red_first.tester`. */
  tester: PhaseRecord | null;
  /** Each file the red-first tester wrote, by its hash once the tests are
   * placed. A build that leaves one at that hash didn't edit the gate there.
   * Kept for the whole run, and read back on resume. */
  tester_hashes: Record<string, string>;
  /** This iteration's holdout run, or null: no `--holdout`, or an iteration
   * that didn't build. Never shown to a seat. */
  holdout: HoldoutResult | null;
  total_usage: UsageTotals;
  total_cost_usd: number;
  builder_cost_usd: number;
  critic_cost_usd: number;
  /** The red-first tester's spend, apart from the other seats'. */
  tester_cost_usd: number;
  check_duration_ms: number;
  /** How many of the run's builder sessions ended on the step limit
   * (`max_steps`) rather than calling finish. */
  builder_max_steps_hits: number;
  /** Builder sessions the run has started, this iteration's included: build
   * *k* runs at `effort_ladder[min(k, len) - 1]`. A resumed run reads it back
   * from the last archived iteration. */
  builds: number;
  /** The effort this iteration's build ran at, or null with no ladder. */
  rung: EffortRung | null;
  /** The model this iteration's build ran on when a `--ladder` rung named
   * one, else null: the builder's own model. */
  rung_model: string | null;
  /** Why this iteration's build ran a rung above the last one's, or null when
   * it didn't: the first build, the top rung repeating, or no ladder. */
  climbed: ClimbReason | null;
  iteration_cost_usd: number;
  halt: HaltReason;
  cost_warned: boolean;
  /** The run's red-first tests, once the seed check has run; null before it,
   * and on every run without `--verify always`. Kept for the whole run. */
  red_first: RedFirstRecord | null;
  /** The locked red-first test files this iteration's build edited or
   * deleted, each restored from the harness's copy before the check ran.
   * Empty in an iteration that touched none, and on every run without
   * red-first tests. */
  restored_tests: RestoredTest[];
  /** This iteration's hidden tests, run after its gate went green, or null:
   * no hidden test, a gate that wasn't green, or an iteration that didn't
   * build. Of it, a seat learns only the failed items' ids and text. */
  hidden: HiddenRun | null;
  /** The run's confirmed failures across its rounds, each with the part that
   * raised it and whether it was gone at the end (D47 (failure-source)).
   * Folded each round its hidden tests run; empty on every other run. */
  failures: FailureRecord[];
  /** This iteration's build flagged a test as conflicting with the goal, or
   * null: it didn't, or the run isn't under `--verify always`. A flag halts
   * the run. */
  test_conflict: TestConflict | null;
  /** The full run's contract, once its seat has drafted it; null before,
   * and on every other run. Kept for the whole run, and read back on
   * resume. */
  contract: Contract | null;
  /** The contract seat's one session, or null when none ran. */
  contract_record: PhaseRecord | null;
  /** The contract seat's spend, apart from the other seats'. */
  contract_cost_usd: number;
  /** This iteration's verifier session, or null: no verifier ran, as on
   * every round whose gate wasn't green or whose hidden tests failed. */
  verifier: PhaseRecord | null;
  /** The verifier's spend across the run, apart from the other seats'. */
  verifier_cost_usd: number;
  /** This iteration's review: the seat's session, the leads the harness
   * kept for the verifier and the ones it dropped; null when no review ran,
   * as on every round the verifier skips and every run but the full one. */
  review: ReviewRound | null;
  /** This iteration's verification: the verifier's report after the
   * harness re-ran it, the tally, and its archive's files; null when no
   * verifier ran. */
  verification: Verification | null;
  /** Every command the harness refuted across the run's rounds, which never
   * runs again (D27 (exit-code-reproduction)). Kept for the whole run, and
   * read back on resume. */
  refuted: CheckedReport['refuted'];
  /** The commands that stood at the full run's last verified round, which
   * every later round re-runs before any model call; empty before the first
   * verification and on every other run. Kept for the whole run, and read
   * back on resume. */
  recorded: RecordedCommand[];
  /** The content hash of each file the build had changed from the baseline
   * at the last verified round, so a narrow pass is shown only the fix.
   * Empty before the first verification. Kept for the whole run. */
  verified_hashes: Record<string, string | null>;
  /** This iteration's regression re-run of the record, or null: no record
   * yet, or no verifier due this iteration. */
  regression: RegressionRun | null;
  /** The keys of the confirmed failures open this iteration that were open
   * in the one before it with the same reproduction: the same command, or
   * the same item's hidden test (D41 (repeat-restarts)). Empty in every
   * other iteration, and on every run but the full one. */
  repeats: string[];
  /** The full run's one restart, once it has gone back to the seed for a
   * fresh builder; null before it, in a run that never restarts, and on
   * every other run. Kept for the whole run, and read back on resume. */
  restart: RestartRecord | null;
  /** The checks that failed on the seed when the full run went on from a
   * red seed gate under `--seed-gate red-ok`; null when the seed gate was
   * green, didn't run, or the run isn't the full one. Kept for the whole
   * run, and read back on resume. */
  seed_red: SeedRed | null;
  /** How many of the current half's opening rounds, in a row from its
   * first, ended on a failed check with exactly the seed's failed checks
   * (D68 (red-seed-unchanged-stops)). Two stops the run for a person. Back
   * to 0 at the restart; 0 on every run with no red seed. */
  seed_unchanged: number;
  /** A stepped build's ledger (`--steps`): one entry a step done, in order.
   * Empty on every other run. */
  step_ledger: StepEntry[];
  /** What this round's builder session said as it finished, held until the
   * ledger takes it. Null outside a stepped round. */
  step_note: string | null;
};

/** Why a full run's first rounds ended with a restart: the round cap came
 * with the work not accepted, or the same failure showed in two consecutive
 * rounds (D41 (repeat-restarts)). */
export type RestartReason = 'round_cap' | 'repeat_failure';

/** A full run's restart: the round it came after, which the rounds since
 * are counted from, and why. */
export type RestartRecord = { after_round: number; reason: RestartReason };

/** One round's verification, as the full run holds it: the report after the
 * harness's re-runs, the tally of it, and where the archive put them, as
 * paths from the run's state directory. */
export type Verification = {
  report: CheckedReport;
  verdict: VerdictRecord;
  files: ArchivedFiles;
  /** What became of the round's review leads: those a confirmed finding
   * stands for, and those that went to the run's ledger. Absent when no
   * review preceded the verifier. */
  leads?: LeadOutcome;
  /** The round's prober session (`--probe`): its record, and the slugs of
   * the findings it handed the harness to re-run, which the report then
   * holds as any finding. Absent on a round with no prober. */
  probe?: { record: PhaseRecord; findings: string[] };
  /** The round's ruling call (`--probe`): its record, and what each ruling
   * on a disputed prober finding came to. Absent on a round with none. */
  rulings?: { record: PhaseRecord; rulings: RulingRecord[] };
};

/** One round's review, as the full run holds it: the seat's session, the
 * leads the harness kept (each under the slug the verifier reports it by),
 * and the ones it dropped, with why. None of it reaches a builder. */
export type ReviewRound = { record: PhaseRecord; leads: OpenLead[]; dropped: DroppedLead[] };

/** One red-first test kept out of the workspace: the item it is for, with
 * the item's text (the one thing of it a builder may hear), the command
 * that runs it, and its files as the harness holds them, by hash, under
 * the run's state directory. No body rides in the run's state. */
export type HiddenTest = { item: string; text: string; command: string; files: LockedFile[] };

/** The hidden share of a run's red-first tests: the share asked for, the
 * seed that chose them (so a resume chooses the same, D44
 * (share-rounds-down)), the tests, and where their record is, as a path from
 * the run's state directory. */
export type HiddenShare = {
  share: number;
  seed: string;
  tests: HiddenTest[];
  archive: string;
  /** `host` when the host half keeps the tests and runs them, out of the
   * builder's container (D57 (fallback-on-a-mac)): then each test here holds
   * its item and text alone, with no command and no file, and the archive is
   * the host's. */
  held_by?: 'host';
};

/** How one hidden test ended over a copy of the build: passed only on exit
 * 0; an exit, a timeout, a start that failed or files that couldn't be
 * written there all fail it. Its output stays in the archive alone. */
export type HiddenOutcome = {
  item: string;
  passed: boolean;
  ended: 'exited' | 'timed_out' | 'not_started';
  exit_code: number | null;
  duration_ms: number;
};

/** One round's hidden tests: how many passed of how many ran, the items
 * whose test failed, each test's outcome, and where the raw output is, as a
 * path from the run's state directory. */
export type HiddenRun = {
  passed: number;
  total: number;
  failed_items: string[];
  results: HiddenOutcome[];
  log: string;
};

/** How one test's command ended on a copy of the seed
 * (`src/tester/seed_check.ts`): it exited, with the tail of what it printed;
 * it ran past its time; it couldn't start; or no copy could be made for it. */
export type SeedRun =
  | { kind: 'exited'; exit_code: number | null; output: string; duration_ms: number }
  | { kind: 'timed_out'; duration_ms: number }
  | { kind: 'not_started'; error: string; duration_ms: number }
  | { kind: 'no_copy'; reason: string };

/** One of the red-first tester's tests after its run on the seed: the
 * contract item it is for, its files as written, the command that runs it,
 * what it checks in the tester's words, and how that run ended. */
export type SeedCheckedTest = {
  item: string;
  files: Array<{ path: string; content: string }>;
  command: string;
  checks: string;
  seed: SeedRun;
};

/** A test the seed check kept. `seen_to_fail` is false only for a constraint
 * (C) item's test that passed on the seed: a guard, kept though it was never
 * seen to fail. */
export type AcceptedTest = SeedCheckedTest & { seen_to_fail: boolean };

/** A test the seed check rejected, and why. `nothing_new`: a scenario (S)
 * item's test that already passes on the seed. `unrunnable`: its command
 * never tried the item. */
export type RejectedTest = SeedCheckedTest & { rejected: 'nothing_new' | 'unrunnable'; reason: string };

/** The red-first tests of a run under `--verify always`, as the harness
 * holds them once the seed check is done: the tester's session, the visible
 * tests it accepted (whose files are in the build root), the hidden share
 * (whose files are not), the ones it rejected, the
 * items the tester left untested, and where the record of all three is, as a
 * path from the run's state directory. */
export type RedFirstRecord = {
  tester: PhaseRecord;
  accepted: AcceptedTest[];
  rejected: RejectedTest[];
  untested: Array<{ item: string; reason: string }>;
  archive: string;
  /** Every file of the visible accepted tests as the harness locked it
   * before the first build: its hash, and the copy a build's edit is undone
   * from. */
  lock: LockedFile[];
  /** The accepted tests kept out of the workspace, run after a green gate. */
  hidden: HiddenShare;
};

/** One file of an accepted red-first test, locked: the item its test is for,
 * its path in the build root, the SHA-256 of its content as placed, and where
 * the harness's copy of it is, as a path from the run's state directory. No
 * commit holds it (D37 (no-caller-commits)); the copy does. */
export type LockedFile = { item: string; path: string; sha256: string; copy: string };

/** A locked file a build changed, put back from the harness's copy before
 * the check ran: `edited` when the build left other content there, `deleted`
 * when it left none. */
export type RestoredTest = { item: string; path: string; was: 'edited' | 'deleted' };

export type RunInput = {
  resume_from: LoopState | null;
};

/** Projection of final loop state; the run's `summary.json` mirrors this. */
export type RunResult = {
  run_id: string;
  status: RunStatus;
  started_at: string;
  completed_at: string | null;
  iterations_completed: number;
  total_usage: UsageTotals;
  total_cost_usd: number;
  builder_cost_usd: number;
  critic_cost_usd: number;
  /** The tester's spend; 0 with the tester off. Additive. */
  tester_cost_usd: number;
  /** The retired prefilter's spend, always 0 now: kept so the result's
   * shape is what it was (D22 (retire-tester-prefilter)). */
  prefilter_cost_usd: number;
  check_duration_ms: number;
  /** How many of the run's builder sessions hit the step limit before they
   * called finish: work handed to the check and critic unverified. The
   * warning a run prints for each goes to stderr, which `--json` silences, so
   * a harness reads it here. Always 0 for a `claude_cli` builder, which has
   * no step limit, and for a critique. */
  builder_max_steps_hits: number;
  final_verdict: Verdict | null;
  /** The run branch teardown left behind because this run's work was never
   * integrated: under `--worktree` without `--git` a converged run has no
   * other copy of its effects, so teardown commits them onto `volley/<run id>`
   * and keeps the branch instead of force-deleting it. Null whenever nothing
   * survived — every non-worktree run, every integrated run, every discarded
   * one. `--json` consumers read it here; the run's `summary.json` mirrors it. */
  salvaged_branch: string | null;
  /** A run, or a critique or a verify, which run no builder. */
  mode: RunMode;
  /** A verify's verdict, and a full run's last tally; absent on every other
   * run and on a critique. Additive. */
  verify?: VerifySummary;
  /** The full run's contract seat's spend, and its verifier's across the
   * run's rounds; absent on every other run, as the seats are. Additive. */
  contract_cost_usd?: number;
  verifier_cost_usd?: number;
  /** The full run's ledger: every review lead the verifier didn't turn into
   * a confirmed failure, reported and never a reason the run went back.
   * Absent on every other run. Additive. */
  ledger?: LedgerEntry[];
  /** The full run's reasons a person might want to look, from a small fixed
   * set, each with its kind and where to look (D64 (attention-reasons)):
   * empty when the run raised none. No reason moves `status` or the exit
   * code, and volley sets no threshold: the caller chooses whether to stop
   * for one. Absent on every other run. Additive. */
  attention?: AttentionReason[];
  /** The full run's hidden tests at its first green gate, or null when none
   * ran: no gate went green, or too few tests to hide one (D46
   * (first-green-hidden)). Absent on every other run. Additive. */
  hidden_first_green?: FirstGreenHidden | null;
  /** The full run's kept tests: every file of a red-first test the tester
   * wrote and the harness placed in the build root, as a path from that
   * root, sorted. They are part of the work and stay when the run ends, so a
   * caller that commits the worktree can tell them from the build's files.
   * Empty when the tester ran none or none was kept; never a hidden test's
   * file (keyframes C12 (hidden-holdout)). Absent on every other run.
   * Additive. */
  tester_files?: string[];
  /** Why a full run that ended `needs_person` stopped for a person: the
   * reason, what it names, and the line that says so, as the run's verdict
   * reads it (a red seed the rounds left red, D68
   * (red-seed-unchanged-stops), says the gate was red before the build).
   * Absent on every other ending and every other run. Additive. */
  needs_person?: NeedsPerson & { line: string };
  /** Where this run keeps its config, summary, trajectory, feedback, verdict,
   * and iterations: `<state_dir>/<run_id>/` under a state root, else the
   * workspace's `.volley/`. Inside the sandbox container it is the container's
   * path, which a harness maps back to the directory it mounted. */
  run_state_dir: string;
};

export type VolleyPhase = 'builder' | 'critic' | 'tester' | 'check' | 'contract' | 'verifier' | 'review';

/** Recoverable domain failures surface as `kind`-tagged Error values (the
 * same discrimination style as fascicle's error taxonomy) so the top-level
 * handler maps them to exit codes without string matching or instanceof. */
export type ConfigError = Error & { kind: 'config_error'; seed_red?: SeedGateKept };

/** Where a red seed gate kept its output: the directory, and the names of
 * the files it wrote there, each directly in it. */
export type SeedGateKept = { dir: string; files: string[] };

export type CheckError = Error & { kind: 'check_error' };

export type PhaseError = Error & {
  kind: 'phase_error';
  phase: VolleyPhase;
  iteration: number;
  cause: unknown;
};

export function config_error(message: string): ConfigError {
  return Object.assign(new Error(message), { kind: 'config_error' as const });
}

/** The seed gate's refusal: a config error, which the plain CLI exits 5 on
 * as on any other, that says it is a red seed and where its output is kept,
 * so protocol mode can end it as a `seed_red` output rather than a broken
 * runner (D5 (seed-red-is-an-output)). */
export function seed_red_error(message: string, kept: SeedGateKept): ConfigError {
  return Object.assign(new Error(message), { kind: 'config_error' as const, seed_red: kept });
}

/** The red seed a config error names, or null for any other error. */
export function seed_red_of_error(err: unknown): SeedGateKept | null {
  if (error_kind(err) !== 'config_error' || typeof err !== 'object' || err === null || !('seed_red' in err)) return null;
  const { seed_red } = err as { seed_red?: SeedGateKept };
  return seed_red ?? null;
}

export function check_error(message: string): CheckError {
  return Object.assign(new Error(message), { kind: 'check_error' as const });
}

/** Wraps a provider/schema failure with the phase and iteration it hit. */
export function phase_error(
  phase: VolleyPhase,
  iteration: number,
  cause: unknown,
): PhaseError {
  const detail = cause instanceof Error ? cause.message : String(cause);
  return Object.assign(
    new Error(`${phase} failed on iteration ${iteration}: ${detail}`),
    { kind: 'phase_error' as const, phase, iteration, cause },
  );
}

export function error_kind(err: unknown): string | null {
  if (typeof err === 'object' && err !== null && 'kind' in err) {
    const kind = (err as { kind: unknown }).kind;
    return typeof kind === 'string' ? kind : null;
  }
  return null;
}

/** Whether a run's status is one it converged on: `success`, or a full
 * run's `satisfied` or `satisfied_unverified`. */
export function converged_status(status: RunStatus): boolean {
  return status === 'success' || status === 'satisfied' || status === 'satisfied_unverified';
}

/** Every directory a full run's seats and its check are kept out of: the
 * state root, where the run's hidden tests sit, then each sealed root
 * (`ResolvedConfig.sealed_roots`). One list for every guard, so a root
 * added here is denied by all of them. */
export function denied_roots(config: Pick<ResolvedConfig, 'state_dir' | 'sealed_roots'>): string[] {
  return [...(config.state_dir !== null ? [config.state_dir] : []), ...(config.sealed_roots ?? [])];
}
