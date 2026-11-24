import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { provider_auth_error } from 'fascicle';
import {
  DEFAULT_BUILDER_MAX_STEPS,
  DEFAULT_BUILDER_MAX_OUTPUT_TOKENS,
  DEFAULT_BUILDER_MAX_TOOL_CALLS,
  DEFAULT_BUILDER_MODEL,
  DEFAULT_MAX_ITERATIONS,
  DEFAULT_SANDBOX_IMAGE,
  builder_rungs,
  EFFORT_RUNGS,
  expand_at_file,
  ladder_rung_text,
  load_config_file,
  resolve_config,
  refuse_uncontained_verifier,
  resolve_contract_model,
  resolve_verifier_allow_hosts,
  resolve_verifier_model,
  unguarded_builder,
} from '../../src/config.js';
import { is_lan_host } from '../../src/engine.js';
import { EXIT_CONFIG_ERROR, exit_code_for_error } from '../../src/exit_codes.js';
import { DEFAULT_GATE_PATTERNS } from '../../src/changes.js';
import { detect_containment } from '../../src/containment.js';
import {
  claude_login_hint,
  merge_flags,
  package_version,
  warn_api_key_meter,
  warn_flat_ladder,
  warn_unsandboxed_builder,
} from '../../src/cli.js';
import { load_resume_state } from '../../src/iteration.js';
import { error_kind, phase_error } from '../../src/types.js';
import type { BuilderProvider, VolleyConfig } from '../../src/types.js';
import { create_renderer } from '../../src/render/renderer.js';
import { initialize_run_state, write_resolved_config } from '../../src/workspace.js';
import { temp_workspace } from '../helpers/harness.js';

function base(workspace: string) {
  return { prompt: 'do it', workspace, criteria: 'it is done' };
}

/** Both seats on Ollama, for the per-seat URL tests. */
function local_seats(workspace: string) {
  return {
    ...base(workspace),
    builder_provider: 'ollama' as const,
    critic_provider: 'ollama' as const,
  };
}

