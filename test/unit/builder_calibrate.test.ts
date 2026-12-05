/**
 * The calibration against a stand-in server with known speeds and a known
 * limit on the session it resumes, and the settings it suggests from them.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  calibrate,
  calibration_path,
  compare,
  read_calibration,
  render_report,
  suggest,
  turn_resumed,
  write_calibration,
} from '../../src/builder/calibrate.js';
import type { Calibration } from '../../src/builder/calibrate.js';

const CHARS_PER_TOKEN = 3;
const READ_PER_SECOND = 100;
const WRITE_PER_SECOND = 20;

type Body = { messages: Array<{ role: string; content: string }>; think?: boolean };

/** A server that reads 100 tokens a second, writes 20, and resumes a session
 * only from a request of `limit` tokens or fewer: past that it reads again
 * from `limit`. Time is the test's own clock, which each request advances. */
function stand_in(limit: number, clock: { ms: number }, seen: Body[] = []): typeof fetch {
  let last_request_tokens = 0;
  let last_opening = '';
  return (async (_url: unknown, init?: { body?: unknown }) => {
    const body = JSON.parse(String(init?.body)) as Body;
    seen.push(body);
    const chars = body.messages.reduce((total, message) => total + message.content.length, 0);
    const tokens = Math.round(chars / CHARS_PER_TOKEN);
    // Only a request that opens as the last one did carries its session on.
    const opening = body.messages[0]?.content ?? '';
    const from = opening === last_opening ? Math.min(last_request_tokens, limit) : 0;
    last_opening = opening;
    clock.ms += ((tokens - from) / READ_PER_SECOND) * 1000;
    last_request_tokens = tokens;
    const lines = [
      JSON.stringify({ message: { content: 'OK' }, done: false }),
      JSON.stringify({
        message: { content: '' },
        done: true,
        prompt_eval_count: tokens,
        eval_count: 40,
        eval_duration: (40 / WRITE_PER_SECOND) * 1e9,
      }),
    ];
    return new Response(`${lines.join('\n')}\n`);
  }) as unknown as typeof fetch;
}

describe('calibrate', () => {
  let workspace: string;
  beforeEach(() => {
    workspace = mkdtempSync(join(tmpdir(), 'volley-calibrate-'));
    for (let i = 0; i < 40; i += 1) {
      writeFileSync(join(workspace, `file${String(i)}.ts`), `// file ${String(i)}\n${'const value = 1;\n'.repeat(600)}`);
    }
  });
  afterEach(() => {
    rmSync(workspace, { recursive: true, force: true });
  });

  async function run(limit: number, max_tokens: number): Promise<Calibration> {
    const clock = { ms: 0 };
    return calibrate({
      base_url: 'http://server:11434',
      model: 'm',
      workspace,
      step_tokens: 8000,
      max_tokens,
      budget_minutes: 600,
      fetch: stand_in(limit, clock),
      now: () => clock.ms,
    });
  }

  it("finds the depth the server stops resuming at, and its speeds", async () => {
    const calibration = await run(40_000, 120_000);
    expect(calibration.limit_found).toBe(true);
    expect(calibration.stopped).toBe('limit');
    // The last request a turn resumed from, to within one block of the limit:
    // a request a few tokens past it costs too little to tell apart.
    expect(calibration.resumable_tokens).toBeGreaterThan(32_000);
    expect(calibration.resumable_tokens).toBeLessThan(48_000);
    expect(calibration.read_tokens_per_second.shallow).toBeCloseTo(READ_PER_SECOND, 0);
    expect(calibration.write_tokens_per_second).toBeCloseTo(WRITE_PER_SECOND, 5);
    expect(calibration.chars_per_token).toBeCloseTo(CHARS_PER_TOKEN, 1);
    // It stops two turns past the limit instead of reading on to the end.
    expect(calibration.turns.filter((turn) => turn.resumed === false)).toHaveLength(2);
  });

  it('says so when it reaches the depth asked for with no limit found', async () => {
    const calibration = await run(1_000_000, 40_000);
    expect(calibration.limit_found).toBe(false);
    expect(calibration.stopped).toBe('max_tokens');
    expect(calibration.turns.every((turn) => turn.resumed !== false)).toBe(true);
    expect(render_report(calibration, null)).toContain('no limit found');
    expect(suggest(calibration).some((suggestion) => suggestion.target === 'server_memory')).toBe(false);
  });

  it('stops starting turns once its minutes are spent', async () => {
    const clock = { ms: 0 };
    const calibration = await calibrate({
      base_url: 'http://server:11434',
      model: 'm',
      workspace,
      step_tokens: 8000,
      max_tokens: 120_000,
      budget_minutes: 2,
      fetch: stand_in(1_000_000, clock),
      now: () => clock.ms,
    });
    expect(calibration.stopped).toBe('budget');
    expect(calibration.turns.length).toBeLessThan(4);
  });

  it('asks a model with no thinking mode again without the switch', async () => {
    const clock = { ms: 0 };
    const seen: Body[] = [];
    const inner = stand_in(1_000_000, clock, seen);
    let refused = 0;
    const picky = (async (url: unknown, init?: { body?: unknown }) => {
      if ((JSON.parse(String(init?.body)) as Body).think === false) {
        refused += 1;
        return new Response('"m" does not support thinking', { status: 400 });
      }
      return inner(url as string, init as RequestInit);
    }) as unknown as typeof fetch;
    const calibration = await calibrate({
      base_url: 'http://server:11434',
      model: 'm',
      workspace,
      step_tokens: 8000,
      max_tokens: 16_000,
      budget_minutes: 600,
      fetch: picky,
      now: () => clock.ms,
    });
    expect(refused).toBeGreaterThan(0);
    expect(calibration.turns.length).toBeGreaterThan(0);
    expect(seen.every((body) => body.think === undefined)).toBe(true);
  });

  it('names what to check when the server refuses the model', async () => {
    const refusing = (async () => new Response('model not found', { status: 404 })) as unknown as typeof fetch;
    await expect(
      calibrate({ base_url: 'http://server:11434', model: 'm', workspace, step_tokens: 8000, max_tokens: 16_000, budget_minutes: 1, fetch: refusing }),
    ).rejects.toThrow(/api\/tags/);
  });
});

