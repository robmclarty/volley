# Cold turns in the quick-signal screen

17 December 2026. Read-only analysis of saved trajectories. No provider was
called. I kept the source records and the earlier publications unchanged.

**Use `calibrated-prefix-v2` for new comparisons.** The same m09 trajectory
gives one cold turn under the smoke run's whole-request threshold and zero
under the driver’s estimate after allowing for the large new read. The change
measures a choice of estimator. It says nothing about a speedup. No trajectory
here records how many tokens the server actually read again.

## What survives on disk

- `scratch/micro/results.jsonl` has one record, `qs-m09-b1`. At Volley
  `2637d88` it passed 491/491 from 487, in 179.93 s, $0 provider cost.
  The record says one cold turn. The trajectory has 8 local turns, 97,193
  input and 1,801 output tokens, a peak of 15,392 and a first edit attempt
  at 136.738 s. No repeat among 640 lines read through `read_file`.
  Its prompt predates the revision and its trim was 50,000.
- `~/volley-eval/runs/qs-m01-b1` has a summary marked `interrupted` after
  169.718 s and a `run_end` reporting SIGTERM. Five responses, peak 15,320,
  no edit attempt, 782 lines read with no repeats. The sixth request aborted.
  The trim was 28,000. No score or completed iteration.
- Neither is a counted run in the [paired screen](quick-signal-plan.md).
  No steps-probe, replay or control row was present. The micro bare arm permits
  ten iterations, independent of the proposed one-session Claude comparison.

## Where the numbers diverge

| Saved trajectory | Turns | 0.5 ms/token | Whole request | Calibrated prefix v2 |
| --- | ---: | ---: | ---: | ---: |
| a2 | 54 | 17 | 1 | 1 |
| a3 | 81 | 28 | 2 | 0 |
| a4 | 159 | 63 | 27 | 24 |
| a5 | 104 | 36 | 6 | 4 |
| a6 | 136 | 48 | 11 | 9 |
| c1-base | 132 | 54 | 15 | 14 |
| c1-cal | 159 | 59 | 16 | 16 |
| Seven runs above | 825 | 305 | 78 | 68 |
| All 15 context-study runs including those seven | 1,369 | 556 | 135 | 111 |
| qs-m09-b1 | 8 | 3 | 1 | 0 |
| qs-m01-b1 partial | 5 | 3 | 1 | 0 |

The [assay table](assay-metrics.md) reproduces exactly in all seven rows
when input exceeds 8,000 tokens and first-token milliseconds exceed half
the input token count. This crude cutoff fires on many ordinary reads.

The [context study](context-fit-steps.md) used another fit, approximately
2.5 ms/token plus 0.16 ms per thousand of depth. Its 275 cold turns and 46.5k s
estimated loss remain historical estimates. The sample matches 15 runs,
40 sessions, 1,369 responses and 124,820.313 s of summed response duration.
The cited `/tmp/ctxstudy` scripts are absent, so the fit and its classification
cannot be reproduced exactly from that note. Applying the saved calibration
below to the same sample gives 111 flagged turns (8.1%). The driver before
the session reset gave 114, including the first turns of later sessions on
a3c, a4 and a5. The estimates use different speed curves and thresholds.
Treat the prior 37% loss as a hypothesis when judging a new technique.

