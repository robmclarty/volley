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
 *
 * A run's entry also keeps its attention reasons (D64 (attention-reasons),
 * `./attention.ts`), and a mark may say whether a person looked at the run
 * and whether the look was worth it. The report counts that for each kind
 * of reason, and for the runs that raised none, so the set is tuned on real
 * runs: a kind people look at and find nothing under is noise, and a look
 * that was worth it on a run that raised nothing is a reason the set lacks.
 * An entry recorded before the reasons existed has them read from its run
 * folder, while the folder stands.
 *
 * A mark may also keep a lesson: what the run got wrong, in the person's
 * words (D66 (lessons-to-the-project), keyframes D14
 * (lessons-to-the-project)). Every seat starts fresh, so a mistake a person
 * corrects once is made again unless the project's own files say otherwise.
 * `volley ledger lessons` prints each unfiled lesson as a proposed item in
 * keyframes form, and a person files it: a checkable one as a C or S item in
 * the project's `keyframes.md`, a habit as a line in its `AGENTS.md`. volley
 * writes neither file, and nothing under a workspace: a rule no person
 * approved would be one seat steering the next. `lessons --filed <run-id>`
 * appends a `filed` entry, which takes the lesson off the list.
 *
 * A caller that gives each run a state root of its own, as runciter does at
 * `<run_dir>/volley`, leaves one ledger a run, and a count over one root
 * counts one run. Each ledger stays where it is, under the root every guard
 * that keeps a builder out of it is keyed on, and `--under <dir>` reads many
 * (D17 (ledger-read-under), D23 (under-three-levels) in
 * `.plumbbob/builds/2026-11-28-runciter-0-5-1-say-what-volley-knows-on-the-wire/`):
 * every `ledger.jsonl` within three levels of the directory, following no
 * link. The report is the roots' reports joined, a mark is appended to the
 * ledger of the root that holds the run, and so is a lesson's filing.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import type { Dirent } from 'node:fs';
import { join, resolve } from 'node:path';
import { ATTENTION_KINDS } from './attention.js';
import type { AttentionKind, AttentionReason } from './attention.js';
import { read_attention } from './summary.js';
import { config_error } from './types.js';
import type { ResolvedConfig, RunResult, RunStatus, VerdictStatus } from './types.js';
import { run_state_dir } from './workspace.js';

/** The ledger's file, under the state root. */
export const USE_LEDGER_FILE = 'ledger.jsonl';

/** Rob's word on a run: the result was right to use, or it wasn't. */
export type UseLabel = 'right' | 'wrong';

/** Whether a person looked at a run, and whether the look was worth it:
 * `worth`, they looked and it was; `wasted`, they looked and it wasn't;
 * `none`, they didn't look. */
const USE_LOOKS = ['worth', 'wasted', 'none'] as const;
export type UseLook = (typeof USE_LOOKS)[number];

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
  /** The run's attention reasons, empty when it raised none. Absent on an
   * entry recorded before volley listed them. */
  attention?: AttentionReason[];
};

/** Rob's label on a run, with the day he gave it. */
export type UseMarkEntry = {
  kind: 'mark';
  run_id: string;
  label: UseLabel;
  marked_on: string;
  forced: boolean;
  /** Whether a person looked and whether it was worth it. Absent when the
   * mark didn't say. */
  look?: UseLook;
  /** What the run got wrong, in the person's words, for the project to
   * keep. Absent when the mark gave none. */
  lesson?: string;
};

/** A person's word that a run's lesson is filed in its project, with the
 * day they said so. It is about the lesson the run's mark held then: a
 * later mark with another lesson is unfiled again. */
export type UseFiledEntry = { kind: 'filed'; run_id: string; filed_on: string };

export type UseLedgerEntry = UseRunEntry | UseMarkEntry | UseFiledEntry;

/** One unfiled lesson, as `volley ledger lessons` prints it: the run and
 * the workspace it came from, the mark that holds it, and the item volley
 * proposes for the project, in keyframes form, for a person to edit and
 * file. */
export type UseLesson = {
  run_id: string;
  workspace: string;
  label: UseLabel;
  marked_on: string;
  lesson: string;
  proposed: string;
};

/** One run with its latest record, its latest mark, if any, and its
 * attention reasons: the entry's own, or what its run folder gives for an
 * entry that predates them. */
export type UseLedgerRun = { run: UseRunEntry; mark: UseMarkEntry | null; attention: AttentionReason[] };

/** How the looks went over the runs in one row of the report: how many runs
 * the row holds, how many of them a person looked at, and how many of those
 * looks were worth it. */
export type LookCount = { runs: number; looked: number; worth: number };

