/**
 * The handoff between a builder's container and the host half, with one side
 * misbehaving (D57 (fallback-on-a-mac)).
 *
 * `hidden_host.test.ts` runs whole runs where both sides are volley. This file
 * is what each side does when the other is not: the builder can write the
 * requests folder, so the host half reads every request as untrusted, and the
 * run inside counts a reply only when it is about its own build. A wrong
 * branch here costs a verdict or hands a builder more than a failed item's id
 * (C12 (hidden-holdout)), and before this file a coverage run reached about
 * half of them.
 *
 * No container runs. The builder's container is a function that writes
 * request files by hand, and the seat's and each hidden test's are functions
 * that write or exit as the test says.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { exit_code_for_error } from '../../src/exit_codes.js';
import {
  asked_share,
  build_fingerprint,
  EXIT_HIDDEN_HARNESS,
  HANDOFF_DIR_ENV,
  HIDDEN_HOST_ENV,
  hidden_host_role,
  hidden_tests_on_host,
  host_half_folders,
  host_half_options,
  host_held_share,
  refuse_missing_handoff,
  request_hidden,
  request_tests,
  run_hidden_test_inside,
  run_host_half,
} from '../../src/hidden_host.js';
import type { ContainerJob, ContainerRunner, HostHalfOptions } from '../../src/hidden_host.js';
import { HIDDEN_FILE } from '../../src/hidden_tests.js';
import type { ContractItem, HiddenShare } from '../../src/types.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

function thrown(run: () => unknown): unknown {
  try {
    run();
  } catch (err) {
    return err;
  }
  throw new Error('expected a throw');
}

async function rejection(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error('expected a rejection');
}

function temp_dir(prefix: string): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

async function until(done: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const ITEMS: ContractItem[] = [
  { id: 'S1', kind: 'S', slug: 'alpha', text: 'the alpha file is written.', source: 'contract' },
  { id: 'S2', kind: 'S', slug: 'beta', text: 'the beta file is written.', source: 'contract' },
];

const FINGERPRINT_OF_NOTHING = 'a'.repeat(64);

// ---------------------------------------------------------------------------
// The host half, answering a builder's container it doesn't trust.

type Reply = Record<string, unknown> & { kind: string };

/** What a stand-in builder's container can do: write a request, by a body or
 * by raw text, and wait for the host half's reply or its note that it gave
 * none. */
type Inside = {
  mount: string;
  ask: (name: string, body: unknown) => Promise<Reply | null>;
};

type Stand = {
  /** The seat container's stand-in: what it writes into its folder, and its exit. */
  seat?: (seat_dir: string) => number;
  /** Each hidden test's container's stand-in. */
  hidden?: (job: ContainerJob, mount: string) => { exit_code: number; output?: string; timed_out?: boolean };
  /** The run's config. volley writes it in the builder's container before any
   * seat runs, so a fresh run's is written as that container starts. */
  run_config?: Record<string, unknown>;
  /** A resumed run: its config is there before the host half starts. */
  resume?: boolean;
  before?: (folders: ReturnType<typeof host_half_folders>, mount: string) => void;
};

