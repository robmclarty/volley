/**
 * `--lean-seats` at the engine boundary: a lean read-mostly `claude_cli`
 * seat's call differs from today's only in its argv (the system prompt moves
 * from `system` to `--system-prompt`, and the lean flags follow the seat's
 * own), and with the flag off, or on any other provider, the call is today's.
 */
import { describe, expect, it } from 'vitest';
import { run } from 'fascicle';
import type { GenerateOptions } from 'fascicle';
import {
  CRITIC_DISALLOWED_TOOLS,
  LEAN_SEAT_TOOLS,
  lean_seat_call,
  lean_session_args,
  settings_args,
} from '../../src/claude_cli_permissions.js';
import { make_critic_tools_step } from '../../src/critic/run.js';
import { make_tester_step } from '../../src/tester/run.js';
import type { CriticProvider, ResolvedConfig } from '../../src/types.js';
import { temp_workspace, test_config } from '../helpers/harness.js';
import { approve_reply, mock_engine } from '../helpers/mock_engine.js';

const LEAN_FLAGS = ['--tools', '--strict-mcp-config', '--mcp-config', '--system-prompt'];

type Seat = 'critic' | 'tester' | 'prefilter';

/** The prefilter every prefilter call here runs: its own model and effort,
 * never the critic's. */
const PREFILTER = { model: 'haiku', effort: 'low' } as const;

/** The options one seat's call reached the engine with. A prefilter's is the
 * critic's tool-bearing step built for the prefilter seat. */
async function seat_call(
  seat: Seat,
  overrides: Partial<ResolvedConfig>,
  workspace: string,
): Promise<GenerateOptions<unknown>> {
  const engine = mock_engine(() =>
    seat === 'tester' ? { content: 'wrote test/a.test.js' } : approve_reply(),
  );
  const config = test_config({
    workspace,
    tester: seat === 'tester',
    ...(seat === 'prefilter' ? { critic_prefilter: PREFILTER } : {}),
    ...overrides,
  });
  const deps = { engine, config, on_chunk: () => undefined };
  const options = { install_signal_handlers: false };
  if (seat === 'tester') await run(make_tester_step(deps), 'write it', options);
  else await run(make_critic_tools_step({ ...deps, seat }), 'review it', options);
  const [call] = engine.calls;
  if (call === undefined) throw new Error('no call');
  return call.opts;
}

type ClaudeOptions = { allowed_tools: string[]; extra_args: string[] };

function claude_options(opts: GenerateOptions<unknown>): ClaudeOptions {
  return (opts.provider_options as { claude_cli: ClaudeOptions }).claude_cli;
}

/** A call's data, without the run's own handles (its abort signal and
 * trajectory, and the stream callback), which are fresh each run. */
function data_of(opts: GenerateOptions<unknown>): Record<string, unknown> {
  const { abort: _abort, trajectory: _trajectory, on_chunk: _on_chunk, ...rest } = opts;
  return rest;
}

/** Every value passed after `flag`. */
function flag_values(argv: ReadonlyArray<string>, flag: string): string[] {
  return argv.flatMap((arg, i) => (arg === flag && i + 1 < argv.length ? [argv[i + 1]!] : []));
}

describe('lean_seat_call', () => {
  const call = {
    provider: 'claude_cli',
    model: 'opus',
    system: 'judge it',
    provider_options: { claude_cli: { allowed_tools: ['Read(/**)'], extra_args: ['--x', 'y'] } },
  };

  it('hands back the very call it was given when off', () => {
    expect(lean_seat_call('critic', false, call)).toBe(call);
  });

  it('hands back the very call on any provider but claude_cli', () => {
    for (const provider of ['ollama', 'lmstudio', 'openrouter']) {
      const local = { ...call, provider };
      expect(lean_seat_call('critic', true, local)).toBe(local);
    }
  });

  it('moves the system prompt into --system-prompt and adds the lean flags after the seat’s own', () => {
    expect(lean_seat_call('tester', true, call)).toEqual({
      provider: 'claude_cli',
      model: 'opus',
      provider_options: {
        claude_cli: {
          allowed_tools: ['Read(/**)'],
          extra_args: [
            '--x',
            'y',
            '--tools',
            'Read,Grep,Glob,Edit,Write',
            '--strict-mcp-config',
            '--mcp-config',
            '{"mcpServers":{}}',
            '--system-prompt',
            'judge it',
          ],
        },
      },
    });
  });

  it('gives the critic, the prefilter, the contract seat and the review seat the same reads, and the tester those and its writes', () => {
    expect(LEAN_SEAT_TOOLS).toEqual({
      critic: 'Read,Grep,Glob',
      prefilter: 'Read,Grep,Glob',
      tester: 'Read,Grep,Glob,Edit,Write',
      contract: 'Read,Grep,Glob',
      review: 'Read,Grep,Glob',
    });
    expect(lean_session_args('critic', '')).not.toContain('--system-prompt');
  });
});

