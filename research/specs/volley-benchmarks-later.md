# volley: benchmarks and calibration, for later

*Parked 2026-11-24 from the v4 plan (`.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/intent.md`), on branch `reimagine`.*

## Why this is parked

The v4 plan put proof ahead of building. It had three stages of headless measurement, each one a gate before the next set of features: stage 0 (`volley verify` over banks of old builds), stage 1 (three benchmark sources with a local builder), and stage 2 (three arms over 540 task-runs, with an adopt rule). On 2026-11-24 Rob closed stage 0 on what had run and set the rest aside. Stage 0 had taken a day, and it stopped halfway when the driver's rate-limit guard tripped on a warning. Volley needs to be a working tool that does real work first. Its data will come from real use, through the real-use ledger (plan step 41).

Rob still wants volley tested against real repos and benchmarks. Everything below is kept so that work can be picked up again: the steps word for word with their seams and proofs, the range stops, and the decisions that only serve them. Step and decision numbers are the v4 plan's own.

## Where stage 0 ended

- **Results:** 97 sonnet `volley verify` results, recorded in `~/Projects/volley/scratch/tournament/s0/results/sonnet/`.
  - Known-bad builds: 26 of 81 drew a confirmed failure (32%). V2's bank alone was 14 of 29; the first 64 pairs' known-bad builds were 9 of 48. V2's bank holds no known-good build.
  - Known-good builds: 0 of 16 drew a confirmed failure.
  - Cost: about $0.79 per verify, with 4 to 7 minutes of wall-clock each.
- **Held:** the haiku arm and the rest of V1 under D52 (stage0-trim). The V2 bank's last pair (s109, which timed out once), the 51 mutants (4 had run: 3 confirmed, 1 miss) and the local arm are held by Rob's ruling of 2026-11-24. The ruling is recorded in the gauntlet's `driver/stage0.config.json`, commit b4c954d.
- **Report:** `node driver/cli.mjs s0 report --check` passes in the gauntlet.
- **Label sheet:** a blind 40-row sheet, `label-sheet.md` with `label-key.json` beside it, sits in the records root, unlabelled. Labelling it is what step 14 below would have done.
- **Watch next time:**
  - The rate-limit guard trips on `allowed_warning`, which is a warning on the seven-day limit and not a refusal. It should stop only on `rejected` or overage. The guard is `rate_limit_trip` in `driver/lib/replay_core.mjs`.
  - V2 verifies run close to the 900-second wall cap; s093 took 824 seconds and s109 hit the cap.
- **The machinery that exists:** `s0 subjects`, `s0 run`, `s0 report` and the `holds` list, in `../gauntlet/driver/lib/s0_*.mjs`. It is documented in the driver README.

## The steps

14. [ ] docs(research): stage 0's calibration result and label sheet
    - seam: `research/v4-stage0-finding.md`, `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/gauntlet-commits.md`
    - proof: `node ../gauntlet/driver/cli.mjs s0 report --check` passes; over the run Rob launched (D36 (rob-launches-long-runs)), every stage 0 pair has a result or a recorded hold, and the finding states per arm the known-good count, the confirmed-fail rate on known-bad builds, the rate on known-good builds, the cost per verify pass, 30 transcripts sorted into failure kinds, and where the 40-row label sheet is, and splits each known-bad miss into contract coverage and covered-item accuracy per arm (D51 (miss-split))
    - model: opus (reading 30 transcripts into failure kinds)
15. [ ] feat(driver): the experiment plan, arms by tasks by runs
    - seam: `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/gauntlet-commits.md`
    - gauntlet: `driver/lib/xr_config.mjs`, `driver/lib/xr_plan.mjs`, `driver/experiment.config.json`, `driver/test/xr_plan.test.mjs`
    - like: `../gauntlet/driver/lib/vt_replay.mjs`
    - proof: `cd ../gauntlet/driver && node --test test/xr_plan.test.mjs` passes; a config of sources, tasks, arms and runs expands to one task-run per combination with a stable id, a development split is kept apart from the scored tasks by a fixed seed, and a stage with no budget or no stop rule is refused
    - model: sonnet (a plan expander, specified by the proof)
