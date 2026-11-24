/**
 * A stubbed enriched run summary for the matrix tests that need a holdout and
 * a finished or unfinished state on disk, which `test/unit/matrix.test.ts`'s
 * own stub (check slots, degrade causes) has no use for.
 */
import { EMPTY_USAGE } from '../../src/cost.js';
import type { HoldoutPoint, RunSummary } from '../../src/summary.js';
import type { RunStatus } from '../../src/types.js';

export function holdout_point(
  iteration: number,
  passed: number | null,
  total: number | null,
  ok = passed !== null && passed === total,
): HoldoutPoint {
  return { iteration, ran: true, ok, passed, total, by: null };
}

export function arm_summary(fields: {
  run_id?: string;
  status?: RunStatus;
  completed_at?: string | null;
  iterations?: number;
  wall_clock_ms?: number;
  cost_usd?: number;
  holdout?: HoldoutPoint[];
  holdout_final?: HoldoutPoint | null;
}): RunSummary {
  const status = fields.status ?? 'success';
  const converged = status === 'success';
  const iterations = fields.iterations ?? 1;
  const cost = fields.cost_usd ?? 0;
  const trajectory = fields.holdout ?? [];
  return {
    run_id: fields.run_id ?? 'stub',
    status,
    started_at: '2026-11-09T00:00:00.000Z',
    completed_at: fields.completed_at === undefined ? '2026-11-09T00:02:00.000Z' : fields.completed_at,
    iterations_completed: iterations,
    total_usage: EMPTY_USAGE,
    total_cost_usd: cost,
    builder_cost_usd: cost,
    critic_cost_usd: 0,
    tester_cost_usd: 0,
    prefilter_cost_usd: 0,
    check_duration_ms: 0,
    builder_max_steps_hits: 0,
    final_verdict: converged ? 'approved' : null,
    salvaged_branch: null,
    run_state_dir: '/state/volley/stub',
    mode: 'run',
    comparison: {
      builder_transport: 'ai_sdk',
      critic_transport: 'ai_sdk',
      iterations_to_converge: converged ? iterations : null,
      wall_clock_ms: fields.wall_clock_ms ?? 120_000,
      total_cost_usd: cost,
      builder_cost_usd: cost,
      critic_cost_usd: 0,
      tester_cost_usd: 0,
      prefilter_cost_usd: 0,
      tester_passed_early: false,
      tester_proof: null,
      final_verdict: converged ? 'approved' : null,
      check_trajectory: [],
      gate_edits: [],
      restored_tests: [],
      unmet_criteria: [],
      local_salvage: { tool_calls: 0, salvaged_tool_calls: 0, rate: 0 },
      critic_degraded: false,
      critic_degrade_causes: [],
      rungs: [],
      rung_models: [],
      holdout_trajectory: trajectory,
      holdout_final: fields.holdout_final === undefined ? (trajectory.at(-1) ?? null) : fields.holdout_final,
      ladder_flat: true,
    },
  } as RunSummary;
}
