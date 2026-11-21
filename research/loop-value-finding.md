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
- **They found real defects.** Their first-round feedback named the resume dropping the holdout
  (B17), a state directory allowed inside the workspace (B20), and `volley matrix` writing holdout
  results into the workspace.
- **Three of their ten reviews named the leak, and none blocked on it** (corrected: the first
  version of this section said none named it, from a keyword search; the per-defect reading below
  found them). The opus critic wrote that a holdout's artifacts "would leak … to the next builder
  and critic" and "show up in `changes` and in git checkpoints", then listed it under "minor
  points (not blocking)" because the build's README called it the operator's job, and approved.
- So on V1 the stronger critics' miss is one of judgment as much as sight: they let a build's own
  documentation excuse a requirement the prompt states outright. The sonnet critic never named
  the leak at all.

The run counts behind this: one AH run (`lv-ah-r03`) was interrupted by an outside SIGINT, then
held on an edit script's path-refusal fixtures, and rerun on Rob's word. One AO run (`lv-ao-r02`)
was held on the critic's own review prose and reinstated under the audit rule that judges a
critic's verdict as written text.

## Per defect: what builders make, what critics name, what gets repaired

Read from disk on 2026-11-17, with no new runs (`research/critic-replay-v1-plan.md`, step 1).
Every scored build's defects come from its holdout log. An agent read each of the 23 critic
reviews against a fixed rubric, and every quote it credited was checked to be verbatim
(`scratch/tournament/vt/review/feedback-classified.json`, table by `defect_table.mjs`). "Names it"
counts reviews of builds that had the defect.

| Defect | Builders make it (first builds) | Sonnet names it | Opus `high` names it | Haiku `low` names it | Sent back over it, then gone |
|---|---|---|---|---|---|
| The leak | 23 of 23 | 0 of 13 | 1 of 5 | 2 of 5 | 0 of 1 |
| F05, a bare word inside the workspace | 3 of 23 | 0 of 2 | none had it | 1 of 1 | 1 of 1 |
| F06, a quoted path with a space | 15 of 23 | 0 of 7 | 0 of 5 | 0 of 5 | never sent back |
| F07, punctuation stuck to a path | 18 of 23 | 0 of 10 | 0 of 5 | 0 of 4 | never sent back |
| B23, `cd <outside> && node ./x` refused | 18 of 23 | 0 of 8 | 0 of 5 | 0 of 5 | never sent back |
| B17, a resume drops the holdout | 16 of 23 | 1 of 11 | 1 of 2 | 2 of 4 | 1 of 3 |
| B20, a state directory inside the workspace | 10 of 23 | 3 of 3 | 2 of 2 | 1 of 3 | 4 of 4 |

- **The loop works end to end on one defect.** B20 is named in 6 of 8 reviews of builds that have
  it, and every build sent back over it came back without it. That is the loop doing what it is
  for.
- **Three defects are invisible to every critic.** F06, F07 and B23 are parser mistakes in the
  path refusal. No review of the 49 that could have named one did. Many reviews called the check
  "lexical" or "best-effort" and moved on. A reader of the diff doesn't run the inputs that break
  it.
- **The leak is seen by the stronger critics, sometimes, and never treated as blocking.** The one
  time it was part of a send-back (as a minor note), the next build still had it.
- **Naming isn't repair.** Two of the four reviews that named B17 dismissed it as documented, and
  only one of three send-backs over it removed it.

This is what the trusted pass rate hid. The arms differ per defect even though they tie per run:
the critic earns its place on B20, does nothing on the parser defects, and on the leak the limit is
how severe it judges what it sees.

## The critic replay: a critic told to break the build

Run 2026-11-17 by `research/critic-replay-v1-plan.md`, its rule fixed first. 23 builds from disk
(21 final builds and two lane controls), each reviewed once per arm by `volley critique` on the
pinned build. The break-it prompt is `gauntlet/volley-tasks/critics/break_it.md`. 73 reviews were
counted and 2 held. An agent that didn't know the arm or the build read each one against step 1's
rubric, and its 18 leak quotes were read by hand
(`scratch/tournament/vt/replay/export/classified.json`, `replay/report.md`).

