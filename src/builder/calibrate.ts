/**
 * Calibrating a local builder against the machine it runs on. A local model's
 * turn costs what its server makes it cost: how fast it reads a request, how
 * fast it writes, and how long a session it can pick up where the last turn
 * left off. On 2026-12-03 a qwen3.8 27B builder on a 48 GB Mac mini read 131
 * tokens a second falling to 78, wrote 23, and resumed a session only up to
 * about 41k tokens, re-reading everything past that on every turn. volley's
 * defaults knew none of it, so the first run stalled and the second spent 83
 * of its 178 minutes waiting for first tokens.
 *
 * So this measures those three things with a session shaped like a builder's:
 * one conversation that grows by a block of the workspace's own files each
 * turn, as a builder's does by a tool result. A turn that resumes waits only
 * for its new block; one that waits much longer was read again from further
 * back. From the measurements come the settings a run should take, and what
 * to change on the server when the server is the limit. Each calibration is
 * kept, and the next is compared with it, so one change at a time can be
 * judged by what it moved.
 *
 * Ollama only: its `/api/chat` reports token counts and durations, which the
 * OpenAI-compatible servers don't.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';

/** What volley's history trim assumes a token is, in characters. */
const TRIM_CHARS_PER_TOKEN = 4;

/** A guess at characters a token before the first turn has measured it. */
const ASSUMED_CHARS_PER_TOKEN = 3;

/** A turn counts as resumed when its first token took no more than this many
 * times what reading its new block alone would. Reading slows as a session
 * deepens, so the allowance is wide; a turn read again from a block or more
 * back still lands well past it. */
const RESUME_TOLERANCE = 1.7;

/** The share of the resumable depth the trim should hold a session to. The
 * rest is room for the turns the trim always keeps whole. */
const TRIM_SHARE = 0.7;

/** How long one turn should be allowed to write for, in seconds. */
const TURN_WRITE_SECONDS = 180;

const OUTPUT_FLOOR = 2048;
const OUTPUT_CEILING = 16_384;

const TEXT_EXTENSIONS: ReadonlySet<string> = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.md', '.py', '.go', '.rs', '.java',
  '.rb', '.c', '.h', '.cpp', '.css', '.html', '.yml', '.yaml', '.toml', '.sh', '.sql',
]);
const SKIPPED_DIRS: ReadonlySet<string> = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', '.check']);

export type CalibrateOptions = {
  base_url: string;
  model: string;
  workspace: string;
  /** Tokens each turn adds. */
  step_tokens: number;
  /** The depth to stop at. */
  max_tokens: number;
  /** Minutes after which no further turn starts. */
  budget_minutes: number;
  fetch?: typeof fetch;
  now?: () => number;
  on_turn?: (turn: DepthTurn) => void;
  abort?: AbortSignal;
};

/** One turn of the growing session. */
export type DepthTurn = {
  /** Tokens in the request, as the server counted or volley estimated them. */
  depth: number;
  /** Tokens this turn added to the last one's request. */
  added: number;
  first_token_ms: number;
  /** Whether the server picked the session up where the last turn left it.
   * The first turn has nothing to resume, and is `null`. */
  resumed: boolean | null;
  /** Tokens a second the first-token wait implies, when it was all reading. */
  read_tokens_per_second: number | null;
};

export type Calibration = {
  schema: 1;
  model: string;
  base_url: string;
  measured_at: string;
  chars_per_token: number;
  write_tokens_per_second: number;
  turns: DepthTurn[];
  /** The deepest request a later turn resumed from. */
  resumable_tokens: number;
  /** Whether a turn failed to resume, so `resumable_tokens` is the limit and
   * not only as far as the calibration went. */
  limit_found: boolean;
  /** Tokens a second at the shallowest and the deepest turn that measured it. */
  read_tokens_per_second: { shallow: number; deep: number };
  /** Why the session stopped growing. */
  stopped: 'limit' | 'max_tokens' | 'budget' | 'out_of_text';
};

