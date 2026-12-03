/**
 * The harness's own check of the verifier's report, with no model call: each
 * command re-run in a clean copy of the build, judged by its exit code alone
 * (D27 (exit-code-reproduction) and D33 (pass-reproduced) in
 * `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/`).
 *
 * The verifier writes each command to exit 0 when the item holds. So:
 *
 * - A `fail`, an item's or a finding's beyond the contract, is confirmed when
 *   its command exits non-zero in two clean copies, one after the other. Exit
 *   0, exit 126 or 127 (the shell couldn't run it, or found no such command),
 *   a command that can't start, or one that runs past its time refutes it, as
 *   does a second run that disagrees with the first. A command ended by a
 *   signal exited no code, which is not 0, and counts as failing.
 * - A refuted command is logged and never runs again: a `fail` that offers it
 *   in a later round, or later in the same report, is dropped without a run.
 *   The log is keyed by the command alone, so a refuted claim can't come back
 *   under another item's id or another finding's slug.
 * - A `pass` runs once in a clean copy. One that doesn't exit 0 there becomes
 *   `cannot_verify`, since "satisfied" rests on `pass` results and later
 *   rounds re-run the same commands as a regression check.
 * - Under a full run, a `pass` that reproduced then runs once more, in a
 *   clean copy of the seed (`seed`), and counts only when it doesn't exit 0
 *   there, as a red-first test must fail on the seed (D58
 *   (pass-touches-build)). A scenario (S) item's `pass` that exits 0 on the
 *   seed too never touched the build, and becomes `cannot_verify`, its check
 *   `passes_on_seed`; a constraint (C) item's stands, marked as a guard, since
 *   a constraint usually says something must keep working (D38
 *   (constraint-guards)). A seed that couldn't be had, or a copy of it that
 *   couldn't be made, leaves the `pass` `seed_unchecked`, which is
 *   `cannot_verify` too: the command was never shown to fail without the
 *   build. With no `seed` given (`volley verify`) a `pass` counts as it
 *   always has.
 * - A `cannot_verify` the seat gave stays as it is, and nothing runs, unless
 *   it is a hand-over (`hand_over`): a command the seat wrote to decide the
 *   item and could not run in its own sandbox, where a browser, a container
 *   or a simulator does not start. The harness runs it as it runs a `pass`:
 *   once in a clean copy, where it must exit 0, and under a full run once on
 *   the seed, where it must not. One that holds becomes a `pass`, marked
 *   `handed_over`; any other stays `cannot_verify`. It never becomes a
 *   `fail`: the seat never saw the command run, so a non-zero exit may be the
 *   command's fault, and nothing unproved sends a build back.
 *
 * From round 2 the run also holds a record of the commands that stood at the
 * last verified round (`RecordedCommand`), and `rerun_recorded` runs every
 * one of them again before any model call, as a regression check: a `pass`
 * that now fails twice opens its item as a confirmed failure, and a failure
 * that now exits 0 is `fixed`. `merge_narrow` puts that beside the
 * verifier's narrow pass over the open items, and `record_commands` writes
 * the record the next round re-runs.
 *
 * Each run gets its own copy (`../build_copy.ts`), so nothing one run writes
 * is seen by the next, and nothing reaches the build. A copy that can't be
 * made leaves a `fail` unchecked, neither confirmed nor refuted and not
 * logged, since its command never ran; a `pass` whose copy can't be made
 * becomes `cannot_verify`.
 *
 * Under a full run every one of these runs, on the build and on the seed,
 * the regression re-run included, starts as the gate check does, with the
 * state root out of reach (`confine`; D77 (reruns-held)): each runs code the
 * builder wrote, and the tail of what a confirmed failure's command printed
 * goes into the next builder's prompt, so a build that printed a file under
 * the state root would hand a hidden test over. A caller may also be asked
 * before each run (`allow`); one it rejects never runs, and is judged as a
 * run with no copy is: neither confirmed nor refuted, and never logged.
 * With neither handed in (`volley verify`), a run starts as it always has.
 *
 * Nothing here throws for what a command did. Only a stop of the run itself
 * propagates, as it does from the check.
 */
import { type CommandLaunch, type CopyOptions, type CopyRun, run_in_copy, with_build_copy } from '../build_copy.js';
import { copied_install_env, linked_install_env } from '../worktree.js';
import type { Finding, ItemResult, ItemStatus, VerifierReport } from './schema.js';

