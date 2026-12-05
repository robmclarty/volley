/**
 * The ONLY module that calls fascicle's `create_engine`. Every
 * other module receives an `Engine`-shaped value, which keeps the engine
 * mockable in tests and confines provider knowledge to one seam.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { isIP } from 'node:net';
import { create_engine } from 'fascicle';
import { Agent, setGlobalDispatcher } from 'undici';
import type { Engine, ProviderConfigMap, PricingTable } from 'fascicle';
import { sandbox_read_paths } from './claude_cli_permissions.js';
import { config_error } from './types.js';
import type { BuilderProvider, CriticProvider, ResolvedConfig } from './types.js';

export type { Engine } from 'fascicle';

/** LM Studio's OpenAI-compatible server and Ollama's server-root defaults.
 * The Ollama URL is the server root, NOT `…/api`: `ai-sdk-ollama` appends
 * `/api/...` itself, so a base URL ending in `/api` requests `/api/api/chat`
 * and 404s. */
export const DEFAULT_OLLAMA_URL = 'http://localhost:11434';
export const DEFAULT_LMSTUDIO_URL = 'http://localhost:1234/v1';
/** OpenRouter's API root, the one fascicle's openrouter adapter defaults to. */
export const DEFAULT_OPENROUTER_URL = 'https://openrouter.ai/api/v1';

/** The variable an `openrouter` seat's API key is read from. */
const OPENROUTER_KEY_VAR = 'OPENROUTER_API_KEY';

/** The variable a `claude_cli` seat's API key is read from, which the Claude
 * CLI also reads on its own. */
const ANTHROPIC_KEY_VAR = 'ANTHROPIC_API_KEY';

/** Every variable a seat reads a credential from. Every process volley starts
 * runs without them (the check, the builder's commands, and volley's own git
 * and checkride calls, which run hooks and filters the builder can write), so
 * nothing the builder writes can read the keys its seats spend. */
export const SEAT_CREDENTIAL_VARS: ReadonlyArray<string> = [OPENROUTER_KEY_VAR, ANTHROPIC_KEY_VAR];

/** The variables a host that starts volley marks its run's processes with.
 * runciter gives the run it starts `RUNCITER_RUN_ID` and, once the run has
 * ended, stops every process that still carries it. A browser a test runner
 * launches leaves its parent's process group, so that variable is the only
 * way the host finds it. */
export const HOST_RUN_VARS: ReadonlyArray<string> = ['RUNCITER_RUN_ID'];

/** The host's marks, for a `claude_cli` seat that runs commands. Outside
 * `oauth` fascicle starts the CLI with a handful of standard variables and
 * what the call adds, so without this nothing a seat's command starts carries
 * the mark: in two live runs through runciter the tester's and the verifier's
 * commands left sixteen headless Chromium processes that its sweep could not
 * see. Empty when no host set one, so a run nobody hosts makes the call it
 * always made. */
export function host_run_env(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
  return Object.fromEntries(
    HOST_RUN_VARS.flatMap((name): [string, string][] => {
      const value = env[name];
      return value !== undefined && value.length > 0 ? [[name, value]] : [];
    }),
  );
}

/** The environment every process volley starts runs with: `env`, `PATH`
 * included, plus `extra` where a run sets variables of its own, less every
 * variable a seat reads a credential from. The strip comes last, so `extra`
 * can't carry a key into a child. */
export function command_env(
  env: Readonly<Record<string, string | undefined>>,
  extra: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const stripped: ReadonlySet<string> = new Set(SEAT_CREDENTIAL_VARS);
  return Object.fromEntries(
    Object.entries({ ...env, ...extra }).filter(
      (entry): entry is [string, string] => entry[1] !== undefined && !stripped.has(entry[0]),
    ),
  );
}