async function host_half(
  inside: (io: Inside) => Promise<void>,
  stand: Stand = {},
): Promise<{ exit: number; logs: string[]; jobs: ContainerJob[]; folders: ReturnType<typeof host_half_folders> }> {
  const mount = temp_dir('volley-host-requests-mount-');
  const state_root = temp_dir('volley-host-requests-state-');
  const run_id = 'run-1';
  const folders = host_half_folders(state_root, run_id);
  const logs: string[] = [];
  const jobs: ContainerJob[] = [];
  try {
    writeFileSync(join(mount, 'README.md'), 'the seed\n');
    stand.before?.(folders, mount);
    const write_config = (): void => {
      if (stand.run_config === undefined) return;
      mkdirSync(folders.run, { recursive: true });
      writeFileSync(join(folders.run, 'config.json'), JSON.stringify(stand.run_config));
    };
    if (stand.resume === true) write_config();
    const runner: ContainerRunner = async (job) => {
      jobs.push(job);
      if (job.name.endsWith('-builder')) {
        write_config();
        await inside({
          mount,
          ask: async (name, body) => {
            const from = logs.length;
            writeFileSync(join(folders.requests, name), typeof body === 'string' ? body : JSON.stringify(body));
            const reply_path = join(folders.replies, name);
            await until(
              () => existsSync(reply_path) || logs.slice(from).some((line) => line.startsWith(`ignored ${name}:`)),
              `an answer to ${name}`,
            );
            return existsSync(reply_path) ? (JSON.parse(readFileSync(reply_path, 'utf8')) as Reply) : null;
          },
        });
        return { exit_code: 7, output: '', timed_out: false };
      }
      if (job.name.endsWith('-seat')) {
        return { exit_code: stand.seat?.(folders.seat) ?? 1, output: '', timed_out: false };
      }
      const ran = stand.hidden?.(job, mount) ?? { exit_code: 0 };
      return { exit_code: ran.exit_code, output: ran.output ?? '', timed_out: ran.timed_out ?? false };
    };
    const options: HostHalfOptions = {
      mount,
      workdir: mount,
      image: 'volley-sandbox:latest',
      state_root,
      run_id,
      volley_args: stand.resume === true ? ['resume', run_id] : ['--verify', 'always'],
      network: 'none',
      model_host: null,
      store_volume: null,
      uid: 501,
      gid: 20,
      runner,
      log: (line) => logs.push(line),
    };
    const exit = await run_host_half(options);
    return { exit, logs, jobs, folders };
  } finally {
    rmSync(mount, { recursive: true, force: true });
    rmSync(state_root, { recursive: true, force: true });
  }
}

function hidden_request(iteration: number, build_root: string, fingerprint = FINGERPRINT_OF_NOTHING): unknown {
  return { kind: 'hidden', iteration, build_root, linked_modules: null, fingerprint };
}

/** A seat that accepted one test per item, each with one file. */
function seat_with_tests(seat_dir: string): number {
  const accepted = ITEMS.map((item) => ({
    item: item.id,
    files: [{ path: `test/${item.slug}.test.sh`, content: `test -f src/${item.slug}.txt\n` }],
    command: `sh test/${item.slug}.test.sh`,
    checks: `the ${item.slug} file`,
    seed: { kind: 'exited', exit_code: 1, output: '', duration_ms: 1 },
    seen_to_fail: true,
  }));
  const record = { provider: 'lmstudio', model: 'qwen', session_id: null, duration_ms: 1 };
  writeFileSync(
    join(seat_dir, 'tests.json'),
    JSON.stringify({ record, notes: [{ subject: 'S1', reason: 'was slow' }], accepted, rejected: [], untested: [] }),
  );
  return 0;
}

describe('the host half, on a request volley never makes', () => {
  it('answers nothing that is not a request, and exits as the builder container does', async () => {
    const { exit, logs, jobs } = await host_half(async ({ ask, mount }) => {
      expect(await ask('note.json', 'not json at all')).toBeNull();
      expect(await ask('other.json', { kind: 'other' })).toBeNull();
      // A hidden request under another iteration's name is not one volley makes.
      expect(await ask('hidden-002.json', hidden_request(1, mount))).toBeNull();
    }, { run_config: { max_iterations: 3 } });
    expect(exit).toBe(7);
    expect(logs).toContain('ignored note.json: not a request');
    expect(logs).toContain('ignored other.json: not a request volley makes');
    expect(logs).toContain('ignored hidden-002.json: not a request volley makes');
    expect(jobs.map((job) => job.name)).toEqual(['volley-run-1-builder']);
  });

  it('answers a tests request it cannot read with the reason, and never starts a seat for it', async () => {
    const { jobs } = await host_half(async ({ ask }) => {
      const reply = await ask('tests.json', { kind: 'tests', items: [], share: 0.5 });
      expect(reply?.kind).toBe('error');
      expect(String(reply?.['reason'])).toContain('items');
    });
    expect(jobs.some((job) => job.name.endsWith('-seat'))).toBe(false);
  });
});