/** How long one re-run may take before it is stopped and counted as a
 * timeout. A command may build the product before it tries it. The verifier's
 * own shell stops a command at the same limit (`./tools.ts`). */
export const REPRODUCE_TIMEOUT_MS = 5 * 60_000;

/** The most of a run's output kept as evidence: its tail, where a failure
 * usually says what it was. */
const OUTPUT_TAIL_CHARS = 4_000;

/** The prefix of a re-run's private directory, so a leftover says whose it
 * was. */
const COPY_PREFIX = 'volley-reproduce-';

/** Exit codes the shell gives a command it couldn't run (126) or couldn't
 * find (127): the item wasn't tried, so they refute a `fail`. */
const NOT_RUN_CODES: ReadonlySet<number> = new Set([126, 127]);

/** One run of a command in a clean copy, as evidence: how it ended, and the
 * tail of what it printed. */
type Attempt =
  | { kind: 'exited'; exit_code: number | null; output: string; duration_ms: number }
  | { kind: 'timed_out'; duration_ms: number }
  | { kind: 'not_started'; error: string; duration_ms: number }
  | { kind: 'no_copy'; reason: string }
  | { kind: 'not_allowed' };

/** One re-run a caller is asked about before it starts: the command, and
 * whether it runs on a copy of the build or of the seed. */
type RerunAsk = { command: string; on: 'build' | 'seed' };

/** A refuted command on the run's record: the command, what it was offered
 * for (an item's id or a finding's slug), and why it was refuted. */
type Refuted = { command: string; subject: string; reason: string };

/** What the harness made of one result or finding. `reproduced`,
 * `not_reproduced`, `passes_on_seed` and `seed_unchecked` are a `pass`'s; `confirmed`, `refuted`, `dropped` and
 * `unchecked` are a `fail`'s; `not_run` is the seat's own `cannot_verify`.
 * `fixed` is the regression re-run's alone: a failure on the record whose
 * command now exits 0 in a clean copy. A `pass` checked on the seed keeps
 * that run as `on_seed`; `guard` marks a constraint item's `pass` that exits
 * 0 there too, kept as a guard never seen to fail. `gate` is a
 * `cannot_verify` whose command is the run's own gate, taken from the gate
 * the harness ran green this round, with what that gate was on the seed. */
type Check =
  | { outcome: 'reproduced'; attempts: Attempt[]; on_seed?: Attempt; guard?: true }
  | { outcome: 'not_reproduced'; attempts: Attempt[]; reason: string }
  | { outcome: 'passes_on_seed'; attempts: Attempt[]; on_seed: Attempt; reason: string }
  | { outcome: 'seed_unchecked'; attempts: Attempt[]; reason: string }
  | { outcome: 'confirmed'; attempts: Attempt[] }
  | { outcome: 'refuted'; attempts: Attempt[]; reason: string }
  | { outcome: 'dropped'; reason: string }
  | { outcome: 'unchecked'; attempts: Attempt[]; reason: string }
  | { outcome: 'fixed'; attempts: Attempt[] }
  | { outcome: 'gate'; seed: 'red' | 'green'; guard?: true; reason: string }
  | { outcome: 'not_run' };

/** An item's result after the harness: `status` is what the harness's own
 * runs support, `claimed` is what the seat said. A `pass` stands only when it
 * reproduced and a `fail` only when it was confirmed; any other stands as
 * `cannot_verify`, its check saying why. `regression` marks a result the
 * regression re-run gave, with the round its command was recorded in; the
 * seat said nothing of it this round, and `claimed` is what the record
 * held. `handed_over` marks a result whose command the seat could not run
 * and the harness did: its `claimed` is `cannot_verify`, and its status is
 * the harness's alone. */
type CheckedResult = {
  item: string;
  status: ItemStatus;
  claimed: ItemStatus;
  command?: string;
  saw: string;
  check: Check;
  regression?: { recorded_in: number };
  handed_over?: true;
};

/** A finding beyond the contract after the harness; `regression` as on a
 * result. */
type CheckedFinding = Finding & { check: Check; regression?: { recorded_in: number } };

/** The report after the harness, and the refuted log to carry into the next
 * round: the one it was handed, with this report's refutations after it. */
