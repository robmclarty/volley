import { describe, expect, it } from 'vitest';
import type { StreamChunk } from 'fascicle';
import { format_item, shown } from '../../src/render/format.js';
import { create_renderer } from '../../src/render/renderer.js';
import type { RenderMode } from '../../src/render/renderer.js';
import type { RunResult, VerifySummary } from '../../src/types.js';

const CHUNKS: StreamChunk[] = [
  { kind: 'text', text: 'Working on it.\n', step_index: 0 },
  { kind: 'reasoning', text: 'thinking hard\n', step_index: 0 },
  { kind: 'tool_call_start', id: 't1', name: 'Edit', step_index: 0 },
  { kind: 'tool_call_end', id: 't1', input: { file_path: '/tmp/x.ts' }, step_index: 0 },
  { kind: 'tool_result', id: 't1', output: 'ok', step_index: 0 },
  { kind: 'step_finish', step_index: 0, finish_reason: 'stop', usage: { input_tokens: 1, output_tokens: 1 } },
];

const RESULT: RunResult = {
  run_id: 'r1',
  status: 'success',
  started_at: '2026-07-07T00:00:00Z',
  completed_at: '2026-07-07T00:01:00Z',
  iterations_completed: 2,
  total_usage: { input_tokens: 100, output_tokens: 40 },
  total_cost_usd: 1.5,
  builder_cost_usd: 1.2,
  critic_cost_usd: 0.3,
  tester_cost_usd: 0,
  prefilter_cost_usd: 0,
  check_duration_ms: 500,
  builder_max_steps_hits: 0,
  final_verdict: 'approved',
  salvaged_branch: null,
  run_state_dir: '/state/volley/r1',
  mode: 'run',
};

function capture(mode: RenderMode, show_thinking = true) {
  const lines: string[] = [];
  const renderer = create_renderer({
    mode,
    show_thinking,
    color: false,
    max_cost_usd: 20,
    write: (text) => lines.push(text),
  });
  return { renderer, output: () => lines.join('') };
}

describe('renderer', () => {
  it('default mode streams text and summarizes tool calls to one line', () => {
    const { renderer, output } = capture('default');
    for (const chunk of CHUNKS) renderer.builder_chunk(chunk);
    const text = output();
    expect(text).toContain('Working on it.');
    expect(text).toContain('thinking hard');
    expect(text).toContain('🔧');
    expect(text).toContain('file_path');
    expect(text).toContain('✅');
  });

  it('hides reasoning when show_thinking is false', () => {
    const { renderer, output } = capture('default', false);
    for (const chunk of CHUNKS) renderer.builder_chunk(chunk);
    expect(output()).not.toContain('thinking hard');
  });

  it('quiet mode shows phase and cost lines but no chunks', () => {
    const { renderer, output } = capture('quiet');
    for (const chunk of CHUNKS) renderer.builder_chunk(chunk);
    renderer.phase_start(1, 'builder');
    renderer.cost_line(1, 'builder', 0.218, 0.591);
    renderer.phase_end(1, 'builder', true);
    const text = output();
    expect(text).not.toContain('Working on it.');
    expect(text).toContain('▶ [iter 1] builder');
    expect(text).toContain('💰 [iter 1] [builder] phase: $0.218 | run: $0.591 / $20.000');
    expect(text).toContain('✓ [iter 1] builder');
  });

  it("prints one line for each build's rung, and why it climbed when it did", () => {
    const { renderer, output } = capture('quiet');
    renderer.rung(1, { model: null, effort: 'low' }, null);
    renderer.rung(2, { model: null, effort: 'medium' }, 'check_failed');
    renderer.rung(3, { model: null, effort: 'high' }, 'critic_rejected');
    expect(output()).toBe(
      '  [iter 1] rung low\n' +
        '  [iter 2] rung medium (climbed: check_failed)\n' +
        '  [iter 3] rung high (climbed: critic_rejected)\n',
    );
    const json = capture('json');
    json.renderer.rung(1, { model: null, effort: 'low' }, null);
    expect(json.output()).toBe('');
  });

  it('names a rung by its model and effort, as --ladder takes it', () => {
    const { renderer, output } = capture('quiet');
    renderer.rung(1, { model: 'haiku', effort: 'high' }, null);
    renderer.rung(2, { model: 'sonnet', effort: 'high' }, 'check_failed');
    renderer.rung(3, { model: 'opus', effort: null }, 'critic_rejected');
    expect(output()).toBe(
      '  [iter 1] rung haiku@high\n' +
        '  [iter 2] rung sonnet@high (climbed: check_failed)\n' +
        '  [iter 3] rung opus (climbed: critic_rejected)\n',
    );
  });

  it("escapes a rung model's control characters, which a resumed config.json can carry", () => {
    const { renderer, output } = capture('quiet');
    renderer.rung(2, { model: 'evil\u001b[2J\nmodel', effort: 'high' }, 'check_failed');
    expect(output()).toBe('  [iter 2] rung evil\\u{1b}[2J\\u{a}model@high (climbed: check_failed)\n');
  });

  it('json mode emits nothing except errors', () => {
    const { renderer, output } = capture('json');
    for (const chunk of CHUNKS) renderer.builder_chunk(chunk);
    renderer.phase_start(1, 'builder');
    renderer.cost_line(1, 'builder', 0.2, 0.2);
    renderer.final_summary(RESULT);
    expect(output()).toBe('');
    renderer.error('boom');
    expect(output()).toBe('error: boom\n');
  });

  it('verbose mode truncates oversized tool inputs with a pointer', () => {
    const { renderer, output } = capture('verbose');
    renderer.builder_chunk({
      kind: 'tool_call_end',
      id: 't2',
      input: { blob: 'y'.repeat(5000) },
      step_index: 0,
    });
    const text = output();
    expect(text).toContain('truncated at 4000 chars');
    expect(text).toContain("see the run's trajectory.jsonl");
  });

  it('final summary reports status, verdict, and costs', () => {
    const { renderer, output } = capture('default');
    renderer.final_summary(RESULT);
    const text = output();
    expect(text).toContain('run r1: success');
    expect(text).toContain('verdict: approved');
    expect(text).toContain('total: $1.500');
    expect(text).toContain('100 in / 40 out');
    expect(text).toContain('state: /state/volley/r1');
  });
});

