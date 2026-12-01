/**
 * What a full run's seats leave running, found and stopped when the run ends.
 *
 * A `claude_cli` seat that runs commands (the sandboxed builder, the
 * verifier) can start a process that outlives it. A test runner launches a
 * browser into a process group of its own, and when the launch hangs, as
 * headless Chromium does inside the seat's sandbox, the runner gives up and
 * the browser stays: in three live runs each run left eight of them, with
 * init for a parent. Stopping the seat's process group, which fascicle does,
 * never reaches them.
 *
 * So each of those seats' sessions, and each command the harness itself runs
 * under a full run (the gate check, a test in a throwaway copy, a verifier's
 * command run again), carries `VOLLEY_RUN_ID=<run id>.<nonce>`
 * (`run_mark_env`), the nonce being this volley process's own. Everything
 * they start inherits it, and when the run ends `sweep_strays` looks for
 * every live process of volley's own user that still carries that mark and
 * stops it: SIGTERM, then SIGKILL after a short grace for the ones a second
 * look still finds carrying it.
 *
 * Not marked: a seat on a provider other than `claude_cli`, whose commands
 * run through volley's own tools or in the container, and the container's
 * host half.
 *
 * What is never signalled:
 *
 * - a process that doesn't carry this process's mark for this run in its
 *   environment. Nothing is found by name, directory or parent, and the mark
 *   as an argument (`grep VOLLEY_RUN_ID=<mark>`) is told from the mark in the
 *   environment. Another volley working under the same run id has another
 *   nonce, so its sessions are never this sweep's;
 * - volley itself and every ancestor of it, so a volley started from inside a
 *   marked session never stops its own parents;
 * - another user's process, a process group, and pids 0 and 1. Each stray gets
 *   the signal by its own pid.
 *
 * The look is one `ps -A -E` on macOS, the only thing there that reads another
 * process's environment, and `/proc/<pid>/environ` wherever there is a
 * `/proc`. `ps` is setuid on macOS and no Seatbelt sandbox will start it, so a
 * volley that itself runs inside one can't look: then nothing is swept, and
 * the caller is told once. Two limits of `ps` there: it shows no environment
 * for Apple's own binaries, so a stray `/bin/sh` or `/bin/sleep` isn't seen,
 * and it prints the environment with nothing between its variables but
 * spaces, so a variable whose value itself holds ` VOLLEY_RUN_ID=<mark> `
 * reads as the mark. The nonce makes that a process that copied this run's
 * mark into a value on purpose.
 *
 * A sweep never throws and never changes a run's result. A host that marks
 * the run itself (`HOST_RUN_VARS` in `./engine.ts`) sweeps on its own account
 * after volley has exited; this is for a run nobody hosts, and for what can be
 * stopped before the host gets to it.
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

/** The variable a full run marks its command-running seats with. */
export const RUN_MARK_VAR = 'VOLLEY_RUN_ID';

/** A run id a sweep will look for: the characters `--run-id` allows, and
 * nothing a token's boundary could be confused by. */
const RUN_ID_SHAPE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/** This process's own part of every mark it makes. A run id names a run,
 * not a process: `volley resume` and `--run-id` let a second volley work
 * under an id while the first is still alive, and two repos can share a
 * hand-picked id. A mark that was the id alone would have whichever ended
 * first stop the other's live seats. */
const PROCESS_NONCE = randomBytes(8).toString('hex');

/** The mark this process puts on `run_id`'s sessions and commands: the run
 * id, then this process's own nonce. A sweep looks for exactly this, so it
 * only ever finds what this process started. */
export function run_mark(run_id: string): string {
  return `${run_id}.${PROCESS_NONCE}`;
}

/** What a seat's session, or a command the harness runs, adds to its
 * environment so the run can find what it starts. */
export function run_mark_env(run_id: string): Record<string, string> {
  return { [RUN_MARK_VAR]: run_mark(run_id) };
}

/** One process and its parent, of every process the look could list. */
export type SeenProcess = { pid: number; ppid: number };

/** A process of volley's own user whose environment holds the run's id, with a
 * short name for the report. */
export type Carrier = { pid: number; name: string };

export type StrayLook = { processes: SeenProcess[]; carriers: Carrier[] };

/** Which live processes carry `token` (`VOLLEY_RUN_ID=<id>`) in their
 * environment. Rejects when the system can't be asked; the sweep then signals
 * nothing. */
export type StrayProbe = (token: string) => Promise<StrayLook>;

// --- macOS: ps -E ------------------------------------------------------------

