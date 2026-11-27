/**
 * Whether a command a verifier names is the run's own gate.
 *
 * A `claude_cli` verifier runs in Claude Code's sandbox, which is tighter than
 * the gate's confinement: no write outside its copy and its temp, no Unix
 * socket. A project's whole check can need both (in the real runs
 * stop19-storium and stop19b-storium, nine of storium's own tests wrote to a
 * fixed `/tmp` path or ran `tsx`, which binds a socket), so an item that says
 * "`pnpm check` passes" ended `cannot_verify` in a round whose gate the
 * harness itself had just run green. Such an item's result is taken from the
 * gate instead (`gate_result` in `./reproduce.ts`): the harness ran that
 * command, on this build, with no model call, which is all a reproduced
 * `pass` ever is (D8 (harness-tallies) in
 * `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/`).
 *
 * The match is exact, so nothing but the gate's own command takes the gate's
 * result: the configured command as written, checkride as volley starts it,
 * or a package script whose whole body is one of those.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ResolvedConfig } from '../types.js';

/** How a command names a package script: `pnpm check`, `pnpm run check`,
 * `npm run check`, `yarn check`, `yarn run check`, with nothing after. */
const SCRIPT_CALL = /^(?:pnpm|yarn)(?: run)? ([\w:.-]+)$|^npm run ([\w:.-]+)$/;

/** The ways checkride is started with no slot named and no flag that
 * changes what runs. */
const CHECKRIDE_CALLS = new Set(['checkride', 'pnpm exec checkride', 'npx checkride']);

function script_body(build_root: string, name: string): string | null {
  try {
    const parsed = JSON.parse(readFileSync(join(build_root, 'package.json'), 'utf8')) as { scripts?: Record<string, unknown> };
    const body = parsed.scripts?.[name];
    return typeof body === 'string' ? body.trim() : null;
  } catch {
    return null;
  }
}

/** Whether `command`, as written, is the gate itself. */
function is_gate(command: string, config: Pick<ResolvedConfig, 'check' | 'check_resolved'>): boolean {
  if (config.check_resolved === 'checkride') return CHECKRIDE_CALLS.has(command);
  if (config.check_resolved === 'command') return command === config.check.trim();
  return false;
}

/**
 * Whether `command` is the run's gate: the gate as written, or a call of a
 * package script in `build_root` whose whole body is. A run with no gate has
 * none to name.
 */
export function names_gate_command(
  command: string,
  config: Pick<ResolvedConfig, 'check' | 'check_resolved'>,
  build_root: string,
): boolean {
  const written = command.trim();
  if (is_gate(written, config)) return true;
  const call = SCRIPT_CALL.exec(written);
  const name = call?.[1] ?? call?.[2];
  if (name === undefined) return false;
  const body = script_body(build_root, name);
  return body !== null && is_gate(body, config);
}
