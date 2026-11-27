/**
 * Review leads under `--verify always`, end to end on a scripted engine: the
 * review seat reads the change's diff, and the verifier's pass that follows
 * is handed the leads it kept. A lead the verifier turns into a finding the
 * harness reproduces blocks like any other failure, marked as raised by a
 * review lead (D47 (failure-source)); every other lead is written to the
 * run's ledger and its summary, and never sends work back, so a run whose
 * only findings are ledger entries ends satisfied (D8 (harness-tallies)).
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LEAD_LEDGER_FILE, merge_ledger, open_leads } from '../../src/ledger.js';
import type { LedgerEntry } from '../../src/ledger.js';
import { run_volley } from '../../src/orchestrator.js';
import type { Lead } from '../../src/review/schema.js';
import type { TestsOutput } from '../../src/tester/run.js';
import type { ReportOutput } from '../../src/verifier/run.js';
import type { FailureRecord, ResolvedConfig } from '../../src/types.js';
import { run_state_dir } from '../../src/workspace.js';
import { silent_renderer, temp_git_workspace, test_config } from '../helpers/harness.js';
import { mock_engine, prompt_text } from '../helpers/mock_engine.js';
import type { MockCall, MockReply } from '../helpers/mock_engine.js';

const tool_ctx = { abort: new AbortController().signal, tool_call_id: 't', step_index: 0 } as const;

function git(workspace: string, args: string[]): void {
  const result = spawnSync('git', args, { cwd: workspace, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
}

function write(root: string, path: string, content: string): void {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), content);
}

type Seat = 'contract' | 'tester' | 'builder' | 'review' | 'verifier';

function seat_of(call: MockCall): Seat {
  const system = typeof call.opts.system === 'string' ? call.opts.system : '';
  if (system.startsWith('You are the contract writer')) return 'contract';
  if (system.startsWith('You are the tester')) return 'tester';
  if (system.startsWith('You are the verifier')) return 'verifier';
  if (system.startsWith('You are the reviewer')) return 'review';
  return 'builder';
}

type Fixture = { workspace: string; config: ResolvedConfig; cleanup: () => void };

function fixture(): Fixture {
  const made = temp_git_workspace();
  write(made.workspace, 'README.md', 'the seed\n');
  git(made.workspace, ['add', '-A']);
  git(made.workspace, ['commit', '-q', '-m', 'seed']);
  const state_dir = realpathSync(mkdtempSync(join(tmpdir(), 'volley-leads-state-')));
  const config = test_config({
    workspace: made.workspace,
    state_dir,
    prompt: 'write src/alpha.txt',
    criteria: '',
    verify: 'always',
    // The fixture's check is red until the build, by design (D67 (seed-gate-first)).
    seed_gate: 'red-ok',
    critic_preset: 'none',
    critic_provider: 'lmstudio',
    critic_model: 'qwen',
    allow_unsandboxed_builder: true,
    check: 'for f in test/*.test.sh; do sh "$f" || exit 1; done',
    check_resolved: 'command',
    max_iterations: 3,
  });
  mkdirSync(run_state_dir(config), { recursive: true });
  return {
    workspace: made.workspace,
    config,
    cleanup: () => {
      rmSync(state_dir, { recursive: true, force: true });
      made.cleanup();
    },
  };
}

/** The review's lead text, which no builder may ever read. */
const LEAD_TEXT = 'LEAD-5eed: it prints a debug line the goal never asked for';

/** The build: `src/alpha.txt`, with a debug line under it unless `clean`. */
function build(f: Fixture, clean: boolean): MockReply {
  return {
    content: 'built it',
    cost_usd: 0.1,
    effect: () => write(f.workspace, 'src/alpha.txt', clean ? 'alpha\n' : 'alpha\ndebug\n'),
  };
}

type Script = {
  /** The review's leads for each round, by round from 1. */
  leads: (round: number) => Lead[];
  /** The verifier's findings for each round. */
  findings: (round: number) => ReportOutput['findings'];
  /** Whether round `round`'s build leaves the debug line out. */
  clean: (round: number) => boolean;
};

