/**
 * `volley verify` from the command line: the flags it refuses, its dry run,
 * `--contract`, and its exit codes and stdout, with both seats on a stand-in
 * OpenRouter server.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EXIT_BUDGET_EXHAUSTED, EXIT_CONFIG_ERROR, EXIT_SUCCESS } from '../../src/exit_codes.js';
import { cli_env, spawn_cli } from '../helpers/cli.js';
import type { CliResult } from '../helpers/cli.js';
import { temp_git_workspace, temp_workspace } from '../helpers/harness.js';
import { close_servers } from '../helpers/http_server.js';
import { stub_openai } from '../helpers/openai_stub.js';
import type { StubOpenAi } from '../helpers/openai_stub.js';

const KEY = 'sk-or-test';
const GOAL = 'parse returns an empty list for empty input';

afterEach(async () => {
  await close_servers();
});

/** A repo whose first commit is the seed and whose working tree is the
 * build, with the seed's revision. */
function built_repo(): { workspace: string; base: string; cleanup: () => void } {
  const { workspace, cleanup } = temp_git_workspace();
  const git = (args: string[]) => spawnSync('git', args, { cwd: workspace, encoding: 'utf8' });
  writeFileSync(join(workspace, 'parse.mjs'), 'export const parse = (s) => s.split(",");\n');
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'seed']);
  const base = git(['rev-parse', 'HEAD']).stdout.trim();
  writeFileSync(join(workspace, 'parse.mjs'), 'export const parse = (s) => (s === "" ? [] : s.split(","));\n');
  return { workspace, base, cleanup };
}

function verify(workspace: string, args: string[]): Promise<CliResult> {
  return spawn_cli(['verify', '--workspace', workspace, '--prompt', GOAL, ...args], cli_env({ OPENROUTER_API_KEY: KEY }));
}

const DRAFT = JSON.stringify({
  items: [{ kind: 'S', slug: 'empty-input-empty-list', text: '`parse("")` returns an empty list.' }],
});

function report(status: 'pass' | 'fail'): string {
  const command = status === 'pass' ? "grep -q 's === \"\"' parse.mjs" : 'grep -q "never there" parse.mjs';
  return JSON.stringify({ results: [{ item: 'S1', status, command, saw: 'Looked.' }], findings: [] });
}

/** The seats' flags, on the stand-in server, with the verifier's shell let
 * run on the host. */
function seat_flags(server: StubOpenAi): string[] {
  return [
    '--check',
    'test -f parse.mjs',
    '--critic-provider',
    'openrouter',
    '--critic-model',
    'vendor/seat',
    '--critic-url',
    server.url,
    '--allow-unsandboxed-builder',
    '--json',
  ];
}

function completions(server: StubOpenAi): number {
  return server.seen.filter((request) => request.path.endsWith('/chat/completions')).length;
}

describe('volley verify refuses', () => {
  it('every flag only a builder, its loop or a critic uses, naming it, with exit 5', async () => {
    const { workspace, base, cleanup } = built_repo();
    try {
      const refused: ReadonlyArray<readonly [string[], string, string]> = [
        [['--builder-provider', 'ollama'], '--builder-provider (builder_provider)', 'a verify runs no builder and no loop'],
        [['--builder-model', 'opus'], '--builder-model (builder_model)', 'a verify runs no builder and no loop'],
        [['--max-iterations', '3'], '--max-iterations (max_iterations)', 'a verify runs no builder and no loop'],
        [['--max-cost-usd', '1'], '--max-cost-usd (max_cost_usd)', 'a verify runs no builder and no loop'],
        [['--worktree'], '--worktree (worktree)', 'a verify runs no builder and no loop'],
        [['--git'], '--git (git_checkpoints)', 'a verify runs no builder and no loop'],
        [['--tester', 'on'], '--tester (tester)', 'a verify runs no builder and no loop'],
        [['--critic', 'reviewer'], '--critic (critic)', 'a verify judges by its contract, and runs no critic'],
        [['--criteria', 'c'], '--criteria (criteria)', 'a verify judges by its contract, and runs no critic'],
      ];
      const results = await Promise.all(
        refused.map(([flag]) => verify(workspace, ['--baseline', base, ...flag, '--dry-run'])),
      );
      results.forEach(({ status, stderr }, index) => {
        const [, named = '', reason = ''] = refused[index] ?? [];
        expect(status, named).toBe(EXIT_CONFIG_ERROR);
        expect(stderr).toContain(`volley verify refuses ${named}: ${reason}`);
      });
    } finally {
      cleanup();
    }
  });

  it('--config, no --baseline and no --contract, and a --contract that holds no item', async () => {
    const { workspace, base, cleanup } = built_repo();
    const { workspace: elsewhere, cleanup: drop } = temp_workspace();
    try {
      writeFileSync(join(elsewhere, 'empty.md'), '# Contract\n\nNo items here.\n');
      const [config, neither, empty] = await Promise.all([
        verify(workspace, ['--baseline', base, '--config', 'volley.config.ts', '--dry-run']),
        verify(workspace, ['--check', 'none', '--dry-run']),
        verify(workspace, ['--contract', join(elsewhere, 'empty.md'), '--dry-run']),
      ]);
      expect(config.status).toBe(EXIT_CONFIG_ERROR);
      expect(config.stderr).toContain("volley verify refuses --config: a run's config file sets a builder");
      expect(neither.status).toBe(EXIT_CONFIG_ERROR);
      expect(neither.stderr).toContain('volley verify needs --baseline, the revision before the build');
      expect(empty.status).toBe(EXIT_CONFIG_ERROR);
      expect(empty.stderr).toContain('holds no item in keyframes form');
    } finally {
      drop();
      cleanup();
    }
  });
});

