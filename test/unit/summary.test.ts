import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EMPTY_USAGE } from '../../src/cost.js';
import { archive_iteration } from '../../src/iteration.js';
import { initial_state } from '../../src/loop_state.js';
import { archive_ledger } from '../../src/ledger.js';
import type { LedgerEntry } from '../../src/ledger.js';
import {
  build_run_summary,
  first_green_hidden,
  full_run_extras,
  read_tester_files,
  transport_of,
  verify_summary_of,
  write_run_summary,
} from '../../src/summary.js';
import { tally_verdict } from '../../src/verdict.js';
import type { CheckedReport } from '../../src/verdict.js';
import type { ClimbReason, Contract, EffortRung, RunResult, RunStatus } from '../../src/types.js';
import { initialize_run_state } from '../../src/workspace.js';
import { test_config, temp_workspace } from '../helpers/harness.js';

/** Write a per-iteration archive the way `archive_iteration` does, so the
 * summary reads a real on-disk shape. */
function archive(
  workspace: string,
  iteration: number,
  fields: {
    tool_calls?: number;
    salvaged?: number;
    check_ran?: boolean;
    check_ok?: boolean;
    failing_slots?: string[];
    gate_edits?: string[];
    rung?: EffortRung | null;
    rung_model?: string | null;
    climbed?: ClimbReason | null;
    effort_ignored?: boolean;
  },
): void {
  const dir = join(workspace, '.volley', 'iterations', String(iteration).padStart(3, '0'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'summary.json'),
    JSON.stringify({
      iteration,
      ...(fields.rung !== undefined ? { rung: fields.rung } : {}),
      ...(fields.rung_model !== undefined ? { rung_model: fields.rung_model } : {}),
      ...(fields.climbed !== undefined ? { climbed: fields.climbed } : {}),
      ...(fields.effort_ignored !== undefined ? { effort_ignored: fields.effort_ignored } : {}),
      builder:
        fields.tool_calls === undefined
          ? null
          : { tool_calls: fields.tool_calls, salvaged_tool_calls: fields.salvaged ?? 0 },
      check:
        fields.check_ran === undefined
          ? null
          : { ran: fields.check_ran, ok: fields.check_ok ?? false, failing_slots: fields.failing_slots ?? [] },
      changes:
        fields.gate_edits === undefined
          ? null
          : { baseline: 'abc', files: [], gate_edits: fields.gate_edits, total: 0, truncated: false },
    }),
  );
}

function run_result(overrides: Partial<RunResult> = {}): RunResult {
  return {
    run_id: 'test-run-id',
    status: 'success' satisfies RunStatus,
    started_at: '2026-07-15T00:00:00.000Z',
    completed_at: '2026-07-15T00:01:30.000Z',
    iterations_completed: 2,
    total_usage: EMPTY_USAGE,
    total_cost_usd: 0.42,
    builder_cost_usd: 0.3,
    critic_cost_usd: 0.12,
    tester_cost_usd: 0,
    prefilter_cost_usd: 0,
    check_duration_ms: 4200,
    builder_max_steps_hits: 0,
    final_verdict: 'approved',
    salvaged_branch: null,
    run_state_dir: '/state/volley/test-run-id',
    mode: 'run',
    ...overrides,
  };
}

describe('transport_of', () => {
  it('maps claude_cli to its CLI transport, the local providers to ai_sdk, and openrouter to native', () => {
    expect(transport_of('claude_cli')).toBe('claude_cli');
    expect(transport_of('ollama')).toBe('ai_sdk');
    expect(transport_of('lmstudio')).toBe('ai_sdk');
    expect(transport_of('openrouter')).toBe('native');
  });
});

