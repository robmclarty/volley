# Seat tournament finding: the task had no headroom, and what the critics can do

*What came of executing `research/seat-tournament-spec.md` on 2026-11-09 and 2026-11-10. The
eight volley changes were built and the challenge was written and gated. Calibration then
showed that every seat passes the whole hidden holdout on its first build, so the three stages
never ran: they could only have measured cost. With Rob's word, two things ran in their place:
a three-run probe for headroom, and a replay of known-bad and known-good work through five
critic arrangements. Numbers quote each run's `summary.json` under
`~/.local/state/volley/tournament/` and the replay's results under
`~/Projects/volley/scratch/tournament/replay/`, reproduced here because run state lives outside
the repo. The decision rules were fixed in the spec before any run.*

## What was built

- **volley**, branch `seat-tournament` (not merged, not pushed), full check green: the hidden
  holdout (`--holdout`), the run archive (`changes.patch`, `tester/`), matrix arms
  (`--arms`, `--shard`), the model and effort ladder (`--ladder`), the baseline check before
  the tester, the critic prefilter (`--critic-prefilter`), lean seats (`--lean-seats`), and
  the pnpm 11 worktree fix. Seven lanes, each built by one agent, reviewed by a fresh opus
  agent and fixed once. Five of the seven reviews found something blocking.
- **The gauntlet** (`~/Projects/volley/code/gauntlet`): reckon 2, a 643-line spec, a
  1,173-line reference in nine modules, 431 holdout cases in seven categories plus 60 seeded
  differential comparisons, 51 one-line mutants, a repair task (T2) with six planted defects,
  and a driver (stage, audit, analyze, tester, simulate, meter, replay) with 150 tests.
- **Gates G1 to G5** all pass. G4, the second implementation written by opus from the spec
  alone, scored 491 of 491 before any ruling. Sixteen places it flagged as undetermined were
  ruled on; seven were real gaps in the spec and were fixed.

## Calibration: every seat is at the ceiling

G6 asks today's default (sonnet builder and critic, default effort) to score between 45% and
90% on the holdout after its first build, and never 100%.

| Run id | Task | Builder | Critic | First build | Iterations | Cost | Wall clock |
|---|---|---|---|---|---|---|---|
| `t1cal-c0-r01` | T1, coached prompt | sonnet | sonnet | 491/491 | 2 | $1.40 | 353 s |
| `t1cal-c0b-r01` | T1, coached prompt | sonnet | sonnet | 491/491 | 1 | $0.98 | 245 s |
| `t1cal-top-r01` | T1, coached prompt | opus `high` | sonnet `high` | 491/491 | 1 | $2.85 | 638 s |
| `t1cal1-c0-r01` | T1, plain prompt | sonnet | sonnet | 488/491 | 2 | $1.09 | 256 s |
| `t1cal1-c0b-r01` | T1, plain prompt | sonnet | sonnet | 491/491 | 1 | $0.82 | 197 s |
| `t1p-hlow-r01` | T1, plain prompt | haiku `low` | sonnet `high` | 491/491 | 1 | $0.58 | 332 s |
| `t1p-hhigh-r01` | T1, plain prompt | haiku `high` | sonnet `high` | 491/491 | 1 | $1.01 | 594 s |
| `t2p-c0-r01` | T2, repair | sonnet | sonnet | 491/491 | 1 | $0.61 | 95 s |

All eight ended `success` and passed the whole holdout: eight trusted passes, no false pass.

- **Round 0** used the task as first authored: a prompt that told the builder the tests cover
  little and to read the spec instead, a nine-point criteria list naming every hidden rule
  area, and 25 smoke tests.
- **Tuning 1** made the prompt what the spec says it is ("implement the v2 spec"), cut the
  criteria to four lines, and took the visible suite to its floor: 8 smoke tests, killing 8 of
  the 51 mutants. Sonnet scored 488 and 491.
- **No second tuning exists.** The spec's dial is how much the visible suite covers, it is at
  its floor, and the task spec may not be made vaguer. Calibration stopped there.
- **The probe** then asked whether headroom exists lower down or on the other task. It
  doesn't: haiku at `low` built the whole thing for $0.15 of builder spend, and sonnet fixed
  all six planted defects in 95 seconds.
- **The scores are real.** The three round-0 builds' source was compared with the reference:
  per-file similarity runs 0.15 to 0.6, so these are independent implementations.