/** By its absolute path, so no `PATH` can put another program in its place. */
const PS = '/bin/ps';
/** Nothing of volley's environment: no seat key, and no mark, so `ps` never
 * lists itself as a carrier. */
const TOOL_ENV: Readonly<Record<string, string>> = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' };
const PS_TIMEOUT_MS = 10_000;
/** Every process's whole environment: a few hundred kilobytes on a desktop. */
const PS_MAX_BYTES = 64 * 1024 * 1024;

/** One line of the look: the process, its parent, its real user, and its
 * command line with its environment after it. */
export type PsEntry = { pid: number; ppid: number; ruid: number; text: string };

/** Three right-aligned numbers, then one space and the rest (absent for a
 * zombie). */
const LOOK_LINE = /^\s*(\d+)\s+(\d+)\s+(\d+)(?: (.*))?$/;

/** Parse `ps -A -E -ww -o pid=,ppid=,ruid=,command=`, skipping any line that
 * doesn't fit. `ps` writes a newline inside a value as `\012`, so one process
 * is always one line. */
export function parse_ps_environment(out: string): PsEntry[] {
  return out.split('\n').flatMap((line) => {
    const match = LOOK_LINE.exec(line);
    if (match?.[1] === undefined || match[2] === undefined || match[3] === undefined) return [];
    return [{ pid: Number(match[1]), ppid: Number(match[2]), ruid: Number(match[3]), text: match[4] ?? '' }];
  });
}

function is_boundary(char: string | undefined): boolean {
  return char === undefined || /\s/.test(char);
}

/** Whether `text` holds `token` whole: with whitespace, or an end of the text,
 * on each side of it. An id that another id begins with doesn't match. */
export function holds_token(text: string, token: string): boolean {
  for (let at = text.indexOf(token); at !== -1; at = text.indexOf(token, at + 1)) {
    if (is_boundary(text[at - 1]) && is_boundary(text[at + token.length])) return true;
  }
  return false;
}

/** One pid, one space, and the rest of the line, as `-o pid=,args=` and
 * `-o pid=,ucomm=` print them. */
const PID_LINE = /^\s*(\d+)(?: (.*))?$/;

export function parse_ps_by_pid(out: string): Map<number, string> {
  return new Map(
    out.split('\n').flatMap((line): [number, string][] => {
      const match = PID_LINE.exec(line);
      return match?.[1] === undefined ? [] : [[Number(match[1]), (match[2] ?? '').trimEnd()]];
    }),
  );
}

/** Whether the token is in a process's environment, given its line of the
 * look and its command line alone: the line begins with the command line,
 * whole, and the token is in what follows. False when the command line doesn't
 * begin the line (the process exec'd between the calls, or exited): nothing is
 * proved, and it isn't a carrier. */
export function carries_in_environment(text: string, args: string, token: string): boolean {
  if (!text.startsWith(args)) return false;
  const rest = text.slice(args.length);
  return is_boundary(rest[0]) && holds_token(rest, token);
}

type PsResult = { code: number | null; stdout: string };

/** Run `ps` to its end. Rejects when it can't start (EPERM under a Seatbelt
 * sandbox), runs past its time, or prints more than is kept: a list that was
 * cut is no list, since the row it lost may be volley's own parent. */
function ps(args: ReadonlyArray<string>): Promise<PsResult> {
  return new Promise((resolve_promise, reject) => {
    execFile(
      PS,
      [...args],
      { env: { ...TOOL_ENV }, timeout: PS_TIMEOUT_MS, maxBuffer: PS_MAX_BYTES, encoding: 'utf8' },
      (err, stdout) => {
        if (err === null) return resolve_promise({ code: 0, stdout });
        // A plain non-zero exit is an answer (`ps -p` with none alive exits 1);
        // anything else (a spawn error, a timeout's kill, an overflow) is not.
        if (typeof err.code === 'number' && err.killed !== true) return resolve_promise({ code: err.code, stdout });
        reject(new Error(`ps couldn't list the processes: ${err.message}`));
      },
    );
  });
}

/** One column of the candidates alone, by pid. */
async function column_of(column: string, pids: ReadonlyArray<number>): Promise<Map<number, string>> {
  const result = await ps(['-ww', '-o', `pid=,${column}=`, '-p', pids.join(',')]);
  if (result.code !== 0 && !(result.code === 1 && result.stdout.trim() === '')) {
    throw new Error(`ps exited with ${result.code} for the candidates`);
  }
  return parse_ps_by_pid(result.stdout);
}

/** The last part of the program's path, for a candidate `ps` gave no short
 * name for. */
