/**
 * The verifier seat's prompts: its system prompt, the `verifier.md` preset and
 * a paragraph naming the tools its seat holds, and the prompt of its one call,
 * composed from the goal, the contract and the inventory of the copy it works
 * in (`research/specs/volley-spec-v4.md`, part 4).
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
      'copy. It can bind and reach ports on localhost.',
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

/** The verifier's system prompt for a seat on `provider`. */
export function resolve_verifier_prompt(provider: CriticProvider): string {
  const base = readFileSync(join(verifier_presets_dir(), 'verifier.md'), 'utf8');
  return `${base.trimEnd()}\n\n${tools_paragraph(provider)}`;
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

export function compose_verifier_prompt(input: VerifierPromptInput): string {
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
    ...left_out_section(input.left_out),
    ...leads_section(input.leads ?? []),
    '',
    `Try ${count} now, and report one result for each.`,
  ].join('\n');
}
