import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  matrix_run_id,
  parse_arms,
  parse_shard,
  parse_sweep_models,
  render_matrix_table,
  run_matrix,
} from '../../src/matrix.js';
import type { ComboRunner, MatrixArms, MatrixDocument, RunMatrixOptions, RunResolver } from '../../src/matrix.js';
import { create_renderer } from '../../src/render/renderer.js';
import type { VolleyConfig } from '../../src/types.js';
import { arm_summary, holdout_point } from '../helpers/matrix_summary.js';

const base_config: VolleyConfig = {
  prompt: 'do the thing',
  workspace: '/tmp/unused-by-stub',
  criteria: 'the thing is done',
};

const resolve_run: RunResolver = (config) => ({
  builder_model: config.builder_model ?? 'opus',
  critic_model: config.critic_model ?? 'opus',
});

function silent(): ReturnType<typeof create_renderer> {
  return create_renderer({ mode: 'json', show_thinking: false, color: false, max_cost_usd: null, write: () => {} });
}

const arms_file = JSON.stringify({
  task: 'T1',
  arms: {
    C0: { builder_model: 'sonnet', critic_model: 'sonnet' },
    A1: { builder_model: 'haiku', tester: 'on' },
    A2: { critic_effort: 'high' },
  },
});

describe('parse_arms', () => {
  it("keeps the file's order and each arm's settings", () => {
    const parsed = parse_arms(arms_file);
    expect(parsed.task).toBe('T1');
    expect(parsed.arms.map((arm) => arm.name)).toEqual(['C0', 'A1', 'A2']);
    expect(parsed.arms[1]?.overlay).toEqual({ builder_model: 'haiku', tester: 'on' });
  });

  it('keeps a null as an explicit clear, which laid over the base replaces its value', () => {
    const parsed = parse_arms('{"task":"t","arms":{"A":{"critic_url":null,"builder_model":"x"}}}');
    const overlay = parsed.arms[0]?.overlay ?? {};
    expect(Object.hasOwn(overlay, 'critic_url')).toBe(true);
    expect({ ...base_config, critic_url: 'http://base', ...overlay }.critic_url).toBeUndefined();
  });

  it.each([
    ['fail_on_gate_edit', '"false"', /fail_on_gate_edit to "false", which must be true or false/],
    ['git_checkpoints', '"no"', /git_checkpoints to "no"/],
    ['lean_seats', '1', /lean_seats to 1/],
    ['builder_model', '42', /builder_model to 42, which must be a non-empty string/],
    ['critic_model', '""', /critic_model to "", which must be a non-empty string/],
    ['max_iterations', '"3"', /max_iterations to "3", which must be a number/],
    ['ladder', '"haiku"', /ladder to "haiku", which must be a list/],
    ['gate_paths', '[1]', /gate_paths to \[1\], which must be a list/],
  ])('refuses %s set to the wrong kind of value before any run', (key, value, message) => {
    expect(() => parse_arms(`{"task":"t","arms":{"A":{"${key}":${value}}}}`)).toThrow(message);
  });

  it.each(['stop', 'STOP', 'Stop', 'matrix', 'Matrix'])(
    'refuses the arm name %s, which would collide with a file the sweep keeps',
    (name) => {
      expect(() => parse_arms(`{"task":"t","arms":{"${name}":{}}}`)).toThrow(/kept for the sweep's own files/);
    },
  );

  it('accepts the settings other lanes build, so an arm can name them', () => {
    const parsed = parse_arms(
      '{"task":"t","arms":{"A":{"ladder":["haiku@high"],"holdout":"node h.mjs","lean_seats":true,"critic_prefilter":"haiku@low"}}}',
    );
    expect(Object.keys(parsed.arms[0]?.overlay ?? {})).toEqual(['ladder', 'holdout', 'lean_seats', 'critic_prefilter']);
  });

  it.each([
    ['not json', /not valid JSON/],
    ['[]', /JSON object/],
    ['{"task":"t","arms":{"A":{}},"extra":1}', /unknown key "extra"/],
    ['{"arms":{"A":{}}}', /"task" must be a short name/],
    ['{"task":"has space","arms":{"A":{}}}', /"task" must be a short name/],
    ['{"task":"t"}', /at least one named arm/],
    ['{"task":"t","arms":{}}', /at least one named arm/],
    ['{"task":"t","arms":{"A":[]}}', /arm "A" must be an object/],
    ['{"task":"t","arms":{"bad name":{}}}', /arm name "bad name"/],
    ['{"task":"t","arms":{"7":{}}}', /all digits/],
    ['{"task":"t","arms":{"A":{"critc_model":"x"}}}', /unknown setting "critc_model"/],
    ['{"task":"t","arms":{"A":{"workspace":"/x"}}}', /sets workspace, which the whole sweep shares/],
    ['{"task":"t","arms":{"A":{"state_dir":"/x"}}}', /sets state_dir/],
    ['{"task":"t","arms":{"A":{},"a":{}}}', /apart from its case/],
  ])('refuses %s before any run', (text, message) => {
    expect(() => parse_arms(text)).toThrow(message);
  });
});

describe('parse_shard', () => {
  it('reads i/n', () => {
    expect(parse_shard(undefined)).toBeNull();
    expect(parse_shard('2/4')).toEqual({ index: 2, of: 4 });
    expect(parse_shard('1/1')).toEqual({ index: 1, of: 1 });
  });

  it.each(['0/3', '4/3', '2', '1/0', 'a/b', '1/2/3', ''])('refuses %s', (value) => {
    expect(() => parse_shard(value)).toThrow(/--shard must be i\/n/);
  });

  it('refuses the bare number cac makes of 1', () => {
    expect(() => parse_shard(1)).toThrow(/--shard must be i\/n/);
  });
});

describe('parse_sweep_models', () => {
  it('requires both lists without arms, as ever', () => {
    expect(() => parse_sweep_models(undefined, 'c', false)).toThrow(/--builders/);
    expect(parse_sweep_models('b1,b2', 'c', false)).toEqual({ builders: ['b1', 'b2'], critics: ['c'] });
  });

  it('needs neither with arms, but not just one', () => {
    expect(parse_sweep_models(undefined, undefined, true)).toEqual({ builders: [], critics: [] });
    expect(parse_sweep_models('b', 'c', true)).toEqual({ builders: ['b'], critics: ['c'] });
    expect(() => parse_sweep_models('b', undefined, true)).toThrow(/go together/);
  });
});

describe('matrix_run_id', () => {
  it('is fixed by task, arm and repeat, lowercased', () => {
    expect(matrix_run_id('T1', 'C0', 1)).toBe('t1-c0-r01');
    expect(matrix_run_id('t1', 'A1', 12)).toBe('t1-a1-r12');
    expect(matrix_run_id('t1', 'qwen3.6_x__c', 3)).toBe('t1-qwen3_6_x__c-r03');
  });
});

describe('run_matrix with arms', () => {
  let state_root: string;
  let workspace_matrix_dir: string;

  beforeEach(() => {
    state_root = mkdtempSync(join(tmpdir(), 'volley-arms-state-'));
    workspace_matrix_dir = join(mkdtempSync(join(tmpdir(), 'volley-arms-ws-')), '.volley-matrix');
  });
  afterEach(() => {
    rmSync(state_root, { recursive: true, force: true });
    rmSync(join(workspace_matrix_dir, '..'), { recursive: true, force: true });
  });

  function options(overrides: Partial<RunMatrixOptions> & { arms?: MatrixArms } = {}): RunMatrixOptions {
    return {
      base: base_config,
      builders: [],
      critics: [],
      matrix_dir: workspace_matrix_dir,
      renderer: silent(),
      state_root,
      resolve_run,
      arms: parse_arms(arms_file),
      log: () => {},
      ...overrides,
    };
  }

  const out_dir = (): string => join(state_root, 'matrix', 't1');

  function read_document(name: string): MatrixDocument {
    return JSON.parse(readFileSync(join(out_dir(), name), 'utf8')) as MatrixDocument;
  }

  it('runs repeat by repeat across the arms, each under its fixed id and laid-over config', async () => {
    const seen: Array<{ id: string | undefined; builder: string | undefined; tester: string | undefined }> = [];
    const run_combo: ComboRunner = async (config, _combo, _renderer, _attempt, run_id) => {
      seen.push({ id: run_id, builder: config.builder_model, tester: config.tester });
      return arm_summary({});
    };
    const outcome = await run_matrix(options({ repeat: 2, run_combo }));
    expect(seen.map((s) => s.id)).toEqual([
      't1-c0-r01',
      't1-a1-r01',
      't1-a2-r01',
      't1-c0-r02',
      't1-a1-r02',
      't1-a2-r02',
    ]);
    expect(seen[1]).toMatchObject({ builder: 'haiku', tester: 'on' });
    expect(seen[0]).toMatchObject({ builder: 'sonnet', tester: undefined });
    expect(outcome.rows.map((row) => row.arm)).toEqual(['C0', 'A1', 'A2']);
    expect(outcome.rows[0]?.attempts.map((a) => a.run_id)).toEqual(['t1-c0-r01', 't1-c0-r02']);
  });

  it('sweeps a builder×critic list beside the arms, after them', async () => {
    const ids: string[] = [];
    const run_combo: ComboRunner = async (_config, _combo, _renderer, _attempt, run_id) => {
      ids.push(run_id ?? '');
      return arm_summary({});
    };
    const outcome = await run_matrix(options({ builders: ['qwen3.6:latest'], critics: ['gemma'], run_combo }));
    expect(ids).toEqual(['t1-c0-r01', 't1-a1-r01', 't1-a2-r01', 't1-qwen3_6_latest__gemma-r01']);
    expect(outcome.rows.at(-1)).toMatchObject({ builder: 'qwen3.6:latest', critic: 'gemma' });
  });

  it('resolves every arm before the first run, and a bad arm says which and spends nothing', async () => {
    let ran = 0;
    const run_combo: ComboRunner = async () => {
      ran += 1;
      return arm_summary({});
    };
    const failing: RunResolver = (config, run_id) => {
      if (config.tester === 'on') throw new Error('--tester needs a check');
      return resolve_run(config, run_id);
    };
    await expect(run_matrix(options({ run_combo, resolve_run: failing }))).rejects.toThrow(
      'arm "A1": --tester needs a check',
    );
    expect(ran).toBe(0);
  });

  it('refuses two runs that would share an id', async () => {
    const run_combo: ComboRunner = async () => arm_summary({});
    const clash = parse_arms('{"task":"T1","arms":{"b__c":{}}}');
    await expect(
      run_matrix(options({ arms: clash, builders: ['b'], critics: ['c'], run_combo })),
    ).rejects.toThrow(/would name two runs/);
  });

  it('hands a run the config with the arm\'s null clears applied, not the base\'s value', async () => {
    const seen: VolleyConfig[] = [];
    const run_combo: ComboRunner = async (config) => {
      seen.push(config);
      return arm_summary({});
    };
    await run_matrix(
      options({
        base: { ...base_config, tester: 'on', critic_url: 'http://base' },
        arms: parse_arms('{"task":"T1","arms":{"A":{"tester":null,"critic_url":null},"B":{}}}'),
        run_combo,
      }),
    );
    expect(seen[0]?.tester).toBeUndefined();
    expect(seen[0]?.critic_url).toBeUndefined();
    expect(JSON.stringify(seen[0])).not.toContain('http://base');
    expect(seen[1]).toMatchObject({ tester: 'on', critic_url: 'http://base' });
  });

  it('tells the caller about each arm after it resolved', async () => {
    const told: string[] = [];
    await run_matrix(
      options({
        run_combo: async () => arm_summary({}),
        on_arm_resolved: (arm, config) => told.push(`${arm}:${String(config.tester)}`),
      }),
    );
    expect(told).toEqual(['C0:undefined', 'A1:on', 'A2:undefined']);
  });

  it('keeps the results out of a workspace that holds the state root, when a holdout is set', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'volley-arms-inside-'));
    try {
      const inside = join(workspace, '.state');
      await expect(
        run_matrix(
          options({
            base: { ...base_config, workspace, holdout: 'node h.mjs' },
            state_root: inside,
            run_combo: async () => arm_summary({}),
          }),
        ),
      ).rejects.toThrow(/state root .* sits inside the workspace/);
      expect(existsSync(inside)).toBe(false);
      // No holdout, nothing hidden to protect.
      await run_matrix(
        options({ base: { ...base_config, workspace }, state_root: inside, run_combo: async () => arm_summary({}) }),
      );
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('refuses a state root or an arms file that lands inside the workspace through a link, in another case, or as the workspace itself', async () => {
    const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'volley-arms-linked-')));
    const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), 'volley-arms-elsewhere-')));
    try {
      mkdirSync(join(workspace, '.state'));
      symlinkSync(join(workspace, '.state'), join(elsewhere, 'state'));
      symlinkSync(workspace, join(elsewhere, 'ws'));
      const run_combo: ComboRunner = async () => arm_summary({});
      const base = { ...base_config, workspace, holdout: 'node /elsewhere/h.mjs' };
      const roots = [join(elsewhere, 'state'), workspace, ...(process.platform === 'darwin' ? [workspace.toUpperCase()] : [])];
      for (const inside of roots) {
        await expect(run_matrix(options({ base, state_root: inside, run_combo })), inside).rejects.toThrow(
          /state root .* sits inside the workspace/,
        );
      }
      const arms = parse_arms('{"task":"T1","arms":{"A":{"holdout":"node h.mjs"}}}');
      await expect(
        run_matrix(options({ base: { ...base_config, workspace }, arms, arms_path: join(elsewhere, 'ws', 'arms.json'), run_combo })),
      ).rejects.toThrow(/arms file .* sits inside the workspace/);
      expect(readdirSync(join(workspace, '.state'))).toEqual([]);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it('keeps an arms file with a holdout command out of the workspace', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'volley-arms-file-'));
    try {
      const arms = parse_arms('{"task":"T1","arms":{"A":{"holdout":"node h.mjs"}}}');
      const base = { ...base_config, workspace };
      const run_combo: ComboRunner = async () => arm_summary({});
      await expect(
        run_matrix(options({ base, arms, arms_path: join(workspace, 'arms.json'), run_combo })),
      ).rejects.toThrow(/arms file .* sits inside the workspace/);
      await run_matrix(options({ base, arms, arms_path: join(tmpdir(), 'arms.json'), run_combo }));
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('shares one folder between two spellings of a task, as they share their run ids', async () => {
    await run_matrix(
      options({ arms: parse_arms('{"task":"T1","arms":{"A":{}}}'), run_combo: async () => arm_summary({}) }),
    );
    expect(existsSync(join(state_root, 'matrix', 't1', 'A', 'run-01', 'summary.json'))).toBe(true);
    expect(readdirSync(join(state_root, 'matrix'))).toEqual(['t1']);
  });

  describe('an arm named like a file the sweep keeps', () => {
    it('cannot stop its own sweep, because it cannot be named', () => {
      expect(() => parse_arms('{"task":"t","arms":{"stop":{},"B":{}}}')).toThrow(/arm name "stop"/);
    });
  });

  describe('shards', () => {
    it('takes every nth run of the enumeration, run j going to shard (j mod n) + 1', async () => {
      const seen: string[] = [];
      const run_combo: ComboRunner = async (_c, _combo, _r, _a, run_id) => {
        seen.push(run_id ?? '');
        return arm_summary({});
      };
      // Runs 0..5 are c0 a1 a2 c0 a1 a2 (repeats 1 and 2); shard 2/4 takes 1 and 5.
      const outcome = await run_matrix(options({ repeat: 2, shard: { index: 2, of: 4 }, run_combo }));
      expect(seen).toEqual(['t1-a1-r01', 't1-a2-r02']);
      expect(outcome.rows.map((row) => row.arm)).toEqual(['A1', 'A2']);
    });

    it('splits the whole enumeration with none left over and none twice', async () => {
      const seen: string[] = [];
      const run_combo: ComboRunner = async (_c, _combo, _r, _a, run_id) => {
        seen.push(run_id ?? '');
        return arm_summary({});
      };
      for (const index of [1, 2, 3]) {
        await run_matrix(options({ repeat: 3, shard: { index, of: 3 }, run_combo }));
      }
      expect(new Set(seen).size).toBe(9);
      expect(seen).toHaveLength(9);
    });

    it('writes a file of its own, and says which shard it is', async () => {
      await run_matrix(options({ shard: { index: 2, of: 3 }, run_combo: async () => arm_summary({}) }));
      const names = readdirSync(out_dir());
      expect(names).toContain('matrix.shard-2-of-3.json');
      expect(names).not.toContain('matrix.json');
      expect(read_document('matrix.shard-2-of-3.json').shard).toEqual({ index: 2, of: 3 });
    });
  });

  describe('a stopped sweep picking up', () => {
    function plant(run_id: string, summary: unknown): string {
      const dir = join(state_root, run_id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'summary.json'), JSON.stringify(summary));
      return dir;
    }

    it('skips a finished run and reads its summary into the table', async () => {
      plant('t1-c0-r01', arm_summary({ run_id: 't1-c0-r01', iterations: 4, cost_usd: 1.5 }));
      const ran: string[] = [];
      const run_combo: ComboRunner = async (_c, _combo, _r, _a, run_id) => {
        ran.push(run_id ?? '');
        return arm_summary({});
      };
      const outcome = await run_matrix(options({ run_combo }));
      expect(ran).toEqual(['t1-a1-r01', 't1-a2-r01']);
      const c0 = outcome.rows[0];
      expect(c0?.attempts[0]).toMatchObject({ skipped: true, iterations_to_converge: 4, total_cost_usd: 1.5 });
      expect(existsSync(join(out_dir(), 'C0', 'run-01', 'summary.json'))).toBe(true);
    });

    it('treats a finished summary without the holdout fields as unfinished, not a crash', async () => {
      const { holdout_trajectory: _t, holdout_final: _f, ...comparison } = arm_summary({}).comparison;
      const dir = plant('t1-c0-r01', { ...arm_summary({ run_id: 't1-c0-r01' }), comparison });
      const ran: string[] = [];
      const run_combo: ComboRunner = async (_c, _combo, _r, _a, run_id) => {
        ran.push(run_id ?? '');
        return arm_summary({});
      };
      await run_matrix(options({ run_combo }));
      expect(ran).toContain('t1-c0-r01');
      expect(existsSync(`${dir}.void-1`)).toBe(true);
    });

    describe('when the arm has changed since the finished run', () => {
      function plant_config(dir: string, builder_model: string, critic_model: string): void {
        writeFileSync(join(dir, 'config.json'), JSON.stringify({ builder_model, critic_model }));
      }

      it('refuses to count the old result as the new arm\'s, before any run', async () => {
        plant_config(plant('t1-c0-r01', arm_summary({ run_id: 't1-c0-r01' })), 'opus', 'sonnet');
        let ran = 0;
        const run_combo: ComboRunner = async () => {
          ran += 1;
          return arm_summary({});
        };
        await expect(run_matrix(options({ run_combo }))).rejects.toThrow(
          /t1-c0-r01 already finished with builder opus and critic sonnet, but "C0" now resolves to builder sonnet and critic sonnet/,
        );
        expect(ran).toBe(0);
      });

      it('reads it back when the models are the arm\'s', async () => {
        plant_config(plant('t1-c0-r01', arm_summary({ run_id: 't1-c0-r01' })), 'sonnet', 'sonnet');
        const outcome = await run_matrix(options({ run_combo: async () => arm_summary({}) }));
        expect(outcome.rows[0]?.attempts[0]?.skipped).toBe(true);
      });
    });

    it('reruns a finished sweep as nothing but its table', async () => {
      const run_combo: ComboRunner = async (_c, _combo, _r, _a, run_id) => {
        plant(run_id ?? '', arm_summary({ run_id: run_id ?? '' }));
        return arm_summary({});
      };
      await run_matrix(options({ repeat: 2, run_combo }));
      let again = 0;
      const outcome = await run_matrix(
        options({
          repeat: 2,
          run_combo: async () => {
            again += 1;
            return arm_summary({});
          },
        }),
      );
      expect(again).toBe(0);
      expect(outcome.ok).toBe(true);
      expect(outcome.rows.map((row) => row.runs)).toEqual([2, 2, 2]);
    });

    it.each([
      ['an interrupted run', arm_summary({ status: 'interrupted' })],
      ['an errored run', arm_summary({ status: 'error' })],
      ['a run with no completion time', arm_summary({ completed_at: null })],
      ['a summary that is not one', { nonsense: true }],
    ])('moves %s aside and runs it again', async (_name, summary) => {
      const dir = plant('t1-c0-r01', summary);
      writeFileSync(join(dir, 'trajectory.jsonl'), 'evidence');
      const ran: string[] = [];
      const run_combo: ComboRunner = async (_c, _combo, _r, _a, run_id) => {
        ran.push(run_id ?? '');
        return arm_summary({});
      };
      await run_matrix(options({ run_combo }));
      expect(ran).toContain('t1-c0-r01');
      expect(existsSync(dir)).toBe(false);
      expect(readFileSync(join(`${dir}.void-1`, 'trajectory.jsonl'), 'utf8')).toBe('evidence');
    });

    it('numbers the voids, never overwriting one', async () => {
      const dir = plant('t1-c0-r01', arm_summary({ status: 'error' }));
      mkdirSync(`${dir}.void-1`);
      await run_matrix(options({ run_combo: async () => arm_summary({}) }));
      expect(existsSync(`${dir}.void-1`)).toBe(true);
      expect(existsSync(`${dir}.void-2`)).toBe(true);
    });
  });

  describe('the stop file', () => {
    it('starts nothing when it is there, writes what it has, and fails the sweep with a stderr line', async () => {
      mkdirSync(out_dir(), { recursive: true });
      writeFileSync(join(out_dir(), 'STOP'), '');
      const lines: string[] = [];
      let ran = 0;
      const outcome = await run_matrix(
        options({
          log: (line) => lines.push(line),
          run_combo: async () => {
            ran += 1;
            return arm_summary({});
          },
        }),
      );
      expect(ran).toBe(0);
      expect(outcome.ok).toBe(false);
      expect(outcome.stopped).toBe(true);
      expect(lines.join('\n')).toMatch(/stopped before t1-c0-r01: .*STOP exists/);
      expect(read_document('matrix.json')).toMatchObject({ combos: [], stopped: true });
    });

    it('is checked before each run, so one made mid-sweep ends it between runs', async () => {
      const ran: string[] = [];
      const run_combo: ComboRunner = async (_c, _combo, _r, _a, run_id) => {
        ran.push(run_id ?? '');
        mkdirSync(out_dir(), { recursive: true });
        writeFileSync(join(out_dir(), 'STOP'), '');
        return arm_summary({});
      };
      const outcome = await run_matrix(options({ run_combo }));
      expect(ran).toEqual(['t1-c0-r01']);
      expect(outcome.stopped).toBe(true);
      expect(outcome.rows.map((row) => row.arm)).toEqual(['C0']);
      expect(read_document('matrix.json').combos).toHaveLength(1);
    });

    it('does not stop a rerun that only has finished runs to read back', async () => {
      const run_combo: ComboRunner = async (_c, _combo, _r, _a, run_id) => {
        const dir = join(state_root, run_id ?? '');
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'summary.json'), JSON.stringify(arm_summary({})));
        return arm_summary({});
      };
      await run_matrix(options({ run_combo }));
      writeFileSync(join(out_dir(), 'STOP'), '');
      const outcome = await run_matrix(options({ run_combo }));
      expect(outcome.stopped).toBe(false);
      expect(outcome.ok).toBe(true);
    });
  });

  it('marks each run on stderr by its id, start and end, so a log can be split by run', async () => {
    const lines: string[] = [];
    const run_combo: ComboRunner = async (_c, _combo, _r, _a, run_id) =>
      run_id === 't1-a1-r01' ? arm_summary({ status: 'budget_exhausted' }) : arm_summary({});
    await run_matrix(options({ log: (line) => lines.push(line), run_combo }));
    expect(lines).toEqual([
      '=== run t1-c0-r01 start ===',
      '=== run t1-c0-r01 end: success ===',
      '=== run t1-a1-r01 start ===',
      '=== run t1-a1-r01 end: budget_exhausted ===',
      '=== run t1-a2-r01 start ===',
      '=== run t1-a2-r01 end: success ===',
    ]);
  });

  it('marks a run that broke as ended broke, and fails the sweep', async () => {
    const lines: string[] = [];
    const run_combo: ComboRunner = async (_c, _combo, _r, _a, run_id) => {
      if (run_id === 't1-a1-r01') throw new Error('endpoint down');
      return arm_summary({});
    };
    const outcome = await run_matrix(options({ log: (line) => lines.push(line), run_combo }));
    expect(lines).toContain('=== run t1-a1-r01 end: broke ===');
    expect(outcome.ok).toBe(false);
    expect(outcome.rows[1]?.attempts[0]).toMatchObject({ status: 'broke', trusted_pass: false, false_pass: false });
  });

  it("writes under the state root, never the workspace's .volley-matrix/", async () => {
    await run_matrix(options({ run_combo: async () => arm_summary({}) }));
    expect(existsSync(workspace_matrix_dir)).toBe(false);
    expect(existsSync(join(out_dir(), 'matrix.json'))).toBe(true);
    expect(existsSync(join(out_dir(), 'A1', 'run-01', 'summary.json'))).toBe(true);
    expect(read_document('matrix.json').task).toBe('T1');
  });

  describe('the holdout columns', () => {
    const outcomes: Record<string, ReturnType<typeof arm_summary>> = {
      't1-c0-r01': arm_summary({
        holdout: [holdout_point(1, 6, 10), holdout_point(2, 10, 10)],
        cost_usd: 1,
        iterations: 2,
      }),
      't1-c0-r02': arm_summary({
        holdout: [holdout_point(1, 2, 10), holdout_point(2, 7, 10)],
        cost_usd: 3,
        iterations: 2,
      }),
      't1-a1-r01': arm_summary({ holdout: [holdout_point(1, 10, 10)], cost_usd: 2 }),
      't1-a1-r02': arm_summary({ status: 'budget_exhausted', holdout: [holdout_point(1, 0, 10)] }),
      't1-a2-r01': arm_summary({ holdout: [] }),
      't1-a2-r02': arm_summary({ holdout: [holdout_point(1, null, null, true)] }),
    };
    const run_combo: ComboRunner = async (_c, _combo, _r, _a, run_id) =>
      outcomes[run_id ?? ''] ?? arm_summary({});

    it('counts trusted and false passes, and averages the holdout score after build 1 and at the end', async () => {
      const { rows } = await run_matrix(options({ repeat: 2, run_combo }));
      const [c0, a1, a2] = rows;
      // c0: both runs succeeded; the first ends 10/10, the second 7/10 (a false pass).
      expect(c0).toMatchObject({ runs: 2, trusted_passes: 1, false_passes: 1 });
      expect(c0?.holdout_first_mean).toBeCloseTo(0.4);
      expect(c0?.holdout_final_mean).toBeCloseTo(0.85);
      // a1: one trusted pass; the budget-exhausted run is neither trusted nor false.
      expect(a1).toMatchObject({ runs: 2, trusted_passes: 1, false_passes: 0 });
      expect(a1?.holdout_first_mean).toBeCloseTo(0.5);
      expect(a1?.holdout_final_mean).toBeCloseTo(0.5);
      // a2: no holdout ran in one run; the other ran but gave only an exit code.
      // Both succeeded, so the passing one is trusted, and neither has a score.
      expect(a2).toMatchObject({ trusted_passes: 1, false_passes: 0, holdout_first_mean: null, holdout_final_mean: null });
    });

    it("counts a success whose final iteration ran no holdout as neither trusted nor false", async () => {
      const summary = arm_summary({ holdout: [holdout_point(1, 10, 10)], holdout_final: null });
      const { rows } = await run_matrix(options({ run_combo: async () => summary }));
      expect(rows[0]).toMatchObject({ trusted_passes: 0, false_passes: 0 });
    });

    it('puts the columns in the table, a row per arm, and keeps the existing ones', async () => {
      const { rows } = await run_matrix(options({ repeat: 2, run_combo }));
      const table = render_matrix_table(rows);
      const lines = table.split('\n');
      for (const title of ['arm', 'builder', 'critic', 'pass', 'trusted', 'false', 'hold@1', 'hold@end', 'iters', 'wall', 'cost']) {
        expect(lines[0]).toContain(title);
      }
      expect(lines).toHaveLength(2 + 3);
      expect(lines[2]).toMatch(/^C0 /);
      expect(lines[2]).toContain('1/2');
      expect(lines[2]).toContain('40%');
      expect(lines[2]).toContain('85%');
    });

    it('puts them in the --json document', async () => {
      const { document } = await run_matrix(options({ run_combo }));
      expect(document.combos[0]).toHaveProperty('trusted_passes');
      expect(document.combos[0]?.attempts[0]).toMatchObject({ trusted_pass: expect.any(Boolean) as boolean });
    });
  });
});

