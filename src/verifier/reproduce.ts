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
 * - A `cannot_verify` the seat gave stays as it is, and nothing runs.
 *
 * Each run gets its own copy (`../build_copy.ts`), so nothing one run writes
 * is seen by the next, and nothing reaches the build. A copy that can't be
 * made leaves a `fail` unchecked, neither confirmed nor refuted and not
 * logged, since its command never ran; a `pass` whose copy can't be made
 * becomes `cannot_verify`.
 *
 * Nothing here throws for what a command did. Only a stop of the run itself
 * propagates, as it does from the check.
 */
import { type CopyOptions, type CopyRun, run_in_copy, with_build_copy } from '../build_copy.js';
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
  | { kind: 'no_copy'; reason: string };

/** A refuted command on the run's record: the command, what it was offered
 * for (an item's id or a finding's slug), and why it was refuted. */
type Refuted = { command: string; subject: string; reason: string };

/** What the harness made of one result or finding. `reproduced` and
 * `not_reproduced` are a `pass`'s; `confirmed`, `refuted`, `dropped` and
 * `unchecked` are a `fail`'s; `not_run` is the seat's own `cannot_verify`. */
type Check =
  | { outcome: 'reproduced'; attempts: Attempt[] }
  | { outcome: 'not_reproduced'; attempts: Attempt[]; reason: string }
  | { outcome: 'confirmed'; attempts: Attempt[] }
  | { outcome: 'refuted'; attempts: Attempt[]; reason: string }
  | { outcome: 'dropped'; reason: string }
  | { outcome: 'unchecked'; attempts: Attempt[]; reason: string }
  | { outcome: 'not_run' };

/** An item's result after the harness: `status` is what the harness's own
 * runs support, `claimed` is what the seat said. A `pass` stands only when it
 * reproduced and a `fail` only when it was confirmed; any other stands as
 * `cannot_verify`, its check saying why. */
type CheckedResult = {
  item: string;
  status: ItemStatus;
  claimed: ItemStatus;
  command?: string;
  saw: string;
  check: Check;
};

/** A finding beyond the contract after the harness. */
type CheckedFinding = Finding & { check: Check };

/** The report after the harness, and the refuted log to carry into the next
 * round: the one it was handed, with this report's refutations after it. */
type CheckedReport = {
  results: CheckedResult[];
  findings: CheckedFinding[];
  refuted: Refuted[];
};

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
};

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

/** Run `command` once in a fresh copy of the build. */
async function attempt(command: string, options: ReproduceOptions): Promise<Attempt> {
  const { build_root, linked_modules, keep_out, temp_root, env, abort } = options;
  const timeout_ms = options.timeout_ms ?? REPRODUCE_TIMEOUT_MS;
  const ran = await with_build_copy(
    {
      build_root,
      linked_modules,
      keep_out,
      prefix: COPY_PREFIX,
      ...(temp_root !== undefined ? { temp_root } : {}),
    },
    async (copy) => run_in_copy({ command, cwd: copy.root, env, abort, timeout_ms }),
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
  }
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
    if (tried.kind === 'no_copy') return { outcome: 'unchecked', attempts, reason: `it ${ended(tried, timeout_ms)}` };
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

/** Check one `pass`'s command: one run in a clean copy, which must exit 0. */
async function check_pass(command: string, options: ReproduceOptions): Promise<Check> {
  const timeout_ms = options.timeout_ms ?? REPRODUCE_TIMEOUT_MS;
  const tried = await attempt(command, options);
  if (tried.kind === 'exited' && tried.exit_code === 0) return { outcome: 'reproduced', attempts: [tried] };
  return {
    outcome: 'not_reproduced',
    attempts: [tried],
    reason: `the pass was not reproduced: in a clean copy it ${ended(tried, timeout_ms)}`,
  };
}

async function check_result(result: ItemResult, options: ReproduceOptions, refuted: Refuted[]): Promise<CheckedResult> {
  const base = { item: result.item, claimed: result.status, saw: result.saw };
  if (result.status === 'cannot_verify') {
    return {
      ...base,
      status: 'cannot_verify',
      ...(result.command !== undefined ? { command: result.command } : {}),
      check: { outcome: 'not_run' },
    };
  }
  if (result.status === 'pass') {
    const check = await check_pass(result.command, options);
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