/** The environment volley's own git calls run in: `command_env`, with the
 * two settings that make git run a program a repository's config names
 * turned off for the call. volley runs git in a workspace a builder can
 * write, on the host and held by nothing, after every build; a planted
 * `core.fsmonitor` or hook would run there. Settings given this way outrank
 * the repository's own, so those two are off whatever its config says.
 *
 * It does not make the repository's config safe. A clean or smudge filter,
 * a diff driver or a textconv that the config names still runs on volley's
 * `add` and `diff`, and no setting given here turns those off wholesale.
 * What stops them is that the config can't be written: the host builder's
 * Seatbelt profile makes the whole git directory read-only to its shell.
 * A builder in the container or a `claude_cli` session can still write it.
 *
 * A caller's own `GIT_CONFIG_COUNT` settings are kept, and these go after
 * them. */
export function git_env(
  env: Readonly<Record<string, string | undefined>>,
  extra: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const base = command_env(env, extra);
  const given = Number(base['GIT_CONFIG_COUNT'] ?? '0');
  const count = Number.isInteger(given) && given > 0 ? given : 0;
  const held: ReadonlyArray<[string, string]> = [
    ['core.fsmonitor', 'false'],
    ['core.hooksPath', '/dev/null'],
  ];
  const settings = Object.fromEntries(
    held.flatMap(([key, value], index) => [
      [`GIT_CONFIG_KEY_${String(count + index)}`, key],
      [`GIT_CONFIG_VALUE_${String(count + index)}`, value],
    ]),
  );
  return { ...base, ...settings, GIT_CONFIG_COUNT: String(count + held.length) };
}

/** Loopback authorities the container→host crossing rewrites. A base URL
 * pointing at one of these is local to wherever volley runs; contained, that is
 * *inside* the sandbox container, where the host LLM daemon is unreachable
 * except across the boundary at `VOLLEY_MODEL_HOST`. `URL.hostname` keeps an
 * IPv6 literal's brackets, so the IPv6 loopback is spelled `[::1]`. */
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '0.0.0.0']);

/** Cross a loopback base URL to the host LLM endpoint. When volley
 * runs inside its sandbox container the local model daemon is on the *host*, so
 * the example's `docker run` injects `VOLLEY_MODEL_HOST=host.docker.internal`
 * (the host-gateway allowlist target; see `sandbox_invocation` in
 * `src/sandbox.ts`). This normalizer *consumes that override* and swaps a
 * loopback host for the gateway, so an unchanged `http://localhost:11434` still
 * reaches the host from in-container. A non-loopback URL (a real remote daemon)
 * is left untouched, and an unset `VOLLEY_MODEL_HOST` (the host / unsandboxed
 * path) is a no-op — so the default and all-Claude paths are unaffected. */
export function cross_to_host_gateway(
  base_url: string,
  env: Record<string, string | undefined>,
): string {
  const host = env['VOLLEY_MODEL_HOST'];
  if (host === undefined || host === '') return base_url;
  let parsed: URL;
  try {
    parsed = new URL(base_url);
  } catch {
    return base_url;
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) return base_url;
  parsed.hostname = host;
  // `URL` re-serializes `http://host:port` with a trailing `/`; drop it so the
  // Ollama server-root shape (no path) is preserved, while a real path (LM
  // Studio's `/v1`) is left intact.
  return parsed.toString().replace(/\/$/, '');
}

/** The providers a seat reaches at a base URL volley configures. `claude_cli`
 * picks its own endpoint, so it never appears here. */
type UrlProvider = 'ollama' | 'lmstudio' | 'openrouter';

/** Where a URL-taking provider's base URL comes from when a seat names none of
 * its own: the provider's env var, then its default. `normalize` canonicalizes
 * a URL from any source, so two spellings of one server compare equal. */
type SeatUrlSource = {
  env: string;
  default_url: string;
  normalize: (url: string) => string;
};

function strip_trailing_slashes(url: string): string {
  return url.replace(/\/+$/, '');
}

