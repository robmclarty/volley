# Steps that fit 32k, and a builder that stops re-reading

A design proposal (2026-12-07). Nothing here is built. Every mechanism below changes `src/`, so
each one is Rob's call. No model was called; the only server access was read-only (`ollama ps`,
logs on a Mac mini).

**Short answer.** Yes on both. A step can be sized so its reading fits a 32k budget, and the
harness can do most of the reading for the builder. Most of the work is plumbing around pieces
volley already has: the contract seat, the step ledger, the trim, notes and the read window.

## What the data shows

Source: 15 local runs (qwen3.8:27b-mlx on the mini) in `scratch/shinbun-tasks/thread-fix/state/`
and the reckon runs (a1, d1, e1), 40 builder sessions, 1,369 turns, 124,820 s (34.7 h) of builder
wall time. Scripts: `/tmp/ctxstudy/{an,cold,explore,multi}.py`, re-run for this note.

**Where the minutes go.**
- Waiting for the first token (prefill) is 55% of wall time; generation is the other 45%.
- Reading before the first edit is 44% of wall time (54.7k s). Median request size at the first
  edit is 29.7k tokens (p75 43.7k). Reading alone fills a 32k budget before any work starts.
- 70 to 95% of a session's tool-result chars are reads. A shinbun step session reads 75 to 150k
  chars (about 20 to 40k tokens).

**Re-reads.**
- Across steps: later sessions re-read what earlier ones read. That is 23% of all read chars,
  and 50 to 70% in sessions 2+ of stepped runs (a3 69%, a4 53%). The ledger keeps 600 chars of a
  session's closing words, the changed files and the check result, and drops the builder's own
  `note` calls.
- Within a session: `test/stages/thread.test.ts` was read 21 times in a5 s1, and
  `src/services/db.ts` 14 times in a4 s5.
- Batching: read-only calls bypass the one-call-per-turn cap, and each gets its own 16 KB window.
  125 of 360 reading turns batched reads; 86 turns added more than 24k chars, which is 64% of all
  read chars.

