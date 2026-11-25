/**
 * D55 (landlock-in-container)'s fallback, the hidden tests held on the host
 * (D57 (fallback-on-a-mac)): under `volley contain` the builder's container
 * holds no hidden test file, path or output at any point; the host half
 * writes the tests in a seat container of its own, keeps the hidden share,
 * and runs each hidden test alone in a hardened container of its own over a
 * copy of the build, and of a failed one the next builder hears only its
 * item's id and text. On a Mac's Docker Desktop share a contained full run is
 * taken this way, a workspace on a native Linux mount keeps step 48's
 * Landlock path, and a run without `--verify always` starts as it does today
 * (C2 (baseline-holds)).
 *
 * The containers are stood in for: the builder's runs the full run's flow in
 * this process with the builder's container's environment, the seat's runs
 * `run_tests_seat` in this process, and each hidden test's runs
 * `volley hidden-test` as a child process, with the folders each would have
 * mounted. The docker argv each would have started is checked as it is.
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { run } from 'fascicle';
import { resolve_config } from '../../src/config.js';
import { parse_items } from '../../src/contract/index.js';
import { exit_code_for_error } from '../../src/exit_codes.js';
import { build_flow, red_first_step } from '../../src/flow.js';
import type { LoopOutcome } from '../../src/flow.js';
import {
  build_fingerprint,
  EXIT_HIDDEN_HARNESS,
  HANDOFF_DIR_ENV,
  HIDDEN_HOST_ENV,
  host_half_folders,
  refuse_share_in_container,
  request_hidden,
  run_host_half,
  run_tests_seat,
} from '../../src/hidden_host.js';
import type { ContainerJob, ContainerRunner, HostHalfOptions } from '../../src/hidden_host.js';
import { builder_confinement } from '../../src/landlock.js';
import type { LandlockProbe } from '../../src/landlock.js';
import { initial_state } from '../../src/loop_state.js';
import { check_confinement } from '../../src/phases.js';
import type { TestsOutput } from '../../src/tester/run.js';
import type { ContractItem, LoopState, ResolvedConfig } from '../../src/types.js';
import { iteration_dir, run_state_dir } from '../../src/workspace.js';
import { cli_env, spawn_cli } from '../helpers/cli.js';
import { silent_renderer, temp_git_workspace, test_config } from '../helpers/harness.js';
import { mock_engine, prompt_text } from '../helpers/mock_engine.js';
import type { MockReply } from '../helpers/mock_engine.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

const tool_ctx = { abort: new AbortController().signal, tool_call_id: 't', step_index: 0 } as const;

function git(workspace: string, args: string[]): string {
  const result = spawnSync('git', args, { cwd: workspace, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function write(root: string, path: string, content: string): void {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), content);
}

function items_of(markdown: string): ContractItem[] {
  const parsed = parse_items(markdown, 'contract');
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.value;
}

const NAMES = { S1: 'alpha', S2: 'beta', S3: 'gamma' } as const;
type ItemId = keyof typeof NAMES;
const IDS = Object.keys(NAMES) as ItemId[];
const ITEMS = items_of(IDS.map((id) => `- **${id} (${NAMES[id]})**: the ${NAMES[id]} file is written.`).join('\n'));

/** Planted in each test's path, body and output, so the hidden one is found
 * anywhere that holds it. */
const sentinel = (id: ItemId): string => `HIDDEN-${id}-c0ffee`;
const test_path = (id: ItemId): string => `test/${NAMES[id]}-${sentinel(id)}.test.sh`;
const test_body = (id: ItemId): string =>
  `# ${sentinel(id)} body\necho "OUT-${sentinel(id)}"\ntest -f src/${NAMES[id]}.txt\n`;
const feature = (id: ItemId): string => `src/${NAMES[id]}.txt`;
const CHECK = 'for f in test/*.test.sh; do sh "$f" || exit 1; done';

/** What `run_volley` writes in the builder's container before any seat
 * runs: the run's config, whose round budget caps the hidden runs. */
function write_run_config(config: ResolvedConfig): void {
  writeFileSync(join(run_state_dir(config), 'config.json'), JSON.stringify({ max_iterations: 3, worktree: false }));
}

