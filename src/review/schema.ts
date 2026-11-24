/**
 * The review seat's answer and the harness's hold on it: what a lead is, and
 * which leads survive. Review reads the diff for what running can't see (an
 * unrequested feature, an out-of-scope file, a constraint broken in
 * structure), and its findings are leads, never verdicts
 * (`research/specs/volley-spec-v4.md`, part 5): a reviewer asked to find
 * problems always finds something, and an LLM's own rating of its findings is
 * close to noise, so nothing here ranks or approves.
 *
 * Its scope is what the change introduced. Each lead names a file and a line,
 * and the harness keeps it only when the change's patch added that line
 * (`introduced_lines`); a lead on a line the change didn't write, or on a file
 * it didn't touch, is dropped with the reason, whatever the seat says of it.
 */
import { z } from 'zod';

/** What the seat answers with. A seat that holds tools isn't
 * constrain-decoded, so the list allows null and reads it as empty, as the
 * critic's fields do; `.describe()` comes last so the description stays on
 * the field. */
export const review_schema = z.object({
  leads: z
    .array(
      z.object({
        file: z.string().describe("The file's path from the root of the workspace, as the diff names it."),
        line: z
          .number()
          .int()
          .describe("The line's number in the changed file, on a line the diff adds (a + line)."),
        slug: z.string().describe('Two to four lower-case words joined by hyphens, naming the concern.'),
        text: z
          .string()
          .describe('One line: what the change does there that the goal or a contract item rules out.'),
      }),
    )
    .nullable()
    .transform((leads) => leads ?? [])
    .describe('Leads on lines the change added, most important first. Usually empty.'),
});

export type ReviewOutput = z.infer<typeof review_schema>;

/** One lead as the seat gave it. */
export type Lead = ReviewOutput['leads'][number];

/** A lead the harness dropped, and why. */
export type DroppedLead = { lead: Lead; reason: string };

/** The lines a patch added, by file: each file's path in the changed tree,
 * and the numbers of its `+` lines there. A deleted file has none. */
export type IntroducedLines = ReadonlyMap<string, ReadonlySet<number>>;

/** A diff header's path, less git's `a/` or `b/` prefix and any quoting;
 * null for `/dev/null`. */
function header_path(raw: string): string | null {
  const text = raw.trim().replace(/\t.*$/, '');
  if (text === '/dev/null') return null;
  const unquoted = text.startsWith('"') && text.endsWith('"') ? text.slice(1, -1) : text;
  return unquoted.replace(/^[ab]\//, '');
}

/**
 * Read a unified diff, as git writes one, into the lines it added: for each
 * file it changes, the line numbers in the new tree of every `+` line, counted
 * from each hunk's `+start`. A file the diff deletes adds no line; a binary
 * file adds none that a lead could name.
 */
export function introduced_lines(patch: string): IntroducedLines {
  const added = new Map<string, Set<number>>();
  let file: string | null = null;
  let line = 0;
  let in_hunk = false;
  for (const text of patch.split('\n')) {
    if (text.startsWith('diff --git ')) {
      file = null;
      in_hunk = false;
      continue;
    }
    if (!in_hunk && text.startsWith('+++ ')) {
      file = header_path(text.slice(4));
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk !== null) {
      line = Number(hunk[1]);
      in_hunk = true;
      continue;
    }
    if (!in_hunk || file === null) continue;
    if (text.startsWith('+')) {
      const lines = added.get(file) ?? new Set<number>();
      lines.add(line);
      added.set(file, lines);
      line += 1;
    } else if (text.startsWith(' ')) {
      line += 1;
    }
    // A `-` line and `\ No newline at end of file` move nothing in the new tree.
  }
  return added;
}

/** The leads the harness keeps, each on a line the change added, and the
 * ones it drops, with why. A lead repeated at the same file and line, for
 * the same slug, is kept once. */
export function keep_introduced(
  leads: readonly Lead[],
  introduced: IntroducedLines,
): { kept: Lead[]; dropped: DroppedLead[] } {
  const kept: Lead[] = [];
  const dropped: DroppedLead[] = [];
  const seen = new Set<string>();
  for (const lead of leads) {
    const file = lead.file.replace(/^\.\//, '');
    const lines = introduced.get(file);
    if (lines === undefined) {
      dropped.push({ lead, reason: `the change adds no line to ${file}` });
      continue;
    }
    if (!lines.has(lead.line)) {
      dropped.push({ lead, reason: `line ${String(lead.line)} of ${file} is not a line the change added` });
      continue;
    }
    const key = `${file}:${String(lead.line)}:${lead.slug}`;
    if (seen.has(key)) {
      dropped.push({ lead, reason: 'it repeats a lead already kept' });
      continue;
    }
    seen.add(key);
    kept.push({ ...lead, file });
  }
  return { kept, dropped };
}
