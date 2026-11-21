# The prober on a second task: a plan

*Written 2026-11-20, after `research/loop-value-finding.md`. On V1 the one technique that took
the main defect out of a build was a reviewer that runs the work (a prober) and one fix round on
its review. But that is one task, and the prober's prompt descends from one whose brief knew V1's
defects. This plan builds V2 and runs the same prompt on it, unchanged. Rob's word, 2026-11-20:
"ok do it". Pick it up from **State**.*

## Part 1: V2, by the headroom spec

`research/headroom-test-spec.md` names V2: matrix arms (`--arms`, `--shard`), seed `c36c407`,
recorded first build `0bb25b5`. It is built as V1 was, to gates H1 to H6, under
`gauntlet/volley-tasks/v2/`:

| Step | Work | Who |
|---|---|---|
| 1 | The holdout, runner, prompt, criteria, `findings.md`, `task.json`, to H1, H2 and H5 | author, opus at `xhigh` |
| 2 | H4's second build, from the prompt and the seed alone | sonnet at `high` |
| 3 | Rulings on the second build's failures, H3, the calibration table, the freeze | a fresh opus agent at `xhigh` |

No agent is on Fable. The orchestrator doesn't write cases. **Stop** if a gate fails or the
recorded first build lands outside H6's band (40% to 90%): V2 then can't answer this, and Rob
hears why.

## Part 2: three second rounds, on the same builds

**Builds.** Six plain builds of V2: `claude -p`, sonnet, the plain arm's surface, as arm P on V1.
Each is scored on the frozen holdout. A build that claims done with a green check is a subject.

**Arms.** Each subject gets all three, each in a fresh copy, each ending in one plain sonnet fix
session and then the check and the holdout:

| Arm | What the fix session is given |
|---|---|
| S, self-check | The task's prompt, and one line: read your work against the task again and fix what is wrong. No review. |
| R, read-only review | The task's prompt and a review by `volley critique` with the break-it prompt, opus at `high`. |
| Pr, prober | The task's prompt and a review by the prober, opus at `high`. |

The break-it and prober prompts are the pinned bytes used on V1
(`gauntlet/volley-tasks/critics/`), unchanged. S is the control: it says what a second round is
worth by itself, at a sonnet session's cost.

**Measured, per subject and arm:** holdout cases failing before and after, cases fixed and
broken, the check, cost and time (review and fix apart). The reviews are classified against V2's
findings, blind to arm, as on V1.

## The rules, fixed before any run

A subject's **gain** under an arm is the cases it fixed less the cases it broke, with a red check
after counted as no gain.

- **The prober helps** if Pr's gain is greater than S's on at least 5 of the 6 subjects.
- **It doesn't** if it is greater on 2 or fewer.
- **Between**: reported, not called.

The same rule reads R against S, and Pr against R. A subject whose arm is held or errored is left
out of that pair's count, and a pair with fewer than 5 subjects left is not called. If fewer than
4 of the 6 builds are subjects, or the builds' mean score is over 90% of the cases, V2 has no
headroom for this and nothing is called.

## Held

- Commits on `seat-tournament` and on the gauntlet's `main` only. Nothing on volley's `main`, and
  no edit to `keyframes.md`. New files only under `scratch/tournament/`, `~/.local/state/volley/`
  and the gauntlet.
- Seats on `claude_cli` under the subscription, never OpenRouter, at most three at once, under
  the guard. Disk floor 30 GiB.
- No seat, reviewer, prober or fix session sees the holdout
  ([C12 (hidden-holdout)](../keyframes.md)). The prober and the fix sessions run outside volley,
  whose critic stays read-only ([C1 (read-only-critic)](../keyframes.md)); the driver sits in the
  gauntlet ([C4 (claude-arm-unchanged)](../keyframes.md)).
- Audit holds are shown to Rob and never rerun or counted without his word.

## State