describe('resolve_config', () => {
  it('applies defaults', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = resolve_config(base(workspace));
      expect(config.builder_model).toBe(DEFAULT_BUILDER_MODEL);
      expect(config.critic_model).toBe('opus');
      expect(config.max_iterations).toBe(DEFAULT_MAX_ITERATIONS);
      expect(config.max_cost_usd).toBeNull();
      expect(config.check).toBe('auto');
      expect(config.critic_preset).toBe('reviewer');
      expect(config.builder_provider).toBe('claude_cli');
      expect(config.builder_max_steps).toBe(DEFAULT_BUILDER_MAX_STEPS);
      expect(config.builder_permission_mode).toBe('acceptEdits');
      expect(config.git_checkpoints).toBe(false);
      expect(config.show_thinking).toBe(true);
      expect(config.version).toBe(2);
      expect(config.run_id).toMatch(/[0-9a-f-]{36}/);
    } finally {
      cleanup();
    }
  });

  it('expands @file for prompt and criteria', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      writeFileSync(join(workspace, 'prompt.md'), 'the task\n');
      writeFileSync(join(workspace, 'criteria.md'), 'the criteria\n');
      const config = resolve_config({
        prompt: `@${join(workspace, 'prompt.md')}`,
        workspace,
        criteria: `@${join(workspace, 'criteria.md')}`,
      });
      expect(config.prompt).toBe('the task\n');
      expect(config.criteria).toBe('the criteria\n');
    } finally {
      cleanup();
    }
  });

  it('rejects missing required fields with config_error', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      for (const raw of [
        { workspace, criteria: 'x' },
        { prompt: 'x', criteria: 'x' },
        { prompt: 'x', workspace },
      ]) {
        try {
          resolve_config(raw as never);
          expect.unreachable('should have thrown');
        } catch (err) {
          expect(error_kind(err)).toBe('config_error');
        }
      }
    } finally {
      cleanup();
    }
  });

  it('rejects a nonexistent workspace', () => {
    expect(() => resolve_config(base('/nonexistent/volley/workspace'))).toThrow(
      /workspace not found/,
    );
  });

  it('rejects invalid max_iterations and max_cost_usd', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      expect(() => resolve_config({ ...base(workspace), max_iterations: 0 })).toThrow(
        /max-iterations/,
      );
      expect(() => resolve_config({ ...base(workspace), max_cost_usd: -1 })).toThrow(
        /max-cost-usd/,
      );
    } finally {
      cleanup();
    }
  });

  it('defaults builder_provider to claude_cli and accepts local providers (with opt-out)', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      expect(resolve_config(base(workspace)).builder_provider).toBe('claude_cli');
      // Local providers are refused without the opt-out (covered separately);
      // here they resolve once it is granted.
      expect(
        resolve_config({
          ...base(workspace),
          builder_provider: 'ollama',
          allow_unsandboxed_builder: true,
        }).builder_provider,
      ).toBe('ollama');
      expect(
        resolve_config({
          ...base(workspace),
          builder_provider: 'lmstudio',
          allow_unsandboxed_builder: true,
        }).builder_provider,
      ).toBe('lmstudio');
    } finally {
      cleanup();
    }
  });

  it('rejects an unknown builder_provider', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      expect(() =>
        resolve_config({ ...base(workspace), builder_provider: 'openai' as never }),
      ).toThrow(/--builder-provider/);
    } finally {
      cleanup();
    }
  });

  it('refuses a local builder with no opt-out — before any model spend', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      for (const provider of ['ollama', 'lmstudio'] as const) {
        try {
          // resolve_config runs before any model spend and before the --dry-run
          // branch, so this same throw is what refuses `--dry-run` too.
          resolve_config({ ...base(workspace), builder_provider: provider }, { env: {} });
          expect.unreachable('should have refused the unsandboxed local builder');
        } catch (err) {
          expect(error_kind(err)).toBe('config_error');
          expect((err as Error).message).toMatch(/allow-unsandboxed-builder/);
        }
      }
    } finally {
      cleanup();
    }
  });

  it('claude_cli needs no opt-out and defaults allow_unsandboxed_builder to false', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = resolve_config(base(workspace), { env: {} });
      expect(config.builder_provider).toBe('claude_cli');
      expect(config.allow_unsandboxed_builder).toBe(false);
    } finally {
      cleanup();
    }
  });

  it('the --allow-unsandboxed-builder flag lets a local builder resolve', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = resolve_config(
        { ...base(workspace), builder_provider: 'ollama', allow_unsandboxed_builder: true },
        { env: {} },
      );
      expect(config.builder_provider).toBe('ollama');
      expect(config.allow_unsandboxed_builder).toBe(true);
    } finally {
      cleanup();
    }
  });

  it('VOLLEY_ALLOW_UNSANDBOXED_BUILDER=1 (or =true) opts out; other values do not', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      for (const value of ['1', 'true']) {
        const config = resolve_config(
          { ...base(workspace), builder_provider: 'lmstudio' },
          { env: { VOLLEY_ALLOW_UNSANDBOXED_BUILDER: value } },
        );
        expect(config.allow_unsandboxed_builder).toBe(true);
      }
      for (const value of ['0', 'false', '']) {
        expect(() =>
          resolve_config(
            { ...base(workspace), builder_provider: 'lmstudio' },
            { env: { VOLLEY_ALLOW_UNSANDBOXED_BUILDER: value } },
          ),
        ).toThrow(/allow-unsandboxed-builder/);
      }
    } finally {
      cleanup();
    }
  });

  it('a contained local builder resolves without the opt-out', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      for (const provider of ['ollama', 'lmstudio'] as const) {
        // A fully-local contained run: local critic too, so the claude_cli
        // containment auth gate does not apply here.
        const config = resolve_config(
          { ...base(workspace), builder_provider: provider, critic_provider: provider },
          { env: { VOLLEY_CONTAINED: '1' } },
        );
        expect(config.builder_provider).toBe(provider);
        // Containment is not the host opt-out — the flag stays false.
        expect(config.allow_unsandboxed_builder).toBe(false);
      }
    } finally {
      cleanup();
    }
  });

  it('an uncontained local builder is still refused without the opt-out', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      // Falsy containment markers do not open the gate; only the opt-out or a
      // real container does.
      for (const value of ['0', 'false', '']) {
        expect(() =>
          resolve_config(
            { ...base(workspace), builder_provider: 'ollama' },
            { env: { VOLLEY_CONTAINED: value } },
          ),
        ).toThrow(/refused unless contained/);
      }
    } finally {
      cleanup();
    }
  });

  it('refuses a contained claude_cli role unless it uses api_key auth (OAuth is mangled in a container)', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      // Contained claude_cli builder without an explicit api_key mode.
      for (const auth of [undefined, 'auto', 'oauth']) {
        expect(() =>
          resolve_config(
            { ...base(workspace) },
            { env: { VOLLEY_CONTAINED: '1', ...(auth !== undefined ? { VOLLEY_AUTH_MODE: auth } : {}) } },
          ),
        ).toThrow(/mangled/);
      }
      // Contained claude_cli critic behind a local builder is caught too, named.
      expect(() =>
        resolve_config(
          { ...base(workspace), builder_provider: 'ollama', critic_provider: 'claude_cli' },
          { env: { VOLLEY_CONTAINED: '1' } },
        ),
      ).toThrow(/critic/);
    } finally {
      cleanup();
    }
  });

  it('allows a contained claude_cli role in api_key mode, and any claude_cli on the host', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      // Contained + api_key: the key travels the boundary, so this resolves.
      expect(
        resolve_config(
          { ...base(workspace) },
          { env: { VOLLEY_CONTAINED: '1', VOLLEY_AUTH_MODE: 'api_key' } },
        ).builder_provider,
      ).toBe('claude_cli');
      // Uncontained (no marker): the host path is unaffected by the auth gate.
      expect(resolve_config(base(workspace), { env: {} }).builder_provider).toBe('claude_cli');
    } finally {
      cleanup();
    }
  });

  it('defaults builder_max_steps to 50', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      expect(DEFAULT_BUILDER_MAX_STEPS).toBe(50);
      expect(resolve_config(base(workspace), { env: {} }).builder_max_steps).toBe(50);
    } finally {
      cleanup();
    }
  });

  it('reads builder_max_steps from VOLLEY_BUILDER_MAX_STEPS', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = resolve_config(base(workspace), {
        env: { VOLLEY_BUILDER_MAX_STEPS: '12' },
      });
      expect(config.builder_max_steps).toBe(12);
    } finally {
      cleanup();
    }
  });

  it('prefers the --builder-max-steps flag over the env var (flag > env > default)', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = resolve_config(
        { ...base(workspace), builder_max_steps: 7 },
        { env: { VOLLEY_BUILDER_MAX_STEPS: '12' } },
      );
      expect(config.builder_max_steps).toBe(7);
    } finally {
      cleanup();
    }
  });

  it('rejects a non-positive-integer builder_max_steps from flag or env', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      for (const bad of [0, -1, 2.5]) {
        expect(() =>
          resolve_config({ ...base(workspace), builder_max_steps: bad }, { env: {} }),
        ).toThrow(/builder-max-steps/);
      }
      for (const bad of ['0', '-3', '1.5', 'abc']) {
        expect(() =>
          resolve_config(base(workspace), { env: { VOLLEY_BUILDER_MAX_STEPS: bad } }),
        ).toThrow(/builder-max-steps/i);
      }
    } finally {
      cleanup();
    }
  });

  it('resolves builder_max_tool_calls from the flag, then VOLLEY_BUILDER_MAX_TOOL_CALLS, then 1', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      expect(DEFAULT_BUILDER_MAX_TOOL_CALLS).toBe(1);
      expect(resolve_config(base(workspace), { env: {} }).builder_max_tool_calls).toBe(1);
      const env = { VOLLEY_BUILDER_MAX_TOOL_CALLS: '3' };
      expect(resolve_config(base(workspace), { env }).builder_max_tool_calls).toBe(3);
      expect(
        resolve_config({ ...base(workspace), builder_max_tool_calls: 5 }, { env }).builder_max_tool_calls,
      ).toBe(5);
      for (const bad of [0, -1, 2.5]) {
        expect(() =>
          resolve_config({ ...base(workspace), builder_max_tool_calls: bad }, { env: {} }),
        ).toThrow('--builder-max-tool-calls / VOLLEY_BUILDER_MAX_TOOL_CALLS must be a positive integer');
      }
      expect(() =>
        resolve_config(base(workspace), { env: { VOLLEY_BUILDER_MAX_TOOL_CALLS: 'many' } }),
      ).toThrow('got: many');
    } finally {
      cleanup();
    }
  });

  it('caps a local builder at 16384 output tokens a turn by default, and leaves openrouter and claude_cli to theirs', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      expect(DEFAULT_BUILDER_MAX_OUTPUT_TOKENS).toBe(16384);
      const env = { OPENROUTER_API_KEY: 'sk-or-test' };
      const cap = (builder_provider: BuilderProvider, extra: Partial<VolleyConfig> = {}, more = {}) =>
        resolve_config(
          {
            ...base(workspace),
            builder_provider,
            ...(builder_provider === 'claude_cli' ? {} : { allow_unsandboxed_builder: true }),
            ...extra,
          },
          { env: { ...env, ...more } },
        ).builder_max_output_tokens;
      expect(cap('ollama')).toBe(16384);
      expect(cap('lmstudio')).toBe(16384);
      expect(cap('openrouter')).toBeNull();
      expect(cap('claude_cli')).toBeNull();
      // Set, it wins on every provider.
      expect(cap('ollama', { builder_max_output_tokens: 8192 })).toBe(8192);
      expect(cap('openrouter', {}, { VOLLEY_BUILDER_MAX_OUTPUT_TOKENS: '16384' })).toBe(16384);
    } finally {
      cleanup();
    }
  });

  it('resolves builder_max_output_tokens from the flag, then VOLLEY_BUILDER_MAX_OUTPUT_TOKENS, then the default', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      expect(resolve_config(base(workspace), { env: {} }).builder_max_output_tokens).toBeNull();
      expect(
        resolve_config(base(workspace), { env: { VOLLEY_BUILDER_MAX_OUTPUT_TOKENS: '' } }).builder_max_output_tokens,
      ).toBeNull();
      const env = { VOLLEY_BUILDER_MAX_OUTPUT_TOKENS: '8192' };
      expect(resolve_config(base(workspace), { env }).builder_max_output_tokens).toBe(8192);
      expect(
        resolve_config({ ...base(workspace), builder_max_output_tokens: 16384 }, { env })
          .builder_max_output_tokens,
      ).toBe(16384);
      for (const bad of [0, -1, 2.5]) {
        expect(() =>
          resolve_config({ ...base(workspace), builder_max_output_tokens: bad }, { env: {} }),
        ).toThrow('--builder-max-output-tokens / VOLLEY_BUILDER_MAX_OUTPUT_TOKENS must be a positive integer');
      }
    } finally {
      cleanup();
    }
  });

  it('leaves the history trim off unless the flag or VOLLEY_BUILDER_TRIM_HISTORY sets it', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      for (const builder_provider of ['claude_cli', 'ollama', 'lmstudio', 'openrouter'] as const) {
        expect(
          resolve_config(
            { ...base(workspace), builder_provider, allow_unsandboxed_builder: true },
            { env: { OPENROUTER_API_KEY: 'sk-or' } },
          ).builder_trim_history,
        ).toBeNull();
      }
      expect(
        resolve_config(base(workspace), { env: { VOLLEY_BUILDER_TRIM_HISTORY: '' } }).builder_trim_history,
      ).toBeNull();
      const env = { VOLLEY_BUILDER_TRIM_HISTORY: '32768' };
      expect(resolve_config(base(workspace), { env }).builder_trim_history).toBe(32768);
      expect(
        resolve_config({ ...base(workspace), builder_trim_history: 16384 }, { env }).builder_trim_history,
      ).toBe(16384);
      for (const bad of [0, -1, 2.5]) {
        expect(() => resolve_config({ ...base(workspace), builder_trim_history: bad }, { env: {} })).toThrow(
          '--builder-trim-history / VOLLEY_BUILDER_TRIM_HISTORY must be a positive integer',
        );
      }
    } finally {
      cleanup();
    }
  });

  it('preserves builder_trim_history across a persist→restore round-trip, and off as off', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      for (const [run_id, trim] of [['trim-run', 32768], ['untrimmed-run', undefined]] as const) {
        const original = resolve_config(
          { ...base(workspace), ...(trim === undefined ? {} : { builder_trim_history: trim }) },
          { run_id, env: {}, state_dir: null },
        );
        initialize_run_state(original);
        write_resolved_config(original);
        const resume = load_resume_state(workspace, run_id);
        expect(resolve_config(resume.raw_config, { run_id, env: {} }).builder_trim_history).toBe(trim ?? null);
      }
    } finally {
      cleanup();
    }
  });

  it('preserves builder_max_output_tokens across a persist→restore round-trip, and unset as unset', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      for (const [run_id, cap] of [['cap-run', 12000], ['uncapped-run', undefined]] as const) {
        const original = resolve_config(
          { ...base(workspace), ...(cap === undefined ? {} : { builder_max_output_tokens: cap }) },
          { run_id, env: {}, state_dir: null },
        );
        initialize_run_state(original);
        write_resolved_config(original);
        const resume = load_resume_state(workspace, run_id);
        expect(resolve_config(resume.raw_config, { run_id, env: {} }).builder_max_output_tokens).toBe(
          cap ?? null,
        );
      }
    } finally {
      cleanup();
    }
  });

  it('preserves builder_max_tool_calls across a persist→restore round-trip', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const original = resolve_config(
        { ...base(workspace), builder_max_tool_calls: 4 },
        { run_id: 'tc-run', env: {}, state_dir: null },
      );
      initialize_run_state(original);
      write_resolved_config(original);
      const resume = load_resume_state(workspace, 'tc-run');
      expect(resume.raw_config.builder_max_tool_calls).toBe(4);
      expect(resolve_config(resume.raw_config, { run_id: 'tc-run', env: {} }).builder_max_tool_calls).toBe(4);
    } finally {
      cleanup();
    }
  });

  it('preserves builder_max_steps across a persist→restore round-trip', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const original = resolve_config(
        { ...base(workspace), builder_max_steps: 7 },
        { run_id: 'rt-run', env: {}, state_dir: null },
      );
      initialize_run_state(original);
      write_resolved_config(original);
      const resume = load_resume_state(workspace, 'rt-run');
      expect(resume.raw_config.builder_max_steps).toBe(7);
      const restored = resolve_config(resume.raw_config, {
        run_id: resume.run_id,
        started_at: resume.started_at,
        env: {},
      });
      expect(restored.builder_max_steps).toBe(7);
    } finally {
      cleanup();
    }
  });

  it('defaults builder_max_steps when restoring a config that predates the field', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const original = resolve_config(base(workspace), {
        run_id: 'old-run',
        env: {},
        state_dir: null,
      });
      initialize_run_state(original);
      write_resolved_config(original);
      const config_path = join(workspace, '.volley', 'config.json');
      const record = JSON.parse(readFileSync(config_path, 'utf8')) as Record<string, unknown>;
      delete record['builder_max_steps'];
      writeFileSync(config_path, `${JSON.stringify(record, null, 2)}\n`);

      // An older volley's config carries no signature, so it resumes only trusted.
      const resume = load_resume_state(workspace, 'old-run', null, { trust_config: true });
      expect(resume.raw_config.builder_max_steps).toBeUndefined();
      const restored = resolve_config(resume.raw_config, { run_id: resume.run_id, env: {} });
      expect(restored.builder_max_steps).toBe(DEFAULT_BUILDER_MAX_STEPS);
    } finally {
      cleanup();
    }
  });

  it('defaults critic_provider to claude_cli and accepts local providers', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      expect(resolve_config(base(workspace)).critic_provider).toBe('claude_cli');
      expect(
        resolve_config({ ...base(workspace), critic_provider: 'ollama' }).critic_provider,
      ).toBe('ollama');
      expect(
        resolve_config({ ...base(workspace), critic_provider: 'lmstudio' }).critic_provider,
      ).toBe('lmstudio');
    } finally {
      cleanup();
    }
  });

  it('rejects an unknown critic_provider', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      expect(() =>
        resolve_config({ ...base(workspace), critic_provider: 'openai' as never }),
      ).toThrow(/--critic-provider/);
    } finally {
      cleanup();
    }
  });

  it('rejects an unknown critic that is not a file', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      expect(() => resolve_config({ ...base(workspace), critic: 'nonsense' })).toThrow(
        /--critic/,
      );
    } finally {
      cleanup();
    }
  });

  it('resolves a custom critic prompt path', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const path = join(workspace, 'my-critic.md');
      writeFileSync(path, 'be harsh');
      const config = resolve_config({ ...base(workspace), critic: path });
      expect(config.critic_preset).toBe('custom');
      expect(config.critic_prompt_path).toBe(path);
    } finally {
      cleanup();
    }
  });

  it('rejects --git outside a git repository', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      expect(() => resolve_config({ ...base(workspace), git_checkpoints: true })).toThrow(
        /git repository/,
      );
      mkdirSync(join(workspace, '.git'));
      const config = resolve_config({ ...base(workspace), git_checkpoints: true });
      expect(config.git_checkpoints).toBe(true);
    } finally {
      cleanup();
    }
  });

  it('defaults --worktree off and rejects it outside a git repository', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      expect(resolve_config(base(workspace)).worktree).toBe(false);
      expect(() => resolve_config({ ...base(workspace), worktree: true })).toThrow(
        /git repository/,
      );
      mkdirSync(join(workspace, '.git'));
      const config = resolve_config({ ...base(workspace), worktree: true });
      expect(config.worktree).toBe(true);
      // A bare --worktree run keeps its work: it is salvaged onto the run branch,
      // not discarded.
      expect(config.discard_worktree).toBe(false);
    } finally {
      cleanup();
    }
  });

  it('refuses --discard-worktree without --worktree rather than ignoring it', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      expect(resolve_config(base(workspace)).discard_worktree).toBe(false);
      mkdirSync(join(workspace, '.git'));
      // Alone it would read as isolation the run does not have.
      expect(() => resolve_config({ ...base(workspace), discard_worktree: true })).toThrow(
        /--discard-worktree applies only to a --worktree run/,
      );
      const config = resolve_config({
        ...base(workspace),
        worktree: true,
        discard_worktree: true,
      });
      expect(config.discard_worktree).toBe(true);
    } finally {
      cleanup();
    }
  });

  it('defaults the sandbox image to volley-sandbox:latest', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      expect(DEFAULT_SANDBOX_IMAGE).toBe('volley-sandbox:latest');
      expect(resolve_config(base(workspace), { env: {} }).sandbox_image).toBe(
        DEFAULT_SANDBOX_IMAGE,
      );
    } finally {
      cleanup();
    }
  });

  it('reads the sandbox image from VOLLEY_SANDBOX_IMAGE', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = resolve_config(base(workspace), {
        env: { VOLLEY_SANDBOX_IMAGE: 'my-org/sandbox:9' },
      });
      expect(config.sandbox_image).toBe('my-org/sandbox:9');
    } finally {
      cleanup();
    }
  });

  it('prefers the --sandbox-image flag over the env var (flag > env > default)', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = resolve_config(
        { ...base(workspace), sandbox_image: 'flag/img:1' },
        { env: { VOLLEY_SANDBOX_IMAGE: 'env/img:2' } },
      );
      expect(config.sandbox_image).toBe('flag/img:1');
    } finally {
      cleanup();
    }
  });

  it('preserves the sandbox image across a persist→restore round-trip', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const original = resolve_config(
        { ...base(workspace), sandbox_image: 'pinned/img:3' },
        { run_id: 'si-run', env: {}, state_dir: null },
      );
      initialize_run_state(original);
      write_resolved_config(original);
      const resume = load_resume_state(workspace, 'si-run');
      expect(resume.raw_config.sandbox_image).toBe('pinned/img:3');
      const restored = resolve_config(resume.raw_config, {
        run_id: resume.run_id,
        started_at: resume.started_at,
        env: {},
      });
      expect(restored.sandbox_image).toBe('pinned/img:3');
    } finally {
      cleanup();
    }
  });
});