/** What the ledger comes to: each run, in the order first recorded, and the
 * counts over the marked ones. A false pass is a run whose verdict was
 * `satisfied` or `satisfied_unverified` that Rob marked wrong. */
export type UseLedgerReport = {
  runs: UseLedgerRun[];
  marked: number;
  marked_satisfied: number;
  false_passes: number;
  /** For each kind of attention reason, the runs that raised it. A run that
   * raised two kinds counts under both, since a mark is on the run. */
  attention: Record<AttentionKind, LookCount>;
  /** The runs that raised no reason: a look that was worth it here is one
   * no reason pointed at. */
  no_attention: LookCount;
};

function is_look(value: string): value is UseLook {
  return (USE_LOOKS as readonly string[]).includes(value);
}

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
        return entry.kind === 'run' || entry.kind === 'mark' || entry.kind === 'filed' ? [entry] : [];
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
  result: Pick<RunResult, 'status' | 'verify' | 'attention'>,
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
    // A run that threw has no result to carry them, so its folder is read.
    attention: result.attention ?? read_attention(run_dir),
  });
  return true;
}

/** One ledger folded by run: the latest record of each and its latest mark.
 * A mark for a run the ledger has no record of is left out. */
function fold_runs(state_root: string): UseLedgerRun[] {
  const runs = new Map<string, Omit<UseLedgerRun, 'attention'>>();
  for (const entry of read_use_ledger(state_root)) {
    const known = runs.get(entry.run_id);
    if (entry.kind === 'run') runs.set(entry.run_id, { run: entry, mark: known?.mark ?? null });
    else if (entry.kind === 'mark' && known !== undefined) runs.set(entry.run_id, { ...known, mark: entry });
  }
  return [...runs.values()].map(
    (run): UseLedgerRun => ({ ...run, attention: run.run.attention ?? read_attention(run.run.run_state_dir) }),
  );
}

/** The ledger folded by run, with the counts over the marked runs. */
export function use_ledger_report(state_root: string): UseLedgerReport {
  return report_of(fold_runs(state_root));
}

/** How many levels below `--under`'s directory a `ledger.jsonl` may sit and
 * still be read: `<dir>/<run>/volley/ledger.jsonl` is the third (D23
 * (under-three-levels)). */
const UNDER_LEVELS = 3;

/**
 * Every state root under `dir` that holds a ledger: each directory with a
 * `ledger.jsonl` of its own no more than three levels below `dir`, the
 * directory itself included, in path order. No link is followed, to a
 * directory or to a ledger, so the walk reads only what is under `dir`, and
 * nothing deeper is opened: a run's own folders sit below the third level. A
 * `dir` that isn't a directory is refused by name.
 */
export function find_use_ledgers(dir: string): string[] {
  const top = resolve(dir);
  let is_dir = false;
  try {
    is_dir = statSync(top).isDirectory();
  } catch {
    // Named below.
  }
  if (!is_dir) throw config_error(`--under needs a directory that holds runs' state roots; this is not one: ${top}`);
  const roots: string[] = [];
  const visit = (at: string, level: number): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(at, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      // A link is neither a file nor a directory here, so none is followed.
      if (entry.isFile() && entry.name === USE_LEDGER_FILE) roots.push(at);
      else if (entry.isDirectory() && level < UNDER_LEVELS) visit(join(at, entry.name), level + 1);
    }
  };
  visit(top, 1);
  return roots.toSorted();
}

/** The ledgers under `dir` as one report (`find_use_ledgers`): every root's
 * runs, each with the mark its own ledger holds, and the counts over them
 * all, with the roots that were read. */
export function use_ledger_report_under(dir: string): UseLedgerReport & { roots: string[] } {
  const roots = find_use_ledgers(dir);
  return { ...report_of(roots.flatMap(fold_runs)), roots };
}

/** The one root under `dir` whose ledger holds `wanted`, for a command that
 * appends to it. None, or more than one, is refused with what to do. */
function root_holding(dir: string, run_id: string, wanted: (root: string) => boolean): string {
  const roots = find_use_ledgers(dir);
  const holding = roots.filter(wanted);
  const [root] = holding;
  if (root === undefined) {
    throw config_error(
      `run ${run_id} is in none of the ${String(roots.length)} ledger(s) within ${String(UNDER_LEVELS)} levels of ` +
        `${resolve(dir)}: only a run under --verify always is recorded. Check the id against volley ledger --under, ` +
        'or pass --state-dir the root the run was started under',
    );
  }
  if (holding.length > 1) {
    throw config_error(
      `run ${run_id} is in more than one ledger under ${resolve(dir)} (${holding.join(', ')}): ` +
        'pass --state-dir the one you mean',
    );
  }
  return root;
}