export type Suggestion = {
  /** What to change: a volley flag, or the server. */
  target: 'builder_trim_history' | 'builder_max_output_tokens' | 'server_memory' | 'first_token_wait';
  /** The value to set, for a flag. */
  value: number | null;
  flag: string | null;
  env: string | null;
  why: string;
};

type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string };

type TurnResult = {
  first_token_ms: number;
  prompt_tokens: number | null;
  output_tokens: number | null;
  write_ms: number | null;
  reply: string;
};

type FinalChunk = {
  prompt_eval_count?: number;
  eval_count?: number;
  eval_duration?: number;
};

function gather_files(dir: string, found: string[], limit: number): void {
  if (found.length >= limit) return;
  let names: string[];
  try {
    names = readdirSync(dir).toSorted();
  } catch {
    return;
  }
  for (const name of names) {
    if (found.length >= limit) return;
    if (name.startsWith('.') || SKIPPED_DIRS.has(name)) continue;
    const path = join(dir, name);
    let stats;
    try {
      stats = statSync(path);
    } catch {
      continue;
    }
    if (stats.isDirectory()) gather_files(path, found, limit);
    else if (stats.isFile() && TEXT_EXTENSIONS.has(extname(name)) && stats.size > 200 && stats.size < 400_000) {
      found.push(path);
    }
  }
}

/** The workspace's own text, file after file, as one string of at least
 * `chars` characters where the workspace has that much. A builder's session
 * is mostly file contents and command output, and how many characters make a
 * token depends on the text, so the measure is taken on the real thing. */
function workspace_text(workspace: string, chars: number): string {
  const files: string[] = [];
  gather_files(workspace, files, 2000);
  const parts: string[] = [];
  let total = 0;
  for (const file of files) {
    if (total >= chars) break;
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const part = `=== ${file.slice(workspace.length + 1)} ===\n${text}\n`;
    parts.push(part);
    total += part.length;
  }
  return parts.join('');
}

async function chat_turn(
  options: Pick<CalibrateOptions, 'base_url' | 'model' | 'fetch' | 'now' | 'abort'>,
  messages: ChatMessage[],
  num_predict: number,
  think: boolean,
): Promise<TurnResult> {
  const fetch_impl = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const started = now();
  const response = await fetch_impl(`${options.base_url.replace(/\/+$/, '')}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: options.model,
      messages,
      stream: true,
      ...(think ? {} : { think: false }),
      options: { num_predict },
    }),
    ...(options.abort !== undefined ? { signal: options.abort } : {}),
  });
  if (!response.ok || response.body === null) {
    const detail = await response.text().catch(() => '');
    // A model with no thinking mode refuses the switch; ask again without it.
    if (!think && response.status === 400 && /think/i.test(detail)) {
      return chat_turn(options, messages, num_predict, true);
    }
    throw new Error(
      `volley calibrate: ${options.base_url} answered ${String(response.status)} for model '${options.model}'` +
        `${detail === '' ? '' : `: ${detail.slice(0, 200)}`}. Check the URL with \`curl ${options.base_url}/api/tags\` and that the model is pulled.`,
    );
  }
  let first_token_ms: number | null = null;
  let reply = '';
  let final: FinalChunk = {};
  let buffered = '';
  const decoder = new TextDecoder();
  for await (const bytes of response.body as unknown as AsyncIterable<Uint8Array>) {
    if (first_token_ms === null) first_token_ms = now() - started;
    buffered += decoder.decode(bytes, { stream: true });
    const lines = buffered.split('\n');
    buffered = lines.pop() ?? '';
    for (const line of lines) {
      if (line.trim() === '') continue;
      const chunk = JSON.parse(line) as FinalChunk & { message?: { content?: string }; done?: boolean };
      reply += chunk.message?.content ?? '';
      if (chunk.done === true) final = chunk;
    }
  }
  return {
    first_token_ms: first_token_ms ?? now() - started,
    prompt_tokens: final.prompt_eval_count ?? null,
    output_tokens: final.eval_count ?? null,
    write_ms: final.eval_duration === undefined ? null : final.eval_duration / 1e6,
    reply,
  };
}

/** Whether a turn that added `added` tokens and waited `first_token_ms` was
 * resumed, given the tokens a second the last resumed turn read at. */
