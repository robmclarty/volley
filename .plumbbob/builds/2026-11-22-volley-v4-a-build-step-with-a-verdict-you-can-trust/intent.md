# volley v4: a build step with a verdict you can trust

**Phase** (your own bookkeeping while framing): frame
**Size:** medium
**Scope:** v4

*Source: `research/specs/volley-spec-v4.md` (2026-11-22, branch `reimagine`), with Rob's planning
notes of the same day. Research: `research.md` beside this file. The spec's full text is in the
Source appendix at the end.*

*Two repos. Steps with a `- gauntlet:` line are built in
`~/Projects/volley/code/gauntlet` and their commits land in that repo; every other step is in
this one. See D16 (cross-repo-record).*

## Frame

- **Problem:** volley's premise was that a builder with a shell plus a separate reviewer is
  enough for a build pipeline, and its experiments did not confirm it. The design left out what
  makes verification work: the critic reads paths and check output and can run nothing, its
  criteria are three lines of prose, and its verdict is one opinion. A lenient critic approved
  every failing build on V1; an adversarial one never approved, and about 7 in 10 of its required
  changes matched no holdout case. The experiments also could not have settled it: two tasks with
  headroom, 3 to 6 runs per arm, every builder, critic, holdout and reference from Claude, no
  human labels, and no arm that gave a plain retry the same budget.
- **Smallest thing that solves it:** one run in six parts, where only the builder is a seat
  volley has today.
  1. **Contract.** A fresh session reads the goal and the seed, and no implementation, and writes
     at most 12 items in keyframes form (scenarios S, constraints C), each an outcome someone
     could observe by running something. Items the caller already has pass through as they are.
  2. **Tests, red first.** A second fresh session sees the contract and the seed and writes
     tests. The harness runs each on the seed and rejects one that passes or can't run. Accepted
     tests are locked, and a builder edit to one is undone and recorded. A third stay hidden and
     run at verdict time; the builder learns only which item failed. The builder may flag a test
     as conflicting with the goal.
  3. **Build.** Today's builder: a fresh session per round with the goal, the contract, the
     visible tests and, after round 1, the confirmed failures.
  4. **Verify.** A fresh session with a shell in a throwaway copy runs the product and tries each
     item: `pass`, `fail` or `cannot_verify`, each `pass` and `fail` with the command it ran and
     what it saw. The harness re-runs each `fail` in a clean copy; one that doesn't reproduce is
     dropped, logged as refuted, and can't come back.
  5. **Review.** A read-only pass over the diff. Its findings are leads: one the verifier
     reproduces blocks, and any other goes to a ledger that is reported and never sends work back.
  6. **Verdict.** No seat gives an overall opinion; the harness tallies into satisfied, satisfied
     with unverified items, not converged, or needs a person. Later rounds are narrow: every
     recorded command re-runs with no model call, and the verifier looks only at open failures
     and the fix. Three rounds, one restart with a fresh builder, then stop.
- **Done looks like:** each range ends at a result Rob can read.
  - `volley verify` runs the contract and verify parts on a build that already exists, and
    stage 0's table says how many known-bad builds got a confirmed `fail` and how many known-good
    builds got none, with 40 results for Rob to label.
  - `volley run --verify always` runs all six parts and ends in one of the four statuses, and
    the same run with no new flag makes the same model calls it makes today.
  - A plumbbob step, a runciter PRD and a Zed prompt each reach the full run, and every real run
    lands in a ledger Rob can mark right or wrong.
  - Whether v4 is worth having is judged from real use, the ledger's marked runs above all;
    the benchmarks and stage 2's adopt rule are parked for later, by D54 (build-and-use).
- **Explicitly NOT doing:**
  - Stages 1 to 4 and the real-repo stage 0, and the driver steps that serve them: parked in
    `research/specs/volley-benchmarks-later.md` by D54 (build-and-use).
  - Mutation testing of the tester's tests, a browser-driving verifier, property-based test
    generation, ensembles, best-of-N builders, lanes, `volley optimize`, and any measure of
    maintainability.
  - Changing plumbbob, runciter or keyframes themselves. Range 9 builds volley's side of each
    input only.
  - Decision rules on fewer than 50 task pairs, a Claude-written holdout as the only grader, one
    task's holdout as a headline, and comparisons of single runs.

## Architecture sketch

```
goal + caller items (plumbbob proof: lines | runciter criteria | keyframes context | a prompt)
        |
   [1 contract]  fresh, reads the seed only   -> contract.md  (<= 12 items, S and C)
        |
   [2 tester]    fresh, contract + seed       -> tests; harness: red on the seed? lock; hide a third
        |
   +--> [3 builder]  fresh per round, shell   -> the build   (gate: checkride + visible tests)
   |        |
   |    [4 verifier] fresh, shell, throwaway copy -> per item: pass | fail | cannot_verify + command
   |        |            harness re-runs each fail in a clean copy -> confirmed | refuted
   |    [5 review]   read-only over the diff  -> leads -> verifier's next pass | ledger
   |        |
   |    [6 harness tally]  gate, hidden tests, items, confirmed findings
   |        |
   +--- confirmed failures (item ids only for hidden tests); rounds <= 3, then one restart
        |
   satisfied | satisfied, with unverified items | not converged | needs a person

volley verify = parts 1 and 4 and the tally, on a build that already exists (stage 0).
gauntlet driver: `s0` runs volley verify over the banks; `xr` (three arms over a benchmark) is parked, D54.
```

## The keyframes.md diff (step 1)

Step 1 applies this and stops for approval of the wording. It is the spec's "constraints, looked
at again" table.

| Item | Change |
|---|---|
| Intent | Rewrite around "a build step that turns a goal into code and an evidence-backed verdict". Today's text says a research harness for local models above all |
| P1, P2, P3 | Keep |
| P4 (local-first-class) | Replace with "no seat is tied to a model: any seat runs on any provider volley supports" |
| C1 (read-only-critic) | Replace with C1 (only-the-builder-changes-the-build): the contract, tester, verifier and review seats work in throwaway copies or on harness-owned files. The held-by tests that exist today stay on it |
| C2 (contained-builder) | Keep, and extend to the verifier: a seat that runs builder-written code off `claude_cli` runs only in the sandbox |
| C3 (no-keys-in-children) | Keep |
| C4 (claude-arm-unchanged) | Replace with C4 (baseline-arm-stays): a plain single-builder run with no other seat stays available and unchanged while the experiment runs. Today's held-by test stays on it |
| C5 to C11 | Keep. C6 gains exit codes for the new statuses when step 32 lands; the old ones keep their meaning |
| C12 (hidden-holdout) | Keep for the measuring holdout, and extend it: a run's own hidden tests gate the verdict, and the builder learns only which item failed. `held-by: review` joins it until step 25 names its test. (Planned as a new C13; folded into C12 at step 1's pause because keyframes caps a plan at 12 constraints) |
| D2 (fresh-context) | Keep |
| Map | A new M8 (verify) for the contract, verifier, review, verdict and build-copy modules. Its paths are added by the step that creates each one; see D3 (map-follows-code) |

Left as they are, and flagged: Decisions D3, D4 and D9 and Scenarios S1, S2 and S7 describe the
critic loop. They stay true while the critic loop is reachable, which D29 (verify-opt-in) and
D22 (retire-tester-prefilter) bear on: step 34 moves the held-by lines that name removed tests.

## Decisions

All are proposals until Rob approves the plan; D12 and D18 to D44 record leans he took on 2026-11-22. Those marked *(research)* came from `research.md`.

