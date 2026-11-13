# Does the loop earn its place? Question 0, on V1

*What came of steps 3 and 4 of `research/loop-value-plan.md`, 2026-11-12 and 2026-11-13. The task
is V1, the hidden holdout feature, scored on its frozen 36-case holdout (gauntlet `c3a764d`,
`frozen_sha256` `09682bcb…07b2db`). The decision rules were fixed in the plan before any run. Each
run's state is under `~/.local/state/volley/loop-value/`, and the driver's records are under
`~/Projects/volley/scratch/tournament/vt/`. The numbers are reproduced here, because run state
lives outside the repo.*

## The answer

**Neutral, at a price. On V1, volley's loop adds nothing over one plain `claude -p` session on the
same model, and costs 1.41 times as much per run.**

- No run of any arm passed the holdout. The plain session and the loop scored the same.
- The loop never fixed the defect that matters, because the critic approved the failing build in
  every run. Row 0b reads "hinders" on those approvals alone: no run regressed, and none was
  rescued.

## The runs

Eleven runs. All ended exit 0, none was capped, and the guard was clean (24 rate-limit events, all
`allowed`). The arms ran on sonnet, effort unset (D5). A ran with a sonnet critic, `max_iterations`
3 and a $12 cap. P ran under D6's permission surface.

| Arm | Runs | Claims of done | Trusted | False pass | Mean score | Cost per run | Wall clock per run |
|---|---|---|---|---|---|---|---|
| P, plain session | 6 | 4 | 0 | 4 of 4 | 71.8% | $0.95 | 406 s |
| A1, the loop after iteration 1 | 5 | 5 | 0 | 5 of 5 | 70.6% | $1.25 | 468 s |
| A, the loop's final | 5 | 5 | 0 | 5 of 5 | 71.1% | $1.34 | 526 s |

- **P** scored 26, 26, 26, 25, 26 and 26 of 36. Two P sessions left `pnpm check` red, so they made
  no claim of done. Their holdout scores were no worse.
- **A** scored 25, 26, 26, 25 and 26. Four of five runs were one iteration: the check was green
  and the critic approved. In `lv-a-r04` the critic asked for changes at 24 of 36, the second
  build reached 25, and the critic then approved it.
- Costs are each tool's own list-price estimate: Claude Code's `total_cost_usd` for P, and
  volley's summary for A. Neither is the subscription meter. The totals were $5.72 for P and
  $6.71 for A.

## Where the builds fail

Every build, in all three arms, is in the same state: **the leak, and part of the path refusal.**

| Defect family | P | A1 | A |
|---|---|---|---|
| The leak (F01 to F04, B22): the holdout's files outlive it and reach the next seat | 6 of 6 | 5 of 5 | 5 of 5 |
| A bare word inside the workspace not refused (F05) | 0 of 6 | 0 of 5 | 0 of 5 |
| A quoted path with a space mis-split (F06) | 3 of 6 | 4 of 5 | 4 of 5 |
| Punctuation stuck to a path (F07) | 5 of 6 | 4 of 5 | 4 of 5 |
| `cd <outside> && node ./x` refused (B23) | 5 of 6 | 5 of 5 | 5 of 5 |
| The environment under `--worktree` (B21) | 0 of 6 | 0 of 5 | 0 of 5 |

All 23 `behaviour` cases bar B22 and B23 pass, and every `constraint` case passes, in every run.
That matches what the calibration predicted: every build that implements the feature passes the
behaviour cases, and the spread sits in the finding cases. It is the leak the lane review found
in opus's first build, made again by sonnet in eleven runs out of eleven.

## The decision rules

| Row | Verdict | Why |
|---|---|---|
| 0: P against A | **neutral** | *t* 0 against 0, and *f* 1.0 against 1.0 (within one run). A costs 1.41× P per run, which is over the 1.2× bound, so it reads "the loop is overhead on Claude for V1". Wall clock is 1.29×, inside the 1.5× band. |
| 0a: P against A1, the framing | **neutral** | *t* 0 against 0, and *f* 1.0 against 1.0. Wall clock is 1.15×. Volley's frame (its system prompt, the criteria and the scoped tools) neither helped nor hurt. |
| 0b: A1 against A, the loop | **hinders** | No rescue and no regression, but five approvals of failing work. By Rob's reading E13, Hinders is tested first. |

No row landed in its unresolved band, so nothing was extended. Row 0 isn't "hinders", so the plan
has no stop here.

## What it means

- **The loop can only fix what its critic sees, and the critic doesn't see the leak.** The
  visible check is green over every build, so the critic is the loop's only chance at this
  defect, and sonnet approved it every time. That is the same miss the critic replay found
  (`seat-tournament-finding.md`), where sonnet approved a near-miss build, and here it held at
  five of five.
- **So on Claude, for this task, the loop's value rests on the critic.** A loop whose critic
  approves the first green build is a plain session plus a review that costs 41%. The next
  question the plan's rule points at is which part of the loop is dead weight. Here the
  candidate is the critic seat as configured, not the iterations: those never got a chance to
  run.
- **The framing is inert on V1.** P and A1 land in the same state, with the same scores.
- **This doesn't touch volley's main case.** Moving to a local model, or to any model, is what
  volley is for ([P4 (local-first-class)](../keyframes.md)), and nothing here measured that.

## Limits

- **One task, and one defect state.** All eleven runs' builds land in one state, so V1 here tells
  arms apart only by cost. A task where some builds fix the leak would test the critic. The
  plan's rule stands: the claim needs V2 or V3 to agree before it leaves `research/`.
- **Five and six runs.** With every trusted count at zero, no number of runs would move row 0.
  The sizes were enough to call it.
- **The critic was sonnet at default effort.** The replay found opus `high` and haiku `low`
  caught every bad change, so a different critic might rescue builds here. That is a test the
  plan doesn't hold.
- **P and A aren't the same tool surface** (D6): P had Claude Code's default tools, A's builder
  had volley's scoped ones. Row 0a can't split framing from tools, and here neither mattered.
- **The audit held every run at least once.** Each hold was read by a person and ruled a false
  alarm, and the rules were narrowed by Rob's rulings of 2026-11-13. One run, P6, was rerun
  rather than reinstated, at Rob's choice. Two residual gaps are recorded in the plan's State.

## For Rob

- Whether a stronger critic arm (opus `high`, or haiku `low` as the replay suggests) on V1 is
  worth adding before question 1. It isn't in the plan.
- Question 1 (C and C+) runs on as planned (D7). It needs the brief first (step 5), and the
  brief's author raises a setup question: see the plan's State.
