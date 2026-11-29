/**
 * Live output renderer: consumes `StreamChunk`s from each
 * `generate` call plus volley's own phase/cost lines, and writes human
 * progress to stderr. Streaming is a display concern only — the trajectory
 * jsonl is the durable record.
 */
import type { StreamChunk } from 'fascicle';
import { format_attention } from '../attention.js';
import type { ClimbReason, LadderRung, RunResult } from '../types.js';
import {
  GLYPH_COST,
  GLYPH_ERR,
  GLYPH_OK,
  GLYPH_PHASE_FAIL,
  GLYPH_PHASE_OK,
  GLYPH_PHASE_START,
  GLYPH_TOOL,
  VERBOSE_TRUNCATE_CHARS,
  dim,
  format_item,
  format_rung,
  format_usd,
  one_line,
  paint,
  summarize_value,
  truncate,
} from './format.js';
import type { Role } from './format.js';

/** `protocol` is `volley run --protocol runciter.run/1`: the quiet mode's
 * human lines, with runciter's typed lines (`runciter.progress` for each
 * phase, `runciter.usage` for each iteration) in place of the phase and cost
 * lines. */
export type RenderMode = 'default' | 'verbose' | 'quiet' | 'json' | 'protocol';

export type RendererOptions = {
  mode: RenderMode;
  show_thinking: boolean;
  color: boolean;
  max_cost_usd: number | null;
  /** The run's iteration cap, the `total` of each `runciter.progress` line in
   * protocol mode. */
  max_iterations?: number;
  /** Where the run's trajectory is written, named when verbose output is cut
   * short (default: "the run's trajectory.jsonl"). */
  trajectory_path?: string;
  write?: (text: string) => void;
};

export type Renderer = {
  builder_chunk: (chunk: StreamChunk) => void;
  critic_chunk: (chunk: StreamChunk) => void;
  tester_chunk: (chunk: StreamChunk) => void;
  phase_start: (iteration: number, phase: Role) => void;
  phase_end: (iteration: number, phase: Role, ok: boolean, detail?: string) => void;
  /** The rung this iteration's build runs at, its model, its effort or both,
   * one line per build when a ladder is set. */
  rung: (iteration: number, rung: LadderRung, climbed: ClimbReason | null) => void;
  cost_line: (iteration: number, phase: Role, phase_cost: number | null, run_total: number) => void;
  info: (message: string) => void;
  warn: (message: string) => void;
  error: (message: string) => void;
  final_summary: (result: RunResult) => void;
};

