import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { run_in_copy, with_build_copy } from '../../src/build_copy.js';
import { command_env } from '../../src/engine.js';

/** A build root holding one file, a place outside it, and the temporary root
 * copies are made under, each its own real directory. */
function places(): { root: string; outside: string; temp: string; cleanup: () => void } {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'volley-build-copy-')));
  const root = join(base, 'root');
  const outside = join(base, 'outside');
  const temp = join(base, 'temp');
  for (const dir of [root, outside, temp]) mkdirSync(dir);
  writeFileSync(join(root, 'a.txt'), 'original\n');
  return { root, outside, temp, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

const abort = new AbortController().signal;

describe('with_build_copy', () => {
  it('gives a copy whose writes never reach the build, and is gone afterwards', async () => {
    const at = places();
    try {
      let seen = '';
      const outcome = await with_build_copy(
        { build_root: at.root, linked_modules: null, keep_out: [at.outside], temp_root: at.temp },
        async (copy) => {
          expect(copy.root).not.toBe(at.root);
          seen = copy.root;
          expect(readFileSync(join(copy.root, 'a.txt'), 'utf8')).toBe('original\n');
          writeFileSync(join(copy.root, 'a.txt'), 'changed\n');
          writeFileSync(join(copy.root, 'new.txt'), 'new\n');
          return 'done';
        },
      );
      expect(outcome).toEqual({ ok: true, value: 'done' });
      expect(readFileSync(join(at.root, 'a.txt'), 'utf8')).toBe('original\n');
      expect(existsSync(join(at.root, 'new.txt'))).toBe(false);
      expect(existsSync(seen)).toBe(false);
      expect(readdirSync(at.temp)).toEqual([]);
    } finally {
      at.cleanup();
    }
  });

  it('names its private directory by the prefix it is given', async () => {
    const at = places();
    try {
      await with_build_copy(
        { build_root: at.root, linked_modules: null, keep_out: [], temp_root: at.temp, prefix: 'volley-seat-' },
        async () => {
          expect(readdirSync(at.temp)).toEqual([expect.stringMatching(/^volley-seat-/) as string]);
        },
      );
    } finally {
      at.cleanup();
    }
  });

  it('leaves out a link that leads outside the build, and keeps one that stays in', async () => {
    const at = places();
    try {
      writeFileSync(join(at.outside, 'secret.txt'), 'secret\n');
      symlinkSync(join(at.outside, 'secret.txt'), join(at.root, 'out_link'));
      symlinkSync(join(at.root, 'a.txt'), join(at.root, 'in_link'));
      const outcome = await with_build_copy(
        { build_root: at.root, linked_modules: null, keep_out: [], temp_root: at.temp },
        async (copy) => {
          expect(existsSync(join(copy.root, 'out_link'))).toBe(false);
          writeFileSync(join(copy.root, 'in_link'), 'through the link\n');
          return copy.left_out;
        },
      );
      expect(outcome).toEqual({
        ok: true,
        value: [{ path: 'out_link', target: join(at.outside, 'secret.txt') }],
      });
      expect(readFileSync(join(at.root, 'a.txt'), 'utf8')).toBe('original\n');
    } finally {
      at.cleanup();
    }
  });

  it('removes the copy when the body throws, and propagates what it threw', async () => {
    const at = places();
    try {
      await expect(
        with_build_copy({ build_root: at.root, linked_modules: null, keep_out: [], temp_root: at.temp }, () =>
          Promise.reject(new Error('body failed')),
        ),
      ).rejects.toThrow('body failed');
      expect(readdirSync(at.temp)).toEqual([]);
    } finally {
      at.cleanup();
    }
  });

  it('refuses a copy where it must not be, or of a build that is not there, and runs no body', async () => {
    const at = places();
    try {
      let ran = false;
      const body = async (): Promise<void> => {
        ran = true;
      };
      const fenced = await with_build_copy(
        { build_root: at.root, linked_modules: null, keep_out: [at.outside], temp_root: at.outside },
        body,
      );
      expect(fenced).toMatchObject({ ok: false, reason: expect.stringContaining(`would be inside ${at.outside}`) as string });
      expect(readdirSync(at.outside)).toEqual([]);

      const missing = await with_build_copy(
        { build_root: join(at.root, 'missing'), linked_modules: null, keep_out: [], temp_root: at.temp },
        body,
      );
      expect(missing).toMatchObject({ ok: false, reason: expect.stringContaining('could not be made') as string });
      expect(readdirSync(at.temp)).toEqual([]);
      expect(ran).toBe(false);
    } finally {
      at.cleanup();
    }
  });
});

describe('run_in_copy', () => {
  it('runs one command in the given directory with the given environment, and keeps its output', async () => {
    const at = places();
    try {
      const run = await run_in_copy({
        command: 'test "$(pwd -P)" = "$WHERE" && echo out && echo err >&2 && exit 3',
        cwd: at.root,
        env: { ...command_env(process.env), WHERE: at.root },
        abort,
        timeout_ms: 10_000,
      });
      expect(run).toMatchObject({ kind: 'exited', exit_code: 3, stdout: 'out\n', stderr: 'err\n' });
    } finally {
      at.cleanup();
    }
  });

  it('stops a command at its timeout, and reports one that cannot start', async () => {
    const at = places();
    try {
      const slow = await run_in_copy({
        command: 'sleep 5',
        cwd: at.root,
        env: command_env(process.env),
        abort,
        timeout_ms: 100,
      });
      expect(slow.kind).toBe('timed_out');
      expect(slow.duration_ms).toBeLessThan(4000);

      const nowhere = await run_in_copy({
        command: 'true',
        cwd: join(at.root, 'missing'),
        env: command_env(process.env),
        abort,
        timeout_ms: 10_000,
      });
      expect(nowhere).toMatchObject({ kind: 'not_started', error: expect.any(String) as string });
    } finally {
      at.cleanup();
    }
  });

  it("propagates a stop of the run's own signal", async () => {
    const at = places();
    try {
      const stop = new AbortController();
      const running = run_in_copy({
        command: 'sleep 5',
        cwd: at.root,
        env: command_env(process.env),
        abort: stop.signal,
        timeout_ms: 10_000,
      });
      setTimeout(() => stop.abort(), 50);
      await expect(running).rejects.toThrow('aborted');
    } finally {
      at.cleanup();
    }
  });
});
