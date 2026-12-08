/**
 * The contract seat: one fresh session, before anything is built, that reads
 * the goal and the seed and drafts the items the build will be judged against
 * (`research/specs/volley-spec-v4.md`, part 1). It takes the critic's
 * provider, URL and effort, and the critic's model unless `--contract-model`
 * names one (D7 (seats-ride-critic) in
 * `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/`),
 * as the tester does.
 *
 * It sees no implementation (D5 (contract-from-baseline)). Its seed is a
 * directory the caller names: for a change already made, a throwaway checkout
 * of the baseline (`with_seed_checkout`), which holds that commit's files and
 * no git history, so no later commit can be read out of it. Its prompt is
 * composed from the goal, the caller's items and the seed's inventory alone,
 * and no path of the build is passed to anything here.
 *
 * Confinement is per provider, as the critic's is, and it only reads
 * (keyframes C1 (only-the-builder-changes-the-build)). A `claude_cli` seat
 * runs under its own permission list (`CONTRACT_ALLOWED_TOOLS`,
 * `CONTRACT_DISALLOWED_TOOLS`) in the session directory of the engine it is
 * handed, so the caller builds that engine on the seed; every other seat gets
 * volley's read tools, rooted at the seed.
 *
 * The seat drafts and the harness decides. The caller's items pass through as
 * they are and come first; the seat gives no ids, so a drafted item can never
 * take a caller's; and a drafted item that restates a caller's slug, repeats
 * another's, can't be an item, or falls past the cap is left out and listed
 * with its reason (D20 (cap-twelve)): refused by name, never silently cut.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { model_call } from 'fascicle';
import type { Engine, GenerateOptions, GenerateResult, RunContext, Step, StreamChunk, Tool } from 'fascicle';
import { with_private_dir } from '../build_copy.js';
import type { CopyOutcome } from '../build_copy.js';
import {
  CONTRACT_ALLOWED_TOOLS,
  CONTRACT_DISALLOWED_TOOLS,
  lean_seat_call,
  settings_args,
} from '../claude_cli_permissions.js';
import { git_env, seat_base_url } from '../engine.js';
import { prewarm_ollama_model } from '../prewarm.js';
import type { Contract, ContractItem, ContractItemKind, ResolvedConfig } from '../types.js';
import { read_only_tools, workspace_inventory } from '../workspace_tools.js';
import type { ToolSet } from '../workspace_tools.js';
import { compose_contract_prompt, resolve_contract_prompt } from './prompt.js';
import { compose_contract, CONTRACT_CAP, contract_item_schema } from './schema.js';
import type { ContractResult } from './schema.js';

/** What the seat answers with: the items it would add, with no ids, since the
 * harness numbers them. A seat that holds tools isn't constrain-decoded, so
 * the list allows null and reads it as empty, as the critic's fields do;
 * `.describe()` comes last so the description stays on the field. */
export const draft_schema = z.object({
  items: z
    .array(
      z.object({
        kind: z
          .enum(['S', 'C'])
          .describe(
            'S for a scenario, something the finished work does that the seed does not; ' +
              'C for a constraint, something that holds on the seed and must still hold.',
          ),
        slug: z
          .string()
          .describe('Two to four lower-case words joined by hyphens, naming the outcome.'),
        text: z
          .string()
          .describe(
            'One line: an outcome someone could observe by running something, naming what ' +
              'is run and what is seen.',
          ),
      }),
    )
    .nullable()
    .transform((items) => items ?? [])
    .describe(
      'The items to add to the contract, most important first. Empty when the items ' +
        'already given cover the goal.',
    ),
  brief: z
    .string()
    .nullable()
    .optional()
    .describe(
      "Only when your instructions ask for a builder's brief: the brief, in markdown, under the " +
        'headings they name. Otherwise null.',
    ),
  steps: z
    .array(z.string())
    .nullable()
    .optional()
    .describe('Only when your instructions ask for the build as steps: the steps, in order. Otherwise null.'),
});

export type DraftOutput = z.infer<typeof draft_schema>;

/** One item as the seat drafted it. */
export type DraftedItem = DraftOutput['items'][number];

/** The seat's step budget on a tool-loop provider: reading the seed, then the
 * items. Its own constant, so a change to another seat's or fascicle's
 * default can't move it. */
