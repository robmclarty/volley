import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse_items } from '../../src/contract/schema.js';
import {
  compose_verifier_prompt,
  resolve_verifier_prompt,
  verifier_presets_dir,
} from '../../src/verifier/prompt.js';
import { report_schema, settle_report } from '../../src/verifier/run.js';
import type { ReportedFinding, ReportedResult, Settled } from '../../src/verifier/run.js';
import { parse_report } from '../../src/verifier/schema.js';
import type { ContractItem } from '../../src/types.js';

function items_of(markdown: string): ContractItem[] {
  const parsed = parse_items(markdown, 'caller');
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.value;
}

const ITEMS = items_of(
  [
    '- **S1 (balance-prints-total)**: `node cli.js balance` prints the total of every posting.',
    '- **S2 (empty-ledger-prints-zero)**: `node cli.js balance` on an empty ledger prints 0.',
    '- **C1 (tests-stay-green)**: `node --test` exits 0.',
  ].join('\n'),
);

function preset(): string {
  return readFileSync(join(verifier_presets_dir(), 'verifier.md'), 'utf8');
}

function settled(results: ReportedResult[], findings: ReportedFinding[] = []): Settled {
  const outcome = settle_report(ITEMS, { results, findings });
  if (!outcome.ok) throw new Error(outcome.reason);
  return outcome.value;
}

const PASS_S1: ReportedResult = {
  item: 'S1',
  status: 'pass',
  command: 'node cli.js balance | grep -qx 42',
  saw: 'It printed `42`.',
};

describe('the verifier preset', () => {
  it('ships with the package', () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '../../package.json'), 'utf8')) as {
      files: string[];
    };
    expect(pkg.files).toContain('src/verifier/presets');
    expect(preset()).toContain('You are the verifier inside the volley harness');
  });

  it('tells the seat how its report is used: a re-run in a fresh copy, judged by the exit code alone', () => {
    expect(preset()).toContain('in a fresh copy of the build, and reads only its exit code');
    expect(preset()).toContain('Exit 0 means the item holds. Any other exit means it does not.');
    expect(preset()).toContain('exits non-zero there, twice, in two separate fresh copies');
    expect(preset()).toContain('(exit 126 or 127), or one that runs longer than five minutes');
    expect(preset()).toContain('can never be raised again in this run');
  });

  it('asks for a command that is whole, that decides, and that exits 0 exactly when the item holds', () => {
    expect(preset()).toContain('Nothing from your session exists there');
    expect(preset()).toContain('The command runs once with `sh -c`, from the root of the copy');
    expect(preset()).toContain('Make it exit 0 exactly when the item holds. This is true for a `fail` too');
    expect(preset()).toContain('Do not write a command that succeeds when it finds the defect');
    expect(preset()).toContain('run it once more exactly as written');
  });

  it('asks for one result an item, and says a checked pass is worth as much as a shown fail', () => {
    expect(preset()).toContain('Give exactly one result for every item in the contract');
    expect(preset()).toContain('Your job is to find out, not to find fault');
    expect(preset()).toContain('An item is not failed for style');
    expect(preset()).toContain('if that still does not settle it, say `cannot_verify`');
  });

  it('holds a finding beyond the contract to a command, and gives no overall opinion', () => {
    expect(preset()).toContain('A finding without such a command is not reported at all');
    expect(preset()).toContain('an empty list is the expected answer');
    expect(preset()).toContain('You give no overall opinion');
    expect(preset()).not.toMatch(/VERDICT|approve/i);
  });
});

describe('the verifier system prompt', () => {
  it("is the preset and the tools its seat holds: volley's own, or the CLI's under the sandbox", () => {
    const base = preset().trimEnd();
    const local = resolve_verifier_prompt('ollama');
    expect(local.startsWith(`${base}\n\n`)).toBe(true);
    expect(local).toContain('bash(command) runs a shell command from the root of the copy');
    expect(local).toContain('write_file(path, content) and edit_file(path, old_string, new_string)');
    expect(local).toContain('It is the same `sh -c` the harness re-runs your');
    const claude = resolve_verifier_prompt('claude_cli');
    expect(claude.startsWith(`${base}\n\n`)).toBe(true);
    expect(claude).toContain('Your tools are Bash, Read, Grep, Glob, Write and Edit');
    expect(claude).toContain('Bash runs in a sandbox');
    expect(claude).toContain('It can bind and reach ports on localhost');
    expect(claude).not.toContain('read_file');
  });

  it('names a shell on every provider, and no tool that reaches the network', () => {
    for (const provider of ['ollama', 'lmstudio', 'openrouter', 'claude_cli'] as const) {
      const prompt = resolve_verifier_prompt(provider);
      expect(prompt).toMatch(/\bbash\b/i);
      expect(prompt).not.toMatch(/\bfetch\b|WebFetch|WebSearch/);
    }
  });
});

