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

**Current step:** 9 — feat(summary): list the tester's kept tests on the run's record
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
- ☐ 9. feat(summary): list the tester's kept tests on the run's record
- ☐ 10. docs(keyframes): say what a kept test is
- ☐ 11. feat(run): take a baseline revision as a full run's seed
- ☐ 12. feat(protocol): judge a rebuild against workspace.base_commit
- ☐ 13. feat(ledger): count and mark runs across many state roots
- ☐ 14. fix(protocol): keep every seat and the check out of all runs
- ☐ 15. fix(copy): give a worktree's copy git state of its own
- ☐ 16. fix(verifier): keep pnpm from reinstalling in a copy of a real install

## Park list

> Mid-step, every new problem / idea / "ooh what if" lands HERE, untouched, and you
> go straight back to the step. Acting the instant an idea arrives is the disease.
> Capture is one line (`/plumbbob:park` composes it). Harvest happens only at the boundary.

- [x] test/integration/narrow_rounds.test.ts:285 flakes: it asserts the narrow prompt has no 'S1', but the prompt carries mkdtemp paths whose random suffix can hold 'S1'; match the item form (e.g. '- S1:') instead
- [x] git fails in the verifier's copy when the workspace is a git worktree: the copy's .git file points at the worktree's gitdir outside the copy, so git diff and git status fail and items read cannot_verify (C2, C3, S5 on a live runciter run, 2026-11-30)
- [x] in the verifier's shell pnpm vitest tried to install from the network and was denied, so an item that runs the project's tests read cannot_verify (C1 on the same live runciter run)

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
