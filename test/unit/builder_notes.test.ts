/**
 * The builder's notes: taken with a tool the trim never touches, read back
 * out of the transcript, and shown again on the turn a trim boundary moves.
 */
import { describe, expect, it } from 'vitest';
import type { Message } from 'fascicle';
import {
  NOTE_MAX_CHARS,
  note_tool,
  notes_of,
  notes_reminder,
  step_trim_with_notes,
} from '../../src/builder/notes.js';
import { step_trim, TRIM_STRIDE_TURNS } from '../../src/builder/trim.js';

const BIG = 'x'.repeat(4000);

/** A session of `turns` large reads, with a note taken on each turn in `noted`. */
function transcript(turns: number, noted: ReadonlyArray<number> = []): Message[] {
  const messages: Message[] = [{ role: 'user', content: 'TASK ...' }];
  for (let t = 0; t < turns; t += 1) {
    const id = `c${String(t)}`;
    const note = noted.includes(t);
    messages.push({
      role: 'assistant',
      content: [
        { type: 'tool_call', id, name: 'read_file', input: { path: `f${String(t)}.ts` } },
        ...(note ? [{ type: 'tool_call' as const, id: `n${String(t)}`, name: 'note', input: { text: `f${String(t)}.ts holds step ${String(t)}` } }] : []),
      ],
    });
    messages.push({ role: 'tool', tool_call_id: id, name: 'read_file', content: BIG });
    if (note) messages.push({ role: 'tool', tool_call_id: `n${String(t)}`, name: 'note', content: 'noted' });
  }
  return messages;
}

const ctx = { step_index: 0 };

describe('the note tool', () => {
  it('is read-only, so it rides with a turn\'s one other call, and takes a short note', async () => {
    const tool = note_tool();
    expect(tool.read_only).toBe(true);
    expect(await tool.execute({ text: 'thread.ts:220 advances the chapter count' }, {} as never)).toBe('noted');
    expect(() => tool.execute({ text: 'x'.repeat(NOTE_MAX_CHARS + 1) }, {} as never)).toThrow();
    expect(() => tool.execute({ text: '' }, {} as never)).toThrow();
  });
});

describe('notes_of', () => {
  it('reads every note out of the transcript, oldest first, and skips a malformed one', () => {
    const messages = transcript(4, [1, 3]);
    messages.push({ role: 'assistant', content: [{ type: 'tool_call', id: 'bad', name: 'note', input: { words: 'no text' } }] });
    expect(notes_of(messages)).toEqual(['f1.ts holds step 1', 'f3.ts holds step 3']);
  });
});

describe('notes_reminder', () => {
  it('asks for notes when there are none', () => {
    expect(notes_reminder([])).toContain('you have taken no notes');
  });

  it('numbers the notes, and drops the oldest when they run long', () => {
    expect(notes_reminder(['a', 'b'])).toContain('1. a\n2. b');
    const many = Array.from({ length: 20 }, (_, i) => `${String(i)} ${'n'.repeat(700)}`);
    const reminder = notes_reminder(many);
    expect(reminder).toContain('are not shown');
    expect(reminder).toContain(`20. 19 `);
    expect(reminder).not.toContain('\n1. 0 ');
  });
});

describe('step_trim_with_notes', () => {
  const threshold = 12_000;
  const hook = step_trim_with_notes(threshold);
  const plain = step_trim(threshold);

  it('sends a session under the size whole, as the trim does', async () => {
    expect(await hook({ ...ctx, messages: transcript(3, [1]) })).toBeUndefined();
  });

  it('ends the request with the notes on the turn a boundary moves, and only that turn', async () => {
    let moves = 0;
    let last_stubs = 0;
    for (let turns = 1; turns <= 4 * TRIM_STRIDE_TURNS; turns += 1) {
      const messages = transcript(turns, [2, 9]);
      const trimmed = (await plain({ ...ctx, messages }))?.messages;
      const sent = (await hook({ ...ctx, messages }))?.messages;
      if (trimmed === undefined) {
        expect(sent).toBeUndefined();
        continue;
      }
      const stubs = trimmed.filter((m) => m.role === 'tool' && m.content.startsWith('[volley]')).length;
      if (stubs !== last_stubs) {
        // The boundary moved: the trimmed request, then the notes.
        moves += 1;
        expect(sent?.slice(0, -1)).toEqual(trimmed);
        expect(sent?.at(-1)?.content).toContain('Your notes so far');
        expect(sent?.at(-1)?.content).toContain('f2.ts holds step 2');
      } else {
        // Between moves the request is the trim's own, so its prefix holds.
        expect(sent).toEqual(trimmed);
      }
      last_stubs = stubs;
    }
    expect(moves).toBeGreaterThan(1);
  });

  it('never stubs a note or its result', async () => {
    const messages = transcript(4 * TRIM_STRIDE_TURNS, [0, 1, 2]);
    const sent = (await hook({ ...ctx, messages }))?.messages ?? [];
    expect(notes_of(sent)).toEqual(notes_of(messages));
    expect(sent.filter((m) => m.role === 'tool' && m.name === 'note').every((m) => m.content === 'noted')).toBe(true);
  });
});