16. [ ] feat(driver): arms one and two, a single builder and a retry
    - seam: `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/gauntlet-commits.md`
    - gauntlet: `driver/lib/xr_arms.mjs`, `driver/support/stub_volley.mjs`, `driver/test/xr_arms.test.mjs`
    - like: `../gauntlet/driver/lib/vt_run.mjs`
    - proof: `cd ../gauntlet/driver && node --test test/xr_arms.test.mjs` passes; arm one is `volley run --critic none` with one iteration, arm two is the same with iterations up to the arm's cap, both carry the same limits, and arm two's cap is D32 (equal-sessions)
    - model: sonnet (argv construction on a stub)
17. [ ] feat(driver): the runner, one task-run in a fresh container
    - seam: `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/gauntlet-commits.md`
    - gauntlet: `driver/lib/xr_run.mjs`, `driver/lib/xr_container.mjs`, `driver/cli.mjs`, `driver/support/stub_docker.mjs`, `driver/test/xr_run.test.mjs`, `driver/README.md`
    - like: `../gauntlet/driver/lib/vt_replay.mjs`, `../gauntlet/driver/lib/vt_run.mjs`
    - proof: `cd ../gauntlet/driver && node --test test/xr_run.test.mjs` passes; on stubs, each task-run starts its own container and removes it, runs go one at a time, a relaunch skips finished task-runs and retries an errored one at most twice, a wall cap kills and records a run, a STOP file or a reached cap ends the stage between runs, and the container is started with a network that reaches only the model endpoints the stage config names unless the source is marked as needing open network (D45 (no-answer-leaks))
    - model: opus (containers and unattended process control)
18. [ ] feat(driver): the Terminal-Bench 2 adapter through Harbor
    - seam: `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/gauntlet-commits.md`
    - gauntlet: `driver/lib/bench.mjs`, `driver/lib/bench_tb2.mjs`, `driver/support/stub_harbor.mjs`, `driver/test/bench_tb2.test.mjs`, `driver/README.md`
    - proof: `cd ../gauntlet/driver && node --test test/bench_tb2.test.mjs` passes; an adapter lists tasks, gives a task's goal and seed workspace, the seed holding one commit, no remotes and no reflog (D45 (no-answer-leaks)), and grades a finished workspace with the task's own tests to pass or fail; the README records what `harbor run --help` and Harbor's agent docs say about running an agent that is not built in, read before any adapter code
    - model: opus (an interface nobody has confirmed yet)
19. [ ] feat(driver): SWE-rebench and NL2Repo-Bench adapters
    - seam: `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/gauntlet-commits.md`
    - gauntlet: `driver/lib/bench_swe_rebench.mjs`, `driver/lib/bench_nl2repo.mjs`, `driver/test/bench_sources.test.mjs`, `driver/README.md`
    - like: `../gauntlet/driver/lib/bench_tb2.mjs`
    - proof: `cd ../gauntlet/driver && node --test test/bench_sources.test.mjs` passes; each source either meets the adapter interface on a stub, one-commit seed included (D45 (no-answer-leaks)), or is recorded in the README as not runnable with the reason (no run-your-own-agent path, a licence, image size), which counts as that source's stage 1 result
    - model: opus (two unknown harnesses)
20. [ ] feat(driver): paired analysis with a bootstrap interval
    - seam: `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/gauntlet-commits.md`
    - gauntlet: `driver/lib/xr_analyze.mjs`, `driver/cli.mjs`, `driver/test/xr_analyze.test.mjs`
    - like: `../gauntlet/driver/lib/analyze.mjs`
    - proof: `cd ../gauntlet/driver && node --test test/xr_analyze.test.mjs` passes; per-task means and the difference between two arms come with a seeded bootstrap 95% interval over tasks, an interval spanning zero prints "inconclusive", the false-pass rate is satisfied verdicts the grader fails over all satisfied verdicts, cost per task prints beside both, the first-green hidden pass rate prints per arm where a result carries it (D46 (first-green-hidden)), fixed failures print by source over arm-three results (D47 (failure-source)), and fewer than 50 task pairs prints no decision line
    - model: opus (statistics that have to be right)
