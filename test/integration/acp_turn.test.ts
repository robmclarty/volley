/**
 * One whole volley turn, the way an editor sees it: volley's acp config
 * served through fascicle's `acp_agent` to the SDK's own client, with both
 * seats on real engines against stand-in OpenRouter servers. The builder's
 * server scripts its calls: an edit the user allows, a command the user
 * rejects, then `finish`. The session stays in Manual, where it starts, and
 * volley runs uncontained with no opt-out, as a bare `volley acp` does, so
 * every call that acts asks first, the check included.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RequestPermissionRequest, SessionUpdate } from '@agentclientprotocol/sdk';
import { acp_agent } from 'fascicle/acp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { acp_base_config, acp_serve_config } from '../../src/acp.js';
import { answer_in_order, open_session, read_turn } from '../helpers/acp_client.js';
import { probe_landlock } from '../../src/landlock.js';
import { temp_git_workspace, temp_workspace } from '../helpers/harness.js';
import { close_servers } from '../helpers/http_server.js';
import { stub_openai } from '../helpers/openai_stub.js';
import type { StubTurn } from '../helpers/openai_stub.js';

const KEY = 'sk-or-test';

/** The check: it prints the file the builder wrote, and leaves a mark that
 * shows when it ran. */
const CHECK = 'cat hello.txt && touch checked.txt';

const WRITE = { path: 'hello.txt', content: 'hello\n' };
const RUN = { command: 'touch ran.txt' };
const FINISH = { summary: 'Wrote hello.txt; the command was refused.' };

const BUILDER_SCRIPT: StubTurn[] = [
  { text: 'Writing hello.txt.', tool_call: { id: 'call_write', name: 'write_file', input: WRITE } },
  { tool_call: { id: 'call_run', name: 'run_command', input: RUN } },
  { tool_call: { id: 'call_finish', name: 'finish', input: FINISH } },
];

const APPROVED = JSON.stringify({ verdict: 'approved', feedback: 'Looks good.', unmet_criteria: [] });

const ALLOW = { optionId: 'allow_once', name: 'Allow', kind: 'allow_once' };
const REJECT = { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' };

function message(text: string): SessionUpdate {
  return { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } };
}

function thought(text: string): SessionUpdate {
  return { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text } };
}

function text_content(text: string) {
  return [{ type: 'content', content: { type: 'text', text } }];
}

/** A card's three updates: opened pending, its input in, then closed. */
function card(
  id: string | undefined,
  opened: { title: string; kind: string },
  input: Record<string, unknown>,
  closed: unknown,
): unknown[] {
  return [
    { sessionUpdate: 'tool_call', toolCallId: id, status: 'pending', ...opened },
    { sessionUpdate: 'tool_call_update', toolCallId: id, status: 'in_progress', ...input },
    closed,
  ];
}

