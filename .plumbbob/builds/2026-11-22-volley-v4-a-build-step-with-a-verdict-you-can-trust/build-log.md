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

# Build log: volley v4: a build step with a verdict you can trust

**Current step:** 5 — refactor(workspace): one throwaway build copy for every seat
**Heavy check:** checkride (set a "check" key in .plumbbob/settings.json to override)

## Steps

*(Mirror of intent.md's Steps, with live status; CLI-maintained, not hand-edited.
`build`/`checkpoint`/`revert` re-render this from intent.md, and set the Current step
line above. Only ONE step is in flight; a step is done only after a checkpoint:
check green + checkpoint taken, via `/plumbbob:verify` or `/plumbbob:build`.)*

- ☑ 1. docs(keyframes): v4 intent and constraints, for approval
- ☑ 2. chore(deps): fascicle 0.19.1
- ☑ 3. chore(deps): checkride 0.25.0
- ☑ 4. feat(loop): `--critic none`, a builder gated by the check alone
- ☐ 5. refactor(workspace): one throwaway build copy for every seat
- ☐ 6. feat(contract): the item schema, the keyframes form and the cap
- ☐ 7. feat(contract): the contract seat reads the goal and the seed
- ☐ 8. feat(verifier): the result schema and the reproduction check
- ☐ 9. feat(verifier): the verifier seat, a shell in a throwaway copy
- ☐ 10. feat(verdict): the harness tally and the evidence archive
- ☐ 11. feat(cli): `volley verify`, the contract and verifier on a build
- ☐ 12. feat(driver): stage 0 subjects from the banks
- ☐ 13. feat(driver): stage 0 run and report over `volley verify`
- ☐ 14. docs(research): stage 0's calibration result and label sheet
- ☐ 15. feat(driver): the experiment plan, arms by tasks by runs
- ☐ 16. feat(driver): arms one and two, a single builder and a retry
- ☐ 17. feat(driver): the runner, one task-run in a fresh container
- ☐ 18. feat(driver): the Terminal-Bench 2 adapter through Harbor
- ☐ 19. feat(driver): SWE-rebench and NL2Repo-Bench adapters
- ☐ 20. feat(driver): paired analysis with a bootstrap interval
- ☐ 21. docs(research): stage 1's trial of three sources and the pick table
- ☐ 22. feat(tester): one test per contract item, from the contract and seed
- ☐ 23. feat(tester): the seed check rejects a test that passes or can't run
- ☐ 24. feat(tester): lock accepted tests and undo a builder's edit
- ☐ 25. feat(tester): the hidden share, run at verdict time
- ☐ 26. feat(builder): flag a test that conflicts with the goal
- ☐ 27. feat(loop): the full run under `--verify always`
- ☐ 28. feat(review): the read-only review seat, findings as leads
- ☐ 29. feat(verifier): leads go to the verifier, the rest to a ledger
- ☐ 30. feat(loop): narrow rounds, a regression re-run with no model call
- ☐ 31. feat(loop): three rounds, one restart with a fresh builder, then stop
- ☐ 32. feat(verdict): the four statuses and their exit codes
- ☐ 33. feat(render): the verdict in the summary, `--json` and on stderr
- ☐ 34. refactor(cli): retire `--tester` and `--critic-prefilter`
- ☐ 35. feat(driver): arm three, the full run
- ☐ 36. feat(driver): a hard dollar cap for a stage
- ☐ 37. docs(research): cost per verify pass and the stage 2 budget sheet
- ☐ 38. feat(protocol): runciter criteria in as items, the verdict out
- ☐ 39. feat(cli): `--items`, a caller's items from a file
- ☐ 40. feat(acp): the full run from Zed, the verdict as the turn's summary
- ☐ 41. feat(ledger): the real-use ledger and `volley ledger mark`
- ☐ 42. docs(readme): v4 in the README and the CHANGELOG

## Park list