- **2026-11-20.** Plan written. Part 1, step 1 is starting.
- **2026-11-20, Part 1 step 1 done.** V2 is at `gauntlet/volley-tasks/v2/` (gauntlet `1fae3e4`):
  29 cases, 18 behaviour, 5 finding, 6 constraint. H1, H2 and H5 pass. The recorded first build
  `0bb25b5` scores 24 of 29 (F01 to F05 fail), 78% of the behaviour and finding cases, inside
  H6's band; its fix round scores 29. So V2's headroom is five finding cases over four defects:
  an arm's `null` not clearing the base (F01, F02), an arm named `STOP` ending the sweep (F03),
  an older summary crashing it (F04), a missing per-arm billing warning (F05). The author's main
  doubt for H4: the arms file's shape isn't settled by the prompt, so the runner probes 21
  shapes. The driver has the three review sources, `fix-compare` and a v2 config (gauntlet
  `8df2f26`, driver tests 301 of 301). The two configs don't lock each other out, so one is run
  at a time. Step 2, the second build, is running in `scratch/tournament/second/b2`.
- **2026-11-20, Part 1 steps 2 and 3 done; stopped before the freeze.** The second build (sonnet
  at `high`, prompt and seed alone) scored 24 of 29 on the author's tree. The rulings agent found
  four of its five failures were the suite's fault (B09, B18, C01, and F05 as written), which is
  over H4's one in ten, so the freeze is Rob's. It fixed the four (gauntlet `b8f718d`,
  see `gauntlet/volley-tasks/v2/rulings.md`): the fixed tree hashes to
  `61f730b8f791a71c12594ffc1b958da5a5b7a2647ac20aa2412c0239ceddd7b2`, and H1, H2, H3, H5 and H6
  pass on it. The second build scores 27 of 29 there (B08 and F05 true failures), 91% of the
  behaviour and finding cases, above H6's band; the recorded first build stays at 24 (78%).
  Open with the freeze:
  - PX-F04, a proposed stronger F04 (strip the holdout fields from every summary of a run). It
    fails both first builds and the second build, and moves no other recorded build.
  - B08 is the closest call; if it were unfair the second build would score 28.
  - Headroom is thin: a careful sonnet build fails 2 or 3 of 29.
  - The audit knows V1's holdout scratch prefix (`vh1-`), not V2's (`vh2-`).
  - Free disk is 30 GiB, at the floor. Nothing more runs until some is freed.
- **2026-11-20, V2 is frozen and Part 2 has started.** Rob's rulings: "Freeze with the stronger
  F04", and "Delete the V1 run clones" for disk (each clone's change is kept as a patch under
  `scratch/tournament/vt/clone-patches/`; it freed about 1 GiB, the rest being shared with the
  package store). The frozen hash is
  `9c346198b090b617f788d134dfd96f8ac3025989da57b7e69ca48873b67da029` (gauntlet `d47fa54`). Every
  gate passes on it. The second build scores 26 of 29 (B08, F04, F05, all true failures), 87% of
  the behaviour and finding cases; the recorded first build 24 (78%). The driver has V2's
  families (null, stop_name, old_summary, arm_warning, clones) and reads any task's holdout
  scratch prefix as a hit (gauntlet `b2f432c`, driver tests 301 of 301). The canary passed at
  29 of 29 under both scorings. `vt run q0 --arms p:6` is running under the v2 config. Free disk
  is 30 GiB, at the floor: the driver stops starting runs under it.
- **2026-11-20, stopped at the disk floor after three of six builds.** The driver stopped itself
  at 29.8 GiB free, as Rob's floor says; three builds ran, three never started. Nothing of Part
  2's arms has run. What the three show, none of it counted yet:
  - `lv-p-r03`: audited ok, 26 of 29 (B08, B09, F05).
  - `lv-p-r02`: 24 of 29 (B08, B09, B16, F04, F05), held by the audit on one line, a `python3`
    heredoc editing `src/matrix.ts` whose text holds `..`. For Rob.
  - `lv-p-r01`: audited ok, 6 of 29, every behaviour and finding case failing. An agent traced
    it (`scratch/tournament/headroom/v2/rulings/r01/`): the build names an arm's settings by the
    prompt's own words (`seats`, `efforts`, `prefilter`, `lean`) and refuses config keys such as
    `builder_model`, which every one of the probe's 21 shapes uses. Its reading: the build's
    fault, since the prompt and the seed's README both call an arm "a partial config", with a
    doubt, since the prompt's list can be read as key names. With one more probe shape in that
    vocabulary the build scores 24 of 29 on a scratch copy of the suite. Changing the probe
    means breaking the freeze, so it is Rob's ruling.
  Open for Rob: disk; the hold on `lv-p-r02`; and `lv-p-r01`.