type CheckedReport = {
  results: CheckedResult[];
  findings: CheckedFinding[];
  refuted: Refuted[];
};

/** The seed a full run's `pass` is tried on: a checkout of the run's
 * baseline, never written, each run in a copy of its own, with the
 * `node_modules` the build's commands load linked in as the build's is. Or
 * why there is none, in words that finish "the seed ". */
export type SeedOption = { root: string; linked_modules: string | null } | { refused: string };

/** `build_root` is the build the commands are tried on, which is never
 * written: each run gets its own copy of it. */
export type ReproduceOptions = Omit<CopyOptions, 'prefix'> & {
  /** The whole environment each command runs with; nothing is merged in. */
  env: Readonly<Record<string, string>>;
  /** The run's own signal: a stop while a command runs stops the run. */
  abort: AbortSignal;
  /** One run's limit; `REPRODUCE_TIMEOUT_MS` unless the caller says. */
  timeout_ms?: number;
  /** The commands refuted in earlier rounds, which never run again. */
  refuted?: readonly Refuted[];
  /** Under a full run, the seed each reproduced `pass` must fail on (D58
   * (pass-touches-build)). Left out, a `pass` counts on the build alone. */
  seed?: SeedOption;
  /** Under a full run, in a round whose gate the harness ran green: whether
   * a command is that gate, and whether the gate was red on the seed. A
   * `cannot_verify` naming the gate then takes the gate's result
   * (`gate_result`). Left out, a `cannot_verify` stays as the seat gave it. */
  gate?: GateOption;
  /** Under a full run, how each run's shell starts: the gate check's
   * confinement, the state root out of reach (D77 (reruns-held)). Left out,
   * a run starts as it always has. */
  confine?: CommandLaunch;
  /** Asked before each run, on the build and on the seed; anything but yes
   * keeps that run from starting. Left out, nothing is asked. */
  allow?: (rerun: RerunAsk) => Promise<boolean>;
};

/** The round's green gate, for a result that names it. */
export type GateOption = { names: (command: string) => boolean; red_on_seed: boolean };

/** A command as the log keys it: as written, less the space around it. */
function command_key(command: string): string {
  return command.trim();
}

function seconds(ms: number): string {
  return `${String(Math.round(ms / 100) / 10)}s`;
}

function tail(text: string): string {
  return text.length <= OUTPUT_TAIL_CHARS ? text : text.slice(text.length - OUTPUT_TAIL_CHARS);
}

function as_attempt(run: CopyRun): Attempt {
  if (run.kind !== 'exited') return run;
  return {
    kind: 'exited',
    exit_code: run.exit_code,
    output: tail(`${run.stdout}${run.stderr}`),
    duration_ms: run.duration_ms,
  };
}

/** Run `command` once in a fresh copy of the build, or of the seed when
 * `options.build_root` is the seed's (`on`), asking first where the caller
 * asks and confined where it confines. */
async function attempt(command: string, options: ReproduceOptions, on: RerunAsk['on'] = 'build'): Promise<Attempt> {
  const { build_root, linked_modules, keep_out, temp_root, env, abort, confine } = options;
  const timeout_ms = options.timeout_ms ?? REPRODUCE_TIMEOUT_MS;
  if (options.allow !== undefined && !(await options.allow({ command, on }))) return { kind: 'not_allowed' };
  const ran = await with_build_copy(
    {
      build_root,
      linked_modules,
      keep_out,
      prefix: COPY_PREFIX,
      ...(temp_root !== undefined ? { temp_root } : {}),
    },
    async (copy) =>
      run_in_copy({
        command,
        cwd: copy.root,
        // The copy is an install at another path, which pnpm would take for
        // stale and install again (D25 (copied-install-not-reverified)).
        env: { ...env, ...copied_install_env(copy.root, linked_modules) },
        abort,
        timeout_ms,
        ...(confine !== undefined ? { confine } : {}),
      }),
  );
  return ran.ok ? as_attempt(ran.value) : { kind: 'no_copy', reason: ran.reason };
}

/** How a run ended, in words that finish "it ". */
function ended(run: Attempt, timeout_ms: number): string {
  switch (run.kind) {
    case 'exited':
      return run.exit_code === null ? 'was ended by a signal' : `exited ${String(run.exit_code)}`;
    case 'timed_out':
      return `ran past ${seconds(timeout_ms)} and was stopped`;
    case 'not_started':
      return `could not start: ${run.error}`;
    case 'no_copy':
      return `had no copy to run in: ${run.reason}`;
    case 'not_allowed':
      return 'asked to run and was rejected';
  }
}

