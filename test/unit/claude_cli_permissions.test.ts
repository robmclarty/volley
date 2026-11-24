import { describe, expect, it } from 'vitest';
import { run } from 'fascicle';
import {
  BUILDER_ALLOWED_TOOLS,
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
  settings_args,
  tester_allowed_tools,
  TESTER_DISALLOWED_TOOLS,
  version_below,
} from '../../src/claude_cli_permissions.js';
import { DEFAULT_GATE_PATTERNS } from '../../src/changes.js';
import { make_contract_step } from '../../src/contract/run.js';
import { make_critic_tools_step } from '../../src/critic/run.js';
import { writable_gate_patterns } from '../../src/tester/tools.js';
import { test_config } from '../helpers/harness.js';
import { approve_reply, mock_engine } from '../helpers/mock_engine.js';

describe('claude_cli seat permissions', () => {
  it("scopes the builder's file tools to the build root, and lists no bare file tool", () => {
    expect(BUILDER_ALLOWED_TOOLS).toEqual(['Read(/**)', 'Edit(/**)', 'Bash', 'WebFetch']);
  });

  it('gives the critic scoped reads and disallows every write and Bash', () => {
    expect(CRITIC_ALLOWED_TOOLS).toEqual(['Read(/**)']);
    expect(CRITIC_DISALLOWED_TOOLS).toBe('Write,Edit,MultiEdit,NotebookEdit,Bash');
  });

  it('holds the prefilter to the critic\'s list: scoped reads, every write and Bash disallowed', async () => {
    const config = test_config({ workspace: '/tmp', critic_prefilter: { model: 'haiku', effort: 'low' } });
    const calls = [];
    for (const seat of ['critic', 'prefilter'] as const) {
      const engine = mock_engine(() => approve_reply());
      await run(make_critic_tools_step({ engine, config, seat, on_chunk: () => {} }), 'judge', {
        install_signal_handlers: false,
      });
      calls.push(engine.calls[0]?.opts);
    }
    const [critic, prefilter] = calls;
    expect(prefilter?.provider_options).toEqual({
      claude_cli: {
        allowed_tools: ['Read(/**)'],
        extra_args: ['--disallowedTools', 'Write,Edit,MultiEdit,NotebookEdit,Bash', ...settings_args()],
      },
    });
    expect(prefilter?.provider_options).toEqual(critic?.provider_options);
    expect(prefilter?.tools).toBeUndefined();
    expect([prefilter?.model, prefilter?.effort]).toEqual(['haiku', 'low']);
  });

  it("holds a lean prefilter to the critic's list too: no write tool or shell in its tools, and disallows every write and Bash", async () => {
    const config = test_config({
      workspace: '/tmp',
      critic_prefilter: { model: 'haiku', effort: 'low' },
      lean_seats: true,
    });
    const engine = mock_engine(() => approve_reply());
    await run(make_critic_tools_step({ engine, config, seat: 'prefilter', on_chunk: () => {} }), 'judge', {
      install_signal_handlers: false,
    });
    const options = engine.calls[0]?.opts.provider_options as {
      claude_cli: { allowed_tools: string[]; extra_args: string[] };
    };
    const { allowed_tools, extra_args } = options.claude_cli;
    expect(allowed_tools).toEqual([...CRITIC_ALLOWED_TOOLS]);
    const after = (flag: string) =>
      extra_args.flatMap((arg, i) => (arg === flag && i + 1 < extra_args.length ? [extra_args[i + 1]!] : []));
    expect(after('--disallowedTools')).toEqual([CRITIC_DISALLOWED_TOOLS]);
    const tools = after('--tools');
    expect(tools).toEqual(['Read,Grep,Glob']);
    for (const denied of CRITIC_DISALLOWED_TOOLS.split(',')) {
      expect(tools[0]!.split(','), denied).not.toContain(denied);
    }
    expect(engine.calls[0]?.opts.tools).toBeUndefined();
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