describe('a lean critic', () => {
  it('holds no write tool and no Bash, and keeps its deny list', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const argv = claude_options(await seat_call('critic', { lean_seats: true }, workspace)).extra_args;
      const tools = flag_values(argv, '--tools');
      expect(tools).toEqual(['Read,Grep,Glob']);
      for (const denied of CRITIC_DISALLOWED_TOOLS.split(',')) {
        expect(tools[0]!.split(',')).not.toContain(denied);
      }
      expect(tools[0]!.split(',')).not.toContain('Write');
      expect(flag_values(argv, '--disallowedTools')).toEqual([CRITIC_DISALLOWED_TOOLS]);
    } finally {
      cleanup();
    }
  });
});

describe('a lean prefilter', () => {
  it("carries the prefilter's lean flags after the critic's own, on its own model and effort", async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const critic = await seat_call('critic', {}, workspace);
      const lean = await seat_call('prefilter', { lean_seats: true }, workspace);
      expect(lean).not.toHaveProperty('system');
      expect(claude_options(lean)).toEqual({
        allowed_tools: ['Read(/**)'],
        extra_args: [
          '--disallowedTools',
          CRITIC_DISALLOWED_TOOLS,
          ...settings_args(),
          '--tools',
          'Read,Grep,Glob',
          '--strict-mcp-config',
          '--mcp-config',
          '{"mcpServers":{}}',
          '--system-prompt',
          critic.system,
        ],
      });
      // The schema stays, so the CLI still gets --json-schema.
      expect(lean.schema).toBe(critic.schema);
      expect([lean.model, lean.effort]).toEqual([PREFILTER.model, PREFILTER.effort]);
    } finally {
      cleanup();
    }
  });

  it('makes the call the critic prefilter made before, with the flag off', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const critic = await seat_call('critic', {}, workspace);
      const off = await seat_call('prefilter', { lean_seats: false }, workspace);
      expect(off.system).toBe(critic.system);
      expect(off.provider_options).toEqual({
        claude_cli: {
          allowed_tools: ['Read(/**)'],
          extra_args: ['--disallowedTools', CRITIC_DISALLOWED_TOOLS, ...settings_args()],
        },
      });
      // The critic's call but for the prefilter's own model and effort.
      const { model: _model, ...critic_rest } = data_of(critic);
      const { model, effort, ...off_rest } = data_of(off);
      expect([model, effort]).toEqual([PREFILTER.model, PREFILTER.effort]);
      expect(off_rest).toEqual(critic_rest);
    } finally {
      cleanup();
    }
  });
});

describe.each<Seat>(['critic', 'tester', 'prefilter'])('the %s on claude_cli', (seat) => {
  it('differs under --lean-seats only by the system prompt moving and the lean flags', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const today = await seat_call(seat, {}, workspace);
      const lean = await seat_call(seat, { lean_seats: true }, workspace);
      const system = today.system;
      if (typeof system !== 'string') throw new Error('today’s seat sends no system prompt');
      expect(lean).not.toHaveProperty('system');

      const today_cli = claude_options(today);
      const lean_cli = claude_options(lean);
      expect(lean_cli.allowed_tools).toEqual(today_cli.allowed_tools);
      expect(lean_cli.extra_args).toEqual([
        ...today_cli.extra_args,
        ...lean_session_args(seat, system),
      ]);
      // Today's seat sends none of them.
      for (const flag of LEAN_FLAGS) expect(today_cli.extra_args).not.toContain(flag);

      // Everything else is the same call: model, schema, effort, prompt.
      const { system: _system, provider_options: _today_options, ...today_rest } = data_of(today);
      const { provider_options: _lean_options, ...lean_rest } = data_of(lean);
      expect(lean_rest).toEqual(today_rest);
    } finally {
      cleanup();
    }
  });

  it('keeps its effort under --lean-seats', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const lean = await seat_call(seat, { lean_seats: true, critic_effort: 'high' }, workspace);
      // The prefilter's effort is its own, never the critic's.
      expect(lean.effort).toBe(seat === 'prefilter' ? PREFILTER.effort : 'high');
    } finally {
      cleanup();
    }
  });
});

describe.each<[Seat, CriticProvider]>([
  ['critic', 'lmstudio'],
  ['critic', 'openrouter'],
  ['tester', 'lmstudio'],
  ['prefilter', 'ollama'],
  ['prefilter', 'lmstudio'],
])('the %s on %s', (seat, critic_provider) => {
  it('makes the same call with lean_seats set as without it', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const today = await seat_call(seat, { critic_provider }, workspace);
      const lean = await seat_call(seat, { critic_provider, lean_seats: true }, workspace);
      expect(lean.system).toBe(today.system);
      expect(lean.provider_options).toBeUndefined();
      expect(lean.tools?.map((tool) => tool.name)).toEqual(today.tools?.map((tool) => tool.name));
      const strip = (opts: GenerateOptions<unknown>) => {
        const { tools: _tools, ...rest } = data_of(opts);
        return rest;
      };
      expect(strip(lean)).toEqual(strip(today));
    } finally {
      cleanup();
    }
  });
});
