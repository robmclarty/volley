import { describe, expect, it } from 'vitest';
import {
  amend_item,
  compose_contract,
  CONTRACT_CAP,
  contract_item_schema,
  make_contract,
  parse_caller_items,
  parse_items,
  print_items,
} from '../../src/contract/index.js';
import type { ContractItem } from '../../src/types.js';

function item(id: string, slug: string, text = `the ${slug} holds`, source: ContractItem['source'] = 'contract'): ContractItem {
  return { id, kind: id.charAt(0) as ContractItem['kind'], slug, text, source };
}

function parsed(markdown: string, source: ContractItem['source'] = 'caller'): ContractItem[] {
  const result = parse_items(markdown, source);
  if (!result.ok) throw new Error(result.reason);
  return result.value;
}

describe('parse_items and print_items', () => {
  it('parses S and C items to { id, kind, slug, text, source } and prints them back the same', () => {
    const markdown = [
      '- **S1 (balance-report)**: `reckon balance` prints each account\'s balance, one per line.',
      '- **C1 (no-network)**: No command opens a network connection.',
      '',
    ].join('\n');
    const items = parsed(markdown);
    expect(items).toEqual([
      {
        id: 'S1',
        kind: 'S',
        slug: 'balance-report',
        text: '`reckon balance` prints each account\'s balance, one per line.',
        source: 'caller',
      },
      { id: 'C1', kind: 'C', slug: 'no-network', text: 'No command opens a network connection.', source: 'caller' },
    ]);
    expect(print_items(items)).toBe(markdown);
  });

  it('joins a wrapped item as keyframes reads it, leaves out its sub-bullets, and passes over other lines', () => {
    const markdown = [
      '## Constraints',
      '',
      '- **C3 (no-keys-in-children)**: No process volley starts can read a seat\'s key,',
      '  `OPENROUTER_API_KEY` or `ANTHROPIC_API_KEY`.',
      '  - because: the check runs tests the builder wrote.',
      '  - held-by: file:rules/spawn-sets-env.yml#"id: spawn-sets-env",',
      '    file:test/integration/checkride_gate.test.ts#"runs checkride"',
      '- **D2 (fresh-context)**: every seat starts fresh.',
      'Some prose.',
      '- **S12 (late-item)**: a high id is kept as written.',
    ].join('\n');
    const items = parsed(markdown);
    expect(items.map((i) => i.id)).toEqual(['C3', 'S12']);
    expect(items[0]?.text).toBe('No process volley starts can read a seat\'s key, `OPENROUTER_API_KEY` or `ANTHROPIC_API_KEY`.');
    const again = parsed(print_items(items));
    expect(again).toEqual(items);
  });

  it('marks each item with the source it was read from', () => {
    expect(parsed('- **S1 (a)**: x\n', 'contract')[0]?.source).toBe('contract');
  });

  it('refuses a line that opens like an item but is not one, by its line', () => {
    const result = parse_items('- **S1 (fine)**: ok\n- **S2**: no slug\n', 'caller');
    expect(result).toEqual({ ok: false, reason: expect.stringContaining('line 2') });
  });

  it('refuses an item with no statement, a bad slug, or an id read twice, by name', () => {
    expect(parse_items('- **S1 (empty)**:\n', 'caller')).toEqual({ ok: false, reason: expect.stringContaining('S1 (empty)') });
    expect(parse_items('- **C1 (Bad_Slug)**: x\n', 'caller')).toEqual({
      ok: false,
      reason: expect.stringContaining('C1 (Bad_Slug)'),
    });
    expect(parse_items('- **S1 (a)**: x\n- **S1 (b)**: y\n', 'caller')).toEqual({
      ok: false,
      reason: expect.stringContaining('S1 (b)'),
    });
  });
});

describe('parse_caller_items', () => {
  it('reads a file with any keyframes item as keyframes form, and any other as plain lines', () => {
    const slice = '## Decisions\n\n- **D2 (plain)**: not an item.\n- **S3 (kept)**: kept as it is.\n';
    const as_form = parse_caller_items(slice, 'caller');
    expect(as_form).toEqual({ ok: true, value: [item('S3', 'kept', 'kept as it is.', 'caller')] });
    const lines = parse_caller_items('- the first holds\n2. the second holds\n', 'caller');
    expect(lines.ok && lines.value.map((entry) => [entry.id, entry.text])).toEqual([
      ['S1', 'the first holds'],
      ['S2', 'the second holds'],
    ]);
  });

  it('gives no item for a keyframes file with no S or C item, rather than read its headings as lines', () => {
    expect(parse_caller_items('## Decisions\n\n- **D1 (one)**: a decision.\n', 'caller')).toEqual({ ok: true, value: [] });
  });
});