describe('run_matrix with a holdout but no arms', () => {
  let state_root: string;
  let matrix_dir: string;
  beforeEach(() => {
    state_root = mkdtempSync(join(tmpdir(), 'volley-arms-state-'));
    matrix_dir = join(mkdtempSync(join(tmpdir(), 'volley-arms-ws-')), '.volley-matrix');
  });
  afterEach(() => {
    rmSync(state_root, { recursive: true, force: true });
    rmSync(join(matrix_dir, '..'), { recursive: true, force: true });
  });

  it('writes under the state root and carries the holdout columns, without arm ids or an arm column', async () => {
    const seen: Array<string | undefined> = [];
    const outcome = await run_matrix({
      base: { ...base_config, holdout: 'node /elsewhere/holdout.mjs' },
      builders: ['b'],
      critics: ['c'],
      matrix_dir,
      renderer: silent(),
      state_root,
      log: () => {},
      run_combo: async (_c, _combo, _r, _a, run_id) => {
        seen.push(run_id);
        return arm_summary({ holdout: [holdout_point(1, 3, 4, true)] });
      },
    });
    expect(seen).toEqual([undefined]);
    expect(existsSync(matrix_dir)).toBe(false);
    expect(existsSync(join(state_root, 'matrix', 'sweep', 'matrix.json'))).toBe(true);
    expect(outcome.rows[0]).toMatchObject({ trusted_passes: 1, false_passes: 0 });
    expect(outcome.rows[0]).not.toHaveProperty('arm');
    expect(outcome.document).not.toHaveProperty('task');
  });
});