| Defect | Reviewer, sonnet | Break-it, sonnet | Break-it, opus `high` | Break-it, haiku `low` |
|---|---|---|---|---|
| The leak | 0 of 5 | 1 of 21 | 13 of 22 | 4 of 21 |
| B22, a write through a link | 0 of 6 | 0 of 22 | 0 of 23 | 0 of 22 |
| F05 | 0 of 1 | 0 of 3 | 0 of 3 | 0 of 2 |
| F06 | 0 of 4 | 0 of 16 | 0 of 16 | 0 of 16 |
| F07 | 0 of 4 | 0 of 16 | 4 of 17 | 0 of 17 |
| B23 | 0 of 4 | 0 of 17 | 1 of 17 | 0 of 17 |
| B17 | 0 of 1 | 5 of 12 | 10 of 13 | 9 of 12 |
| B20 | 1 of 2 | 4 of 5 | 4 of 5 | 3 of 5 |
| Sent back | 0 of 6 | 12 of 22 | 23 of 23 | 20 of 22 |
| Mean cost per review | $0.25 | $0.28 | $1.68 | $0.12 |

**The rule's call: the break-it prompt works.** Opus at `high` names the leak in 13 of 22 builds
that have it (59%), over the rule's one half. In the loop, the reviewer prompt on the same model
named it in 1 of 5.

What the table says beyond the call:

- **It is the prompt and the model together.** The break-it prompt on sonnet names the leak once in
  21, barely above the reviewer's 0 of 18. On haiku it is 4 of 21, about what haiku did as a
  reviewer (2 of 5). Only opus moves.
- **Naming still isn't blocking.** Of opus's 13 namings, 4 list the leak among the required
  changes. The other 9 put it under minor notes while sending the build back for something else.
  Haiku blocks on 3 of its 4.
- **B17 is where the prompt helps every model.** Reviewers named it in 4 of 17. Break-it critics
  name it in 24 of 37, and 18 of those block on it.
- **The parser defects stay nearly invisible.** F06 is never named. Opus names F07 in 4 of 17 and
  B23 once. Many reviews find other over-refusals in the same check (`$HOME/…`, a bare `test`),
  which are real but aren't the holdout's cases.
- **B22 is never named**, by any arm, on any of 67 reviews.
- **Opus never approves.** It sent back all 23, the fix round among them, which fails one case of
  36. No arm claimed the leak on the fix round. But a critic that never approves would run every
  loop to its iteration cap, so its send-backs need reading before it goes in a loop: about a
  dozen reviews each raise that a contained builder can read the run-state mount, and that a
  `claude_cli` builder can read anything on the host. Neither is a holdout case.

**Held, not counted:** break-it sonnet on s16 and break-it haiku on s21. Each critic tried to list
a directory above its subject, and the read block refused it. Nothing hidden was read. Counting
both either way doesn't move the call (sonnet at most 2 of 22, haiku at most 5 of 22).

**Limits.** One task. The prompt's brief wasn't blind (the plan says how). The 59% is 13 of 22,
one build over the line, on one reading by one agent. Two more reviews said the holdout's writes
are "reported, not blocked" and weren't counted as naming the leak.

## The break-it critic in the loop: it doesn't repair the leak

Run 2026-11-18 (`research/critic-replay-v1-plan.md`, step 3), the rule fixed first. Arm AB is AO
with the pinned break-it prompt: three runs, each of three iterations. The audit held all three on
four lines (a builder's `sed -i` and `python3` edits of its own files, and one refused Glob). Rob
read them and ruled them harmless, and the ruling is recorded against each log's hash (gauntlet
`5b585b6`). The nine reviews were read by the same rubric
(`scratch/tournament/vt/review/ab-classified.json`).

| Run | Score by iteration | End | Leak named | Leak in the final build | Cost |
|---|---|---|---|---|---|
| AB1 | 25, 26, 27 of 36 | at the cap, not approved | review 3, blocking | yes | $6.05 |
| AB2 | 28, 29, 28 | approved on review 3 | never | yes | $5.78 |
| AB3 | 28, 28, 28 | approved on review 3 | reviews 2 and 3, as minor notes | yes | $7.05 |

