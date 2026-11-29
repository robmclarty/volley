Researched 2026-11-28 · pnpm-lock.yaml 30dfabe · zod 4.4.3, fascicle 0.19.2

# Research · runciter 0.5.1: say what volley knows on the wire

Three lenses, 2026-11-28. The ecosystem lens read runciter itself, at
`~/Projects/runciter/code/runciter` on `ffe5e4b` (v0.5.1), since runciter is the one outside
thing this plan leans on; no web source was needed and none was read. Paths under
`runciter:` are in that repo. Past builds are cited as M1
(`.plumbbob/builds/2026-11-08-move-1-tester-seat-effort-ladder-and-runciter-run-1/intent.md`)
and V4
(`.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/intent.md`).

## Ecosystem

- runciter's `RunOutput` is a strict object whose `attention` is a list of strict
  `{ kind, where, fact }`, each a non-empty string, `kind` at most 64 characters and the other
  two at most 500. The list itself has no cap on the wire: runciter keeps the first 20.
  - source: `runciter:src/protocol/run-output.ts:21-23`, `:68-80`, `:107`
  - changes: a proposed Decision, D3 (cut-not-refuse), and Constraint C1 (strict-wire)
- `RUNNER_FAIL_REASONS` now has ten values, the eight volley holds and `needs_person` and
  `seed_red`.
  - source: `runciter:src/protocol/vocab.ts:53-64`
  - changes: step 1
- runciter's fixture `attentive.ts` prints the six outputs it accepts (`attention`, `many`,
  `quiet`, `needs_person`, `noted`, `seed_red`). volley's schema copy can be held to them.
  - source: `runciter:test/support/bin/attentive.ts:22-45`
  - changes: step 1's proof (the six outputs, copied into a fixture, parse under volley's copy)
- An artifact is `{ name, path, media_type?, title? }`, and one whose path leaves
  `<run_dir>/artifacts` is dropped by runciter, not refused.
  - source: `runciter:src/protocol/run-output.ts:27-35`
  - changes: nothing; volley already writes relative paths
- A `runciter.progress` line's `done` and `total` are optional; a malformed field makes the
  field undefined.
  - source: `runciter:src/protocol/stderr.ts:15-17`
  - changes: a proposed Decision, D7 (progress-from-zero)

## Codebase

- `fail_reason_of` sends `needs_person` as `not_passed`, and `result_to_output` fills `detail`
  only from an error.
  - source: `src/protocol/runciter_run.ts:339-360`, `:431`
  - changes: steps 1 and 2
- A `needs_person` ending already carries a one-line reason on the summary
  (`needs_person.line`), with a reason kind and its subjects. The conflict note's text is not
  in state: it is archived whole at `<run_dir>/iteration-N/VOLLEY_TEST_CONFLICT.md`, and the
  summary names that file.
  - source: `src/types.ts:101-105`, `:1027-1032`, `src/phases.ts:1397-1433`
  - changes: a proposed Decision, D2 (detail-states-the-call)
- `evidence_text` in `src/attention.ts` already prints a file and line as `path:line`, an item
  as its id and a path as itself. A `standing_test` reason's path is
  `evidence/standing-tests.json`, relative to the run's state directory, which runciter's
  drawer can't open.
  - source: `src/attention.ts:63`, `:191-194`
  - changes: an Open question, Q1 (where-form); step 4 copies that file out when it exists
- A red seed gate throws `config_error` from `seed_gate_phase`, and protocol mode turns every
  config error into exit 2 with no `RunOutput`. The kept output is `check.log` and
  `check.exit` for a command, or checkride's `summary.json`, `digest.md` and slot files.
  - source: `src/phases.ts:1604-1605`, `src/protocol/serve.ts:122-128`, `:242`,
    `src/iteration.ts:366-383`
  - changes: a proposed Decision, D5 (seed-red-is-an-output)
- The archive has `contract.md` and `verdict.json` but no verdict a person reads. The
  summary's `verdict_text` is that text, cut to 4000 characters.
  - source: `src/verdict.ts:404-443`, `src/protocol/runciter_run.ts:376-388`
  - changes: a proposed Decision, D4 (artifacts-by-name)
- `keep_feedback` is the pattern for an artifact copy: `read_unfollowed`, `write_unfollowed`,
  and a failed copy costs the artifact, never the output.
  - source: `src/protocol/serve.ts:162-217`
  - changes: a `like:` line on step 4
- In protocol mode `progress` sends `done: n - 1`, and the contract and tester phases call
  `phase_start` with `n` at 0.
  - source: `src/render/renderer.ts:95-102`, `src/phases.ts:585`, `:796`
  - changes: step 6
- The contract's items have no command. The shinbun guard `test ! -e test/timeouts` was the
  tester's own command for a C item: it passed on the seed alone, so it was kept as a guard,
  and then the tester's other files were placed into `test/timeouts/`. Nothing runs the
  accepted tests together after they are placed.
  - source: `src/contract/schema.ts:41-56`, `src/tester/seed_check.ts:166-181`, `:206-222`
  - changes: an Open question, Q4 (tester-files-and-the-contract)
- A harness rule for that case was considered and dropped: "a guard, or a verifier's `fail`,
  that only the tester's own files cause doesn't count". It is unsound, because a C item such
  as "the existing tests still pass" is run by `pnpm test`, which red-first tests fail on the
  seed by design, so the rule would excuse a real failure.
  - source: `src/tester/seed_check.ts:166-181`, `src/verifier/reproduce.ts:308-339`
  - changes: Q4 (tester-files-and-the-contract) leans on the seats' prompts, with the reason
