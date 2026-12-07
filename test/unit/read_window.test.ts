/**
 * The windowed `read_file` a local builder gets: a short file whole, a long
 * one a window of whole lines at a time with the way to read on.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { read_only_tools, read_window } from '../../src/workspace_tools.js';

const lines = (count: number): string => Array.from({ length: count }, (_, i) => `line ${String(i + 1)}`).join('\n');

describe('read_window', () => {
  it('returns a file that fits whole, byte for byte', () => {
    const content = `${lines(10)}\n`;
    expect(read_window(content, 16_000)).toBe(content);
  });

  it('returns the first window of a longer file under a line saying how to read on', () => {
    const out = read_window(`${lines(1000)}\n`, 100);
    const [header, ...body] = out.split('\n');
    expect(header).toMatch(/^\[lines 1-(\d+) of 1000; read on with offset=(\d+)\]$/);
    expect(body[0]).toBe('line 1');
    expect(Buffer.byteLength(body.join('\n'), 'utf8')).toBeLessThanOrEqual(100);
    const next = Number(/offset=(\d+)/.exec(header ?? '')?.[1]);
    expect(next).toBe(body.length + 1);
  });

  it('reads on from an offset, to the end, and honours a limit', () => {
    const content = `${lines(30)}\n`;
    expect(read_window(content, 16_000, 28)).toBe('[lines 28-30 of 30]\nline 28\nline 29\nline 30');
    expect(read_window(content, 16_000, 5, 2)).toBe('[lines 5-6 of 30; read on with offset=7]\nline 5\nline 6');
  });

  it('every line is reachable by following the offsets', () => {
    const content = lines(500);
    const seen: string[] = [];
    let offset = 1;
    for (let guard = 0; guard < 200; guard += 1) {
      const out = read_window(content, 300, offset);
      const [header, ...body] = out.split('\n');
      seen.push(...body);
      const next = /offset=(\d+)/.exec(header ?? '');
      if (next === null) break;
      offset = Number(next[1]);
    }
    expect(seen.join('\n')).toBe(content);
  });

  it('cuts one line longer than the window so a call always moves on, and says when nothing is there', () => {
    const out = read_window(`${'x'.repeat(500)}\nshort\n`, 100);
    expect(out).toContain('[line cut at 100 bytes]');
    expect(out).toContain('read on with offset=2');
    expect(read_window('a\nb\n', 100, 9)).toBe('[2 lines in all; nothing at line 9]');
  });
});

describe('read_file with a window', () => {
  let workspace: string;
  beforeEach(() => {
    workspace = mkdtempSync(join(tmpdir(), 'volley-read-window-'));
    writeFileSync(join(workspace, 'big.ts'), `${lines(5000)}\n`);
    writeFileSync(join(workspace, 'small.ts'), 'one\ntwo\n');
  });
  afterEach(() => {
    rmSync(workspace, { recursive: true, force: true });
  });

  const tool = (options?: { read_window_bytes: number }) => {
    const found = read_only_tools(workspace, options).find((t) => t.name === 'read_file');
    if (found === undefined) throw new Error('no read_file');
    return found;
  };

  it('never returns more than the window of a long file, and takes offset and limit', async () => {
    const read = tool({ read_window_bytes: 16_000 });
    const first = String(await read.execute({ path: 'big.ts' }, {} as never));
    expect(Buffer.byteLength(first, 'utf8')).toBeLessThan(16_200);
    expect(first).toMatch(/^\[lines 1-\d+ of 5000; read on with offset=\d+\]/);
    expect(await read.execute({ path: 'big.ts', offset: 4999, limit: 5 }, {} as never)).toBe(
      '[lines 4999-5000 of 5000]\nline 4999\nline 5000',
    );
    expect(await read.execute({ path: 'small.ts' }, {} as never)).toBe('one\ntwo\n');
  });

  it('is the whole-file read it always was with no window', async () => {
    const read = tool();
    expect(String(await read.execute({ path: 'big.ts' }, {} as never))).toBe(`${lines(5000)}\n`);
    expect(read.description).toContain('truncated at 200000 bytes');
  });
});

describe('search_files and list_files with a window', () => {
  let workspace: string;
  beforeEach(() => {
    workspace = mkdtempSync(join(tmpdir(), 'volley-search-window-'));
    // A generated file: every line matches and each is far longer than a hit should be.
    writeFileSync(join(workspace, 'bundle.js'), Array.from({ length: 300 }, () => `needle ${'x'.repeat(4000)}`).join('\n'));
    writeFileSync(join(workspace, 'small.ts'), 'a needle here\n');
    for (let i = 0; i < 400; i += 1) writeFileSync(join(workspace, `file-with-a-fairly-long-name-${String(i)}.txt`), 'x');
  });
  afterEach(() => {
    rmSync(workspace, { recursive: true, force: true });
  });

  const tool = (name: string, options?: { read_window_bytes: number }) => {
    const found = read_only_tools(workspace, options).find((t) => t.name === name);
    if (found === undefined) throw new Error(`no ${name}`);
    return found;
  };

  it('holds a search to the window, cutting long lines and saying what was left out', async () => {
    const out = String(await tool('search_files', { read_window_bytes: 4000 }).execute({ pattern: 'needle' }, {} as never));
    expect(Buffer.byteLength(out, 'utf8')).toBeLessThan(4400);
    expect(out).toContain('… [line cut]');
    expect(out).toMatch(/more hits left out at 4000 bytes; narrow the path or pattern/);
    const narrow = String(
      await tool('search_files', { read_window_bytes: 4000 }).execute({ pattern: 'needle', path: 'small.ts' }, {} as never),
    );
    expect(narrow).toBe('small.ts:1: a needle here');
  });

  it('holds a listing to the window', async () => {
    const out = String(await tool('list_files', { read_window_bytes: 2000 }).execute({}, {} as never));
    expect(Buffer.byteLength(out, 'utf8')).toBeLessThan(2200);
    expect(out).toMatch(/more files left out at 2000 bytes/);
  });

  it('is unchanged with no window', async () => {
    const out = String(await tool('search_files').execute({ pattern: 'needle' }, {} as never));
    expect(out.length).toBeGreaterThan(200 * 4000);
  });
});