describe('resolve_config: per-seat model URLs', () => {
  /** Both seats local, contained, so neither the local-builder gate nor the
   * contained claude_cli gate stands in the way of the URL under test. */
  const CONTAINED = { env: { VOLLEY_CONTAINED: '1' } };

  it('defaults both seat URLs to null, so the provider env var and default apply', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = resolve_config(local_seats(workspace), CONTAINED);
      expect(config.builder_url).toBeNull();
      expect(config.critic_url).toBeNull();
    } finally {
      cleanup();
    }
  });

  it("takes each seat's own URL, trimmed, on an ollama or lmstudio seat", () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = resolve_config(
        {
          ...local_seats(workspace),
          critic_provider: 'lmstudio',
          builder_url: ' http://localhost:11522 ',
          critic_url: 'https://critic-box:1235/v1',
        },
        CONTAINED,
      );
      expect(config.builder_url).toBe('http://localhost:11522');
      expect(config.critic_url).toBe('https://critic-box:1235/v1');
    } finally {
      cleanup();
    }
  });

  it('treats an empty seat URL as unset, on any provider', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = resolve_config({ ...base(workspace), builder_url: '', critic_url: '  ' });
      expect(config.builder_url).toBeNull();
      expect(config.critic_url).toBeNull();
    } finally {
      cleanup();
    }
  });

  it('refuses a URL on a claude_cli seat rather than ignoring it, naming the setting', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      for (const seat of ['builder', 'critic'] as const) {
        let caught: unknown;
        try {
          resolve_config({ ...base(workspace), [`${seat}_url`]: 'http://localhost:11434' });
        } catch (err) {
          caught = err;
        }
        expect(error_kind(caught)).toBe('config_error');
        expect(String(caught)).toContain(`--${seat}-url (${seat}_url)`);
        expect(String(caught)).toContain(`${seat}-provider is claude_cli`);
      }
    } finally {
      cleanup();
    }
  });

  it('refuses a URL that is not plain http(s)', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      for (const bad of [
        'localhost:11434',
        'not a url',
        'ftp://box:21',
        'http://box:11434/?keep_alive=1',
        'http://box:11434/#frag',
      ]) {
        expect(() =>
          resolve_config({ ...local_seats(workspace), critic_url: bad }, CONTAINED),
        ).toThrow(/--critic-url \(critic_url\)/);
      }
    } finally {
      cleanup();
    }
  });

  it('refuses credentials in a seat URL without echoing them', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      let caught: unknown;
      try {
        resolve_config(
          { ...local_seats(workspace), builder_url: 'http://admin:hunter2@box:11434' },
          CONTAINED,
        );
      } catch (err) {
        caught = err;
      }
      expect(error_kind(caught)).toBe('config_error');
      expect(String(caught)).toContain('must not carry credentials');
      expect(String(caught)).not.toContain('hunter2');
    } finally {
      cleanup();
    }
  });

  it('carries both seat URLs across a persist→restore round-trip', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const original = resolve_config(
        {
          ...local_seats(workspace),
          builder_url: 'http://localhost:11522',
          critic_url: 'http://localhost:11523',
        },
        { ...CONTAINED, run_id: 'url-run', state_dir: null },
      );
      initialize_run_state(original);
      write_resolved_config(original);
      const resume = load_resume_state(workspace, 'url-run');
      expect(resume.raw_config.builder_url).toBe('http://localhost:11522');
      expect(resume.raw_config.critic_url).toBe('http://localhost:11523');
      const restored = resolve_config(resume.raw_config, { ...CONTAINED, run_id: resume.run_id });
      expect(restored.builder_url).toBe('http://localhost:11522');
      expect(restored.critic_url).toBe('http://localhost:11523');
    } finally {
      cleanup();
    }
  });

  it('restores null seat URLs from a config that predates them', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const original = resolve_config(local_seats(workspace), {
        ...CONTAINED,
        run_id: 'old-url',
        state_dir: null,
      });
      initialize_run_state(original);
      write_resolved_config(original);
      const config_path = join(workspace, '.volley', 'config.json');
      const record = JSON.parse(readFileSync(config_path, 'utf8')) as Record<string, unknown>;
      delete record['builder_url'];
      delete record['critic_url'];
      writeFileSync(config_path, `${JSON.stringify(record, null, 2)}\n`);

      const resume = load_resume_state(workspace, 'old-url', null, { trust_config: true });
      const restored = resolve_config(resume.raw_config, { ...CONTAINED, run_id: resume.run_id });
      expect(restored.builder_url).toBeNull();
      expect(restored.critic_url).toBeNull();
    } finally {
      cleanup();
    }
  });
});

describe('resolve_config: the openrouter provider', () => {
  const KEYED = { OPENROUTER_API_KEY: 'sk-or-test' };

  /** Both seats on OpenRouter, the builder opted out of the sandbox. */
  function openrouter_seats(workspace: string) {
    return {
      ...base(workspace),
      builder_provider: 'openrouter' as const,
      critic_provider: 'openrouter' as const,
      allow_unsandboxed_builder: true,
    };
  }

  it('accepts openrouter for both seats, each with a URL of its own', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = resolve_config(
        {
          ...openrouter_seats(workspace),
          builder_url: 'https://proxy.local/api/v1',
          critic_url: 'http://localhost:8080/v1',
        },
        { env: KEYED },
      );
      expect(config.builder_provider).toBe('openrouter');
      expect(config.critic_provider).toBe('openrouter');
      expect(config.builder_url).toBe('https://proxy.local/api/v1');
      expect(config.critic_url).toBe('http://localhost:8080/v1');
    } finally {
      cleanup();
    }
  });

  it('refuses an uncontained openrouter builder without the opt-out, since it gets a real bash', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      expect(() =>
        resolve_config(
          { ...openrouter_seats(workspace), allow_unsandboxed_builder: false },
          { env: KEYED },
        ),
      ).toThrow(/builder-provider 'openrouter' .*refused unless contained/);
      const contained = resolve_config(
        { ...openrouter_seats(workspace), allow_unsandboxed_builder: false },
        { env: { ...KEYED, VOLLEY_CONTAINED: '1' } },
      );
      expect(contained.builder_provider).toBe('openrouter');
    } finally {
      cleanup();
    }
  });

  it('refuses either seat on openrouter when OPENROUTER_API_KEY is unset or blank, naming it', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const builder_only = { ...openrouter_seats(workspace), critic_provider: 'claude_cli' as const };
      const critic_only = { ...base(workspace), critic_provider: 'openrouter' as const };
      for (const raw of [openrouter_seats(workspace), builder_only, critic_only]) {
        for (const env of [{}, { OPENROUTER_API_KEY: '  ' }]) {
          let caught: unknown;
          try {
            resolve_config(raw, { env });
          } catch (err) {
            caught = err;
          }
          expect(error_kind(caught)).toBe('config_error');
          expect(String(caught)).toContain('OPENROUTER_API_KEY is not set');
        }
      }
      // No openrouter seat, no key needed.
      expect(resolve_config(base(workspace), { env: {} }).builder_provider).toBe('claude_cli');
    } finally {
      cleanup();
    }
  });

  it('names every URL-taking provider when it refuses a URL on a claude_cli seat', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      expect(() =>
        resolve_config({ ...base(workspace), critic_url: 'http://localhost:11434' }),
      ).toThrow('applies only to a critic on ollama, lmstudio, or openrouter');
    } finally {
      cleanup();
    }
  });
});

describe('resolve_config: an uncontained builder under acp', () => {
  const KEYED = { OPENROUTER_API_KEY: 'sk-or-test' };

  it('asks before each command under acp rather than refusing, while the CLI still refuses', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      for (const provider of ['ollama', 'lmstudio', 'openrouter'] as const) {
        const raw = { ...base(workspace), builder_provider: provider };
        expect(() => resolve_config(raw, { env: KEYED })).toThrow(/refused unless contained/);
        expect(() => resolve_config(raw, { env: KEYED, uncontained_builder: 'refuse' })).toThrow(
          /refused unless contained/,
        );
        const config = resolve_config(raw, { env: KEYED, uncontained_builder: 'ask' });
        expect(config.builder_provider).toBe(provider);
        // Nobody opted out: each command asks instead.
        expect(config.allow_unsandboxed_builder).toBe(false);
      }
    } finally {
      cleanup();
    }
  });
});

describe('resolve_config: the check, resolved as the CLI resolves it', () => {
  const cases: Array<{ check: string; checkride: boolean; resolved: string }> = [
    { check: 'auto', checkride: true, resolved: 'checkride' },
    { check: 'auto', checkride: false, resolved: 'none' },
    { check: 'none', checkride: true, resolved: 'none' },
    { check: 'pnpm exec checkride', checkride: false, resolved: 'checkride' },
    { check: 'cat notes.md', checkride: true, resolved: 'command' },
  ];

  it.each(cases)(
    "resolves '$check' to $resolved (checkride in the workspace: $checkride)",
    ({ check, checkride, resolved }) => {
      const { workspace, cleanup } = temp_workspace();
      try {
        if (checkride) writeFileSync(join(workspace, 'checkride.config.json'), '{}');
        expect(resolve_config({ ...base(workspace), check }, { env: {} }).check_resolved).toBe(
          resolved,
        );
      } finally {
        cleanup();
      }
    },
  );
});

describe('resolve_config: the run id', () => {
  it("takes the caller's id as given, so it names the run's branch", () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const run_id = '5f0c2a1e-9b7d-4c3e-8a21-0d6f4b7e9c10';
      expect(resolve_config(base(workspace), { run_id, env: {} }).run_id).toBe(run_id);
      expect(resolve_config(base(workspace), { run_id: 'night_42-b', env: {} }).run_id).toBe(
        'night_42-b',
      );
    } finally {
      cleanup();
    }
  });

  it.each(['', '-rf', '../escape', 'a b', 'feat/x', 'x..y', 'id.lock'])(
    "refuses '%s', which a branch name cannot carry unquoted",
    (run_id) => {
      const { workspace, cleanup } = temp_workspace();
      try {
        let caught: unknown;
        try {
          resolve_config(base(workspace), { run_id, env: {} });
        } catch (err) {
          caught = err;
        }
        expect(error_kind(caught)).toBe('config_error');
        expect(String(caught)).toContain('--run-id');
      } finally {
        cleanup();
      }
    },
  );
});

