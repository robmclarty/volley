/**
 * What the red-first tester hands back: at most one test per contract item,
 * each naming the item, the files that make it up and the command that runs
 * it, and every other item listed as untested with the reason
 * (`research/specs/volley-spec-v4.md`, part 2).
 *
 * A test is evidence only through its command, which the harness runs itself:
 * on a copy of the seed before any build, and on the build afterwards (D12
 * (tests-carry-commands) in
 * `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/`).
 * So a test with no command, or with no file of its own, is not a test. A
 * file belongs to one test, since a third of the accepted tests are kept out
 * of the builder's workspace (D19 (hidden-third)) and a file two tests shared
 * could be neither hidden with one nor shown with the other.
 *
 * Every item has exactly one place in a plan, a test or an untested entry, so
 * what the tests don't cover is on the record and never silently missing.
 *
 * Nothing here throws for what it was handed. `parse_test_plan` returns a
 * result whose refusal names the entry at fault.
 */
import { z } from 'zod';

const ITEM_ID = /^[SC][1-9][0-9]*$/;

const item_schema = z.string().regex(ITEM_ID, 'an item id is S or C and a number from 1, like S1');

/** Text with something in it. */
function said(message: string): z.ZodString {
  return z.string({ error: message }).refine((text) => text.trim() !== '', message);
}

/** A path from the seed's root, `/`-separated, that stays inside it. */
const path_schema = z
  .string()
  .refine(
    (path) =>
      path !== '' &&
      !path.startsWith('/') &&
      !path.includes('\\') &&
      path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..'),
    'a test file is named by its path from the root, like test/balance.test.js',
  );

/** One file of a test, as the tester wrote it. */
const test_file_schema = z.object({ path: path_schema, content: z.string() });

/** One item's test: the files that make it up, the command that runs it, and
 * what it checks, in the tester's words. */
const item_test_schema = z.object({
  item: item_schema,
  files: z.array(test_file_schema).min(1, 'a test is at least one file'),
  command: said('a test names the command that runs it'),
  checks: said('a test says what it checks'),
});

/** An item with no test, and why. */
const untested_schema = z.object({
  item: item_schema,
  reason: said('an untested item says why'),
});

/** The tester's whole plan. */
const test_plan_schema = z
  .object({
    tests: z.array(item_test_schema),
    untested: z.array(untested_schema),
  })
  .superRefine((plan, ctx) => {
    const items = new Set<string>();
    const place = (item: string, list: 'tests' | 'untested', index: number): void => {
      if (items.has(item)) {
        ctx.addIssue({ code: 'custom', path: [list, index, 'item'], message: `a second entry for the item ${item}` });
      }
      items.add(item);
    };
    for (const [index, test] of plan.tests.entries()) place(test.item, 'tests', index);
    for (const [index, entry] of plan.untested.entries()) place(entry.item, 'untested', index);
    const owners = new Map<string, string>();
    for (const [index, test] of plan.tests.entries()) {
      for (const [at, file] of test.files.entries()) {
        const owner = owners.get(file.path);
        if (owner !== undefined) {
          ctx.addIssue({
            code: 'custom',
            path: ['tests', index, 'files', at, 'path'],
            message: `${file.path} already belongs to the test for ${owner}`,
          });
        }
        owners.set(file.path, test.item);
      }
    }
  });

export type TestFile = z.infer<typeof test_file_schema>;
export type ItemTest = z.infer<typeof item_test_schema>;
export type UntestedItem = z.infer<typeof untested_schema>;
export type TestPlan = z.infer<typeof test_plan_schema>;

/** What a refusable step returns: its value, or the reason it was refused. */
export type TesterResult<T> = { ok: true; value: T } | { ok: false; reason: string };

/** Where an issue sits, in words: `tests[1] (S2).command`. */
function issue_place(input: unknown, path: readonly PropertyKey[]): string {
  const [list, index, ...rest] = path;
  if (typeof list !== 'string' || typeof index !== 'number') return path.map(String).join('.');
  const entry = (input as Record<string, unknown[] | undefined> | null)?.[list]?.[index];
  const item = (entry as { item?: unknown } | undefined)?.item;
  const name = typeof item === 'string' ? ` (${item})` : '';
  const tail = rest.length > 0 ? `.${rest.map(String).join('.')}` : '';
  return `${list}[${String(index)}]${name}${tail}`;
}

/**
 * A test plan, checked. Refused, naming the first entry at fault, when it
 * isn't the shape above: a test with no command or no file, an untested item
 * with no reason, an item with two entries, or a file two tests claim.
 */
export function parse_test_plan(input: unknown): TesterResult<TestPlan> {
  const checked = test_plan_schema.safeParse(input);
  if (checked.success) return { ok: true, value: checked.data };
  const issue = checked.error.issues[0];
  if (issue === undefined) return { ok: false, reason: 'not a test plan' };
  const place = issue_place(input, issue.path);
  return { ok: false, reason: place === '' ? issue.message : `${place}: ${issue.message}` };
}