const SEAT_URL_SOURCES: Readonly<Record<UrlProvider, SeatUrlSource>> = {
  // A trailing `/api` (the pre-v0.3.1 documented default, and a natural mistake
  // since Ollama's REST paths all start with it) is stripped rather than left
  // to 404 every request.
  ollama: {
    env: 'VOLLEY_OLLAMA_URL',
    default_url: DEFAULT_OLLAMA_URL,
    normalize: (url) => strip_trailing_slashes(url).replace(/\/api$/, ''),
  },
  // LM Studio's base URL keeps its `/v1`: the OpenAI-compatible client appends
  // `/chat/completions` to it.
  lmstudio: {
    env: 'VOLLEY_LMSTUDIO_URL',
    default_url: DEFAULT_LMSTUDIO_URL,
    normalize: strip_trailing_slashes,
  },
  // OpenRouter's base URL keeps its `/api/v1` the same way, so a seat URL can
  // name a proxy or another OpenAI-compatible gateway.
  openrouter: {
    env: 'VOLLEY_OPENROUTER_URL',
    default_url: DEFAULT_OPENROUTER_URL,
    normalize: strip_trailing_slashes,
  },
};

/** The providers that take a seat URL (`--builder-url` / `--critic-url`), and
 * so get their endpoint probed by `--dry-run`. */
export const SEAT_URL_PROVIDERS = Object.keys(SEAT_URL_SOURCES) as ReadonlyArray<UrlProvider>;

/** Whether a seat on `provider` reaches its model at a base URL volley
 * configures, and so takes a URL of its own. */
export function takes_seat_url(
  provider: BuilderProvider | CriticProvider | undefined,
): provider is UrlProvider {
  return (SEAT_URL_PROVIDERS as ReadonlyArray<string | undefined>).includes(provider);
}

/** An absent, empty, or all-whitespace value counts as unset. */
function present(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? '';
  return trimmed === '' ? null : trimmed;
}

/** The base URL a seat's model calls go to: the seat's own URL, else the
 * provider's env var (`VOLLEY_OLLAMA_URL` / `VOLLEY_LMSTUDIO_URL` /
 * `VOLLEY_OPENROUTER_URL`), else its default. A seat never falls back to the
 * other seat's URL. The result is normalized, then a loopback authority is
 * crossed to the host LLM endpoint when volley runs contained. Both seats can
 * be loopback URLs on different ports, and each crosses on its own port. */
export function seat_base_url(
  provider: UrlProvider,
  seat_url: string | null,
  env: Record<string, string | undefined>,
): string {
  const source = SEAT_URL_SOURCES[provider];
  const raw = present(seat_url) ?? present(env[source.env]) ?? source.default_url;
  return cross_to_host_gateway(source.normalize(raw), env);
}

/** The API key an `openrouter` seat sends, from `OPENROUTER_API_KEY`. An unset
 * or blank key is a config error naming the variable, which `resolve_config`
 * raises before any work, because fascicle's own "requires a non-empty
 * api_key" doesn't say where the key comes from. */
export function openrouter_api_key(env: Record<string, string | undefined>): string {
  const key = present(env[OPENROUTER_KEY_VAR]);
  if (key === null) {
    throw config_error(
      `${OPENROUTER_KEY_VAR} is not set: an openrouter seat sends it as its API key`,
    );
  }
  return key;
}

function load_pricing_overrides(path: string): PricingTable {
  if (!existsSync(path)) {
    throw config_error(`VOLLEY_PRICING_PATH not found: ${path}`);
  }
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as PricingTable;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw config_error(`VOLLEY_PRICING_PATH is not valid JSON: ${detail}`);
  }
}

export type EngineOptions = {
  /** The Claude session's working directory. A run passes its build root, which
   * is the worktree under `--worktree`, so the builder writes where the check
   * and the critic look. */
  workspace: string;
  /** When the builder runs on a URL-taking provider, that provider is
   * configured alongside claude_cli so one engine drives both roles. */
  builder_provider?: BuilderProvider;
  /** The builder seat's own base URL (`--builder-url`); null or absent falls
   * back to the provider's env var, then its default. */
  builder_url?: string | null;
  /** When the critic runs on a URL-taking provider, that provider is
   * configured alongside claude_cli so one engine drives both roles. */
  critic_provider?: CriticProvider;
  /** The critic seat's own base URL (`--critic-url`), resolved the same way. */
  critic_url?: string | null;
  /** Hold the builder's `claude_cli` sessions in Claude Code's sandbox with
   * the state root unreadable (the full run, D42 (host-builder-sandboxed));
   * absent, the builder's engine is the one every run has had. */
  builder_sandbox?: BuilderSandboxOptions;
  env?: Record<string, string | undefined>;
};