> Mid-step, every new problem / idea / "ooh what if" lands HERE, untouched, and you
> go straight back to the step. Acting the instant an idea arrives is the disease.
> Capture is one line (`/plumbbob:park` composes it). Harvest happens only at the boundary.

- [x] after v4 stage 1: try a gated outer loop that proposes small harness edits (arXiv 2611.22299) and accepts one only if the stage-1 driver shows no regression on a disjoint validation pool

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

- 2026-11-23, at the step 2 boundary: 1 parked idea, classified.
- **tangent**: park 1 · after v4 stage 1: try a gated outer loop that proposes small harness edits (arXiv 2611.22299) and accepts one only if the stage-1 driver shows no regression on a disjoint validation pool → it waits on stage 1's driver, which range 4 builds, and nothing in steps 3 to 13 depends on it

## Log

*(The build's history, oldest first. `plumbbob checkpoint` appends an entry here
every time a step lands (via `/plumbbob:build` or `/plumbbob:verify`): the dated line,
and beneath it the pause as you approved it, so this fills in as you go, not at the
end, and an older step's detail is a scroll away. Add your own decision/event lines too: this is what
you point at to say "I did that: the LLM helped, but those were my calls."
`/plumbbob:finish` reads this for the report; `plumbbob finish` commits it with the build
folder, so it rides the branch into the PR.)*

- 2026-11-23 — plan committed · 44d3c5092

  **Recommendation**: Approve it. All 28 questions are settled, every step cites the decision it builds, and the ranges now stop where Rob launches a long run and again where he reads its result. Three things remain and none blocks range 1: step 27 wants splitting before range 8, the hidden-test spike could move earlier, and four decisions depart from the spec's text.

  **1.** Step 27 is the whole topology in one step (seam of 12 files)

  It wires five seats into the flow, adds the `--verify` flag, drops the critic under it, counts
  cost per seat, redraws the diagram and carries the contract, tests and refuted list across a
  resume. A reviewer can't hold that in one pass, and the baseline arm (C2 (baseline-holds)) is
  most at risk exactly here. It splits in three: the flag and the flow with resume refused, then
  resume, then cost and the diagram. The split adds two steps, numbered 43 and 44 and ordered
  after 27 with `plumbbob order`, inside range 8. It is not written; say "split 27" to have it.

  **2.** Two decisions still rest on a spike nobody has run (D30 (second-user-shell), D42 (host-builder-sandboxed))

  Both say where hidden tests are safe from a builder, and both hold only if the spike at range
  6's stop shows they do. If either fails, step 25 has no design, and stage 2 (a contained local
  builder) or stage 3 (a `claude_cli` builder on the host) runs without hidden tests. Running the
  spike before range 2 instead of at range 6 would cost an afternoon and remove the risk from
  everything after it.

  **3.** The refine pass settled twelve holes by lean, and four of them change what the spec says

  D33 (pass-reproduced) checks `pass` commands, D38 (constraint-guards) keeps a test that is green
  on the seed, D39 (verify-seat-flags) removes the critic under `--verify always`, and D41
  (repeat-restarts) reorders the spec's stop rules. Each is recorded with its reason, and the spec
  file itself is unchanged. If the spec should say the same, that is an edit to
  `research/specs/volley-spec-v4.md` outside this plan.

