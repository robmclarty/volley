/**
 * The verifier seat's prompts: its system prompt, the `verifier.md` preset and
 * a paragraph naming the tools its seat holds, and the prompt of its one call,
 * composed from the goal, the contract, the inventory of the copy it works
 * in and the tester's files, named as the run's own
 * (`research/specs/volley-spec-v4.md`, part 4).
 *
 * The preset is where the reproduction rule reaches the seat (D27
 * (exit-code-reproduction) and D33 (pass-reproduced) in
 * `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/`):
 * the harness re-runs each command in a clean copy and reads its exit code
 * alone, so a command that leans on the seat's own session, or that only
 * prints, is no evidence. The prober this seat replaces showed defects by
 * commands in prose and approved nothing in 21 of 21 builds
 * (`research/loop-value-finding.md`), which is why the preset asks for a
 * result per item and says a checked `pass` is worth as much as a `fail`.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LeftOut } from '../build_copy.js';
import { print_items } from '../contract/index.js';
import type { OpenLead } from '../ledger.js';
import { config_error } from '../types.js';
import type { ContractItem, CriticProvider } from '../types.js';

/** Walk up from this module to the package root (works from src/ under tsx
 * and from dist/ in the published package, which ships src/verifier/presets). */
export function verifier_presets_dir(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = join(dir, 'src', 'verifier', 'presets');
    if (existsSync(candidate)) return candidate;
    const local = join(dir, 'presets');
    if (existsSync(join(local, 'verifier.md'))) return local;
    dir = dirname(dir);
  }
  throw config_error('verifier presets directory not found');
}

/** The tools a verifier on `provider` holds, as its system prompt names them:
 * the Claude CLI's own, under Claude Code's sandbox, or volley's, rooted at
 * the copy. Either way it has a shell and can write, and only in the copy. */
function tools_paragraph(provider: CriticProvider): string {
  if (provider === 'claude_cli') {
    return [
      'Your tools are Bash, Read, Grep, Glob, Write and Edit, and your working directory is the',
      'root of the copy. Bash runs in a sandbox: it cannot read or write outside the copy and',
      'cannot reach the outside network, and a command that names a path outside the copy is',
      'refused before it runs, `/dev/null` included, so send unwanted output to a file in the',
      'copy. It can bind and reach ports on localhost. A browser, a container or a simulator',
      'does not start in it: a command that launches one waits out its timeout and fails',
      'whatever the build does. Do not run one here; write it, and report `hand_over`.',
    ].join('\n');
  }
  return [
    'You have six tools, every path relative to the root of the copy:',
    '- bash(command) runs a shell command from the root of the copy and returns its exit code,',
    '  stdout and stderr. Each call is a new shell: no directory, variable or background',
    '  process carries over to the next. It is the same `sh -c` the harness re-runs your',
    '  commands with.',
    '- read_file(path), search_files(pattern, path?, ignore_case?) and',
    '  list_files(path?, contains?) read the copy.',
    '- write_file(path, content) and edit_file(path, old_string, new_string) write scratch',
    '  files in the copy. They exist only in your session, so a command you report cannot',
    '  rely on them.',
    'No other tools are available to you.',
  ].join('\n');
}

/** What a `pass` must do to count: run the build's own code. The harness
 * runs each `pass` on a clean copy of the seed too, and one that exits 0
 * there never touched the build and counts as not verified (D58
 * (pass-touches-build)). */
const EXERCISE_PARAGRAPH = [
  'Every command you report must exercise the build: import, call or run the code in the copy',
  'and check what it does. A command that re-implements the behaviour inline, or checks',
  'anything the build does not decide, proves nothing about the build. The harness also runs',
  "each pass's command on a clean copy of the code as it was before the build, and a pass whose",
  'command exits 0 there too is counted as not verified.',
].join('\n');

/** The verifier's system prompt for a seat on `provider`. */
export function resolve_verifier_prompt(provider: CriticProvider): string {
  const base = readFileSync(join(verifier_presets_dir(), 'verifier.md'), 'utf8');
  return `${base.trimEnd()}\n\n${EXERCISE_PARAGRAPH}\n\n${tools_paragraph(provider)}`;
}

