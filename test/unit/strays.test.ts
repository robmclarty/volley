import { describe, expect, it } from 'vitest';
import {
  carriers_among,
  carries_in_environment,
  environ_holds,
  holds_token,
  parse_proc_status,
  parse_ps_by_pid,
  parse_ps_environment,
  RUN_MARK_VAR,
  run_mark,
  run_mark_env,
  strays_among,
  sweep_line,
  sweep_strays,
} from '../../src/strays.js';
import type { Carrier, StrayLook, StrayProbe } from '../../src/strays.js';

/** What a sweep of `run-1` by this process looks for. */
const TOKEN = `${RUN_MARK_VAR}=${run_mark('run-1')}`;

describe("the run's mark", () => {
  it("is one variable holding the run id and this process's own nonce", () => {
    expect(run_mark('run-1')).toMatch(/^run-1\.[0-9a-f]{16}$/);
    // The same for every call in a process, and another run's is another mark.
    expect(run_mark('run-1')).toBe(run_mark('run-1'));
    expect(run_mark('run-2')).not.toBe(run_mark('run-1'));
    expect(run_mark_env('run-1')).toEqual({ VOLLEY_RUN_ID: run_mark('run-1') });
  });
});

describe("reading ps's list of every process with its environment", () => {
  it('takes a pid, a parent, a user and the rest of the line, and skips what does not fit', () => {
    const out = [
      '    1     0     0 /sbin/launchd',
      '  501     1   501 /usr/local/bin/node server.js PATH=/usr/bin VOLLEY_RUN_ID=run-1',
      '  777   501   501',
      'garbage',
      '',
    ].join('\n');
    expect(parse_ps_environment(out)).toEqual([
      { pid: 1, ppid: 0, ruid: 0, text: '/sbin/launchd' },
      { pid: 501, ppid: 1, ruid: 501, text: '/usr/local/bin/node server.js PATH=/usr/bin VOLLEY_RUN_ID=run-1' },
      { pid: 777, ppid: 501, ruid: 501, text: '' },
    ]);
  });

  it('matches the token whole, never an id another id begins with', () => {
    expect(holds_token(`node x ${TOKEN}`, TOKEN)).toBe(true);
    expect(holds_token(`${TOKEN} node x`, TOKEN)).toBe(true);
    expect(holds_token(`node x ${TOKEN}0`, TOKEN)).toBe(false);
    expect(holds_token(`node x OTHER_${TOKEN}`, TOKEN)).toBe(false);
    expect(holds_token(`node x ${TOKEN}0 ${TOKEN} y`, TOKEN)).toBe(true);
    expect(holds_token('node x', TOKEN)).toBe(false);
  });

  it('reads one column by pid', () => {
    expect(parse_ps_by_pid('  501 node server.js  \n  502 chrome\nnope\n')).toEqual(
      new Map([
        [501, 'node server.js'],
        [502, 'chrome'],
      ]),
    );
  });

  it('tells the id in the environment from the id as an argument', () => {
    // In the environment: after the whole command line.
    expect(carries_in_environment(`node server.js PATH=/usr/bin ${TOKEN}`, 'node server.js', TOKEN)).toBe(true);
    // An argument only: somebody looking for strays.
    expect(carries_in_environment(`grep ${TOKEN} PATH=/usr/bin`, `grep ${TOKEN}`, TOKEN)).toBe(false);
    // Both.
    expect(carries_in_environment(`grep ${TOKEN} ${TOKEN}`, `grep ${TOKEN}`, TOKEN)).toBe(true);
    // The command line no longer begins the line: it exec'd in between, and nothing is proved.
    expect(carries_in_environment(`node server.js ${TOKEN}`, 'python app.py', TOKEN)).toBe(false);
    // The command line is a prefix of a longer word, not the command line itself.
    expect(carries_in_environment(`node server.jsx ${TOKEN}`, 'node server.js', TOKEN)).toBe(false);
  });

  it('cannot tell the mark from the same text inside another variable, a limit of ps', () => {
    // ps prints the environment with only spaces between its variables. The mark holds
    // this process's nonce, so a value like this one is a copy made on purpose.
    expect(carries_in_environment(`node server.js NOTE=x ${TOKEN} y`, 'node server.js', TOKEN)).toBe(true);
  });

  it('keeps the candidates that are proved to carry it, with a name each', () => {
    const candidates = [
      { pid: 501, ppid: 1, ruid: 501, text: `/opt/chrome/chrome-headless-shell --headless ${TOKEN}` },
      { pid: 502, ppid: 1, ruid: 501, text: `grep ${TOKEN} PATH=/usr/bin` },
      { pid: 503, ppid: 1, ruid: 501, text: `node gone.js ${TOKEN}` },
    ];
    const args = new Map([
      [501, '/opt/chrome/chrome-headless-shell --headless'],
      [502, `grep ${TOKEN}`],
    ]);
    expect(carriers_among(candidates, { args, names: new Map([[502, 'grep']]) }, TOKEN)).toEqual([
      { pid: 501, name: 'chrome-headless-shell' },
    ]);
  });
});

