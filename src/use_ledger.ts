/**
 * The real-use ledger: every full run (`--verify always`) Rob makes on real
 * work, and his word on whether it was right. Whether v4 is worth having is
 * judged from real use, these marked runs above all, rather than from more
 * headless benchmarks (D54 (build-and-use) in
 * `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/`).
 * The number it exists for is the false-pass count: the runs volley called
 * satisfied that Rob marked wrong, which is what "usable without review"
 * means.
 *
 * It is one append-only file under the state root, `ledger.jsonl`, one JSON
 * object a line. A run appends a `run` entry when it ends: its id, who
 * called it, where its contract, verdict and evidence are, and how it ended.
 * A resumed run appends another, and the latest wins. `volley ledger mark`
 * appends a `mark` entry with the label and the date; a run already marked is
 * refused unless the mark is forced, and the latest mark wins then too.
 * Nothing is ever rewritten in place, so a crash mid-append costs at most
 * the line being written, which a reader skips.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config_error } from './types.js';
import type { ResolvedConfig, RunResult, RunStatus, VerdictStatus } from './types.js';
import { run_state_dir } from './workspace.js';

/** The ledger's file, under the state root. */
export const USE_LEDGER_FILE = 'ledger.jsonl';

/** Rob's word on a run: the result was right to use, or it wasn't. */
export type UseLabel = 'right' | 'wrong';

/** A full run as the ledger records it when it ends. Paths are absolute, so
 * the ledger reads the same from wherever it is opened. */
export type UseRunEntry = {
  kind: 'run';
  run_id: string;
  /** Who called the run: `cli`, `acp`, `protocol`, or `api` for an embedder
   * that named none. */
  caller: string;
  recorded_at: string;
  workspace: string;
  prompt: string;
  status: RunStatus;
  /** The last round's tally, or null when no verifier ran. */
  verdict: VerdictStatus | null;
  run_state_dir: string;
  contract: string | null;
  verdict_file: string | null;
  evidence: string[];
};

/** Rob's label on a run, with the day he gave it. */
export type UseMarkEntry = {
  kind: 'mark';
  run_id: string;
  label: UseLabel;
  marked_on: string;
  forced: boolean;
};

export type UseLedgerEntry = UseRunEntry | UseMarkEntry;

/** One run with its latest record and its latest mark, if any. */
export type UseLedgerRun = { run: UseRunEntry; mark: UseMarkEntry | null };

/** What the ledger comes to: each run, in the order first recorded, and the
 * counts over the marked ones. A false pass is a run whose verdict was
 * `satisfied` or `satisfied_unverified` that Rob marked wrong. */
export type UseLedgerReport = {
  runs: UseLedgerRun[];
  marked: number;
  marked_satisfied: number;
  false_passes: number;
};

function ledger_path(state_root: string): string {
  return join(state_root, USE_LEDGER_FILE);
}

function append(state_root: string, entry: UseLedgerEntry): void {
  mkdirSync(state_root, { recursive: true });
  appendFileSync(ledger_path(state_root), `${JSON.stringify(entry)}\n`);
}

/** Every whole entry in the ledger, in order. A line that doesn't parse, as
 * a torn last line would, is skipped. */
export function read_use_ledger(state_root: string): UseLedgerEntry[] {
  const path = ledger_path(state_root);
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .flatMap((line) => {
      if (line.trim() === '') return [];
      try {
        const entry = JSON.parse(line) as UseLedgerEntry;
        return entry.kind === 'run' || entry.kind === 'mark' ? [entry] : [];
      } catch {
        return [];
      }
    });
}

/**
 * Append a full run's entry, once it has ended, however it ended. Only a run
 * under `--verify always` with a state root is recorded: the ledger is for
 * the full run's verdicts, and a run that keeps its state in the workspace
 * has no root to keep one under. Returns whether it was recorded.
 */
export function record_use_run(
  config: ResolvedConfig,
  result: Pick<RunResult, 'status' | 'verify'>,
  caller: string,
): boolean {
  if (config.verify !== 'always' || config.state_dir === null) return false;
  const run_dir = run_state_dir(config);
  const files = result.verify?.files;
  append(config.state_dir, {
    kind: 'run',
    run_id: config.run_id,
    caller,
    recorded_at: new Date().toISOString(),
    workspace: config.workspace,
    prompt: config.prompt,
    status: result.status,
    verdict: result.verify?.status ?? null,
    run_state_dir: run_dir,
    contract: files === undefined ? null : join(run_dir, files.contract),
    verdict_file: files === undefined ? null : join(run_dir, files.verdict),
    evidence: (files?.evidence ?? []).map((name) => join(run_dir, name)),
  });
  return true;
}

/** The ledger folded by run: the latest record of each and its latest mark,
 * with the counts over the marked runs. A mark for a run the ledger has no
 * record of is left out. */
export function use_ledger_report(state_root: string): UseLedgerReport {
  const runs = new Map<string, UseLedgerRun>();
  for (const entry of read_use_ledger(state_root)) {
    const known = runs.get(entry.run_id);
    if (entry.kind === 'run') runs.set(entry.run_id, { run: entry, mark: known?.mark ?? null });
    else if (known !== undefined) runs.set(entry.run_id, { ...known, mark: entry });
  }
  const all = [...runs.values()];
  const marked = all.filter((run) => run.mark !== null);
  const satisfied = marked.filter(
    (run) => run.run.verdict === 'satisfied' || run.run.verdict === 'satisfied_unverified',
  );
  return {
    runs: all,
    marked: marked.length,
    marked_satisfied: satisfied.length,
    false_passes: satisfied.filter((run) => run.mark?.label === 'wrong').length,
  };
}

/**
 * Mark a recorded run `right` or `wrong`, dated today. A run the ledger has
 * no record of is refused, and so is one already marked, unless `force`,
 * which appends a new mark that wins over the old. A label that is neither
 * word is refused by name.
 */
export function mark_use_run(
  state_root: string,
  run_id: string,
  label: string,
  options: { force?: boolean; today?: Date } = {},
): UseMarkEntry {
  if (label !== 'right' && label !== 'wrong') {
    throw config_error(`volley ledger mark takes right or wrong; got: ${JSON.stringify(label)}`);
  }
  const run = use_ledger_report(state_root).runs.find((entry) => entry.run.run_id === run_id);
  if (run === undefined) {
    throw config_error(
      `run ${run_id} is not in the ledger at ${ledger_path(state_root)}: only a run under --verify always is ` +
        'recorded there. Check the id, or pass --state-dir the root the run was started under',
    );
  }
  if (run.mark !== null && options.force !== true) {
    throw config_error(
      `run ${run_id} was already marked ${run.mark.label} on ${run.mark.marked_on}; pass --force to mark it again`,
    );
  }
  const entry: UseMarkEntry = {
    kind: 'mark',
    run_id,
    label,
    marked_on: (options.today ?? new Date()).toISOString().slice(0, 10),
    forced: run.mark !== null,
  };
  append(state_root, entry);
  return entry;
}
