# Report · runciter 0.5.1: say what volley knows on the wire

## What shipped

All 18 steps landed, in six ranges, between 2026-11-29 and 2026-12-01.

**The wire (steps 1 to 7, released as v0.14.0).** volley's strict copy of the `RunOutput` schema takes what runciter 0.5.1 added, and protocol mode sends it: a run that stops for a person reads `needs_person` with the question in `detail`; a red seed is a failed `RunOutput` with `fail_reason: "seed_red"` and exit 0, not a broken runner; the reasons to look ride at the top level as `attention`; the contract, the verdict and a conflict note are listed as artifacts by name; and `runciter.progress` never sends a negative `done`. The README and CHANGELOG say so, with the note that the new words need runciter 0.5.1 or later.

**The tester's files (steps 8 to 10).** The contract seat, the tester and the verifier are each told the tester's files are the run's own, so they stop breaking a contract item about added files. The run summary lists the kept tests by path as `tester_files`, and `keyframes.md` says what a kept test is (D15 (kept-tests-are-work) there).

**The rebuild and the ledger (steps 11 to 13).** A full run given a baseline revision takes every seed from a checkout of it, protocol mode passes `workspace.base_commit`, and a rebuild after a send-back can show an item as newly met. `volley ledger` and `volley ledger mark` take `--under <dir>` and read every ledger within three levels of it.

**What a live run through runciter turned up (steps 14 to 18).** None of these was in the plan as first written. Each came from the first live run at v0.14.0, or from a review of the fix before it:

- every seat and the check are kept out of the run directory's parent, where sibling runs keep their hidden tests (step 14);
- a copy of a build root that is a linked git worktree holds git state of its own, so `git diff` and `git status` work in the verifier's shell (step 15);
- pnpm is told not to re-verify an install in a copy of a real one (step 16);
- that git state is taken only from a git directory the harness has checked, since the build root's `.git` file is the builder's to write (step 17);
- every copy made under a run keeps out of the run's denied roots, through one function, `run_keep_out` (step 18).

## Decisions and why

- **D5 (seed-red-is-an-output)**: under the protocol a red seed is a failed output with exit 0, because the contract was fine and the repository was red. Every other config error still exits 2, and the plain CLI still exits 5.
- **D4 (artifacts-by-name)**: artifacts are copied from a fixed list of names, because a list of names can't reach a hidden test and a copier that walks a directory can.
- **D3 (cut-not-refuse)** and **D12 (attention-on-any-output)**: volley sends every reason it raised, cut to runciter's caps, on a pass or a failure, because runciter refuses a whole output for one string over a cap.
- **D13 (seats-told-of-tester-files)**: three prompts and no harness rule, because a rule that excuses a failure the tester's files cause would excuse `pnpm test` failing on a real fault.
- **D9 (base-is-the-seed)**, narrowed by **D19 (base-only-when-differs)**: the seeds move to the base only when the worktree differs from it, because runciter sets `base_commit` on every worktree run and a first run must take today's path exactly.
- **D17 (ledger-read-under)** and **D23 (under-three-levels)**: each ledger stays under its own state root and the reader looks across them, because every guard that keeps a builder out of the ledger is keyed on the one state root.
- **D18 (all-runs-out-of-reach)**: the run directory's parent is sealed, because runciter keeps runs as siblings and a rebuild's check could otherwise read the last run's hidden tests.
- **D24 (copy-has-its-own-git)**, **D26 (copy-git-dir-checked)** and **D27 (copies-keep-out-denied-roots)**: three steps on one thing. A worktree's copy needs git inside it; the pointer to that git is builder-written, so the harness checks where it leads; and that check is only as good as the list each caller hands it, so every caller builds the list one way.
- **D25 (copied-install-not-reverified)**: pnpm records the project's root beside an install, so a copy at another path read as stale and reached for the network.
- **D22 (replay-opens-a-build)**: nothing here waited on the live replay of the shinbun task. If it still ends `needs_person` over the tester's files, that opens a new build.

Two calls made in step 18 are worth keeping in view, since they go by another route than D27's wording. A hidden test's copy is made under the state root on purpose, so it takes the denied roots in a new `no_git_from` field, read by the git check and not by the fence on where a copy may sit. And the hidden-test container has no config and no state mounted, so it keeps out two stand-ins: where the image holds a state root, and the test's own folder.

## Parked & harvested

