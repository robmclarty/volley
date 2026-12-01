<!--
build-log.md: your live ledger for execution. Append constantly; reorganize at
step boundaries. The antidote to "my plan got lost in the noise."

  Steps     : where you are. One step in flight at a time. CLI-maintained: `build`,
              `checkpoint`, and `revert` keep this mirror and the Current step line
              in sync with intent.md; you never hand-edit them.
  Park list : where ideas go so you do not chase them. CAPTURE, never act inline.
  Harvest   : the boundary ritual that keeps you on one branch.
  Log       : the build's history. `plumbbob checkpoint` appends a line per step as it
              lands; feeds the /plumbbob:finish report, which rides the branch into the PR.
-->

# Build log: runciter 0.5.1: say what volley knows on the wire

**Current step:** 13 — feat(ledger): count and mark runs across many state roots
**Heavy check:** checkride (set a "check" key in .plumbbob/settings.json to override)

## Steps

*(Mirror of intent.md's Steps, with live status; CLI-maintained, not hand-edited.
`build`/`checkpoint`/`revert` re-render this from intent.md, and set the Current step
line above. Only ONE step is in flight; a step is done only after a checkpoint:
check green + checkpoint taken, via `/plumbbob:verify` or `/plumbbob:build`.)*

- ☑ 1. feat(protocol): take runciter 0.5.1's fail reasons and attention
- ☑ 2. feat(protocol): say needs_person, with the question in detail
- ☑ 3. feat(protocol): send the attention reasons at the top level
- ☑ 4. feat(protocol): list the contract, verdict and conflict note as artifacts
- ☑ 5. feat(protocol): end a red seed as a seed_red RunOutput
- ☑ 6. fix(render): never send a negative done in runciter.progress
- ☑ 7. docs(protocol): the README and CHANGELOG for the 0.5.1 words
- ☑ 8. fix(seats): tell the seats the tester's files are the run's own
- ☑ 9. feat(summary): list the tester's kept tests on the run's record
- ☑ 10. docs(keyframes): say what a kept test is
- ☑ 11. feat(run): take a baseline revision as a full run's seed
- ☑ 12. feat(protocol): judge a rebuild against workspace.base_commit
- ☐ 13. feat(ledger): count and mark runs across many state roots
- ☑ 14. fix(protocol): keep every seat and the check out of all runs
- ☑ 15. fix(copy): give a worktree's copy git state of its own
- ☑ 16. fix(verifier): keep pnpm from reinstalling in a copy of a real install

## Park list

> Mid-step, every new problem / idea / "ooh what if" lands HERE, untouched, and you
> go straight back to the step. Acting the instant an idea arrives is the disease.
> Capture is one line (`/plumbbob:park` composes it). Harvest happens only at the boundary.

- [x] test/integration/narrow_rounds.test.ts:285 flakes: it asserts the narrow prompt has no 'S1', but the prompt carries mkdtemp paths whose random suffix can hold 'S1'; match the item form (e.g. '- S1:') instead
- [x] git fails in the verifier's copy when the workspace is a git worktree: the copy's .git file points at the worktree's gitdir outside the copy, so git diff and git status fail and items read cannot_verify (C2, C3, S5 on a live runciter run, 2026-11-30)
- [x] in the verifier's shell pnpm vitest tried to install from the network and was denied, so an item that runs the project's tests read cannot_verify (C1 on the same live runciter run)
- [ ] on a rebuild under the host half (D57 fallback-on-a-mac) the tester's session and seed check still read the live tree, since the host half makes its own seed: red_first_from_host passes no baseline, so a contained rebuild's tests are still judged against the first attempt
- [ ] the host half (src/hidden_host.ts:410) still builds its commands' environment from linked_modules_env alone, so a hidden test or seed check it runs in a copy of a build root with a real pnpm install is not told to skip pnpm's install verification (D25 covers the in-process paths only)
- [ ] a run under --protocol or volley acp is recorded in the real-use ledger as caller 'api': neither src/protocol/serve.ts nor src/acp.ts passes caller to run_volley, though OrchestratorDeps.caller's comment names 'acp' and 'protocol'; one line each, and volley ledger --under would then say protocol

## Harvest  *(run `/plumbbob:harvest` at each step boundary, after green)*

Classify each parked item as exactly ONE. Naming it before acting is what keeps you
from sprawling across branches.

