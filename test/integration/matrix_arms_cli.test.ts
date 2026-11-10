/**
 * `volley matrix --arms` as a harness runs it: the CLI as a child process over
 * a stand-in model server that refuses every call, so each arm's run ends in a
 * summary of `error` and the sweep's own files, ids and markers can be read.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EXIT_CONFIG_ERROR, EXIT_SUCCESS } from '../../src/exit_codes.js';
import { cli_env, spawn_cli } from '../helpers/cli.js';
import type { CliResult } from '../helpers/cli.js';
import { temp_git_workspace } from '../helpers/harness.js';
import { close_servers, start_server } from '../helpers/http_server.js';

const KEY = 'sk-or-test-key';
const roots: string[] = [];

function temp_dir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'volley-arms-cli-'));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await close_servers();
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function run_cli(args: string[]): Promise<CliResult> {
  return spawn_cli(args, cli_env({ OPENROUTER_API_KEY: KEY, VOLLEY_ALLOW_UNSANDBOXED_BUILDER: '1' }));
}

function write_config(dir: string, config: Record<string, unknown>): string {
  const path = join(dir, 'volley.config.mjs');
  writeFileSync(path, `export default ${JSON.stringify(config)};\n`);
  return path;
}

describe('volley matrix --arms: refused before any spend', () => {
  it('names a bad arms file, a bad shard, and half a builder×critic pair', async () => {
    const dir = temp_dir();
    const config = write_config(dir, { prompt: 'p', workspace: dir, criteria: 'c', check: 'none' });
    const typo = join(dir, 'typo.json');
    writeFileSync(typo, JSON.stringify({ task: 't1', arms: { A1: { critc_model: 'x' } } }));
    const good = join(dir, 'good.json');
    writeFileSync(good, JSON.stringify({ task: 't1', arms: { A1: {} } }));

    const typo_run = await run_cli(['matrix', '--config', config, '--arms', typo]);
    expect(typo_run.status).toBe(EXIT_CONFIG_ERROR);
    expect(typo_run.stderr).toContain('unknown setting "critc_model"');

    const shard_run = await run_cli(['matrix', '--config', config, '--arms', good, '--shard', '3/2']);
    expect(shard_run.status).toBe(EXIT_CONFIG_ERROR);
    expect(shard_run.stderr).toContain('--shard must be i/n');

    const half_run = await run_cli(['matrix', '--config', config, '--arms', good, '--builders', 'b']);
    expect(half_run.status).toBe(EXIT_CONFIG_ERROR);
    expect(half_run.stderr).toContain('go together');

    const missing_run = await run_cli(['matrix', '--config', config, '--arms', join(dir, 'nope.json')]);
    expect(missing_run.status).toBe(EXIT_CONFIG_ERROR);
    expect(missing_run.stderr).toContain('--arms file not found');
  });

  it("names the arm whose config doesn't resolve, before the first run", async () => {
    const server = await start_server((_req, res) => {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'refused by the test' } }));
    });
    const { workspace, cleanup } = temp_git_workspace();
    const root = temp_dir();
    const dir = temp_dir();
    try {
      const url = `${server.origin}/v1`;
      const config = write_config(dir, {
        prompt: 'p',
        workspace,
        criteria: 'c',
        check: 'none',
        max_iterations: 1,
        builder_provider: 'openrouter',
        builder_url: url,
        critic_provider: 'openrouter',
        critic_url: url,
        allow_unsandboxed_builder: true,
        state_dir: root,
      });
      const arms = join(dir, 'arms.json');
      writeFileSync(
        arms,
        JSON.stringify({ task: 't1', arms: { A1: {}, A2: { tester: 'on' }, A3: {} } }),
      );
      const result = await run_cli(['matrix', '--config', config, '--arms', arms, '--json']);
      expect(result.status).toBe(EXIT_CONFIG_ERROR);
      expect(result.stderr).toContain('arm "A2"');
      expect(server.requests).toEqual([]);
      expect(readdirSync(root)).toEqual([]);
    } finally {
      cleanup();
    }
  });
});

describe('volley matrix --arms: a sweep', () => {
  it('runs each arm under its fixed id, marks the runs, keeps its results under the state root, and moves an errored run aside on a rerun', async () => {
    const server = await start_server((_req, res) => {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'refused by the test' } }));
    });
    const { workspace, cleanup } = temp_git_workspace();
    const root = temp_dir();
    const dir = temp_dir();
    try {
      const url = `${server.origin}/v1`;
      const config = write_config(dir, {
        prompt: 'write the file',
        workspace,
        criteria: 'the file exists',
        check: 'none',
        max_iterations: 1,
        builder_provider: 'openrouter',
        builder_url: url,
        critic_provider: 'openrouter',
        critic_url: url,
        allow_unsandboxed_builder: true,
        state_dir: root,
      });
      const arms = join(dir, 'arms.json');
      writeFileSync(
        arms,
        JSON.stringify({
          task: 'T1',
          arms: { A1: { builder_model: 'vendor/b' }, A2: { builder_model: 'vendor/b2' } },
        }),
      );

      const first = await run_cli(['matrix', '--config', config, '--arms', arms, '--shard', '1/1', '--json']);
      expect(first.status).toBe(EXIT_SUCCESS);
      expect(first.stderr).toContain('=== run t1-a1-r01 start ===');
      expect(first.stderr).toContain('=== run t1-a1-r01 end: error ===');
      expect(first.stderr).toContain('=== run t1-a2-r01 end: error ===');
      const document = JSON.parse(first.stdout) as { task: string; combos: Array<{ arm: string; builder: string }> };
      expect(document.task).toBe('T1');
      expect(document.combos.map((row) => `${row.arm}:${row.builder}`)).toEqual(['A1:vendor/b', 'A2:vendor/b2']);

      expect(readdirSync(root).toSorted()).toEqual(['matrix', 't1-a1-r01', 't1-a2-r01']);
      const out = join(root, 'matrix', 'T1');
      expect(existsSync(join(out, 'matrix.shard-1-of-1.json'))).toBe(true);
      expect(existsSync(join(out, 'A1', 'run-01', 'summary.json'))).toBe(true);
      expect(existsSync(join(workspace, '.volley-matrix'))).toBe(false);
      const persisted = JSON.parse(readFileSync(join(out, 'A2', 'run-01', 'summary.json'), 'utf8')) as {
        run_id: string;
      };
      expect(persisted.run_id).toBe('t1-a2-r01');

      // An errored run is a result of that attempt, not of the sweep: run again.
      const second = await run_cli(['matrix', '--config', config, '--arms', arms, '--json']);
      expect(second.status).toBe(EXIT_SUCCESS);
      expect(readdirSync(root).toSorted()).toEqual([
        'matrix',
        't1-a1-r01',
        't1-a1-r01.void-1',
        't1-a2-r01',
        't1-a2-r01.void-1',
      ]);
      expect(existsSync(join(out, 'matrix.json'))).toBe(true);
    } finally {
      cleanup();
    }
  });
});

describe('volley matrix --arms: an arm with a holdout', () => {
  it('resolves the holdout through the run config, refuses one inside the workspace before any spend, and keeps the sweep under the state root', async () => {
    const server = await start_server((_req, res) => {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'refused by the test' } }));
    });
    const { workspace, cleanup } = temp_git_workspace();
    const root = temp_dir();
    const dir = temp_dir();
    try {
      const url = `${server.origin}/v1`;
      const config = write_config(dir, {
        prompt: 'write the file',
        workspace,
        criteria: 'the file exists',
        check: 'none',
        max_iterations: 1,
        builder_provider: 'openrouter',
        builder_url: url,
        critic_provider: 'openrouter',
        critic_url: url,
        allow_unsandboxed_builder: true,
        state_dir: root,
      });
      const holdout = join(dir, 'holdout.mjs');
      writeFileSync(holdout, "console.log(JSON.stringify({ passed: 1, total: 1 }));\n");
      writeFileSync(join(workspace, 'hidden.mjs'), '');
      const arms = join(dir, 'arms.json');

      // A holdout that names a file in the workspace fails the real run
      // config's resolution, which names the arm, before any model call.
      writeFileSync(arms, JSON.stringify({ task: 'T1', arms: { A1: {}, H: { holdout: `node ${workspace}/hidden.mjs` } } }));
      const refused = await run_cli(['matrix', '--config', config, '--arms', arms, '--json']);
      expect(refused.status).toBe(EXIT_CONFIG_ERROR);
      expect(refused.stderr).toContain('arm "H"');
      expect(refused.stderr).toContain('--holdout (holdout) names');
      expect(server.requests).toEqual([]);
      expect(readdirSync(root)).toEqual([]);

      // One outside resolves, and the sweep, with its holdout columns, lands
      // under the state root and nowhere in the workspace.
      writeFileSync(arms, JSON.stringify({ task: 'T1', arms: { A1: {}, H: { holdout: `node ${holdout}` } } }));
      const swept = await run_cli(['matrix', '--config', config, '--arms', arms, '--json']);
      expect(swept.status).toBe(EXIT_SUCCESS);
      expect(swept.stderr).toContain('=== run t1-h-r01 end: error ===');
      const document = JSON.parse(swept.stdout) as { combos: Array<{ arm: string; trusted_passes?: number }> };
      expect(document.combos.map((row) => row.arm)).toEqual(['A1', 'H']);
      expect(document.combos[1]).toHaveProperty('trusted_passes', 0);
      expect(readdirSync(root).toSorted()).toEqual(['matrix', 't1-a1-r01', 't1-h-r01']);
      const out = join(root, 'matrix', 't1');
      expect(existsSync(join(out, 'matrix.json'))).toBe(true);
      expect(existsSync(join(out, 'H', 'run-01', 'summary.json'))).toBe(true);
      const recorded = JSON.parse(readFileSync(join(root, 't1-h-r01', 'config.json'), 'utf8')) as { holdout?: string };
      expect(recorded.holdout).toBe(`node ${holdout}`);
      expect(readdirSync(workspace).toSorted()).toEqual(['.git', 'hidden.mjs']);
    } finally {
      cleanup();
    }
  });
});

describe('volley matrix: a model ladder', () => {
  it("refuses the base's under --builders, and keeps an arm's own and the base's under arms alone", async () => {
    const server = await start_server((_req, res) => {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'refused by the test' } }));
    });
    const { workspace, cleanup } = temp_git_workspace();
    const root = temp_dir();
    const dir = temp_dir();
    try {
      const url = `${server.origin}/v1`;
      const task = {
        prompt: 'p',
        workspace,
        criteria: 'c',
        check: 'none',
        max_iterations: 1,
        builder_provider: 'openrouter',
        builder_url: url,
        critic_provider: 'openrouter',
        critic_url: url,
        allow_unsandboxed_builder: true,
        state_dir: root,
      };
      const laddered = write_config(dir, { ...task, ladder: ['low', 'vendor/r@high'] });
      const plain_dir = temp_dir();
      const plain = write_config(plain_dir, task);
      const sweep = ['--builders', 'vendor/b', '--critics', 'vendor/c'];
      const refusal = "volley matrix sweeps the builder's model with --builders";

      // The base's model ladder would build every pairing on the rung's model.
      const base_arms = join(dir, 'base.json');
      writeFileSync(base_arms, JSON.stringify({ task: 't0', arms: { A1: {} } }));
      const refused = await run_cli(['matrix', '--config', laddered, '--arms', base_arms, ...sweep, '--json']);
      expect(refused.status).toBe(EXIT_CONFIG_ERROR);
      expect(refused.stderr).toContain(refusal);
      expect(server.requests).toEqual([]);
      expect(readdirSync(root)).toEqual([]);

      // With arms alone no model is swept, so the base's ladder is the arms'.
      const alone = await run_cli(['matrix', '--config', laddered, '--arms', base_arms, '--json']);
      expect(alone.stderr).not.toContain(refusal);
      expect(alone.status).toBe(EXIT_SUCCESS);

      // An arm's own ladder is its treatment, beside the pairings.
      const arm_ladder = join(dir, 'arm.json');
      writeFileSync(
        arm_ladder,
        JSON.stringify({ task: 't1', arms: { L1: { ladder: ['vendor/a@low', 'vendor/r@high'] } } }),
      );
      const kept = await run_cli(['matrix', '--config', plain, '--arms', arm_ladder, ...sweep, '--json']);
      expect(kept.stderr).not.toContain(refusal);
      expect(kept.status).toBe(EXIT_SUCCESS);
      const document = JSON.parse(kept.stdout) as { combos: Array<{ arm?: string }> };
      expect(document.combos).toHaveLength(2);
    } finally {
      cleanup();
    }
  });
});
