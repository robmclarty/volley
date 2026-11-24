/**
 * The review seat over a real change: one read-only session in a throwaway
 * copy of the build, holding no write tool and no shell (keyframes C1
 * (only-the-builder-changes-the-build)). Each lead it keeps names a file and
 * a line the change added, a lead on any other line is dropped with why, and
 * nothing of a lead reaches the build, where the next builder would read it:
 * leads go to the caller alone (D18 (review-own-seat)). `--review-model` sets
 * its model on the full run (D39 (verify-seat-flags)).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { run, step } from 'fascicle';
import { settings_args } from '../../src/claude_cli_permissions.js';
import { resolve_config } from '../../src/config.js';
import { review_model, run_review } from '../../src/review/run.js';
import type { ReviewInput } from '../../src/review/run.js';
import type { Lead } from '../../src/review/schema.js';
import type { ResolvedConfig } from '../../src/types.js';
import { temp_git_workspace, test_config } from '../helpers/harness.js';
import { mock_engine, prompt_text } from '../helpers/mock_engine.js';

function git(workspace: string, args: string[]): string {
  const result = spawnSync('git', args, { cwd: workspace, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout;
}

function write(root: string, path: string, content: string): void {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), content);
}

/** Every file under `root`, `.git` aside, with its content. */
function files_under(root: string, prefix = ''): Array<{ path: string; content: string }> {
  return readdirSync(join(root, prefix)).flatMap((name) => {
    const path = prefix === '' ? name : `${prefix}/${name}`;
    if (path === '.git') return [];
    const full = join(root, path);
    return statSync(full).isDirectory() ? files_under(root, path) : [{ path, content: readFileSync(full, 'utf8') }];
  });
}

const LEAD_TEXT = 'LEAD-c0ffee: it adds a --debug flag the goal never asked for';

/** A seeded repository and a change to it: one line edited in `src/app.js`,
 * one file added. */
function changed_workspace(): { workspace: string; patch: string; cleanup: () => void } {
  const made = temp_git_workspace();
  write(made.workspace, 'src/app.js', "console.log('hello');\nmodule.exports = {};\n");
  write(made.workspace, 'src/other.js', 'module.exports = 1;\n');
  git(made.workspace, ['add', '-A']);
  git(made.workspace, ['commit', '-q', '-m', 'seed']);
  write(made.workspace, 'src/app.js', "console.log('hello');\nif (process.argv.includes('--debug')) console.log('debug');\nmodule.exports = {};\n");
  write(made.workspace, 'src/flags.js', "module.exports = ['--debug'];\n");
  git(made.workspace, ['add', '-A']);
  const patch = git(made.workspace, ['diff', '--cached', 'HEAD']);
  return { workspace: made.workspace, patch, cleanup: made.cleanup };
}

function review(config: ResolvedConfig, leads: Lead[], input: Omit<ReviewInput, 'goal' | 'items'>) {
  const roots: string[] = [];
  const engine = mock_engine(() => ({ content: { leads }, cost_usd: 0.01 }));
  const flow = step('review', (given: ReviewInput, ctx) =>
    run_review(
      {
        build_root: config.workspace,
        linked_modules: null,
        keep_out: [],
        config,
        on_chunk: () => {},
        engine_for: (root) => {
          roots.push(root);
          return { engine, dispose: async () => {} };
        },
      },
      given,
      ctx,
    ),
  );
  return {
    engine,
    roots,
    outcome: run(flow, { goal: 'print hello', items: [], ...input }, { install_signal_handlers: false }),
  };
}

