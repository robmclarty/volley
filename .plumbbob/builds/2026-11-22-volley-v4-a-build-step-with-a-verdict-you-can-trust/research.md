Researched 2026-11-23 · pnpm-lock.yaml 30dfabe · fascicle 0.19.2, checkride 0.25.0

# Research: volley v4

Three lenses, read on 2026-11-22 by one subagent each. Nothing was installed or run, so "should
not break" below comes from reading changelogs and source, not from a gate run. Paths under
`scratch/` are relative to `~/Projects/volley/`; `gauntlet/` is `~/Projects/volley/code/gauntlet/`.

## Ecosystem

- fascicle 0.17.7 to 0.19.1 breaks only durable stores (`DurableStore`, run record `format: 2`) and `McpClientHandle`, and volley's `src/` imports neither.
  - source: `~/Projects/fascicle/code/fascicle/CHANGELOG.md:42-52`
  - changes: a proposed Decision, D1 (upgrade-first); step 2
- fascicle's peers and node engine are the same in both versions (`zod ^4.2.0`, `ai ^7.0.0`), apart from a new `@a2a-js/sdk ^1.3.0` peer whose optional flag was not checked.
  - source: `npm view fascicle@0.19.1 peerDependencies`
  - changes: step 2's proof is the full gate; nothing else
- What v4 needs from fascicle (`loop` with `max_rounds`, `retry`, `fallback`, `compose`, schema-validated calls, per-call cost) predates 0.17.7, so the upgrade unlocks nothing; it removes a variable.
  - source: `~/Projects/fascicle/code/fascicle/docs/api-reference.md:140-193`
  - changes: nothing
- fascicle 0.17.8 and later offers `sandbox: { kind: 'claude_code' }` for a `claude_cli` seat: write paths and a network allowlist enforced by the OS, with the OAuth login still working.
  - source: `~/Projects/fascicle/code/fascicle/CHANGELOG.md:113-117`
  - changes: an Open question, Q11 (verifier-on-host)
- checkride 0.14.0 to 0.25.0 keeps `schema_version` 1 and exit codes 0/1/2; a TypeScript repo that sets no new key runs the same checks. volley spawns `pnpm exec checkride --json --digest` and imports nothing from it.
  - source: `~/Projects/checkride/code/checkride/CHANGELOG.md:1790-1794`, `src/check/checkride.ts:222`
  - changes: D1 (upgrade-first); step 3
- A 0.14 repo can notice: a one-time baseline prune, `links` skipping directories named `fixtures`, and some config mistakes that were ignored now exiting 2.
  - source: `~/Projects/checkride/code/checkride/CHANGELOG.md:1796-1822`
  - changes: step 3 runs the gate once and reads its `links` count
- checkride 0.15 and later has `--config <path>`, `--out <dir>` and `--only`, which run it over a checkout it does not own and write nothing into it; 0.21 has named suites; `checkride/findings` lists a run's failing tests by name.
  - source: `~/Projects/checkride/code/checkride/docs/consumers.md:8-34`, `CHANGELOG.md:692-698, 1778-1781`
  - changes: an Open question, Q15 (test-runner). A target workspace pins its own checkride, so volley can't assume these flags there
- Harbor's README confirms Terminal-Bench 2.0 runs locally in Docker with `harbor run --dataset terminal-bench@2.0 --agent claude-code`. It does not document a custom-agent interface.
  - source: https://github.com/harbor-framework/harbor
  - changes: step 18 opens by reading `harbor run --help` and Harbor's agent docs, and records what it finds before any adapter code
- fascicle 0.19.2 (installed and pinned; step 2 landed 0.19.1) adds `allow_local_binding` to the `claude_code` sandbox: on macOS the sandbox otherwise stops every command from binding a port, so a `claude_cli` verifier can't start the product's server and talk to it. A command that binds can reach every other port on localhost too; outbound hosts stay held to `network_allowlist`. Linux and WSL2 need nothing.
  - source: `node_modules/fascicle/CHANGELOG.md:3-9`
  - changes: an Open question, Q37 (verifier-local-binding). D40 (sandbox-probe-first) checked that localhost is reachable, not that a command may bind there, and stage 0's builds are all CLIs, so nothing has failed on it yet
- fascicle 0.19.2 turns tool-call salvage on by default for `ollama` and `lmstudio` (`tool_call_repair_attempts` 3): a call written into a local model's text that names a tool and validates now runs the tool instead of ending the loop.
  - source: `node_modules/fascicle/CHANGELOG.md:11-13`
  - changes: nothing in the plan; stage 1's local-builder numbers are on salvage-on, so a finding from before 0.19.2 (the v3 local-builder results) is not a like-for-like baseline, which step 21's finding should say