describe("the host half's hidden-run budget", () => {
  it('gives a run with no readable config no hidden run at all', async () => {
    const { logs, jobs } = await host_half(async ({ ask, mount }) => {
      const reply = await ask('hidden-001.json', hidden_request(1, mount));
      expect(reply).toEqual({ kind: 'error', reason: "this run's 0 hidden run(s) are spent" });
    });
    expect(logs).toContain("ignored hidden-001.json: the run's 0 hidden run(s) are spent");
    expect(jobs).toHaveLength(1);
  });

  it('reads no budget off a config whose rounds are not a whole number from 1', async () => {
    for (const max_iterations of [0, 1.5, '3']) {
      await host_half(
        async ({ ask, mount }) => {
          expect((await ask('hidden-001.json', hidden_request(1, mount)))?.['reason']).toBe(
            "this run's 0 hidden run(s) are spent",
          );
        },
        { run_config: { max_iterations }, resume: true },
      );
    }
  });

  it('counts every request it takes, however it ends, and takes an iteration once, in order', async () => {
    const { logs } = await host_half(
      async ({ ask, mount }) => {
        // Taken, 1 of 3: a build root outside the mount.
        const outside = await ask('hidden-002.json', hidden_request(2, '/somewhere/else'));
        expect(outside).toEqual({ kind: 'error', reason: 'the build root /somewhere/else is outside the mount' });
        const climbs = await ask('hidden-003.json', hidden_request(3, `${mount}/../elsewhere`));
        expect(String(climbs?.['reason'])).toContain('is outside the mount');
        // An iteration at or before the last one answered gets no reply, and costs nothing.
        expect(await ask('hidden-001.json', hidden_request(1, mount))).toBeNull();
        // Taken, 3 of 3: inside the mount, where no test was ever kept.
        const none = await ask('hidden-004.json', hidden_request(4, join(mount, 'sub')));
        expect(none).toEqual({ kind: 'error', reason: 'this run has no hidden tests kept here' });
        const spent = await ask('hidden-005.json', hidden_request(5, mount));
        expect(spent).toEqual({ kind: 'error', reason: "this run's 3 hidden run(s) are spent" });
      },
      { run_config: { max_iterations: 3, worktree: false }, resume: true },
    );
    expect(logs).toContain("ignored hidden-001.json: iteration 1's hidden run was answered already");
  });

  it('doubles the budget under --worktree, for the one restart', async () => {
    await host_half(
      async ({ ask, mount }) => {
        for (const iteration of [1, 2]) {
          expect((await ask(`hidden-00${String(iteration)}.json`, hidden_request(iteration, mount)))?.['reason']).toBe(
            'this run has no hidden tests kept here',
          );
        }
        expect((await ask('hidden-003.json', hidden_request(3, mount)))?.['reason']).toBe(
          "this run's 2 hidden run(s) are spent",
        );
      },
      { run_config: { max_iterations: 1, worktree: true }, resume: true },
    );
  });
});

describe("the host half's tests, written once a run", () => {
  it('answers with the reason when the seat container leaves no tests', async () => {
    await host_half(
      async ({ ask }) => {
        const reply = await ask('tests.json', { kind: 'tests', items: ITEMS, share: 0.5 });
        expect(reply).toEqual({ kind: 'error', reason: 'the seat container exited 3 without the tests' });
      },
      { seat: () => 3, run_config: { max_iterations: 2 } },
    );
    // An exit 0 with nothing written is no better.
    await host_half(
      async ({ ask }) => {
        const reply = await ask('tests.json', { kind: 'tests', items: ITEMS, share: 0.5 });
        expect(reply).toEqual({ kind: 'error', reason: 'the seat container exited 0 without the tests' });
      },
      { seat: () => 0, run_config: { max_iterations: 2 } },
    );
  });

  it('refuses to write them again for a run that already has its hidden share kept', async () => {
    const { jobs } = await host_half(
      async ({ ask }) => {
        const reply = await ask('tests.json', { kind: 'tests', items: ITEMS, share: 0.5 });
        expect(reply).toEqual({
          kind: 'error',
          reason: "this run's tests were written already, and are written once a run",
        });
      },
      {
        resume: true,
        run_config: { max_iterations: 2 },
        seat: seat_with_tests,
        before: (folders) => {
          mkdirSync(join(folders.kept, 'tests'), { recursive: true });
          writeFileSync(join(folders.kept, HIDDEN_FILE), '{}');
        },
      },
    );
    expect(jobs.some((job) => job.name.endsWith('-seat'))).toBe(false);
  });

  it('keeps the whole share at share 1 and tells the builder each hidden item by id and text alone', async () => {
    const { logs, folders } = await host_half(
      async ({ ask }) => {
        const reply = await ask('tests.json', { kind: 'tests', items: ITEMS, share: 1 });
        expect(reply?.kind).toBe('tests');
        expect(reply?.['visible']).toEqual([]);
        expect(reply?.['accepted']).toBe(2);
        expect(reply?.['hidden']).toEqual(ITEMS.map((item) => ({ item: item.id, text: item.text })));
        // Nothing of a hidden test's command, path or body is in the reply.
        const text = JSON.stringify(reply);
        expect(text).not.toContain('.test.sh');
        expect(text).not.toContain('test -f');
      },
      { seat: seat_with_tests, run_config: { max_iterations: 2 } },
    );
    expect(logs).toContain('tester: S1 was slow');
    expect(logs).toContain('tests: 2 accepted, 2 of them kept here');
    expect(folders.kept).toContain('.host-half');
  });
});

