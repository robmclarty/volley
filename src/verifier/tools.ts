/**
 * The tools a verifier holds on any provider but `claude_cli`, which brings
 * its own: volley's read trio and its two write tools, all rooted at the
 * seat's throwaway copy of the build, and a `bash` of the seat's own.
 *
 * The copy is the confinement of the file tools (`contain()` in
 * `../workspace_tools.ts`): a path that leaves it is refused, and a write
 * inside it is gone with the copy, so nothing the seat writes reaches the
 * build (keyframes C1 (only-the-builder-changes-the-build)). `bash` is not
 * confined by the copy, which is why a verifier on these providers runs only
 * inside volley's sandbox container (keyframes C2 (contained-builder)).
 *
 * `bash` runs each command the way the reproduction check will re-run it
 * (`./reproduce.ts`): `sh -c`, from the copy's root, in its own process
 * group, with no seat's key in its environment, stopped at the same limit.
 * So a command that works for the seat fails in the re-run only for what the
 * seat's session left lying in its copy, which the preset warns it about.
 * There is no `fetch`, since the re-run has no network to match, and no
 * `finish`: the seat's last message is its report.
 */
import { z } from 'zod';
import type { Tool } from 'fascicle';
import { run_in_copy } from '../build_copy.js';
import type { CommandLaunch } from '../build_copy.js';
import { read_only_tools, write_tools } from '../workspace_tools.js';
import { REPRODUCE_TIMEOUT_MS } from './reproduce.js';

/** The most of each stream a `bash` result carries: its tail, where a build
 * or a test runner says how it ended. */
const BASH_MAX_OUTPUT_CHARS = 30_000;

const bash_input = z.object({
  command: z.string().describe('Shell command to run from the root of the copy.'),
});

export type VerifierToolOptions = {
  /** The whole environment each command runs with; nothing is merged in. */
  env: Readonly<Record<string, string>>;
  /** One command's limit; the reproduction check's unless a test says. */
  bash_timeout_ms?: number;
  /** Under `volley acp`, each command asks first, as the builder's do, and
   * runs with the state root out of reach (D59 (acp-full-run-held)). */
  shell?: { asks: boolean; confine?: CommandLaunch };
};

/** The last `max` characters of `text`, saying that what came before was cut. */
function tail(text: string, max: number): string {
  return text.length <= max
    ? text
    : `… [the last ${String(max)} of ${String(text.length)} characters]\n${text.slice(-max)}`;
}

/** The verifier's tool set over `copy_root`. A command's own failure, a
 * timeout included, is a result the seat reads; only a stop of the run
 * itself throws. */
export function verifier_tools(copy_root: string, options: VerifierToolOptions): Tool[] {
  const timeout_ms = options.bash_timeout_ms ?? REPRODUCE_TIMEOUT_MS;
  const bash: Tool = {
    name: 'bash',
    description:
      'Run a shell command with `sh -c` from the root of the copy and return its exit code, ' +
      'stdout and stderr. Each call is a new shell: no working directory, variable or ' +
      'background process carries over. A non-zero exit is a result, not an error. A command ' +
      `is stopped after ${String(Math.round(timeout_ms / 1000))} seconds, the limit the harness ` +
      're-runs it under, and a process left in the background keeps it from ending.',
    input_schema: bash_input,
    ...(options.shell?.asks === true ? { needs_approval: true } : {}),
    execute: async (raw, ctx) => {
      const { command } = bash_input.parse(raw);
      const confine = options.shell?.confine;
      const ran = await run_in_copy({
        command,
        cwd: copy_root,
        env: options.env,
        abort: ctx.abort,
        timeout_ms,
        ...(confine !== undefined ? { confine } : {}),
      });
      if (ran.kind === 'timed_out') {
        return {
          exit_code: null,
          stdout: '',
          stderr: `[the command ran past ${String(timeout_ms)}ms and was stopped]`,
        };
      }
      if (ran.kind === 'not_started') {
        return { exit_code: null, stdout: '', stderr: `[the command could not start: ${ran.error}]` };
      }
      return {
        exit_code: ran.exit_code,
        stdout: tail(ran.stdout, BASH_MAX_OUTPUT_CHARS),
        stderr: tail(ran.stderr, BASH_MAX_OUTPUT_CHARS),
      };
    },
  };
  return [...read_only_tools(copy_root), ...write_tools(copy_root), bash];
}