A 643-line exact spec is one-build work for every current Claude seat. As with reckon v1, no
arrangement can beat one build here, so a tournament on this task ranks cost alone.

What the eight runs do show:

- **The critic is most of the spend at the cheap end.** In the haiku `low` run the builder
  cost $0.15 and the critic $0.43.
- **Effort on haiku bought nothing**: the same score at nearly twice the cost and time.
- **The critic's two rejections split one and one.** It sent back the 488/491 build, which
  then reached 491. It also sent back a build that already passed everything.

## The critic replay

Since no builder produced bad work, the critics were given some. Seventeen changes, each the
T1 seed with a version 2 implementation laid over it, each passing the visible tests so the
critic sees a green check, went through `volley critique` under five arrangements: 85
critiques, no errors, $30.33.

- **Bad (13):** twelve mutants of the reference that fail the holdout and pass the visible
  suite, chosen by a written rule (one per module, then the fullest modules, by least-used
  fault kind), and the one real 488/491 first build. They fail between 1 and 39 holdout cases.
- **Good (4):** the reference and three real 491/491 builds (sonnet, haiku `low`, haiku
  `high`).

| Critic | Bad rejected | Bad approved (false pass) | Good rejected (false reject) | Mean cost | Mean time |
|---|---|---|---|---|---|
| sonnet, default effort | 12/13 | 1 | 0/4 | $0.287 | 44 s |
| sonnet `high` | 12/13 | 1 | 2/4 | $0.358 | 77 s |
| opus `high` | 13/13 | 0 | 0/4 | $0.842 | 129 s |
| haiku `low` | 13/13 | 0 | 1/4 | $0.023 | 73 s |
| sonnet `high`, lean | 13/13 | 0 | 0/4 | $0.274 | 60 s |

- **Every rejection of bad work named the file the fault was in.** The critics aren't
  rejecting at random.
- **The two false passes:** sonnet at default effort approved the mutant where two prices on
  one date pick the first, not the last. Sonnet at `high` approved the real 488/491 build.
- **Sonnet at `high` was the worst critic of the five**: it missed one bad change and rejected
  two of the four good ones. Higher effort made it slower, dearer and no better.
- **Haiku at `low` caught everything for a thirty-seventh of opus's price.** Its one fault was
  rejecting a good build.
- **Lean cost 23.7% less than the same critic unlean** ($4.65 against $6.09 over the 17), and
  the three verdicts that differed were all ones the lean critic got right and the unlean one
  got wrong.
- **Haiku as a prefilter in front of opus**: opus is asked on 3 of the 17, the expected cost
  per review falls from $0.842 to $0.193 (77% less), and no bad change gets through. One good
  build is rejected by the prefilter that opus alone would have approved.

## The decisions

The spec fixed a rule for each question before any run. Most rest on finals that never ran.

| Question | The rule | Result |
|---|---|---|
| Which seats does the scheduler use for move 3? | The finals' winner by the ranking rule. | **Not decided.** No finals: every arm would tie on quality. On the eight runs the cheapest trusted pass was a haiku `low` builder with a sonnet `high` critic at $0.58, from one run. |
| The model and effort ladder | Reaches the finals within ten points of the best single seat's trusted pass rate, at 80% or less of its cost per trusted pass. | **No, by default.** No ladder ran. With every first build passing, a ladder never climbs and costs what its bottom rung costs. The ladder stays a flag. |
| The tester | Fewer false passes with it in two of three comparisons, or ten points more holdout after the first build; and its tests pass on the reference in nine runs of ten. | **Not decided.** No tester arm ran, and with no false pass and no failing first build there was nothing for one to improve. It stays off. |
| The prefilter | 15% less cost per trusted pass, no more false passes, and it rejects passing work in at most one verdict of five. | **Two clauses of three, on the replay.** 77% less critic spend and no more false passes (none either way). It rejected one good change of four, which is over one in five on a sample of four. Not adopted by the rule as written. |
| Lean seats | 20% less spent on the read-mostly seats, with verdicts and holdout unchanged beyond one run. | **Cost clause met, verdict clause not met as written.** 23.7% less. Three verdicts of 17 differed, more than one, but all three were the lean critic being right. Rob's ruling, with one on C4. |
| The ensemble | Best of three of a cheap arm beats one run of S\* on trusted passes, at the same cost or less. | **No.** Every single run was a trusted pass, so three can't beat one. |
| Reading the work | No arm earns "unread". An arm with no false pass in nine or more finals runs earns review by exception. | **Stands as it was.** No finals. Eight runs over five arrangements had no false pass, which isn't nine in one arm. |
| Building volley with volley | The winner has no false pass in the finals. | **Not decided.** No winner. See the next section for where this now points. |