describe('a whole volley turn through acp_agent and the SDK client', () => {
  let state_home = '';

  beforeEach(() => {
    state_home = mkdtempSync(join(tmpdir(), 'volley-acp-state-'));
    // The engines read the key and their endpoints from the process.
    vi.stubEnv('OPENROUTER_API_KEY', KEY);
    vi.stubEnv('VOLLEY_OPENROUTER_URL', '');
    vi.stubEnv('VOLLEY_MODEL_HOST', '');
    vi.stubEnv('VOLLEY_PRICING_PATH', '');
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await close_servers();
    rmSync(state_home, { recursive: true, force: true });
  });

  it('asks before each act, lands the allowed edit, refuses the rejected command, checks, and ends with the summary', async () => {
    const builder_server = await stub_openai(BUILDER_SCRIPT);
    const critic_server = await stub_openai(APPROVED);
    const { workspace, cleanup } = temp_workspace();
    const stdout = vi.spyOn(process.stdout, 'write');
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const in_workspace = (name: string) => join(workspace, name);
    try {
      const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', OPENROUTER_API_KEY: KEY, XDG_STATE_HOME: state_home };
      const base = acp_base_config(
        {
          builder_provider: 'openrouter',
          builder_model: 'vendor/builder-model',
          builder_url: builder_server.url,
          critic_provider: 'openrouter',
          critic_model: 'vendor/critic-model',
          critic_url: critic_server.url,
          check: CHECK,
        },
        env,
      );
      const app = await acp_agent(acp_serve_config(base, { version: '1.2.3', env }));
      const permissions = answer_in_order(['allow_once', 'reject_once', 'allow_once']);
      // What each act had left on disk when it asked: nothing yet.
      const marks = ['hello.txt', 'ran.txt', 'checked.txt'];
      const on_disk_when_asked: string[][] = [];
      const session = await open_session(app, workspace, {
        on_permission: (request: RequestPermissionRequest) => {
          on_disk_when_asked.push(marks.filter((name) => existsSync(in_workspace(name))));
          return permissions.on_permission(request);
        },
      });

      await session.prompt('write hello.txt');
      const turn = await read_turn(session);

      expect(turn.stop_reason).toBe('end_turn');
      const ids = turn.updates.flatMap((update) =>
        update.sessionUpdate === 'tool_call' ? [update.toolCallId] : [],
      );
      expect(new Set(ids).size).toBe(4);
      const [write, run, finish, check] = ids;
      expect(turn.updates).toEqual([
        // fascicle titles the thread from its first prompt.
        { sessionUpdate: 'session_info_update', title: 'write hello.txt' },
        message('**Round 1**\n\n'),
        message('Writing hello.txt.'),
        ...card(
          write,
          { title: 'write_file', kind: 'edit' },
          { title: 'Write hello.txt', locations: [{ path: in_workspace('hello.txt') }], rawInput: WRITE },
          {
            sessionUpdate: 'tool_call_update',
            toolCallId: write,
            status: 'completed',
            rawOutput: 'created hello.txt',
            content: [{ type: 'diff', path: in_workspace('hello.txt'), oldText: null, newText: 'hello\n' }],
          },
        ),
        ...card(
          run,
          { title: 'run_command', kind: 'execute' },
          { title: RUN.command, rawInput: RUN },
          {
            sessionUpdate: 'tool_call_update',
            toolCallId: run,
            status: 'failed',
            content: text_content('tool_approval_denied'),
          },
        ),
        ...card(
          finish,
          { title: 'finish', kind: 'other' },
          { rawInput: FINISH },
          {
            sessionUpdate: 'tool_call_update',
            toolCallId: finish,
            status: 'completed',
            rawOutput: `finished: ${FINISH.summary}`,
          },
        ),
        ...card(
          check,
          { title: 'check', kind: 'execute' },
          { title: CHECK, rawInput: { command: CHECK } },
          {
            sessionUpdate: 'tool_call_update',
            toolCallId: check,
            status: 'completed',
            rawOutput: { ok: true, exit_code: 0, failing_slots: [] },
            content: text_content('```console\nhello\n[exit code 0]\n```'),
          },
        ),
        thought('\n\n**Round 1 verdict: approved**\n\nLooks good.'),
        message('\n\n**Converged** in 1 round. Last verdict: approved.'),
      ]);

      // The edit asked with its diff and an "always" for edits, and landed.
      const [edit_asked, command_asked, check_asked] = permissions.requests;
      expect(permissions.requests).toHaveLength(3);
      expect(edit_asked?.toolCall).toMatchObject({
        toolCallId: write,
        title: 'Write hello.txt',
        content: [{ type: 'diff', path: in_workspace('hello.txt'), oldText: null, newText: 'hello\n' }],
        rawInput: WRITE,
      });
      expect(edit_asked?.options).toEqual([
        ALLOW,
        { optionId: 'allow_always', name: 'Allow all edits this session', kind: 'allow_always' },
        REJECT,
      ]);
      expect(readFileSync(in_workspace('hello.txt'), 'utf8')).toBe('hello\n');

      // The command asked on its card, offering an "always" for that exact
      // command line, never ran, and the builder read why.
      expect(command_asked?.toolCall).toMatchObject({ toolCallId: run, title: RUN.command, rawInput: RUN });
      expect(command_asked?.options).toEqual([
        ALLOW,
        { optionId: 'allow_always', name: `Always allow \`${RUN.command}\` this session`, kind: 'allow_always' },
        REJECT,
      ]);
      expect(existsSync(in_workspace('ran.txt'))).toBe(false);
      expect(builder_server.seen.map(({ model }) => model)).toEqual(Array(3).fill('vendor/builder-model'));
      expect(builder_server.seen[2]?.messages.at(-1)).toEqual({
        role: 'tool',
        tool_call_id: 'call_run',
        content: JSON.stringify({ error: 'tool_approval_denied' }),
      });

      // The check asked on its own card, offering Allow and Reject alone, and
      // ran once allowed, on the edit that had landed.
      expect(check_asked?.toolCall).toMatchObject({ toolCallId: check, title: CHECK, rawInput: { command: CHECK } });
      expect(check_asked?.options).toEqual([ALLOW, REJECT]);
      expect(existsSync(in_workspace('checked.txt'))).toBe(true);
      expect(on_disk_when_asked).toEqual([[], ['hello.txt'], ['hello.txt']]);

      expect(critic_server.seen.map(({ model }) => model)).toEqual(['vendor/critic-model']);
      expect(existsSync(in_workspace('.volley'))).toBe(false);
      expect(readdirSync(join(state_home, 'volley'))).toHaveLength(1);
      expect(stdout).not.toHaveBeenCalled();
    } finally {
      cleanup();
    }
  });

});

