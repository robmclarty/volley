import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { run } from 'fascicle';
import {
  BUILDER_ALLOWED_TOOLS,
  corepack_cache,
  CONTRACT_ALLOWED_TOOLS,
  CONTRACT_DISALLOWED_TOOLS,
  CRITIC_ALLOWED_TOOLS,
  CRITIC_DISALLOWED_TOOLS,
  MIN_CLAUDE_READ_BLOCK,
  MIN_CLAUDE_WRITE_BLOCK,
  LEAN_SEAT_TOOLS,
  parse_claude_version,
  REVIEW_ALLOWED_TOOLS,
  REVIEW_DISALLOWED_TOOLS,
  SANDBOX_CONFIG_ENV,
  sandbox_read_paths,
  settings_args,
  tester_allowed_tools,
  TESTER_DISALLOWED_TOOLS,
  version_below,
} from '../../src/claude_cli_permissions.js';
import { builder_claude_cli_config, verifier_claude_cli_config } from '../../src/engine.js';
import { DEFAULT_GATE_PATTERNS } from '../../src/changes.js';
import { make_contract_step } from '../../src/contract/run.js';
import { writable_gate_patterns } from '../../src/tester/tools.js';
import { test_config } from '../helpers/harness.js';
import { mock_engine } from '../helpers/mock_engine.js';

describe('claude_cli seat permissions', () => {
  it("scopes the builder's file tools to the build root, and lists no bare file tool", () => {
    expect(BUILDER_ALLOWED_TOOLS).toEqual(['Read(/**)', 'Edit(/**)', 'Bash', 'WebFetch']);
  });

  it('gives the critic scoped reads and disallows every write and Bash', () => {
    expect(CRITIC_ALLOWED_TOOLS).toEqual(['Read(/**)']);
    expect(CRITIC_DISALLOWED_TOOLS).toBe('Write,Edit,MultiEdit,NotebookEdit,Bash');
  });

  it('gives the contract seat scoped reads and disallows every write and Bash', async () => {
    expect(CONTRACT_ALLOWED_TOOLS).toEqual(['Read(/**)']);
    expect(CONTRACT_DISALLOWED_TOOLS).toBe('Write,Edit,MultiEdit,NotebookEdit,Bash');
    const engine = mock_engine(() => ({ content: { items: [] } }));
    const config = test_config({ workspace: '/tmp' });
    await run(make_contract_step({ engine, config, seed_root: '/tmp', on_chunk: () => {} }), 'draft', {
      install_signal_handlers: false,
    });
    expect(engine.calls[0]?.opts.provider_options).toEqual({
      claude_cli: {
        allowed_tools: ['Read(/**)'],
        extra_args: ['--disallowedTools', 'Write,Edit,MultiEdit,NotebookEdit,Bash', ...settings_args()],
      },
    });
    expect(engine.calls[0]?.opts.tools).toBeUndefined();
  });

  it('holds a lean contract seat to reads alone: no write tool or shell in its tools, its prompt the whole system prompt', async () => {
    const engine = mock_engine(() => ({ content: { items: [] } }));
    const config = test_config({ workspace: '/tmp', lean_seats: true });
    await run(make_contract_step({ engine, config, seed_root: '/tmp', on_chunk: () => {} }), 'draft', {
      install_signal_handlers: false,
    });
    const options = engine.calls[0]?.opts.provider_options as {
      claude_cli: { allowed_tools: string[]; extra_args: string[] };
    };
    const { allowed_tools, extra_args } = options.claude_cli;
    expect(allowed_tools).toEqual([...CONTRACT_ALLOWED_TOOLS]);
    const after = (flag: string) =>
      extra_args.flatMap((arg, i) => (arg === flag && i + 1 < extra_args.length ? [extra_args[i + 1]!] : []));
    expect(after('--disallowedTools')).toEqual([CONTRACT_DISALLOWED_TOOLS]);
    const tools = after('--tools');
    expect(tools).toEqual(['Read,Grep,Glob']);
    for (const denied of CONTRACT_DISALLOWED_TOOLS.split(',')) {
      expect(tools[0]!.split(','), denied).not.toContain(denied);
    }
    expect(after('--system-prompt')[0]).toContain('You are the contract writer inside the volley harness');
    expect(engine.calls[0]?.opts.system).toBeUndefined();
  });

  it('gives the review seat scoped reads and disallows every write and Bash, lean or not', () => {
    expect(REVIEW_ALLOWED_TOOLS).toEqual(['Read(/**)']);
    expect(REVIEW_DISALLOWED_TOOLS).toBe('Write,Edit,MultiEdit,NotebookEdit,Bash');
    expect(LEAN_SEAT_TOOLS.review).toBe('Read,Grep,Glob');
    for (const denied of REVIEW_DISALLOWED_TOOLS.split(',')) {
      expect(LEAN_SEAT_TOOLS.review.split(','), denied).not.toContain(denied);
    }
  });

  it("gives the tester scoped reads and one Edit rule per writable gate pattern, and no Bash", () => {
    expect(tester_allowed_tools(writable_gate_patterns(DEFAULT_GATE_PATTERNS))).toEqual([
      'Read(/**)',
      'Edit(/**/*.test.*)',
      'Edit(/**/*.spec.*)',
      'Edit(/**/*_test.*)',
      'Edit(/**/test/**)',
      'Edit(/**/tests/**)',
      'Edit(/**/__tests__/**)',
      'Edit(/**/spec/**)',
      'Edit(/**/fixtures/**)',
    ]);
    const disallowed = TESTER_DISALLOWED_TOOLS.split(',');
    expect(disallowed).toContain('Bash');
    expect(disallowed).toContain('NotebookEdit');
    // The files a test pattern can reach that configure the check (D20).
    expect(disallowed).toEqual(
      expect.arrayContaining(['Edit(/**/package.json)', 'Edit(/**/*.config.*)', 'Edit(/**/.github/**)']),
    );
  });

  it("leaves out a tester pattern a rule can't carry, so the tester writes less, not more", () => {
    expect(tester_allowed_tools(['test/**', 'odd dir/**', 'a,b/**', 'x(y)/**', '/spec/**'])).toEqual([
      'Read(/**)',
      'Edit(/test/**)',
      'Edit(/spec/**)',
    ]);
  });

  it('turns on both blocks through --settings', () => {
    expect(settings_args()).toEqual([
      '--settings',
      '{"permissions":{"blockWritesOutsideWorkingDirectories":true,"blockReadsOutsideWorkingDirectories":true}}',
    ]);
  });
});