describe('resolve_config: the effort ladder and the critic effort', () => {
  /** The five levels every refusal names, in order. */
  const FIVE = 'takes low, medium, high, xhigh, max';

  it('leaves both unset by default, so no effort is passed', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = resolve_config(base(workspace), { env: {} });
      expect(config.effort_ladder).toBeNull();
      expect(config.critic_effort).toBeNull();
      expect(EFFORT_RUNGS).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    } finally {
      cleanup();
    }
  });

  it('resolves --effort-ladder low,medium,high to the list, and the critic to high', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const raw = merge_flags(base(workspace), { effortLadder: 'low,medium,high' });
      const config = resolve_config(raw, { env: {} });
      expect(config.effort_ladder).toEqual(['low', 'medium', 'high']);
      expect(config.critic_effort).toBe('high');
    } finally {
      cleanup();
    }
  });

  it('resolves a single value to a ladder of one', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const raw = merge_flags(base(workspace), { effortLadder: 'xhigh' });
      expect(resolve_config(raw, { env: {} }).effort_ladder).toEqual(['xhigh']);
      expect(
        resolve_config(base(workspace), { env: { VOLLEY_EFFORT_LADDER: 'max' } }).effort_ladder,
      ).toEqual(['max']);
    } finally {
      cleanup();
    }
  });

  it('trims each rung and skips empty ones in the comma-separated form', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const raw = merge_flags(base(workspace), { effortLadder: ' low, ,high ' });
      expect(resolve_config(raw, { env: {} }).effort_ladder).toEqual(['low', 'high']);
    } finally {
      cleanup();
    }
  });

  it('refuses none and an unknown rung, naming the five levels', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      for (const ladder of ['none', 'low,none,high', 'low,turbo', 'LOW']) {
        const raw = merge_flags(base(workspace), { effortLadder: ladder });
        try {
          resolve_config(raw, { env: {} });
          expect.unreachable(`should have refused ${ladder}`);
        } catch (err) {
          expect(error_kind(err)).toBe('config_error');
          expect((err as Error).message).toContain(`--effort-ladder (effort_ladder) / VOLLEY_EFFORT_LADDER ${FIVE}`);
        }
      }
      expect(() =>
        resolve_config(merge_flags(base(workspace), { effortLadder: 'none' }), { env: {} }),
      ).toThrow('got: none (none sets no effort, and on claude_cli leaves Claude Code at its own default)');
      expect(() =>
        resolve_config(base(workspace), { env: { VOLLEY_EFFORT_LADDER: 'low,none' } }),
      ).toThrow(FIVE);
    } finally {
      cleanup();
    }
  });

  it('refuses a ladder that names no rung rather than reading it as unset', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      for (const raw of [
        merge_flags(base(workspace), { effortLadder: ',' }),
        { ...base(workspace), effort_ladder: [] },
      ]) {
        expect(() => resolve_config(raw, { env: {} })).toThrow(
          '--effort-ladder (effort_ladder) / VOLLEY_EFFORT_LADDER names no rung',
        );
      }
      expect(() =>
        resolve_config({ ...base(workspace), effort_ladder: 3 as never }, { env: {} }),
      ).toThrow('must be a list of rungs; got a number');
    } finally {
      cleanup();
    }
  });

  it('takes the same five levels for --critic-effort, and refuses none or an unknown one', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      for (const effort of EFFORT_RUNGS) {
        const raw = merge_flags(base(workspace), { criticEffort: effort });
        expect(resolve_config(raw, { env: {} }).critic_effort).toBe(effort);
      }
      for (const effort of ['none', 'turbo', '']) {
        const raw = merge_flags(base(workspace), { criticEffort: effort });
        expect(() => resolve_config(raw, { env: {} })).toThrow(
          `--critic-effort (critic_effort) / VOLLEY_CRITIC_EFFORT ${FIVE}`,
        );
      }
    } finally {
      cleanup();
    }
  });

  it('applies an explicit critic effort with no ladder, and leaves the ladder unset', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const raw = merge_flags(base(workspace), { criticEffort: 'low' });
      const config = resolve_config(raw, { env: {} });
      expect(config.effort_ladder).toBeNull();
      expect(config.critic_effort).toBe('low');
    } finally {
      cleanup();
    }
  });

  it('lets an explicit critic effort win over the ladder default', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const raw = merge_flags(base(workspace), { effortLadder: 'low,high', criticEffort: 'medium' });
      expect(resolve_config(raw, { env: {} }).critic_effort).toBe('medium');
    } finally {
      cleanup();
    }
  });

  it('reads VOLLEY_EFFORT_LADDER and VOLLEY_CRITIC_EFFORT, the flag winning, an empty one unset', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const env = { VOLLEY_EFFORT_LADDER: 'low,high', VOLLEY_CRITIC_EFFORT: 'max' };
      const from_env = resolve_config(base(workspace), { env });
      expect(from_env.effort_ladder).toEqual(['low', 'high']);
      expect(from_env.critic_effort).toBe('max');

      const raw = merge_flags(base(workspace), { effortLadder: 'medium', criticEffort: 'xhigh' });
      const from_flags = resolve_config(raw, { env });
      expect(from_flags.effort_ladder).toEqual(['medium']);
      expect(from_flags.critic_effort).toBe('xhigh');

      const empty = resolve_config(base(workspace), {
        env: { VOLLEY_EFFORT_LADDER: '', VOLLEY_CRITIC_EFFORT: '' },
      });
      expect(empty.effort_ladder).toBeNull();
      expect(empty.critic_effort).toBeNull();

      // The ladder from the environment still sets the critic's default.
      const ladder_only = resolve_config(base(workspace), { env: { VOLLEY_EFFORT_LADDER: 'low' } });
      expect(ladder_only.critic_effort).toBe('high');
      expect(() =>
        resolve_config(base(workspace), { env: { VOLLEY_CRITIC_EFFORT: 'none' } }),
      ).toThrow(FIVE);
    } finally {
      cleanup();
    }
  });

  it('reads both from a config file, its flags winning over it', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const path = join(workspace, 'volley.config.ts');
      writeFileSync(
        path,
        `export default { prompt: 'p', workspace: '.', criteria: 'c', ` +
          `effort_ladder: ['low', 'medium'], critic_effort: 'xhigh' };\n`,
      );
      const loaded = await load_config_file(path);
      const config = resolve_config(loaded, { cwd: workspace, env: {} });
      expect(config.effort_ladder).toEqual(['low', 'medium']);
      expect(config.critic_effort).toBe('xhigh');

      const flagged = resolve_config(merge_flags(loaded, { effortLadder: 'max' }), {
        cwd: workspace,
        env: { VOLLEY_EFFORT_LADDER: 'high' },
      });
      expect(flagged.effort_ladder).toEqual(['max']);
      // The file's value wins over the environment, as a flag does.
      expect(resolve_config(loaded, { cwd: workspace, env: { VOLLEY_EFFORT_LADDER: 'high' } }).effort_ladder).toEqual(['low', 'medium']);
    } finally {
      cleanup();
    }
  });

  it('reads no ladder for a critique, but gives its critic an effort', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const env = { VOLLEY_EFFORT_LADDER: 'low,high', VOLLEY_CRITIC_EFFORT: 'medium' };
      const config = resolve_config(base(workspace), { mode: 'critique', env });
      expect(config.effort_ladder).toBeNull();
      expect(config.critic_effort).toBe('medium');
      const unset = resolve_config(base(workspace), { mode: 'critique', env: {} });
      expect(unset.critic_effort).toBeNull();
    } finally {
      cleanup();
    }
  });
});

describe('resolve_config: the model and effort ladder', () => {
  it('leaves it unset by default', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = resolve_config(base(workspace), { env: {} });
      expect(config.ladder).toBeNull();
      expect(builder_rungs(config)).toBeNull();
    } finally {
      cleanup();
    }
  });

  it('reads each rung as a model, an effort, or model@effort, and the critic to high', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const raw = merge_flags(base(workspace), {
        ladder: 'haiku@high, sonnet ,max,openai/gpt-5@low,qwen3:32b@xhigh',
      });
      const config = resolve_config(raw, { env: {} });
      expect(config.ladder).toEqual([
        { model: 'haiku', effort: 'high' },
        { model: 'sonnet', effort: null },
        { model: null, effort: 'max' },
        { model: 'openai/gpt-5', effort: 'low' },
        { model: 'qwen3:32b', effort: 'xhigh' },
      ]);
      expect(config.effort_ladder).toBeNull();
      expect(config.critic_effort).toBe('high');
      expect(builder_rungs(config)).toBe(config.ladder);
      expect(config.ladder?.map(ladder_rung_text)).toEqual([
        'haiku@high',
        'sonnet',
        'max',
        'openai/gpt-5@low',
        'qwen3:32b@xhigh',
      ]);
    } finally {
      cleanup();
    }
  });

  it('gives an effort-only ladder the rungs --effort-ladder gives', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const ladder = resolve_config(merge_flags(base(workspace), { ladder: 'low,high' }), { env: {} });
      const effort = resolve_config(merge_flags(base(workspace), { effortLadder: 'low,high' }), { env: {} });
      expect(builder_rungs(ladder)).toEqual(builder_rungs(effort));
      expect(builder_rungs(effort)).toEqual([
        { model: null, effort: 'low' },
        { model: null, effort: 'high' },
      ]);
      expect(ladder.critic_effort).toBe(effort.critic_effort);
    } finally {
      cleanup();
    }
  });

  it('reads VOLLEY_LADDER and a config file, the flag winning, an empty variable unset', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const env = { VOLLEY_LADDER: 'haiku,opus' };
      expect(resolve_config(base(workspace), { env }).ladder).toEqual([
        { model: 'haiku', effort: null },
        { model: 'opus', effort: null },
      ]);
      expect(resolve_config(base(workspace), { env }).critic_effort).toBe('high');
      expect(resolve_config(merge_flags(base(workspace), { ladder: 'sonnet' }), { env }).ladder).toEqual([
        { model: 'sonnet', effort: null },
      ]);
      expect(resolve_config(base(workspace), { env: { VOLLEY_LADDER: '' } }).ladder).toBeNull();

      const path = join(workspace, 'volley.config.ts');
      writeFileSync(
        path,
        `export default { prompt: 'p', workspace: '.', criteria: 'c', ladder: ['haiku@low', 'opus@max'] };\n`,
      );
      const loaded = await load_config_file(path);
      expect(resolve_config(loaded, { cwd: workspace, env }).ladder).toEqual([
        { model: 'haiku', effort: 'low' },
        { model: 'opus', effort: 'max' },
      ]);
    } finally {
      cleanup();
    }
  });

  it('refuses a rung that is neither, and a ladder that names none, before any spend', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const refused: ReadonlyArray<readonly [string, string]> = [
        ['none', 'got: none (none sets no effort'],
        ['haiku@none', 'got: none (none sets no effort'],
        ['haiku@turbo', '--ladder (ladder) / VOLLEY_LADDER takes low, medium, high, xhigh, max; got: turbo'],
        ['haiku@', 'got: '],
        ['@high', 'rung @high names no model before the @'],
        [',', '--ladder (ladder) / VOLLEY_LADDER names no rung'],
        ['High', "rung High reads as a model, but it's the effort high in another case"],
        ['haiku,MAX', "rung MAX reads as a model, but it's the effort max in another case"],
        ['None', "rung None reads as a model, but it's the effort none in another case"],
      ];
      for (const [ladder, message] of refused) {
        const raw = merge_flags(base(workspace), { ladder });
        try {
          resolve_config(raw, { env: {} });
          expect.unreachable(`should have refused ${ladder}`);
        } catch (err) {
          expect(error_kind(err)).toBe('config_error');
          expect((err as Error).message).toContain(message);
        }
      }
      expect(resolve_config(merge_flags(base(workspace), { ladder: 'High@high' }), { env: {} }).ladder).toEqual([
        { model: 'High', effort: 'high' },
      ]);
      expect(() => resolve_config({ ...base(workspace), ladder: [] }, { env: {} })).toThrow('names no rung');
      expect(() => resolve_config({ ...base(workspace), ladder: 3 as never }, { env: {} })).toThrow(
        'must be a list of rungs; got a number',
      );
      expect(() => resolve_config({ ...base(workspace), ladder: [3] as never }, { env: {} })).toThrow(
        'rungs are strings',
      );
    } finally {
      cleanup();
    }
  });

  it('refuses both ladders at once, however each was set', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const both: ReadonlyArray<readonly [VolleyConfig, Record<string, string>]> = [
        [merge_flags(base(workspace), { ladder: 'haiku,opus', effortLadder: 'low,high' }), {}],
        [merge_flags(base(workspace), { ladder: 'haiku,opus' }), { VOLLEY_EFFORT_LADDER: 'low' }],
        [merge_flags(base(workspace), { effortLadder: 'low' }), { VOLLEY_LADDER: 'opus' }],
      ];
      for (const [raw, env] of both) {
        try {
          resolve_config(raw, { env });
          expect.unreachable('should have refused both ladders');
        } catch (err) {
          expect(error_kind(err)).toBe('config_error');
          expect((err as Error).message).toContain('set one ladder, not both');
          expect((err as Error).message).toContain('--effort-ladder (effort_ladder) / VOLLEY_EFFORT_LADDER');
        }
      }
    } finally {
      cleanup();
    }
  });

  it('reads no VOLLEY_LADDER for a critique, whose critic takes no ladder default', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = resolve_config(base(workspace), { mode: 'critique', env: { VOLLEY_LADDER: 'haiku' } });
      expect(config.ladder).toBeNull();
      expect(config.critic_effort).toBeNull();
    } finally {
      cleanup();
    }
  });

  it('records the ladder in config.json, and a resume reads it back as given', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = resolve_config(merge_flags(base(workspace), { ladder: 'haiku@high,sonnet,max' }), {
        env: {},
        run_id: 'ladder-run',
        state_dir: null,
      });
      initialize_run_state(config);
      write_resolved_config(config);
      const recorded = JSON.parse(readFileSync(join(workspace, '.volley', 'config.json'), 'utf8')) as Record<
        string,
        unknown
      >;
      expect(recorded['ladder']).toEqual(config.ladder);
      expect(recorded['effort_ladder']).toBeNull();
      const resume = load_resume_state(workspace, 'ladder-run');
      expect(resume.raw_config.ladder).toEqual(['haiku@high', 'sonnet', 'max']);
      expect(resolve_config(resume.raw_config, { env: {}, state_dir: null }).ladder).toEqual(config.ladder);
    } finally {
      cleanup();
    }
  });
});

