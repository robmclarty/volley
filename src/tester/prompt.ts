/**
 * The tester's prompts. The tester is the red-first one of `--verify always`
 * (`research/specs/volley-spec-v4.md`, part 2), with the `red_first.md`
 * preset and the contract as its input; the old tester's `tester.md`, which
 * wrote from the criteria, went with `--tester` (D22
 * (retire-tester-prefilter)). On V1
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

/** Walk up from this module to the package root (works from src/ under tsx
 * and from dist/ in the published package, which ships src/tester/presets). */
export function tester_presets_dir(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = join(dir, 'src', 'tester', 'presets');
    if (existsSync(candidate)) return candidate;
    const local = join(dir, 'presets');
    if (existsSync(join(local, 'red_first.md'))) return local;
    dir = dirname(dir);
  }
  throw config_error('tester presets directory not found');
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