- **D1 (upgrade-first)**: fascicle goes to 0.19.1 and checkride to 0.25.0 in steps 2 and 3, before any v4 code, *because* neither bump should touch volley's source, and checkride's `--config`, `--out`, `--only` and suites all postdate 0.14.0 and bear on how hidden tests run *(research)*
- **D2 (keyframes-diff-first)**: step 1 is the keyframes.md diff and its range stops for approval, *because* steps 4 and 9 onward rely on the replaced C1 and C4
- **D3 (map-follows-code)**: a Map path enters keyframes.md in the step that creates the file, under the approval given at step 1, *because* `keyframes check --strict` fails on a Map path that doesn't exist
- **D4 (verify-entry)**: `volley verify` runs the contract seat, the verifier and the tally on a change already made, built the way `volley critique` is, *because* stage 0 needs parts 1 and 4 alone over builds on disk
- **D5 (contract-from-baseline)**: under `volley verify` the contract seat reads a throwaway checkout of `--baseline`, never the build, and `--contract <file>` supplies a contract and skips the seat, *because* the contract must see no implementation, and stage 0 judges many builds of one task against one contract
- **D6 (shared-build-copy)**: the throwaway copy and the one-command runner are lifted out of `src/holdout.ts` into one module that the verifier, the reproduction check and the hidden tests share, *because* all three need what `score_build` already does and it is private today *(research)*
- **D7 (seats-ride-critic)**: the contract, verifier and review seats use the critic seat's provider and engine, each with a `--<seat>-model` override, as the tester does, *because* stage 2 needs only "builder local, the rest elsewhere", and a provider per seat is flags nobody has asked for *(research)*
- **D8 (harness-tallies)**: only a `fail` the harness reproduced, a failed hidden test or a red gate sends work back; nothing a seat says ends or continues a run, *because* the prober approved nothing in 21 of 21 builds and a verifier that could veto would run every loop to its cap *(research)*
- **D9 (stage0-known-good)**: stage 0's known-good set is the task references and the 4 good replay subjects, and its known-bad set is the 88 bank builds, the 13 bad replay subjects and the 51 mutants, *because* no build in the bank of 88 passes its whole holdout *(research)*
- **D10 (stage0-arms)**: stage 0 runs the contract and verifier seats on haiku and sonnet through the subscription and on one local model, and adds an OpenRouter model only once Rob names a cap, *because* stage 2 picks "the cheapest model that passed stage 0", so more than one must be tried
- **D11 (runner-in-driver)**: the stage 0 command (`s0`) and the experiment runner (`xr`) live in the gauntlet's `driver/lib/`, plain Node, standard library only, tested on stubs with `node --test`, *because* that is the driver's house rule and `vt_replay.mjs` already has the resumable shape *(research)*
- **D12 (tests-carry-commands)**: each tester test carries the command that runs it and the harness runs it; checkride stays the gate, *because* a target workspace pins its own checkride and benchmark tasks are mostly not TypeScript; settles Q15 (test-runner)
- **D13 (conflict-by-file)**: the builder flags a test as conflicting with the goal by writing `VOLLEY_TEST_CONFLICT.md` in the workspace, naming the item, and the harness lifts the file out and ends the run as needs a person, *because* a `claude_cli` builder gets no volley tools, so a file is the one channel every builder has
- **D14 (atomic-verdict-writes)**: the contract, verdict, evidence and ledger files are written to a temp name and renamed, *because* resume and the ledger read them back; this takes the part of I5 (atomic-writes) v4 needs *(research)*
- **D15 (stage-runs-not-steps)**: stages 2, 3 and 4 are runs Rob launches, not steps, *because* they spend money or nights and their stop rules are his
- **D16 (cross-repo-record)**: a gauntlet step names its gauntlet files on a `- gauntlet:` line, is committed in the gauntlet repo under the step's own subject, and appends that commit's SHA to `gauntlet-commits.md` in this build folder, which is the step's seam here, *because* plumbbob refuses a seam outside the repo and `plumbbob checkpoint` commits in this repo only
- **D17 (adopt-rule)**: the full run is adopted when it beats the equal-cost retry on yield with a 95% interval above zero and its false-pass rate is below the retry's; an inconclusive result adds 40 tasks once and is then reported as inconclusive, *because* the spec sets the rule before the data exists
- **D18 (review-own-seat)**: review is its own read-only seat, and is folded into the verifier if stage 2 shows it adds nothing, *because* it keeps what running can't see apart from the verifier's work; settles Q1 (review-seat)
- **D19 (hidden-third)**: a third of the accepted tests stay hidden, *because* hiding all of them lowered legitimate performance in one study; settles Q2 (hidden-share)
- **D20 (cap-twelve)**: a contract holds at most 12 items, revisited with stage 4's ledger, *because* a small goal shouldn't grow a large contract; settles Q3 (contract-cap)
- **D21 (cap-at-budget-stop)**: Rob sets stage 2's OpenRouter dollar cap at range 8's stop, *because* the cost per verify pass isn't known until stage 0 and step 37; settles Q4 (stage-2-cap)
- **D22 (retire-tester-prefilter)**: `--tester` and `--critic-prefilter` are removed in step 34, and the ladders and `--lean-seats` stay as they are, *because* parts 2 and 4 replace the first two and nothing replaces the others; settles Q5 (old-seats)
- **D23 (auto-unset)**: `--verify auto` is refused until stage 2's data says what it should key on, *because* nothing yet tells a one-shot task from the rest beforehand; settles Q6 (auto-rule)
- **D24 (version-at-last-stop)**: the version is Rob's call at range 9's stop, and step 42 leaves `package.json`'s version alone until then, *because* it turns on whether the adopt rule passed; settles Q7 (version)
- **D25 (labels-from-verifier)**: all 40 stage 0 labels are on the new verifier's results, and the stage H sheet stays with the finder-judge plan, *because* its rows are a judge's decisions on other seats' findings; settles Q8 (stage-h-labels)
- **D26 (critic-none-baseline)**: `--critic none` is the plain single-builder run keyframes C4 keeps: one iteration is arm one, more is arm two, *because* volley has no run without a critic today; settles Q9 (baseline-arm)
- **D27 (exit-code-reproduction)**: the verifier writes each command to exit 0 when the item holds; a `fail` is confirmed when the command exits non-zero twice in clean copies, and 126, 127 or a timeout refutes it, *because* an exit code is the one result the harness can check with no model call; settles Q10 (reproduction-rule)
- **D28 (verifier-claude-sandbox)**: a `claude_cli` verifier runs under fascicle's `sandbox: { kind: 'claude_code' }` with writes limited to its copy and no network, and is a config error where that sandbox isn't available, *because* its Bash otherwise runs unconfined on the host; settles Q11 (verifier-on-host)
- **D29 (verify-opt-in)**: `--verify` defaults to `never` through stage 2, and the default flips with D17 (adopt-rule) and the version call, *because* a flip changes every caller's run before the full run has been shown better; settles Q12 (default-flip)
- **D30 (second-user-shell)**: under the sandbox the builder's shell runs as a second, unprivileged user and the state dir is 0700 under volley's own, provided the spike at range 6's stop shows it holds against `cat` and `find` from the builder, *because* hidden tests need a place a contained builder can't read; settles Q13 (hidden-under-sandbox), and a failed spike reopens it
- **D31 (status-exit-codes)**: `satisfied` and `satisfied_unverified` exit 0, `not_converged` exits 2 and `needs_person` exits 9, *because* keyframes C6 keeps every existing code's meaning and callers branch on these; settles Q14 (new-exit-codes)
- **D32 (equal-sessions)**: the retry arm may run as many builder sessions as the full run used sessions of any seat on that task, under the same wall cap, with dollars reported beside, *because* a dollar match gives a free local builder nothing extra; settles Q16 (equal-cost)
- **D33 (pass-reproduced)**: the harness runs each `pass` command once in a clean copy when it is recorded, and one that doesn't exit 0 there becomes `cannot_verify`, *because* "satisfied" rests on `pass` results and step 30 re-runs the same commands as a regression check; settles Q17 (pass-commands-checked)
- **D34 (calibration-known-good)**: stage 0's known-good set also takes the seat tournament's calibration builds that scored 491 of 491, wherever their trees or patches survive, and the finding states the known-good count beside the rate, *because* seven builds can't show a false-alarm rate; settles Q18 (known-good-size) and adds to D9 (stage0-known-good)
- **D35 (stage0-budget)**: stage 0 runs every subject on sonnet and a fixed-seed 60 on haiku and on the local model, with a 15-minute wall cap per session and a stop at the driver's rate-limit guard, about 285 sessions, *because* the spec requires a budget and a stop rule before a stage starts; settles Q19 (stage0-budget) and narrows D10 (stage0-arms)
- **D36 (rob-launches-long-runs)**: Rob launches stage 0's run and stage 1's nights on the mac mini; steps 14 and 21 tabulate a finished run, each as a bare range, *because* a build session shouldn't wait a day or three nights, and may not be on the mini; settles Q20 (long-runs)
- **D37 (no-caller-commits)**: the harness never commits or resets in the caller's workspace: accepted tests are locked by hash against copies the harness holds and restored from those, and the restart runs only under `--worktree`, a run without one ending not converged at round 3, *because* from plumbbob or Zed the workspace is Rob's own branch; settles Q21 (caller-workspace)
- **D38 (constraint-guards)**: only a scenario (S) item's test must be red on the seed; a constraint (C) item's test that passes there is kept as a visible guard, marked as never seen to fail, *because* a constraint usually says something must keep working; settles Q22 (constraint-tests)
- **D39 (verify-seat-flags)**: no critic runs under `--verify always`, an explicit critic preset beside it is a config error, and the contract, tester, verifier and review seats take `--verify-provider`, `--verify-url` and `--verify-model`, each defaulting to the critic's value, with `--<seat>-model` on top, *because* no seat gives an overall opinion and four seats shouldn't be configured through a seat that isn't running; settles Q23 (critic-under-verify) and amends D7 (seats-ride-critic)
- **D40 (sandbox-probe-first)**: step 9 opens with a live probe of the `claude_code` sandbox on the subscription (a write outside the copy refused, localhost reachable) and stops and asks if either fails, never falling back to an unconfined shell, *because* D28 (verifier-claude-sandbox) rests on a feature volley has never run; settles Q24 (sandbox-probe)
- **D41 (repeat-restarts)**: the same item failing with the same reproduction in consecutive rounds triggers the restart early; the same failure again after the restart is needs a person, and not converged is a cap reached on failures that kept changing, *because* the spec's two rules otherwise end a run before its restart; settles Q25 (repeat-failure)
- **D42 (host-builder-sandboxed)**: under `--verify always` a `claude_cli` builder runs in the `claude_code` sandbox with the state root unreadable, provided the spike at range 6's stop shows it holds, and the baseline arm's call is untouched, *because* that builder has `Read(/**)` and an open shell on the host; settles Q26 (hidden-on-host), and a failed spike reopens it
- **D43 (keep-sha-record)**: D16 (cross-repo-record) stands, and reverting a gauntlet step also takes a `git revert` of its recorded SHA in the gauntlet, which the step's summary says, *because* `plumbbob revert` resets this repo alone; settles Q27 (gauntlet-landing)
- **D44 (share-rounds-down)**: the hidden share rounds down, with at least one test hidden once three or more are accepted, chosen by a seed recorded in the archive, *because* the choice must be repeatable on a resume; settles Q28 (share-rounding)
- **D45 (no-answer-leaks)**: every benchmark adapter hands over a seed with one commit, no remotes and no reflog, and the runner's container reaches only the model endpoints the stage names; a source whose tasks can't run without open network runs with it open and the finding marks its numbers as exposed, *because* agents on repo benchmarks copy the real fix from git history and pull-request data (arXiv 2611.22299, Table II); settles Q29 (answer-leaks)
- **D46 (first-green-hidden)**: each time the gate goes green the run records how many hidden tests passed of how many ran, the summary and `--json` show the first of those counts, and the analysis prints the first-green hidden pass rate per arm, *because* the visible tests are all green by then, so a low hidden count is the sign of code shaped to the tests it saw; settles Q30 (hidden-gap)
- **D47 (failure-source)**: each confirmed failure records which part raised it (a hidden test, the verifier on a contract item, a verifier finding beyond the contract, or a review lead) and whether it was gone at the end, the analysis prints fixed failures by source over arm-three runs, and a part with no credit after stage 2 gets its own arm in stage 3, *because* three arms can't say which part earned a win and an arm per part needs far more than 540 task-runs; settles Q31 (part-credit)
- **D48 (real-repo-bank)**: stage 0 gains a real-repo half: about 50 SWE-rebench tasks, each with the developers' fix as known-good and up to three agent patches from the published OpenHands trajectories, labelled by the task's hidden tests, an agent patch known-good only when the full developer suite passes too, *because* reckon and volley's own tasks are Claude-made and Claude-graded and their mutants are not the mistakes agents make; settles Q32 (real-repo-bank)
- **D49 (fair-gate)**: a benchmark repo's gate is checkride's language pack running the repo's own pinned tools and existing tests, with no `struct`, `dead` or `dupes` and none of the task's hidden tests, and a config is accepted only when the seed and the developers' fix are both green under it, else the task is dropped with the reason, *because* a gate the project never passed turns its own fix red and measures the gate, as the macOS TMPDIR did on V1; settles Q33 (fair-gate)
- **D50 (gate-share)**: on stage 1's development split, arm two runs once on the bare repo tests and once on the calibrated gate, and the finding reports the difference, *because* part of a result on a foreign repo may be checkride's richer output rather than the verifier; settles Q34 (gate-share)
- **D51 (miss-split)**: a stage 0 finding splits each known-bad miss into contract coverage and the verifier's accuracy on covered items, by mapping the build's failing holdout cases to contract items with no model call, *because* a contract that never asked and a verifier that judged wrongly need different fixes, and no seat sees the holdout this way; settles Q35 (miss-split)
- **D52 (stage0-trim)**: stage 0's sonnet arm finishes the V2 bank and the 51 mutants, the rest of the V1 bank and the haiku arm are held by this ruling, and haiku runs on the real-repo bank instead, *because* the V1 misses read as a coverage limit after 64 pairs and the real-repo bank is the better use of the meter; narrows D35 (stage0-budget); settles Q36 (stage0-remainder)
- **D53 (verifier-lan-only)**: on macOS a `claude_cli` verifier's sandbox sets `allow_local_binding`, so its commands may start the product's server and reach localhost, and its `network_allowlist` holds the hosts of the run's own seat URLs (the mac mini's Ollama) plus any named with `--verifier-allow-host`, each refused unless it is a LAN address (a private or link-local IP, or a `.local` name), and no other host, *because* a verifier must run a web product to try it and Rob's model server is on his LAN, while the internet stays out of reach; amends D28 (verifier-claude-sandbox)'s no-network rule; settles Q37 (verifier-local-binding)
- **D54 (build-and-use)**: the benchmark and calibration work is parked in `research/specs/volley-benchmarks-later.md`: steps 14 to 21, 35 to 37 and 43 to 45, their ranges and stage 2. Stage 0 is closed on the 97 sonnet results it had. The plan builds the full run and its three callers to be used on real work, with the real-use ledger (step 41) right after the full run. D9, D10, D11, D15, D17, D21, D25, D32, D34, D35, D36, D45 and D48 to D52 are parked with it, and the default flip (D29 (verify-opt-in)) and the version (D24 (version-at-last-stop)) are Rob's call from real use and the ledger, *because* a day of headless stage 0 stopped halfway on a guard that tripped on a warning, and Rob needs a volley that does real work before more measurement; Rob, 2026-11-24; amends D52 (stage0-trim), D24 and D29
- **D55 (landlock-in-container)**: inside the container the builder's shell runs under Landlock with the state root left out of its read rules and the hidden run's copy kept under that root, checked at startup and refused, never run unconfined, where the kernel lacks it (step 48); until step 48 lands `--verify always` is refused inside the container, and so is a builder off `claude_cli` on the host outside it; if Landlock is missing where a contained builder is needed, the fallback is a host half that holds the hidden tests and runs them in a second container; D42 (host-builder-sandboxed) stands, with the state root in `deny_read_paths` and no network for the builder's shell to start, *because* the spike (`spike-01-hidden-test-home.md`) showed a second user can't be had without `--user 0`, Landlock refused every read route under today's hardening, and the host sandbox held on three state-root locations; Rob, 2026-11-24; replaces D30 (second-user-shell); settles Q13 (hidden-under-sandbox) again and Q38 (hidden-in-container)
- **D56 (check-holds-no-hidden)**: under `--verify always` the gate check runs with the state root out of reach: under step 48's Landlock launcher on Linux, under a Seatbelt profile (`sandbox-exec`) that denies the state root on macOS, and the full run is refused at startup by name with exit 5 where neither holds; a run without the flag runs its check as today (step 49), *because* the check runs builder-written code and feeds its output back to the next builder, so a test that prints the state root carries a hidden test to the builder on the host's D42 path and in the container alike; Rob, 2026-11-25, at the harvest of P13
- **D57 (fallback-on-a-mac)**: on a Mac a contained full run takes D55 (landlock-in-container)'s fallback: the hidden tests stay with a host half and each runs in a second hardened container over a copy of the build, so no hidden test, its path or its output ever sits in the builder's container, and step 48's Landlock path stays for a workspace on a native Linux mount (step 50), *because* step 48's probe showed Docker Desktop's macOS file share refuses every path under Landlock, even one a rule names, and the mac mini runs the same Docker Desktop as the laptop; Rob, 2026-11-25, at step 48's pause and the harvest of P15
- **D58 (pass-touches-build)**: a verifier's `pass` counts as evidence only when its command fails on a throwaway copy of the seed, as a red-first test must (D38 (constraint-guards) keeps a C item's guard), and a `pass` whose command passes on the seed too is tallied as not verified, by name, in the summary and the evidence (step 51), *because* the live run step50-live-3 ended satisfied on twelve `node -e` commands that re-implemented each function inline and never imported the build, which is the false pass the verdict exists to stop; Rob, 2026-11-25, at the harvest of P20; the mechanism is the lean step 51's pause shows
- **D59 (acp-full-run-held)**: under `volley acp --verify always`, every command the builder, the tester or the verifier runs asks first through the session, as D11 (acp-asks) has the builder's ask, and once approved runs under the confinement the full run's gate check already uses: the `sandbox-exec` profile denying the state root on macOS (D56 (check-holds-no-hidden)) and the Landlock launcher on Linux, wrapped around the command's execution only so the editor's card shows the command as written; on the host the person asking stands in for the container, as it does for an acp builder today, so a tool-loop builder, tester and verifier are accepted there under acp alone; a host or kernel where neither sandbox holds is refused at startup by name with exit 5, as the gate check is (step 40), *because* the host full run accepts only a `claude_cli` builder (D55 (landlock-in-container), D57 (fallback-on-a-mac)), acp refuses one (D11 (acp-asks)), and acp's builder shell is fascicle's `run_command`, which never passes through the Landlock launcher, so without this rule no acp run can reach the full run without the state root in reach; Rob, 2026-11-25, at step 40's pause
- **D60 (acp-tester-held)**: under `volley acp --verify always` the tester's tests are held as the builder's commands are: the seed check's commands ask in the editor by the check's rule and run under `check_confinement`, and each hidden test runs under it too without asking, since a prompt would show its command (step 52), *because* D59 (acp-full-run-held) accepts a tool-loop tester on the host while nothing of its own asks, and the harness ran its tests, and the hidden ones over the builder's code, unasked with the state root in reach, which keyframes C2 (contained-builder) forbids; Rob, 2026-11-26, at range 9's stop and the harvest of P23; its hidden-test half is amended by D61 (hidden-copies-own-root) and D62 (hidden-test-asks-by-id)
- **D61 (hidden-copies-own-root)**: under `volley acp --verify always` a hidden test's copy of the build lives in a root of its own outside the state root, which the confinement of every other command the run starts (the builder's, the verifier's, the check's and the seed check's) denies beside the state root, and the hidden test itself runs with the state root denied and its own copy in reach; where that can't be held the full run is refused under acp at startup by name with exit 5 (step 52), *because* the copies sit under the state root today (`hidden_runs_root`) and `check_confinement` denies everything under it, so a hidden test held as D60 (acp-tester-held) worded it couldn't read its own working directory; Rob, 2026-11-26, settling Q39 (hidden-copies-confined)
- **D63 (standing-tests-in-seed-form)**: under `--verify always` a builder's edit to a test that was on the seed is checked by running the seed's form of it against the build, and the verdict names it when that fails, as a report and not a refusal (keyframes P2 (report-not-refuse), D5 (gate-edits-reported)) (step 53), *because* an audit of the tests ported in Anthropic's Messages API migration found more than 100 weakened assertions (`https://anthropic.com/research/migrating-api-to-rust`, read as a summary), volley locks the tester's tests but only reports an edit to a standing one by path, and the seed's own tests are the cheapest oracle a run has; Rob, 2026-11-26
- **D64 (attention-reasons)**: under `--verify always` the verdict carries a list of attention reasons from a small fixed set, each a fact the harness saw or a lead with a file and line: a standing test that fails in its seed form (step 53), an unreproduced review lead about scope or structure, an item at `cannot_verify`, a contract changed mid-run, and a changed dependency manifest; volley sets no threshold, and a reason never changes a run's status or exit code or stops it; the caller (runciter, plumbbob or the person) owns the rule and the screen, and chooses per task whether to stop for a reason or run on, so a task that wants volume over accuracy runs through and one that wants a person in the mix stops where it matters; `volley ledger mark` records whether a person looked and whether it was worth it, so the set is tuned on real runs (step 54), *because* Rob's aim is as autonomous as is reasonable, with a person's attention spent only where a change crosses a threshold, a review lead no command reproduces ends `satisfied` today with nothing raised, and a signal that fires on most runs is ignored; Rob, 2026-11-26, settling Q41 (review-signal)
- **D65 (seed-oracle-by-hand-first)**: the seed serves as an oracle first through step 53, and a 'same as the seed' item kind (a command the harness runs on a copy of the seed and of the build, passing only when what each printed matches) is tried by hand on one real behaviour-keeping task before any step is cut for it, *because* it fits only a goal that keeps behaviour, and D38 (constraint-guards) and D58 (pass-touches-build) already compare the seed and the build by exit code; Rob, 2026-11-26, settling Q42 (seed-oracle)
- **D66 (lessons-to-the-project)**: a lesson from a run belongs to the project and not to volley: `volley ledger mark <run> wrong --lesson <text>` keeps it with the run, `volley ledger lessons` prints the unfiled ones as proposed items in keyframes form, and a person files each, a checkable one as a C or S item in the project's `keyframes.md` (back in through `--items` and `keyframes context`) and a habit as a line in its `AGENTS.md`; volley writes neither file (step 55), *because* every seat starts fresh (keyframes D2 (fresh-context)), so a mistake a person corrects once is made again at a cost in tokens, time and attention, and a rule no person approved is a seat steering later seats; Rob, 2026-11-26, settling Q43 (lessons-loop)
- **D67 (seed-gate-first)**: under `--verify always` the harness runs the gate check once on the seed before any seat is called, started as a round's check is (its environment, its confinement, its ask under acp), and a red one stops the run there by name with exit 5, saying which checks failed and where their output is kept; `--seed-gate red-ok` lets the run go on for a goal that is to make the gate green; a run with no gate (`--check none`), a resumed run and a run without the flag skip it (step 56), *because* two real runs on 2026-11-26 met a gate no builder could fix (real-items-1: volley's own test setup under the Seatbelt profile, six rounds and a restart for $2.72; storium under `--worktree`: its examples with no `node_modules`), and a run that can't succeed stops before it spends (keyframes P1 (fail-before-spend)); Rob, 2026-11-26, at the harvest of P26; the default (stop, with a flag to go on) is the lean step 56's pause shows
- **D68 (red-seed-unchanged-stops)**: under `--seed-gate red-ok`, a half whose first two rounds each end on a failed check with exactly the checks that failed on the seed stops as `needs_person`, saying the gate was red before the build and the same checks are still red (step 57), *because* real-items-1 failed the same check six rounds running and the same-failure rule reads verifier items only; Rob, 2026-11-26, at the harvest of P27
- **D69 (caller-constraint-lines)**: a plain `--items` line or a runciter criteria line that opens with `C:` is kept as a constraint item, held as D38 (constraint-guards) holds one (it must pass on the seed and still pass on the build), and any other line is a scenario as today (step 58), *because* real-items-2's three 'still does X' lines were held to fail on the seed and ended not verified by rule, which turned a clean run into `satisfied_unverified`; Rob, 2026-11-26, at the harvest of P32
- **D70 (verifier-runs-pnpm)**: a `claude_cli` verifier's sandbox can read the corepack cache, so a command that starts with the `pnpm` shim runs there (step 59), *because* in real-items-2 the item '`pnpm check` passes' ended `cannot_verify` on `EPERM` opening `~/.cache/node/corepack` while the gate itself was green; Rob, 2026-11-26, at the harvest of P31
- **D71 (worktree-links-workspace-modules)**: under `--worktree` each workspace package's own `node_modules` in the workspace is linked into the worktree beside the root's, and one that can't be is named in a warning before the seed gate runs (step 60), *because* storium's `examples/*` packages had none in a volley-made worktree, so its gate was red on the seed; Rob, 2026-11-26, at the harvest of P30
- **D72 (package-modules-mirrored)**: under `--worktree` a workspace package's `node_modules` is mirrored into the worktree as a real directory of per-entry links, a link to a workspace package re-pointed to that package in the worktree and `.bin` copied, and a seat's throwaway copy and the seed checkout carry it; a restart makes each mirror again, and volley's commits, the change report and the patch leave out only the mirrors volley made (step 61), amending D71 (worktree-links-workspace-modules), *because* storium's `examples/*/node_modules/storium` is a link to `../../..`, so a whole-directory link had the gate's example typecheck read the workspace's `storium` and not the build's, and the verifier's copy dropped the links altogether (run stop19-storium); Rob, 2026-11-26, at range 19's stop and the harvest of P33
- **D73 (gate-command-in-the-copy)**: a verifier's copy can run the gate's own command: its root `node_modules` is a real directory of links into the workspace's install, less the scratch entries, so a tool's temporary files land in the copy; its session and the harness's re-runs carry pnpm's install-check setting when the copy links an install; and its npm cache is inside the copy; the seat gains no path and no host (step 61), *because* in stop19-storium `pnpm check` died in the copy on an attempted install, a write to `node_modules/.vite-temp` and `npm pack`, while the gate was green; Rob, 2026-11-26, at the harvest of P34
- **D74 (builder-runs-pnpm)**: a sandboxed `claude_cli` builder reads the corepack cache and has its pnpm and npm user config pointed at nothing, as D70 (verifier-runs-pnpm) gives the verifier, and an unsandboxed builder's call is as it was (step 61), *because* stop19-storium's builder met the same `EPERM` on `~/.cache/node/corepack` and checked its work with direct binaries; Rob, 2026-11-26, at the harvest of P35
- **D75 (gate-item-from-the-gate)**: a `cannot_verify` whose command is exactly the run's gate (checkride as volley starts it, the `--check` command as written, or a package script whose whole body is one of those) takes the result of the gate the harness ran green that round, held as any pass is by D58 (pass-touches-build) and D38 (constraint-guards), and the verdict says so; a `pass` or a `fail` the seat claims is re-run as ever (step 61), *because* nine of storium's own tests need a fixed `/tmp` path or a Unix socket the verifier's sandbox refuses by design, so the item '`pnpm check` exits 0' ended `cannot_verify` in rounds whose gate the harness had run green (stop19b-storium), and the gate is the harness's own run (D8 (harness-tallies)); Rob, 2026-11-26, at the harvest of P36
- **D76 (worktree-root-install-mirrored)**: under `--worktree` the worktree's root `node_modules` is a real directory of links into the workspace's install, less the scratch entries, as D73 (gate-command-in-the-copy) makes a copy's, so a sandboxed builder's tools write their temporary files inside the build root (step 62), *because* in all three storium runs the builder could not load `vitest.config.ts`, vitest writing `node_modules/.vite-temp` through the link into the workspace's install, outside its sandbox; Rob, 2026-11-26, at range 19's stop, the rest of P36
- **D62 (hidden-test-asks-by-id)**: under `volley acp --verify always` each hidden test asks before it runs, on a card that names its item id and nothing of its command, path or files, a rejected one counts as a test that couldn't run, and nothing shown on a card reaches a seat, which step 52's test shows (step 52), *because* the prompt goes to the person in Zed, keyframes C12 (hidden-holdout) hides a test from seats and not from the person, and unasked it ran builder-written code on the host, which D11 (acp-asks) exists to stop; Rob, 2026-11-26, settling Q40 (hidden-test-ask); amends D60 (acp-tester-held)

