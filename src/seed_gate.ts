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
 * Under `--seed-gate red-ok` the run goes on from a red seed, and keeps which
 * checks failed there. A half whose first two rounds each end on a failed
 * check with exactly those checks stops for a person (D68
 * (red-seed-unchanged-stops)): real-items-1 failed the same check six rounds
 * running, and the same-failure rule reads verifier items only, never the
 * gate.
 *
 * This module holds what the phase says and keeps, and the rule's pure
 * parts; the phase itself is `seed_gate_phase` in `src/phases.ts`, beside
 * the check it starts, and the guard that stops on the rule is in
 * `src/loop_state.ts`.
 */
import { archive_check } from './iteration.js';
import type { CheckResult, ResolvedConfig, SeedGateKept, SeedRed } from './types.js';
import { state_path } from './workspace.js';

/** The directory under the run's state where the seed gate's output is kept. */
export const SEED_GATE_DIR = 'seed_gate';

/** Keep a red seed gate's output with the run, and say where and which
 * files it kept. */
export function archive_seed_gate(config: ResolvedConfig, check: CheckResult): SeedGateKept {
  const dir = state_path(config, SEED_GATE_DIR);
  return { dir, files: archive_check(dir, check) };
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

/** How many of a half's opening rounds the rule reads: a run that went on
 * from a red seed and ended its first two rounds red the same way stops. */
export const SEED_UNCHANGED_ROUNDS = 2;

/** The checks a red seed gate failed, as the run keeps them. */
export function seed_red_of(check: CheckResult): SeedRed {
  return { failing_slots: [...check.failing_slots].toSorted(), exit_code: check.exit_code };
}

/** Whether a round's check failed with exactly the seed's failed checks:
 * the same failing slots by name when checkride named any, or else the same
 * exit code. A check that passed, or failed on other checks, changed. */
export function same_as_seed(check: CheckResult | null, seed: SeedRed): boolean {
  if (check === null || !check.ran || check.ok) return false;
  const slots = [...check.failing_slots].toSorted();
  if (slots.length > 0 || seed.failing_slots.length > 0) {
    return slots.length === seed.failing_slots.length && slots.every((slot, i) => slot === seed.failing_slots[i]);
  }
  return check.exit_code === seed.exit_code;
}

/**
 * The count of a half's opening rounds that ended red as the seed was, after
 * `round_in_half` (counted from 1) checked `check`. It counts only a run of
 * rounds from the half's first: a round that changes which checks fail ends
 * the count where it stands, and rounds past the two the rule reads leave it
 * alone, so a run that moved the gate once is never stopped by it later.
 */
export function seed_unchanged_after(
  seed: SeedRed | null,
  count: number,
  round_in_half: number,
  check: CheckResult | null,
): number {
  if (seed === null || round_in_half > SEED_UNCHANGED_ROUNDS || count !== round_in_half - 1) return count;
  return same_as_seed(check, seed) ? round_in_half : count;
}

/** How the run names what was red on the seed, as a verdict reason reads it. */
export function seed_red_subjects(seed: SeedRed): string[] {
  if (seed.failing_slots.length > 0) return seed.failing_slots;
  return [seed.exit_code === null ? 'the check, which did not exit' : `the check, exit ${String(seed.exit_code)}`];
}

/** The verdict's line for a run the rule stopped. */
export function seed_unchanged_line(seed: SeedRed): string {
  return (
    `the gate was red before the build, and after ${String(SEED_UNCHANGED_ROUNDS)} rounds the same checks are still red ` +
    `(${seed_red_subjects(seed).join(', ')}), so the run stopped for a person: the failure may be in the workspace, not the build`
  );
}