function engine_for(f: Fixture, script: Script): ReturnType<typeof mock_engine> {
  let builds = 0;
  let reviews = 0;
  let verifications = 0;
  return mock_engine((call) => {
    const seat = seat_of(call);
    if (seat === 'contract') {
      return { content: { items: [{ kind: 'S', slug: 'alpha', text: 'running it writes src/alpha.txt.' }] }, cost_usd: 0.01 };
    }
    if (seat === 'tester') {
      let content: TestsOutput = { tests: [], untested: [] };
      return {
        get content() {
          return content;
        },
        effect: async (opts) => {
          const tools = Object.fromEntries((opts.tools ?? []).map((tool) => [tool.name, tool]));
          await tools['write_file']?.execute({ path: 'test/alpha.test.sh', content: 'test -f src/alpha.txt\n' }, tool_ctx);
          content = {
            tests: [{ item: 'S1', files: ['test/alpha.test.sh'], command: 'sh test/alpha.test.sh', checks: 'the file' }],
            untested: [],
          };
        },
      };
    }
    if (seat === 'review') {
      reviews += 1;
      return { content: { leads: script.leads(reviews) }, cost_usd: 0.005 };
    }
    if (seat === 'verifier') {
      verifications += 1;
      return {
        content: {
          results: [{ item: 'S1', status: 'pass', command: 'test -f src/alpha.txt', saw: 'there' }],
          findings: script.findings(verifications),
        },
        cost_usd: 0.02,
      };
    }
    builds += 1;
    return build(f, script.clean(builds));
  });
}

function run(f: Fixture, engine: ReturnType<typeof mock_engine>) {
  return run_volley(f.config, { renderer: silent_renderer(), engine, install_signal_handlers: false }, null);
}

function read(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8')) as unknown;
}

/** The debug line's lead: line 2 of the new file, a line the change added. */
const DEBUG_LEAD: Lead = { file: 'src/alpha.txt', line: 2, slug: 'Unrequested Debug', text: LEAD_TEXT };

/** The verifier's finding for that lead, under the slug it was handed: a
 * command that exits non-zero while the debug line is there. */
const DEBUG_FINDING = {
  slug: 'unrequested-debug',
  text: 'src/alpha.txt carries a debug line',
  command: '! grep -q debug src/alpha.txt',
  saw: 'grep found "debug" on line 2',
};

