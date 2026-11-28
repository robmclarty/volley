# volley: v4 follow-ups, for after the first real runs

*Written 2026-11-28 from the v4 build's park list (`.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/build-log.md`, lines 82 to 124) and its report, on branch `reimagine`. Park numbers (P1 to P43) and decision numbers are that build's own.*

## Why this waits

The v4 build ended with 43 parked items. 17 were closed inside the build, and 26 were left as tangents. This spec sorts those 26 into a small next build, four calls for Rob, and a list that stays parked.

It is not ready to plan from yet. D54 (build-and-use) says v4 is judged from real use, and when the build finished no marked real run was on record. The sorting below was done from the park list alone, without re-reading the code behind each park. A few marked runs will show which of these items a person actually hits, and that should reorder the list.

## Before picking this up

Do these first, by hand:

1. Run `volley run --verify always` on real work. Aim for at least five runs, over more than one project, with at least one from Zed (`volley acp`) and one through runciter if runciter is in use.
2. Mark each one once the result has been used: `volley ledger mark <run-id> right` or `wrong`, with `--look worth` or `--look wasted` where a reason to look was raised.
3. For a run marked wrong, add `--lesson "..."`, then file one lesson into a project with `volley ledger lessons`.
4. Note anything that got in the way and is not on the park list.

Then answer the questions in the next section before writing a plan.

## What the runs should tell us

Each answer moves an item in or out of the build.

| Question | Items it decides |
| --- | --- |
| Did any run go through runciter or a container, so that its line missed `volley ledger`? | P25, P24 |
| Did a person in Zed need the reasons to look and not have them? | P41 |
| Did any run raise two kinds of reason at once, so the per-kind look count was off? | P42 |
| Did any run want to change its contract part way through? | P40 |
| Did a tester write no tests on a Claude seat, or only on weak local models? | P21 |
| Did a run repeat a failure after its restart and go on to the cap? | P12 |
| Did anyone resume a `--worktree` run? | P10 |
| Did an item end `cannot_verify` because a tool lives under `$HOME`? | P2 |
| Did the review raise leads on tests the harness placed? | P9 |
| Did anyone use `volley verify` on its own, outside the stage 0 driver? | P22 |
| Did a worktree gate go red on a root-level link to a workspace package? | P38 |
| Was volley itself a workspace? | P29 |

## The next build

Ten items, in the order I would build them. Each seam is where to start looking and has not been checked against the code.

### The ledger counts every run

- **P25: a runciter run reaches the default ledger.** Protocol mode sets the state root to `<run_dir>/volley`, so the run's line lands in `<run_dir>/volley/ledger.jsonl` and plain `volley ledger` never counts it.
  - Change: protocol mode also appends to the default root's ledger, or `volley ledger` reads both.
  - Seam: `src/use_ledger.ts`, the protocol entry.
  - Done when: a runciter full run shows in `volley ledger` and can be marked from there.
- **P24: a contained run keeps its ledger line.** The container binds only the run's own directory over a tmpfs state root, so the line is lost with the container.
  - Change: bind the ledger file, or have the host half write the line after the container exits.
  - Seam: `src/sandbox.ts` (`run_state`), `record_use_run`.
  - Done when: a contained `--verify always` run leaves one line in the host's ledger.
  - Order: after P25. It matters only once local-builder runs are counted.

### A person sees the reasons

- **P41: `volley acp` lists the attention reasons in its turn summary.** They are in the summary, `--json`, the `RunOutput` and stderr today, and not in what Zed shows.
  - Seam: the acp turn summary, `src/attention.ts`.
  - Done when: a full run from Zed that raises a reason shows it by kind in the turn's closing message.

### The verdict holds everywhere

- **P22: `volley verify` holds a `pass` to the seed.** The full run counts a `pass` only when its command fails on the seed (D58 (pass-touches-build)). `volley verify` still counts a pass on the build alone, so a verifier that re-implements the function inline can pass there.
  - Change: when `--baseline` is given, apply the same seed re-run.
  - Seam: `src/flow.ts`, `src/verifier/reproduce.ts`.
  - Done when: a `volley verify` whose command passes on both the seed and the build does not tally as a verified pass.