export type VerifierPromptInput = {
  /** What the build is for, in the caller's words. */
  goal: string;
  /** The contract's items, each of which gets one result. */
  items: readonly ContractItem[];
  /** The copy's paths and sizes (`workspace_inventory`), relative to its root. */
  inventory: string;
  /** Links the build holds that the copy doesn't, because they lead outside
   * the build or nowhere (`with_build_copy`). */
  left_out: readonly LeftOut[];
  /** The review seat's open leads for this pass, each under the slug a
   * finding for it takes; none, or absent, when no review ran or it raised
   * none. */
  leads?: readonly OpenLead[];
  /** The files the tester wrote before the first build, which the build
   * holds and the builder may not change; none, or absent, when no tester
   * ran, and the prompt is then what it was before there was one. */
  tester_paths?: readonly string[];
  /** Set on a round after the first: the pass is narrow, and its prompt
   * holds only the open items, the open findings and the fix's diff, never
   * the contract's standing items or the copy's inventory. `items` is then
   * the open items alone. */
  narrow?: NarrowInput;
};

/** One open item or finding as a narrow pass is handed it: what it is
 * about, the command on the record for it, if any, and what the harness's
 * regression re-run of that command showed this round. */
export type NarrowOpen = { subject: string; text: string; command: string | null; rerun: string };

/** What a narrow pass is handed beside the open items. */
export type NarrowInput = {
  /** The round, from 2. */
  round: number;
  /** The open items, each by id, in the order `items` gives them. */
  items: readonly NarrowOpen[];
  /** The open findings beyond the contract, by slug. */
  findings: readonly NarrowOpen[];
  /** The diff of each file the fix changed since the last verified round,
   * from the baseline; empty when it changed none or the build has no git. */
  diff: string;
  /** Files the fix put back as the baseline had them. */
  reverted: readonly string[];
};

/** The links the copy lacks, so the seat doesn't take a missing one for the
 * builder's defect. Empty when the copy is whole. */
function left_out_section(left_out: readonly LeftOut[]): string[] {
  if (left_out.length === 0) return [];
  return [
    '',
    'LINKS LEFT OUT OF THE COPY',
    '--------------------------',
    'The build holds these links to places outside it. The copy leaves them out, as does',
    'the copy your commands are re-run in, so a path through one is missing in both:',
    ...left_out.map((link) => `  ${link.path} -> ${link.target}`),
  ];
}

/** The tester's files, by path, as the run's own and not the build's, so an
 * item about which files the build adds or changes isn't failed for them:
 * twice a correct build stopped for a person over a tester's file the
 * builder could not remove (D13 (seats-told-of-tester-files) in
 * `.plumbbob/builds/2026-11-28-runciter-0-5-1-say-what-volley-knows-on-the-wire/`).
 * It excuses only their being there. What one shows when it is run still
 * counts, since a rule that excused a failure these files cause would
 * excuse a suite failing on a real fault. Empty when no tester wrote any. */
function tester_section(paths: readonly string[]): string[] {
  if (paths.length === 0) return [];
  return [
    '',
    "THE RUN'S OWN TESTS",
    '-------------------',
    'Before the first build, a tester inside the harness wrote these files. They are the',
    "run's own and not the build's: the builder did not add them and is not allowed to",
    'change or delete them.',
    ...paths.map((path) => `  ${path}`),
    'An item about which files the build adds or changes is about the files the builder',
    'wrote. Never fail one because a file listed here exists, and write its command so',
    'these paths do not count against the build. Only their being there is set aside.',
    'They are real tests of the build: when an item calls for the test suite, run it',
    'with them in it, and a test listed here that fails on the build is a failure.',
  ];
}

/** The review's leads, for the verifier to reproduce or leave: a lead it
 * shows by running something comes back as a finding under the lead's slug,
 * on a finding's terms, and any other is only recorded. Empty when there are
 * none, so a pass with no lead is composed as before. */