describe('review leads under --verify always', () => {
  it("hands the verifier's next pass the leads the review kept, and only those", async () => {
    const f = fixture();
    try {
      const engine = engine_for(f, {
        leads: () => [
          DEBUG_LEAD,
          // README.md is the seed's, untouched by the change: dropped.
          { file: 'README.md', line: 1, slug: 'seed-line', text: 'a lead on a line the change left alone' },
        ],
        findings: () => [],
        clean: () => false,
      });
      const result = await run(f, engine);

      const seats = engine.calls.map(seat_of);
      expect(seats).toEqual(['contract', 'tester', 'builder', 'review', 'verifier']);
      const review = engine.calls[seats.indexOf('review')];
      // The review reads the change's diff, the debug line among its + lines.
      expect(prompt_text(review)).toContain('+debug');
      const verifier = prompt_text(engine.calls[seats.indexOf('verifier')]);
      expect(verifier).toContain('REVIEW LEADS');
      expect(verifier).toContain(`- unrequested-debug (src/alpha.txt:2): ${LEAD_TEXT}`);
      expect(verifier).not.toContain('seed-line');
      expect(result.status).toBe('satisfied');
    } finally {
      f.cleanup();
    }
  });

  it('blocks on a lead the verifier turns into a reproduced fail, raised by a review lead', async () => {
    const f = fixture();
    try {
      const engine = engine_for(f, {
        leads: (round) => (round === 1 ? [DEBUG_LEAD] : []),
        findings: (round) => (round === 1 ? [DEBUG_FINDING] : []),
        clean: (round) => round > 1,
      });
      const result = await run(f, engine);

      expect(result.status).toBe('satisfied');
      expect(result.iterations_completed).toBe(2);
      const builders = engine.calls.filter((call) => seat_of(call) === 'builder').map(prompt_text);
      const second = builders[1] ?? '';
      // The confirmed finding goes back as any failure does, with its command.
      expect(second).toContain('CONFIRMED FAILURES');
      expect(second).toContain('unrequested-debug');
      expect(second).toContain('command: ! grep -q debug src/alpha.txt');
      // The review's own words never reach a builder.
      for (const prompt of builders) expect(prompt).not.toContain('LEAD-5eed');

      const run_dir = run_state_dir(f.config);
      const first = read(join(run_dir, 'iterations', '001', 'summary.json')) as {
        verification: { verdict: { status: string; reasons: string[]; failures: FailureRecord[] } };
      };
      expect(first.verification.verdict.status).toBe('failed');
      expect(first.verification.verdict.reasons).toContain('a review lead, unrequested-debug, reproduced');
      expect(first.verification.verdict.failures).toEqual([
        expect.objectContaining({ source: 'review_lead', subject: 'unrequested-debug', gone_at_end: false }),
      ]);
      const last = read(join(run_dir, 'verdict.json')) as { status: string; failures: FailureRecord[] };
      expect(last.status).toBe('satisfied');
      expect(last.failures).toEqual([
        expect.objectContaining({ source: 'review_lead', subject: 'unrequested-debug', gone_at_end: true }),
      ]);
      // A lead that became evidence is no ledger entry.
      const summary = read(join(run_dir, 'summary.json')) as { ledger: LedgerEntry[] };
      expect(summary.ledger).toEqual([]);
    } finally {
      f.cleanup();
    }
  });

  it('writes every other lead to the ledger and the summary, and a run with only those ends satisfied', async () => {
    const f = fixture();
    try {
      const engine = engine_for(f, {
        leads: () => [
          DEBUG_LEAD,
          { file: 'src/alpha.txt', line: 1, slug: 'odd-name', text: 'the file is named alpha' },
        ],
        // The verifier offers a command for the debug lead that exits 0 in a
        // clean copy, so the harness refutes it; it offers none for the other.
        findings: () => [{ ...DEBUG_FINDING, command: 'true' }],
        clean: () => false,
      });
      const result = await run(f, engine);

      expect(result.status).toBe('satisfied');
      expect(result.iterations_completed).toBe(1);
      expect(result.verify?.status).toBe('satisfied');
      expect(engine.calls.filter((call) => seat_of(call) === 'builder')).toHaveLength(1);

      const run_dir = run_state_dir(f.config);
      const ledger = (read(join(run_dir, LEAD_LEDGER_FILE)) as { entries: LedgerEntry[] }).entries;
      expect(ledger).toEqual([
        expect.objectContaining({ slug: 'unrequested-debug', file: 'src/alpha.txt', line: 2, round: 1, reason: 'not_confirmed' }),
        expect.objectContaining({ slug: 'odd-name', file: 'src/alpha.txt', line: 1, round: 1, reason: 'not_reproduced' }),
      ]);
      expect(ledger[0]?.detail).toBeDefined();
      const summary = read(join(run_dir, 'summary.json')) as { ledger: LedgerEntry[] };
      expect(summary.ledger).toEqual(ledger);
      const verdict = read(join(run_dir, 'verdict.json')) as { failures: FailureRecord[] };
      expect(verdict.failures).toEqual([]);
    } finally {
      f.cleanup();
    }
  });
});

describe('the lead ledger', () => {
  it('gives each lead a finding slug unique in its round', () => {
    const leads = open_leads([
      { file: 'a.ts', line: 1, slug: 'Out of Scope!', text: 'x' },
      { file: 'b.ts', line: 2, slug: 'out-of-scope', text: 'y' },
      { file: 'c.ts', line: 3, slug: '***', text: 'z' },
    ]);
    expect(leads.map((lead) => lead.slug)).toEqual(['out-of-scope', 'out-of-scope-2', 'lead']);
  });

  it('keeps the first entry of a lead raised again in a later round', () => {
    const first: LedgerEntry = { slug: 's', file: 'a.ts', line: 1, text: 'x', round: 1, reason: 'not_reproduced' };
    const again: LedgerEntry = { ...first, line: 4, round: 2 };
    const other: LedgerEntry = { ...first, slug: 't', round: 2 };
    expect(merge_ledger([first], [again, other])).toEqual([first, other]);
  });
});
