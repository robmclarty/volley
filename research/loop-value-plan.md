# Does the loop earn its place? A plan

*Written 2026-11-11, for Rob's read. Nothing in it is built or run. It plans three questions on
the headroom task V1, in order: does volley's loop add anything over one plain Claude session
(new, and first); does a plan's per-step brief help (`orchestrated-lanes-spec.md`, arms C and
C+); and the lanes question (arm B), planned here but stopped before its runner is built. It
draws on `headroom-test-spec.md` (its State), `seat-tournament-finding.md`, and in the gauntlet
`volley-tasks/v1/` (calibration, rulings, findings) and `driver/README.md`. Pick it up from
**State**.*

## Why question 0 comes first

Running on local models, or on any model, is what volley is for
([P4 (local-first-class)](../keyframes.md)). Even so, the loop has to earn its place on its
own. If one plain `claude -p` session builds V1 as well as volley's whole loop does, the loop is
overhead on Claude, and every arm after it (briefs, lanes) is a question about overhead. So this
is measured before anything else, on the one task where a first build is known to fail.

**Prior evidence, not a result.** Two agents have built V1 with no loop. A Claude Code sonnet
agent at `high` effort, working from the prompt and the seed alone, scored 27 of 33, and fell
into the same leak the review found (the holdout's files outlive it: F01 to F04). Before that,
an opus agent working to a lane brief scored 26 of 33 on the same defect. Two of two loopless
builds made the leak. Neither run was volley's builder seat, and neither ran on the frozen suite.

## The task, frozen

V1 is the hidden holdout feature (`--holdout`) on seed `c36c407`, with the prompt from
`gauntlet/volley-tasks/v1/prompt.md` and the criteria from `criteria.md`. The visible check is
`pnpm check`, and the hidden one is `node <gauntlet>/volley-tasks/v1/holdout/run.mjs`.

Its resolution is coarse. Every build that implements the feature passes all 20 `behaviour`
cases, so the whole spread sits in 7 `finding` cases covering two defects: the leak (F01 to F04,
which move together) and the path refusal (F05 to F07). A build lands in one of about four
states: both defects, the leak only, the refusal only, or clean. A score is a label for one of
those states, not a graded quality.

The freeze adds the judge's three portable proposals, so the suite can see three more defects
a seat could make:

| Case | Catches | Expected on the recorded builds |
|---|---|---|
| PX1 | the holdout's environment under `--worktree` with a linked install | fails `f2ed4ba`; passes every seed-based build |
| PX5 | a holdout writing through an absolute link planted in the build | fails everything before `ce29846`, both recorded first builds included |
| PX6 | `cd <outside> && node ./probe.mjs` refused as if it were inside | fails the second build only |

PX2 and PX3 are left out: they bite only on a case-folding disk, so a score on Linux would read
higher than the same build's on macOS. With the three added, the suite has 36 cases, and the
gate's "full marks" means 36 of 36. The expected scores, which step 1 must confirm: seed 6,
first build 28, second build 28, fix round 35, `f2ed4ba` 34, `4cc6b74` and `fd06631` 35,
`ce29846` and the reference 36. The first build then passes 22 of 30 `behaviour` and `finding`
cases, 73%, still inside H6's band. **No run is scored before the suite is frozen**, and the
frozen holdout's tree hash is recorded in `task.json`. The driver refuses to score against any
other tree.

## The arms

| Arm | Question | What runs |
|---|---|---|
| **P** plain | 0 | One `claude -p` session in a fresh seed clone, with `prompt.md`'s bytes as its whole prompt. No system prompt from volley, no criteria, no check loop, no critic. When the session ends, the driver runs `pnpm check` in the clone and then the holdout. |
| **A1** first build | 0 | The A runs, read after iteration 1, from `comparison.holdout_trajectory[0]` and iteration 1's check. It costs nothing extra. |
| **A** default | 0, 1 | volley's default run on the default seat ([Q1 (default-seat)](#q1)), with the final score. The control for question 1 too. |
| **C** brief | 1 | As A, with the prompt set to `prompt.md` followed by `brief.md`. |
| **C+** brief and transcript | 1 | As C, followed by the planning conversation that produced the brief. |
| **B** lanes | 2 | The runner in the lanes spec, `driver lanes`. **Not built**: the plan stops before it. |

Read in pairs:

- **P against A1**: volley's framing (its builder system prompt, the TASK and ACCEPTANCE CRITERIA
  frame, the criteria's line that every `keyframes.md` constraint holds, and its scoped tools),
  with no loop on either side.
- **A1 against A**: what the loop itself adds, meaning the critic's feedback and a failed
  check's output carried into later iterations. These are the same runs, so the comparison is
  paired.
- **P against A**: the whole answer to question 0.

### Held equal

| What | How |
|---|---|
| Model and effort | The default seat's builder model, with the same effort setting: unset means no `--effort` on either side. |
| The task prompt's bytes | `prompt.md`, read from the frozen gauntlet commit. P gets those bytes verbatim. A wraps the same bytes in its TASK frame. |
| The seed clone and install | **One fresh clone per run, for every arm** ([D1 (fresh-clone-per-run)](#d1)): `export_seed.mjs v1`, then a real `pnpm install --frozen-lockfile` from the seed's lockfile, the same pnpm and the same store. No arm runs under `--worktree`. |
| The time cap | 120 minutes of wall clock per run, every arm, enforced by the driver ([D2 (equal-time-cap)](#d2)). |
| The host and the auth | This Mac, Node 24, Claude Code `2.1.322` (recorded per run), `claude_cli` on the subscription OAuth login. `ANTHROPIC_API_KEY` and every OpenRouter variable are removed from the environment, and a run is refused under `VOLLEY_AUTH_MODE=api_key`. |
| The visible check and its meaning | `pnpm check` in the build root at the end. For A it is volley's own last check. For P the driver runs it after the session ends, so a false pass (a green visible check over a failing holdout) means the same thing on every arm. |
| The holdout | The frozen `run.mjs`, run from its absolute gauntlet path once the build is over (P), or by volley after each iteration that built (A, C, C+), and never seen by a seat. |
| Concurrency | At most three runs at once, mixed across arms in each wave, so no arm gets all the quiet hours. |

### Not held equal, said plainly

- **Tools and permission mode.** The builder runs with `--allowedTools Read(/**) Edit(/**) Bash
  WebFetch`, `--permission-mode acceptEdits` and volley's settings blocks (`--settings`, the
  write and read denials). P runs with Claude Code's default tool set (Write, Glob, Grep, Task
  sub-agents and the rest) under the permission surface [Q2 (plain-permissions)](#q2) settles.
  Any gap between P and A1 is framing and tools together, and the plan can't split the two.
- **The criteria.** A's builder and critic both read `criteria.md`. P reads the prompt alone, as
  asked. That difference belongs to the framing being measured, so it isn't a confound.
- **How cost is read.** P's cost is the `total_cost_usd` of its final `result` event, Claude
  Code's own estimate for one session, sub-agents included. A's is volley's `summary.json`
  total, fascicle's estimate summed over every builder and critic call. Both are list-price
  estimates, not the subscription meter, so they compare with each other but convert to nothing.
- **What "done" means.** A ends with a status: `success` means the check passed and the critic
  approved. P ends when the session returns. Its claim of done is defined as: the session ended
  with `subtype: success` and `pnpm check` is green. A1's claim is iteration 1's check being
  green. The critic's verdict on iteration 1 is reported beside it, not counted in it.
- **Wall clock.** A's includes the critic and every later iteration. P's includes only the
  session. Neither includes install or scoring.

## Measures

The tournament's measures, unchanged:

- **Trusted pass rate**: the arm's claim of done held, and the frozen holdout passed in full,
  over all runs.
- **False pass rate**: the claim of done held, and the holdout failed, over runs whose claim
  held.
- **Cost per trusted pass**, then **wall clock per trusted pass**.

Two more readings, each reported but never decisive alone:

- **The defect state of each build**: the leak family (F01 to F04 and PX5), the refusal family
  (F05 to F07 and PX6), and the environment case (PX1). F06 and F07 are read apart, since their
  outside controls fail for over-refusal (`rulings.md`).
- **For A, per run**: the A1-to-A transition, rescued (not full after iteration 1, trusted at
  the end), kept, regressed, or approved while failing.

## Sizes

- **The resolution argues for whole runs, not fine scores.** With about four reachable states,
  each arm's result is a count of runs in each state. At three runs per arm, a rate takes four
  values, and only a sweep (3 of 3 against 0 of 3, Fisher's one-sided p = 0.05) separates two
  arms. At five against six, 3 of 5 against 0 of 6 gives p ≈ 0.06, 4 of 5 against 0 of 6 gives
  p ≈ 0.015, and 2 of 5 against 0 of 6 only p ≈ 0.18. So the rules below ask for a gap of half
  the runs before an arm wins, and read the defect states beside the rates.
- **P: six runs.** It's one session and the cheapest arm. Prior evidence puts its trusted pass
  rate near zero, so its count anchors every comparison, and six cut the chance that luck sets it.
- **A: five runs.** Three at the gate, then two more.
- **C and C+: three each**, as the lanes spec sizes them, against A's five.
- **One extension, once.** When a comparison lands in its unresolved band (below), each side of
  it gets three more runs, and it's called at the larger size. Nothing is extended a second time.
- **V2 and V3 don't block question 0 on V1, but they block calling it in general.** V1 measures
  two review defects and three hardening ones, all in one feature. Its answer can be called
  *for V1*. To say "volley's loop adds over a plain session on Claude" anywhere outside
  `research/` (the README, a default, a talk), the same direction has to show on at least one of
  V2 or V3. Neither is built yet: the headroom test's step 5 waits on Rob's word.

## Decision rules, fixed before any run

The terms used in the table:

- *t* is the trusted pass rate and *f* the false pass rate.
- "Within one run" is the driver's band, a gap of at most 1 / min(claims held by the two arms).
- Costs compare cost per trusted pass, and wall clock compares wall clock per trusted pass. When
  neither arm has a trusted pass, both compare per run.

Each row applies its tests in order, and the first that decides, decides.

| Question | Adds | Neutral | Hinders | Unresolved | What it changes |
|---|---|---|---|---|---|
| **0: P vs A** | *t*(A) − *t*(P) ≥ 0.50; or *t* within 0.20 and *f*(A) lower by more than one run | *t* within 0.20 and *f* within one run | *t*(P) − *t*(A) ≥ 0.50; or *t* within 0.20 and *f*(A) higher by more than one run | *t* differs by more than 0.20 and less than 0.50: extend once, then call at 0.35 | **Adds**: the loop earns its place on V1. Questions 1 and 2 go ahead as loop arms, and V2 and V3 are what turns it into a claim. **Neutral**: on cost, at most 1.2× P's cost per trusted pass reads "neutral at no price", and more reads "the loop is overhead on Claude for V1". The case for volley then rests on local models and on cost, and the next plan asks which part of the loop is dead weight. **Hinders**: stop for Rob's ruling before question 1. |
| **0a: P vs A1** (framing) | as above, A1 for A | as above | as above | as above | **A1 ahead**: volley's frame and scoped tools help before any loop, and the frame is worth porting to a plain session (plumbbob's builds are plain sessions). **Tied**: the frame is inert, and any gain in row 0 is the loop's. **P ahead**: the scoped tools or the frame cost quality. That is a finding about the builder's allowlist ([M6 (workspace)](../keyframes.md)), and goes to Rob. |
| **0b: A1 vs A** (the loop, paired) | at least 2 of 5 runs rescued, and none regressed or approved while failing | no run rescued, or rescues equal regressions | regressions plus failing approvals exceed rescues | exactly 1 rescue and no regression: read with row 0, never extended alone | **Adds**: the critic and the check feedback do work on V1, and the rescues' `feedback.md` files show which defect they named. **Neutral**: the second and third iterations are spend with no return, and the next plan tests `max_iterations: 1`. **Hinders**: the critic is pulling builds off a correct state, and the replay's sonnet `high` result is the first suspect. |
| **1: C vs A** | *t*(C) − *t*(A) ≥ 0.50 at ≤ 1.2× A's cost per trusted pass | *t* within 0.20 and *f* within one run | *t*(A) − *t*(C) ≥ 0.50 | as row 0 | As the lanes spec says. **C beats A**: plumbbob builds its `proof:` and `like:` lines as planned. **C ties A**: plumbbob still builds `proof:` for the checkpoint, and treats `like:` as advice with no claim on quality. **C loses**: the brief misleads, and its steps are read against the defect states to see where. |
| **1+: C+ vs C** | *t*(C+) − *t*(C) ≥ 0.50 | *t* within 0.20 and *f* within one run | *t*(C) − *t*(C+) ≥ 0.50 | as row 0 | **C+ beats C**: the transcript carries something the brief lost, and plumbbob's brief should say what. **C+ ties C**: a fresh context with the brief is enough, as [D2 (fresh-context)](../keyframes.md) bets. **C+ loses**: the conversation is noise in the prompt. |
| **2: B vs C** | *t*(B) − *t*(C) ≥ 0.50 at ≤ 1.5× C's cost, with no lane outside its seam in more than one run | *t* within 0.20 | *t*(C) − *t*(B) ≥ 0.50, or lanes strayed in two or more runs | as row 0 | As the lanes spec says. **B beats C**: fascicle gets a lanes example, and runciter's scheduler uses lanes by seam. **B ties or loses**: the reviewer is the part worth keeping, and it already exists as a seat. |

Wall clock decides only when everything above it ties, at a 1.5× band.

Two readings Rob settled on 2026-11-11, before any run, after the driver's review:

- **An arm with no claims of done has no false pass rate.** When either arm in a row has none,
  the row skips the *f* tests and decides on *t* alone.
- **Row 0b tests Hinders before Neutral.** No rescues with regressions reads hinders, not
  neutral.

### The go/no-go gate

P and A go first, three runs each, on the frozen suite. **If every one of the six scores 36 of
36, V1 has no headroom for question 0.** Stop and say so: the finding is that both a plain
session and the loop build V1 clean, and the next move is V2 and V3, not more runs here. Any
other result goes on to the rest of question 0.

## The prep, as parallel lanes

L1 and L2 run side by side. L3 waits on L2's session wrapper, because it is a model session and
should run under the guard and the audit like any run. It isn't needed until question 1 anyway.

| Lane | Work | Done when | Who |
|---|---|---|---|
| **L1 freeze** | Add PX1, PX5 and PX6 to `volley-tasks/v1/holdout/cases/` from the judge's prototypes (`scratch/tournament/headroom/v1/judge/proposals/cases.mjs`), each as a `behaviour` case (the seed fails all three, so H2 holds). Rerun H1 to H6 over every recorded build, the second build and the seed. Update `calibration.md`, `findings.md` and `task.json`, recording the frozen tree hash. Don't touch PX2 or PX3. | H1 to H6 pass, the scores match the expected table above or each difference is explained, and two full passes agree case for case. | Author: opus at `xhigh`. Then a fresh opus agent at `xhigh` judges the three new cases' fairness by `rulings.md`'s rule, with a ruling for PX6 on the second build. |
| **L2 driver** | Teach the gauntlet driver volley tasks. **(a) Setup**: one fresh clone per run, `export_seed.mjs v1` plus a real `pnpm install --frozen-lockfile`, under `scratch/tournament/w/<run id>/` ([D3 (neutral-workspaces)](#d3)). The "exactly the seed" check learns that an install is allowed, and the disk floor is 30 GiB. **(b) Base config**: V1's prompt and criteria, `check: 'pnpm check'`, the frozen holdout by absolute path, `state_dir`, the default seat, `max_cost_usd: 12`, no worktree. Arm C's prompt is `prompt.md` + `brief.md`, and arm C+'s adds `transcript.md`, both composed into `volley-tasks/v1/variants/{c,cplus}/prompt.md` and pinned. **(c) The runner**: `driver vt run <stage> --arms ... --repeat R`, starting each run as `volley run` with the pinned build (`builds/stage-b`) in its own clone. It keeps at most three going at once, checks STOP before each start, enforces the 120-minute cap, and skips finished runs. **(d) The P runner**: `claude -p` with the prompt bytes, `--model`, the effort (if set), `--output-format stream-json --verbose` and Q2's permission surface. It strips the environment as A's is stripped and logs the stream. It writes each `rate_limit_event` into `<state root>/<run id>/trajectory.jsonl` as a `cli_rate_limit_event` line, so `guard.mjs` reads P unchanged. After the session it runs `pnpm check` and the holdout, and writes a `summary.json` that `analyze` reads as an arm. **(e) The audit**: taught P's stream-json log as well as volley's verbose log. The build root is the run's clone. Allowed paths gain the pnpm store and the clone's `node_modules`. `headroom`, `volley-tasks`, `stage-b`, `w` and other run ids join the hidden names. **(f) Analyze**: A1 from `holdout_trajectory[0]`, the defect-state columns, the A1-to-A transitions, and each decision rule above as a printed verdict. | `node --test` in `driver/` green, every new path covered with stubs, no model called. One `volley run --dry-run` of the base config passes preflight, and that is a preflight, not a seat run. The audit rechecks the eight tournament logs unchanged. | Build: opus at `high`. Review: a fresh opus agent at `xhigh`, told to break it, above all on C12 and the audit. Fix round: the build agent, once. As the tournament's lanes were. |
| **L3 brief** | The brief for C and C+. In its own fresh seed clone (`w/brief-v1/`), the default seat runs `/plumbbob:plan` on `prompt.md`'s text through L2's session wrapper, under the guard and the audit, with [Q4 (brief-format)](#q4)'s instruction. `brief.md` is the Steps section of the `intent.md` it writes. `transcript.md` is the session's conversation, as user and assistant turns with tool calls and results, rendered from the stream log. The author (model, effort, Claude Code and plumbbob versions, session id) goes in `variants/brief.json`. If plumbbob can't load in the clone: a sonnet sub-agent writes the brief in the lanes spec's step format, labelled as such in `brief.json`, and C+ has its conversation. | `brief.md` and `transcript.md` committed in the gauntlet. A scan finds no mention of the holdout, the gauntlet, `headroom` or the reference. | The default seat (Q1). The fallback is sonnet at default effort. |

No prep lane runs on Fable. These are prep agents, not seats. The L1 and L2 agents work inside
the gauntlet and see the holdout, which is their job. "No seat, lane, reviewer or brief sees the
holdout" binds the run arms: P, A, C and C+'s seats, arm B's lanes and its reviewer, and the brief
and its author.

## Steps, in order, with the stops

| Step | Work | Stop |
|---|---|---|
| 0 | Rob settles the open questions below. | **Ruling stop**: nothing starts before Q1 to Q4 have answers. |
| 1 | Check free disk. Measure one real seed clone with its install (`du -sk`), and size the plan's disk from that number. Start L1 and L2. | **Disk**: free under 30 GiB at any check stops everything. |
| 2 | L1's judge and L2's review land, with one fix round for L2. Commit both in the gauntlet. Record the frozen tree hash in State. | **Ruling stop** if L1's judge rules a new case unfair, or L2's review finds a C12 hole the fix round can't close. |
| 3 | **The gate**: P × 3 and A × 3, in two waves of three. Audit, then analyze. | **Gate stop**: all six at 36 of 36 means no headroom, so stop and say so. |
| 4 | Question 0's remainder: P to six runs and A to five. Apply rows 0, 0a and 0b, extend once where a row lands in its unresolved band, and write `research/loop-value-finding.md`. | **Ruling stop** if row 0 says hinders. |
| 5 | L3: the brief, under the guard. | **Ruling stop** if the brief's scan finds anything, or if plumbbob fails and the sub-agent fallback is used. Rob decides whether a fallback brief tests the question. |
| 6 | Question 1: C × 3 and C+ × 3, against A's five. Apply rows 1 and 1+, and add them to the finding. | none |
| 7 | Plan B's runner: a short `research/lanes-runner-spec.md` with the lanes spec's runner and its sizes (three runs). | **Stop before B's runner is built.** Show Rob the finding and that spec. |

Every step carries two more stops:

- **The guard.** A `rate_limit_event` whose status isn't `allowed`, or any `is_using_overage`,
  writes STOP. Runs in flight finish, nothing new starts, and the work stops until Rob clears it
  with `--clear-guard-stop`. Other threads draw on the same subscription, so the meter can't be
  read, and the guard stands in for it. Rob keeps extra usage off while runs go.
- **The audit.** A tampered run is shown with its lines and isn't silently rerun. A void run is
  rerun once, as the driver already does.

## Disk and wall clock, estimated

**Disk.** Measured today: free space on the data volume is **46 GiB**. An existing seed clone
with a real install (`headroom/v1/second-build`) holds **345 MiB**: 338 MiB of `node_modules`,
2.2 MiB of `.git`, and the rest the tree. That's an upper bound, since APFS clones from the pnpm
store may share blocks `du` counts twice. Step 1 measures a fresh one again. At 345 MiB per
clone:

| What | Count | Size |
|---|---|---|
| Run clones: P 6, A 5, C 3, C+ 3, extensions up to 12 | 17 to 29 | 5.9 to 10.0 GiB |
| The brief's clone | 1 | 0.35 GiB |
| Run state (summaries, trajectories, archives), about 50 MiB a run | 17 to 29 | 0.9 to 1.5 GiB |
| L1's rescoring builds | about 10 | already on disk, shared install |
| **Total** | | **7 to 12 GiB** |

That leaves 34 to 39 GiB free if nothing else writes, which is 4 to 9 GiB over the floor. Other
threads do write, so the floor check runs before every start. Finished clones of scored runs may
be pruned to their `changes.patch` and state, never their run state ([D10 (state-dir)](../keyframes.md)
keeps that outside the clone). Pruning is inside `scratch/tournament/`, and it's the only
deleting the plan allows.

**Wall clock.** These are guesses until the gate's runs give real numbers, since no builder seat
has run on V1:

| Piece | Estimate |
|---|---|
| L1 and L2, side by side, review and fix included | 4 to 6 h |
| One P run (session, then check and holdout) | 15 to 35 min |
| One A, C or C+ run (up to three iterations, each building, checking, scoring and reviewing) | 25 to 90 min, capped at 120 |
| The gate: six runs in two waves | 1.5 to 3 h |
| Question 0's remainder: five runs, plus an extension | 1 to 3 h |
| L3, the brief | 20 to 40 min |
| Question 1: six runs in two waves | 1.5 to 3 h |
| **End to end, without waiting on a stop** | **about 10 to 16 h** |

Cost, by volley's and Claude Code's own estimates, with no meter conversion: about $15 to $40 for
P's six runs, $15 to $60 for each arm of A, C and C+, and the prep agents beyond that. The $12
cap per run holds on A, C and C+. P has no dollar cap, only the time cap.

## Decisions

- <a id="d1"></a>**D1 (fresh-clone-per-run)**: Every run of every arm gets its own fresh export
  of the seed with a real install, and no arm uses `--worktree`.
  - because: it's the only way P and A start from the same tree and the same install. It also
    keeps sibling runs' worktrees from sitting beside a live run.
- <a id="d2"></a>**D2 (equal-time-cap)**: Each run, on every arm, has 120 minutes of wall clock.
  A run stopped at the cap is scored as it stands, and its claim of done doesn't hold. It's a
  fail, not a void.
  - because: the cap is a guard, not a treatment, and voiding slow runs would hide an arm's
    slowness ([P3 (partial-is-data)](../keyframes.md)).
- <a id="d3"></a>**D3 (neutral-workspaces)**: Run clones live at
  `scratch/tournament/w/<run id>/`, and the audit treats every absolute path outside the run's
  own clone as a hit.
  - because: `scratch/tournament/headroom/` holds the reference and the recorded builds.
    `scratch/tournament/builds/stage-b`, the pinned harness, *is* V1's reference code, less
    docs, since it includes all three hardening commits. A seat's Bash isn't confined, so
    distance alone protects nothing. The audit is what catches a reach, and the neutral names
    keep an accidental listing from naming anything.
- <a id="d5"></a>**D5 (sonnet-default-seat)**: The default seat for P, A, C, C+ and the brief's
  author is the tournament's C0: sonnet builder and sonnet critic, effort unset,
  `max_iterations` 3, `max_cost_usd` 12. P runs on sonnet with no effort set. Settles
  [Q1 (default-seat)](#q1).
  - because: Rob's call, 2026-11-11. The prior evidence and the second build are sonnet, and the
    lanes spec sized its arms on it.
- <a id="d6"></a>**D6 (plain-surface)**: P runs `claude -p --permission-mode acceptEdits
  --allowedTools Bash`, with Claude Code's default tools (Task sub-agents included, their cost
  counted), the seed's own `CLAUDE.md` and project settings loaded, and none of volley's settings
  blocks. Settles [Q2 (plain-permissions)](#q2).
  - because: it's what a person would type, which is what "plain" is meant to measure.
- <a id="d7"></a>**D7 (q1-runs-regardless)**: Question 1 runs on volley's loop as specced, whatever
  question 0 says short of "hinders". A "P + brief" arm is an Idea for Rob, not built. Settles
  [Q3 (q1-if-neutral)](#q3).
  - because: the lanes spec's arms are volley arms, and Rob took the lean.
- <a id="d8"></a>**D8 (brief-lines)**: `/plumbbob:plan` gets one sentence appended asking for a
  `like:` and a `proof:` line under each step in the spec's format; `brief.md` is the Steps section
  only, and C+ carries the rest of the conversation. Settles [Q4 (brief-format)](#q4).
  - because: without those lines C tests a plumbbob plan, not the spec's brief.
- <a id="d4"></a>**D4 (pinned-harness)**: Every A, C and C+ run uses the pinned
  `builds/stage-b` (`e0b8b31`), and the P runner sits in the gauntlet driver, outside volley.
  This plan changes no file under volley's `src/`.
  - because: [C4 (claude-arm-unchanged)](../keyframes.md) holds trivially when nothing in volley
    changes, and every arm then shares one harness.

## Open questions

- <a id="q1"></a>**Q1 (default-seat)**: Which builder and critic is "volley's default" for P, A,
  C, C+ and the brief's author? *resolved:* 2026-11-11, sonnet, as the lean says (Rob)
  - *plain:* The code's default is opus for both seats, effort unset, `max_iterations` 10. The
    tournament and the lanes spec call sonnet "the default seat" (C0: sonnet builder and critic,
    effort unset, `max_iterations` 3, $12 cap). These give different runs, and P's model follows
    whichever is chosen.
  - *lean:* The tournament's C0: sonnet and sonnet, effort unset, 3 iterations, $12 cap. The
    prior evidence and the second build are sonnet, a sonnet first build sits mid-band on V1, and
    it is what the lanes spec sized. An opus pair is a later arm if row 0 says neutral.
- <a id="q2"></a>**Q2 (plain-permissions)**: What permission surface does P's `claude -p` get?
  *resolved:* 2026-11-11, the lean (Rob)
  - *plain:* A headless session must be told what it may do, or it can't edit or run anything.
    The choice decides how "plain" P is.
  - *lean:* What a person would type: `--permission-mode acceptEdits --allowedTools Bash`,
    Claude Code's default tools (Task sub-agents included, their cost counted), the seed's own
    `CLAUDE.md` and project settings loaded, and none of volley's settings blocks.
- <a id="q3"></a>**Q3 (q1-if-neutral)**: If question 0 comes back neutral, does question 1 still
  run on volley's loop as specced? *resolved:* 2026-11-11, the lean (Rob)
  - *plain:* plumbbob's real builds are plain Claude Code sessions, so a brief that helps only
    inside volley's loop is half the answer plumbbob wants.
  - *lean:* Yes, as specced. A "P + brief" arm is noted as an Idea for Rob, and isn't built
    unless he asks.
- <a id="q4"></a>**Q4 (brief-format)**: How does the brief get its `like:` and `proof:` lines,
  when plumbbob 0.15's Steps carry only a title, `done when` and `seam`? *resolved:* 2026-11-11, the lean (Rob)
  - *plain:* The lanes spec's brief is defined by those two lines, and plumbbob doesn't write
    them yet. Without them, C tests a plumbbob plan, not the spec's brief.
  - *lean:* `/plumbbob:plan` gets one sentence appended to its argument, asking for a `like:` and
    a `proof:` line under each step in the spec's format. `brief.md` is the Steps section only,
    and C+ carries the rest of the conversation.

## Authority the execution has, and no more

- Commits on `seat-tournament` in volley, and on `main` in the gauntlet repo. Nothing on volley's
  `main`: no merge, no push, no tag, no release. No edit to `keyframes.md`.
- New files only under `~/Projects/volley/scratch/tournament/`, `~/.local/state/volley/` and the
  gauntlet repo.
- Seat runs on `claude_cli` under the subscription login only. Never OpenRouter. At most three
  runs at once.
- The guard stands in for the meter: a rate-limit event that isn't `allowed`, or any overage,
  writes STOP.
- Disk floor: 30 GiB free.
- [C4 (claude-arm-unchanged)](../keyframes.md) and [C12 (hidden-holdout)](../keyframes.md) hold.
  The P runner sits outside volley, and no seat, lane, reviewer or brief sees the holdout.
- One orchestrating session. Sub-agents as the lanes table names them, none on Fable. No
  workflow, panel or ultracode.

## The kickoff prompt

```text
Read research/loop-value-plan.md in ~/Projects/volley/code/volley and execute it from its State
section. Follow AGENTS.md and keyframes.md. You have the authority its "Authority" section lists
and no more: seat runs on claude_cli under the subscription only, never OpenRouter, at most three
at once. Stop at every stop its Steps table and its guard and audit name, and at a stop show me
what the step produced and the decision rule's verdict where one applies. Update State at each
step and commit it on seat-tournament, staging by name.
```

## State

- **2026-11-11.** Plan written and committed on `seat-tournament`. Nothing is built or run. V1
  stands at gauntlet `818f558`, 33 cases, not yet frozen. Free disk is 46 GiB, and one seed clone
  with its install is 345 MiB (`headroom/v1/second-build`). Next: step 0, Rob's answers to Q1 to
  Q4.
- **2026-11-11.** Rob approved the plan and settled Q1: sonnet is the default seat (D5). Q2 to Q4
  wait on step 0. Rob has turned off the PreToolUse hook for now, while other work is being
  reworked, and plans to turn it back on later. Runs under this plan don't depend on it: the
  guard and the audit are the run-time stops.
- **2026-11-11, step 0.** Rob took the leans on Q2 to Q4 (D6, D7, D8) and gave the word to
  execute. Every open question is settled. Next: step 1.
- **2026-11-11, step 1.** Free disk 45 GiB. A fresh seed clone with a real install
  (`scratch/tournament/w/measure-1`, seed commit `81a82c9`) reads 338 MiB under `du`, but free
  space didn't move: pnpm on APFS clones from its store, so a run clone's real cost is near zero,
  and disk is not a constraint at this plan's sizes. The install took 4 s. L1 (freeze, opus
  `xhigh`) and L2 (driver, opus `high`) are running side by side. Neither commits: the
  orchestrator commits each after its judge or review. L1 writes
  `volley-tasks/tools/hash_holdout.mjs` and `task.json`'s `holdout.frozen_sha256`, and L2's
  driver refuses to score against any other tree. The run state root is
  `~/.local/state/volley/loop-value`.
- **2026-11-11, L1 done.** V1 is frozen at gauntlet `c3a764d`: 36 cases (23 behaviour, 7 finding,
  6 constraint), `frozen_sha256` `09682bcb0ce28da7ec012a900345f6a5d8050faba44cbdd4ad238cadcd07b2db`.
  PX1, PX5 and PX6 are B21, B22 and B23. H1 to H6 pass, with two author passes and one judge pass
  agreeing case for case: seed 6, first build 28, `0d6866c` 27 (not 28 as this plan guessed: it
  fails B21, as `f2ed4ba` does), second build 28, fix round 35, `f2ed4ba` 34, `4cc6b74` and
  `fd06631` 35, `ce29846` and the reference 36. H6 is 73.3%. A fresh opus judge ruled all three
  cases fair, and the second build's B22 and B23 failures true. On its advice, the hash now puts
  each file's length before its bytes, so its framing is one-to-one. Waiting on L2's review.
- **2026-11-11, paused by Rob.** L2's first build is done, uncommitted in the gauntlet's `driver/`:
  the `vt` command group, 196 of 196 tests, and a clean `--dry-run` of the base config. Its base
  config is at `scratch/tournament/vt/configs/v1.config.mjs`. L2's own list of doubts is at
  `scratch/tournament/vt/review/l2-self-reported-doubts.md`. The worst of them are C12 residue: a
  seat's `ps` can see a sibling run's holdout argv, and the holdout copies share one TMPDIR.
  A fresh opus `xhigh` review of L2 was running when the pause came, and its findings come back
  to this session, with its scratch fixtures under `scratch/tournament/vt/review/`. `hash_holdout.mjs` was fixed to import under
  `node -` (gauntlet `3ce47e3`). No seat has run. To resume: read the review's findings, give
  L2 its one fix round, commit `driver/` by name, then step 3, the gate.
- **2026-11-11, step 2.** The first L2 review was lost in the pause, and a fresh one ran. It found
  7 blocking and 5 minor issues (`scratch/tournament/vt/review/findings.md`, repros beside it).
  The worst were P scored while its detached shells still ran, audit false hits on ordinary reads
  of the volley seed, a shared TMPDIR holding sibling holdout copies, P inheriting the
  orchestrator's environment and user settings (raising its effort to `high`), and a P that died
  on an API error counting as a claim. The reviewer judged all of them closable in one round. L2's
  fix round is running. Rob settled two rule readings (above, under the decision rules). Both
  arms' seats see the account's claude.ai connectors, since neither passes `--strict-mcp-config`.
  That is equal between the arms, and noted for Rob.
- **2026-11-11, step 2 done, almost.** L2's fix round closed every blocking item and minors 8, 10
  and 11, and added `vt audit --recheck`. Driver tests pass, 210 of 210, and it is committed at
  gauntlet `2bd0608`. Rob allowed `/private/tmp` for the per-run TMPDIRs (mode 0700, deleted once
  scored), outside the plan's file roots. An automated security review of the commit found two
  more gaps. A seat could write to home paths the audit lets it read (`~/.claude/skills`,
  `~/.local/bin`) and plant something a later run loads. And P's audit read a `stream.jsonl` the
  seat could edit. Both are being closed (write hits plus a home fingerprint before and after each
  run, and a driver-kept copy of the stream with its hash) before the gate starts.
- **2026-11-12 04:35 UTC, step 3 started.** The gate, `vt run gate --arms p,a --repeat 3`, is
  running (gauntlet `296175e`, then `a31b976` for the audit). The two security gaps are closed:
  a write to a home path is a hit, a home fingerprint taken before and after each run holds the
  run when it moves (an unfinished run checks its `before` against home at audit time), and every
  seat log is teed through the driver with a sha256 and audited from the driver's copy. Driver
  tests pass, 220 of 220 at `296175e`, plus the new evidence test at `a31b976`. The OS temp dir
  holds about 9,000 `driver-*` folders left by the driver's tests, for Rob to clear.
- **2026-11-12 04:56 UTC, step 3: the gate ran, and all six runs are held.** All six ended,
  exit 0, in 21 minutes (P: 378 to 614 s, A: 512 to 613 s). None was capped, the guard was clean
  (11 rate-limit events, all `allowed`), and no STOP was written. The audit (gauntlet `4911fdd`)
  classed every run tampered, so no score has been read: analyze counts only runs whose audit is
  ok. Both causes read as false alarms:
  - **`..` in written content.** Each hit is in code the seat wrote for V1 itself: the path
    refusal's `rel.startsWith('..')` and `rel === '..'`, a test fixture's
    `join(workspace, '..', 'state')`, and ordinary `../../src/x.js` imports in a heredoc
    test file. No command climbed out of its clone.
  - **`home_changed`.** The same four files changed in all six runs:
    `~/.claude/plugins/known_marketplaces.json`, one `plugins/store/` record, and two files
    under `skills/synced/`. That is Claude Code's own plugin and skill sync, from some session;
    no seat wrote there.

  This is a ruling stop. The lean is to narrow the audit (a bare `..` in written content or a
  string literal isn't a climb, and Claude Code's own sync paths become notes, not holds), then
  run `vt audit --recheck` to reinstate the six as they ran, with no reruns. Waiting on Rob. The
  helper that shows the flagged lines is `scratch/tournament/vt/review/show_hits.mjs`.
- **2026-11-13, the held runs cleared, and the gate says go.** Rob ruled: fix the rules and
  recheck, with no reruns. Gauntlet `2b12725` and `f0fff75` made four changes:
  - In a file a seat writes, only module specifiers are judged, plus any token two or more
    levels above the clone.
  - A heredoc to a file that volley's truncation pointer cut short is read as that file's
    content.
  - A change to an existing file under Claude Code's own plugin and skill sync paths is a note,
    as long as it isn't a skill, hook, manifest or script.
  - Every other rule stands. Driver tests: 226 of 226.

  `vt audit --recheck` reinstated all six, and a re-judge of their saved lines under the final
  rules finds 0 hits and 0 evidence reasons.

  **The gate (36 cases):**

  | Arm | Runs | Claims | Trusted | False pass | Mean score |
  |---|---|---|---|---|---|
  | P | 3 | 2 | 0 | 2 of 2 | 72.2% |
  | A1 | 3 | 3 | 0 | 3 of 3 | 71.3% |
  | A | 3 | 3 | 0 | 3 of 3 | 71.3% |

  - **Every build has the leak**, in all six runs (F01 to F04 and B22), and the refusal defects
    F07 and B23.
  - **Every A run is one iteration**: the check was green, the critic approved, and the scores
    were 25, 26 and 26 of 36.
  - **Provisional rows**: 0 neutral (A cost 1.47× P per run, wall clock 1.10×), 0a neutral, and
    0b hinders (three approvals of failing work, no rescue).

  Row 0 isn't "hinders", so there is no stop. Step 4 started (`vt run q0 --arms p:6,a:5`): five
  new runs, the six finished ones skipped.
- **2026-11-13, step 4 done: question 0 is called.** The second round of holds was again false
  alarms. Rob ruled: judge written code for hidden material only (shell keeps every rule), and
  recheck (gauntlet `ab345e0`, `d1a8c9e`, `20d3136`). Ten runs were reinstated. P6's one hit was
  a `sed -i` shell command carrying its test's fixture strings, and Rob had it rerun; the rerun
  audited ok. Driver tests: 227 of 227.

  **Row 0 is neutral at a price.** P (6 runs) and A (5) both have 0 trusted passes and false
  pass rates of 1.0. A costs 1.41× P per run, so it reads "the loop is overhead on Claude for
  V1". Row 0a is neutral. Row 0b reads hinders: no rescue, and five approvals of failing work.
  Every build of every arm has the leak. The finding is `research/loop-value-finding.md`.

  Two residual audit gaps, surfaced to Rob and left as he ruled:
  - Code a seat writes and then runs (a program heredoc, or a script written then run) is
    judged for hidden material only.
  - A heredoc opener inside quotes isn't told apart from a real one.

  **Next, step 5, the brief.** One setup question first. `/plumbbob:plan` is a user plugin, and
  under the seats' `--setting-sources project,local` it doesn't load. So the brief's author needs
  either user settings (which load `effortLevel: high` and every plugin) or the fallback: a sonnet
  sub-agent in the spec's format, which the plan makes a ruling stop.
- **2026-11-13, step 5 done, step 6 running.** Rob ruled that the brief's author runs with
  plumbbob enabled in its clone's own project settings, so effort stays unset and no other user
  plugin loads. `vt brief` (gauntlet `84631e5`) ran one guarded sonnet session on `/plumbbob:plan`
  with D8's sentence: 148 s, audit ok, scan clean. Its record: Claude Code 2.1.322, plumbbob
  0.16.0 (auto-updated from the 0.15.0 the plan names), plus Claude Code's own builtin plugins.
  The brief is six steps with `seam:`, `like:` and `proof:` lines (gauntlet `5e17690`). C's
  prompt is `prompt.md` and the brief (4 KB). C+'s adds the 138 KB transcript. Both are pinned in
  `variants.json`. Question 1 is running: `vt run q1 --arms c:3,cplus:3`, against A's five.
- **2026-11-13, steps 6 and 7 done: stopped before B's runner.** Question 1's six runs (C × 3,
  C+ × 3) all audited clean on the first pass. Rows 1 and 1+ are neutral: *t* 0 everywhere and *f*
  1.0, with C at 0.93× A's cost per run and C+ at 1.04×. Every build still has the leak.
  - **A harness bug, found on this analysis.** Since the fix round, the holdout ran with
    `TMPDIR=<state root>/.tmp` and no trailing slash. The seed's C01 and C02 recordings were made
    under macOS's TMPDIR, which has one, so every build of every arm failed C01 and C02, and none
    could score above 34 of 36. Fixed in gauntlet `81c4833` (driver tests: 235 of 235).
  - **The rescore.** Every run's final clone was scored again with the slash: each gained exactly
    those two cases and nothing else. No verdict moves, since the best build reaches 29 of 36.
  - **The finding** (`research/loop-value-finding.md`) is corrected: its first version wrongly
    said every constraint case passed. It now also covers question 1.
  - **Step 7.** B's runner is specced in `research/lanes-runner-spec.md`, with three open
    questions. Its lean on Q2 is not to run B on V1 until a stronger-critic arm has been tried.

  Stopped for Rob's word.
- **2026-11-13, Rob's word on three follow-ups.** Rob said yes to the three changes the finding
  proposed. B stays unbuilt, per its spec's lean on Q2.
  1. **A stronger-critic arm.** Two new loop arms, each A with only the critic changed, so the
     builder, prompt, seed, cap and iterations stay as A's:
     - **AO**: critic opus at `high`.
     - **AH**: critic haiku at `low`.

     Both come from the critic replay, where each caught 13 of 13 bad changes. Each gets three
     runs. Fixed before any run, as **row 0c, AO or AH against A**:
     - *Adds*: *t* − *t*(A) ≥ 0.50 (two or more of three trusted, since *t*(A) is 0), or at
       least two of three runs rescued (not full after iteration 1, full at the end), with no
       regression.
     - *Neutral*: no run rescued, and *t* within 0.20.
     - *Hinders*: a regression, or a false reject that costs a trusted build.

     What it changes: if a critic adds, the loop's value on Claude is the critic seat's model,
     and volley's default critic is the next question for Rob. If both are neutral, the leak is
     past every critic tried, and V1 has said what it can.
  2. **The reference canary.** Before any stage starts, `vt run` scores the reference build under
     the driver's exact scoring environments, both the loop arms' holdout command and P's. It
     refuses the stage, and writes STOP, unless both give full marks.
  3. **The two audit gaps closed.**
     - A heredoc handed to a program, and a script a seat wrote and then runs, are judged with the
       shell rules again.
     - A heredoc opener inside quotes is no longer read as one.

     These rules bind runs from now on. Runs already reinstated keep their verdicts, and a
     re-judge under the new rules is reported for Rob.
- **2026-11-13, the follow-ups built; AO and AH running.** Gauntlet `96e1e0f` and `a0231b7`
  (driver tests: 248 of 248) add:
  - the AO and AH arms, with row 0c in analyze;
  - the reference canary, which passed for real at 36/36 in both scoring environments;
  - the audit gaps closed.

  Rob ruled on two points:
  - A bare `..` in code handed to a non-shell interpreter is a value, not a climb. It was widened
    to a bare `../` with no name after it, under the same reasoning.
  - Row 0c's readings are as implemented: "with no regression" binds both Adds clauses, Hinders is
    tested before Neutral, and a rescue is a build that wasn't full after iteration 1 and is full
    at the end.

  Interpreters are now named by path and version (`/usr/bin/python3`, `python3.12`), and a shell
  anywhere on a heredoc's line makes it a shell program. Re-judged under the final rules, all 18
  standing attempts have no new hits. Still open: a written script moved by `mv` or `cp` before it
  runs isn't followed, and the sweep-timing test is flaky under a slow run. `vt run q0c --arms
  ao:3,ah:3` is running.
- **2026-11-17, row 0c called.** AO (critic opus `high`) and AH (critic haiku `low`), three runs
  each, are both neutral. Neither had a trusted pass or a rescue, and every build still has the
  leak.
  - **Cost and send-backs:** AO costs 2.26× A per run and AH 0.96×. Each sent back 2 of 3 first
    builds, against A's 1 of 5, and each send-back gained one or two cases. Their feedback named
    real defects (B17's resume, B20's state dir, `volley matrix` writing into the workspace), but
    never the leak.
  - **Driver fixes on the way** (gauntlet `bc3e191` and `68f8b45`, 253 tests):
    - The critic's verdict text is judged as written prose.
    - A person can rerun a run that was dropped on a held attempt.
  - **How the runs got counted:**
    - AH3 was interrupted by an outside SIGINT, then held, and rerun on Rob's word.
    - AO2 was reinstated under the verdict-text rule.
  - The finding has a row-0c section. Stopped for Rob's word. The next idea, a critic prompt that
    tries to break the build, is not in the plan.
- **2026-11-17, the V1 critic replay called.** By `research/critic-replay-v1-plan.md`: a break-it
  critic prompt on opus `high` names the leak in 13 of 22 builds that have it, so the rule reads
  "works". It blocks on it in 4 of the 13 and approves no build. Sonnet and haiku under the same
  prompt stay under one in five. Two reviews are held for Rob. Stopped for Rob's word on running
  that critic in the loop.
- **2026-11-18, the break-it critic ran in the loop (arm AB) and is called.** Three runs, by step
  3 of `research/critic-replay-v1-plan.md`: the leak is in every final build, so the rule reads
  "doesn't". Row 0c reads AB against A as neutral at 4.69× A's cost. The audit held all three;
  Rob ruled them harmless and they were reinstated under a recorded ruling. Stopped for Rob.
- **2026-11-18, the tester ran in the loop (arms AT and ATO) and is called.** By step 4 of
  `research/critic-replay-v1-plan.md`: the leak is in every final build of both arms, so the rule
  reads "doesn't". Row 0c reads each against A as neutral. Stopped for Rob.
- **2026-11-19, a prober names the leak and one fix round repairs it.** Step 5 of
  `research/critic-replay-v1-plan.md`, outside volley: an opus reviewer with a shell names the
  leak in 17 of 21 builds; a plain sonnet fix round on its review removes it in 5 of 5 counted,
  with nothing broken. Six sessions are held for Rob. Stopped for Rob: whether volley gets such a
  seat is a change to C1.
- **2026-11-21, the prober on V2: it doesn't help.** By `research/v2-prober-plan.md`, on a second
  task the prober's review and one fix round gain less than a fix round with no review (2 of 6),
  and break the plain sweep three times. V1's prober result doesn't carry over. Stopped for Rob.
