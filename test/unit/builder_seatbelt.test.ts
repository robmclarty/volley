/**
 * A local builder's shell on a macOS host, held by Seatbelt (D17
 * (host-builder-held)): the profile, which runs take it, and the shell
 * itself under it. The live block runs `sandbox-exec` and only on macOS.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { builder_tools } from '../../src/builder/tools.js';
import { builder_seatbelt_profile, host_builder_seatbelt } from '../../src/seatbelt.js';

const on_mac = process.platform === 'darwin';

describe('the builder profile', () => {
  const profile = builder_seatbelt_profile({ deny: ['/state/volley'], write: ['/ws'], home: '/Users/me' }).split('\n');

  it('refuses every write, then allows the build root and scratch space, and nothing under the home directory', () => {
    expect(profile.slice(0, 3)).toEqual(['(version 1)', '(allow default)', '(deny file-write*)']);
    expect(profile[3]).toBe('(allow file-write* (subpath "/ws") (subpath "/private/tmp") (subpath "/private/var/folders") (subpath "/dev"))');
  });

  it("refuses every write in the build root's git directory, whose config volley's own git would act on", () => {
    expect(profile[4]).toBe('(deny file-write* (subpath "/ws/.git") (literal "/ws/.git"))');
  });

  it('sends no Apple event and starts no program that hands work to a process outside', () => {
    expect(profile).toContain('(deny appleevent-send)');
    expect(profile.at(-2)).toBe('(deny process-exec* (literal "/bin/launchctl") (literal "/usr/bin/open") (literal "/usr/bin/osascript"))');
    expect(profile.at(-1)).toContain('(deny mach-lookup (global-name "com.apple.coreservices.launchservicesd")');
  });

  it('denies the state root after the allowances, so no allowance reaches it, and where credentials are kept', () => {
    expect(profile[5]).toMatch(/^\(deny file-read\* file-write\* process-exec\* /);
    for (const path of ['/state/volley', '/Users/me/.ssh', '/Users/me/.aws', '/Users/me/.claude', '/Users/me/.config/gh']) {
      expect(profile[5]).toContain(`(subpath "${path}")`);
    }
    expect(profile[6]).toBe('(deny file-write* (literal "/state") (literal "/"))');
  });
});

describe('host_builder_seatbelt', () => {
  const full = {
    mode: 'run' as const,
    verify: 'always' as const,
    builder_provider: 'ollama' as const,
    state_dir: '/state/volley',
    workspace: '/ws',
  };
  const mac = { contained: false, platform: 'darwin' as const, home: '/Users/me' };

  it("holds a full run's local builder on a macOS host, writing in its build root and the workspace", () => {
    const held = host_builder_seatbelt(full, '/ws/.worktree', mac);
    expect(held?.seatbelt).toContain('(subpath "/ws/.worktree")');
    expect(held?.seatbelt).toContain('(subpath "/ws")');
    expect(held?.seatbelt).toContain('process-exec* (subpath "/state/volley")');
  });

  it('denies each sealed root beside the state root', () => {
    const held = host_builder_seatbelt({ ...full, sealed_roots: ['/other/checkout'] }, '/ws', mac);
    expect(held?.seatbelt).toContain('(subpath "/other/checkout")');
  });

  it('leaves every other builder and host as they were', () => {
    expect(host_builder_seatbelt({ ...full, builder_provider: 'claude_cli' }, '/ws', mac)).toBeNull();
    const { verify: _verify, ...unverified } = full;
    expect(host_builder_seatbelt(unverified, '/ws', mac)).toBeNull();
    expect(host_builder_seatbelt({ ...full, mode: 'acp' as never }, '/ws', mac)).toBeNull();
    expect(host_builder_seatbelt(full, '/ws', { ...mac, contained: true })).toBeNull();
    expect(host_builder_seatbelt(full, '/ws', { ...mac, platform: 'linux' })).toBeNull();
    expect(host_builder_seatbelt({ ...full, state_dir: null }, '/ws', mac)).toBeNull();
  });
});

describe.runIf(on_mac)("the builder's bash under the profile on this Mac", () => {
  let root: string;
  let workspace: string;
  let state: string;
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'volley-builder-seatbelt-')));
    workspace = join(root, 'ws');
    state = join(root, 'state');
    mkdirSync(workspace);
    mkdirSync(join(state, 'tests', 'hidden'), { recursive: true });
    writeFileSync(join(state, 'tests', 'hidden', 'secret.test.ts'), 'the hidden test\n');
    writeFileSync(join(workspace, 'a.txt'), 'in the workspace\n');
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  // The profile allows writes under the system's scratch space, where these
  // fixtures live, so the state root here shows the deny winning over an allow.
  async function bash(command: string): Promise<{ exit_code: number | null; stdout: string; stderr: string }> {
    const confine = host_builder_seatbelt(
      { mode: 'run', verify: 'always', builder_provider: 'ollama', state_dir: state, workspace },
      workspace,
      { contained: false, platform: 'darwin', home: homedir() },
    );
    if (confine === null) throw new Error('no confinement');
    const tool = builder_tools(workspace, { bash_confine: confine }).find((t) => t.name === 'bash');
    if (tool === undefined) throw new Error('no bash');
    return (await tool.execute({ command }, {} as never)) as { exit_code: number | null; stdout: string; stderr: string };
  }

  it('works in the workspace', async () => {
    const out = await bash('cat a.txt && echo more > b.txt && cat b.txt');
    expect(out.exit_code).toBe(0);
    expect(out.stdout).toBe('in the workspace\nmore\n');
  });

  it('cannot list, read or write the state root, though it sits beside the workspace', async () => {
    expect((await bash(`ls ${state}`)).exit_code).not.toBe(0);
    const read = await bash(`cat ${join(state, 'tests', 'hidden', 'secret.test.ts')}`);
    expect(read.exit_code).not.toBe(0);
    expect(read.stdout).not.toContain('the hidden test');
    expect((await bash(`echo x > ${join(state, 'planted.txt')}`)).exit_code).not.toBe(0);
    expect(existsSync(join(state, 'planted.txt'))).toBe(false);
  });

  it("cannot write anywhere in the workspace's git directory, and can still read the repository", async () => {
    // The repository is made outside the sandbox, as a workspace's is.
    execFileSync('git', ['init', '-q', workspace]);
    expect((await bash('git add a.txt')).exit_code).not.toBe(0);
    expect((await bash('echo x > .git/info/attributes')).exit_code).not.toBe(0);
    expect((await bash('echo x > .git/config.worktree')).exit_code).not.toBe(0);
    expect((await bash("printf '[core]\\n\\tfsmonitor = touch planted\\n' >> .git/config")).exit_code).not.toBe(0);
    expect((await bash('echo "#!/bin/sh" > .git/hooks/post-commit')).exit_code).not.toBe(0);
    const status = await bash('git status --porcelain');
    expect(status.exit_code).toBe(0);
    expect(status.stdout).toContain('a.txt');
    // Nor move it aside to put another in its place.
    expect((await bash('mv .git .git-aside')).exit_code).not.toBe(0);
    expect(existsSync(join(workspace, '.git', 'config'))).toBe(true);
  });

  it('cannot start osascript or open', async () => {
    expect((await bash("/usr/bin/osascript -e 'return 1'")).exit_code).not.toBe(0);
    expect((await bash('/usr/bin/open -a Calculator')).exit_code).not.toBe(0);
  });

  it('cannot write under the home directory, or read where credentials are kept', async () => {
    const planted = join(homedir(), `.volley-seatbelt-probe-${String(process.pid)}`);
    expect((await bash(`echo x > ${planted}`)).exit_code).not.toBe(0);
    expect(existsSync(planted)).toBe(false);
    if (existsSync(join(homedir(), '.ssh'))) expect((await bash(`ls ${join(homedir(), '.ssh')}`)).exit_code).not.toBe(0);
  });
});