describe('resolve_config: the contract seat', () => {
  it('names no contract model in a run that has no contract seat, so its config is what it was', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = resolve_config(base(workspace), { env: {} });
      expect('contract_model' in config).toBe(false);
    } finally {
      cleanup();
    }
  });

  it('refuses --contract-model where no contract seat runs, by name', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      for (const mode of ['run', 'critique'] as const) {
        expect(() =>
          resolve_config({ ...base(workspace), contract_model: 'haiku' }, { env: {}, mode }),
        ).toThrow('--contract-model (contract_model) applies only where a contract seat runs');
      }
    } finally {
      cleanup();
    }
  });

  it('takes a named model where a seat runs, none when nothing names one, and a flag over a config file', () => {
    expect(resolve_contract_model(' haiku ', true)).toBe('haiku');
    expect(resolve_contract_model(undefined, true)).toBeUndefined();
    expect(resolve_contract_model('', false)).toBeUndefined();
    expect(() => resolve_contract_model(7, true)).toThrow('--contract-model (contract_model) must be a model name');
    expect(merge_flags({ contract_model: 'opus' } as VolleyConfig, { contractModel: 'haiku' }).contract_model).toBe(
      'haiku',
    );
  });
});

describe('resolve_config: the verifier', () => {
  it('names no verifier model in a run that has no verifier, so its config is what it was', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = resolve_config(base(workspace), { env: {} });
      expect('verifier_model' in config).toBe(false);
    } finally {
      cleanup();
    }
  });

  it('refuses --verifier-model where no verifier runs, by name', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      for (const mode of ['run', 'critique'] as const) {
        expect(() =>
          resolve_config({ ...base(workspace), verifier_model: 'haiku' }, { env: {}, mode }),
        ).toThrow('--verifier-model (verifier_model) applies only where a verifier runs');
      }
    } finally {
      cleanup();
    }
  });

  it('takes a named model where a seat runs, none when nothing names one, and a flag over a config file', () => {
    expect(resolve_verifier_model(' haiku ', true)).toBe('haiku');
    expect(resolve_verifier_model(undefined, true)).toBeUndefined();
    expect(resolve_verifier_model('', false)).toBeUndefined();
    expect(() => resolve_verifier_model(7, true)).toThrow('--verifier-model (verifier_model) must be a model name');
    expect(merge_flags({ verifier_model: 'opus' } as VolleyConfig, { verifierModel: 'haiku' }).verifier_model).toBe(
      'haiku',
    );
  });

  it('refuses a verifier off claude_cli outside the sandbox, and says the two ways in', () => {
    for (const critic_provider of ['ollama', 'lmstudio', 'openrouter'] as const) {
      // Whether volley is contained or opted out is read the way a builder's is.
      const guarded = (raw: VolleyConfig, env: Record<string, string>) => !unguarded_builder(raw, env);
      expect(() => refuse_uncontained_verifier(critic_provider, guarded({} as VolleyConfig, {}))).toThrow(
        `a verifier on '${critic_provider}' runs the builder's code with a shell of its own, so it is contained ` +
          'as a builder is: launch volley inside its sandbox container (VOLLEY_CONTAINED=1), or pass ' +
          '--allow-unsandboxed-builder (VOLLEY_ALLOW_UNSANDBOXED_BUILDER=1)',
      );
      expect(() =>
        refuse_uncontained_verifier(critic_provider, guarded({} as VolleyConfig, { VOLLEY_CONTAINED: '1' })),
      ).not.toThrow();
      expect(() =>
        refuse_uncontained_verifier(critic_provider, guarded({ allow_unsandboxed_builder: true } as VolleyConfig, {})),
      ).not.toThrow();
      expect(() =>
        refuse_uncontained_verifier(
          critic_provider,
          guarded({} as VolleyConfig, { VOLLEY_ALLOW_UNSANDBOXED_BUILDER: '1' }),
        ),
      ).not.toThrow();
    }
  });

  it("leaves a claude_cli verifier on the host, where Claude Code's own sandbox holds it", () => {
    expect(() => refuse_uncontained_verifier('claude_cli', false)).not.toThrow();
  });

  it('takes each --verifier-allow-host on the LAN, lower-cased and once, and none when nothing names one', () => {
    expect(
      resolve_verifier_allow_hosts([' Mini.local ', '192.168.1.20', '[fe80::1]', 'mini.local'], true, 'claude_cli'),
    ).toEqual(['mini.local', '192.168.1.20', 'fe80::1']);
    expect(resolve_verifier_allow_hosts(undefined, true, 'claude_cli')).toBeUndefined();
    expect(resolve_verifier_allow_hosts(['', ' '], false, 'claude_cli')).toBeUndefined();
    expect(merge_flags({} as VolleyConfig, { verifierAllowHost: ['mini.local', '10.0.0.4,192.168.1.2'] }).verifier_allow_hosts).toEqual(
      ['mini.local', '10.0.0.4', '192.168.1.2'],
    );
    expect(merge_flags({} as VolleyConfig, { verifierAllowHost: 'mini.local' }).verifier_allow_hosts).toEqual(['mini.local']);
  });

  it('refuses a host that is not a LAN address by name, as a config error that exits 5', () => {
    for (const host of ['example.com', '8.8.8.8', 'localhost', '127.0.0.1', '172.32.0.1', 'fc:1::2', 'mini.local.evil.com']) {
      let thrown: unknown;
      try {
        resolve_verifier_allow_hosts(['mini.local', host], true, 'claude_cli');
      } catch (err) {
        thrown = err;
      }
      expect(String(thrown)).toContain(
        `--verifier-allow-host (verifier_allow_hosts) refuses '${host}': it is not a LAN address (a private or ` +
          "link-local IP, or a .local name), and a verifier's shell reaches no host beyond the local network",
      );
      expect(exit_code_for_error(thrown)).toBe(EXIT_CONFIG_ERROR);
      expect(EXIT_CONFIG_ERROR).toBe(5);
    }
  });

  it('reads the LAN as private and link-local IPs and .local names, and nothing else', () => {
    for (const host of ['10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.0.10', '169.254.1.1', 'fd12:3456::1', 'fc00::1', 'fe80::1', 'febf::1', 'studio.local', 'mac-mini.lan.local']) {
      expect(is_lan_host(host), host).toBe(true);
    }
    for (const host of ['', 'local', '.local', 'example.com', '1.1.1.1', '172.15.0.1', '192.169.0.1', '::1', 'fe00::1', 'fec0::1', '2001:db8::1', 'localhost', 'evil.local.com']) {
      expect(is_lan_host(host), host).toBe(false);
    }
  });

  it('refuses --verifier-allow-host where no verifier runs, or on a verifier off claude_cli', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      for (const mode of ['run', 'critique'] as const) {
        expect(() =>
          resolve_config({ ...base(workspace), verifier_allow_hosts: ['mini.local'] }, { env: {}, mode }),
        ).toThrow('--verifier-allow-host (verifier_allow_hosts) applies only where a verifier runs');
      }
      expect(() => resolve_verifier_allow_hosts(['mini.local'], true, 'ollama')).toThrow(
        "applies only to a claude_cli verifier, whose shell Claude Code's sandbox holds to a list of hosts",
      );
      expect(() => resolve_verifier_allow_hosts('mini.local', true, 'claude_cli')).toThrow('must be a list of host names');
      // A run with none named resolves to the config it always did.
      expect('verifier_allow_hosts' in resolve_config(base(workspace), { env: {} })).toBe(false);
    } finally {
      cleanup();
    }
  });
});

