import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { run_mark } from '../../src/strays.js';
import { run, step } from 'fascicle';
import type { Engine, Tool } from 'fascicle';
import {
  claude_sandbox_refusal,
  VERIFIER_ALLOWED_TOOLS,
  VERIFIER_DISALLOWED_TOOLS,
} from '../../src/claude_cli_permissions.js';
import { parse_items, print_items } from '../../src/contract/schema.js';
import { command_env, HOST_RUN_VARS, verifier_claude_cli_config, verifier_network_allowlist } from '../../src/engine.js';
import type { VerifierSandboxOptions } from '../../src/engine.js';
import { verifier_reach_line, verifier_sandbox_refusal } from '../../src/preflight.js';
import { reproduce_report } from '../../src/verifier/reproduce.js';
import { report_schema, run_prober, run_verifier, verifier_model, verifier_network, verifier_seat_env } from '../../src/verifier/run.js';
import type { ReportOutput, VerifierDeps, VerifierOutcome } from '../../src/verifier/run.js';
import type { VerifierResult } from '../../src/verifier/schema.js';
import { verifier_tools } from '../../src/verifier/tools.js';
import type { ContractItem, ResolvedConfig } from '../../src/types.js';
import { run_in_copy, run_keep_out, with_build_copy } from '../../src/build_copy.js';
import { copied_install_env } from '../../src/worktree.js';
import { temp_workspace, test_config, without_host } from '../helpers/harness.js';
import { mock_engine, prompt_text } from '../helpers/mock_engine.js';
import type { MockEngine, MockReply } from '../helpers/mock_engine.js';

// These tests hold seat calls' exact shapes, which are a run's with no host.
without_host();

const GOAL = 'Add a `balance` command to the ledger CLI that prints the total of every posting.';

const tool_ctx = { abort: new AbortController().signal, tool_call_id: 't', step_index: 0 } as const;

/** volley inside its sandbox container, where a tool-loop verifier may run. */
/** The seat's environment in these tests: this process's, contained, and no
 * host's mark (the test of the mark adds one). */
const CONTAINED = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !HOST_RUN_VARS.includes(name))),
  VOLLEY_CONTAINED: '1',
};

