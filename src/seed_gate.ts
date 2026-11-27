/**
 * The seed gate: under `--verify always` the harness runs the gate check once
 * on the seed, before any seat is called, and a red one stops the run there
 * (D67 (seed-gate-first)).
 *
 * Two real runs on 2026-11-26 showed the need. `real-items-1` had volley as
 * its own workspace: the gate's Seatbelt profile denied the state root volley's
 * test setup lists, so all 106 test files failed before a test ran, and the
 * run spent six rounds and a restart on a gate no builder could fix. A
 * `--worktree` run on storium would have met the same wall, its examples
 * having no `node_modules` in a fresh worktree. A run that can't succeed stops
 * before it spends (keyframes P1 (fail-before-spend)).
 *
 * This module holds what the phase says and keeps; the phase itself is
 * `seed_gate_phase` in `src/phases.ts`, beside the check it starts.
 */
import { archive_check } from './iteration.js';
import type { CheckResult, ResolvedConfig } from './types.js';
import { state_path } from './workspace.js';

/** The directory under the run's state where the seed gate's output is kept. */
export const SEED_GATE_DIR = 'seed_gate';

/** Keep a red seed gate's output with the run, and say where. */
export function archive_seed_gate(config: ResolvedConfig, check: CheckResult): string {
  const dir = state_path(config, SEED_GATE_DIR);
  archive_check(dir, check);
  return dir;
}

/** Which checks failed, as a person reads it: checkride's failing slots by
 * name, or a command's exit code. */
function seed_gate_failure(check: CheckResult): string {
  if (check.failing_slots.length > 0) return `failing: ${check.failing_slots.join(', ')}`;
  return check.exit_code === null ? 'the check did not exit' : `the check exited ${String(check.exit_code)}`;
}

/** What the run says when it stops on a red seed: what failed, that nothing
 * was spent, where the output is, and the two ways on (keyframes T2
 * (errors-say-next)). */
export function seed_gate_refusal(check: CheckResult, dir: string): string {
  return (
    `the gate is red on the seed, before any build (${seed_gate_failure(check)}), so no seat was called. ` +
    `Its output is in ${dir}. Make the workspace's check pass as it stands, ` +
    "or pass --seed-gate red-ok if making the gate green is this run's goal"
  );
}

/** What the run says when it goes on from a red seed under `--seed-gate red-ok`. */
export function seed_gate_red_ok(check: CheckResult, dir: string): string {
  return (
    `seed gate: red before any build (${seed_gate_failure(check)}); the run goes on under --seed-gate red-ok. ` +
    `Its output is in ${dir}`
  );
}