function name_of_args(args: string): string {
  return (args.split(/\s+/)[0] ?? '').split('/').pop() ?? '';
}

/** The candidates that carry the token in their environment, with a name
 * each. */
export function carriers_among(
  candidates: ReadonlyArray<PsEntry>,
  seen: { args: ReadonlyMap<number, string>; names: ReadonlyMap<number, string> },
  token: string,
): Carrier[] {
  return candidates.flatMap((candidate) => {
    const args = seen.args.get(candidate.pid);
    if (args === undefined || !carries_in_environment(candidate.text, args, token)) return [];
    const name = seen.names.get(candidate.pid) ?? '';
    return [{ pid: candidate.pid, name: name === '' ? name_of_args(args) : name }];
  });
}

const darwin_look: StrayProbe = async (token) => {
  const uid = process.getuid?.();
  if (uid === undefined) throw new Error('this platform has no user id to look by');
  const listed = await ps(['-A', '-E', '-ww', '-o', 'pid=,ppid=,ruid=,command=']);
  if (listed.code !== 0) throw new Error(`ps exited with ${listed.code}`);
  const entries = parse_ps_environment(listed.stdout);
  // The control: a list without volley in it isn't the list that was asked for.
  if (!entries.some((entry) => entry.pid === process.pid)) throw new Error("ps printed a list volley itself isn't in");
  const processes = entries.map(({ pid, ppid }) => ({ pid, ppid }));
  const candidates = entries.filter((entry) => entry.ruid === uid && holds_token(entry.text, token));
  if (candidates.length === 0) return { processes, carriers: [] };
  const pids = candidates.map((candidate) => candidate.pid);
  const [args, names] = await Promise.all([column_of('args', pids), column_of('ucomm', pids)]);
  return { processes, carriers: carriers_among(candidates, { args, names }, token) };
};

// --- wherever there is a /proc -------------------------------------------------

const PROC = '/proc';
/** How many processes are read at once. */
const PROC_BATCH = 64;

export type ProcStatus = { name: string; ppid: number; ruid: number };

function field_of(text: string, name: string): string | undefined {
  return new RegExp(`^${name}:\\s*(.*)$`, 'm').exec(text)?.[1];
}

/** Parse `/proc/<pid>/status`: its name, its parent, and its real user id (the
 * first number of `Uid:`). Null when it has no parent or no user in it. */
export function parse_proc_status(text: string): ProcStatus | null {
  const ppid = /^\d+$/.exec(field_of(text, 'PPid')?.trim() ?? '')?.[0];
  const ruid = /^(\d+)(?:\s|$)/.exec(field_of(text, 'Uid') ?? '')?.[1];
  if (ppid === undefined || ruid === undefined) return null;
  return { name: (field_of(text, 'Name') ?? '').trim(), ppid: Number(ppid), ruid: Number(ruid) };
}

/** Whether `/proc/<pid>/environ` holds the variable, whole: an entry that is
 * exactly `token`, between NULs or the file's ends. A process's arguments
 * aren't in that file, so the id as an argument never matches. */
export function environ_holds(environ: string, token: string): boolean {
  return environ.split('\0').includes(token);
}

async function read_or_null(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return null;
  }
}

type ProcRead = { seen: SeenProcess; carrier: Carrier | null };

async function read_process(pid: number, uid: number, token: string): Promise<ProcRead | null> {
  const text = await read_or_null(`${PROC}/${pid}/status`);
  const status = text === null ? null : parse_proc_status(text);
  if (status === null) return null;
  const seen = { pid, ppid: status.ppid };
  if (status.ruid !== uid) return { seen, carrier: null };
  const environ = await read_or_null(`${PROC}/${pid}/environ`);
  const carries = environ !== null && environ_holds(environ, token);
  return { seen, carrier: carries ? { pid, name: status.name } : null };
}

const proc_look: StrayProbe = async (token) => {
  const uid = process.getuid?.();
  if (uid === undefined) throw new Error('this platform has no user id to look by');
  const pids = (await readdir(PROC)).filter((name) => /^\d+$/.test(name)).map(Number);
  // The control: a /proc without volley in it isn't a list of this machine's processes.
  if (!pids.includes(process.pid)) throw new Error("/proc doesn't list volley itself");
  const batches = Array.from({ length: Math.ceil(pids.length / PROC_BATCH) }, (_, i) =>
    pids.slice(i * PROC_BATCH, (i + 1) * PROC_BATCH),
  );
  const read: ProcRead[] = [];
  for (const batch of batches) {
    const settled = await Promise.all(batch.map((pid) => read_process(pid, uid, token)));
    read.push(...settled.filter((entry) => entry !== null));
  }
  return {
    processes: read.map((entry) => entry.seen),
    carriers: read.flatMap((entry) => (entry.carrier === null ? [] : [entry.carrier])),
  };
};