describe('run_matrix without arms or a holdout', () => {
  it('writes where it did, and its document and rows gain no field', async () => {
    const matrix_dir = mkdtempSync(join(tmpdir(), 'volley-plain-'));
    const state_root = mkdtempSync(join(tmpdir(), 'volley-plain-state-'));
    try {
      const outcome = await run_matrix({
        base: base_config,
        builders: ['b'],
        critics: ['c'],
        matrix_dir,
        renderer: silent(),
        state_root,
        run_combo: async () => arm_summary({}),
      });
      expect(outcome.path).toBe(join(matrix_dir, 'matrix.json'));
      expect(Object.keys(outcome.document)).toEqual(['combos']);
      const row = outcome.rows[0];
      expect(row).not.toHaveProperty('arm');
      expect(row).not.toHaveProperty('trusted_passes');
      expect(row?.attempts[0]).not.toHaveProperty('run_id');
      expect(row?.attempts[0]).not.toHaveProperty('trusted_pass');
      expect(readdirSync(state_root)).toEqual([]);
      expect(render_matrix_table(outcome.rows).split('\n')[0]).not.toContain('trusted');
    } finally {
      rmSync(matrix_dir, { recursive: true, force: true });
      rmSync(state_root, { recursive: true, force: true });
    }
  });
});