describe('parse_claude_version', () => {
  it('reads what claude --version prints', () => {
    expect(parse_claude_version('2.1.316 (Claude Code)\n')).toEqual([2, 1, 316]);
  });

  it('is null for anything else', () => {
    expect(parse_claude_version('')).toBeNull();
    expect(parse_claude_version('claude: command not found')).toBeNull();
    expect(parse_claude_version('2.1 (Claude Code)')).toBeNull();
  });
});

describe('version_below', () => {
  it('compares major, then minor, then patch', () => {
    expect(version_below([2, 1, 313], MIN_CLAUDE_WRITE_BLOCK)).toBe(true);
    expect(version_below([2, 1, 314], MIN_CLAUDE_WRITE_BLOCK)).toBe(false);
    expect(version_below([2, 2, 0], MIN_CLAUDE_WRITE_BLOCK)).toBe(false);
    expect(version_below([1, 9, 999], MIN_CLAUDE_READ_BLOCK)).toBe(true);
    expect(version_below([3, 0, 0], MIN_CLAUDE_READ_BLOCK)).toBe(false);
  });
});

describe("a claude_cli verifier's read paths (D70 (verifier-runs-pnpm))", () => {
  it("finds corepack's cache as corepack does: COREPACK_HOME, then XDG_CACHE_HOME, then LOCALAPPDATA on Windows, then ~/.cache", () => {
    expect(corepack_cache({}, 'darwin', '/Users/u')).toBe('/Users/u/.cache/node/corepack');
    expect(corepack_cache({}, 'linux', '/home/u')).toBe('/home/u/.cache/node/corepack');
    expect(corepack_cache({ XDG_CACHE_HOME: '/xdg/cache' }, 'linux', '/home/u')).toBe('/xdg/cache/node/corepack');
    expect(corepack_cache({ COREPACK_HOME: '/opt/corepack', XDG_CACHE_HOME: '/xdg' }, 'linux', '/home/u')).toBe(
      '/opt/corepack',
    );
    expect(corepack_cache({ LOCALAPPDATA: '/c/AppData/Local' }, 'win32', '/c/u')).toBe('/c/AppData/Local/node/corepack');
    expect(corepack_cache({ LOCALAPPDATA: '/c/AppData/Local' }, 'linux', '/home/u')).toBe('/home/u/.cache/node/corepack');
    // A relative or empty setting is passed over for the next.
    expect(corepack_cache({ COREPACK_HOME: 'rel/path', XDG_CACHE_HOME: '' }, 'linux', '/home/u')).toBe(
      '/home/u/.cache/node/corepack',
    );
  });

  it('lists the corepack cache among the paths the sandbox may read, and leaves the state root denied', () => {
    const entry = verifier_claude_cli_config({
      copy_root: '/tmp/volley-verify-abc/build',
      linked_modules: null,
      platform: 'darwin',
      home: '/Users/u',
      env: {},
      state_root: '/Users/u/.local/state/volley',
    });
    const sandbox = entry.sandbox as { additional_read_paths?: readonly string[]; additional_write_paths?: readonly string[] } | undefined;
    expect(sandbox?.additional_read_paths).toEqual(['/Users/u/.cache/node/corepack']);
    // Read only: the seat writes nowhere but its copy.
    expect(sandbox?.additional_write_paths).toBeUndefined();
    // No path it may read is the state root or holds it.
    for (const path of sandbox?.additional_read_paths ?? []) {
      expect('/Users/u/.local/state/volley'.startsWith(path)).toBe(false);
    }
  });

  it('leaves the cache off when it is the state root or holds it, so the state root is never readable', () => {
    expect(sandbox_read_paths({ COREPACK_HOME: '/Users/u/state' }, '/Users/u/state/volley', 'darwin', '/Users/u')).toEqual([]);
    expect(sandbox_read_paths({ COREPACK_HOME: '/Users/u/state' }, '/Users/u/state', 'darwin', '/Users/u')).toEqual([]);
    expect(sandbox_read_paths({}, '/Users/u/.local/state/volley', 'darwin', '/Users/u')).toEqual([
      '/Users/u/.cache/node/corepack',
    ]);
    expect(sandbox_read_paths({}, null, 'darwin', '/Users/u')).toEqual(['/Users/u/.cache/node/corepack']);
  });

  it('compares the cache and the state root by every spelling, through a link and as given', () => {
    const real = realpathSync.native(mkdtempSync(join(tmpdir(), 'volley-reads-')));
    try {
      mkdirSync(join(real, 'cache', 'state'), { recursive: true });
      symlinkSync(join(real, 'cache'), join(real, 'link'), 'dir');
      // The cache named through a link, the state root by its real path, and the other way round.
      expect(sandbox_read_paths({ COREPACK_HOME: join(real, 'link') }, join(real, 'cache', 'state'), 'darwin', real)).toEqual([]);
      expect(sandbox_read_paths({ COREPACK_HOME: join(real, 'cache') }, join(real, 'link', 'state'), 'darwin', real)).toEqual([]);
      // A state root beside the cache, not under it, leaves the cache readable.
      expect(sandbox_read_paths({ COREPACK_HOME: join(real, 'link') }, join(real, 'elsewhere'), 'darwin', real)).toEqual([
        join(real, 'link'),
      ]);
    } finally {
      rmSync(real, { recursive: true, force: true });
    }
  });
});

