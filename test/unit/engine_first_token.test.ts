/**
 * A local model's first token can take longer than the 300 s Node's `fetch`
 * waits for a response's headers, so an engine with a local seat raises that
 * wait for the process, and one without leaves it alone.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { Agent, getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import { create_volley_engine, LOCAL_FIRST_TOKEN_TIMEOUT_MS } from '../../src/engine.js';

describe('the first-token wait', () => {
  const original = getGlobalDispatcher();
  afterEach(() => {
    setGlobalDispatcher(original);
  });

  it('covers a full context window read at a local speed', () => {
    // 131072 tokens at 80 a second, the slowest a 27B model read on the mini.
    expect(LOCAL_FIRST_TOKEN_TIMEOUT_MS).toBeGreaterThan((131_072 / 80) * 1000);
  });

  it('is left alone by an engine with no local seat', () => {
    create_volley_engine({ workspace: '/ws', builder_provider: 'claude_cli', critic_provider: 'claude_cli' });
    expect(getGlobalDispatcher()).toBe(original);
  });

  it('is raised by an engine with a local seat, and fetch waits past a short limit', async () => {
    // A stand-in for the 300 s default, short enough to test against.
    setGlobalDispatcher(new Agent({ headersTimeout: 1000 }));
    const server = createServer((_req, res) => {
      setTimeout(() => {
        res.writeHead(200);
        res.end('late');
      }, 2500);
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/`;
    try {
      await expect(fetch(url)).rejects.toThrow();
      create_volley_engine({ workspace: '/ws', builder_provider: 'ollama' });
      expect(await (await fetch(url)).text()).toBe('late');
    } finally {
      server.close();
    }
  });
});