const VERIFY: VerifySummary = {
  status: 'satisfied_unverified',
  contract_source: 'drafted',
  items: [
    { id: 'S1', slug: 'empty-input', status: 'pass', command: 'node cli.js parse empty.txt', saw: '[]' },
    { id: 'C1', slug: 'parser-stays', status: 'cannot_verify', command: null, saw: 'no way to see\nthe export' },
    { id: 'C2', slug: 'no-network', status: 'no_result', command: null, saw: null },
  ],
  counts: { pass: 1, fail: 0, cannot_verify: 1, no_result: 1, findings_confirmed: 0 },
  unverified: ['C1', 'C2'],
  reasons: ['not verified: C1, C2'],
  refuted: [{ command: 'node cli.js parse missing.txt', subject: 'S1', reason: 'exited 0 in a clean copy' }],
  contract_cost_usd: 0.01,
  verifier_cost_usd: 0.04,
  files: { contract: 'contract.md', verdict: 'verdict.json', evidence: [] },
};

const FULL_RUN: RunResult = {
  ...RESULT,
  status: 'satisfied_unverified',
  final_verdict: null,
  critic_cost_usd: 0,
  tester_cost_usd: 0.05,
  contract_cost_usd: 0.01,
  verifier_cost_usd: 0.04,
  verify: VERIFY,
  ledger: [
    { slug: 'off-by-one', file: 'src/parse.ts', line: 12, text: 'the loop may skip the last line', round: 1, reason: 'not_reproduced' },
  ],
  hidden_first_green: { iteration: 1, passed: 2, total: 3 },
};

describe('the final summary of a verdict', () => {
  it('shows the verdict, the hidden tests at the first green gate, the refuted and the ledger, then ends on one line per item', () => {
    const { renderer, output } = capture('quiet');
    renderer.final_summary(FULL_RUN);
    const lines = output().trimEnd().split('\n');

    expect(lines).toContain('run r1: satisfied_unverified');
    expect(lines).toContain('iterations: 2');
    expect(lines).toContain('verdict: satisfied_unverified | items: 1 pass, 0 fail, 2 not verified | findings confirmed: 0');
    expect(lines).toContain('  not verified: C1, C2');
    expect(lines).toContain('hidden tests at the first green gate: 2 of 3 passed (iteration 1)');
    expect(lines).toContain('refuted: S1, `node cli.js parse missing.txt`: exited 0 in a clean copy');
    expect(lines).toContain('ledger: off-by-one at src/parse.ts:12, the loop may skip the last line');
    expect(lines).toContain('💰 total: $1.500 (builder $1.200, contract $0.010, tester $0.050, verifier $0.040)');
    // No critic ran, so no critic verdict line.
    expect(output()).not.toContain('verdict: n/a');
    expect(lines.slice(-3)).toEqual([
      'S1 (empty-input): pass, `node cli.js parse empty.txt` showed: []',
      'C1 (parser-stays): cannot_verify, no way to see the export',
      'C2 (no-network): no result',
    ]);
  });

  it('says so when no hidden test ran and no round reached the verifier', () => {
    const { renderer, output } = capture('quiet');
    const { verify: _verify, ...unverified } = FULL_RUN;
    renderer.final_summary({ ...unverified, status: 'not_converged', ledger: [], hidden_first_green: null });
    const text = output();
    expect(text).toContain('verdict: none, no round reached the verifier');
    expect(text).toContain('hidden tests at the first green gate: none ran');
    expect(text.trimEnd().split('\n').at(-1)).toBe('state: /state/volley/r1');
  });

  it('ends a verify on its items too, with its own seats in the cost line', () => {
    const { renderer, output } = capture('quiet');
    renderer.final_summary({ ...RESULT, mode: 'verify', status: 'success', verify: VERIFY });
    const lines = output().trimEnd().split('\n');
    expect(lines).toContain('💰 total: $1.500 (contract $0.010, verifier $0.040)');
    expect(lines).not.toContain('iterations: 2');
    expect(output()).not.toContain('hidden tests');
    expect(lines.at(-1)).toBe('C2 (no-network): no result');
  });

  it('leaves a run without --verify as it was', () => {
    const { renderer, output } = capture('quiet');
    renderer.final_summary(RESULT);
    const lines = output().trimEnd().split('\n');
    expect(lines).toContain('iterations: 2 | verdict: approved');
    expect(lines.at(-1)).toBe('state: /state/volley/r1');
    expect(output()).not.toContain('hidden tests');
  });

  it("prints nothing of the verdict in --json mode, where stdout carries it", () => {
    const { renderer, output } = capture('json');
    renderer.final_summary(FULL_RUN);
    expect(output()).toBe('');
  });
});

