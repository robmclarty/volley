/**
 * The environment volley's own git calls run in: a program a repository's
 * config or hooks name is not run, whatever a builder left there.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { git_env } from '../../src/engine.js';

describe('git_env', () => {
  it('turns fsmonitor and hooks off for the call, after any settings the caller already gave', () => {
    expect(git_env({ PATH: '/bin' })).toEqual({
      PATH: '/bin',
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: 'core.fsmonitor',
      GIT_CONFIG_VALUE_0: 'false',
      GIT_CONFIG_KEY_1: 'core.hooksPath',
      GIT_CONFIG_VALUE_1: '/dev/null',
    });
    const given = git_env({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_0: 'x' });
    expect(given['GIT_CONFIG_COUNT']).toBe('3');
    expect(given['GIT_CONFIG_KEY_0']).toBe('user.name');
    expect(given['GIT_CONFIG_KEY_1']).toBe('core.fsmonitor');
    expect(given['GIT_CONFIG_KEY_2']).toBe('core.hooksPath');
  });

  it("keeps a seat's key out, as command_env does", () => {
    expect(git_env({ OPENROUTER_API_KEY: 'k', ANTHROPIC_API_KEY: 'k', HOME: '/h' })['OPENROUTER_API_KEY']).toBeUndefined();
  });
});

describe('git in a repository a builder wrote to', () => {
  let repo: string;
  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'volley-git-env-'));
    execFileSync('git', ['init', '-q', repo]);
    writeFileSync(join(repo, 'a.txt'), 'a\n');
    // What a builder could leave: a config that names a program, and a hook.
    appendFileSync(join(repo, '.git', 'config'), `[core]\n\tfsmonitor = "touch ${join(repo, 'ran-fsmonitor')}; false"\n`);
    const hook = join(repo, '.git', 'hooks', 'post-commit');
    writeFileSync(hook, `#!/bin/sh\ntouch ${join(repo, 'ran-hook')}\n`);
    chmodSync(hook, 0o755);
  });
  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  const identity = ['-c', 'user.name=t', '-c', 'user.email=t@example.com'];

  it('runs neither under git_env', () => {
    const env = git_env(process.env);
    expect(spawnSync('git', ['status', '--porcelain'], { cwd: repo, env }).status).toBe(0);
    expect(spawnSync('git', ['add', '-A'], { cwd: repo, env }).status).toBe(0);
    expect(spawnSync('git', [...identity, 'commit', '-q', '-m', 'm', '--no-verify'], { cwd: repo, env }).status).toBe(0);
    expect(existsSync(join(repo, 'ran-fsmonitor'))).toBe(false);
    expect(existsSync(join(repo, 'ran-hook'))).toBe(false);
  });

  it('would run both without it, --no-verify and all', () => {
    spawnSync('git', ['status', '--porcelain'], { cwd: repo });
    spawnSync('git', ['add', 'a.txt'], { cwd: repo });
    spawnSync('git', [...identity, 'commit', '-q', '-m', 'm', '--no-verify'], { cwd: repo });
    expect(existsSync(join(repo, 'ran-fsmonitor')) || existsSync(join(repo, 'ran-hook'))).toBe(true);
  });
});