21. [ ] docs(research): stage 1's trial of three sources and the pick table
    - seam: `research/v4-stage1-finding.md`, `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/gauntlet-commits.md`
    - proof: `node ../gauntlet/driver/cli.mjs xr report --stage 1 --check` passes; over the nights Rob launched on the mac mini (D36 (rob-launches-long-runs)), every stage 1 task-run (3 sources, 5 tasks each, a local builder, arms one and two) has a result or a recorded hold, and the finding gives per source the minutes per task-run, the setup failures and the single-builder pass rate, beside the pick rule
    - model: sonnet (tabulating a finished run)
35. [ ] feat(driver): arm three, the full run
    - seam: `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/gauntlet-commits.md`
    - gauntlet: `driver/lib/xr_arms.mjs`, `driver/support/stub_volley.mjs`, `driver/test/xr_arms.test.mjs`
    - proof: `cd ../gauntlet/driver && node --test test/xr_arms.test.mjs` passes; arm three is `volley run --verify always` with the seat models the config names and the same limits as arms one and two, and its result file records the verdict status beside the grader's pass or fail, with the first-green hidden count (D46 (first-green-hidden)) and each confirmed failure's source (D47 (failure-source))
    - model: sonnet (argv construction on a stub)
36. [ ] feat(driver): a hard dollar cap for a stage
    - seam: `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/gauntlet-commits.md`
    - gauntlet: `driver/lib/xr_budget.mjs`, `driver/lib/xr_run.mjs`, `driver/test/xr_budget.test.mjs`, `driver/README.md`
    - like: `../gauntlet/driver/lib/meter.mjs`
    - proof: `cd ../gauntlet/driver && node --test test/xr_budget.test.mjs` passes; the stage's spend is the sum of every task-run's reported cost, a task-run starts only if the cap less the spend covers one run's `--max-cost-usd`, a stage with an OpenRouter seat and no cap is refused, and a reached cap writes STOP
    - model: opus (the guard on real money)
37. [ ] docs(research): cost per verify pass and the stage 2 budget sheet
    - seam: `research/v4-stage2-budget.md`
    - proof: `grep -q '^| Estimated stage 2 cost' research/v4-stage2-budget.md` passes; the sheet gives, per seat model that passed stage 0, the cost of one contract, test, verify and review pass from the runs on record, and from those the cost of 540 task-runs, for Rob to set the cap against
    - model: sonnet (arithmetic from archived runs)
43. [ ] feat(driver): a calibrated checkride gate for a benchmark task
    - seam: `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/gauntlet-commits.md`
    - gauntlet: `driver/lib/bench_gate.mjs`, `driver/test/bench_gate.test.mjs`, `driver/README.md`
    - like: `../gauntlet/driver/lib/s0_subjects.mjs`
    - proof: `cd ../gauntlet/driver && node --test test/bench_gate.test.mjs` passes; for a task, a `checkride.config.json` is written from checkride's language pack, the repo's own pinned tools and its existing test command, with no `struct`, `dead` or `dupes` and none of the task's hidden tests, accepted only when the seed and the developers' fix are both green under it apart from the hidden tests, and a task whose config fails is listed as dropped with the reason (D49 (fair-gate))
    - model: opus (a gate that must not decide the result)
44. [ ] feat(driver): stage 0's real-repo subjects from SWE-rebench
    - seam: `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/gauntlet-commits.md`
    - gauntlet: `driver/lib/s0_rebench.mjs`, `driver/stage0.config.json`, `driver/test/s0_rebench.test.mjs`, `driver/README.md`
    - like: `../gauntlet/driver/lib/s0_subjects.mjs`
    - proof: `cd ../gauntlet/driver && node --test test/s0_rebench.test.mjs` passes; on a stub dataset, a task's developers' fix and its agent patches from the published trajectories become stage 0 subjects with a one-commit seed (D45 (no-answer-leaks)), the issue as the goal and step 43's calibrated gate, each known-bad when a hidden test fails, known-good when every hidden test and the full developer suite pass, and held otherwise (D48 (real-repo-bank)); a fixed seed draws the tasks, and nothing of the hidden tests is in a subject's directory (keyframes C12)
    - model: opus (real repos, real labels, no answer in reach)