describe('build_run_summary', () => {
  it('folds the seven comparison metrics onto the run result', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      mkdirSync(join(workspace, '.volley'), { recursive: true });
      archive(workspace, 1, { tool_calls: 4, salvaged: 1, check_ran: true, check_ok: false, failing_slots: ['types'] });
      archive(workspace, 2, { tool_calls: 6, salvaged: 2, check_ran: true, check_ok: true });
      const config = test_config({ workspace, builder_provider: 'ollama', critic_provider: 'ollama' });

      const { comparison } = build_run_summary(config, run_result());

      expect(comparison.builder_transport).toBe('ai_sdk');
      expect(comparison.critic_transport).toBe('ai_sdk');
      expect(comparison.iterations_to_converge).toBe(2);
      expect(comparison.wall_clock_ms).toBe(90_000);
      expect(comparison.total_cost_usd).toBe(0.42);
      expect(comparison.final_verdict).toBe('approved');
      expect(comparison.check_trajectory).toEqual([
        { iteration: 1, ran: true, ok: false, failing_slots: ['types'] },
        { iteration: 2, ran: true, ok: true, failing_slots: [] },
      ]);
      // 3 of 10 builder tool calls were salvaged across the run.
      expect(comparison.local_salvage).toEqual({ tool_calls: 10, salvaged_tool_calls: 3, rate: 0.3 });
    } finally {
      cleanup();
    }
  });

  it('leaves converge/wall-clock null when the run did not converge', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      mkdirSync(join(workspace, '.volley'), { recursive: true });
      const config = test_config({ workspace });
      const { comparison } = build_run_summary(
        config,
        run_result({ status: 'budget_exhausted', completed_at: null, final_verdict: null }),
      );
      expect(comparison.iterations_to_converge).toBeNull();
      expect(comparison.wall_clock_ms).toBeNull();
      // No archives, a claude_cli builder that reports no tool calls: salvage is 0, not NaN.
      expect(comparison.local_salvage).toEqual({ tool_calls: 0, salvaged_tool_calls: 0, rate: 0 });
      expect(comparison.check_trajectory).toEqual([]);
      expect(comparison.builder_transport).toBe('claude_cli');
    } finally {
      cleanup();
    }
  });
});

describe('write_run_summary', () => {
  it('writes the enriched summary to .volley/summary.json', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      mkdirSync(join(workspace, '.volley'), { recursive: true });
      const config = test_config({ workspace });
      write_run_summary(config, run_result());
      const written = JSON.parse(readFileSync(join(workspace, '.volley', 'summary.json'), 'utf8'));
      // The RunResult top level survives (load_resume_state still reads it)...
      expect(written.run_id).toBe('test-run-id');
      expect(written.status).toBe('success');
      // ...alongside the comparison block.
      expect(written.comparison.iterations_to_converge).toBe(2);
    } finally {
      cleanup();
    }
  });
});

describe('comparison.gate_edits', () => {
  it('unions every iteration\'s gate edits, sorted and de-duplicated', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      // Edited in iteration 1, edited again in 2 alongside a second file: an
      // edit that a later iteration reverts still happened.
      archive(workspace, 1, { gate_edits: ['test/b.test.mjs'] });
      archive(workspace, 2, { gate_edits: ['test/b.test.mjs', 'package.json'] });
      const summary = build_run_summary(test_config({ workspace }), run_result());
      expect(summary.comparison.gate_edits).toEqual(['package.json', 'test/b.test.mjs']);
    } finally {
      cleanup();
    }
  });

  it('is empty for a run that only touched the implementation', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      archive(workspace, 1, { gate_edits: [] });
      const summary = build_run_summary(test_config({ workspace }), run_result());
      expect(summary.comparison.gate_edits).toEqual([]);
    } finally {
      cleanup();
    }
  });

  it('is empty when the archives predate change detection', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      archive(workspace, 1, { check_ran: true, check_ok: true });
      const summary = build_run_summary(test_config({ workspace }), run_result());
      expect(summary.comparison.gate_edits).toEqual([]);
    } finally {
      cleanup();
    }
  });
});