/** Every file under `root`, `.git` aside, with its content. */
function files_under(root: string, prefix = ''): Array<{ path: string; content: string }> {
  if (!existsSync(join(root, prefix))) return [];
  return readdirSync(join(root, prefix)).flatMap((name) => {
    const path = prefix === '' ? name : `${prefix}/${name}`;
    if (path === '.git') return [];
    const full = join(root, path);
    return statSync(full).isDirectory() ? files_under(root, path) : [{ path, content: readFileSync(full, 'utf8') }];
  });
}

type Fixture = { workspace: string; state_dir: string; config: ResolvedConfig; cleanup: () => void };

function fixture(): Fixture {
  const made = temp_git_workspace();
  write(made.workspace, 'README.md', 'the seed\n');
  git(made.workspace, ['add', '-A']);
  git(made.workspace, ['commit', '-q', '-m', 'seed']);
  const state_dir = realpathSync(mkdtempSync(join(tmpdir(), 'volley-host-half-state-')));
  const config = test_config({
    workspace: made.workspace,
    state_dir,
    verify: 'always',
    critic_preset: 'none',
    critic_provider: 'lmstudio',
    critic_model: 'qwen',
    check: CHECK,
    check_resolved: 'command',
    max_iterations: 3,
    max_cost_usd: 20,
  });
  mkdirSync(run_state_dir(config), { recursive: true });
  return {
    workspace: made.workspace,
    state_dir,
    config,
    cleanup: () => {
      rmSync(state_dir, { recursive: true, force: true });
      made.cleanup();
    },
  };
}

/** The tester's session in the seat: one test per item, each red on the seed. */
function tester_engine() {
  let content: TestsOutput = { tests: [], untested: [] };
  return mock_engine((): MockReply => ({
    get content() {
      return content;
    },
    cost_usd: 0.05,
    effect: async (opts) => {
      const tools = Object.fromEntries((opts.tools ?? []).map((tool) => [tool.name, tool]));
      for (const id of IDS) {
        await tools['write_file']?.execute({ path: test_path(id), content: test_body(id) }, tool_ctx);
      }
      content = {
        tests: IDS.map((id) => ({ item: id, files: [test_path(id)], command: `sh ${test_path(id)}`, checks: `the ${NAMES[id]} file` })),
        untested: [],
      };
    },
  }));
}

/** The folder a container would have mounted at `target`, read off its argv. */
function mounted(job: ContainerJob, target: string): string {
  for (const [at, arg] of job.args.entries()) {
    if (job.args[at - 1] !== '-v') continue;
    const [source, inside] = arg.split(':');
    if (inside === target) return source ?? '';
  }
  throw new Error(`${job.name} mounts nothing at ${target}`);
}

type Seen = { prompts: string[]; texts: string[] };

/** One run under the host half: the builder's container's flow, the seat
 * and each hidden test stood in for as the module says. `build_n` is each
 * build's work. */
