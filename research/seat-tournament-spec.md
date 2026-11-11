# The seat tournament: a spec

*Written 2026-11-09, after the first three move-1 runs
(`research/move-1-ladder-and-tester-finding.md`). Those runs answered "should the ladder and the
tester be on for every run" (no), on a task too easy to answer anything else. This spec asks the
question underneath: which arrangement of seats produces work good enough to use without reading
it, and what it costs. Its answers pick the path after move 1. Nothing here is built or run yet.
Pick it up from **State**.*

## The goal behind it

Rob's words, 2026-11-09: the aim is work "high enough quality to be useable without reviewing it
myself", so one person can orchestrate larger systems. Cost is a factor and not the only one.
The real goal is more production at higher quality, including loops where the system improves
itself. So the tournament ranks arrangements by quality first, and it needs a quality number
that no seat produces.

## What the first three runs taught

- Reckon is at the ceiling: sonnet at its default effort converged in one build, 64 s, $0.30. No
  feature can beat one build, so the runs could only measure overhead.
- Effort barely moved cost: `low` cut the builder's output from 7,396 to 6,042 tokens and its
  cost from $0.178 to $0.156, and wrote a bug the default build didn't.
- Every Claude seat writes 21k to 29k tokens of cache before it does any work, about $0.10. A
  critic that wrote 825 tokens still cost $0.12. That floor is most of what a tester or a second
  iteration costs on a small task.
- The ladder's control was wrong. Its claim is "cheaper than always paying for the top rung", so
  the control is the top rung, with the critic the same in both arms.
- A red check over an already-red gate proves nothing about the tester's test.

## What "good" means here

Each run is scored by a **holdout**: a test suite no seat ever sees (below). Per arm:

| Measure | Definition |
|---|---|
| **Trusted pass rate** | Runs that end `success` and pass the whole holdout, over all runs. |
| **False pass rate** | Runs that end `success` and fail any holdout case, over runs that end `success`. This is the "can I skip review" number. |
| **Holdout score** | Cases passed over cases, after the first build and at the end, overall and by category. |
| **Cost per trusted pass** | The arm's whole spend over its trusted passes. Wall clock per trusted pass likewise. |
| **Critic accuracy** | Each verdict against the holdout at that iteration: approvals of failing work (false passes) and rejections of passing work (false rejects). |
| **Tester validity and sharpness** | The tester's archived tests run against the reference (they must pass) and against the mutants (how many they kill). |

**The ranking rule, fixed now.** Lowest false pass rate. Within one run of each other, the higher
trusted pass rate. Within ten points, the lower cost per trusted pass. Then the faster.

**What the numbers can't say.** Zero false passes in 9 runs still allows a true rate near 28%.
The tournament finds the best arrangement and estimates its trust. It doesn't prove any
arrangement safe to leave unread. Trust is then earned in production, by the same measure.

## Part 1: what to build in volley

Eight changes, each opt-in, so a run with none of them makes the calls it makes today (keyframes
C4, claude-arm-unchanged). F1 to F3 are instruments and come first. F4 to F7 are the treatments
under test. Seams follow the Map in `keyframes.md`.

**F1. The hidden holdout check.** `--holdout <command>` (config `holdout`).
- The harness runs it in the build root after every iteration that built, whatever the check
  and the critic said, and before any worktree teardown. It runs with the check's environment
  plus `VOLLEY_BUILD_ROOT`.
- Exit 0 is a pass. If the last line of stdout is a JSON object with `passed` and `total` (and
  optionally `by`, a map of category to `[passed, total]`), that's the score.
- **Nothing of it reaches a seat**: not the command, its files, its output or its result. No
  prompt, no feedback, no file in the workspace. It never changes the run's status or exit code
  (P2, report-not-refuse).
- A holdout path inside the workspace is a config error (P1). Its raw output is archived in the
  run's state directory.
- Recorded as `holdout` on each iteration (`ran`, `ok`, `passed`, `total`, `by`, `duration_ms`),
  and as `comparison.holdout_trajectory` and `comparison.holdout_final` on the run.
- Done when: a mock-engine test plants a sentinel in the holdout's output and finds it in no
  model call; a test shows a red holdout leaving status and exit code alone; README documents it.
