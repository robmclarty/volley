# Does volley help a local builder? A plan

*Written 2026-12-07, for Rob's read, before a successor tool is built. Revised the same day after a
method review and a feasibility review (see "Review notes"). On Claude, a full volley run has
added no accuracy over a bare `claude -p` at 5 to 10 times the cost (`loop-value-finding.md`,
shinbun, gauntlet V1). The one positive data point for the pipeline is a local builder's
([D16 (larger-model-lays-out-the-work)](../keyframes.md)), and a local builder has never been
measured against its own bare arm on a set of tasks. This plan does that. Nothing in it is built
or run, and nothing runs until Rob approves it. **It no longer fits one night or three: the honest
estimate is about five nights, up to nine in the worst case (see "Sizes and budget"), and Rob has
to agree to that, or cut it, before night 1.** Pick it up from **State**.*

## The question, and why it matters

volley's remaining claim is for small models: a local builder that can't finish a task alone
finishes it, or finishes it right, when a larger model lays out the work and breaks what it
built ([D16 (larger-model-lays-out-the-work)](../keyframes.md),
[S4 (local-builder)](../keyframes.md)). If that holds, it is the core a successor tool keeps. If
it doesn't, volley's pipeline has no measured value anywhere, and the successor starts from a
bare session.

The question has three parts, one per arm pair:

1. Does a Claude seat's brief and steps make a local builder's build better on a hidden holdout
   (arm 2 against arm 1)?
2. Does a Claude probe, with the fix done locally one step at a time, add to that (arm 3 against
   arm 2)?
3. Does the whole of it (arm 3 against arm 1) close enough of the gap to a bare frontier build,
   at a Claude spend below that frontier build's, for the local path to be worth running?

The arms differ in more than seats. Arm 3 also gets more local builder compute: a fresh session
per step, three rounds after the steps, and fix steps, where arm 1 on a green-seed task usually
gets one session (see "The arms"). Every run records builder tokens and builder minutes, so a gain
can be weighed against "the local model just ran longer".

## What prior data predicts, said before any run

Every prior figure is one run per cell unless stated. The predictions are stated as numbers so
each can be marked held or not.

**What the priors are.**

- **Local bare.** On shinbun thread-fix, 1 of 5 bare attempts finished, and it built the wrong fix
  (3 of 7, 232 min). On gauntlet T1, the one bare qwen3.8 27B run (`scratch/local/out/a1.*`) did
  **not** finish: it exited 3 at about 120 min with `builder failed on iteration 1: network after 4
  attempts ... UND_ERR_HEADERS_TIMEOUT`, and its 442 of 491 was scored from what was on disk
  afterwards. Under this plan's rules that run is an infrastructure failure, not a result. It is
  evidence that a stream dies on a long bare session; the 1,800 s first-byte fix and the read,
  bash, search and list windows came after it, so today's rate is unmeasured.
- **Local + steps.** Reached a green gate in 12 to 13 min on thread-fix against hours bare. No
  steps-only run has a holdout score: every prior `--steps` run had the prober on, and the 7-test
  scores of a3c to a6 were never recorded.
- **Local + steps + probe.** On T1, one opus break-it session plus one local fix session took 442
  to 489 ($1.58 of Claude, 107 min of fix, after a ~120 min build). Fix-steps runs a4 to a6 all
  ended satisfied, and the prober found the same residual edge-case defect in 5 of 5 stepped runs.
  On Claude, opus probing added 4 to 7 cases on V1; a second probe-and-fix round on V2 regressed.

**Predictions** (holdout cases; *g* as defined under "Decision rules"):

| Task | Bare (arm 1), mean of two | Arm 2 vs 1 | Arm 3 vs 1 | Arm 3 vs 2 (paired) |
|---|---|---|---|---|
| T1 (491) | in [380, 466]: kept | *g* in [0, 0.50) | *g* ≥ 0.50 | *g* ≥ 0.35, prober reached in at least 1 of 2 runs |
| T2 (491, seed 428) | in [440, 466]: kept, narrowly; a drop (≥ 467) is the main risk | *g* in [0, 0.50) | *g* ≥ 0.50 | *g* in [0.20, 0.50) |
| Threading (24, messy prompt) | in [0, 6] | *g* in [0, 0.50) | *g* in [0, 0.50) | *not reached* in at least 1 of 2 runs (cap) |

- **Bare fails on infrastructure and context, not on wrong code.** Each failed run (below 95% of
  the suite, calibration runs included) gets one recorded cause: context overflow, stream death,
  type-load failure, usage limit, or wrong code (the session ended on its own with a build that
  loads and fails cases). Prediction: at least half the failed bare runs, and at least 2 of the 3
  on threading, have a cause other than wrong code. **Falsified** if more than half the failed
  bare runs end cleanly on wrong code.
