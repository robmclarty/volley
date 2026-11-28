/**
 * The seats' tool sets under `volley acp`.
 *
 * Volley's own `write_file`, `edit_file`, and `bash` set no `needs_approval`,
 * so served to an editor they would edit and run commands unasked in every
 * mode. Under acp the builder gets fascicle's workspace tools instead, whose
 * writes and `run_command` ask as the session's mode says, plus volley's
 * `finish`; the critic gets that set's three reads, which never ask. Neither
 * gets `fetch`, which would reach the network unasked.
 *
 * Both sets are built from the session itself, since fascicle keys a
 * session's cards and prompts on it: a copy would lose each edit's diff, each
 * command's terminal, and the "always" a prompt offers. The session holds
 * `session.cwd` alone, because volley serves no additional directories
 * (`./acp.ts`), and both sets skip volley's `IGNORED_DIRS` rather than
 * fascicle's shorter default, so a seat sees the same tree under acp as on the
 * CLI.
 *
 * The builder's commands and the check run with the agent's environment less
 * every key a seat reads, so nothing the builder writes can read them. The
 * check asks, through the session, exactly when `run_command`'s own gate would
 * ask before the same command; outside a container, with no opt-out, Auto
 * isn't offered, so that gate asks in every mode the user can pick.
 *
 * Under `--verify always` (D59 (acp-full-run-held)) every command still asks
 * first, the verifier's too, by the same rule as the check, and once allowed
 * starts under the gate check's confinement with the state root out of
 * reach: `run_command`'s shell is started through the launcher, and the
 * verifier's `bash` is handed it. Only the execution is wrapped, so the
 * editor's card and prompt show the command as the seat wrote it.
 *
 * The tester has no shell, so the harness runs what it writes, and under
 * `--verify always` the check's gate holds those runs too (D60
 * (acp-tester-held)): handed the root of the hidden tests' copies, each
 * seed-check command and each hidden test asks by the check's rule and
 * starts confined (`./phases.ts`). The launcher here denies that root beside
 * the state root, so no command a seat runs reaches a hidden test's copy
 * (D61 (hidden-copies-own-root)).
 *
 * The harness's own re-runs of the verifier's commands start under the same
 * confinement, both roots out of reach (D77 (reruns-held)), which the run
 * reads from the check's gate. A re-run of a command the person allowed in
 * the verifier's session doesn't ask again: the same command on a clean
 * copy is nothing they haven't seen. But the harness re-runs whatever the
 * report names, and a verifier can report a command it never ran, or one
 * the person rejected; a re-run of one of those asks first, by the check's
 * rule, since nothing else stands between it and the host. The session's
 * set of allowed commands is kept here, as written less the space around
 * them, which is how the re-run keys a command too.
 */
import { workspace_tools } from 'fascicle/acp';
import type { AcpSession } from 'fascicle/acp';
import type { Tool, ToolApprovalHandler } from 'fascicle';
import { finish_tool } from './builder/tools.js';
import type { CheckLaunch } from './check/checkride.js';
import { command_env } from './engine.js';
import type { CheckGate } from './phases.js';
import { IGNORED_DIRS } from './workspace_tools.js';
import type { ToolSet } from './workspace_tools.js';
import type { VerifierShell } from './verifier/run.js';

/** The reads the critic takes from the session's set. */
const CRITIC_READS: ReadonlySet<string> = new Set(['read_file', 'list_files', 'search']);

type Env = Readonly<Record<string, string | undefined>>;

type AcpToolOptions = {
  /** The agent's environment, which the builder's commands and the check run
   * with, less the seats' keys; default: the process's. */
  env?: Env;
  /** Under `--verify always`, the launcher every approved command starts
   * under, the state root out of reach (`check_confinement`), and with it
   * the root of the hidden tests' copies. */
  confine?: CheckLaunch;
  /** Under `--verify always`, the root of the hidden tests' copies, which
   * `confine` denies; the check's gate carries it to the run. */
  hidden_root?: string;
};

/** One seat's tools, with the name of their set, which its prompt names. */
type AcpSeatTools = { tools: ReadonlyArray<Tool>; tool_set: ToolSet };

/** Whether `tool` asks before a call with `input`. A set without the tool
 * asks, so a check never runs unasked by mistake. */
async function asks_before(tool: Tool | undefined, input: unknown): Promise<boolean> {
  if (tool === undefined) return true;
  const needs = tool.needs_approval;
  return typeof needs === 'function' ? needs(input) : needs === true;
}

/** `text` as one word for `/bin/sh`, in single quotes. */
function sh_quote(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`;
}

/** `run_command` with its shell started under `confine`: the command it
 * hands `/bin/sh -c` execs the launcher, which runs the seat's command in a
 * shell of its own. Its name, schema and approval are the tool's, so the
 * card and the prompt show the command as written. */
function confined_run_command(tool: Tool, confine: CheckLaunch): Tool {
  return {
    ...tool,
    execute: (input, ctx) => {
      const record = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
      const command = record['command'];
      if (typeof command !== 'string') return tool.execute(input, ctx);
      const launch = confine('/bin/sh', ['-c', command]);
      const wrapped = ['exec', ...[launch.file, ...launch.args].map(sh_quote)].join(' ');
      return tool.execute({ ...record, command: wrapped }, ctx);
    },
  };
}

/** What one session gives the seats and the check: the builder's six
 * workspace tools plus `finish`, asking through `session.approve`; the
 * critic's three reads out of the same set; and the check's environment,
 * the same as the builder's commands get, with an approval that asks through
 * the session exactly when the builder's `run_command` would ask before
 * running the same command. */
export function acp_seat_tools(
  session: AcpSession,
  options: AcpToolOptions = {},
): {
  builder: AcpSeatTools & { on_tool_approval: ToolApprovalHandler };
  critic: AcpSeatTools;
  check: CheckGate;
  verifier: VerifierShell;
} {
  const env = command_env(options.env ?? process.env);
  const tools = workspace_tools(session, { ignore: [...IGNORED_DIRS], command_env: env });
  const run_command = tools.find((tool) => tool.name === 'run_command');
  const { confine, hidden_root } = options;
  // A command asks exactly when the builder's `run_command` would ask
  // before the same command.
  const ask_as_run_command: ToolApprovalHandler = async (request) =>
    (await asks_before(run_command, request.input)) ? session.approve(request) : true;
  // The verifier's commands that were let run, by the person or by a mode
  // that doesn't ask: a re-run of any other asks.
  const allowed = new Set<string>();
  const ask_and_remember: ToolApprovalHandler = async (request) => {
    const let_run = await ask_as_run_command(request);
    const command = typeof request.input === 'object' && request.input !== null ? (request.input as Record<string, unknown>)['command'] : undefined;
    if (let_run && typeof command === 'string') allowed.add(command.trim());
    return let_run;
  };
  return {
    builder: {
      tools: [
        ...tools.map((tool) => (confine !== undefined && tool.name === 'run_command' ? confined_run_command(tool, confine) : tool)),
        finish_tool(),
      ],
      tool_set: 'acp',
      on_tool_approval: session.approve,
    },
    critic: { tools: tools.filter((tool) => CRITIC_READS.has(tool.name)), tool_set: 'acp' },
    check: {
      env,
      on_approval: ask_as_run_command,
      rerun_asks: (command) => !allowed.has(command.trim()),
      ...(hidden_root !== undefined ? { hidden_root } : {}),
    },
    verifier: { on_tool_approval: ask_and_remember, ...(confine !== undefined ? { confine } : {}) },
  };
}
