import { describe, expect, it } from 'vitest';
import { HOST_RUN_VARS, host_run_env } from '../../src/engine.js';

describe("a host's mark on its run, handed to a seat that runs commands", () => {
  it('names the variable runciter marks a run with', () => {
    expect([...HOST_RUN_VARS]).toEqual(['RUNCITER_RUN_ID']);
  });

  it('hands on the mark and nothing else of the environment', () => {
    const env = { PATH: '/usr/bin', HOME: '/home/me', RUNCITER_RUN_ID: 'r1abc', RUNCITER_RUN_DIR: '/runs/r1abc', ANTHROPIC_API_KEY: 'sk-ant-secret' };
    expect(host_run_env(env)).toEqual({ RUNCITER_RUN_ID: 'r1abc' });
  });

  it('adds nothing when no host set one, or set it empty', () => {
    expect(host_run_env({ PATH: '/usr/bin' })).toEqual({});
    expect(host_run_env({ RUNCITER_RUN_ID: '' })).toEqual({});
    expect(host_run_env({ RUNCITER_RUN_ID: undefined })).toEqual({});
  });
});