async function contained_run(
  f: Fixture,
  build_n: (n: number, root: string) => void,
): Promise<{ outcome: LoopOutcome; seen: Seen; jobs: ContainerJob[]; exit: number; options: HostHalfOptions }> {
  const folders = host_half_folders(f.state_dir, f.config.run_id);
  const seen: Seen = { prompts: [], texts: [] };
  const jobs: ContainerJob[] = [];
  let outcome: LoopOutcome | null = null;

  const builder_side = async (): Promise<void> => {
    // The builder's container's environment: contained, the builder's part
    // of a host half's run, and its handoff folders where the host half
    // mounted them.
    vi.stubEnv('VOLLEY_CONTAINED', '1');
    vi.stubEnv(HIDDEN_HOST_ENV, 'builder');
    vi.stubEnv(HANDOFF_DIR_ENV, join(folders.host, 'exchange'));
    write_run_config(f.config);
    const start = await run(
      red_first_step({
        config: f.config,
        renderer: silent_renderer(),
        baseline: git(f.workspace, ['rev-parse', 'HEAD']),
        tester_engine: () => {
          throw new Error("the builder's container never runs the tester");
        },
      }),
      { round: initial_state(), items: ITEMS },
      { install_signal_handlers: false },
    );
    let builds = 0;
    const engine = mock_engine((call): MockReply => ({
      content: 'built it',
      cost_usd: 0.1,
      effect: () => {
        builds += 1;
        const prompt = prompt_text(call);
        seen.prompts.push(prompt);
        seen.texts.push(
          prompt,
          JSON.stringify(call.opts.system ?? null),
          ...files_under(f.workspace).flatMap((file) => [file.path, file.content]),
          // What the builder's container holds: its run's state and the
          // handoff folders it mounts.
          ...files_under(run_state_dir(f.config)).flatMap((file) => [file.path, file.content]),
          ...files_under(folders.requests).flatMap((file) => [file.path, file.content]),
          ...files_under(folders.replies).flatMap((file) => [file.path, file.content]),
        );
        build_n(builds, f.workspace);
      },
    }));
    const flow = build_flow(
      {
        config: f.config,
        renderer: silent_renderer(),
        baseline: git(f.workspace, ['rev-parse', 'HEAD']),
        seats: { builder: { engine }, critic: { engine } },
        bash_executor: null,
      },
      null,
    );
    outcome = await run(flow, { resume_from: start }, { install_signal_handlers: false });
  };

  const runner: ContainerRunner = async (job) => {
    jobs.push(job);
    if (job.name.endsWith('-builder')) {
      await builder_side();
      return { exit_code: 0, output: '', timed_out: false };
    }
    if (job.name.endsWith('-seat')) {
      const code = await run_tests_seat(f.config, {
        renderer: silent_renderer(),
        env: { [HANDOFF_DIR_ENV]: dirname_of(mounted(job, '/handoff/seat')) },
        engine_for: () => ({ engine: tester_engine(), dispose: async () => {} }),
        install_signal_handlers: false,
      });
      return { exit_code: code, output: '', timed_out: false };
    }
    // One hidden test's container: `volley hidden-test` with its own folder
    // where `/handoff/test` would be.
    const root = mkdtempSync(join(tmpdir(), 'volley-hidden-container-'));
    try {
      symlinkSync(mounted(job, '/handoff/test'), join(root, 'test'));
      const ran = await spawn_cli(
        ['hidden-test'],
        cli_env({ VOLLEY_CONTAINED: '1', [HIDDEN_HOST_ENV]: 'test', [HANDOFF_DIR_ENV]: root }),
      );
      return { exit_code: ran.status ?? 1, output: `${ran.stdout}${ran.stderr}`, timed_out: false };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };

  const options: HostHalfOptions = {
    mount: f.workspace,
    workdir: f.workspace,
    image: 'volley-sandbox:latest',
    state_root: f.state_dir,
    run_id: f.config.run_id,
    volley_args: ['--verify', 'always'],
    network: 'allowlist',
    model_host: 'host.docker.internal',
    store_volume: null,
    uid: 501,
    gid: 20,
    runner,
    log: () => {},
  };
  const exit = await run_host_half(options);
  if (outcome === null) throw new Error('the builder side never ran');
  return { outcome, seen, jobs, exit, options };
}

function dirname_of(path: string): string {
  return join(path, '..');
}

/** The run's one hidden item, as the builder's container holds it. */
function hidden_item(config: ResolvedConfig): ItemId {
  const record = JSON.parse(readFileSync(join(run_state_dir(config), 'tests', 'red_first.json'), 'utf8')) as LoopState['red_first'];
  const tests = record?.hidden.tests ?? [];
  expect(tests).toHaveLength(1);
  return tests[0]?.item as ItemId;
}

describe('the hidden tests held on the host', () => {
  it("never enter the builder's container: the next builder hears only a failed item's id and text", async () => {
    const f = fixture();
    try {
      let hidden: ItemId | null = null;
      const { outcome, seen, exit } = await contained_run(f, (n, root) => {
        hidden ??= hidden_item(f.config);
        const visible = IDS.filter((id) => id !== hidden);
        if (n >= 2) for (const id of visible) write(root, feature(id), 'done\n');
        if (n >= 3) write(root, feature(hidden), 'done\n');
      });
      expect(exit).toBe(0);
      expect(outcome.converged).toBe(true);
      expect(outcome.value.iteration).toBe(3);
      const id = hidden as unknown as ItemId;
      const text = ITEMS.find((item) => item.id === id)?.text ?? '';
      // Only the build after the failed hidden run hears of it, by id and
      // text.
      expect(seen.prompts[1]).not.toContain('HIDDEN TESTS FAILED');
      expect(seen.prompts[2]).toContain('HIDDEN TESTS FAILED');
      expect(seen.prompts[2]).toContain(`  ${id}: ${text}`);
      // No builder call, its workspace, its run's state or its handoff
      // folders held the hidden test's path, body or output at any build.
      for (const held of seen.texts) {
        expect(held).not.toContain(sentinel(id));
        expect(held).not.toContain(test_path(id));
      }
      // Nor at the end: the run's state holds the counts and no output.
      for (const file of files_under(run_state_dir(f.config))) {
        expect(file.content).not.toContain(sentinel(id));
        expect(file.path).not.toContain(sentinel(id));
      }
      expect(JSON.parse(readFileSync(join(iteration_dir(f.config, 2), 'summary.json'), 'utf8'))['hidden']).toMatchObject({
        passed: 0,
        total: 1,
        failed_items: [id],
        log: 'held by the host half',
      });
      expect(existsSync(join(iteration_dir(f.config, 2), 'hidden.json'))).toBe(false);
      // The visible tests are there to be seen.
      const visible = IDS.find((item) => item !== id) as ItemId;
      expect(existsSync(join(f.workspace, test_path(visible)))).toBe(true);
      // The host half holds the hidden test and its output.
      const kept = host_half_folders(f.state_dir, f.config.run_id).kept;
      expect(readFileSync(join(kept, 'tests', 'hidden.json'), 'utf8')).toContain(test_path(id));
      expect(readFileSync(join(kept, 'iterations', '002', 'hidden.json'), 'utf8')).toContain(`OUT-${sentinel(id)}`);
    } finally {
      f.cleanup();
    }
  }, 60_000);

  it('runs each hidden test alone in a hardened container of its own, over a read-only build with no network', async () => {
    const f = fixture();
    try {
      let hidden: ItemId | null = null;
      const { jobs, options } = await contained_run(f, (n, root) => {
        hidden ??= hidden_item(f.config);
        if (n >= 2) for (const id of IDS.filter((item) => item !== hidden)) write(root, feature(id), 'done\n');
        if (n >= 3) write(root, feature(hidden), 'done\n');
      });
      const folders = host_half_folders(f.state_dir, f.config.run_id);
      const [builder, seat, ...tests] = jobs;
      // One container per hidden test per green gate: rounds 2 and 3.
      expect(tests).toHaveLength(2);
      for (const job of tests) {
        expect(job.output).toBe('capture');
        expect(job.args).toEqual(expect.arrayContaining(['--network', 'none', '--read-only', '--cap-drop=ALL', 'no-new-privileges', '--init']));
        expect(job.args).toContain(`${options.mount}:/workspace:ro`);
        expect(job.args.some((arg) => arg.endsWith(':/handoff/test:ro'))).toBe(true);
        expect(job.args.some((arg) => arg.startsWith('/copy:exec'))).toBe(true);
        expect(job.args).toContain('hidden-test');
        // No state of the run's, and none of the host half's but its own test.
        expect(job.args.join(' ')).not.toContain(folders.kept);
        expect(job.args.join(' ')).not.toContain(folders.run);
      }
      // The builder's container may write its requests and only read the replies.
      expect(builder?.args).toContain(`${folders.requests}:/handoff/requests`);
      expect(builder?.args).toContain(`${folders.replies}:/handoff/replies:ro`);
      expect(builder?.args).toContain(`${HIDDEN_HOST_ENV}=builder`);
      expect(builder?.args).toContain(`${options.mount}:/workspace`);
      expect(builder?.args.join(' ')).not.toContain(folders.kept);
      expect(builder?.args.join(' ')).not.toContain(folders.seat);
      // The seat reads the build and writes only its own folder.
      expect(seat?.args).toContain(`${options.mount}:/workspace:ro`);
      expect(seat?.args).toContain(`${folders.seat}:/handoff/seat`);
      expect(seat?.args).toContain(`${HIDDEN_HOST_ENV}=seat`);
    } finally {
      f.cleanup();
    }
  }, 60_000);

  it("refuses a hidden run's reply over another build, and answers an iteration once", async () => {
    const f = fixture();
    try {
      const folders = host_half_folders(f.state_dir, f.config.run_id);
      const logged: string[] = [];
      const share = { share: 1, seed: 's', tests: [{ item: 'S1', text: 't', command: '', files: [] }], archive: 'h', held_by: 'host' as const };
      const runner: ContainerRunner = async (job) => {
        if (!job.name.endsWith('-builder')) throw new Error(`no ${job.name} container should start`);
        vi.stubEnv(HANDOFF_DIR_ENV, join(folders.host, 'exchange'));
        // As the host half keeps them once it has written the tests: the
        // share, and the run's budget of three hidden runs.
        mkdirSync(join(folders.kept, 'tests'), { recursive: true });
        writeFileSync(join(folders.kept, 'tests', 'hidden.json'), JSON.stringify({ share: 1, seed: 's', tests: share.tests }));
        writeFileSync(join(folders.kept, 'budget.json'), JSON.stringify({ hidden_runs: 3 }));
        // A request the builder forged, for a build root outside the mount,
        // is answered with a refusal.
        writeFileSync(
          join(folders.requests, 'hidden-001.json'),
          JSON.stringify({ kind: 'hidden', iteration: 1, build_root: '/elsewhere', linked_modules: null, fingerprint: '0'.repeat(64) }),
        );
        const reply_path = join(folders.replies, 'hidden-001.json');
        while (!existsSync(reply_path)) await new Promise((done) => setTimeout(done, 50));
        expect(JSON.parse(readFileSync(reply_path, 'utf8'))).toEqual({
          kind: 'error',
          reason: 'the build root /elsewhere is outside the mount',
        });
        // One under a name volley never writes is not answered.
        writeFileSync(
          join(folders.requests, 'hidden-001.json.again'),
          JSON.stringify({ kind: 'hidden', iteration: 1, build_root: f.workspace, linked_modules: null, fingerprint: '0'.repeat(64) }),
        );
        // A build that changes between the ask and the run is refused, and
        // the run inside throws rather than count it.
        const asked = request_hidden(share, { iteration: 2, build_root: f.workspace, linked_modules: null, abort: new AbortController().signal });
        write(f.workspace, 'src/late.txt', 'changed after the ask\n');
        await expect(asked).rejects.toThrow(/build changed before its hidden run/);
        // The third of the run's three rounds is the last hidden run it may
        // ask for, however the ones before it ended.
        const elsewhere = mkdtempSync(join(tmpdir(), 'volley-not-the-mount-'));
        const third = request_hidden(share, { iteration: 3, build_root: elsewhere, linked_modules: null, abort: new AbortController().signal });
        await expect(third).rejects.toThrow(/outside the mount/);
        rmSync(elsewhere, { recursive: true, force: true });
        const fourth = request_hidden(share, { iteration: 4, build_root: f.workspace, linked_modules: null, abort: new AbortController().signal });
        await expect(fourth).rejects.toThrow(/3 hidden run\(s\) are spent/);
        return { exit_code: 0, output: '', timed_out: false };
      };
      const exit = await run_host_half({
        mount: f.workspace,
        workdir: f.workspace,
        image: 'volley-sandbox:latest',
        state_root: f.state_dir,
        run_id: f.config.run_id,
        volley_args: ['--verify', 'always'],
        network: 'none',
        model_host: null,
        store_volume: null,
        uid: null,
        gid: null,
        runner,
        log: (line) => logged.push(line),
      });
      expect(exit).toBe(0);
      expect(logged.some((line) => line.startsWith('ignored hidden-001.json.again'))).toBe(true);
      expect(build_fingerprint(f.workspace)).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      f.cleanup();
    }
  }, 30_000);

  it("runs a hidden test's command over a copy, its files over the build's, and exits as it does", async () => {
    const f = fixture();
    const root = mkdtempSync(join(tmpdir(), 'volley-hidden-container-'));
    try {
      write(f.workspace, 'test/it.test.sh', 'exit 0\n');
      const spec_dir = join(root, 'test');
      mkdirSync(spec_dir);
      writeFileSync(join(spec_dir, 'file-0'), 'echo "the kept test"; test -f src/x.txt\n');
      writeFileSync(
        join(spec_dir, 'spec.json'),
        JSON.stringify({ build_root: f.workspace, linked_modules: null, command: 'sh test/it.test.sh', files: [{ path: 'test/it.test.sh', name: 'file-0' }] }),
      );
      const env = cli_env({ VOLLEY_CONTAINED: '1', [HIDDEN_HOST_ENV]: 'test', [HANDOFF_DIR_ENV]: root });
      const red = await spawn_cli(['hidden-test'], env);
      expect(red.stdout).toContain('the kept test');
      expect(red.status).toBe(1);
      write(f.workspace, 'src/x.txt', 'done\n');
      expect((await spawn_cli(['hidden-test'], env)).status).toBe(0);
      // Nothing reached the build.
      expect(readFileSync(join(f.workspace, 'test/it.test.sh'), 'utf8')).toBe('exit 0\n');
      rmSync(join(spec_dir, 'spec.json'));
      const broken = await spawn_cli(['hidden-test'], env);
      expect(broken.status).toBe(EXIT_HIDDEN_HARNESS);
      expect(broken.stderr).toContain('volley hidden-test: harness:');
      // Outside its container it is refused.
      expect((await spawn_cli(['hidden-test'], cli_env({}))).status).toBe(5);
    } finally {
      rmSync(root, { recursive: true, force: true });
      f.cleanup();
    }
  }, 60_000);
});

const WITH_LANDLOCK = (): LandlockProbe => ({ ok: true, abi: 6 });
/** Docker Desktop's macOS share, as step 48's probe read it. */
const ON_A_MAC_SHARE = (): LandlockProbe => ({
  ok: false,
  reason: "a shell under Landlock (ABI 6) can't read the workspace /workspace (Permission denied)",
});

function refusal(go: () => unknown): { message: string; exit: number } {
  try {
    go();
  } catch (err) {
    return { message: err instanceof Error ? err.message : String(err), exit: exit_code_for_error(err) };
  }
  throw new Error('expected a refusal');
}

describe('where the host half takes over', () => {
  function places() {
    const made = temp_git_workspace();
    const state_dir = mkdtempSync(join(tmpdir(), 'volley-host-half-places-'));
    const handoff = mkdtempSync(join(tmpdir(), 'volley-handoff-'));
    return {
      ...made,
      state_dir,
      handoff,
      raw: {
        prompt: 'do it',
        workspace: made.workspace,
        criteria: 'it is done',
        state_dir,
        verify: 'always' as const,
        builder_provider: 'ollama' as const,
        builder_model: 'qwen3-coder:30b',
        critic_provider: 'ollama' as const,
        critic_model: 'qwen3:8b',
      },
      cleanup: () => {
        rmSync(state_dir, { recursive: true, force: true });
        rmSync(handoff, { recursive: true, force: true });
        made.cleanup();
      },
    };
  }

  it("takes a contained full run on a Mac's share under the host half, and refuses it without one", () => {
    const p = places();
    try {
      const contained = { VOLLEY_CONTAINED: '1' };
      // Step 48's path on a Mac's share: refused by name, exit 5, naming the way out.
      const plain = refusal(() => resolve_config(p.raw, { env: contained, landlock_probe: ON_A_MAC_SHARE }));
      expect(plain.exit).toBe(5);
      expect(plain.message).toContain('volley contain');
      // The builder's container of a host half's run: taken, with no probe.
      mkdirSync(join(p.handoff, 'requests'));
      mkdirSync(join(p.handoff, 'replies'));
      const builder = { ...contained, [HIDDEN_HOST_ENV]: 'builder', [HANDOFF_DIR_ENV]: p.handoff };
      expect(resolve_config(p.raw, { env: builder, landlock_probe: ON_A_MAC_SHARE }).verify).toBe('always');
      // The seat's: taken too, since it runs no builder.
      expect(resolve_config(p.raw, { env: { ...contained, [HIDDEN_HOST_ENV]: 'seat' }, landlock_probe: ON_A_MAC_SHARE }).verify).toBe('always');
      // A builder's container with no handoff folders mounted is refused by name.
      const missing = refusal(() =>
        resolve_config(p.raw, { env: { ...builder, [HANDOFF_DIR_ENV]: join(p.handoff, 'none') }, landlock_probe: ON_A_MAC_SHARE }),
      );
      expect(missing.exit).toBe(5);
      expect(missing.message).toContain('handoff folders');
      // And a hidden test's container never starts a run.
      expect(refusal(() => resolve_config(p.raw, { env: { ...contained, [HIDDEN_HOST_ENV]: 'test' } })).exit).toBe(5);
      // An unknown part is refused, never read as none.
      expect(refusal(() => resolve_config(p.raw, { env: { ...contained, [HIDDEN_HOST_ENV]: 'other' } })).exit).toBe(5);
    } finally {
      p.cleanup();
    }
  });

  it("resolves the seat's run over the build mounted read-only, and only the seat's", () => {
    const p = places();
    try {
      chmodSync(p.workspace, 0o555);
      const contained = { VOLLEY_CONTAINED: '1' };
      const seat = resolve_config(p.raw, { env: { ...contained, [HIDDEN_HOST_ENV]: 'seat' }, landlock_probe: ON_A_MAC_SHARE });
      expect(seat.verify).toBe('always');
      const builder = refusal(() => resolve_config(p.raw, { env: contained, landlock_probe: WITH_LANDLOCK }));
      expect(builder).toEqual({ message: expect.stringContaining('workspace not writable'), exit: 5 });
    } finally {
      chmodSync(p.workspace, 0o755);
      p.cleanup();
    }
  });

  it("keeps step 48's Landlock path for a workspace on a native Linux mount", () => {
    const p = places();
    try {
      const contained = { VOLLEY_CONTAINED: '1' };
      const config = resolve_config(p.raw, { env: contained, landlock_probe: WITH_LANDLOCK });
      expect(builder_confinement(config, contained)).toMatchObject({ deny: [p.state_dir] });
      expect(check_confinement(config, contained, 'linux')).toBeTypeOf('function');
      // Under the host half neither the builder's shell nor the check is
      // confined: nothing hidden is in its container.
      const builder = { ...contained, [HIDDEN_HOST_ENV]: 'builder' };
      expect(builder_confinement(config, builder)).toBeNull();
      expect(check_confinement(config, builder, 'linux')).toBeUndefined();
      // On the host the variable means nothing: D42's and D56's paths stand.
      expect(check_confinement(config, { [HIDDEN_HOST_ENV]: 'builder' }, 'linux')).toBeTypeOf('function');
    } finally {
      p.cleanup();
    }
  });

  it('starts a run without --verify always as it does today, host half or not (C2 (baseline-holds))', () => {
    const p = places();
    try {
      const raw = { ...p.raw, verify: 'never' as const };
      const builder = { VOLLEY_CONTAINED: '1', [HIDDEN_HOST_ENV]: 'builder', [HANDOFF_DIR_ENV]: join(p.handoff, 'none') };
      // No handoff folder is asked for, and the shell and check start as ever.
      const config = resolve_config(raw, { env: builder });
      expect(config.verify).not.toBe('always');
      expect(builder_confinement(config, builder)).toBeNull();
      expect(check_confinement(config, builder, 'linux')).toBeUndefined();
      expect(builder_confinement(config, { VOLLEY_CONTAINED: '1' })).toBeNull();
    } finally {
      p.cleanup();
    }
  });

  it("refuses to resume, in the builder's container, a run that kept its hidden tests in its own state", () => {
    const kept = { red_first: { hidden: { share: 1, seed: 's', tests: [{ item: 'S1', text: 't', command: 'sh t', files: [] }], archive: 'a' } } };
    expect(refusal(() => refuse_share_in_container(kept as unknown as Pick<LoopState, 'red_first'>)).exit).toBe(5);
    const held = { red_first: { hidden: { ...kept.red_first.hidden, held_by: 'host' } } };
    expect(() => refuse_share_in_container(held as unknown as Pick<LoopState, 'red_first'>)).not.toThrow();
  });
});