45. [ ] docs(research): stage 0's real-repo result
    - seam: `research/v4-stage0-finding.md`, `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/gauntlet-commits.md`
    - proof: `node ../gauntlet/driver/cli.mjs s0 report --check` passes; over the real-repo run Rob launched (D36 (rob-launches-long-runs)), every pair has a result or a recorded hold, and the finding adds per arm the known-good count, the confirmed-fail rate on known-bad and on known-good builds, contract coverage and covered-item accuracy (D51 (miss-split)), and where its own 40-row label sheet is
    - model: opus (reading real-repo transcripts into failure kinds)

## The range stops these steps had

3. `/plumbbob:build 14`, **stop:** at step 14's pause, label the 40 stage 0 results real or not, then apply the stop rule: if confirmed failures aren't mostly real, or known-bad builds mostly pass, or known-good builds draw confirmed failures, stop and rethink before ranges 6 to 9
   - model: opus
   - note: these builds are Claude-made and Claude-graded, so the result shows only that the mechanism runs
4. `/plumbbob:build 15-19,43-44,47,20`, **stop:** launch stage 1 on the mac mini, two or three nights with a local builder and no Claude spend, and the real-repo stage 0 run (D48 (real-repo-bank))
   - model: opus
   - note: the spec's range 2, all in the gauntlet. Before each night check `ollama ps` for another tenant's lease, and keep qwen3.6 out of any seat that returns a schema
5. `/plumbbob:build 21`, **stop:** at step 21's pause, pick the task source from stage 1's table: the one where a single builder lands between 30% and 70% with the lowest wall-clock; if none does, change the builder model before the source
   - model: sonnet
8. `/plumbbob:build 27-37`, **stop:** set stage 2's budget from the sheet (D21 (cap-at-budget-stop)) before it runs; launching stage 2 is Rob's
   - model: fable
   - note: the spec's range 4. Steps 35 and 36 commit in the gauntlet
11. `/plumbbob:build 45`, **stop:** at step 45's pause, label its 40 real-repo results real or not, then apply range 3's stop rule to the real-repo builds before ranges 6 to 9
   - model: opus
   - note: added 2026-11-23 at range 2's stop; it runs after range 5

## The decisions that serve them

Copied from the plan as they stood. In the plan they stay as written and are marked parked by D54 (build-and-use).

