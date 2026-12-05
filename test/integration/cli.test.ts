/**
 * The CLI as a harness launching volley by argv sees it: spawned under tsx,
 * with `--dry-run` so nothing past config resolution and preflight runs.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EXIT_CONFIG_ERROR, EXIT_SUCCESS } from '../../src/exit_codes.js';
import { temp_git_workspace, temp_workspace } from '../helpers/harness.js';

const CLI = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));

/** The developer's shell, minus anything that would decide an openrouter
 * seat's key or containment for it, plus `env`. */
function child_env(env: Record<string, string>): NodeJS.ProcessEnv {
  const base: NodeJS.ProcessEnv = { ...process.env };
  for (const name of [
    'OPENROUTER_API_KEY',
    'VOLLEY_OPENROUTER_URL',
    'VOLLEY_CONTAINED',
    'VOLLEY_ALLOW_UNSANDBOXED_BUILDER',
  ]) {
    delete base[name];
  }
  return { ...base, ...env };
}

function dry_run(
  extra: string[],
  env: Record<string, string> = {},
): { status: number | null; stderr: string } {
  const { workspace, cleanup } = temp_workspace();
  try {
    const result = spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        CLI,
        '--dry-run',
        '--prompt',
        'p',
        '--criteria',
        'c',
        '--check',
        'none',
        '--workspace',
        workspace,
        ...extra,
      ],
      { encoding: 'utf8', env: child_env(env) },
    );
    return { status: result.status, stderr: result.stderr };
  } finally {
    cleanup();
  }
}

describe('volley --tester / --critic-prefilter (D22 (retire-tester-prefilter))', () => {
  it('refuses each retired flag, whatever its value, naming what replaced it, with exit 5', () => {
    const cases: Array<[string[], string]> = [
      [['--tester', 'on'], '--tester (tester) is retired: the full run, --verify always, writes a failing test'],
      [['--tester', 'off'], '--tester (tester) is retired'],
      [['--critic-prefilter', 'haiku'], '--critic-prefilter (critic_prefilter) is retired: the full run, --verify always, has a verifier'],
      [['--critic-prefilter', 'off'], '--critic-prefilter (critic_prefilter) is retired'],
    ];
    for (const [flag, refusal] of cases) {
      const { status, stderr } = dry_run(flag);
      expect(status, flag.join(' ')).toBe(EXIT_CONFIG_ERROR);
      expect(stderr).toContain(refusal);
    }
  });
});

describe('volley --builder-url / --critic-url', () => {
  it('refuses a URL on the default claude_cli critic as a config error, before any spend', () => {
    const { status, stderr } = dry_run(['--critic-url', 'http://localhost:1']);
    expect(status).toBe(EXIT_CONFIG_ERROR);
    expect(stderr).toContain(
      '--critic-url (critic_url) applies only to a critic on ollama, lmstudio, or openrouter; ' +
        'critic-provider is claude_cli',
    );
  });

  it("sends the builder's preflight probe to its own URL", () => {
    // Port 1 refuses at once, so the probe fails fast and names the seat's URL.
    const { status, stderr } = dry_run([
      '--builder-provider',
      'lmstudio',
      '--builder-url',
      'http://127.0.0.1:1/v1',
      '--allow-unsandboxed-builder',
    ]);
    expect(status).toBe(EXIT_CONFIG_ERROR);
    expect(stderr).toContain('builder model: opus (provider: lmstudio, endpoint: http://127.0.0.1:1/v1)');
    expect(stderr).toContain('builder model endpoint unreachable: http://127.0.0.1:1/v1');
  });
});

describe('the run state root, in a dry run', () => {
  it('names the default root, under the XDG_STATE_HOME the run inherits', () => {
    const { status, stderr } = dry_run([]);
    expect(status).toBe(EXIT_SUCCESS);
    expect(stderr).toContain(`state root: ${join(process.env['XDG_STATE_HOME'] ?? '', 'volley')}`);
  });

  it.skipIf(process.getuid?.() === 0)('refuses a root it cannot write, before any spend', () => {
    const locked = mkdtempSync(join(tmpdir(), 'volley-cli-locked-'));
    chmodSync(locked, 0o500);
    try {
      const { status, stderr } = dry_run(['--state-dir', join(locked, 'runs'), '--run-id', 'r1']);
      expect(status).toBe(EXIT_CONFIG_ERROR);
      expect(stderr).toContain(
        `run state directory not writable: ${join(locked, 'runs', 'r1')}. ` +
          'Point --state-dir at a directory volley can write',
      );
    } finally {
      chmodSync(locked, 0o700);
      rmSync(locked, { recursive: true, force: true });
    }
  });
});

