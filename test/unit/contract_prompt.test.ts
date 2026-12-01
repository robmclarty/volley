import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  compose_contract_prompt,
  contract_presets_dir,
  resolve_contract_prompt,
} from '../../src/contract/prompt.js';
import { draft_schema, number_drafted } from '../../src/contract/run.js';
import { contract_item_schema, parse_items } from '../../src/contract/schema.js';
import type { ContractItem } from '../../src/types.js';

function caller_items(markdown: string): ContractItem[] {
  const parsed = parse_items(markdown, 'caller');
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.value;
}

const GIVEN = caller_items(
  [
    '- **S1 (balance-prints-total)**: `node cli.js balance` prints the total of every posting.',
    '- **C1 (tests-stay-green)**: `node --test` exits 0.',
  ].join('\n'),
);

describe('the contract preset', () => {
  it('ships with the package', () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '../../package.json'), 'utf8')) as {
      files: string[];
    };
    expect(pkg.files).toContain('src/contract/presets');
    expect(readFileSync(join(contract_presets_dir(), 'contract.md'), 'utf8')).toContain(
      'You are the contract writer inside the volley harness',
    );
  });

  it('asks for outcomes someone could observe by running something, in two kinds', () => {
    const preset = readFileSync(join(contract_presets_dir(), 'contract.md'), 'utf8');
    expect(preset).toContain('one outcome that someone could observe by running something');
    expect(preset).toContain('A scenario (S) is something the finished work does that the seed does not');
    expect(preset).toContain('A constraint (C) is something that holds on the seed and must still hold');
    expect(preset).toContain('State the outcome and leave the implementation open');
  });

  it("holds the seat to the gaps: the caller's items are fixed, and the room is a limit", () => {
    const preset = readFileSync(join(contract_presets_dir(), 'contract.md'), 'utf8');
    expect(preset).toContain('Do not restate, reword, split, narrow or contradict any of them');
    expect(preset).toContain('When they cover the goal, return no items');
    expect(preset).toContain('That number is a limit, never a target');
    expect(preset).toContain('The harness numbers the items, so give no ids');
  });

  it("says the run adds test files, and that an item about added or changed files must allow them", () => {
    const preset = readFileSync(join(contract_presets_dir(), 'contract.md'), 'utf8');
    expect(preset).toContain("The run's own tests\n");
    expect(preset).toContain('a tester turns your items into tests, each in new files of its own');
    expect(preset).toContain('The builder did not write them and is not allowed to delete them');
    expect(preset).toContain(
      "an item about which files may be added or changed must allow the run's test files",
    );
    // The form that stopped a correct build twice is named, with what to write instead.
    expect(preset).toContain('no other file is added');
    expect(preset).toContain('a test path does not exist');
    expect(preset).toContain('write the limit as what must stay as it is');
    expect(preset).toContain('give it no check a new test file would fail');
  });
});

describe('the contract system prompt', () => {
  it("is the preset and the reads its seat holds: volley's own, the editor's, or the CLI's", () => {
    const preset = readFileSync(join(contract_presets_dir(), 'contract.md'), 'utf8').trimEnd();
    const local = resolve_contract_prompt('ollama');
    expect(local.startsWith(`${preset}\n\n`)).toBe(true);
    expect(local).toContain('read_file(path), search_files(pattern, path?, ignore_case?)');
    const claude = resolve_contract_prompt('claude_cli');
    expect(claude.startsWith(`${preset}\n\n`)).toBe(true);
    expect(claude).toContain('Read, Grep and Glob');
    expect(claude).not.toContain('read_file');
    const acp = resolve_contract_prompt('openrouter', 'acp');
    expect(acp).toContain('read_file, list_files and search read the seed');
  });

  it('names no write tool and no shell on any provider', () => {
    for (const prompt of [
      resolve_contract_prompt('ollama'),
      resolve_contract_prompt('lmstudio', 'acp'),
      resolve_contract_prompt('claude_cli'),
    ]) {
      expect(prompt).not.toMatch(/write_file|edit_file|\bbash\b/i);
      expect(prompt).toMatch(/You cannot write[^.]* run commands/);
    }
  });
});