| Park | Why it matters | Settled |
| --- | --- | --- |
| **P1**: [flaky narrow-rounds assertion](build-log.md#L51) | a random temp path can hold `S1` and fail the test | tangent: it was already there and touches no part of this plan |
| **P2**: [git fails in a worktree's copy](build-log.md#L52) | three items read `cannot_verify` on a live run for that alone | blocker: runciter always runs volley in a worktree; became step 15 |
| **P3**: [pnpm reinstalls in a copy](build-log.md#L53) | an item that runs the project's tests read `cannot_verify` | blocker: a runciter worktree holds a real install; became step 16 |
| **P4**: [host half's rebuild seed](build-log.md#L54) | a contained rebuild's tests are still judged against the first attempt | tangent: the host half is the contained path, which runciter does not use today |
| **P5**: [host half's pnpm setting](build-log.md#L55) | a hidden test or seed check there is not told to skip pnpm's verification | tangent: the same contained path, and the in-process paths are covered |
| **P6**: [ledger caller reads `api`](build-log.md#L56) | a protocol or acp run is recorded under the wrong caller | tangent: the counts are right and only the caller column reads wrong |
| **P7**: [copy trusts the `.git` file](build-log.md#L57) | a crafted pointer could put hidden tests into a copy builder code runs in | blocker: keyframes C12 (hidden-holdout) forbids it; became step 17 |
| **P8**: [denied roots never reach a copy](build-log.md#L58) | step 17's check saw only what each caller passed | blocker: D26 names denied roots and the check never saw them; became step 18 |
| **P9**: [denied root's own `.git`](build-log.md#L59) | a repository whose top level is the sealed root would still give its `.git` to a copy | tangent: what comes along is that repository's git state, never a run's files |

## Final status

Done. Every step's proof ran green at its checkpoint, and the whole check was green at the last one. Steps 1 to 7 are released as v0.14.0; steps 8 to 18 are on `main` and unreleased.

What is proved is on the mock engine and the stand-in claude, with no model call. Three things are not exercised by a test: the standing tests' re-run and the harness re-runs take the new keep-out list but no test drives them into a copy with a `.git` to see; and neither host-half call in `src/hidden_host.ts` has a test of its new list.

Left for Rob: a release with `/version`, and after it the live replay of shinbun task `27sL82db97yc2iySAwJI5` through runciter, which is the only thing that shows whether three seats follow the tester's-files prompts.

## Deferred tangents

- **P1**: match the item form (`- S1:`) in `test/integration/narrow_rounds.test.ts:285`, so a temp path can't fail it.
- **P4**: pass the baseline to the host half's tester on a rebuild.
- **P5**: give the host half's commands the pnpm setting that D25 gave the in-process paths.
- **P6**: pass `caller` from `src/protocol/serve.ts` and `src/acp.ts`, one line each, so `volley ledger --under` says `protocol`.
- **P9**: hold the kept-out root's own-`.git` exemption to the workspace alone.
- From step 18: tests for the two host-half calls and the two re-run sites, and a second look at whether the hidden-test container's two stand-in roots are enough.

## Footprint

- **Proof**: 18 of 18 steps by a command
- **Size**: 56 files, +4945 -525, over 18 steps

## Checkpoints

- baseline 05e40b62e6c2f0d6171783f10e659979e69f771a
- plan 8d9fdb8494cb2e0452616e4a925d8338564779ab
- step 1 2c79196fbef673a47f41ce97d95504c7529388ff
- step 2 87b2b00c6a5f303bfabc28a1c4427e89e680cbb6
- step 3 4d5e6f522659ea2369521030844a8f5d2bb33460
- step 4 122529f267471195202cb3d625d2440eb619e60b
- step 5 a10f311dd47eb6616f793c78eb4f032f2d3c3ad0
- step 6 fda482e04c3335865c305bd9a171acad63401160
- step 7 d69b4cdc5f7311b9de5165be460d4bc004248a2b
- step 8 4d85b598002dce120df6a6c8106b680c76fbf693
- step 9 6947131ebedf1a43cce781a8a5a16d56718547c8
- step 10 7a896451023c9ddc16e5ba42c9e125829295673b
- step 11 3da8344fdbc015f802719b128106508ef04f0954
- step 14 4cb51dce0bacde792b2bcfc84902704576a7b15e
- step 15 496e59bd857246cecf1b24e862fd4c1d3b0e16d6
- step 16 37a5c7d4052d3e9705c9e8c2de6ce10468c8b409
- step 12 e817f1828259c989ed0e975119702abf7d19719d
- step 13 ff359d6bf0f3fc6cb7fea3b81d61edda5747740f
- step 17 2138d32185ec311d40be2392abe7826e36afb9dc
- step 18 5d32929f1e9719c3398a145f19e7ef1fff4bc053

## Stats

| step | red checks | drift warnings | reverts | wall-clock |
| ---- | ---------- | -------------- | ------- | ---------- |
| 1 | 0 | 1 | 0 | 7m |
| 2 | 1 | 0 | 0 | 9m |
| 3 | 0 | 0 | 0 | 6m |
| 4 | 0 | 0 | 0 | 9m |
| 5 | 0 | 0 | 0 | 5m |
| 6 | 0 | 0 | 0 | 4m |
| 7 | 0 | 0 | 0 | 5m |
| 8 | 0 | 1 | 0 | 7m |
| 9 | 0 | 1 | 0 | 8m |
| 10 | 0 | 0 | 0 | 26m |
| 11 | 0 | 0 | 0 | 15m |
| 12 | 0 | 0 | 0 | 5m |
| 13 | 0 | 0 | 0 | 8m |
| 14 | 0 | 1 | 0 | 9m |
| 15 | 0 | 0 | 0 | 4m |
| 16 | 0 | 0 | 0 | 6m |
| 17 | 0 | 0 | 0 | 11m |
| 18 | 0 | 0 | 0 | 17m |
| **total** | 1 | 4 | 0 | 160m |