/** `mark_use_run` for a run under `dir`: the mark is appended to the ledger
 * of the root that holds the run, which comes back with it. */
export function mark_use_run_under(
  dir: string,
  run_id: string,
  label: string,
  options: Parameters<typeof mark_use_run>[3] = {},
): { mark: UseMarkEntry; state_root: string } {
  const state_root = root_holding(dir, run_id, (root) => fold_runs(root).some((run) => run.run.run_id === run_id));
  return { mark: mark_use_run(state_root, run_id, label, options), state_root };
}

/** `use_ledger_lessons` over every ledger under `dir`, root by root. */
export function use_ledger_lessons_under(dir: string): UseLesson[] {
  return find_use_ledgers(dir).flatMap(use_ledger_lessons);
}

/** `file_use_lesson` for a run under `dir`: recorded in the ledger of the
 * root whose run holds the lesson. */
export function file_use_lesson_under(dir: string, run_id: string, options: { today?: Date } = {}): UseFiledEntry {
  const root = root_holding(dir, run_id, (at) => fold_lessons(at).some((lesson) => lesson.run.run_id === run_id));
  return file_use_lesson(root, run_id, options);
}

/** The counts over a set of folded runs. */
function report_of(all: UseLedgerRun[]): UseLedgerReport {
  const marked = all.filter((run) => run.mark !== null);
  const satisfied = marked.filter(
    (run) => run.run.verdict === 'satisfied' || run.run.verdict === 'satisfied_unverified',
  );
  return {
    runs: all,
    marked: marked.length,
    marked_satisfied: satisfied.length,
    false_passes: satisfied.filter((run) => run.mark?.label === 'wrong').length,
    attention: Object.fromEntries(
      ATTENTION_KINDS.map((kind) => [
        kind,
        look_count(all.filter((run) => run.attention.some((reason) => reason.kind === kind))),
      ]),
    ) as Record<AttentionKind, LookCount>,
    no_attention: look_count(all.filter((run) => run.attention.length === 0)),
  };
}

function look_count(runs: readonly UseLedgerRun[]): LookCount {
  const looked = runs.filter((run) => run.mark?.look === 'worth' || run.mark?.look === 'wasted');
  return { runs: runs.length, looked: looked.length, worth: looked.filter((run) => run.mark?.look === 'worth').length };
}

/**
 * Mark a recorded run `right` or `wrong`, dated today, with whether a person
 * looked at it when `look` says. A run the ledger has no record of is
 * refused, and so is one already marked, unless `force`, which appends a new
 * mark that wins over the old. One mark needs no force: the same label again
 * with a look, on a mark that had none, since it adds to what was said and
 * takes nothing back. A label that is neither word is refused by name, and
 * so is a look outside its three.
 */
export function mark_use_run(
  state_root: string,
  run_id: string,
  label: string,
  options: { force?: boolean; today?: Date; look?: string; lesson?: string } = {},
): UseMarkEntry {
  if (label !== 'right' && label !== 'wrong') {
    throw config_error(`volley ledger mark takes right or wrong; got: ${JSON.stringify(label)}`);
  }
  const look = options.look;
  if (look !== undefined && !is_look(look)) {
    throw config_error(
      `--look takes worth (a person looked and it was worth it), wasted (they looked and it wasn't) or none ` +
        `(they didn't look); got: ${JSON.stringify(look)}`,
    );
  }
  const run = use_ledger_report(state_root).runs.find((entry) => entry.run.run_id === run_id);
  if (run === undefined) {
    throw config_error(
      `run ${run_id} is not in the ledger at ${ledger_path(state_root)}: only a run under --verify always is ` +
        'recorded there. Check the id, or pass --state-dir the root the run was started under',
    );
  }
  const lesson = options.lesson?.trim().replace(/\s+/g, ' ');
  if (lesson !== undefined && lesson === '') {
    throw config_error('--lesson needs the lesson: what the run got wrong, in a sentence a later run could be held to');
  }
  // The same label again, giving a look or a lesson the mark lacked and
  // changing neither: it adds to what was said.
  const before = run.mark;
  const adds =
    before !== null &&
    before.label === label &&
    (look !== undefined || lesson !== undefined) &&
    (look === undefined || before.look === undefined) &&
    (lesson === undefined || before.lesson === undefined);
  if (before !== null && options.force !== true && !adds) {
    throw config_error(
      `run ${run_id} was already marked ${before.label}${before.look === undefined ? '' : `, look ${before.look},`} ` +
        `on ${before.marked_on}${before.lesson === undefined ? '' : ', with a lesson'}; pass --force to mark it again`,
    );
  }
  const entry: UseMarkEntry = {
    kind: 'mark',
    run_id,
    label,
    marked_on: (options.today ?? new Date()).toISOString().slice(0, 10),
    forced: before !== null && !adds,
    // A mark that says nothing of the look or the lesson keeps the one it
    // replaces.
    ...(look !== undefined ? { look } : before?.look !== undefined ? { look: before.look } : {}),
    ...(lesson !== undefined ? { lesson } : before?.lesson !== undefined ? { lesson: before.lesson } : {}),
  };
  append(state_root, entry);
  return entry;
}

