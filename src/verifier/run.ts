/**
 * The verifier seat: one fresh session with a shell, in a throwaway copy of
 * the build, that runs the product and tries each contract item
 * (`research/specs/volley-spec-v4.md`, part 4). It takes the critic's
 * provider, URL and effort, and the critic's model unless `--verifier-model`
 * names one (D7 (seats-ride-critic) in
 * `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/`),
 * as the contract seat does.
 *
 * The seat never sees the build itself. Its working directory, and the root
 * of every tool it holds, is a copy made for this one session
 * (`../build_copy.ts`) and removed when it ends, so a file it writes is gone
 * with the copy and nothing it does reaches the build (keyframes C1
 * (only-the-builder-changes-the-build)). The step is made inside the copy for
 * that reason: its tools and its engine are bound to a directory that exists
 * only for the session.
 *
 * Its shell is held per provider (keyframes C2 (contained-builder)):
 *
 * - A `claude_cli` seat runs under Claude Code's own sandbox, on an engine
 *   derived for the session (`verifier_sandbox_engine`), with writes limited
 *   to the copy and no network beyond localhost and the LAN hosts
 *   `verifier_network` names (D28 (verifier-claude-sandbox), as D53
 *   (verifier-lan-only) amends it). A sandbox that can't start fails the
 *   call; nothing here falls back to an unconfined shell.
 * - A seat on any other provider gets volley's tools (`./tools.ts`), whose
 *   `bash` runs where volley runs, so it is refused before any spend unless
 *   volley is inside its sandbox container or the operator opted out.
 *
 * The seat reports and the harness decides. The report comes back in a loose
 * form a model can always produce, and `settle_report` makes of it the one
 * `./schema.ts` defines: exactly one result per contract item, in the
 * contract's order, and only findings that carry a command. A result for no
 * item, a second result for one, a `pass` or `fail` with no command and a
 * finding with none are each left out or stood down to `cannot_verify`, and
 * listed with the reason, never silently cut. Whether a command reproduces
 * is the next step's (`./reproduce.ts`), with no model call.
 */
import { join } from 'node:path';
import { z } from 'zod';
import { model_call } from 'fascicle';
import type { Engine, GenerateOptions, GenerateResult, RunContext, Step, StreamChunk, ToolApprovalHandler } from 'fascicle';
import { with_build_copy } from '../build_copy.js';
import type { CommandLaunch, CopyOptions, LeftOut } from '../build_copy.js';
import { SANDBOX_CONFIG_ENV, VERIFIER_ALLOWED_TOOLS, VERIFIER_DISALLOWED_TOOLS } from '../claude_cli_permissions.js';
import { refuse_uncontained_verifier, unguarded_builder } from '../config.js';
import { named_item_id } from '../contract/index.js';
import { command_env, host_run_env, seat_base_url, verifier_network_allowlist, verifier_sandbox_engine } from '../engine.js';
import type { VerifierNetworkInput, VerifierSandboxOptions } from '../engine.js';
import type { OpenLead } from '../ledger.js';
import { prewarm_ollama_model } from '../prewarm.js';
import type { ContractItem, ResolvedConfig } from '../types.js';
import { workspace_inventory } from '../workspace_tools.js';
import { run_mark_env } from '../strays.js';
import { copied_install_env } from '../worktree.js';
import {
  compose_pin_prompt,
  compose_probe_prompt,
  compose_fix_steps_prompt,
  compose_ruling_prompt,
  compose_verifier_prompt,
  resolve_fix_steps_prompt,
  resolve_pinner_prompt,
  resolve_prober_prompt,
  resolve_ruling_prompt,
  resolve_verifier_prompt,
} from './prompt.js';
import type { Disputed, FixDefect } from './prompt.js';
import type { NarrowInput } from './prompt.js';
import { parse_report } from './schema.js';
import type { Finding, ItemResult, VerifierReport, VerifierResult } from './schema.js';
import { verifier_tools } from './tools.js';

/** What the seat answers with. A seat that holds tools isn't
 * constrain-decoded, so every field a model might leave out allows null, and
 * a status is held to its three words and nothing else; `settle_report`
 * holds the rest. `.describe()` comes last so the description stays on the
 * field. */
export const report_schema = z.object({
  results: z
    .array(
      z.object({
        item: z.string().describe("The contract item's id, as the contract gives it: S1, C2."),
        status: z
          .enum(['pass', 'fail', 'cannot_verify', 'hand_over'])
          .describe(
            'pass when your command exited 0 because the item holds; fail when it exited non-zero ' +
              'because the item does not; cannot_verify when no command here could decide it; ' +
              'hand_over when your command decides the item but cannot run in your sandbox (it ' +
              'starts a browser, a container or a simulator), for the harness to run outside it.',
          ),
        command: z
          .string()
          .nullable()
          .describe(
            'One shell command, run with `sh -c` from the root of a fresh copy of the build, that ' +
              'exits 0 exactly when the item holds. Required for pass, fail and hand_over; for ' +
              'cannot_verify, the command you tried, or null.',
          ),
        saw: z
          .string()
          .describe(
            'What the command showed, quoting the output that matters; for cannot_verify, what ' +
              'stopped you.',
          ),
      }),
    )
    .nullable()
    .transform((results) => results ?? [])
    .describe('Exactly one result for each item of the contract.'),
  findings: z
    .array(
      z.object({
        slug: z.string().describe('Two to four lower-case words joined by hyphens, naming the defect.'),
        text: z.string().describe('One line: what is wrong, and what the goal calls for instead.'),
        command: z
          .string()
          .nullable()
          .describe(
            'One shell command, on the same terms as a result, that exits non-zero while the ' +
              'defect is there and would exit 0 once it is fixed. A finding without one is not reported.',
          ),
        saw: z.string().describe('What the command showed, quoting the output that matters.'),
      }),
    )
    .nullable()
    .transform((findings) => findings ?? [])
    .describe('Defects beyond the contract, each shown by a command. Usually empty.'),
});

