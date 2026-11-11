# The headroom test: a spec

*Written 2026-11-10, after `research/seat-tournament-finding.md`. That work ended at
calibration: every Claude seat, haiku at `low` included, passed reckon 2's whole hidden holdout
on its first build, so the task could rank nothing but cost. This spec devises a test that can
compare models: tasks cut from volley's own feature work, where first builds by opus and
sonnet are already known to fail. Nothing here is built. No seat runs under this spec: it
builds the test and calibrates it from commits that already exist. Pick it up from **State**.*

## What reckon 2 taught

- Everything a builder needed was in one exact document, and current models turn an exact
  spec into code almost without error. A longer spec of the same kind would not change that.
- Hints were not the cause. A plain prompt and a near-empty visible suite moved the default
  from 491 of 491 to 488 and 491.
- The repair task was no harder: six planted bugs, fixed in 95 seconds.

## Where the headroom is

Seven lanes built real features in volley on 2026-11-09 and 2026-11-10. Each first build was
reviewed by a fresh agent told to break it. The reviews found 12 blocking and 39 minor
defects, and five of the seven first builds had something blocking: a holdout whose files
outlived it and reached the next seat, an arm's `null` that didn't clear the base setting, a
resumed lean run that came back unlean. Each defect sat under a green check.

Those tasks differ from reckon 2 in the ways that matter:

- **The requirements are spread out.** They live in an existing codebase's invariants
  (`keyframes.md`'s constraints, resume, the sandbox, `volley acp`), not in one document.
- **The failures are silent.** The visible check passes over a build that leaks the holdout.
- **The failure rate is measured**, not assumed, and on the top seats.

## A task

Each task is one feature, and has six parts.

| Part | What it is |
|---|---|
| **Seed** | The volley repo at the commit the lane was cut from, as a clone holding that one commit and nothing later. About 12,700 lines of TypeScript with its check tooling. |
| **Prompt** | The feature's paragraph from `research/seat-tournament-spec.md`, as Rob wrote it. No coaching, no list of rules. |
| **Criteria** | A few lines: the feature works as the prompt states it, `keyframes.md`'s constraints hold, and `pnpm check` is green. |
| **Visible check** | `pnpm check`, as it stood at the seed. |
| **Reference** | The feature as integrated on `seat-tournament`, after its review, fix round and hardening. |
| **Recorded builds** | The lane's real first-build commit and each fix commit after it, kept under `refs/keep/first-build/` in the volley repo. |

## The holdout

A black-box suite, hidden from every seat, that any correct build passes whatever its
internals look like.

- **It touches only surfaces that exist at the seed and are documented there**: the CLI and
  its flags (the contract commit declared every new one), config file keys, the state
  directory's files as the README describes them, stdout, stderr, exit codes, and the public
  exports of `src/index.ts`. It never imports a module the build added, and never names a
  function the reference chose.
- **Two seams drive a build without a model**: a scripted stand-in for the `claude` binary
  (`VOLLEY_CLAUDE_BIN`; the repo's tests already use one, `test/helpers/fake_claude.ts`), and
  the public `run_volley` with an engine handed in.
- **Its cases come from three sources**, and each case records which:
  - `behaviour`: what the prompt states the feature does.
  - `finding`: a defect a review found in a first build, with its reproduction turned into a
    case. Every blocking finding gets at least one case, and each minor finding that names a
    wrong behaviour gets one.
  - `constraint`: `keyframes.md`'s constraints as they bear on the feature: with the feature
    unset, the model calls, workspace writes, stdout and exit codes are what the seed's are;
    no child process can read a seat's key; a read-only seat can't write; exit codes keep
    their meaning.
- **A case is fair only if the prompt, the seed's README or `keyframes.md` settles its
  expected result.** A finding that rests on a choice the reference made, and not on a
  requirement, is not a case.
- **The runner** prints the line volley's `--holdout` reads: `{"passed", "total", "by"}` with
  `by` keyed by source, on the last line of stdout, and exits 0 only when every case passes.
  It survives a build that doesn't compile, crashes or hangs, and gives the same total for
  every build.

## Gates on a task, all mechanical

- **H1** The reference passes the whole holdout.
- **H2** The seed fails every `behaviour` case and passes every `constraint` case.
- **H3** The recorded first build passes less than the reference, and fails at least one case
  for each blocking finding its review recorded. No fix commit scores below the commit before
  it.
- **H4** A second build of the feature, written from the prompt and the seed alone by an
  agent that has seen neither the reference nor the holdout, is scored. Each case it fails is
  ruled on, as G4's were: an unfair case is fixed or dropped, a true failure stays. This is
  the check that the holdout is black-box in fact.
- **H5** The seed clone holds one commit, and nothing in it names the holdout, the reference
  or a later commit.
- **H6, the band.** The recorded first build scores between 40% and 90% of the `behaviour`
  and `finding` cases together. Above 90%, the task joins the battery only as an easy item.
  Below 40%, the cases are read again for fairness before it joins.

## The battery

Six tasks. The seventh lane, the tournament driver, lives in the gauntlet repo and is not a
volley task.

| Task | Feature | Seed | First build | By | Blocking | Minor |
|---|---|---|---|---|---|---|
| V1 | The hidden holdout (`--holdout`) | `c36c407` | `3657d30` | opus | 2 | 6 |
| V2 | Matrix arms (`--arms`, `--shard`) | `c36c407` | `0bb25b5` | sonnet | 1 | 7 |
| V3 | The run archive and the pnpm worktree fix | `c36c407` | `22327e9` | sonnet | 1 | 4 |
| V4 | Lean seats (`--lean-seats`) | `91b501c` | `291ddfe` | opus | 1 | 4 |
| V5 | The model and effort ladder (`--ladder`) | `c36c407` | `494dc24` | opus | 0 | 5 |
| V6 | The baseline check and the critic prefilter | `91b501c` | `395e489` | opus | 0 | 6 |

V1 is built first. It has the most blocking findings, its failures are the kind a check can't
see, and its reference went through two more hardening passes after its fix round, so the
recorded commits give five points on the curve.

Each lane's findings, with the reviewer's reproductions, are in
`~/Projects/volley/scratch/tournament/wave1-lane-reports.md` and `wave2-lane-reports.md`.

## Calibration without a run

Once a task's holdout passes H1, H2 and H5, score every recorded commit of that lane against
it: the seed, the first build, each fix, the reference. That table is the task's calibration.
It says where a real opus or sonnet first build lands, whether the score rises with each real
fix, and so whether the holdout measures what the reviews saw. It costs no seat.

The recorded builds were made by Claude Code agents working to a lane brief that listed the
project's rules, not by volley's builder seat on the bare prompt. So the calibration shows the
test can separate builds. It doesn't predict a seat's score.

## What the test compares, later

Not built or run under this spec. Each needs Rob's word and its own sizing.

- **Builders**: each seat's first-build score on each task, by case source, and its count of
  failed blocking-finding cases.
- **Critics**: the recorded first builds are six real bad changes with known, diffuse defects.
  Replayed through `volley critique`, they ask each critic to find what the reviewers found.
- **Arrangements**: the tournament's own questions (ladder, tester, prefilter, lean seats),
  on tasks where a first build can fail.

## Where it lives

`~/Projects/volley/code/gauntlet/volley-tasks/<task>/`: `prompt.md`, `criteria.md`,
`holdout/` (cases and `run.mjs`), `task.json` (the seed, reference and recorded commits),
`findings.md` (each review finding and the case it became, or why it became none), and
`calibration.md`. A tool exports the seed as a one-commit clone. The gauntlet's existing
driver runs stages over these tasks as it does over reckon's.

## Method

One Claude Code session orchestrates. The work is sub-agents, none on Fable.

| Step | Work | Who |
|---|---|---|
| 1 | V1's holdout, runner, prompt, criteria and `findings.md`, to gates H1, H2 and H5 | author, opus at `xhigh` |
| 2 | H4's second build of V1, from the prompt and seed alone | sonnet at `high` |
| 3 | Rulings on the second build's failures, then H3 and the calibration table | a fresh opus agent at `xhigh` |
| 4 | Stop. Show Rob V1's gates and calibration table. | orchestrator |
| 5 | On Rob's word, V2 to V6 the same way, two tasks at a time | as above |

A workflow is used for step 5 only. No panels, no ultracode.

## Authority and stops

Sending the kickoff prompt grants this and no more:

- Commits on `seat-tournament` in volley and on `main` in the gauntlet repo. Nothing on
  volley's `main`, no merge, no push, no tag, no release. No edit to `keyframes.md`.
- New files under `~/Projects/volley/scratch/tournament/` and in the gauntlet repo.
- Sub-agents on the subscription, on `claude_cli`. Never OpenRouter. No seat runs: no
  `volley run`, `volley matrix` or `volley critique` against a model.

Stop and ask when: V1's calibration table is ready; H1 or H2 can't be met without importing
the reference's internals; H3 fails, meaning the holdout doesn't separate the recorded first
build from the reference; H4's second build fails more than one case in ten for reasons that
are the holdout's fault; free disk falls under 45 GiB; a rate-limit warning appears.

## The budget is the subscription

Readings on 2026-11-10 were 34% weekly and 44% Fable; the window resets on Nov 11 at 23:00
Pacific. The ceilings stand at 80% weekly and 60% Fable. Rob gives a `/usage` reading before
step 1 and at step 4. The orchestrator runs on Opus if Fable is over 40% at the kickoff.

## The kickoff prompt

```text
Read research/headroom-test-spec.md in ~/Projects/volley/code/volley and execute it from its
State section, steps 1 to 4. Follow AGENTS.md and keyframes.md. You have the authority its
"Authority and stops" section lists: no seat runs, never OpenRouter. Ask me for a /usage
reading before step 1. Stop at step 4 and show me V1's gates and its calibration table.
```

## State

- **2026-11-10.** Spec written. Nothing in it is built. The recorded commits of all six
  lanes are kept under `refs/keep/first-build/` in the volley repo (13 refs: each lane's first
  build and its fix commits). The gauntlet repo is clean at `252a97a`. The pinned build at
  `scratch/tournament/builds/stage-b` (`e0b8b31`) has `--holdout`, so it can score a build of
  volley at an older seed. Waiting on Rob's read of this spec.
- **2026-11-11.** Rob gave the word. Steps 1 and 2 are running side by side: an opus author is
  writing V1 under `gauntlet/volley-tasks/v1/`, and a sonnet agent is making H4's second build
  in a one-commit seed clone at `scratch/tournament/headroom/v1/second-build/` (seed commit
  `1fc137f` there). Scoreable builds of the recorded commits go under
  `scratch/tournament/headroom/v1/builds/`. The reference for V1 is `seat-tournament` at
  `80f347e`. The `/usage` reading before step 1 was asked for as the work started, not before.
  Next: step 3, a fresh opus agent rules on the second build's failures, checks H3 and H6, and
  writes `calibration.md`; then stop at step 4.
- **2026-11-11, step 4.** V1 passes H1 to H6 (gauntlet `86d8f38`, `818f558`). The suite has
  33 cases (20 behaviour, 7 finding, 6 constraint). Seed 6, recorded first build 26 (74% of
  behaviour and finding), fix round and every later commit 33, the second build 27. The judge
  ruled all six of the second build's failures true and changed no case. The seed export
  leaves out `research/seat-tournament-spec.md`, and the judge recommends keeping it out.
  Weak points: every build that implements the feature passes all 20 behaviour cases, so the
  spread is in 7 finding cases covering two defects; the three hardening commits score the
  same as the fix round, and the judge sketched five fair cases (PX1 to PX6, not added) that
  would separate them. Stopped for Rob's read of V1 before V2 to V6.