- checkride's python pack (0.15 and later) runs ruff (`lint`), mypy or basedpyright (`types`) and pytest (`test`) from the project's own environment when `uv.lock` lists them, each detected by its own config or its `pyproject.toml` table, with `detected_by` naming what it found; a pytest run that collects no tests exits 5 and fails the check.
  - source: `node_modules/checkride/CHANGELOG.md:2399-2416, 1760`
  - changes: step 43 (D49 (fair-gate)) builds a task's gate from `detected_by`, so only the tools the repo itself configures run; a gate that narrows pytest to a subset must not select zero tests, or the developers' fix fails it
- checkride builds as a standalone binary (`pnpm build:sea`) that gates a Go, Rust or Python repo with no Node installed.
  - source: `node_modules/checkride/CHANGELOG.md:466-476`
  - changes: step 43 can put that one binary in a SWE-rebench task's image instead of a Node toolchain, which keeps the image's own environment as the task's authors built it

## Codebase

- `volley critique` is the pattern for an entry that runs some seats on a change already made: a command in `src/cli.ts:596-644`, a `mode` in `resolve_config`, a refused-flags list, `run_critique` in `src/orchestrator.ts:322`, and a loop-free flow in `src/flow.ts:388`.
  - source: `src/cli.ts:596`, `src/config.ts:189-222`, `test/integration/critique.test.ts`
  - changes: a `like:` on step 11
- `src/holdout.ts` already makes a throwaway copy (`copy_build`, `carry_link`, a scratch dir removed in `finally`) and runs one `sh -c` in it with a timeout, but the helpers are private to `score_build`.
  - source: `src/holdout.ts:214-345`
  - changes: a proposed Decision, D6 (shared-build-copy); step 5
- There is no `--critic none`. Every run calls a critic after the check, so volley has no plain single-builder run and no retry-on-gate-output arm today.
  - source: `src/config.ts:152`, `research/detection-by-kind-plan.md:144-148`
  - changes: an Open question, Q9 (baseline-arm); step 4
- The C4 test pins the `claude_cli` builder's call (provider, model, system, `provider_options`, and no tools, schema or effort), on a mock engine.
  - source: `test/integration/local_builder.test.ts:367`
  - changes: a Constraint, C2 (baseline-holds)
- A gate edit is reported or halts the run; nothing in `src/` restores a file. `tester_hashes` (sha256 per file) is the nearest lock.
  - source: `src/changes.ts:298-361`, `src/loop_state.ts:145-180`
  - changes: step 24 writes the restore; it is new work
- The tester and the prefilter ride the critic's provider and engine; `create_seat_engines` makes a builder engine and a critic engine only.
  - source: `src/orchestrator.ts:201`, `src/engine.ts:324-332`
  - changes: a proposed Decision, D7 (seats-ride-critic)
- A new seat touches `types.ts`, `config.ts`, `cli.ts`, its own `src/<seat>/`, `claude_cli_permissions.ts` (lists and `LeanSeat`), `flow.ts`, `phases.ts`, `iteration.ts`, `summary.ts`, `preflight.ts` and `render/`; the mock engine tells seats apart by `opts.system` or `opts.id`.
  - source: `test/helpers/mock_engine.ts:57`, `test/integration/tester_seat.test.ts:17`
  - changes: seams on steps 7, 9, 22 and 28
- Run statuses and exit codes: 0 success, 2 budget exhausted (also `rejected` and `tester_passed_early`), 3 builder error, 4 check error, 5 config, 6 critic, 7 cost cap, 8 gate edit, 130 interrupted.
  - source: `src/exit_codes.ts`, `src/types.ts:86-103`
  - changes: an Open question, Q14 (new-exit-codes)
- The gauntlet driver is plain Node ESM, standard library only, with no package.json; tests run as `cd driver && node --test`. `driver/lib/vt_replay.mjs` already plans arms by subjects, keeps a result file per pair, skips done pairs and honours a STOP file.
  - source: `gauntlet/driver/README.md:3-16`, `gauntlet/driver/lib/vt_replay.mjs:902-986`
  - changes: a `like:` on steps 12, 16 and 17; a proposed Decision, D11 (runner-in-driver)
- The driver runs `claude_cli` sessions on the host in APFS clones and has no containers.
  - source: `gauntlet/driver/README.md:620-705`
  - changes: step 17's fresh container per run is new work