export type ReportOutput = z.infer<typeof report_schema>;

/** One result as the seat gave it. */
export type ReportedResult = ReportOutput['results'][number];

/** One finding as the seat gave it. */
export type ReportedFinding = ReportOutput['findings'][number];

/** The seat's step budget on a tool-loop provider: building the product,
 * then a few commands an item. Its own constant, so a change to another
 * seat's or fascicle's default can't move it. */
const VERIFIER_MAX_STEPS = 80;

/** The prefix of the seat's private directory, so a leftover says whose it
 * was. */
const COPY_PREFIX = 'volley-verify-';

/** The model the verifier runs: `--verifier-model`, else the critic's. */
export function verifier_model(config: ResolvedConfig): string {
  return config.verifier_model ?? config.critic_model;
}

/** A tool-loop verifier's shell under `volley acp` (D59 (acp-full-run-held)):
 * the handler each `bash` call asks, as a builder's command asks the editor,
 * and the launcher an approved command starts under, the state root out of
 * reach. A person asking takes the container's place, so a verifier with one
 * is not refused uncontained. */
export type VerifierShell = { on_tool_approval: ToolApprovalHandler; confine?: CommandLaunch };

type VerifierStepDeps = {
  /** The engine the seat's call goes through. A `claude_cli` seat's is the
   * one derived for its copy, under the sandbox. */
  engine: Engine;
  config: ResolvedConfig;
  /** The seat's copy of the build: its working directory and its tools'
   * root. Never the build. */
  copy_root: string;
  /** The workspace's `node_modules` when the copy links to it, else null:
   * a `claude_cli` seat's session then tells pnpm not to verify the install
   * (`verifier_copy_env`). */
  linked_modules: string | null;
  /** The whole environment the seat's commands run with on a tool-loop
   * provider: volley's own, less every seat's key, with the same pnpm
   * setting when the copy links to the workspace's install. */
  command_env: Readonly<Record<string, string>>;
  on_chunk: (chunk: StreamChunk) => void;
  /** One `bash` call's limit on a tool-loop provider; the reproduction
   * check's unless a test says. */
  bash_timeout_ms?: number;
  shell?: VerifierShell;
  /** Set for the prober's session (`run_prober`): the same seat with the
   * prober's system prompt and a step id of its own. */
  probe?: true;
};

/** The seat's tool wiring for its provider: the CLI's own tools under the
 * verifier's permission list, or volley's, rooted at the copy. The CLI call
 * carries no `--settings`: the sandbox on its engine is the settings, file
 * blocks included. */
/** What a `claude_cli` seat's session adds to the CLI's environment, which
 * its sandboxed commands inherit. Claude Code's sandbox lets a listed host in
 * only through a proxy it names in `HTTP_PROXY`, and Node's `fetch` reads that
 * only with `NODE_USE_ENV_PROXY=1`, so without it a Node product the seat runs
 * can't reach an allowlisted LAN host, the model server it calls included
 * (D53 (verifier-lan-only)). Outside the sandbox no proxy is named and the
 * setting does nothing.
 *
 * `SANDBOX_CONFIG_ENV` points pnpm's and npm's user configs at nothing, so
 * `pnpm` runs where the sandbox refuses both (D70 (verifier-runs-pnpm)). */
const VERIFIER_SEAT_ENV: Readonly<Record<string, string>> = {
  NODE_USE_ENV_PROXY: '1',
  ...SANDBOX_CONFIG_ENV,
};

/**
 * What the seat's commands need when its copy carries a pnpm install: its
 * `node_modules` is a link to the workspace's (`linked_modules`, non-null),
 * or a copy of the build root's own, and nothing otherwise
 * (`copied_install_env`). pnpm records the project root beside the install,
 * the copy is another path, so `pnpm check` there judges the dependencies
 * stale and runs `pnpm install`, which the sandbox's network block refuses:
 * in a live run on a pnpm workspace the seat's `pnpm check` died on
 * `ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY` while the gate, which has the
 * setting, was green in the worktree, and in a live run through runciter,
 * whose worktree holds a real install, its `pnpm vitest` reached for the
 * network and was denied (D25 (copied-install-not-reverified)). The
 * harness's own re-runs carry the same setting under the same condition
 * (`attempt` in `./reproduce.ts`), so a command the seat ran with it
 * reproduces.
 */
function verifier_copy_env(copy_root: string, linked_modules: string | null): Record<string, string> {
  return copied_install_env(copy_root, linked_modules);
}