The on-disk calibration at `2026-12-04T01:28:40.985Z` for
`qwen3.8:27b-mlx` on the mini says 60,015 resumable tokens.
The request at 69,655 resumed from 60,015. The next two failed to resume.
[Volley's calibration](../src/builder/calibrate.ts) records the previous
depth on success. The approximately 41k result in the context study and
changelog has no matching saved calibration here. Neither is a present-day
guarantee. Preserve the file before any later calibration because the filename
is tied to the endpoint and model. Keep the same calibration across matched
arms. Its SHA-256 is
`987b205f3cc7b30497d149f3b17ef8c9e5ea68f3731c641689154cc1a8fb1b93`.

## Measurement for new pairs

Gauntlet's `driver/lib/micro_metrics.mjs` records the method, thresholds,
measurement date and rate points with the metrics. Use its exact rule in
place of the approximate “about 2x” wording in the assay note.

1. Each positive rate is 1,000 times added tokens divided by first-token
   milliseconds, attached to the measured depth. Interpolate rates linearly,
   holding the end values flat. Estimate prefill time `P(a,b)` over depths a
   to b in slices of at most 1,000 tokens, summing milliseconds using each
   midpoint's rate.
2. Ignore the first response of each fresh session and inputs up to 8,000.
   Let `n` be input tokens now and `p` previous input plus previous output.
   When `n >= p`, flag a turn if `first_chunk_ms - P(p,n) >= 0.5 * P(0,p)`.
   For a shorter request use the whole-request rule
   `first_chunk_ms >= 0.5 * P(0,n)`, since trimming can change the prefix.
   Missing calibration yields an unavailable estimate. A latency spike or
   other client can trigger this proxy. It cannot measure cache reuse exactly.
3. For m09 turn 2, p = 3,501 and n = 8,122. The observed 37,328 ms exceeds
   half the full estimate of 59,730 ms. Subtracting the 34,032 ms for 4,621 new
   tokens leaves 3,296 ms, below half the 25,707 ms prefix estimate. This
   single turn accounts for the stored one versus recomputed zero.
4. First edit is elapsed time from the first local response's request start to
   the first `edit_file`, `write_file` or write-like shell call. It measures an
   attempt and includes intervening work. A run with no edit reports n/a.
   The read counts use unchanged overlapping `read_file` output at the same
   path and line number, with cross-session repeats counted separately.
   Shell reads and aliases can escape this measure. Peak input, input at
   first edit and requests above 32,768 indicate pressure. The 28,000 trim
   setting cannot guarantee a ceiling.

None of these counts decides the winner. Hidden cases do. The report separately
counts newly failing cases, guards, and claims of success with misses. It uses
the [long plan](volley-local-eval-plan.md) false-pass threshold of **below
95%** (466 or fewer out of 491). Eight of the twelve seeds already clear that
threshold. Every archived seed log had exactly the failed case IDs in its
task record and no failing guard. This checks the saved logs only. Revalidate
the seeds under the final scoring environment before spending.
Look at every miss as well. A capped run keeps its independent score. A scorer
timeout scores zero with unknown guards, which prevents a clean replay verdict.
Report replay gains against the frozen build separately from wins against
the same build with one extra fix and no report.

## Reproduction

From the Gauntlet checkout, using the original saved paths. Columns are
run, trajectory SHA-256 prefix, sessions, turns, three cold estimates in
table order, summed duration in ms, first attempted edit in ms, repeated
lines and lines read. The calibration hash must match above. [D2 (fresh-context)]
[C4 (baseline-arm-stays)] [C12 (hidden-holdout)]

```sh
node --input-type=module <<'JS'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { builder_metrics, parse_jsonl, read_points, full_prefill_ms } from './driver/lib/micro_metrics.mjs'

const read = p => readFileSync(p, 'utf8')
const hash = x => createHash('sha256').update(x).digest('hex')
const raw = read(homedir() + '/.local/state/volley/calibration/<mini>_11434-qwen3.8_27b-mlx.json')
console.log('calibration', hash(raw))
const calibration = JSON.parse(raw)
const points = read_points(calibration)
const old = 'a2 a2c a3 a3c a4 a5 a6 c1 c1-base c1-cal c1-stalled u1-stalled a1 d1 e1'.split(' ')
for (const id of [...old, 'qs-m01-b1', 'qs-m09-b1']) {
  const folder = ['a1', 'd1', 'e1'].includes(id) ? 'local' : 'shinbun-tasks/thread-fix'
  const root = id.startsWith('qs-') ? homedir() + '/volley-eval/runs/' + id
    : '../../scratch/' + folder
  const text = read(root + '/state/' + id + '/trajectory.jsonl')
  const events = parse_jsonl(text)
  const eligible = events.filter(t => t.kind === 'response_received' && t.input_tokens > 8000)
  const crude = eligible.filter(t => t.first_chunk_ms > 0.5 * t.input_tokens).length
  const whole = eligible.filter(t => t.first_chunk_ms >= 0.5 * full_prefill_ms(points, t.input_tokens)).length
  const m = builder_metrics(events, { calibration })
  console.log(id, hash(text).slice(0, 12), m.sessions, m.turns, crude, whole, m.cold_turns,
    m.builder_ms, m.first_edit_ms, m.repeated_lines, m.read_lines)
}
JS
```