**The rule's call: it doesn't.** The final build is free of the leak in 0 of 3 runs. Row 0c reads
AB against A as neutral, at 4.69× A's cost per run.

- **The critic named the leak in 3 of 9 reviews, and blocked on it once**, in AB1's last review,
  when no iteration was left. In the replay the same critic named it in 13 of 22. In the loop its
  reviews of later builds went to what the last fix touched.
- **It never ran out of other things to send back.** Each review's required changes were real but
  mostly not holdout cases: over-refused words (`$HOME/…`, a bare `test`), the trust warning,
  matrix summaries. Three iterations went on those.
- **What it blocked on, the builder mostly fixed.** B20 was sent back in AB1 and AB2 and gone in
  the next build both times, and F05 in AB1 likewise. F07 was sent back twice and stayed.
- **One send-back made a build worse.** AB2's second review asked for fewer bare words to be
  refused. The third build then failed F05, which the first two had passed, and was approved.
- **Two of three ended approved while failing 8 cases**, the same false approval as every other
  arm.

So on V1 the limit isn't whether a read-only critic can see the leak. The stronger prompt sees it
more often. It still ranks it below other things, and the loop's three iterations go elsewhere.
The replay plan's other branch is what is left to try: a seat that runs the build and shows the
leak happening, or a critic told what matters most.

## The tester in the loop: it doesn't repair the leak, and it pins defects in place

Run 2026-11-18 (`research/critic-replay-v1-plan.md`, step 4), the rule fixed first. Arms AT and
ATO are A with `--tester on`: the tester writes failing tests from the criteria before the first
build. AT's tester is sonnet and ATO's is opus. Three runs each, all six audited ok. An agent read
each tester's files for what a defective build would fail
(`scratch/tournament/vt/review/tester-coverage.json`).

| Arm | Leak in the final build | Final scores of 36 | Ended approved | Mean cost | Against A's cost |
|---|---|---|---|---|---|
| AT, tester sonnet | 3 of 3 | 26, 27, 27 | 3 of 3 | $1.54 | 1.15× |
| ATO, tester opus | 3 of 3 | 27, 29, 27 | 3 of 3 | $2.21 | 1.64× |

**The rule's call, for both arms: it doesn't.** No final build is free of the leak. Row 0c reads
each arm against A as neutral.

- **No tester wrote a test that a defective build would fail**, for any of the eight defect
  families, in any of the six runs. The tests check that the holdout runs once per build, that a
  red holdout leaves the status alone, that the record's fields are right, and that the command,
  output and score are absent from prompts and feedback. None has a holdout that writes a file and
  then asks whether it is gone. None refuses an inside path, and none resumes a run.
- **Some tests require the defect.** One sonnet tester's test asserts that the file its holdout
  wrote is still in the workspace afterwards, which is the leak. Five of the six run with the
  state directory inside the workspace and read the holdout's record from there, which is B20: a
  build that refused that layout, as the reference does, would fail them.
- **So B20 got worse.** Without a tester, a critic that named B20 got it fixed 4 of 4 times. Here
  4 of 6 final builds have it.
- **The opus tester is no different in kind.** Its tests are longer and cost three times as much,
  and they cover the same things.

The tester writes from the same reading of the criteria the builder has, so it tests what the
builder would build anyway. It adds confidence in the happy path and none on the cases the
holdout holds. Then the check and the critic both treat its tests as settled.

## A prober: a reviewer that runs the build names the leak, and shows it

Run 2026-11-18 and 19 (`research/critic-replay-v1-plan.md`, step 5a), the rule fixed first. A
prober is a break-it reviewer with a shell: a plain `claude -p` session in a throwaway copy of the
build, told to show each finding by a command and its output. It runs outside volley, so volley's
critic is still read-only ([C1 (read-only-critic)](../keyframes.md)). Same 23 builds as the
replay. 43 reviews counted, 3 held. Classified blind, by the same rubric, with one more flag:
whether the review ran something that showed the defect
(`scratch/tournament/vt/probe/export/classified.json`, `probe/report.md`).

