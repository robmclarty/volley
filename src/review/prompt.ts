/**
 * The review seat's prompts: its system prompt, the `review.md` preset and a
 * paragraph naming the tools its seat holds, and the prompt of its one call,
 * composed from the goal, the contract's items and the change's diff.
 *
 * The seat only reads, so every tools paragraph says it can neither write nor
 * run a command (keyframes C1 (only-the-builder-changes-the-build)). The
 * diff is the change as the run measured it from its baseline; the seat's
 * leads are held to the lines it adds (`./schema.ts`).
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { print_items } from '../contract/index.js';
import { config_error } from '../types.js';
import type { ContractItem, CriticProvider } from '../types.js';
import type { ToolSet } from '../workspace_tools.js';

/** Walk up from this module to the package root (works from src/ under tsx
 * and from dist/ in the published package, which ships src/review/presets). */
function review_presets_dir(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = join(dir, 'src', 'review', 'presets');
    if (existsSync(candidate)) return candidate;
    const local = join(dir, 'presets');
    if (existsSync(join(local, 'review.md'))) return local;
    dir = dirname(dir);
  }
  throw config_error('review presets directory not found');
}

/** The tools a review seat on `provider` holds, as its system prompt names
 * them. None writes and none runs a command. */
function tools_paragraph(provider: CriticProvider, tool_set: ToolSet): string {
  if (provider === 'claude_cli') {
    return [
      'Read the copy with Read, Grep and Glob. You cannot write or edit a file, and',
      'you cannot run commands.',
    ].join('\n');
  }
  if (tool_set === 'acp') {
    return [
      'You have three tools, every path relative to the root of the copy:',
      '- read_file, list_files and search read it.',
      'You cannot write a file or run commands; no other tools are available to you.',
    ].join('\n');
  }
  return [
    'You have three tools, every path relative to the root of the copy:',
    '- read_file(path), search_files(pattern, path?, ignore_case?) and',
    '  list_files(path?, contains?) read it.',
    'You cannot write a file or run commands; no other tools are available to you.',
  ].join('\n');
}

/** The review seat's system prompt for a seat on `provider` holding
 * `tool_set`. */
export function resolve_review_prompt(provider: CriticProvider, tool_set: ToolSet = 'volley'): string {
  const base = readFileSync(join(review_presets_dir(), 'review.md'), 'utf8');
  return `${base.trimEnd()}\n\n${tools_paragraph(provider, tool_set)}`;
}

export type ReviewPromptInput = {
  /** What the build is for, in the caller's words. */
  goal: string;
  /** The contract's items, which the verifier already tries by running. */
  items: readonly ContractItem[];
  /** The change, as a unified diff from the run's baseline. */
  diff: string;
};

/** How much of the diff the prompt carries; the seat reads the copy for the
 * rest. */
export const REVIEW_DIFF_MAX_CHARS = 60_000;

export function compose_review_prompt(input: ReviewPromptInput): string {
  const diff =
    input.diff.length <= REVIEW_DIFF_MAX_CHARS
      ? input.diff.trimEnd()
      : `${input.diff.slice(0, REVIEW_DIFF_MAX_CHARS)}\n… (the diff was cut at ${String(REVIEW_DIFF_MAX_CHARS)} characters; read the files in the copy for the rest)`;
  return [
    'GOAL',
    '----',
    input.goal,
    '',
    'CONTRACT',
    '--------',
    input.items.length === 0 ? 'none' : print_items(input.items).trimEnd(),
    '',
    'THE CHANGE',
    '----------',
    diff.length === 0 ? '(the change is empty)' : diff,
    '',
    'Report the leads now, each on a line the change adds, or none.',
  ].join('\n');
}