describe('volley --ladder', () => {
  it("names each rung's model and effort in --dry-run, on the builder's seat", () => {
    const { status, stderr } = dry_run(['--builder-model', 'opus', '--ladder', 'haiku@high,sonnet@high,opus']);
    expect(status).toBe(EXIT_SUCCESS);
    expect(stderr).toContain('builder rung 1: haiku@high (model: haiku, effort: high)');
    expect(stderr).toContain('builder rung 2: sonnet@high (model: sonnet, effort: high)');
    expect(stderr).toContain("builder rung 3: opus (model: opus, effort: the provider's; the top rung, repeating)");
  });

  it('names an effort-only ladder the same way from either flag', () => {
    const ladder = dry_run(['--ladder', 'low,high']);
    const effort = dry_run(['--effort-ladder', 'low,high']);
    expect([ladder.status, effort.status]).toEqual([EXIT_SUCCESS, EXIT_SUCCESS]);
    for (const { stderr } of [ladder, effort]) {
      expect(stderr).toContain('builder rung 1: low (model: opus, effort: low)');
      expect(stderr).toContain('builder rung 2: high (model: opus, effort: high; the top rung, repeating)');
    }
  });

  it('refuses both ladders at once as a config error, before any spend', () => {
    const { status, stderr } = dry_run(['--ladder', 'haiku,opus', '--effort-ladder', 'low,high']);
    expect(status).toBe(EXIT_CONFIG_ERROR);
    expect(stderr).toContain('set one ladder, not both');
  });

  it("refuses a base config's model ladder under volley matrix, which sweeps the model, before any seat", () => {
    const { workspace, cleanup } = temp_git_workspace();
    try {
      const config_path = join(workspace, 'volley.config.mjs');
      const config = (ladder: string[]) =>
        writeFileSync(
          config_path,
          `export default ${JSON.stringify({ prompt: 'p', workspace, criteria: 'c', check: 'none', ladder })};\n`,
        );
      config(['low', 'sonnet@high']);
      const result = spawnSync(
        process.execPath,
        ['--import', 'tsx', CLI, 'matrix', '--config', config_path, '--builders', 'a,b', '--critics', 'c'],
        { encoding: 'utf8', env: child_env({}) },
      );
      expect(result.status).toBe(EXIT_CONFIG_ERROR);
      expect(result.stderr).toContain(
        `volley matrix sweeps the builder's model with --builders, but the base config's ladder (ladder) ` +
          'rung "sonnet@high" names a model',
      );
      expect(existsSync(join(workspace, '.volley-matrix'))).toBe(false);
    } finally {
      cleanup();
    }
  });
});

describe('volley --run-id', () => {
  it("names the run by the caller's id", () => {
    const { status, stderr } = dry_run(['--run-id', 'night-42']);
    expect(status).toBe(EXIT_SUCCESS);
    expect(stderr).toContain('dry run: config valid (run night-42)');
  });

  it('mints a fresh UUID when no id is given', () => {
    const { status, stderr } = dry_run([]);
    expect(status).toBe(EXIT_SUCCESS);
    expect(stderr).toMatch(/dry run: config valid \(run [0-9a-f-]{36}\)/);
  });

  it('refuses an id a branch name cannot carry, as a config error', () => {
    const { status, stderr } = dry_run(['--run-id', '../escape']);
    expect(status).toBe(EXIT_CONFIG_ERROR);
    expect(stderr).toContain('--run-id must be letters, digits');
  });

  it('refuses a bare-number id rather than run under the number cac read', () => {
    const { status, stderr } = dry_run(['--run-id', '0042']);
    expect(status).toBe(EXIT_CONFIG_ERROR);
    expect(stderr).toContain('--run-id must not be a bare number (read as 42)');
  });
});