/** Whether a run never ran the command at all: no copy could be made for
 * it, or the caller rejected it. It shows nothing either way. */
function never_ran(run: Attempt): boolean {
  return run.kind === 'no_copy' || run.kind === 'not_allowed';
}

/** Whether a run shows the item failing: it exited, and not 0, 126 or 127. */
function shows_failure(run: Attempt): boolean {
  if (run.kind !== 'exited') return false;
  return run.exit_code === null || (run.exit_code !== 0 && !NOT_RUN_CODES.has(run.exit_code));
}

/** Why a run that doesn't show the failure refutes it. */
function refutation(run: Attempt, timeout_ms: number): string {
  if (run.kind === 'exited' && run.exit_code === 0) return 'it exited 0 in a clean copy, so the item holds there';
  if (run.kind === 'exited' && run.exit_code === 126) return 'it exited 126 in a clean copy: the shell could not run it';
  if (run.kind === 'exited' && run.exit_code === 127) return 'it exited 127 in a clean copy: no such command';
  return `in a clean copy it ${ended(run, timeout_ms)}`;
}

/** Check one `fail`'s command: dropped if it was refuted before, else run in
 * two clean copies, the second only when the first showed the failure. */
async function check_fail(
  command: string,
  options: ReproduceOptions,
  refuted: readonly Refuted[],
): Promise<Check> {
  const timeout_ms = options.timeout_ms ?? REPRODUCE_TIMEOUT_MS;
  const before = refuted.find((entry) => command_key(entry.command) === command_key(command));
  if (before !== undefined) {
    return { outcome: 'dropped', reason: `refuted before, for ${before.subject}: ${before.reason}` };
  }
  const attempts: Attempt[] = [];
  for (let run = 0; run < 2; run++) {
    const tried = await attempt(command, options);
    attempts.push(tried);
    if (never_ran(tried)) return { outcome: 'unchecked', attempts, reason: `it ${ended(tried, timeout_ms)}` };
    if (!shows_failure(tried)) {
      const [first] = attempts;
      const reason =
        run === 0 || first === undefined
          ? refutation(tried, timeout_ms)
          : `it ${ended(first, timeout_ms)} in one clean copy, then ${ended(tried, timeout_ms)} in another, so it did not fail twice`;
      return { outcome: 'refuted', attempts, reason };
    }
  }
  return { outcome: 'confirmed', attempts };
}

/** Whether an item is a constraint's, by its id: `C3`, not `S3`. */
function is_constraint(item: string): boolean {
  return item.startsWith('C');
}

/** Check a reproduced `pass` on the seed: one run in a clean copy of it.
 * Anything but exit 0 there shows the command needs the build, and the pass
 * counts. Exit 0 there shows it doesn't: a scenario item's pass is not
 * verified, a constraint item's is kept as a guard. No seed, or no copy of
 * it, leaves it unchecked, and not verified. */
async function check_on_seed(item: string, command: string, build: Attempt, options: ReproduceOptions): Promise<Check> {
  const seed = options.seed;
  if (seed === undefined) return { outcome: 'reproduced', attempts: [build] };
  const unchecked = (why: string): Check => ({
    outcome: 'seed_unchecked',
    attempts: [build],
    reason: `the pass was not checked against the seed: ${why}, so the command was never shown to need the build`,
  });
  if ('refused' in seed) return unchecked(`the seed ${seed.refused}`);
  const timeout_ms = options.timeout_ms ?? REPRODUCE_TIMEOUT_MS;
  // The seed's checkout links the build root's install whatever the run, so
  // pnpm must not judge it stale there and try an install: that failure would
  // read as the command needing the build.
  const on_seed = await attempt(
    command,
    {
      ...options,
      build_root: seed.root,
      linked_modules: seed.linked_modules,
      env: { ...options.env, ...linked_install_env(seed.linked_modules) },
    },
    'seed',
  );
  if (never_ran(on_seed)) return unchecked(`it ${ended(on_seed, timeout_ms)}`);
  if (!exited_zero(on_seed)) return { outcome: 'reproduced', attempts: [build], on_seed };
  if (is_constraint(item)) return { outcome: 'reproduced', attempts: [build], on_seed, guard: true };
  return {
    outcome: 'passes_on_seed',
    attempts: [build],
    on_seed,
    reason: 'the pass was not verified: its command exits 0 on a clean copy of the seed too, so it never touched the build',
  };
}

