/**
 * Exit codes and the mapping from fascicle's error taxonomy plus
 * volley's own tagged errors onto them.
 */
import { error_kind } from './types.js';
import type { PhaseError, RunStatus } from './types.js';

export const EXIT_SUCCESS = 0;
export const EXIT_BUDGET_EXHAUSTED = 2;
export const EXIT_BUILDER_ERROR = 3;
export const EXIT_CHECK_ERROR = 4;
export const EXIT_CONFIG_ERROR = 5;
export const EXIT_CRITIC_ERROR = 6;
export const EXIT_COST_CAP = 7;
/** The builder edited the gate that judges it and `--fail-on-gate-edit` was set:
 * distinct from a failed check (4) and from a budget exhaustion (2), because
 * nothing failed — the run refused to count a pass it could not trust. */
export const EXIT_GATE_EDIT = 8;
/** A full run stopped for a person to rule: a build flagged a test as
 * conflicting with the goal, the same failure came back after the restart,
 * or two items contradict (D31 (status-exit-codes)). */
export const EXIT_NEEDS_PERSON = 9;
export const EXIT_INTERRUPTED = 130;

/** `volley run --protocol runciter.run/1` exits by the protocol's table, not
 * the one above (move 1's D11): 0 with one `RunOutput` on stdout, whatever the
 * run's outcome, a builder, check or critic error included (D28); 1 when
 * volley failed with no `RunOutput` to write; 2 for bad input or a config
 * error, which runciter records as a contract violation. */
export const PROTOCOL_EXIT_OUTPUT = 0;
export const PROTOCOL_EXIT_RUNNER_ERROR = 1;
export const PROTOCOL_EXIT_CONTRACT_VIOLATION = 2;

export function exit_code_for_status(status: RunStatus): number {
  switch (status) {
    // A full run's two satisfied endings exit as a converged run does (D31
    // (status-exit-codes)).
    case 'success':
    case 'satisfied':
    case 'satisfied_unverified':
      return EXIT_SUCCESS;
    case 'budget_exhausted':
    // A full run whose rounds ran out on failures that kept changing.
    case 'not_converged':
    // A critique that didn't pass exits as a run that didn't converge does,
    // and so does a verify whose tally failed: a red gate or a confirmed
    // failure.
    case 'rejected':
    // The check passed before any build: nothing converged, and nothing was
    // built to (move 1's D17).
    case 'tester_passed_early':
      return EXIT_BUDGET_EXHAUSTED;
    case 'cost_cap_reached':
      return EXIT_COST_CAP;
    case 'gate_edit_blocked':
      return EXIT_GATE_EDIT;
    case 'needs_person':
      return EXIT_NEEDS_PERSON;
    case 'interrupted':
      return EXIT_INTERRUPTED;
    default:
      return EXIT_BUILDER_ERROR;
  }
}

/** Error kinds fascicle raises for provider-level failures. */
const PROVIDER_ERROR_KINDS = new Set([
  'provider_error',
  'provider_auth_error',
  'provider_not_configured_error',
  'provider_capability_error',
  'claude_cli_error',
  'rate_limit_error',
  'engine_disposed_error',
  'timeout_error',
]);

export function exit_code_for_error(err: unknown): number {
  const kind = error_kind(err);
  if (kind === 'aborted_error') return EXIT_INTERRUPTED;
  if (kind === 'config_error' || kind === 'engine_config_error') {
    return EXIT_CONFIG_ERROR;
  }
  if (kind === 'check_error') return EXIT_CHECK_ERROR;
  if (kind === 'schema_validation_error') return EXIT_CRITIC_ERROR;
  if (kind === 'phase_error') {
    const phase = (err as PhaseError).phase;
    const cause_kind = error_kind((err as PhaseError).cause);
    if (cause_kind === 'aborted_error') return EXIT_INTERRUPTED;
    // The prefilter is a critic seat, and fails as the critic does; so do a
    // verify's contract seat and verifier, which ride the critic's seat.
    if (phase === 'critic' || phase === 'prefilter' || phase === 'contract' || phase === 'verifier') {
      return EXIT_CRITIC_ERROR;
    }
    if (phase === 'check') return EXIT_CHECK_ERROR;
    return EXIT_BUILDER_ERROR;
  }
  if (kind !== null && PROVIDER_ERROR_KINDS.has(kind)) {
    return EXIT_BUILDER_ERROR;
  }
  return EXIT_BUILDER_ERROR;
}