describe('the effort ladder in the summaries', () => {
  it("archives each iteration's rung, why it climbed, and whether its effort was ignored", () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = test_config({ workspace, effort_ladder: ['low', 'medium'] });
      initialize_run_state(config);
      const built = {
        provider: 'ollama',
        model: 'qwen3:8b',
        session_id: null,
        duration_ms: 1,
        usage: EMPTY_USAGE,
        cost_usd: 0,
        cost_source: 'engine_derived' as const,
        finish_reason: 'stop' as const,
        tool_calls: 0,
        salvaged_tool_calls: 0,
      };
      archive_iteration(config, { ...initial_state(), iteration: 1, builds: 1, rung: 'low', builder: built });
      archive_iteration(config, {
        ...initial_state(),
        iteration: 2,
        builds: 2,
        rung: 'medium',
        climbed: 'check_failed',
        builder: { ...built, effort_ignored: true },
      });
      const read = (n: string) =>
        JSON.parse(readFileSync(join(workspace, '.volley', 'iterations', n, 'summary.json'), 'utf8')) as Record<
          string,
          unknown
        >;
      expect(read('001')).toMatchObject({ rung: 'low', climbed: null, effort_ignored: false });
      expect(read('002')).toMatchObject({ rung: 'medium', climbed: 'check_failed', effort_ignored: true });
      expect((read('002')['builder'] as Record<string, unknown>)['effort_ignored']).toBe(true);
    } finally {
      cleanup();
    }
  });

  it('lists the rungs in run order and calls a climbing ladder not flat', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      archive(workspace, 1, { rung: 'low', climbed: null });
      archive(workspace, 2, { rung: 'medium', climbed: 'check_failed' });
      archive(workspace, 3, { rung: 'high', climbed: 'critic_rejected' });
      const { comparison } = build_run_summary(test_config({ workspace }), run_result());
      expect(comparison.rungs).toEqual(['low', 'medium', 'high']);
      expect(comparison.ladder_flat).toBe(false);
    } finally {
      cleanup();
    }
  });

  it("lists each build's rung model beside its effort, and counts a change of model as a climb", () => {
    const cases: Array<[string, Parameters<typeof archive>[2][], Array<string | null>, boolean]> = [
      [
        'a model ladder at one effort',
        [
          { rung: 'high', rung_model: 'haiku' },
          { rung: 'high', rung_model: 'sonnet' },
        ],
        ['haiku', 'sonnet'],
        false,
      ],
      [
        "a provider that ignored every effort, the model changing",
        [
          { rung: 'low', rung_model: 'qwen3:8b', effort_ignored: true },
          { rung: 'low', rung_model: 'qwen3:32b', effort_ignored: true },
        ],
        ['qwen3:8b', 'qwen3:32b'],
        false,
      ],
      [
        "a model rung, then the builder's own",
        [{ rung: null, rung_model: 'haiku' }, { rung: null }],
        ['haiku', null],
        false,
      ],
      [
        'one model rung repeated',
        [
          { rung: 'high', rung_model: 'opus' },
          { rung: 'high', rung_model: 'opus' },
        ],
        ['opus', 'opus'],
        true,
      ],
      ['an archive older than the rung model', [{ rung: 'low' }, { rung: 'low' }], [null, null], true],
      [
        "a rung naming the builder's own model, beside a bare effort at the same effort",
        [{ rung: 'high' }, { rung: 'high', rung_model: 'opus' }],
        [null, 'opus'],
        true,
      ],
    ];
    for (const [name, archives, models, flat] of cases) {
      const { workspace, cleanup } = temp_workspace();
      try {
        archives.forEach((fields, index) => archive(workspace, index + 1, fields));
        const { comparison } = build_run_summary(test_config({ workspace }), run_result());
        expect(comparison.rung_models, name).toEqual(models);
        expect(comparison.ladder_flat, name).toBe(flat);
      } finally {
        cleanup();
      }
    }
  });

  it('calls the ladder flat when every build ran at one effort', () => {
    const cases: Array<[string, Parameters<typeof archive>[2][], Array<EffortRung | null>]> = [
      ['one rung repeated', [{ rung: 'high' }, { rung: 'high' }], ['high', 'high']],
      ['converged on the first build', [{ rung: 'low' }], ['low']],
      ['no ladder', [{ rung: null }, { rung: null }], [null, null]],
      ['an archive older than the rung', [{}, {}], [null, null]],
      [
        'a provider that ignored every rung',
        [
          { rung: 'low', effort_ignored: true },
          { rung: 'high', effort_ignored: true },
        ],
        ['low', 'high'],
      ],
    ];
    for (const [name, archives, rungs] of cases) {
      const { workspace, cleanup } = temp_workspace();
      try {
        archives.forEach((fields, index) => archive(workspace, index + 1, fields));
        const { comparison } = build_run_summary(test_config({ workspace }), run_result());
        expect(comparison.rungs, name).toEqual(rungs);
        expect(comparison.ladder_flat, name).toBe(true);
      } finally {
        cleanup();
      }
    }
  });

  it('records no rungs for a critique, which builds nothing', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      archive(workspace, 1, { rung: null, check_ran: true, check_ok: true });
      const { comparison } = build_run_summary(test_config({ workspace, mode: 'critique' }), run_result());
      expect(comparison.rungs).toEqual([]);
      expect(comparison.ladder_flat).toBe(true);
    } finally {
      cleanup();
    }
  });
});

/** A hidden run as an iteration archive holds it, for `first_green_hidden`. */
function archive_hidden(workspace: string, iteration: number, hidden: { passed: number; total: number } | null): void {
  const dir = join(workspace, '.volley', 'iterations', String(iteration).padStart(3, '0'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'summary.json'),
    JSON.stringify({
      iteration,
      hidden: hidden === null ? null : { ...hidden, failed_items: [], results: [], log: '' },
    }),
  );
}

