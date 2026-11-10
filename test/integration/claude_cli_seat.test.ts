/**
 * What a `claude_cli` seat's subprocess actually gets: the argv fascicle
 * builds from volley's permissions, and its environment under each auth mode.
 * Drives the real engine against the stand-in `claude` binary, which records
 * what it was spawned with.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { run_critique, run_volley } from '../../src/orchestrator.js';
import { install_fake_claude } from '../helpers/fake_claude.js';
import type { FakeClaudeCall } from '../helpers/fake_claude.js';
import { silent_renderer, temp_git_workspace, test_config } from '../helpers/harness.js';

/** Run one all-Claude round on the fake under `auth_mode`, both seats' keys
 * set, and return each call the fake saw. */
async function claude_calls(
  auth_mode: string,
  overrides: Partial<Parameters<typeof test_config>[0]> = {},
): Promise<FakeClaudeCall[]> {
  const { workspace, cleanup } = temp_git_workspace();
  const fake = install_fake_claude();
  try {
    vi.stubEnv('VOLLEY_CLAUDE_BIN', fake.bin);
    vi.stubEnv('VOLLEY_AUTH_MODE', auth_mode);
    vi.stubEnv('OPENROUTER_API_KEY', 'sk-or-secret');
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-secret');
    // Inherited only when the CLI gets the whole environment.
    vi.stubEnv('VOLLEY_TEST_INHERITED', 'yes');
    const result = await run_volley(test_config({ ...overrides, workspace }), {
      renderer: silent_renderer(),
      install_signal_handlers: false,
    });
    expect(result.status).toBe('success');
    const calls = fake.calls();
    expect(calls.map((call) => call.role)).toEqual(['builder', 'critic']);
    return calls;
  } finally {
    fake.remove();
    cleanup();
  }
}

/** Every value passed after `flag`, in order. */
function flag_values(argv: string[], flag: string): string[] {
  return argv.flatMap((arg, i) => (arg === flag && i + 1 < argv.length ? [argv[i + 1]!] : []));
}

const BLOCKS = {
  permissions: {
    blockWritesOutsideWorkingDirectories: true,
    blockReadsOutsideWorkingDirectories: true,
  },
};

describe('claude_cli seat argv', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('scopes both seats to the build root and turns on the settings blocks', async () => {
    const [builder, critic] = await claude_calls('auto');
    expect(flag_values(builder!.argv, '--allowedTools')).toEqual([
      'Read(/**)',
      'Edit(/**)',
      'Bash',
      'WebFetch',
    ]);
    expect(flag_values(builder!.argv, '--permission-mode')).toEqual(['acceptEdits']);
    expect(flag_values(critic!.argv, '--allowedTools')).toEqual(['Read(/**)']);
    expect(flag_values(critic!.argv, '--disallowedTools')).toEqual([
      'Write,Edit,MultiEdit,NotebookEdit,Bash',
    ]);
    for (const call of [builder!, critic!]) {
      const settings = flag_values(call.argv, '--settings');
      expect(settings).toHaveLength(1);
      expect(JSON.parse(settings[0]!)).toEqual(BLOCKS);
      // Still on the subscription login: never bare.
      expect(call.argv).not.toContain('--bare');
    }
  });
});

describe('claude_cli seat env', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('under oauth, inherits the environment but neither seat key', async () => {
    for (const call of await claude_calls('oauth')) {
      expect(call.env['VOLLEY_TEST_INHERITED']).toBe('yes');
      expect(call.env).not.toHaveProperty('OPENROUTER_API_KEY');
      expect(call.env).not.toHaveProperty('ANTHROPIC_API_KEY');
    }
  });

  it('under api_key, gets the Anthropic key and not the OpenRouter one', async () => {
    for (const call of await claude_calls('api_key')) {
      expect(call.env['ANTHROPIC_API_KEY']).toBe('sk-ant-secret');
      expect(call.env).not.toHaveProperty('OPENROUTER_API_KEY');
    }
  });

  it('under auto, gets neither key and leaves the CLI on its own login', async () => {
    for (const call of await claude_calls('auto')) {
      expect(call.env).not.toHaveProperty('OPENROUTER_API_KEY');
      expect(call.env).not.toHaveProperty('ANTHROPIC_API_KEY');
      expect(call.env).not.toHaveProperty('VOLLEY_TEST_INHERITED');
    }
  });
});

