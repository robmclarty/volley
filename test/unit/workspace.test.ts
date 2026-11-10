import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { canonical_path, path_inside } from '../../src/workspace.js';

/** A workspace and a place beside it, both real directories. */
function places(): { workspace: string; outside: string; cleanup: () => void } {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'volley-path-inside-')));
  const workspace = join(base, 'Workspace');
  const outside = join(base, 'outside');
  mkdirSync(workspace);
  mkdirSync(outside);
  return { workspace, outside, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

describe('path_inside', () => {
  it('counts the root itself and anything below it, existing or not, as inside', () => {
    const { workspace, cleanup } = places();
    try {
      expect(path_inside(workspace, workspace)).toBe(true);
      expect(path_inside(`${workspace}/`, workspace)).toBe(true);
      expect(path_inside(workspace, join(workspace, 'runs', 'not-yet'))).toBe(true);
      expect(path_inside(workspace, join(workspace, '..dotted'))).toBe(true);
    } finally {
      cleanup();
    }
  });

  it('judges a path reached through a link by where it lands', () => {
    const { workspace, outside, cleanup } = places();
    try {
      mkdirSync(join(workspace, '.state'));
      symlinkSync(join(workspace, '.state'), join(outside, 'state'));
      expect(path_inside(workspace, join(outside, 'state'))).toBe(true);
      expect(path_inside(workspace, join(outside, 'state', 'runs', 'r1'))).toBe(true);
      // A link to a directory that doesn't exist yet lands where it points.
      symlinkSync(join(workspace, 'later'), join(outside, 'later'));
      expect(path_inside(workspace, join(outside, 'later', 'runs'))).toBe(true);
      // And a workspace reached through a link holds what is under its target.
      symlinkSync(workspace, join(outside, 'ws-link'));
      expect(path_inside(join(outside, 'ws-link'), join(workspace, 'runs'))).toBe(true);
    } finally {
      cleanup();
    }
  });

  it('folds case on darwin and win32, and not elsewhere', () => {
    const { workspace, cleanup } = places();
    try {
      const shouted = join(workspace.toUpperCase(), 'runs');
      expect(path_inside(workspace, shouted, 'darwin')).toBe(true);
      expect(path_inside(workspace, shouted, 'win32')).toBe(true);
      if (process.platform === 'linux') expect(path_inside(workspace, shouted, 'linux')).toBe(false);
    } finally {
      cleanup();
    }
  });

  it.runIf(process.platform === 'darwin')('refuses a differently-cased spelling on macOS as it stands', () => {
    const { workspace, cleanup } = places();
    try {
      expect(path_inside(workspace, join(workspace.replace('Workspace', 'wORKSPACE'), 'state'))).toBe(true);
    } finally {
      cleanup();
    }
  });

  it('keeps a real outside path outside, however the temporary directory is spelled', () => {
    const { workspace, outside, cleanup } = places();
    try {
      expect(path_inside(workspace, outside)).toBe(false);
      expect(path_inside(workspace, `${workspace}-runs`)).toBe(false);
      expect(path_inside(join(workspace, 'app'), workspace)).toBe(false);
      // macOS's /tmp is a link to /private/tmp: one spelled each way compares
      // as the same place once both are canonical.
      if (existsSync('/tmp') && realpathSync('/tmp') !== '/tmp') {
        const spelled = mkdtempSync('/tmp/volley-path-inside-');
        try {
          const real = realpathSync(spelled);
          expect(path_inside(spelled, join(real, 'state'))).toBe(true);
          expect(path_inside(real, join(spelled, 'state'))).toBe(true);
          expect(path_inside(spelled, join(outside, 'state'))).toBe(false);
          expect(canonical_path(join(spelled, 'not-yet'))).toBe(join(real, 'not-yet'));
        } finally {
          rmSync(spelled, { recursive: true, force: true });
        }
      }
    } finally {
      cleanup();
    }
  });
});