const CONTRACT_MAX_STEPS = 30;

/**
 * What the contract seat is told under `--spec`: this run has no verifier
 * trying items, and it writes a brief as well. The seat is the larger model,
 * the builder may be a smaller one, and the brief is where the first lays
 * the work out for the second. The caller's own words still reach the
 * builder whole, above the brief, and the prober reads only those: a brief
 * that narrows the goal must not become the goal.
 */
const SPEC_PARAGRAPH = [
  "THIS RUN: A SPEC AND A BUILDER'S BRIEF",
  '',
  'In this run no verifier tries your items one at a time. A tester turns each item into a test',
  'that fails on the seed, some of them kept where the builder cannot see them, and the build is',
  "accepted when they pass. Afterwards a prober attacks the build against the caller's own words,",
  'not yours. So write each item as an outcome a test can check, and leave nothing the goal states',
  'without an item.',
  '',
  'Also write `brief`: instructions for the builder, who may be a smaller model than you and',
  "will follow them closely. The builder is shown the caller's goal in full above your brief, so",
  'do not restate it and never contradict it; where the two differ, the goal wins, and say so.',
  'Write the brief in markdown under exactly these headings, in this order:',
  '',
  '- `## What to build`: two or three sentences, in plain words.',
  '- `## Where it goes`: the files to add or change, by path, and for each what goes in it. Name',
  '  the existing functions, types and conventions in the seed to build on, by path.',
  '- `## Steps`: a numbered list, each step small enough to do and check before the next, in an',
  '  order that keeps the project compiling.',
  '- `## Rules that are easy to miss`: each requirement of the goal a hurried reader would drop:',
  '  exact formats, boundaries, what must never happen, what must not change. One line each.',
  '- `## How to check your work`: the commands to run, and what each should show.',
  '',
  'Be concrete: paths, names and values from the seed and the goal, never advice. Leave out',
  'anything the builder does not need in order to act.',
].join('\n');

/** The most steps a stepped build takes, and the longest a step runs to: a
 * step is one session's work in a few sentences, and each one costs a round. */
export const STEPS_MAX = 8;

/** The most steps the fix-steps call adds at once, and to a run in all:
 * a run whose fixes keep failing stops being laid out and goes on in
 * ordinary rounds, which the round budget ends. */
export const FIX_STEPS_MAX = 3;
export const FIX_STEPS_TOTAL = 6;
/** The seat is asked to keep a step under STEP_ASKED_CHARS. STEP_MAX_CHARS
 * is only a backstop: at 1,200 it silently cut 9 of 19 steps in the shinbun
 * thread-fix runs mid-sentence (one ended "do not import Effe"). */
const STEP_ASKED_CHARS = 1500;
export const STEP_MAX_CHARS = 4000;
const STEP_CUT_NOTE = ' [the harness cut this step here: it ran long]';

/**
 * What the contract seat is told as well under `--steps`: the builder does
 * the work a session a step and remembers nothing between them, so each step
 * has to stand alone. The harness tells each session what the ones before it
 * did, and runs the check after each, so a step need not leave the check
 * green: the tester's tests fail until the last of them.
 */
const STEPS_PARAGRAPH = [
  'THIS RUN: THE BUILD AS STEPS',
  '',
  'The builder is a small model that works best in short sessions. It will do this build one step',
  'a session, and each session starts fresh: it is shown the goal, your brief, its one step, and a',
  'short record the harness keeps of the steps before it. It remembers nothing else.',
  '',
  `Also return \`steps\`: between 2 and ${String(STEPS_MAX)} steps, in the order to do them. Write each step so`,
  'that a session with no memory of the others can do it:',
  '',
  '- say what to change and where, by path, function and type name, and what the result must do;',
  '- make it one coherent piece of work that can be checked when it is done: a function and its unit',
  '  tests, not half of a function;',
  '- order the steps so each builds on the ones before, and the project compiles after every one;',
  "- do not ask for the whole check to pass before the last step: the tester's tests are written",
  '  against the finished work and fail until then. Name the narrower command that should pass after',
  '  the step;',
  '- make the last step: run the whole check, and fix what it reports;',
  `- keep each step under ${String(STEP_ASKED_CHARS)} characters.`,
  '',
  'Fewer, larger steps are better than many small ones: each step costs a whole session. A change',
  'that is one piece of work is two steps: make it, then run the whole check and fix what it reports.',
  'Keep `## Steps` in the brief as a one-line-a-step outline of the same steps.',
].join('\n');