/** A seat's provider entry, with the base URL resolved for that seat. The ai-sdk
 * peer (`ai-sdk-ollama` / `@ai-sdk/openai-compatible`) is loaded lazily by
 * fascicle only when the provider actually runs. The entry is complete, because
 * `Engine.with_providers` replaces a provider's whole entry: whatever this
 * returns is all a seat's derived engine knows about the provider, so an
 * `openrouter` entry carries its key and its transport along with its URL.
 *
 * `openrouter` runs on fascicle's native transport, its OpenAI-compatible core,
 * so no ai-sdk peer gets installed for it, and its `X-Title` attributes the
 * traffic to volley.
 *
 * For the local providers, native transport is the deferred future bridge, not
 * adopted here: they stay on the ai_sdk transport, which fascicle 0.14.0 already
 * selects by default (`transport?: 'ai_sdk' | 'native'` defaults to `'ai_sdk'`),
 * so no field is needed today. Flipping later is a one-line change — add
 * `transport: 'native'` to the ollama/lmstudio entry returned below, which both
 * seats' engines then share. No URL re-pointing is required: `seat_base_url`
 * already yields the daemon-root URL the native `/api/chat` transport wants
 * (its adapter appends `/api/chat` itself), which is exactly what the v0.3.1
 * base-URL fix produces.
 * Kept as a proven-once-then-reverted option so the transport stays a clean
 * second variable in the model-vs-transport comparison. Flipping it today would
 * also lose the reasoning: fascicle's native Ollama adapter drops
 * `message.thinking`, with `think` unset or true (robmclarty/fascicle#12), so a
 * thinking seat's reasoning would vanish from the terminal and the trajectory.
 *
 * Every provider's base URL crosses a loopback authority to `VOLLEY_MODEL_HOST`
 * when volley runs contained, so an in-container model client reaches the
 * host LLM endpoint at `host.docker.internal`; on the host / unsandboxed path the
 * override is unset and this is a no-op. */
function seat_provider_config(
  provider: UrlProvider,
  seat_url: string | null,
  env: Record<string, string | undefined>,
): ProviderConfigMap {
  const base_url = seat_base_url(provider, seat_url, env);
  switch (provider) {
    case 'ollama':
      return { ollama: { base_url } };
    case 'lmstudio':
      return { lmstudio: { base_url } };
    case 'openrouter':
      return {
        openrouter: {
          api_key: openrouter_api_key(env),
          base_url,
          transport: 'native',
          x_title: 'volley',
        },
      };
  }
}

/** The `claude_cli` provider's entry for sessions in `cwd`: the binary and
 * auth mode the environment names, and no other seat's key. */
function claude_cli_config(
  cwd: string,
  env: Record<string, string | undefined>,
): NonNullable<ProviderConfigMap['claude_cli']> {
  const auth_mode = env['VOLLEY_AUTH_MODE'] ?? 'auto';
  if (auth_mode !== 'auto' && auth_mode !== 'oauth' && auth_mode !== 'api_key') {
    throw config_error(
      `VOLLEY_AUTH_MODE must be auto, oauth, or api_key; got: ${auth_mode}`,
    );
  }
  const binary = env['VOLLEY_CLAUDE_BIN'];
  return {
    default_cwd: cwd,
    setting_sources: ['project', 'local'],
    auth_mode,
    // Under `oauth` the CLI inherits the whole environment to reach its
    // login, and hands it on to every command it runs; this keeps the other
    // seat's key out. fascicle drops these before it applies the auth mode,
    // so a configured `api_key` still reaches the CLI.
    omit_env: SEAT_CREDENTIAL_VARS,
    ...(binary !== undefined && binary.length > 0 ? { binary } : {}),
    ...(auth_mode === 'api_key' && env[ANTHROPIC_KEY_VAR] !== undefined
      ? { api_key: env[ANTHROPIC_KEY_VAR] }
      : {}),
  };
}

/** Whether `host` is an address on the local network: a private or
 * link-local IP (IPv4 10/8, 172.16/12, 192.168/16, 169.254/16; IPv6 fc00::/7,
 * fe80::/10) or a `.local` name. Loopback is not: it is reached by local
 * binding, never by the allowlist (D53 (verifier-lan-only)). */