/** The platform's look. */
export const look_for_strays: StrayProbe = (token) => (process.platform === 'darwin' ? darwin_look : proc_look)(token);

// --- whom a sweep may signal ---------------------------------------------------

/** The carriers a sweep may signal: every one but `self_pid` and its
 * ancestors, by the parents the look listed. Pids 0 and 1 are never
 * signalled. */
export function strays_among(look: StrayLook, self_pid: number): Carrier[] {
  const parent_of = new Map(look.processes.map((seen) => [seen.pid, seen.ppid]));
  const own_line = new Set<number>();
  for (let at: number | undefined = self_pid; at !== undefined && at > 0 && !own_line.has(at); at = parent_of.get(at)) {
    own_line.add(at);
  }
  return look.carriers.filter((carrier) => carrier.pid > 1 && !own_line.has(carrier.pid));
}

// --- the sweep -----------------------------------------------------------------

/** SIGTERM to SIGKILL. A browser that was asked to stop is gone well inside
 * it. */
const DEFAULT_GRACE_MS = 2000;

export type SweepDeps = {
  probe?: StrayProbe;
  /** Send `signal` to one pid. Throws as `process.kill` does. */
  kill?: (pid: number, signal: NodeJS.Signals) => void;
  grace_ms?: number;
  self_pid?: number;
};

/** What a sweep did. `stopped` got SIGTERM; of those, `killed` still carried
 * the id after the grace and got SIGKILL. `cannot_look` is set, with why, when
 * the system couldn't be asked, and nothing was signalled. */
export type SweepReport = { stopped: Carrier[]; killed: Carrier[]; cannot_look?: string };

function message_of(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Send a signal to each, and say which took it. A process that is already
 * gone (ESRCH), or that isn't ours to signal any more (EPERM), took none. */
function signal_each(
  carriers: ReadonlyArray<Carrier>,
  signal: NodeJS.Signals,
  kill: (pid: number, signal: NodeJS.Signals) => void,
): Carrier[] {
  return carriers.filter((carrier) => {
    try {
      kill(carrier.pid, signal);
      return true;
    } catch {
      return false;
    }
  });
}

/** Stop every process that still carries `run_id`'s mark. Never throws. */
export async function sweep_strays(run_id: string, deps: SweepDeps = {}): Promise<SweepReport> {
  const none: SweepReport = { stopped: [], killed: [] };
  if (!RUN_ID_SHAPE.test(run_id)) return none;
  const probe = deps.probe ?? look_for_strays;
  const kill = deps.kill ?? ((pid, signal) => void process.kill(pid, signal));
  const self_pid = deps.self_pid ?? process.pid;
  const token = `${RUN_MARK_VAR}=${run_mark(run_id)}`;
  try {
    const first = strays_among(await probe(token), self_pid);
    if (first.length === 0) return none;
    const stopped = signal_each(first, 'SIGTERM', kill);
    if (stopped.length === 0) return none;
    await sleep(deps.grace_ms ?? DEFAULT_GRACE_MS);
    // A second look before any SIGKILL: only a pid that got the SIGTERM and
    // still carries the id is killed, so a pid reused during the grace isn't.
    const signalled = new Set(stopped.map((carrier) => carrier.pid));
    let still: Carrier[];
    try {
      still = strays_among(await probe(token), self_pid).filter((carrier) => signalled.has(carrier.pid));
    } catch {
      // The second look failed: what was asked to stop is left to stop.
      return { stopped, killed: [] };
    }
    return { stopped, killed: signal_each(still, 'SIGKILL', kill) };
  } catch (err) {
    return { ...none, cannot_look: message_of(err) };
  }
}

/** One line for a person, or null when there is nothing to say. */
export function sweep_line(report: SweepReport): string | null {
  if (report.cannot_look !== undefined) {
    return `strays: couldn't look for what the seats left running, so nothing was stopped (${report.cannot_look})`;
  }
  if (report.stopped.length === 0) return null;
  const names = report.stopped.map((carrier) => `${carrier.name || 'process'} ${carrier.pid}`).join(', ');
  const killed = report.killed.length === 0 ? '' : `, ${report.killed.length} of them with SIGKILL`;
  return `strays: stopped ${report.stopped.length} process(es) a seat's commands left running${killed}: ${names}`;
}