/**
 * Where npm keeps its cache for a `claude_cli` seat's session, and its
 * update check turned off. `npm pack`, which a check's `attw --pack` runs,
 * makes `_cacache/tmp` under its cache before it packs anything, and the
 * cache is `~/.npm`, which the sandbox lets the seat neither read nor write:
 * in a live session on a pnpm workspace on 2026-11-26 the seat's `pnpm check`
 * failed its `attw` slot on `Command failed: npm pack` while the gate was
 * green. The cache goes under the copy's own `node_modules/.cache`, where
 * tools keep scratch already and the seat may write, and it is removed with
 * the copy. It starts empty, so nothing the user's cache holds is read. The
 * same session showed npm asking `registry.npmjs.org` whether it is out of
 * date, which the network block refuses and reports to the seat as a
 * violation each time; the question is never asked with the notifier off.
 * Neither setting grants a path or a host.
 *
 * The names are upper case because `pnpm run` drops every lower-case
 * `npm_config_*` variable from a script's environment and keeps the
 * upper-case ones, which npm reads the same: a second live session with the
 * lower-case names ran `npm pack` to exit 0 from the shell and still failed
 * it under `pnpm check`.
 */
function npm_cache_env(copy_root: string): Record<string, string> {
  return {
    NPM_CONFIG_CACHE: join(copy_root, 'node_modules', '.cache', 'npm'),
    NPM_CONFIG_UPDATE_NOTIFIER: 'false',
  };
}

/** Everything a `claude_cli` verifier's session adds to the CLI's
 * environment: `VERIFIER_SEAT_ENV`, npm's cache inside the seat's copy
 * (`copy_root`), and the pnpm setting when the copy links to the
 * workspace's install (`linked_modules`, non-null) or holds one of its own. */
export function verifier_seat_env(copy_root: string, linked_modules: string | null): Record<string, string> {
  return { ...VERIFIER_SEAT_ENV, ...npm_cache_env(copy_root), ...verifier_copy_env(copy_root, linked_modules) };
}

function verifier_tool_options(
  deps: VerifierStepDeps,
): Pick<GenerateOptions<ReportOutput>, 'tools' | 'provider_options' | 'max_steps' | 'tool_error_policy'> {
  if (deps.config.critic_provider === 'claude_cli') {
    return {
      provider_options: {
        claude_cli: {
          allowed_tools: [...VERIFIER_ALLOWED_TOOLS],
          extra_args: ['--disallowedTools', VERIFIER_DISALLOWED_TOOLS],
          // And the run's mark, so the run can stop what the seat's commands
          // leave behind when it ends (`../strays.ts`), with a host's mark on
          // the run beside it (`host_run_env`).
          env: {
            ...verifier_seat_env(deps.copy_root, deps.linked_modules),
            ...run_mark_env(deps.config.run_id),
            ...host_run_env(deps.command_env),
          },
        },
      },
    };
  }
  return {
    tools: verifier_tools(deps.copy_root, {
      env: deps.command_env,
      ...(deps.bash_timeout_ms !== undefined ? { bash_timeout_ms: deps.bash_timeout_ms } : {}),
      ...(deps.shell !== undefined
        ? { shell: { asks: true, ...(deps.shell.confine !== undefined ? { confine: deps.shell.confine } : {}) } }
        : {}),
    }),
    ...(deps.shell !== undefined ? { on_tool_approval: deps.shell.on_tool_approval } : {}),
    max_steps: VERIFIER_MAX_STEPS,
    // A command that fails is what the seat is there to read.
    tool_error_policy: 'feed_back',
  };
}

/** The verifier's model boundary: one session whose content is its report as
 * given, from which a caller records its usage, cost and timing. */
type VerifierStep = Step<string, GenerateResult<ReportOutput>>;

/** The seat's one call: its system prompt, its tools in the copy, the report
 * schema and the critic's effort. */
function make_verifier_step(deps: VerifierStepDeps): VerifierStep {
  const { config } = deps;
  return model_call({
    engine: deps.engine,
    id: deps.probe === true ? 'prober' : 'verifier',
    description: 'model call: one session with a shell in a throwaway copy of the build',
    provider: config.critic_provider,
    model: verifier_model(config),
    system: deps.probe === true ? resolve_prober_prompt(config.critic_provider) : resolve_verifier_prompt(config.critic_provider),
    schema: report_schema,
    on_chunk: deps.on_chunk,
    ...(config.critic_effort !== null ? { effort: config.critic_effort } : {}),
    ...verifier_tool_options(deps),
  });
}

/** Something the harness changed or left out of the seat's report: what it
 * was about (an item's id, `results[2]`, a finding's slug) and why. */
export type SettleNote = { subject: string; reason: string };

/** The seat's report as the harness holds it, and what it changed on the
 * way. */
export type Settled = { report: VerifierReport; notes: SettleNote[] };

/** What a result says it saw when the seat left that blank. */
const NOTHING_SEEN = 'The verifier did not say what it saw.';

/** Text with something in it, trimmed, or null. */
function present(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? '';
  return trimmed === '' ? null : trimmed;
}

/** A slug from what the seat wrote: lower-cased, anything but a letter or a
 * digit turned to a hyphen. */