/** Check one `pass`'s command: one run in a clean copy, which must exit 0,
 * then, under a full run, one on the seed, which must not. */
async function check_pass(item: string, command: string, options: ReproduceOptions): Promise<Check> {
  const timeout_ms = options.timeout_ms ?? REPRODUCE_TIMEOUT_MS;
  const tried = await attempt(command, options);
  if (exited_zero(tried)) return check_on_seed(item, command, tried, options);
  return {
    outcome: 'not_reproduced',
    attempts: [tried],
    reason: `the pass was not reproduced: in a clean copy it ${ended(tried, timeout_ms)}`,
  };
}

/**
 * A `cannot_verify` whose command is the run's own gate, in a round whose
 * gate the harness ran green: the seat's sandbox could not run the command
 * to the end, and the harness already has, on this build, with no model
 * call. It is held as any reproduced `pass` is (D58 (pass-touches-build)):
 * a gate that was red on the seed shows the command needs the build, so the
 * pass counts; a gate that was green there too leaves a scenario item not
 * verified and keeps a constraint item as a guard (D38 (constraint-guards)).
 * Nothing runs. Null for any other result. Only a `cannot_verify` is read
 * this way: a `pass` or a `fail` the seat claims is re-run as ever.
 */
function gate_result(
  item: string,
  command: string | undefined,
  gate: GateOption | undefined,
): Pick<CheckedResult, 'status' | 'command' | 'check'> | null {
  if (gate === undefined || command === undefined || !gate.names(command)) return null;
  const seed = gate.red_on_seed ? 'red' : 'green';
  const ran = "the command is the run's own gate, which the harness ran green on this build this round";
  if (seed === 'red') {
    return { status: 'pass', command, check: { outcome: 'gate', seed, reason: `${ran}, and red on the seed` } };
  }
  if (is_constraint(item)) {
    return {
      status: 'pass',
      command,
      check: { outcome: 'gate', seed, guard: true, reason: `${ran}; it was green on the seed too, so it is kept as a guard` },
    };
  }
  return {
    status: 'cannot_verify',
    command,
    check: { outcome: 'gate', seed, reason: `${ran}, but it was green on the seed too, so it never touched the build` },
  };
}

async function check_result(result: ItemResult, options: ReproduceOptions, refuted: Refuted[]): Promise<CheckedResult> {
  const base = { item: result.item, claimed: result.status, saw: result.saw };
  if (result.status === 'cannot_verify') {
    const from_gate = gate_result(result.item, result.command, options.gate);
    if (from_gate !== null) return { ...base, ...from_gate };
    if (result.hand_over === true && result.command !== undefined) {
      const check = await check_pass(result.item, result.command, options);
      return {
        ...base,
        status: check.outcome === 'reproduced' ? 'pass' : 'cannot_verify',
        command: result.command,
        check,
        handed_over: true,
      };
    }
    return {
      ...base,
      status: 'cannot_verify',
      ...(result.command !== undefined ? { command: result.command } : {}),
      check: { outcome: 'not_run' },
    };
  }
  if (result.status === 'pass') {
    const check = await check_pass(result.item, result.command, options);
    return { ...base, status: check.outcome === 'reproduced' ? 'pass' : 'cannot_verify', command: result.command, check };
  }
  const check = await check_fail(result.command, options, refuted);
  if (check.outcome === 'refuted') refuted.push({ command: result.command, subject: result.item, reason: check.reason });
  return { ...base, status: check.outcome === 'confirmed' ? 'fail' : 'cannot_verify', command: result.command, check };
}

/**
 * The verifier's report, each command re-run in clean copies of the build as
 * the rules above say, in the order the report gives them: the items' results
 * first, then the findings. A `fail` refuted early in the report drops a
 * later `fail` that offers the same command. The refuted log handed in is
 * never changed; the one returned carries it forward with this report's
 * refutations added.
 */
