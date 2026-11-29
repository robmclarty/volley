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

**Current step:** 7 — docs(protocol): the README and CHANGELOG for the 0.5.1 words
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
- ☐ 7. docs(protocol): the README and CHANGELOG for the 0.5.1 words
- ☐ 8. fix(seats): tell the seats the tester's files are the run's own
- ☐ 9. feat(summary): list the tester's kept tests on the run's record
- ☐ 10. docs(keyframes): say what a kept test is
- ☐ 11. feat(run): take a baseline revision as a full run's seed
- ☐ 12. feat(protocol): judge a rebuild against workspace.base_commit
- ☐ 13. feat(ledger): count and mark runs across many state roots
- ☐ 14. fix(protocol): keep every seat and the check out of all runs

## Park list

> Mid-step, every new problem / idea / "ooh what if" lands HERE, untouched, and you
> go straight back to the step. Acting the instant an idea arrives is the disease.
> Capture is one line (`/plumbbob:park` composes it). Harvest happens only at the boundary.

- [ ] test/integration/narrow_rounds.test.ts:285 flakes: it asserts the narrow prompt has no 'S1', but the prompt carries mkdtemp paths whose random suffix can hold 'S1'; match the item form (e.g. '- S1:') instead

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

- (none yet)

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