export function create_renderer(options: RendererOptions): Renderer {
  const write = options.write ?? ((text: string) => process.stderr.write(text));
  const { mode, color } = options;
  const see_trajectory = `see ${options.trajectory_path ?? "the run's trajectory.jsonl"}`;
  const silent = mode === 'json';
  const streaming = mode === 'default' || mode === 'verbose';
  const protocol = mode === 'protocol';

  // Tracks whether streamed prose left the cursor mid-line, so glyph lines
  // start on their own line.
  let mid_line = false;

  // In protocol mode, the iteration the phases are in and the run's spend so
  // far, for the `runciter.usage` line each iteration ends on.
  let current_iteration = 0;
  let run_spend = 0;

  const line = (text: string): void => {
    if (silent) return;
    write(`${mid_line ? '\n' : ''}${text}\n`);
    mid_line = false;
  };

  /** One of runciter's typed stderr lines (its spec §5.4), which it reads into
   * the run's live state. */
  const typed = (value: Record<string, unknown>): void => {
    line(JSON.stringify(value));
  };

  /** A `runciter.progress` line: `done` is the rounds already finished, never
   * below 0, since runciter drops a negative one (D7 (progress-from-zero)). A
   * phase before the first build (the contract seat, the tester), which the
   * phases call iteration 0, says its own name and carries no `total`, since
   * a count of rounds says nothing about a phase that comes before them. */
  const progress = (n: number, message: string): void => {
    if (n < 1) {
      typed({ type: 'runciter.progress', message, done: 0 });
      return;
    }
    typed({
      type: 'runciter.progress',
      message: `iteration ${String(n)}: ${message}`,
      done: n - 1,
      ...(options.max_iterations !== undefined ? { total: options.max_iterations } : {}),
    });
  };

  const chunk_renderer = (role: Role) => (chunk: StreamChunk): void => {
    if (!streaming) return;
    switch (chunk.kind) {
      case 'text': {
        write(paint(role, chunk.text, color));
        mid_line = !chunk.text.endsWith('\n');
        return;
      }
      case 'reasoning': {
        if (!options.show_thinking) return;
        write(dim(chunk.text, color));
        mid_line = !chunk.text.endsWith('\n');
        return;
      }
      case 'tool_call_end': {
        const summary =
          mode === 'verbose'
            ? truncate(
                JSON.stringify(chunk.input, null, 2) ?? '',
                VERBOSE_TRUNCATE_CHARS,
                see_trajectory,
              )
            : summarize_value(chunk.input);
        line(`${GLYPH_TOOL} ${paint(role, chunk.id, color)} ${summary}`);
        return;
      }
      case 'tool_result': {
        const ok = chunk.error === undefined;
        if (mode === 'verbose') {
          const body = ok ? summarize_output(chunk.output) : chunk.error?.message ?? '';
          line(`${ok ? GLYPH_OK : GLYPH_ERR} ${truncate(body, VERBOSE_TRUNCATE_CHARS, see_trajectory)}`);
        } else {
          line(`${ok ? GLYPH_OK : GLYPH_ERR} ${ok ? '' : summarize_value(chunk.error?.message)}`);
        }
        return;
      }
      case 'tool_call_start': {
        line(`${GLYPH_TOOL} ${paint(role, chunk.name, color)} …`);
        return;
      }
      default:
        return;
    }
  };

  return {
    builder_chunk: chunk_renderer('builder'),
    critic_chunk: chunk_renderer('critic'),
    tester_chunk: chunk_renderer('tester'),
    phase_start: (n, phase) => {
      if (mode === 'json') return;
      if (protocol) {
        // A phase of the next iteration: the last one has ended, with its spend.
        if (n > current_iteration && current_iteration > 0) {
          typed({ type: 'runciter.usage', cost_usd: run_spend });
        }
        current_iteration = Math.max(current_iteration, n);
        progress(n, phase);
        return;
      }
      line(paint(phase, `${GLYPH_PHASE_START} [iter ${String(n)}] ${phase}`, color));
    },
    phase_end: (n, phase, ok, detail) => {
      if (mode === 'json') return;
      if (protocol) {
        progress(n, `${phase} ${detail ?? (ok ? 'done' : 'failed')}`);
        return;
      }
      const glyph = ok ? GLYPH_PHASE_OK : GLYPH_PHASE_FAIL;
      const suffix = detail !== undefined ? ` — ${detail}` : '';
      line(paint(phase, `${glyph} [iter ${String(n)}] ${phase}${suffix}`, color));
    },
    rung: (iteration, rung, climbed) => {
      line(paint('builder', `  [iter ${String(iteration)}] ${format_rung(rung, climbed)}`, color));
    },
    cost_line: (iteration, phase, phase_cost, run_total) => {
      if (mode === 'json') return;
      if (protocol) {
        run_spend = run_total;
        return;
      }
      const cap = options.max_cost_usd !== null ? ` / ${format_usd(options.max_cost_usd)}` : '';
      line(
        paint(
          'cost',
          `${GLYPH_COST} [iter ${String(iteration)}] [${phase}] phase: ${format_usd(phase_cost)} | run: ${format_usd(run_total)}${cap}`,
          color,
        ),
      );
    },
    info: (message) => {
      line(message);
    },
    warn: (message) => {
      line(paint('critic', `warning: ${message}`, color));
    },
    error: (message) => {
      if (silent) {
        // Errors still surface in json mode — stderr stays human, stdout machine.
        write(`error: ${message}\n`);
        return;
      }
      line(paint('error', `error: ${message}`, color));
    },
    final_summary: (result) => {
      if (silent) return;
      if (protocol) {
        // The last iteration's end, with the run's tokens beside its spend.
        typed({
          type: 'runciter.usage',
          cost_usd: result.total_cost_usd,
          input_tokens: result.total_usage.input_tokens,
          output_tokens: result.total_usage.output_tokens,
        });
      }
      line('');
      line(`run ${result.run_id}: ${result.status}`);
      // A full run that stopped for a person says why, first.
      if (result.needs_person !== undefined) line(`needs a person: ${result.needs_person.line}`);
      const verify = result.verify;
      // A full run (`--verify always`) carries its first-green hidden count,
      // null or not; no other run does.
      const full = result.mode === 'run' && result.hidden_first_green !== undefined;
      if (full) line(`iterations: ${String(result.iterations_completed)}`);
      if (verify !== undefined) {
        // A verify has no builder or critic, and a full run no critic: the
        // verdict is the harness's tally.
        const { counts } = verify;
        line(
          `verdict: ${verify.status} | items: ${String(counts.pass)} pass, ${String(counts.fail)} fail, ` +
            `${String(counts.cannot_verify + counts.no_result)} not verified | findings confirmed: ${String(counts.findings_confirmed)}`,
        );
        verify.reasons.forEach((reason) => line(`  ${reason}`));
      } else if (!full) {
        line(
          `iterations: ${String(result.iterations_completed)} | verdict: ${result.final_verdict ?? 'n/a'}`,
        );
      } else {
        line('verdict: none, no round reached the verifier');
      }
      if (full) {
        const hidden = result.hidden_first_green ?? null;
        line(
          hidden === null
            ? 'hidden tests at the first green gate: none ran'
            : `hidden tests at the first green gate: ${String(hidden.passed)} of ${String(hidden.total)} passed (iteration ${String(hidden.iteration)})`,
        );
      }
      // The seed-form re-run of the gate: a red one is among the reasons
      // above, so here go where its output is and the tail the verdict
      // carries, since an assertion's message sits above its stack; a green
      // one gets its one line.
      const standing = verify?.standing_tests;
      if (standing?.outcome === 'green') {
        line(`standing tests: green in their seed form, so the build's edit changed nothing they saw: ${standing.files.join(', ')}`);
      } else if (standing?.outcome === 'red') {
        line(`standing tests: red in their seed form; the whole output is in ${standing.output ?? 'the run folder'}/, and it ends:`);
        (standing.tail ?? '').split('\n').forEach((text) => line(`  | ${text}`));
      }
      (verify?.refuted ?? []).forEach((refuted) =>
        line(`refuted: ${one_line(refuted.subject, 80)}, \`${one_line(refuted.command, 120)}\`: ${one_line(refuted.reason, 120)}`),
      );
      (result.ledger ?? []).forEach((entry) =>
        line(`ledger: ${one_line(entry.slug, 80)} at ${one_line(entry.file, 120)}:${String(entry.line)}, ${one_line(entry.text, 120)}`),
      );
      // The reasons a person might look, after everything they are read
      // from. A full run always says, so none raised reads as none, and no
      // reason moved the status above (D64 (attention-reasons)).
      const attention = result.attention;
      if (attention !== undefined) {
        line(
          attention.length === 0
            ? 'attention: none'
            : `attention: ${String(attention.length)} reason(s) a person might look; the status stands as it is`,
        );
        attention.forEach((reason) => line(`  ${one_line(format_attention(reason), 240)}`));
      }
      if (result.mode === 'verify' && verify !== undefined) {
        line(
          paint(
            'cost',
            `${GLYPH_COST} total: ${format_usd(result.total_cost_usd)} (contract ${format_usd(verify.contract_cost_usd)}` +
              `${verify.contract_source === 'given' ? ', given' : ''}, verifier ${format_usd(verify.verifier_cost_usd)})`,
            color,
          ),
        );
      } else if (full) {
        line(
          paint(
            'cost',
            `${GLYPH_COST} total: ${format_usd(result.total_cost_usd)} (builder ${format_usd(result.builder_cost_usd)}, ` +
              `contract ${format_usd(result.contract_cost_usd ?? 0)}, tester ${format_usd(result.tester_cost_usd)}, ` +
              `verifier ${format_usd(result.verifier_cost_usd ?? 0)})`,
            color,
          ),
        );
      } else {
        line(
          paint(
            'cost',
            `${GLYPH_COST} total: ${format_usd(result.total_cost_usd)} (builder ${format_usd(result.builder_cost_usd)}, critic ${format_usd(result.critic_cost_usd)}` +
              `${result.tester_cost_usd > 0 ? `, tester ${format_usd(result.tester_cost_usd)}` : ''})`,
            color,
          ),
        );
      }
      line(
        `tokens: ${String(result.total_usage.input_tokens)} in / ${String(result.total_usage.output_tokens)} out`,
      );
      line(`state: ${result.run_state_dir}`);
      // Last, so stderr ends on the verdict's items, one line each.
      (verify?.items ?? []).forEach((item) => line(format_item(item)));
    },
  };
}

function summarize_output(output: unknown): string {
  if (typeof output === 'string') return output;
  try {
    return JSON.stringify(output) ?? '';
  } catch {
    return String(output);
  }
}