/** The steps as the seat returned them, each trimmed, the empty ones dropped
 * and no more than the cap kept. A step past the backstop is cut and says so,
 * so the builder knows it holds part of a step. */
export function kept_steps(steps: readonly string[] | null | undefined): string[] {
  return (steps ?? [])
    .map((step) => step.trim())
    .map((step) => (step.length > STEP_MAX_CHARS ? step.slice(0, STEP_MAX_CHARS) + STEP_CUT_NOTE : step))
    .filter((step) => step !== '')
    .slice(0, STEPS_MAX);
}

/** The model the contract seat runs: `--contract-model`, else the critic's. */
export function contract_model(config: ResolvedConfig): string {
  return config.contract_model ?? config.critic_model;
}

export type ContractDeps = {
  /** The engine the seat's call goes through. A `claude_cli` seat reads in
   * this engine's session directory, so the caller builds it on the seed. */
  engine: Engine;
  config: ResolvedConfig;
  /** The directory the seat reads: the workspace before the build, or a
   * checkout of the baseline. Never the build. */
  seed_root: string;
  on_chunk: (chunk: StreamChunk) => void;
  /** Tools in place of volley's reads, as the critic takes them. A
   * `claude_cli` seat reads through the CLI's own and never takes these. */
  tools?: ReadonlyArray<Tool>;
  /** Which set `tools` is, so the system prompt names what the seat holds;
   * absent, volley's own. */
  tool_set?: ToolSet;
};

/** The seat's tool wiring for its provider: the CLI's read-only list, or
 * volley's read tools rooted at the seed. */
function contract_tool_options(
  deps: Pick<ContractDeps, 'config' | 'seed_root' | 'tools'>,
): Pick<GenerateOptions<DraftOutput>, 'tools' | 'provider_options' | 'max_steps' | 'tool_error_policy'> {
  if (deps.config.critic_provider === 'claude_cli') {
    return {
      provider_options: {
        claude_cli: {
          allowed_tools: [...CONTRACT_ALLOWED_TOOLS],
          extra_args: ['--disallowedTools', CONTRACT_DISALLOWED_TOOLS, ...settings_args()],
        },
      },
    };
  }
  return {
    tools: deps.tools === undefined ? read_only_tools(deps.seed_root) : [...deps.tools],
    max_steps: CONTRACT_MAX_STEPS,
    // A read that misses is the seat's to route around, not the run's end.
    tool_error_policy: 'feed_back',
  };
}

/** The contract seat's model boundary: one session whose content is the
 * validated draft, from which a caller records its usage, cost and timing. */
export type ContractStep = Step<string, GenerateResult<DraftOutput>>;

/** The seat's one call: its system prompt, its reads, the draft schema and
 * the critic's effort, in the lean session under `--lean-seats`. */
export function make_contract_step(deps: ContractDeps): ContractStep {
  const { config } = deps;
  return model_call(
    lean_seat_call('contract', config.lean_seats, {
      engine: deps.engine,
      id: 'contract',
      description: 'model call drafting contract items from the goal and the seed',
      provider: config.critic_provider,
      model: contract_model(config),
      system: `${resolve_contract_prompt(config.critic_provider, deps.tool_set)}${config.spec ? `\n\n${SPEC_PARAGRAPH}` : ''}${config.steps ? `\n\n${STEPS_PARAGRAPH}` : ''}`,
      schema: draft_schema,
      on_chunk: deps.on_chunk,
      ...(config.critic_effort !== null ? { effort: config.critic_effort } : {}),
      ...contract_tool_options(deps),
    }),
  );
}

/** A drafted item left out of the contract, and why. */
export type LeftOutDraft = { item: DraftedItem; reason: string };

/** The drafted items that enter the contract, numbered, and the ones that
 * don't. */
export type Numbered = { items: ContractItem[]; left_out: LeftOutDraft[] };

/** A slug from what the seat wrote: lower-cased, anything but a letter or a
 * digit turned to a hyphen. A model that writes `Exit Code` or `exit_code`
 * meant `exit-code`. */
