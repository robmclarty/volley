/**
 * Shared integration-test scaffolding: temp workspaces, a silent renderer,
 * a ResolvedConfig factory, and an ACP session.
 */
import { mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { AcpMode, AcpSession } from 'fascicle/acp';
import { afterEach, beforeEach, vi } from 'vitest';
import { DEFAULT_GATE_PATTERNS } from '../../src/changes.js';
import { HOST_RUN_VARS } from '../../src/engine.js';
import { create_renderer } from '../../src/render/renderer.js';
import type { Renderer } from '../../src/render/renderer.js';
import type { ResolvedConfig } from '../../src/types.js';

export function temp_workspace(): { workspace: string; cleanup: () => void } {
  const workspace = mkdtempSync(join(tmpdir(), 'volley-test-'));
  return {
    workspace,
    cleanup: () => {
      rmSync(workspace, { recursive: true, force: true });
    },
  };
}

/** A temp workspace that is a git repo with one commit (so `HEAD` resolves),
 * for exercising the worktree lifecycle. Cleanup also removes the sibling
 * `.worktree` directory the worktree module checks out alongside it. */
export function temp_git_workspace(): { workspace: string; cleanup: () => void } {
  const { workspace, cleanup } = temp_workspace();
  const git = (args: string[]): void => {
    const r = spawnSync('git', args, { cwd: workspace, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  };
  git(['init', '-q']);
  git(['config', 'user.email', 'test@volley.local']);
  git(['config', 'user.name', 'Volley Test']);
  git(['commit', '-q', '--allow-empty', '-m', 'root']);
  return {
    workspace,
    cleanup: () => {
      // Sweep the sibling worktree and any rotated-aside `.worktree.bak.*`.
      const parent = dirname(workspace);
      const prefix = `${basename(workspace)}.worktree`;
      for (const entry of readdirSync(parent)) {
        if (entry.startsWith(prefix)) rmSync(join(parent, entry), { recursive: true, force: true });
      }
      cleanup();
    },
  };
}

export function silent_renderer(): Renderer {
  return create_renderer({
    mode: 'json',
    show_thinking: false,
    color: false,
    max_cost_usd: null,
    write: () => {},
  });
}

export function test_config(overrides: Partial<ResolvedConfig> & { workspace: string }): ResolvedConfig {
  return {
    version: 2,
    run_id: 'test-run-id',
    started_at: new Date().toISOString(),
    mode: 'run',
    prompt: 'write the file',
    criteria: 'the file exists',
    check: 'none',
    check_resolved: 'none',
    builder_model: 'opus',
    builder_provider: 'claude_cli',
    builder_url: null,
    builder_max_steps: 50,
    builder_max_tool_calls: 1,
    builder_max_output_tokens: null,
    builder_trim_history: null,
    effort_ladder: null,
    allow_unsandboxed_builder: false,
    critic_model: 'opus',
    critic_provider: 'claude_cli',
    critic_url: null,
    critic_effort: null,
    tester_model: null,
    builder_permission_mode: 'acceptEdits',
    critic_preset: 'reviewer',
    critic_prompt_path: null,
    max_iterations: 10,
    max_cost_usd: null,
    git_checkpoints: false,
    worktree: false,
    discard_worktree: false,
    gate_paths: DEFAULT_GATE_PATTERNS,
    fail_on_gate_edit: false,
    ladder: null,
    lean_seats: false,
    probe: false,
    lean: false,
    pin: false,
    spec: false,
    steps: false,
    holdout: null,
    sandbox_image: 'volley-sandbox:latest',
    state_dir: null,
    verbose: false,
    quiet: false,
    json: true,
    show_thinking: false,
    ...overrides,
  };
}

export function write_file(workspace: string, name: string, content: string): void {
  writeFileSync(join(workspace, name), content);
}

/** An ACP session as `serve_acp` makes one for `session/new`: `roots` is
 * `cwd`, then each additional directory, as real paths. Its approver refuses
 * every call. */
export function acp_session(
  cwd: string,
  additional: string[] = [],
  mode: AcpMode = 'manual',
): AcpSession {
  return {
    id: 'session-1',
    cwd,
    additional_directories: additional,
    roots: [cwd, ...additional].map((dir) => realpathSync(dir)),
    client_capabilities: {},
    mode: () => mode,
    model: () => undefined,
    mcp_tools: [],
    approve: () => false,
  };
}

/**
 * For a file whose tests hold a seat call's exact shape: a run nobody hosts.
 * A host that runs this suite as its gate marks its processes
 * (`RUNCITER_RUN_ID`, `HOST_RUN_VARS`), and a seat's call hands the mark on,
 * so those tests would see one more variable there. An empty mark is no mark.
 * Call it at the top of the file; a test of the mark sets one of its own.
 */
export function without_host(): void {
  beforeEach(() => {
    for (const name of HOST_RUN_VARS) vi.stubEnv(name, '');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });
}
