import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { names_gate_command } from '../../src/verifier/gate_command.js';

let root = '';

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'volley-gate-command-')));
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({ scripts: { check: 'checkride', test: 'vitest run', gate: 'sh gate.sh', lint: ' checkride --only lint' } }),
  );
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('names_gate_command', () => {
  const checkride = { check: 'auto', check_resolved: 'checkride' } as const;
  const command = { check: 'sh gate.sh', check_resolved: 'command' } as const;

  it('knows checkride as it is started, and a package script whose whole body it is', () => {
    for (const written of ['checkride', 'pnpm exec checkride', 'npx checkride', 'pnpm check', ' pnpm run check ', 'npm run check', 'yarn check']) {
      expect(names_gate_command(written, checkride, root), written).toBe(true);
    }
  });

  it('takes nothing else for the gate: another script, a narrowed check, extra arguments, a chained command', () => {
    for (const written of [
      'pnpm test',
      'pnpm lint',
      'checkride --only lint',
      'pnpm check --only test',
      'pnpm check || true',
      'pnpm check; echo ok',
      'echo pnpm check',
      'npm check',
      'pnpm missing',
    ]) {
      expect(names_gate_command(written, checkride, root), written).toBe(false);
    }
  });

  it('knows a configured command as written, and a script whose whole body it is', () => {
    expect(names_gate_command('sh gate.sh', command, root)).toBe(true);
    expect(names_gate_command('pnpm gate', command, root)).toBe(true);
    expect(names_gate_command('pnpm check', command, root)).toBe(false);
    expect(names_gate_command('checkride', command, root)).toBe(false);
  });

  it('names no gate on a run with none, or where package.json is missing or unreadable', () => {
    expect(names_gate_command('pnpm check', { check: 'none', check_resolved: 'none' }, root)).toBe(false);
    expect(names_gate_command('pnpm check', checkride, join(root, 'nowhere'))).toBe(false);
    writeFileSync(join(root, 'package.json'), '{ not json');
    expect(names_gate_command('pnpm check', checkride, root)).toBe(false);
    expect(names_gate_command('checkride', checkride, root)).toBe(true);
  });
});