/** Words that carry no meaning a slug needs. */
const SLUG_SKIPPED: ReadonlySet<string> = new Set(['a', 'an', 'the', 'of', 'to', 'in', 'on', 'for', 'and', 'or', 'is', 'it', 'be', 'that', 'this']);

/** A slug for a lesson: its first few words that say something, lower-case
 * and joined by hyphens. */
function lesson_slug(lesson: string): string {
  const words = lesson
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== '' && !SLUG_SKIPPED.has(word));
  return words.slice(0, 4).join('-') || 'lesson';
}

/** Whether a lesson reads as a rule that must always hold (a C item) or as
 * a behaviour that must work (an S item). It is a guess from the wording,
 * for the person filing it to correct. */
function lesson_kind(lesson: string): 'C' | 'S' {
  return /\b(never|always|only|must|no|not|don't|doesn't|without|every|nothing)\b/i.test(lesson) ? 'C' : 'S';
}

/** A lesson as an item in keyframes form: its kind with the number left for
 * the project (`C?`), a slug, the lesson, and where it came from. */
function proposed_item(lesson: string, run_id: string, mark: UseMarkEntry): string {
  return (
    `- **${lesson_kind(lesson)}? (${lesson_slug(lesson)})**: ${lesson}\n` +
    `  - because: volley run ${run_id} was marked ${mark.label} on ${mark.marked_on}.`
  );
}

/** The ledger folded to its lessons: for each run, its latest mark's lesson
 * and whether a `filed` entry came after the mark that first held it. */
function fold_lessons(state_root: string): Array<{ run: UseRunEntry; mark: UseMarkEntry; lesson: string; filed: boolean }> {
  const runs = new Map<string, UseRunEntry>();
  const held = new Map<string, { mark: UseMarkEntry; lesson: string; filed: boolean }>();
  for (const entry of read_use_ledger(state_root)) {
    if (entry.kind === 'run') runs.set(entry.run_id, entry);
    else if (entry.kind === 'mark') {
      const known = held.get(entry.run_id);
      if (entry.lesson === undefined) held.delete(entry.run_id);
      else held.set(entry.run_id, { mark: entry, lesson: entry.lesson, filed: known?.lesson === entry.lesson && known.filed });
    } else {
      const known = held.get(entry.run_id);
      if (known !== undefined) held.set(entry.run_id, { ...known, filed: true });
    }
  }
  return [...held].flatMap(([run_id, lesson]) => {
    const run = runs.get(run_id);
    return run === undefined ? [] : [{ run, ...lesson }];
  });
}

/** Every lesson no one has filed yet, in the order first marked, each with
 * the item volley proposes for it. Reads the ledger and writes nothing. */
export function use_ledger_lessons(state_root: string): UseLesson[] {
  return fold_lessons(state_root)
    .filter((held) => !held.filed)
    .map(({ run, mark, lesson }) => ({
      run_id: run.run_id,
      workspace: run.workspace,
      label: mark.label,
      marked_on: mark.marked_on,
      lesson,
      proposed: proposed_item(lesson, run.run_id, mark),
    }));
}

/**
 * Record that a person filed a run's lesson in its project, dated today, so
 * it leaves the list. volley takes their word: it reads no project file to
 * check. A run with no lesson waiting is refused, with what to check.
 */
export function file_use_lesson(state_root: string, run_id: string, options: { today?: Date } = {}): UseFiledEntry {
  const held = fold_lessons(state_root).find((lesson) => lesson.run.run_id === run_id);
  if (held === undefined) {
    throw config_error(
      `run ${run_id} has no lesson in the ledger at ${ledger_path(state_root)}: check the id against volley ledger lessons, ` +
        'or keep one with volley ledger mark <run-id> wrong --lesson <text>',
    );
  }
  if (held.filed) throw config_error(`run ${run_id}'s lesson was already filed; volley ledger lessons lists the ones still waiting`);
  const entry: UseFiledEntry = {
    kind: 'filed',
    run_id,
    filed_on: (options.today ?? new Date()).toISOString().slice(0, 10),
  };
  append(state_root, entry);
  return entry;
}
