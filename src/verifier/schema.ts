/**
 * What the verifier hands back: one result per contract item, `pass`, `fail`
 * or `cannot_verify`, and any finding beyond the contract
 * (`research/specs/volley-spec-v4.md`, part 4).
 *
 * A `pass` or `fail` is evidence only through its command: the harness re-runs
 * it in a clean copy (`reproduce.ts`), and the command is written to exit 0
 * when the item holds and non-zero when it doesn't (D27
 * (exit-code-reproduction) in
 * `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/`).
 * So a `pass` or `fail` with no command is not a result, and is refused. A
 * finding beyond the contract is a `fail` of something no item names, on the
 * same terms: a command, or nothing. A `cannot_verify` says why in `saw`, and
 * needs no command, since it claims nothing the harness could re-run.
 *
 * One `cannot_verify` does ask for a run: a hand-over (`hand_over: true`). The
 * seat wrote a command that decides the item and could not run it where it
 * is, since a browser, a container or a simulator does not start in a seat's
 * sandbox. It names the command, and the harness runs it where the gate check
 * runs (`reproduce.ts`). A hand-over with no command hands nothing over, and
 * is refused.
 *
 * Nothing here throws for what it was handed. `parse_report` returns a result
 * whose refusal names the entry at fault, for the caller to record or hand
 * back to the seat.
 */
import { z } from 'zod';

/** A command, as the seat wrote it: something to run, not blank. */
const command_schema = z
  .string({ error: 'a pass or a fail names the command it ran' })
  .refine((command) => command.trim() !== '', 'a command is something to run');

/** What the seat saw, in its own words. */
const saw_schema = z.string({ error: 'say what was seen' }).refine((saw) => saw.trim() !== '', 'say what was seen');

const ITEM_ID = /^[SC][1-9][0-9]*$/;
const FINDING_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** One contract item's result. A `pass` or a `fail` names the command it ran
 * and what it saw; a `cannot_verify` says why, and may name the command it
 * tried. */
const item_result_schema = z.discriminatedUnion('status', [
  z.object({
    item: z.string().regex(ITEM_ID, 'an item id is S or C and a number from 1, like S1'),
    status: z.literal('pass'),
    command: command_schema,
    saw: saw_schema,
  }),
  z.object({
    item: z.string().regex(ITEM_ID, 'an item id is S or C and a number from 1, like S1'),
    status: z.literal('fail'),
    command: command_schema,
    saw: saw_schema,
  }),
  z.object({
    item: z.string().regex(ITEM_ID, 'an item id is S or C and a number from 1, like S1'),
    status: z.literal('cannot_verify'),
    command: command_schema.optional(),
    saw: saw_schema,
    hand_over: z.literal(true).optional(),
  }),
]);

/** Something wrong that no item names: a slug for it, what is wrong, the
 * command that shows it, and what that command showed. */
const finding_schema = z.object({
  slug: z.string().regex(FINDING_SLUG, 'a slug is lower-case words joined by hyphens'),
  text: z.string().refine((text) => text.trim() !== '', 'a finding says what is wrong'),
  command: z
    .string({ error: 'a finding names the command that shows it' })
    .refine((command) => command.trim() !== '', 'a command is something to run'),
  saw: saw_schema,
});

/** The verifier's whole report. A hand-over names the command it hands
 * over. */
const verifier_report_schema = z
  .object({
    results: z.array(item_result_schema),
    findings: z.array(finding_schema).default([]),
  })
  .superRefine((report, ctx) => {
    report.results.forEach((result, index) => {
      if (result.status === 'cannot_verify' && result.hand_over === true && result.command === undefined) {
        ctx.addIssue({ code: 'custom', path: ['results', index, 'command'], message: 'a hand-over names the command to run' });
      }
    });
  });

export type ItemResult = z.infer<typeof item_result_schema>;
export type ItemStatus = ItemResult['status'];
export type Finding = z.infer<typeof finding_schema>;
export type VerifierReport = z.infer<typeof verifier_report_schema>;

/** What a refusable step returns: its value, or the reason it was refused. */
export type VerifierResult<T> = { ok: true; value: T } | { ok: false; reason: string };

/** Where an issue sits, in words: `results[2] (S3)`, `findings[0].command`. */
function issue_place(input: unknown, path: readonly PropertyKey[]): string {
  const [list, index, ...rest] = path;
  let place = path.map(String).join('.');
  if (typeof list === 'string' && typeof index === 'number') {
    const entry = (input as Record<string, unknown[] | undefined> | null)?.[list]?.[index];
    const named = entry as { item?: unknown; slug?: unknown } | undefined;
    const name = typeof named?.item === 'string' ? named.item : typeof named?.slug === 'string' ? named.slug : null;
    place = `${list}[${String(index)}]${name === null ? '' : ` (${name})`}`;
    if (rest.length > 0) place += `.${rest.map(String).join('.')}`;
  }
  return place;
}

/**
 * The seat's report, checked. Refused, naming the first entry at fault, when
 * it isn't the shape above: a `pass` or `fail` with no command, a result or
 * finding that doesn't say what it saw, or an id that isn't an item's.
 */
export function parse_report(input: unknown): VerifierResult<VerifierReport> {
  const checked = verifier_report_schema.safeParse(input);
  if (checked.success) return { ok: true, value: checked.data };
  const issue = checked.error.issues[0];
  if (issue === undefined) return { ok: false, reason: 'not a verifier report' };
  const place = issue_place(input, issue.path);
  return { ok: false, reason: place === '' ? issue.message : `${place}: ${issue.message}` };
}