- **Steps on threading.** The messy prompt is used for every arm (see "The tasks"), so the steps
  arm has a layout to add. On the structured prompt, which already gives one interface and 17
  numbered rules, arm 2 would have little to add; that is why it is not used.
- **Cost.** Arm 3 spends $1 to $4 of Claude a run (list-price estimates on the subscription login).
  The comparator on each task, named now, is the cheapest recorded frontier build that reached
  *F*: T1 `t1p-hlow-r01` (haiku `low` builder, sonnet `high` critic, 491/491, $0.58,
  `seat-tournament-finding.md`); T2 `t2p-c0-r01` (sonnet, 491/491, $0.61); threading
  `messy-sonnet-2` (bare sonnet on the messy prompt, 24/24, $0.93). **Prediction: arm 3 loses the
  cost comparison on every task**, so the most it can claim is "the build itself stays local",
  not "volley is cheaper". The decision rules are written so the result can say which.
- **How much the local model did.** On T2 the spec seat reads six symptom reports and writes a
  brief and steps; if those name each cause and the code to change, the local model is
  transcribing. Prediction: on T2 the steps name the root cause of at least 4 of the 6 defects,
  and "the build stays local" has to be qualified there.

## The tasks

Three tasks, in run order. Each is scored by an independent suite no seat sees
([C12 (hidden-holdout)](../keyframes.md)).

| Task | Kind | Headroom, and why | Holdout and scoring | Context fit |
|---|---|---|---|---|
| **T1** reckon 2 feature, gauntlet `seeds/t1`, `tasks/t1/prompt.md` | Brownfield feature: grow a 4-module v1 into the 9-module v2 | Seed 60/491. Bare local 442, but from a run that died (above). Bare frontier 488 to 491. The cases bare local missed sit in `errors`, `differential` and `cross-module`. The only task with a measured local gap. The seed's visible check is red (gate G2: the v2 smoke tests fail). | `holdout/run.mjs`, 491 cases in 8 categories, about 4 s, no install, no network. It resolves `../reference` (`run.mjs:51`, `differential.mjs:24`), so a copy needs `holdout/` and `reference/` as siblings. Last stdout line is `{"passed","total","by"}`. | Reading fits (7 KB src, 10k-token SPEC.md). Writing 900 to 1,400 lines does not fit one session, which is what steps are for. |
| **T2** reckon 2 repair, `seeds/t2`, `tasks/t2/prompt.md` | Repair: six planted defects given as symptom reports, one vague | Seed 428/491 (87%), frontier 491. No local run on record. 467 is the drop line, so a bare repair of 4 or 5 defects drops it; haiku low hits the ceiling. The seed's visible suite is green. | The same runner and cases as T1. One planted defect shows in one category (G2). | Plausible with selective reads: spec plus src is about 21k tokens. |
| **Threading**, `scratch/shinbun-tasks/threading`, **messy prompt** (`prompt-messy.md`) for every arm | Feature in a large real repo: a pipeline stage in TS/Effect, a new Db read, a pure half under `src/editorial` | Seed 0/24, reference 24/24, bare sonnet on the messy prompt 24 and 24 ($1.08, $0.93). The repo (400 KB src, 38 KB `db.ts`) is where a bare local builder should run out of context. Risk: a build that doesn't type-load scores 0 in every arm. **Not droppable** (below). | `holdout/run.sh`, 24 vitest cases. It copies the build, `node_modules` included (about 369 MB and 12k files in `runs/sonnet-1`), and runs `pnpm exec vitest`. About 30 to 60 s, unmeasured. Not yet hash-frozen. Needs `pnpm install --frozen-lockfile` in the workspace and the corepack cache. | Hard. The prompt alone is about 2.7k tokens (9.9 KB), and the docs the stage needs are 47 KB. |

*F* per task: T1 491, T2 491, threading 24 (messy prompt). On the structured prompt bare sonnet
scored 23 and 23, so *F* there would be 23; it is not used.

**Left out.** Shinbun thread-fix is the only task with local data, but its 7 grading tests were
written by volley's own tester seat, were never checked against the prompt, miss the defect the
a6 prober found, and favour the arms that run the same tester. It is not C12-grade. V1 and V2 sit
in volley's own 32,500-line repo, where a 32k local builder would most likely sit at the seed's
score: a floor with no signal. reckon 1, rank and teardown have no headroom or no independent
holdout. No other task with measured local headroom exists, so there is no replacement to name.

**Keep or drop, fixed now.** Calibration runs one bare local build per task. It decides keep or
drop and nothing else: its score is not part of *B* (see "Sizes and budget"). A task is dropped
if that build scores 95% or more of its holdout (T1 and T2: 467 or more; threading: 23 or more).
A bare score of 0 keeps the task, flagged as floor risk: if both arm-3 runs also score 0, the
task reads *no signal*. **Threading is not droppable on schedule grounds**: without it, a likely
T2 drop leaves one task, and the eval can then only report a one-task reading.

