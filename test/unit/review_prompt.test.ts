import { describe, expect, it } from 'vitest';
import { parse_items } from '../../src/contract/index.js';
import { compose_review_prompt, resolve_review_prompt, REVIEW_DIFF_MAX_CHARS } from '../../src/review/prompt.js';
import { introduced_lines, keep_introduced } from '../../src/review/schema.js';
import type { Lead } from '../../src/review/schema.js';

const PATCH = [
  'diff --git a/src/app.ts b/src/app.ts',
  'index 1111111..2222222 100644',
  '--- a/src/app.ts',
  '+++ b/src/app.ts',
  '@@ -1,3 +1,4 @@',
  ' export function main() {',
  "-  return 'old';",
  "+  return 'new';",
  "+  // a new line",
  ' }',
  '@@ -10,2 +11,3 @@ export function other() {',
  ' const a = 1;',
  '+const b = 2;',
  ' const c = 3;',
  'diff --git a/src/fresh.ts b/src/fresh.ts',
  'new file mode 100644',
  'index 0000000..3333333',
  '--- /dev/null',
  '+++ b/src/fresh.ts',
  '@@ -0,0 +1,2 @@',
  '+export const fresh = true;',
  '+export const more = 1;',
  'diff --git a/src/gone.ts b/src/gone.ts',
  'deleted file mode 100644',
  '--- a/src/gone.ts',
  '+++ /dev/null',
  '@@ -1 +0,0 @@',
  '-export const gone = 1;',
  '',
].join('\n');

function lead(file: string, line: number, slug = 'a-concern'): Lead {
  return { file, line, slug, text: 'it does something the goal rules out' };
}

describe('the review seat prompt', () => {
  it('names the seat, its three concerns and its quiet, and holds it to reading on every provider', () => {
    for (const provider of ['claude_cli', 'ollama', 'lmstudio', 'openrouter'] as const) {
      const system = resolve_review_prompt(provider);
      expect(system).toContain('You are the reviewer inside the volley harness');
      expect(system).toContain('An unrequested feature');
      expect(system).toContain('An out-of-scope change');
      expect(system).toContain('A constraint broken in structure');
      expect(system).toContain('an empty list is the usual, correct answer');
      expect(system).toContain('a `+` line');
      expect(system).toMatch(/You cannot write (or edit )?a file,? (and|or)\s+(you cannot )?run commands/);
    }
    expect(resolve_review_prompt('ollama', 'acp')).toContain('read_file, list_files and search');
  });

  it('holds the goal, the contract and the change, and cuts a long diff', () => {
    const parsed = parse_items('- **S1 (hello)**: running it prints hello.', 'contract');
    if (!parsed.ok) throw new Error(parsed.reason);
    const prompt = compose_review_prompt({ goal: 'print hello', items: parsed.value, diff: PATCH });
    expect(prompt).toContain('GOAL\n----\nprint hello');
    expect(prompt).toContain('**S1 (hello)**: running it prints hello.');
    expect(prompt).toContain("+  return 'new';");
    expect(prompt.endsWith('Report the leads now, each on a line the change adds, or none.')).toBe(true);
    const long = compose_review_prompt({ goal: 'g', items: [], diff: 'x'.repeat(REVIEW_DIFF_MAX_CHARS + 10) });
    expect(long).toContain(`the diff was cut at ${String(REVIEW_DIFF_MAX_CHARS)} characters`);
    expect(compose_review_prompt({ goal: 'g', items: [], diff: '' })).toContain('(the change is empty)');
  });
});

describe('the lines a change introduced', () => {
  it('reads each + line by its number in the changed file, and none from a deleted file', () => {
    const added = introduced_lines(PATCH);
    expect([...(added.get('src/app.ts') ?? [])]).toEqual([2, 3, 12]);
    expect([...(added.get('src/fresh.ts') ?? [])]).toEqual([1, 2]);
    expect(added.has('src/gone.ts')).toBe(false);
  });

  it('keeps a lead on an added line and drops one on an untouched line or file, with why', () => {
    const { kept, dropped } = keep_introduced(
      [
        lead('src/app.ts', 3),
        lead('./src/fresh.ts', 2, 'other'),
        lead('src/app.ts', 1),
        lead('src/untouched.ts', 4),
        lead('src/app.ts', 3),
      ],
      introduced_lines(PATCH),
    );
    expect(kept.map((entry) => `${entry.file}:${String(entry.line)}`)).toEqual(['src/app.ts:3', 'src/fresh.ts:2']);
    expect(dropped.map((entry) => entry.reason)).toEqual([
      'line 1 of src/app.ts is not a line the change added',
      'the change adds no line to src/untouched.ts',
      'it repeats a lead already kept',
    ]);
  });
});
