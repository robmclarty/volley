# Report · volley v4: a build step with a verdict you can trust

Built 2026-11-23 to 2026-11-28 on the `reimagine` branch, 49 steps in 17 ranges. The
step-by-step history is `build-log.md`'s `## Log`; this report adds the why, the status
and what is left.

## What shipped

- **`volley verify`** (steps 4 to 13): a contract seat that reads the goal and the seed,
  a verifier with a shell in a throwaway copy of the build, the harness's re-runs of every
  command, and a tally with an evidence archive. `--critic none` gives the plain
  single-builder run the comparison keeps. The stage 0 driver in the gauntlet runs
  `volley verify` over the banks of known-good and known-bad builds.
- **The full run, `volley run --verify always`** (steps 22 to 34): red-first tests checked
  on the seed, locked, a third kept hidden; a read-only review seat whose findings are
  leads; narrow later rounds that re-run recorded commands with no model call; three
  rounds, one restart with a fresh builder, then stop; four statuses with their exit
  codes; the verdict in the summary, `--json` and on stderr. `--tester` and
  `--critic-prefilter` are retired.
- **Three callers and a ledger** (steps 38 to 42): runciter's criteria come in as items
  and the verdict goes out in the `RunOutput`, `--items` takes a caller's items from a
  file, `volley acp` runs the full run from Zed, and every full run lands in a real-use
  ledger that `volley ledger mark` labels right or wrong.
- **Keeping the hidden tests hidden** (steps 47 to 52, 63): the builder's shell under
  Landlock in the container, the gate check under Landlock or Seatbelt with the state
  root out of reach, the hidden tests held by a host half and run in a second container
  on a Mac, the tester's tests and the harness's own re-runs held the same way, and each
  command asked for under acp.
- **What real runs showed** (steps 51, 56 to 62): a `pass` counts only when its command
  fails on the seed; the gate is checked on the seed before any seat is called; a red
  seed that stays red the same way stops for a person; a caller's `C:` line is kept as a
  constraint; pnpm runs through corepack in the verifier's and builder's sandboxes; a
  worktree mirrors the workspace's installs so a pnpm workspace's gate is green on the
  seed; an item that names the run's own gate takes the gate's result.
- **Reasons to look, and lessons** (steps 53 to 55): a standing test the builder changed
  is re-run in its seed form; the verdict lists attention reasons from five fixed kinds
  and moves no status for one; `volley ledger mark` takes `--look` and `--lesson`, and
  `volley ledger lessons` prints each unfiled lesson as a proposed keyframes item.

## Decisions and why

- **D8 (harness-tallies)**: only a `fail` the harness reproduced, a failed hidden test or
  a red gate sends work back. No seat's opinion ends or continues a run, because the
  earlier prober approved nothing and a lenient critic approved everything.
- **D27 (exit-code-reproduction)** and **D33 (pass-reproduced)**: a verifier's command
  exits 0 when the item holds, and the harness re-runs each `pass` and `fail` in a clean
  copy. An exit code is the one result the harness can check without a model.
- **D58 (pass-touches-build)**: a `pass` counts only when its command fails on the seed.
  A live run ended `satisfied` on a verifier that re-implemented the function inline and
  never touched the build.
- **D19 (hidden-third)** and **D38 (constraint-guards)**: a third of the accepted tests
  stay hidden, and only a scenario's test must be red on the seed; a constraint's test
  that passes there is kept as a guard.
- **D37 (no-caller-commits)**: the harness never commits or resets in the caller's
  workspace. Tests are locked by hash, and the restart runs only under `--worktree`.
- **D41 (repeat-restarts)** and **D31 (status-exit-codes)**: the same failure twice
  restarts early, the same failure after the restart is `needs_person` (exit 9), and
  `not_converged` (exit 2) is a cap reached on failures that kept changing.
- **D29 (verify-opt-in)**: `--verify` defaults to `never`, so a run with no new flag makes
  the calls it made before.
- **D54 (build-and-use)**: the benchmark stages are parked in
  `research/specs/volley-benchmarks-later.md`, and v4 is judged from real use, the
  ledger's marked runs above all.
- **D55 (landlock-in-container)**, **D56 (check-holds-no-hidden)**,
  **D57 (fallback-on-a-mac)**, **D59 (acp-full-run-held)** and **D77 (reruns-held)**:
  everything that runs builder-written code runs with the state root out of reach, and is
  refused, never run unconfined, where that can't be had. A hidden test a builder can
  read stops measuring.