**How many tasks the verdict needs, fixed now.**

- **Two or three scored tasks** (kept, and not *no signal*): the across-task rules below apply.
- **One scored task**: reported as a one-task reading, per pair, with its reading named. It is
  never reported as "volley works" or "volley doesn't work" for local builders.
- **No scored task**: the eval stops and the finding is that a 27B local builder needs no help on
  these tasks at this size (all dropped), or that they are a floor (all *no signal*).

## The arms

All arms use the same builder: one model tag on one Ollama server, with the same builder
settings, on one pinned volley commit built with `pnpm build`.

**Shared base config** (every arm, every task; written once and recorded with each run):
`--builder-provider ollama --builder-model qwen3.8:27b-mlx --builder-url http://<mini>:11434
--builder-max-steps 200 --builder-trim-history 50000`, plus the same
`--builder-max-output-tokens` and read window, taken from the mini's calibration file
(`~/.local/state/volley/calibration/<mini>_11434-qwen3.8_27b-mlx.json`). Without
`--builder-url` volley uses the laptop's Ollama, which has no `-mlx` tag and would run the laptop's
GGUF `qwen3.8:27b` under the plain tag. The default step cap is 50; the prior runs used 200. The
trim is set under the calibration's `resumable_tokens` of 60,015, past which first-token time
jumps from about 2 min to 13 to 15 min.

**Inputs.** Each task's prompt and criteria are copied once into a neutral directory
(`~/volley-eval/inputs/<task>/`), and every `@file` points there. Threading has no criteria file;
both arms get the same one line: "The stage the prompt describes is implemented as it says, and
`pnpm check` passes."

| | Arm 1: local bare | Arm 2: local + steps | Arm 3: local + steps + probe |
|---|---|---|---|
| Invocation | `volley run` + base config `--prompt @<in>/prompt.md --criteria @<in>/criteria.md --workspace <ws> --state-dir ~/volley-eval/state-bare --allow-unsandboxed-builder --critic none --verify never --check '<visible>' --max-iterations 10`, the whole process under the driver's `sandbox-exec` profile (below) | Read off arm 3's runs (below) | `volley run` + base config `--prompt @<in>/prompt.md --criteria @<in>/criteria.md --workspace <ws> --state-dir ~/volley-eval/state --allow-unsandboxed-builder --verify always --lean --spec --steps --check '<visible>' --holdout '<cmd over the copy under the state root>' --max-iterations 3 --max-cost-usd 6`, plus `--seed-gate red-ok` on T1 |
| Seats | Builder only. The visible check gates, and a green check ends the run ([C4 (baseline-arm-stays)](../keyframes.md)). | Builder; spec seat (brief and steps); tester (red tests, a third kept hidden and gating) | As arm 2, plus the prober and the fix-steps seat; the local builder makes each fix step in a fresh session |
| Providers | ollama | Builder on ollama; every other seat on `claude_cli` (the default critic provider), the subscription login, model opus (the default) | As arm 2 |
| Containment | volley adds no Seatbelt on this path (`host_builder_seatbelt` returns null without `--verify always`, `src/seatbelt.ts`). The driver's profile holds the whole process. | Builder shell under volley's Seatbelt ([D17 (host-builder-held)](../keyframes.md)), which denies only the state root, the secret dirs and `sealed_roots` (`denied_roots`, `src/types.ts:1221`); reads are otherwise open. The hidden originals are made unreadable for the run (below). | As arm 2 |
| Score (headline) | The driver re-scores the final build root | `holdout_trajectory` at the probed iteration (below); the driver's score when the prober never ran | The driver re-scores the final build root; volley's `holdout_final` is a cross-check |

The visible check is `node --test` for T1 and T2 and `pnpm check` for threading (checkride's 9
checks: types, lint, ast-grep, fallow, vitest with coverage, docs, links, spell, goldens).

**Why T1 needs `--seed-gate red-ok` in arm 3.** Gate G2 says the T1 seed fails the v2 smoke
tests, so `node --test` is red on the seed, and under `--verify always` `seed_gate_phase` throws
unless `red-ok` is set (`src/phases.ts:2187`); the earlier e1 run needed it for this reason
(`scratch/local/out/e1.log`). T2's seed is green. Threading's `pnpm check` on a freshly installed
seed is checked in step 2; if it is red, threading takes `red-ok` too. Arm 1 has no seed gate.

**Why arm 1 needs `--criteria`.** A run that is neither `volley verify` nor a full run refuses to
start without it (`src/config.ts:1220`). The earlier bare script (`scratch/local/arm_a.sh`) passed
one. Arm 3 gets the same file, which its spec seat reads with the goal.