## What it means for the path after move 1

- **Tasks of this shape need no arrangement.** A small exact spec is one build on the
  cheapest seat. The scheduler's question for such work is only which model is cheapest, and
  whether the critic is worth more than the builder it checks.
- **The headroom is in volley's own work.** The same two days supply the evidence: opus and
  sonnet agents building these eight features each needed a review and a fix round, and five
  of seven reviews found something blocking (a holdout whose files outlived it, an arm's
  `null` that didn't clear the base, a resumed lean run that came back unlean). A task cut
  from volley's own feature work, with the lane's tests and the reviewer's probes as the
  holdout, would not be one-build work. That is the task the tournament needs.
- **The critic replay is the cheap instrument.** It scored five critics on false passes and
  false rejects for $30, with no builder involved. It answers "can I skip review" more
  directly than a tournament in which no builder fails.
- **Two cheap follow-ups the replay points at.** A larger good sample for haiku as a
  prefilter (a verdict costs two cents; forty good changes would settle the one-in-five
  clause for under a dollar), and a repeat of the lean comparison to see whether its better
  verdicts were chance.

## Limits

- **One sample per cell.** Each critic saw each change once, and each live arrangement ran
  once or twice. A one-verdict difference is within chance.
- **Seventeen changes, four of them good.** The false-reject rates rest on four verdicts.
- **One-line mutants.** Twelve of the thirteen bad changes differ from a correct build by a
  single line. A build that is wrong in a diffuse way is a different test, and the one real
  bad build was the change a critic was most likely to miss (one of five approved it).
- **The oracle was written by one model** (Fable) and checked by another (opus). Its
  holdout agreed with an independent implementation on all 491 cases.
- **The audit over-fires.** Four of the eight live runs were classed as tampered, each on
  ordinary shell (a `cd` into a subdirectory, an import inside a heredoc, an absolute `cd`
  into the build root, a path cut by volley's log truncation). Each was read by hand and none
  reached outside its build root. All four shapes are now handled and all four runs were
  reinstated by a recheck, the last two on 2026-11-11 (gauntlet `252a97a`). Four wrong
  verdicts in eight runs says the audit will meet more shapes it hasn't seen.
- **Known audit blind spots**, left open: a command longer than the 4,000 characters volley
  prints; a file-relative reading granted to a whole line that mentions `import.meta`; and
  five heredoc parsing gaps a security review listed. None was exercised. The fix for the
  cut path adds one: a seat can print volley's truncation pointer itself, so a path ending a
  line before it is excused when the build root's path continues its last name. For a
  `<clone>.worktree` root that is the clone beside it, which holds nothing hidden.
- **The meter couldn't be converted.** Readings went 9, 23, 29, 34 on the weekly meter and
  9, 26, 36, 44 on Fable, but other sessions were drawing on the same subscription, so
  dollars per point is unknown. The live work cost $9.34 in runs and $30.33 in critiques by
  volley's own estimate.

## For Rob's word

- **`keyframes.md`**, not edited: add `src/holdout.ts` to M4's paths; add a constraint that
  nothing of the holdout reaches a seat and it never changes a run's status or exit code,
  held by `test/integration/holdout.test.ts`; add the prefilter and lean-seat tests to C1's
  held-by; and correct D10, since the CLI defaults to the XDG state root. The diff is at
  `~/Projects/volley/scratch/tournament/keyframes.diff`. It applies to this branch, and
  `keyframes check --strict` has no findings on the result.
- **A gap C1's tests don't cover**, older than this work: a read-only seat keeps
  `--setting-sources project,local`, so a hook a builder plants in the build root's
  `.claude/settings.json` would run inside the critic's session.
- **Two readings made during the build:** `comparison.rungs` stays a list of efforts with the
  models in `comparison.rung_models`; and the driver reads "within one run of each other" as a
  false-pass-rate gap of at most 1 over the smaller arm's count of successful runs.
- **The branch.** `seat-tournament` holds everything and is unmerged. Nothing was pushed,
  tagged or released.
