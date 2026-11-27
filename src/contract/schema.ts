/**
 * A run's contract: what the build must do, as at most twelve items in
 * keyframes form, `- **S1 (slug)**: text` for a scenario and `- **C1 (slug)**:
 * text` for a constraint (`research/specs/volley-spec-v4.md`, part 1).
 *
 * Items the caller already has (a plumbbob step's proof, runciter's criteria,
 * a `keyframes context` slice) pass through as they are: parsing keeps an
 * item's statement word for word, and a drafted item never takes the place of
 * a caller's. The contract seat only fills the gaps. The cap is D20
 * (cap-twelve) in
 * `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/`:
 * an item past it is refused by name, never silently cut.
 *
 * An item changes during a run only by amendment, and an amendment carries its
 * reason, so the archive shows what changed and why.
 *
 * Nothing here throws for what it was handed. Each function returns a result
 * whose refusal names the item or line at fault, for the caller to record or
 * hand back to a seat.
 */
import { z } from 'zod';
import type {
  Contract,
  ContractAmendment,
  ContractItem,
  ContractItemKind,
  ContractItemSource,
} from '../types.js';

/** The most items a contract holds by default (D20 (cap-twelve)). */
export const CONTRACT_CAP = 12;

/** What a refusable step returns: its value, or the reason it was refused. */
export type ContractResult<T> = { ok: true; value: T } | { ok: false; reason: string };

const ITEM_ID = /^[SC][1-9][0-9]*$/;
const ITEM_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** One item. Its text is one line, since the form wraps by indentation and a
 * line break inside the text would not print back as it was read. */
export const contract_item_schema = z
  .object({
    id: z.string().regex(ITEM_ID, 'an id is S or C and a number from 1, like S1'),
    kind: z.enum(['S', 'C']),
    slug: z.string().regex(ITEM_SLUG, 'a slug is lower-case words joined by hyphens'),
    text: z
      .string()
      .min(1, 'an item states something')
      .refine((text) => text === text.trim() && !/[\r\n]/.test(text), 'an item is one trimmed line'),
    source: z.enum(['caller', 'contract']),
  })
  .refine((item) => item.id.startsWith(item.kind), {
    message: 'an item\'s kind is the letter its id opens on',
    path: ['kind'],
  });

/** The item id a seat's entry names, whatever is written around it (`s1`,
 * `S1 (balance-prints-total)`), or null when it names none. A seat that
 * reports per item writes ids loosely, and each one that does is read the
 * same way. */
export function named_item_id(raw: string): string | null {
  const match = /^\W*([SC])\s*([1-9][0-9]*)\b/i.exec(raw);
  return match === null ? null : `${(match[1] ?? '').toUpperCase()}${match[2] ?? ''}`;
}

/** An item line: `- **S1 (slug)**: text`. */
const ITEM_LINE = /^- \*\*([SC][0-9]+) \(([^)]*)\)\*\*:(?: (.*))?$/;

/** A line that opens like an S or C item, whether or not the rest is right. */
const ITEM_OPENER = /^- \*\*[SC][0-9]/;

/** The name an item goes by in a refusal: `S13 (slug)`. */
function item_name(item: Pick<ContractItem, 'id' | 'slug'>): string {
  return `${item.id} (${item.slug})`;
}

/** One item in keyframes form, on one line. */
function print_item(item: ContractItem): string {
  return `- **${item_name(item)}**: ${item.text}`;
}

/** Items in keyframes form, one per line, in order. */
export function print_items(items: readonly ContractItem[]): string {
  return items.map((item) => `${print_item(item)}\n`).join('');
}

/**
 * The S and C items in keyframes-form markdown, in the order they appear, each
 * marked as from `source`. A wrapped item's lines (indented, under it) join
 * with one space, as keyframes reads them; its indented `- because:` or
 * `- held-by:` lines are not part of its statement and are left out. Every
 * other line, a heading, prose, or a D, P or M item, is not a contract item
 * and is passed over. A line that opens like an S or C item but isn't one, an
 * item that fails the schema, and a second item with an id already read are
 * refused by line.
 */