- **D77 (reruns-held)**: under `--verify always` every re-run the harness makes of a verifier's command, the reproduction check and the seed re-run of D58 (pass-touches-build) alike, starts under the gate check's confinement with the state root out of reach (D56 (check-holds-no-hidden)), and under `volley acp` with the hidden copies' root of D61 (hidden-copies-own-root) denied too; whether a re-run asks again under acp, for a command the person already allowed once, is ruled at step 63's pause; a run without the flag re-runs nothing and is as today (step 63), *because* the re-runs in `src/verifier/reproduce.ts` start unasked with no confinement, on acp and off it, they run builder-written code, and the tail of what a confirmed failure's command printed goes into the next builder's prompt, so a build that prints a file under the state root carries a hidden test to the builder, which keyframes C12 (hidden-holdout) forbids; Rob, 2026-11-28, at the harvest of P39

## Constraints

- **C1 (keyframes-first)**: no step after 3 is built until step 1's diff is approved
- **C2 (baseline-holds)**: at every checkpoint a run with no new flag makes the model calls it makes today, and `test/integration/local_builder.test.ts` "leaves the claude_cli builder arm byte-for-byte unchanged" is green; from step 4 on, so is `test/integration/baseline_arm.test.ts`
- **C3 (gauntlet-house-rules)**: gauntlet code is plain Node ESM with no dependency and no package.json, and no path into the gauntlet appears in a seat's prompt, seed or environment
- **C4 (nothing-hidden-leaks)**: keyframes C12 (hidden-holdout) holds as written, holdout and a run's hidden tests alike, and of the hidden tests only the failed item's id reaches a seat
- **C5 (spend-rules)**: live runs use the subscription login or a local model; nothing calls OpenRouter until Rob names a dollar cap, and then only under it
- **C6 (keyframes-stand)**: keyframes C3 and C5 to C11 hold in every step; keyframes.md changes only in steps 1, 25 and 34 and by D3 (map-follows-code), each shown as a diff; Rob approved one more on 2026-11-26, shown as a diff at his review of the plan: the Intent's attention sentences, P5 (attention-is-scarce), D13 (caller-sets-the-threshold) and D14 (lessons-to-the-project), ahead of steps 54 and 55 that build them
- **C7 (questions-are-rob's)**: a step that meets an open question stops and asks; it does not build the lean
- **C8 (proofs-are-commands)**: every step's proof opens on a command, and the text after it says what the command shows

## Steps

1. [x] docs(keyframes): v4 intent and constraints, for approval
   - seam: `keyframes.md`
   - proof: `pnpm exec keyframes check --strict` passes; the Intent, P4, C1, C2, C4 and C12 read as the table above says and every held-by still resolves
   - model: opus (wording Rob will hold the project to)
2. [x] chore(deps): fascicle 0.19.1
   - seam: `package.json`, `pnpm-lock.yaml`
   - proof: `pnpm ls fascicle --depth 0 | grep -qE 'fascicle[ @]0\.19\.1'` passes; the bump landed behind a green gate with no change under `src/`
   - model: sonnet (a version bump behind the gate)
3. [x] chore(deps): checkride 0.25.0
   - seam: `package.json`, `pnpm-lock.yaml`, `checkride.config.json`
   - proof: `pnpm ls checkride --depth 0 | grep -qE 'checkride[ @]0\.25\.0'` passes; the gate ran green on 0.25.0 and the step's summary says whether `links` now skips `test/fixtures`
   - model: sonnet (a version bump behind the gate)
4. [x] feat(loop): `--critic none`, a builder gated by the check alone
   - seam: `src/config.ts`, `src/cli.ts`, `src/flow.ts`, `src/phases.ts`, `src/loop_state.ts`, `src/types.ts`, `README.md`, `test/integration/baseline_arm.test.ts`
   - like: `test/integration/happy_path.test.ts`
   - proof: `pnpm exec vitest run test/integration/baseline_arm.test.ts test/integration/local_builder.test.ts` passes; with `--critic none` no call carries a schema, a green check ends the run with exit 0, a red check's output reaches the next builder, and the `claude_cli` builder call is unchanged
   - model: opus (a topology change under keyframes C9)
5. [x] refactor(workspace): one throwaway build copy for every seat
   - seam: `src/build_copy.ts`, `src/holdout.ts`, `keyframes.md`, `test/unit/build_copy.test.ts`
   - proof: `pnpm exec vitest run test/unit/build_copy.test.ts test/integration/holdout.test.ts test/unit/holdout.test.ts` passes; `with_build_copy` gives a copy whose writes never reach the build and is gone afterwards, `run_in_copy` runs one command under a timeout, and the holdout behaves as before
   - model: sonnet (a lift with the holdout's tests as the net)
6. [x] feat(contract): the item schema, the keyframes form and the cap
   - seam: `src/contract/schema.ts`, `src/contract/index.ts`, `src/types.ts`, `keyframes.md`, `test/unit/contract_schema.test.ts`
   - proof: `pnpm exec vitest run test/unit/contract_schema.test.ts` passes; `- **S1 (slug)**: text` and C items parse to `{ id, kind, slug, text, source }` and print back the same, a caller's item keeps its text, a thirteenth item is refused by name, and an amendment records its reason
   - model: sonnet (a schema and a parser, specified by the proof)
7. [x] feat(contract): the contract seat reads the goal and the seed
   - seam: `src/contract/run.ts`, `src/contract/prompt.ts`, `src/contract/presets/contract.md`, `src/config.ts`, `src/cli.ts`, `src/types.ts`, `src/claude_cli_permissions.ts`, `test/unit/contract_prompt.test.ts`, `test/integration/contract_seat.test.ts`, `test/unit/claude_cli_permissions.test.ts`
   - like: `src/critic/run.ts`
   - proof: `pnpm exec vitest run test/unit/contract_prompt.test.ts test/integration/contract_seat.test.ts test/unit/claude_cli_permissions.test.ts` passes; the seat gets read-only tools on a checkout of the baseline, its prompt holds the goal and the caller's items and no path of the build, it returns schema-valid items, and it only fills gaps around items the caller gave
   - model: fable (the prompt decides whether items are observable outcomes)
8. [x] feat(verifier): the result schema and the reproduction check
   - seam: `src/verifier/schema.ts`, `src/verifier/reproduce.ts`, `src/verifier/index.ts`, `test/unit/verifier_schema.test.ts`, `test/unit/reproduce.test.ts`
   - proof: `pnpm exec vitest run test/unit/verifier_schema.test.ts test/unit/reproduce.test.ts` passes; a `pass` or `fail` with no command is invalid, a `fail` whose command reproduces in a clean copy is confirmed, one that doesn't is refuted, a refuted finding offered again is dropped without a re-run, and a `pass` whose command doesn't exit 0 in a clean copy becomes `cannot_verify` (D33 (pass-reproduced)); the rule is D27 (exit-code-reproduction)
   - model: opus (the rule every later number rests on)
9. [x] feat(verifier): the verifier seat, a shell in a throwaway copy
   - seam: `src/verifier/run.ts`, `src/verifier/prompt.ts`, `src/verifier/tools.ts`, `src/verifier/presets/verifier.md`, `src/config.ts`, `src/cli.ts`, `src/types.ts`, `src/claude_cli_permissions.ts`, `src/preflight.ts`, `test/unit/verifier_prompt.test.ts`, `test/integration/verifier_seat.test.ts`, `test/unit/config.test.ts`
   - like: `src/builder.ts`, `../gauntlet/volley-tasks/critics/prober.md`
   - proof: `pnpm exec vitest run test/unit/verifier_prompt.test.ts test/integration/verifier_seat.test.ts test/unit/config.test.ts` passes; the step opens with the live probe of D40 (sandbox-probe-first), then: the seat's working directory is a copy, a file it writes there is absent from the build afterwards, every item gets exactly one result, a finding beyond the contract needs a command, and a verifier off `claude_cli` is refused outside the sandbox; a `claude_cli` verifier is held as D28 (verifier-claude-sandbox) says
   - model: fable (a new seat with a shell: its prompt and its confinement)
10. [x] feat(verdict): the harness tally and the evidence archive
    - seam: `src/verdict.ts`, `src/iteration.ts`, `src/workspace.ts`, `src/types.ts`, `keyframes.md`, `test/unit/verdict.test.ts`
    - proof: `pnpm exec vitest run test/unit/verdict.test.ts` passes; item results plus the gate tally to `satisfied`, `satisfied_unverified` or `failed` with no model call, and the run folder holds `contract.md`, `verdict.json` and one evidence file per item, each written by rename, and each confirmed failure's evidence names the part that raised it and whether it was gone at the end (D47 (failure-source))
    - model: sonnet (pure functions and file writes)
11. [x] feat(cli): `volley verify`, the contract and verifier on a build
    - seam: `src/cli.ts`, `src/config.ts`, `src/orchestrator.ts`, `src/flow.ts`, `src/types.ts`, `src/exit_codes.ts`, `src/index.ts`, `src/render/renderer.ts`, `README.md`, `test/integration/verify.test.ts`, `test/integration/verify_cli.test.ts`
    - like: `test/integration/critique.test.ts`, `test/integration/critique_cli.test.ts`
    - proof: `pnpm exec vitest run test/integration/verify.test.ts test/integration/verify_cli.test.ts test/unit/exit_codes.test.ts` passes; `volley verify --workspace <dir> --baseline <rev> --prompt <goal>` calls the contract seat once and the verifier once and never a builder, `--contract <file>` skips the contract seat, builder and loop flags are refused by name with exit 5, a confirmed `fail` exits 2 and none exits 0, and `--json` puts the verdict on stdout alone
    - model: opus (stdout and the exit table under keyframes C5 and C6)
12. [x] feat(driver): stage 0 subjects from the banks
    - seam: `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/gauntlet-commits.md`
    - gauntlet: `driver/lib/s0_subjects.mjs`, `driver/lib/s0_config.mjs`, `driver/stage0.config.json`, `driver/test/s0_subjects.test.mjs`
    - like: `../gauntlet/driver/lib/vt_replay.mjs`
    - proof: `cd ../gauntlet/driver && node --test test/s0_subjects.test.mjs` passes; a bank entry, a replay subject and a mutant patch each become a build directory with its seed revision, its goal and a known-good or known-bad label taken from the holdout score on record, the known-good set includes the calibration builds of D34 (calibration-known-good), and an entry whose patch won't apply is listed as held
    - model: opus (three banks, each stored differently)
13. [x] feat(driver): stage 0 run and report over `volley verify`
    - seam: `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/gauntlet-commits.md`
    - gauntlet: `driver/lib/s0_run.mjs`, `driver/lib/s0_report.mjs`, `driver/cli.mjs`, `driver/support/stub_volley.mjs`, `driver/test/s0_run.test.mjs`, `driver/README.md`
    - like: `../gauntlet/driver/lib/vt_replay.mjs`
    - proof: `cd ../gauntlet/driver && node --test test/s0_run.test.mjs` passes; on the stub, each task's contract is written once and reused, each subject-by-arm pair gets one result file, a second launch skips finished pairs, a STOP file ends the run between pairs, the arms and caps are those of D35 (stage0-budget), and the report counts confirmed fails on known-bad and on known-good builds per arm and draws a fixed-seed sample of 40 results into a label sheet
    - model: opus (resumable process control)
22. [x] feat(tester): one test per contract item, from the contract and seed
    - seam: `src/tester/run.ts`, `src/tester/prompt.ts`, `src/tester/tools.ts`, `src/tester/presets/tester.md`, `src/tester/schema.ts`, `src/config.ts`, `src/types.ts`, `test/unit/tester_prompt.test.ts`, `test/integration/red_first.test.ts`
    - proof: `pnpm exec vitest run test/unit/tester_prompt.test.ts test/integration/red_first.test.ts test/integration/tester_seat.test.ts` passes; under `--verify always` the tester's prompt holds the contract and no builder output, each test it returns names one item and how to run it, an item it can't test is listed as untested, and with the flag off today's tester is unchanged
    - model: fable (the tester that pinned a defect in place is what this replaces)
23. [x] feat(tester): the seed check rejects a test that passes or can't run
    - seam: `src/tester/seed_check.ts`, `src/phases.ts`, `src/flow.ts`, `src/loop_state.ts`, `src/iteration.ts`, `test/integration/red_first.test.ts`
    - like: `src/phases.ts`
    - proof: `pnpm exec vitest run test/integration/red_first.test.ts` passes; each test runs alone on a copy of the seed, an S item's test that passes there is rejected as testing nothing new, a C item's test that passes there is kept as a visible guard marked never seen to fail (D38 (constraint-guards)), one that errors before it runs is rejected as unrunnable, both are archived with the reason, and only accepted tests reach the workspace
    - model: opus (a new phase in the flow)
24. [x] feat(tester): lock accepted tests and undo a builder's edit
    - seam: `src/changes.ts`, `src/phases.ts`, `src/iteration.ts`, `src/summary.ts`, `test/integration/test_lock.test.ts`
    - like: `test/integration/gate_edits.test.ts`
    - proof: `pnpm exec vitest run test/integration/test_lock.test.ts test/integration/gate_edits.test.ts` passes; accepted tests are hashed and copied into the run folder before the first build and nothing is committed in the workspace (D37 (no-caller-commits)), a build that edits or deletes one finds it restored from that copy before the check runs and the summary names the file, and a builder's edit to a gate file the tester did not write is still only reported
    - model: opus (the first code in volley that reverts a builder's write)
25. [x] feat(tester): the hidden share, run at verdict time
    - seam: `src/hidden_tests.ts`, `src/phases.ts`, `src/flow.ts`, `src/config.ts`, `src/cli.ts`, `src/builder.ts`, `src/engine.ts`, `src/types.ts`, `keyframes.md`, `README.md`, `test/integration/hidden_tests.test.ts`
    - like: `test/integration/holdout.test.ts`
    - proof: `pnpm exec vitest run test/integration/hidden_tests.test.ts test/integration/holdout.test.ts` passes and moves keyframes C12 (hidden-holdout)'s `review` held-by to this test; a third of accepted tests (`--hidden-share`, rounded as D44 (share-rounds-down) says) never enter the workspace, they run in a copy after the gate is green, a failing one puts only its item's id and text in the next builder's prompt, no call across the run holds a hidden test's path, body or output, the archive records at each green gate how many hidden tests passed of how many ran (D46 (first-green-hidden)), a failure a hidden test raised is marked with that source (D47 (failure-source)), a `claude_cli` builder is held as D42 (host-builder-sandboxed) says with the state root in `deny_read_paths`, and inside the container, or with a builder off `claude_cli` on the host, `--verify always` is refused by name with exit 5 until step 48 (D55 (landlock-in-container))
    - model: opus (a leak here voids every later number)
26. [x] feat(builder): flag a test that conflicts with the goal
    - seam: `src/builder.ts`, `src/phases.ts`, `src/loop_state.ts`, `src/types.ts`, `test/integration/test_conflict.test.ts`
    - proof: `pnpm exec vitest run test/integration/test_conflict.test.ts test/integration/local_builder.test.ts` passes; under `--verify always` the builder is told it may write `VOLLEY_TEST_CONFLICT.md` naming an item, the harness lifts the file into the archive and halts with the item named, and with the flag off the builder's system prompt is byte-for-byte today's
    - model: sonnet (a file convention and a halt)
27. [x] feat(loop): the full run under `--verify always`
    - seam: `src/flow.ts`, `src/phases.ts`, `src/orchestrator.ts`, `src/loop_state.ts`, `src/config.ts`, `src/cli.ts`, `src/types.ts`, `src/cost.ts`, `src/iteration.ts`, `src/diagram.ts`, `test/integration/full_run.test.ts`, `test/unit/flow_diagram.test.ts`
    - like: `test/integration/tester_seat.test.ts`
    - proof: `pnpm exec vitest run test/integration/full_run.test.ts test/unit/flow_diagram.test.ts test/integration/baseline_arm.test.ts` passes; `--verify always` runs contract, tests, build, check, hidden tests and verify in that order with a fresh session each and no critic, a critic preset beside it is a config error and the contract, tester, verifier and review seats take `--verify-provider`, `--verify-url` and `--verify-model`, each defaulting to the critic's value, with `--<seat>-model` on top (D39 (verify-seat-flags)), a confirmed `fail` reaches the next builder with its command and what it showed, `--verify never` is the default and today's run, `--verify auto` is refused per D23 (auto-unset), cost is counted per seat, and a resumed run keeps its contract, tests and refuted list
    - model: fable (the whole topology, under keyframes C9)
28. [x] feat(review): the read-only review seat, findings as leads
    - seam: `src/review/run.ts`, `src/review/prompt.ts`, `src/review/presets/review.md`, `src/review/schema.ts`, `src/config.ts`, `src/cli.ts`, `src/claude_cli_permissions.ts`, `src/types.ts`, `keyframes.md`, `test/unit/review_prompt.test.ts`, `test/integration/review_seat.test.ts`
    - like: `src/critic/run.ts`
    - proof: `pnpm exec vitest run test/unit/review_prompt.test.ts test/integration/review_seat.test.ts test/unit/claude_cli_permissions.test.ts` passes; the seat has no write tool and no shell, each lead carries a file and a line the change introduced, a lead on an untouched line is dropped, and no lead reaches the builder
    - model: opus (a prompt that has to stay quiet)
29. [x] feat(verifier): leads go to the verifier, the rest to a ledger
    - seam: `src/ledger.ts`, `src/verifier/prompt.ts`, `src/phases.ts`, `src/flow.ts`, `src/iteration.ts`, `src/summary.ts`, `test/integration/leads.test.ts`
    - proof: `pnpm exec vitest run test/integration/leads.test.ts` passes; the verifier's next pass is handed the open leads, a lead it turns into a reproduced `fail` blocks like any other and is marked as raised by a review lead (D47 (failure-source)), every other lead is written to the run's ledger and the summary, and a run whose only findings are ledger entries ends satisfied
    - model: opus (the policy that keeps review from sending work back)
30. [x] feat(loop): narrow rounds, a regression re-run with no model call
    - seam: `src/phases.ts`, `src/flow.ts`, `src/verifier/prompt.ts`, `src/verifier/reproduce.ts`, `src/loop_state.ts`, `test/integration/narrow_rounds.test.ts`
    - proof: `pnpm exec vitest run test/integration/narrow_rounds.test.ts` passes; from round 2 the harness re-runs every recorded command in a copy before any model call, a `pass` that now fails opens that item as a confirmed failure, and the verifier's prompt holds only the open failures and the fix's diff
    - model: opus (state carried between rounds)
31. [x] feat(loop): three rounds, one restart with a fresh builder, then stop
    - seam: `src/flow.ts`, `src/loop_state.ts`, `src/phases.ts`, `src/config.ts`, `src/cli.ts`, `src/worktree.ts`, `test/integration/round_cap.test.ts`
    - proof: `pnpm exec vitest run test/integration/round_cap.test.ts test/integration/resume.test.ts` passes; under `--worktree`, with a failure still confirmed after round 3, or the same failure in two consecutive rounds (D41 (repeat-restarts)), the worktree returns to the seed plus the locked tests, a builder that has seen no earlier feedback gets up to 3 more rounds with the contract and the recorded commands kept, the run then stops, a run with no worktree stops at round 3 with no restart (D37 (no-caller-commits)), `rules/flow-no-loops.yml` still passes, and a resume lands in the right half
    - model: fable (two loops composed in fascicle without a hand-written one)
32. [x] feat(verdict): the four statuses and their exit codes
    - seam: `src/verdict.ts`, `src/types.ts`, `src/loop_state.ts`, `src/exit_codes.ts`, `src/protocol/runciter_run.ts`, `src/index.ts`, `README.md`, `test/unit/exit_codes.test.ts`, `test/unit/verdict.test.ts`, `test/integration/full_run.test.ts`
    - proof: `pnpm exec vitest run test/unit/exit_codes.test.ts test/unit/verdict.test.ts test/integration/full_run.test.ts` passes; the tally gives `satisfied`, `satisfied_unverified`, `not_converged` or `needs_person` (the same failure again after the restart per D41 (repeat-restarts), a flagged test, or two items that contradict), each exits with the code D31 (status-exit-codes) gives it, every old status keeps its code, and the README's table lists them
    - model: opus (the exit table under keyframes C6)
33. [x] feat(render): the verdict in the summary, `--json` and on stderr
    - seam: `src/summary.ts`, `src/render/format.ts`, `src/render/renderer.ts`, `src/types.ts`, `test/unit/summary.test.ts`, `test/unit/renderer.test.ts`
    - proof: `pnpm exec vitest run test/unit/summary.test.ts test/unit/renderer.test.ts` passes; the summary lists every item with its result, the command and what it showed, the items that could not be checked, the refuted findings, the ledger and the hidden tests passed of those run at the first green gate (D46 (first-green-hidden)), `--json` carries the same, and stderr ends on one line per item
    - model: sonnet (formatting from a settled shape)
34. [x] refactor(cli): retire `--tester` and `--critic-prefilter`
    - seam: `src/cli.ts`, `src/config.ts`, `src/flow.ts`, `src/phases.ts`, `src/loop_state.ts`, `src/critic/run.ts`, `src/claude_cli_permissions.ts`, `keyframes.md`, `README.md`, `CHANGELOG.md`, `test/integration/tester_seat.test.ts`, `test/integration/critic_prefilter.test.ts`
    - proof: `pnpm check` passes; per D22 (retire-tester-prefilter), both flags are refused naming what replaced them, the ladders and `--lean-seats` behave as before, and the keyframes held-by lines that named the removed tests point at tests that exist, shown as a diff for approval
    - model: opus (removal across the flow and keyframes held-by lines)
38. [x] feat(protocol): runciter criteria in as items, the verdict out
    - seam: `src/protocol/runciter_run.ts`, `src/protocol/serve.ts`, `README.md`, `test/unit/protocol.test.ts`, `test/integration/protocol_cli.test.ts`, `test/fixtures/runciter_run_input.json`
    - proof: `pnpm exec vitest run test/unit/protocol.test.ts test/integration/protocol_cli.test.ts` passes; under `--verify always` each line of `task.criteria` becomes a caller item, `RunOutput.data` carries the verdict and its evidence, each new status maps to one of runciter's fail reasons, and without the flag the output is byte-for-byte today's
    - model: opus (a published protocol's shapes)
39. [x] feat(cli): `--items`, a caller's items from a file
    - seam: `src/cli.ts`, `src/config.ts`, `src/contract/schema.ts`, `src/contract/run.ts`, `README.md`, `test/integration/caller_items.test.ts`
    - proof: `pnpm exec vitest run test/integration/caller_items.test.ts test/unit/contract_schema.test.ts` passes; `--items <file>` takes a keyframes-form file (a `keyframes context` slice) or plain lines (a plumbbob step's `proof:` lines), each becomes an item with its text unchanged, the contract seat adds only what the goal still lacks, and `--json` returns a result per caller item in the caller's order
    - model: sonnet (a flag over an existing parser)
40. [x] feat(acp): the full run from Zed, the verdict as the turn's summary
    - seam: `src/acp.ts`, `src/acp_progress.ts`, `src/acp_tools.ts`, `src/config.ts`, `src/seatbelt.ts`, `src/landlock.ts`, `src/verifier/run.ts`, `README.md`, `test/integration/acp_turn.test.ts`
    - proof: `pnpm exec vitest run test/integration/acp_turn.test.ts test/integration/acp_cli.test.ts` passes; under `volley acp` with verify on, each new seat shows as its own round, a verifier command asks first as a builder's does, each approved builder, tester and verifier command runs with the state root out of reach per D59 (acp-full-run-held), the turn ends on the per-item verdict, and with verify off the turn is today's
    - model: opus (permissions under keyframes D11)
41. [x] feat(ledger): the real-use ledger and `volley ledger mark`
    - seam: `src/use_ledger.ts`, `src/cli.ts`, `src/orchestrator.ts`, `src/workspace.ts`, `src/index.ts`, `keyframes.md`, `README.md`, `test/integration/use_ledger.test.ts`
    - proof: `pnpm exec vitest run test/integration/use_ledger.test.ts` passes; every run under `--verify always` appends its run id, caller, contract, verdict and evidence paths to one ledger under the state root, `volley ledger mark <run-id> right|wrong` records Rob's label with a date, `volley ledger` prints the false-pass count over marked runs, and a marked run can't be marked again without `--force`
    - model: sonnet (an append-only file and two commands)
42. [x] docs(readme): v4 in the README and the CHANGELOG
    - seam: `README.md`, `CHANGELOG.md`, `package.json`
    - proof: `pnpm check` passes; the README's opening says what volley is after keyframes' new Intent, How it works covers the six parts, the four statuses and `volley verify`, each of the three callers has its section, the limits are stated, and the CHANGELOG says what changed and why; the version is left for D24 (version-at-last-stop)
    - model: opus (truthful docs, limits included)
46. [x] feat(driver): stage 0 pairs held by a ruling
    - seam: `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/gauntlet-commits.md`
    - gauntlet: `driver/lib/s0_run.mjs`, `driver/lib/s0_report.mjs`, `driver/stage0.config.json`, `driver/test/s0_run.test.mjs`
    - like: `../gauntlet/driver/lib/s0_run.mjs`
    - proof: `cd ../gauntlet/driver && node --test test/s0_run.test.mjs` passes; a config `holds` list, by arm and bank with the ruling's reason, marks pairs as held: `s0 run` skips them, the report counts them as holds and `--check` accepts them, and the shipped config holds the haiku arm and the rest of the V1 bank under D52 (stage0-trim)
    - model: sonnet (a filter and a count)
47. [x] feat(verifier): localhost and named LAN hosts under the macOS sandbox
    - seam: `src/engine.ts`, `src/verifier/run.ts`, `src/config.ts`, `src/cli.ts`, `src/types.ts`, `src/preflight.ts`, `README.md`, `test/unit/config.test.ts`, `test/integration/verifier_seat.test.ts`
    - like: `test/integration/verifier_seat.test.ts`
    - proof: `pnpm exec vitest run test/integration/verifier_seat.test.ts test/unit/config.test.ts` passes; on macOS a `claude_cli` verifier's sandbox sets `allow_local_binding` and on Linux it doesn't, its `network_allowlist` holds the seat URLs' hosts and each `--verifier-allow-host`, a host that is not a LAN address is refused by name with exit 5, a run's builder call is unchanged (C2 (baseline-holds)), the live probe of D40 (sandbox-probe-first) adds a command that binds a port and reaches it, and the README names what the setting opens (D53 (verifier-lan-only))
    - model: opus (the verifier's confinement, widened on purpose)
48. [x] feat(sandbox): the builder's shell under Landlock, the state root out of reach
    - seam: `src/landlock.ts`, `src/landlock_launch.py`, `src/builder/tools.ts`, `src/builder.ts`, `src/sandbox.ts`, `src/preflight.ts`, `src/config.ts`, `Dockerfile`, `README.md`, `test/unit/landlock.test.ts`, `test/integration/landlock.test.ts`
    - like: `scratch/spike-d30/landlock_probe.py`
    - proof: `pnpm exec vitest run test/unit/landlock.test.ts test/integration/landlock.test.ts` passes; the step opens with a live probe in the hardened container on the machine at hand, then: inside the container every builder shell command starts through a launcher that applies a Landlock read ruleset leaving out the state root, the state root is mounted at a path of its own, the hidden run's copy sits under it, a kernel without Landlock is refused at startup by name with exit 5 and nothing runs unconfined, `--verify always` is accepted inside the container, and a run without `--verify always` starts its shell as it does today (C2 (baseline-holds)); the rule is D55 (landlock-in-container)
    - model: opus (the contained builder's confinement)
49. [x] feat(check): the full run's gate check with the state root out of reach
    - seam: `src/check/checkride.ts`, `src/check/command.ts`, `src/phases.ts`, `src/landlock.ts`, `src/seatbelt.ts`, `src/config.ts`, `src/preflight.ts`, `README.md`, `test/unit/seatbelt.test.ts`, `test/integration/check_confined.test.ts`
    - like: `src/landlock.ts`
    - proof: `pnpm exec vitest run test/unit/seatbelt.test.ts test/integration/check_confined.test.ts` passes; the step opens with a live leak attempt, a check whose test prints a file under the state root, on the host and in the container, then: under `--verify always` that test can't read it on macOS (a `sandbox-exec` profile denying the state root) or on Linux (the Landlock launcher), the check otherwise runs as it does today, a host or kernel where neither holds is refused at startup by name with exit 5, and a run without `--verify always` runs its check as it does today (C2 (baseline-holds)); the rule is D56 (check-holds-no-hidden)
    - model: opus (the check's confinement, on two OSes)
50. [x] feat(sandbox): D55's fallback, the hidden tests held on the host and run in a second container
    - seam: `src/sandbox.ts`, `src/hidden_tests.ts`, `src/phases.ts`, `src/config.ts`, `src/landlock.ts`, `src/cli.ts`, `src/preflight.ts`, `Dockerfile`, `README.md`, `examples/all-local/README.md`, `test/integration/hidden_host.test.ts`
    - proof: `pnpm exec vitest run test/integration/hidden_host.test.ts` passes; the step opens with a design note at its pause naming how the host half and the builder's container hand off, then: on a Mac's Docker Desktop share a contained `--verify always` run is accepted, the builder's container holds no hidden test file, path or output at any point, each hidden test runs alone in a second hardened container over a copy of the build, only a failed item's id and text reach the next builder's prompt, a workspace on a native Linux mount keeps step 48's Landlock path, and a run without `--verify always` starts as it does today (C2 (baseline-holds)); the rule is D57 (fallback-on-a-mac)
    - model: opus (a new host-and-container boundary)
51. [x] feat(verifier): a pass counts only when its command fails on the seed
    - seam: `src/verifier/reproduce.ts`, `src/verifier/index.ts`, `src/verdict.ts`, `src/phases.ts`, `src/verifier/prompt.ts`, `README.md`, `test/integration/pass_on_seed.test.ts`
    - proof: `pnpm exec vitest run test/integration/pass_on_seed.test.ts` passes; the step opens at its pause with the mechanism shown on step50-live-3's evidence, then: a verifier `pass` whose command also passes on a copy of the seed is tallied as not verified and named so in the summary, `--json` and the evidence, a `pass` whose command fails on the seed counts as today, a C item's guard keeps D38 (constraint-guards)'s rule, the verifier's prompt says its command must exercise the build, and a run without `--verify always` is as today (C2 (baseline-holds)); the rule is D58 (pass-touches-build)
    - model: opus (what a verdict counts as evidence)
52. [x] fix(acp): the tester's tests asked for and held under acp
    - seam: `src/tester/seed_check.ts`, `src/hidden_tests.ts`, `src/build_copy.ts`, `src/phases.ts`, `src/flow.ts`, `src/orchestrator.ts`, `src/acp.ts`, `src/acp_tools.ts`, `README.md`, `test/integration/acp_turn.test.ts`
    - proof: `pnpm exec vitest run test/integration/acp_turn.test.ts test/integration/red_first.test.ts test/integration/hidden_tests.test.ts` passes; under `volley acp --verify always` each seed-check command asks in the editor when the builder's `run_command` would ask before it, a rejected one counts as a test that can't run, each approved one and each hidden test runs with the state root out of reach (shown by a test that lists the state root and is denied), a hidden test runs in a copy outside the state root that a builder's approved command is denied, it asks on a card naming its item id alone, no hidden test's command, path or files reach a card or a seat, and a run off acp starts both as today (C2 (baseline-holds)); the rules are D60 (acp-tester-held), D61 (hidden-copies-own-root) and D62 (hidden-test-asks-by-id)
    - model: opus (the tester's confinement under acp)
53. [ ] feat(verdict): a standing test the builder changed, re-run in its seed form
    - seam: `src/standing_tests.ts`, `src/phases.ts`, `src/verdict.ts`, `src/summary.ts`, `src/render/`, `README.md`, `test/integration/standing_tests.test.ts`
    - proof: `pnpm exec vitest run test/integration/standing_tests.test.ts` passes; the step opens at its pause with the mechanism shown on a build that weakens one assertion, then: under `--verify always`, when the builder changed a file that decides the gate and was on the seed, the harness re-runs the gate check with no model call on a throwaway copy of the build with those files put back as the seed had them, a check that is red there while the build's own is green is named in the summary, `--json` and the evidence with the files and the tail of the output, a green one records the edit as changing nothing the seed's tests saw, the status and exit code stay as they were (D64 (attention-reasons)), and a run without the flag is as today (C2 (baseline-holds)); the rule is D63 (standing-tests-in-seed-form)
    - model: opus (what the verdict says about a changed test)
54. [ ] feat(verdict): attention reasons in the verdict, the threshold left to the caller
    - seam: `src/attention.ts`, `src/verdict.ts`, `src/summary.ts`, `src/render/`, `src/protocol/runciter_run.ts`, `src/use_ledger.ts`, `src/cli.ts`, `README.md`, `test/integration/attention.test.ts`
    - proof: `pnpm exec vitest run test/integration/attention.test.ts` passes; under `--verify always` the summary, `--json`, the runciter `RunOutput` and stderr carry one entry per attention reason of D64 (attention-reasons)'s five kinds, each with its kind and its evidence (a file and line, an item id or a path), a run with none carries an empty list, no reason changes the status or the exit code (keyframes C6 (stable-exit-codes)), `volley ledger mark` takes whether a person looked and whether it was worth it, `volley ledger` prints for each kind how often a look was worth it, and a run without the flag is as today (C2 (baseline-holds))
    - model: opus (what a caller is told to look at)
55. [ ] feat(ledger): a lesson kept with a marked run, printed as a proposed item
    - seam: `src/use_ledger.ts`, `src/cli.ts`, `README.md`, `test/integration/use_ledger.test.ts`
    - proof: `pnpm exec vitest run test/integration/use_ledger.test.ts` passes; `volley ledger mark <run> wrong --lesson <text>` keeps the lesson with the run's mark, `volley ledger lessons` prints each unfiled lesson with its run, workspace and a proposed C or S item in keyframes form, `volley ledger lessons --filed <run>` drops one from that list, and nothing under the workspace is written; the rule is D66 (lessons-to-the-project)
    - model: sonnet (two commands over an append-only file)
56. [x] feat(loop): the gate checked on the seed before any seat is called
    - seam: `src/seed_gate.ts`, `src/phases.ts`, `src/flow.ts`, `src/iteration.ts`, `src/config.ts`, `src/types.ts`, `src/cli.ts`, `src/matrix.ts`, `README.md`, `CHANGELOG.md`, `test/integration/seed_gate.test.ts`, `test/integration/cli.test.ts`, `test/integration/acp_turn.test.ts`, `test/integration/full_run.test.ts`, `test/integration/round_cap.test.ts`, `test/integration/narrow_rounds.test.ts`, `test/integration/leads.test.ts`, `test/integration/pass_on_seed.test.ts`, `test/integration/use_ledger.test.ts`, `test/integration/caller_items.test.ts`, `test/integration/protocol_cli.test.ts`
    - proof: `pnpm exec vitest run test/integration/seed_gate.test.ts` passes; the step opens at its pause with the mechanism shown on real-items-1's workspace, then: under `--verify always` a gate that is red on the seed stops the run before any model call with exit 5, naming the failed checks and the archive of their output under the run's state directory, a green one goes on to the contract seat, `--seed-gate red-ok` goes on from a red one and says so on stderr, a run with `--check none`, a resumed run and a run without `--verify always` run no seed gate (C2 (baseline-holds)), and under acp the seed gate asks as the check does; the rule is D67 (seed-gate-first)
    - model: opus (what stops a run before it spends)
57. [x] feat(loop): a red seed whose failure hasn't changed stops for a person
    - seam: `src/seed_gate.ts`, `src/loop_state.ts`, `src/phases.ts`, `src/flow.ts`, `src/summary.ts`, `README.md`, `test/integration/seed_gate.test.ts`
    - proof: `pnpm exec vitest run test/integration/seed_gate.test.ts` passes; under `--seed-gate red-ok`, two rounds from the seed that each end on a failed check with exactly the seed's failed checks end the run `needs_person` with exit 9 and a line that says the gate was red before the build, a round that changes which checks fail keeps the run going, and a run whose seed gate was green is as today; the rule is D68 (red-seed-unchanged-stops)
    - model: opus (a stopping rule)
58. [x] feat(cli): a caller's line kept as a constraint
    - seam: `src/contract/index.ts`, `src/contract/schema.ts`, `src/protocol/runciter_run.ts`, `README.md`, `test/integration/caller_items.test.ts`, `test/unit/protocol.test.ts`
    - proof: `pnpm exec vitest run test/integration/caller_items.test.ts test/unit/protocol.test.ts` passes; a plain `--items` line and a runciter criteria line that open with `C:` come back as C items with the rest of the line as their text, word for word, in the caller's order beside the S items, a C item's pass that also passes on the seed counts as a guard and not as 'not verified', and a file with no such line reads as today; the rule is D69 (caller-constraint-lines)
    - model: sonnet (a line prefix and its tests)
59. [x] fix(verifier): pnpm through corepack in the verifier's sandbox
    - seam: `src/claude_cli_permissions.ts`, `src/verifier/run.ts`, `README.md`, `test/unit/claude_cli_permissions.test.ts`
    - proof: `pnpm exec vitest run test/unit/claude_cli_permissions.test.ts` passes; the step opens at its pause with `pnpm --version` run in a live verifier session before and after, then: a `claude_cli` verifier's sandbox lists the corepack cache among the paths it may read, the state root stays denied, and no other seat's permissions change; the rule is D70 (verifier-runs-pnpm)
    - model: opus (a seat's sandbox)
60. [x] fix(worktree): a workspace package's node_modules linked too
    - seam: `src/worktree.ts`, `README.md`, `test/integration/worktree.test.ts`
    - proof: `pnpm exec vitest run test/integration/worktree.test.ts` passes; under `--worktree` a workspace whose packages hold a `node_modules` of their own gets each one linked at the same path in the worktree, a package with none is left alone, a path that can't be linked is named in a warning, teardown removes the links and nothing they point at, and a workspace with only a root `node_modules` is linked as today; the rule is D71 (worktree-links-workspace-modules)
    - model: sonnet (more links by the rule the root's follows)
61. [x] fix(verify): the gate's own command runs in a seat's copy, and an item that names it takes the gate's result
    - seam: `src/worktree.ts`, `src/build_copy.ts`, `src/workspace.ts`, `src/changes.ts`, `src/phases.ts`, `src/verifier/run.ts`, `src/verifier/reproduce.ts`, `src/verifier/gate_command.ts`, `src/verdict.ts`, `src/engine.ts`, `src/claude_cli_permissions.ts`, `src/builder.ts`, `README.md`, `test/integration/worktree.test.ts`, `test/unit/build_copy.test.ts`, `test/unit/changes.test.ts`, `test/unit/reproduce.test.ts`, `test/unit/gate_command.test.ts`, `test/integration/verifier_seat.test.ts`, `test/integration/pass_on_seed.test.ts`, `test/unit/claude_cli_permissions.test.ts`, `test/unit/seat_engines.test.ts`, `test/unit/holdout.test.ts`, `test/integration/holdout.test.ts`, `test/integration/hidden_tests.test.ts`, `scratch/stop19/`, `scratch/stop19b/`
    - proof: `pnpm exec vitest run test/integration/worktree.test.ts test/unit/build_copy.test.ts test/unit/changes.test.ts test/unit/reproduce.test.ts test/unit/gate_command.test.ts test/integration/verifier_seat.test.ts test/integration/pass_on_seed.test.ts test/unit/claude_cli_permissions.test.ts test/unit/seat_engines.test.ts` passes; a package's `node_modules` is mirrored with a workspace-package link resolving inside the worktree, a copy and the seed checkout carry it, a restart makes it again, only volley's own mirrors are left out of commits and the change report, the verifier's session and re-runs carry the pnpm setting and an npm cache in the copy, a sandboxed builder reads the corepack cache, and a `cannot_verify` naming the gate takes the gate's result as a pass, a guard or not verified by the seed's gate; shown on the live run stop19c-storium, `satisfied` at 10 of 10; the rules are D72 (package-modules-mirrored), D73 (gate-command-in-the-copy), D74 (builder-runs-pnpm) and D75 (gate-item-from-the-gate)
    - model: opus (what a seat's sandbox reaches, and what counts as verified)
    - note: built at range 19's stop on 2026-11-26, at Rob's word, by a workflow of six agents with an adversarial review, then proven on three live storium runs; the work is in the tree and lands as one commit, its files overlapping
62. [x] fix(worktree): the root install a directory of links, so a sandboxed builder's tools write inside the build root
    - seam: `src/worktree.ts`, `src/build_copy.ts`, `src/workspace.ts`, `src/changes.ts`, `README.md`, `test/integration/worktree.test.ts`, `test/unit/worktree.test.ts`, `test/unit/build_copy.test.ts`, `test/unit/changes.test.ts`
    - proof: `pnpm exec vitest run test/integration/worktree.test.ts test/unit/worktree.test.ts test/unit/build_copy.test.ts test/unit/changes.test.ts` passes; under `--worktree` the worktree's root `node_modules` is a real directory with one link per entry of the workspace's install and none of `.vite`, `.vite-temp` or `.cache`, a write to `node_modules/.vite-temp` lands in the worktree and not in the workspace, the gate, the builder's shell and the seats still get the pnpm setting and the install's read path, a copy and the seed checkout are made from it as from a link, a restart makes it again, teardown removes nothing in the workspace, and volley's commits, the change report and the patch leave it out with an ignore rule and with none; the rule is D76 (worktree-root-install-mirrored)
    - model: opus (every reader of the root link changes with it)
63. [ ] fix(verifier): the harness's re-runs of a verifier's commands held as the check is
    - seam: `src/verifier/reproduce.ts`, `src/verifier/run.ts`, `src/phases.ts`, `src/acp_tools.ts`, `README.md`, `test/integration/reruns_held.test.ts`, `test/integration/acp_turn.test.ts`
    - proof: `pnpm exec vitest run test/integration/reruns_held.test.ts test/integration/pass_on_seed.test.ts test/integration/verifier_seat.test.ts test/integration/acp_turn.test.ts` passes; the step opens with a live leak attempt, a verifier command whose build prints a file under the state root, then: under `--verify always` the reproduction check's re-run and the seed re-run of that command can't read the state root (shown by the denied listing in the evidence), under `volley acp` neither can read the hidden copies' root, nothing of the state root is in the next builder's prompt, a re-run the sandbox didn't touch is tallied as it is today, and a run without `--verify always` is as today (C2 (baseline-holds)); the rule is D77 (reruns-held), and whether a re-run asks again under acp is shown both ways at the pause
    - model: opus (every harness re-run of builder-written code)

## Build order

63, 53, 54, 55

## Build ranges

Re-cut on 2026-11-24 by D54 (build-and-use): ranges 3, 4, 5 and 11 held only parked steps and are gone, and their text is in `research/specs/volley-benchmarks-later.md`. As first cut: the spec's five ranges are cut where a call falls inside one: range 1 is the keyframes diff, ranges 2 and 3 are the spec's range 1, ranges 4 and 5 its range 2, ranges 6 and 7 its range 3, range 8 its range 4 and range 9 its range 5. Ranges 4 and 5 are all in the gauntlet and need only step 4 from range 2, so `/plumbbob:run 4` can go before range 2 finishes.

1. `/plumbbob:build 1`, **stop:** at step 1's pause, approve the keyframes.md wording (the Intent, P4, C1, C2, C4, C12) before anything is built on it
   - model: opus
2. `/plumbbob:build 2-13`, **stop:** launch stage 0 from the gauntlet under D35 (stage0-budget) and let it finish; the run spends the subscription and takes about a day, so it is Rob's to start
   - model: fable
   - note: the spec's range 1, less its result. Steps 12 and 13 commit in the gauntlet
6. `/plumbbob:build 47,22-24`, **stop:** run the spike D30 (second-user-shell) and D42 (host-builder-sandboxed) wait on and rule on both, since step 25 can't be built until hidden tests have a place neither a contained nor a host builder can read
   - model: fable
   - note: the first half of the spec's range 3; step 47 joined it from range 4 on 2026-11-24, since a verifier must reach localhost to try a web product
7. `/plumbbob:build 25-26`, **stop:** run red-first tests on one real task and read what was rejected, locked and hidden, before the full run is built on it
   - model: opus
   - note: the spec names no stop after its range 3; this one is a review, and it can be merged into range 8 if Rob would rather
8. `/plumbbob:build 27,41,28-34`, **stop:** run `volley run --verify always` on a real task of Rob's, read the verdict and its evidence, and mark the run in the ledger before the three callers are built on it
   - model: fable
   - note: the spec's range 4, re-cut 2026-11-24 by D54 (build-and-use): the stage 2 steps are parked and the ledger comes right after the full run
9. `/plumbbob:build 38-40,42`, **stop:** review the three inputs and the ledger on one real run each, then rule on the version (D24 (version-at-last-stop)), the merge and the release
   - model: opus
   - note: the spec's range 5. Stage 4 starts here and has no end date
10. `/plumbbob:build 46-46`, **stop:** relaunch stage 0's sonnet arm on the V2 bank and the 51 mutants under D52 (stage0-trim) and let it finish; it spends the subscription, so it is Rob's to start
   - model: sonnet
   - note: added 2026-11-23 at range 2's stop; it runs before range 3
12. `/plumbbob:build 48`, **stop:** at step 48's pause, read the Landlock probe from the mac mini's Docker and rule on whether contained builders take hidden tests there, or the fallback of D55 (landlock-in-container) is built instead
   - model: opus
   - note: added 2026-11-24 by D55 (landlock-in-container); it runs after range 8 and before range 9
13. `/plumbbob:build 49`, **stop:** at step 49's pause, read the live leak attempt through the check on the host and in the container, and rule that the check holds no hidden test before the fallback builds on it
   - model: opus
   - note: added 2026-11-25 at the harvest of P13 by D56 (check-holds-no-hidden); it runs before range 9
14. `/plumbbob:build 50`, **stop:** at step 50's pause, review the host half's design and one contained full run with hidden tests on the mini, and rule it holds before the callers are built
   - model: opus
   - note: added 2026-11-25 at the harvest of P15 by D57 (fallback-on-a-mac); it runs after range 13 and before range 9
15. `/plumbbob:build 51`, **stop:** at step 51's pause, read the seed re-run on step50-live-3's evidence and rule that a pass must touch the build before the callers release the verdict
   - model: opus
   - note: added 2026-11-25 at the harvest of P20 by D58 (pass-touches-build); it runs after range 14 and before range 9
16. `/plumbbob:build 52`, **stop:** at step 52's pause, read the denied state-root listing from a seed-check test and a hidden test under acp, and rule the tester is held before the Zed real run of range 9's review
   - model: opus
   - note: added 2026-11-26 at range 9's stop and the harvest of P23 by D60 (acp-tester-held); re-cut the same day at Rob's review of the plan: it gates the Zed run alone, and the `--items` and runciter real runs of range 9's review go first, on Claude seats, without waiting on it
17. `/plumbbob:build 53`, **stop:** at step 53's pause, read the seed-form re-run on a build with a weakened assertion and on one with an honest test change, and rule on what the verdict says of each
   - model: opus
   - note: added 2026-11-26 at Rob's review of the plan by D63 (standing-tests-in-seed-form); it waits on no real run and no real run waits on it
18. `/plumbbob:build 54-55`, **stop:** read the attention reasons on the marked real runs, mark whether each look was worth it, and file one lesson into a project by hand
   - model: opus
   - note: added 2026-11-26 at Rob's review of the plan by D64 (attention-reasons) and D66 (lessons-to-the-project); it runs after the `--items` and runciter real runs are marked, so the reasons are read against runs a person has judged
19. `/plumbbob:build 56-60`, **stop:** run the `--items` task on storium again under `--worktree` with one `C:` line and `pnpm check` as an item, and read that the gate was checked on the seed, the constraint line is a guard and the verifier ran `pnpm`
   - model: opus
   - note: added 2026-11-26 at the harvest of P26, P27, P30, P31 and P32, the findings of the real runs real-items-1 and real-items-2; it runs first, ahead of range 16, since a Zed run would meet the same red seed
20. `/plumbbob:build 61-62`, **stop:** run the `--items` task on storium once more under `--worktree` and read that the builder ran `pnpm check` itself, with no temporary vitest config, and that the run still ends with C1 verified
   - model: opus
   - note: added 2026-11-26 at range 19's stop and the harvest of P33 to P36, the findings of the stop's own runs stop19-storium and stop19b-storium; it runs ahead of range 16, since every real run under `--worktree` meets them
21. `/plumbbob:build 63`, **stop:** at step 63's pause, read the denied state-root listing from a reproduction re-run and a seed re-run, and rule on whether a re-run asks again under acp, before the Zed real run of range 9's review is trusted on a build that tries to leak
   - model: opus
   - note: added 2026-11-28 at the harvest of P39 by D77 (reruns-held); it runs ahead of range 17

## Open questions

Q1 to Q7 are the spec's and Q8 to Q16 came out of research. Rob took every lean on 2026-11-22.

- **Q1 (review-seat)**: Is review a seat of its own, or a second instruction to the verifier?, *resolved:* 2026-11-22, its own seat, read-only and cheap, folded into the verifier if stage 2 shows it adds nothing; settled as D18 (review-own-seat)
  - *plain:* A separate read-only seat costs one more session per round and keeps "what running can't see" apart from the verifier's work. Folding it in saves the session and risks the verifier reading the diff before it runs anything. Step 28 builds whichever is chosen.
  - *lean:* Its own seat, read-only and cheap; fold it in if stage 2 shows it adds nothing.
- **Q2 (hidden-share)**: What share of the tests stays hidden?, *resolved:* 2026-11-22, a third; settled as D19 (hidden-third)
  - *plain:* Hidden tests stop a builder special-casing them, but hiding all of them lowered legitimate performance in one study. Step 25 takes the share as `--hidden-share`.
  - *lean:* A third.
- **Q3 (contract-cap)**: Is 12 items the right cap?, *resolved:* 2026-11-22, 12 to start, revisited with stage 4's ledger; settled as D20 (cap-twelve)
  - *plain:* A cap keeps a small goal from growing a large contract. The two acceptance sheets the finder-judge plan wrote had 16 and 18 items, so 12 will cut real goals short at least sometimes. Step 6 enforces it.
  - *lean:* Yes to start; revisit with stage 4's ledger.
- **Q4 (stage-2-cap)**: What is the OpenRouter dollar cap for stage 2?, *resolved:* 2026-11-22, Rob sets it at range 8's stop, after stage 0 and step 37 show the cost per verify pass; settled as D21 (cap-at-budget-stop)
  - *plain:* Stage 2 puts four seats on a paid model for up to 540 task-runs, and nothing in volley caps a whole stage today. Step 36 builds the cap and step 37 prices it.
  - *lean:* Rob sets it at range 8's stop, after stage 0 and step 37 show the cost per verify pass.
- **Q5 (old-seats)**: Do `--tester`, `--critic-prefilter`, the ladders and `--lean-seats` survive?, *resolved:* 2026-11-22, remove the tester and prefilter; keep the ladders and lean seats as they are; settled as D22 (retire-tester-prefilter)
  - *plain:* Parts 2 and 4 do what the tester and the prefilter were for. Removing them breaks keyframes held-by lines that name their tests, so step 34 carries its own keyframes diff.
  - *lean:* Remove the tester and prefilter; keep the ladders and lean seats as they are.
- **Q6 (auto-rule)**: What should `--verify auto` key on?, *resolved:* 2026-11-22, left unset until stage 2's data; `auto` is refused until then; settled as D23 (auto-unset)
  - *plain:* The verifier pays only where the builder doesn't one-shot, and nothing yet says how to tell beforehand. Step 27 accepts `always` and `never` and refuses `auto`.
  - *lean:* Leave it unset until stage 2's data.
- **Q7 (version)**: Is this volley 1.0 or a new major under 0.x?, *resolved:* 2026-11-22, Rob's call, at range 9's stop; settled as D24 (version-at-last-stop)
  - *plain:* It decides what step 42 writes in `package.json` and the CHANGELOG, and whether keyframes D12 (v0-no-promises) still holds.
  - *lean:* Rob's call, at range 9's stop.
- **Q8 (stage-h-labels)**: Does the stage H sheet count as half of stage 0's 40 labels?, *resolved:* 2026-11-22, no: all 40 labels come from the new verifier's results; settled as D25 (labels-from-verifier)
  - *plain:* The spec says it does, but its 20 rows are a judge's decisions on critic and prober findings, not results from the new verifier, and all 20 ratings are blank. Counting them would mix two mechanisms in one rate.
  - *lean:* No: all 40 come from the new verifier's results, and the stage H sheet stays with the finder-judge plan.
- **Q9 (baseline-arm)**: Is `--critic none` the plain single-builder run that keyframes C4 keeps?, *resolved:* 2026-11-22, yes: `--critic none` with one iteration is arm one, with more it is arm two; settled as D26 (critic-none-baseline)
  - *plain:* volley has no run without a critic today, so the baseline the spec's C4 names and the retry arm stage 1 calls "existing" both have to be built. Step 4 adds them, and steps 16 and 35 lean on them.
  - *lean:* Yes: `--critic none` with one iteration is arm one, with more it is arm two, and the C4 test plus a new one hold it.
- **Q10 (reproduction-rule)**: What makes a `fail` count as reproduced?, *resolved:* 2026-11-22, exit 0 means the item holds; a `fail` is confirmed by a non-zero exit twice in clean copies, and 126, 127 or a timeout refutes it; settled as D27 (exit-code-reproduction)
  - *plain:* The spec says the harness re-runs the command and never says what result confirms the failure. A loose rule lets a typo count as a defect, and a strict one drops real ones. Step 8 builds it and stage 0 measures it.
  - *lean:* The verifier writes each command to exit 0 when the item holds; a `fail` is confirmed when it exits non-zero twice in clean copies, and 126, 127 or a timeout refutes it.
- **Q11 (verifier-on-host)**: How is a `claude_cli` verifier's shell held on the host?, *resolved:* 2026-11-22, fascicle's `claude_code` sandbox, writes limited to the copy and no network, and a config error where it isn't available; settled as D28 (verifier-claude-sandbox)
  - *plain:* A `claude_cli` seat can't run in the container, so its Bash runs on Rob's machine in a copy with nothing stopping it leaving. The prober did exactly that (`pgrep`, `ls ~/.local/state/volley`). Step 9 builds the answer.
  - *lean:* fascicle's `sandbox: { kind: 'claude_code' }` with writes limited to the copy and no network, and a config error where that sandbox isn't available.
- **Q12 (default-flip)**: Does `volley run` default to the full run when it lands?, *resolved:* 2026-11-22, no: `never` stays the default through stage 2; settled as D29 (verify-opt-in)
  - *plain:* The spec says `--verify` defaults to `always`. That changes every existing caller's run before stage 2 has shown the full run is better, and it makes the critic loop the thing you opt into. Step 27 builds the default.
  - *lean:* No: `never` stays the default through stage 2, and the default flips with the adopt rule and Q7 (version).
- **Q13 (hidden-under-sandbox)**: Where do hidden tests live when the builder is contained?, *resolved:* 2026-11-22, the builder's shell runs as a second, unprivileged user with the state dir 0700 under volley's own, if the spike at range 6's stop shows it holds; settled as D30 (second-user-shell)
  - *plain:* volley runs inside the container with the builder, which is why `--holdout` is refused there. Stage 2's local builder must be contained, so hidden tests need a place its shell can't read. Step 25 waits on this.
  - *lean:* Run the builder's shell as a second, unprivileged user and keep the state dir 0700 under volley's own; the spike is whether that holds against `cat` and `find` from the builder.
- **Q14 (new-exit-codes)**: Which exit codes do the four statuses get?, *resolved:* 2026-11-22, `satisfied` and `satisfied_unverified` exit 0, `not_converged` exits 2, `needs_person` exits 9; settled as D31 (status-exit-codes)
  - *plain:* keyframes C6 keeps every existing code's meaning, and exit 2 already carries three statuses. Callers such as plumbbob and runciter branch on these. Step 32 builds them.
  - *lean:* `satisfied` and `satisfied_unverified` exit 0, `not_converged` exits 2, and `needs_person` gets a new code, 9.
- **Q15 (test-runner)**: Do red-first tests run through checkride or by their own command?, *resolved:* 2026-11-22, each test carries its own command and the harness runs it; checkride stays the gate; settled as D12 (tests-carry-commands)
  - *plain:* The spec names checkride as the runner for visible and hidden tests. A target workspace pins its own checkride, benchmark tasks are mostly not TypeScript, and per-test results need 0.15 or later. Steps 23 and 25 build on the answer.
  - *lean:* Each test carries its own command and the harness runs it; checkride stays the gate.
- **Q16 (equal-cost)**: What is "equal cost" when the builder is local and free?, *resolved:* 2026-11-22, match on sessions and wall-clock, with dollars reported beside; settled as D32 (equal-sessions)
  - *plain:* The retry arm is the fair control only if it gets the full run's budget. With a local builder the dollar cost is the other seats' alone, so a dollar match gives the retry arm nothing extra. Steps 16 and 35 set the caps.
  - *lean:* Match on sessions and wall-clock: the retry arm may run as many builder sessions as the full run used sessions of any seat on that task, under the same wall cap, with dollars reported beside.

Q17 to Q28 came out of the refine pass of 2026-11-22, and Rob took each lean one by one.

- **Q17 (pass-commands-checked)**: Does the harness re-run a `pass` command, or only a `fail`?, *resolved:* 2026-11-22, yes: each `pass` command runs once in a clean copy when recorded, and becomes `cannot_verify` if it doesn't exit 0; settled as D33 (pass-reproduced)
  - *plain:* "Satisfied" rests on `pass` results, and the plan checks only `fail`. An unchecked `pass` is a seat's word, which is the thing v4 exists to stop trusting, and step 30 later re-runs those same commands as a regression check, so a flaky one opens a false failure. Steps 8 and 30 build on the answer.
  - *lean:* Yes: each `pass` command runs once in a clean copy when it is recorded, and one that doesn't exit 0 there becomes `cannot_verify`.
- **Q18 (known-good-size)**: Are seven known-good builds enough for stage 0's second half?, *resolved:* 2026-11-22, no: the seat tournament's 491-of-491 calibration builds are added where they survive, and the finding states the known-good count; settled as D34 (calibration-known-good)
  - *plain:* The stop rule needs known-good builds to draw no confirmed `fail`, and D9 (stage0-known-good) has about seven against 152 known-bad. A verifier that falsely fails one build in five passes a seven-build check about one time in five. It is also the only test of D27 (exit-code-reproduction) against a command that fails on a correct build.
  - *lean:* Add the seat tournament's calibration builds that scored 491 of 491 (seven runs on record) wherever their trees or patches survive, and have the finding state the known-good count beside the rate.
- **Q19 (stage0-budget)**: What are stage 0's budget and stop rule, set before it starts?, *resolved:* 2026-11-22, every subject on sonnet, a fixed-seed 60 on haiku and on the local model, a 15-minute wall cap, a stop at the rate-limit guard; settled as D35 (stage0-budget)
  - *plain:* The spec requires both for every stage and gives stage 0 neither. D10 (stage0-arms) by 163 subjects is about 490 shell sessions, 58 of them on builds of volley itself, on a subscription with rate limits. Step 13 builds the caps and step 14 runs under them.
  - *lean:* Every subject on sonnet, a fixed-seed 60 on haiku and on the local model, a 15-minute wall cap per session, and a stop at the driver's rate-limit guard; about 285 sessions.
- **Q20 (long-runs)**: Who launches the runs that take a day or nights, steps 14 and 21?, *resolved:* 2026-11-22, Rob launches both; ranges 2 and 4 end at "launch it", and steps 14 and 21 are bare ranges that tabulate a finished run; settled as D36 (rob-launches-long-runs)
  - *plain:* Step 21 is two or three nights on the mac mini and step 14 about a day on the subscription. Both sit inside a range, so a build session would start them and wait, and the plan doesn't know whether that session is on the mini.
  - *lean:* Rob launches both. Ranges 2 and 3 end one step earlier, at "launch it", and steps 14 and 21 become bare ranges that tabulate a finished run and stop for the labels and the pick.
- **Q21 (caller-workspace)**: May the harness commit or reset in the caller's workspace?, *resolved:* 2026-11-22, no: tests are locked by hash against harness-held copies, and the restart runs only under `--worktree`; settled as D37 (no-caller-commits)
  - *plain:* Step 24 commits the accepted tests before the build, and step 31's restart returns the workspace to the seed. From plumbbob or Zed the workspace is Rob's own branch, where a volley commit collides with plumbbob's checkpoints and a reset can destroy work that isn't volley's.
  - *lean:* No: tests are locked by hash against copies the harness holds and restored from those, and the restart runs only under `--worktree`; without one the run ends not converged at round 3.
- **Q22 (constraint-tests)**: Is a test for a constraint item rejected because it passes on the seed?, *resolved:* 2026-11-22, no: only an S item's test must be red on the seed; a C item's passing test is kept as a visible guard; settled as D38 (constraint-guards)
  - *plain:* A constraint (C) item usually says something must keep working, so its test passes on the seed by design. The red-first rule would reject every such test, and no test would guard what the build must not break.
  - *lean:* No: only a scenario (S) item's test must be red on the seed. A C item's test that passes there is kept as a visible guard, marked as never seen to fail.
- **Q23 (critic-under-verify)**: Does a critic run under `--verify always`, and which flags set the new seats' provider?, *resolved:* 2026-11-22, no critic under `--verify always`, an explicit preset beside it is a config error, and the new seats take `--verify-provider`, `--verify-url` and `--verify-model`; settled as D39 (verify-seat-flags)
  - *plain:* The spec says no seat gives an overall opinion, yet D7 (seats-ride-critic) configures four seats through `--critic-provider`, and nothing says what an explicit `--critic reviewer` does beside `--verify always`. Steps 7, 9 and 27 build on it.
  - *lean:* No critic runs under `--verify always`, and an explicit preset beside it is a config error. The new seats take `--verify-provider`, `--verify-url` and `--verify-model`, each defaulting to the critic's value, with `--<seat>-model` on top; this amends D7.
- **Q24 (sandbox-probe)**: What if the `claude_code` sandbox isn't usable for the verifier here?, *resolved:* 2026-11-22, step 9 opens with a live probe, and stops and asks if it fails; never an unconfined shell; settled as D40 (sandbox-probe-first)
  - *plain:* D28 (verifier-claude-sandbox) rests on a fascicle feature volley has never run, and "no network" may also stop the verifier reaching a server it starts on localhost. Stage 0's Claude arms can't run without it.
  - *lean:* Step 9 opens with a live probe on the subscription: writes outside the copy refused, localhost reachable. If either fails the step stops and asks; it never falls back to an unconfined shell.
- **Q25 (repeat-failure)**: When the same item fails twice the same way, does the run stop or restart?, *resolved:* 2026-11-22, a repeat failure triggers the restart early, and the same failure after the restart is needs a person; settled as D41 (repeat-restarts)
  - *plain:* The spec ends a run as needs a person on a repeat failure, and also gives three rounds and then a restart. A repeat in rounds 1 and 2 would end the run before the restart could ever happen. Steps 31 and 32 build the rule.
  - *lean:* A repeat failure in consecutive rounds triggers the restart early. The same failure again after the restart is needs a person, and not converged is for a cap reached on failures that kept changing.
- **Q26 (hidden-on-host)**: What keeps a `claude_cli` builder on the host from reading the hidden tests?, *resolved:* 2026-11-22, the `claude_cli` builder runs in the `claude_code` sandbox with the state root unreadable under `--verify always`, if the spike at range 6's stop shows it holds; settled as D42 (host-builder-sandboxed)
  - *plain:* D30 (second-user-shell) covers the sandbox only. A `claude_cli` builder has `Read(/**)` and an open shell on the host, and the prober once listed `~/.local/state/volley` unprompted. Stage 3 and every plumbbob run use that builder.
  - *lean:* Under `--verify always` the `claude_cli` builder runs in the `claude_code` sandbox with the state root unreadable, tried in the same spike as D30 at range 4's stop; the baseline arm's call is untouched.
- **Q27 (gauntlet-landing)**: Is a SHA line in this repo the right record of a gauntlet step?, *resolved:* 2026-11-22, yes, keep D16; a revert also takes a `git revert` of the recorded SHA in the gauntlet; settled as D43 (keep-sha-record)
  - *plain:* Under D16 (cross-repo-record) twelve checkpoints here commit one line each, the gate here says nothing about the gauntlet beyond the step's proof, and `plumbbob revert` leaves the gauntlet commit standing.
  - *lean:* Yes, keep D16, since one plan across both repos was the ask. Reverting such a step also takes a `git revert` of the recorded SHA in the gauntlet, and the step's summary says so.
- **Q28 (share-rounding)**: How many tests are hidden when a third isn't a whole number?, *resolved:* 2026-11-22, round down, with at least one hidden once three or more are accepted, chosen by a recorded seed; settled as D44 (share-rounds-down)
  - *lean:* Round down, with at least one hidden once three or more are accepted, chosen by a seed recorded in the archive.

Q29 to Q31 came out of reading arXiv 2611.22299 in full on 2026-11-22 (`/plumbbob:refine`), and Rob took each lean one by one.

- **Q29 (answer-leaks)**: What keeps a benchmark task's answer out of the builder's reach?, *resolved:* 2026-11-22, one-commit seeds with no remotes or reflog, and a container that reaches only the stage's model endpoints; settled as D45 (no-answer-leaks)
  - *plain:* On repo benchmarks, agents read `git log`, reflogs and pull-request data to copy the real fix, which would make every stage 1 and 2 pass rate too high in all three arms. Nothing in steps 17 to 19 strips git history or limits the network today.
  - *lean:* Every adapter hands over a seed with one commit, no remotes and no reflog, and the runner's container reaches only the model endpoints the stage names. Step 18's adapter interface and step 19's adapters prove the first on a stub, and step 17's runner proves the second. A source whose tasks can't run without open network runs with it open, and the finding marks that source's numbers as exposed.
- **Q30 (hidden-gap)**: Does a run report hidden test results beside visible ones?, *resolved:* 2026-11-22, yes: the hidden pass count at each green gate is recorded, shown and analysed; settled as D46 (first-green-hidden)
  - *plain:* A build that passes the tests it saw and fails the ones it didn't is the sign of code shaped to the tests, and the hidden third gives that number on every run at no extra cost. The gate is the visible tests, so they are all green when the hidden ones run: the number that matters is how many hidden tests passed the first time the gate went green.
  - *lean:* Yes: step 25 records, each time the gate goes green, how many hidden tests passed of how many ran. Step 33 shows the first of those counts in the summary and `--json`, step 35's result file carries it, and step 20's analysis prints the first-green hidden pass rate per arm where a result has it.
- **Q31 (part-credit)**: If the full run wins, which part earned it?, *resolved:* 2026-11-22, no new arm: each confirmed failure records the part that raised it, and a part with no credit gets an arm in stage 3; settled as D47 (failure-source)
  - *plain:* Stage 2's three arms can show the full run beats a retry, and can't show whether the tests, the verifier or the review did it, so a part that adds only cost would stay. An arm per part would need far more than 540 task-runs to show a gap.
  - *lean:* No new arm: each confirmed failure records which part raised it (a hidden test, the verifier on a contract item, a verifier finding beyond the contract, or a review lead) and whether it was gone at the end. Step 10's evidence files carry the source, steps 25 and 29 set it, and step 20 prints fixed failures by source over arm-three runs. A part with no credit after stage 2 gets its own arm in stage 3.
- **Q32 (real-repo-bank)**: Does stage 0 get a real-repo half from SWE-rebench before range 6?, *resolved:* 2026-11-23, yes: about 50 SWE-rebench tasks, the developers' fix and up to three published agent patches each, labelled by the hidden tests, as steps 43 to 45 and a bare range 10 before range 6; settled as D48 (real-repo-bank)
  - *plain:* Every stage 0 build so far is Claude-made and Claude-graded on reckon and volley's own tasks, so it shows only that the mechanism runs, and the reckon mutants are one-line injections, not the mistakes agents make. SWE-rebench tasks carry maintainers' hidden tests, pre-built images, and published agent trajectories whose final patches are real known-good and known-bad builds.
  - *lean:* Yes: about 50 SWE-rebench tasks, each with the developers' fix as known-good and up to three agent patches from the published OpenHands trajectories, labelled by the task's hidden tests, with an agent patch counted known-good only when the full developer suite also passes. New steps 43 to 45, built in range 4 beside step 19's adapter and tabulated at a bare range 10 before range 6.
- **Q33 (fair-gate)**: How is a foreign repo given a checkride gate that stays fair?, *resolved:* 2026-11-23, checkride's language pack on the repo's own tools and existing tests, no struct, dead or dupes, accepted only when the seed and the developers' fix are green under it; step 43; settled as D49 (fair-gate)
  - *plain:* volley works through checkride, so a benchmark repo needs one, but a gate the project never passed turns the developers' own fix red and measures the gate, as the macOS TMPDIR did for V1. The task's hidden tests are its holdout and must never be in the gate.
  - *lean:* checkride's language pack running only the repo's own pinned tools and its existing test suite, no `struct`, `dead` or `dupes`, and the task's hidden tests left out. A generated config is accepted only when the seed and the developers' fix are both green under it apart from the hidden tests; a task whose config fails is dropped with the reason. This is new step 43, which step 19's SWE-rebench adapter uses.
- **Q34 (gate-share)**: Does stage 1 measure how much of a result is the checkride gate?, *resolved:* 2026-11-23, no new arm: arm two on the development split runs once on the bare tests and once on the calibrated gate, and the stage 1 finding reports the difference; settled as D50 (gate-share)
  - *plain:* If volley does well on foreign repos, part of that may be checkride's richer gate output rather than the verifier, and nothing in the plan separates the two.
  - *lean:* No new arm: on the development split only, arm two runs once on the bare repo tests and once on the calibrated checkride gate, and the stage 1 finding reports the difference beside the pick table.
- **Q35 (miss-split)**: Does stage 0's finding split each miss into coverage and accuracy?, *resolved:* 2026-11-23, yes: step 14 maps each known-bad build's failing holdout cases to the contract items, with no model call, and reports coverage and covered-item accuracy per arm; settled as D51 (miss-split)
  - *plain:* A known-bad build that passes can mean the contract never asked about its defect, or that the verifier judged an item wrongly, and these need different fixes. On V1 most misses look like the first: its holdout tests flag interactions (`--git`, `--worktree`, `--fail-on-gate-edit`) the goal states only as one rule.
  - *lean:* Yes: step 14 maps each known-bad build's failing holdout cases to the contract items that cover them, with no model call, and reports coverage and verifier accuracy on covered items as two numbers per arm. No seat sees the holdout for this, so keyframes C12 holds.
- **Q36 (stage0-remainder)**: Does stage 0's reckon and V1 run finish as D35 planned it?, *resolved:* 2026-11-23, finish the V2 bank and the 51 mutants on sonnet, hold the rest of the V1 bank and the haiku arm by this ruling, and run haiku on the real-repo bank; settled as D52 (stage0-trim)
  - *plain:* After 64 of 168 sonnet pairs, known-good builds draw no confirmed failure and the V1 bank draws almost none, which reads as a contract-coverage limit, not a verifier one. The rest is about 104 sonnet pairs and the haiku arm's 60.
  - *lean:* Finish the V2 bank (30) and the 51 mutants on sonnet, skip the rest of the V1 bank and the haiku arm, and record both as held by this ruling; haiku runs on the real-repo bank instead, if Q32 holds. This narrows D35 (stage0-budget), so it needs Rob's word.
- **Q37 (verifier-local-binding)**: Should a `claude_cli` verifier's sandbox let commands bind localhost?, *resolved:* 2026-11-23, yes, on macOS only, and its commands may reach named hosts on Rob's LAN (the mac mini's Ollama) and nowhere else; settled as D53 (verifier-lan-only)
  - *plain:* On macOS, fascicle's `claude_code` sandbox stops every command from binding a port, so a `claude_cli` verifier can't start a web product to try it, and fascicle 0.19.2 adds `allow_local_binding` for exactly that. Turning it on also lets the verifier's commands reach every other port on localhost, such as a local Ollama, while outbound hosts stay held. Stage 0's builds are all CLIs, so nothing has needed it; SWE-rebench's real repos may.
  - *lean:* Yes, on macOS only, as a new step in range 4 before the real-repo stage 0 run: the verifier's sandbox sets `allow_local_binding`, the D40 probe adds "a command can bind and reach a port", and the README names what the setting opens.
- **Q38 (hidden-in-container)**: With a second user ruled out by the spike, where do hidden tests live when the builder is contained?, *resolved:* 2026-11-24, behind Landlock, with a host half and a second container as the fallback, and `--verify always` refused in the container until that is built; settled as D55 (landlock-in-container)
  - *plain:* The spike showed volley can't start a shell as another user under the container's hardening, and that Landlock shuts a same-user shell out of the state root there. Step 25 refuses the flag in the container, and step 48 lifts the refusal.
  - *lean:* Landlock, with the host half as the fallback.
- **Q39 (hidden-copies-confined)**: Where does a hidden test's copy of the build live when the test runs under `check_confinement`?, *resolved:* 2026-11-26, a root of its own outside the state root that every other command is denied, and the full run refused under acp where that can't be held; settled as D61 (hidden-copies-own-root)
  - *plain:* The copies sit under the state root (`hidden_runs_root`), and `check_confinement` denies reading, writing and running anything under that root, so a hidden test held by it can't read its own working directory. Moving the copies out puts a hidden test's files where a builder's shell can reach them while the test runs, which is why they went under the root. Step 52 can't be built as D60 (acp-tester-held) words it until this is ruled.
  - *lean:* A copy root outside the state root that only the hidden run can read, named in the profile's deny list for every other command; or refuse `--verify always` under acp until that exists.
- **Q40 (hidden-test-ask)**: Under acp, does a hidden test ask before it runs?, *resolved:* 2026-11-26, yes, on a card naming the item id alone, with a test showing nothing on a card reaches a seat; settled as D62 (hidden-test-asks-by-id)
  - *plain:* D60 (acp-tester-held) runs hidden tests unasked because a prompt would show the command. The prompt goes to the person in Zed, and keyframes C12 (hidden-holdout) hides a test from seats, not from the person. Unasked, builder-written code runs on the host under a profile that denies the state root and nothing else, which D11 (acp-asks) exists to stop. What must be checked first is whether anything on an approval card can reach a later builder.
  - *lean:* Ask, on a card that names the item id alone, if nothing on a card reaches a seat.
- **Q41 (review-signal)**: What does volley emit so a caller can tell when a person should look, and who sets the threshold?, *resolved:* 2026-11-26, both tools: volley's verdict lists attention reasons from a small fixed set and sets no threshold, and the caller owns the rule, the screen and whether a run stops for one; settled as D64 (attention-reasons)
  - *plain:* Rob's aim, 2026-11-26: as autonomous as is reasonable, with a person's attention spent only where a change crosses a threshold, as Anthropic kept PR review for the shortcut its verifier passed. Today a review lead that no command reproduces goes to a ledger and never sends work back, so a design shortcut can end `satisfied` with nothing raised. A signal that fires on most runs is noise and gets ignored.
  - *lean:* Both tools. volley's verdict gains a list of attention reasons from a small fixed set, each one a fact the harness saw or a lead with a file and line: a standing test that fails in its seed form (step 53), an unreproduced review lead about scope or structure, an item at `cannot_verify`, a contract changed mid-run, a changed dependency manifest. volley sets no threshold and its status doesn't move. runciter and plumbbob own the rule and the screen. `volley ledger mark` records whether a person looked and whether it was worth it, so the set is tuned on real runs.
- **Q42 (seed-oracle)**: Beyond a standing test, how far does the seed serve as an oracle?, *resolved:* 2026-11-26, step 53 first, then a 'same as the seed' item kind tried by hand on one real behaviour-keeping task before any step is cut; settled as D65 (seed-oracle-by-hand-first)
  - *plain:* A C item's guard already passes on the seed and must still pass on the build (D38 (constraint-guards)), and a pass must fail on the seed (D58 (pass-touches-build)). Both compare exit codes. Anthropic compared outputs between the old system and the new, which catches a change no test names. That only fits a goal that keeps behaviour: a refactor, a port, a fix beside working code.
  - *lean:* Step 53 first. Then a third item kind, 'same as the seed': the contract seat names a command, the harness runs it on a copy of the seed and of the build and compares what each printed, and the item passes only when they match. Try it by hand on one real behaviour-keeping task before a step is cut.
- **Q43 (lessons-loop)**: Where does a lesson from one run live so the next run starts with it?, *resolved:* 2026-11-26, a lesson belongs to the project: volley keeps it with the run and prints it as a proposed item, and a person files it; settled as D66 (lessons-to-the-project)
  - *plain:* Every seat starts fresh (keyframes D2 (fresh-context)) and nothing carries between runs, so a mistake a person corrects once is made again. Anthropic turned review comments into rules, lints and tests that later agents read, and engineers approved each rule.
  - *lean:* A lesson belongs to the project, not to volley. `volley ledger mark <run> wrong --lesson <text>` keeps it with the run, and `volley ledger lessons` prints the unfiled ones as proposed items in keyframes form. A person files each one: a checkable lesson as a C or S item in the project's `keyframes.md`, which comes back through `--items` and `keyframes context`, and a habit as a line in its `AGENTS.md`, which a builder already reads. volley writes neither file.

## Verdicts

## Source

The spec as absorbed, `research/specs/volley-spec-v4.md` at ae656ce, with its headings set two
levels down so this file's own sections stay the only ones at their level.

### volley v4: a build step with a verdict you can trust

*Written 2026-11-22 on branch `reimagine`, as input for `/plumbbob:plan`. It replaces the
builder/critic design of `volley-spec-v3-reconciled.md`. Rob's word, 2026-11-22: every existing
constraint is on the table, the design works from evidence, there is no model preference ("only
volley outcome preference"), and OpenRouter is allowed again as a capped cheap-verifier seat.
Nothing here is built.*

*How to read the evidence. Eight research agents read sources on 2026-11-22. Their numbers came
through a fetch tool that summarises pages, so each figure below is summary-level: check it at
the source before quoting it anywhere else. The 2026 arXiv papers were not verified beyond what
the agents reported. Volley's own results are quoted from `research/`. Sources are listed at the
end by tag, as `[A1]`.*

#### Problem

volley's premise was that a builder with a shell plus a separate reviewer is enough for a build
pipeline. Its experiments did not confirm that, for two reasons.

- **The design left out what makes verification work.** The critic reads file paths and check
  output and can run nothing. Its criteria are three lines of prose. Its verdict is one holistic
  opinion. A lenient critic approved every failing build on V1; an adversarial one never approved,
  and about 7 in 10 of its required changes matched no holdout case
  (`research/loop-value-finding.md`, `research/detection-by-kind-plan.md`).
- **The experiments could not have settled it.** Two tasks had headroom, both volley's own
  features. Each loop arm had 3 to 6 runs. Builders, critics, holdouts and references were all
  Claude. No human labelled anything. No arm gave a plain retry the same budget.

#### What volley becomes

A black box for any build step. A goal with success criteria goes in, from a plumbbob step, a
runciter PRD or a plain prompt in Zed. Code comes out, with a verdict that says which criteria
were shown to hold, by what evidence, and which could not be checked.

The criteria may be broad. Many different solutions can satisfy the same goal, so the verdict
rests on what the build does when it is run, and never on how it is written.

#### What the evidence says

Each requirement in this spec traces to one of these.

| # | Finding | Evidence |
|---|---|---|
| E1 | A verifier that runs the software beats one that reads it | Anthropic's evaluator drives the app with Playwright [I1]. OpenAI: repo access plus execution gives "a stronger reviewer, catching more critical issues and raising fewer false alarms" [I4]. Factory has a black-box user-testing validator [I8]. Cognition names "running the app, clicking through flows" as its gap [I7]. On DevAI, agreement with humans rose from 65.0% to 90.4% as the judge gained tools to gather evidence [A9]. volley: the prober, a reviewer with a shell, got V1's leak repaired in 5 of 5 counted fixes; the read-only critics never did. |
| E2 | A reviewer's "no" is unreliable until it is executable | LLM reviewers rejected correct code 26% to 88% of the time, more when asked to explain and fix. Believing a rejection only when its proposed fix changed behaviour on tests cut that from 54.8% to 16.3% on HumanEval [A5]. Best precision on SWR-Bench was 16.9% [A10]. Greptile: 79% of review comments were nits, and an LLM's severity rating of its own output was "nearly random" [I10]. |
| E3 | Acceptance is fixed as checkable items before the build | Sprint contracts, 27 criteria for one sprint, each with a hard threshold [I1]. Factory's validation contract, written before features "so the plan can't bias it" [I8]. get-shit-done's `must_haves`, spec-kit's requirement ids, BMAD's Given/When/Then [O1]. DevAI's 365 requirements over 55 tasks [A9]. |
| E4 | Tests come from a separate context, are seen to fail, and are locked | An independent test writer raised test accuracy from 61.0% to 87.8% on HumanEval [A3]. Tests written after seeing code encode the code [A14]. A prompt rule got tests-first in 4 of 10 features; a hook got 9 of 10 [P4]. Agents edit tests or special-case them: GPT-5 cheated on 76% of one impossible variant; read-only tests stop edits but not special-casing; hidden tests stop nearly all of it [A7]. |
| E5 | Reviewers report, and a policy decides | Anthropic's Code Review "won't approve PRs" [I3]. Cursor removed its judge "to keep the system simple" [I5]. In superpowers, minor findings "never enter the loop" [O1]. "A reviewer that's asked to find problems will always find *something*" [I2]. |
| E6 | A second opinion on the same evidence adds little | Approval bias comes from sharing the author's conversation, and a fresh context removes it (AUROC 0.99 against 0.89) [A6]. Of 146 PRs reviewed by four AI tools, 93.4% of flagged locations were caught by exactly one [P3]. volley: the judge kept 86 and 81 of 94 real findings and dropped only 33 and 40 of 152 noise ones (`research/finder-judge-plan.md`). |
| E7 | The verifier pays only where the builder doesn't one-shot | Anthropic: the evaluator is "unnecessary overhead" inside the model's solo range and "continued to give real lift" at its edge; solo cost $9, the full harness $200 [I1]. HumanLayer: about 40% of tasks are one-shotted and skip the process [P7]. volley: every seat passed reckon 2 on its first build. |
| E8 | Repair works once the defect is real; long repair loops decay | volley: 24 of 28 blocked defects gone after one fix round. Most models lose 60% to 80% of debugging effectiveness within 2 to 3 attempts [A2]. Self-repair is marginal at equal budget [A1]. |
| E9 | The fair control is a retry at equal cost | Plain retry and escalation matched or beat Reflexion and LATS at a fraction of the cost [M4]. |

##### Evidence against, kept in view

- **Contracts can bloat and drift.** A small bug fix became 4 user stories with 16 acceptance
  criteria in a spec-driven tool [P9]. Criteria can't be fully fixed before outputs are seen
  [A12]. volley's own acceptance sheet was "level or worse" as a judge input and fully covered 6
  of 19 defect families.
- **A tester can pin a defect in place.** On V1, "No tester wrote a test that a defective build
  would fail" (`research/detection-by-kind-plan.md`).
- **Execution isn't free.** It added noise on easy items, down 9 points in one study [A11]. An
  agent hunting counterexamples had a 44% invalid rate, mostly from ambiguous intent [A15].
- **The prober didn't carry over.** It helped on V1 and not on V2 (6 builds).
- **Hidden tests fail both ways.** Of 138 audited SWE-bench Verified tasks, 35.5% had tests too
  narrow and 18.8% too wide [M9].
- **No one has an oracle for maintainability.** About half of 296 test-passing AI PRs would not
  be merged by maintainers [M10]. Each loop iteration tends to add defensive code [P8].
- **StrongDM's hidden-scenario factory publishes no measurements** [I9].

#### The run

One run has six parts. Only the builder is the seat volley has today.

##### 1. Contract

A fresh session reads the goal and the seed workspace, and no implementation. It writes a short
list of items in keyframes form: scenarios (S) and constraints (C), each an outcome someone could
observe by running something. [E3]

- **Items the caller already has pass through.** A plumbbob step's `proof:` lines, a runciter
  PRD's acceptance criteria and a `keyframes.md` slice from `keyframes context` become items as
  they are. The session only fills gaps.
- **A cap on size.** At most 12 items by default, so a small goal doesn't grow a large contract.
- **Amendable, on the record.** An item can be changed during a run only through the routes in
  part 6, and each change is written to the run archive with its reason.

##### 2. Tests, red first

A second fresh session, which sees the contract and the seed and no builder output, writes
executable tests for the items it can. [E4]

- **Seen to fail.** The harness runs each test on the seed. A test that already passes is
  rejected, since it tests nothing new. A test that can't run is rejected.
- **Locked.** Accepted tests are committed before the builder starts. A builder edit to one is
  undone by the harness and recorded, using today's gate-edit detection.
- **Some stay hidden.** A share of the tests, a third by default, is kept out of the builder's
  workspace. The harness runs them at verdict time. When one fails, the builder is told which
  contract item failed and never sees the test.
- **A way out for a bad test.** The builder can flag "this test conflicts with the goal" instead
  of working around it. That goes to part 6 as a contract question. [A7]

##### 3. Build

The builder as it is today: a fresh session per round, a shell, the goal, the contract, the
visible tests, and after round 1 the confirmed failures from part 4. The gate is checkride plus
the visible tests.

##### 4. Verify

A fresh session in a throwaway copy of the build, with a shell. It builds and runs the product
and tries each contract item. [E1]

- **One result per item:** `pass`, `fail` or `cannot_verify`.
- **Every result carries a command.** A `pass` or `fail` names the command it ran and what it
  saw.
- **The harness checks each `fail` itself.** It re-runs the command in a clean copy. A `fail`
  whose command doesn't reproduce is dropped and logged as refuted, and can't come back in a later
  round. [E2]
- **It may add findings beyond the contract,** on the same terms: a reproducing command, or
  nothing.
- **Nothing it writes survives.** The copy is thrown away. Only the harness writes to the run.

##### 5. Review

A read-only pass over the diff, for what running can't see: an unrequested feature, an
out-of-scope file, a constraint broken in structure. [E5]

- **Its findings are leads.** Each goes to the verifier's next pass to be reproduced. A
  reproduced lead blocks. Any other lead goes to a ledger that is reported with the run and never
  sends work back. [E6]
- **Scope.** Only what the change introduced, each with a file and line.

##### 6. Verdict

No seat gives an overall opinion. The harness tallies. [E5]

- **Satisfied:** the gate is green, every hidden test passes, no item is `fail`, and no confirmed
  finding is open.
- **Satisfied, with unverified items:** as above, with one or more items at `cannot_verify`. The
  run reports them and does not refuse the build. [P2 (report-not-refuse)]
- **Not converged:** the round cap was reached with a confirmed failure still open.
- **Needs a person:** the same item failed twice with the same reproduction, or a test was
  flagged as conflicting with the goal, or two items contradict. The run stops and says which.

Rounds after the first are narrow. The harness re-runs every recorded command with no model
call, as a regression check. The verifier looks only at the open failures and the fix. The
default cap is 3 rounds, then one restart with a fresh builder, then stop. [E8]

##### When the verifier runs

`--verify always | auto | never`, default `always` until the experiment says what `auto` should
key on. Parts 1, 2 and the hidden tests always run, since they cost little. [E7]

#### The constraints, looked at again

Not edits to `keyframes.md`: proposals for Rob, to apply when the plan is accepted.

| Item | Proposal | Why |
|---|---|---|
| Intent | Rewrite: "a build step that turns a goal into code and an evidence-backed verdict" | Today's text says a research harness for local models above all |
| P1, P2, P3 | Keep | Nothing found bears on them; P2 and P3 are used above |
| P4 (local-first-class) | Replace with "no seat is tied to a model: any seat runs on any provider volley supports" | Rob's word: no model preference |
| C1 (read-only-critic) | Replace with **C1 (only-the-builder-changes-the-build)**: the contract, tester, verifier and review seats work in throwaway copies or on harness-owned files | E1 |
| C2 (contained-builder) | Keep, and extend to the verifier: a seat that runs builder-written code off `claude_cli` runs only in the sandbox | Same reason as today |
| C3 (no-keys-in-children) | Keep | More seats now run builder-written code |
| C4 (claude-arm-unchanged) | Replace with **C4 (baseline-arm-stays)**: a plain single-builder run with no other seat stays available and unchanged while the experiment runs | The control arm needs it; the old wording forbids this rework |
| C5 to C11 | Keep | No evidence bears on them. C6 gains exit codes for the new statuses; the old ones keep their meaning |
| C12 (hidden-holdout) | Keep for the measuring holdout. Add **C13 (hidden-tests-gate)**: a run's own hidden tests gate the verdict, and the builder learns only which item failed | E4 |
| D2 (fresh sessions) | Keep | E6 |

#### Proof

Two measures decide whether v4 is worth having, in this order.

1. **Trust.** When volley says "satisfied", how often is the build right by a grader volley never
   saw? This is the false-pass rate, and it is what "usable without review" means.
2. **Yield.** How many more tasks end right than with a retry at equal cost?

Cost per task is reported beside both, never alone.

##### Rules for every stage

- **The grader is not Claude's.** Tasks come with tests written upstream or by people. [M1]
- **Three arms on the same tasks:** a single builder; a builder retried on gate output up to the
  same spend; the full run. [E9]
- **Paired analysis.** Per-task means, the difference between arms with a bootstrap 95% interval
  over tasks. An interval that spans zero is reported as "inconclusive". [M2]
- **No tuning on scored tasks.** Prompts are tuned on a development split and scored on the rest.
- **A budget and a stop rule per stage,** set before it starts.
- **Transcripts are read.** 30 per stage, sorted into failure kinds, before any number is quoted.
  [M3]

##### Stage 0: does the verifier work at all? About a day, near zero cost

Build parts 1 and 4 only. Run them over builds already on disk: the 88 V1 and V2 builds, the 17
replay changes and reckon 2's 51 one-line mutants.

- **Measured:** how many known-bad builds get a confirmed `fail`, and how many known-good builds
  get none.
- **Rob labels 40 results** by hand, real or not. The stage H sheet of 20 is the first half.
- **Stop rule:** if confirmed failures aren't mostly real by Rob's labels, or known-bad builds
  mostly pass, stop and rethink before building parts 2, 5 and 6.

These builds are Claude-made and Claude-graded, so this stage shows only that the mechanism runs.

##### Stage 1: pick the tasks. Two or three nights on the mac mini, no Claude spend

Arms one and two exist today, so this needs no new volley code. Try three sources, 5 tasks each,
with a local builder:

| Source | Why | Known risk |
|---|---|---|
| Terminal-Bench 2 through Harbor [M7] | Apache-2.0, local Docker, runs arbitrary agent CLIs, 89 tasks with human-written solutions and tests | Frontier models are near the ceiling, so it suits local builders only |
| SWE-rebench, latest window [M6] | 111 fresh tasks; top 64.5%, Claude Code 60.4%, Qwen3.6-27B 31.2%, so both ends sit in range | No run-your-own-agent instructions found; repo images are heavy |
| NL2Repo-Bench [M8] | Closest to build-from-a-goal: 104 libraries from a spec, graded by upstream tests; 40.2% best at publication | Licence not checked; local models may score near zero |

- **Measured:** minutes per task-run, setup failures, and the single-builder pass rate.
- **Pick rule:** the source where the single builder lands between 30% and 70%, with the lowest
  wall-clock. If none lands in range, change the builder model before changing the source.

##### Stage 2: the comparison, unattended on the mac mini

- **Size:** 60 tasks, 3 arms, 3 runs each: 540 task-runs. By my estimate, not a sourced figure,
  this can show a paired gap of about 12 points or more; a smaller gap will read as inconclusive.
- **Seats:** a local builder on Ollama. The contract, tester, verifier and review seats on the
  cheapest model that passed stage 0, through OpenRouter under a hard dollar cap for the stage,
  or local where it passed.
- **Runner:** resumable, one task at a time, a fresh container per run, the same limits in every
  arm, and a stop when the cap is reached. It lives in the gauntlet, not in volley.
- **Adopt rule:** the full run beats the equal-cost retry on yield with an interval above zero,
  and its false-pass rate is below the retry's.
- **If inconclusive:** add 40 tasks once. If still inconclusive, report that.

##### Stage 3: does it hold on a strong builder? Small, on the subscription

30 tasks from stage 2 that a Claude builder doesn't one-shot, the same three arms, 2 runs each:
180 sessions, spread over nights. This is a confirmation, too small to rank anything.

##### Stage 4: real use, with no end date

Every real volley run from plumbbob, runciter or Zed writes its contract, verdict and evidence
to a ledger. Rob marks each "right" or "wrong" when he uses the result. This is the only
human-labelled set from real work, and it grows at no extra cost. [M3]

##### What stops

- Decision rules on fewer than 50 task pairs.
- Holdouts written by Claude as the only grader.
- Case-by-case study of one task's holdout as a headline.
- Comparing single runs.

#### How it fits the other tools

| Tool | Role |
|---|---|
| fascicle | Composes the run: the six parts as steps, the round loop, cost |
| checkride | The deterministic gate, and the runner for visible and hidden tests |
| keyframes | The contract's item format; `keyframes context` supplies a project's standing constraints as items |
| storyboard | Drafts a contract by interview, when a person wants a say before the build |
| plumbbob | Calls volley for a step; `proof:` lines become items; the verdict comes back as the step's proof |
| runciter | Calls volley through `runciter.run/1`; the PRD's criteria become items |
| gauntlet | Holds the experiment runner, the benchmark adapters and the banks of builds |

#### Suggested build order

Each range ends at a stop for Rob.

1. **Verifier and contract** (parts 1 and 4, the verdict schema, the reproduction check). Stop:
   stage 0's result and its stop rule.
2. **Experiment runner and one benchmark adapter**, in the gauntlet, alongside range 1. Stop:
   stage 1's pick.
3. **Tests red first** (part 2: the seed check, the lock, the hidden share).
4. **Review as leads, the ledger, narrow rounds, the cap and the four statuses** (parts 5 and 6).
   Stop: stage 2's budget, set by Rob, before it runs.
5. **Inputs from plumbbob, runciter and Zed**, and the real-use ledger.

#### Not in this spec

- Mutation testing of the tester's tests. Meta's results are strong [A13], and it is the next
  thing to try if stage 2 shows weak tests.
- A browser-driving verifier. The verifier has a shell; Playwright is a later tool for it.
- Property-based test generation.
- Ensembles, best-of-N builders, lanes and `volley optimize`.
- Any measure of maintainability.

#### Open questions

| Id | Question | Lean |
|---|---|---|
| Q1 (review-seat) | Is review a seat of its own, or a second instruction to the verifier? | Its own, read-only and cheap; fold it in if stage 2 shows it adds nothing |
| Q2 (hidden-share) | What share of tests stays hidden? | A third; hiding all of them lowered legitimate performance in one study [A7] |
| Q3 (contract-cap) | Is 12 items the right cap? | Yes to start; revisit with stage 4's ledger |
| Q4 (stage-2-cap) | What is the OpenRouter dollar cap for stage 2? | Rob sets it after stage 0 shows the cost per verify pass |
| Q5 (old-seats) | Do `--tester`, `--critic-prefilter`, the ladders and `--lean-seats` survive? | Remove the tester and prefilter, which parts 2 and 4 replace; keep the ladders and lean seats as they are |
| Q6 (auto-rule) | What should `--verify auto` key on? | Leave unset until stage 2's data |
| Q7 (version) | Is this volley 1.0 or a new major under 0.x? | Rob's call |

#### Sources

Tags: A academic, I industry, O open-source code, P practitioner, M methodology.

- **[A1]** Is Self-Repair a Silver Bullet for Code Generation? https://arxiv.org/abs/2306.09896
- **[A2]** The Debugging Decay Index. https://arxiv.org/abs/2506.18403
- **[A3]** AgentCoder. https://arxiv.org/abs/2312.13010
- **[A5]** Are LLMs Reliable Code Reviewers? Systematic Overcorrection.
  https://arxiv.org/abs/2603.00539 and https://arxiv.org/abs/2508.12358
- **[A6]** Self-Attribution Bias: When AI Monitors Go Easy on Themselves.
  https://arxiv.org/abs/2603.04582
- **[A7]** ImpossibleBench. https://arxiv.org/abs/2510.20270
- **[A9]** Agent-as-a-Judge (DevAI). https://arxiv.org/abs/2410.10934
- **[A10]** SWR-Bench. https://arxiv.org/abs/2509.01494
- **[A11]** Can External Validation Tools Improve Annotation Quality for LLM-as-a-Judge?
  https://arxiv.org/abs/2507.17015
- **[A12]** Who Validates the Validators? (criteria drift). https://arxiv.org/abs/2404.12272
- **[A13]** Mutation-Guided LLM-based Test Generation at Meta (ACH).
  https://arxiv.org/abs/2501.12862
- **[A14]** LLM test oracles capture the implementation. https://arxiv.org/abs/2410.21136
- **[A15]** Agentic property-based testing. https://arxiv.org/abs/2510.09907
- **[I1]** Anthropic, Harness design for long-running application development.
  https://www.anthropic.com/engineering/harness-design-long-running-apps
- **[I2]** Claude Code best practices. https://code.claude.com/docs/en/best-practices.md
- **[I3]** Anthropic, Code Review. https://claude.com/blog/code-review
- **[I4]** OpenAI, Verifying code at scale.
  https://openai.com/safety-alignment/scaling-code-verification/
- **[I5]** Cursor, Scaling agents. https://cursor.com/blog/scaling-agents
- **[I7]** Cognition, Closing the agent loop.
  https://cognition.com/blog/closing-the-agent-loop-devin-autofixes-review-comments
- **[I8]** Factory, Missions architecture. https://factory.com/news/missions-architecture
- **[I9]** StrongDM software factory. https://factory.strongdm.ai/ and
  https://simonwillison.net/2026/Feb/7/software-factory/
- **[I10]** Greptile, Make LLMs shut up. https://greptile.com/blog/make-llms-shut-up
- **[O1]** Source read on 2026-11-22: obra/superpowers, bmad-code-org/BMAD-METHOD,
  anthropics/claude-plugins-official, openai/codex, gsd-build/get-shit-done, github/spec-kit,
  gastownhall/gastown.
- **[P3]** Addy Osmani, Agentic Code Review. https://addyosmani.com/blog/agentic-code-review/
- **[P4]** Ken Imoto, on a TDD hook.
  https://dev.to/kenimo49/i-told-claude-code-to-do-tdd-it-wrote-the-test-after-the-code-6-out-of-10-times-31kd
- **[P7]** HumanLayer, Why Software Factories Fail.
  https://github.com/humanlayer/advanced-context-engineering-for-coding-agents/blob/main/wsff.md
- **[P8]** Armin Ronacher, The Coming Loop. https://lucumr.pocoo.org/2026/6/23/the-coming-loop/
- **[P9]** Birgitta Böckeler, Understanding Spec-Driven-Development.
  https://www.martinfowler.com/articles/exploring-gen-ai/sdd-3-tools.html
- **[M1]** NL2Repo-Bench, SWE-bench Pro and Terminal-Bench 2 task construction.
  https://arxiv.org/abs/2512.12730, https://arxiv.org/abs/2509.16941,
  https://arxiv.org/abs/2601.11868
- **[M2]** Anthropic, Adding error bars to evals.
  https://www.anthropic.com/research/statistical-approach-to-model-evals
- **[M3]** Anthropic, Demystifying evals for AI agents.
  https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents and Hamel Husain's
  evals FAQ, https://hamel.dev/blog/posts/evals-faq/
- **[M4]** AI Agents That Matter. https://arxiv.org/abs/2407.01502
- **[M6]** SWE-rebench. https://swe-rebench.com/
- **[M7]** Harbor. https://github.com/harbor-framework/harbor
- **[M8]** NL2Repo-Bench. https://arxiv.org/abs/2512.12730
- **[M9]** OpenAI, Why we no longer evaluate SWE-bench Verified.
  https://openai.com/index/why-we-no-longer-evaluate-swe-bench-verified/
- **[M10]** METR, Many SWE-bench-passing PRs would not be merged into main.
  https://metr.org/notes/2026-03-10-many-swe-bench-passing-prs-would-not-be-merged-into-main/