export function turn_resumed(added: number, first_token_ms: number, tokens_per_second: number): boolean {
  const expected_ms = (added / tokens_per_second) * 1000;
  // A second of allowance for the request itself, which matters on a small block.
  return first_token_ms <= expected_ms * RESUME_TOLERANCE + 1000;
}

/** What the writing speed is measured on: code and prose about it, with the
 * model's reasoning left as a builder's turn has it. The same server wrote 56
 * tokens a second counting to 150, 43 on this with reasoning off and 27 with
 * it on, and a builder's turns ran at 23, so an easy prompt overstates it. */
const WRITE_PROMPT =
  'Write a TypeScript function that merges overlapping date ranges in a list, with a doc comment and ' +
  'three unit tests using vitest. Then explain in two paragraphs one edge case it gets wrong and how you would fix it.';

async function write_speed(options: CalibrateOptions): Promise<number> {
  const now = options.now ?? Date.now;
  const started = now();
  const turn = await chat_turn(
    options,
    [{ role: 'user', content: WRITE_PROMPT }],
    400,
    true,
  );
  const tokens = turn.output_tokens ?? Math.round(turn.reply.length / ASSUMED_CHARS_PER_TOKEN);
  const ms = turn.write_ms ?? Math.max(1, now() - started - turn.first_token_ms);
  return tokens / (ms / 1000);
}

/** Run the calibration: one short turn for the writing speed, then the
 * growing session. */
export async function calibrate(options: CalibrateOptions): Promise<Calibration> {
  const now = options.now ?? Date.now;
  const started = now();
  const deadline = started + options.budget_minutes * 60_000;
  const write_tokens_per_second = await write_speed(options);

  const text = workspace_text(options.workspace, options.max_tokens * TRIM_CHARS_PER_TOKEN * 1.2);
  const messages: ChatMessage[] = [
    { role: 'system', content: 'You are reading a codebase one part at a time. Reply to each part with the single word OK.' },
  ];
  const turns: DepthTurn[] = [];
  let chars_per_token = ASSUMED_CHARS_PER_TOKEN;
  let chars_sent = messages[0]?.content.length ?? 0;
  let offset = 0;
  let depth = 0;
  let speed: number | null = null;
  let resumable = 0;
  let misses = 0;
  let stopped: Calibration['stopped'] = 'max_tokens';

  while (depth < options.max_tokens) {
    if (now() > deadline) {
      stopped = 'budget';
      break;
    }
    const block = text.slice(offset, offset + Math.round(options.step_tokens * chars_per_token));
    if (block.length < 400) {
      stopped = 'out_of_text';
      break;
    }
    offset += block.length;
    const content = `Part ${String(turns.length + 1)}:\n${block}\nReply with the single word OK.`;
    messages.push({ role: 'user', content });
    chars_sent += content.length;
    const turn = await chat_turn(options, messages, 8, false);
    messages.push({ role: 'assistant', content: turn.reply.trim() === '' ? 'OK' : turn.reply });

    const estimated = Math.round(chars_sent / chars_per_token);
    // A server may report only the tokens it read this turn. A count near the
    // estimate is the whole request; a much smaller one isn't.
    const counted = turn.prompt_tokens !== null && turn.prompt_tokens > estimated * 0.6 ? turn.prompt_tokens : estimated;
    if (turns.length === 0 && turn.prompt_tokens !== null && turn.prompt_tokens > 0) {
      chars_per_token = chars_sent / turn.prompt_tokens;
    }
    const added = counted - depth;
    let resumed: boolean | null = null;
    let read: number | null = null;
    if (speed === null) {
      read = (added / Math.max(1, turn.first_token_ms)) * 1000;
      speed = read;
    } else {
      resumed = turn_resumed(added, turn.first_token_ms, speed);
      if (resumed) {
        read = (added / Math.max(1, turn.first_token_ms)) * 1000;
        speed = read;
        resumable = depth;
        misses = 0;
      } else {
        misses += 1;
      }
    }
    depth = counted;
    const recorded: DepthTurn = { depth, added, first_token_ms: turn.first_token_ms, resumed, read_tokens_per_second: read };
    turns.push(recorded);
    options.on_turn?.(recorded);
    // Two turns in a row read again: the limit is found, and going deeper
    // only costs a longer wait each turn.
    if (misses >= 2) {
      stopped = 'limit';
      break;
    }
  }

  const speeds = turns.map((turn) => turn.read_tokens_per_second).filter((value): value is number => value !== null);
  return {
    schema: 1,
    model: options.model,
    base_url: options.base_url,
    measured_at: new Date(now()).toISOString(),
    chars_per_token,
    write_tokens_per_second,
    turns,
    resumable_tokens: resumable,
    limit_found: turns.some((turn) => turn.resumed === false),
    read_tokens_per_second: { shallow: speeds[0] ?? 0, deep: speeds.at(-1) ?? 0 },
    stopped,
  };
}