- The builder's prompt already lists the tester's files by path. The contract and tester
  presets and the verifier's prompt say nothing of them.
  - source: `src/builder.ts:397-420`, `src/contract/presets/contract.md`,
    `src/tester/presets/red_first.md`, `src/verifier/prompt.ts`
  - changes: step 8
- The tester's visible tests are written into the build root and nothing removes them. The
  summary has no list of them, only `restored_tests`. The paths are on the loop state
  (`red_first.lock`, `tester_hashes`) and in `tests/lock.json`.
  - source: `src/tester/seed_check.ts:206-222`, `src/types.ts:944-962`, `src/summary.ts:123-129`
  - changes: an Open question, Q5 (kept-tests-rule); step 9
- A full run's baseline is always `HEAD`, read once. The verifier's seed, the standing tests
  and the change set come from a checkout of that commit. The contract seat and the tester's
  seed check work in a copy of the live tree, and the seed gate runs in the build root. So on
  a rebuild in a worktree that holds a committed first attempt, every seed holds that attempt.
  - source: `src/orchestrator.ts:173`, `src/changes.ts:131`, `:147`, `src/phases.ts:588`,
    `:780-810`, `:1099`, `src/contract/run.ts:354`
  - changes: a proposed Decision, D10 (base-is-the-seed); steps 11 and 12
- `volley verify --baseline` threads a revision through `resolve_baseline` and
  `with_seed_checkout`. `OrchestratorDeps` has no baseline.
  - source: `src/orchestrator.ts:462`, `:512`, `src/cli.ts:971-1028`
  - changes: a `like:` line on step 11
- The `RunInput` field is `workspace.base_commit`; the spec calls it `task.base_commit`.
  - source: `src/protocol/runciter_run.ts:105-111`
  - changes: nothing but the name the steps use
- `place_tests` throws when a tester file's path is already in the build root with other
  content. On a rebuild the first attempt's kept tests are in the worktree, and a tester that
  writes against the base's checkout may pick a path one of them holds.
  - source: `src/tester/seed_check.ts:206-217`
  - changes: an Open question, Q7 (rebuild-test-collisions)
- The real-use ledger is `ledger.jsonl` under the state root, and every guard that keeps a
  builder out of it is keyed on `config.state_dir` alone: the config's probe, the Seatbelt
  profile, Landlock, the Claude seat's deny list and the container's bind. A ledger kept at
  any other path needs adding to each.
  - source: `src/use_ledger.ts:149-182`, `src/config.ts:687-693`, `src/seatbelt.ts:59`,
    `src/landlock.ts:122-130`, `src/engine.ts:525`, `src/sandbox.ts:48-52`
  - changes: an Open question, Q8 (ledger-home), whose lean differs from the spec's
- The fixtures to copy are `mock_engine` and `temp_git_workspace`, and the protocol's own
  integration tests.
  - source: `test/helpers/mock_engine.ts:57`, `test/helpers/harness.ts:28`,
    `test/integration/protocol_cli.test.ts:149`, `:367`
  - changes: `like:` lines

## Record

- None of the nine items was tried before. There is no `docs/decisions.md`.
  - source: the two past builds' `intent.md` and `report.md`
  - changes: nothing
- volley keeps its own copy of runciter's schemas, with no dependency on runciter.
  - source: M1:45, D10
  - changes: Constraint C1 (strict-wire)
- Under the protocol, exit 2 is "a config error or bad input", and a red seed "stops the run
  there by name with exit 5" on the plain CLI.
  - source: M1:63, D28; V4:185, D67; `README.md:1959-1963`
  - changes: D5 (seed-red-is-an-output) amends the first for one error; the plain CLI's exit 5
    stays, Constraint C3 (plain-cli-unchanged)
- "volley sets no threshold, and a reason never changes a run's status or exit code or stops
  it."
  - source: V4:182, D64; `keyframes.md` D13 (caller-sets-the-threshold)
  - changes: Constraint C4 (no-threshold)
- Of the hidden tests only a failed item's id reaches a seat, and the hidden files live under
  the state root's `tests/hidden/`, `.hidden-runs/` and the host half.
  - source: `keyframes.md` C12 (hidden-holdout); V4:180, D61
  - changes: Constraint C2 (nothing-hidden-leaves)
- "the harness never commits or resets in the caller's workspace: accepted tests are locked
  by hash … and restored from those." Leaving the kept tests in the workspace is how it
  happens to work, not a ruling.
  - source: V4:156, D37
  - changes: Q5 (kept-tests-rule)
- `keyframes.md` changes only as a diff a person approves.
  - source: V4:206, C6; `AGENTS.md`
  - changes: step 10 is its own range, stopped before it lands
- P25 and P24 in the follow-ups park the ledger: "protocol mode also appends to the default
  root's ledger, or `volley ledger` reads both", and a contained run's line "after P25".
  The follow-ups' question "did any run go through runciter?" is now answered yes.
  - source: `research/specs/volley-v4-followups.md:28`, `:47-55`
  - changes: Q8 (ledger-home); P24 stays parked
- P40 in the follow-ups says `contract_changed` can't fire, and leans to dropping the kind.
  - source: `research/specs/volley-v4-followups.md:99`
  - changes: nothing; step 3 holds all five kinds to the caps while the kind exists
- The README says what each of these does today, in nine places.
  - source: `README.md:325-336`, `:366-373`, `:484-486`, `:1102-1107`, `:1921-1963`
  - changes: step 7's seam, and the README in the seams of steps 9, 12 and 13
