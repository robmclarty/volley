import { describe, expect, it } from 'vitest';
import {
  aborted_error,
  claude_cli_error,
  provider_error,
  schema_validation_error,
} from 'fascicle';
import {
  EXIT_BUDGET_EXHAUSTED,
  EXIT_BUILDER_ERROR,
  EXIT_CHECK_ERROR,
  EXIT_CONFIG_ERROR,
  EXIT_COST_CAP,
  EXIT_GATE_EDIT,
  EXIT_CRITIC_ERROR,
  EXIT_INTERRUPTED,
  EXIT_NEEDS_PERSON,
  EXIT_SUCCESS,
  exit_code_for_error,
  exit_code_for_status,
} from '../../src/exit_codes.js';
import { check_error, config_error, phase_error } from '../../src/types.js';

describe('exit_code_for_status', () => {
  it('maps run statuses to exit codes', () => {
    expect(exit_code_for_status('success')).toBe(EXIT_SUCCESS);
    expect(exit_code_for_status('budget_exhausted')).toBe(EXIT_BUDGET_EXHAUSTED);
    expect(exit_code_for_status('cost_cap_reached')).toBe(EXIT_COST_CAP);
    expect(exit_code_for_status('gate_edit_blocked')).toBe(EXIT_GATE_EDIT);
    expect(exit_code_for_status('tester_passed_early')).toBe(EXIT_BUDGET_EXHAUSTED);
    expect(exit_code_for_status('interrupted')).toBe(EXIT_INTERRUPTED);
  });

  it("gives a full run's four statuses the codes D31 (status-exit-codes) sets", () => {
    expect(exit_code_for_status('satisfied')).toBe(0);
    expect(exit_code_for_status('satisfied_unverified')).toBe(0);
    expect(exit_code_for_status('not_converged')).toBe(2);
    expect(exit_code_for_status('needs_person')).toBe(9);
    expect(EXIT_NEEDS_PERSON).toBe(9);
  });

  it('keeps every old status on the code it always had', () => {
    expect(EXIT_SUCCESS).toBe(0);
    expect(EXIT_BUDGET_EXHAUSTED).toBe(2);
    expect(EXIT_BUILDER_ERROR).toBe(3);
    expect(EXIT_CHECK_ERROR).toBe(4);
    expect(EXIT_CONFIG_ERROR).toBe(5);
    expect(EXIT_CRITIC_ERROR).toBe(6);
    expect(EXIT_COST_CAP).toBe(7);
    expect(EXIT_GATE_EDIT).toBe(8);
    expect(EXIT_INTERRUPTED).toBe(130);
    const old = {
      success: 0,
      budget_exhausted: 2,
      rejected: 2,
      tester_passed_early: 2,
      error: 3,
      running: 3,
      cost_cap_reached: 7,
      gate_edit_blocked: 8,
      interrupted: 130,
    } as const;
    for (const [status, code] of Object.entries(old)) {
      expect(exit_code_for_status(status as keyof typeof old)).toBe(code);
    }
  });

  it("a critique's or a verify's failure exits as an unconverged run does", () => {
    expect(exit_code_for_status('rejected')).toBe(EXIT_BUDGET_EXHAUSTED);
  });
});

describe('exit_code_for_error', () => {
  it('config errors -> 5', () => {
    expect(exit_code_for_error(config_error('bad flag'))).toBe(EXIT_CONFIG_ERROR);
  });

  it('check errors -> 4', () => {
    expect(exit_code_for_error(check_error('broken pipeline'))).toBe(EXIT_CHECK_ERROR);
  });

  it('builder provider failures -> 3', () => {
    const cli_err = new claude_cli_error('binary_not_found', 'claude not found');
    expect(exit_code_for_error(phase_error('builder', 1, cli_err))).toBe(EXIT_BUILDER_ERROR);
    expect(exit_code_for_error(new provider_error('boom'))).toBe(EXIT_BUILDER_ERROR);
  });

  it("tester failures -> 3, a provider error on the critic's seat", () => {
    expect(exit_code_for_error(phase_error('tester', 1, new provider_error('boom')))).toBe(
      EXIT_BUILDER_ERROR,
    );
  });

  it('critic failures -> 6, including schema validation', () => {
    const schema_err = new schema_validation_error('invalid', [], 'raw');
    expect(exit_code_for_error(phase_error('critic', 2, schema_err))).toBe(EXIT_CRITIC_ERROR);
    expect(exit_code_for_error(schema_err)).toBe(EXIT_CRITIC_ERROR);
  });

  it("prefilter failures -> 6, as the critic's, whose seat it judges on", () => {
    expect(exit_code_for_error(phase_error('prefilter', 1, new provider_error('boom')))).toBe(EXIT_CRITIC_ERROR);
    expect(exit_code_for_error(phase_error('prefilter', 1, new aborted_error('sigint')))).toBe(EXIT_INTERRUPTED);
  });

  it("a verify's contract seat and verifier failures -> 6, as the critic's, whose seat they ride", () => {
    expect(exit_code_for_error(phase_error('contract', 1, new provider_error('boom')))).toBe(EXIT_CRITIC_ERROR);
    expect(exit_code_for_error(phase_error('verifier', 1, new provider_error('boom')))).toBe(EXIT_CRITIC_ERROR);
    expect(exit_code_for_error(phase_error('verifier', 1, new aborted_error('sigint')))).toBe(EXIT_INTERRUPTED);
  });

  it('aborts -> 130 regardless of the wrapping phase', () => {
    expect(exit_code_for_error(new aborted_error('sigint'))).toBe(EXIT_INTERRUPTED);
    expect(
      exit_code_for_error(phase_error('builder', 1, new aborted_error('sigint'))),
    ).toBe(EXIT_INTERRUPTED);
    expect(
      exit_code_for_error(phase_error('critic', 1, new aborted_error('sigint'))),
    ).toBe(EXIT_INTERRUPTED);
  });

  it('check phase wrapping -> 4', () => {
    expect(exit_code_for_error(phase_error('check', 1, new Error('spawn fail')))).toBe(
      EXIT_CHECK_ERROR,
    );
  });

  it('unknown errors default to 3', () => {
    expect(exit_code_for_error(new Error('mystery'))).toBe(EXIT_BUILDER_ERROR);
    expect(exit_code_for_error('string error')).toBe(EXIT_BUILDER_ERROR);
  });
});
