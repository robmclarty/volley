/**
 * The tester's prompts: its system prompt, the `tester.md` preset and a line
 * naming the tools its seat holds, and the prompt of its one call, composed
 * from the criteria, where it may write, the check that will run its test, and
 * the workspace inventory.
 *
 * The tester writes from the criteria rather than the task (move 1's Frame): a
 * critic can be argued with about prose criteria, a test can't, so the test
 * is the criteria made executable. The inventory saves its first turns on
 * finding where the tests live.
 *
 * Under `--verify always` the tester is the red-first one
 * (`research/specs/volley-spec-v4.md`, part 2), with a preset and a prompt of
 * its own: `red_first.md`, and the contract in place of the criteria. On V1
 * no tester wrote a test that a defective build would fail
 * (`research/detection-by-kind-plan.md`), so that preset is about a test
 * being specific to its item and decided by a command the harness runs. Its
 * prompt is composed from the contract and the seed alone, and takes nothing
 * a builder made: no check output, no feedback, no path of a build.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { print_items } from '../contract/index.js';
import { config_error } from '../types.js';
import type { ContractItem, CriticProvider } from '../types.js';
import type { ToolSet } from '../workspace_tools.js';

/** Walk up from this module to the package root (works from src/ under tsx
 * and from dist/ in the published package, which ships src/tester/presets). */
export function tester_presets_dir(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = join(dir, 'src', 'tester', 'presets');
    if (existsSync(candidate)) return candidate;
    const local = join(dir, 'presets');
    if (existsSync(join(local, 'tester.md'))) return local;
    dir = dirname(dir);
  }
  throw config_error('tester presets directory not found');
}

/** The tools a tester on `provider` holds, as its system prompt names them:
 * the Claude CLI's own, under the tester's permission list, fascicle's under
 * `volley acp`, whose writes ask the person in the editor first, or
 * volley's. */
function tools_paragraph(provider: CriticProvider, tool_set: ToolSet): string {
  if (provider === 'claude_cli') {
    return [
      'Read the workspace with Read, Grep and Glob. Write and Edit work only on the',
      'paths your prompt lists as writable, and are refused anywhere else. You',
      'cannot run commands.',
    ].join('\n');
  }
  if (tool_set === 'acp') {
    return [
      'You have five tools, every path relative to the workspace root:',
      '- read_file, list_files and search read the workspace.',
      '- write_file(path, content) and edit_file(path, old_text, new_text) write',
      '  only the paths your prompt lists as writable; anywhere else they refuse,',
      '  naming why. The person in the editor may be asked before each write, and',
      '  a write they decline is not made.',
      'You cannot run commands; no other tools are available to you.',
    ].join('\n');
  }
  return [
    'You have five tools, every path workspace-relative:',
    '- read_file(path), search_files(pattern, path?, ignore_case?) and',
    '  list_files(path?, contains?) read the workspace.',
    '- write_file(path, content) and edit_file(path, old_str, new_str) write',
    '  only the paths your prompt lists as writable; anywhere else they refuse,',
    '  naming why.',
    'You cannot run commands; no other tools are available to you.',
  ].join('\n');
}

/** The tester's system prompt for a seat on `provider` holding `tool_set`. */
export function resolve_tester_prompt(provider: CriticProvider, tool_set: ToolSet = 'volley'): string {
  const base = readFileSync(join(tester_presets_dir(), 'tester.md'), 'utf8');
  return `${base.trimEnd()}\n\n${tools_paragraph(provider, tool_set)}`;
}

export type TesterPromptInput = {
  criteria: string;
  /** The gate patterns the tester may write under (`writable_gate_patterns`). */
  writable: ReadonlyArray<string>;
  /** The check that runs after the tester, as configured (`auto`, a command). */
  check: string;
  /** The build root's paths and sizes (`workspace_inventory`). */
  inventory: string;
};

export function compose_tester_prompt(input: TesterPromptInput): string {
  const check = input.check === 'auto' ? 'checkride, found by --check auto' : `\`${input.check}\``;
  return [
    'ACCEPTANCE CRITERIA',
    '-------------------',
    input.criteria,
    '',
    'WHERE YOU MAY WRITE',
    '-------------------',
    'Paths matching these patterns, except package.json, *.config.* files and',
    'anything under .github/:',
    ...input.writable.map((pattern) => `  ${pattern}`),
    '',
    'THE CHECK',
    '---------',
    `${check} runs once you finish. It must fail then, on your test.`,
    '',
    'WORKSPACE FILE INVENTORY',
    '------------------------',
    input.inventory,
    '',
    'Write the failing test now.',
  ].join('\n');
}

/** The tools a red-first tester on `provider` holds, as its system prompt
 * names them: the Claude CLI's own, under the tester's permission list, or
 * volley's, rooted at its copy of the seed. */
function red_first_tools_paragraph(provider: CriticProvider): string {
  if (provider === 'claude_cli') {
    return [
      'Your working directory is the root of a throwaway copy of the seed. Read it with',
      'Read, Grep and Glob. Write and Edit work only on the paths your prompt lists as',
      'writable, and are refused anywhere else. You cannot run commands.',
    ].join('\n');
  }
  return [
    'You have five tools, every path relative to the root of a throwaway copy of the seed:',
    '- read_file(path), search_files(pattern, path?, ignore_case?) and',
    '  list_files(path?, contains?) read the seed.',
    '- write_file(path, content) and edit_file(path, old_str, new_str) write only new',
    '  files under the paths your prompt lists as writable; anywhere else, and on a file',
    '  the seed already has, they refuse, naming why.',
    'You cannot run commands; no other tools are available to you.',
  ].join('\n');
}

/** The red-first tester's system prompt for a seat on `provider`. */
export function resolve_red_first_prompt(provider: CriticProvider): string {
  const base = readFileSync(join(tester_presets_dir(), 'red_first.md'), 'utf8');
  return `${base.trimEnd()}\n\n${red_first_tools_paragraph(provider)}`;
}

/** What the red-first tester's prompt is made of. It has no field for
 * anything a builder made, by design: the tester sees the contract and the
 * seed. */
export type RedFirstPromptInput = {
  /** The contract's items, each of which gets a test or a place on the
   * untested list. */
  items: readonly ContractItem[];
  /** The gate patterns the tester may write under (`writable_gate_patterns`). */
  writable: ReadonlyArray<string>;
  /** The seed's paths and sizes (`workspace_inventory`), relative to its root. */
  inventory: string;
};

export function compose_red_first_prompt(input: RedFirstPromptInput): string {
  const count = input.items.length === 1 ? 'the 1 item' : `each of the ${String(input.items.length)} items`;
  return [
    'CONTRACT',
    '--------',
    print_items(input.items).trimEnd(),
    '',
    'WHERE YOU MAY WRITE',
    '-------------------',
    'New files whose paths match these patterns, except package.json, *.config.* files',
    'and anything under .github/:',
    ...input.writable.map((pattern) => `  ${pattern}`),
    '',
    'SEED FILE INVENTORY',
    '-------------------',
    input.inventory,
    '',
    `Write one test for ${count} now, or list it as untested.`,
  ].join('\n');
}
