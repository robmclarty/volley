/**
 * The contract seat's prompts: its system prompt, the `contract.md` preset and
 * a paragraph naming the tools its seat holds, and the prompt of its one call,
 * composed from the goal, the items the caller already has, how many more it
 * may add, and the seed's inventory.
 *
 * The seat writes before anything is built and sees no implementation (D5
 * (contract-from-baseline) in
 * `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/`),
 * so nothing here takes a path of the build: the inventory is the seed's, and
 * its paths are relative to the seed's root.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config_error } from '../types.js';
import type { ContractItem, CriticProvider } from '../types.js';
import type { ToolSet } from '../workspace_tools.js';
import { print_items } from './schema.js';

/** Walk up from this module to the package root (works from src/ under tsx
 * and from dist/ in the published package, which ships src/contract/presets). */
export function contract_presets_dir(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = join(dir, 'src', 'contract', 'presets');
    if (existsSync(candidate)) return candidate;
    const local = join(dir, 'presets');
    if (existsSync(join(local, 'contract.md'))) return local;
    dir = dirname(dir);
  }
  throw config_error('contract presets directory not found');
}

/** The tools a contract seat on `provider` holds, as its system prompt names
 * them: the Claude CLI's own reads, under the seat's permission list,
 * fascicle's under `volley acp`, or volley's. None writes and none runs a
 * command. */
function tools_paragraph(provider: CriticProvider, tool_set: ToolSet): string {
  if (provider === 'claude_cli') {
    return [
      'Read the seed with Read, Grep and Glob. You cannot write or edit a file, and',
      'you cannot run commands.',
    ].join('\n');
  }
  if (tool_set === 'acp') {
    return [
      'You have three tools, every path relative to the seed root:',
      '- read_file, list_files and search read the seed.',
      'You cannot write a file or run commands; no other tools are available to you.',
    ].join('\n');
  }
  return [
    'You have three tools, every path relative to the seed root:',
    '- read_file(path), search_files(pattern, path?, ignore_case?) and',
    '  list_files(path?, contains?) read the seed.',
    'You cannot write a file or run commands; no other tools are available to you.',
  ].join('\n');
}

/** The contract seat's system prompt for a seat on `provider` holding
 * `tool_set`. */
export function resolve_contract_prompt(provider: CriticProvider, tool_set: ToolSet = 'volley'): string {
  const base = readFileSync(join(contract_presets_dir(), 'contract.md'), 'utf8');
  return `${base.trimEnd()}\n\n${tools_paragraph(provider, tool_set)}`;
}

export type ContractPromptInput = {
  /** What the build is for, in the caller's words. */
  goal: string;
  /** The items the caller already has, which pass through as they are. */
  caller: readonly ContractItem[];
  /** How many items the seat may add: the cap less the caller's. */
  room: number;
  /** The seed root's paths and sizes (`workspace_inventory`). */
  inventory: string;
};

/** How many items the seat may add, in words. */
function room_line(room: number): string {
  const items = room === 1 ? '1 item' : `${String(room)} items`;
  return `At most ${items}. That is a limit, not a target: add only what the goal needs.`;
}

export function compose_contract_prompt(input: ContractPromptInput): string {
  const given = input.caller.length === 0 ? 'none' : print_items(input.caller).trimEnd();
  const closing =
    input.caller.length === 0
      ? 'Write the contract items now.'
      : 'Write the items the goal still needs now, or none if the given items cover it.';
  return [
    'GOAL',
    '----',
    input.goal,
    '',
    'ITEMS ALREADY GIVEN',
    '-------------------',
    given,
    '',
    'HOW MANY YOU MAY ADD',
    '--------------------',
    room_line(input.room),
    '',
    'SEED FILE INVENTORY',
    '-------------------',
    input.inventory,
    '',
    closing,
  ].join('\n');
}