describe('reading /proc', () => {
  it("takes a process's name, parent and real user from its status", () => {
    expect(parse_proc_status('Name:\tchrome\nPPid:\t1\nUid:\t1000\t1000\t1000\t1000\n')).toEqual({
      name: 'chrome',
      ppid: 1,
      ruid: 1000,
    });
    expect(parse_proc_status('Name:\tchrome\nUid:\t1000\n')).toBeNull();
    expect(parse_proc_status('Name:\tchrome\nPPid:\t1\n')).toBeNull();
  });

  it('matches a whole entry of the environment and nothing less', () => {
    expect(environ_holds(`PATH=/usr/bin\0${TOKEN}\0HOME=/home/me\0`, TOKEN)).toBe(true);
    expect(environ_holds(`PATH=/usr/bin\0${TOKEN}0\0`, TOKEN)).toBe(false);
    expect(environ_holds(`NOTE=x ${TOKEN}\0`, TOKEN)).toBe(false);
    expect(environ_holds('', TOKEN)).toBe(false);
  });
});

describe('whom a sweep may signal', () => {
  const look: StrayLook = {
    processes: [
      { pid: 1, ppid: 0 },
      { pid: 100, ppid: 1 }, // a shell that carries the mark and started volley
      { pid: 200, ppid: 100 }, // volley
      { pid: 300, ppid: 200 }, // something volley still runs
      { pid: 400, ppid: 1 }, // an orphaned browser
    ],
    carriers: [
      { pid: 0, name: 'kernel' },
      { pid: 1, name: 'init' },
      { pid: 100, name: 'sh' },
      { pid: 200, name: 'node' },
      { pid: 300, name: 'node' },
      { pid: 400, name: 'chrome' },
    ],
  };

  it('is every carrier but volley, its ancestors, and pids 0 and 1', () => {
    expect(strays_among(look, 200).map((carrier) => carrier.pid)).toEqual([300, 400]);
  });

  it('stops at a loop in the parents it was given', () => {
    const looped: StrayLook = {
      processes: [
        { pid: 10, ppid: 11 },
        { pid: 11, ppid: 10 },
      ],
      carriers: [
        { pid: 10, name: 'a' },
        { pid: 11, name: 'b' },
        { pid: 12, name: 'c' },
      ],
    };
    expect(strays_among(looped, 10).map((carrier) => carrier.pid)).toEqual([12]);
  });
});

/** A machine a sweep can look at and signal: which pids carry the mark, and
 * what each signal does to them. */
function machine(carrying: number[], survives_term: number[] = []) {
  const alive = new Set(carrying);
  const signals: [number, string][] = [];
  const looks: string[] = [];
  const probe: StrayProbe = async (token) => {
    looks.push(token);
    return {
      processes: [{ pid: 1, ppid: 0 }, { pid: 200, ppid: 1 }, ...[...alive].map((pid) => ({ pid, ppid: 1 }))],
      carriers: [...alive].map((pid): Carrier => ({ pid, name: 'chrome' })),
    };
  };
  const kill = (pid: number, signal: NodeJS.Signals): void => {
    if (!alive.has(pid)) throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
    signals.push([pid, signal]);
    if (signal === 'SIGKILL' || !survives_term.includes(pid)) alive.delete(pid);
  };
  return { probe, kill, signals, looks, alive };
}