const CONTRACT: Contract = {
  items: [
    { id: 'S1', kind: 'S', slug: 'empty-input', text: 'an empty file parses to []', source: 'contract' },
    { id: 'S2', kind: 'S', slug: 'bad-date', text: 'a bad date exits 1', source: 'contract' },
    { id: 'C1', kind: 'C', slug: 'parser-stays', text: 'src/parser.ts keeps its export', source: 'contract' },
    { id: 'C2', kind: 'C', slug: 'no-network', text: 'nothing calls out', source: 'contract' },
  ],
  amendments: [],
};

const exited = (exit_code: number, output: string) => ({ kind: 'exited' as const, exit_code, output, duration_ms: 5 });

/** A report after the harness: S1's pass reproduced, S2's fail confirmed, C1
 * could not be checked, C2 got no result, and one fail on S1 was refuted. */
const REPORT = {
  results: [
    {
      item: 'S1',
      status: 'pass',
      claimed: 'pass',
      command: 'node cli.js parse empty.txt',
      saw: '[]',
      check: { outcome: 'reproduced', attempts: [exited(0, '[]')] },
    },
    {
      item: 'S2',
      status: 'fail',
      claimed: 'fail',
      command: 'node cli.js parse bad.txt',
      saw: 'exit 0\nprinted a date of NaN',
      check: { outcome: 'confirmed', attempts: [exited(0, 'NaN'), exited(0, 'NaN')] },
    },
    {
      item: 'C1',
      status: 'cannot_verify',
      claimed: 'cannot_verify',
      saw: 'no way to see the export without a build',
      check: { outcome: 'not_run' },
    },
  ],
  findings: [],
  refuted: [{ command: 'node cli.js parse missing.txt', subject: 'S1', reason: 'exited 0 in a clean copy' }],
} as unknown as CheckedReport;

describe('verify_summary_of', () => {
  it('lists every item with its result, the command and what it showed, the unverified, and the refuted', () => {
    const verdict = tally_verdict({ contract: CONTRACT, report: REPORT, gate_green: true, hidden: null });
    const files = { contract: 'contract.md', verdict: 'verdict.json', evidence: ['evidence/S1.json'] };
    const summary = verify_summary_of({
      verification: { report: REPORT, verdict, files },
      contract_source: 'drafted',
      contract_cost_usd: 0.01,
      verifier_cost_usd: 0.02,
    });

    expect(summary.status).toBe('failed');
    expect(summary.items).toEqual([
      { id: 'S1', slug: 'empty-input', status: 'pass', command: 'node cli.js parse empty.txt', saw: '[]' },
      { id: 'S2', slug: 'bad-date', status: 'fail', command: 'node cli.js parse bad.txt', saw: 'exit 0\nprinted a date of NaN' },
      { id: 'C1', slug: 'parser-stays', status: 'cannot_verify', command: null, saw: 'no way to see the export without a build' },
      { id: 'C2', slug: 'no-network', status: 'no_result', command: null, saw: null },
    ]);
    expect(summary.unverified).toEqual(['C1', 'C2']);
    expect(summary.refuted).toEqual([
      { command: 'node cli.js parse missing.txt', subject: 'S1', reason: 'exited 0 in a clean copy' },
    ]);
    expect(summary.reasons).toContain('S2 (bad-date) failed, reproduced');
    expect(summary).toMatchObject({ contract_source: 'drafted', contract_cost_usd: 0.01, verifier_cost_usd: 0.02, files });
  });
});

describe('first_green_hidden', () => {
  it('reads the hidden tests of the first iteration that ran any, not a later one', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      archive_hidden(workspace, 1, null);
      archive_hidden(workspace, 2, { passed: 2, total: 4 });
      archive_hidden(workspace, 3, { passed: 4, total: 4 });
      expect(first_green_hidden(test_config({ workspace }))).toEqual({ iteration: 2, passed: 2, total: 4 });
    } finally {
      cleanup();
    }
  });

  it('is null when no gate went green, or the run hid no test', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      expect(first_green_hidden(test_config({ workspace }))).toBeNull();
      archive_hidden(workspace, 1, null);
      expect(first_green_hidden(test_config({ workspace }))).toBeNull();
    } finally {
      cleanup();
    }
  });
});