export function parse_items(markdown: string, source: ContractItemSource): ContractResult<ContractItem[]> {
  const items: ContractItem[] = [];
  const lines = markdown.split(/\r?\n/);
  let open: { item: ContractItem; parts: string[]; in_sub: boolean } | null = null;

  const close = (): string | null => {
    if (open === null) return null;
    const item = { ...open.item, text: open.parts.join(' ') };
    open = null;
    const checked = contract_item_schema.safeParse(item);
    if (!checked.success) return `${item_name(item)}: ${checked.error.issues[0]?.message ?? 'not a valid item'}`;
    if (items.some((seen) => seen.id === item.id)) return `${item_name(item)}: a second item with the id ${item.id}`;
    items.push(checked.data);
    return null;
  };

  for (const [index, line] of lines.entries()) {
    const continued = open !== null && /^\s+\S/.test(line);
    if (continued && open !== null) {
      const body = line.trim();
      if (body.startsWith('- ')) open.in_sub = true;
      else if (!open.in_sub) open.parts.push(body);
      continue;
    }
    const refused = close();
    if (refused !== null) return { ok: false, reason: refused };
    const match = ITEM_LINE.exec(line);
    if (match === null) {
      if (ITEM_OPENER.test(line)) {
        return { ok: false, reason: `line ${index + 1} opens like an item but isn't one: ${line}` };
      }
      continue;
    }
    const [, id = '', slug = '', text = ''] = match;
    const kind = id.charAt(0) as ContractItemKind;
    open = { item: { id, kind, slug, text: '', source }, parts: text.trim() === '' ? [] : [text.trim()], in_sub: false };
  }
  const refused = close();
  if (refused !== null) return { ok: false, reason: refused };
  return { ok: true, value: items };
}

/** A list line's marker, which is the list's form and not the item's text:
 * `- `, `* `, `+ `, `1. ` or `1) `, and a task box after it. */
const LIST_MARKER = /^(?:[-*+]|[0-9]+[.)])\s+(?:\[[ xX]\]\s+)?/;

/** The words of an item's text its made-up slug takes: five, and up to ten
 * when the first five are another item's slug. */
const SLUG_WORDS = 5;
const SLUG_WORDS_MAX = 10;

/** A slug from an item's text not yet in `taken`: its first five words,
 * lower-cased and joined by hyphens, a word more at a time while that is
 * taken, then a `-2`, `-3` on the shortest; `item` for a text with no letter
 * or digit. */
function slug_of(text: string, taken: ReadonlySet<string>): string {
  const words = text.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word !== '');
  if (words.length === 0) words.push('item');
  const longest = Math.min(words.length, SLUG_WORDS_MAX);
  for (let n = Math.min(SLUG_WORDS, longest); n <= longest; n += 1) {
    const slug = words.slice(0, n).join('-');
    if (!taken.has(slug)) return slug;
  }
  const base = words.slice(0, SLUG_WORDS).join('-');
  let n = 2;
  while (taken.has(`${base}-${String(n)}`)) n += 1;
  return `${base}-${String(n)}`;
}

/** A plain line that opens with `C:`, the caller's mark of a constraint
 * (D69 (caller-constraint-lines)). */
const CONSTRAINT_MARK = /^C:\s*/;

/**
 * Plain lines as items, one per non-blank line, in order: a line that opens
 * with `C:` is a constraint (`C1`, `C2` and on), its text the rest of the
 * line, and any other line a scenario (`S1`, `S2` and on), each line's text
 * as it is but for its list marker (and its `C:`) and the space around it,
 * and a slug from its first words, longer or numbered where two would match.
 * A constraint is held as a keyframes C item is: its pass may also pass on
 * the seed, as a guard (D38 (constraint-guards), D69
 * (caller-constraint-lines)). A line is a statement the caller wrote (each
 * line of runciter's criteria), so nothing in it is reworded or dropped; a
 * text the schema refuses is refused by line, and the cap is the contract's
 * to hold.
 */
export function items_from_lines(text: string, source: ContractItemSource): ContractResult<ContractItem[]> {
  const items: ContractItem[] = [];
  const slugs = new Set<string>();
  const counts = { S: 0, C: 0 };
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const marked = line.trim().replace(LIST_MARKER, '').trim();
    const kind = CONSTRAINT_MARK.test(marked) ? 'C' : 'S';
    const statement = kind === 'C' ? marked.replace(CONSTRAINT_MARK, '') : marked;
    if (statement === '') continue;
    const slug = slug_of(statement, slugs);
    slugs.add(slug);
    counts[kind] += 1;
    const id = `${kind}${String(counts[kind])}`;
    const checked = contract_item_schema.safeParse({ id, kind, slug, text: statement, source });
    if (!checked.success) {
      return { ok: false, reason: `line ${String(index + 1)}: ${checked.error.issues[0]?.message ?? 'not a valid item'}` };
    }
    items.push(checked.data);
  }
  return { ok: true, value: items };
}

/** A line that opens like any keyframes item, `- **D4 (`, whatever its
 * kind: the mark of a keyframes-form file, such as a `keyframes context`
 * slice, whose headings and other items are not plain lines. */
