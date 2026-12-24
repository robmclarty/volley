import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { aborted_error, provider_error, schema_validation_error } from 'fascicle';
import { resolve_config } from '../../src/config.js';
import { EMPTY_USAGE } from '../../src/cost.js';
import {
  ATTENTION_KIND_MAX_CHARS,
  ATTENTION_TEXT_MAX_CHARS,
  attention_entries,
  check_from_verify,
  criteria_items,
  CRITIC_FEEDBACK_ARTIFACT,
  fail_reason_of,
  input_to_config,
  result_to_output,
  run_input_schema,
  run_output_schema,
  SUMMARY_MAX_CHARS,
} from '../../src/protocol/index.js';
import type { RunAttention, RunciterRunInput } from '../../src/protocol/index.js';
import { ATTENTION_KINDS } from '../../src/attention.js';
import type { AttentionReason } from '../../src/attention.js';
import type { RunSummary } from '../../src/summary.js';
import { check_error, phase_error } from '../../src/types.js';
import type { RunStatus, VerifySummary } from '../../src/types.js';

// runciter.run/1 (runciter's spec §5.4): the RunInput fixture parses, the input
// maps onto a volley config as runciter's volley kind built one (move 1's D24,
// D25, D26), and a run's summary becomes a RunOutput runciter's strict schema
// takes (D12, D28).

const FIXTURES = fileURLToPath(new URL('../fixtures/', import.meta.url));
const INPUT_FIXTURE = join(FIXTURES, 'runciter_run_input.json');
const CONTEXT_FIXTURE = join(FIXTURES, 'runciter_run_context.md');
/** The six outputs runciter 0.5.1's `test/support/bin/attentive.ts` prints,
 * copied by mode name. */
const ATTENTIVE_FIXTURE = join(FIXTURES, 'runciter_attentive_outputs.json');

const fixture_json = (): Record<string, unknown> =>
  JSON.parse(readFileSync(INPUT_FIXTURE, 'utf8')) as Record<string, unknown>;