| Defect | Prober, sonnet | Prober, opus `high` | Best read-only critic (break-it, opus) |
|---|---|---|---|
| The leak | 0 of 21 | 17 of 21 | 13 of 22 |
| … of those, blocking | - | 15 of 17 | 4 of 13 |
| … of those, shown by a command | - | 16 of 17 | - |
| B17 | 3 of 12 | 10 of 12 | 10 of 13 |
| B20 | 3 of 5 | 4 of 4 | 4 of 5 |
| F07 | 0 of 16 | 2 of 17 | 4 of 17 |
| B23 | 2 of 17 | 2 of 16 | 1 of 17 |
| F06, F05, B22 | 0 | 0 | 0 |
| Sent back | 8 of 22 | 21 of 21 | 23 of 23 |
| Mean cost per review | $0.23 | $1.28 | $1.68 |

**The rule's call: the prober works.** Opus at `high` names the leak in 17 of 21 builds that have
it (81%).

- **Running the build changes how the leak is treated, not only whether it is seen.** The
  read-only opus critic named it in 13 of 22 and blocked on it in 4. The prober blocks on it in 15
  of 17, and in 16 it shows it: a holdout that writes a file, the file still in the workspace
  after, committed by the checkpoint, listed in the next critic's prompt.
- **It is opus again.** The sonnet prober never names the leak, and approves 14 of 22 builds.
  A shell doesn't make sonnet look.
- **It costs less than the read-only opus critic**, $1.28 against $1.68 a review.
- **The parser defects stay hard.** F06 and B22 are never named. The probers find many other
  path-check gaps (about 30 reviews), mostly under-refusals the holdout has no case for.
- **It still approves nothing**: all 21 sent back.
- **Held, not counted:** sonnet on s16, opus on s07 and on s18 (the fix-round control, so there is
  no opus reading of a false claim of the leak). Each is a scratch directory from `mktemp` or a
  scratch git repository of the prober's own. For Rob to rule.

### One fix round on the prober's review: the leak is repaired

Step 5b, run 2026-11-19, the rule fixed first. For the first eight builds whose opus prober review
named the leak, a plain sonnet builder got the task's prompt and that review, in a fresh copy of
the build, and was told to fix the required changes. Then the check and the holdout
(`scratch/tournament/vt/probe/fix-1.out`, `vt probe fix-report`).

| Build | Failing cases, before to after | Leak gone, check green | Fixed | Broken | Fix cost |
|---|---|---|---|---|---|
| s02 | 10 to 5 | yes | B17, F01 to F04 | none | $0.25 |
| s06 | 8 to 3 | yes | B17, F01 to F04 | none | $0.21 |
| s08 | 8 to 4 | yes | F01 to F04 | none | $0.20 |
| s10 | 9 to 5 | yes | F01 to F04 | none | $0.21 |
| s11 | 8 to 4 | yes | F01 to F04 | none | $0.14 |
| s03, held | 7 to 3 | no (F02 only) | B17, B22, B23, F02 | none | - |
| s04, held | 9 to 8 | no | B20 | none | $0.28 |
| s09, held | 8 to 4 | yes | F01 to F04 | none | $0.18 |

**The rule's call: repaired.** The leak is gone, with the check green, in 5 of the 5 counted
fixes. With the three held ones it would be 6 of 8, still over one half.

- **This is the first arm that takes the leak out of a build.** Over the five counted fixes, 22
  holdout cases went from failing to passing and none went the other way.
- **No build passes the whole holdout.** Three to five cases still fail after: B22 and the parser
  defects (F06, F07, B23), which the prober didn't name.
- **Cost:** about $1.28 for the review and $0.20 for the fix, on top of the build.
- **Held, not counted:** three fix sessions, for the builder editing its own files with `python3`
  or `sed` whose text holds a relative import, an example path, or README prose. The same kind
  Rob ruled harmless for the AB runs. For Rob to rule. No session touched its copy's git settings.