export function is_lan_host(host: string): boolean {
  const bare = allowlist_host(host);
  const family = isIP(bare);
  if (family === 4) {
    const [a = -1, b = -1] = bare.split('.').map(Number);
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  if (family === 6) return /^f[cd][0-9a-f]{2}:/.test(bare) || /^fe[89ab][0-9a-f]:/.test(bare);
  return /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+local$/.test(bare);
}

/** `host` as an allowlist entry: trimmed, lower-cased, brackets off an IPv6
 * address. */
export function allowlist_host(host: string): string {
  return host.trim().toLowerCase().replace(/^\[(.*)\]$/, '$1');
}

/** The host of `url` as an allowlist entry. */
function url_host(url: string): string | null {
  try {
    return allowlist_host(new URL(url).hostname);
  } catch {
    return null;
  }
}

/** What a seat of the run's reaches its model at, and the hosts the operator
 * named, as `verifier_network_allowlist` reads them. */
export type VerifierNetworkInput = {
  seats: ReadonlyArray<{ provider: BuilderProvider | CriticProvider; url: string | null }>;
  allow_hosts: readonly string[];
};

/**
 * The hosts a `claude_cli` verifier's shell may reach (D53
 * (verifier-lan-only)): the host of each URL-taking seat's base URL, as the
 * seat itself resolves it, when it is a LAN address, then each host named
 * with `--verifier-allow-host`, which config resolution has already held to
 * the LAN. A seat URL on the internet (OpenRouter's) or on loopback is left
 * out: the first must stay out of reach, and the second needs no entry. No
 * host is listed twice.
 */
export function verifier_network_allowlist(
  input: VerifierNetworkInput,
  env: Record<string, string | undefined>,
): string[] {
  const hosts: string[] = [];
  for (const seat of input.seats) {
    if (!takes_seat_url(seat.provider)) continue;
    const host = url_host(seat_base_url(seat.provider, seat.url, env));
    if (host !== null && is_lan_host(host)) hosts.push(host);
  }
  for (const host of input.allow_hosts) hosts.push(allowlist_host(host));
  return [...new Set(hosts)];
}

/** Where a sandboxed verifier's session runs, and what it may read beside. */
export type VerifierSandboxOptions = {
  /** The seat's throwaway copy of the build: its working directory, and the
   * only place its shell may write. */
  copy_root: string;
  /** The workspace's `node_modules` when the copy links to it (a
   * `--worktree` build), which the shell may then read, else null. */
  linked_modules: string | null;
  /** The hosts the shell may reach beyond localhost: LAN addresses only,
   * from `verifier_network_allowlist`. Empty or absent, none. */
  network_allowlist?: readonly string[];
  /** The machine's platform, `process.platform` unless a test says: local
   * binding is set on macOS alone. */
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  /** The run's state root, which the shell may never read: a corepack cache
   * that is it or holds it is left off the read paths. Null or absent when
   * the run keeps its state in the workspace. */
  state_root?: string | null;
  /** The roots beside the state root the shell may never read
   * (`ResolvedConfig.sealed_roots`): the cache is held to them too. */
  sealed_roots?: readonly string[];
  /** The home directory the corepack cache defaults under, `os.homedir()`
   * unless a test says. */
  home?: string;
};

/**
 * The `claude_cli` entry a verifier's session runs under: Claude Code's own
 * sandbox around its shell, the one confinement a `claude_cli` seat has on
 * the host (D28 (verifier-claude-sandbox) in
 * `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/`).
 * A live probe on 2026-11-23 (Claude Code 2.1.327, fascicle 0.19.2) showed
 * what it holds, by effect: a write or a read outside the copy is refused,
 * a sibling directory under the temp root included, the outside network is
 * refused, and a server the seat starts on localhost answers.
 *
 * - `network_allowlist` holds LAN hosts alone, the run's own seat URLs' and
 *   each `--verifier-allow-host` (D53 (verifier-lan-only)), so Bash reaches
 *   no host on the internet. Empty, it reaches none. A second probe on
 *   2026-11-24 (same versions) showed a listed host answers only through the
 *   sandbox's proxy: a client must use `HTTP_PROXY` (Node's `fetch` does
 *   under `NODE_USE_ENV_PROXY=1`, which the seat's call sets, see
 *   `VERIFIER_SEAT_ENV`), and the sandbox's `NO_PROXY` holds the private
 *   ranges, so curl to a private IP goes direct and is refused. An unlisted
 *   host is refused either way, and the machine's own LAN address answers as
 *   localhost does.
 * - `allow_local_binding` on macOS, so the seat can start the product it is
 *   checking and talk to it. There a command that binds can reach every
 *   other port on localhost too, a local model server included. On Linux and
 *   WSL2 each command has a loopback of its own already, and the key does
 *   nothing there, so it is left off.
 * - `additional_read_paths` holds corepack's cache, so the `pnpm` shim can
 *   read the version it pins (D70 (verifier-runs-pnpm)), and the
 *   workspace's `node_modules` when the copy links to it. Neither is ever
 *   the state root (`sandbox_read_paths`).
 * - No `additional_write_paths`: the copy is the working directory.
 * - No setting sources: the copy holds the builder's files, and a
 *   `.claude/settings.json` among them must not configure the seat that
 *   judges the build.
 */
export function verifier_claude_cli_config(
  options: VerifierSandboxOptions,
): NonNullable<ProviderConfigMap['claude_cli']> {
  const allowlist = [...(options.network_allowlist ?? [])];
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const reads = [
    ...(options.linked_modules !== null ? [options.linked_modules] : []),
    ...sandbox_read_paths(env, options.state_root ?? null, platform, options.home, options.sealed_roots),
  ];
  return {
    ...claude_cli_config(options.copy_root, env),
    setting_sources: [],
    sandbox: {
      kind: 'claude_code',
      ...(allowlist.length > 0 ? { network_allowlist: allowlist } : {}),
      ...(platform === 'darwin' ? { allow_local_binding: true } : {}),
      ...(reads.length > 0 ? { additional_read_paths: reads } : {}),
    },
  };
}

/** An engine for one verifier session, derived from `engine`: the same
 * providers, auth and pricing, with `claude_cli` under the sandbox in the
 * seat's copy. It disposes apart from `engine`, so its caller disposes it
 * when the session ends. */
export function verifier_sandbox_engine(engine: Engine, options: VerifierSandboxOptions): Engine {
  return engine.with_providers({ claude_cli: verifier_claude_cli_config(options) });
}

/** Whether a run's builder sessions are held in Claude Code's sandbox: on
 * the full run (`--verify always`), whose hidden tests sit in the state root,
 * a run's `claude_cli` builder is (D42 (host-builder-sandboxed)). Every other
 * run's builder call is the one it has always been (C2 (baseline-holds)). */
export function builder_sandboxed(config: Pick<ResolvedConfig, 'mode' | 'verify' | 'builder_provider'>): boolean {
  return config.mode === 'run' && config.verify === 'always' && config.builder_provider === 'claude_cli';
}

/** Where a sandboxed builder's sessions run, and what they may not read. */
export type BuilderSandboxOptions = {
  /** The build root: the session's working directory, and the only place
   * its shell may write. */
  build_root: string;
  /** The run's state root, which holds the hidden tests and the copies they
   * run in, and which neither the shell nor the file tools may read. */
  state_root: string;
  /** The roots beside it that neither may read either
   * (`ResolvedConfig.sealed_roots`): under the protocol, the directory that
   * holds every run. */
  sealed_roots?: readonly string[];
  /** The workspace's `node_modules` when the build root links to it (a
   * `--worktree` build), which the shell may then read, else null. */
  linked_modules: string | null;
  env?: Record<string, string | undefined>;
  /** The machine's platform, `process.platform` unless a test says: where
   * corepack's cache is depends on it. */
  platform?: NodeJS.Platform;
  /** The home directory the corepack cache defaults under, `os.homedir()`
   * unless a test says. */
  home?: string;
};

/** `path` and, where it differs, its real path: the sandbox matches the
 * path a command names, and macOS's temporary directory is a link. */
function both_spellings(path: string): string[] {
  const absolute = resolve(path);
  try {
    const real = realpathSync.native(absolute);
    return real === absolute ? [absolute] : [absolute, real];
  } catch {
    return [absolute];
  }
}

/**
 * The `claude_cli` entry a sandboxed builder's sessions run under: the
 * builder's own entry, held in Claude Code's sandbox in the build root, with
 * the state root in `deny_read_paths`, so neither its shell nor its file
 * tools can reach a hidden test, its copy or its record (D42
 * (host-builder-sandboxed), D55 (landlock-in-container)). The spike on
 * 2026-11-24 (`spike-01-hidden-test-home.md`) showed what it holds: with the
 * deny list, six routes on three state-root locations read nothing, on haiku
 * and on sonnet; without it, the per-user temporary directory read every
 * way.
 *
 * - No `network_allowlist`: the shell reaches no host. A `pnpm install` from
 *   a registry fails there, as it does for the verifier.
 * - `additional_read_paths` holds corepack's cache, as the verifier's does,
 *   so the `pnpm` shim can read the version it pins and the builder can run
 *   the check it is gated on: without it `pnpm` died there on `EPERM` opening
 *   `~/.cache/node/corepack`, as the verifier's had (D70
 *   (verifier-runs-pnpm)). The workspace's `node_modules` is there too when
 *   the build root links to it. A cache that is the state root or holds it
 *   is left off (`sandbox_read_paths`): a read path inside a denied one
 *   would open it again. pnpm's config directory is not opened, since it
 *   holds `auth.ini`; the builder's call points its config paths at nothing
 *   instead (`SANDBOX_CONFIG_ENV`).
 * - No local binding, which a builder needs no more than the gate does.
 * - Setting sources as the builder's own: the sandbox's policy arrives as
 *   `--settings`, which a repo's own settings can't loosen.
 */
export function builder_claude_cli_config(
  options: BuilderSandboxOptions,
): NonNullable<ProviderConfigMap['claude_cli']> {
  const env = options.env ?? process.env;
  const reads = [
    ...(options.linked_modules !== null ? [options.linked_modules] : []),
    ...sandbox_read_paths(env, options.state_root, options.platform ?? process.platform, options.home, options.sealed_roots),
  ];
  return {
    ...claude_cli_config(options.build_root, env),
    sandbox: {
      kind: 'claude_code',
      deny_read_paths: [options.state_root, ...(options.sealed_roots ?? [])].flatMap(both_spellings),
      ...(reads.length > 0 ? { additional_read_paths: reads } : {}),
    },
  };
}

/** Per-run engine. `claude_cli` is always configured with `options.workspace`
 * (the run's build root) as its session cwd; any URL-taking provider selected
 * by the builder or critic role is wired in alongside it, at that seat's URL,
 * so one engine drives both roles. An engine holds one URL per provider, so on
 * a provider both seats share it carries the builder's; `create_seat_engines`
 * gives the critic its own engine when its URL differs. Binary, auth mode,
 * fallback provider URLs, and pricing come from the environment. */
export function create_volley_engine(options: EngineOptions): Engine {
  const env = options.env ?? process.env;

  const pricing_path = env['VOLLEY_PRICING_PATH'];

  const providers: ProviderConfigMap = { claude_cli: claude_cli_config(options.workspace, env) };
  // A run may select a URL-taking provider for the builder, the critic, or both
  // (even two different ones). The critic's goes in first, so a critic-only
  // engine (the dry-run canary's) gets the critic's URL, and on a provider both
  // seats share, the builder's URL wins.
  if (takes_seat_url(options.critic_provider)) {
    Object.assign(
      providers,
      seat_provider_config(options.critic_provider, options.critic_url ?? null, env),
    );
  }
  if (takes_seat_url(options.builder_provider)) {
    Object.assign(
      providers,
      seat_provider_config(options.builder_provider, options.builder_url ?? null, env),
    );
  }

  if (is_local(options.builder_provider) || is_local(options.critic_provider)) {
    allow_slow_first_token();
  }

  return create_engine({
    providers,
    ...(pricing_path !== undefined && pricing_path.length > 0
      ? { pricing: load_pricing_overrides(pricing_path) }
      : {}),
  });
}

/** How long a local model may take to send its first token. Node's `fetch`
 * gives a server 300 s to answer, and a local server answers only once it has
 * read the whole request: at the 80 to 130 tokens a second a 27B model reads
 * on a Mac mini, a turn that re-reads 30k tokens runs past that, fails as
 * `UND_ERR_HEADERS_TIMEOUT`, and fails again on every retry. Half an hour
 * covers a full 131k-token window at that speed. */
export const LOCAL_FIRST_TOKEN_TIMEOUT_MS = 1_800_000;

let slow_first_token_allowed = false;

/** Give this process's `fetch` the local models' first-token time. The ai-sdk
 * peers call the global `fetch` and take no dispatcher of their own, so the
 * limit is set on the global one, once. Only the wait for the first byte
 * changes: a stream that stops mid-answer still times out as before. */
export function allow_slow_first_token(): void {
  if (slow_first_token_allowed) return;
  slow_first_token_allowed = true;
  setGlobalDispatcher(new Agent({ headersTimeout: LOCAL_FIRST_TOKEN_TIMEOUT_MS }));
}

function is_local(provider: BuilderProvider | CriticProvider | undefined): boolean {
  return provider === 'ollama' || provider === 'lmstudio';
}

/** A sandboxed builder's options as `create_seat_engines` reads them: with
 * the environment the run's engines are made from (`env`), unless they name
 * their own, so the builder's entry and the corepack cache it may read come
 * from the same environment as every other seat's. */
export function builder_sandbox_options(
  sandbox: BuilderSandboxOptions,
  env: Record<string, string | undefined> | undefined,
): BuilderSandboxOptions {
  return { ...(env !== undefined ? { env } : {}), ...sandbox };
}

/** The engine each seat's model calls go through, and, when neither is it,
 * the one both were derived from, which is disposed with them. */
export type SeatEngines = { builder: Engine; critic: Engine; base?: Engine };

/** One engine per seat, shared unless it can't be. fascicle fixes one base URL
 * per provider when it builds an engine, so two seats on the same provider at
 * different URLs need two engines: the critic's is derived from the builder's
 * with `with_providers`, which keeps claude_cli, auth, and pricing and
 * overrides only the shared provider's entry. Every other pairing, including a
 * run that sets no seat URL at all, gets the one engine a run has always had. */
export async function create_seat_engines(options: EngineOptions): Promise<SeatEngines> {
  const shared = await shared_seat_engines(options);
  if (options.builder_sandbox === undefined) return shared;
  // The sandboxed builder is derived from the engine the seats would share,
  // so the critic keeps its own entry, its URL included.
  try {
    const sandbox = builder_sandbox_options(options.builder_sandbox, options.env);
    const builder = shared.builder.with_providers({ claude_cli: builder_claude_cli_config(sandbox) });
    return shared.critic === shared.builder
      ? { builder, critic: shared.critic }
      : { builder, critic: shared.critic, base: shared.builder };
  } catch (err) {
    await dispose_seat_engines(shared);
    throw err;
  }
}

async function shared_seat_engines(options: EngineOptions): Promise<SeatEngines> {
  const env = options.env ?? process.env;
  const builder = create_volley_engine(options);
  const provider = options.critic_provider;
  if (
    provider !== options.builder_provider ||
    !takes_seat_url(provider) ||
    seat_base_url(provider, options.builder_url ?? null, env) ===
      seat_base_url(provider, options.critic_url ?? null, env)
  ) {
    return { builder, critic: builder };
  }
  try {
    const critic = builder.with_providers(
      seat_provider_config(provider, options.critic_url ?? null, env),
    );
    return { builder, critic };
  } catch (err) {
    // Nothing has run on the builder's engine yet; release it, not leak it.
    await builder.dispose();
    throw err;
  }
}

/** Dispose each distinct seat engine once. Both disposals start together, so
 * one that fails doesn't keep the other from running. */
export async function dispose_seat_engines(engines: SeatEngines): Promise<void> {
  const distinct = [...new Set([engines.builder, engines.critic, ...(engines.base !== undefined ? [engines.base] : [])])];
  await Promise.all(distinct.map((engine) => engine.dispose()));
}