describe('volley --builder-provider openrouter / --critic-provider openrouter', () => {
  const KEYED = { OPENROUTER_API_KEY: 'sk-or-test' };
  const BOTH_SEATS = ['--builder-provider', 'openrouter', '--critic-provider', 'openrouter'];

  it('exits 5 naming OPENROUTER_API_KEY when it is unset, before any work', () => {
    for (const seats of [
      [...BOTH_SEATS, '--allow-unsandboxed-builder'],
      ['--critic-provider', 'openrouter'],
    ]) {
      const { status, stderr } = dry_run(seats);
      expect(status).toBe(EXIT_CONFIG_ERROR);
      expect(stderr).toContain('OPENROUTER_API_KEY is not set');
    }
  });

  it('refuses an uncontained openrouter builder without --allow-unsandboxed-builder', () => {
    const { status, stderr } = dry_run(BOTH_SEATS, KEYED);
    expect(status).toBe(EXIT_CONFIG_ERROR);
    expect(stderr).toContain("builder-provider 'openrouter' runs volley's tool loop with a real bash");
    expect(stderr).toContain('refused unless contained');
  });

  it("probes each seat's endpoint in --dry-run, naming the one that is down", () => {
    // Port 1 refuses at once, so the probe fails fast and names the seat's URL.
    const { status, stderr } = dry_run(
      [
        ...BOTH_SEATS,
        '--builder-model',
        'vendor/builder',
        '--builder-url',
        'http://127.0.0.1:1/api/v1/',
        '--allow-unsandboxed-builder',
      ],
      KEYED,
    );
    expect(status).toBe(EXIT_CONFIG_ERROR);
    expect(stderr).toContain(
      'builder model: vendor/builder (provider: openrouter, endpoint: http://127.0.0.1:1/api/v1)',
    );
    expect(stderr).toContain('critic model: opus (provider: openrouter, endpoint: https://openrouter.ai/api/v1)');
    expect(stderr).toContain('builder model endpoint unreachable: http://127.0.0.1:1/api/v1');
  });
});

describe('volley --help', () => {
  const help = spawnSync(process.execPath, ['--import', 'tsx', CLI, '--help'], {
    encoding: 'utf8',
  }).stdout;

  it('lists openrouter for both seats', () => {
    expect(help).toMatch(/--builder-provider <name> +claude_cli \| ollama \| lmstudio \| openrouter/);
    expect(help).toMatch(/--critic-provider <name> +claude_cli \| ollama \| lmstudio \| openrouter/);
    expect(help).toMatch(/--builder-url <url> +.*VOLLEY_OPENROUTER_URL/);
    expect(help).toMatch(/--critic-url <url> +.*VOLLEY_OPENROUTER_URL/);
  });

  it('lists the run command\'s options in the order they have always had, seat options included', () => {
    const options = [...help.matchAll(/^ {2}(?:-\w, )?(--[\w-]+)/gm)].map((match) => match[1]);
    expect(options).toEqual([
      '--prompt',
      '--workspace',
      '--criteria',
      '--items',
      '--check',
      '--holdout',
      '--builder-model',
      '--builder-provider',
      '--builder-url',
      '--builder-max-steps',
      '--builder-max-tool-calls',
      '--builder-max-output-tokens',
      '--builder-trim-history',
      '--effort-ladder',
      '--ladder',
      '--allow-unsandboxed-builder',
      '--critic-model',
      '--critic-provider',
      '--critic-url',
      '--critic-effort',
      '--builder-permission-mode',
      '--critic',
      '--tester',
      '--tester-model',
      '--verify',
      '--verify-provider',
      '--verify-url',
      '--verify-model',
      '--contract-model',
      '--verifier-model',
      '--review-model',
      '--verifier-allow-host',
      '--hidden-share',
      '--seed-gate',
      '--critic-prefilter',
      '--lean-seats',
      '--probe',
      '--lean',
      '--pin',
      '--steps',
      '--spec',
      '--max-iterations',
      '--max-cost-usd',
      '--git',
      '--worktree',
      '--discard-worktree',
      '--gate-paths',
      '--fail-on-gate-edit',
      '--sandbox-image',
      '--state-dir',
      '--run-id',
      '--dry-run',
      '--config',
      '--json',
      '--verbose',
      '--quiet',
      '--no-thinking',
      '--protocol',
      '--help',
      '--version',
    ]);
  });
});