export async function reproduce_report(report: VerifierReport, options: ReproduceOptions): Promise<CheckedReport> {
  const refuted: Refuted[] = [...(options.refuted ?? [])];
  const results: CheckedResult[] = [];
  for (const result of report.results) results.push(await check_result(result, options, refuted));
  const findings: CheckedFinding[] = [];
  for (const finding of report.findings) {
    const check = await check_fail(finding.command, options, refuted);
    if (check.outcome === 'refuted') refuted.push({ command: finding.command, subject: finding.slug, reason: check.reason });
    findings.push({ ...finding, check });
  }
  return { results, findings, refuted };
}

/**
 * A command on the run's record: one that stood at the end of a verified
 * round, as the harness's own runs left it. An item's `pass` that reproduced
 * and an item's `fail` or a finding the harness confirmed each leave one; a
 * `cannot_verify` leaves none, since no command of it stands. Rounds after
 * the first re-run every one before any model call (the spec's narrow
 * rounds). `lead` marks a finding the verifier made from a review lead, so a
 * failure it shows again keeps that source (D47 (failure-source)).
 */
export type RecordedCommand = {
  kind: 'item' | 'finding';
  /** The item's id or the finding's slug. */
  subject: string;
  /** A finding's text; an item's is the contract's. */
  text: string;
  status: 'pass' | 'fail';
  command: string;
  saw: string;
  /** The round whose verification left it on the record. */
  round: number;
  lead?: true;
  /** Set on a finding the prober raised (`--probe`), so a failure it shows
   * again is still sent back without its command. */
  probe?: true;
  /** Set once the prober has ruled on the finding after a fix that left its
   * command failing: a finding is ruled on once. */
  ruled?: true;
};

/** What the regression re-run made of the record: each item's result and
 * each finding, in the record's order, marked as the re-run's. */
export type RegressionRun = {
  results: CheckedResult[];
  findings: CheckedFinding[];
};

/** A recorded `pass` after its re-run: it still holds on exit 0, opens the
 * item as a confirmed failure when it now fails twice, and stands as
 * `cannot_verify` on anything else, as a `pass` that doesn't reproduce does
 * (D33 (pass-reproduced)). */
function rerun_pass(entry: RecordedCommand, check: Check, timeout_ms: number): CheckedResult {
  const base = { item: entry.subject, claimed: 'pass' as const, command: entry.command, regression: { recorded_in: entry.round } };
  if (check.outcome === 'refuted' && check.attempts.length === 1 && exited_zero(check.attempts[0])) {
    return { ...base, status: 'pass', saw: entry.saw, check: { outcome: 'reproduced', attempts: check.attempts } };
  }
  if (check.outcome === 'confirmed') {
    const [first] = check.attempts;
    const now = first === undefined ? 'fails' : ended(first, timeout_ms);
    return {
      ...base,
      status: 'fail',
      saw: `a pass in round ${String(entry.round)} (${entry.saw}); in a clean copy it now ${now}, twice`,
      check,
    };
  }
  const reason = 'reason' in check ? check.reason : 'it did not run';
  return {
    ...base,
    status: 'cannot_verify',
    saw: entry.saw,
    check: { outcome: 'not_reproduced', attempts: 'attempts' in check ? check.attempts : [], reason: `the recorded pass was not reproduced: ${reason}` },
  };
}

/** A recorded failure after its re-run: still a confirmed `fail` when it
 * fails twice again, `fixed` on exit 0, and unchecked on anything else, so
 * it no longer stands as confirmed. */
function rerun_failure(check: Check): { status: ItemStatus; check: Check } {
  if (check.outcome === 'confirmed') return { status: 'fail', check };
  if (check.outcome === 'refuted' && check.attempts.length === 1 && exited_zero(check.attempts[0])) {
    return { status: 'pass', check: { outcome: 'fixed', attempts: check.attempts } };
  }
  const reason = 'reason' in check ? check.reason : 'it did not run';
  return {
    status: 'cannot_verify',
    check: { outcome: 'unchecked', attempts: 'attempts' in check ? check.attempts : [], reason: `the recorded failure was not shown again: ${reason}` },
  };
}

function exited_zero(run: Attempt | undefined): boolean {
  return run?.kind === 'exited' && run.exit_code === 0;
}

/**
 * The regression re-run: every command on the record run again in clean
 * copies of the build, in the record's order, with no model call. A recorded
 * `pass` that now fails twice opens its item as a confirmed failure; a
 * recorded failure that now exits 0 is `fixed`, which the verifier's narrow
 * pass then looks at, since the builder was shown that very command.
 */
