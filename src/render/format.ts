/**
 * Display formatting: glyph taxonomy, role colors, truncation.
 * All human output goes to stderr; these helpers only build strings.
 */
import pc from 'picocolors';
import { ladder_rung_text } from '../config.js';
import type { ClimbReason, LadderRung, VerifyItem } from '../types.js';

export const GLYPH_TOOL = '🔧';
export const GLYPH_OK = '✅';
export const GLYPH_ERR = '❌';
export const GLYPH_COST = '💰';
export const GLYPH_PHASE_START = '▶';
export const GLYPH_PHASE_OK = '✓';
export const GLYPH_PHASE_FAIL = '✗';

export const VERBOSE_TRUNCATE_CHARS = 4000;

export type Role = 'builder' | 'critic' | 'tester' | 'prefilter' | 'check' | 'contract' | 'verifier' | 'review';

export function colors_enabled(
  env: Record<string, string | undefined> = process.env,
  is_tty: boolean = process.stderr.isTTY === true,
): boolean {
  if (env['NO_COLOR'] !== undefined || env['VOLLEY_NO_COLOR'] !== undefined) {
    return false;
  }
  return is_tty;
}

export function paint(role: Role | 'cost' | 'error', text: string, color: boolean): string {
  if (!color) return text;
  switch (role) {
    case 'builder':
      return pc.cyan(text);
    case 'critic':
    case 'prefilter':
    case 'verifier':
    case 'review':
      return pc.yellow(text);
    case 'tester':
    case 'contract':
      return pc.blue(text);
    case 'check':
      return pc.green(text);
    case 'cost':
      return pc.magenta(text);
    case 'error':
      return pc.bold(pc.red(text));
  }
}

export function dim(text: string, color: boolean): string {
  return color ? pc.dim(text) : text;
}

export function truncate(text: string, max: number, pointer: string): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n… [truncated at ${String(max)} chars; ${pointer}]`;
}

/** Controls, format characters (bidi overrides, zero-widths), and line and
 * paragraph separators: what can move the cursor, hide text, or reorder a line
 * in a terminal. */
const UNSAFE_CHARACTERS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** A value from a file volley can't vouch for, quoted for a person to judge,
 * with every character that could redraw or reorder the line escaped, so a
 * rewritten config can't make the warning about it say something else. JSON
 * quoting escapes the C0 controls, the quote, and the backslash; the rest are
 * written as `\u{…}`. */
export function shown(value: string): string {
  return escaped(JSON.stringify(value));
}

/** A value from a file volley can't vouch for, unquoted, where a line names
 * it in place (a resumed run's rung): every character that could redraw or
 * reorder the line written as `\u{…}`, the rest as given. */
export function escaped(value: string): string {
  return value.replace(
    UNSAFE_CHARACTERS,
    (character) => `\\u{${(character.codePointAt(0) ?? 0).toString(16)}}`,
  );
}

/** The rung a build runs at, as `--ladder` names it, and why it's above the
 * last build's when it is: `rung medium (climbed: check_failed)`, or
 * `rung sonnet@high (climbed: check_failed)` for a rung that names a model.
 * A resumed run's rungs come from its config.json, so the text is escaped. */
export function format_rung(rung: LadderRung, climbed: ClimbReason | null): string {
  return `rung ${escaped(ladder_rung_text(rung))}${climbed === null ? '' : ` (climbed: ${climbed})`}`;
}

export function format_usd(value: number | null): string {
  return value === null ? '$?' : `$${value.toFixed(3)}`;
}

/** One-line summary of a tool input for the default streaming mode. */
export function summarize_value(value: unknown, max = 120): string {
  let text: string;
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value) ?? '';
  } catch {
    text = String(value);
  }
  const flat = text.replace(/\s+/g, ' ');
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** How much of what a command showed an item's stderr line keeps. */
const ITEM_SAW_CHARS = 160;

/** A seat's text on one line: its runs of whitespace as one space, cut at
 * `max` with an ellipsis, and every character that could redraw or reorder
 * the line escaped, since a verifier's command and what it saw are a seat's
 * words. */
export function one_line(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return escaped(flat.length > max ? `${flat.slice(0, max)}…` : flat);
}

/** One item of a verdict on one line, as stderr ends on them: its id and
 * slug, its status, the command that showed it and what that showed,
 * `S1 (empty-input): pass, \`node cli.js\` showed: []`. An item with no
 * command says what the verifier saw, and one with no result says so. */
export function format_item(item: VerifyItem): string {
  const head = `${escaped(item.id)} (${escaped(item.slug)}): ${item.status === 'no_result' ? 'no result' : item.status}`;
  const saw = item.saw === null ? null : one_line(item.saw, ITEM_SAW_CHARS);
  if (item.command !== null) {
    return `${head}, \`${one_line(item.command, ITEM_SAW_CHARS)}\` showed: ${saw ?? '(nothing)'}`;
  }
  return saw === null ? head : `${head}, ${saw}`;
}