describe('contract_item_schema', () => {
  it('refuses a kind that disagrees with the id, and text over two lines', () => {
    expect(contract_item_schema.safeParse({ ...item('S1', 'a'), kind: 'C' }).success).toBe(false);
    expect(contract_item_schema.safeParse(item('S1', 'a', 'one\ntwo')).success).toBe(false);
    expect(contract_item_schema.safeParse(item('S0', 'a')).success).toBe(false);
    expect(contract_item_schema.safeParse(item('S1', 'a')).success).toBe(true);
  });
});

describe('make_contract', () => {
  it('holds twelve items and refuses a thirteenth by name', () => {
    const twelve = Array.from({ length: CONTRACT_CAP }, (_, i) => item(`S${i + 1}`, `item-${i + 1}`));
    expect(make_contract(twelve).ok).toBe(true);
    const thirteen = [...twelve, item('C1', 'one-too-many')];
    const result = make_contract(thirteen);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain('C1 (one-too-many)');
      expect(result.reason).not.toContain('S12');
    }
  });

  it('refuses two items with one slug', () => {
    expect(make_contract([item('S1', 'same'), item('C1', 'same')])).toEqual({
      ok: false,
      reason: expect.stringContaining('C1 (same)'),
    });
  });
});

describe('compose_contract', () => {
  it('keeps a caller\'s item word for word, and drops a drafted item that would restate it', () => {
    const caller = parsed('- **S1 (exit-code)**: `reckon check bad.ledger` exits 1: «unbalanced» (see §2).\n');
    const drafted = [
      item('S1', 'exit-code-rewritten', 'a reworded S1'),
      item('S2', 'exit-code', 'a second take on the same slug'),
      item('S3', 'gap-filled', 'something the caller left out'),
    ];
    const result = compose_contract(caller, drafted);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.contract.items).toEqual([
      {
        id: 'S1',
        kind: 'S',
        slug: 'exit-code',
        text: '`reckon check bad.ledger` exits 1: «unbalanced» (see §2).',
        source: 'caller',
      },
      { ...drafted[2], source: 'contract' },
    ]);
    expect(result.value.dropped.map((i) => i.slug)).toEqual(['exit-code-rewritten', 'exit-code']);
  });

  it('holds the cap over the caller\'s items too', () => {
    const caller = Array.from({ length: CONTRACT_CAP }, (_, i) => item(`C${i + 1}`, `kept-${i + 1}`, 'x', 'caller'));
    const result = compose_contract(caller, [item('S1', 'extra')]);
    expect(result).toEqual({ ok: false, reason: expect.stringContaining('S1 (extra)') });
  });
});

describe('amend_item', () => {
  const base = (): ReturnType<typeof make_contract> => make_contract([item('S1', 'a', 'before'), item('C1', 'b')]);

  it('changes one item\'s text and records the change with its reason', () => {
    const made = base();
    if (!made.ok) throw new Error(made.reason);
    const result = amend_item(made.value, { id: 'S1', text: 'after', reason: 'the test conflicted with the goal' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.items[0]?.text).toBe('after');
    expect(result.value.items[1]).toEqual(made.value.items[1]);
    expect(result.value.amendments).toEqual([
      { id: 'S1', before: 'before', after: 'after', reason: 'the test conflicted with the goal' },
    ]);
    expect(made.value.items[0]?.text).toBe('before');
    expect(made.value.amendments).toEqual([]);
  });

  it('refuses an amendment with no reason, to no item, or that changes nothing', () => {
    const made = base();
    if (!made.ok) throw new Error(made.reason);
    expect(amend_item(made.value, { id: 'S1', text: 'after', reason: '  ' })).toEqual({
      ok: false,
      reason: expect.stringContaining('needs a reason'),
    });
    expect(amend_item(made.value, { id: 'S9', text: 'after', reason: 'why' }).ok).toBe(false);
    expect(amend_item(made.value, { id: 'S1', text: 'before', reason: 'why' }).ok).toBe(false);
    expect(amend_item(made.value, { id: 'S1', text: 'two\nlines', reason: 'why' }).ok).toBe(false);
  });
});