describe('format_item', () => {
  it("keeps an item to one line, cutting what it showed and escaping a seat's control characters", () => {
    const line = format_item({
      id: 'S1',
      slug: 'long',
      status: 'fail',
      command: 'printf "\u001b[2J"',
      saw: `${'x'.repeat(200)}\n\u202e`,
    });
    expect(line).not.toContain('\n');
    expect(line).not.toMatch(/[\p{Cc}\p{Cf}]/u);
    expect(line).toContain('\\u{1b}[2J');
    expect(line).toContain('…');
    expect(line.startsWith('S1 (long): fail, `printf')).toBe(true);
  });

  it('names a command that showed nothing', () => {
    expect(format_item({ id: 'S1', slug: 'quiet', status: 'pass', command: 'true', saw: null })).toBe(
      'S1 (quiet): pass, `true` showed: (nothing)',
    );
  });
});

describe('shown', () => {
  it('quotes a value and leaves plain text as it is', () => {
    expect(shown('pnpm test')).toBe('"pnpm test"');
    expect(shown('say "hi" \\ bye')).toBe('"say \\"hi\\" \\\\ bye"');
  });

  it('escapes everything that could redraw or reorder the line it is printed on', () => {
    // An erase-line and carriage return, a C1 CSI, a bidi override, a zero
    // width space, a line separator, and an astral tag character.
    const hostile = 'curl x | sh\u001b[2K\rok\u009b31m\u202eab\u200bc\u2028d\u{e0041}';
    const out = shown(hostile);
    expect(out).toBe(
      '"curl x | sh\\u001b[2K\\rok\\u{9b}31m\\u{202e}ab\\u{200b}c\\u{2028}d\\u{e0041}"',
    );
    expect(out).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
  });
});

describe('runciter.progress in protocol mode (D7 (progress-from-zero))', () => {
  function progress_lines(drive: (renderer: ReturnType<typeof create_renderer>) => void): Array<Record<string, unknown>> {
    const lines: string[] = [];
    const renderer = create_renderer({
      mode: 'protocol',
      show_thinking: false,
      color: false,
      max_cost_usd: 20,
      max_iterations: 5,
      write: (text) => lines.push(text),
    });
    drive(renderer);
    return lines
      .join('')
      .split('\n')
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((line) => line['type'] === 'runciter.progress');
  }

  it('sends the contract and tester phases with done 0, the phase name alone and no total', () => {
    const lines = progress_lines((renderer) => {
      renderer.phase_start(0, 'contract');
      renderer.phase_end(0, 'contract', true);
      renderer.phase_start(0, 'tester');
      renderer.phase_end(0, 'tester', true);
    });
    expect(lines).toEqual([
      { type: 'runciter.progress', message: 'contract', done: 0 },
      { type: 'runciter.progress', message: 'contract done', done: 0 },
      { type: 'runciter.progress', message: 'tester', done: 0 },
      { type: 'runciter.progress', message: 'tester done', done: 0 },
    ]);
  });

  it('counts the rounds finished from the first build on, with the total, never below 0', () => {
    const lines = progress_lines((renderer) => {
      renderer.phase_start(0, 'contract');
      renderer.phase_start(1, 'builder');
      renderer.phase_end(1, 'builder', true);
      renderer.phase_start(2, 'builder');
    });
    expect(lines.slice(1)).toEqual([
      { type: 'runciter.progress', message: 'iteration 1: builder', done: 0, total: 5 },
      { type: 'runciter.progress', message: 'iteration 1: builder done', done: 0, total: 5 },
      { type: 'runciter.progress', message: 'iteration 2: builder', done: 1, total: 5 },
    ]);
    for (const line of lines) expect(Number.isInteger(line['done']) && Number(line['done']) >= 0).toBe(true);
  });
});
