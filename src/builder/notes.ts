/**
 * A local builder's notes, which the history trim leaves alone. The trim
 * (`./trim.ts`) keeps a long session readable by a server that can resume
 * only so much of it, by sending older tool results as one-line stubs. Those
 * results are where the builder learned the code: on 2026-12-03 a qwen3.8
 * builder held to 20k to 35k tokens made 150 turns in three hours, read the
 * same three files again after each trim, and never edited one, where the
 * same builder held less tightly started editing after an hour.
 *
 * So a builder whose history is trimmed gets a `note` tool. A note is a call's
 * input, which the trim never touches, and the call is read-only, so it rides
 * along with a turn's one other call. On the turn a trim boundary moves, when
 * a block of results has just turned into stubs, the request ends with the
 * notes so far, or with a prompt to take some if there are none. That turn
 * re-reads the shortened session anyway, so the notes cost it little, and no
 * other turn carries them, so the prefix a server has cached holds.
 *
 * Like the trim, this keeps no state: the notes are read back out of the
 * transcript each turn.
 */
import { z } from 'zod';
import type { Message, PrepareStepHook, Tool } from 'fascicle';
import { trim_cutoff, trim_view } from './trim.js';

const NOTE_TOOL = 'note';

/** The most one note holds. A note is a finding or a decision, not a file. */
export const NOTE_MAX_CHARS = 800;

/** The most the notes shown after a trim run to, newest kept. */
const NOTES_SHOWN_MAX_CHARS = 6000;

const note_input = z.object({
  text: z
    .string()
    .min(1)
    .max(NOTE_MAX_CHARS)
    .describe('One finding, decision or step done, in a sentence or two, with the file and line it is about.'),
});

/** The `note` tool. It records nothing itself: the note is the call. */
export function note_tool(): Tool {
  return {
    name: NOTE_TOOL,
    description:
      'Keep a note for later in this session. Older tool results are replaced by one-line stubs as the ' +
      'session grows, and your notes are not: they are shown to you again each time that happens. Note what ' +
      'you would otherwise have to look up again: where the code that matters is (file, function, line), ' +
      'what it does, what you decided to change and why, and each step as you finish it. ' +
      `One note is at most ${String(NOTE_MAX_CHARS)} characters. A note can go in the same turn as another call.`,
    input_schema: note_input,
    read_only: true,
    execute: (raw) => {
      note_input.parse(raw);
      return 'noted';
    },
  };
}

/** What the system prompt tells a builder that has the tool. */
export const NOTES_SECTION = [
  'YOUR NOTES',
  '',
  'This session is long, and to keep it readable the harness replaces older tool results with one-line',
  'stubs. What you read early on will not stay in view. Use the note tool as you go: when you find the',
  'code that matters, note the file, the function and the line and what it does; when you decide what to',
  'change, note the decision and why; when you finish a step, note that it is done. Your notes are shown',
  'to you again whenever older results are stubbed. Read them before you look anything up again, and',
  'start editing once your notes say what to change.',
].join('\n');

/** Every note taken so far, oldest first, read out of the transcript. */
export function notes_of(messages: ReadonlyArray<Message>): string[] {
  const notes: string[] = [];
  for (const message of messages) {
    if (message.role !== 'assistant' || typeof message.content === 'string') continue;
    for (const part of message.content) {
      if (part.type !== 'tool_call' || part.name !== NOTE_TOOL) continue;
      const parsed = note_input.safeParse(part.input);
      if (parsed.success) notes.push(parsed.data.text);
    }
  }
  return notes;
}

/** The message a request ends with on the turn a trim boundary moves. */
export function notes_reminder(notes: ReadonlyArray<string>): string {
  if (notes.length === 0) {
    return (
      '[volley] Older tool results in this session were just replaced by stubs, and you have taken no notes. ' +
      'Before your next call, use the note tool to record what you know so far: the files, functions and ' +
      'lines that matter, and what you plan to change.'
    );
  }
  const shown: string[] = [];
  let total = 0;
  for (let i = notes.length - 1; i >= 0; i -= 1) {
    const line = `${String(i + 1)}. ${notes[i] ?? ''}`;
    if (total + line.length > NOTES_SHOWN_MAX_CHARS) break;
    shown.unshift(line);
    total += line.length;
  }
  const dropped = notes.length - shown.length;
  return [
    '[volley] Older tool results in this session were just replaced by stubs. Your notes so far:',
    ...(dropped > 0 ? [`(the first ${String(dropped)} are not shown)`] : []),
    ...shown,
    'Work from these before you look anything up again, and note what you learn next.',
  ].join('\n');
}

/** The messages before the last turn began: what the turn before this one sent. */
function before_last_turn(messages: ReadonlyArray<Message>): ReadonlyArray<Message> {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'assistant') return messages.slice(0, i);
  }
  return messages;
}

/** The trim's `prepare_step` hook with the notes on it: the request trimmed
 * as `step_trim` trims it, ending with the notes on the turn its boundary
 * moved. */
export function step_trim_with_notes(threshold: number): PrepareStepHook {
  return ({ messages }) => {
    const cutoff = trim_cutoff(messages, threshold);
    if (cutoff === null) return undefined;
    const view = trim_view(messages, cutoff);
    if (trim_cutoff(before_last_turn(messages), threshold) === cutoff) return { messages: view };
    return { messages: [...view, { role: 'user', content: notes_reminder(notes_of(messages)) }] };
  };
}