function round_to(value: number, step: number): number {
  return Math.max(step, Math.round(value / step) * step);
}

/** The settings a calibration points to, in the order to try them: the
 * server's own limit first, since every other number moves when it does. */
export function suggest(calibration: Calibration): Suggestion[] {
  const suggestions: Suggestion[] = [];
  const { resumable_tokens, limit_found, chars_per_token, write_tokens_per_second } = calibration;
  const deepest = calibration.turns.at(-1)?.depth ?? 0;
  const read = calibration.read_tokens_per_second.deep;

  if (limit_found) {
    const missed = calibration.turns.find((turn) => turn.resumed === false);
    suggestions.push({
      target: 'server_memory',
      value: null,
      flag: null,
      env: null,
      why:
        `The server resumed the session up to ${String(resumable_tokens)} tokens. At ${String(missed?.depth ?? deepest)} ` +
        `the first token took ${String(Math.round((missed?.first_token_ms ?? 0) / 1000))} s, which is a turn read again from further back. ` +
        'That limit is memory on the server: free some there (close other apps, unload other models) or use a smaller model or quantisation, then calibrate again.',
    });
  }

  if (resumable_tokens > 0) {
    const held = resumable_tokens * TRIM_SHARE;
    // The trim counts four characters a token; say the size in its terms.
    const value = round_to((held * chars_per_token) / TRIM_CHARS_PER_TOKEN, 1000);
    suggestions.push({
      target: 'builder_trim_history',
      value,
      flag: `--builder-trim-history ${String(value)}`,
      env: `VOLLEY_BUILDER_TRIM_HISTORY=${String(value)}`,
      why:
        `Holds a session near ${String(round_to(held, 1000))} tokens, ${String(Math.round(TRIM_SHARE * 100))}% of the ` +
        `${String(resumable_tokens)} ${limit_found ? 'the server resumes' : 'this calibration reached (no limit found; raise --max-tokens to look further)'}. ` +
        `This text runs ${chars_per_token.toFixed(1)} characters a token and the trim counts ${String(TRIM_CHARS_PER_TOKEN)}, so the flag's number is ${value < held ? 'smaller' : 'larger'} than the real one.`,
    });
  }

  if (write_tokens_per_second > 0) {
    const value = Math.min(OUTPUT_CEILING, Math.max(OUTPUT_FLOOR, round_to(write_tokens_per_second * TURN_WRITE_SECONDS, 1024)));
    suggestions.push({
      target: 'builder_max_output_tokens',
      value,
      flag: `--builder-max-output-tokens ${String(value)}`,
      env: `VOLLEY_BUILDER_MAX_OUTPUT_TOKENS=${String(value)}`,
      why: `At ${write_tokens_per_second.toFixed(1)} tokens a second this is about ${String(Math.round(value / write_tokens_per_second / 60))} minutes of writing a turn, reasoning included. A turn that runs out goes on to the next step.`,
    });
  }

  if (read > 0 && resumable_tokens > 0) {
    const worst_seconds = Math.round(resumable_tokens / read);
    suggestions.push({
      target: 'first_token_wait',
      value: worst_seconds,
      flag: null,
      env: null,
      why:
        `Reading the whole resumable session again, as the turn after each trim does, takes about ${String(worst_seconds)} s at ${String(Math.round(read))} tokens a second. ` +
        (worst_seconds > 1500
          ? 'That is close to the 1,800 s volley waits for a first token: lower the trim or expect timeouts.'
          : 'volley waits 1,800 s for a first token, so that fits.'),
    });
  }
  return suggestions;
}