describe('the verifier prompt', () => {
  it("holds the goal, every item as the contract prints it, and the copy's inventory", () => {
    const prompt = compose_verifier_prompt({
      goal: 'Add a balance command to the ledger CLI.',
      items: ITEMS,
      inventory: 'cli.js (40 bytes)\nledger.js (12 bytes)',
      left_out: [],
    });
    expect(prompt).toContain('GOAL\n----\nAdd a balance command to the ledger CLI.');
    expect(prompt).toContain(
      'CONTRACT\n--------\n' +
        '- **S1 (balance-prints-total)**: `node cli.js balance` prints the total of every posting.\n' +
        '- **S2 (empty-ledger-prints-zero)**: `node cli.js balance` on an empty ledger prints 0.\n' +
        '- **C1 (tests-stay-green)**: `node --test` exits 0.\n',
    );
    expect(prompt).toContain('BUILD FILE INVENTORY\n--------------------\ncli.js (40 bytes)\nledger.js (12 bytes)');
    expect(prompt).not.toContain('LINKS LEFT OUT');
    expect(prompt.endsWith('Try each of the 3 items now, and report one result for each.')).toBe(true);
  });

  it('names the links the copy lacks, so a missing one is not taken for a defect', () => {
    const prompt = compose_verifier_prompt({
      goal: 'g',
      items: ITEMS.slice(0, 1),
      inventory: 'no files',
      left_out: [{ path: 'vendor/shared', target: '../../shared' }],
    });
    expect(prompt).toContain('LINKS LEFT OUT OF THE COPY');
    expect(prompt).toContain('  vendor/shared -> ../../shared');
    expect(prompt.endsWith('Try the 1 item now, and report one result for each.')).toBe(true);
  });

  it("lists the tester's files by path as the run's own and not the build's", () => {
    const prompt = compose_verifier_prompt({
      goal: 'g',
      items: ITEMS,
      inventory: 'cli.js (40 bytes)',
      left_out: [{ path: 'vendor/shared', target: '../../shared' }],
      tester_paths: ['test/timeouts/s1.test.js', 'test/timeouts/s2.test.js'],
    });
    expect(prompt).toContain(
      [
        'cli.js (40 bytes)',
        '',
        "THE RUN'S OWN TESTS",
        '-------------------',
        'Before the first build, a tester inside the harness wrote these files. They are the',
        "run's own and not the build's: the builder did not add them and is not allowed to",
        'change or delete them.',
        '  test/timeouts/s1.test.js',
        '  test/timeouts/s2.test.js',
        'An item about which files the build adds or changes is about the files the builder',
        'wrote. Never fail one because a file listed here exists, and write its command so',
        'these paths do not count against the build. Only their being there is set aside.',
        'They are real tests of the build: when an item calls for the test suite, run it',
        'with them in it, and a test listed here that fails on the build is a failure.',
        '',
        'LINKS LEFT OUT OF THE COPY',
      ].join('\n'),
    );
    expect(prompt.endsWith('Try each of the 3 items now, and report one result for each.')).toBe(true);
  });

  it("says nothing of a tester's files when none were written", () => {
    const base = { goal: 'g', items: ITEMS, inventory: 'a.js (1 bytes)', left_out: [] };
    const prompt = compose_verifier_prompt(base);
    expect(prompt).not.toContain("THE RUN'S OWN TESTS");
    expect(compose_verifier_prompt({ ...base, tester_paths: [] })).toBe(prompt);
  });

  it("lists the tester's files on a narrow pass too, after the fix", () => {
    const prompt = compose_verifier_prompt({
      goal: 'g',
      items: ITEMS.slice(2),
      inventory: 'unused on a narrow pass',
      left_out: [],
      tester_paths: ['test/timeouts/s1.test.js'],
      narrow: {
        round: 2,
        items: [{ subject: 'C1', text: '`node --test` exits 0.', command: 'node --test', rerun: 'exit 1' }],
        findings: [],
        diff: 'diff --git a/cli.js b/cli.js',
        reverted: [],
      },
    });
    expect(prompt).toContain(
      "diff --git a/cli.js b/cli.js\n\nTHE RUN'S OWN TESTS\n-------------------\n",
    );
    expect(prompt).toContain('  test/timeouts/s1.test.js\n');
    expect(prompt.endsWith('Try the 1 open item now, and report one result for each.')).toBe(true);
  });

  it('is made of what it was given and nothing else: no path gets in from anywhere', () => {
    const prompt = compose_verifier_prompt({ goal: 'g', items: ITEMS, inventory: 'a.js (1 bytes)', left_out: [] });
    expect(prompt).not.toContain(process.cwd());
    expect(prompt).not.toMatch(/\/(tmp|var|Users|home)\//);
  });
});

describe('the report schema', () => {
  it('takes a result with a null command, and reads null lists as empty, as a seat with tools may answer', () => {
    const report = report_schema.parse({
      results: [{ item: 'S1', status: 'cannot_verify', command: null, saw: 'needs the network' }],
      findings: null,
    });
    expect(report.results).toHaveLength(1);
    expect(report.findings).toEqual([]);
    expect(report_schema.parse({ results: null, findings: null }).results).toEqual([]);
  });

  it('holds a status to its three words', () => {
    const approved = { results: [{ item: 'S1', status: 'approved', command: 'true', saw: 'fine' }], findings: [] };
    expect(report_schema.safeParse(approved).success).toBe(false);
  });
});

describe('settle_report', () => {
  it("gives every item exactly one result, in the contract's order, whatever order the seat used", () => {
    const { report, notes } = settled([
      { item: 'C1', status: 'pass', command: 'node --test', saw: 'All 9 tests passed.' },
      { item: 'S2', status: 'fail', command: 'node cli.js balance --file empty | grep -qx 0', saw: 'It printed nothing.' },
      PASS_S1,
    ]);
    expect(report.results.map((result) => [result.item, result.status])).toEqual([
      ['S1', 'pass'],
      ['S2', 'fail'],
      ['C1', 'pass'],
    ]);
    expect(notes).toEqual([]);
    expect(parse_report(report)).toEqual({ ok: true, value: report });
  });

  it('settles a hand_over as a cannot_verify that hands its command over, and one with no command as a plain cannot_verify', () => {
    const { report, notes } = settled([
      PASS_S1,
      { item: 'S2', status: 'hand_over', command: 'pnpm exec playwright test empty.spec.ts', saw: 'Chromium does not start in this sandbox.' },
      { item: 'C1', status: 'hand_over', command: null, saw: 'It needs a browser.' },
    ]);
    expect(report.results[1]).toEqual({
      item: 'S2',
      status: 'cannot_verify',
      command: 'pnpm exec playwright test empty.spec.ts',
      saw: 'Chromium does not start in this sandbox.',
      hand_over: true,
    });
    expect(report.results[2]).toEqual({
      item: 'C1',
      status: 'cannot_verify',
      saw: 'The verifier handed the item over and named no command to run. It saw: It needs a browser.',
    });
    expect(notes).toEqual([{ subject: 'C1', reason: 'handed over no command, so it stands as cannot_verify' }]);
    expect(parse_report(report)).toEqual({ ok: true, value: report });
    // The seat is told the status exists, what it is for, and what it can't become.
    expect(report_schema.safeParse({ results: [{ item: 'S2', status: 'hand_over', command: 'x', saw: 'y' }], findings: [] }).success).toBe(true);
    expect(preset()).toContain('The four statuses');
    expect(preset()).toContain('it is never counted as a `fail`, since you did not see it run');
  });

  it('stands an item the seat skipped as cannot_verify, and says so', () => {
    const { report, notes } = settled([PASS_S1]);
    expect(report.results.map((result) => [result.item, result.status])).toEqual([
      ['S1', 'pass'],
      ['S2', 'cannot_verify'],
      ['C1', 'cannot_verify'],
    ]);
    expect(report.results[1]?.saw).toBe('The verifier gave no result for this item.');
    expect(notes.map((note) => note.subject)).toEqual(['S2', 'C1']);
    expect(notes[0]?.reason).toContain('gave no result for the item');
  });

  it('keeps the first result for an item and leaves a second out, by name', () => {
    const { report, notes } = settled([
      PASS_S1,
      { item: 'S1', status: 'fail', command: 'false', saw: 'On second thought.' },
    ]);
    expect(report.results.filter((result) => result.item === 'S1')).toEqual([
      { item: 'S1', status: 'pass', command: PASS_S1.command, saw: PASS_S1.saw },
    ]);
    expect(notes).toContainEqual({
      subject: 'S1',
      reason: 'a second result for the item was left out: an item gets one, the first',
    });
  });

  it('leaves out a result for an id the contract does not have', () => {
    const { report, notes } = settled([
      PASS_S1,
      { item: 'S9', status: 'fail', command: 'false', saw: 'An item of my own.' },
      { item: 'the whole thing', status: 'fail', command: 'false', saw: 'Overall, no.' },
    ]);
    expect(report.results.map((result) => result.item)).toEqual(['S1', 'S2', 'C1']);
    expect(notes.slice(0, 2)).toEqual([
      { subject: 'results[1]', reason: 'names "S9", which is no item of the contract, so it was left out' },
      { subject: 'results[2]', reason: 'names "the whole thing", which is no item of the contract, so it was left out' },
    ]);
  });

  it('reads an id through what a model writes around it', () => {
    const { report } = settled([
      { ...PASS_S1, item: 's1' },
      { item: 'S2 (empty-ledger-prints-zero)', status: 'pass', command: 'true', saw: 'ok' },
      { item: '**C1**', status: 'pass', command: 'node --test', saw: 'ok' },
    ]);
    expect(report.results.map((result) => [result.item, result.status])).toEqual([
      ['S1', 'pass'],
      ['S2', 'pass'],
      ['C1', 'pass'],
    ]);
  });

  it('stands a pass or a fail with no command as cannot_verify, keeping what was claimed', () => {
    const { report, notes } = settled([
      { item: 'S1', status: 'pass', command: null, saw: 'I read the code and it looks right.' },
      { item: 'S2', status: 'fail', command: '   ', saw: 'It would print nothing.' },
      { item: 'C1', status: 'cannot_verify', command: null, saw: 'node is not installed here.' },
    ]);
    expect(report.results).toEqual([
      {
        item: 'S1',
        status: 'cannot_verify',
        saw: 'The verifier reported pass and named no command that shows it. It saw: I read the code and it looks right.',
      },
      {
        item: 'S2',
        status: 'cannot_verify',
        saw: 'The verifier reported fail and named no command that shows it. It saw: It would print nothing.',
      },
      { item: 'C1', status: 'cannot_verify', saw: 'node is not installed here.' },
    ]);
    expect(notes).toEqual([
      { subject: 'S1', reason: 'reported pass and named no command, so it stands as cannot_verify' },
      { subject: 'S2', reason: 'reported fail and named no command, so it stands as cannot_verify' },
    ]);
  });

  it('keeps the command a cannot_verify tried, and fills in a blank account of what was seen', () => {
    const { report } = settled([
      { item: 'S1', status: 'cannot_verify', command: ' curl https://example.com ', saw: 'No network.' },
      { item: 'S2', status: 'pass', command: 'true', saw: '  ' },
      { item: 'C1', status: 'pass', command: 'node --test', saw: 'ok' },
    ]);
    expect(report.results[0]).toEqual({
      item: 'S1',
      status: 'cannot_verify',
      command: 'curl https://example.com',
      saw: 'No network.',
    });
    expect(report.results[1]?.saw).toBe('The verifier did not say what it saw.');
  });

  it('keeps a finding beyond the contract only when it carries a command', () => {
    const { report, notes } = settled(
      [PASS_S1],
      [
        { slug: 'Crash On Empty File', text: 'An empty ledger file crashes the CLI.', command: 'node cli.js list --file empty', saw: 'TypeError' },
        { slug: 'messy-code', text: 'The parser is hard to follow.', command: null, saw: 'I read it.' },
        { slug: 'no-command-either', text: 'Totals look off.', command: '', saw: 'A hunch.' },
      ],
    );
    expect(report.findings).toEqual([
      {
        slug: 'crash-on-empty-file',
        text: 'An empty ledger file crashes the CLI.',
        command: 'node cli.js list --file empty',
        saw: 'TypeError',
      },
    ]);
    const dropped = notes.filter((note) => note.reason.includes('needs a command'));
    expect(dropped.map((note) => note.subject)).toEqual(['messy-code', 'no-command-either']);
    expect(dropped[0]?.reason).toBe(
      'a finding beyond the contract needs a command that shows it, and it named none, so it was left out',
    );
  });

  it('leaves out a finding that says nothing or repeats a command, and gives each kept one its own slug', () => {
    const { report, notes } = settled(
      [PASS_S1],
      [
        { slug: 'list-crashes', text: 'list crashes.', command: 'node cli.js list', saw: 'exit 1' },
        { slug: 'list-crashes', text: 'list crashes on a second file too.', command: 'node cli.js list --file b', saw: 'exit 1' },
        { slug: 'same-again', text: 'list crashes.', command: 'node cli.js list', saw: 'exit 1' },
        { slug: '', text: '', command: 'false', saw: '' },
        { slug: '!!', text: 'help prints nothing.', command: 'node cli.js help | grep -q Usage', saw: '' },
      ],
    );
    expect(report.findings.map((finding) => finding.slug)).toEqual(['list-crashes', 'list-crashes-2', 'finding-5']);
    expect(report.findings[2]?.saw).toBe('The verifier did not say what it saw.');
    expect(notes.map((note) => note.subject)).toContain('same-again');
    expect(notes.map((note) => note.subject)).toContain('findings[3]');
  });
});