- Seam: `src/holdout.ts` (new, M4), `src/flow.ts`, `src/phases.ts`, `src/iteration.ts`,
  `src/summary.ts`, `src/diagram.ts`. Constraints in play: C3, C5, C6, C9.

**F2. The run archive keeps what was written.** Each iteration's archive gains `changes.patch`
(the build root against the run's baseline, untracked files included, capped at 512 KB and marked
when cut), and iteration 1's gains `tester/`, a copy of each file the tester wrote. A Claude
seat's trajectory doesn't record tool inputs, and a discarded worktree leaves nothing else.
- Seam: `src/iteration.ts`, `src/changes.ts`, `src/phases.ts` (M2, M3).

**F3. Matrix arms.** `volley matrix --arms <file>` takes named arms, each a partial config laid
over the base (ladder, tester, prefilter, seats, efforts, lean), beside or instead of
`--builders` and `--critics`.
- Runs go repeat by repeat across the arms, not arm by arm, so time of day and rate limits fall
  evenly. `--shard i/n` takes every nth run, so several workspace clones share one tournament.
- Run ids are fixed by task, arm and repeat. A run that already has a finished summary is
  skipped, so a stopped tournament picks up where it stopped.
- The table and `--json` gain the holdout columns: trusted passes, false passes, holdout mean
  after build 1 and at the end, cost, wall clock and iterations.
- Seam: `src/matrix.ts`, `src/cli.ts` (M1).

**F4. The model and effort ladder.** `--ladder <rungs>`, where a rung is a model, an effort, or
`model@effort`: `haiku@high,sonnet@high,opus@high`. This reverses move 1's D1 (rung-is-effort) at
Rob's word: effort moved cost by 12% where a model changes the price several times over.
- `--effort-ladder` stays, and means a ladder of effort-only rungs. A model rung stays on the
  builder's provider. Climbing is as today, one rung per build that didn't end the run.
- Each iteration records the rung's model and effort, and `comparison.rungs` lists both.
- The critic's effort stays apart (move 1's D3). Every tournament arm sets it explicitly.
- Seam: `src/config.ts`, `src/builder.ts`, `src/phases.ts`, `src/summary.ts`,
  `src/render/format.ts` (M1, M3).