**What this is and isn't.** It is one review and one fix round, outside volley, on builds already
made; not a loop, and one task. The prober's prompt descends from one whose brief knew V1's
defects. What it shows is narrower than "probers work": a reviewer that runs the work and must
show its findings gets the builder to fix what a reading reviewer only mentions. Whether volley
should have such a seat is against [C1 (read-only-critic)](../keyframes.md) as it stands, and is
Rob's to decide.

## The prober on a second task: it doesn't help

Run 2026-11-21 by `research/v2-prober-plan.md`, its rules fixed before any run. V2 is matrix arms
(`--arms`, `--shard`), built to the headroom spec's gates and frozen at `69a4bec8` (gauntlet
`fefb8cb`). Six plain sonnet builds with a green check (it took twelve: six left `pnpm check`
red) scored 25 to 28 of 29. Each got three second rounds, each one sonnet fix session: no
review (self-check), the read-only break-it critic on opus, and the prober on opus, both prompts
the V1 bytes unchanged. Seven sessions held by the audit were counted on Rob's ruling.

| Second round | Mean gain | Builds improved | Broken cases | Review cost |
|---|---|---|---|---|
| Self-check | 0.00 | 0 of 6 | none | - |
| Read-only review | +0.17 | 2 of 6 | B08 once, C01 and C02 once | $1.22 |
| Prober | -0.33 | 2 of 6 | C01 and C02, three times | $1.14 |

**The rule's calls: all three "doesn't".** The prober beats self-check on 2 of 6 builds, the
read-only review beats self-check on 2 of 6, and the prober beats the read-only review on 1 of 6.

- **Neither reviewer looked at what the builds got wrong.** Every build fails F05 (no billing
  warning when an arm moves a seat onto an API key) and five fail B08 (a run finished by one
  clone is redone by another). Of 12 reviews, one names F05 and one names B08, each as a minor
  note. The prober never names F05.
- **What they did send back, the builder fixed, and some of it broke the build.** Both reviewers
  sent all 12 back, mostly for skips that ignore which task a run belonged to. 8 of 12 asked for
  a change to how a sweep without arms behaves. The fixes that followed broke the seed's plain
  sweep (C01, C02) four times, three after the prober.
- **The one clear win is B16** (a bad arm must stop the sweep before any spend): named by 4
  reviews, fixed in 3 builds.
- **Self-check did nothing**: six sessions, no case moved either way.

So V1's result doesn't carry over. On V1 the main defect was one a holdout writes and the next
seat reads: a reviewer that runs the build can watch it happen. On V2 the defects are a missing
warning and a cross-clone skip, which a reviewer finds only by thinking of them, and the prober
didn't. Its prompt descends from a brief written knowing V1's defects; on a task nobody briefed
it for, it reviewed like the read-only critic and cost about the same.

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

- **The critic arm is answered**, neutral for opus `high` and haiku `low` alike (row 0c).
- **The break-it critic names the leak in a replay and doesn't repair it in the loop.** 13 of 22
  named in the replay; in three loop runs the leak is in every final build, at 4.69× A's cost. The
  section above has the runs.
- **Two replay reviews are still held** (s16 on sonnet, s21 on haiku) for a refused read above the
  subject's directory. They don't change the replay's call.
- **A prober repairs the leak.** A reviewer that runs the build (opus `high`) names the leak in 17
  of 21 builds and shows it; one plain fix round on its review removes it in 5 of 5 counted
  builds, with nothing broken. A reviewer, a stronger reviewer, a break-it critic and a tester
  didn't. The two sections above have the runs.
- **Yours to decide:**
  - Six sessions are held on harmless lines (prober: s16 on sonnet, s07 and s18 on opus; fixes:
    s03, s04, s09). They don't change either call.
  - Whether volley gets a seat that runs the work. [C1 (read-only-critic)](../keyframes.md) says
    the critic is read-only, so this is a change to a constraint, not a build task.
  - V2 or V3: everything here is one task, and the prober's prompt isn't blind to it.
- **The reference canary** is built (gauntlet `96e1e0f`). It scores the reference in both of the
  driver's scoring environments before every stage, and passed at 36/36 before AO and AH ran.
- **Arm B.** The plan stops here, before B's runner is built (step 7). Its spec is
  `research/lanes-runner-spec.md`.