| Class            | Meaning                                   | Action                               |
| ---------------- | ----------------------------------------- | ------------------------------------ |
| **blocker**      | Plan was wrong/incomplete; can't proceed  | `/plumbbob:revert`, fold into intent |
| **tangent**      | A different path, not clearly better      | Defer or kill. Default here.         |
| **pivot signal** | Evidence the whole approach is wrong      | Stop. Replan deliberately.           |

> Reality check: almost everything that *feels* like a pivot is a tangent. Require a
> failed assumption, not a shinier idea, before you pivot.

Harvest results this boundary:

- 2026-12-01, at range 1 of 4's stop: 3 parked ideas, classified.
- **tangent**: park 1 · test/integration/narrow_rounds.test.ts:285 flakes: it asserts the narrow prompt has no 'S1', but the prompt carries mkdtemp paths whose random suffix can hold 'S1'; match the item form (e.g. '- S1:') instead → a flaky assertion that was already there and touches no part of this plan
- **blocker**: park 2 · git fails in the verifier's copy when the workspace is a git worktree: the copy's .git file points at the worktree's gitdir outside the copy, so git diff and git status fail and items read cannot_verify (C2, C3, S5 on a live runciter run, 2026-11-30) → runciter always runs volley in a worktree, so steps 11 and 12 can't show a rebuild's items as passed while git fails in the verifier's copy
- **blocker**: park 3 · in the verifier's shell pnpm vitest tried to install from the network and was denied, so an item that runs the project's tests read cannot_verify (C1 on the same live runciter run) → the pnpm setting that stops a copy from reinstalling is only set under volley's own `--worktree`, and a runciter worktree holds a real install, so every copy of it reads as stale

## Log

*(The build's history, oldest first. `plumbbob checkpoint` appends an entry here
every time a step lands (via `/plumbbob:build` or `/plumbbob:verify`): the dated line,
and beneath it the pause as you approved it, so this fills in as you go, not at the
end, and an older step's detail is a scroll away. Add your own decision/event lines too: this is what
you point at to say "I did that: the LLM helped, but those were my calls."
`/plumbbob:finish` reads this for the report; `plumbbob finish` commits it with the build
folder, so it rides the branch into the PR.)*

- 2026-11-29 — plan committed · 8d9fdb849

  **Recommendation**: Approve it. The refine pass attacked the frame and the decisions against the code and settled six holes as D18 to D23, one of which added step 14 ahead of step 12; all fourteen questions are resolved and range 1 is unchanged. Two notes sit behind `expand`, both in range 4 and neither a call you owe now.

  **1.** Step 14 names eleven paths, the widest seam in the plan

  D18 (all-runs-out-of-reach) touches each of the five guards keyed on the state root, so the
  seam can't be much narrower, but it is more than one review pass reads comfortably. Its proof
  opens on a command that plants a file in a sibling run and tries to read it, which carries
  what a read of the diff can't. Closing it further would take splitting the step in two, the
  Seatbelt and Claude-seat guards first and Landlock and the container second, with
  `/plumbbob:step` when range 4 comes up.

  **2.** Whether the Claude builder's own shell can read a sibling run was not checked

  The refine pass confirmed the gate check can (`seatbelt_profile` allows everything but the
  one state root). For the Claude seat it read only volley's side, a deny list of the state
  root, and not what Claude Code's sandbox allows outside the working directory by default.
  Step 14 denies the path for both either way, so the plan doesn't turn on the answer; the
  step's test will show it.