describe("the host half's hidden run, over a build it checks before and after", () => {
  async function hidden_run(
    hidden: NonNullable<Stand['hidden']>,
    fingerprint_of: (mount: string) => string = build_fingerprint,
  ): Promise<{ reply: Reply | null; jobs: ContainerJob[] }> {
    let reply: Reply | null = null;
    const { jobs } = await host_half(
      async ({ ask, mount }) => {
        expect((await ask('tests.json', { kind: 'tests', items: ITEMS, share: 1 }))?.kind).toBe('tests');
        reply = await ask('hidden-001.json', hidden_request(1, mount, fingerprint_of(mount)));
      },
      { seat: seat_with_tests, hidden, run_config: { max_iterations: 2 } },
    );
    return { reply, jobs };
  }

  it('counts an exit 0 as a pass, any other exit and a timeout as a fail, and sends no output back', async () => {
    const { reply, jobs } = await hidden_run((job) =>
      job.name.includes('-hidden-1-1-')
        ? { exit_code: 0, output: 'SECRET-OUTPUT-ONE' }
        : { exit_code: 0, output: 'SECRET-OUTPUT-TWO', timed_out: true },
    );
    expect(reply?.kind).toBe('hidden');
    const results = reply?.['results'] as Array<{ item: string; passed: boolean; ended: string }>;
    expect(results.map((result) => [result.item, result.passed, result.ended])).toEqual([
      ['S1', true, 'exited'],
      ['S2', false, 'timed_out'],
    ]);
    expect(JSON.stringify(reply)).not.toContain('SECRET-OUTPUT');
    const hidden_jobs = jobs.filter((job) => job.name.includes('-hidden-'));
    expect(hidden_jobs).toHaveLength(2);
    expect(hidden_jobs.every((job) => job.output === 'capture' && job.timeout_ms !== undefined)).toBe(true);
  });

  it('answers with the reason, and counts nothing, when a container never ran its test', async () => {
    const { reply } = await hidden_run(() => ({ exit_code: EXIT_HIDDEN_HARNESS }));
    expect(reply).toEqual({ kind: 'error', reason: "the container for S1's hidden test never ran it" });
  });

  it("refuses a build that isn't the one the request printed, before any test runs", async () => {
    const { reply, jobs } = await hidden_run(() => ({ exit_code: 0 }), () => FINGERPRINT_OF_NOTHING);
    expect(reply).toEqual({ kind: 'error', reason: "iteration 1's build changed before its hidden run" });
    expect(jobs.some((job) => job.name.includes('-hidden-'))).toBe(false);
  });

  it('refuses a build that changed while its hidden tests ran', async () => {
    const { reply } = await hidden_run((_job, mount) => {
      writeFileSync(join(mount, 'slipped-in.txt'), 'after the gate\n');
      return { exit_code: 0 };
    });
    expect(reply).toEqual({ kind: 'error', reason: "iteration 1's build changed while its hidden tests ran" });
  });
});

describe('what the host half refuses to start', () => {
  const options = (overrides: Partial<HostHalfOptions>): HostHalfOptions => ({
    mount: '/nowhere',
    image: 'volley-sandbox:latest',
    state_root: '/nowhere/state',
    run_id: 'run-1',
    volley_args: ['--verify', 'always'],
    network: 'none',
    model_host: null,
    store_volume: null,
    uid: null,
    gid: null,
    runner: async () => {
      throw new Error('a container was started');
    },
    log: () => {},
    ...overrides,
  });

  it('a run id that is not one, before any folder is made', async () => {
    const message = await rejection(run_host_half(options({ run_id: '../escape' })));
    expect(message).toContain('the run id must be letters, digits');
    expect(existsSync('/nowhere')).toBe(false);
  });

  it('a fresh run over state a run already has, and volley args that name their own run id', async () => {
    const state_root = temp_dir('volley-host-requests-refused-');
    try {
      mkdirSync(join(state_root, 'run-1'));
      writeFileSync(join(state_root, 'run-1', 'summary.json'), '{}');
      expect(await rejection(run_host_half(options({ state_root })))).toContain(
        'already has state at',
      );
      for (const flag of [['--run-id', 'mine'], ['--run-id=mine']]) {
        const fresh = temp_dir('volley-host-requests-refused-');
        try {
          const message = await rejection(run_host_half(options({ state_root: fresh, volley_args: ['--verify', 'always', ...flag] })));
          expect(message).toContain('leave it out of the volley args');
        } finally {
          rmSync(fresh, { recursive: true, force: true });
        }
      }
    } finally {
      rmSync(state_root, { recursive: true, force: true });
    }
  });
});