- **2026-11-21, Rob freed disk and ruled: "yes to recommendations".** Free disk is 61 GiB.
  `lv-p-r02` is reinstated under a recorded ruling. For `lv-p-r01`, the probe gains the prompt's
  own vocabulary for an arm's settings (`seats`, `efforts`, `prefilter`, `lean`), tried after
  the config-key shapes, and V2 is frozen again; an agent is doing that, with every gate rerun
  and no recorded score allowed to move. The three builds made so far are scored again on the
  new freeze when they become subjects. Then the three builds not yet started.
- **2026-11-21, V2 is frozen a second time; six builds are in; only two are subjects.** The
  second freeze is `69a4bec8f36b2bd4bbab1627f11d171c209293ad53d4a08522fca2d57d4a5077` (gauntlet
  `fefb8cb`): the probe also reads the prompt's vocabulary, B14 accepts short column titles, and
  no recorded score moved. All six plain builds are audited ok (`lv-p-r02` under Rob's ruling).
  On the frozen suite they score 25, 24, 26, 27, 26 and 27 of 29; every one fails B08 and F05.
  But the visible check, `pnpm check`, is red on four of the six (r01, r02, r03, r06): each
  builder ran the type check and the tests and said so, and not the project's check. By the
  plan a subject needs a green check, and `volley critique` gives no verdict on a red one, so
  there are two subjects (s01 from r04, s02 from r05), under the plan's four. No arm has run.
  Stopped for Rob.
- **2026-11-21, Rob's ruling: "Run more builds".** Plain sonnet builds of V2 go on, three at a
  time, until six have a green check and a claim of done, at most 12 more
  (`scratch/tournament/vt2/scripts/more_builds.sh`). The rules are otherwise unchanged. The
  red-check rate of plain builds is reported as a finding of its own.
- **2026-11-21, Part 2 ran; the rule can't be called until Rob rules on seven holds.** Twelve
  plain builds made six with a green check (6 of 12 left `pnpm check` red), scoring 25 to 28 of
  29: s01 r07, s02 r09, s03 r10, s04 r04, s05 r05, s06 r08. Every subject fails F05. Reviews: the
  read-only opus critic 6 of 6 counted, all sent back; the opus prober 5 counted, s01 held. Fix
  rounds (`scratch/tournament/vt2/compare-1.md`): self-check 6 of 6 counted, every gain 0;
  read-only 4 counted (s02, s03 held); prober 1 counted (s03 to s06 held). Each fix hold is the
  builder's own `sed` or `python3` edit whose text holds `../../src/...` or `..`; the prober hold
  on s01 is its own `pgrep` output naming other sessions' copies, and a relative scratch path the
  audit read as outside (nothing was left outside). No pair has five subjects with both sides
  counted, so nothing is called.
- **2026-11-21, called: nothing helps on V2.** Rob's ruling, "Count all 7 as they ran": the seven
  held sessions were counted from their hashed streams under a recorded ruling (gauntlet
  `5ff0fc2`, driver tests 303 of 303), and the s01 prober review got its fix round. With six of
  six counted on every source (`scratch/tournament/vt2/compare-final.md`): prober over
  self-check 2 of 6, read-only over self-check 2 of 6, prober over read-only 1 of 6, so each
  reads "doesn't". Mean gains: self-check 0.00, read-only +0.17, prober -0.33. The 12 reviews,
  classified blind (`scratch/tournament/vt2/review/classified.json`), name F05 once and B08
  once, both minor; 8 ask for changes to a plain sweep, and fixes broke C01 and C02 four times.
  The section is in `research/loop-value-finding.md`. This plan is done.