function slug_of(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** The highest number among `items` of `kind`, or 0. */
function highest(items: readonly ContractItem[], kind: ContractItemKind): number {
  return Math.max(0, ...items.filter((item) => item.kind === kind).map((item) => Number(item.id.slice(1))));
}

/**
 * The drafted items as contract items, in the seat's order, each numbered
 * after the caller's highest of its kind and marked as the seat's, with its
 * text folded onto one line. One is left out, with the reason, when it can't
 * be an item, takes a slug the caller or an earlier draft already has (it
 * restates what is there), or comes after `room` items have been kept.
 */
export function number_drafted(
  caller: readonly ContractItem[],
  drafted: readonly DraftedItem[],
  room: number,
): Numbered {
  const items: ContractItem[] = [];
  const left_out: LeftOutDraft[] = [];
  const caller_slugs = new Set(caller.map((item) => item.slug));
  const next: Record<ContractItemKind, number> = {
    S: highest(caller, 'S') + 1,
    C: highest(caller, 'C') + 1,
  };
  for (const draft of drafted) {
    const slug = slug_of(draft.slug);
    const candidate: ContractItem = {
      id: `${draft.kind}${String(next[draft.kind])}`,
      kind: draft.kind,
      slug,
      text: draft.text.replace(/\s+/g, ' ').trim(),
      source: 'contract',
    };
    const checked = contract_item_schema.safeParse(candidate);
    if (!checked.success) {
      left_out.push({ item: draft, reason: checked.error.issues[0]?.message ?? 'not a valid item' });
    } else if (caller_slugs.has(slug)) {
      left_out.push({ item: draft, reason: `restates the caller's item (${slug})` });
    } else if (items.some((kept) => kept.slug === slug)) {
      left_out.push({ item: draft, reason: `repeats the drafted item (${slug})` });
    } else if (items.length >= room) {
      left_out.push({ item: draft, reason: `past the cap: the contract had room for ${String(room)} more` });
    } else {
      items.push(checked.data);
      next[draft.kind] += 1;
    }
  }
  return { items, left_out };
}

export type ContractInput = {
  /** What the build is for, in the caller's words. */
  goal: string;
  /** The items the caller already has (a plumbbob step's proof, runciter's
   * criteria, a `keyframes context` slice); none when it has none. */
  caller: readonly ContractItem[];
  /** The most items the contract holds; `CONTRACT_CAP` unless the caller
   * says otherwise. */
  cap?: number;
};

/** What the seat's session came to: the contract, the drafted items left out
 * of it, and the call's result, for the caller to record its usage, cost and
 * timing. The result is null when no call was made: the caller's items
 * already filled the contract, so there was no gap to fill. */
export type ContractOutcome = {
  contract: Contract;
  left_out: LeftOutDraft[];
  result: GenerateResult<DraftOutput> | null;
};

/** The prompt of the seat's call, from the goal, the caller's items, the
 * room left under the cap and the seed as it stands. */
export function contract_prompt(seed_root: string, input: ContractInput): string {
  return compose_contract_prompt({
    goal: input.goal,
    caller: input.caller,
    room: (input.cap ?? CONTRACT_CAP) - input.caller.length,
    inventory: workspace_inventory(seed_root),
  });
}

/**
 * Run the contract seat's session and compose the contract: the caller's
 * items first, as they are, then what the seat drafted for the gaps. Refused,
 * with no model call, when the caller's own items can't make a contract (more
 * than the cap, or two with one id); refused after the call when the contract
 * would hold no item at all, since there would be nothing to verify. A
 * failure of the call itself propagates as the engine threw it, for the
 * caller to report as its own phase.
 */
export async function run_contract(
  contract: ContractStep,
  deps: Pick<ContractDeps, 'config' | 'seed_root'>,
  input: ContractInput,
  ctx: RunContext,
): Promise<ContractResult<ContractOutcome>> {
  const { config } = deps;
  const cap = input.cap ?? CONTRACT_CAP;
  const given = compose_contract(input.caller, [], cap);
  if (!given.ok) return given;
  const room = cap - input.caller.length;
  if (room === 0) {
    return { ok: true, value: { contract: given.value.contract, left_out: [], result: null } };
  }
  // The cold-load guard every Ollama seat takes, on the critic's server.
  if (config.critic_provider === 'ollama') {
    await prewarm_ollama_model(
      seat_base_url('ollama', config.critic_url, process.env),
      contract_model(config),
      ctx.abort,
    );
  }
  const result = await ctx.call(contract, contract_prompt(deps.seed_root, input));
  const numbered = number_drafted(input.caller, result.content.items, room);
  const composed = compose_contract(input.caller, numbered.items, cap);
  if (!composed.ok) return composed;
  if (composed.value.contract.items.length === 0) {
    const dropped = numbered.left_out.length;
    return {
      ok: false,
      reason:
        'the contract seat drafted no item that could be kept and the caller gave none' +
        (dropped > 0 ? ` (${String(dropped)} left out, the first: ${numbered.left_out[0]?.reason ?? ''})` : ''),
    };
  }
  const brief = result.content.brief?.trim() ?? '';
  const steps = deps.config.steps ? kept_steps(result.content.steps) : [];
  return {
    ok: true,
    value: {
      contract: {
        ...composed.value.contract,
        ...(brief === '' ? {} : { brief }),
        ...(steps.length === 0 ? {} : { steps }),
      },
      left_out: numbered.left_out,
      result,
    },
  };
}

/** The prefix of a seed checkout's private directory. */
const SEED_PREFIX = 'volley-seed-';

/** The name of the checkout inside its private directory. */
const SEED_NAME = 'seed';

export type SeedCheckoutOptions = {
  /** The repository the baseline is a commit of. Never written: the checkout
   * goes through an index of its own, so the workspace's index, HEAD and
   * files stay as they are. */
  workspace: string;
  /** The commit to check out, already resolved (`resolve_baseline`). */
  baseline: string;
  /** Where the checkout must not be, as well as the workspace: the build
   * root and the run's state directory. */
  keep_out?: string[];
  /** Where the private directory is made; the OS's temporary directory unless
   * a test says otherwise. */
  temp_root?: string;
};

/** Run git in the workspace with volley's own environment, less every seat's
 * key, and `extra`. */
function git(workspace: string, args: string[], extra: Record<string, string>): { ok: boolean; detail: string } {
  const result = spawnSync('git', args, {
    cwd: workspace,
    env: git_env(process.env, extra),
    encoding: 'utf8',
  });
  if (result.error !== undefined) return { ok: false, detail: result.error.message };
  return { ok: result.status === 0, detail: (result.stderr ?? '').trim() };
}

/**
 * Run `body` over a throwaway checkout of `baseline`: that commit's tracked
 * files in a private temporary directory (mode 0700), with no `.git`, so the
 * seat that reads it finds the seed and none of the history after it. The
 * directory is removed when the body ends, however it ends, and when the
 * process exits mid-body. A directory that can't be made, would sit inside
 * the workspace or a `keep_out` root, or a checkout git refuses, is a refusal
 * in words that finish "the seed checkout was refused: ", and the body never
 * runs. What the body throws propagates, after the checkout is gone.
 */
export async function with_seed_checkout<T>(
  options: SeedCheckoutOptions,
  body: (seed_root: string) => Promise<T>,
): Promise<CopyOutcome<T>> {
  return with_private_dir(
    {
      keep_out: [options.workspace, ...(options.keep_out ?? [])],
      prefix: SEED_PREFIX,
      ...(options.temp_root !== undefined ? { temp_root: options.temp_root } : {}),
    },
    async (scratch) => {
      const seed_root = join(scratch, SEED_NAME);
      mkdirSync(seed_root);
      // An index of the checkout's own: the commit's tree is read into it and
      // written out from it, and the workspace's index is never opened.
      const own_index = { GIT_INDEX_FILE: join(scratch, 'index') };
      const read = git(options.workspace, ['read-tree', '--end-of-options', options.baseline], own_index);
      if (!read.ok) {
        return { ok: false, reason: `git could not read ${options.baseline}: ${read.detail}` };
      }
      const written = git(options.workspace, ['checkout-index', '--all', `--prefix=${seed_root}/`], own_index);
      if (!written.ok) {
        return { ok: false, reason: `git could not check out ${options.baseline}: ${written.detail}` };
      }
      return { ok: true, value: await body(seed_root) };
    },
  );
}