- **D67 (seed-gate-first)** and **D68 (red-seed-unchanged-stops)**: a gate that is red
  for a reason no builder can fix is found before any spend, after a real run spent six
  rounds on one.
- **D69 (caller-constraint-lines)**, **D70 (verifier-runs-pnpm)**,
  **D72 (package-modules-mirrored)**, **D73 (gate-command-in-the-copy)**,
  **D75 (gate-item-from-the-gate)** and **D76 (worktree-root-install-mirrored)**: each
  came from a real run on storium that ended `satisfied_unverified` or red for a reason
  that was the harness's and not the build's.
- **D63 (standing-tests-in-seed-form)**: a builder's edit to a test that was on the seed
  is checked by running the seed's form against the build, and reported, never refused,
  since a goal that changes behaviour has to change its tests.
- **D64 (attention-reasons)**: the verdict lists reasons to look from a small fixed set
  and sets no threshold. The caller chooses per task whether to stop for one, because
  only the caller knows whether the work wants volume or accuracy.
- **D66 (lessons-to-the-project)**: a lesson belongs to the project. volley proposes an
  item and a person files it, since a rule no person approved is one seat steering the
  next.

## Parked & harvested

| Park | Why it matters | Settled |
| --- | --- | --- |
| **P1**: [outer loop of harness edits](build-log.md#L82) | a way to tune the harness itself | tangent: it waits on a stage 1 driver the plan parked |
| **P2**: [verifier can't read `$HOME` toolchains](build-log.md#L83) | items come back `cannot_verify` on some machines | tangent: the tools sat outside `$HOME` here; D70 later covered pnpm |
| **P3**: [re-runs unsandboxed](build-log.md#L84) | builder code ran on the host in the harness's re-runs | tangent then; closed by step 63 through P39 |
| **P4**: [D39's verify flags unbuilt](build-log.md#L85) | a settled decision no step built | blocker: folded into the plan's steps |
| **P5**: [tool calls missing from a session](build-log.md#L86) | evidence might have rested on them | tangent: step 10 archives commands and re-runs, not tool calls |
| **P6**: [NO_PROXY and LAN IPs](build-log.md#L87) | curl by IP is refused in the verifier's sandbox | tangent: Node's fetch gets through |
| **P7**: [hidden tests run unsandboxed](build-log.md#L88) | a build could carry a hidden test forward | tangent then; closed by steps 48 to 50 |
| **P8**: [no `review_cost_usd`](build-log.md#L89) | the review seat's spend has no counter of its own | tangent: nothing reads one |
| **P9**: [review sees placed tests](build-log.md#L90) | leads on harness-placed tests are noise | tangent: such a lead never sends work back |
| **P10**: [resumed worktree run loses builds](build-log.md#L91) | feedback survives a resume and the work doesn't | tangent: older than v4 |
| **P11**: [iteration number after restart](build-log.md#L92) | a fresh builder is told it is on iteration 4 | tangent: the number alone changes little |
| **P12**: [stop at once on a repeat](build-log.md#L93) | a round or two of spend | tangent: the run still ends `needs_person` |
| **P13**: [check and verifier outside the launcher](build-log.md#L94) | a test could print a hidden test back | blocker: became steps 49 and 50 |
| **P14**: [file tools contain by name](build-log.md#L95) | a symlink could reach a hidden test | tangent: no hidden test sits in the builder's container |
| **P15**: [Landlock on Docker Desktop](build-log.md#L96) | a contained full run couldn't start on a Mac | blocker: D57's fallback, step 50 |
| **P16**: [launcher not in `files`](build-log.md#L97) | a hand-built container can't find it | tangent: it is refused there, never run unconfined |
| **P17**: [seed-check copies in `/tmp`](build-log.md#L98) | a left-running process could read them | tangent: weighed with the fallback step |
| **P18**: [hidden run unconfined on the host](build-log.md#L99) | the host path kept the route step 50 closed in the container | tangent then; narrowed by steps 49 and 63 |
| **P19**: [Seatbelt profile allows by default](build-log.md#L100) | launchd could start a process outside the sandbox | tangent: a deliberate escape, not an accident |
| **P20**: [verifier re-implemented inline](build-log.md#L101) | a run ended `satisfied` on commands that never touched the build | blocker: D58, step 51 |
| **P21**: [tester wrote no tests](build-log.md#L102) | a full run went on with no red-first tests | tangent: a weak model's behaviour, reported in the summary |
| **P22**: [`volley verify` counts a build-only pass](build-log.md#L103) | the seed re-run isn't applied there | tangent: every caller goes through the full run |
| **P23**: [tester held under acp](build-log.md#L104) | tests ran unasked and unconfined in Zed | blocker: D60, step 52 |
| **P24**: [contained run misses the ledger](build-log.md#L105) | its line is lost with the container | tangent: real use so far is on the host |
| **P25**: [runciter's ledger is split](build-log.md#L106) | the false-pass count spans two roots | tangent: no runciter full run is on record yet |
| **P26**: [gate not checked on the seed](build-log.md#L107) | six rounds spent on a gate no builder could fix | blocker: D67, step 56 |
| **P27**: [unchanged gate failure runs to the cap](build-log.md#L108) | the same waste, later in the run | blocker: D68, step 57 |
| **P28**: [`test/setup.ts` lists the state root](build-log.md#L109) | volley couldn't be its own full run's workspace | tangent: fixed outside the plan at Rob's word |
| **P29**: [volley's suite under gate confinement](build-log.md#L110) | 19 files still fail there on a Mac | tangent: nested sandboxes, not a v4 fault |
| **P30**: [worktree links only the root install](build-log.md#L111) | a pnpm workspace's gate was red on the seed | blocker: D71 and D72, step 60 |
| **P31**: [verifier can't run pnpm](build-log.md#L112) | a green gate's item ended `cannot_verify` | blocker: D70, step 59 |
| **P32**: [plain items all scenarios](build-log.md#L113) | a clean run ended `satisfied_unverified` by rule | blocker: D69, step 58 |
| **P33**: [copies miss package installs](build-log.md#L114) | the verifier couldn't run the gate's command | blocker: D73, step 61 |
| **P34**: [`pnpm check` in the copy](build-log.md#L115) | pnpm tried to install and tools couldn't write | blocker: D73, step 61 |
| **P35**: [builder can't run pnpm](build-log.md#L116) | the builder worked around the project's own check | blocker: D74, step 61 |
| **P36**: [gate item still `cannot_verify`](build-log.md#L117) | the sandbox refuses some of a project's tests by design | blocker: D75, step 61 |
| **P37**: [flaky contract-seat test](build-log.md#L118) | it failed one full check in many | tangent: a test's assertion, not the code |
| **P38**: [root link to a workspace package](build-log.md#L119) | it resolves to the workspace's copy, not the build's | tangent: as it was before step 62 |
| **P39**: [harness re-runs unconfined](build-log.md#L120) | builder code ran with the state root in reach | blocker: D77, step 63 |
| **P40**: [contract_changed can't fire](build-log.md#L121) | one of D64's five kinds is inert until a run can amend its contract | tangent: nothing amends a contract today |
| **P41**: [reasons missing under acp](build-log.md#L122) | a person running from Zed doesn't see why they might look | tangent: a gap, not a wrong answer |
| **P42**: [per-kind look](build-log.md#L123) | a worth-it look is credited to every kind the run raised | tangent: real marks will show whether it matters |
| **P43**: [Map lacks three files](build-log.md#L124) | `src/attention.ts`, `src/standing_tests.ts` and `src/seed_gate.ts` belong to no part of the Map | tangent: the intent check is green, and the Map is Rob's to change |

## Final status

Done: all 49 planned steps landed, each on a green check and its proof. The work is on
`reimagine`, not merged to `main`, and no version was cut; both are Rob's calls
(D24 (version-at-last-stop)).

What the build does not show:

- Whether the full run beats a plain retry. The benchmark stages are parked by
  D54 (build-and-use), stage 0 closed on 97 sonnet results, and the adopt rule
  (D17 (adopt-rule)) was never run. The evidence is the ledger's marked real runs.
- The last stop's work by hand: reading the attention reasons on the marked runs, marking
  each look, and filing one lesson into a project. The commands exist and are tested; no
  record here says they were used on real runs yet.
- `contract_changed`, one of the five attention kinds, can't fire in a live run, since
  nothing amends a contract mid-run (P40).

## Deferred tangents

- A contained run and a runciter run never reach the default ledger (P24, P25), so the
  false-pass count covers host CLI runs only.
- Attention: nothing can raise `contract_changed` (P40), Zed's turn summary doesn't list
  the reasons (P41), and the look is counted per run, not per kind (P42).
- `keyframes.md`'s Map should gain `src/attention.ts`, `src/standing_tests.ts` and
  `src/seed_gate.ts` under M8 (P43).
- `volley verify` doesn't hold a `pass` to the seed as the full run does (P22).
- The loop: a resumed `--worktree` run loses its earlier builds (P10), the iteration
  number after a restart (P11), stopping at once on a repeat after the restart (P12), and
  a tester that writes no test doesn't stop the run (P21).
- Confinement: the Seatbelt profile allows by default (P19), the file tools contain by
  name (P14), the launcher isn't in the npm package's `files` (P16), toolchains under
  `$HOME` beyond pnpm (P2), and curl to a LAN IP (P6).
- Tests: the flaky contract-seat assertion (P37), and volley's own suite under the full
  run's gate confinement on a Mac (P29).
- Small: no `review_cost_usd` (P8), the review reading harness-placed tests (P9), and a
  root-level link to a workspace package in a worktree (P38).
- Research, parked whole: the benchmark stages in
  `research/specs/volley-benchmarks-later.md`, the outer loop of harness edits (P1), and
  the 'same as the seed' item kind, to be tried by hand first
  (D65 (seed-oracle-by-hand-first)).

## Footprint

- **Proof**: 49 of 49 steps by a command
- **Size**: 190 files, +33469 -5638, over 49 steps

## Checkpoints

- baseline ae656cedc8dd960b1fa5e952c8399cfb77b6dbc1
- plan 44d3c50922d4503b2fe6d71f97959f1a3f4e1a6e
- step 1 64b0f549bd5046c85a7c5f42c0a6ada718349c4a
- step 2 50cdea2cc4d89534b8a39d77af2c856e4fe29e1a
- step 3 81b932e72f1654d1edefdcf2af5fa872579608c2
- step 4 cdfa33c0acc82b714b0959bbc0adb8c7c2e766bc
- step 5 819482c27bbd1533665778fe79a67c8821e6f0db
- step 6 3d13ad2c8b358821f9e8cf8a95791442a2341924
- step 7 377d8119a303e4d0651e52c0c95bbf9aeb7b7ed8
- step 8 08233f9115ffb4b6f9c1d89ba67f39ac0e469207
- step 9 1bcbc94868d0cf6ffe7f0e3573244489bdbb2473
- step 10 76403d049f91c28c4269f4412614d8a1340e9b74
- step 11 cc7749c7c71c05f64445fc773a6ba4d7347c5179
- step 12 c844d11edc92bf37b34d29411161dc7888d6d768
- step 13 dfbd4cafeacf21a85789bfa7499ab4b034674354
- step 46 2615a2f1cbdff3615c414baef0335c0510313932
- step 47 8739a0989e2b72a50d8f3616c5fd0c73d009aac4
- step 22 276e56090cf7dffaaa66280aa4387fcbaea4b2f1
- step 23 15d3c0ab9a9ae049af18665d68901579a9c58dcf
- step 24 55957c76ade648ae8ec566e63961fe8666c0312b
- step 25 ad9c38d937ee602638aa8efd196626d8b439e295
- step 26 8fe626187ac27fc51ed14bc51614ead258eb5290
- step 27 1a72e99e7dab3b17835b8bc7938d05c6b3e1e81c
- step 41 0a4bef7ee88aea8d45c3f368128955d674f0f13f
- step 28 ccb84a66ce4fa90da5e3b0feee514515ca0644d1
- step 29 78dd8ac1efd3e3c9de0ffc6a2d8d22c33cbab5d4
- step 30 3f99cd1fc9b48b68fc0fc313115b9d188b2361eb
- step 31 66f34ffe21aa15ab4e095ec902e7632c9adf54a8
- step 32 df0c3083487c5467c4d47129781f409a3e1d0f15
- step 33 96fdf0dfdc9f13b8926c6c1b72dc11650af68429
- step 34 caeca4f205226dffac47c4ea62407583568e0f9b
- step 48 78dd0abc6d3cf3fc5cf9f9a66dd6340ee64cb4f0
- step 49 9b0fb0c8ab5da23335f5dc710aed1497686f23a0
- step 50 c34eb95359a360dd3f2ddc135ebc7fdcce7cffe2
- step 51 8f903eff7c324bd85dcc35a82ccf76ce697abf51
- step 38 2640fc91684a3d68831cd27040f72430471e17bf
- step 39 ff5e1d82052ade74d812d487dc6b78f6fda12365
- step 40 db789c24d1c06ee565ec503941f4122f7fd73fea
- step 42 7e4172a830f6cbaea983938719007c9a4f98d06f
- plan 2b28ab47b2f028fedc875feba976638a3288bcea
- step 56 cf73ac676cedbc6e83986f61418181256c2d9e06
- step 57 c1cebddc4416345615d3b9d7abedebeeb83bb51d
- step 58 5bde6864ead9bfb79614fa8995c89e56cbb80754
- step 59 1df40486aa0c33d7052edca01f2e5b8823b9fdb1
- step 60 482011fc21fb0ab8fcdc57a98c914270b5619a67
- step 61 b6eb71157a7f2e44b209912539545ba533c5e5b8
- step 62 d2ff61876469879a3e0dde4ef3b3b0ff6fdbc750
- step 52 caa022fc8543a25d74d306a2bb568b81b1047637
- step 63 3ff5c1fb4cacb1c00be95829810aa9408b60ddc4
- step 53 a97043409c70c4809749af37e615713b923b2161
- step 54 b5fcdc93d007a12401f7e5b9cf4b69aa244385f0
- step 55 8023771c17c767b6f95e957bc67c7afcf110562d

## Stats

| step | red checks | drift warnings | plan edits | reverts | wall-clock |
| ---- | ---------- | -------------- | ---------- | ------- | ---------- |
| 1 | 0 | 0 | 1 | 0 | 83m |
| 2 | 0 | 0 | 1 | 0 | 6m |
| 3 | 0 | 0 | 0 | 0 | 4m |
| 4 | 0 | 0 | 0 | 0 | 8m |
| 5 | 0 | 2 | 0 | 0 | 61m |
| 6 | 0 | 0 | 0 | 0 | 6m |
| 7 | 0 | 1 | 0 | 0 | 17m |
| 8 | 0 | 1 | 0 | 0 | 8m |
| 9 | 0 | 1 | 0 | 0 | 514m |
| 10 | 0 | 0 | 0 | 0 | 11m |
| 11 | 0 | 1 | 0 | 0 | 12m |
| 12 | 0 | 0 | 0 | 0 | 18m |
| 13 | 0 | 0 | 0 | 0 | 11m |
| 22 | 0 | 1 | 0 | 0 | 22m |
| 23 | 0 | 0 | 0 | 0 | 8m |
| 24 | 0 | 1 | 0 | 0 | 8m |
| 25 | 0 | 1 | 0 | 0 | 8m |
| 26 | 0 | 0 | 0 | 0 | — |
| 27 | 0 | 1 | 0 | 0 | — |
| 28 | 0 | 1 | 0 | 0 | 78m |
| 29 | 0 | 1 | 0 | 0 | 303m |
| 30 | 0 | 1 | 0 | 0 | 37m |
| 31 | 0 | 0 | 0 | 0 | 13m |
| 32 | 0 | 1 | 0 | 0 | 19m |
| 33 | 0 | 1 | 0 | 0 | 9m |
| 34 | 0 | 1 | 0 | 0 | 30m |
| 38 | 0 | 1 | 0 | 0 | 113m |
| 39 | 0 | 1 | 0 | 0 | 7m |
| 40 | 0 | 1 | 1 | 0 | 545m |
| 41 | 0 | 0 | 0 | 0 | 5m |
| 42 | 0 | 0 | 0 | 0 | 5m |
| 46 | 0 | 1 | 0 | 0 | 6m |
| 47 | 0 | 1 | 0 | 0 | 23m |
| 48 | 0 | 1 | 0 | 0 | 166m |
| 49 | 0 | 1 | 0 | 0 | 87m |
| 50 | 0 | 1 | 0 | 0 | 48m |
| 51 | 0 | 0 | 0 | 0 | 77m |
| 52 | 0 | 1 | 0 | 0 | 11m |
| 53 | 0 | 0 | 0 | 0 | 40m |
| 54 | 0 | 0 | 0 | 0 | 11m |
| 55 | 0 | 0 | 0 | 0 | 4m |
| 56 | 0 | 1 | 1 | 0 | 20m |
| 57 | 0 | 1 | 0 | 0 | 6m |
| 58 | 0 | 0 | 0 | 0 | 3m |
| 59 | 0 | 1 | 0 | 0 | 7m |
| 60 | 0 | 1 | 0 | 0 | 5m |
| 61 | 0 | 0 | 0 | 0 | 3m |
| 62 | 0 | 0 | 0 | 0 | 12m |
| 63 | 0 | 1 | 0 | 0 | 23m |
| **total** | 0 | 30 | 4 | 0 | 2521m |