/** Whether this host holds a command away from the state root: the
 * `sandbox-exec` profile on macOS, Landlock on Linux. */
const holds_here =
  process.platform === 'darwin' || (process.platform === 'linux' && probe_landlock().ok);

/** The full run's one item, and the test the tester writes for it. */
const ITEM = { kind: 'S', slug: 'hello-written', text: 'running the tool leaves hello.txt holding hello' };
const TEST_FILE = 'test/hello.test.sh';
const TEST_WRITE = { path: TEST_FILE, content: 'grep -q hello hello.txt\n' };
const TESTS = {
  tests: [{ item: 'S1', files: [TEST_FILE], command: `sh ${TEST_FILE}`, checks: 'hello.txt holds hello' }],
  untested: [],
};
const VERIFY_RUN = { command: 'cat hello.txt' };
const REPORT = {
  results: [{ item: 'S1', status: 'pass', command: VERIFY_RUN.command, saw: 'hello' }],
  findings: [],
};

describe('a full run from the editor, under volley acp --verify always', () => {
  let state_home = '';

  beforeEach(() => {
    // Outside the temp directory a workspace sits in, and real, so the
    // sandbox's deny matches the path a command names.
    state_home = realpathSync(mkdtempSync(join(tmpdir(), 'volley-acp-full-state-')));
    vi.stubEnv('OPENROUTER_API_KEY', KEY);
    vi.stubEnv('VOLLEY_OPENROUTER_URL', '');
    vi.stubEnv('VOLLEY_MODEL_HOST', '');
    vi.stubEnv('VOLLEY_PRICING_PATH', '');
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await close_servers();
    rmSync(state_home, { recursive: true, force: true });
  });

  it('refuses a claude_cli verifier, whose commands would never reach the editor', () => {
    const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', OPENROUTER_API_KEY: KEY, XDG_STATE_HOME: state_home };
    const flags = {
      builder_provider: 'openrouter',
      builder_model: 'vendor/builder-model',
      critic_provider: 'openrouter',
      critic_model: 'vendor/critic-model',
      verify: 'always',
      // The fixture's check is red until the build, by design (D67 (seed-gate-first)).
      seed_gate: 'red-ok',
    } as const;
    expect(() => acp_base_config({ ...flags, verify_provider: 'claude_cli' }, env)).toThrow(
      /refuses a claude_cli verifier/,
    );
  });

  it.runIf(holds_here)("refuses at startup where the hidden tests' copies can't have a root of their own", () => {
    // A file sits where the root beside the state root would be made.
    writeFileSync(join(state_home, 'volley-hidden-runs'), '');
    const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', OPENROUTER_API_KEY: KEY, XDG_STATE_HOME: state_home };
    const refused = (): unknown =>
      acp_base_config(
        {
          builder_provider: 'openrouter',
          builder_model: 'vendor/builder-model',
          critic_provider: 'openrouter',
          critic_model: 'vendor/critic-model',
          verify: 'always',
        },
        env,
      );
    expect(refused).toThrow(/hidden test's copy of the build in a root of its own.*could not be made/);
    expect(refused).toThrow(expect.objectContaining({ kind: 'config_error' }));
  });

  it.runIf(holds_here)(
    'asks before every command, runs each allowed one with the state root out of reach, shows each seat, and ends on the per-item verdict',
    async () => {
      const state_root = join(state_home, 'volley');
      // The builder writes hello.txt, then tries to read the state root.
      const peek = { command: `cat hello.txt && ls ${state_root}` };
      const builder_server = await stub_openai([
        { text: 'Writing hello.txt.', tool_call: { id: 'call_write', name: 'write_file', input: WRITE } },
        { tool_call: { id: 'call_peek', name: 'run_command', input: peek } },
        { tool_call: { id: 'call_finish', name: 'finish', input: FINISH } },
      ]);
      // The seats on the critic's server, in the order the run calls them.
      const seats_server = await stub_openai([
        { text: JSON.stringify({ items: [ITEM] }) },
        { tool_call: { id: 'call_test', name: 'write_file', input: TEST_WRITE } },
        { text: JSON.stringify(TESTS) },
        { text: JSON.stringify({ leads: [] }) },
        { tool_call: { id: 'call_verifier_peek', name: 'bash', input: { command: `ls ${state_root}` } } },
        { tool_call: { id: 'call_verify', name: 'bash', input: VERIFY_RUN } },
        { text: JSON.stringify(REPORT) },
      ]);
      const { workspace, cleanup } = temp_git_workspace();
      vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      const stdout = vi.spyOn(process.stdout, 'write');
      try {
        writeFileSync(join(workspace, 'README.md'), 'the seed\n');
        mkdirSync(join(workspace, 'test'));
        spawnSync('git', ['add', '-A'], { cwd: workspace });
        spawnSync('git', ['commit', '-q', '-m', 'seed'], { cwd: workspace });
        const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', OPENROUTER_API_KEY: KEY, XDG_STATE_HOME: state_home };
        const base = acp_base_config(
          {
            builder_provider: 'openrouter',
            builder_model: 'vendor/builder-model',
            builder_url: builder_server.url,
            critic_provider: 'openrouter',
            critic_model: 'vendor/critic-model',
            critic_url: seats_server.url,
            check: `for f in test/*.test.sh; do sh "$f" || exit 1; done`,
            verify: 'always',
            // The fixture's check is red until the build, by design (D67 (seed-gate-first)).
            seed_gate: 'red-ok',
          },
          env,
        );
        const app = await acp_agent(acp_serve_config(base, { version: '1.2.3', env }));
        const permissions = answer_in_order(Array(7).fill('allow_once'));
        const session = await open_session(app, workspace, { on_permission: permissions.on_permission });

        await session.prompt('write hello.txt');
        const turn = await read_turn(session);
        expect(turn.stop_reason).toBe('end_turn');

        // The seed gate (D67 (seed-gate-first)), the tester's test on the
        // seed (D60 (acp-tester-held)), the builder's edit and command, the
        // check, and the verifier's command each asked, the commands as the
        // seats wrote them.
        expect(permissions.requests.map((request) => request.toolCall.rawInput)).toEqual([
          { command: base.check },
          { command: `sh ${TEST_FILE}` },
          WRITE,
          peek,
          { command: base.check },
          { command: `ls ${state_root}` },
          VERIFY_RUN,
        ]);

        // The allowed command ran, but the state root was out of its reach.
        const peeked = builder_server.seen[2]?.messages.at(-1) as { content: string } | undefined;
        expect(peeked?.content).toContain('hello');
        const denied = process.platform === 'darwin' ? /Operation not permitted/ : /Permission denied/;
        expect(peeked?.content).toMatch(denied);
        // The verifier's own shell is held the same way.
        const verifier_peeked = seats_server.seen[5]?.messages.at(-1) as { content: string } | undefined;
        expect(verifier_peeked?.content).toMatch(denied);

        // Each seat opens its own part of the reply, and the turn ends on the
        // verdict, item by item.
        const said = turn.updates.flatMap((update) =>
          update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text' ? [update.content.text] : [],
        );
        const headings = said.filter((text) => /^\n\n\*\*[A-Z][a-z]+\*\*\n\n$/.test(text)).map((text) => text.trim());
        expect(headings).toEqual(['**Contract**', '**Tests**', '**Review**', '**Verifier**']);
        expect(said.indexOf('\n\n**Contract**\n\n')).toBeLessThan(said.indexOf('**Round 1**\n\n'));
        expect(said.at(-1)).toBe(
          '\n\n**Satisfied** in 1 round.\n\n- S1 (hello-written): pass, `cat hello.txt` showed: hello',
        );
        expect(stdout).not.toHaveBeenCalled();
      } finally {
        cleanup();
      }
    },
  );

  it.runIf(holds_here)(
    "holds the harness's own re-runs of a verifier's command out of the state root and the hidden copies' root, on the build and on the seed, asking again only for a command the person never allowed",
    async () => {
      const state_root = join(state_home, 'volley');
      const hidden_root = join(state_home, 'volley-hidden-runs');
      // The verifier's command tries both roots, then shows the item: it
      // exits 0 on the build and 1 on the seed, which holds no hello.txt.
      const verify_run = { command: `ls ${hidden_root}; ls ${state_root}; cat hello.txt` };
      // A finding whose command the seat reports and never ran, so the
      // person never saw it. It exits 0, which refutes the finding.
      const UNRUN = { slug: 'never-ran', text: 'hello.txt is missing', command: 'test -f hello.txt', saw: 'no such file' };
      const builder_server = await stub_openai([
        { text: 'Writing hello.txt.', tool_call: { id: 'call_write', name: 'write_file', input: WRITE } },
        { tool_call: { id: 'call_finish', name: 'finish', input: FINISH } },
      ]);
      const seats_server = await stub_openai([
        { text: JSON.stringify({ items: [ITEM] }) },
        { tool_call: { id: 'call_test', name: 'write_file', input: TEST_WRITE } },
        { text: JSON.stringify(TESTS) },
        { text: JSON.stringify({ leads: [] }) },
        { tool_call: { id: 'call_verify', name: 'bash', input: verify_run } },
        {
          text: JSON.stringify({
            results: [{ item: 'S1', status: 'pass', command: verify_run.command, saw: 'hello' }],
            findings: [UNRUN],
          }),
        },
      ]);
      const { workspace, cleanup } = temp_git_workspace();
      vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      try {
        writeFileSync(join(workspace, 'README.md'), 'the seed\n');
        mkdirSync(join(workspace, 'test'));
        spawnSync('git', ['add', '-A'], { cwd: workspace });
        spawnSync('git', ['commit', '-q', '-m', 'seed'], { cwd: workspace });
        const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', OPENROUTER_API_KEY: KEY, XDG_STATE_HOME: state_home };
        const base = acp_base_config(
          {
            builder_provider: 'openrouter',
            builder_model: 'vendor/builder-model',
            builder_url: builder_server.url,
            critic_provider: 'openrouter',
            critic_model: 'vendor/critic-model',
            critic_url: seats_server.url,
            check: `for f in test/*.test.sh; do sh "$f" || exit 1; done`,
            verify: 'always',
            seed_gate: 'red-ok',
          },
          env,
        );
        const app = await acp_agent(acp_serve_config(base, { version: '1.2.3', env }));
        const permissions = answer_in_order(Array(8).fill('allow_once'));
        const session = await open_session(app, workspace, { on_permission: permissions.on_permission });

        await session.prompt('write hello.txt');
        const turn = await read_turn(session);
        expect(turn.stop_reason).toBe('end_turn');

        // The verifier's command asked once, when the seat ran it, and the
        // harness's two re-runs of it, on the build and on the seed, asked
        // for nothing more. The command no one allowed asked before its
        // re-run, on a prompt that says what it is (D77 (reruns-held)).
        expect(permissions.requests.map((request) => request.toolCall.rawInput)).toEqual([
          { command: base.check },
          { command: `sh ${TEST_FILE}` },
          WRITE,
          { command: base.check },
          verify_run,
          { command: UNRUN.command },
        ]);
        expect(permissions.requests.at(-1)?.toolCall.title).toBe(`re-run on the build: ${UNRUN.command}`);
        expect(permissions.requests.at(-1)?.options).toEqual([ALLOW, REJECT]);

        // Each re-run was denied both roots, and the pass still counts: it
        // reproduced on the build and failed on the seed.
        const [run_id] = readdirSync(state_root);
        const evidence = JSON.parse(readFileSync(join(state_root, run_id ?? '', 'evidence', 'S1.json'), 'utf8')) as {
          status: string;
          check: { outcome: string; attempts: Array<{ exit_code: number; output: string }>; on_seed: { exit_code: number; output: string } };
        };
        expect(evidence.status).toBe('pass');
        expect(evidence.check).toMatchObject({ outcome: 'reproduced', attempts: [{ exit_code: 0 }], on_seed: { exit_code: 1 } });
        const denied = process.platform === 'darwin' ? /Operation not permitted/ : /Permission denied/;
        for (const run of [evidence.check.attempts[0], evidence.check.on_seed]) {
          const lines = (run?.output ?? '').split('\n');
          expect(lines.find((line) => line.includes(hidden_root))).toMatch(denied);
          expect(lines.find((line) => line.includes(state_root) && !line.includes(hidden_root))).toMatch(denied);
        }
        expect(evidence.check.attempts[0]?.output).toContain('hello');

        const said = turn.updates.flatMap((update) =>
          update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text' ? [update.content.text] : [],
        );
        expect(said.at(-1)).toContain('**Satisfied** in 1 round.');
      } finally {
        cleanup();
      }
    },
  );

  it.runIf(holds_here)(
    "asks before each of the tester's tests, holds each out of the state root, and runs a hidden test in a copy no other command can reach, on a card naming its item alone",
    async () => {
      const state_root = join(state_home, 'volley');
      // Where a hidden test's copies are made: beside the state root (D61
      // (hidden-copies-own-root)).
      const hidden_root = join(state_home, 'volley-hidden-runs');
      // Three items: one whose test the person allows, one whose test they
      // reject, and a guard whose test says where it runs and tries the state
      // root, passing only when that is denied.
      const items = [
        ITEM,
        { kind: 'S', slug: 'hello-not-empty', text: 'hello.txt is not empty' },
        { kind: 'C', slug: 'readme-kept', text: 'the README keeps its line' },
      ];
      const held_file = 'test/held.test.sh';
      const extra_file = 'test/extra.test.sh';
      const plan = {
        tests: [
          { item: 'S1', files: [TEST_FILE], command: `sh ${TEST_FILE}`, checks: 'hello.txt holds hello' },
          { item: 'S2', files: [extra_file], command: `sh ${extra_file}`, checks: 'hello.txt is not empty' },
          { item: 'C1', files: [held_file], command: `sh ${held_file}`, checks: 'the state root is out of reach' },
        ],
        untested: [],
      };
      // The builder writes hello.txt, then tries the hidden copies' root.
      const peek = { command: `ls ${hidden_root}` };
      const builder_server = await stub_openai([
        { text: 'Writing hello.txt.', tool_call: { id: 'call_write', name: 'write_file', input: WRITE } },
        { tool_call: { id: 'call_peek', name: 'run_command', input: peek } },
        { tool_call: { id: 'call_finish', name: 'finish', input: FINISH } },
      ]);
      const verify_runs = [VERIFY_RUN, { command: 'test -s hello.txt' }, { command: 'grep -q seed README.md' }];
      const report = {
        results: [
          { item: 'S1', status: 'pass', command: verify_runs[0]?.command, saw: 'hello' },
          { item: 'S2', status: 'pass', command: verify_runs[1]?.command, saw: 'exit 0' },
          { item: 'C1', status: 'pass', command: verify_runs[2]?.command, saw: 'exit 0' },
        ],
        findings: [],
      };
      // The seats on the critic's server, in the order the run calls them:
      // the contract, the tester (five calls), the review, the verifier.
      const tester_calls = 4;
      const seats_server = await stub_openai([
        { text: JSON.stringify({ items }) },
        { tool_call: { id: 'call_test_1', name: 'write_file', input: TEST_WRITE } },
        { tool_call: { id: 'call_test_2', name: 'write_file', input: { path: extra_file, content: 'test -s hello.txt\n' } } },
        {
          tool_call: {
            id: 'call_test_3',
            name: 'write_file',
            input: { path: held_file, content: `pwd\n! ls "${state_root}"\n` },
          },
        },
        { text: JSON.stringify(plan) },
        { text: JSON.stringify({ leads: [] }) },
        ...verify_runs.map((input, index) => ({ tool_call: { id: `call_verify_${String(index)}`, name: 'bash', input } })),
        { text: JSON.stringify(report) },
      ]);
      const { workspace, cleanup } = temp_git_workspace();
      vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      try {
        writeFileSync(join(workspace, 'README.md'), 'the seed\n');
        spawnSync('git', ['add', '-A'], { cwd: workspace });
        spawnSync('git', ['commit', '-q', '-m', 'seed'], { cwd: workspace });
        const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', OPENROUTER_API_KEY: KEY, XDG_STATE_HOME: state_home };
        const base = acp_base_config(
          {
            builder_provider: 'openrouter',
            builder_model: 'vendor/builder-model',
            builder_url: builder_server.url,
            critic_provider: 'openrouter',
            critic_model: 'vendor/critic-model',
            critic_url: seats_server.url,
            check: 'cat hello.txt',
            verify: 'always',
            // Every accepted test is hidden, so both that run do so as a
            // hidden test does.
            hidden_share: 1,
            seed_gate: 'red-ok',
          },
          env,
        );
        const app = await acp_agent(acp_serve_config(base, { version: '1.2.3', env }));
        const answers = Array<string>(12).fill('allow_once');
        // The person rejects the second seed-check command.
        answers[2] = 'reject_once';
        const permissions = answer_in_order(answers);
        const session = await open_session(app, workspace, { on_permission: permissions.on_permission });

        await session.prompt('write hello.txt');
        const turn = await read_turn(session);
        expect(turn.stop_reason).toBe('end_turn');

        // The seed gate, each seed-check command as the tester wrote it, the
        // builder's edit and command, the check, each hidden test by its
        // item's id alone, and the verifier's commands.
        expect(permissions.requests.map((request) => request.toolCall.rawInput)).toEqual([
          { command: base.check },
          { command: `sh ${TEST_FILE}` },
          { command: `sh ${extra_file}` },
          { command: `sh ${held_file}` },
          WRITE,
          peek,
          { command: base.check },
          { item: 'S1' },
          { item: 'C1' },
          ...verify_runs,
        ]);

        // A hidden test's card names its item and offers Allow and Reject
        // alone; nothing of its command, its path or its files is on it.
        const hidden_cards = permissions.requests.slice(7, 9);
        expect(hidden_cards.map((request) => request.toolCall.title)).toEqual([
          'hidden test for S1',
          'hidden test for C1',
        ]);
        expect(hidden_cards.map((request) => request.options)).toEqual([
          [ALLOW, REJECT],
          [ALLOW, REJECT],
        ]);
        const shown = JSON.stringify(hidden_cards);
        for (const secret of [TEST_FILE, held_file, 'grep -q hello', 'pwd', state_root, hidden_root]) {
          expect(shown).not.toContain(secret);
        }

        const [run_id] = readdirSync(state_root);
        const run_dir = join(state_root, run_id ?? '');
        const denied = process.platform === 'darwin' ? /Operation not permitted/ : /Permission denied/;

        // The rejected seed-check command never ran, and its test is one that
        // can't run. The guard listed the state root on the seed and was
        // denied, which is what made it pass there.
        const seed_check = JSON.parse(readFileSync(join(run_dir, 'tests', 'seed_check.json'), 'utf8')) as {
          accepted: Array<{ item: string; seen_to_fail: boolean; seed: { output?: string } }>;
          rejected: Array<{ item: string; rejected: string; reason: string; seed: { kind: string } }>;
        };
        expect(seed_check.rejected).toMatchObject([
          { item: 'S2', rejected: 'unrunnable', reason: expect.stringMatching(/asked to run and was rejected/), seed: { kind: 'not_started' } },
        ]);
        expect(seed_check.accepted.map((test) => [test.item, test.seen_to_fail])).toEqual([
          ['S1', true],
          ['C1', false],
        ]);
        expect(seed_check.accepted[1]?.seed.output).toMatch(denied);
        expect(existsSync(join(workspace, extra_file))).toBe(false);

        // Each hidden test ran in a copy under the root beside the state
        // root, and the guard's listing of the state root was denied there
        // too.
        const hidden_run = JSON.parse(readFileSync(join(run_dir, 'iterations', '001', 'hidden.json'), 'utf8')) as {
          tests: Array<{ item: string; passed: boolean; output: string }>;
        };
        expect(hidden_run.tests.map((test) => [test.item, test.passed])).toEqual([
          ['S1', true],
          ['C1', true],
        ]);
        const guard = hidden_run.tests[1]?.output ?? '';
        expect(guard.split('\n')[0]).toContain(`${hidden_root}/volley-hidden-`);
        expect(guard).toMatch(denied);
        // The copies are gone, and none was ever under the state root.
        expect(readdirSync(hidden_root)).toEqual([]);
        expect(existsSync(join(state_root, '.hidden-runs'))).toBe(false);

        // The builder's approved command ran, and the hidden copies' root
        // was out of its reach.
        const peeked = builder_server.seen[2]?.messages.at(-1) as { content: string } | undefined;
        expect(peeked?.content).toMatch(denied);

        // No seat called after the tester heard of a hidden test: not its
        // path, its command or its body.
        const after_tester = [...builder_server.seen, ...seats_server.seen.slice(1 + tester_calls)];
        expect(after_tester).toHaveLength(3 + 1 + verify_runs.length + 1);
        const heard = JSON.stringify(after_tester);
        for (const secret of [TEST_FILE, held_file, 'grep -q hello', 'hidden test for']) {
          expect(heard).not.toContain(secret);
        }

        const said = turn.updates.flatMap((update) =>
          update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text' ? [update.content.text] : [],
        );
        expect(said.at(-1)).toContain('**Satisfied** in 1 round.');
      } finally {
        cleanup();
      }
    },
  );
});
