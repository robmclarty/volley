import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { look_for_strays, RUN_MARK_VAR, run_mark, sweep_strays } from '../../src/strays.js';

/** Whether this machine can be asked which processes carry a mark. Under a
 * Seatbelt sandbox on macOS `ps` can't be started, and then the sweep stops
 * nothing: the tests that need a real look are skipped there, as the sweep
 * itself is. */
const can_look = await look_for_strays(`${RUN_MARK_VAR}=probe-${randomUUID()}`).then(
  () => true,
  () => false,
);

const started: ChildProcess[] = [];

afterEach(() => {
  for (const child of started.splice(0)) {
    try {
      if (child.pid !== undefined) process.kill(child.pid, 'SIGKILL');
    } catch {
      // Already gone, which is what most of these tests are for.
    }
  }
});

/** A process in a group of its own, as a browser a test runner launches is,
 * that does nothing until it is stopped. */
function idle(env: Record<string, string>, args: string[] = []): ChildProcess {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', ...args], {
    env: { PATH: process.env['PATH'] ?? '', ...env },
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  started.push(child);
  return child;
}

/** One that ignores SIGTERM, and says so on stdout once it is ready to. */
async function stubborn(env: Record<string, string>): Promise<ChildProcess> {
  const child = spawn(
    process.execPath,
    ['-e', "process.on('SIGTERM', () => {}); process.stdout.write('ready'); setInterval(() => {}, 1000)"],
    { env: { PATH: process.env['PATH'] ?? '', ...env }, detached: true, stdio: ['ignore', 'pipe', 'ignore'] },
  );
  started.push(child);
  await new Promise<void>((ready) => child.stdout?.once('data', () => ready()));
  child.stdout?.destroy();
  child.unref();
  return child;
}

function alive(child: ChildProcess): boolean {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return false;
  try {
    process.kill(child.pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until_gone(child: ChildProcess, timeout_ms = 5000): Promise<boolean> {
  const deadline = Date.now() + timeout_ms;
  while (alive(child) && Date.now() < deadline) await new Promise((tick) => setTimeout(tick, 25));
  return !alive(child);
}

describe.skipIf(!can_look)("what a run's seats left running, with real processes", () => {
  it("stops a process that carries the run's mark, and nothing that carries another run's or only names it", async () => {
    const run_id = `strays-${randomUUID()}`;
    const stray = idle({ [RUN_MARK_VAR]: run_mark(run_id) });
    const other_run = idle({ [RUN_MARK_VAR]: run_mark(`${run_id}-other`) });
    // Another volley process working under the same run id (a resume, say) marks with its own nonce.
    const other_volley = idle({ [RUN_MARK_VAR]: `${run_id}.0123456789abcdef` });
    const names_it = idle({}, [`${RUN_MARK_VAR}=${run_mark(run_id)}`]);

    const report = await sweep_strays(run_id, { grace_ms: 200 });

    expect(report.cannot_look).toBeUndefined();
    expect(report.stopped.map((carrier) => carrier.pid)).toEqual([stray.pid]);
    expect(await until_gone(stray)).toBe(true);
    expect(alive(other_run)).toBe(true);
    expect(alive(other_volley)).toBe(true);
    expect(alive(names_it)).toBe(true);
  });

  it('kills one that ignores the request to stop, after the grace', async () => {
    const run_id = `strays-${randomUUID()}`;
    const stray = await stubborn({ [RUN_MARK_VAR]: run_mark(run_id) });

    const report = await sweep_strays(run_id, { grace_ms: 200 });

    expect(report.stopped.map((carrier) => carrier.pid)).toEqual([stray.pid]);
    expect(report.killed.map((carrier) => carrier.pid)).toEqual([stray.pid]);
    expect(await until_gone(stray)).toBe(true);
  });

  it('finds nothing, and signals nothing, for a run that left nothing', async () => {
    const bystander = idle({});
    expect(await sweep_strays(`strays-${randomUUID()}`, { grace_ms: 1 })).toEqual({ stopped: [], killed: [] });
    expect(alive(bystander)).toBe(true);
  });
});