let root = '';
let workspace = '';
let run_dir = '';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'volley-protocol-'));
  workspace = join(root, 'work');
  run_dir = join(root, 'run');
  mkdirSync(workspace);
  mkdirSync(join(run_dir, 'artifacts'), { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** The fixture, with its workspace, run directory, and context.md where this
 * test put them. */
function local_input(fields: { verify?: string; max_cost_usd?: number | null } = {}): RunciterRunInput {
  const input = run_input_schema.parse(fixture_json());
  return {
    ...input,
    stage: { ...input.stage, verify: fields.verify ?? input.stage.verify },
    workspace: { ...input.workspace, path: workspace },
    run_dir,
    context: { ...input.context, markdown_path: CONTEXT_FIXTURE },
    budget: {
      ...input.budget,
      max_cost_usd: fields.max_cost_usd === undefined ? input.budget.max_cost_usd : fields.max_cost_usd,
    },
  };
}

function with_check_script(): void {
  writeFileSync(join(workspace, 'package.json'), JSON.stringify({ scripts: { check: 'checkride' } }));
}

function run_summary(overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    run_id: '01JCZ7Q3V8M2K4T6R9X0B5N1HD',
    status: 'success',
    started_at: '2026-11-09T10:00:00.000Z',
    completed_at: '2026-11-09T10:05:00.000Z',
    iterations_completed: 2,
    total_usage: { ...EMPTY_USAGE, input_tokens: 170889, output_tokens: 2727 },
    total_cost_usd: 0.84,
    builder_cost_usd: 0.5,
    critic_cost_usd: 0.34,
    tester_cost_usd: 0,
    prefilter_cost_usd: 0,
    check_duration_ms: 1200,
    builder_max_steps_hits: 0,
    final_verdict: 'approved',
    salvaged_branch: null,
    mode: 'run',
    run_state_dir: '/data/runciter/runs/01JCZ7Q3V8M2K4T6R9X0B5N1HD/volley/01JCZ7Q3V8M2K4T6R9X0B5N1HD',
    comparison: {
      builder_transport: 'claude_cli',
      critic_transport: 'claude_cli',
      iterations_to_converge: 2,
      wall_clock_ms: 300_000,
      total_cost_usd: 0.84,
      builder_cost_usd: 0.5,
      critic_cost_usd: 0.34,
      tester_cost_usd: 0,
      prefilter_cost_usd: 0,
      tester_passed_early: false,
      final_verdict: 'approved',
      check_trajectory: [
        { iteration: 1, ran: true, ok: false, failing_slots: ['test'] },
        { iteration: 2, ran: true, ok: true, failing_slots: [] },
      ],
      local_salvage: { tool_calls: 0, salvaged_tool_calls: 0, rate: 0 },
      gate_edits: [],
      restored_tests: [],
      unmet_criteria: [],
      critic_degraded: false,
      critic_degrade_causes: [],
      rungs: [null, null],
      ladder_flat: true,
      tester_proof: null,
      rung_models: [],
      holdout_trajectory: [],
      holdout_final: null,
    },
    ...overrides,
  };
}

describe('run_input_schema', () => {
  it("parses the spec's example input, every field of §5.4", () => {
    const input = run_input_schema.parse(fixture_json());
    expect(input.protocol).toBe('runciter.run/1');
    expect(input.task.criteria).toContain('pnpm check is green');
    expect(input.stage.verify).toBe('auto');
    expect(input.agent.runner).toBe('process');
    expect(input.workspace.kind).toBe('worktree');
    expect(input.feedback).toBe("The total counted a killed run's cost twice.");
    expect(input.budget).toEqual({ max_cost_usd: 5, timeout_ms: 1_800_000 });
  });

  it('drops a key it does not know, rather than refusing it', () => {
    const json = fixture_json();
    const input = run_input_schema.parse({
      ...json,
      from_a_later_runciter: true,
      task: Object.assign({}, json['task'], { estimate: 3 }),
    });
    expect(input).not.toHaveProperty('from_a_later_runciter');
    expect(input.task).not.toHaveProperty('estimate');
  });

  it('refuses another protocol, and a missing field', () => {
    expect(run_input_schema.safeParse({ ...fixture_json(), protocol: 'runciter.run/2' }).success).toBe(false);
    const { run_dir: _dropped, ...without_run_dir } = fixture_json();
    expect(run_input_schema.safeParse(without_run_dir).success).toBe(false);
  });
});

describe('input_to_config', () => {
  it("maps the prompt, criteria, workspace, budget, check, state and run id as runciter's volley kind did", () => {
    with_check_script();
    const input = local_input();
    const { config, run_id } = input_to_config(input);
    expect(config.prompt).toBe(`${input.agent.prompt}\n\n${readFileSync(CONTEXT_FIXTURE, 'utf8').trim()}`);
    expect(config.criteria).toBe(input.task.criteria);
    expect(config.workspace).toBe(workspace);
    expect(config.max_cost_usd).toBe(5);
    expect(config.check).toBe('pnpm check');
    expect(config.state_dir).toBe(join(run_dir, 'volley'));
    expect(run_id).toBe(input.run_id);
  });

  it("carries the task's feedback through context.md, so a retry sees why the last attempt failed", () => {
    const { config } = input_to_config(local_input());
    expect(config.prompt).toContain("The total counted a killed run's cost twice.");
  });

  it('puts operator instructions first on a step and a rebuild, taking feedback only from context', () => {
    const input = local_input();
    const step = {
      id: 'limiter', title: 'Limit logins', seam: ['src/'], like: [], attempt: 2,
      effort: 'high', proof: { text: 'sixth login fails', command: null }, contract_paths: [],
    };
    for (const rebuild of [null, { cause: 'conflict', siblings: [], conflicts: [], diff: '', lessons: [] }]) {
      const parsed = run_input_schema.parse({
        ...input,
        agent: { ...input.agent, pre_prompt: '  Keep the public API.  ', future: 'ignored' },
        step: { ...step, rebuild },
      });
      expect(input_to_config(parsed).config.prompt).toBe(
        `Keep the public API.\n\n${input.agent.prompt}\n\n${readFileSync(CONTEXT_FIXTURE, 'utf8').trim()}`,
      );
    }
    const with_prefix = (pre_prompt: unknown) => ({ ...input, agent: { ...input.agent, pre_prompt } });
    expect(input_to_config(run_input_schema.parse(with_prefix('  '))).config.prompt).toBe(input_to_config(input).config.prompt);
    expect(run_input_schema.safeParse(with_prefix(123)).success).toBe(false);
  });

  it('keeps a pre_prompt of several lines whole, a heading and a fence included, once and ahead of the body', () => {
    const input = local_input();
    const context = readFileSync(CONTEXT_FIXTURE, 'utf8').trim();
    const pre = '## TASK\n\n```\nnever run git push\n```\n\n- keep the public API\n- no new dependencies';
    const prompt_with = (pre_prompt: string) =>
      input_to_config(run_input_schema.parse({ ...input, agent: { ...input.agent, pre_prompt } })).config.prompt;
    expect(prompt_with(`\n\n${pre}\n\n`)).toBe(`${pre}\n\n${input.agent.prompt}\n\n${context}`);
    expect(prompt_with('')).toBe(input_to_config(input).config.prompt);
    expect(prompt_with(' \n\t\n ')).toBe(input_to_config(input).config.prompt);
    // A body that is blank leaves the pre-prompt straight before the context.
    const bare = run_input_schema.parse({ ...input, agent: { ...input.agent, prompt: ' ', pre_prompt: pre } });
    expect(input_to_config(bare).config.prompt).toBe(`${pre}\n\n${context}`);
  });

  it('ignores budget.timeout_ms, which runciter enforces itself', () => {
    const { config } = input_to_config(local_input());
    expect(Object.values(config)).not.toContain(1_800_000);
  });

  it("seals the run directory's parent, whatever state root the argv names, and puts no such key in the config", () => {
    const input = local_input();
    const parent = dirname(resolve(input.run_dir));
    expect(input_to_config(input).sealed_roots).toEqual([parent]);
    const moved = input_to_config(input, { state_dir: '/elsewhere/state' });
    expect(moved.sealed_roots).toEqual([parent]);
    expect(moved.config).not.toHaveProperty('sealed_roots');
  });

  it('hands workspace.base_commit on as the baseline when runciter set one, and none when it is null', () => {
    const input = local_input();
    const set = { ...input, workspace: { ...input.workspace, base_commit: 'abc1234' } };
    expect(input_to_config(set).baseline).toBe('abc1234');
    const unset = { ...input, workspace: { ...input.workspace, base_commit: null } };
    expect(input_to_config(unset)).not.toHaveProperty('baseline');
    // It is the run's seed, never a setting: the config carries nothing of it.
    expect(JSON.stringify(input_to_config(set).config)).not.toContain('abc1234');
  });

  it("lets the argv's --check, --state-dir and --run-id win, and passes its other settings through", () => {
    with_check_script();
    const { config, run_id } = input_to_config(local_input(), {
      check: 'pnpm test',
      state_dir: '/elsewhere/state',
      run_id: 'from-argv',
      builder_model: 'sonnet',
      critic_provider: 'ollama',
    });
    expect(config.check).toBe('pnpm test');
    expect(config.state_dir).toBe('/elsewhere/state');
    expect(run_id).toBe('from-argv');
    expect(config.builder_model).toBe('sonnet');
    expect(config.critic_provider).toBe('ollama');
  });

  it("puts runciter's budget over the argv's cap, and keeps the argv's when runciter gives none", () => {
    expect(input_to_config(local_input(), { max_cost_usd: 1 }).config.max_cost_usd).toBe(5);
    expect(input_to_config(local_input({ max_cost_usd: null }), { max_cost_usd: 1 }).config.max_cost_usd).toBe(1);
    expect(input_to_config(local_input({ max_cost_usd: null })).config).not.toHaveProperty('max_cost_usd');
  });

  it('reads stage.verify the way runciter verifies with it', () => {
    expect(input_to_config(local_input({ verify: 'none' })).config.check).toBe('none');
    expect(input_to_config(local_input({ verify: 'make test' })).config.check).toBe('make test');
    // auto with no package.json at all
    expect(input_to_config(local_input({ verify: 'auto' })).config.check).toBe('none');
    expect(check_from_verify('auto', JSON.stringify({ scripts: { test: 'vitest' } }))).toBe('none');
    expect(check_from_verify('auto', 'not json')).toBe('none');
    expect(check_from_verify('auto', JSON.stringify({ scripts: { check: 'checkride' } }))).toBe('pnpm check');
  });

  it("leaves out an empty agent prompt rather than opening on a blank line", () => {
    const input = { ...local_input(), agent: { ...local_input().agent, prompt: '  \n' } };
    expect(input_to_config(input).config.prompt).toBe(readFileSync(CONTEXT_FIXTURE, 'utf8').trim());
  });

  it("refuses an input whose context.md can't be read, naming the path", () => {
    const missing = join(run_dir, 'context.md');
    const input = { ...local_input(), context: { ...local_input().context, markdown_path: missing } };
    expect(() => input_to_config(input)).toThrow(missing);
  });

  it('gives a config volley resolves, its state in the run directory and outside the workspace', () => {
    with_check_script();
    const { config, run_id } = input_to_config(local_input());
    const resolved = resolve_config(config, { run_id, env: {} });
    expect(resolved.run_id).toBe('01JCZ7Q3V8M2K4T6R9X0B5N1HD');
    expect(resolved.state_dir).toBe(join(run_dir, 'volley'));
    expect(resolved.check_resolved).toBe('command');
    expect(resolved.max_cost_usd).toBe(5);
  });
});

describe('the criteria as caller items, under --verify always', () => {
  it('makes each line of task.criteria one caller item, its text as runciter gave it', () => {
    const input = local_input();
    const { config } = input_to_config(input, { verify: 'always' });
    expect(config.caller_items).toEqual([
      {
        id: 'S1',
        kind: 'S',
        slug: 'the-card-shows-the-sum',
        text: "The card shows the sum of every run's cost_usd under the title",
        source: 'caller',
      },
      { id: 'S2', kind: 'S', slug: 'a-task-with-no-runs', text: 'A task with no runs shows no total', source: 'caller' },
      { id: 'S3', kind: 'S', slug: 'pnpm-check-is-green', text: 'pnpm check is green', source: 'caller' },
    ]);
    // The criteria stay recorded as they came.
    expect(config.criteria).toBe(input.task.criteria);
  });

  it('keeps a criteria line that opens with C: as a constraint item, word for word, in the order runciter gave (D69 (caller-constraint-lines))', () => {
    const items = criteria_items('Totals print\nC: pnpm check still passes\n- [ ] C: the README is unchanged\nA task with no runs shows none\n');
    expect(items.map((item) => [item.id, item.kind, item.text])).toEqual([
      ['S1', 'S', 'Totals print'],
      ['C1', 'C', 'pnpm check still passes'],
      ['C2', 'C', 'the README is unchanged'],
      ['S2', 'S', 'A task with no runs shows none'],
    ]);
  });

  it('reads plain lines, numbered lines and task boxes alike, skips blank ones, and keeps two slugs apart', () => {
    const items = criteria_items('1. Totals print\n\n* [ ] Totals print\n   plain line, no marker  \n');
    expect(items.map((item) => [item.id, item.slug, item.text])).toEqual([
      ['S1', 'totals-print', 'Totals print'],
      ['S2', 'totals-print-2', 'Totals print'],
      ['S3', 'plain-line-no-marker', 'plain line, no marker'],
    ]);
    expect(criteria_items('  \n\n')).toEqual([]);
  });

  it('gives no caller items for blank criteria, and none at all without the flag', () => {
    const blank = { ...local_input(), task: { ...local_input().task, criteria: '\n' } };
    expect(input_to_config(blank, { verify: 'always' }).config).not.toHaveProperty('caller_items');
    const input = local_input();
    const { config } = input_to_config(input);
    expect(config).not.toHaveProperty('caller_items');
    expect(input_to_config(input, { verify: 'never' }).config).not.toHaveProperty('caller_items');
  });

  it('resolves the items into the full run, and refuses more than a contract holds before any spend', () => {
    const input = local_input({ verify: 'true' });
    const resolved = resolve_config(input_to_config(input, { verify: 'always' }).config, {
      run_id: 'caller-items',
      env: {},
    });
    expect(resolved.caller_items?.map((item) => item.id)).toEqual(['S1', 'S2', 'S3']);
    const thirteen = Array.from({ length: 13 }, (_, n) => `- criterion ${String(n + 1)}`).join('\n');
    const long = { ...input, task: { ...input.task, criteria: thirteen } };
    expect(() =>
      resolve_config(input_to_config(long, { verify: 'always' }).config, { run_id: 'too-many', env: {} }),
    ).toThrow(/the caller's items can't make a contract: a contract holds at most 12 items; refused: S13/);
  });
});

describe('result_to_output', () => {
  it('turns a converged run into a passed RunOutput the strict schema takes, and round-trips it', () => {
    const summary = run_summary();
    const output = result_to_output(summary, {
      feedback: 'Approved: the total sums every run once.\n',
      artifacts: [CRITIC_FEEDBACK_ARTIFACT],
    });
    expect(output.status).toBe('passed');
    expect(output).not.toHaveProperty('fail_reason');
    expect(output.summary).toBe(
      'volley: success after 2 iterations, verdict approved.\n\nApproved: the total sums every run once.',
    );
    expect(output.usage).toEqual({
      cost_usd: 0.84,
      cost_source: 'estimated',
      input_tokens: 170889,
      output_tokens: 2727,
    });
    expect(output.artifacts).toEqual([CRITIC_FEEDBACK_ARTIFACT]);
    expect(output.lessons).toEqual([]);
    expect(output.data).toEqual(summary);
    const wire = JSON.parse(JSON.stringify(output)) as unknown;
    expect(run_output_schema.parse(wire)).toEqual(output);
  });

  it('gives a run with no critic feedback a status line for its summary, never an empty one', () => {
    const output = result_to_output(
      run_summary({ status: 'budget_exhausted', iterations_completed: 1, final_verdict: null }),
    );
    expect(output.summary).toBe('volley: budget_exhausted after 1 iteration, verdict none.');
    expect(output).not.toHaveProperty('artifacts');
    expect(output).not.toHaveProperty('detail');
    expect(run_output_schema.parse(JSON.parse(JSON.stringify(output)) as unknown)).toEqual(output);
  });

  it('treats blank feedback as none', () => {
    const output = result_to_output(run_summary(), { feedback: '  \n' });
    expect(output.summary).toBe('volley: success after 2 iterations, verdict approved.');
  });

  it('cuts a long summary to 4000 characters', () => {
    const output = result_to_output(run_summary(), { feedback: 'x'.repeat(10_000) });
    expect(output.summary).toHaveLength(SUMMARY_MAX_CHARS);
    expect(output.summary.endsWith('…')).toBe(true);
    expect(run_output_schema.safeParse(output).success).toBe(true);
  });

  it("names a builder, check or critic error by its phase, with the error's message as the detail", () => {
    const errored = run_summary({ status: 'error', final_verdict: null });
    const builder = result_to_output(errored, { error: phase_error('builder', 1, new provider_error('boom')) });
    expect(builder.status).toBe('failed');
    expect(builder.fail_reason).toBe('builder_error');
    expect(builder.detail).toBe('builder failed on iteration 1: boom');
    expect(result_to_output(errored, { error: check_error('checkride crashed') }).fail_reason).toBe('check_error');
    expect(result_to_output(errored, { error: phase_error('check', 2, new Error('spawn')) }).fail_reason).toBe(
      'check_error',
    );
    expect(
      result_to_output(errored, { error: phase_error('critic', 2, new schema_validation_error('invalid', [], 'raw')) })
        .fail_reason,
    ).toBe('critic_error');
    // runciter has no reason for a tester, whose errors exit as a builder's do
    expect(result_to_output(errored, { error: phase_error('tester', 1, new provider_error('boom')) }).fail_reason).toBe(
      'builder_error',
    );
    expect(result_to_output(errored).fail_reason).toBe('builder_error');
    for (const output of [builder, result_to_output(errored)]) {
      expect(run_output_schema.safeParse(output).success).toBe(true);
    }
  });
});

/** A full run's verdict, two items passing, with `overrides` over it. */
function verdict(overrides: Partial<VerifySummary> = {}): VerifySummary {
  return {
    status: 'satisfied',
    contract_source: 'drafted',
    items: [
      { id: 'S1', slug: 'the-card-shows-the-sum', status: 'pass', command: 'pnpm test total', saw: '1 passed' },
      { id: 'S2', slug: 'a-task-with-no-runs', status: 'pass', command: 'pnpm test empty', saw: '1 passed' },
    ],
    counts: { pass: 2, fail: 0, cannot_verify: 0, no_result: 0, findings_confirmed: 0 },
    unverified: [],
    reasons: [],
    refuted: [],
    contract_cost_usd: 0.02,
    verifier_cost_usd: 0.05,
    files: { contract: 'contract.md', verdict: 'verdict.json', evidence: ['evidence/r1/S1.txt'] },
    ...overrides,
  };
}

describe('result_to_output for a full run', () => {
  it('passes on satisfied, its summary the verdict item by item, its data the verdict and evidence', () => {
    const summary = run_summary({ status: 'satisfied', final_verdict: null, iterations_completed: 1, verify: verdict() });
    const output = result_to_output(summary, { feedback: 'a builder note that is not the verdict' });
    expect(output.status).toBe('passed');
    expect(output.summary).toBe(
      'volley: satisfied after 1 round, 2 of 2 items pass.\n\n' +
        'S1 (the-card-shows-the-sum): pass, `pnpm test total` showed: 1 passed\n' +
        'S2 (a-task-with-no-runs): pass, `pnpm test empty` showed: 1 passed',
    );
    expect(output.data).toEqual(summary);
    expect((output.data as RunSummary).verify?.files.evidence).toEqual(['evidence/r1/S1.txt']);
    expect(run_output_schema.parse(JSON.parse(JSON.stringify(output)) as unknown)).toEqual(output);
  });

  it('maps each of the four statuses to a pass or one of runciter\'s fail reasons, with why it fell short', () => {
    const cases: Array<[RunStatus, 'passed' | 'failed', string | undefined]> = [
      ['satisfied', 'passed', undefined],
      ['satisfied_unverified', 'passed', undefined],
      ['not_converged', 'failed', 'iterations_exhausted'],
      ['needs_person', 'failed', 'needs_person'],
    ];
    for (const [status, passed, reason] of cases) {
      const output = result_to_output(
        run_summary({
          status,
          final_verdict: null,
          verify: verdict({
            status: status === 'satisfied_unverified' ? 'satisfied_unverified' : 'failed',
            items: [{ id: 'S1', slug: 'x', status: 'fail', command: 'pnpm test x', saw: 'expected 3, got 6' }],
            counts: { pass: 0, fail: 1, cannot_verify: 0, no_result: 0, findings_confirmed: 0 },
            reasons: ['1 of 3 hidden tests failed'],
          }),
        }),
      );
      expect(output.status).toBe(passed);
      expect(output.fail_reason).toBe(reason);
      expect(output.summary).toBe(
        `volley: ${status} after 2 rounds, 0 of 1 item pass.\n\n` +
          'S1 (x): fail, `pnpm test x` showed: expected 3, got 6\n\n- 1 of 3 hidden tests failed',
      );
      expect(run_output_schema.safeParse(output).success).toBe(true);
    }
  });
});

describe('result_to_output for a stop for a person', () => {
  const stopped = (needs_person: RunSummary['needs_person']): RunSummary =>
    run_summary({
      status: 'needs_person',
      final_verdict: null,
      ...(needs_person !== undefined ? { needs_person } : {}),
      verify: verdict({
        status: 'failed',
        items: [{ id: 'S2', slug: 'burst', status: 'fail', command: 'pnpm test burst', saw: 'limit 10, wanted 100' }],
        counts: { pass: 0, fail: 1, cannot_verify: 0, no_result: 0, findings_confirmed: 0 },
        reasons: [],
      }),
    });

  it('says needs_person, its detail the ending line and then the opening of the build\'s note', () => {
    const line = 'a build flagged a test as conflicting with the goal: S2';
    const note = 'S2 conflicts with the goal.\n\nWhich limit is it, 10 or 100?\n';
    const output = result_to_output(stopped({ reason: 'test_conflict', subjects: ['S2'], line }), {
      conflict_note: note,
    });
    expect(output.status).toBe('failed');
    expect(output.fail_reason).toBe('needs_person');
    expect(output.detail?.startsWith(`${line}\n\n`)).toBe(true);
    expect(output.detail).toContain('Which limit is it, 10 or 100?');
    expect(run_output_schema.safeParse(output).success).toBe(true);
  });

  it('gives each of the four reasons a detail that is never empty and never past 4000 characters', () => {
    const reasons = ['test_conflict', 'same_failure_again', 'items_contradict', 'red_seed_unchanged'] as const;
    for (const reason of reasons) {
      for (const line of ['', `the ${reason} line`]) {
        for (const note of [null, '', 'x'.repeat(9000)]) {
          const output = result_to_output(stopped({ reason, subjects: ['S2'], line }), { conflict_note: note });
          expect(output.fail_reason, reason).toBe('needs_person');
          expect(output.detail?.trim().length ?? 0, `${reason} ${line}`).toBeGreaterThan(0);
          expect(output.detail?.length ?? 0, reason).toBeLessThanOrEqual(4000);
          expect(run_output_schema.safeParse(output).success, reason).toBe(true);
        }
      }
    }
  });

  it('reads the note only for an ending a note explains, never for the same failure again', () => {
    const output = result_to_output(
      stopped({ reason: 'same_failure_again', subjects: ['S2'], line: 'the same failure again after the restart: S2' }),
      { conflict_note: 'a stale note from an earlier round' },
    );
    expect(output.detail).toBe('the same failure again after the restart: S2');
  });

  it('still gives a detail when the summary carries no ending at all', () => {
    const output = result_to_output(stopped(undefined));
    expect(output.fail_reason).toBe('needs_person');
    expect(output.detail).toBe('the run stopped for a person');
  });
});

describe("the tester's kept tests on the wire", () => {
  const kept = ['test/a.test.js', 'test/b.test.js'];

  it('says how many test files the run left, before the attention lines, and lists them in data', () => {
    const output = result_to_output(
      run_summary({
        status: 'satisfied',
        final_verdict: null,
        verify: verdict(),
        tester_files: kept,
        attention: [{ kind: 'cannot_verify', evidence: { item: 'S2' }, text: 'S2 (burst) stands at cannot_verify' }],
      }),
    );
    expect(output.summary).toContain(
      '\n\ntests: the tester left 2 test files in the workspace (data.tester_files lists them).\n\nattention:\n',
    );
    expect((output.data as RunSummary).tester_files).toEqual(kept);
    expect(run_output_schema.safeParse(output).success).toBe(true);
    // The count changes nothing a caller gates on (C4 (no-threshold)).
    expect(output.status).toBe('passed');
    expect(output.fail_reason).toBeUndefined();
  });

  it('counts one file as one, and says nothing when the run left none', () => {
    const one = result_to_output(
      run_summary({ status: 'satisfied', final_verdict: null, verify: verdict(), tester_files: kept.slice(0, 1) }),
    );
    expect(one.summary).toContain('tests: the tester left 1 test file in the workspace');
    for (const tester_files of [[], undefined]) {
      const none = result_to_output(
        run_summary({ status: 'satisfied', final_verdict: null, verify: verdict(), ...(tester_files ? { tester_files } : {}) }),
      );
      expect(none.summary).not.toContain('tests:');
    }
  });
});

describe('the attention reasons at the top level', () => {
  const two: AttentionReason[] = [
    { kind: 'review_lead', evidence: { file: 'src/limiter.ts', line: 42 }, text: 'burst: the window resets early' },
    { kind: 'cannot_verify', evidence: { item: 'S2' }, text: 'S2 (burst) stands at cannot_verify' },
  ];

  it('sends one entry a reason, with no key but kind, where and fact, where as stderr prints it', () => {
    const output = result_to_output(
      run_summary({ status: 'satisfied', final_verdict: null, verify: verdict(), attention: two }),
    );
    const expected: RunAttention[] = [
      { kind: 'review_lead', where: 'src/limiter.ts:42', fact: 'burst: the window resets early' },
      { kind: 'cannot_verify', where: 'S2', fact: 'S2 (burst) stands at cannot_verify' },
    ];
    expect(output.attention).toEqual(expected);
    for (const entry of output.attention ?? []) expect(Object.keys(entry).toSorted()).toEqual(['fact', 'kind', 'where']);
    expect(run_output_schema.safeParse(output).success).toBe(true);
    // The summary's own lines and data stay as they were (D6 (summary-and-data-stay)).
    expect(output.summary).toContain('attention:\n- review_lead at src/limiter.ts:42: burst: the window resets early');
    expect((output.data as RunSummary).attention).toEqual(two);
  });

  it('sends them on a failure too, and no attention key when the run raised none', () => {
    const failed = result_to_output(
      run_summary({ status: 'not_converged', final_verdict: null, verify: verdict(), attention: two }),
    );
    expect(failed.status).toBe('failed');
    expect(failed.attention).toHaveLength(2);
    for (const attention of [[], undefined]) {
      const quiet = result_to_output(
        run_summary({ status: 'satisfied', final_verdict: null, verify: verdict(), ...(attention ? { attention } : {}) }),
      );
      expect(quiet).not.toHaveProperty('attention');
    }
  });

  it('holds each of the five kinds to the caps, cutting a 600-character text rather than refusing it', () => {
    const long = 'x'.repeat(600);
    const evidence: Record<(typeof ATTENTION_KINDS)[number], AttentionReason['evidence']> = {
      standing_test: { path: long },
      review_lead: { file: long, line: 7 },
      cannot_verify: { item: long },
      contract_changed: { item: long },
      dependency_manifest: { path: long },
    };
    for (const kind of ATTENTION_KINDS) {
      const [entry] = attention_entries([{ kind, evidence: evidence[kind], text: long }]);
      expect(entry?.kind, kind).toBe(kind);
      expect(entry?.where.length, kind).toBe(ATTENTION_TEXT_MAX_CHARS);
      expect(entry?.fact.length, kind).toBe(ATTENTION_TEXT_MAX_CHARS);
      const output = result_to_output(
        run_summary({
          status: 'satisfied',
          final_verdict: null,
          verify: verdict(),
          attention: [{ kind, evidence: evidence[kind], text: long }],
        }),
      );
      expect(run_output_schema.safeParse(output).success, kind).toBe(true);
    }
  });

  it('gives an entry that would be empty its kind as text, and sends every reason past runciter\'s 20', () => {
    const [blank] = attention_entries([{ kind: 'dependency_manifest', evidence: { path: '' }, text: '  ' }]);
    expect(blank).toEqual({ kind: 'dependency_manifest', where: 'dependency_manifest', fact: 'dependency_manifest' });
    const many = Array.from({ length: 25 }, (_, n): AttentionReason => ({
      kind: 'cannot_verify',
      evidence: { item: `S${String(n + 1)}` },
      text: 'no reproduced command',
    }));
    expect(attention_entries(many)).toHaveLength(25);
  });
});

describe('fail_reason_of', () => {
  it("maps each status onto runciter's runner fail reasons", () => {
    const table: Array<[RunStatus, string | null]> = [
      ['success', null],
      ['budget_exhausted', 'iterations_exhausted'],
      ['satisfied', null],
      ['satisfied_unverified', null],
      ['not_converged', 'iterations_exhausted'],
      ['needs_person', 'needs_person'],
      ['cost_cap_reached', 'cost_cap'],
      ['gate_edit_blocked', 'gate_edit_blocked'],
      ['interrupted', 'interrupted'],
      ['tester_passed_early', 'not_passed'],
      ['rejected', 'not_passed'],
      ['running', 'not_passed'],
      ['error', 'builder_error'],
    ];
    for (const [status, reason] of table) expect(fail_reason_of(status)).toBe(reason);
  });

  it('reads an abort under an error as an interruption', () => {
    expect(fail_reason_of('error', phase_error('builder', 1, new aborted_error('sigterm')))).toBe('interrupted');
  });
});

describe('run_output_schema', () => {
  const passed = { protocol: 'runciter.run/1', status: 'passed', summary: 'ok' };

  it('refuses an unknown key, as runciter does', () => {
    expect(run_output_schema.safeParse(passed).success).toBe(true);
    expect(run_output_schema.safeParse({ ...passed, sumary: 'typo' }).success).toBe(false);
    expect(
      run_output_schema.safeParse({ ...passed, usage: { cost_usd: 1, currency: 'usd' } }).success,
    ).toBe(false);
  });

  it('needs a fail reason on a failure, and only one of the ten a runner may report', () => {
    expect(run_output_schema.safeParse({ ...passed, status: 'failed' }).success).toBe(false);
    for (const fail_reason of ['not_passed', 'needs_person', 'seed_red']) {
      expect(run_output_schema.safeParse({ ...passed, status: 'failed', fail_reason }).success).toBe(true);
    }
    // runciter assigns these two itself; a runner may not report them.
    for (const fail_reason of ['timeout', 'verify_failed', 'no_changes']) {
      expect(run_output_schema.safeParse({ ...passed, status: 'failed', fail_reason }).success).toBe(false);
    }
  });

  it("parses all six outputs of runciter 0.5.1's attentive.ts fixture, as they were printed", () => {
    const outputs = JSON.parse(readFileSync(ATTENTIVE_FIXTURE, 'utf8')) as Record<string, unknown>;
    expect(Object.keys(outputs).toSorted()).toEqual(['attention', 'many', 'needs_person', 'noted', 'quiet', 'seed_red']);
    for (const [mode, output] of Object.entries(outputs)) {
      const parsed = run_output_schema.safeParse(output);
      expect(parsed.success, mode).toBe(true);
      expect(parsed.data, mode).toEqual(output);
    }
    // The list is uncapped on the wire; runciter keeps the first 20 itself.
    expect(run_output_schema.parse(outputs['many']).attention).toHaveLength(25);
  });

  describe('an attention entry', () => {
    const entry = { kind: 'unverified', where: 'S2 (burst)', fact: 'No test covers the burst case.' };
    const with_entry = (value: unknown): unknown => ({ ...passed, attention: [value] });

    it('takes a kind, a where and a fact, on a pass or a failure', () => {
      expect(run_output_schema.safeParse(with_entry(entry)).success).toBe(true);
      expect(
        run_output_schema.safeParse({ ...passed, status: 'failed', fail_reason: 'needs_person', attention: [entry] })
          .success,
      ).toBe(true);
      expect(run_output_schema.safeParse({ ...passed, attention: [] }).success).toBe(true);
    });

    it('refuses a fourth key, and a missing one', () => {
      expect(run_output_schema.safeParse(with_entry({ ...entry, severity: 'high' })).success).toBe(false);
      const { fact: _fact, ...no_fact } = entry;
      expect(run_output_schema.safeParse(with_entry(no_fact)).success).toBe(false);
    });

    it('refuses an empty string in any of the three', () => {
      for (const key of ['kind', 'where', 'fact']) {
        expect(run_output_schema.safeParse(with_entry({ ...entry, [key]: '' })).success, key).toBe(false);
      }
    });

    it('holds kind to 64 characters and where and fact to 500', () => {
      const caps: Array<[string, number]> = [
        ['kind', ATTENTION_KIND_MAX_CHARS],
        ['where', ATTENTION_TEXT_MAX_CHARS],
        ['fact', ATTENTION_TEXT_MAX_CHARS],
      ];
      expect(caps.map(([, cap]) => cap)).toEqual([64, 500, 500]);
      for (const [key, cap] of caps) {
        expect(run_output_schema.safeParse(with_entry({ ...entry, [key]: 'x'.repeat(cap) })).success, key).toBe(true);
        expect(run_output_schema.safeParse(with_entry({ ...entry, [key]: 'x'.repeat(cap + 1) })).success, key).toBe(
          false,
        );
      }
    });
  });

  it('refuses an empty summary, and whole-number token counts only', () => {
    expect(run_output_schema.safeParse({ ...passed, summary: '' }).success).toBe(false);
    expect(run_output_schema.safeParse({ ...passed, usage: { input_tokens: 1.5 } }).success).toBe(false);
  });
});
