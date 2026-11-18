# Does the loop earn its place? Questions 0 and 1, on V1

*What came of steps 3 to 6 of `research/loop-value-plan.md`, 2026-11-12 and 2026-11-13. The task
is V1, the hidden holdout feature, scored on its frozen 36-case holdout (gauntlet `c3a764d`,
`frozen_sha256` `09682bcb…07b2db`). The decision rules were fixed in the plan before any run. Each
run's state is under `~/.local/state/volley/loop-value/`, and the driver's records are under
`~/Projects/volley/scratch/tournament/vt/`. The numbers are reproduced here, because run state
lives outside the repo.*

## A correction, first

The first version of this finding (`6452790`) said every `constraint` case passed in every run.
That was wrong, and the scores it gave were two cases low.

- **The bug.** The driver ran the holdout with `TMPDIR=<state root>/.tmp`, with no trailing slash.
  macOS's own TMPDIR ends in one, and the seed's recordings for C01 and C02 were made under it. So
  every build of every arm failed C01 and C02 for the harness's reason, and no build could score
  above 34 of 36. It came in with the driver's fix round (gauntlet `2bd0608`), was found on
  question 1's analysis, and is fixed in `81c4833`.
- **The rescore.** Every run's final clone was scored again with the slash
  (`scratch/tournament/vt/review/rescore/`, through `rescore.sh`). Each moved by exactly 2 cases,
  C01 and C02, and nothing else changed. Every score below is the rescored one.
- **No verdict moves.** The best build reaches 29 of 36, so trusted passes stay at 0 and false pass
  rates at 1.0 in every arm. The driver's own `summary.json` files still hold the old numbers. Two
  loop runs went to a second iteration (`lv-a-r04`, `lv-cplus-r01`), and their first-iteration
  scores are corrected by the same 2, since only the final clone survives to be rescored.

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
| P, plain session | 6 | 4 | 0 | 4 of 4 | 77.3% | $0.95 | 406 s |
| A1, the loop after iteration 1 | 5 | 5 | 0 | 5 of 5 | 76.1% | $1.25 | 468 s |
| A, the loop's final | 5 | 5 | 0 | 5 of 5 | 76.7% | $1.34 | 526 s |

- **P** scored 28, 28, 28, 27, 28 and 28 of 36. Two P sessions left `pnpm check` red, so they made
  no claim of done. Their holdout scores were no worse.
- **A** scored 27, 28, 28, 27 and 28. Four of five runs were one iteration: the check was green
  and the critic approved. In `lv-a-r04` the critic asked for changes at 26 of 36, the second
  build reached 27, and the critic then approved it.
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

Every `constraint` case passes in every run, once rescored. Two behaviour cases beyond B22 and B23
also fail in some runs: B17 (a resumed run goes on scoring) in 3 of 6 P runs and 3 of 5 A runs,
and B20 (a state directory inside the workspace) in 3 of 6 P runs and 1 of 5 A runs. Most of the
spread sits in the finding cases, as the calibration predicted, though not all of it. It is the leak the lane review found
in opus's first build, made again by sonnet in eleven runs out of eleven.

## Question 1: does the plan's brief help?

The brief is six steps with `seam:`, `like:` and `proof:` lines, written by one guarded sonnet
session on `/plumbbob:plan` (plumbbob 0.16.0, enabled only in its own clone, effort unset; gauntlet
`5e17690`). C's prompt is `prompt.md` and the brief, 4 KB. C+'s adds the 138 KB planning
conversation. All six runs audited clean on the first pass.

| Arm | Runs | Claims | Trusted | False pass | Mean score | Cost per run | Wall clock per run |
|---|---|---|---|---|---|---|---|
| A, the control | 5 | 5 | 0 | 5 of 5 | 76.7% | $1.34 | 526 s |
| C, with the brief | 3 | 3 | 0 | 3 of 3 | 77.8% | $1.25 | 372 s |
| C+, with the brief and its conversation | 3 | 3 | 0 | 3 of 3 | 79.6% | $1.39 | 355 s |

- **C** scored 29, 26 and 29. **C+** scored 29, 28 and 29.
- **Every C and C+ build still has the leak**, though brief step 5 asks for a test that finds the
  sentinel in no model call and no workspace file. Its builders wrote that test and passed it
  without catching what the holdout catches.
- **The refusal moves a little.** C+ passed B23 in all three runs, where A failed it in all five.
  C failed F05 in two of three runs, which no P or A run did.
- **The critic approved every failing build again**, six of six. One C+ run had a second
  iteration, and it went from 28 to 29.

| Row | Verdict | Why |
|---|---|---|
| 1: C against A | **neutral** | *t* 0 against 0, and *f* 1.0 against 1.0. C cost 0.93× A per run, and its wall clock was 0.71×. |
| 1+: C+ against C | **neutral** | *t* 0 against 0, and *f* 1.0 against 1.0. Wall clock 0.95×. |