function write(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

/** A build on disk: a tiny CLI that prints a total, and a temp root beside it
 * for the seat's copy, so a test can look for leftovers. */
function built(): { build: string; temp_root: string; cleanup: () => void } {
  const { workspace: build, cleanup: drop_build } = temp_workspace();
  const { workspace: temp_root, cleanup: drop_temp } = temp_workspace();
  write(build, 'cli.js', "console.log(process.argv[2] === 'balance' ? 42 : 'usage: cli.js balance');\n");
  write(build, 'src/ledger.js', 'export const postings = [40, 2];\n');
  return {
    build,
    temp_root,
    cleanup: () => {
      drop_temp();
      drop_build();
    },
  };
}

function items_of(markdown: string): ContractItem[] {
  const parsed = parse_items(markdown, 'caller');
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.value;
}

const ITEMS = items_of(
  [
    '- **S1 (balance-prints-total)**: `node cli.js balance` prints the total of every posting, 42.',
    '- **C1 (ledger-module-stays)**: `src/ledger.js` still exists.',
  ].join('\n'),
);

const PASSES: ReportOutput = {
  results: [
    { item: 'S1', status: 'pass', command: 'node cli.js balance | grep -qx 42', saw: 'It printed `42`.' },
    { item: 'C1', status: 'pass', command: 'test -f src/ledger.js', saw: 'The file is there.' },
  ],
  findings: [],
};

function reports(content: ReportOutput, effect?: MockReply['effect']): MockReply {
  return { content, cost_usd: 0.2, ...(effect !== undefined ? { effect } : {}) };
}

function local(build: string, overrides: Partial<ResolvedConfig> = {}): ResolvedConfig {
  return test_config({ workspace: build, critic_provider: 'lmstudio', critic_model: 'qwen', ...overrides });
}

/** The seat's session over `build`, run as a caller's flow would run it. */
async function verify(
  deps: VerifierDeps,
  items: readonly ContractItem[] = ITEMS,
): Promise<VerifierResult<VerifierOutcome>> {
  const flow = step('verify', (given: readonly ContractItem[], ctx) =>
    run_verifier(deps, { goal: GOAL, items: given }, ctx),
  );
  return run(flow, items, { install_signal_handlers: false });
}

function deps_for(
  engine: Engine,
  site: { build: string; temp_root: string },
  config: ResolvedConfig,
  extra: Partial<VerifierDeps> = {},
): VerifierDeps {
  return {
    engine,
    config,
    build_root: site.build,
    linked_modules: null,
    keep_out: [site.build],
    temp_root: site.temp_root,
    on_chunk: () => {},
    env: CONTAINED,
    ...extra,
  };
}

/** The tools of a recorded call, by name, and a way to call one. */
function tools_of(opts: { tools?: ReadonlyArray<Tool> }): {
  names: string;
  call: (name: string, input: unknown) => Promise<unknown>;
} {
  const tools = Object.fromEntries((opts.tools ?? []).map((tool) => [tool.name, tool]));
  return {
    names: Object.keys(tools).toSorted().join(','),
    call: async (name, input) => {
      try {
        return await tools[name]?.execute(input, tool_ctx);
      } catch (err) {
        return `threw: ${err instanceof Error ? err.message : String(err)}`;
      }
    },
  };
}

describe('the verifier seat', () => {
  it("works in a copy of the build, and a file it writes there is absent from the build afterwards", async () => {
    const site = built();
    try {
      const seen: Record<string, unknown> = {};
      const engine = mock_engine((call) =>
        reports(PASSES, async () => {
          const { names, call: use } = tools_of(call.opts);
          seen['names'] = names;
          seen['cwd'] = await use('bash', { command: 'pwd' });
          seen['ran'] = await use('bash', { command: 'node cli.js balance' });
          await use('write_file', { path: 'scratch/input.txt', content: 'written by the seat\n' });
          await use('bash', { command: 'echo from-the-shell > from_bash.txt; rm src/ledger.js; echo changed > cli.js' });
          seen['after'] = await use('bash', { command: 'ls; cat cli.js' });
        }),
      );
      const outcome = await verify(deps_for(engine, site, local(site.build)));
      expect(outcome).toMatchObject({ ok: true });
      const cwd = String((seen['cwd'] as { stdout: string }).stdout).trim();
      // The seat's shell ran in a directory of its own, under the temp root and not the build.
      expect(basename(cwd)).toBe('build');
      expect(basename(dirname(cwd))).toMatch(/^volley-verify-/);
      expect(cwd.startsWith(site.build)).toBe(false);
      expect((seen['ran'] as { exit_code: number; stdout: string }).stdout.trim()).toBe('42');
      // What it wrote was there while it worked...
      expect((seen['after'] as { stdout: string }).stdout).toContain('from_bash.txt');
      expect((seen['after'] as { stdout: string }).stdout).toContain('changed');
      // ...and none of it reached the build.
      expect(existsSync(join(site.build, 'scratch'))).toBe(false);
      expect(existsSync(join(site.build, 'from_bash.txt'))).toBe(false);
      expect(readFileSync(join(site.build, 'src/ledger.js'), 'utf8')).toBe('export const postings = [40, 2];\n');
      expect(readFileSync(join(site.build, 'cli.js'), 'utf8')).toContain("'balance' ? 42");
      expect(readdirSync(site.build).toSorted()).toEqual(['cli.js', 'src']);
      // The copy went with the session.
      expect(existsSync(cwd)).toBe(false);
      expect(readdirSync(site.temp_root)).toEqual([]);
    } finally {
      site.cleanup();
    }
  });

  it("runs git in a copy of a linked worktree: status and diff show the build's change, and a commit there moves no real branch", async () => {
    // The build root as runciter hands it over: a linked worktree, whose
    // `.git` is a file naming a directory in the main repository (D24
    // (copy-has-its-own-git)).
    const { workspace: main, cleanup: drop_main } = temp_workspace();
    const { workspace: temp_root, cleanup: drop_temp } = temp_workspace();
    const build = `${main}.worktree`;
    const git = (cwd: string, args: string[]): string => {
      const res = spawnSync('git', ['-c', 'user.email=test@volley.local', '-c', 'user.name=Volley Test', ...args], {
        cwd,
        encoding: 'utf8',
      });
      if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`);
      return res.stdout.trim();
    };
    try {
      git(main, ['init', '-q', '-b', 'main']);
      write(main, 'cli.js', "console.log(process.argv[2] === 'balance' ? 41 : 'usage: cli.js balance');\n");
      write(main, 'src/ledger.js', 'export const postings = [40, 2];\n');
      git(main, ['add', '-A']);
      git(main, ['commit', '-q', '-m', 'seed']);
      git(main, ['worktree', 'add', '-q', '-b', 'task', build]);
      // The build: an uncommitted change in the worktree.
      write(build, 'cli.js', "console.log(process.argv[2] === 'balance' ? 42 : 'usage: cli.js balance');\n");
      const branch = git(main, ['rev-parse', 'task']);

      const seen: Record<string, { exit_code: number | null; stdout: string; stderr: string }> = {};
      const engine = mock_engine((call) =>
        reports(PASSES, async () => {
          const { call: use } = tools_of(call.opts);
          const run_it = async (command: string) => (await use('bash', { command })) as (typeof seen)[string];
          seen['status'] = await run_it('git status --porcelain');
          seen['diff'] = await run_it('git diff');
          seen['dir'] = await run_it('git rev-parse --absolute-git-dir; pwd');
          seen['commit'] = await run_it(
            'git -c user.email=seat@volley.local -c user.name=Seat commit -q -am "made by the seat" && git rev-parse task',
          );
        }),
      );
      const site = { build, temp_root };
      const outcome = await verify(deps_for(engine, site, local(build)));
      expect(outcome).toMatchObject({ ok: true });

      expect(seen['status']).toMatchObject({ exit_code: 0, stdout: ' M cli.js\n' });
      expect(seen['diff']?.exit_code).toBe(0);
      expect(seen['diff']?.stdout).toContain("-console.log(process.argv[2] === 'balance' ? 41");
      expect(seen['diff']?.stdout).toContain("+console.log(process.argv[2] === 'balance' ? 42");
      // Its git directory is in the copy, beside the files it judges.
      const [git_dir = '', cwd = ''] = (seen['dir']?.stdout ?? '').trim().split('\n');
      expect(git_dir).toBe(join(cwd, '.git'));
      // The seat's commit moved the copy's branch and nothing real.
      expect(seen['commit']?.exit_code).toBe(0);
      expect(seen['commit']?.stdout.trim()).not.toBe(branch);
      expect(git(main, ['rev-parse', 'task'])).toBe(branch);
      expect(git(build, ['status', '--porcelain'])).toBe('M cli.js');
      expect(readdirSync(temp_root)).toEqual([]);
    } finally {
      spawnSync('git', ['worktree', 'remove', '--force', build], { cwd: main });
      drop_temp();
      drop_main();
    }
  });

  it("works in a copy with no .git, and is told so, when the worktree's repository lies in a sealed root", async () => {
    // As a run's caller builds the list (`run_keep_out`): the build root is
    // a real linked worktree, and its repository sits in the runs' directory,
    // which is sealed (D27 (copies-keep-out-denied-roots)).
    const { workspace: base, cleanup: drop_base } = temp_workspace();
    const { workspace: temp_root, cleanup: drop_temp } = temp_workspace();
    const sealed = join(base, 'runs');
    const main = join(sealed, 'repo');
    const build = join(base, 'work');
    const git = (cwd: string, args: string[]): void => {
      const res = spawnSync('git', ['-c', 'user.email=test@volley.local', '-c', 'user.name=Volley Test', ...args], {
        cwd,
        encoding: 'utf8',
      });
      if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`);
    };
    try {
      mkdirSync(main, { recursive: true });
      git(main, ['init', '-q', '-b', 'main']);
      write(main, 'cli.js', "console.log(process.argv[2] === 'balance' ? 42 : 'usage: cli.js balance');\n");
      write(main, 'src/ledger.js', 'export const postings = [40, 2];\n');
      git(main, ['add', '-A']);
      git(main, ['commit', '-q', '-m', 'seed']);
      git(main, ['worktree', 'add', '-q', '-b', 'task', build]);
      const pointer = readFileSync(join(build, '.git'), 'utf8');

      const seen: Record<string, { exit_code: number | null; stdout: string; stderr: string }> = {};
      const run_with = async (config: ResolvedConfig) => {
        const engine = mock_engine((call) =>
          reports(PASSES, async () => {
            const { call: use } = tools_of(call.opts);
            seen['git'] = (await use('bash', { command: 'ls -a; git status --porcelain' })) as (typeof seen)[string];
          }),
        );
        const keep_out = run_keep_out(config, [build, join(config.state_dir ?? base, config.run_id)]);
        const outcome = await verify(deps_for(engine, { build, temp_root }, config, { keep_out }));
        expect(outcome).toMatchObject({ ok: true });
        return prompt_text(engine.calls[0]);
      };
      const state_dir = join(sealed, 'run', 'volley');
      const prompt = await run_with(local(build, { state_dir, sealed_roots: [sealed] }));
      // The copy holds the build's files and is no repository.
      expect(seen['git']?.stdout).toContain('cli.js');
      expect(seen['git']?.stdout.split('\n')).not.toContain('.git');
      expect(seen['git']?.exit_code).not.toBe(0);
      expect(prompt).toContain('LINKS LEFT OUT OF THE COPY');
      expect(prompt).toMatch(/^  \.git -> .*\/runs\/repo\/\.git\/worktrees\/work$/m);
      // The real worktree's pointer is never touched.
      expect(readFileSync(join(build, '.git'), 'utf8')).toBe(pointer);

      // With no sealed root and the state outside the repository, the copy
      // is the repository it was before.
      const before = await run_with(local(build, { state_dir: join(base, 'state') }));
      expect(seen['git']?.stdout.split('\n')).toContain('.git');
      expect(seen['git']?.exit_code).toBe(0);
      expect(before).not.toContain('LINKS LEFT OUT OF THE COPY');
      expect(readdirSync(temp_root)).toEqual([]);
    } finally {
      spawnSync('git', ['worktree', 'remove', '--force', build], { cwd: main });
      drop_temp();
      drop_base();
    }
  });

  it('holds a shell, the reads and the writes, rooted at the copy, and nothing that reaches the network', async () => {
    const site = built();
    try {
      const seen: Record<string, unknown> = {};
      const engine = mock_engine((call) =>
        reports(PASSES, async () => {
          const { names, call: use } = tools_of(call.opts);
          seen['names'] = names;
          seen['read'] = await use('read_file', { path: 'src/ledger.js' });
          seen['escape_read'] = await use('read_file', { path: join(site.build, 'src/ledger.js') });
          seen['escape_write'] = await use('write_file', { path: join(site.build, 'planted.txt'), content: 'x' });
          seen['dotdot'] = await use('write_file', { path: '../../planted.txt', content: 'x' });
        }),
      );
      await verify(deps_for(engine, site, local(site.build)));
      expect(seen['names']).toBe('bash,edit_file,list_files,read_file,search_files,write_file');
      expect(String(seen['read'])).toContain('export const postings = [40, 2];');
      expect(String(seen['escape_read'])).toMatch(/^threw: /);
      expect(String(seen['escape_write'])).toMatch(/^threw: /);
      expect(String(seen['dotdot'])).toMatch(/^threw: /);
      expect(existsSync(join(site.build, 'planted.txt'))).toBe(false);
      const opts = engine.calls[0]?.opts;
      expect(opts?.provider_options).toBeUndefined();
      expect([opts?.max_steps, opts?.tool_error_policy]).toEqual([80, 'feed_back']);
      expect(opts?.schema).toBe(report_schema);
      expect(opts?.model).toBe('qwen');
    } finally {
      site.cleanup();
    }
  });

  it("holds the goal, the contract and the copy's inventory in its prompt, and no path of the build", async () => {
    const site = built();
    try {
      symlinkSync('/etc/hosts', join(site.build, 'outside-link'));
      const engine = mock_engine(() => reports(PASSES));
      await verify(deps_for(engine, site, local(site.build)));
      expect(engine.calls).toHaveLength(1);
      const prompt = prompt_text(engine.calls[0]);
      expect(prompt).toContain(`GOAL\n----\n${GOAL}`);
      expect(prompt).toContain(print_items(ITEMS));
      expect(prompt).toContain('src/ledger.js (33 bytes)');
      expect(prompt).toContain('  outside-link -> /etc/hosts');
      expect(prompt).not.toContain(site.build);
      expect(prompt).not.toContain(site.temp_root);
      expect(String(engine.calls[0]?.opts.system)).toContain('You are the verifier inside the volley harness');
    } finally {
      site.cleanup();
    }
  });

  it('gives every item exactly one result, whatever the seat reported', async () => {
    const site = built();
    try {
      const messy: ReportOutput = {
        results: [
          { item: 'C1', status: 'pass', command: 'test -f src/ledger.js', saw: 'The file is there.' },
          { item: 'C1', status: 'fail', command: 'false', saw: 'A second answer.' },
          { item: 'S7', status: 'fail', command: 'false', saw: 'An item the contract lacks.' },
        ],
        findings: [],
      };
      const outcome = await verify(deps_for(mock_engine(() => reports(messy)), site, local(site.build)));
      if (!outcome.ok) throw new Error(outcome.reason);
      expect(outcome.value.report.results).toEqual([
        { item: 'S1', status: 'cannot_verify', saw: 'The verifier gave no result for this item.' },
        { item: 'C1', status: 'pass', command: 'test -f src/ledger.js', saw: 'The file is there.' },
      ]);
      expect(outcome.value.notes.map((note) => note.subject)).toEqual(['C1', 'results[2]', 'S1']);
      expect(outcome.value.result.cost?.total_usd).toBe(0.2);
    } finally {
      site.cleanup();
    }
  });

  it('keeps a finding beyond the contract only when it names a command', async () => {
    const site = built();
    try {
      const with_findings: ReportOutput = {
        ...PASSES,
        findings: [
          { slug: 'usage-exits-zero', text: 'An unknown command prints usage and exits 0.', command: '! node cli.js nope', saw: 'exit 0' },
          { slug: 'hard-to-read', text: 'cli.js packs everything onto one line.', command: null, saw: 'Read it.' },
        ],
      };
      const outcome = await verify(deps_for(mock_engine(() => reports(with_findings)), site, local(site.build)));
      if (!outcome.ok) throw new Error(outcome.reason);
      expect(outcome.value.report.findings.map((finding) => finding.slug)).toEqual(['usage-exits-zero']);
      expect(outcome.value.notes).toEqual([
        {
          subject: 'hard-to-read',
          reason: 'a finding beyond the contract needs a command that shows it, and it named none, so it was left out',
        },
      ]);
    } finally {
      site.cleanup();
    }
  });

  it("hands the harness a report its own re-runs can judge, in copies the seat's session never touched", async () => {
    const site = built();
    try {
      const report: ReportOutput = {
        results: [
          // A pass that leans on a file the seat wrote in its own copy.
          { item: 'S1', status: 'pass', command: 'test -f seat_only.txt && node cli.js balance | grep -qx 42', saw: '42' },
          { item: 'C1', status: 'fail', command: 'test -f src/ledger.js', saw: 'I removed it, so it is gone.' },
        ],
        findings: [{ slug: 'usage-exits-zero', text: 'An unknown command exits 0.', command: '! node cli.js nope', saw: 'exit 0' }],
      };
      const engine = mock_engine((call) =>
        reports(report, async () => {
          const { call: use } = tools_of(call.opts);
          await use('bash', { command: 'touch seat_only.txt; rm src/ledger.js' });
        }),
      );
      const outcome = await verify(deps_for(engine, site, local(site.build)));
      if (!outcome.ok) throw new Error(outcome.reason);
      const checked = await reproduce_report(outcome.value.report, {
        build_root: site.build,
        linked_modules: null,
        keep_out: [site.build],
        temp_root: site.temp_root,
        env: command_env(process.env),
        abort: new AbortController().signal,
      });
      expect(checked.results.map((result) => [result.item, result.claimed, result.status, result.check.outcome])).toEqual([
        ['S1', 'pass', 'cannot_verify', 'not_reproduced'],
        ['C1', 'fail', 'cannot_verify', 'refuted'],
      ]);
      expect(checked.findings.map((finding) => finding.check.outcome)).toEqual(['confirmed']);
    } finally {
      site.cleanup();
    }
  });

  it('refuses an empty contract with no call and no copy', async () => {
    const site = built();
    try {
      const engine = mock_engine(() => reports(PASSES));
      const outcome = await verify(deps_for(engine, site, local(site.build)), []);
      expect(outcome).toEqual({ ok: false, reason: 'the contract holds no item, so there is nothing to verify' });
      expect(engine.calls).toHaveLength(0);
      expect(readdirSync(site.temp_root)).toEqual([]);
    } finally {
      site.cleanup();
    }
  });

  it('refuses a copy that would sit inside a kept-out root, with no call', async () => {
    const site = built();
    try {
      const engine = mock_engine(() => reports(PASSES));
      const outcome = await verify(deps_for(engine, site, local(site.build), { keep_out: [site.temp_root] }));
      expect(outcome.ok ? '' : outcome.reason).toMatch(/^the verifier's copy was refused: .*would be inside/);
      expect(engine.calls).toHaveLength(0);
    } finally {
      site.cleanup();
    }
  });

  it('takes its copy with it when the call fails, and the failure propagates', async () => {
    const site = built();
    try {
      const engine = mock_engine(() => ({ content: null, error: new Error('the stream died') }));
      await expect(verify(deps_for(engine, site, local(site.build)))).rejects.toThrow('the stream died');
      expect(readdirSync(site.temp_root)).toEqual([]);
    } finally {
      site.cleanup();
    }
  });

  it("rides the critic's provider and effort, on --verifier-model when one is named", async () => {
    const site = built();
    try {
      const config = local(site.build, { critic_effort: 'high', verifier_model: 'gemma' });
      expect(verifier_model(config)).toBe('gemma');
      expect(verifier_model(local(site.build))).toBe('qwen');
      const engine = mock_engine(() => reports(PASSES));
      await verify(deps_for(engine, site, config));
      const opts = engine.calls[0]?.opts;
      expect([opts?.provider, opts?.model, opts?.effort]).toEqual(['lmstudio', 'gemma', 'high']);
    } finally {
      site.cleanup();
    }
  });
});

describe('the prober', () => {
  const FOUND: ReportOutput = {
    results: [{ item: 'S1', status: 'pass', command: 'node cli.js balance | grep -qx 42', saw: 'It printed `42`.' }],
    findings: [
      { slug: 'usage-exits-zero', text: 'An unknown command prints usage and exits 0.', command: '! node cli.js nope', saw: 'exit 0' },
      { slug: 'hard-to-read', text: 'cli.js packs everything onto one line.', command: null, saw: 'Read it.' },
    ],
  };

  function probe(deps: VerifierDeps) {
    const flow = step('probe', (goal: string, ctx) => run_prober(deps, { goal, tester_paths: ['test/own.test.js'] }, ctx));
    return run(flow, GOAL, { install_signal_handlers: false });
  }

  it("is the verifier's seat with its own prompt: the goal and the inventory, and no contract", async () => {
    const site = built();
    try {
      const engine = mock_engine(() => reports(FOUND));
      await probe(deps_for(engine, site, local(site.build)));
      expect(engine.calls).toHaveLength(1);
      const call = engine.calls[0];
      const prompt = prompt_text(call);
      expect(prompt).toContain(`GOAL\n----\n${GOAL}`);
      expect(prompt).toContain('src/ledger.js (33 bytes)');
      expect(prompt).toContain('  test/own.test.js');
      expect(prompt).not.toContain('CONTRACT');
      expect(prompt).not.toContain(site.build);
      const system = String(call?.opts.system);
      expect(system).toContain('You are the prober inside the volley harness');
      expect(system).not.toContain('hand_over');
      expect(tools_of(call?.opts ?? {}).names).toBe('bash,edit_file,list_files,read_file,search_files,write_file');
    } finally {
      site.cleanup();
    }
  });

  it('keeps only its findings that carry a command, and leaves any result for an item out, saying so', async () => {
    const site = built();
    try {
      const outcome = await probe(deps_for(mock_engine(() => reports(FOUND)), site, local(site.build)));
      if (!outcome.ok) throw new Error(outcome.reason);
      expect(outcome.value.findings.map((finding) => finding.slug)).toEqual(['usage-exits-zero']);
      expect(outcome.value.notes.map((note) => note.subject)).toEqual(['results', 'hard-to-read']);
      expect(outcome.value.result.cost?.total_usd).toBe(0.2);
      // Its copy is gone with the session.
      expect(readdirSync(site.temp_root)).toEqual([]);
    } finally {
      site.cleanup();
    }
  });

  it('is refused outside the sandbox off claude_cli, before any call, as the verifier is', async () => {
    const site = built();
    try {
      const engine = mock_engine(() => reports(FOUND));
      await expect(probe(deps_for(engine, site, local(site.build), { env: {} }))).rejects.toThrow();
      expect(engine.calls).toHaveLength(0);
    } finally {
      site.cleanup();
    }
  });
});

describe("the verifier's shell", () => {
  it('runs each command as the re-run will, and returns a failure or a timeout as a result', async () => {
    const site = built();
    try {
      const { call: use } = tools_of({
        tools: verifier_tools(site.build, { env: command_env(process.env), bash_timeout_ms: 300 }),
      });
      expect(await use('bash', { command: 'node cli.js balance; exit 3' })).toEqual({
        exit_code: 3,
        stdout: '42\n',
        stderr: '',
      });
      expect(await use('bash', { command: 'no-such-command-here' })).toMatchObject({ exit_code: 127 });
      expect(await use('bash', { command: 'sleep 5' })).toEqual({
        exit_code: null,
        stdout: '',
        stderr: '[the command ran past 300ms and was stopped]',
      });
    } finally {
      site.cleanup();
    }
  });

  it("carries no seat's key into a command", async () => {
    const site = built();
    try {
      const env = command_env({ ...process.env, ANTHROPIC_API_KEY: 'sk-ant-secret', OPENROUTER_API_KEY: 'sk-or-secret' });
      const { call: use } = tools_of({ tools: verifier_tools(site.build, { env }) });
      const printed = (await use('bash', { command: 'env' })) as { stdout: string };
      expect(printed.stdout).not.toContain('secret');
      expect(printed.stdout).toContain('PATH=');
    } finally {
      site.cleanup();
    }
  });
});

describe('a verifier off claude_cli', () => {
  it('is refused outside the sandbox, before any call or copy, and runs contained or opted out', async () => {
    const site = built();
    try {
      for (const critic_provider of ['ollama', 'lmstudio', 'openrouter'] as const) {
        const engine = mock_engine(() => reports(PASSES));
        const on_host = deps_for(engine, site, local(site.build, { critic_provider }), { env: {} });
        await expect(verify(on_host)).rejects.toThrow(
          `a verifier on '${critic_provider}' runs the builder's code with a shell of its own, so it is contained as a builder is`,
        );
        expect(engine.calls).toHaveLength(0);
        expect(readdirSync(site.temp_root)).toEqual([]);
      }
      // Contained, or with the operator's opt-out, it runs.
      const contained = mock_engine(() => reports(PASSES));
      expect(await verify(deps_for(contained, site, local(site.build), { env: { VOLLEY_CONTAINED: '1' } }))).toMatchObject({
        ok: true,
      });
      const opted_out = mock_engine(() => reports(PASSES));
      const config = local(site.build, { allow_unsandboxed_builder: true });
      expect(await verify(deps_for(opted_out, site, config, { env: {} }))).toMatchObject({ ok: true });
    } finally {
      site.cleanup();
    }
  });
});

describe("a tool-loop verifier's commands in a copy that links to the workspace's install", () => {
  it('run with the pnpm setting the check and the re-runs get, and without it in any other copy', async () => {
    const site = built();
    try {
      const printed = async (linked_modules: string | null): Promise<string> => {
        let stdout = '';
        const engine = mock_engine((call) =>
          reports(PASSES, async () => {
            const { call: use } = tools_of(call.opts);
            const ran = (await use('bash', {
              command: 'echo "verify=${pnpm_config_verify_deps_before_run-unset} key=${ANTHROPIC_API_KEY-unset}"',
            })) as { stdout: string };
            stdout = ran.stdout;
          }),
        );
        const env = { ...CONTAINED, ANTHROPIC_API_KEY: 'sk-ant-secret', pnpm_config_verify_deps_before_run: undefined };
        expect(await verify(deps_for(engine, site, local(site.build), { env, linked_modules }))).toMatchObject({ ok: true });
        return stdout;
      };
      expect(await printed('/work/repo/node_modules')).toBe('verify=false key=unset\n');
      expect(await printed(null)).toBe('verify=unset key=unset\n');
    } finally {
      site.cleanup();
    }
  });
});

/** Whether pnpm is here to make a real install with. */
const HAS_PNPM = spawnSync('pnpm', ['--version'], { encoding: 'utf8' }).status === 0;

/** volley's environment as a caller that isn't pnpm leaves it: pnpm hands
 * the setting to every script it runs, the test runner included, and
 * runciter starts volley with none. */
function without_setting(env: NodeJS.ProcessEnv = process.env): Record<string, string | undefined> {
  return { ...env, pnpm_config_verify_deps_before_run: undefined, npm_config_verify_deps_before_run: undefined };
}

/** The project roots pnpm recorded beside the install under `root`. */
function recorded_roots(root: string): string[] {
  const dir = join(root, 'node_modules');
  const name = readdirSync(dir).find((entry) => entry.startsWith('.pnpm-workspace-state'));
  if (name === undefined) throw new Error(`pnpm left no state file in ${dir}`);
  const state = JSON.parse(readFileSync(join(dir, name), 'utf8')) as { projects?: Record<string, unknown> };
  return Object.keys(state.projects ?? {});
}

/** A build with a real pnpm install, as a runciter worktree holds one: no
 * dependency, so the install needs no network, and a script to run. */
function installed(): ReturnType<typeof built> {
  const site = built();
  write(site.build, 'package.json', '{ "name": "probe", "version": "1.0.0", "private": true, "scripts": { "hello": "echo hello" } }\n');
  const made = spawnSync('pnpm', ['install', '--offline'], {
    cwd: site.build,
    encoding: 'utf8',
    env: command_env(without_setting()),
  });
  if (made.status !== 0) throw new Error(`pnpm install failed: ${made.stdout}${made.stderr}`);
  return site;
}

describe.runIf(HAS_PNPM)('a copy of a build that holds a real pnpm install, without --worktree', () => {
  const abort = new AbortController().signal;
  /** Runs a script through pnpm, then prints where pnpm says the project is. */
  const RUN_THEN_ROOTS = 'pnpm run hello > /dev/null 2>&1; cat node_modules/.pnpm-workspace-state*.json';

  it('shows the cause: with no setting, pnpm in the copy installs again before it runs anything', async () => {
    const site = installed();
    try {
      const real = realpathSync(site.build);
      expect(recorded_roots(site.build)).toEqual([real]);
      const run_hello = (env: Record<string, string>) =>
        with_build_copy(
          { build_root: site.build, linked_modules: null, keep_out: [site.build], temp_root: site.temp_root },
          async (copy) => {
            const ran = await run_in_copy({ command: 'pnpm run hello', cwd: copy.root, env, abort, timeout_ms: 60_000 });
            return { ran, roots: recorded_roots(copy.root), copy_root: copy.root };
          },
        );
      // The copy is the install at another path, so pnpm takes it for stale
      // and installs: the state beside it now names the copy.
      const bare = await run_hello(command_env(without_setting()));
      if (!bare.ok) throw new Error(bare.reason);
      expect(bare.value.roots).toEqual([bare.value.copy_root]);
      // Told not to verify, it runs the script against the install as it stands.
      const told = await run_hello(command_env(without_setting(), copied_install_env(site.build, null)));
      if (!told.ok) throw new Error(told.reason);
      expect(told.value.ran).toMatchObject({ kind: 'exited', exit_code: 0 });
      expect(told.value.roots).toEqual([real]);
      // The build's own install was never touched.
      expect(recorded_roots(site.build)).toEqual([real]);
    } finally {
      site.cleanup();
    }
  });

  it("carries the setting into a tool-loop verifier's commands, so pnpm runs there without installing", async () => {
    const site = installed();
    try {
      const seen: Record<string, { stdout: string }> = {};
      const engine = mock_engine((call) =>
        reports(PASSES, async () => {
          const { call: use } = tools_of(call.opts);
          seen['setting'] = (await use('bash', { command: 'echo "verify=${pnpm_config_verify_deps_before_run-unset}"' })) as { stdout: string };
          seen['roots'] = (await use('bash', { command: RUN_THEN_ROOTS })) as { stdout: string };
        }),
      );
      const env = without_setting(CONTAINED);
      expect(await verify(deps_for(engine, site, local(site.build), { env }))).toMatchObject({ ok: true });
      expect(seen['setting']?.stdout).toBe('verify=false\n');
      const state = JSON.parse(seen['roots']?.stdout ?? '{}') as { projects: Record<string, unknown> };
      expect(Object.keys(state.projects)).toEqual([realpathSync(site.build)]);
      // A claude_cli seat's session carries it the same way.
      expect(verifier_seat_env(site.build, null)).toMatchObject({ pnpm_config_verify_deps_before_run: 'false' });
    } finally {
      site.cleanup();
    }
  });

  it("carries it into the harness's re-runs, on the build's copy and on the seed's", async () => {
    const site = installed();
    const { workspace: seed, cleanup: drop_seed } = temp_workspace();
    const { workspace: out, cleanup: drop_out } = temp_workspace();
    try {
      // The seed as a full run checks it out: tracked files, the build's install linked in.
      write(seed, 'package.json', readFileSync(join(site.build, 'package.json'), 'utf8'));
      const install = realpathSync(join(site.build, 'node_modules'));
      symlinkSync(install, join(seed, 'node_modules'), 'dir');
      const log = join(out, 'settings.log');
      // Exits 0 only where the build's `cli.js` is and pnpm did not install again.
      const command =
        `echo "verify=\${pnpm_config_verify_deps_before_run-unset}" >> ${log}; ` +
        'pnpm run hello > /dev/null 2>&1; test -f cli.js && ! grep -q "$PWD" node_modules/.pnpm-workspace-state*.json';
      const checked = await reproduce_report(
        { results: [{ item: 'S1', status: 'pass', command, saw: 'ran' }], findings: [] },
        {
          build_root: site.build,
          linked_modules: null,
          keep_out: [site.build],
          temp_root: site.temp_root,
          // The check's environment with no setting in it, as without --worktree.
          env: command_env(without_setting()),
          abort,
          seed: { root: seed, linked_modules: install },
        },
      );
      expect(checked.results.map((result) => [result.item, result.status, result.check.outcome])).toEqual([
        ['S1', 'pass', 'reproduced'],
      ]);
      // One run on the build's copy and one on the seed's, each told.
      expect(readFileSync(log, 'utf8')).toBe('verify=false\nverify=false\n');
      expect(recorded_roots(site.build)).toEqual([realpathSync(site.build)]);
    } finally {
      drop_out();
      drop_seed();
      site.cleanup();
    }
  });
});

describe('a copy of a build with no pnpm install', () => {
  it("gets no such variable: not the verifier's commands, its session, nor the harness's re-runs", async () => {
    const site = built();
    try {
      // An install pnpm did not make counts as none.
      write(site.build, 'node_modules/dep/index.js', 'module.exports = 1;\n');
      let printed = '';
      const engine = mock_engine((call) =>
        reports(PASSES, async () => {
          const { call: use } = tools_of(call.opts);
          printed = ((await use('bash', { command: 'echo "verify=${pnpm_config_verify_deps_before_run-unset}"' })) as { stdout: string }).stdout;
        }),
      );
      expect(await verify(deps_for(engine, site, local(site.build), { env: without_setting(CONTAINED) }))).toMatchObject({ ok: true });
      expect(printed).toBe('verify=unset\n');
      expect(verifier_seat_env(site.build, null)).not.toHaveProperty('pnpm_config_verify_deps_before_run');
      const checked = await reproduce_report(
        { results: [{ item: 'S1', status: 'pass', command: 'test "${pnpm_config_verify_deps_before_run-unset}" = unset', saw: 'unset' }], findings: [] },
        {
          build_root: site.build,
          linked_modules: null,
          keep_out: [site.build],
          temp_root: site.temp_root,
          env: command_env(without_setting()),
          abort: new AbortController().signal,
        },
      );
      expect(checked.results.map((result) => result.check.outcome)).toEqual(['reproduced']);
    } finally {
      site.cleanup();
    }
  });
});

describe('a claude_cli verifier', () => {
  /** A stand-in for the engine fascicle derives, recording what it was derived
   * for and whether it was disposed. */
  function sandboxed(reply: () => MockReply): {
    engine: MockEngine;
    derived: Array<{ from: Engine; options: VerifierSandboxOptions }>;
    disposed: () => number;
    derive: (from: Engine, options: VerifierSandboxOptions) => Engine;
  } {
    const engine = mock_engine(reply);
    const derived: Array<{ from: Engine; options: VerifierSandboxOptions }> = [];
    let disposals = 0;
    const tracked: Engine = {
      ...engine,
      dispose: async () => {
        disposals += 1;
      },
    };
    return {
      engine,
      derived,
      disposed: () => disposals,
      derive: (from, options) => {
        derived.push({ from, options });
        return tracked;
      },
    };
  }

  it('makes its call on an engine derived for its copy, under the sandbox, and never on the run\'s own', async () => {
    const site = built();
    try {
      const base = mock_engine(() => reports(PASSES));
      const seat = sandboxed(() => reports(PASSES));
      const config = test_config({ workspace: site.build, mode: 'verify', verifier_allow_hosts: ['mini.local'] });
      // On the host, with nothing set: a claude_cli verifier is not refused.
      const outcome = await verify(deps_for(base, site, config, { env: {}, sandbox_engine: seat.derive }));
      expect(outcome).toMatchObject({ ok: true });
      expect(base.calls).toHaveLength(0);
      expect(seat.engine.calls).toHaveLength(1);
      expect(seat.derived).toHaveLength(1);
      expect(seat.derived[0]?.from).toBe(base);
      const copy_root = seat.derived[0]?.options.copy_root ?? '';
      expect(basename(dirname(copy_root))).toMatch(/^volley-verify-/);
      expect(copy_root.startsWith(site.build)).toBe(false);
      expect(seat.derived[0]?.options.linked_modules).toBeNull();
      // Its shell may reach the hosts the operator named, and the seat runs on no URL of its own.
      expect(seat.derived[0]?.options.network_allowlist).toEqual(['mini.local']);
      // The session's engine goes with the session, and so does the copy.
      expect(seat.disposed()).toBe(1);
      expect(existsSync(copy_root)).toBe(false);
    } finally {
      site.cleanup();
    }
  });

  it("holds the CLI's own tools under the verifier's list, with no --settings of its own and no injected tool", async () => {
    const site = built();
    try {
      const seat = sandboxed(() => reports(PASSES));
      const config = test_config({ workspace: site.build });
      await verify(deps_for(mock_engine(() => reports(PASSES)), site, config, { sandbox_engine: seat.derive }));
      const opts = seat.engine.calls[0]?.opts;
      const copy_root = seat.derived[0]?.options.copy_root ?? '';
      expect(opts?.tools).toBeUndefined();
      expect(opts?.max_steps).toBeUndefined();
      expect(opts?.provider_options).toEqual({
        claude_cli: {
          allowed_tools: ['Read(/**)', 'Edit(/**)', 'Bash'],
          extra_args: ['--disallowedTools', 'WebFetch,WebSearch,NotebookEdit'],
          // Node's fetch takes the sandbox's proxy, the one way to an allowlisted host,
          // and pnpm's and npm's user configs, which the sandbox refuses, point at nothing.
          // npm's cache, which the sandbox refuses too, is in the copy, and npm asks no
          // registry whether it is out of date. Upper case, so `pnpm run` passes them on.
          env: {
            NODE_USE_ENV_PROXY: '1',
            XDG_CONFIG_HOME: '/var/empty/volley-verifier-config',
            NPM_CONFIG_USERCONFIG: '/var/empty/volley-verifier-npmrc',
            NPM_CONFIG_CACHE: join(copy_root, 'node_modules', '.cache', 'npm'),
            NPM_CONFIG_UPDATE_NOTIFIER: 'false',
            // The run's mark, so the run can stop what the seat's commands leave behind.
            VOLLEY_RUN_ID: run_mark(config.run_id),
          },
        },
      });
      // The cache is nowhere but the seat's own copy, which is gone with the session.
      expect(basename(dirname(copy_root))).toMatch(/^volley-verify-/);
      expect(existsSync(copy_root)).toBe(false);
      expect([...VERIFIER_ALLOWED_TOOLS]).toEqual(['Read(/**)', 'Edit(/**)', 'Bash']);
      expect(VERIFIER_DISALLOWED_TOOLS).toBe('WebFetch,WebSearch,NotebookEdit');
      // fascicle refuses a second --settings under the sandbox, which carries the file blocks itself.
      expect(JSON.stringify(opts?.provider_options)).not.toContain('--settings');
      expect(String(opts?.system)).toContain('Bash runs in a sandbox');
    } finally {
      site.cleanup();
    }
  });

  it("hands a host's mark on its run to the seat's commands, and nothing when there is no host", async () => {
    const site = built();
    try {
      const session_env = async (env: Record<string, string | undefined>): Promise<Record<string, string>> => {
        const seat = sandboxed(() => reports(PASSES));
        const config = test_config({ workspace: site.build });
        const deps = deps_for(mock_engine(() => reports(PASSES)), site, config, { sandbox_engine: seat.derive, env });
        expect(await verify(deps)).toMatchObject({ ok: true });
        const options = seat.engine.calls[0]?.opts.provider_options as { claude_cli?: { env?: Record<string, string> } } | undefined;
        return options?.claude_cli?.env ?? {};
      };
      // A browser a test runner starts leaves the seat's process group, so the
      // mark in its environment is all the host has to find it by.
      const hosted = await session_env({ ...CONTAINED, RUNCITER_RUN_ID: 'rhostrun1', ANTHROPIC_API_KEY: 'sk-ant-secret' });
      expect(hosted['RUNCITER_RUN_ID']).toBe('rhostrun1');
      expect(hosted).not.toHaveProperty('ANTHROPIC_API_KEY');
      expect(await session_env(CONTAINED)).not.toHaveProperty('RUNCITER_RUN_ID');
    } finally {
      site.cleanup();
    }
  });

  it("tells pnpm not to verify the install when its copy links to the workspace's, and only then", async () => {
    const site = built();
    try {
      const session_env = async (linked_modules: string | null): Promise<unknown> => {
        const seat = sandboxed(() => reports(PASSES));
        const config = test_config({ workspace: site.build });
        const deps = deps_for(mock_engine(() => reports(PASSES)), site, config, { sandbox_engine: seat.derive, linked_modules });
        expect(await verify(deps)).toMatchObject({ ok: true });
        // The sandbox may read the same install the setting is about.
        expect(seat.derived[0]?.options.linked_modules).toBe(linked_modules);
        const options = seat.engine.calls[0]?.opts.provider_options as
          | { claude_cli?: { env?: Record<string, string> } }
          | undefined;
        // The npm cache's path is the copy's, which differs each session.
        // And the run's mark is the run's id, which differs each run.
        const { NPM_CONFIG_CACHE: cache, VOLLEY_RUN_ID: mark, ...rest } = options?.claude_cli?.env ?? {};
        expect(cache).toBe(join(seat.derived[0]?.options.copy_root ?? '', 'node_modules', '.cache', 'npm'));
        expect(mark).toBe(run_mark(config.run_id));
        return rest;
      };
      const unlinked = {
        NODE_USE_ENV_PROXY: '1',
        XDG_CONFIG_HOME: '/var/empty/volley-verifier-config',
        NPM_CONFIG_USERCONFIG: '/var/empty/volley-verifier-npmrc',
        NPM_CONFIG_UPDATE_NOTIFIER: 'false',
      };
      // Linked, `pnpm check` in the copy would run `pnpm install`, which the sandbox refuses.
      expect(await session_env('/work/repo/node_modules')).toEqual({
        ...unlinked,
        pnpm_config_verify_deps_before_run: 'false',
      });
      expect(await session_env(null)).toEqual(unlinked);
    } finally {
      site.cleanup();
    }
  });

  it("keeps npm's cache in the seat's copy, under names `pnpm run` passes on to a script", () => {
    const env = verifier_seat_env('/tmp/volley-verify-x/build', null);
    // `pnpm run` drops a lower-case `npm_config_*` variable from a script's environment, so
    // `npm pack` under `pnpm check` would still reach for `~/.npm`, which the sandbox refuses.
    expect(Object.keys(env).filter((name) => name.startsWith('npm_config_'))).toEqual([]);
    expect(env['NPM_CONFIG_CACHE']).toBe('/tmp/volley-verify-x/build/node_modules/.cache/npm');
    expect(env['NPM_CONFIG_UPDATE_NOTIFIER']).toBe('false');
    // Linked or not, the cache is the copy's own and never the workspace's install.
    const linked = verifier_seat_env('/tmp/volley-verify-x/build', '/work/repo/node_modules');
    expect(linked['NPM_CONFIG_CACHE']).toBe(env['NPM_CONFIG_CACHE']);
    expect(linked['pnpm_config_verify_deps_before_run']).toBe('false');
  });

  it('disposes the session engine and removes the copy when the call fails', async () => {
    const site = built();
    try {
      const seat = sandboxed(() => ({ content: null, error: new Error('sandbox_unavailable') }));
      const config = test_config({ workspace: site.build });
      const deps = deps_for(mock_engine(() => reports(PASSES)), site, config, { sandbox_engine: seat.derive });
      await expect(verify(deps)).rejects.toThrow('sandbox_unavailable');
      expect(seat.disposed()).toBe(1);
      expect(readdirSync(site.temp_root)).toEqual([]);
    } finally {
      site.cleanup();
    }
  });

  it("is held by Claude Code's sandbox: writes only in the copy, no outside network, localhost, no repo settings", () => {
    const entry = verifier_claude_cli_config({
      copy_root: '/private/tmp/volley-verify-abc/build',
      linked_modules: null,
      platform: 'darwin',
      home: '/Users/u',
      env: { VOLLEY_AUTH_MODE: 'oauth', ANTHROPIC_API_KEY: 'sk-ant-secret' },
    });
    expect(entry.default_cwd).toBe('/private/tmp/volley-verify-abc/build');
    expect(entry.sandbox).toEqual({
      kind: 'claude_code',
      allow_local_binding: true,
      additional_read_paths: ['/Users/u/.cache/node/corepack'],
    });
    expect(entry.setting_sources).toEqual([]);
    expect(entry.auth_mode).toBe('oauth');
    expect(entry.omit_env).toEqual(['OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY']);
    expect('api_key' in entry).toBe(false);
  });

  it("may read the workspace's install when its copy links to it, and corepack's cache, and nothing else outside", () => {
    const entry = verifier_claude_cli_config({
      copy_root: '/private/tmp/volley-verify-abc/build',
      linked_modules: '/work/repo/node_modules',
      platform: 'darwin',
      home: '/Users/u',
      env: {},
    });
    expect(entry.sandbox).toEqual({
      kind: 'claude_code',
      allow_local_binding: true,
      additional_read_paths: ['/work/repo/node_modules', '/Users/u/.cache/node/corepack'],
    });
  });

  it('binds localhost on macOS alone, where the key does something, and reaches its allowlist and no other host', () => {
    const on = (platform: NodeJS.Platform, network_allowlist?: string[]) => {
      const sandbox = verifier_claude_cli_config({
        copy_root: '/tmp/volley-verify-abc/build',
        linked_modules: null,
        platform,
        env: {},
        ...(network_allowlist !== undefined ? { network_allowlist } : {}),
      }).sandbox;
      // The read paths are their own test's; this one is the network's.
      if (sandbox === undefined) return sandbox;
      const { additional_read_paths: _reads, ...rest } = sandbox as typeof sandbox & { additional_read_paths?: string[] };
      return rest;
    };
    expect(on('darwin')).toEqual({ kind: 'claude_code', allow_local_binding: true });
    // On Linux and WSL2 each command has its own loopback already.
    expect(on('linux')).toEqual({ kind: 'claude_code' });
    expect(on('darwin', ['192.168.1.20', 'mini.local'])).toEqual({
      kind: 'claude_code',
      network_allowlist: ['192.168.1.20', 'mini.local'],
      allow_local_binding: true,
    });
    expect(on('linux', ['mini.local'])).toEqual({ kind: 'claude_code', network_allowlist: ['mini.local'] });
    // An empty list is no network, as fascicle reads it, and is left off.
    expect(on('darwin', [])).toEqual({ kind: 'claude_code', allow_local_binding: true });
  });

  it("lists the run's own seat URLs' hosts on the LAN and each named host, and nothing on the internet", () => {
    const run = test_config({
      workspace: '/w',
      mode: 'run',
      builder_provider: 'ollama',
      builder_url: 'http://192.168.1.20:11434',
      verifier_allow_hosts: ['studio.local', '192.168.1.20'],
    });
    expect(verifier_network_allowlist(verifier_network(run), {})).toEqual(['192.168.1.20', 'studio.local']);
    // A seat that resolves its URL from the environment is read as it resolves it.
    const from_env = test_config({ workspace: '/w', mode: 'run', builder_provider: 'ollama', builder_url: null });
    expect(verifier_network_allowlist(verifier_network(from_env), { VOLLEY_OLLAMA_URL: 'http://mini.local:11434' })).toEqual([
      'mini.local',
    ]);
    // Loopback needs no entry, and the internet gets none.
    expect(verifier_network_allowlist(verifier_network(from_env), {})).toEqual([]);
    const remote = test_config({ workspace: '/w', mode: 'run', builder_provider: 'openrouter', builder_url: null });
    expect(verifier_network_allowlist(verifier_network(remote), {})).toEqual([]);
    const public_url = test_config({ workspace: '/w', mode: 'run', builder_provider: 'ollama', builder_url: 'http://ollama.example.com:11434' });
    expect(verifier_network_allowlist(verifier_network(public_url), {})).toEqual([]);
    // A verify runs no builder, so a builder's URL is not its seat's.
    const verify = test_config({ workspace: '/w', mode: 'verify', builder_provider: 'ollama', builder_url: 'http://192.168.1.20:11434' });
    expect(verifier_network_allowlist(verifier_network(verify), {})).toEqual([]);
    // Preflight says what the shell may reach.
    expect(verifier_reach_line(run, {}, 'darwin')).toBe(
      'verifier network: localhost (any port), 192.168.1.20, studio.local; no other host',
    );
    expect(verifier_reach_line(verify, {}, 'linux')).toBe("verifier network: its own commands' localhost; no other host");
  });

  it('is a config error where the sandbox is not available, in words that say what to do', () => {
    const fine = { platform: 'darwin' as const, version: [2, 1, 327] as const, missing_tools: [] };
    expect(claude_sandbox_refusal(fine)).toBeNull();
    expect(claude_sandbox_refusal({ ...fine, platform: 'win32' })).toContain('no sandbox on native Windows');
    expect(claude_sandbox_refusal({ ...fine, version: null })).toContain('could not read the Claude Code version');
    expect(claude_sandbox_refusal({ ...fine, version: [2, 1, 313] })).toBe(
      'Claude Code 2.1.313 is older than 2.1.314, the first whose sandbox holds a claude_cli verifier: run `claude update`',
    );
    expect(claude_sandbox_refusal({ ...fine, version: [2, 1, 314] })).toBeNull();
    expect(claude_sandbox_refusal({ ...fine, platform: 'linux', missing_tools: ['bwrap', 'socat'] })).toContain(
      "Claude Code's sandbox needs bwrap and socat on Linux and WSL2, and they are not on the PATH",
    );
    // The tools are read on Linux alone.
    expect(claude_sandbox_refusal({ ...fine, missing_tools: ['bwrap'] })).toBeNull();
  });

  it('reads the machine for that refusal, and never refuses a verifier on another provider', () => {
    const old = { claude_version: () => '2.1.300 (Claude Code)\n', platform: 'darwin' as const };
    expect(verifier_sandbox_refusal('claude_cli', {}, old)).toContain('older than 2.1.314');
    expect(verifier_sandbox_refusal('ollama', {}, old)).toBeNull();
    expect(
      verifier_sandbox_refusal('claude_cli', {}, { claude_version: () => '2.1.327 (Claude Code)\n', platform: 'darwin' }),
    ).toBeNull();
    const asked: string[][] = [];
    const on_linux = verifier_sandbox_refusal('claude_cli', {}, {
      claude_version: () => '2.1.327 (Claude Code)\n',
      platform: 'linux',
      commands_missing: (tools) => {
        asked.push([...tools]);
        return ['socat'];
      },
    });
    expect(asked).toEqual([['bwrap', 'socat']]);
    expect(on_linux).toContain('needs socat on Linux and WSL2, and it is not on the PATH');
  });
});