describe('the contract prompt', () => {
  it("holds the goal, the caller's items as they are, the room and the seed's inventory", () => {
    const prompt = compose_contract_prompt({
      goal: 'Add a balance command to the ledger CLI.',
      caller: GIVEN,
      room: 10,
      inventory: 'cli.js (40 bytes)\nledger.js (12 bytes)',
    });
    expect(prompt).toContain('GOAL\n----\nAdd a balance command to the ledger CLI.');
    expect(prompt).toContain(
      'ITEMS ALREADY GIVEN\n-------------------\n' +
        '- **S1 (balance-prints-total)**: `node cli.js balance` prints the total of every posting.\n' +
        '- **C1 (tests-stay-green)**: `node --test` exits 0.\n',
    );
    expect(prompt).toContain('HOW MANY YOU MAY ADD\n--------------------\nAt most 10 items.');
    expect(prompt).toContain('SEED FILE INVENTORY\n-------------------\ncli.js (40 bytes)\nledger.js (12 bytes)');
    expect(prompt.endsWith('Write the items the goal still needs now, or none if the given items cover it.')).toBe(
      true,
    );
  });

  it('says none were given when the caller has no items, and counts one item as one', () => {
    const prompt = compose_contract_prompt({ goal: 'g', caller: [], room: 1, inventory: 'no files' });
    expect(prompt).toContain('ITEMS ALREADY GIVEN\n-------------------\nnone\n');
    expect(prompt).toContain('At most 1 item. ');
    expect(prompt.endsWith('Write the contract items now.')).toBe(true);
  });

  it('is made of what it was given and nothing else: no path gets in from anywhere', () => {
    const prompt = compose_contract_prompt({ goal: 'g', caller: [], room: 12, inventory: 'a.js (1 bytes)' });
    expect(prompt).not.toContain(process.cwd());
    expect(prompt).not.toMatch(/\/(tmp|var|Users|home)\//);
  });
});

describe('the draft schema', () => {
  it('takes items with a kind, a slug and a text, and no id', () => {
    const draft = draft_schema.parse({
      items: [{ kind: 'S', slug: 'empty-ledger-prints-zero', text: '`node cli.js balance` on an empty ledger prints 0.' }],
    });
    expect(draft.items).toHaveLength(1);
    expect(draft_schema.safeParse({ items: [{ kind: 'D', slug: 'x', text: 'y' }] }).success).toBe(false);
  });

  it('reads a null list as no items, as a seat with tools may answer', () => {
    expect(draft_schema.parse({ items: null }).items).toEqual([]);
  });
});

describe('number_drafted', () => {
  const draft = (kind: 'S' | 'C', slug: string, text = 'A command prints a line.') => ({ kind, slug, text });

  it("numbers each kind after the caller's highest, marks the items as the seat's, and keeps its order", () => {
    const { items, left_out } = number_drafted(
      GIVEN,
      [draft('S', 'empty-ledger-prints-zero'), draft('C', 'help-still-prints'), draft('S', 'bad-file-exits-two')],
      10,
    );
    expect(left_out).toEqual([]);
    expect(items.map((item) => [item.id, item.slug, item.source])).toEqual([
      ['S2', 'empty-ledger-prints-zero', 'contract'],
      ['C2', 'help-still-prints', 'contract'],
      ['S3', 'bad-file-exits-two', 'contract'],
    ]);
    for (const item of items) expect(contract_item_schema.safeParse(item).success).toBe(true);
  });

  it('starts from 1 when the caller gave none of a kind', () => {
    const { items } = number_drafted([], [draft('C', 'tests-stay-green'), draft('S', 'balance-prints-total')], 12);
    expect(items.map((item) => item.id)).toEqual(['C1', 'S1']);
  });

  it('folds a text onto one line and mends a slug a model wrote loosely', () => {
    const { items } = number_drafted(
      [],
      [{ kind: 'S', slug: ' Exit_Code on Bad File ', text: '  `cli bad.txt`\n  exits 2.  ' }],
      12,
    );
    expect(items).toEqual([
      { id: 'S1', kind: 'S', slug: 'exit-code-on-bad-file', text: '`cli bad.txt` exits 2.', source: 'contract' },
    ]);
  });

  it("leaves out, by reason, a draft that restates a caller's item, repeats another, or says nothing", () => {
    const { items, left_out } = number_drafted(
      GIVEN,
      [
        draft('S', 'balance-prints-total', 'The balance command prints the total.'),
        draft('S', 'empty-ledger-prints-zero'),
        draft('S', 'empty-ledger-prints-zero', 'Again.'),
        draft('C', 'help-still-prints', '   '),
        draft('C', '???'),
      ],
      10,
    );
    expect(items.map((item) => item.id)).toEqual(['S2']);
    expect(left_out.map((entry) => entry.reason)).toEqual([
      "restates the caller's item (balance-prints-total)",
      'repeats the drafted item (empty-ledger-prints-zero)',
      'an item states something',
      'a slug is lower-case words joined by hyphens',
    ]);
    expect(left_out[0]?.item.text).toBe('The balance command prints the total.');
  });

  it('keeps no more than the room, and names each draft past it', () => {
    const { items, left_out } = number_drafted(
      GIVEN,
      [draft('S', 'one'), draft('S', 'two'), draft('S', 'three')],
      2,
    );
    expect(items.map((item) => item.slug)).toEqual(['one', 'two']);
    expect(left_out).toEqual([
      { item: draft('S', 'three'), reason: 'past the cap: the contract had room for 2 more' },
    ]);
  });
});