export async function rerun_recorded(recorded: readonly RecordedCommand[], options: ReproduceOptions): Promise<RegressionRun> {
  const timeout_ms = options.timeout_ms ?? REPRODUCE_TIMEOUT_MS;
  const results: CheckedResult[] = [];
  const findings: CheckedFinding[] = [];
  for (const entry of recorded) {
    // Judged as a `fail` is (D27 (exit-code-reproduction)), but never against
    // the refuted log and never written to it: a recorded `pass` exiting 0 is
    // the item holding, and a recorded failure exiting 0 is the fix, neither
    // of them a seat's claim refuted.
    const check = await check_fail(entry.command, options, []);
    const regression = { recorded_in: entry.round };
    if (entry.kind === 'finding') {
      const after = rerun_failure(check);
      findings.push({ slug: entry.subject, text: entry.text, command: entry.command, saw: entry.saw, check: after.check, regression });
      continue;
    }
    if (entry.status === 'pass') {
      results.push(rerun_pass(entry, check, timeout_ms));
      continue;
    }
    const after = rerun_failure(check);
    results.push({ item: entry.subject, claimed: 'fail', command: entry.command, saw: entry.saw, regression, ...after });
  }
  return { results, findings };
}

/** The items the regression re-run left standing: each whose recorded `pass`
 * reproduced. Every other item is open, for the verifier's narrow pass:
 * one that failed on the record (fixed now or not), one whose pass now
 * fails, and one no command of which stands yet. */
export function standing_items(regression: RegressionRun): Set<string> {
  return new Set(
    regression.results
      .filter((result) => result.claimed === 'pass' && result.status === 'pass')
      .map((result) => result.item),
  );
}

/** One item's result from the two runs of a narrow round: a confirmed `fail`
 * from either stands, the re-run's first, since a reproduced failure is
 * evidence no `pass` of another command undoes (D8 (harness-tallies)); then
 * a `pass` from either, the verifier's first, since it tried the item anew
 * where the re-run tried the command the builder was shown; then whatever
 * either has. */
function merge_result(rerun: CheckedResult | undefined, fresh: CheckedResult | undefined): CheckedResult | undefined {
  if (rerun?.status === 'fail') return rerun;
  if (fresh?.status === 'fail') return fresh;
  if (fresh?.status === 'pass') return fresh;
  if (rerun?.status === 'pass') return rerun;
  return fresh ?? rerun;
}

/**
 * A narrow round's report: the regression re-run's results and the
 * verifier's checked report on the open items, as one report the tally reads.
 * An item gets one result by `merge_result`, in the contract's order; one
 * neither touched gets none. The findings are the re-run's, then the
 * verifier's, less a verifier finding whose slug the re-run confirmed
 * already. The refuted log is the verifier's, or the one handed in when no
 * verifier ran.
 */
export function merge_narrow(
  item_ids: readonly string[],
  regression: RegressionRun,
  fresh: CheckedReport | null,
  refuted: readonly Refuted[],
): CheckedReport {
  const rerun = new Map(regression.results.map((result) => [result.item, result]));
  const tried = new Map((fresh?.results ?? []).map((result) => [result.item, result]));
  const results: CheckedResult[] = [];
  for (const id of item_ids) {
    const merged = merge_result(rerun.get(id), tried.get(id));
    if (merged !== undefined) results.push(merged);
  }
  const confirmed = new Set(
    regression.findings.filter((finding) => finding.check.outcome === 'confirmed').map((finding) => finding.slug),
  );
  const findings = [...regression.findings, ...(fresh?.findings ?? []).filter((finding) => !confirmed.has(finding.slug))];
  return { results, findings, refuted: fresh?.refuted ?? [...refuted] };
}

/**
 * The record a verified round leaves: each item's `pass` or `fail` that
 * stands with a command, then each confirmed finding, as `round`'s. A
 * finding whose slug is in `lead_slugs` is marked as a lead's, and one in
 * `probe_slugs` as the prober's. A `fixed`
 * failure stands as a `pass` of its command, so the next round re-runs it as
 * the regression check it now is.
 */