describe('the review seat', () => {
  it('reads a throwaway copy with no write tool and no shell', async () => {
    const change = changed_workspace();
    try {
      const config = test_config({ workspace: change.workspace, critic_provider: 'lmstudio', critic_model: 'qwen' });
      const { engine, roots, outcome } = review(config, [], { patch: change.patch });
      const result = await outcome;
      expect(result.ok).toBe(true);
      const call = engine.calls[0];
      const tools = (call?.opts.tools ?? []).map((tool) => tool.name).toSorted();
      expect(tools).toEqual(['list_files', 'read_file', 'search_files']);
      expect(typeof call?.opts.system === 'string' && call.opts.system).toContain('You are the reviewer');
      expect(prompt_text(call)).toContain("+if (process.argv.includes('--debug'))");
      expect(roots).toHaveLength(1);
      expect(roots[0]).not.toBe(change.workspace);
      expect((roots[0] ?? '').startsWith(change.workspace)).toBe(false);
      // Thrown away once the session ends.
      expect(existsSync(roots[0] ?? '')).toBe(false);

      const cli = test_config({ workspace: change.workspace });
      const on_cli = review(cli, [], { patch: change.patch });
      await on_cli.outcome;
      expect(on_cli.engine.calls[0]?.opts.provider_options).toMatchObject({
        claude_cli: {
          allowed_tools: ['Read(/**)'],
          extra_args: ['--disallowedTools', 'Write,Edit,MultiEdit,NotebookEdit,Bash', ...settings_args()],
        },
      });
      expect(on_cli.engine.calls[0]?.opts.tools).toBeUndefined();
    } finally {
      change.cleanup();
    }
  });

  it('keeps a lead on a line the change added, and drops one on an untouched line or file', async () => {
    const change = changed_workspace();
    try {
      const config = test_config({ workspace: change.workspace, critic_provider: 'lmstudio', critic_model: 'qwen' });
      const { outcome } = review(
        config,
        [
          { file: 'src/app.js', line: 2, slug: 'unrequested-flag', text: LEAD_TEXT },
          { file: 'src/flags.js', line: 1, slug: 'unrequested-flag', text: LEAD_TEXT },
          { file: 'src/app.js', line: 1, slug: 'old-line', text: 'the greeting is plain' },
          { file: 'src/other.js', line: 1, slug: 'untouched-file', text: 'a magic number' },
        ],
        { patch: change.patch },
      );
      const result = await outcome;
      if (!result.ok) throw new Error(result.reason);
      expect(result.value.leads.map((lead) => `${lead.file}:${String(lead.line)}`)).toEqual([
        'src/app.js:2',
        'src/flags.js:1',
      ]);
      expect(result.value.dropped.map((entry) => entry.reason)).toEqual([
        'line 1 of src/app.js is not a line the change added',
        'the change adds no line to src/other.js',
      ]);
      expect(result.value.result.cost?.total_usd).toBeCloseTo(0.01);
    } finally {
      change.cleanup();
    }
  });

  it('leaves no lead where a builder would read it: the build is untouched', async () => {
    const change = changed_workspace();
    try {
      const before = files_under(change.workspace);
      const status = git(change.workspace, ['status', '--porcelain']);
      const config = test_config({ workspace: change.workspace, critic_provider: 'lmstudio', critic_model: 'qwen' });
      const { outcome } = review(config, [{ file: 'src/app.js', line: 2, slug: 'unrequested-flag', text: LEAD_TEXT }], {
        patch: change.patch,
      });
      const result = await outcome;
      expect(result.ok && result.value.leads.map((lead) => lead.text)).toEqual([LEAD_TEXT]);
      expect(files_under(change.workspace)).toEqual(before);
      expect(git(change.workspace, ['status', '--porcelain'])).toBe(status);
      for (const file of files_under(change.workspace)) expect(file.content).not.toContain('LEAD-c0ffee');
    } finally {
      change.cleanup();
    }
  });

  it('takes --review-model on the full run, and refuses it elsewhere', () => {
    const made = temp_git_workspace();
    const state_dir = realpathSync(mkdtempSync(join(tmpdir(), 'volley-review-config-')));
    try {
      const full = resolve_config(
        { prompt: 'p', workspace: made.workspace, criteria: '', check: 'true', verify: 'always', verify_model: 'sonnet', review_model: 'haiku' },
        { env: {}, state_dir },
      );
      expect(review_model(full)).toBe('haiku');
      const seats = resolve_config(
        { prompt: 'p', workspace: made.workspace, criteria: '', check: 'true', verify: 'always', verify_model: 'sonnet' },
        { env: {}, state_dir },
      );
      expect(review_model(seats)).toBe('sonnet');
      expect(() =>
        resolve_config({ prompt: 'p', workspace: made.workspace, criteria: 'c', review_model: 'haiku' }, { env: {} }),
      ).toThrow(/--review-model \(review_model\) applies only where a review seat runs/);
    } finally {
      rmSync(state_dir, { recursive: true, force: true });
      made.cleanup();
    }
  });
});