function leads_section(leads: readonly OpenLead[]): string[] {
  if (leads.length === 0) return [];
  return [
    '',
    'REVIEW LEADS',
    '------------',
    'A read-only reviewer read the change and raised these leads. None of them counts for',
    'anything unless you show it by running something. For each lead you can show, report a',
    'finding whose slug is the lead\'s slug exactly, on the same terms as any finding: a',
    'command that exits non-zero while the problem is there and would exit 0 once it is',
    'fixed, and what it showed. For a lead you cannot show that way, report nothing; it is',
    'recorded and sends no work back. Trying the contract items comes first.',
    ...leads.map((lead) => `- ${lead.slug} (${lead.file}:${String(lead.line)}): ${lead.text}`),
  ];
}

function open_lines(open: NarrowOpen): string[] {
  return [
    `- ${open.subject}: ${open.text}`,
    ...(open.command !== null ? [`  recorded command: ${open.command}`] : []),
    `  this round: ${open.rerun}`,
  ];
}

/** A narrow pass's prompt: the goal, the open items and findings with what
 * the harness's re-run of each recorded command showed, the fix's diff, and
 * the copy's left-out links and the round's leads as a wide pass has them.
 * Every item standing at a reproduced `pass` is left out; the harness re-ran
 * its command already. */
function compose_narrow_prompt(input: VerifierPromptInput, narrow: NarrowInput): string {
  const count =
    narrow.items.length === 0
      ? null
      : narrow.items.length === 1
        ? 'the 1 open item'
        : `each of the ${String(narrow.items.length)} open items`;
  const diff = narrow.diff.trim() === '' ? ['(the fix changed no file since the last verified round)'] : [narrow.diff.trimEnd()];
  return [
    'GOAL',
    '----',
    input.goal,
    '',
    `ROUND ${String(narrow.round)}: A NARROW PASS`,
    '-'.repeat(`ROUND ${String(narrow.round)}: A NARROW PASS`.length),
    'An earlier round was verified and sent back. The builder has made a fix, and the harness',
    'has re-run every command on the record in a clean copy. The items whose recorded pass still',
    'holds are left out. Look only at what is open below and at the fix. A recorded command that',
    'now exits 0 was shown to the builder, so try that item another way as well before you report',
    'a pass.',
    '',
    'OPEN ITEMS',
    '----------',
    ...(narrow.items.length === 0 ? ['(none: every item stands)'] : narrow.items.flatMap(open_lines)),
    ...(narrow.findings.length === 0
      ? []
      : [
          '',
          'OPEN FINDINGS',
          '-------------',
          'Findings beyond the contract from an earlier round. For one that still holds, report a',
          "finding whose slug is the finding's slug exactly, on the same terms as any finding.",
          ...narrow.findings.flatMap(open_lines),
        ]),
    '',
    'THE FIX',
    '-------',
    'Each file the builder changed since the last verified round, as its whole diff from the',
    'baseline. Report a finding beyond the contract only for a problem this fix introduced.',
    ...(narrow.reverted.length > 0 ? [`Put back as the baseline had them: ${narrow.reverted.join(', ')}`] : []),
    ...diff,
    ...tester_section(input.tester_paths ?? []),
    ...left_out_section(input.left_out),
    ...leads_section(input.leads ?? []),
    '',
    count === null
      ? 'Report no result: no item is open. Look at each open finding now, and report a finding for each that still holds.'
      : `Try ${count} now, and report one result for each.`,
  ].join('\n');
}

export function compose_verifier_prompt(input: VerifierPromptInput): string {
  if (input.narrow !== undefined) return compose_narrow_prompt(input, input.narrow);
  const count = input.items.length === 1 ? 'the 1 item' : `each of the ${String(input.items.length)} items`;
  return [
    'GOAL',
    '----',
    input.goal,
    '',
    'CONTRACT',
    '--------',
    print_items(input.items).trimEnd(),
    '',
    'BUILD FILE INVENTORY',
    '--------------------',
    input.inventory,
    ...tester_section(input.tester_paths ?? []),
    ...left_out_section(input.left_out),
    ...leads_section(input.leads ?? []),
    '',
    `Try ${count} now, and report one result for each.`,
  ].join('\n');
}