**Cold turns.** Fit of prefill time: about 2.5 ms/token plus 0.16 ms per 1k tokens of depth. By
that fit 275 of 1,369 turns (20%) re-prefilled from the start, losing about 46.5k s (37% of wall
time; assay-metrics' "about a third" holds). By cause:

| cause | turns | seconds lost | share of the loss |
|---|---:|---:|---:|
| request over 40k tokens | 96 | 31.4k | 67% |
| just after a trim | 55 | 7.7k | 16% |
| unexplained, mostly small requests | 124 | 7.5k | 16% |

The dominant cause is sessions passing the server's roughly 41k resumable depth, not the trim.
- a4 s4: five turns of batched reads took it from 9k to 42k tokens. The trim (every 8th turn,
  keeping 6) could not cut until turn 14, so 9 turns at 42 to 50k waited 300 to 387 s each.
- a4 s3: an unwindowed `search_files` returned 222k chars (91k-token request). Commit 2637d88
  already fixes that.
- a1, d1, e1 (reckon) ran untrimmed to 64-71k tokens and lost 40 to 45% of wall time to cold turns.
- The stable prefix (system, task, brief) is already reused across step sessions: first turn 3 to
  23 s after session one, against 56 s cold.
- The server: Ollama 0.40.21, MLX runner, context 131072, parallel 1; logs show an MLX update
  (0.32.4 to 0.32.5). So 41k is not `num_ctx`, and the calibration that found it was never saved
  to disk (only the CHANGELOG has it). Another client on the network calls `/api/chat` about
  hourly during runs; with one cache slot each call costs the builder a cold turn.
- Chars per token, measured: 3.7 to 4.0. The trim counts 4.

**The steps themselves.** `kept_steps` (src/contract/run.ts) cuts every step at 1,200 chars:
9 of 19 steps in a3, a4, a5, a6 and a3c end mid-sentence (a4: 4 of 5, one ending "do not import
Effe"). The step prompt says "Fewer, larger steps are better" and names paths with no line ranges;
nothing in it is about size or context.

## Mechanisms, ranked by expected gain per effort

| # | mechanism | effort | targets | where (Map) | keyframes | Rob? |
|---|---|---|---|---|---|---|
| 0 | fix step truncation | trivial | lost instructions | M8 (verify) | D16 | no (a bug) |
| 1 | hard ceiling + per-turn read budget | small | over-40k loss, 25% of wall | M3 (builder) | D8, D2 | yes |
| 2 | per-step read set, measured and prefetched | medium | 44% reading, cross-step re-reads | M8, M3 | D16, C12 | yes |
| 3 | carry `note` calls into the ledger | small | cross-step re-reads | M3 | D16, D2 | yes |
| 4 | per-step signature map in the prefix | small-medium | orientation reads | M3 | D16 | yes |
| 5 | cache hygiene + logging | free / small | 7.5k s unexplained | M7 (engine) | none | infra |
| 6 | leave `num_ctx`; re-calibrate | none | a wrong 41k | M7 | none | model call |

**0. Fix the truncation.** Raise or drop `STEP_MAX_CHARS`, or better, give each step structured
fields (`do`, `check`, `reads`) so the prose stays short and the paths are data. In
`src/contract/run.ts` and `src/contract/schema.ts`. Within D16 as written.

**1. A ceiling and a shared read window.** (a) Once the estimated request passes a ceiling
(about 30k for a 32k target, set from calibration), the trim may cut at any turn boundary and keep
the last 2 turns, not only every 8th keeping 6. (b) All read-only calls in one turn share one 16 KB
window instead of one each. In `src/builder/trim.ts` and the local tool loop in `src/builder.ts`.
D8's one change per turn is untouched; this caps reads per turn the same way. Caveat: tighter
stubbing alone made c1-cal re-read for 159 turns and never edit. Pair it with 2 or 3, and stub a
read to "you read X lines a-b; see your notes" rather than to nothing.

**2. A per-step read set.** The spec seat (opus has already read these files) gives each step
`reads: [{path, from, to}]`. The harness measures them at 3.8 chars/token. Budget for 32k: about
9k base prefix (system, tools, task, brief, ledger), up to 12-13k of reads, at least 10k of working
room (edits, 16 KB check output, notes). A step over budget goes back to the seat once to be split;
a second overrun runs as is and is logged. The excerpts go in the step's first message after the
ledger, so the stable prefix stays cached. Shinbun check: the ranges the fix needs total about
37k chars (about 10k tokens), against the 75-150k the builders read. C12 applies: the harness must
refuse any `reads` path under a holdout, the same way the seats are held from it. D16 says the
larger model lays out the work; it does not yet say it chooses what the builder sees first, so
this extends D16 and wants a ruling.

**3. Notes into the ledger.** `notes_of()` (src/builder/notes.ts) already collects a session's
notes; add them to its `StepEntry` as "where things are", capped (say 1,200 chars). D2 allows the
harness's carried state; D16 already names the ledger. Worth less once 2 exists.

**4. Signature map.** Exported signatures of all 43 shinbun `src` files are 16k chars (about
4.5k tokens), too much of 32k; for the 3 task files, 2.3k chars (about 650 tokens). Put only the
step's files' signatures in the stable prefix. Overlaps with 2; build only if 2 leaves orientation
reads.

**5. Cache hygiene.** Keep the other client off the mini during runs (free). Log Ollama's
`prompt_eval_count` per turn (assay-metrics already proposes it) so the 124 small cold turns get a
cause before anyone designs for them. In `src/engine.ts`.

**6. Leave `num_ctx` alone.** Ollama silently truncates the front of an overflowing request, and a
per-request `num_ctx` that differs from the loaded one reloads the model. Enforce the budget in
volley (1 and 2), and re-run `volley calibrate` on Ollama 0.40.21 / MLX 0.32.5, saving the file,
to re-measure the 41k depth. That is a model call, so Rob's to run.

**Outside the question.** Generation is 45% of wall time, and qwen's thinking reaches 3-5k output
tokens on some turns. A no-think setting (volley has none) is a separate lever worth one
calibrate-style measurement.

## How a quick-signal run would test it

A third arm, **steps-fit**, beside bare and steps-probe in `research/quick-signal-plan.md`:
same micro tasks, same opus probe, same 20-minute cap, volley built from a branch carrying 0, 1
and 2 (3 if cheap). The gauntlet runner takes it as one more `--arms` value pointing at that build.

- **Read:** hidden-score wins/losses/ties against steps-probe, and the "now" columns from
  assay-metrics: turns, input tokens, cold turns, reading share before the first edit, re-reads.
- **Promising:** no hidden-score losses against steps-probe, and median wall time or input tokens
  down by a third. The plan's 8-of-non-tied rule decides accuracy; this arm is mostly a cost test.
- **Caveat:** micro tasks are single defects that may already fit 32k, so steps-fit could tie on
  both counts there. If it does, one shinbun thread-fix run per arm (where a4 s4 and a3c s3/s4 blew
  past 40k) is the place it should show. Order: run bare and steps-probe on today's volley first as
  the baseline, then steps-fit.

## Open questions

| id | question | lean |
|---|---|---|
| CF1 (arms-baseline) | Do the two quick-signal arms run today's volley or the reworked one? | Today's; steps-fit is the third arm |
| CF2 (truncation-fix) | Land fix 0 now, before the arms, since it is a bug? | Yes, but it changes steps-probe; land after the baseline arms |
| CF3 (ceiling-trim) | Let the trim cut at any turn past a ceiling, keeping 2 turns? | Yes, with stubs that point at notes |
| CF4 (shared-read-window) | One 16 KB read window per turn, shared by all read calls? | Yes |
| CF5 (seat-picks-reads) | May the spec seat choose what the builder reads first (extends D16)? | Yes, holdout paths refused per C12 |
| CF6 (step-budget) | Budget split for 32k: 9k prefix / 12-13k reads / 10k working room? | Yes, from calibration, not constants |
| CF7 (notes-ledger) | Carry `note` calls into the step ledger? | Yes, capped |
| CF8 (recalibrate) | Re-run and save `volley calibrate` on the current Ollama/MLX? | Yes, before steps-fit runs |
| CF9 (no-think) | Measure a no-think setting for qwen as a separate lever? | Later, one measurement |
| CF10 (other-client) | Keep the other client off the mini during runs? | Yes |
