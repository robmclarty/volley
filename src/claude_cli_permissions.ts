/**
 * What a `claude_cli` seat may touch. The CLI runs in the build root (its
 * session cwd), and two layers keep its file tools there:
 *
 * - The allowlist names only path rules the CLI matches. It checks file
 *   permissions against `Edit(path)` and `Read(path)` alone (an `Edit` rule
 *   governs the Write tool too; a `Write(path)` or `MultiEdit(path)` rule is
 *   accepted and never matched), and a bare `Write` or `Read` approves every
 *   path on the machine. `/` anchors a rule at the session's working
 *   directory. Reads, searches, and globs inside the working directory need no
 *   rule at all, so `Grep` and `Glob` aren't listed: a bare entry for either
 *   would only reach outside it.
 * - `--settings` turns on the CLI's own blocks, which refuse file tools outside
 *   the working directories in every permission mode, `bypassPermissions`
 *   included, where allow rules decide nothing. The write block needs Claude
 *   Code 2.1.314, the read block 2.1.257; an older CLI ignores the key, which
 *   the dry run warns about.
 *
 * `Bash` stays unconfined: the blocks cover file tools only.
 *
 * Under `--lean-seats`, a read-mostly seat also holds only the tools its job
 * uses (`lean_seat_call`).
 */
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { ResolvedConfig } from './types.js';

/** Whether a seat this run drives runs on the Claude CLI. A critique or a
 * verify has no builder, whatever its provider resolved to. */
export function uses_claude_cli(config: ResolvedConfig): boolean {
  return (
    (config.mode === 'run' && config.builder_provider === 'claude_cli') ||
    config.critic_provider === 'claude_cli'
  );
}

export const BUILDER_ALLOWED_TOOLS = ['Read(/**)', 'Edit(/**)', 'Bash', 'WebFetch'] as const;

/** The critic's list: it reads and never writes. */
export const CRITIC_ALLOWED_TOOLS = ['Read(/**)'] as const;

/** Refused to the critic outright, in every permission mode. */
export const CRITIC_DISALLOWED_TOOLS = 'Write,Edit,MultiEdit,NotebookEdit,Bash';

/** The contract seat's list (keyframes C1): it reads the seed, its session's
 * working directory, and nothing else. Kept apart from the critic's by name,
 * so a change to one seat's list is never a change to the other's by
 * accident. */
export const CONTRACT_ALLOWED_TOOLS = ['Read(/**)'] as const;

/** Refused to the contract seat outright, in every permission mode: every
 * write, and a shell, since nothing is built yet for it to run. */
export const CONTRACT_DISALLOWED_TOOLS = 'Write,Edit,MultiEdit,NotebookEdit,Bash';

/** The review seat's list (keyframes C1): it reads its throwaway copy of the
 * build, its session's working directory, and nothing else. Its own name, as
 * the contract seat's is, so a change to another seat's list never moves it. */
export const REVIEW_ALLOWED_TOOLS = ['Read(/**)'] as const;

/** Refused to the review seat outright, in every permission mode: every
 * write, and a shell, since reproducing a lead is the verifier's job. */
export const REVIEW_DISALLOWED_TOOLS = 'Write,Edit,MultiEdit,NotebookEdit,Bash';

/** The verifier's list: it runs the builder's work in a throwaway copy of the
 * build, its session's working directory, so it holds a shell and may write
 * there. Nothing in this list confines Bash. The seat's engine does: Claude
 * Code's own sandbox, which also carries the two file-tool blocks, so the
 * seat's call passes no `settings_args()` of its own (fascicle refuses a
 * second `--settings` under the sandbox). */
export const VERIFIER_ALLOWED_TOOLS = ['Read(/**)', 'Edit(/**)', 'Bash'] as const;

/**
 * Where corepack keeps the package managers it has fetched, as corepack
 * reads it: `COREPACK_HOME`, else `node/corepack` under `XDG_CACHE_HOME`
 * (or `LOCALAPPDATA` on Windows), else under `~/.cache`. The `pnpm` and
 * `yarn` shims corepack installs read the pinned version from there, so a
 * seat's sandbox that can't read it can't run `pnpm` at all: in the real
 * run real-items-2, the item '`pnpm check` passes' ended `cannot_verify` on
 * `EPERM` opening `~/.cache/node/corepack` while the gate itself was green
 * (D70 (verifier-runs-pnpm)). A relative setting is no path corepack reads
 * the same from every directory, so it falls through as corepack's own
 * reader does not, to the next.
 */