- 2026-11-23 — step 1 checkpointed · 64b0f549b — docs(keyframes): v4 intent and constraints, for approval (1 plan edit, 83m)

  **Summary**: keyframes.md now reads as the plan's table says, with one change Rob approved at the pause: the run's hidden tests fold into C12 (hidden-holdout) instead of a new C13, because keyframes caps a plan at 12 constraints. `keyframes check --strict` passes with no findings, 1976 of 2000 words.

  1. C13 folded into C12, and the plan's citations follow it
  2. C1 carries a carve-out for today's `--tester`
  3. P4 is P4 (no-model-preference); old slugs stay in research/

  **Readout**:

  ```text
  check        green: 1 of 1 checks
  proof        met: `pnpm exec keyframes check --strict` · exit 0 · 0.8s
  decisions    2 of 2 honored
  constraints  8 of 8 honored
  plumb        seam 1 · reach 0 · out 0
  plan         edited during the step: intent.md +5 -6
  diff         +33 -24 across 1 file
               - keyframes.md +33 -24
  spent        83 min · 3 turns · 43s gate · green first run
  ```

  **Verdict**: ◐ A hair off (plan edited)

  **Recommendation**: Land it and run range 2. The wording is approved and the strict check is green.

  **1.** C13 folded into C12, and the plan's citations follow it

  C12 (hidden-holdout) now also says a run's own hidden tests gate the verdict and the builder learns only which item failed, with `review` added to its held-by. In intent.md the table row, the plan's C4 (nothing-hidden-leaks), step 1's proof, range 1's stop and step 25's proof (which now moves C12's `review` held-by to its test) name C12. The spec's appendix copy keeps the original C13 wording.

  **2.** C1 carries a carve-out for today's `--tester`

  Today's `--tester` writes a failing test into the build root, so C1 (only-the-builder-changes-the-build) names it as the exception until it is retired; step 34 should drop that sentence.

  **3.** P4 is P4 (no-model-preference); old slugs stay in research/

- 2026-11-23 — step 2 checkpointed · 50cdea2cc — chore(deps): fascicle 0.19.1 (1 plan edit, 6m)

  **Summary**: fascicle is on 0.19.1 (exact pin, lockfile updated) and the full gate is green with no change under `src/`. At Rob's direction the proof lines for steps 2 and 3 in `intent.md` now grep `'fascicle[ @]0\.19\.1'` and `'checkride[ @]0\.25\.0'`, since pnpm 11 prints `name@version`; step 2's proof now passes.

  1. The bump moved one line and the lockfile, and the gate stayed green
  2. The proof lines were fixed in intent.md at Rob's direction

  **Readout**:

  ```text
  check        green: 1 of 1 checks
  proof        met: `pnpm ls fascicle --depth 0 | grep -qE 'fasc…` · exit 0 · 0.4s
  decisions    1 of 1 honored
  constraints  8 of 8 honored
  plumb        seam 2 · reach 0 · out 0
  plan         edited during the step: intent.md +2 -2
  diff         +10 -7 across 2 files
               - package.json +1 -1
               - pnpm-lock.yaml +9 -6
  spent        6 min · 2 turns · 44s gate · green first run
  ```

  **Verdict**: ◐ A hair off (plan edited)

  **Recommendation**: Approve to land step 2. The proof passes and the gate is green; step 3 will run on the fixed proof line.

  **1.** The bump moved one line and the lockfile, and the gate stayed green

  `pnpm add fascicle@0.19.1 --save-exact` changed `package.json` from 0.17.7 to 0.19.1 and updated `pnpm-lock.yaml`. `plumbbob check` passed 8 of 10 slots (docs and spell are disabled in `checkride.config.json`). `git diff -- src/` is empty, so D1 (upgrade-first) holds.

  **2.** The proof lines were fixed in intent.md at Rob's direction

  pnpm 11.1.2 prints `└── fascicle@0.19.1`, which the old `grep -q 'fascicle 0.19.1'` never matched. Both step 2's and step 3's proofs now use `grep -qE` with `[ @]`, which accepts either form. `plumbbob export` still refuses on 21 findings about future steps' seam paths that don't exist yet (for example step 39's `src/contract/run.ts`); that refusal predates this edit and `check` stays green.

- 2026-11-23 — step 3 checkpointed · 81b932e72 — chore(deps): checkride 0.25.0 (4m)
- 2026-11-23 — step 4 checkpointed · cdfa33c0a — feat(loop): `--critic none`, a builder gated by the check alone (8m)