describe('resolve_config: the tester', () => {
  /** A run with a check for the tester's test to fail. */
  function checked(workspace: string) {
    return { ...base(workspace), check: 'node --test' };
  }

  it('is off by default, with no model', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = resolve_config(base(workspace), { env: {} });
      expect(config.tester).toBe(false);
      expect(config.tester_model).toBeNull();
    } finally {
      cleanup();
    }
  });

  it("takes the critic's model, unless --tester-model or VOLLEY_TESTER_MODEL names one", () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const on = merge_flags(checked(workspace), { tester: 'on', criticModel: 'sonnet' });
      expect(resolve_config(on, { env: {} })).toMatchObject({ tester: true, tester_model: 'sonnet' });
      expect(resolve_config(on, { env: { VOLLEY_TESTER_MODEL: 'haiku' } }).tester_model).toBe('haiku');
      const named = merge_flags(on, { testerModel: 'opus' });
      expect(resolve_config(named, { env: { VOLLEY_TESTER_MODEL: 'haiku' } }).tester_model).toBe('opus');
    } finally {
      cleanup();
    }
  });

  it('reads VOLLEY_TESTER and a config file, the flag winning, and refuses anything but on or off', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      expect(resolve_config(checked(workspace), { env: { VOLLEY_TESTER: 'on' } }).tester).toBe(true);
      expect(resolve_config(checked(workspace), { env: { VOLLEY_TESTER: '' } }).tester).toBe(false);
      const off = merge_flags(checked(workspace), { tester: 'off' });
      expect(resolve_config(off, { env: { VOLLEY_TESTER: 'on' } }).tester).toBe(false);
      expect(() =>
        resolve_config(merge_flags(checked(workspace), { tester: 'yes' }), { env: {} }),
      ).toThrow('--tester (tester) / VOLLEY_TESTER takes on or off; got: "yes"');

      const path = join(workspace, 'volley.config.ts');
      writeFileSync(
        path,
        `export default { prompt: 'p', workspace: '.', criteria: 'c', check: 'node --test', tester: 'on' };\n`,
      );
      expect(resolve_config(await load_config_file(path), { cwd: workspace, env: {} }).tester).toBe(true);
    } finally {
      cleanup();
    }
  });

  it('refuses --tester-model with the tester off, but leaves VOLLEY_TESTER_MODEL unread', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      expect(() =>
        resolve_config(merge_flags(checked(workspace), { testerModel: 'opus' }), { env: {} }),
      ).toThrow('--tester-model (tester_model) applies only with --tester on');
      expect(
        resolve_config(checked(workspace), { env: { VOLLEY_TESTER_MODEL: 'opus' } }).tester_model,
      ).toBeNull();
    } finally {
      cleanup();
    }
  });

  it('refuses the tester with no check, naming --check, whether none or an auto that finds nothing', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      for (const check of ['none', 'auto']) {
        expect(() =>
          resolve_config({ ...base(workspace), check, tester: 'on' }, { env: {} }),
        ).toThrow('--tester on needs a check for its test to fail: set --check');
      }
      writeFileSync(join(workspace, 'checkride.config.json'), '{}\n');
      expect(resolve_config({ ...base(workspace), check: 'auto', tester: 'on' }, { env: {} }).tester).toBe(true);
    } finally {
      cleanup();
    }
  });

  it('refuses the tester when no gate pattern names a test or fixture path', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      expect(() =>
        resolve_config(
          { ...checked(workspace), tester: 'on', gate_paths: ['**/package.json'] },
          { env: {} },
        ),
      ).toThrow('--tester on needs a test or fixture gate pattern to write under');
    } finally {
      cleanup();
    }
  });

  it('refuses a local tester uncontained and not opted out, a claude_cli builder included', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      for (const critic_provider of ['ollama', 'lmstudio'] as const) {
        const raw = { ...checked(workspace), tester: 'on' as const, critic_provider, critic_model: 'qwen3:8b' };
        expect(() => resolve_config(raw, { env: {} })).toThrow(
          `a tester on '${critic_provider}' writes tests the check then runs, so it is contained as a builder is`,
        );
        // The opt-out is the only way beside a claude_cli builder, which stays on the host.
        expect(resolve_config({ ...raw, allow_unsandboxed_builder: true }, { env: {} }).tester).toBe(true);
        expect(
          resolve_config(raw, { env: { VOLLEY_ALLOW_UNSANDBOXED_BUILDER: '1' } }).tester,
        ).toBe(true);
        // Under acp a person approves each of its edits instead.
        expect(resolve_config(raw, { env: {}, uncontained_builder: 'ask' }).tester).toBe(true);
      }
      // Contained, with a local builder too, it runs.
      const contained = {
        ...checked(workspace),
        tester: 'on' as const,
        builder_provider: 'ollama' as const,
        critic_provider: 'ollama' as const,
      };
      expect(resolve_config(contained, { env: { VOLLEY_CONTAINED: '1' } }).tester).toBe(true);
      // A claude_cli tester runs under its own permission list, on the host.
      expect(resolve_config({ ...checked(workspace), tester: 'on' }, { env: {} }).tester).toBe(true);
    } finally {
      cleanup();
    }
  });

  it('keeps the tester and its model across a resume, and a run without one stays without', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const run_id = 'tester-run';
      const config = resolve_config(
        merge_flags(checked(workspace), { tester: 'on', testerModel: 'haiku' }),
        { run_id, state_dir: null, env: {} },
      );
      initialize_run_state(config);
      write_resolved_config(config);
      const restored = resolve_config(load_resume_state(workspace, run_id).raw_config, {
        run_id,
        state_dir: null,
        env: {},
      });
      expect(restored).toMatchObject({ tester: true, tester_model: 'haiku' });

      const plain = resolve_config(checked(workspace), { run_id: 'plain-run', state_dir: null, env: {} });
      initialize_run_state(plain);
      write_resolved_config(plain);
      const resumed = resolve_config(load_resume_state(workspace, 'plain-run').raw_config, {
        run_id: 'plain-run',
        state_dir: null,
        env: { VOLLEY_TESTER: 'on' },
      });
      expect(resumed.tester).toBe(false);
    } finally {
      cleanup();
    }
  });
});

describe('gate paths', () => {
  it('defaults to the shipped gate patterns, off by default as a refusal', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = resolve_config(base(workspace));
      expect(config.gate_paths).toEqual(DEFAULT_GATE_PATTERNS);
      expect(config.fail_on_gate_edit).toBe(false);
    } finally {
      cleanup();
    }
  });

  it('replaces the defaults rather than extending them — the task owns its gate', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = resolve_config({ ...base(workspace), gate_paths: ['schema/**'] });
      expect(config.gate_paths).toEqual(['schema/**']);
    } finally {
      cleanup();
    }
  });

  it('accepts an empty list as "nothing here is the gate"', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      expect(resolve_config({ ...base(workspace), gate_paths: [] }).gate_paths).toEqual([]);
    } finally {
      cleanup();
    }
  });

  it('refuses a non-glob-list gate_paths as a config error', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      expect(() =>
        resolve_config({ ...base(workspace), gate_paths: [42] as unknown as string[] }),
      ).toThrow(/gate_paths/);
    } finally {
      cleanup();
    }
  });

  it('carries both settings across a resume', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = resolve_config({
        ...base(workspace),
        gate_paths: ['schema/**'],
        fail_on_gate_edit: true,
      });
      initialize_run_state(config);
      write_resolved_config(config);
      const resumed = load_resume_state(workspace, config.run_id, config.state_dir);
      expect(resumed.raw_config.gate_paths).toEqual(['schema/**']);
      expect(resumed.raw_config.fail_on_gate_edit).toBe(true);
    } finally {
      cleanup();
    }
  });
});

describe('resolve_config: a critique', () => {
  const CRITIQUE = { mode: 'critique' as const, env: {} };

  it('needs no prompt, keeps the builder at its defaults, and runs one round', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = resolve_config({ workspace, criteria: 'it is done' } as VolleyConfig, CRITIQUE);
      expect(config).toMatchObject({
        mode: 'critique',
        prompt: '',
        builder_provider: 'claude_cli',
        builder_model: DEFAULT_BUILDER_MODEL,
        builder_max_steps: DEFAULT_BUILDER_MAX_STEPS,
        allow_unsandboxed_builder: false,
        max_iterations: 1,
        max_cost_usd: null,
        git_checkpoints: false,
        worktree: false,
        fail_on_gate_edit: false,
      });
      // A run of the same config is a run.
      expect(resolve_config(base(workspace), { env: {} }).mode).toBe('run');
      // A task given anyway is recorded.
      expect(resolve_config(base(workspace), CRITIQUE).prompt).toBe('do it');
    } finally {
      cleanup();
    }
  });

  it('refuses each setting only a builder or its loop uses, naming the flag', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const refused: ReadonlyArray<readonly [Partial<VolleyConfig>, string]> = [
        [{ builder_model: 'opus' }, '--builder-model (builder_model)'],
        [{ builder_provider: 'ollama' }, '--builder-provider (builder_provider)'],
        [{ builder_url: 'http://localhost:1' }, '--builder-url (builder_url)'],
        [{ builder_max_steps: 5 }, '--builder-max-steps (builder_max_steps)'],
        [{ builder_max_tool_calls: 2 }, '--builder-max-tool-calls (builder_max_tool_calls)'],
        [{ builder_max_output_tokens: 8192 }, '--builder-max-output-tokens (builder_max_output_tokens)'],
        [{ builder_trim_history: 32768 }, '--builder-trim-history (builder_trim_history)'],
        [{ effort_ladder: ['low'] }, '--effort-ladder (effort_ladder)'],
        [{ ladder: ['haiku@high'] }, '--ladder (ladder)'],
        [{ tester: 'on' }, '--tester (tester)'],
        [{ tester_model: 'haiku' }, '--tester-model (tester_model)'],
        [{ critic_prefilter: 'haiku' }, '--critic-prefilter (critic_prefilter)'],
        [{ holdout: 'node holdout.mjs' }, '--holdout (holdout)'],
        [{ builder_permission_mode: 'acceptEdits' }, '--builder-permission-mode (builder_permission_mode)'],
        [{ allow_unsandboxed_builder: true }, '--allow-unsandboxed-builder (allow_unsandboxed_builder)'],
        [{ sandbox_image: 'img:1' }, '--sandbox-image (sandbox_image)'],
        [{ max_iterations: 3 }, '--max-iterations (max_iterations)'],
        [{ max_cost_usd: 1 }, '--max-cost-usd (max_cost_usd)'],
        [{ git_checkpoints: true }, '--git (git_checkpoints)'],
        [{ worktree: true }, '--worktree (worktree)'],
        [{ discard_worktree: true }, '--discard-worktree (discard_worktree)'],
        [{ fail_on_gate_edit: true }, '--fail-on-gate-edit (fail_on_gate_edit)'],
      ];
      for (const [setting, named] of refused) {
        expect(() => resolve_config({ ...base(workspace), ...setting }, CRITIQUE)).toThrow(
          `volley critique refuses ${named}: a critique runs no builder and no loop`,
        );
      }
    } finally {
      cleanup();
    }
  });

  it("reads none of the builder's env vars, and lets a local critic run contained with no key", () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const env = {
        VOLLEY_BUILDER_MAX_STEPS: 'not a number',
        VOLLEY_SANDBOX_IMAGE: 'other/img:1',
        VOLLEY_ALLOW_UNSANDBOXED_BUILDER: '1',
      };
      const config = resolve_config(base(workspace), { mode: 'critique', env });
      expect(config.builder_max_steps).toBe(DEFAULT_BUILDER_MAX_STEPS);
      expect(config.sandbox_image).toBe('volley-sandbox:latest');
      expect(config.allow_unsandboxed_builder).toBe(false);

      // In the container, a run's claude_cli builder needs an API key; a
      // critique has no builder, so a local critic needs nothing.
      const local = { ...base(workspace), critic_provider: 'ollama' as const, critic_model: 'qwen3:8b' };
      const contained = { VOLLEY_CONTAINED: '1' };
      expect(() => resolve_config(local, { env: contained })).toThrow('claude_cli (builder)');
      expect(resolve_config(local, { mode: 'critique', env: contained }).critic_provider).toBe('ollama');
    } finally {
      cleanup();
    }
  });
});