function slug_of(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** One reported result as an item's result. A `pass` or a `fail` that names
 * no command claims something the harness can't re-run, so it stands as
 * `cannot_verify`, saying what was claimed. */
function settle_result(id: string, reported: ReportedResult, notes: SettleNote[]): ItemResult {
  const command = present(reported.command);
  const saw = present(reported.saw) ?? NOTHING_SEEN;
  if (reported.status === 'cannot_verify') {
    return { item: id, status: 'cannot_verify', ...(command !== null ? { command } : {}), saw };
  }
  // A hand-over is a `cannot_verify` that asks the harness to run its command
  // where the seat's sandbox could not. With no command there is nothing to
  // hand over, and it stands as a plain `cannot_verify`.
  if (reported.status === 'hand_over') {
    if (command !== null) return { item: id, status: 'cannot_verify', command, saw, hand_over: true };
    notes.push({ subject: id, reason: 'handed over no command, so it stands as cannot_verify' });
    return { item: id, status: 'cannot_verify', saw: `The verifier handed the item over and named no command to run. It saw: ${saw}` };
  }
  if (command === null) {
    notes.push({
      subject: id,
      reason: `reported ${reported.status} and named no command, so it stands as cannot_verify`,
    });
    return {
      item: id,
      status: 'cannot_verify',
      saw: `The verifier reported ${reported.status} and named no command that shows it. It saw: ${saw}`,
    };
  }
  return { item: id, status: reported.status, command, saw };
}

/** The reported findings that carry a command, each under a slug of its own.
 * One with no command, with nothing said to be wrong, or with a command an
 * earlier finding already offers is left out and noted. */
function settle_findings(reported: readonly ReportedFinding[], notes: SettleNote[]): Finding[] {
  const findings: Finding[] = [];
  for (const [index, finding] of reported.entries()) {
    const slug = slug_of(finding.slug);
    const subject = slug === '' ? `findings[${String(index)}]` : slug;
    const command = present(finding.command);
    const text = present(finding.text) ?? present(finding.saw);
    if (command === null) {
      notes.push({
        subject,
        reason: 'a finding beyond the contract needs a command that shows it, and it named none, so it was left out',
      });
    } else if (text === null) {
      notes.push({ subject, reason: 'the finding does not say what is wrong, so it was left out' });
    } else if (findings.some((kept) => kept.command === command)) {
      notes.push({ subject, reason: 'an earlier finding already offers the same command, so it was left out' });
    } else {
      const base = slug === '' ? `finding-${String(index + 1)}` : slug;
      const taken = findings.some((kept) => kept.slug === base);
      findings.push({
        slug: taken ? `${base}-${String(index + 1)}` : base,
        text,
        command,
        saw: present(finding.saw) ?? NOTHING_SEEN,
      });
    }
  }
  return findings;
}

/**
 * The seat's report, held to the contract: exactly one result for each item,
 * in the contract's order, and the findings that carry a command.
 *
 * - A result that names no item of the contract is left out.
 * - A second result for an item is left out; the first stands.
 * - An item with no result gets `cannot_verify`, saying so.
 * - A `pass` or a `fail` with no command stands as `cannot_verify`.
 * - A finding with no command is left out.
 *
 * Each is noted with its reason. The report that comes back passes
 * `parse_report`; one that somehow doesn't is a refusal, never a throw.
 */
export function settle_report(items: readonly ContractItem[], reported: ReportOutput): VerifierResult<Settled> {
  const notes: SettleNote[] = [];
  const known: ReadonlySet<string> = new Set(items.map((item) => item.id));
  const by_item = new Map<string, ItemResult>();
  for (const [index, result] of reported.results.entries()) {
    const id = named_item_id(result.item);
    if (id === null || !known.has(id)) {
      notes.push({
        subject: `results[${String(index)}]`,
        reason: `names ${JSON.stringify(result.item)}, which is no item of the contract, so it was left out`,
      });
    } else if (by_item.has(id)) {
      notes.push({ subject: id, reason: 'a second result for the item was left out: an item gets one, the first' });
    } else {
      by_item.set(id, settle_result(id, result, notes));
    }
  }
  const results = items.map((item): ItemResult => {
    const given = by_item.get(item.id);
    if (given !== undefined) return given;
    notes.push({ subject: item.id, reason: 'the verifier gave no result for the item, so it stands as cannot_verify' });
    return { item: item.id, status: 'cannot_verify', saw: 'The verifier gave no result for this item.' };
  });
  const checked = parse_report({ results, findings: settle_findings(reported.findings, notes) });
  if (!checked.ok) return checked;
  return { ok: true, value: { report: checked.value, notes } };
}

/** What a `claude_cli` verifier's network allowlist is read from: the run's
 * URL-taking seats (the builder's only where a builder runs) and the hosts
 * named with `--verifier-allow-host`. */
export function verifier_network(config: ResolvedConfig): VerifierNetworkInput {
  return {
    seats: [
      ...(config.mode === 'run' ? [{ provider: config.builder_provider, url: config.builder_url }] : []),
      { provider: config.critic_provider, url: config.critic_url },
    ],
    allow_hosts: config.verifier_allow_hosts ?? [],
  };
}

export type VerifierDeps = Omit<CopyOptions, 'prefix'> & {
  /** The run's engine for the critic's provider. A `claude_cli` seat's own
   * engine is derived from it for the session and disposed after. */
  engine: Engine;
  config: ResolvedConfig;
  on_chunk: (chunk: StreamChunk) => void;
  /** volley's own environment: where it runs, its auth mode, its seat URLs.
   * The seat's commands get it less every seat's key. `process.env` unless a
   * caller or a test says otherwise. */
  env?: Record<string, string | undefined>;
  /** Derives a `claude_cli` seat's sandboxed engine; `verifier_sandbox_engine`
   * unless a test stands in for it. */
  sandbox_engine?: (engine: Engine, options: VerifierSandboxOptions) => Engine;
  /** One `bash` call's limit on a tool-loop provider; the reproduction
   * check's unless a test says. */
  bash_timeout_ms?: number;
  /** Under `volley acp`, how a tool-loop seat's commands ask and start. */
  shell?: VerifierShell;
};

export type VerifierInput = {
  /** What the build is for, in the caller's words. */
  goal: string;
  /** The contract's items, each of which gets one result. */
  items: readonly ContractItem[];
  /** The review seat's open leads, for this pass to reproduce or leave;
   * absent on a pass no review preceded. */
  leads?: readonly OpenLead[];
  /** The files the tester wrote before the first build, for the prompt to
   * name as the run's own; absent when no tester ran. */
  tester_paths?: readonly string[];
  /** Set on a round after the first, whose pass is narrow: `items` is then
   * the open items alone (`compose_verifier_prompt`). */
  narrow?: NarrowInput;
};

/** What the seat's session came to: its report as the harness holds it, what
 * the harness changed in it, and the call's result, for the caller to record
 * its usage, cost and timing. */
export type VerifierOutcome = Settled & { result: GenerateResult<ReportOutput> };

/** What a session's prompt is composed from once its copy exists: the
 * copy's inventory and the links it leaves out. */
type CopyFacts = { inventory: string; left_out: readonly LeftOut[] };

/**
 * One session of the seat over a throwaway copy of `deps.build_root`: the
 * copy, a `claude_cli` seat's sandboxed engine derived for it and disposed
 * after, the step, and the call with the prompt `compose` makes from the
 * copy. The verifier's pass and the prober's share it, so both are held the
 * same way (keyframes C1 (only-the-builder-changes-the-build), C2
 * (contained-builder)).
 */
async function seat_session(
  deps: VerifierDeps,
  env: Record<string, string | undefined>,
  ctx: RunContext,
  probe: boolean,
  compose: (copy: CopyFacts) => string,
): Promise<Awaited<ReturnType<typeof with_build_copy<GenerateResult<ReportOutput>>>>> {
  return seat_session_of(deps, env, ctx, (step_deps) => make_verifier_step({ ...step_deps, ...(probe ? { probe: true as const } : {}) }), compose);
}

/** `seat_session` for any call of the seat: `make` builds the step from the
 * session's wiring, so the ruling call, whose answer has another shape,
 * runs in the same copy under the same shell. */
async function seat_session_of<T>(
  deps: VerifierDeps,
  env: Record<string, string | undefined>,
  ctx: RunContext,
  make: (step_deps: VerifierStepDeps) => Step<string, GenerateResult<T>>,
  compose: (copy: CopyFacts) => string,
) {
  const { config } = deps;
  const provider = config.critic_provider;
  return with_build_copy(
    {
      build_root: deps.build_root,
      linked_modules: deps.linked_modules,
      keep_out: deps.keep_out,
      prefix: COPY_PREFIX,
      ...(deps.temp_root !== undefined ? { temp_root: deps.temp_root } : {}),
    },
    async (copy) => {
      const derive = deps.sandbox_engine ?? verifier_sandbox_engine;
      const sandboxed =
        provider === 'claude_cli'
          ? derive(deps.engine, {
              copy_root: copy.root,
              linked_modules: deps.linked_modules,
              network_allowlist: verifier_network_allowlist(verifier_network(config), env),
              env,
              // The corepack cache it may read is never the state root (D70 (verifier-runs-pnpm)).
              state_root: config.state_dir,
              ...(config.sealed_roots !== undefined ? { sealed_roots: config.sealed_roots } : {}),
            })
          : null;
      try {
        const seat = make({
          engine: sandboxed ?? deps.engine,
          config,
          copy_root: copy.root,
          linked_modules: deps.linked_modules,
          command_env: command_env(env, verifier_copy_env(copy.root, deps.linked_modules)),
          on_chunk: deps.on_chunk,
          ...(deps.bash_timeout_ms !== undefined ? { bash_timeout_ms: deps.bash_timeout_ms } : {}),
          ...(deps.shell !== undefined ? { shell: deps.shell } : {}),
        });
        return await ctx.call(seat, compose({ inventory: workspace_inventory(copy.root), left_out: copy.left_out }));
      } finally {
        await sandboxed?.dispose();
      }
    },
  );
}

/**
 * Run the verifier's session over a throwaway copy of `deps.build_root` and
 * settle its report against the contract. Refused, with no model call, when
 * the contract holds no item or the copy can't be made; a seat that can't be
 * contained is a config error, thrown before the copy is made
 * (`refuse_uncontained_verifier`). A failure of the call itself propagates
 * as the engine threw it, for the caller to report as its own phase, after
 * the copy and the session's engine are gone.
 */
export async function run_verifier(
  deps: VerifierDeps,
  input: VerifierInput,
  ctx: RunContext,
): Promise<VerifierResult<VerifierOutcome>> {
  const { config } = deps;
  const env = deps.env ?? process.env;
  const provider = config.critic_provider;
  // A narrow pass may hold open findings and no item; a wide one needs one.
  if (input.items.length === 0 && (input.narrow?.findings.length ?? 0) === 0) {
    return { ok: false, reason: 'the contract holds no item, so there is nothing to verify' };
  }
  refuse_uncontained_verifier(
    provider,
    deps.shell !== undefined ||
      !unguarded_builder({ allow_unsandboxed_builder: config.allow_unsandboxed_builder }, env),
  );
  // The cold-load guard every Ollama seat takes, on the critic's server.
  if (provider === 'ollama') {
    await prewarm_ollama_model(seat_base_url('ollama', config.critic_url, env), verifier_model(config), ctx.abort);
  }
  const ran = await seat_session(deps, env, ctx, false, (copy) =>
    compose_verifier_prompt({
      goal: input.goal,
      items: input.items,
      ...copy,
      ...(input.leads !== undefined ? { leads: input.leads } : {}),
      ...(input.tester_paths !== undefined ? { tester_paths: input.tester_paths } : {}),
      ...(input.narrow !== undefined ? { narrow: input.narrow } : {}),
    }),
  );
  if (!ran.ok) return { ok: false, reason: `the verifier's copy was refused: ${ran.reason}` };
  const settled = settle_report(input.items, ran.value.content);
  if (!settled.ok) return settled;
  return { ok: true, value: { ...settled.value, result: ran.value } };
}

/** The verifier's findings and the prober's as one list, the verifier's
 * first. A probed finding whose command the list already holds is left out,
 * and one whose slug is taken gets `-probe` after it, so every finding the
 * harness re-runs has a slug and a command of its own. */
export function join_findings<T extends { slug: string; command: string }>(own: readonly T[], probed: readonly T[]): T[] {
  const joined = [...own];
  for (const finding of probed) {
    if (joined.some((kept) => kept.command === finding.command)) continue;
    const taken = (slug: string): boolean => joined.some((kept) => kept.slug === slug);
    const slug = taken(finding.slug) ? `${finding.slug}-probe` : finding.slug;
    joined.push(taken(slug) ? { ...finding, slug: `${slug}-${String(joined.length + 1)}` } : { ...finding, slug });
  }
  return joined;
}

/** What every call of the seat does before its copy is made: the guard that
 * refuses a seat it can't contain, before any spend, and the cold-load guard
 * every Ollama seat takes, on the critic's server. */
async function seat_ready(deps: VerifierDeps, env: Record<string, string | undefined>, ctx: RunContext): Promise<void> {
  const { config } = deps;
  refuse_uncontained_verifier(
    config.critic_provider,
    deps.shell !== undefined ||
      !unguarded_builder({ allow_unsandboxed_builder: config.allow_unsandboxed_builder }, env),
  );
  if (config.critic_provider === 'ollama') {
    await prewarm_ollama_model(seat_base_url('ollama', config.critic_url, env), verifier_model(config), ctx.abort);
  }
}

export type ProbeInput = Pick<VerifierInput, 'goal' | 'tester_paths'>;

/** What the prober's session came to: the findings that carry a command,
 * what the harness left out of them, and the call's result. */
export type ProbeOutcome = { findings: Finding[]; notes: SettleNote[]; result: GenerateResult<ReportOutput> };

/**
 * Run the prober's session (`--probe`): the verifier's seat, in a throwaway
 * copy of its own, told to break the build against the goal's own words and
 * never shown the contract. Only its findings are kept, each with a command
 * (`settle_findings`); a result it reports for an item is another seat's
 * business and is dropped with a note. Whether a finding's command
 * reproduces is the harness's to say (`./reproduce.ts`), as for any finding.
 * Held as `run_verifier` is, and a failure of the call propagates the same
 * way.
 */
export async function run_prober(
  deps: VerifierDeps,
  input: ProbeInput,
  ctx: RunContext,
): Promise<VerifierResult<ProbeOutcome>> {
  const env = deps.env ?? process.env;
  await seat_ready(deps, env, ctx);
  const ran = await seat_session(deps, env, ctx, true, (copy) =>
    compose_probe_prompt({
      goal: input.goal,
      ...copy,
      ...(input.tester_paths !== undefined ? { tester_paths: input.tester_paths } : {}),
    }),
  );
  if (!ran.ok) return { ok: false, reason: `the prober's copy was refused: ${ran.reason}` };
  const notes: SettleNote[] = [];
  if (ran.value.content.results.length > 0) {
    notes.push({
      subject: 'results',
      reason: `the prober reported ${String(ran.value.content.results.length)} result(s) for contract items, which are the verifier's, so they were left out`,
    });
  }
  return { ok: true, value: { findings: settle_findings(ran.value.content.findings, notes), notes, result: ran.value } };
}

/**
 * One call of the seat that is neither the verifier's pass nor the prober's:
 * the same seat, model, effort, tools and copy, held the same way, with a
 * system prompt and an answer of its own.
 */
async function seat_call<S extends z.ZodType>(
  deps: VerifierDeps,
  ctx: RunContext,
  call: { id: string; description: string; system: string; schema: S },
  compose: (copy: CopyFacts) => string,
) {
  const { config } = deps;
  const env = deps.env ?? process.env;
  await seat_ready(deps, env, ctx);
  return seat_session_of<z.infer<S>>(
    deps,
    env,
    ctx,
    (step_deps) =>
      model_call({
        engine: step_deps.engine,
        id: call.id,
        description: call.description,
        provider: config.critic_provider,
        model: verifier_model(config),
        system: call.system,
        schema: call.schema,
        on_chunk: step_deps.on_chunk,
        ...(config.critic_effort !== null ? { effort: config.critic_effort } : {}),
        ...(verifier_tool_options(step_deps) as Pick<GenerateOptions<z.infer<S>>, 'tools' | 'provider_options' | 'max_steps' | 'tool_error_policy'>),
      }) as Step<string, GenerateResult<z.infer<S>>>,
    compose,
  );
}

/** What the ruling call answers with, loose as the seat's report is. */
const ruling_schema = z.object({
  rulings: z
    .array(
      z.object({
        slug: z.string().describe("The finding's slug, exactly as it is listed."),
        ruling: z
          .enum(['stands', 'rewrite', 'withdraw'])
          .describe(
            'stands when the goal is still broken; rewrite when the recorded command is wrong for this build and you ' +
              'give a new one; withdraw when the goal does not call for what the finding asked.',
          ),
        reason: z
          .string()
          .describe('What the build does now and what the goal calls for, in words the builder can act on without the command.'),
        command: z
          .string()
          .nullable()
          .describe('For rewrite, the new command, which exits 0 exactly when the goal\'s sentence holds; otherwise null.'),
      }),
    )
    .nullable()
    .transform((rulings) => rulings ?? [])
    .describe('Exactly one ruling for each disputed finding.'),
});

export type RulingOutput = z.infer<typeof ruling_schema>;

/** One ruling as the harness holds it: `rewrite` always carries a command. */
export type Ruling =
  | { slug: string; ruling: 'stands' | 'withdraw'; reason: string }
  | { slug: string; ruling: 'rewrite'; reason: string; command: string };

/** What the seat said when it gave no reason. */
const NO_REASON = 'The prober gave no reason.';

/**
 * The seat's rulings, held to the disputed findings: one for each, in their
 * order. A ruling for a slug that isn't disputed and a second ruling for one
 * are left out; a `rewrite` that names no command, and a finding the seat
 * gave no ruling for, stand as `stands`, since the recorded command is then
 * the only check there is. Each is noted.
 */
function settle_rulings(disputed: readonly string[], reported: RulingOutput): { rulings: Ruling[]; notes: SettleNote[] } {
  const notes: SettleNote[] = [];
  const known = new Set(disputed);
  const given = new Map<string, Ruling>();
  for (const entry of reported.rulings) {
    const slug = entry.slug.trim();
    const reason = present(entry.reason) ?? NO_REASON;
    const command = present(entry.command);
    if (!known.has(slug)) {
      notes.push({ subject: slug === '' ? 'rulings' : slug, reason: 'is no disputed finding, so its ruling was left out' });
    } else if (given.has(slug)) {
      notes.push({ subject: slug, reason: 'a second ruling for the finding was left out: a finding gets one, the first' });
    } else if (entry.ruling === 'rewrite' && command === null) {
      notes.push({ subject: slug, reason: 'was ruled rewrite with no new command, so the recorded command stands' });
      given.set(slug, { slug, ruling: 'stands', reason });
    } else if (entry.ruling === 'rewrite' && command !== null) {
      given.set(slug, { slug, ruling: 'rewrite', reason, command });
    } else {
      given.set(slug, { slug, ruling: entry.ruling === 'withdraw' ? 'withdraw' : 'stands', reason });
    }
  }
  const rulings = disputed.map((slug): Ruling => {
    const ruling = given.get(slug);
    if (ruling !== undefined) return ruling;
    notes.push({ subject: slug, reason: 'got no ruling, so the recorded command stands' });
    return { slug, ruling: 'stands', reason: 'The prober gave no ruling on this finding.' };
  });
  return { rulings, notes };
}

export type RulingInput = { goal: string; disputed: readonly Disputed[]; diff: string };

/** What the ruling call came to: one ruling per disputed finding, what the
 * harness changed in them, and the call's result. */
export type RulingOutcome = { rulings: Ruling[]; notes: SettleNote[]; result: GenerateResult<RulingOutput> };

/**
 * The ruling call (`--probe`): one fresh session of the verifier's seat in a
 * throwaway copy of the fixed build, handed each prober finding whose
 * recorded command still fails after a fix, and asked whether the defect
 * stands, the command was wrong for this build, or the finding was. It adds
 * no finding. Held as `run_verifier` is, and a failure of the call
 * propagates the same way.
 */
export async function run_ruling(
  deps: VerifierDeps,
  input: RulingInput,
  ctx: RunContext,
): Promise<VerifierResult<RulingOutcome>> {
  const ran = await seat_call(
    deps,
    ctx,
    {
      id: 'ruling',
      description: 'model call: one session with a shell in a throwaway copy of the fixed build, ruling on the disputed findings',
      system: resolve_ruling_prompt(deps.config.critic_provider),
      schema: ruling_schema,
    },
    (copy) => compose_ruling_prompt({ goal: input.goal, disputed: input.disputed, diff: input.diff, left_out: copy.left_out }),
  );
  if (!ran.ok) return { ok: false, reason: `the ruling call's copy was refused: ${ran.reason}` };
  const settled = settle_rulings(input.disputed.map((finding) => finding.slug), ran.value.content);
  return { ok: true, value: { ...settled, result: ran.value } };
}

/** What the fix-steps call answers with. */
const fix_steps_schema = z.object({
  steps: z
    .array(z.string())
    .nullable()
    .transform((steps) => steps ?? [])
    .describe('The steps of the fix, in order: each one session\'s work, written to stand alone.'),
  left_out: z
    .array(z.object({ subject: z.string(), reason: z.string() }))
    .nullable()
    .transform((left_out) => left_out ?? [])
    .describe('Each defect listed that is not one, with why. Empty otherwise.'),
});

export type FixStepsInput = { goal: string; brief: string | null; done: readonly string[]; defects: readonly FixDefect[] };

/** What the fix-steps call came to: the steps as the seat wrote them, the
 * defects it said were not defects, and the call's result. */
export type FixStepsOutcome = {
  steps: string[];
  left_out: Array<{ subject: string; reason: string }>;
  result: GenerateResult<z.infer<typeof fix_steps_schema>>;
};

/**
 * The fix-steps call (`--steps`): one session of the verifier's seat in a
 * throwaway copy of the build as it stands, handed the defects the harness
 * confirmed and asked to lay the fix out as steps for the builder. The seat
 * is the larger model and the builder the smaller: left with a defect in
 * words, a qwen3.8 builder read the code for four hours and edited nothing,
 * where the same builder handed steps reached a green gate in 13 minutes.
 * Held as `run_verifier` is, and a failure of the call propagates the same
 * way.
 */
export async function run_fix_steps(
  deps: VerifierDeps,
  input: FixStepsInput,
  ctx: RunContext,
): Promise<VerifierResult<FixStepsOutcome>> {
  const ran = await seat_call(
    deps,
    ctx,
    {
      id: 'fix_steps',
      description: 'model call: one session with a shell in a throwaway copy of the build, laying the fix for the confirmed defects out as steps',
      system: resolve_fix_steps_prompt(deps.config.critic_provider),
      schema: fix_steps_schema,
    },
    (copy) => compose_fix_steps_prompt({ ...input, left_out: copy.left_out }),
  );
  if (!ran.ok) return { ok: false, reason: `the fix-steps call's copy was refused: ${ran.reason}` };
  return { ok: true, value: { steps: ran.value.content.steps, left_out: ran.value.content.left_out, result: ran.value } };
}

/** What the pinner answers with, loose as the seat's report is. */
const pins_schema = z.object({
  guards: z
    .array(
      z.object({
        slug: z.string().describe('Two to four lower-case words joined by hyphens, naming what is pinned.'),
        text: z.string().describe('One line: what must still hold after the build, in words a builder can act on without the command.'),
        command: z
          .string()
          .nullable()
          .describe('One shell command, run with `sh -c` from the root of a clean copy, that exits 0 exactly when the behaviour is as it is today.'),
        saw: z.string().describe('What the command showed on the code as it is now.'),
      }),
    )
    .nullable()
    .transform((guards) => guards ?? [])
    .describe('The pins, each with a command that exits 0 on the code as it is now.'),
});

type PinsOutput = z.infer<typeof pins_schema>;

/** One pin as the seat gave it and the harness kept it: a finding's shape,
 * since it is a slug, a line, a command and what the command showed. */
export type Pin = Finding;

export type PinInput = { goal: string; constraints: readonly string[]; own: boolean };

/** What the pinner's session came to: the pins that carry a command, what
 * the harness left out, and the call's result. Whether a pin's command
 * exits 0 on the seed is the harness's to say. */
export type PinOutcome = { pins: Pin[]; notes: SettleNote[]; result: GenerateResult<PinsOutput> };

/**
 * Run the pinner's session (`--lean` with `--pin` or `--items`): the
 * verifier's seat, in a throwaway copy of the code before any build, writing
 * a check for each behaviour the build must leave as it is. Held as
 * `run_verifier` is, and a failure of the call propagates the same way.
 */
export async function run_pinner(deps: VerifierDeps, input: PinInput, ctx: RunContext): Promise<VerifierResult<PinOutcome>> {
  const ran = await seat_call(
    deps,
    ctx,
    {
      id: 'pinner',
      description: 'model call: one session with a shell in a throwaway copy of the code before any build, pinning what must not change',
      system: resolve_pinner_prompt(deps.config.critic_provider),
      schema: pins_schema,
    },
    (copy) => compose_pin_prompt({ goal: input.goal, constraints: input.constraints, own: input.own, ...copy }),
  );
  if (!ran.ok) return { ok: false, reason: `the pinner's copy was refused: ${ran.reason}` };
  const notes: SettleNote[] = [];
  return { ok: true, value: { pins: settle_findings(ran.value.content.guards, notes), notes, result: ran.value } };
}
