# assay: cost and harness-use columns

For new pairs use [the dated cold-turn reconciliation](cold-turn-reconciliation.md).
It reproduces the earlier table, distinguishes the three estimators and specifies
the calibration and session boundaries for the new screen. Historical values below
retain their original definitions.

*Written 2026-12-07. Adds columns to the `assay` table agreed in the successor plan (holdout
score, false passes, cost, time, run count). Prompted by Philipp Schmid's harness comparison
(Google DeepMind, "give your model a computer, not a toolbox"). His point: harnesses that tie on
accuracy can differ about 2x on cost, and a score-only table hides that.*

assay ranks by quality first (holdout score, false passes), then cost. None of these columns
change that order. They break cost down so a tie on quality can still be told apart, and so
the tool-set question can be answered from data instead of literature.

## Source

Every column comes from a run's `trajectory.jsonl`, which records:

- `response_received`: one per model turn: `input_tokens`, `output_tokens`, `first_chunk_ms`,
  `duration_ms`
- `tool_call`: `name` and `input`

So no new run is needed for the columns marked **now**.

**Limit:** a `claude_cli` seat's trajectory has no tool inputs (`src/changes.ts:25`). The
harness-use columns exist only for local and API seats. For a Claude seat, assay prints `n/a`,
not 0.

## Columns

| Column | Definition | When |
|---|---|---|
| **turns** | Count of `response_received` (builder seat only; other seats are reported separately) | now |
| **input tokens** | Sum of `input_tokens` over turns. On Ollama this is each request's full size, cached or not (it grows turn by turn), so it measures what was sent, not what was computed | now |
| **output tokens** | Sum of `output_tokens` | now |
| **calls/turn** | `tool_call` count ÷ turns. Above 1 means the model batches calls into one turn | now |
| **cmds/bash** | Mean commands per `bash` call. Split the command on `&&`, `\|\|`, `;` and newlines; count a pipeline as one, a heredoc body as one, and drop a leading `cd`. The talk's capability signal: 1.3–1.8 for a weaker model, 2.2–3.7 for a stronger one | now |
| **edit route** | Share of file changes made through `write_file`/`edit_file` versus through `bash` (redirects, heredocs, `sed -i`, inline scripts that write). Shows whether the model uses the structured tools it has | now (bash side is a heuristic) |
| **cold turns** | Turns past 8k input tokens whose wait for the first token is well above (about 2x) what prefilling only the tokens added since the previous turn would take at the calibrated prefill rate, meaning the server read most of the request again instead of reusing its cached prefix. Measuring against a full prefill flagged warm turns that added a large block (m09's turn 2 in the first smoke run: 4.7k new tokens, 37 s). Set the rate from the model's calibration file, not from a constant | now, approximate |
| **reuse rate** | 1 − (tokens actually prefilled ÷ `input_tokens`). Needs Ollama's real prefill count per turn, which the trajectory doesn't carry | needs logging (below) |

The run's cost in dollars stays as already planned; for local seats it is $0, and the columns
above are where its cost shows.

## A first pass, on runs already on disk

Run over `scratch/shinbun-tasks/thread-fix/state/*` (local builder, threading fix). The cold
threshold is a crude 0.5 ms per token, not the calibrated rate:

| run | turns | calls/turn | cmds/bash | edit-tool calls | input tokens | cold turns |
|---|---|---|---|---|---|---|
| a2 | 54 | 1.35 | 2.35 | 9 | 1.33M | 17 |
| a3 | 81 | 1.28 | 2.00 | 13 | 2.00M | 28 |
| a4 | 159 | 1.33 | 2.53 | 31 | 4.10M | 63 |
| a5 | 104 | 1.16 | 1.85 | 19 | 2.72M | 36 |
| a6 | 136 | 1.10 | 1.93 | 25 | 3.27M | 48 |
| c1-base | 132 | 1.02 | 2.47 | 23 | 5.09M | 54 |
| c1-cal | 159 | 0.98 | 1.87 | 0 | 4.28M | 59 |

Two readings, both to confirm before relying on them:

1. **About a third or more of turns look cold.** The trim is designed to keep the prefix stable
   between its coarse steps (`src/builder/trim.ts`), so this is either the trim moving more
   often than intended, the server evicting its cache, or the threshold being wrong. In a5 one
   cold turn follows a trim step directly (step 16: 39.6k → 14.4k input tokens, 51 s to first
   token). That part is expected. The rest is not explained yet. Check against the calibrated
   prefill rate first.
2. **cmds/bash sits at about 1.9–2.5** for the local model. That is between the talk's weak and
   strong figures, so the data neither rules out nor supports a bash-only arm. That arm belongs in
   the corpus phase, not in volley's current local eval.

## Logging needed for reuse rate

Ollama returns `prompt_eval_count` and `prompt_eval_duration` per response. `src/cost.ts` already
reads `prompt_eval_duration`, but neither field reaches `response_received`. Carrying
`prompt_eval_count` through, as something like `prefilled_tokens`, makes reuse exact and retires
the cold-turn heuristic. Check first whether Ollama counts cached tokens in `prompt_eval_count`
on the pinned server version: the per-turn numbers above suggest the reported input count
includes them.

## Not here

- A harness-variant axis (full tools / bash + read / bash only) is a corpus-phase setting.
  Changing the builder's tools would touch D8 (local-tool-loop) and needs Rob's call.
- Volley's local eval plan keeps its arms and decision rules. These columns can be reported
  alongside it as qualifying data only, if Rob wants them there.