describe('resolve_config: the critic prefilter', () => {
  it('is off unset, null or off, so every call is today\'s', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      expect(resolve_config(base(workspace), { env: {} }).critic_prefilter).toBeNull();
      for (const off of ['off', 'Off', ' OFF ']) {
        expect(resolve_config({ ...base(workspace), critic_prefilter: off }, { env: {} }).critic_prefilter).toBeNull();
      }
    } finally {
      cleanup();
    }
  });

  it('takes a model, or model@effort, on the critic\'s provider', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const resolved = (critic_prefilter: string) =>
        resolve_config({ ...base(workspace), critic_prefilter }, { env: {} }).critic_prefilter;
      expect(resolved('haiku')).toEqual({ model: 'haiku', effort: null });
      expect(resolved(' haiku@low ')).toEqual({ model: 'haiku', effort: 'low' });
      // A model id with an @ in it keeps it: only the last @ splits.
      expect(resolved('org@host/model@max')).toEqual({ model: 'org@host/model', effort: 'max' });
      // Its effort is its own: a ladder's default critic effort doesn't reach it.
      const laddered = resolve_config(
        { ...base(workspace), critic_prefilter: 'haiku', effort_ladder: ['low', 'high'] },
        { env: {} },
      );
      expect(laddered.critic_effort).toBe('high');
      expect(laddered.critic_prefilter).toEqual({ model: 'haiku', effort: null });
    } finally {
      cleanup();
    }
  });

  it('refuses a value that names no model, or no known effort, before any spend', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const refused: ReadonlyArray<readonly [unknown, string]> = [
        ['', '--critic-prefilter (critic_prefilter) names no model'],
        ['@low', '--critic-prefilter (critic_prefilter) names no model before the @ in @low'],
        ['high', '--critic-prefilter (critic_prefilter) high is an effort, not a model: write model@effort'],
        ['None', '--critic-prefilter (critic_prefilter) None is an effort, not a model'],
        ['haiku@fast', 'the effort after the @ takes low, medium, high, xhigh, max; got: fast'],
        ['haiku@none', 'got: none; leave the @ off to pass no effort'],
        ['off@low', '--critic-prefilter (critic_prefilter) off@low: off takes no effort'],
        ['Off@high', '--critic-prefilter (critic_prefilter) Off@high: off takes no effort'],
        [3, '--critic-prefilter (critic_prefilter) takes a model or model@effort; got a number'],
      ];
      for (const [critic_prefilter, message] of refused) {
        expect(() =>
          resolve_config({ ...base(workspace), critic_prefilter } as VolleyConfig, { env: {} }),
        ).toThrow(message);
      }
    } finally {
      cleanup();
    }
  });
});

describe('resolve_config: lean seats', () => {
  it('is off unset and off when false', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      expect(resolve_config(base(workspace), { env: {} }).lean_seats).toBe(false);
      expect(resolve_config({ ...base(workspace), lean_seats: false }, { env: {} }).lean_seats).toBe(false);
    } finally {
      cleanup();
    }
  });

  it('is on with the critic on claude_cli, whatever the builder runs on', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      expect(resolve_config({ ...base(workspace), lean_seats: true }, { env: {} }).lean_seats).toBe(true);
      const local_builder = resolve_config(
        { ...base(workspace), lean_seats: true, builder_provider: 'ollama', allow_unsandboxed_builder: true },
        { env: {} },
      );
      expect(local_builder.lean_seats).toBe(true);
    } finally {
      cleanup();
    }
  });

  it('refuses it before any spend when the critic, and so every read-mostly seat, is off claude_cli', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      for (const critic_provider of ['ollama', 'lmstudio', 'openrouter'] as const) {
        expect(() =>
          resolve_config(
            { ...base(workspace), lean_seats: true, critic_provider },
            { env: { OPENROUTER_API_KEY: 'sk-or-test' } },
          ),
        ).toThrow(
          `--lean-seats (lean_seats) changes only claude_cli seats, and the critic, whose provider ` +
            `the tester and the prefilter share, is on '${critic_provider}': drop --lean-seats, or ` +
            `run the critic on claude_cli (--critic-provider claude_cli)`,
        );
      }
    } finally {
      cleanup();
    }
  });

  it('lets a critique run its critic lean, refused as a run is when the critic is off claude_cli', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const critique = { mode: 'critique' as const, env: {} };
      expect(resolve_config({ ...base(workspace), lean_seats: true }, critique).lean_seats).toBe(true);
      expect(resolve_config(base(workspace), critique).lean_seats).toBe(false);
      expect(() =>
        resolve_config(
          { ...base(workspace), lean_seats: true, critic_provider: 'ollama', critic_model: 'qwen3:8b' },
          critique,
        ),
      ).toThrow("--lean-seats (lean_seats) changes only claude_cli seats, and the critic, whose provider ");
    } finally {
      cleanup();
    }
  });

  it('keeps a lean run lean across a resume, and a run without it records nothing new', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const lean = resolve_config({ ...base(workspace), lean_seats: true }, { run_id: 'lean-run', state_dir: null, env: {} });
      initialize_run_state(lean);
      write_resolved_config(lean);
      const recorded = JSON.parse(readFileSync(join(workspace, '.volley', 'config.json'), 'utf8'));
      expect(recorded.lean_seats).toBe(true);
      const restored = resolve_config(load_resume_state(workspace, 'lean-run').raw_config, {
        run_id: 'lean-run',
        state_dir: null,
        env: {},
      });
      expect(restored.lean_seats).toBe(true);

      const plain = resolve_config(base(workspace), { run_id: 'plain-run', state_dir: null, env: {} });
      initialize_run_state(plain);
      write_resolved_config(plain);
      const plain_record = JSON.parse(readFileSync(join(workspace, '.volley', 'config.json'), 'utf8'));
      expect('lean_seats' in plain_record).toBe(false);
      const resumed = resolve_config(load_resume_state(workspace, 'plain-run').raw_config, {
        run_id: 'plain-run',
        state_dir: null,
        env: {},
      });
      expect(resumed.lean_seats).toBe(false);
    } finally {
      cleanup();
    }
  });

  it('keeps a lean run with a prefilter both lean and prefiltered across a resume', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const both = resolve_config(
        { ...base(workspace), lean_seats: true, critic_prefilter: 'haiku@low' },
        { run_id: 'both-run', state_dir: null, env: {} },
      );
      initialize_run_state(both);
      write_resolved_config(both);
      const restored = resolve_config(load_resume_state(workspace, 'both-run').raw_config, {
        run_id: 'both-run',
        state_dir: null,
        env: {},
      });
      expect(restored.lean_seats).toBe(true);
      expect(restored.critic_prefilter).toEqual({ model: 'haiku', effort: 'low' });
    } finally {
      cleanup();
    }
  });

  it('still refuses a prefilter to a lean critique, before any spend', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      expect(() =>
        resolve_config(
          { ...base(workspace), lean_seats: true, critic_prefilter: 'haiku' },
          { mode: 'critique', env: {} },
        ),
      ).toThrow('volley critique refuses --critic-prefilter (critic_prefilter)');
    } finally {
      cleanup();
    }
  });

  it('refuses a value that is not true or false', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const raw = { ...base(workspace), lean_seats: 'true' } as unknown as VolleyConfig;
      expect(() => resolve_config(raw, { env: {} })).toThrow(
        '--lean-seats (lean_seats) must be true or false; got: "true"',
      );
    } finally {
      cleanup();
    }
  });
});

describe('resolve_config: the hidden holdout', () => {
  /** A workspace, a state root and a holdout directory, each apart. */
  function places(): { workspace: string; state_dir: string; outside: string; cleanup: () => void } {
    const { workspace, cleanup } = temp_workspace();
    const state_dir = mkdtempSync(join(tmpdir(), 'volley-holdout-state-'));
    const outside = mkdtempSync(join(tmpdir(), 'volley-holdout-'));
    return {
      workspace,
      state_dir,
      outside,
      cleanup: () => {
        cleanup();
        rmSync(state_dir, { recursive: true, force: true });
        rmSync(outside, { recursive: true, force: true });
      },
    };
  }

  it('is off when unset, and keeps a command whose files are outside the workspace', () => {
    const { workspace, state_dir, outside, cleanup } = places();
    try {
      expect(resolve_config({ ...base(workspace), state_dir }, { env: {} }).holdout).toBeNull();
      writeFileSync(join(outside, 'holdout.mjs'), '');
      const command = `  node ${join(outside, 'holdout.mjs')} --root=$VOLLEY_BUILD_ROOT  `;
      const config = resolve_config({ ...base(workspace), state_dir, holdout: command }, { env: {}, cwd: outside });
      expect(config.holdout).toBe(command.trim());
      // A command name that matches a directory in the workspace isn't a path,
      // and the workspace itself may be named.
      mkdirSync(join(workspace, 'test'));
      const named = resolve_config(
        { ...base(workspace), state_dir, holdout: `test -d ${workspace} && node holdout.mjs` },
        { env: {}, cwd: outside },
      );
      expect(named.holdout).toBe(`test -d ${workspace} && node holdout.mjs`);
    } finally {
      cleanup();
    }
  });

  it('refuses, before any spend, a command naming a path inside the workspace', () => {
    const { workspace, state_dir, outside, cleanup } = places();
    try {
      mkdirSync(join(workspace, 'hidden'));
      writeFileSync(join(workspace, 'hidden', 'cases.json'), '[]');
      writeFileSync(join(workspace, 'holdout.mjs'), '');
      const named: ReadonlyArray<readonly [string, string]> = [
        // Absolute, a file.
        [`node ${join(workspace, 'holdout.mjs')}`, join(workspace, 'holdout.mjs')],
        // Relative to the workspace, where the holdout runs: a bare file name.
        ['node holdout.mjs', 'holdout.mjs'],
        // A directory, quoted, as an option's value.
        [`node ${join(outside, 'h.mjs')} --cases="hidden/"`, 'hidden/'],
      ];
      for (const [holdout, word] of named) {
        expect(() =>
          resolve_config({ ...base(workspace), state_dir, holdout }, { env: {}, cwd: outside }),
        ).toThrow(`--holdout (holdout) names ${word}, which is`);
      }
      // Relative to volley's working directory, which is the workspace here.
      let thrown: unknown;
      try {
        resolve_config({ ...base(workspace), state_dir, holdout: 'cat ./hidden/cases.json' }, { env: {}, cwd: workspace });
      } catch (err) {
        thrown = err;
      }
      expect(error_kind(thrown)).toBe('config_error');
      expect(String(thrown)).toContain('reach the build through $VOLLEY_BUILD_ROOT');
    } finally {
      cleanup();
    }
  });

  it("refuses a run whose state, where the holdout's output is archived, is inside the workspace", () => {
    const { workspace, outside, cleanup } = places();
    try {
      const holdout = `node ${join(outside, 'holdout.mjs')}`;
      expect(() =>
        resolve_config({ ...base(workspace), state_dir: join(workspace, 'state'), holdout }, { env: {} }),
      ).toThrow("--holdout (holdout) needs the run's state outside the workspace");
      // The layout older runs used keeps it in <workspace>/.volley/.
      expect(() =>
        resolve_config({ ...base(workspace), holdout }, { env: {}, state_dir: null }),
      ).toThrow('Pass --state-dir with a path outside it');
    } finally {
      cleanup();
    }
  });

  it('refuses a holdout in a contained run, before any spend', () => {
    const { workspace, state_dir, outside, cleanup } = places();
    try {
      writeFileSync(join(outside, 'holdout.mjs'), '');
      const holdout = `node ${join(outside, 'holdout.mjs')}`;
      const contained = { ...base(workspace), state_dir, holdout, builder_provider: 'ollama', critic_provider: 'ollama' } as const;
      expect(() => resolve_config(contained, { env: { VOLLEY_CONTAINED: '1' } })).toThrow(
        '--holdout (holdout) is refused inside the sandbox',
      );
      expect(resolve_config({ ...base(workspace), state_dir, holdout }, { env: {} }).holdout).toBe(holdout);
    } finally {
      cleanup();
    }
  });

  it('refuses a holdout that is no command', () => {
    const { workspace, state_dir, cleanup } = places();
    try {
      for (const holdout of ['', '   ', 42]) {
        expect(() =>
          resolve_config({ ...base(workspace), state_dir, holdout } as VolleyConfig, { env: {} }),
        ).toThrow('--holdout (holdout) takes a shell command');
      }
    } finally {
      cleanup();
    }
  });
});