## Record

- The prober lived only in the gauntlet driver (`driver/lib/vt_probe.mjs`, prompt `volley-tasks/critics/prober.md`). On V1 it showed the leak by a command in 16 of 21 builds and one fix round removed it in 5 of 5; on V2 its fixes broke two cases three times, and it approved nothing on either.
  - source: `research/loop-value-finding.md:301-412`
  - changes: a `like:` on step 9. A verifier that never passes anything is why D8 (harness-tallies) lets only a reproduced `fail` send work back
- The prober's shell use tripped the driver's audit: scratch dirs, a scratch git repo, `pgrep`, `ls ~/.local/state/volley`.
  - source: `research/loop-value-finding.md:337-339`
  - changes: Q11 (verifier-on-host)
- No harness re-run of a finding's command, and no refuted list, was ever built.
  - source: not found in `research/` or `gauntlet/driver/`
  - changes: step 8 is new work, and the spec leaves "reproduces" undefined: an Open question, Q10 (reproduction-rule)
- The tester today is checked red at whole-check level only (`tester_proof`, `tester_passed_early`), never per test.
  - source: `src/loop_state.ts:103`, `README.md:168-205`
  - changes: a `like:` on step 23; per-test rejection is new work
- `gauntlet/driver/lib/tester.mjs` lays a tester's tests over the reference (they must pass) and over each mutant (they should fail).
  - source: `gauntlet/driver/lib/tester.mjs:1-5`
  - changes: nothing now; it is the head start on mutation testing, which the spec leaves out
- Both acceptance sheets the finder-judge plan wrote had 16 to 18 items, over the spec's cap of 12.
  - source: `research/finder-judge-plan.md:171-191`
  - changes: added to Q3 (contract-cap)'s plain line
- The stage H sheet (`scratch/tournament/dbk/fj/stage-h.md`) holds 20 judge decisions on critic and prober findings, all 20 `Rating:` lines blank. They are not results from the new verifier.
  - source: `scratch/tournament/dbk/fj/stage-h.md:17-223`
  - changes: an Open question, Q8 (stage-h-labels)
- The 88 builds are `scratch/tournament/dbk/bank.json` (V1 58, V2 30). No build in the bank passes its whole holdout, and most trees survive only as patches.
  - source: `research/detection-by-kind-plan.md:238-244, 382-405`; `scratch/tournament/vt/clone-patches/`
  - changes: a proposed Decision, D9 (stage0-known-good); step 12 rebuilds subjects from patches
- The 17 replay changes are `scratch/tournament/replay/subjects.json`, 4 good and 13 bad. `gauntlet/mutants/` holds 51 patches, and the holdout kills all 51.
  - source: `research/seat-tournament-finding.md:72-90`, `gauntlet/README.md:123`
  - changes: D9 (stage0-known-good)
- `--holdout` is refused under the sandbox, because a contained builder can read the run state, and under `volley critique`, `volley acp` and protocol mode.
  - source: `README.md:366-375`
  - changes: an Open question, Q13 (hidden-under-sandbox), resolved by a spike
- A `claude_cli` seat can't run contained (the OAuth token is mangled crossing the boundary), and its Bash is not confined on the host.
  - source: `README.md:459-470, 1066-1069`
  - changes: Q11 (verifier-on-host)
- Every earlier research plan held "never OpenRouter"; the only cap today is per run (`--max-cost-usd`).
  - source: `research/finder-judge-plan.md:160`, `README.md:1210-1255`
  - changes: a Constraint, C5 (spend-rules); the stage cap is step 36, in the driver
- On the mac mini another tenant's keep-alive lease has evicted the builder model mid-run, and qwen3.6 with `tools` plus `format` kills the stream in a schema seat. No unattended run on the mini is on record.
  - source: `research/v3-comparison-finding.md:120-135`, `research/ollama-qwen-parser-issue.md:1-40`
  - changes: a `note:` on range 3
- keyframes C1 and C2 are held by tests that name the prefilter and the tester, so removing either seat breaks `keyframes check --strict` until the held-by lines move.
  - source: `keyframes.md:72-83`
  - changes: step 34 carries its own keyframes.md diff for approval
- Ideas I1 (required-findings), I2 (checked-evidence) and I5 (atomic-writes) are unbuilt. Parts 4 to 6 cover I1 and I2.
  - source: `research/agent-native-upgrades.md:101-150, 287-308`
  - changes: a proposed Decision, D14 (atomic-verdict-writes)