- **D9 (stage0-known-good)**: stage 0's known-good set is the task references and the 4 good replay subjects, and its known-bad set is the 88 bank builds, the 13 bad replay subjects and the 51 mutants, *because* no build in the bank of 88 passes its whole holdout *(research)*
- **D10 (stage0-arms)**: stage 0 runs the contract and verifier seats on haiku and sonnet through the subscription and on one local model, and adds an OpenRouter model only once Rob names a cap, *because* stage 2 picks "the cheapest model that passed stage 0", so more than one must be tried
- **D11 (runner-in-driver)**: the stage 0 command (`s0`) and the experiment runner (`xr`) live in the gauntlet's `driver/lib/`, plain Node, standard library only, tested on stubs with `node --test`, *because* that is the driver's house rule and `vt_replay.mjs` already has the resumable shape *(research)*
- **D15 (stage-runs-not-steps)**: stages 2, 3 and 4 are runs Rob launches, not steps, *because* they spend money or nights and their stop rules are his
- **D17 (adopt-rule)**: the full run is adopted when it beats the equal-cost retry on yield with a 95% interval above zero and its false-pass rate is below the retry's; an inconclusive result adds 40 tasks once and is then reported as inconclusive, *because* the spec sets the rule before the data exists
- **D21 (cap-at-budget-stop)**: Rob sets stage 2's OpenRouter dollar cap at range 8's stop, *because* the cost per verify pass isn't known until stage 0 and step 37; settles Q4 (stage-2-cap)
- **D25 (labels-from-verifier)**: all 40 stage 0 labels are on the new verifier's results, and the stage H sheet stays with the finder-judge plan, *because* its rows are a judge's decisions on other seats' findings; settles Q8 (stage-h-labels)
- **D32 (equal-sessions)**: the retry arm may run as many builder sessions as the full run used sessions of any seat on that task, under the same wall cap, with dollars reported beside, *because* a dollar match gives a free local builder nothing extra; settles Q16 (equal-cost)
- **D34 (calibration-known-good)**: stage 0's known-good set also takes the seat tournament's calibration builds that scored 491 of 491, wherever their trees or patches survive, and the finding states the known-good count beside the rate, *because* seven builds can't show a false-alarm rate; settles Q18 (known-good-size) and adds to D9 (stage0-known-good)
- **D35 (stage0-budget)**: stage 0 runs every subject on sonnet and a fixed-seed 60 on haiku and on the local model, with a 15-minute wall cap per session and a stop at the driver's rate-limit guard, about 285 sessions, *because* the spec requires a budget and a stop rule before a stage starts; settles Q19 (stage0-budget) and narrows D10 (stage0-arms)
- **D36 (rob-launches-long-runs)**: Rob launches stage 0's run and stage 1's nights on the mac mini; steps 14 and 21 tabulate a finished run, each as a bare range, *because* a build session shouldn't wait a day or three nights, and may not be on the mini; settles Q20 (long-runs)
- **D45 (no-answer-leaks)**: every benchmark adapter hands over a seed with one commit, no remotes and no reflog, and the runner's container reaches only the model endpoints the stage names; a source whose tasks can't run without open network runs with it open and the finding marks its numbers as exposed, *because* agents on repo benchmarks copy the real fix from git history and pull-request data (arXiv 2611.22299, Table II); settles Q29 (answer-leaks)
- **D48 (real-repo-bank)**: stage 0 gains a real-repo half: about 50 SWE-rebench tasks, each with the developers' fix as known-good and up to three agent patches from the published OpenHands trajectories, labelled by the task's hidden tests, an agent patch known-good only when the full developer suite passes too, *because* reckon and volley's own tasks are Claude-made and Claude-graded and their mutants are not the mistakes agents make; settles Q32 (real-repo-bank)
- **D49 (fair-gate)**: a benchmark repo's gate is checkride's language pack running the repo's own pinned tools and existing tests, with no `struct`, `dead` or `dupes` and none of the task's hidden tests, and a config is accepted only when the seed and the developers' fix are both green under it, else the task is dropped with the reason, *because* a gate the project never passed turns its own fix red and measures the gate, as the macOS TMPDIR did on V1; settles Q33 (fair-gate)
- **D50 (gate-share)**: on stage 1's development split, arm two runs once on the bare repo tests and once on the calibrated gate, and the finding reports the difference, *because* part of a result on a foreign repo may be checkride's richer output rather than the verifier; settles Q34 (gate-share)
- **D51 (miss-split)**: a stage 0 finding splits each known-bad miss into contract coverage and the verifier's accuracy on covered items, by mapping the build's failing holdout cases to contract items with no model call, *because* a contract that never asked and a verifier that judged wrongly need different fixes, and no seat sees the holdout this way; settles Q35 (miss-split)
- **D52 (stage0-trim)**: stage 0's sonnet arm finishes the V2 bank and the 51 mutants, the rest of the V1 bank and the haiku arm are held by this ruling, and haiku runs on the real-repo bank instead, *because* the V1 misses read as a coverage limit after 64 pairs and the real-repo bank is the better use of the meter; narrows D35 (stage0-budget); settles Q36 (stage0-remainder)

## The adopt rule's place

The plan's Frame said v4 is adopted by stage 2's rule, D17 (adopt-rule): the full run beats a retry at equal cost on yield with a bootstrap 95% interval above zero, and its false-pass rate is below the retry's. Until a stage 2 runs, the default flip, D29 (verify-opt-in), and the version, D24 (version-at-last-stop), are Rob's call from real use and the ledger.