describe('resolve_config: the run state directory', () => {
  it.skipIf(process.getuid?.() === 0)(
    'names the mount when a contained run has nowhere to write its state',
    () => {
      const { workspace, cleanup } = temp_workspace();
      // Unwritable, as the sandbox's read-only root filesystem is.
      const locked = mkdtempSync(join(tmpdir(), 'volley-locked-'));
      chmodSync(locked, 0o500);
      try {
        const env = { VOLLEY_CONTAINED: '1', VOLLEY_AUTH_MODE: 'api_key', XDG_STATE_HOME: locked };
        expect(() => resolve_config(base(workspace), { run_id: 'night-42', env })).toThrow(
          `run state directory not writable: ${join(locked, 'volley', 'night-42')}. ` +
            "Inside the sandbox, mount the run's own host directory there (sandbox_run_args run_state",
        );
        // A run directory that's already there and writable, as a mount is, passes.
        chmodSync(locked, 0o700);
        mkdirSync(join(locked, 'volley', 'night-42'), { recursive: true });
        chmodSync(locked, 0o500);
        chmodSync(join(locked, 'volley'), 0o500);
        expect(resolve_config(base(workspace), { run_id: 'night-42', env }).state_dir).toBe(
          join(locked, 'volley'),
        );
      } finally {
        chmodSync(locked, 0o700);
        if (existsSync(join(locked, 'volley'))) chmodSync(join(locked, 'volley'), 0o700);
        rmSync(locked, { recursive: true, force: true });
        cleanup();
      }
    },
  );
});

describe('expand_at_file', () => {
  it('passes plain strings through', () => {
    expect(expand_at_file('just text', '/tmp')).toBe('just text');
  });

  it('throws config_error for a missing file', () => {
    try {
      expand_at_file('@/nope/missing.md', '/tmp');
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(error_kind(err)).toBe('config_error');
    }
  });
});

describe('load_config_file', () => {
  it('loads a TypeScript config default export', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const path = join(workspace, 'volley.config.ts');
      writeFileSync(
        path,
        `const config = { prompt: 'from file', workspace: '.', criteria: 'ok', max_iterations: 3 };\nexport default config;\n`,
      );
      const loaded = await load_config_file(path);
      expect(loaded.prompt).toBe('from file');
      expect(loaded.max_iterations).toBe(3);
    } finally {
      cleanup();
    }
  });

  it('throws config_error for a missing config file', async () => {
    await expect(load_config_file('/nope/volley.config.ts')).rejects.toMatchObject({
      kind: 'config_error',
    });
  });
});

describe('detect_containment', () => {
  it('recognizes the VOLLEY_CONTAINED marker truthy values only', () => {
    expect(detect_containment({ VOLLEY_CONTAINED: '1' })).toBe(true);
    expect(detect_containment({ VOLLEY_CONTAINED: 'true' })).toBe(true);
    for (const value of ['0', 'false', '', 'yes', undefined]) {
      expect(detect_containment({ VOLLEY_CONTAINED: value })).toBe(false);
    }
    expect(detect_containment({})).toBe(false);
  });
});

describe('unguarded_builder', () => {
  it('holds only outside a container, with neither the flag nor the variable opting out', () => {
    expect(unguarded_builder({}, {})).toBe(true);
    expect(unguarded_builder({ allow_unsandboxed_builder: false }, { VOLLEY_CONTAINED: '0' })).toBe(true);
    expect(unguarded_builder({}, { VOLLEY_CONTAINED: '1' })).toBe(false);
    expect(unguarded_builder({ allow_unsandboxed_builder: true }, {})).toBe(false);
    expect(unguarded_builder({}, { VOLLEY_ALLOW_UNSANDBOXED_BUILDER: 'true' })).toBe(false);
  });
});

describe('package_version', () => {
  it('reports the manifest version, so --version cannot drift from the release', () => {
    const manifest = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    ) as { version: string };
    expect(package_version()).toBe(manifest.version);
    // Guards the fallback: a resolution failure would report `unknown`, not a
    // stale-but-plausible number.
    expect(package_version()).toMatch(/^\d+\.\d+\.\d+/);
  });
});

describe('warn_unsandboxed_builder', () => {
  function capture(config: Parameters<typeof warn_unsandboxed_builder>[0]) {
    const out: string[] = [];
    const renderer = create_renderer({
      mode: 'default',
      show_thinking: true,
      color: false,
      max_cost_usd: null,
      write: (text) => out.push(text),
    });
    warn_unsandboxed_builder(config, renderer);
    return out.join('');
  }

  it('emits one loud warning when an opted-in local builder proceeds', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = resolve_config(
        { ...base(workspace), builder_provider: 'ollama', allow_unsandboxed_builder: true },
        { env: {} },
      );
      const output = capture(config);
      expect(output).toMatch(/unsandboxed/i);
      expect(output.match(/warning:/g)).toHaveLength(1);
    } finally {
      cleanup();
    }
  });

  it('stays silent for the sandboxed default (claude_cli) builder', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = resolve_config(base(workspace), { env: {} });
      expect(capture(config)).toBe('');
    } finally {
      cleanup();
    }
  });
});

describe('warn_flat_ladder', () => {
  function capture(config: Parameters<typeof warn_flat_ladder>[0]) {
    const out: string[] = [];
    const renderer = create_renderer({
      mode: 'default',
      show_thinking: true,
      color: false,
      max_cost_usd: null,
      write: (text) => out.push(text),
    });
    warn_flat_ladder(config, renderer);
    return out.join('');
  }

  it('warns once that ollama and lmstudio ignore effort when a ladder is set', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      for (const provider of ['ollama', 'lmstudio'] as const) {
        const config = resolve_config(
          {
            ...base(workspace),
            builder_provider: provider,
            allow_unsandboxed_builder: true,
            effort_ladder: ['low', 'high'],
          },
          { env: {} },
        );
        const output = capture(config);
        expect(output).toContain(`--effort-ladder low,high: the ${provider} provider ignores effort`);
        expect(output).toContain('the ladder is flat');
        expect(output.match(/warning:/g)).toHaveLength(1);
      }
    } finally {
      cleanup();
    }
  });

  it('warns for an effort-only --ladder, and not once a rung names a model', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const local = (ladder: string) =>
        resolve_config(
          merge_flags(
            { ...base(workspace), builder_provider: 'ollama', allow_unsandboxed_builder: true },
            { ladder },
          ),
          { env: {} },
        );
      const efforts = capture(local('low,high'));
      expect(efforts).toContain('--ladder low,high: the ollama provider ignores effort');
      expect(efforts.match(/warning:/g)).toHaveLength(1);
      expect(capture(local('qwen3:8b,qwen3:32b@high'))).toBe('');
      expect(capture(local('low,qwen3:32b'))).toBe('');
      const own = (ladder: string) =>
        resolve_config(
          merge_flags(
            {
              ...base(workspace),
              builder_provider: 'ollama',
              builder_model: 'qwen3:32b',
              allow_unsandboxed_builder: true,
            },
            { ladder },
          ),
          { env: {} },
        );
      for (const ladder of ['qwen3:32b@low,qwen3:32b@high', 'low,qwen3:32b@high']) {
        expect(capture(own(ladder)), ladder).toContain(`--ladder ${ladder}: the ollama provider ignores effort`);
      }
      expect(capture(own('qwen3:8b@low,high'))).toBe('');
      const claude = resolve_config(merge_flags(base(workspace), { ladder: 'low,high' }), { env: {} });
      expect(capture(claude)).toBe('');
    } finally {
      cleanup();
    }
  });

  it('stays silent with no ladder, and on a builder that takes effort', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const local = resolve_config(
        { ...base(workspace), builder_provider: 'ollama', allow_unsandboxed_builder: true },
        { env: {} },
      );
      expect(capture(local)).toBe('');
      const claude = resolve_config({ ...base(workspace), effort_ladder: ['low', 'high'] }, { env: {} });
      expect(capture(claude)).toBe('');
      const openrouter = resolve_config(
        {
          ...base(workspace),
          builder_provider: 'openrouter',
          allow_unsandboxed_builder: true,
          effort_ladder: ['low', 'high'],
        },
        { env: { OPENROUTER_API_KEY: 'sk-or' } },
      );
      expect(capture(openrouter)).toBe('');
    } finally {
      cleanup();
    }
  });
});

describe('warn_api_key_meter', () => {
  function capture(
    config: Parameters<typeof warn_api_key_meter>[0],
    env: Record<string, string | undefined>,
  ) {
    const out: string[] = [];
    const renderer = create_renderer({
      mode: 'default',
      show_thinking: true,
      color: false,
      max_cost_usd: null,
      write: (text) => out.push(text),
    });
    warn_api_key_meter(config, renderer, env);
    return out.join('');
  }

  it('warns under api_key, the one mode that hands the claude CLI a key', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = resolve_config(base(workspace), { env: {} });
      const env = { VOLLEY_AUTH_MODE: 'api_key', ANTHROPIC_API_KEY: 'sk-ant' };
      expect(capture(config, env)).toContain('bills this run to ANTHROPIC_API_KEY');
    } finally {
      cleanup();
    }
  });

  it('stays silent under auto and oauth, where the CLI gets no key, even with one set', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = resolve_config(base(workspace), { env: {} });
      for (const mode of [undefined, 'auto', 'oauth']) {
        expect(capture(config, { VOLLEY_AUTH_MODE: mode, ANTHROPIC_API_KEY: 'sk-ant' })).toBe('');
      }
    } finally {
      cleanup();
    }
  });

  it('stays silent when no seat runs on the claude CLI', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const config = resolve_config(
        { ...base(workspace), builder_provider: 'ollama', critic_provider: 'ollama', allow_unsandboxed_builder: true },
        { env: {} },
      );
      expect(capture(config, { VOLLEY_AUTH_MODE: 'api_key', ANTHROPIC_API_KEY: 'sk-ant' })).toBe('');
    } finally {
      cleanup();
    }
  });
});

describe('claude_login_hint', () => {
  const lost_login = new provider_auth_error('claude_cli', 'claude CLI reported an auth failure');

  it('points a subscription seat that lost its login at api_key and volley#9', () => {
    for (const mode of [undefined, 'auto', 'oauth']) {
      const hint = claude_login_hint(lost_login, { VOLLEY_AUTH_MODE: mode });
      expect(hint).toContain('VOLLEY_AUTH_MODE=api_key');
      expect(hint).toContain('volley#9');
    }
  });

  it('finds the auth failure under the phase error that wraps it', () => {
    const wrapped = phase_error('builder', 1, lost_login);
    expect(claude_login_hint(wrapped, {})).toContain('volley#9');
  });

  it('says nothing under api_key, for another provider, or for another error', () => {
    expect(claude_login_hint(lost_login, { VOLLEY_AUTH_MODE: 'api_key' })).toBeNull();
    expect(claude_login_hint(new provider_auth_error('openrouter', 'bad key'), {})).toBeNull();
    expect(claude_login_hint(new Error('boom'), {})).toBeNull();
  });
});