describe("a sandboxed claude_cli builder's read paths (D42 (host-builder-sandboxed))", () => {
  const sandbox_of = (options: Partial<Parameters<typeof builder_claude_cli_config>[0]> = {}) =>
    builder_claude_cli_config({
      build_root: '/w',
      state_root: '/Users/u/.local/state/volley',
      linked_modules: null,
      platform: 'darwin',
      home: '/Users/u',
      env: {},
      ...options,
    }).sandbox;

  it("reads corepack's cache, as the verifier's does, with the state root still denied", () => {
    expect(sandbox_of()).toEqual({
      kind: 'claude_code',
      deny_read_paths: ['/Users/u/.local/state/volley'],
      additional_read_paths: ['/Users/u/.cache/node/corepack'],
    });
    expect(sandbox_of({ linked_modules: '/work/repo/node_modules' })).toEqual({
      kind: 'claude_code',
      deny_read_paths: ['/Users/u/.local/state/volley'],
      additional_read_paths: ['/work/repo/node_modules', '/Users/u/.cache/node/corepack'],
    });
  });

  it('leaves the cache off when it is the state root or holds it, and keeps the state root denied', () => {
    for (const state_root of ['/Users/u/state', '/Users/u/state/volley']) {
      expect(sandbox_of({ env: { COREPACK_HOME: '/Users/u/state' }, state_root })).toEqual({
        kind: 'claude_code',
        deny_read_paths: [state_root],
      });
    }
  });

  it('denies each sealed root beside the state root, and leaves the cache off when one holds it', () => {
    expect(sandbox_of({ sealed_roots: ['/data/runs'] })).toEqual({
      kind: 'claude_code',
      deny_read_paths: ['/Users/u/.local/state/volley', '/data/runs'],
      additional_read_paths: ['/Users/u/.cache/node/corepack'],
    });
    expect(sandbox_of({ env: { COREPACK_HOME: '/data' }, sealed_roots: ['/data/runs'] })).toEqual({
      kind: 'claude_code',
      deny_read_paths: ['/Users/u/.local/state/volley', '/data/runs'],
    });
  });

  it("opens no write path, no network and nothing of pnpm's own config, which holds auth.ini", () => {
    const sandbox = sandbox_of() as Record<string, unknown>;
    expect(Object.keys(sandbox).toSorted()).toEqual(['additional_read_paths', 'deny_read_paths', 'kind']);
    const printed = JSON.stringify(sandbox);
    expect(printed).not.toContain('Preferences');
    expect(printed).not.toContain('.config');
    expect(printed).not.toContain('.npmrc');
  });

  it('points pnpm and npm at config paths that are not there, and grants nothing else', () => {
    expect(SANDBOX_CONFIG_ENV).toEqual({
      XDG_CONFIG_HOME: '/var/empty/volley-verifier-config',
      NPM_CONFIG_USERCONFIG: '/var/empty/volley-verifier-npmrc',
    });
    for (const path of Object.values(SANDBOX_CONFIG_ENV)) expect(existsSync(path)).toBe(false);
  });
});