describe("volley contain's options", () => {
  const flags = (mount: string) => ({
    mount,
    image: 'volley-sandbox:latest',
    state_root: 'state',
    run_id: undefined,
    volley_args: ['--verify', 'always'],
    network: undefined,
    model_host: undefined,
    store_volume: undefined,
  });

  it('fills the defaults: an allowlist network over the host gateway, the store volume, a dated run id', () => {
    const mount = temp_dir('volley-contain-options-');
    try {
      const made = host_half_options(flags(mount));
      expect(made.network).toBe('allowlist');
      expect(made.model_host).toBe('host.docker.internal');
      expect(made.store_volume).toBe('volley-pnpm-store');
      expect(made.run_id).toMatch(/^contain-\d{14}$/);
      expect(made.mount).toBe(mount);
      expect(made.state_root).toBe(join(process.cwd(), 'state'));
      expect(made.uid).toBe(process.getuid?.() ?? null);
    } finally {
      rmSync(mount, { recursive: true, force: true });
    }
  });

  it('takes no model host with no network, no store on `none`, and a resumed run by its own id', () => {
    const mount = temp_dir('volley-contain-options-');
    try {
      const offline = host_half_options({ ...flags(mount), network: 'none', model_host: 'gpu.lan', store_volume: 'none' });
      expect(offline.model_host).toBeNull();
      expect(offline.store_volume).toBeNull();
      const named = host_half_options({ ...flags(mount), model_host: 'gpu.lan', store_volume: 'mine', run_id: 'r7' });
      expect(named).toMatchObject({ model_host: 'gpu.lan', store_volume: 'mine', run_id: 'r7' });
      const resumed = host_half_options({ ...flags(mount), volley_args: ['resume', 'r9'] });
      expect(resumed.run_id).toBe('r9');
      expect(host_half_options({ ...flags(mount), volley_args: ['resume', 'r9'], run_id: 'r9' }).run_id).toBe('r9');
    } finally {
      rmSync(mount, { recursive: true, force: true });
    }
  });

  it('refuses, as a config error, a mount that is not there, no volley args, a network it does not know, and a run id that is not the resumed one', () => {
    const mount = temp_dir('volley-contain-options-');
    try {
      const refusals: Array<[() => unknown, string]> = [
        [() => host_half_options(flags(join(mount, 'gone'))), 'does not exist'],
        [() => host_half_options({ ...flags(mount), volley_args: [] }), 'needs the volley args'],
        [() => host_half_options({ ...flags(mount), network: 'open' }), '--network is none or allowlist; got: open'],
        [
          () => host_half_options({ ...flags(mount), volley_args: ['resume', 'r9'], run_id: 'r8' }),
          "--run-id r8 isn't the run the args resume (r9)",
        ],
      ];
      for (const [run, message] of refusals) {
        const err = thrown(run);
        expect(exit_code_for_error(err)).toBe(5);
        expect(err instanceof Error ? err.message : '').toContain(message);
      }
    } finally {
      rmSync(mount, { recursive: true, force: true });
    }
  });

  it('asks for the default share unless the run set one', () => {
    expect(asked_share({ hidden_share: 0.5 })).toBe(0.5);
    expect(asked_share({ hidden_share: 0 })).toBe(0);
    expect(asked_share({})).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// The run inside, reading a host half it doesn't take on trust either.

describe("a container's part in a host half's run", () => {
  it('is read only inside the sandbox, and a part volley never sets is refused', () => {
    expect(hidden_host_role({})).toBeNull();
    expect(hidden_host_role({ [HIDDEN_HOST_ENV]: 'builder' })).toBeNull();
    expect(hidden_host_role({ VOLLEY_CONTAINED: '1', [HIDDEN_HOST_ENV]: '' })).toBeNull();
    expect(hidden_host_role({ VOLLEY_CONTAINED: '1', [HIDDEN_HOST_ENV]: 'seat' })).toBe('seat');
    expect(hidden_tests_on_host({ VOLLEY_CONTAINED: '1', [HIDDEN_HOST_ENV]: 'builder' })).toBe(true);
    expect(hidden_tests_on_host({ VOLLEY_CONTAINED: '1', [HIDDEN_HOST_ENV]: 'test' })).toBe(false);
    const err = thrown(() => hidden_host_role({ VOLLEY_CONTAINED: '1', [HIDDEN_HOST_ENV]: 'host' }));
    expect(exit_code_for_error(err)).toBe(5);
    expect(err instanceof Error ? err.message : '').toContain('is builder, seat or test');
  });

  it('refuses a full run with nowhere to ask and be answered, naming both folders', () => {
    const root = temp_dir('volley-handoff-');
    try {
      const env = { [HANDOFF_DIR_ENV]: root };
      mkdirSync(join(root, 'requests'));
      const err = thrown(() => refuse_missing_handoff(env));
      expect(exit_code_for_error(err)).toBe(5);
      expect(err instanceof Error ? err.message : '').toContain(join(root, 'replies'));
      mkdirSync(join(root, 'replies'));
      expect(() => refuse_missing_handoff(env)).not.toThrow();
      // Unset or empty, the folders are where the host half mounts them.
      expect(String(thrown(() => refuse_missing_handoff({ [HANDOFF_DIR_ENV]: '' })))).toContain('/handoff/requests');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('runs a hidden test only in the container made for one, and exits 125 with no spec to read', async () => {
    expect(await rejection(run_hidden_test_inside({}))).toContain('runs only in the container volley contain starts');
    const root = temp_dir('volley-handoff-');
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const env = { VOLLEY_CONTAINED: '1', [HIDDEN_HOST_ENV]: 'test', [HANDOFF_DIR_ENV]: root };
      expect(await run_hidden_test_inside(env)).toBe(EXIT_HIDDEN_HARNESS);
      expect(stderr.mock.calls.map((call) => String(call[0])).join('')).toContain('the spec could not be read');
    } finally {
      stderr.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('the fingerprint both sides take of a build', () => {
  it('changes with a file, its path or a link, and passes over .git and node_modules', () => {
    const root = temp_dir('volley-fingerprint-');
    try {
      mkdirSync(join(root, 'src'));
      writeFileSync(join(root, 'src', 'a.txt'), 'one\n');
      const seed = build_fingerprint(root);
      expect(seed).toMatch(/^[0-9a-f]{64}$/);
      expect(build_fingerprint(root)).toBe(seed);

      for (const dir of ['.git', 'node_modules']) {
        mkdirSync(join(root, dir));
        writeFileSync(join(root, dir, 'noise'), String(Math.random()));
      }
      expect(build_fingerprint(root)).toBe(seed);

      writeFileSync(join(root, 'src', 'a.txt'), 'two\n');
      const edited = build_fingerprint(root);
      expect(edited).not.toBe(seed);

      symlinkSync('a.txt', join(root, 'src', 'link'));
      const linked = build_fingerprint(root);
      expect(linked).not.toBe(edited);
      rmSync(join(root, 'src', 'link'));
      symlinkSync('b.txt', join(root, 'src', 'link'));
      expect(build_fingerprint(root)).not.toBe(linked);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('the run inside, reading the host half’s reply', () => {
  const share: HiddenShare = host_held_share({
    hidden: ITEMS.map((item) => ({ item: item.id, text: item.text })),
    share: 1,
    seed: 'seed-1',
  });

  /** A handoff of the test's own, and a build to ask about. `answer` is the
   * host half: it is handed each request and says what to reply. */
  async function asking<T>(
    ask: (build_root: string, abort: AbortController) => Promise<T>,
    answer: (request: Record<string, unknown>) => unknown,
  ): Promise<T> {
    const root = temp_dir('volley-handoff-');
    const build_root = temp_dir('volley-handoff-build-');
    const { requests, replies } = { requests: join(root, 'requests'), replies: join(root, 'replies') };
    mkdirSync(requests);
    mkdirSync(replies);
    writeFileSync(join(build_root, 'README.md'), 'the build\n');
    vi.stubEnv(HANDOFF_DIR_ENV, root);
    const abort = new AbortController();
    let answering = true;
    const host = (async (): Promise<void> => {
      const seen = new Set<string>();
      while (answering) {
        for (const name of existsSync(requests) ? ['tests.json', 'hidden-001.json'] : []) {
          if (seen.has(name) || !existsSync(join(requests, name))) continue;
          seen.add(name);
          const reply = answer(JSON.parse(readFileSync(join(requests, name), 'utf8')) as Record<string, unknown>);
          if (reply !== undefined) writeFileSync(join(replies, name), JSON.stringify(reply));
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    })();
    try {
      return await ask(build_root, abort);
    } finally {
      answering = false;
      await host;
      rmSync(root, { recursive: true, force: true });
      rmSync(build_root, { recursive: true, force: true });
    }
  }

  const hidden = (build_root: string, abort: AbortController) =>
    request_hidden(share, { iteration: 1, build_root, linked_modules: null, abort: abort.signal });

  const outcome = (item: string, passed: boolean) => ({
    item,
    passed,
    ended: 'exited',
    exit_code: passed ? 0 : 1,
    duration_ms: 1,
  });

  it("holds the host's share as ids and text alone", () => {
    expect(share.held_by).toBe('host');
    expect(share.tests).toEqual(ITEMS.map((item) => ({ item: item.id, text: item.text, command: '', files: [] })));
  });

  it('counts a reply about its own build and its own items', async () => {
    const run = await asking(hidden, (request) => ({
      kind: 'hidden',
      iteration: 1,
      fingerprint: request['fingerprint'],
      results: [outcome('S1', true), outcome('S2', false)],
    }));
    expect(run).toMatchObject({ passed: 1, total: 2, failed_items: ['S2'], log: 'held by the host half' });
  });

  it('refuses a reply for another iteration, another build, or other items than the run hid', async () => {
    const good = (request: Record<string, unknown>) => ({
      kind: 'hidden',
      iteration: 1,
      fingerprint: request['fingerprint'],
      results: [outcome('S1', true), outcome('S2', true)],
    });
    const cases: Array<[(request: Record<string, unknown>) => unknown, string]> = [
      [(request) => ({ ...good(request), iteration: 2 }), 'is for another request'],
      [(request) => ({ ...good(request), kind: 'tests' }), 'is for another request'],
      [(request) => ({ ...good(request), fingerprint: FINGERPRINT_OF_NOTHING }), "so its counts are not this build's"],
      [(request) => ({ ...good(request), results: [outcome('S1', true)] }), "doesn't name the run's hidden items"],
      [
        (request) => ({ ...good(request), results: [outcome('S1', true), outcome('S9', true)] }),
        "doesn't name the run's hidden items",
      ],
      [() => ({ kind: 'error', reason: 'the seat fell over' }), 'could not answer hidden-001.json: the seat fell over'],
    ];
    for (const [answer, message] of cases) {
      expect(await rejection(asking(hidden, answer))).toContain(message);
    }
  });

  it('refuses a tests request answered with anything but the tests, and takes the tests as they come', async () => {
    const tests = (_build_root: string, abort: AbortController) => request_tests(ITEMS, 0.5, abort.signal);
    expect(await rejection(asking(tests, () => ({ kind: 'hidden', iteration: 1, fingerprint: '', results: [] })))).toContain(
      'answered the tests with a hidden reply',
    );
    const reply = await asking(tests, (request) => {
      expect(request).toEqual({ kind: 'tests', items: ITEMS, share: 0.5 });
      return { kind: 'tests', visible: [], hidden: [], share: 0.5, seed: 's' };
    });
    expect(reply.kind).toBe('tests');
  });

  it('stops waiting when the run is stopped, with the reason it was given', async () => {
    const stopped = asking(
      (build_root, abort) => {
        setTimeout(() => {
          abort.abort(new Error('the operator stopped it'));
        }, 50);
        return hidden(build_root, abort);
      },
      () => undefined,
    );
    expect(await rejection(stopped)).toBe('the operator stopped it');
    const unnamed = asking(
      (build_root, abort) => {
        setTimeout(() => {
          abort.abort('just stop');
        }, 50);
        return hidden(build_root, abort);
      },
      () => undefined,
    );
    expect(await rejection(unnamed)).toBe('the run was stopped');
  });
});