describe('claude_cli seat effort', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("reaches each child as CLAUDE_CODE_EFFORT_LEVEL: the builder's rung, the critic's effort", async () => {
    const [builder, critic] = await claude_calls('auto', {
      effort_ladder: ['medium', 'max'],
      critic_effort: 'xhigh',
    });
    expect(builder!.env['CLAUDE_CODE_EFFORT_LEVEL']).toBe('medium');
    expect(critic!.env['CLAUDE_CODE_EFFORT_LEVEL']).toBe('xhigh');
    // The transport is the variable, not a flag.
    for (const call of [builder!, critic!]) expect(call.argv).not.toContain('--effort');
  });

  it('sets no effort variable on either child with no ladder and no critic effort', async () => {
    for (const call of await claude_calls('oauth')) {
      expect(call.env).not.toHaveProperty('CLAUDE_CODE_EFFORT_LEVEL');
    }
  });
});

/** A check that fails the first two times it runs and passes after: with the
 * tester on, the baseline before it and the check on its test are both red,
 * and the build's check is green, so a run goes tester, builder, critic. */
const RED_THEN_GREEN =
  'n=$(cat .checks 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > .checks; [ "$n" -gt 2 ]';

/** Every call one run made on the fake, its argv with the workspace's path
 * written as `<ws>` so two runs' argv compare. */
async function run_argv(overrides: Partial<Parameters<typeof test_config>[0]>): Promise<string[][]> {
  const { workspace, cleanup } = temp_git_workspace();
  const fake = install_fake_claude();
  try {
    vi.stubEnv('VOLLEY_CLAUDE_BIN', fake.bin);
    vi.stubEnv('VOLLEY_AUTH_MODE', 'auto');
    const result = await run_volley(test_config({ ...overrides, workspace }), {
      renderer: silent_renderer(),
      install_signal_handlers: false,
    });
    expect(result.status).toBe('success');
    return fake.calls().map((call) => call.argv.map((arg) => arg.split(workspace).join('<ws>')));
  } finally {
    fake.remove();
    cleanup();
  }
}

/** Today's argv as the lean session sends it: `--append-system-prompt`'s
 * text moves to `--system-prompt`, after the seat's own flags and the lean
 * ones. */
function as_lean(argv: string[], tools: string): string[] {
  const at = argv.indexOf('--append-system-prompt');
  expect(at).toBeGreaterThan(-1);
  const system = argv[at + 1]!;
  return [
    ...argv.slice(0, at),
    ...argv.slice(at + 2),
    '--tools',
    tools,
    '--strict-mcp-config',
    '--mcp-config',
    '{"mcpServers":{}}',
    '--system-prompt',
    system,
  ];
}

