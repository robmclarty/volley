import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Tool } from 'fascicle';
import { builder_tools } from '../../src/builder/tools.js';
import { exit_code_for_error } from '../../src/exit_codes.js';
import {
  builder_confinement,
  landlock_argv,
  landlock_launcher,
  probe_landlock,
  refuse_without_landlock,
} from '../../src/landlock.js';
import { temp_workspace } from '../helpers/harness.js';

function thrown(run: () => unknown): unknown {
  try {
    run();
  } catch (err) {
    return err;
  }
  throw new Error('expected a throw');
}

function bash_of(tools: Tool[]): Tool {
  const bash = tools.find((tool) => tool.name === 'bash');
  if (bash === undefined) throw new Error('no bash tool');
  return bash;
}

describe('the Landlock launch', () => {
  it('starts the command in /bin/sh under the launcher, python isolated, each denied path named', () => {
    expect(landlock_argv('/opt/volley/src/landlock_launch.py', ['/state/volley'], 'pnpm test')).toEqual({
      file: 'python3',
      args: ['-I', '/opt/volley/src/landlock_launch.py', '--deny', '/state/volley', '--', '/bin/sh', '-c', 'pnpm test'],
    });
    expect(landlock_argv('/l.py', ['/a', '/b'], 'true').args).toEqual([
      '-I',
      '/l.py',
      '--deny',
      '/a',
      '--deny',
      '/b',
      '--',
      '/bin/sh',
      '-c',
      'true',
    ]);
  });

  it('refuses a launch with nothing to deny', () => {
    expect(exit_code_for_error(thrown(() => landlock_argv('/l.py', [], 'true')))).toBe(5);
  });

  it('finds the launcher in the package source', () => {
    expect(landlock_launcher()).toMatch(/\/src\/landlock_launch\.py$/);
  });
});

describe('the startup refusal', () => {
  it("passes a kernel with Landlock and refuses one without, by name, with exit 5", () => {
    expect(refuse_without_landlock({ ok: true, abi: 6 })).toBe(6);
    const err = thrown(() => refuse_without_landlock({ ok: false, reason: 'no Landlock in this kernel (errno 38)' }));
    expect(exit_code_for_error(err)).toBe(5);
    expect(err instanceof Error ? err.message : '').toMatch(/needs Landlock.*no Landlock in this kernel \(errno 38\)/);
  });

  it('reads no Landlock off Linux, where the syscall numbers mean something else', () => {
    const probe = probe_landlock();
    if (process.platform === 'linux') return;
    expect(probe.ok).toBe(false);
  });
});

describe("the builder's confinement", () => {
  const contained = { VOLLEY_CONTAINED: '1' };
  const full = { mode: 'run' as const, verify: 'always' as const, state_dir: '/state/volley' };

  it('confines only a contained full run, with the state root denied', () => {
    expect(builder_confinement(full, contained)).toEqual({
      launcher: landlock_launcher(),
      deny: ['/state/volley'],
    });
    expect(builder_confinement(full, {})).toBeNull();
    const { verify: _verify, ...today } = full;
    expect(builder_confinement(today, contained)).toBeNull();
    expect(builder_confinement({ ...full, mode: 'verify' }, contained)).toBeNull();
  });

  it('refuses a contained full run with no state root', () => {
    expect(exit_code_for_error(thrown(() => builder_confinement({ ...full, state_dir: null }, contained)))).toBe(5);
  });
});

describe('the bash tool under a launcher', () => {
  it('starts every command through the launcher, and without one as a shell does', async () => {
    const { workspace, cleanup } = temp_workspace();
    const bin = mkdtempSync(join(tmpdir(), 'volley-landlock-fake-'));
    try {
      // A stand-in launcher: says what it was handed, then runs the command.
      const launcher = join(bin, 'fake_launch.py');
      writeFileSync(
        launcher,
        [
          'import os, sys',
          'args = sys.argv[1:]',
          'sep = args.index("--")',
          'print("launched with " + " ".join(args[:sep]), flush=True)',
          'os.execvp(args[sep + 1], args[sep + 1:])',
        ].join('\n'),
      );
      chmodSync(launcher, 0o644);
      const confined = bash_of(builder_tools(workspace, { bash_confine: { launcher, deny: ['/state/volley'] } }));
      const out = (await confined.execute({ command: 'echo "$0" ran; exit 3' }, {} as never)) as {
        exit_code: number;
        stdout: string;
      };
      expect(out.stdout).toBe('launched with --deny /state/volley\n/bin/sh ran\n');
      expect(out.exit_code).toBe(3);
      const plain = bash_of(builder_tools(workspace));
      const today = (await plain.execute({ command: 'echo ran; exit 3' }, {} as never)) as {
        exit_code: number;
        stdout: string;
      };
      expect(today).toMatchObject({ exit_code: 3, stdout: 'ran\n' });
    } finally {
      rmSync(bin, { recursive: true, force: true });
      cleanup();
    }
  });
});