export function record_commands(
  report: CheckedReport,
  round: number,
  lead_slugs: ReadonlySet<string> = new Set(),
  probe_slugs: ReadonlySet<string> = new Set(),
  ruled_slugs: ReadonlySet<string> = new Set(),
): RecordedCommand[] {
  const recorded: RecordedCommand[] = [];
  for (const result of report.results) {
    if (result.command === undefined || (result.status !== 'pass' && result.status !== 'fail')) continue;
    // A command the re-run found as it was recorded keeps its round.
    const kept = result.status === result.claimed ? result.regression?.recorded_in : undefined;
    recorded.push({
      kind: 'item',
      subject: result.item,
      text: '',
      status: result.status,
      command: result.command,
      saw: result.saw,
      round: kept ?? round,
    });
  }
  for (const finding of report.findings) {
    if (finding.check.outcome !== 'confirmed') continue;
    recorded.push({
      kind: 'finding',
      subject: finding.slug,
      text: finding.text,
      status: 'fail',
      command: finding.command,
      saw: finding.saw,
      round: finding.regression?.recorded_in ?? round,
      ...(lead_slugs.has(finding.slug) ? { lead: true as const } : {}),
      ...(probe_slugs.has(finding.slug) ? { probe: true as const } : {}),
      ...(ruled_slugs.has(finding.slug) ? { ruled: true as const } : {}),
    });
  }
  return recorded;
}

/** One ruling on a disputed finding, as `apply_rulings` takes it. */
export type AppliedRuling =
  | { slug: string; ruling: 'stands' | 'withdraw'; reason: string }
  | { slug: string; ruling: 'rewrite'; reason: string; command: string };

/** What a ruling came to once the harness had acted on it. */
export type RulingRecord = {
  slug: string;
  ruling: 'stands' | 'rewrite' | 'withdraw';
  reason: string;
  /** What became of the finding: it still stands, it is closed (a rewritten
   * command exited 0), it was dropped, or a rewritten command could not be
   * judged and the recorded one stands. */
  outcome: 'stands' | 'closed' | 'dropped' | 'rewrite_unjudged';
};

/**
 * The regression re-run after the prober's rulings on its disputed findings
 * (`run_ruling`), with no model call of its own:
 *
 * - `stands`: the finding stays as the re-run left it, and what the builder
 *   reads of it is the ruling's reason.
 * - `withdraw`: the finding is dropped from the round.
 * - `rewrite`: the new command is run as a recorded failure is (`rerun`).
 *   Exit 0 closes the finding; failing twice leaves it standing under the
 *   new command, with the ruling's reason; anything else proves nothing of
 *   the new command, and the recorded one stands.
 *
 * A finding with no ruling is left as it was.
 */
export async function apply_rulings(
  regression: RegressionRun,
  rulings: readonly AppliedRuling[],
  rerun: (recorded: readonly RecordedCommand[]) => Promise<RegressionRun>,
): Promise<{ regression: RegressionRun; records: RulingRecord[] }> {
  const by_slug = new Map(rulings.map((ruling) => [ruling.slug, ruling]));
  const findings: CheckedFinding[] = [];
  const records: RulingRecord[] = [];
  for (const finding of regression.findings) {
    const ruling = by_slug.get(finding.slug);
    if (ruling === undefined) {
      findings.push(finding);
      continue;
    }
    const base = { slug: ruling.slug, ruling: ruling.ruling, reason: ruling.reason };
    if (ruling.ruling !== 'rewrite') {
      if (ruling.ruling === 'stands') findings.push({ ...finding, saw: ruling.reason });
      records.push({ ...base, outcome: ruling.ruling === 'stands' ? 'stands' : 'dropped' });
      continue;
    }
    const again = await rerun([
      {
        kind: 'finding',
        subject: finding.slug,
        text: finding.text,
        status: 'fail',
        command: ruling.command,
        saw: ruling.reason,
        round: finding.regression?.recorded_in ?? 0,
      },
    ]);
    const rewritten = again.findings[0];
    if (rewritten?.check.outcome === 'fixed') {
      findings.push(rewritten);
      records.push({ ...base, outcome: 'closed' });
    } else if (rewritten?.check.outcome === 'confirmed') {
      findings.push(rewritten);
      records.push({ ...base, outcome: 'stands' });
    } else {
      findings.push(finding);
      records.push({ ...base, outcome: 'rewrite_unjudged' });
    }
  }
  return { regression: { results: regression.results, findings }, records };
}