describe('turn_resumed', () => {
  it('takes a wait near the new block alone as resumed, and one far past it as read again', () => {
    // 8,000 tokens at 100 a second is 80 s.
    expect(turn_resumed(8000, 80_000, 100)).toBe(true);
    // Reading slows as the session deepens: 78 a second is still a resume.
    expect(turn_resumed(8000, 103_000, 100)).toBe(true);
    // 24,000 tokens read again is 240 s.
    expect(turn_resumed(8000, 240_000, 100)).toBe(false);
  });
});

describe('suggest', () => {
  const mini: Calibration = {
    schema: 1,
    model: 'qwen3.8:27b-mlx',
    base_url: 'http://192.168.1.20:11434',
    measured_at: '2026-12-03T20:00:00.000Z',
    chars_per_token: 3.3,
    write_tokens_per_second: 23,
    turns: [
      { depth: 8000, added: 8000, first_token_ms: 61_000, resumed: null, read_tokens_per_second: 131 },
      { depth: 41_000, added: 8000, first_token_ms: 87_000, resumed: true, read_tokens_per_second: 92 },
      { depth: 57_000, added: 8000, first_token_ms: 280_000, resumed: false, read_tokens_per_second: null },
    ],
    resumable_tokens: 41_000,
    limit_found: true,
    read_tokens_per_second: { shallow: 131, deep: 92 },
    stopped: 'limit',
  };

  it("puts the server's limit first, then the trim in the trim's own count, then the output cap", () => {
    const suggestions = suggest(mini);
    expect(suggestions.map((suggestion) => suggestion.target)).toEqual([
      'server_memory',
      'builder_trim_history',
      'builder_max_output_tokens',
      'first_token_wait',
    ]);
    // 70% of 41,000 real tokens is 28,700; at 3.3 characters a token the
    // trim, which counts 4, sees that as about 24,000.
    expect(suggestions[1]?.value).toBe(24_000);
    expect(suggestions[1]?.flag).toBe('--builder-trim-history 24000');
    expect(suggestions[1]?.env).toBe('VOLLEY_BUILDER_TRIM_HISTORY=24000');
    // 23 tokens a second for three minutes, to the nearest 1,024.
    expect(suggestions[2]?.value).toBe(4096);
    expect(suggestions[3]?.why).toContain('fits');
  });

  it('warns when a full re-read nears the first-token wait', () => {
    const slow = { ...mini, resumable_tokens: 120_000, read_tokens_per_second: { shallow: 80, deep: 70 } };
    expect(suggest(slow).at(-1)?.why).toContain('expect timeouts');
  });

  it('compares with the last calibration, and reads back what it wrote', () => {
    const root = mkdtempSync(join(tmpdir(), 'volley-calibration-'));
    try {
      const path = calibration_path(root, mini.base_url, mini.model);
      expect(path).toContain(join('calibration', '192.168.1.20_11434-qwen3.8_27b-mlx.json'));
      expect(read_calibration(path)).toBeNull();
      write_calibration(path, mini);
      expect(read_calibration(path)).toEqual(mini);
      const freed = { ...mini, resumable_tokens: 57_000, measured_at: '2026-12-04T20:00:00.000Z' };
      expect(compare(mini, freed)[0]).toBe('resumable session: 41000 → 57000 tokens (+39%)');
      const report = render_report(freed, mini);
      expect(report).toContain('since the calibration of 2026-12-03T20:00:00.000Z');
      expect(report).toContain('change one, then calibrate again');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