const KEYFRAMES_OPENER = /^- \*\*[A-Z][0-9]+ \(/m;

/**
 * A caller's items from a file in either form it may come in, by what the
 * file holds: keyframes form when any line opens like a keyframes item (a
 * `keyframes context` slice, whose S and C items are kept with their ids and
 * slugs and the rest passed over, as `parse_items` reads it), and plain lines
 * otherwise (a plumbbob step's `proof:` lines, one scenario item each, as
 * `items_from_lines` reads them). Either way an item's text is the caller's
 * own; a file of either form that holds no item gives none, for the caller to
 * refuse.
 */
export function parse_caller_items(text: string, source: ContractItemSource): ContractResult<ContractItem[]> {
  return KEYFRAMES_OPENER.test(text) ? parse_items(text, source) : items_from_lines(text, source);
}

/**
 * A contract of `items`, in order, with no amendments yet. Refused when an
 * item fails the schema, when two share an id or a slug, or when there are
 * more than `cap`: the refusal then names each item past it.
 */
export function make_contract(items: readonly ContractItem[], cap: number = CONTRACT_CAP): ContractResult<Contract> {
  for (const item of items) {
    const checked = contract_item_schema.safeParse(item);
    if (!checked.success) {
      return { ok: false, reason: `${item_name(item)}: ${checked.error.issues[0]?.message ?? 'not a valid item'}` };
    }
  }
  const ids = new Set<string>();
  const slugs = new Set<string>();
  for (const item of items) {
    if (ids.has(item.id)) return { ok: false, reason: `${item_name(item)}: a second item with the id ${item.id}` };
    if (slugs.has(item.slug)) return { ok: false, reason: `${item_name(item)}: a second item with the slug ${item.slug}` };
    ids.add(item.id);
    slugs.add(item.slug);
  }
  if (items.length > cap) {
    const past = items.slice(cap).map(item_name).join(', ');
    return { ok: false, reason: `a contract holds at most ${cap} items; refused: ${past}` };
  }
  return { ok: true, value: { items: items.map((item) => ({ ...item })), amendments: [] } };
}

/** A contract from the caller's items and the seat's drafted ones, and the
 * drafted items left out. */
export type Composed = { contract: Contract; dropped: ContractItem[] };

/**
 * The caller's items first, as they are and marked as the caller's, then each
 * drafted item that takes neither a caller item's id nor its slug, marked as
 * the seat's. A drafted item that does is dropped and listed, so the seat can
 * fill gaps but never restate or replace what the caller gave. The cap holds
 * over the whole, caller's items included.
 */
export function compose_contract(
  caller: readonly ContractItem[],
  drafted: readonly ContractItem[],
  cap: number = CONTRACT_CAP,
): ContractResult<Composed> {
  const kept_caller = caller.map((item) => ({ ...item, source: 'caller' as const }));
  const taken_ids = new Set(kept_caller.map((item) => item.id));
  const taken_slugs = new Set(kept_caller.map((item) => item.slug));
  const dropped: ContractItem[] = [];
  const kept_drafted: ContractItem[] = [];
  for (const item of drafted) {
    if (taken_ids.has(item.id) || taken_slugs.has(item.slug)) dropped.push(item);
    else kept_drafted.push({ ...item, source: 'contract' });
  }
  const made = make_contract([...kept_caller, ...kept_drafted], cap);
  if (!made.ok) return made;
  return { ok: true, value: { contract: made.value, dropped } };
}

/** A change to one item's text, and why. */
export type AmendmentRequest = { id: string; text: string; reason: string };

/**
 * The contract with one item's text changed and the change recorded, the
 * input left as it was. Refused for an id the contract doesn't hold, a reason
 * that says nothing, a text the schema refuses, and a text no different from
 * the item's own.
 */
export function amend_item(contract: Contract, request: AmendmentRequest): ContractResult<Contract> {
  const at = contract.items.findIndex((item) => item.id === request.id);
  const current = contract.items[at];
  if (current === undefined) return { ok: false, reason: `no item ${request.id} to amend` };
  const reason = request.reason.trim();
  if (reason === '') return { ok: false, reason: `an amendment to ${item_name(current)} needs a reason` };
  if (request.text === current.text) {
    return { ok: false, reason: `the amendment to ${item_name(current)} changes nothing` };
  }
  const changed = { ...current, text: request.text };
  const checked = contract_item_schema.safeParse(changed);
  if (!checked.success) {
    return { ok: false, reason: `${item_name(current)}: ${checked.error.issues[0]?.message ?? 'not a valid item'}` };
  }
  const amendment: ContractAmendment = { id: current.id, before: current.text, after: request.text, reason };
  const items = contract.items.map((item, index) => (index === at ? checked.data : { ...item }));
  return { ok: true, value: { items, amendments: [...contract.amendments, amendment] } };
}