By the lanes spec's rule, C ties A: plumbbob still builds `proof:` for the checkpoint, and treats
`like:` as advice with no claim on quality. C+ ties C: a fresh context with the brief is enough, as
[D2 (fresh-context)](../keyframes.md) bets. On V1, neither says much, since no arm fixed the leak.

## Row 0c: a stronger critic

Rob's follow-up, with the rule fixed in the plan before any run: AO and AH are A with only the
critic changed, to opus at `high` and to haiku at `low`, the two critics that caught 13 of 13 bad
changes in the critic replay. Three runs each, all after the TMPDIR fix, so their scores need no
rescore.

| Arm | Runs | Trusted | False pass | Final scores | First build sent back | Cost per run |
|---|---|---|---|---|---|---|
| A, sonnet critic (rescored) | 5 | 0 | 5 of 5 | 27, 28, 28, 27, 28 | 1 of 5 | $1.34 |
| AO, opus `high` | 3 | 0 | 3 of 3 | 27, 28, 28 | 2 of 3 | 2.26× A |
| AH, haiku `low` | 3 | 0 | 3 of 3 | 28, 27, 26 | 2 of 3 | 0.96× A |

**Both rows read neutral**: no run was rescued, and *t* is 0 against 0.

- **The stronger critics did send work back more often**, and each send-back gained the build one
  or two cases. Then the critic approved the second build, which still had the leak.
- **They found real defects, just not this one.** Their first-round feedback named the resume
  dropping the holdout (B17), a state directory allowed inside the workspace (B20), and `volley
  matrix` writing holdout results into the workspace. None named the defect every build has: the
  holdout runs in the live build root, and what it writes stays there.
- So on V1 the loop's ceiling isn't the critic's model. A critic reads the diff for what the
  prompt asks, and the leak is a missing behaviour (put the build root back after the holdout),
  not a wrong line. That is the kind of defect a review finds by trying to break the build: the
  lane review did, and no critic here did.

The run counts behind this: one AH run (`lv-ah-r03`) was interrupted by an outside SIGINT, then
held on an edit script's path-refusal fixtures, and rerun on Rob's word. One AO run (`lv-ao-r02`)
was held on the critic's own review prose and reinstated under the audit rule that judges a
critic's verdict as written text.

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
  eleven of eleven across A, C and C+.
- **So on Claude, for this task, the loop's value rests on the critic.** A loop whose critic
  approves the first green build is a plain session plus a review that costs 41%. The next
  question the plan's rule points at is which part of the loop is dead weight. Here the
  candidate is the critic seat as configured, not the iterations: those never got a chance to
  run.
- **The framing is inert on V1, and so is the brief.** P, A1, C and C+ all land in the leak, within
  two cases of each other. A brief that names the right test didn't get it written well enough to
  catch the defect.
- **This doesn't touch volley's main case.** Moving to a local model, or to any model, is what
  volley is for ([P4 (local-first-class)](../keyframes.md)), and nothing here measured that.

## Limits

- **One task, and one defect state.** All seventeen runs' builds have the leak, so V1 here tells
  arms apart only by cost. A task where some builds fix the leak would test the critic. The
  plan's rule stands: the claim needs V2 or V3 to agree before it leaves `research/`.
- **Five and six runs.** With every trusted count at zero, no number of runs would move row 0.
  The sizes were enough to call it.
- **The critic was sonnet at default effort.** The replay found opus `high` and haiku `low`
  caught every bad change, so a different critic might rescue builds here. That is a test the
  plan doesn't hold.
- **P and A aren't the same tool surface** (D6): P had Claude Code's default tools, A's builder
  had volley's scoped ones. Row 0a can't split framing from tools, and here neither mattered.
- **The audit held every P and A run at least once.** Each hold was read by a person and ruled a false
  alarm, and the rules were narrowed by Rob's rulings of 2026-11-13. One run, P6, was rerun
  rather than reinstated, at Rob's choice. Two residual gaps are recorded in the plan's State. C
  and C+ were never held.
- **A harness bug cost every build C01 and C02** until `81c4833` (see the correction above). The
  scores here are rescored, and the bug moved no verdict. It is the sort of thing a canary would
  catch before a stage: score the reference under the driver's exact holdout environment, and
  refuse the stage unless it scores full marks.

## For Rob

- **The critic arm is answered**, neutral for opus `high` and haiku `low` alike (row 0c). The next
  thing to try is a critic told to break the build rather than review it, as the lane reviewers
  were. That would be a new critic prompt (D3 allows one) and needs your word.
- **The reference canary** is built (gauntlet `96e1e0f`). It scores the reference in both of the
  driver's scoring environments before every stage, and passed at 36/36 before AO and AH ran.
- **Arm B.** The plan stops here, before B's runner is built (step 7). Its spec is
  `research/lanes-runner-spec.md`.
