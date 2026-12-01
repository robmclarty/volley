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

**Current step:** none (at the boundary)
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
- ☑ 13. feat(ledger): count and mark runs across many state roots
- ☑ 14. fix(protocol): keep every seat and the check out of all runs
- ☑ 15. fix(copy): give a worktree's copy git state of its own
- ☑ 16. fix(verifier): keep pnpm from reinstalling in a copy of a real install
- ☑ 17. fix(copy): take a copy's git state only from a checked git directory
- ☑ 18. fix(copy): keep every copy out of the run's denied roots

## Park list

> Mid-step, every new problem / idea / "ooh what if" lands HERE, untouched, and you
> go straight back to the step. Acting the instant an idea arrives is the disease.
> Capture is one line (`/plumbbob:park` composes it). Harvest happens only at the boundary.

- [x] test/integration/narrow_rounds.test.ts:285 flakes: it asserts the narrow prompt has no 'S1', but the prompt carries mkdtemp paths whose random suffix can hold 'S1'; match the item form (e.g. '- S1:') instead
- [x] git fails in the verifier's copy when the workspace is a git worktree: the copy's .git file points at the worktree's gitdir outside the copy, so git diff and git status fail and items read cannot_verify (C2, C3, S5 on a live runciter run, 2026-11-30)
- [x] in the verifier's shell pnpm vitest tried to install from the network and was denied, so an item that runs the project's tests read cannot_verify (C1 on the same live runciter run)
- [x] on a rebuild under the host half (D57 fallback-on-a-mac) the tester's session and seed check still read the live tree, since the host half makes its own seed: red_first_from_host passes no baseline, so a contained rebuild's tests are still judged against the first attempt
- [x] the host half (src/hidden_host.ts:410) still builds its commands' environment from linked_modules_env alone, so a hidden test or seed check it runs in a copy of a build root with a real pnpm install is not told to skip pnpm's install verification (D25 covers the in-process paths only)
- [x] a run under --protocol or volley acp is recorded in the real-use ledger as caller 'api': neither src/protocol/serve.ts nor src/acp.ts passes caller to run_volley, though OrchestratorDeps.caller's comment names 'acp' and 'protocol'; one line each, and volley ledger --under would then say protocol
- [x] security: own_git_state in src/build_copy.ts (step 15) trusts the build root's .git file, which the builder can write: a .git naming a gitdir whose commondir points at the state root or a sibling run would have the harness copy hidden tests into the copy's .git, where builder-written code run in a copy can read them (keyframes C12). Fix: take the git directory from git itself in the build root, require commondir/worktrees/<name> shape by real path, and leave .git out when either path is inside a keep_out or denied root
- [x] step 17's git directory check sees only the keep_out each caller passes: the seatbelt deny list (sibling runs under the protocol, sealed roots) never reaches with_build_copy, and src/hidden_host.ts:496 passes keep_out [] while src/flow.ts:722 passes the state dir alone; the shape, back-pointer and git-directory checks still hold there, but D26's 'denied root' half needs the callers to pass those roots
- [x] A denied root's own .git still passes the copy's git check (the --worktree exemption for a kept-out workspace applies to every kept-out root): hold the exemption to the workspace alone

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
- 2026-12-01, at range 4 of 5's stop: 4 parked ideas, classified.
- **tangent**: park 4 · on a rebuild under the host half (D57 fallback-on-a-mac) the tester's session and seed check still read the live tree, since the host half makes its own seed: red_first_from_host passes no baseline, so a contained rebuild's tests are still judged against the first attempt → the host half is the contained path, which runciter does not use today
- **tangent**: park 5 · the host half (src/hidden_host.ts:410) still builds its commands' environment from linked_modules_env alone, so a hidden test or seed check it runs in a copy of a build root with a real pnpm install is not told to skip pnpm's install verification (D25 covers the in-process paths only) → the same contained path, and the in-process paths are covered
- **tangent**: park 6 · a run under --protocol or volley acp is recorded in the real-use ledger as caller 'api': neither src/protocol/serve.ts nor src/acp.ts passes caller to run_volley, though OrchestratorDeps.caller's comment names 'acp' and 'protocol'; one line each, and volley ledger --under would then say protocol → the counts are right and only the caller column reads wrong
- **blocker**: park 7 · security: own_git_state in src/build_copy.ts (step 15) trusts the build root's .git file, which the builder can write: a .git naming a gitdir whose commondir points at the state root or a sibling run would have the harness copy hidden tests into the copy's .git, where builder-written code run in a copy can read them (keyframes C12). Fix: take the git directory from git itself in the build root, require commondir/worktrees/<name> shape by real path, and leave .git out when either path is inside a keep_out or denied root → a builder-written `.git` file can steer the harness's copy at the hidden tests, which keyframes C12 (hidden-holdout) forbids
- 2026-12-01, at the step 17 boundary: 1 parked idea, classified.
- **blocker**: park 8 · step 17's git directory check sees only the keep_out each caller passes: the seatbelt deny list (sibling runs under the protocol, sealed roots) never reaches with_build_copy, and src/hidden_host.ts:496 passes keep_out [] while src/flow.ts:722 passes the state dir alone; the shape, back-pointer and git-directory checks still hold there, but D26's 'denied root' half needs the callers to pass those roots → D26 (copy-git-dir-checked) names denied and sealed roots, and step 17's check never sees them because callers pass only the workspace and the state directory
- 2026-12-01, at the step 18 boundary: 1 parked idea, classified.
- **tangent**: park 9 · A denied root's own .git still passes the copy's git check (the --worktree exemption for a kept-out workspace applies to every kept-out root): hold the exemption to the workspace alone → what could come along is that repository's own git state, never a run's files, and no host lays its runs out that way today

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
- 2026-12-01 — step 13 checkpointed · ff359d6bf — feat(ledger): count and mark runs across many state roots (8m)
- 2026-12-01 — range 4 of 5's stop recorded — review the rebuild's seeds and the ledger's reader before a release

  **Summary**: One thing to settle before any release: an automated security review, run after the range landed, found that step 15's new code trusts the build root's `.git` file, which a builder can write, so a crafted one could make the harness copy another directory, the hidden tests' included, into a seat's copy. I checked the path and it is real, it is parked as P7 with a blocker lean, and nothing is fixed yet. All six steps landed, each on a green check and a green proof, with nothing pushed and no release cut. A full run given the commit its task began from now takes every seed from it when the worktree is past it, protocol mode passes `workspace.base_commit` as that commit, and `volley ledger --under <dir>` counts and marks runs across many state roots. Three fixes landed with them: under the protocol the run directory's parent is out of reach of the check and the seats, a copy of a git worktree has git state of its own, and pnpm no longer reinstalls in a copy of a real install. Four things behave in ways the plan did not spell out, and each is a call you may want to change: a restart under `--worktree` still goes back to the worktree's own commit and not the baseline; a `base_commit` that names no commit now exits 2, so the conformance fixture's placeholder fails under `--verify always` until a driver sends a real commit or null; a run directory that sits directly in the temporary directory is refused with exit 2; and `volley ledger lessons` takes `--under` too. Nothing here was run live through runciter: the Seatbelt guard was tried with a real `sandbox-exec` on this Mac, and the Landlock and Claude Code sandbox lists are held by their argv and config alone. Step 14 landed a hair off, for three unit test files outside its seam. Steps 16, 12 and 13 asked for Opus and were built on Fable, as the range itself named.

  1. Step 14 landed a hair off, and made three choices the plan did not name
  2. The rebuild's seeds: where each of the five is read, and three calls I made
  3. The ledger's reader: what three levels means, and what the proof's five runs are
  4. The two copy fixes: what each costs, and how the pnpm cause was shown
  5. What was proved, and what was not

  **Readout**:

  ```text
  steps        6 of 6 landed
               - 11 3da8344 · 12 e817f18 · 13 ff359d6 · 14 4cb51dc · 15 496e59b
               - 16 37a5c7d
  check        green: 1 of 1 checks, 6 landings
  proof        met
  decisions    12 of 12 honored
  constraints  7 of 7 honored
  seam         strayed: 3 paths outside step 14's seam
               - test/unit/claude_cli_permissions.test.ts
               - test/unit/landlock.test.ts
               - test/unit/seatbelt.test.ts
  diff         +2361 -165 across 32 files
               - CHANGELOG.md +9 -0
               - README.md +64 -2
               - src/build_copy.ts +110 -3
               - src/builder.ts +1 -0
               - src/changes.ts +15 -0
               - src/claude_cli_permissions.ts +7 -3
               - src/cli.ts +57 -17
               - and 25 more
  spent        48 min · green first run at every landing · 1 drift warning
  ```

  **Verdict**: ◐ A hair off (seam strayed)

  **Harvested**: **4** of 7 parked ideas open

  | Park | Why it matters | Lean |
  | --- | --- | --- |
  | **P4**: [Host half rebuild seed](#park-list) | a contained rebuild's tests are still judged against the first attempt | tangent: the host half is the contained path, which runciter does not use today |
  | **P5**: [Host half pnpm setting](#park-list) | a hidden test run by the host half in a copy could still reinstall | tangent: the same contained path, and the in-process paths are covered |
  | **P6**: [Ledger caller reads api](#park-list) | `volley ledger --under` lists runciter's runs as `api`, not `protocol` | tangent: the counts are right and only the caller column reads wrong |
  | **P7**: [Copy trusts builder's .git](#park-list) | step 15 reads the git directory from a file the builder can write | blocker: a builder-written `.git` file can steer the harness's copy at the hidden tests, which keyframes C12 (hidden-holdout) forbids |

  **Recommendation**: Reply `looks good` to record P4, P5 and P6 as tangents and P7 as a blocker, which adds one step to fix the copy's git directory before a release. `own_git_state` reads `gitdir:` from the build root's `.git` and then `commondir` from wherever that points, and copies the result into the copy with volley's own reach; a builder can write both files inside its build root and aim them at the state root or a sibling run. The fix is to accept only a git directory that is `<common>/worktrees/<name>` by real path, with neither path inside a kept-out or denied root, and to leave `.git` out of the copy otherwise. After that step, run one send-back through runciter before you cut the release, since the rebuild path and the sealed runs directory were never run against runciter's own layout.

  **1.** Step 14 landed a hair off, and made three choices the plan did not name

  The checkpoint flagged `test/unit/claude_cli_permissions.test.ts`, `test/unit/landlock.test.ts` and `test/unit/seatbelt.test.ts` as outside the seam and the reach. Each holds new assertions for a deny list the step changed, and the step's own proof command runs the Seatbelt file, so I kept them. `test/unit/protocol.test.ts` gained one assertion too, inside the reach. The source also reached past the seam, inside the reach: `src/phases.ts` (the gate check's confinement), `src/builder.ts`, `src/verifier/run.ts`, `src/preflight.ts`, `src/claude_cli_permissions.ts` and `src/protocol/serve.ts`.

  The first choice is where the sealed directory lives. The plan's seam pointed at a config field. Every `VolleyConfig` key is also an arms-file setting in `src/matrix.ts`, so a key would have let a config file or a sweep set it. It is an option of `resolve_config` that only protocol mode passes, and the resolved config carries it as `sealed_roots`. `denied_roots` in `src/types.ts` is the one list every guard reads: the config's probe, the gate check's and the harness's re-runs' confinement, a contained builder's Landlock launch, and the `claude_cli` builder's sandbox deny list. Outside the protocol the config has no such key.

  The second is a refusal the plan did not ask for. volley makes every seat's copy in the temporary directory. If the run directory's parent holds the temporary directory, sealing it would lock every seat out of its own copy, and the run would fail after it had spent. So that case is refused with exit 2 before any seat is called, beside the workspace refusal the plan named. A run whose `run_dir` sits directly in `/tmp` is the case this hits.

  The third is `src/sandbox.ts`, which the plan listed and I left alone. A container is handed this run's state directory and nothing else of the state root, so no sibling run is ever mounted in it.

  The workspace refusal applies to every protocol run, with or without `--verify always`. A run without the flag still holds no check and no seat out of anything, here as before.

  **2.** The rebuild's seeds: where each of the five is read, and three calls I made

  D9 (base-is-the-seed) names five seeds. Three already came from the run's baseline commit: the verifier's seed checkout, the standing tests, and the change set. Step 11 makes that baseline the given revision when the build root is past it, so those three follow with no other change. The other two read a copy of the live tree: the contract seat and the tester (its session and its seed check). On a rebuild both now read one checkout of the baseline with the build root's install linked in, through `with_base_checkout` in `src/phases.ts`, which the verifier's seed uses too.

  "Past it" is D19 (base-only-when-differs) to the letter: `HEAD` is another commit, or `git status` shows a tracked file changed. Untracked files do not count. It is measured on the build root, so under `--worktree` an uncommitted change in the workspace does not make a rebuild.

  Call one: a restart under `--worktree` goes back to the worktree's own starting commit, not the baseline. The worktree's branch began at the workspace's `HEAD`. Going back past it would drop the caller's commits from the branch a converged run squash-merges back, and the merge could conflict. Restart is not one of D9's five seeds, so I read this as inside the plan, but it is a judgment.

  Call two: D16 (taken-path-stands-down) had no step, and I built it in step 11, since that is where the tester starts writing against the baseline. On a rebuild a visible test whose path the build root holds with other content is moved to the untested list with a warning that names the file. A hidden test's files are written over whatever is in their way already, so none needed standing down.

  Call three: a run without `--verify always` reads no baseline at all, not even to check it is a commit. That keeps the plain arm exactly what it was (keyframes C4 (baseline-arm-stays)).

  Step 12's seed gate change is small: on a rebuild a red seed gate warns and goes on, keeping the red seed on the state so the rule that stops a half after two rounds red the same way still reads it. Because the gate is not run on the baseline, a `cannot_verify` that names the gate is still judged against the worktree's gate, not the baseline's.

  One thing the tests showed that the spec's account did not: with no baseline, a rebuild over a passing first attempt does not always end `cannot_verify`. When every tester test passes on the seed, each is rejected as testing nothing new, the check has no test to run, and the run ends failed. The protocol test for a null `base_commit` asserts that.

  Not covered: under the host half (`volley contain`) the tester's seed is the host half's own, so a contained rebuild's tests are still judged against the first attempt. That is park P4.

  **3.** The ledger's reader: what three levels means, and what the proof's five runs are

  `find_use_ledgers` reads a `ledger.jsonl` at level one (the directory's own), level two (in a directory beneath it) and level three (`<dir>/<run>/volley/ledger.jsonl`), and opens nothing deeper. A link is skipped whether it points at a directory of runs, a state root or a ledger file. The directory named on the command line is followed if it is itself a link, since the person named it.

  A mark finds its root by looking for the run id in each ledger. A run id in none is refused with how many ledgers were read. A run id in two is refused with both roots named, and `--state-dir` picks one. Marking still obeys each ledger's own rules, so a second mark needs `--force`.

  `lessons` takes `--under` as well. D17 (ledger-read-under) named `volley ledger` and `volley ledger mark` only. Without it, a lesson kept through `mark --under` would be listed by no command short of naming its run's root, so I added it. It is about fifteen lines and easy to take out.

  The proof's five runs are ledger entries written by `record_use_run`, the function a run calls when it ends, each under its own `<runs>/<id>/volley`, then marked through the CLI as a child process. They are not five live protocol runs.

  While writing the README I found that a protocol run is recorded as caller `api`, because `src/protocol/serve.ts` passes no caller. So `volley ledger --under` will list runciter's runs as `api`. The counts are right. That is park P6.

  **4.** The two copy fixes: what each costs, and how the pnpm cause was shown

  Step 15 turns a linked worktree's copy into a repository of its own: the main repository's git directory, less its `worktrees/`, with the worktree's `HEAD` and index put in, and `core.bare` set false so a worktree of a bare repository works. The object store is copied for each copy, cloned where the filesystem can. A plain repository's copy has always paid that, and the harness makes a fresh copy for every re-run, so on a filesystem without cloning a large repository will be slow here. A `.git` file whose directory can't be read is taken out of the copy and listed as left out, so git there never reaches the real repository.

  Step 16 reproduced the cause before changing anything, first by hand and then in a test with a real `pnpm install`. A copy is the same install at another path. pnpm's state file beside it names the old path, so `pnpm run` installs again first, which rewrites that file to name the copy. That rewrite is what the test reads. The test has to drop `pnpm_config_verify_deps_before_run` from its own environment first, because pnpm hands that setting to everything it starts, the test runner included. This is also why the bug hid: volley started by pnpm inherits the setting, and runciter starts volley directly.

  The setting now goes wherever a command runs in a copy of a build with a pnpm install: the verifier's commands, every harness re-run, and also the tester's seed check, the hidden tests, the standing tests' re-run and the holdout, which the proof did not list but which run in copies too. The gate check runs in the build root and is unchanged. The new tests run `pnpm install --offline` with no dependency and are skipped where pnpm is not on the path. The host half's own commands are not covered, which is park P5.

  **5.** What was proved, and what was not

  After the range landed, an automated security review flagged `own_git_state` in `src/build_copy.ts`. The build root's `.git` file is the builder's to write. It names a git directory, whose `commondir` file names the directory the harness then copies into the copy's `.git`. A builder can write a `.git` that names a directory inside its own build root, with a `commondir` that points at the state root or, under the protocol, a sibling run. The harness is not confined, so it would copy the hidden tests into the copy, and code the builder wrote runs in copies: the re-runs, the hidden tests and the standing tests' re-run, whose output can reach the next builder. Before step 15 the copy held only the pointer file, so this path is new with it. It is park P7.

  Every step's proof command passed at its checkpoint, and the full check (types, lint, structure, dead code, duplication, links, keyframes, and the whole test suite) was green at each of the six. `keyframes.md` was not touched.

  Proved with the real thing on this Mac: `sandbox-exec` keeping a command out of a sibling run's hidden test and ledger; git in a copy of a real linked worktree; pnpm reinstalling in a copy and not reinstalling with the setting.

  Held by argv and config only, with no live run: the Landlock deny list for a contained builder and a Linux check, and the Claude Code sandbox's `deny_read_paths` for a `claude_cli` builder.

  Not run at all: a rebuild through runciter itself. The protocol tests drive `serve_protocol` on the mock engine with a real git worktree, a real check and real copies.

  The CHANGELOG's `Unreleased` section now has six entries for this build's last three ranges, and the README has "A rebuild" under the runciter section and `--under` under the ledger.

- 2026-12-01 — step 17 checkpointed · 2138d3218 — fix(copy): take a copy's git state only from a checked git directory (11m)

  **Summary**: A copy now takes git state only when four things hold by real path: the git directory is `<common>/worktrees/<name>`, it names this build root's `.git` back, the common directory holds a real `HEAD`, `objects/` and `refs/`, and the common directory neither holds nor lies in the build root or a kept-out root. Anything else gets a copy with no `.git`, listed as left out. Three things are yours to rule on before a release. First, D26 (copy-git-dir-checked) is bent in one place: every caller keeps the workspace out, and under `--worktree` the common directory is `<workspace>/.git`, so a kept-out root's own `.git` is allowed and nothing else inside it is. Second, step 15's three worktree tests kept their repository inside the kept-out `outside` directory, which D26 forbids, so I moved the fixture's repository beside the build root; their assertions are unchanged. Third, the check sees only the `keep_out` a caller passes, and the protocol's denied roots are not in it (parked as P8).

  1. D26 is bent for a kept-out root's own `.git`
  2. Step 15's fixture kept its repository in a kept-out place
  3. The git directory must name this build root back
  4. A worktree's own files are no longer read through a link
  5. What the tests show, and that they fail on step 15's source

  **Readout**:

  ```text
  check        green: 1 of 1 checks
  proof        met: `pnpm vitest run test/unit/build_copy.test.…` · exit 0 · 10.8s
  decisions    bent: D26 (copy-git-dir-checked), one place in a kept-out root allowed
               → a kept-out root's own `.git`, which is where `--worktree` puts the common directory
  constraints  7 of 7 honored
  plumb        seam 2 · reach 0 · out 0
  diff         +319 -22 across 2 files
               - src/build_copy.ts +104 -17
               - test/unit/build_copy.test.ts +215 -5
  spent        11 min · 3 turns · 114s gate · green first run
  ```

  **Verdict**: ○ Out of plumb (decisions bent)

  **Recommendation**: Read sections 1 and 2 before a release, then approve. The check holds the three cases the proof names plus two it did not, and the one bend is the narrowest rule that keeps `--worktree` copies working; P8 (the denied roots that never reach `keep_out`) is the thing I would settle before calling C12 (hidden-holdout) closed under the protocol.

  **1.** D26 is bent for a kept-out root's own `.git`

  D26 says the common directory may not be inside a kept-out root. Read to the letter, that takes git state away from every copy under `--worktree`: `src/phases.ts` passes `keep_out: [config.workspace, run_state_dir(config)]`, and `create_worktree` hangs the build root off `<workspace>/.git`. So `checked_git_dirs` allows exactly one place inside a kept-out root, the root's own `.git` by real path. The reasoning: a plain copy of that root would carry the same directory, the copy takes only that directory and not its siblings (the legacy `<workspace>/.volley` state is a sibling, and is kept out on its own besides), and a state root holds no `.git` the builder could have registered a worktree in. A test holds both halves: a kept-out workspace's own `.git` gives git state, and a kept-out root one level further up gives none. If you would rather keep D26 to the letter, the callers must stop passing the workspace in `keep_out` for this check, which is outside this step's seam.

  **2.** Step 15's fixture kept its repository in a kept-out place

  `linked_worktree` made the main repository at `at.outside/first`, and each of step 15's worktree tests passes `keep_out: [at.outside]`. Under D26 that layout is a refusal, so all three went red the moment the check landed. I moved the fixture's repository to `repos/` beside the build root (a third argument names another home when a test wants one) and changed no assertion. The old layout is now a refusal test of its own: a real worktree whose repository lies in a kept-out root gets no `.git`. This is a test I changed to get green, so it is the first thing to read in the diff.

  **3.** The git directory must name this build root back

  Not in D26's words, added because the shape check alone leaves a hole: `.git` could name `<any repository>/.git/worktrees/<other>`, a real worktree's git directory of some other repository on the machine, and the harness would copy that repository's objects into a copy builder-written code runs in. `git worktree add` writes `<gitdir>/gitdir` naming the worktree's `.git`, so the check requires it to resolve to this build root. The cost: a worktree moved by hand and never repaired (`git worktree repair`) gets a copy with no `.git`, which is the safe side.

  **4.** A worktree's own files are no longer read through a link

  Step 15 copied `HEAD`, `index`, `ORIG_HEAD` and the rest out of the worktree's git directory with `copyFileSync`, which follows links, and the builder can write that directory (git does on every commit). A link at `ORIG_HEAD` to a hidden test would have put its text in the copy's `.git`. Each is now copied only when it is a plain file. The common directory's copy already dropped links.

  **5.** What the tests show, and that they fail on step 15's source

  Seven new tests, each built so one rule alone refuses: a crafted git directory in the build root with `commondir` at a kept-out root (absolute, relative, and through a link); a real worktree whose common directory is a kept-out root, holds one, or lies in one; a common directory that is no git directory, with two of three names, and with a linked `refs`; a git directory one level too deep, under `modules/`, and a real one whose `commondir` was turned; another checkout's git directory; and the linked `ORIG_HEAD`. Each refusal asserts no `.git`, `.git` in `left_out`, and a marker string absent from every file in the copy. Run against step 15's `src/build_copy.ts`, six of the seven fail; the seventh is the `--worktree` allowance, which passes on both.

- 2026-12-01 — step 18 checkpointed · 5d32929f1 — fix(copy): keep every copy out of the run's denied roots (17m)

  **Summary**: Every copy made under a run now builds its `keep_out` from one function, `run_keep_out(config, also)`, which appends the state root and each sealed root to what the caller kept out before. Two call sites could not take the list in `keep_out` as the proof words it, and one small edit landed outside the seam to handle the first: a hidden test's copy is made under the state root on purpose, so putting that root in `keep_out` would refuse every hidden run. Those copies take the denied roots in a new optional `no_git_from` field instead, passed through `src/hidden_tests.ts` (four lines, outside the seam). The check is green, and the new protocol test fails without the wiring.

  1. The hidden run's copies sit inside the denied roots, so they get `no_git_from`, not `keep_out`
  2. The hidden-test container has no config, so it keeps out two stand-ins
  3. The call sites, and what the tests reach
  4. One thing parked: a denied root's own `.git` still passes

  **Readout**:

  ```text
  check        green: 1 of 1 checks
  proof        met: `pnpm vitest run test/unit/build_copy.test.…` · exit 0 · 23.1s
  decisions    4 of 4 honored
  constraints  7 of 7 honored
  plumb        seam 7 · reach 1 · out 0
  diff         +308 -23 across 8 files
               - src/build_copy.ts +34 -3
               - src/flow.ts +3 -2
               - src/hidden_host.ts +9 -3
               - src/hidden_tests.ts +4 -0
               - src/phases.ts +11 -8
               - test/integration/protocol_cli.test.ts +115 -5
               - test/integration/verifier_seat.test.ts +65 -1
               - test/unit/build_copy.test.ts +67 -1
  spent        17 min · 2 turns · 132s gate · green first run
  ```

  **Verdict**: ● Plumb

  **Recommendation**: Approve, after a look at sections 1 and 2. The denied roots now reach every copy a run makes, with two places where the list arrives by another route than the proof's wording, and both are choices you may want made differently before a release: whether `no_git_from` is the right shape for the hidden run, and whether the hidden-test container's two stand-ins are enough.

  **1.** The hidden run's copies sit inside the denied roots, so they get `no_git_from`, not `keep_out`

  `keep_out` does two jobs in `with_build_copy`: it fences where the private directory may be, and since step 17 it is what a linked worktree's git directory is checked against. A hidden test's copy is made at `<state root>/.hidden-runs/`, out of the builder's reach, and under the protocol that is inside the sealed root too (`<run_dir>/volley` under `dirname(run_dir)`). Handing either root to that call in `keep_out` makes the fence refuse the copy, and the run loses its hidden tests.

  So `CopyOptions` gained `no_git_from?: string[]`: roots the git check reads exactly as it reads `keep_out`, which the fence ignores. `run_hidden` in `src/phases.ts` passes `no_git_from: run_keep_out(config)` and keeps its `keep_out` as it was. The pass-through needed a field on `HiddenRunOptions` and one spread in `run_hidden`, both in `src/hidden_tests.ts`, which is in neither the seam nor the stored reach. I made the edit rather than stop, since nothing lands before this pause and the alternative was to leave that one call unchecked. Dropped along the way: letting a caller's own `temp_root` exempt a kept-out root, which would have undone the fence four existing tests hold.

  **2.** The hidden-test container has no config, so it keeps out two stand-ins

  `run_hidden_test_inside` in `src/hidden_host.ts` runs in a hardened container with the build read-only, the test's own folder and a tmpfs. No `ResolvedConfig` reaches it and no run's state is mounted, so `denied_roots(config)` cannot be computed there. It passed `keep_out: []`; it now passes `[SANDBOX_STATE_ROOT, <the test's folder>]`, the two places in that container where hidden material is or could be. The request that starts it comes from the builder's container and is read as untrusted, so I did not carry a list in the request. This is my reading of D27 for a call it names but cannot literally cover, and it is the part most worth a second look.

  `run_tests_seat`, the other call in that file, has a config and now uses `run_keep_out(config, [config.workspace])`.

  **3.** The call sites, and what the tests reach

  Wired through `run_keep_out`: in `src/phases.ts` the tester and its seed check, the contract seat's copy, the review seat, the verifier and its re-runs, the standing tests' re-run, the harness re-runs and holdout (`copy_run_options`), and the base checkout on a rebuild; in `src/flow.ts` the `volley verify` contract checkout and verifier; in `src/hidden_host.ts` the seat container. Every other `with_build_copy` call (`tester/run.ts`, `tester/seed_check.ts`, `verifier/run.ts`, `verifier/reproduce.ts`, `review/run.ts`, `standing_tests.ts`, `holdout.ts`, `hidden_tests.ts`) takes its list from one of those callers.

  The new protocol test runs a full run over a real linked worktree whose repository sits in the runs' directory. Each of the four seats reads `.git/HEAD` in its copy and finds none, the verifier's prompt lists `.git` as left out, and every command that ran beside a `.git` ran in the worktree itself. A second run with the repository outside the sealed root gets copies that are repositories, as before. Removing the wiring one site at a time, the test fails for the contract seat, the tester, the verifier and the hidden run. It does not notice the standing tests' re-run or `copy_run_options`, which this scenario never drives into a copy with a `.git` to see; those two are wired and read, not exercised. Neither `hidden_host.ts` call has a test of this behavior.

  **4.** One thing parked: a denied root's own `.git` still passes

  Step 17 allows one place inside a kept-out root: that root's own `.git`, which `--worktree` needs for the workspace. The rule applies to every kept-out root, so a repository whose top level is the sealed root itself would still give its `.git` to a copy. What comes along is that repository's git state and not a run's files, so I left it and parked it.