export function corepack_cache(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  const set = (name: string): string | null => {
    const value = env[name];
    return value !== undefined && value !== '' && isAbsolute(value) ? value : null;
  };
  const own = set('COREPACK_HOME');
  if (own !== null) return resolve(own);
  const cache = set('XDG_CACHE_HOME') ?? (platform === 'win32' ? set('LOCALAPPDATA') : null) ?? join(home, '.cache');
  return resolve(cache, 'node', 'corepack');
}

/** `path` and, where it differs, its real path. A path that isn't there has
 * the one spelling. */
function spellings(path: string): string[] {
  const absolute = resolve(path);
  try {
    const real = realpathSync.native(absolute);
    return real === absolute ? [absolute] : [absolute, real];
  } catch {
    return [absolute];
  }
}

/** Whether `path` is `root` or under it, as given. */
function covers(path: string, root: string): boolean {
  const rel = relative(resolve(path), resolve(root));
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

/** The paths outside its working directory a sandboxed `claude_cli` seat's
 * shell may read, the verifier's in its copy and the full run's builder's in
 * the build root: the corepack cache, so a command that starts with the
 * `pnpm` shim runs (D70 (verifier-runs-pnpm)), unless it is or holds the
 * run's state root, which no seat may read (keyframes C12 (hidden-holdout)).
 * A read path inside a denied one opens it again, so the two are compared by
 * every spelling, through a link and as given. A sealed root
 * (`ResolvedConfig.sealed_roots`) is denied as the state root is, and the
 * cache is left off the same way when it is one or holds one. Read only: neither seat writes
 * outside its working directory. No other seat's list changes. */
export function sandbox_read_paths(
  env: Readonly<Record<string, string | undefined>>,
  state_root: string | null,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
  sealed_roots: readonly string[] = [],
): string[] {
  const cache = corepack_cache(env, platform, home);
  const denied = [...(state_root !== null ? [state_root] : []), ...sealed_roots];
  if (denied.length === 0) return [cache];
  const roots = denied.flatMap(spellings);
  const holds = spellings(cache).some((spelled) => roots.some((root) => covers(spelled, root)));
  return holds ? [] : [cache];
}

/**
 * What a sandboxed `claude_cli` seat's session adds to the CLI's environment
 * so `pnpm` and `npm` find no user config, which its commands inherit. The
 * two paths point at nothing: the sandbox refuses every read in the home
 * directory, and `pnpm` stops on an `EPERM` opening its global config
 * (`~/Library/Preferences/pnpm/config.yaml` on macOS, beside its `auth.ini`)
 * and warns on `~/.npmrc`, where a path that isn't there reads as no config.
 * A live verifier session on 2026-11-26 ran `pnpm --version` to exit 1 on
 * the corepack cache, then on the global config, and to `11.1.2` and exit 0
 * with both set and the cache readable (D70 (verifier-runs-pnpm)). It grants
 * no read: the user's own npm and pnpm settings were never a seat's. The
 * verifier's session carries it, and the full run's sandboxed builder's;
 * the names say `verifier` because the verifier had them first.
 */
export const SANDBOX_CONFIG_ENV: Readonly<Record<string, string>> = {
  XDG_CONFIG_HOME: '/var/empty/volley-verifier-config',
  NPM_CONFIG_USERCONFIG: '/var/empty/volley-verifier-npmrc',
};

/** Refused to the verifier outright: the two tools that reach the network
 * from the CLI's own process, where the sandbox doesn't bind them, and
 * notebooks. */
export const VERIFIER_DISALLOWED_TOOLS = 'WebFetch,WebSearch,NotebookEdit';

/** A gate pattern an `Edit(...)` rule can carry: one with no space, comma or
 * parenthesis, which the CLI would read as the rule list's own syntax. One
 * that can't be carried is left out, so the tester can write less, never
 * more. */
function rule_safe(pattern: string): boolean {
  return !/[\s,()]/.test(pattern);
}

/** A `claude_cli` tester's allowlist (move 1's D19): reads anywhere in the
 * build root, and one `Edit` rule per writable gate pattern
 * (`writable_gate_patterns`), anchored at the build root. The tester runs in
 * the CLI's default permission mode, where an edit no rule allows is refused,
 * since `-p` has no one to ask. */
export function tester_allowed_tools(writable: ReadonlyArray<string>): string[] {
  return [
    'Read(/**)',
    ...writable.filter(rule_safe).map((pattern) => `Edit(/${pattern.replace(/^\/+/, '')})`),
  ];
}

/** What a `claude_cli` tester is refused outright: a shell and notebooks, and
 * an edit to the files the gate patterns cover that configure the check rather
 * than test the work (D20). A deny rule wins over the allowlist in every
 * permission mode. */
export const TESTER_DISALLOWED_TOOLS = [
  'Bash',
  'NotebookEdit',
  'Edit(/**/package.json)',
  'Edit(/**/*.config.*)',
  'Edit(/**/.github/**)',
].join(',');

/** A read-mostly `claude_cli` seat: one `--lean-seats` runs in the lean
 * session. The builder is never one (C4). */
export type LeanSeat = 'critic' | 'tester' | 'contract' | 'review';

/** The only tools each lean seat's session holds (`--tools`), which is what
 * its job uses: reads and searches, and for the tester the writes its allow
 * rules confine. No seat gets Bash, and the critic, the contract seat and
 * the review seat get no write tool at all (C1). `--json-schema` still adds the verdict's
 * StructuredOutput on top. */
export const LEAN_SEAT_TOOLS: Readonly<Record<LeanSeat, string>> = {
  critic: 'Read,Grep,Glob',
  tester: 'Read,Grep,Glob,Edit,Write',
  contract: 'Read,Grep,Glob',
  review: 'Read,Grep,Glob',
};

/** No MCP server at all: with `--strict-mcp-config`, the account's claude.ai
 * connectors stay out of the session too, which settings files don't reach. */
const NO_MCP_SERVERS = JSON.stringify({ mcpServers: {} });

/** What the lean session adds to a seat's argv: its exact tools, no MCP
 * servers, and the seat's prompt as the whole system prompt in place of an
 * append to Claude Code's own. Each variadic flag takes one argument and is
 * followed by another flag, and the prompt goes on stdin, so none swallows
 * the next. */
export function lean_session_args(seat: LeanSeat, system: string | undefined): string[] {
  return [
    '--tools',
    LEAN_SEAT_TOOLS[seat],
    '--strict-mcp-config',
    '--mcp-config',
    NO_MCP_SERVERS,
    ...(system !== undefined && system.length > 0 ? ['--system-prompt', system] : []),
  ];
}

/** The part of a seat's call the lean session reshapes. */
type SeatCall = {
  provider: string;
  system?: string;
  provider_options?: Readonly<Record<string, unknown>>;
};

/**
 * A read-mostly seat's call under `--lean-seats` (`lean`). The cache
 * measurement (research/lean-seats-measurement.md) found a `claude_cli`
 * seat's no-op session writing about 18k cache tokens before it works,
 * mostly tool definitions the seat never calls and Claude Code's own system
 * prompt; this session writes about 4k. It changes only the argv: the
 * system prompt leaves `system` (which fascicle sends as
 * `--append-system-prompt`) for `--system-prompt`, and `lean_session_args`
 * follow the seat's own flags. Its allow rules, deny list, `--settings`
 * blocks, schema and setting sources stay as they are.
 *
 * Off, or on any provider but `claude_cli`, the call comes back as it came:
 * a local seat has no such session (P4).
 */
export function lean_seat_call<T extends SeatCall>(
  seat: LeanSeat,
  lean: boolean,
  call: T,
): T | Omit<T, 'system'> {
  if (!lean || call.provider !== 'claude_cli') return call;
  const { system, ...rest } = call;
  const options = call.provider_options ?? {};
  const cli = (options['claude_cli'] ?? {}) as { extra_args?: ReadonlyArray<string> };
  return {
    ...rest,
    provider_options: {
      ...options,
      claude_cli: {
        ...cli,
        extra_args: [...(cli.extra_args ?? []), ...lean_session_args(seat, system)],
      },
    },
  };
}

const PERMISSION_BLOCKS = {
  permissions: {
    blockWritesOutsideWorkingDirectories: true,
    blockReadsOutsideWorkingDirectories: true,
  },
} as const;

/** The CLI flags that turn on `PERMISSION_BLOCKS`. */
export function settings_args(): string[] {
  return ['--settings', JSON.stringify(PERMISSION_BLOCKS)];
}

export type ClaudeVersion = readonly [number, number, number];

export const MIN_CLAUDE_WRITE_BLOCK: ClaudeVersion = [2, 1, 314];

export const MIN_CLAUDE_READ_BLOCK: ClaudeVersion = [2, 1, 257];

/** The version `claude --version` printed (`2.1.316 (Claude Code)`), or null
 * when it printed something else. */
export function parse_claude_version(stdout: string): ClaudeVersion | null {
  const match = /^\s*(\d+)\.(\d+)\.(\d+)\b/.exec(stdout);
  if (match === null) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function version_below(version: ClaudeVersion, min: ClaudeVersion): boolean {
  const [major, minor, patch] = version;
  const [min_major, min_minor, min_patch] = min;
  if (major !== min_major) return major < min_major;
  if (minor !== min_minor) return minor < min_minor;
  return patch < min_patch;
}

export function format_version(version: ClaudeVersion): string {
  return version.join('.');
}

/** The oldest Claude Code whose sandbox holds a seat with a shell: the first
 * that honors every key of the policy fascicle passes it. */
const MIN_CLAUDE_SANDBOX: ClaudeVersion = MIN_CLAUDE_WRITE_BLOCK;

/** What Claude Code's sandbox needs on Linux and WSL2, beside the CLI. */
export const LINUX_SANDBOX_TOOLS: ReadonlyArray<string> = ['bwrap', 'socat'];

/** What is known of the machine a sandboxed `claude_cli` seat would run on. */
export type SandboxFacts = {
  platform: NodeJS.Platform;
  /** The Claude Code version, or null when `claude --version` gave none. */
  version: ClaudeVersion | null;
  /** Which of `LINUX_SANDBOX_TOOLS` are not on the PATH; read on Linux only. */
  missing_tools: ReadonlyArray<string>;
};

/**
 * Why Claude Code's own sandbox can't hold a seat here, or null when it can.
 * A `claude_cli` verifier runs under it and nowhere else, so a reason is a
 * config error before any spend, never a fall back to an unconfined shell
 * (D28 (verifier-claude-sandbox) in
 * `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/`).
 * fascicle makes the same check before the seat's first call; this one says
 * it at config time, in volley's words.
 */
export function claude_sandbox_refusal(facts: SandboxFacts): string | null {
  if (facts.platform === 'win32') {
    return (
      'Claude Code has no sandbox on native Windows, so a claude_cli verifier cannot be held there: ' +
      "run volley under WSL2, or put the verifier on another provider inside volley's sandbox container"
    );
  }
  if (facts.version === null) {
    return (
      'could not read the Claude Code version (`claude --version`), so whether its sandbox can hold ' +
      'a claude_cli verifier is unknown: install Claude Code, or set VOLLEY_CLAUDE_BIN to where it is'
    );
  }
  if (version_below(facts.version, MIN_CLAUDE_SANDBOX)) {
    return (
      `Claude Code ${format_version(facts.version)} is older than ${format_version(MIN_CLAUDE_SANDBOX)}, ` +
      'the first whose sandbox holds a claude_cli verifier: run `claude update`'
    );
  }
  if (facts.platform === 'linux' && facts.missing_tools.length > 0) {
    return (
      `Claude Code's sandbox needs ${facts.missing_tools.join(' and ')} on Linux and WSL2, and ` +
      `${facts.missing_tools.length === 1 ? 'it is' : 'they are'} not on the PATH: install bubblewrap and socat`
    );
  }
  return null;
}