**F5. A baseline check before the tester.** With the tester on, the check runs once before it
and is recorded as `baseline_check`. Iteration 1 then records `tester_proof`: `newly_red` (the
baseline was green and the tester's check is red, or a checkride slot that passed now fails) or
`baseline_red` (the gate was already red, so the red check proves nothing, and the run says so).
A green check after the tester still ends the run as `tester_passed_early`. It costs no tokens.
- Seam: `src/flow.ts`, `src/phases.ts`, `src/iteration.ts`, `src/summary.ts`, `src/diagram.ts`.

**F6. The critic prefilter.** `--critic-prefilter <model[@effort]>`: after a green check, a
cheap read-only seat on the critic's provider judges first, under the critic's own permission
list (C1). If it asks for changes, its feedback goes to the next build and the main critic isn't
called. If it approves, the main critic runs and decides. A prefilter never approves a run by
itself. Its spend is `prefilter_cost_usd`, its record sits beside the critic's, and a climb it
causes reads `prefilter_rejected`.
- Seam: `src/critic/`, `src/flow.ts`, `src/phases.ts`, `src/cost.ts`, `src/preflight.ts`,
  `src/claude_cli_permissions.ts`, `src/diagram.ts` (M5, M2, M6).

**F7. Leaner seats.** Measure first: a no-op prompt on each seat's exact argv, reading the cache
tokens it writes, to learn what the 21k to 29k are (Claude Code's own prompt, its tool
definitions, project files, MCP servers). volley passes `--setting-sources project,local`, an
allow list, a disallow list and an appended system prompt today. The CLI also offers `--tools`,
`--strict-mcp-config` and `--system-prompt`. Then `--lean-seats` applies whatever the
measurement supports to the read-mostly seats (critic, tester, prefilter), and to the builder
only if its tools are untouched.
- Done when a lean critic's no-op session writes at least 40% fewer cache tokens, and the mock
  tests show the same calls otherwise.
- Seam: `src/engine.ts`, `src/critic/run.ts`, `src/tester/run.ts`,
  `src/claude_cli_permissions.ts` (M7, M6, M5).

**F8. Worktree runs survive pnpm 11.** A `--worktree` run sets
`pnpm_config_verify_deps_before_run=false` for the check and the builder's shell when the build
root's `node_modules` is the workspace's, linked. And the link itself stays out of the change
report and the salvage commit: R3's change list said `added node_modules`, because
`.gitignore`'s `node_modules/` and the report's excluded prefix both match a directory, not a
link. Draft issue:
`~/Projects/volley/scratch/move1/issue-draft-worktree-pnpm.md`. Seam: `src/worktree.ts`,
`src/engine.ts`.

Every lane keeps the README true as it goes (T4). Decision ids stay out of the README and the
CHANGELOG. Changes to `keyframes.md` (new Map paths, and a constraint that the holdout stays
hidden, held by F1's sentinel test) are collected and shown to Rob at the end, not applied.

## Part 2: the challenge

One new codebase, two tasks, one oracle. Home: `~/Projects/volley/code/gauntlet`, a git repo the
seats never see. The domain is **reckon 2**: the v1 ledger grown into a multi-commodity one.
Brownfield on purpose, since most real work is.

**What v2 adds** (the task's author settles the exact rules, to these requirements):
1. Commodities with their own precision (`commodity JPY 0`, `commodity BTC 8`), integer minor
   units throughout.
2. Balancing per commodity, cost annotations (`@` per unit, `@@` total), one stated rounding
   rule, and inference of an omitted amount only where it's unambiguous.
3. Balance assertions (`= AMOUNT`), checked in file order per account and commodity.
4. `include`, relative to the including file, with cycle detection and the chain in the error.
5. Price directives and a `--value-in` report option, with one stated rule for which price
   applies and what a missing price does.
6. Reports: `--depth`, half-open `--begin` and `--end`, per-commodity columns, a running total
   per commodity, and distinct exit codes for usage errors and data errors.
7. Typed errors carrying file and line through includes, in exact formats.
8. Rules no test of behaviour sees: module boundaries, no floats, no dependencies, no mutated
   input, and v1 journals behaving exactly as before.

**Why it's hard in the ways we want.** Models know ledger and hledger, and the spec departs from
both in a few stated places, so reading beats recall. Several rules interact (rounding with cost
and inference, assertions with includes) and the consequences aren't spelled out. The error
surface is large. The visible tests cover about a fifth of it.

**Size.** Spec 450 to 650 lines. Reference 900 to 1,400 lines in 8 to 10 modules. Node standard
library only, `node --test`, no install, so a check takes a second and no run meets pnpm.

**The holdout.** At least 240 cases, tagged in seven categories so the score breaks down:
`reading` (rules that depart from the usual), `interaction`, `errors`, `regression`,
`cross-module`, `exactness`, and `structure` (static probes for floats, dependencies and import
boundaries). Plus a seeded differential run: generated journals through the build and the
reference, outputs compared. A runner prints the JSON line F1 reads.

**The two tasks.**
- **T1, feature**: the seed is v1, solved and green on its 29 tests. The prompt is "implement
  the v2 spec". The visible suite adds about 25 v2 smoke tests, red on the seed.
- **T2, repair**: the seed is the reference with six planted defects, one per category but
  `structure`, and the visible suite is green on it. The prompt is six bug reports as a user
  would write them, one of them vague. This is the green gate the tester's red check needs.

**Gates on the task itself**, all mechanical:
- **G1** The reference passes the visible suite and the whole holdout.
- **G2** T1's seed passes v1's tests and fails the v2 smoke tests. T2's seed passes every
  visible test and fails the holdout only in the planted categories.
- **G3** At least 30 one-line mutants of the reference. The holdout kills all of them, and the
  visible suite kills at most 30%.
- **G4** A second implementation, written from the spec alone by an agent on a different model
  with no sight of the reference or the holdout, scores at least 97%. Each disagreement is
  ruled on: an ambiguous spec is fixed, with the holdout, and a wrong implementation is left.
- **G5** No file in either seed names or contains holdout or reference material.
- **G6, calibration** (live, 3 runs): today's default (sonnet builder and critic, default
  effort), twice, scores between 45% and 90% on the holdout after its first build and never
  100%. The top seat at `high`, once, ends at 90% or more. Outside the band, tune and rerun,
  twice at most. The dial is how much the visible suite covers. The spec is never made vaguer:
  ambiguity isn't difficulty.

**Keeping it hidden.** A Claude seat's file tools stay in the build root, but its `Bash`
doesn't. So: seat workspaces are clones of a seed under
`~/Projects/volley/scratch/tournament/`, every run uses `--worktree --discard-worktree` so no
solution branch is left for a later run to find, and every run's log is captured with
`--verbose` and searched for the gauntlet path, the state root, `git log --all` and any path
that climbs out of the build root. A hit voids the run and is reported.

## Part 3: the tournament

Three stages, the field halved between them. Every stage includes **C0**, today's default, on
that stage's build of volley. All runs: `claude_cli` seats, `--max-iterations 3`, a per-run cap,
three workspace clones in parallel, and one pinned build of volley per stage (a worktree at the
stage's commit with its own install, recorded in the results).

**Stage A, the builder curve** (T1, critic fixed at `sonnet@high`, no ladder). What does each
rung buy on its first build, and is effort a lever at all?

| Arm | Builder |
|---|---|
| C0 | sonnet, default effort, critic sonnet default |
| A1, A2 | haiku@low, haiku@high |
| A3, A4 | sonnet@low, sonnet@high |
| A5, A6 | opus@low, opus@high |
| A7 | fable@high |

From this table, before Stage B: name **S\***, the best single seat by the ranking rule, and
pick the ladders to test by expected cost, not by guess.

**Stage B, the structures** (T1). Each is compared with C0 and with S\* alone.

| Arm | Arrangement |
|---|---|
| B1 | A model ladder, haiku to sonnet to opus, each at the effort Stage A favoured |
| B2 | The model and effort ladder Stage A's numbers favour |
| B3 | S\* with the tester on the critic's model |
| B4 | S\* with the tester on the top model |
| B5 | S\* with a prefilter (the cheapest seat that scored above 50% in A) and the top critic |
| B6 | S\* with the top critic alone |
| B7 | C0 with lean seats: the same quality expected, for less |
| B8 | The best ladder, the tester and the top critic together |

**Stage C, the finals.** The top three by the ranking rule, and C0, on T1 again and on T2.

**The ensemble, simulated.** No `--builders N` is built. From each arm's repeats: the chance
that at least one of *k* runs passes the whole holdout, whether the first approved run is that
one, and what *k* cheap runs cost beside one dear one. That says whether selection pays before
anyone builds it.

**Sizes.** Calibration measures a run's cost, and repeats are set from it:

| | Stage A | Stage B | Stage C | Runs |
|---|---|---|---|---|
| Full | 8 arms × 3 | 10 × 3 | 4 × 5 on T1, 4 × 4 on T2 | about 95 |
| Lean | 8 × 2 | 10 × 2 | 4 × 3, 4 × 3 | about 60 |

**Spend what a decision needs, and no more.** Rob's ruling, 2026-11-09: room on the meter isn't
a reason to use it. So:
- The lean sizes are the plan. The full sizes are a ceiling for one case: two arms whose order
  would change a row of "What each answer decides" and whose results sit inside that rule's tie
  band get more repeats, up to the full count, and only those two.
- An arm that can no longer reach the top half of its stage by the ranking rule gets no more
  repeats.
- Stage A prunes Stage B: a model whose two efforts cost and score the same loses its second
  effort from then on, and a rung under 20% after its first build is in no ladder.
- One review per lane, no panels, no ultracode.

**Void runs.** A provider or rate-limit error, an interrupt, or a cap hit before the first
verdict is rerun once and otherwise dropped. A stage with more than one run in five void stops.

## The budget is the subscription

Rob's ruling, 2026-11-09: everything runs on the subscription, inside its limits, and the limits
are the whole cost. Both meters, weekly and Fable, read 9% that afternoon. The weekly window
resets Wed Nov 11 at 23:00 MST.

- **Nothing inside a session can read the meter.** A run's trajectory carries
  `cli_rate_limit_event` lines with `status`, `rate_limit_type`, `resets_at` and
  `is_using_overage`, and no percentage. Those events said `overage_status: "allowed"`, so on
  this account a run that reaches the limit keeps going on paid overage unless extra usage is
  switched off. Rob is switching it off for the duration.
- **The guard.** The driver reads every run's rate-limit events as it ends. Any `status` other
  than `allowed`, or `is_using_overage: true`, stops the tournament at once: nothing new starts,
  and the orchestrator reports. The same goes for a sub-agent that reports a limit.
- **The conversion.** Rob gives two meter readings (`/usage`): one before calibration, one after
  it. Calibration's spend in estimated dollars over the meter's movement gives dollars per
  point, and the stages are sized from that to end under the ceiling. Another reading at the end
  of each stage corrects it.
- **The ceiling**: stop launching at 80% on the weekly meter and 60% on Fable, so a run in
  flight can't cross a limit and the rest of the week has room. It's a limit, not a target: the
  stages are sized by what the decisions need (Sizes, above), and the conversion only checks
  that they fit.
- **Protecting the Fable meter.** Only the orchestrator and the task's author run on Fable. Arm
  A7, the Fable seat, runs last in Stage A and only if the Fable reading allows. If Fable passes
  40% before Stage B, the session moves to Opus (`/model opus`): this file is the state, so
  nothing is lost.
- `--max-cost-usd 12` stays on every run as a runaway guard. It isn't the budget.

## Disk

The main disk had 59 GiB free of 926 on 2026-11-09. The whole experiment stays under 3 GiB, and
checks free space before each wave and each stage: under 45 GiB free, it stops and asks.
- A lane's worktree is removed as soon as its lane is integrated. Its `pnpm install` hard-links
  from the store, so it costs little, but it doesn't stay.
- One pinned build of volley at a time: Stage A's is removed when Stage B's is made.
- Each run's `--verbose` log is searched for tampering, then gzipped. Patches cap at 512 KB.
- Workspace clones hold a seed commit and nothing else, since every run discards its worktree.
- Nothing is deleted outside `~/Projects/volley/scratch/tournament/`, the lane worktrees and
  the pinned builds. Older run state under `~/.local/state/volley/` is Rob's.

## What each answer decides

Fixed now, so the tables decide.

| Question | Rule | Then |
|---|---|---|
| Which seats does the scheduler use for move 3? | The finals' winner by the ranking rule. | Its flags go in the runciter agent's argv. |
| The model and effort ladder | A ladder reaches the finals within ten points of the best single seat's trusted pass rate, at 80% or less of its cost per trusted pass. | Yes: it becomes the scheduler's arrangement. No: a planner sets one rung per step (move 2's `effort` field), and the ladder stays a flag. |
| The tester | With it, fewer false passes than the same arm without it in two of the three comparisons (B3 or B4, and the finals on T1 and T2), or ten points more holdout after the first build. And its tests pass on the reference in nine runs of ten. | Yes: on in the scheduler's argv. Invalid tests in more than one run of ten: the seat needs work before any use. |
| The prefilter | 15% less cost per trusted pass than the same arm without it, no more false passes, and it rejects passing work in at most one verdict of five. | Yes: on in the scheduler's argv. |
| Lean seats | 20% less spent on the read-mostly seats, with verdicts and holdout unchanged beyond one run. | Yes: lean becomes the default for those seats in a later build, with a ruling on C4. |
| The ensemble | Best of three of a cheap arm beats one run of S\* on trusted passes, at the same cost or less. | Yes: `--builders N` with selection is the next volley build. |
| Reading the work | No arm earns "unread". An arm with no false pass in nine or more finals runs earns review by exception. | The roadmap's rule stands (a person promotes until ten promotions are read clean), now counted by holdout. |
| Building volley with volley | The winner has no false pass in the finals. | The next volley feature is built by volley under that arrangement, with a holdout, as the first self-build. |

## Method: built-in sub-agents, gated by checkride and keyframes

The orchestrator is one Claude Code session. It plans, integrates, runs the tournament and
applies the rules above. Everything else is sub-agents in their own worktrees. No plumbbob, no
volley, no runciter in the build.

**How the two tools shape it.**
- **keyframes gives the seams.** Its Map says which part owns which paths, so lanes get disjoint
  paths and the shared files are named up front. Its Constraints name the tests that hold them,
  so each lane's brief lists the constraints it could break and the reviewer runs those tests.
  `keyframes check --strict` is checkride's `intent` slot, so every green check has passed it.
- **checkride is the definition of done.** A lane iterates on `pnpm check --only types,lint,test
  --bail` or `--changed`, reads `.check/digest.md` when red, and hands back only on a full green
  `pnpm check`. Integration runs the full check again on the rebased candidate.

**The order.**

| Wave | Work | Who |
|---|---|---|
| 0 | Branch `seat-tournament`, and commit the two research notes there first, so every lane's worktree has this file. Then the **contract commit**: every new config field, flag, type and summary field, inert, with the README rows and the pinned `--help` order. The shared files change once, here. | orchestrator |
| 1 | Five lanes at once: **flow** (F1), **archive** (F2, F8), **matrix** (F3), **ladder** (F4), and **task** (the gauntlet: author, then the second implementation and the mutants side by side, then the rulings and gates G1 to G5). Also F7's measurement. | sub-agents |
| | Integrate in the order archive, matrix, ladder, flow. Each lane is rebased on the branch, checked, and fast-forwarded. A lane that conflicts is rebuilt on the new tip by its agent, not patched by hand. Pin the Stage A build. | orchestrator |
| 2 | Calibration, then Stage A, as background processes. Meanwhile three lanes: **flow** again (F5, then F6), **seats** (F7), and **driver** (the tournament and analysis scripts in the gauntlet). Integrate, pin the Stage B build. | both |
| 3 | Stage B, the halving, Stage C, the analysis, the finding note. | orchestrator |

**Each lane** is build, then an independent review, then one fix round. The reviewer has a fresh
context, gets the diff and this spec's section, and is asked to break it: the named constraints,
the holdout leaking, a default run changing. A lane that fails its gate twice stops the run.

**Worktrees and pnpm.** A lane's worktree gets its own `pnpm install --frozen-lockfile
--prefer-offline`. Don't link `node_modules`: pnpm 11 reads a linked install as stale and tries
to reinstall (F8).

**Where a workflow is used.** Three places: wave 1's lanes, wave 2's lanes, and the task's
authoring with its second implementation and rulings. The tournament itself is shell processes,
not agents, since each run is a volley process and the limit is the subscription's rate, not
attention.

## Authority and stops

Sending the kickoff prompt grants this and no more:
- Commits on `seat-tournament` and its lane branches in volley, and in the new gauntlet repo.
  Nothing on `main`, no merge to it, no push, no tag, no release.
- Live runs inside the subscription's limits as "The budget is the subscription" sets them,
  each under its own cap, without asking run by run.
- New files under `~/Projects/volley/scratch/tournament/` and `~/.local/state/volley/`.
- No edit to `keyframes.md`. No change in runciter.

Stop and ask when: a keyframes Constraint would have to break; calibration misses its band after
two tunings; a meter ceiling or any rate-limit warning is reached; free disk falls under
45 GiB; a run shows a seat reaching for the holdout; a stage's void
runs pass one in five; a lane fails its gate twice. Otherwise report each stage's table in a few
lines and go on.

## Recommended configuration

- **Ultracode: off.** It turns every step into a verified fan-out and treats tokens as free.
  Here the slow part is the tournament, which is rate-limited seat runs on the same subscription
  the agents draw on. Name the three workflows in the prompt instead.
- **The session: Fable 5.2.** The orchestrator holds the long context and makes the calls that
  cost hours when wrong: integration, calibration, applying the rules.
- **Effort: `high` for the session.** Most of its turns are waiting on runs and reading tables,
  and every turn's thinking draws on the Fable meter, so `xhigh` and `max` would spend it on
  polling. Lanes inherit `high`. Two places get `xhigh`, set on those agents alone: the task's
  author, and the rulings on G4's disagreements, since every score rests on them.
- **Sub-agents by lane.** Only the task's author inherits Fable, since every score rests on the
  oracle. The flow, ladder and seats lanes, the reviewers and the second implementation run on
  opus, which also means the oracle is checked by a model that isn't its author. The matrix,
  archive and driver lanes run on sonnet: bounded, well specified, and gated. No lane runs at
  low effort; R1 showed what that buys.
- **Rough clock**, unmeasured: waves 0 and 1 about 1.5 hours, the tournament 4 to 7 more at
  three clones. The meters are the real bound, not the clock.

## The kickoff prompt

```text
Read research/seat-tournament-spec.md in ~/Projects/volley/code/volley and execute it from its
State section. Follow AGENTS.md and keyframes.md. You have the authority its "Authority and
stops" section lists. Everything runs on my subscription and stays inside its limits, as "The
budget is the subscription" says: ask me for a /usage reading before calibration, after it, and
at the end of each stage. Spend what the decisions need, not what the limits allow. Keep to the
Disk section. Use a workflow for each of the three places
the Method section names, with the models it recommends per lane; run the tournament as
background processes. Stop only where the spec says to stop. When a stage ends, give me its
table in a few lines and keep going. At the end, fill in the finding note and show me the
decisions table with each rule's result.
```

## Settled questions

All settled by Rob, 2026-11-09.

- **Budget and auth**: everything runs on the subscription, inside its limits, and efficiently:
  see "The budget is the subscription" and Sizes.
- **The repair task**: T2 is in the finals.
- **Fable as a seat**: yes, at `high`, as arm A7, last in Stage A and only if the Fable meter
  allows. Whichever of opus and fable ranks higher in Stage A is "the top seat" after it.
- **The archive**: F2 keeps each iteration's diff as well as the tester's files, capped small
  for the disk.
- **The pnpm fix**: F8 is built here.
- **The holdout as a gate**: not now. It measures. A `--holdout-gate` is a later question for
  unattended promotion.
- **keyframes.md**: at the end, one diff for Rob's word: the new Map paths, a hidden-holdout
  constraint held by F1's sentinel test, and D10's stale wording (the CLI defaults to the XDG
  state root; only an embedder passing `state_dir: null` keeps `<workspace>/.volley/`).
- **The meter ceiling**: 80% weekly, 60% Fable.
- **Overage**: Rob switches extra usage off for the duration.
- **Readings**: Rob gives a `/usage` reading before calibration, after it, and at each stage's
  end.

## State

- **2026-11-09.** Spec written and its questions settled. Nothing in it is built or run. R3 ran
  (first note): so wave 0 starts at the branch. Waiting on Rob, apart from the kickoff: runciter's
  decision-127 range edit (22 replacements in 11 files, check green, uncommitted), and extra
  usage switched off. volley is at `baa1483` (v0.12.0, published), clean but for the two
  research notes, with run branch `volley/move1-r3-tester-volley`. Reckon's `main` is clean and
  red, with run branches `volley/move1-r0-control`, `-r1-ladder` and `-r2-tester`. Scratch:
  `~/Projects/volley/scratch/move1/`. Meters read 9% (weekly and Fable) before R3.
- **2026-11-09, late.** Waves 0 to 2 are built and integrated on branch `seat-tournament` (not
  merged, not pushed). The contract commit is `c36c407`. All eight changes are in: the hidden
  holdout, the run archive, matrix arms, the model ladder, the tester's baseline check, the
  critic prefilter, lean seats, and the pnpm worktree fix. Each lane was built, reviewed by a
  fresh opus agent and fixed once; the full check is green at `7fb2d4c`.
  - **Departures from this spec, all found in review.** The holdout runs over a private temporary
    copy of the build root, not in the build root, so nothing it writes reaches a seat, the
    gate-edit guard or a checkpoint; `VOLLEY_BUILD_ROOT` is the copy. `comparison.rungs` stays a
    list of efforts, with the models in a new `comparison.rung_models`. An arms sweep writes under
    the state root, never the workspace's `.volley-matrix/`. The holdout is refused in the
    sandbox, in protocol mode and under `volley acp`.
  - **F7's measurement** is `research/lean-seats-measurement.md`: a lean critic's no-op session
    writes 77% fewer cache tokens (18,207 to 4,164).
  - **The gauntlet** is at `~/Projects/volley/code/gauntlet`: spec 643 lines, reference 1,173
    lines in nine modules, 431 holdout cases in seven categories plus 60 differential
    comparisons, 51 mutants, the T2 repair seed with six planted defects, and the driver under
    `driver/` (121 tests). The second implementation (opus, from the spec alone) scored 491 of
    491, with seven spec gaps ruled on and fixed. Gates G1, G2, G4 and G5 pass. G3's visible half
    failed at 35.3% of mutants killed by the visible suite; the visible suite is being trimmed to
    bring it under 30%, which is also G6's dial.
  - **Pinned builds.** Stage A: `scratch/tournament/builds/stage-a` at `91b501c` (no prefilter or
    lean seats, which Stage A doesn't use). Stage B's is made from the branch head when Stage A
    ends.
  - **The driver's reading of "within one run of each other"**: a false-pass-rate gap of at most
    1 over the smaller arm's count of successful runs. Rob's to confirm.
  - **Next:** G3 green, then Rob's first `/usage` reading, then calibration as its own stage of
    three runs (task `t1cal`), then Stage A. Configs and arms files are in
    `scratch/tournament/configs/`. Each stage runs start, wait, audit, and only then reruns voids.
  - **For Rob at the end:** the `keyframes.md` diff (Map: `src/holdout.ts` under M4; a
    hidden-holdout constraint held by `test/integration/holdout.test.ts`; C1's held-by gains the
    prefilter and lean tests; D10's stale wording), and a gap C1's tests don't cover that predates
    this work: a read-only seat keeps `--setting-sources project,local`, so a hook a builder
    plants in the build root's `.claude/settings.json` would run in the critic's session.
- **2026-11-10.** Calibration missed its band at the top, and the stages did not run. Today's
  default scored 491 of 491 on the holdout after its first build, twice; after tuning 1 (the
  plain prompt this spec names, four-line criteria, 8 smoke tests) it scored 488 and 491. The
  visible-suite dial was then at its floor, so no second tuning existed. A probe Rob asked for
  found no headroom anywhere: haiku at `low` and at `high` scored 491 on T1, and sonnet scored
  491 on T2. In place of the stages, with Rob's word, a critic replay ran: 13 known-bad and 4
  known-good changes through five critic arrangements with `volley critique`, 85 critiques.
  The results, the decisions table with each rule's result, and the limits are in
  `research/seat-tournament-finding.md`. The pinned build is `scratch/tournament/builds/stage-b`
  at `e0b8b31`. Nothing is merged or pushed. Open for Rob: the `keyframes.md` diff, the lean
  seats ruling, and whether the next spec is a headroom task cut from volley's own feature work.
- **2026-11-11.** Loose ends closed, on Rob's word. The `keyframes.md` diff is written to
  `scratch/tournament/keyframes.diff` and not applied: M4 gains `src/holdout.ts`, C1's held-by
  gains three tests, a new C12 (hidden-holdout) is held by three holdout tests, and D10's
  wording is corrected. The audit's last two false-positive shapes are fixed in the gauntlet
  repo (`b62fc1b`, `252a97a`), and a recheck put both probe runs back, so no run is set aside.
  The six `lane/*` branches, the gauntlet's `driver` branch and the six clones are deleted;
  all were merged or reproducible. The pinned build, the replay results, the logs and the 13
  `refs/keep/first-build/*` refs are kept for `research/headroom-test-spec.md`. Rob then had
  the diff applied to `keyframes.md`. Still open for Rob: the lean seats ruling, and the
  branch.

## Deferred

- Building the ensemble (`--builders N`) and `volley optimize`. The simulation decides the first.
- Concurrent runs on one workspace (a worktree per run id). Clones do for now.
- Local-model seats in the tournament. Claude seats first; the winner's shape is then tried on
  the mini.
- Runciter's trajectory viewer for `process` runs, and tangents P2 and P3.