describe("every other seat's permissions, which the sandboxed seats' pnpm fixes leave alone", () => {
  it('holds each list as it was', () => {
    expect([...BUILDER_ALLOWED_TOOLS]).toEqual(['Read(/**)', 'Edit(/**)', 'Bash', 'WebFetch']);
    expect([...CRITIC_ALLOWED_TOOLS]).toEqual(['Read(/**)']);
    expect(CRITIC_DISALLOWED_TOOLS).toBe('Write,Edit,MultiEdit,NotebookEdit,Bash');
    expect([...CONTRACT_ALLOWED_TOOLS]).toEqual(['Read(/**)']);
    expect(CONTRACT_DISALLOWED_TOOLS).toBe('Write,Edit,MultiEdit,NotebookEdit,Bash');
    expect([...REVIEW_ALLOWED_TOOLS]).toEqual(['Read(/**)']);
    expect(REVIEW_DISALLOWED_TOOLS).toBe('Write,Edit,MultiEdit,NotebookEdit,Bash');
    expect(LEAN_SEAT_TOOLS).toEqual({
      critic: 'Read,Grep,Glob',
      tester: 'Read,Grep,Glob,Edit,Write',
      contract: 'Read,Grep,Glob',
      review: 'Read,Grep,Glob',
    });
    expect(TESTER_DISALLOWED_TOOLS).toBe(
      'Bash,NotebookEdit,Edit(/**/package.json),Edit(/**/*.config.*),Edit(/**/.github/**)',
    );
    expect(settings_args()).toEqual([
      '--settings',
      '{"permissions":{"blockWritesOutsideWorkingDirectories":true,"blockReadsOutsideWorkingDirectories":true}}',
    ]);
  });
});