describe('the sweep', () => {
  it('asks by the run id, stops what carries it, and kills only what a second look still finds', async () => {
    const m = machine([400, 401, 402], [402]);
    const report = await sweep_strays('run-1', { probe: m.probe, kill: m.kill, grace_ms: 1, self_pid: 200 });
    expect(m.looks).toEqual([TOKEN, TOKEN]);
    expect(m.signals).toEqual([
      [400, 'SIGTERM'],
      [401, 'SIGTERM'],
      [402, 'SIGTERM'],
      [402, 'SIGKILL'],
    ]);
    expect(report.stopped.map((carrier) => carrier.pid)).toEqual([400, 401, 402]);
    expect(report.killed.map((carrier) => carrier.pid)).toEqual([402]);
    expect(m.alive.size).toBe(0);
    expect(sweep_line(report)).toBe(
      "strays: stopped 3 process(es) a seat's commands left running, 1 of them with SIGKILL: chrome 400, chrome 401, chrome 402",
    );
  });

  it('signals nothing and says nothing when nothing carries the id', async () => {
    const m = machine([]);
    const report = await sweep_strays('run-1', { probe: m.probe, kill: m.kill, grace_ms: 1, self_pid: 200 });
    expect(report).toEqual({ stopped: [], killed: [] });
    expect(m.looks).toHaveLength(1);
    expect(sweep_line(report)).toBeNull();
  });

  it('never signals volley itself, though it carries the id', async () => {
    const m = machine([200]);
    const report = await sweep_strays('run-1', { probe: m.probe, kill: m.kill, grace_ms: 1, self_pid: 200 });
    expect(m.signals).toEqual([]);
    expect(report.stopped).toEqual([]);
  });

  it('never kills a pid it did not ask to stop, though it carries the id by the second look', async () => {
    const m = machine([400], [400]);
    let looked = 0;
    const probe: StrayProbe = async (token) => {
      looked += 1;
      const look = await m.probe(token);
      // Something new under the id appears during the grace: not this sweep's to kill.
      return looked === 1 ? look : { ...look, carriers: [...look.carriers, { pid: 999, name: 'late' }] };
    };
    const report = await sweep_strays('run-1', { probe, kill: m.kill, grace_ms: 1, self_pid: 200 });
    expect(m.signals).toEqual([
      [400, 'SIGTERM'],
      [400, 'SIGKILL'],
    ]);
    expect(report.killed.map((carrier) => carrier.pid)).toEqual([400]);
  });

  it('signals nothing when it cannot look, and says why', async () => {
    const signals: number[] = [];
    const report = await sweep_strays('run-1', {
      probe: async () => {
        throw new Error('spawn /bin/ps EPERM');
      },
      kill: (pid) => void signals.push(pid),
      grace_ms: 1,
    });
    expect(signals).toEqual([]);
    expect(report).toEqual({ stopped: [], killed: [], cannot_look: 'spawn /bin/ps EPERM' });
    expect(sweep_line(report)).toBe(
      "strays: couldn't look for what the seats left running, so nothing was stopped (spawn /bin/ps EPERM)",
    );
  });

  it('leaves what it asked to stop when the second look fails', async () => {
    const m = machine([400], [400]);
    let looked = 0;
    const probe: StrayProbe = async (token) => {
      looked += 1;
      if (looked > 1) throw new Error('ps timed out');
      return m.probe(token);
    };
    const report = await sweep_strays('run-1', { probe, kill: m.kill, grace_ms: 1, self_pid: 200 });
    expect(m.signals).toEqual([[400, 'SIGTERM']]);
    expect(report.killed).toEqual([]);
    expect(report.cannot_look).toBeUndefined();
  });

  it('does not count a process that was gone before the signal', async () => {
    const m = machine([400]);
    const kill = (): void => {
      throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
    };
    const report = await sweep_strays('run-1', { probe: m.probe, kill, grace_ms: 1, self_pid: 200 });
    expect(report).toEqual({ stopped: [], killed: [] });
    expect(m.looks).toHaveLength(1);
  });

  it('looks for nothing under an id that is not one', async () => {
    const m = machine([400]);
    for (const id of ['', 'a b', 'x=y', '../up', '-flag']) {
      expect(await sweep_strays(id, { probe: m.probe, kill: m.kill, grace_ms: 1 })).toEqual({ stopped: [], killed: [] });
    }
    expect(m.looks).toEqual([]);
  });
});