describe('claude_cli seat argv under --lean-seats', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('changes only the critic, by its lean flags, and leaves the builder byte-for-byte', async () => {
    const [builder, critic] = await run_argv({});
    const [lean_builder, lean_critic] = await run_argv({ lean_seats: true });
    expect(lean_builder).toEqual(builder);
    expect(lean_critic).toEqual(as_lean(critic!, 'Read,Grep,Glob'));
    expect(lean_critic).not.toContain('--append-system-prompt');
  });

  it('gives a lean critic only its read rule, and no write tool or shell in its tools [C1]', async () => {
    const [, lean_critic] = await run_argv({ lean_seats: true });
    expect(flag_values(lean_critic!, '--allowedTools')).toEqual(['Read(/**)']);
    const tools = flag_values(lean_critic!, '--tools');
    expect(tools).toEqual(['Read,Grep,Glob']);
    for (const value of tools) {
      for (const denied of ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash']) {
        expect(value.split(','), denied).not.toContain(denied);
      }
    }
    expect(flag_values(lean_critic!, '--disallowedTools')).toEqual([
      'Write,Edit,MultiEdit,NotebookEdit,Bash',
    ]);
  });

  it('runs a critique\'s critic in the same lean session as a run\'s', async () => {
    const [, lean_critic] = await run_argv({ lean_seats: true });
    const { workspace, cleanup } = temp_git_workspace();
    const fake = install_fake_claude();
    try {
      vi.stubEnv('VOLLEY_CLAUDE_BIN', fake.bin);
      vi.stubEnv('VOLLEY_AUTH_MODE', 'auto');
      const result = await run_critique(test_config({ workspace, mode: 'critique', lean_seats: true }), {
        renderer: silent_renderer(),
        install_signal_handlers: false,
      });
      expect(result.status).toBe('success');
      const calls = fake.calls();
      expect(calls.map((call) => call.role)).toEqual(['critic']);
      const argv = calls[0]!.argv.map((arg) => arg.split(workspace).join('<ws>'));
      expect(flag_values(argv, '--tools')).toEqual(['Read,Grep,Glob']);
      expect(flag_values(argv, '--mcp-config')).toEqual(flag_values(lean_critic!, '--mcp-config'));
      expect(flag_values(argv, '--system-prompt')).toEqual(flag_values(lean_critic!, '--system-prompt'));
      expect(argv).not.toContain('--append-system-prompt');
      // The critique's prompt differs from a run's critic's; its flags don't.
      const flags = (args: string[]) => args.filter((arg) => arg.startsWith('--'));
      expect(flags(argv)).toEqual(flags(lean_critic!));
    } finally {
      fake.remove();
      cleanup();
    }
  });

  it('changes the prefilter and the critic by their lean flags, and leaves the builder byte-for-byte', async () => {
    const prefilter_on = { critic_prefilter: { model: 'haiku', effort: null } };
    const today = await run_argv(prefilter_on);
    const lean = await run_argv({ ...prefilter_on, lean_seats: true });
    expect(today).toHaveLength(3);
    const [builder, prefilter, critic] = today;
    expect(flag_values(prefilter!, '--model')).toEqual(['haiku']);
    expect(lean).toEqual([
      builder,
      as_lean(prefilter!, 'Read,Grep,Glob'),
      as_lean(critic!, 'Read,Grep,Glob'),
    ]);
    // What it keeps of today's call, on the argv the CLI gets [C1].
    const lean_prefilter = lean[1]!;
    expect(flag_values(lean_prefilter, '--allowedTools')).toEqual(['Read(/**)']);
    expect(flag_values(lean_prefilter, '--disallowedTools')).toEqual([
      'Write,Edit,MultiEdit,NotebookEdit,Bash',
    ]);
    expect(JSON.parse(flag_values(lean_prefilter, '--settings')[0]!)).toEqual(BLOCKS);
    expect(flag_values(lean_prefilter, '--setting-sources')).toEqual(['project,local']);
    expect(lean_prefilter).toContain('--json-schema');
  });

  it('changes the tester and the critic by their lean flags, and leaves the builder byte-for-byte', async () => {
    const tester_on = { tester: true, check: RED_THEN_GREEN, check_resolved: 'command' as const };
    const today = await run_argv(tester_on);
    const lean = await run_argv({ ...tester_on, lean_seats: true });
    expect(today).toHaveLength(3);
    const [tester, builder, critic] = today;
    expect(lean).toEqual([
      as_lean(tester!, 'Read,Grep,Glob,Edit,Write'),
      builder,
      as_lean(critic!, 'Read,Grep,Glob'),
    ]);
  });
});
