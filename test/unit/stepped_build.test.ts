/**
 * The stepped build's pure parts (`--steps`): the steps the harness keeps of
 * what the spec seat returned, how many are left, the ledger's entries, and
 * the stopping rule while there are steps to do.
 */
import { describe, expect, it } from 'vitest';
import { kept_steps, STEP_MAX_CHARS, STEPS_MAX } from '../../src/contract/run.js';
import { gate, hidden_due, initial_state, steps_left, verify_due } from '../../src/loop_state.js';
import { fix_steps_due, ledger_phase } from '../../src/phases.js';
import type { LoopState } from '../../src/types.js';
import { test_config } from '../helpers/harness.js';

const green = { ran: true, ok: true } as LoopState['check'];
const red = { ran: true, ok: false } as LoopState['check'];
const built = { finish_reason: 'stop' } as LoopState['builder'];

function stepped(done: number, check: LoopState['check']): LoopState {
  const steps = ['one', 'two', 'three'];
  return {
    ...initial_state(),
    iteration: done,
    builder: built,
    check,
    contract: { items: [], amendments: [], steps },
    step_ledger: steps.slice(0, done).map((text, i) => ({ step: i + 1, text, summary: '', files: [], check: 'red' as const, round: i + 1 })),
  };
}

describe('kept_steps', () => {
  it('trims each step, drops the empty ones, and keeps no more than the cap', () => {
    expect(kept_steps(['  a  ', '', '   ', 'b'])).toEqual(['a', 'b']);
    expect(kept_steps(Array.from({ length: STEPS_MAX + 4 }, (_, i) => `step ${String(i)}`))).toHaveLength(STEPS_MAX);
    expect(kept_steps(null)).toEqual([]);
    expect(kept_steps(undefined)).toEqual([]);
  });

  it('keeps a step of a few paragraphs whole', () => {
    const step = 'Change parse_amount in src/amount.ts. '.repeat(60).trim();
    expect(step.length).toBeGreaterThan(1200);
    expect(kept_steps([step])).toEqual([step]);
  });

  it('cuts a step past the backstop and says it was cut', () => {
    const kept = kept_steps(['x'.repeat(STEP_MAX_CHARS + 1000)])[0] ?? '';
    expect(kept.startsWith('x'.repeat(STEP_MAX_CHARS))).toBe(true);
    expect(kept.slice(STEP_MAX_CHARS)).toMatch(/harness cut this step/);
  });
});

describe('steps_left', () => {
  it('is nothing on a run with no steps, and counts down as the ledger fills', () => {
    expect(steps_left(initial_state())).toBe(0);
    expect(steps_left(stepped(0, null))).toBe(3);
    expect(steps_left(stepped(2, red))).toBe(1);
    expect(steps_left(stepped(3, green))).toBe(0);
  });
});

describe('the stopping rule with steps left', () => {
  const config = { ...test_config({ workspace: '/ws' }), verify: 'always' as const, lean: true, probe: true, spec: true, steps: true, critic_preset: 'none' as const, max_iterations: 1 };

  it('goes on to the next step whatever the check said, past the round budget', () => {
    expect(gate(config, stepped(1, red), { verifies: true }).stop).toBe(false);
    expect(gate(config, stepped(2, green), { verifies: true }).stop).toBe(false);
  });

  it('holds the hidden tests and the prober until the last step is done', () => {
    expect(hidden_due(stepped(2, green))).toBe(false);
    expect(verify_due(stepped(2, green))).toBe(false);
    expect(verify_due(stepped(3, green))).toBe(true);
  });

  it('counts the round budget from the last step, so one round is left after three steps', () => {
    // Three stepped rounds done and a red check: the one round of the budget is still to run.
    expect(gate(config, stepped(3, red), { verifies: true }).stop).toBe(false);
    // And spent after it.
    expect(gate(config, { ...stepped(3, red), iteration: 4 }, { verifies: true }).stop).toBe(true);
  });

  it('still stops for a halt', () => {
    const conflict = { ...stepped(1, red), test_conflict: { items: ['S1'], reason: 'r', contradicts: null } } as unknown as LoopState;
    expect(gate(config, conflict, { verifies: true }).stop).toBe(true);
  });
});

describe('ledger_phase', () => {
  it("records the step the round's session did, its words, the files changed and the check", () => {
    const before: LoopState = {
      ...stepped(1, red),
      iteration: 2,
      step_note: 'added the guard',
      changes: { files: [{ path: 'src/a.ts', status: 'modified', gate: false }] } as LoopState['changes'],
    };
    const after = ledger_phase(before);
    expect(after.step_ledger).toHaveLength(2);
    expect(after.step_ledger[1]).toEqual({ step: 2, text: 'two', summary: 'added the guard', files: ['src/a.ts'], check: 'red', round: 2 });
    expect(after.step_note).toBeNull();
  });

  it('passes a round with no step left, and a run with no steps, straight through', () => {
    const done = stepped(3, green);
    expect(ledger_phase(done)).toBe(done);
    const plain = initial_state();
    expect(ledger_phase(plain)).toBe(plain);
  });
});

describe('fix_steps_due', () => {
  const config = { ...test_config({ workspace: '/ws' }), verify: 'always' as const, lean: true, probe: true, spec: true, steps: true, critic_preset: 'none' as const };
  const failed = (round: number, status = 'failed') => ({ verdict: { status, round }, report: null }) as unknown as LoopState['verification'];

  it('is due after a verified round the tally failed, with every step done', () => {
    expect(fix_steps_due(config, { ...stepped(3, green), verification: failed(3) })).toBe(true);
  });

  it('is not due on a run with no steps, with a step left, on a round not verified, or on a tally that did not fail', () => {
    expect(fix_steps_due({ ...config, steps: false }, { ...stepped(3, green), verification: failed(3) })).toBe(false);
    expect(fix_steps_due(config, { ...initial_state(), iteration: 1, verification: failed(1) })).toBe(false);
    expect(fix_steps_due(config, { ...stepped(2, green), verification: failed(2) })).toBe(false);
    // The verification is an earlier round's: this round's gate was red.
    expect(fix_steps_due(config, { ...stepped(3, red), iteration: 4, verification: failed(3) })).toBe(false);
    expect(fix_steps_due(config, { ...stepped(3, green), verification: failed(3, 'satisfied') })).toBe(false);
  });

  it('stops once a run has had six fix steps, and its rounds go on as ordinary ones', () => {
    const base = stepped(3, green);
    const laid_out = (fixes: number): LoopState => {
      const steps = [...(base.contract?.steps ?? []), ...Array.from({ length: fixes }, (_, i) => `fix ${String(i)}`)];
      return {
        ...base,
        iteration: steps.length,
        contract: { items: [], amendments: [], steps, build_steps: 3 },
        step_ledger: steps.map((text, i) => ({ step: i + 1, text, summary: '', files: [], check: 'green' as const, round: i + 1 })),
        verification: failed(steps.length),
      };
    };
    expect(fix_steps_due(config, laid_out(5))).toBe(true);
    expect(fix_steps_due(config, laid_out(6))).toBe(false);
  });
});