- **P21: a tester that writes no tests is not silent.** A live run went on with all 11 items untested after the tester named files and wrote none.
  - Change: raise it as a reason to look, or stop the run. Which one is open; see the questions below.
  - Seam: the red-first tester's result, `src/attention.ts`.
  - Done when: a run whose tester leaves every item untested says so in the verdict.

### The loop does what the spec says

- **P12: a repeat after the restart stops the run at once.** The v4 spec says the run stops as `needs_person`; the build runs its second half to the cap first.
  - Done when: the same failure after the restart ends the run in that round, exit 9.
- **P11: the builder's iteration number counts from the restart.** The fresh builder is told it is on iteration 4 over a seed.
  - Seam: `src/builder.ts`.
  - Done when: the first builder prompt after a restart says iteration 1.
- **P10: a resumed `--worktree` run is honest about its builds.** The interrupted run's teardown discards its worktree, so the resumed run starts from HEAD while the old feedback is still handed to the next builder.
  - Change: keep the worktree across an interrupt, or drop the feedback on resume and say so.
  - Done when: a resumed run's builder is never given feedback on a build it can't see.

### Housekeeping

- **P16: the launcher ships.** `src/landlock_launch.py` is not in `package.json`'s `files`, so an npm-installed volley in a hand-built container can't find it. Do this before any version is cut.
  - Done when: `npm pack --dry-run` lists the launcher.
- **P37: the flaky contract-seat test.** `test/integration/contract_seat.test.ts` ('gets read-only tools on a checkout of the baseline') asserts the refusal does not contain '42', and the refusal names a random temp path that can hold '42'.
  - Change: assert on the file's own text.
  - Done when: the test passes with a temp path that contains '42'.

## Open questions

Raise these with Rob before planning. The lean is mine.

| Question | Lean |
| --- | --- |
| **P40:** `contract_changed` can't fire, since nothing amends a contract mid-run. Build amendment, or drop the kind? | Drop the kind until a real run wants to amend. This touches D64 (attention-reasons), so it is Rob's call. |
| **P43:** should `keyframes.md`'s Map gain `src/attention.ts`, `src/standing_tests.ts` and `src/seed_gate.ts` under M8? | Yes, by D3 (map-follows-code). A person has to ask for the edit. |
| **P29:** should volley be able to be its own full run's workspace on a Mac? 19 test files fail under gate confinement. | Only if Rob wants to run volley on volley. The files that resolve a config under the real state root can be fixed; the ones that start `sandbox-exec` themselves hit macOS's refusal of a nested sandbox and may only be skippable. |
| **P19:** should the Seatbelt profile start from deny-by-default, or deny the launchd and Apple Events routes? | Leave it. The route needs a builder that escapes on purpose. Take it if hidden tests must hold against that. |
| **P21:** warn or stop when the tester writes nothing? | A reason to look on Claude seats. Stop only if real runs show the verdict was wrong because of it. |

## Stays parked

- **Waiting on a real run that hits it:** a per-kind `--look` (P42), toolchains under `$HOME` beyond pnpm (P2), filtering harness-placed tests out of the review's patch (P9), and a root-level link to a workspace package in a worktree (P38).
- **Research, parked whole:** the outer loop of harness edits (P1), the benchmark stages in `research/specs/volley-benchmarks-later.md`, and the 'same as the seed' item kind, to be tried by hand first (D65 (seed-oracle-by-hand-first)).
- **Nothing reads it, or no route to harm today:** curl to a LAN IP in the verifier's sandbox (P6), a `review_cost_usd` counter (P8), file tools that contain by name (P14), and the seed-check copies in `/tmp` (P17).

## Not in the park list

Two things the report leaves to Rob, which sit ahead of any next build:

- `reimagine` is not merged to `main` and no version is cut (D24 (version-at-last-stop)). P16 should land before a version is.
- The adopt rule (D17 (adopt-rule)) was never run. The marked ledger is the evidence in its place.

## When this is picked up

1. Read the ledger: `volley ledger`, and `volley ledger lessons`.
2. Answer the table in "What the runs should tell us", and move items in or out.
3. Add what the runs found that no park names.
4. Settle the open questions with Rob.
5. Plan what is left as one plumbbob build.