function signed_percent(before: number, after: number): string {
  if (before === 0) return 'n/a';
  const change = ((after - before) / before) * 100;
  return `${change >= 0 ? '+' : ''}${change.toFixed(0)}%`;
}

/** What moved since the last calibration of this model on this server. */
export function compare(previous: Calibration, current: Calibration): string[] {
  return [
    `resumable session: ${String(previous.resumable_tokens)} → ${String(current.resumable_tokens)} tokens (${signed_percent(previous.resumable_tokens, current.resumable_tokens)})`,
    `reading, shallow: ${String(Math.round(previous.read_tokens_per_second.shallow))} → ${String(Math.round(current.read_tokens_per_second.shallow))} tokens/s (${signed_percent(previous.read_tokens_per_second.shallow, current.read_tokens_per_second.shallow)})`,
    `reading, deep: ${String(Math.round(previous.read_tokens_per_second.deep))} → ${String(Math.round(current.read_tokens_per_second.deep))} tokens/s (${signed_percent(previous.read_tokens_per_second.deep, current.read_tokens_per_second.deep)})`,
    `writing: ${previous.write_tokens_per_second.toFixed(1)} → ${current.write_tokens_per_second.toFixed(1)} tokens/s (${signed_percent(previous.write_tokens_per_second, current.write_tokens_per_second)})`,
  ];
}

/** Where a model's calibration on a server is kept under the state root. */
export function calibration_path(state_root: string, base_url: string, model: string): string {
  const slug = `${base_url.replace(/^https?:\/\//, '')}-${model}`.replace(/[^A-Za-z0-9._-]+/g, '_');
  return join(state_root, 'calibration', `${slug}.json`);
}

export function read_calibration(path: string): Calibration | null {
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Calibration;
    return parsed.schema === 1 ? parsed : null;
  } catch {
    return null;
  }
}

export function write_calibration(path: string, calibration: Calibration): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(calibration, null, 2)}\n`);
}

/** One turn as a line of progress. */
export function render_turn(turn: DepthTurn): string {
  const state = turn.resumed === null ? 'first read' : turn.resumed ? 'resumed' : 'READ AGAIN';
  return `  ${String(turn.depth).padStart(7)} tokens  +${String(turn.added).padStart(6)}  first token ${String((turn.first_token_ms / 1000).toFixed(1)).padStart(6)} s  ${state}`;
}

/** The report a person reads: what was measured, what to set, what moved. */
export function render_report(calibration: Calibration, previous: Calibration | null): string {
  const lines = [
    `calibration of ${calibration.model} at ${calibration.base_url}`,
    '',
    'measured',
    `  reading: ${String(Math.round(calibration.read_tokens_per_second.shallow))} tokens/s at the start, ${String(Math.round(calibration.read_tokens_per_second.deep))} at the deepest resumed turn`,
    `  writing: ${calibration.write_tokens_per_second.toFixed(1)} tokens/s`,
    `  text: ${calibration.chars_per_token.toFixed(1)} characters a token`,
    `  resumable session: ${String(calibration.resumable_tokens)} tokens${calibration.limit_found ? '' : ' (as far as this went; no limit found)'}`,
    '',
    'suggested, in the order to try them; change one, then calibrate again',
  ];
  suggest(calibration).forEach((suggestion, index) => {
    lines.push(`  ${String(index + 1)}. ${suggestion.flag ?? suggestion.target.replaceAll('_', ' ')}`);
    lines.push(`     ${suggestion.why}`);
    if (suggestion.env !== null) lines.push(`     or ${suggestion.env}`);
  });
  if (previous !== null) {
    lines.push('', `since the calibration of ${previous.measured_at}`);
    for (const line of compare(previous, calibration)) lines.push(`  ${line}`);
  }
  return `${lines.join('\n')}\n`;
}