describe('a full run in summary.json', () => {
  it('carries the ledger and the first-green hidden count beside the verdict', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = test_config({ workspace, verify: 'always' });
      initialize_run_state(config);
      archive_hidden(workspace, 1, { passed: 1, total: 2 });
      const ledger: LedgerEntry[] = [
        { slug: 'off-by-one', file: 'src/parse.ts', line: 12, text: 'the loop may skip the last line', round: 1, reason: 'not_reproduced' },
      ];
      archive_ledger(join(workspace, '.volley'), ledger);

      const extras = full_run_extras(config);
      // The ledger's one lead is also the run's one reason to look (D64
      // (attention-reasons)).
      expect(extras).toEqual({
        ledger,
        hidden_first_green: { iteration: 1, passed: 1, total: 2 },
        attention: [expect.objectContaining({ kind: 'review_lead', evidence: { file: ledger[0]?.file, line: ledger[0]?.line } })],
        // No tester's record is in this folder, so no test is listed.
        tester_files: [],
      });

      write_run_summary(config, run_result({ status: 'satisfied', final_verdict: null, ...extras }));
      const written = JSON.parse(readFileSync(join(workspace, '.volley', 'summary.json'), 'utf8')) as RunResult;
      expect(written.ledger).toEqual(ledger);
      expect(written.hidden_first_green).toEqual({ iteration: 1, passed: 1, total: 2 });
    } finally {
      cleanup();
    }
  });
});

describe('tester_files', () => {
  /** A red-first record as `archive_red_first` writes it, cut to what the
   * kept tests' paths are read from. */
  function red_first(workspace: string, record: unknown): string {
    const run_dir = join(workspace, '.volley');
    mkdirSync(join(run_dir, 'tests'), { recursive: true });
    writeFileSync(join(run_dir, 'tests', 'red_first.json'), JSON.stringify(record));
    return run_dir;
  }
  const locked = (item: string, path: string) => ({ item, path, sha256: 'h', copy: `tests/locked/${item}` });

  it("lists each kept test's files by path, sorted, each once, and no hidden one", () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = test_config({ workspace });
      initialize_run_state(config);
      red_first(workspace, {
        lock: [locked('S2', 'test/b.test.js'), locked('S1', 'test/a.test.js'), locked('S1', 'test/a.fixture.json'), locked('S1', 'test/a.test.js')],
        hidden: {
          share: 0.33,
          seed: 's',
          archive: 'tests/hidden',
          tests: [{ item: 'S3', text: 't', command: 'sh test/c.test.sh', files: [locked('S3', 'test/c.test.sh')] }],
        },
      });
      const tester_files = full_run_extras(config).tester_files ?? [];
      expect(tester_files).toEqual(['test/a.fixture.json', 'test/a.test.js', 'test/b.test.js']);
      expect(tester_files).not.toContain('test/c.test.sh');

      write_run_summary(config, run_result({ status: 'satisfied', final_verdict: null, tester_files }));
      const written = JSON.parse(readFileSync(join(workspace, '.volley', 'summary.json'), 'utf8')) as RunResult;
      expect(written.tester_files).toEqual(['test/a.fixture.json', 'test/a.test.js', 'test/b.test.js']);
      expect(JSON.stringify(written)).not.toContain('test/c.test.sh');
    } finally {
      cleanup();
    }
  });

  it('leaves out a path the hidden share names, even one the lock holds (keyframes C12)', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const run_dir = red_first(workspace, {
        lock: [locked('S1', 'test/a.test.js'), locked('S3', 'test/c.test.sh')],
        hidden: { tests: [{ item: 'S3', files: [locked('S3', 'test/c.test.sh')] }] },
      });
      expect(read_tester_files(run_dir)).toEqual(['test/a.test.js']);
    } finally {
      cleanup();
    }
  });

  it('lists none for a run with no tester, a torn record, or one of another shape', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const run_dir = join(workspace, '.volley');
      expect(read_tester_files(run_dir)).toEqual([]);
      mkdirSync(join(run_dir, 'tests'), { recursive: true });
      writeFileSync(join(run_dir, 'tests', 'red_first.json'), '{"lock": [');
      expect(read_tester_files(run_dir)).toEqual([]);
      for (const record of [null, [], { lock: 'x' }, { lock: [{ path: 3 }, {}], hidden: { tests: 'x' } }, { hidden: null }]) {
        expect(read_tester_files(red_first(workspace, record))).toEqual([]);
      }
    } finally {
      cleanup();
    }
  });

  it('is absent from a run that is not a full run', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = test_config({ workspace });
      initialize_run_state(config);
      expect(build_run_summary(config, run_result({ status: 'success' }))).not.toHaveProperty('tester_files');
    } finally {
      cleanup();
    }
  });
});