**Why arm 2 needs no runs of its own.** Under `--lean`, `src/config.ts:1421` forces the probe on,
so `--steps` without a prober can't be invoked. It doesn't need to be: the prober runs only after
the last step, on a green gate whose hidden tests passed (`verify_due`, `src/loop_state.ts:145`),
and the builder hears nothing of it until a finding comes back. Everything in an arm-3 run up to
the first probed iteration is an arm-2 run that would have stopped there. Arm 2 is therefore
paired with arm 3 inside each run, and is compared as a pair (see "Decision rules").

- **Where the driver reads it.** `holdout_trajectory` (`src/summary.ts:154`) has no prober marker.
  The probed iteration is the first per-iteration archive (`<run>/iterations/NNN/summary.json`,
  written by `archive_iteration`, `src/iteration.ts:398`) whose `verification.probe` is present
  (`Verification.probe`, `src/types.ts:952`). Arm 2's score is the `holdout_trajectory` entry for
  that iteration: the build the prober examined.
- **Arm 2's Claude spend and time.** The prober is a pass added to the verifier, but its session
  is recorded apart: `verification.probe.record` carries its own `cost_usd` and `duration_ms`, and
  `verification.rulings.record` the ruling call's. Arm 2's spend is the sum of every Claude seat's
  `cost_usd` in the archives through the probed iteration, less those two records; its time is the
  wall clock to the end of that iteration less their `duration_ms`. Step 2 checks on a stub run that
  these fields are present and that the per-seat costs add up to the run's total.
- **When the prober never ran** (the cap fired, or the steps never reached a green gate with hidden
  tests passing): arm 2's score is the driver's score of the final tree, the same as arm 3's, and
  that run gives no arm-3-against-arm-2 pair.

**What differs between arms besides the seats.** Arm 1 counts up to 10 iterations from the start.
Arm 3 gets up to 8 steps, 3 rounds counted from the probed round, and up to 6 fix steps: at
most 20 iterations (`3 × 2 + STEPS_MAX + FIX_STEPS_TOTAL`, `src/flow.ts:466`). The cap
below is the same for every arm, but it is not the binding limit for arm 1 on T2 or threading:
their seeds are green, and with `--critic none` the first green check ends the run, so arm 1 there
usually gets one builder session. On T1 the seed is red, so arm 1 iterates until green or the cap.
That difference in local compute is part of what arm 3 against arm 1 measures, and the per-run
builder tokens and minutes say how much of it there was.

## Containment of the hidden material

C12 has to hold equally in every arm, and arm 3's builder shell and its `claude_cli` seats can read
anything volley's profile doesn't deny. `sealed_roots` would deny more, but it is an option of
`resolve_config` only, never a flag or config key (`src/config.ts:1085`). Arm 3 can't be wrapped
in an outer `sandbox-exec` either: volley applies Seatbelt itself under `--verify always`, and a
host already inside a sandbox that forbids another is refused with exit 5. So the plan holds the
material outside volley, the same way for every arm, with no volley change:

1. **The hidden set**, fixed in step 2 and recorded: all of `code/gauntlet` (its `holdout/`,
   `reference/`, `mutants/`, `tasks/t2/defects/`, its driver outputs and its `.git`, which holds
   all of these in history); all of `scratch/` (`shinbun-tasks/threading/{ref,holdout,runs,builds,out}`,
   and `scratch/local/`, which holds earlier complete T1 builds); `code/reckon`; every shinbun
   checkout (the one at commit 35212e3 holds threading's reference and the test file ten holdout
   cases came from); and the run directories under the default state root `~/.local/state/volley`
   (earlier runs' builds and hidden tests).
2. **Before each run**, outside any sandbox, the driver: copies the seed into the workspace and,
   for threading, runs `pnpm install --frozen-lockfile` there; copies `holdout/` and `reference/`
   as siblings (threading: `holdout/`) into `~/volley-eval/state/hidden/<task>/`, hash-checks
   them against the frozen hash, and checks the copy scores the reference at full marks once
   before night 1 (as `vt canary` does). Then it makes the hidden set unreadable: `chmod 000` on
   each top directory, or a move off the volume. The driver runs from a copy under
   `~/volley-eval/driver/`, not from `code/gauntlet`.
3. **After each run** the driver scores (below), then restores the modes.
4. **Arm 1's wrapper** denies read, write and exec beneath the hidden set,
   `~/volley-eval/state/` (arm 3's state root, which holds the hidden copies) and `~/.claude`;
   allows writes only to the workspace, `~/volley-eval/state-bare/`, `/private/tmp`,
   `/private/var/folders` and the package-manager caches threading needs; keeps reads of volley's
   install (`code/volley/dist`, `node_modules`) open; and leaves the network open to the mini.
5. **Arm 3** relies on volley's profile for the state root (where the hidden copies sit) and on
   step 2 for the originals. Its builder can't undo a `chmod`: the profile refuses every write,
   mode changes included, outside the build roots. A `claude_cli` seat can; the audit covers that.
6. **Preflight**, before night 1, per arm per task: the driver builds arm 3's exact profile with
   `builder_seatbelt_profile` from the pinned commit (same deny and write inputs), and arm 1's
   wrapper profile, and under each runs a command that tries to `cat` one file in every member of
   the hidden set and in the hidden copies. Every read must fail. This calls no model.

**The audit.** After every run, every transcript is scanned, the builder's and every Claude seat's,
**tool outputs as well as commands**, for holdout-specific strings: each case name in
`holdout/cases`, identifiers unique to `reference/src`, each threading holdout test name, and paths
into the hidden set or the hidden copies. A command such as `find / -name run.mjs` names no hidden
path but returns its content, so outputs are what count. A hit voids the run.

## Scoring

- **One scoring path for the headline number, every arm.** After the run ends or is killed, the
  driver re-scores the final build root with the task's runner over the hidden copy, with one
  fixed command and environment, outside any sandbox. That number is the run's score.
- **volley's in-run holdout is a cross-check** for arm 3 (it runs with volley's own environment,
  `src/config.ts:1467`). On a run that ended on its own, a mismatch between the driver's score
  and `holdout_final` voids the run. On a capped run the tree may be half-edited past the last
  scored iteration; both numbers are recorded and the driver's counts.
- **Arm 2's score has to come from volley.** Step 2 confirms on a `--dry-run`-plus-stub setup that
  volley's holdout and the driver's agree on each seed: 60, 428 and 0.
- **Per run, recorded:** score; whether the cap fired, and in which phase (step N, round N, prober,
  fix step N); the failure cause (above); builder tokens and builder minutes; Claude spend per seat;
  wall clock; the Ollama server's uptime and resident memory at start; `ollama ps` at start; the
  base config and `--builder-url`; and, for arm 3, the spec seat's brief and steps, archived.
- **How much the local model did** (arm 3, per run): lines of code inside the brief and steps; the
  share of the final diff's added lines that appear verbatim in them; and on T2, for each planted
  defect, whether the steps name its root cause (file and function). If more than half the added
  lines appear in the steps, or the steps name at least 5 of 6 T2 causes, the finding says the
  Claude seat did the diagnosis and the local model transcribed it.

## Sizes and budget

- **Runs.** Calibration: 3 bare runs, one per task, used for keep or drop only. Main: per kept
  task, **two fresh bare runs** (*B*) and two arm-3 runs. Extension: one more bare and one more
  arm-3 run on every task with an inconclusive pair (see the rules), unconditionally. With all
  three tasks kept: 3 + 12 = 15 runs, up to 21 with every extension; arm 2 costs none. *g* is also
  reported with the calibration run folded into *B*, as a check, never as the reading.
- **Wall-clock cap per run, every arm, every task: 240 min of live time**, so that arm 3's
  predicted 2 to 4 h fits (T1's prior was ~120 min to build plus 107 min to fix). On threading the
  cap is raised by the time volley's in-run holdouts take, which is measured in step 2 (each copies
  `node_modules`, `run.sh` copies it again, and hidden tests copy it once more; arm 3 may score
  after up to 20 iterations) and fixed before night 1. A capped run is scored as it stands,
  counts as a result, and is never retried.
- **Nights.** Runs go serially on one server, from a queue, unattended, each night from evening
  until the next run's cap can't finish by 07:00. Expected run times (unmeasured, from priors):
  T1 bare 2 h, T1 arm 3 3.5 h, T2 bare 1 h, T2 arm 3 2.5 h, threading bare 3 to 4 h, threading
  arm 3 4 h. Calibration is about 7 h: **night 1**. Main runs with all tasks kept are about 34 h:
  **about 4 more nights**, up to 6 at the cap. Extensions add up to 2. **Total: about 5 nights,
  up to 9.** After night 1 the driver publishes the remaining estimate from measured calibration
  times; Rob approves the main queue then (Q2). A cut after night 1 drops whole tasks, before any
  main run, is recorded with its reason, and leaves the verdict to the task-count rules above.
- **Claude spend:** arm 3 only, about $1 to $4 a run as list-price estimates on the subscription
  login, so about $6 to $24 for 6 arm-3 runs, up to $36 with extensions; `--max-cost-usd 6` caps
  each run, and an exit 7 counts as a result. Everything else is local and costs nothing but time.
- **Driver work (step 2), not counted in the nights:** the `local` stage holds arm 1's wrapper,
  the cap, the resume rule, the hidden-set lockdown and restore, two hidden-copy layouts (reckon,
  threading), the threading install, the re-scoring, reading arm 2 out of the archives, the
  per-run record and the audit. The `vt` group today is built around volley-tasks V1, so this is
  new work: budget about a day of attended build, review and fix before night 1.
- **Frontier reference:** no new frontier runs. *F* and the cost comparators are the recorded
  builds named under "What prior data predicts".

With two runs per cell, only large effects can be called. The rules below ask for them.

## Decision rules, fixed before any run

Per task: *B*, *S* and *P* are the mean holdout fractions of arms 1, 2 and 3 over the main runs;
*F* is the frontier ceiling; the headroom is *H* = *F* − *B*; and the gap an arm closes is
*g*(X) = (X − *B*) / *H*, with the lower arm's mean standing in for *B* in each pair. Measures
are read in this order, and a later one only qualifies an earlier one.

**1. Hidden holdout (decides).**

For **arm 2 against arm 1** and **arm 3 against arm 1** (independent runs):

| Reading | n = 2 per arm | n = 3 per arm (after an extension) |
|---|---|---|
| **Works** | *g* ≥ 0.50, and both higher-arm runs beat both lower-arm runs | *g* ≥ 0.35, and all 3 higher-arm runs above the lower arm's best |
| **Doesn't work** | *g* ≤ 0.20, and the higher arm's best is not above the lower arm's best | the same |
| **Hinders** | the higher arm's mean is below the lower arm's by more than 0.20 of *H* | the same |
| **Inconclusive** | anything else: triggers the extension | anything else: final, not extended again |
| **No signal** | both arms score 0 in every run, or *H* is under 5% of the suite | the same |

For **arm 3 against arm 2** (paired: each arm-3 run against its own arm-2 prefix), with *d* the
mean over pairs of (arm-3 score − arm-2 score) / *H*:

| Reading | n = 2 pairs | n = 3 pairs |
|---|---|---|
| **Works** | *d* ≥ 0.50, and each arm-3 run beats its own prefix | *d* ≥ 0.35, and each of the 3 beats its own prefix |
| **Doesn't work** | *d* ≤ 0.20, and no arm-3 run is above its own prefix | the same |
| **Hinders** | *d* < −0.20 | the same |
| **Not reached** | the prober ran in fewer runs than the cell needs pairs | the same |
| **Inconclusive** | anything else: triggers the extension | final |

A *not reached* cell is reported as such, never as *doesn't work*: it says the cap, not the probe,
decided the run.

**The extension is unconditional**: every task with at least one inconclusive pair gets one more
bare run and one more arm-3 run, whatever the schedule, and nothing is extended twice. Every
pair on that task is then read at n = 3.

**Night effect.** If the two main bare runs on a task differ by more than 0.20 of *H*, the
finding reports it as a night or server effect beside the reading, not averaged in silently.

**Across tasks**, for arm 3 against arm 1, counting only scored tasks (two or more; see "How many
tasks the verdict needs"):

- **volley works for local builders** if it reads *works* on at least two tasks and *hinders* on
  none.
- **volley doesn't work for local builders** if it reads *doesn't work* or *hinders* on at least
  two tasks.
- **Inconclusive** otherwise, including any mix of inconclusive readings. It is reported as such,
  not rounded either way, and the next step is Rob's ruling, not more runs.

Arm 2 against arm 1 says whether the layout alone earns it; arm 3 against arm 2 says whether the
probe does. If arm 3 works and arm 2 doesn't, the probe is the part a successor keeps; if both
work and arm 3 adds nothing over arm 2, the probe is spend with no return on local builders.

**2. False passes of volley's own verdict (qualifies).** A false pass is a run whose own claim of
done held (arm 1: a green visible check; arm 3: `satisfied`; arm 2: green gate with hidden tests
passed) while the holdout is below 95%. If arm 3 *works* on score but its false-pass count is not
lower than arm 1's, the claim is limited to "builds better" and does not support review-free use
of the verdict ([D13 (caller-sets-the-threshold)](../keyframes.md)).

**3. Cost and time (qualifies).** Report Claude spend, builder tokens, builder minutes and wall
clock per run per arm. If arm 3 *works* but its Claude spend per run is at or above the named
comparator's (T1 $0.58, T2 $0.61, threading $0.93) while its score is at or below the comparator's,
the finding says so plainly: on these tasks the local path is not cheaper than calling the frontier
model, and its value is keeping the build local, qualified by how much of the diff the steps
already held (see "Scoring"). Wall clock decides nothing alone.

## Confounds, and how each is controlled

| Confound | Control |
|---|---|
| Server and model | One server and one model tag for every run (Q1, lean: the mini). Before each run, on the mini: restart Ollama, warm the model, record the cold load apart, and record `ollama ps` (its CONTEXT column shows the context the server is using; `/api/show` can't, since the tag sets no `num_ctx`), the server version, uptime and resident memory. |
| Harness version | Commit the uncommitted search/list window first, then `pnpm check`, `pnpm build`, and record the commit in each run's record. Every arm runs the same `dist/`. |
| Builder settings | The shared base config above, in every arm. Thinking on or off has no volley setting: it is fixed by using one model tag. |
| Builder compute | Not held equal (see "The arms"); recorded per run as builder tokens and minutes. |
| Containment and peeking | "Containment of the hidden material" above: one hidden set made unreadable for every arm, workspaces under `~/volley-eval/w/<run id>`, the cat preflight, and the audit of every transcript's commands and outputs. |
| Prompts | Prompts are the frozen task files' bytes, copied to a neutral directory, and none names a checkout. Threading uses the messy prompt in every arm. |
| Gate edits | The holdout carries its own cases, so a builder's test edits can't move its score. Gate edits are recorded from volley's D5 report, as attention flags, not scored. |
| Server tenancy and eviction | On the laptop: stop anything else that uses the laptop's Ollama (it competes for the laptop's memory, where volley and every Claude seat run). On the mini: `ollama ps` shows only the builder, and no other client is connected (check the mini's Ollama log or its open connections on 11434). |
| Laptop overnight | AC power, `caffeinate` for the whole queue. A LAN drop to the mini is the likely infrastructure failure (a1 died on a stream timeout). |
| Infrastructure failure | A server outage, eviction, stream death, LAN drop or Claude usage-limit exit gets one resume through volley's resume ([S5 (resume)](../keyframes.md)); a usage-limit resume waits for the window. The cap counts only live time. A second infrastructure failure voids the run, which is replaced once. A cell with two voids reads *infrastructure-bound*, reported as a finding about local serving. |
| Selection bias | The calibration run decides keep or drop only; *B* comes from two fresh runs. |
| Night order | Within a task the main runs go bare, arm 3, arm 3, bare, and the server is restarted before each, so neither arm holds all the early or late hours. The night-effect rule above reports what is left. |
| Small n | Rules ask for large effects and for every run on one side to beat the other. |

## What's not yet possible, and the smallest change

| Gap | Smallest change | Where |
|---|---|---|
| Arm 1's builder shell has no Seatbelt, so its bash can read a holdout on disk. Adding Seatbelt in volley would change the baseline arm ([C4 (baseline-arm-stays)](../keyframes.md)). | The driver runs arm 1's whole `volley` process under its own `sandbox-exec` profile (see "Containment"). volley is unchanged. | Gauntlet driver |
| Arm 3's builder and seats can read the hidden originals; `sealed_roots` is not a flag. | Lock the hidden set down for every run (see "Containment"). The alternative, a flag or config key for `sealed_roots`, is a volley change and is only made if Rob asks (Q3). | Gauntlet driver |
| A wall-clock cap, scoring a killed run, the one-resume rule, the audit, the lockdown, the hidden copies, the threading install, and reading arm 2 out of the archives | One `local` stage in the gauntlet driver, run from a copy outside `code/gauntlet`, with stub tests and no model called. `volley matrix` could start arm 3, but it can't hold arm 1 or enforce the cap. | Gauntlet driver |
| Threading's holdout has no `frozen_sha256` | Freeze it with `volley-tasks/tools/hash_holdout.mjs`, record the hash in `task.json`, and refuse to score against any other tree. | Scratch task |
| Arm 2 as its own invocation | Not needed (read off arm 3). If Rob wants it: honour `probe: false` under `--lean` at `src/config.ts:1421` and skip the prober and fix steps, about 20 to 40 lines with tests. | volley, only if asked |
| The search/list window is uncommitted | Commit it as is, before the pin. | volley |

C12 holds throughout: no seat sees a holdout's command, files, output or score; the hidden
originals are unreadable to every arm during its run; and in arm 1 the driver, not volley, runs
the holdout after the builder is gone.

## What happens after

1. Write `research/volley-local-eval-finding.md`: the tables, the readings, each prediction
   above marked held or not.
2. Fix what the eval found in volley, each fix its own commit with a CHANGELOG entry.
3. Rewrite the README to say what is true after the eval, limits included
   ([T4 (truthful-docs)](../keyframes.md)): which arm helped a local builder, on which tasks, at
   what Claude spend, and that on Claude a full run has not beaten a bare session.
4. Propose a keyframes Intent diff for Rob. Today's Intent says whether the full run beats a
   plain retry is "still being measured"; the diff replaces that with the measured answer for
   local and Claude builders. Rob applies it or doesn't.
5. Release, then freeze volley: further work goes to the successor, which starts from whichever
   arm earned its place here.

## Open questions

| Question | One-line question | Lean |
|---|---|---|
| Q1 (server) | Which server runs the builder: the 48 GB mini's `qwen3.8:27b-mlx` or this 32 GB laptop's GGUF `qwen3.8:27b`? | The mini: D16's server, the only calibration file, and the laptop's 32 GB can't hold a 17 GB model, its KV cache, volley, the Claude seats and the holdout's workers without offload. If the laptop: require `ollama ps` at 100% GPU before each run. |
| Q2 (nights) | About 5 nights, up to 9, against "overnight at most": run it, or cut it? | Approve night 1 (calibration) alone; approve the main queue after it from measured times, cutting whole tasks only. |
| Q3 (containment) | Hold C12 by locking the hidden set down outside volley, or add a `sealed_roots` flag to volley for the eval? | Lock it down: no volley change, and the same hold for every arm. |
| Q4 (prober-model) | Prober and spec seats on opus (the default), or sonnet to cut spend? | Opus: the probe gain on record depends on an opus prober. |
| Q5 (usage-limit) | A Claude usage-limit exit mid-run: infrastructure failure with a resume after the window, or a void? | Infrastructure failure, one resume after the window, the wait not counted in the cap. |

## Steps

| Step | Work | Stop |
|---|---|---|
| 0 | Rob approves the plan and settles Q1 to Q5. | Nothing starts before. |
| 1 | Commit the search/list window; `pnpm check`; `pnpm build`; record the pinned commit. | Any red check. |
| 2 | Freeze threading's holdout. List the hidden set. Build the driver's `local` stage (opus `high`), review it (fresh opus `xhigh`, told to break C12 and the audit), one fix round, commit in the gauntlet. Then the preflights, none calling a model: the cat test under each arm's profile; threading's install and `pnpm check` on the seed under each arm's actual profile (same exit code; red means `red-ok` for threading); volley's holdout and the driver's agree on each seed (60, 428, 0) and each copy scores the reference at full marks; the prober's records split out on a stub run; threading's per-score time measured and its cap fixed; one `--dry-run` per arm per task. | A preflight that fails, or a review finding against C12 that the fix round doesn't close. |
| 3 | Prepare the servers: on the laptop stop other model users, AC power, `caffeinate`; on the mini check `ollama ps` (only the builder; CONTEXT at least 65,536), no other client, record the version. | Another model resident, another client, or a context under 65,536. |
| 4 | Night 1: bare calibration, one run per task. Apply the keep-or-drop rule. Publish the remaining estimate. | No task kept: stop and write the finding. Otherwise Rob approves the main queue (Q2). |
| 5 | Main nights: per kept task, bare, arm 3, arm 3, bare. | STOP file in the morning, whatever is unfinished; it resumes the next night. |
| 6 | Extensions, for every task with an inconclusive pair. | As step 5. |
| 7 | Analyse, write the finding, and the steps under "What happens after". | Inconclusive goes to Rob. |

## State

- **2026-12-07.** Plan written, then revised after a method and a feasibility review. Nothing is
  built or run; no step is done. Branch `probe-pass` holds the uncommitted search/list window
  (unit suite and typecheck green, `pnpm check` not run). Next: step 0, Rob's approval and his
  answers to Q1 to Q5.

## Review notes

Every must-fix from both reviews is applied. Should-fix items declined or changed, with the
reason:

- **Threading prompt.** The review offered two fixes: say the structured prompt leaves the steps
  arm little to add, or use the messy prompt for every arm. The plan takes the second, since every
  rule a hidden case depends on is in both prompts (`task.json`) and it gives arm 2 something to
  do. That also moves threading's *F* to 24 (two bare sonnet runs on the messy prompt), which
  answers the separate item that *F* on the structured prompt is 23, not 24.
- **"Drop threading up front" to fit the budget** (one option in the feasibility review) is not
  taken: the method review's fix for a one-task eval makes threading the non-droppable task, and
  no task with measured local headroom can replace it. The budget is stated honestly instead, and
  Q2 puts the cut to Rob after night 1.
- **A cut after night 1 is a choice made after seeing data.** It is limited to whole tasks, made
  on measured durations before any main run, and recorded; calibration scores already decide keep
  or drop by the fixed rule. Named here so it isn't hidden.
- **Scoring time on threading** is neither excluded from the cap nor left unpriced: it is measured
  in step 2 and added to threading's cap before night 1, since the driver can't subtract volley's
  in-run holdout time live.
- **The context check** uses `ollama ps`'s CONTEXT column on the mini, with a floor of 65,536
  (the calibration measured sessions up to 86k), replacing the old "under 32k" stop, which the
  trim at 50,000 would make meaningless.
