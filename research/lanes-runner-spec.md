# The lanes runner: a spec for arm B

*Written 2026-11-13, at step 7 of `research/loop-value-plan.md`, which stops here: nothing in this
file is built, and nothing is built until Rob gives the word. The arm comes from
`research/orchestrated-lanes-spec.md` ("B lanes"). The comparison it feeds is row 2 of the plan's
decision rules, B against C. Results so far are in `research/loop-value-finding.md`.*

## What B is

An orchestrator that writes no code takes the pinned brief (`gauntlet/volley-tasks/v1/variants/brief.md`)
and groups its steps into lanes with disjoint seams. It runs one `volley run` per lane in that
lane's own clone, and checks each lane's diff against its seam and its `proof:` command. It then
merges the lanes, and hands the merge to one fresh reviewer and one fix round. The merged and fixed
build is scored on the frozen holdout, as every other arm is.

## V1's brief, as lanes

The seams in the brief overlap, so disjoint-seam grouping gives four lanes, not six:

| Lane | Steps | Seam | Why grouped |
|---|---|---|---|
| L-config | 1 | `src/config.ts`, `test/unit/config.test.ts` | alone |
| L-holdout | 2 | `src/holdout.ts`, `test/unit/holdout.test.ts` | alone |
| L-flow-docs | 3, 6 | `src/phases.ts`, `src/flow.ts`, `test/unit/flow_diagram.test.ts`, `README.md`, `CHANGELOG.md` | both write `README.md` |
| L-archive-tests | 4, 5 | `src/iteration.ts`, `test/integration/holdout.test.ts` | both write the integration test |

The steps aren't independent. Step 3 calls step 2's `run_holdout`, step 4 archives what step 3
records, and step 5 tests the whole. Lanes built side by side from the seed can't see one
another's code. That is the arrangement's real test, and the runner has to choose how to meet it
(Q1 below).

## The runner, `driver vt lanes`

1. **Plan.** Parse the brief's steps, group them by disjoint seam (a union-find over shared paths),
   and write `lanes.json` with each lane's steps, seam, `like:` and `proof:` lines.
2. **Lanes.** For each lane, take a fresh seed clone with a real install, as `vt setup` does, and run
   `volley run` with the pinned build. The lane's prompt is `prompt.md` and its own steps from the
   brief. It gets the base config's seat (D5), cap and holdout. At most three lanes run at once, as
   every run does.
3. **Check each lane.** Its diff against the seed may touch only its seam. A stray path is
   recorded and counted, and is the lanes spec's extra measure. The lane's `proof:` commands run in
   its clone, and their exit codes are recorded.
4. **Merge.** Apply every lane's diff to one fresh seed clone, in the order Q1 settles. A conflict is
   recorded, not resolved by hand.
5. **Review and fix.** One fresh reviewer, the base config's critic seat through `volley critique`
   against the seed commit, reads the merge. One `volley run` fix round follows, seeded with the
   review's feedback.
6. **Score.** The frozen holdout on the final clone, in the driver's scoring environment (with the
   TMPDIR slash fixed in `81c4833`). Cost and wall clock are summed over every lane, the reviewer
   and the fix round.

Every run inside B is a seat run, under the guard, the sweep, the home fingerprint and the audit, as
P and A are. No lane, reviewer or merge step sees the holdout
([C12 (hidden-holdout)](../keyframes.md)). The runner sits in the gauntlet driver and changes
nothing in volley ([C4 (claude-arm-unchanged)](../keyframes.md)).

## Sizes and the rule

Three runs of B, against C's three. Row 2, from the plan:

- **Adds:** *t*(B) − *t*(C) ≥ 0.50 at ≤ 1.5× C's cost, with no lane outside its seam in more than
  one run.
- **Hinders:** *t*(C) − *t*(B) ≥ 0.50, or lanes strayed in two or more runs.
- **Neutral:** *t* within 0.20.

On V1 as it stands, C's trusted rate is 0, so B "adds" only if two of its three runs pass all 36
cases.

## Open questions

- <a id="q1"></a>**Q1 (lane-order)**: Do the lanes run side by side from the seed, or in the
  brief's dependency order, each from the merge of the ones before it?
  - *plain:* Side by side is the arrangement the claim is about, but on V1 it builds step 3 against
    a `run_holdout` that doesn't exist yet. In order, it is closer to one seat building step by
    step.
  - *lean:* Side by side, as the claim states it, with the merge and the fix round left to pay for
    the gaps. Record the merge's conflicts and the first check's failures as the cost of the
    arrangement.
- <a id="q2"></a>**Q2 (lanes-on-v1)**: Is B worth running on V1 at all, when no arm has yet fixed
  the leak?
  - *plain:* Every builder so far makes the same mistake. B could only beat C by making its
    reviewer catch the leak, which is a critic question that a stronger-critic arm tests more
    cheaply.
  - *lean:* Not yet. Run a stronger-critic arm on A first (opus `high`, or haiku `low`), and build B
    after it, or on V2 or V3.
- <a id="q3"></a>**Q3 (reviewer-seat)**: Is B's reviewer the base config's critic seat, or a
  stronger one?
  - *plain:* The tournament's lanes used a fresh opus reviewer told to break the work. The base
    critic, sonnet at default effort, approved every failing V1 build.
  - *lean:* The base critic seat, so B against C measures the arrangement and not the reviewer's
    model. A stronger reviewer is the critic arm's question.

## State

- **2026-11-13.** Spec written at the plan's step-7 stop. Nothing is built. Waiting on Rob's word,
  and on Q1 to Q3.
