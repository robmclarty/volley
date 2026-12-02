import { describe, expect, it } from 'vitest';
import { parse_report } from '../../src/verifier/index.js';

function refusal(input: unknown): string {
  const parsed = parse_report(input);
  if (parsed.ok) throw new Error('expected a refusal');
  return parsed.reason;
}

describe('parse_report', () => {
  it('reads one result per item and any finding beyond the contract', () => {
    const report = {
      results: [
        { item: 'S1', status: 'pass', command: 'node cli.js balance | grep -q cash', saw: 'cash 100' },
        { item: 'S2', status: 'fail', command: 'node cli.js report', saw: 'exit 1: no such file' },
        { item: 'C1', status: 'cannot_verify', saw: 'nothing here opens a socket to watch' },
      ],
      findings: [{ slug: 'crash-on-empty', text: 'an empty ledger crashes', command: 'node cli.js < /dev/null', saw: 'TypeError' }],
    };
    expect(parse_report(report)).toEqual({ ok: true, value: report });
  });

  it('takes a report with no findings as one with none', () => {
    const parsed = parse_report({ results: [{ item: 'S1', status: 'pass', command: 'true', saw: 'exit 0' }] });
    expect(parsed.ok && parsed.value.findings).toEqual([]);
  });

  it('refuses a pass with no command, naming the item', () => {
    expect(refusal({ results: [{ item: 'S1', status: 'pass', saw: 'it worked' }] })).toBe(
      'results[0] (S1).command: a pass or a fail names the command it ran',
    );
  });

  it('refuses a fail with no command, naming the item', () => {
    expect(refusal({ results: [{ item: 'S2', status: 'fail', saw: 'it broke' }] })).toBe(
      'results[0] (S2).command: a pass or a fail names the command it ran',
    );
  });

  it('refuses a pass or a fail whose command is blank', () => {
    expect(refusal({ results: [{ item: 'S1', status: 'fail', command: '   ', saw: 'it broke' }] })).toBe(
      'results[0] (S1).command: a command is something to run',
    );
  });

  it('takes a cannot_verify with no command, and one with the command it tried', () => {
    expect(parse_report({ results: [{ item: 'C1', status: 'cannot_verify', saw: 'no way to watch it' }] }).ok).toBe(true);
    expect(
      parse_report({ results: [{ item: 'C1', status: 'cannot_verify', command: 'lsof -i', saw: 'no lsof here' }] }).ok,
    ).toBe(true);
  });

  it('takes a hand-over that names the command it hands over, and refuses one that names none', () => {
    const handed = parse_report({
      results: [{ item: 'C1', status: 'cannot_verify', command: 'pnpm vitest run test/render', saw: 'no browser starts here', hand_over: true }],
    });
    expect(handed.ok && handed.value.results[0]).toMatchObject({ status: 'cannot_verify', hand_over: true });
    expect(parse_report({ results: [{ item: 'C1', status: 'cannot_verify', saw: 'no browser starts here', hand_over: true }] })).toEqual({
      ok: false,
      reason: 'results[0] (C1).command: a hand-over names the command to run',
    });
    // Only a cannot_verify hands over, and only with `true`.
    expect(parse_report({ results: [{ item: 'C1', status: 'cannot_verify', command: 'x', saw: 'y', hand_over: false }] }).ok).toBe(false);
  });

  it('refuses a result that says nothing of what it saw', () => {
    expect(refusal({ results: [{ item: 'C1', status: 'cannot_verify', saw: ' ' }] })).toBe(
      'results[0] (C1).saw: say what was seen',
    );
  });

  it('refuses a finding with no command, naming it', () => {
    expect(refusal({ results: [], findings: [{ slug: 'leak', text: 'it leaks', saw: 'grew' }] })).toBe(
      'findings[0] (leak).command: a finding names the command that shows it',
    );
  });

  it('refuses a status that is not one of the three, and an id that is not an item\'s', () => {
    expect(refusal({ results: [{ item: 'S1', status: 'partial', command: 'true', saw: 'half' }] })).toMatch(/^results\[0\] \(S1\)/);
    expect(refusal({ results: [{ item: 'D1', status: 'pass', command: 'true', saw: 'ok' }] })).toBe(
      'results[0] (D1).item: an item id is S or C and a number from 1, like S1',
    );
  });

  it('refuses what is not a report at all', () => {
    expect(parse_report('pass').ok).toBe(false);
    expect(parse_report({}).ok).toBe(false);
  });
});