- 2026-11-29 — step 1 checkpointed · 2c79196fb — feat(protocol): take runciter 0.5.1's fail reasons and attention (1 drift, 7m)
- 2026-11-29 — step 2 checkpointed · 87b2b00c6 — feat(protocol): say needs_person, with the question in detail (1 red, 9m)
- 2026-11-29 — step 3 checkpointed · 4d5e6f522 — feat(protocol): send the attention reasons at the top level (6m)
- 2026-11-29 — step 4 checkpointed · 122529f26 — feat(protocol): list the contract, verdict and conflict note as artifacts (9m)
- 2026-11-29 — step 5 checkpointed · a10f311dd — feat(protocol): end a red seed as a seed_red RunOutput (5m)
- 2026-11-29 — step 6 checkpointed · fda482e04 — fix(render): never send a negative done in runciter.progress (4m)
- 2026-11-29 — step 7 checkpointed · d69b4cdc5 — docs(protocol): the README and CHANGELOG for the 0.5.1 words (5m)
- 2026-12-01 — range 1 of 4's stop recorded — review the wire against runciter's fixtures before the loop changes; this range can ship alone, and whether to cut a release here is yours

  **Summary**: Protocol mode now uses runciter 0.5.1's words for what volley knows. A stop for a person is `needs_person`, with the ending's line and the build's own note as `detail`. A red seed is a `seed_red` output that exits 0, not exit 2. The attention reasons are sent at the top level, capped and never refused. The contract, the verdict, the conflict note and the standing-tests evidence go into `artifacts/` by name, and no copy follows a link. Progress starts at `done: 0`. volley's schema copy parses all six of runciter's `attentive.ts` outputs. A live pass through runciter on 2026-11-29, at v0.14.0, took `seed_red`, the top-level `attention` (7 entries, held at the auto gate), the artifacts and the progress lines. Two caveats: `needs_person` has not been through runciter's own schema yet, since that run didn't stop for a person, and on a conflict that halts before the verifier there is no `verdict.md` to list, only the contract and the note.

  1. Step 1 swept the untracked spec into its commit
  2. Step 2 had one red run, from a flaky test that was already there
  3. The artifacts are a list of names, and the copier refuses links all the way down
  4. A red seed's output has no data and no attention, as D5 says
  5. What the wire review could check

  **Readout**:

  ```text
  steps        7 of 7 landed
               - 1 2c79196 · 2 87b2b00 · 3 4d5e6f5 · 4 122529f · 5 a10f311
               - 6 fda482e · 7 d69b4cd
  check        green: 8 of 10 checks, 7 landings · without docs, spell
  proof        met
  decisions    9 of 9 honored
  constraints  7 of 7 honored
  seam         strayed: 1 path outside step 1's seam
               → research/specs/volley-spec-runciter-0.5.1.md
  diff         +1560 -293 across 19 files
               - CHANGELOG.md +16 -0
               - README.md +59 -20
               - research/specs/volley-spec-runciter-0.5.1.md +134 -0
               - src/attention.ts +4 -2
               - src/iteration.ts +19 -11
               - src/phases.ts +4 -4
               - src/protocol/artifacts.ts +253 -18
               - and 12 more
  spent        46 min · 1 red run · 1 drift warning
  ```

  **Verdict**: ◐ A hair off (seam strayed)

  **Harvested**: **3** of 3 parked ideas open

  | Park | Why it matters | Lean |
  | --- | --- | --- |
  | **P1**: [narrow_rounds S1 flake](#park-list) | one random temp path in about 25k can turn a green check red, as it did once in this range | tangent: a flaky assertion that was already there and touches no part of this plan |
  | **P2**: [git in the verifier's copy](#park-list) | three items read cannot_verify on a live run for this alone, the same symptom range 4 is meant to end | blocker: runciter always runs volley in a worktree, so steps 11 and 12 can't show a rebuild's items as passed while git fails in the verifier's copy |
  | **P3**: [pnpm install in verifier](#park-list) | an item that runs the project's tests can't be verified when the shell reaches for the network | blocker: the pnpm setting that stops a copy from reinstalling is only set under volley's own `--worktree`, and a runciter worktree holds a real install, so every copy of it reads as stale |

  **Recommendation**: Review the wire, then cut a minor release from this range before range 2 changes the loop. The new words only reach runciter in a release, steps 8 to 14 don't depend on them, and an older runciter refuses them, which the CHANGELOG says. v0.14.0 is tagged and runciter has taken a red seed, the attention list, the artifacts and the progress lines from it; a run that stops for a person is the one word still untested there. Fix P1 as a small chore of its own, not in this plan. A live runciter run on 2026-11-30 took volley's output and raised two things in the verifier's copy, parked as P2 and P3. P2 and P3 would each become a new step in range 4, built before step 12; P3's step opens by reproducing the cause read from the code, which no run has confirmed yet.

  **1.** Step 1 swept the untracked spec into its commit

  `research/specs/volley-spec-runciter-0.5.1.md`, the spec this plan was written from, was untracked when the range began, and step 1's checkpoint staged it, so the seam row flagged a stray. It belongs in the repo beside the other specs, so I left it in; say so if you meant to keep it out.

  **2.** Step 2 had one red run, from a flaky test that was already there

  `test/integration/narrow_rounds.test.ts:285` asserts the narrow verifier's prompt holds no `S1`, but that prompt carries `mkdtemp` paths whose random suffix can hold `S1`. It passed on every rerun, with and without the change, and the checkpoint went green on the retry. It is parked as P1.

  **3.** The artifacts are a list of names, and the copier refuses links all the way down

  `src/protocol/artifacts.ts` reads each file from a fixed name under the run's state directory. It refuses a link at the file and at every directory on the way, and it refuses outright any name under `tests/hidden/` or `.hidden-runs`. The unit tests plant hidden files and links in both places and check that no copied file carries their text. The seed gate's files come from the names `archive_check` now returns (a change in `src/iteration.ts` and `src/seed_gate.ts`, both in the step's reach), never from listing the directory. serve.ts's feedback copy moved into the same module.

  **4.** A red seed's output has no data and no attention, as D5 says

  `seed_red_output` sends a one-line summary, the refusal as `detail`, zero usage marked `estimated`, the gate's files under `seed-gate/`, and empty `lessons`. The seed gate's refusal is now a `config_error` that carries `seed_red: { dir, files }`, so the plain CLI still reads it as exit 5. Only protocol mode tells it apart from other config errors, and those still exit 2.

  **5.** What the wire review could check

  The fixture test proves volley's copy takes what runciter prints. It does not prove runciter takes what volley prints. A run of runciter's own conformance test, or one real `process` stage over a red seed and a conflict, would close that before a release.

  Runciter's agent ran it on 2026-11-29 with dist rebuilt at v0.14.0. A red-seed task came back `run.failed` with `seed_red`, exit 0, cost 0, the refusal as detail and `seed-gate/check.log` and `seed-gate/check.exit` as artifacts. Shinbun task `27sL82db97yc2iySAwJI5`, run `r1wasz891h4pfxmg3b9sc`, passed `satisfied_unverified` with 7 top-level attention entries, which runciter recorded and held at its auto gate, with `contract.md`, `verdict.md` and `standing-tests.json` recorded. It sent 12 progress lines, each `done: 0`. `needs_person` was not tested.

- 2026-12-01 — step 8 checkpointed · 4d85b5980 — fix(seats): tell the seats the tester's files are the run's own (1 drift, 7m)
- 2026-12-01 — step 9 checkpointed · 6947131eb — feat(summary): list the tester's kept tests on the run's record (1 drift, 8m)
- 2026-12-01 — range 2 of 4's stop recorded — review the three prompts' wording and the `tester_files` list; the live replay of the shinbun task is yours to run through runciter

  **Summary**: The contract, tester and verifier seats are now told the tester's files are the run's own, and a full run's record lists the kept tests by path as `tester_files`, with a `tests:` line in the protocol's summary text saying how many. Both steps landed a hair off, for files outside their seams: step 8 also passes the tester's paths to the verifier (`src/verifier/run.ts`, `src/phases.ts`), and step 9 changed one existing assertion in `test/integration/protocol_cli.test.ts`, which held that no test file's name reached the wire and now holds that only the hidden test's never does. Nothing was run against a model: whether the seats follow the wording is what the shinbun replay shows. Step 9 asked for Opus and was built on Fable, the range's model.

  1. One existing wire assertion was narrowed, because D8 puts the kept tests' paths on the wire
  2. The three prompts' wording, for your review
  3. The verifier's list needed two files the seam did not name
  4. Where `tester_files` comes from, and why a hidden test can't be in it
  5. The CHANGELOG has a new Unreleased heading

  **Readout**:

  ```text
  steps        2 of 2 landed
               - 8 4d85b59 · 9 6947131
  check        green: 1 of 1 checks, 2 landings
  proof        met
  decisions    2 of 2 honored
  constraints  7 of 7 honored
  seam         strayed: 3 paths outside 2 steps' seams
               - step 8: test/integration/full_run.test.ts
               - step 9: test/integration/protocol_cli.test.ts and 1 other
  diff         +385 -19 across 18 files
               - CHANGELOG.md +8 -0
               - README.md +9 -3
               - src/contract/presets/contract.md +6 -0
               - src/iteration.ts +6 -3
               - src/phases.ts +2 -0
               - src/protocol/runciter_run.ts +19 -5
               - src/summary.ts +42 -2
               - and 11 more
  spent        14 min · green first run at every landing · 2 drift warnings
  ```

  **Verdict**: ◐ A hair off (seam strayed)

  **Recommendation**: Read the three wordings in section 2 against the files and reply `looks good` if they say what you want the seats to hear. The replay of shinbun task `27sL82db97yc2iySAwJI5` through runciter is the only thing that shows the seats follow them, and it is yours to run after a release; by D22 (replay-opens-a-build), a replay that still stops for a person opens a new build and holds nothing here.

  **1.** One existing wire assertion was narrowed, because D8 puts the kept tests' paths on the wire

  `test/integration/protocol_cli.test.ts` checked that none of the three test files' names appeared anywhere in the `RunOutput`, though its comment was about the hidden one alone. With `tester_files` in `data`, the two visible paths are there by design, so the first whole check of step 9 went red on it. The test now reads the hidden test's path from the run's `tests/red_first.json`, holds that it is nowhere in the output, and holds that `data.tester_files` is exactly the other two and that the summary carries the `tests:` line. The hidden guard is as strict as it was; the visible half of the old assertion is gone. This file is outside step 9's seam and its reach.

  **2.** The three prompts' wording, for your review

  The contract seat (`src/contract/presets/contract.md`, a new section "The run's own tests" before "Items already given") is told a tester adds test files the builder did not write and cannot delete, so an item about which files may be added or changed must allow them. It names the forms that stopped the shinbun build ("no other file is added", only the named files change, a test path that does not exist) and says what to write instead: the limit as what must stay as it is, and no check a new test file would fail.

  The tester (`src/tester/presets/red_first.md`, two new bullets under "Files") is told its kept files stay in the build with the verifier trying every item beside them, so it never writes a test its own files would break, puts no file where an item would count it against the build, and lists such an item as untested instead of listing the tree. Step 9 added that a kept test is part of the work, stays in the project and is committed with it, so it is written as a test the project would keep.

  The verifier (`src/verifier/prompt.ts`, a section "THE RUN'S OWN TESTS" after the inventory on a wide pass and after the fix on a narrow one) lists the tester's files by path as the run's own and not the build's. It sets aside only their being there: "They are real tests of the build: when an item calls for the test suite, run it with them in it, and a test listed here that fails on the build is a failure." That last sentence is D13's reason kept in the prompt, so nothing excuses a suite failing on a real fault.

  **3.** The verifier's list needed two files the seam did not name

  The seam gave `src/verifier/prompt.ts` alone, but the prompt can only list paths it is handed. `VerifierInput` in `src/verifier/run.ts` gained `tester_paths`, and the full run's verify phase in `src/phases.ts` passes the sorted keys of `tester_hashes`, the same list the builder and the critic are already told. Both files are in step 8's reach. `tester_hashes` holds visible tests only, and an assertion added to `test/integration/full_run.test.ts` (outside the seam and reach) holds that a full run's verifier hears each visible test's path and not the hidden one's. `volley verify`, which has no tester, passes none and its prompt is unchanged.

  **4.** Where `tester_files` comes from, and why a hidden test can't be in it

  `read_tester_files` in `src/summary.ts` reads the run folder's `tests/red_first.json` and takes the `lock` list's paths, sorted, each once. The lock is filled from the visible tests alone, since a hidden test's file is never in the build root. A path the hidden share names is filtered out all the same, so a later change to how the lock is filled still can't list one; a unit test feeds it a record where the lock wrongly holds a hidden path and checks it is dropped. The field is `[]` on a full run with no tester's record, and absent on a run without `--verify always`. Under `--worktree` the paths are the build root's, so on a run whose work stayed on its branch they name files on that branch.

  **5.** The CHANGELOG has a new Unreleased heading

  v0.14.0 was cut after range 1, so step 9 opened `## Unreleased` at the top of `CHANGELOG.md` with one Added entry for `tester_files` and one Changed entry for the three prompts. The README's protocol section and its "Red-first tests" bullet say the same. `keyframes.md` is untouched; its wording is step 10's.

- 2026-12-01 — step 10 checkpointed · 7a8964510 — docs(keyframes): say what a kept test is (26m)

  **Summary**: `keyframes.md` gains one Decision, uncommitted until you approve its wording, and `npx @robmclarty/keyframes check` passes with it (exit 0, the same two over-budget warnings as before). The wording to approve is: **D15 (kept-tests-are-work)**: "A test the tester wrote and the harness kept is part of the work. It is written beside the project's own tests, in their form, it stays in the workspace when the run ends, and the run's summary lists it by path. A hidden test is never left there and never listed." Its because line reads: "removing it would remove the tests the build was made to pass, and a caller that commits the workspace has to tell the tester's files from the build's." The README's red-first paragraph now says the same. This step asked for Opus and was built on Fable.

  1. The Decision is D14 (kept-tests-are-work) of the plan, carried over as keyframes D15 under the same slug.
  2. The last sentence, about hidden tests, repeats part of keyframes C12 (hidden-holdout) on purpose.
  3. The README gained a sentence of advice the plan did not spell out.
  4. The plan was already over keyframes' word budget, and this adds 85 words.
  5. The model row: the plan asked for Opus on this step.

  **Readout**:

  ```text
  check        green: 1 of 1 checks
  proof        met: `npx @robmclarty/keyframes check` · exit 0 · 1.2s
  decisions    3 of 3 honored
  constraints  7 of 7 honored
  plumb        seam 2 · reach 0 · out 0
  diff         +12 -3 across 2 files
               - README.md +6 -3
               - keyframes.md +6 -0
  spent        26 min · 3 turns · 157s gate · green first run
  ```

  **Verdict**: ● Plumb

  **Recommendation**: Approve the wording as it stands, or reply with the words you want changed and I will rewrite it before it lands. It says only what steps 8 and 9 already made true, in the plain form the file's other Decisions use, and nothing in `keyframes.md` is committed until you say `looks good`.

  **1.** The Decision is D14 (kept-tests-are-work) of the plan, carried over as keyframes D15 under the same slug.

  It sits last in `## Decisions`, after D14 (lessons-to-the-project). It answers the two things the proof names: whether a kept test is part of the work (yes) and where it is written (beside the project's own tests, in their form). It also says the test stays and that the summary lists it, which is what steps 8 and 9 built, so the Decision describes behavior that already holds: the tester's prompt (`src/tester/presets/red_first.md`, lines 29 and 30) and `tester_files` in the summary.

  **2.** The last sentence, about hidden tests, repeats part of keyframes C12 (hidden-holdout) on purpose.

  "Kept" covers both the visible tests and the hidden share, since the harness keeps both after the seed run. Without the sentence the Decision could read as saying a hidden test stays in the workspace and is listed too, which C12 (hidden-holdout) and the plan's C2 (nothing-hidden-leaves) forbid. If you would rather not repeat C12, the alternative is to open on "A visible test the tester wrote" and drop the sentence, which saves 11 words.

  **3.** The README gained a sentence of advice the plan did not spell out.

  The red-first paragraph now ends: "Commit it with the build, or delete it yourself; volley removes none." The rest of the change restates the Decision. That last sentence is mine, added because a reader who finds new test files after a run wants to know what to do with them. Cut it if it says more than you want.

  **4.** The plan was already over keyframes' word budget, and this adds 85 words.

  The check warned before this step at 2205 words of 2000 and warns now at 2290. It also warns that the Map has 8 parts against a budget of 7. Both are warnings and the check exits 0, so the proof is met, but `--strict` would fail on either. Trimming the file is outside this step.

  **5.** The model row: the plan asked for Opus on this step.

  The session runs Fable and I did not raise that before writing, as the build skill asks. The whole step is 6 lines of `keyframes.md` and 6 of the README, so the wording above is everything there is to judge.

- 2026-12-01 — step 11 checkpointed · 3da8344fd — feat(run): take a baseline revision as a full run's seed (15m)
- 2026-12-01 — step 14 checkpointed · 4cb51dce0 — fix(protocol): keep every seat and the check out of all runs (1 drift, 9m)
- 2026-12-01 — step 15 checkpointed · 496e59bd8 — fix(copy): give a worktree's copy git state of its own (4m)
- 2026-12-01 — step 16 checkpointed · 37a5c7d40 — fix(verifier): keep pnpm from reinstalling in a copy of a real install (6m)
- 2026-12-01 — step 12 checkpointed · e817f1828 — feat(protocol): judge a rebuild against workspace.base_commit (5m)