describe('volley verify --dry-run', () => {
  it('names the baseline, both seats and no builder, and calls no model', async () => {
    const server = await stub_openai(DRAFT);
    const { workspace, base, cleanup } = built_repo();
    try {
      const { status, stderr, stdout } = await verify(workspace, [
        '--baseline',
        base,
        ...seat_flags(server).filter((flag) => flag !== '--json'),
        '--verifier-model',
        'vendor/verifier',
        '--dry-run',
      ]);
      expect(status, stderr).toBe(EXIT_SUCCESS);
      expect(stderr).toContain(`baseline: ${base}`);
      expect(stderr).toContain('builder: none (a verify drafts a contract and verifies the build once)');
      expect(stderr).toContain('contract model: vendor/seat (provider: openrouter');
      expect(stderr).toContain('verifier model: vendor/verifier (provider: openrouter');
      expect(stdout).toBe('');
      expect(completions(server)).toBe(0);
    } finally {
      cleanup();
    }
  });
});

describe('volley verify on stand-in seats', () => {
  it('exits 0 with the verdict alone on stdout when nothing fails, after one contract call and one verifier call', async () => {
    const server = await stub_openai([{ text: DRAFT }, { text: report('pass') }]);
    const { workspace, base, cleanup } = built_repo();
    try {
      const { status, stdout, stderr } = await verify(workspace, ['--baseline', base, ...seat_flags(server)]);
      expect(status, stderr).toBe(EXIT_SUCCESS);
      // stdout is one JSON document and nothing else.
      expect(JSON.parse(stdout)).toMatchObject({
        mode: 'verify',
        status: 'success',
        verify: {
          status: 'satisfied',
          contract_source: 'drafted',
          items: [{ id: 'S1', slug: 'empty-input-empty-list', status: 'pass' }],
        },
      });
      expect(completions(server)).toBe(2);
    } finally {
      cleanup();
    }
  });

  it('exits 2 on a confirmed fail', async () => {
    const server = await stub_openai([{ text: DRAFT }, { text: report('fail') }]);
    const { workspace, base, cleanup } = built_repo();
    try {
      const { status, stdout } = await verify(workspace, ['--baseline', base, ...seat_flags(server)]);
      expect(status).toBe(EXIT_BUDGET_EXHAUSTED);
      expect(JSON.parse(stdout)).toMatchObject({
        mode: 'verify',
        status: 'rejected',
        verify: { status: 'failed', items: [{ id: 'S1', status: 'fail' }] },
      });
    } finally {
      cleanup();
    }
  });

  it('with --contract, calls the verifier alone and verifies against the file', async () => {
    const server = await stub_openai(report('pass'));
    const { workspace, cleanup } = built_repo();
    const { workspace: elsewhere, cleanup: drop } = temp_workspace();
    try {
      mkdirSync(join(elsewhere, 'run'));
      const file = join(elsewhere, 'run', 'contract.md');
      writeFileSync(file, '# Contract\n\n- **S1 (empty-input-empty-list)**: `parse("")` returns an empty list.\n');
      const { status, stdout, stderr } = await verify(workspace, ['--contract', file, ...seat_flags(server)]);
      expect(status, stderr).toBe(EXIT_SUCCESS);
      expect(JSON.parse(stdout)).toMatchObject({ verify: { status: 'satisfied', contract_source: 'given' } });
      expect(completions(server)).toBe(1);
    } finally {
      drop();
      cleanup();
    }
  });
});
