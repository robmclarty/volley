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

**Current step:** none (at the boundary)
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
- ☑ 5. refactor(workspace): one throwaway build copy for every seat
- ☑ 6. feat(contract): the item schema, the keyframes form and the cap
- ☑ 7. feat(contract): the contract seat reads the goal and the seed
- ☑ 8. feat(verifier): the result schema and the reproduction check
- ☑ 9. feat(verifier): the verifier seat, a shell in a throwaway copy
- ☑ 10. feat(verdict): the harness tally and the evidence archive
- ☑ 11. feat(cli): `volley verify`, the contract and verifier on a build
- ☑ 12. feat(driver): stage 0 subjects from the banks
- ☑ 13. feat(driver): stage 0 run and report over `volley verify`
- ☑ 22. feat(tester): one test per contract item, from the contract and seed
- ☑ 23. feat(tester): the seed check rejects a test that passes or can't run
- ☑ 24. feat(tester): lock accepted tests and undo a builder's edit
- ☑ 25. feat(tester): the hidden share, run at verdict time
- ☑ 26. feat(builder): flag a test that conflicts with the goal
- ☑ 27. feat(loop): the full run under `--verify always`
- ☑ 28. feat(review): the read-only review seat, findings as leads
- ☑ 29. feat(verifier): leads go to the verifier, the rest to a ledger
- ☑ 30. feat(loop): narrow rounds, a regression re-run with no model call
- ☑ 31. feat(loop): three rounds, one restart with a fresh builder, then stop
- ☑ 32. feat(verdict): the four statuses and their exit codes
- ☑ 33. feat(render): the verdict in the summary, `--json` and on stderr
- ☑ 34. refactor(cli): retire `--tester` and `--critic-prefilter`
- ☑ 38. feat(protocol): runciter criteria in as items, the verdict out
- ☑ 39. feat(cli): `--items`, a caller's items from a file
- ☑ 40. feat(acp): the full run from Zed, the verdict as the turn's summary
- ☑ 41. feat(ledger): the real-use ledger and `volley ledger mark`
- ☑ 42. docs(readme): v4 in the README and the CHANGELOG
- ☑ 46. feat(driver): stage 0 pairs held by a ruling
- ☑ 47. feat(verifier): localhost and named LAN hosts under the macOS sandbox
- ☑ 48. feat(sandbox): the builder's shell under Landlock, the state root out of reach
- ☑ 49. feat(check): the full run's gate check with the state root out of reach
- ☑ 50. feat(sandbox): D55's fallback, the hidden tests held on the host and run in a second container
- ☑ 51. feat(verifier): a pass counts only when its command fails on the seed
- ☑ 52. fix(acp): the tester's tests asked for and held under acp
- ☑ 53. feat(verdict): a standing test the builder changed, re-run in its seed form
- ☑ 54. feat(verdict): attention reasons in the verdict, the threshold left to the caller
- ☑ 55. feat(ledger): a lesson kept with a marked run, printed as a proposed item
- ☑ 56. feat(loop): the gate checked on the seed before any seat is called
- ☑ 57. feat(loop): a red seed whose failure hasn't changed stops for a person
- ☑ 58. feat(cli): a caller's line kept as a constraint
- ☑ 59. fix(verifier): pnpm through corepack in the verifier's sandbox
- ☑ 60. fix(worktree): a workspace package's node_modules linked too
- ☑ 61. fix(verify): the gate's own command runs in a seat's copy, and an item that names it takes the gate's result
- ☑ 62. fix(worktree): the root install a directory of links, so a sandboxed builder's tools write inside the build root
- ☑ 63. fix(verifier): the harness's re-runs of a verifier's commands held as the check is

## Park list

> Mid-step, every new problem / idea / "ooh what if" lands HERE, untouched, and you
> go straight back to the step. Acting the instant an idea arrives is the disease.
> Capture is one line (`/plumbbob:park` composes it). Harvest happens only at the boundary.

- [x] after v4 stage 1: try a gated outer loop that proposes small harness edits (arXiv 2611.22299) and accepts one only if the stage-1 driver shows no regression on a disjoint validation pool
- [x] a sandboxed claude_cli verifier's Bash can't read $HOME, so a toolchain installed there (nvm, pyenv, cargo, a pnpm store) won't run and its items come back cannot_verify: decide whether the verifier takes extra read paths
- [x] the reproduction check re-runs a claude_cli verifier's commands on the host with no sandbox, though the seat itself ran sandboxed: decide whether re-runs should be held the same way (same trust as the check today)
- [x] D39's --verify-provider, --verify-url and --verify-model are built by no step yet: steps 7 and 9 ride the critic's provider with --contract-model and --verifier-model only, so step 11 or 27 has to add them
- [x] one of two live verifier sessions on fascicle 0.19.2 listed only StructuredOutput in result.tool_calls though its report quoted code it must have read: check before step 10 archives tool calls as evidence
- [x] verifier sandbox NO_PROXY: Claude Code's sandbox lists the private ranges in NO_PROXY, so curl to an allowlisted LAN *IP* goes direct and is refused; drop them for the seat if curl-by-IP matters (NODE_USE_ENV_PROXY=1 was set in step 47 at Rob's ask, so Node's fetch already gets through)
- [x] hidden tests run the builder's code unsandboxed on the host (as the holdout and the check do), so build code that copies what it finds at test time into the workspace would carry a hidden test to the next session: decide whether hidden runs go under the claude_code sandbox or a write-restricted sandbox-exec
- [x] the review seat's spend joins the run total but has no review_cost_usd counter of its own; step 33 (render) is the natural home
- [x] the review reads the whole diff from the baseline, so the harness-placed visible red-first tests show as added files it could raise leads on; consider filtering them out of the review's patch
- [x] a resumed --worktree run starts from a fresh checkout of HEAD: the interrupted run's teardown discards its worktree, so the builds before the stop are lost while their feedback is still handed to the next builder (seen at step 31; older than v4)
- [x] a full run's builder prompt says ITERATION: n by the run's count, so the fresh builder after a restart is told it is on iteration 4 over a seed; src/builder.ts could number it from the restart (seen at step 31)
- [x] a repeat after the full run's restart could stop the run at once as needs_person, instead of running its second half to the cap first (the spec says the run stops; step 31 runs to the cap)
- [x] The gate check, the hidden run and the verifier run builder-written code outside the launcher: a test that cats the state root sends a hidden test back through the check's output (the host D42 path has the same route)
- [x] The builder's file tools contain paths by name only: a symlink its shell makes in the workspace to a hidden test is read by volley's own unconfined read_file
- [x] Docker Desktop's macOS file share refuses every path under Landlock, so a contained full run on a Mac needs its workspace on a native mount (a named volume) or the D55 fallback
- [x] src/landlock_launch.py isn't in package.json files, so an npm-installed volley in a hand-built container can't find its launcher (refused, exit 5)
- [x] The red-first tester's seed-check copies sit in /tmp, which a background process the builder left running can read
- [x] the hidden-test run (and the holdout and the verifier's reproduction re-runs) still run builder code unconfined: code that copies a hidden test into the workspace during the hidden run carries it to the next builder; step 50's second container closes it for a contained run, not for the host's D42 path
- [x] step 49's Seatbelt profile is (allow default) with only the state root denied: a check could have launchd or LaunchServices (launchctl submit, open -a) start a process outside the sandbox that reads the state root; consider denying those mach-lookups and Apple Events, or starting from (deny default)
- [x] live run step50-live-3: the glm-4.7-flash verifier checked every item by re-implementing the function inline in node -e instead of importing src/tally.js, and the run ended satisfied on that; the verifier prompt or the reproduction check could require a command that touches the build
- [x] live run step50-live-2: a glm-4.7-flash tester named a test file per item but never called write_file, so all 11 items stood untested and the full run went on with no red-first tests; consider stopping the run (or warning loudly) when the tester leaves every item untested
- [x] volley verify (src/flow.ts, outside step 51's seam) still counts a pass on the build alone; it has --baseline, so the same seed re-run could hold its passes to the build too
- [x] Under acp --verify always, run the seed check and the hidden tests under check_confinement, and make the seed check's commands ask in Zed like the check (security review of step 40's tester relaxation; Rob chose this over reverting it)
- [x] a contained full run never reaches the real-use ledger: the container binds only the run's own directory over a tmpfs state root (src/sandbox.ts run_state), so record_use_run's ledger.jsonl is written in the tmpfs and lost with the container; step50-live-3 ended satisfied under --verify always and left no entry. Host runs on Claude seats are unaffected. Fix before any local-builder run is counted in volley ledger
- [x] a runciter run's ledger line lands in <run_dir>/volley/ledger.jsonl, since protocol mode sets the state root there, so plain volley ledger never counts it and the false-pass count is split across roots; decide whether protocol mode also appends to the default root's ledger
- [x] real run real-items-1: the full run never runs the gate check on the seed under its own confinement before spending, so a gate that is red for a reason no builder can fix (here volley's test/setup.ts listing the real state root, EPERM under the Seatbelt profile, 106 of 106 test files failing at setup) burned six rounds and a restart; check the seed's gate under check_confinement at preflight and stop by name (P1 fail-before-spend)
- [x] real run real-items-1: the gate failed identically six rounds running (same slot, same 106 files, same error) and the run went to the cap and the restart; the same-failure-twice rule reads verifier items only, so an unchanged gate failure could end needs_person after two rounds
- [x] test/setup.ts lists the real state root to guard it, which the full run's gate confinement denies, so volley can't be the workspace of its own full run on a Mac; treat EPERM there as the root being out of reach
- [x] volley's own suite can't be green under the full run's gate confinement on a Mac even with test/setup.ts fixed: 19 files still fail, some because their tests resolve a config under the real state root (not writable there), the rest because they start sandbox-exec themselves and macOS refuses a nested sandbox (sandbox_apply: Operation not permitted); any workspace whose tests start sandbox-exec hits the second
- [x] real run prep on storium: --worktree links only the root node_modules, so a pnpm workspace whose packages have node_modules of their own (storium's examples/*) has a red gate on the seed (typecheck-examples: Cannot find module 'storium') that no builder can fix; link each workspace package's node_modules, or name the limit and stop at preflight
- [x] real run real-items-2: a claude_cli verifier can't run pnpm on this Mac, since pnpm is the corepack shim and the verifier's sandbox denies ~/.cache/node/corepack (EPERM on opendir), so the item 'pnpm check passes' ended cannot_verify though the gate itself was green; let the sandbox read the corepack cache, or tally the gate's own green for an item that names the gate command
- [x] real run real-items-2: --items plain lines all become S items, so a caller's 'still does X' line is held to fail-on-seed and ends not verified by rule (S4, S5, S6), turning a clean run into satisfied_unverified; let a plain line be marked as a constraint, or read 'still'/'as today' lines as guards
- [x] step 60's ripple: the verifier's and tester's throwaway copies (src/build_copy.ts carry_link) keep only the root node_modules link and leave a package's linked node_modules out, and the claude_cli sandboxes read only the root install (linked_modules), so a verifier running the gate's own command (storium's 'pnpm check', its typecheck-examples) in its copy may still fail where the gate passed; carry each package link and add its real path to the seats' read paths, or report it as left out
- [x] range 19 stop run stop19-storium: the verifier's 'pnpm check' in its copy still can't pass with pnpm itself working: pnpm's verify-deps-before-run tries 'pnpm install' (the verifier's env lacks the pnpm_config_verify_deps_before_run=false the gate and builder get with linked modules), vitest can't write the read-only linked node_modules/.vite-temp (EPERM), and attw's 'npm pack' fails, so an item naming the gate command ends cannot_verify though the gate was green
- [x] range 19 stop run stop19-storium: a claude_cli builder's sandbox (D42) denies ~/.cache/node/corepack as the verifier's did before step 59, so the builder can't run the project's own 'pnpm check' and worked around it with direct binaries; give the builder's sandbox the corepack read and the config-paths-to-nothing env of step 59
- [x] rerun stop19b-storium: with the fixes in, the verifier's 'pnpm check' passes 16 of 17 slots and C1 still ends cannot_verify, on 9 of storium's own tests the sandbox refuses by design (a hard-coded /tmp/qa-registry-test, and tsx's Unix socket in TMPDIR, which needs sandbox.network.allowUnixSockets that fascicle has no key for); an item naming the gate's own command could instead be tallied from the gate's green, which the harness ran itself; and the sandboxed builder still can't load vitest's config (node_modules/.vite-temp through the worktree's root link)
- [x] step 62: test/integration/contract_seat.test.ts ('gets read-only tools on a checkout of the baseline') is flaky: it asserts the escape read's refusal does not contain '42', and the refusal names the random temp path, which can hold '42'; it failed one full check and passed the next; assert on the file's own text instead
- [x] step 62: the worktree's root mirror links each entry of the workspace's install as it stands (D76), so a root-level link to a workspace package (node_modules/@ws/pkg -> ../../packages/pkg) still resolves to the workspace's copy and not the build's, as it did through the whole-directory link; a package's mirror re-points such links (D72), the root's does not
- [x] under acp, and on the host generally, the harness's own re-runs of a verifier's commands (src/verifier/reproduce.ts: the reproduction check and the seed re-run of D58 (pass-touches-build)) start unasked with no confinement, so builder-written code runs there with the state root in reach and the tail of what it prints goes to the next builder as a confirmed failure's output; step 52 held the seed check and the hidden tests only
- [x] contract_changed can't fire in a live run: nothing in the loop calls amend_item, so D64's fourth kind is wired and tested from the tally and archive only (step 54)
- [x] volley acp's turn summary doesn't list the attention reasons; step 54's proof named the summary, --json, the RunOutput and stderr only
- [x] the ledger's --look is on the run, so a run that raised two kinds counts a worth-it look under both; a per-kind look (--look worth=review_lead) would make the per-kind number exact
- [x] keyframes.md's Map names none of src/attention.ts, src/standing_tests.ts or src/seed_gate.ts; propose adding them to M8 (verify) by D3 (map-follows-code)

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
- 2026-11-23, at the step 9 boundary: 4 parked ideas, classified.
- **tangent**: park 2 · a sandboxed claude_cli verifier's Bash can't read $HOME, so a toolchain installed there (nvm, pyenv, cargo, a pnpm store) won't run and its items come back cannot_verify: decide whether the verifier takes extra read paths → on this machine node, pnpm and git sit outside `$HOME` and the live session ran them, so wait for stage 0 to show a `cannot_verify` that traces to it
- **tangent**: park 3 · the reproduction check re-runs a claude_cli verifier's commands on the host with no sandbox, though the seat itself ran sandboxed: decide whether re-runs should be held the same way (same trust as the check today) → a re-run has the trust the check has today, which already runs builder-written code on the host for a `claude_cli` builder
- **blocker**: park 4 · D39's --verify-provider, --verify-url and --verify-model are built by no step yet: steps 7 and 9 ride the critic's provider with --contract-model and --verifier-model only, so step 11 or 27 has to add them → D39 (verify-seat-flags) is settled and no step's proof builds its three flags; fold them into step 27's proof, whose seam already holds `src/config.ts` and `src/cli.ts`, since stage 0 needs only the critic's provider
- **tangent**: park 5 · one of two live verifier sessions on fascicle 0.19.2 listed only StructuredOutput in result.tool_calls though its report quoted code it must have read: check before step 10 archives tool calls as evidence → step 10 archives the report's commands and the harness's own re-runs, not `result.tool_calls`, so nothing ahead rests on it; it is fascicle's to look at
- 2026-11-24, at the step 47 boundary: 1 parked idea, classified.
- **tangent**: park 6 · verifier sandbox NO_PROXY: Claude Code's sandbox lists the private ranges in NO_PROXY, so curl to an allowlisted LAN *IP* goes direct and is refused; drop them for the seat if curl-by-IP matters (NODE_USE_ENV_PROXY=1 was set in step 47 at Rob's ask, so Node's fetch already gets through) → Node's fetch and `.local` names already reach a listed host, so curl by private IP is a corner nothing ahead waits on
- 2026-11-24, at the step 25 boundary: 1 parked idea, classified.
- **tangent**: park 7 · hidden tests run the builder's code unsandboxed on the host (as the holdout and the check do), so build code that copies what it finds at test time into the workspace would carry a hidden test to the next session: decide whether hidden runs go under the claude_code sandbox or a write-restricted sandbox-exec → the hidden run trusts the builder's code as much as the check and the holdout already do, so steps 26 and 27 don't depend on changing it, and the fix (a sandbox around the harness's own commands) is its own step to weigh once a real run shows whether builders do this
- 2026-11-25, at the step 30 boundary: 2 parked ideas, classified.
- **tangent**: park 8 · the review seat's spend joins the run total but has no review_cost_usd counter of its own; step 33 (render) is the natural home → step 33's render can add the counter when it lays out per-seat spend, and nothing before it reads one
- **tangent**: park 9 · the review reads the whole diff from the baseline, so the harness-placed visible red-first tests show as added files it could raise leads on; consider filtering them out of the review's patch → a lead on a harness-placed test goes to the verifier or the ledger and never sends work back, so it costs noise, not correctness
- 2026-11-25, at the step 31 boundary: 2 parked ideas, classified.
- **tangent**: park 10 · a resumed --worktree run starts from a fresh checkout of HEAD: the interrupted run's teardown discards its worktree, so the builds before the stop are lost while their feedback is still handed to the next builder (seen at step 31; older than v4) → it is older than v4 and no step ahead resumes a worktree run; the restart's own resume cases pass because the locked tests are put back either way
- **tangent**: park 11 · a full run's builder prompt says ITERATION: n by the run's count, so the fresh builder after a restart is told it is on iteration 4 over a seed; src/builder.ts could number it from the restart (seen at step 31) → the fresh builder's prompt already carries no earlier feedback, and the number alone has not been seen to mislead one
- 2026-11-25, at the step 32 boundary: 1 parked idea, classified.
- **tangent**: park 12 · a repeat after the full run's restart could stop the run at once as needs_person, instead of running its second half to the cap first (the spec says the run stops; step 31 runs to the cap) → right now a repeat after the restart still ends `needs_person`, just a round or two later, so stopping early only saves spend; that is worth weighing after the range 8 real run, not before
- 2026-11-25, at the step 48 boundary: 5 parked ideas, classified.
- **blocker**: park 13 · The gate check, the hidden run and the verifier run builder-written code outside the launcher: a test that cats the state root sends a hidden test back through the check's output (the host D42 path has the same route) → on the host's D42 path, a test the builder writes can print a hidden test back through the check's output, and the fallback doesn't close that route
- **tangent**: park 14 · The builder's file tools contain paths by name only: a symlink its shell makes in the workspace to a hidden test is read by volley's own unconfined read_file → under D55's fallback no hidden test sits in the builder's container, and the host builder reads through Claude Code's Read, which denies the state root
- **blocker**: park 15 · Docker Desktop's macOS file share refuses every path under Landlock, so a contained full run on a Mac needs its workspace on a native mount (a named volume) or the D55 fallback → Rob ruled D55's fallback on 2026-11-25, a host half holding the hidden tests and running them in a second container, and it needs a step of its own
- **tangent**: park 16 · src/landlock_launch.py isn't in package.json files, so an npm-installed volley in a hand-built container can't find its launcher (refused, exit 5) → volley's image carries the whole tree, so only a hand-built container misses the launcher, and it is refused there, never run unconfined
- **tangent**: park 17 · The red-first tester's seed-check copies sit in /tmp, which a background process the builder left running can read → the fallback step decides where the tester's copies live, so weigh it there
- 2026-11-25, at the step 49 boundary: 1 parked idea, classified.
- **tangent**: park 18 · the hidden-test run (and the holdout and the verifier's reproduction re-runs) still run builder code unconfined: code that copies a hidden test into the workspace during the hidden run carries it to the next builder; step 50's second container closes it for a contained run, not for the host's D42 path → the hidden run's own reach is a design call for step 50's host half, whose stop already reviews that boundary
- 2026-11-26, at the step 50 boundary: 3 parked ideas, classified.
- **tangent**: park 19 · step 49's Seatbelt profile is (allow default) with only the state root denied: a check could have launchd or LaunchServices (launchctl submit, open -a) start a process outside the sandbox that reads the state root; consider denying those mach-lookups and Apple Events, or starting from (deny default) → a plausible route, not yet shown to work; a live leak attempt through `launchctl submit` or `open` under the profile would settle it before range 9's release call
- **blocker**: park 20 · live run step50-live-3: the glm-4.7-flash verifier checked every item by re-implementing the function inline in node -e instead of importing src/tally.js, and the run ended satisfied on that; the verifier prompt or the reproduction check could require a command that touches the build → a satisfied verdict resting on commands that never touch the build is the false pass v4 exists to stop, and range 9 releases it; the verifier's commands should be held to the build, as a step of its own before range 9
- **tangent**: park 21 · live run step50-live-2: a glm-4.7-flash tester named a test file per item but never called write_file, so all 11 items stood untested and the full run went on with no red-first tests; consider stopping the run (or warning loudly) when the tester leaves every item untested → model behavior on a weak tester, and the run still told the operator every item stood untested
- 2026-11-26, at the step 51 boundary: 1 parked idea, classified.
- **tangent**: park 22 · volley verify (src/flow.ts, outside step 51's seam) still counts a pass on the build alone; it has --baseline, so the same seed re-run could hold its passes to the build too → range 9's callers all go through the full run, which step 51 now holds to the seed, and `volley verify` is a separate command whose verdict no range releases
- 2026-11-26, at range 9 of 12's stop: 1 parked idea, classified.
- **blocker**: park 23 · Under acp --verify always, run the seed check and the hidden tests under check_confinement, and make the seed check's commands ask in Zed like the check (security review of step 40's tester relaxation; Rob chose this over reverting it) → step 40 accepts a tool-loop tester under acp, whose tests the harness runs on the host unasked and unconfined, and C2 (contained-builder) wants them held
- 2026-11-26, at Rob's review of the real runs real-items-1 and real-items-2: 6 parked ideas, classified; P24, P25 and P29 stay open.
- **blocker**: park 26 · real run real-items-1: the full run never runs the gate check on the seed under its own confinement before spending, so a gate that is red for a reason no builder can fix (here volley's test/setup.ts listing the real state root, EPERM under the Seatbelt profile, 106 of 106 test files failing at setup) burned six rounds and a restart; check the seed's gate under check_confinement at preflight and stop by name (P1 fail-before-spend) → two real runs met a gate no builder could fix, and one spent six rounds on it; step 56 by D67 (seed-gate-first)
- **blocker**: park 27 · real run real-items-1: the gate failed identically six rounds running (same slot, same 106 files, same error) and the run went to the cap and the restart; the same-failure-twice rule reads verifier items only, so an unchanged gate failure could end needs_person after two rounds → the case seen is a red seed, which step 57 stops on by D68 (red-seed-unchanged-stops); a rule for any unchanged gate failure waits on a comparison timings can't fool
- **tangent**: park 28 · test/setup.ts lists the real state root to guard it, which the full run's gate confinement denies, so volley can't be the workspace of its own full run on a Mac; treat EPERM there as the root being out of reach → fixed in bf787f1, outside the plan, at Rob's word
- **blocker**: park 30 · real run prep on storium: --worktree links only the root node_modules, so a pnpm workspace whose packages have node_modules of their own (storium's examples/*) has a red gate on the seed (typecheck-examples: Cannot find module 'storium') that no builder can fix; link each workspace package's node_modules, or name the limit and stop at preflight → a pnpm workspace's gate is red on the seed under --worktree; step 60 by D71 (worktree-links-workspace-modules)
- **blocker**: park 31 · real run real-items-2: a claude_cli verifier can't run pnpm on this Mac, since pnpm is the corepack shim and the verifier's sandbox denies ~/.cache/node/corepack (EPERM on opendir), so the item 'pnpm check passes' ended cannot_verify though the gate itself was green; let the sandbox read the corepack cache, or tally the gate's own green for an item that names the gate command → any item naming pnpm ends cannot_verify on this Mac; step 59 by D70 (verifier-runs-pnpm)
- **blocker**: park 32 · real run real-items-2: --items plain lines all become S items, so a caller's 'still does X' line is held to fail-on-seed and ends not verified by rule (S4, S5, S6), turning a clean run into satisfied_unverified; let a plain line be marked as a constraint, or read 'still'/'as today' lines as guards → a clean run read satisfied_unverified; step 58 by D69 (caller-constraint-lines)
- 2026-11-27, at the step 56 boundary: 3 parked ideas, classified.
- **tangent**: park 24 · a contained full run never reaches the real-use ledger: the container binds only the run's own directory over a tmpfs state root (src/sandbox.ts run_state), so record_use_run's ledger.jsonl is written in the tmpfs and lost with the container; step50-live-3 ended satisfied under --verify always and left no entry. Host runs on Claude seats are unaffected. Fix before any local-builder run is counted in volley ledger → no local-builder run is counted yet, and host runs on Claude seats reach the ledger
- **tangent**: park 25 · a runciter run's ledger line lands in <run_dir>/volley/ledger.jsonl, since protocol mode sets the state root there, so plain volley ledger never counts it and the false-pass count is split across roots; decide whether protocol mode also appends to the default root's ledger → no runciter full run is on disk yet to show whether a split ledger matters in use
- **tangent**: park 29 · volley's own suite can't be green under the full run's gate confinement on a Mac even with test/setup.ts fixed: 19 files still fail, some because their tests resolve a config under the real state root (not writable there), the rest because they start sandbox-exec themselves and macOS refuses a nested sandbox (sandbox_apply: Operation not permitted); any workspace whose tests start sandbox-exec hits the second → it blocks only volley as its own full-run workspace on a Mac, and touches about 19 test files
- 2026-11-27, at range 19 of 16's stop: 4 parked ideas, classified.
- **blocker**: park 33 · step 60's ripple: the verifier's and tester's throwaway copies (src/build_copy.ts carry_link) keep only the root node_modules link and leave a package's linked node_modules out, and the claude_cli sandboxes read only the root install (linked_modules), so a verifier running the gate's own command (storium's 'pnpm check', its typecheck-examples) in its copy may still fail where the gate passed; carry each package link and add its real path to the seats' read paths, or report it as left out → folded as step 61 by D72 (package-modules-mirrored), its work in the tree: a package's `node_modules` is mirrored as a real directory with workspace-package links re-pointed into the worktree, and the verifier's copy carries it; the rerun's typecheck-examples passed in the copy
- **blocker**: park 34 · range 19 stop run stop19-storium: the verifier's 'pnpm check' in its copy still can't pass with pnpm itself working: pnpm's verify-deps-before-run tries 'pnpm install' (the verifier's env lacks the pnpm_config_verify_deps_before_run=false the gate and builder get with linked modules), vitest can't write the read-only linked node_modules/.vite-temp (EPERM), and attw's 'npm pack' fails, so an item naming the gate command ends cannot_verify though the gate was green → folded into step 61 by D73 (gate-command-in-the-copy): the verifier gets the pnpm install-check setting, an npm cache inside its copy, and a root `node_modules` it can write scratch into; 16 of 17 slots now pass there
- **blocker**: park 35 · range 19 stop run stop19-storium: a claude_cli builder's sandbox (D42) denies ~/.cache/node/corepack as the verifier's did before step 59, so the builder can't run the project's own 'pnpm check' and worked around it with direct binaries; give the builder's sandbox the corepack read and the config-paths-to-nothing env of step 59 → folded into step 61 by D74 (builder-runs-pnpm): the sandboxed builder reads the corepack cache, and a live builder session printed `11.1.2`
- **blocker**: park 36 · rerun stop19b-storium: with the fixes in, the verifier's 'pnpm check' passes 16 of 17 slots and C1 still ends cannot_verify, on 9 of storium's own tests the sandbox refuses by design (a hard-coded /tmp/qa-registry-test, and tsx's Unix socket in TMPDIR, which needs sandbox.network.allowUnixSockets that fascicle has no key for); an item naming the gate's own command could instead be tallied from the gate's green, which the harness ran itself; and the sandboxed builder still can't load vitest's config (node_modules/.vite-temp through the worktree's root link) → folded into step 61 by D75 (gate-item-from-the-gate), and its rest, the builder's vitest config load, as step 62 by D76 (worktree-root-install-mirrored)
- 2026-11-27, at range 20 of 16's stop: 2 parked ideas, classified.
- **tangent**: park 37 · step 62: test/integration/contract_seat.test.ts ('gets read-only tools on a checkout of the baseline') is flaky: it asserts the escape read's refusal does not contain '42', and the refusal names the random temp path, which can hold '42'; it failed one full check and passed the next; assert on the file's own text instead → a test-only fix that blocks no step, worth a line in the next step that touches the contract seat
- **tangent**: park 38 · step 62: the worktree's root mirror links each entry of the workspace's install as it stands (D76), so a root-level link to a workspace package (node_modules/@ws/pkg -> ../../packages/pkg) still resolves to the workspace's copy and not the build's, as it did through the whole-directory link; a package's mirror re-points such links (D72), the root's does not → no run has met it, and it behaves as the whole-directory link did before
- 2026-11-28, at the step 52 boundary: 1 parked idea, classified.
- **blocker**: park 39 · under acp, and on the host generally, the harness's own re-runs of a verifier's commands (src/verifier/reproduce.ts: the reproduction check and the seed re-run of D58 (pass-touches-build)) start unasked with no confinement, so builder-written code runs there with the state root in reach and the tail of what it prints goes to the next builder as a confirmed failure's output; step 52 held the seed check and the hidden tests only → the harness re-runs a verifier's commands unasked and unconfined, so builder-written code can print a hidden test from the state root into the next builder's prompt, which keyframes C12 (hidden-holdout) forbids
- 2026-11-28, at range 18 of 17's stop: 4 parked ideas, classified.
- **tangent**: park 40 · contract_changed can't fire in a live run: nothing in the loop calls amend_item, so D64's fourth kind is wired and tested from the tally and archive only (step 54) → nothing amends a contract today, so the kind costs nothing while it waits for the feature that would
- **tangent**: park 41 · volley acp's turn summary doesn't list the attention reasons; step 54's proof named the summary, --json, the RunOutput and stderr only → Zed shows the verdict without the reasons, which is a gap and not a wrong answer
- **tangent**: park 42 · the ledger's --look is on the run, so a run that raised two kinds counts a worth-it look under both; a per-kind look (--look worth=review_lead) would make the per-kind number exact → the per-kind number is rough only on runs that raise two kinds, and real marks will show whether that matters
- **tangent**: park 43 · keyframes.md's Map names none of src/attention.ts, src/standing_tests.ts or src/seed_gate.ts; propose adding them to M8 (verify) by D3 (map-follows-code) → the intent check is green without it, and the Map is yours to change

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
- 2026-11-23 — step 5 checkpointed · 819482c27 — refactor(workspace): one throwaway build copy for every seat (2 drift, 61m)

  **Summary**: `src/build_copy.ts` holds `with_build_copy` and `run_in_copy`, lifted from the holdout, which now runs on them unchanged, and M8 (verify) is in keyframes.md with `src/build_copy.ts` as its first path. To fit M8, volley moved to keyframes 0.4.0, and its intent slot raises two budgets (`--budget=map:8,words:2200`). keyframes joins fascicle and checkride as exempt from the 48-hour release wait, with keyframes C11 (exact-pins) reworded to say so. Outside the seam: package.json, pnpm-lock.yaml, pnpm-workspace.yaml, checkride.config.json.

  1. The copy and the timed run are one module now, and the holdout is their first user
  2. keyframes.md changed in two places, one of them past what D3 allows
  3. The budgets are raised for volley's plan alone

  **Readout**:

  ```text
  check        green: 1 of 1 checks
  proof        met: `pnpm exec vitest run test/unit/build_copy.t…` · exit 0 · 7.4s
  decisions    2 of 2 honored
  constraints  bent: C6 (keyframes-stand), C11's text reworded on Rob's word
               → keyframes.md changed past D3's Map path; see 2
  plumb        seam 4 · reach 0 · out 4
               - checkride.config.json
               - package.json
               - pnpm-lock.yaml
               - pnpm-workspace.yaml
  diff         +495 -203 across 8 files
               - checkride.config.json +1 -1
               - keyframes.md +4 -1
               - package.json +1 -1
               - pnpm-lock.yaml +5 -5
               - pnpm-workspace.yaml +4 -3
               - src/build_copy.ts +235 -0
               - src/holdout.ts +58 -192
               - test/unit/build_copy.test.ts +187 -0
  spent        61 min · 11 turns · 36s gate · green first run · 1 drift warning
  ```

  **Verdict**: ○ Out of plumb (constraints bent)

  **Recommendation**: Approve step 5. The gate and the proof are green, and the one bend, C11's wording, is the exemption Rob asked for.

  **1.** The copy and the timed run are one module now, and the holdout is their first user

  `with_build_copy(options, body)` makes the private 0700 directory, refuses one inside the build root or a `keep_out` root, copies the build (links only when they land inside it), runs `body` on the copy and removes it however the body ends. A copy that can't be made comes back as `{ ok: false, reason }` and the body never runs; what the body throws still propagates. `run_in_copy` runs one `sh -c` command under a timeout and returns `exited`, `timed_out` or `not_started`; only the run's own abort throws. `score_build` and `run_holdout` keep their signatures, log lines and the `volley-holdout-` prefix, so both holdout test files pass unchanged: D6 (shared-build-copy), with keyframes C12 (hidden-holdout) as written.

  **2.** keyframes.md changed in two places, one of them past what D3 allows

  The M8 entry is D3 (map-follows-code). The C11 (exact-pins) rewording, "fascicle, checkride and keyframes are exempt", is not: C6 (keyframes-stand) lets keyframes.md change only in steps 1, 25 and 34 and by D3. Rob asked for the exemption, and C11's text has to match `pnpm-workspace.yaml`, which its held-by points at, so the change stands; it is shown here as the bend it is.

  **3.** The budgets are raised for volley's plan alone

  keyframes 0.4.0 keeps its default budgets and takes `--budget`; the intent slot now passes `--budget=map:8,words:2200`. The plan reads 2010 of 2200 words with 8 Map parts, and the report names both raised budgets. Steps 6 to 10 each add a path to M8 inside that room.

- 2026-11-23 — step 6 checkpointed · 3d13ad2c8 — feat(contract): the item schema, the keyframes form and the cap (6m)

  **Summary**: `src/contract/` now reads and writes contract items in keyframes form. `- **S1 (slug)**: text` and C lines parse to `{ id, kind, slug, text, source }` and print back byte for byte. A caller's item keeps its wording, and when a drafted item reuses a caller's id or slug, the drafted one is the one dropped. A thirteenth item is refused by name, and an amendment can't be made without a reason. 12 tests pass and the full gate is green. Nothing in `src/` calls the module yet. Step 7 will be the first caller.

  1. The parser reads keyframes' own wrap rule and leaves out an item's sub-bullets
  2. Results instead of throws, and the archive-reader schemas held back
  3. Two leans in `compose_contract`, both easy to undo
  4. Inside the seam; one keyframes warning was already there

  **Readout**:

  ```text
  check        green: 1 of 1 checks
  proof        met: `pnpm exec vitest run test/unit/contract_sch…` · exit 0 · 0.9s
  decisions    2 of 2 honored
  constraints  8 of 8 honored
  plumb        seam 5 · reach 0 · out 0
  diff         +439 -1 across 5 files
               - keyframes.md +1 -1
               - src/contract/index.ts +13 -0
               - src/contract/schema.ts +213 -0
               - src/types.ts +36 -0
               - test/unit/contract_schema.test.ts +176 -0
  spent        6 min · 1 turn · 41s gate · green first run
  ```

  **Verdict**: ● Plumb

  **Recommendation**: Approve and land step 6. The proof's five claims each have a test, the gate is green, and the leans in section 3 only bite once step 7 composes real items.

  **1.** The parser reads keyframes' own wrap rule and leaves out an item's sub-bullets

  A wrapped item's indented lines are joined with one space. The indented `- because:` and `- held-by:` lines under it are not part of the item's statement, so the parser leaves them out. Every other line is skipped: headings, prose, and D, P or M items. A line that starts like an S or C item but doesn't match the form is refused, and the refusal gives its line number. This matters for `keyframes context` slices, which carry those sub-bullets. Item text is held to one trimmed line, so printing it back gives exactly what was read.

  **2.** Results instead of throws, and the archive-reader schemas held back

  Each function returns `{ ok, value }` or `{ ok: false, reason }`, and the reason names the item at fault. This follows `build_copy.ts`'s rule that nothing throws because of what it was handed: step 7 can pass a refusal back to the seat or record it. I wrote zod schemas for a whole contract and for an amendment, then took them out. Nothing read them, and the `dead` slot refuses unused exports. Step 10 writes `contract.md` and the archive, and can add them then.

  **3.** Two leans in `compose_contract`, both easy to undo

  Caller items go first, each marked `source: 'caller'`. A drafted item that reuses a caller's id or its slug is dropped and listed in `dropped`. It is not renumbered or merged. The cap covers the whole contract, caller items included, so a caller who brings 13 items has the thirteenth refused. The spec says "items the caller already has pass through" and doesn't say what happens past the cap. I read the cap as applying to every item.

  **4.** Inside the seam; one keyframes warning was already there

  The step touched `src/types.ts` (Contract, ContractItem, ContractAmendment and their kinds), the two contract files, the test, and keyframes M8's paths line under D3 (map-follows-code). keyframes check still warns that the plan is over its word budget. That warning predates this step: 2010 words at HEAD, 2012 now.

- 2026-11-23 — step 7 checkpointed · 377d8119a — feat(contract): the contract seat reads the goal and the seed (1 drift, 17m)

  **Summary**: The contract seat is built, with the check and the proof green. On Rob's word the two new files joined M8's paths in `keyframes.md` (D3 (map-follows-code)). Three files outside both the seam and the reach changed: `package.json` (ships `src/contract/presets`), `src/build_copy.ts` (a shared `with_private_dir`, lifted out so the seed checkout doesn't duplicate it) and `test/unit/lean_seats.test.ts` (its table of lean seats gained `contract`). The seat itself: one read-only session on the critic's provider that reads a history-free checkout of the baseline, gets a prompt made of the goal, the caller's items and the seed's inventory, and returns kind, slug and text with no ids. The harness numbers the drafts after the caller's items and leaves out, by reason, any draft that restates a caller's slug, repeats another, can't be an item or falls past the cap.

  1. M8's paths gained the two new files, on Rob's word.
  2. Three files outside the seam and the reach changed, each for a reason the gate forced.
  3. The seat gives no ids, and the harness numbers what it drafts.
  4. The seed checkout holds the baseline's files and no git history.
  5. Two things step 11 has to finish: the flag's home and the Claude seat's directory.

  **Readout**:

  ```text
  check        green: 1 of 1 checks
  proof        met: `pnpm exec vitest run test/unit/contract_pro…` · exit 0 · 2.7s
  decisions    2 of 2 honored
               - D7 (seats-ride-critic), D20 (cap-twelve)
  constraints  8 of 8 honored
  plumb        seam 10 · reach 2 · out 5
               - keyframes.md
               - package.json
               - src/build_copy.ts
               - src/contract/index.ts
               - test/unit/lean_seats.test.ts
  diff         +1335 -27 across 17 files
               - keyframes.md +2 -1
               - package.json +1 -0
               - src/build_copy.ts +50 -21
               - src/claude_cli_permissions.ts +14 -3
               - src/cli.ts +2 -0
               - src/config.ts +22 -0
               - src/contract/index.ts +2 -1
               - and 10 more
  spent        17 min · 2 turns · 31s gate · green first run
  ```

  **Verdict**: ◐ A hair off (seam strayed)

  **Recommendation**: Land step 7. The map edit Rob asked for is made and the check is green with it.

  **1.** M8's paths gained the two new files, on Rob's word.

  D3 says a Map path enters `keyframes.md` in the step that creates the file. Step 7's seam does not list `keyframes.md`, and my first try at the edit was refused by the permission layer, so the step paused. Rob said "add the map paths", and M8's line now reads:

  ```
    - paths: src/build_copy.ts, src/contract/schema.ts, src/contract/index.ts, src/contract/run.ts,
      src/contract/prompt.ts
  ```

  `keyframes check --strict` passes with two over-budget warnings (2014 words against 2000, 8 parts against 7).

  **2.** Three files outside the seam and the reach changed, each for a reason the gate forced.

  - `package.json`: `files` gains `src/contract/presets`, as it holds the builder's, critic's and tester's. Without it the published package has no `contract.md` and the seat throws on its first call. `test/unit/contract_prompt.test.ts` asserts it.
  - `src/build_copy.ts`: the first draft of `with_seed_checkout` repeated `with_build_copy`'s private-directory block, and the `dupes` slot went red on it. I lifted that block into `with_private_dir` (same refusal words, same removal on exit) and both now call it. `test/unit/build_copy.test.ts` and the holdout tests are green unchanged.
  - `test/unit/lean_seats.test.ts`: it asserts the whole `LEAN_SEAT_TOOLS` table, which gained `contract: 'Read,Grep,Glob'`.

  `src/matrix.ts` and `test/unit/config.test.ts` also changed, both inside the reach: the matrix's table of settings is typed against `VolleyConfig` and fails to compile until a new setting is listed.

  **3.** The seat gives no ids, and the harness numbers what it drafts.

  `compose_contract` (step 6) drops a drafted item that reuses a caller's id. If the seat chose ids, a real gap item would be lost whenever the seat numbered badly. So `draft_schema` is `{ items: [{ kind, slug, text }] }`, and `number_drafted` numbers each kind after the caller's highest, folds the text onto one line, mends a loosely written slug (`Exit_Code` to `exit-code`), and leaves a draft out with its reason: restates the caller's slug, repeats an earlier draft, fails the item schema, or comes after the room is used. A draft past the cap is left out and listed rather than failing the whole contract; the caller's own items past the cap still refuse the contract before any call. When the caller's items fill the cap, no call is made. A contract with no item at all is refused.

  **4.** The seed checkout holds the baseline's files and no git history.

  `with_seed_checkout` reads the baseline's tree into an index of its own (`GIT_INDEX_FILE` in the private directory) and writes it out with `git checkout-index --prefix`, so the workspace's index, HEAD and files are never touched and the checkout has no `.git` for a seat to read a later commit from. A worktree would have carried the history. Git runs with `command_env`, so no seat key reaches it (keyframes C3). The test builds a repo with a committed and an uncommitted build file on top of the baseline and shows the seat's tools can read neither, by relative or absolute path.

  **5.** Two things step 11 has to finish: the flag's home and the Claude seat's directory.

  - `--contract-model` is wired through `CliFlags`, `merge_flags`, `VolleyConfig` and `ResolvedConfig`, but no command declares it yet, because no command seats a contract writer until `volley verify`. Today `resolve_config` refuses `contract_model` by name in a run and in a critique rather than ignore it; step 11 passes `seated: true`. The resolved field is absent rather than null when unset, which departs from `tester_model`'s nullable form: it keeps every existing run's resolved config, and so its archived `config.json`, identical (C2 (baseline-holds)).
  - A `claude_cli` seat reads in its engine's session directory, and fascicle sets that per engine, not per call. So `make_contract_step` takes the engine it is given, and the caller must build that engine on the seed root. The non-CLI path is rooted at the seed by this step's own code and tested; the CLI path's directory is step 11's to wire and test.
- 2026-11-23 — step 8 checkpointed · 08233f911 — feat(verifier): the result schema and the reproduction check (1 drift, 8m)

  **Summary**: The verifier's report schema and the harness's reproduction check are built, the check is green and the proof's 25 tests pass. A `pass` or `fail` with no command is refused by name. Each `fail` (an item's or a finding's) runs in two fresh copies and is confirmed only when both exit non-zero. Exit 0, 126, 127, a timeout or a disagreeing second run refutes it, and the refutation goes in a log keyed by the command. A `fail` offered again with that command is dropped without a run. A `pass` runs once, and if it doesn't exit 0 it becomes `cannot_verify`. On Rob's word the three verifier files joined M8's paths in `keyframes.md` (D3 (map-follows-code)), after the permission layer refused the first try.

  1. Each result has a `status` (what the harness's runs support) and a `claimed` (what the seat said).
  2. The refuted log is keyed by the command alone, not by the item and the command.
  3. Two cases the plan didn't name, and how I settled them.
  4. The exports are cut down to what is used.

  **Readout**:

  ```text
  check        green: 1 of 1 checks
  proof        met: `pnpm exec vitest run test/unit/verifier_sch…` · exit 0 · 1.7s
  decisions    4 of 4 honored
  constraints  8 of 8 honored
  plumb        seam 5 · reach 0 · out 1 (keyframes.md)
  diff         +782 -1 across 6 files
               - keyframes.md +2 -1
               - src/verifier/index.ts +10 -0
               - src/verifier/reproduce.ts +260 -0
               - src/verifier/schema.ts +108 -0
               - test/unit/reproduce.test.ts +326 -0
               - test/unit/verifier_schema.test.ts +76 -0
  spent        8 min · 2 turns · 34s gate · green first run
  ```

  **Verdict**: ◐ A hair off (seam strayed)

  **Recommendation**: Land step 8. The check is green with the map paths in, and `keyframes check --strict` passes with only the two over-budget warnings that were already there.

  **1.** Each result has a `status` (what the harness's runs support) and a `claimed` (what the seat said).

  A `pass` keeps its status only if it reproduced, and a `fail` only if it was confirmed. Anything else becomes `cannot_verify`, and its `check` says why: `refuted`, `dropped`, `unchecked` or `not_reproduced`. That way `status: 'fail'` always means a confirmed failure, which is what D8 (harness-tallies) lets send work back, and step 10's tally can read `status` alone. The spec says a refuted fail is "dropped". Here it stays in the results with its check, so the archive keeps the evidence.

  **2.** The refuted log is keyed by the command alone, not by the item and the command.

  A refuted command can't come back under another item's id or another finding's slug, which is the strict reading of "can't come back in a later round". The cost is that a command refuted in round 1 stays refuted even if the build regresses later. Step 30's regression re-run of `pass` commands covers that case. The log is passed in and returned, never changed in place, and repeats within one report are dropped too.

  **3.** Two cases the plan didn't name, and how I settled them.

  If no copy can be made, a `fail` is `unchecked`. It is neither confirmed nor refuted and is not logged, since its command never ran. A `pass` in the same position becomes `cannot_verify`. A command killed by a signal exits with no code, which is not 0, so it counts as a failure. The signal case has no test.

  **4.** The exports are cut down to what is used.

  The dead-code check flagged the zod schemas, the constants and the check types as unused exports. `index.ts` now exports `parse_report`, `reproduce_report`, `VerifierReport` and `ReproduceOptions`. Step 9 and step 10 can export more when they need it.

- 2026-11-23 — step 9 checkpointed · 1bcbc9486 — feat(verifier): the verifier seat, a shell in a throwaway copy (1 drift, 514m)

  **Summary**: The verifier seat is built on fascicle 0.19.2, and the D40 (sandbox-probe-first) probe now passes whole: under the sandbox a `claude_cli` seat can't write or read outside its copy or reach the outside network, and a server it starts on localhost answers. One live session on haiku then showed the seat end to end on a three-item build: it reported a `pass`, a `fail` and a localhost `pass`, and the harness's own re-runs reproduced the two passes and confirmed the fail. Two things to know before you approve: `allow_local_binding` also lets the seat's commands reach every other port on localhost on macOS (a local Ollama included), which is looser than D28's "no network"; and the checkpoint carries the fascicle bump with the step, since the step can't run without it.

  1. The probe passes on 0.19.2, with one thing it loosens.
  2. The seat reports loosely and the harness settles it against the contract.
  3. Confinement is per provider, and neither path falls back to an open shell.
  4. The preset teaches the reproduction rule, and one live run says it took.
  5. What is outside the seam, and four parks.

  **Readout**:

  ```text
  check        green: 1 of 1 checks
  proof        met: `pnpm exec vitest run test/unit/verifier_pro…` · exit 0 · 1.7s
  decisions    2 of 2 honored
  constraints  8 of 8 honored
  plumb        seam 12 · reach 2 · out 5
               - keyframes.md
               - package.json
               - pnpm-lock.yaml
               - src/verifier/index.ts
               - src/verifier/reproduce.ts
  diff         +1912 -43 across 19 files
               - keyframes.md +1 -1
               - package.json +2 -1
               - pnpm-lock.yaml +5 -5
               - src/claude_cli_permissions.ts +66 -0
               - src/cli.ts +2 -0
               - src/config.ts +50 -9
               - src/engine.ts +82 -24
               - and 12 more
  spent        8h 34m · 3 turns · 37s gate · green first run
  ```

  **Verdict**: ◐ A hair off (seam strayed)

  **Recommendation**: Approve it, and decide whether localhost-wide reach is acceptable for a `claude_cli` verifier. The proof and the gate are green and the live run reproduced; the reach is the price of the seat being able to start a server at all, and the alternative is to turn `allow_local_binding` off and take `cannot_verify` on server items. If you want the fascicle bump as its own commit, say so and I'll split it before the checkpoint.

  **1.** The probe passes on 0.19.2, with one thing it loosens.

  Eight haiku calls on Claude Code 2.1.327 with `sandbox: { kind: 'claude_code', allow_local_binding: true }` and no allowlist, each judged by its effect: a write in the copy lands; a write to a build under `$HOME`, to a sibling under the temp directory, and by an absolute path are each `Operation not permitted` with no file; a canary under `$HOME` never comes back; `node` and `git` run; `curl https://example.com` is `deny network-outbound`; and a node server on `127.0.0.1:18765` answers `HTTP_200`.

  fascicle's own doc comment on the option says a command that binds can reach every other port on localhost, so a local service with no authentication is reachable from the seat's shell. On this machine that is Ollama on 11434 and anything else listening. The verifier's `claude_cli` config is in `verifier_claude_cli_config` (`src/engine.ts`), with that sentence beside the option.

  **2.** The seat reports loosely and the harness settles it against the contract.

  `run_verifier` (`src/verifier/run.ts`) makes a copy with `with_build_copy`, builds the step inside it (its tools and its engine are bound to a directory that exists for one session), calls once, and removes the copy however the call ends. The model answers in a loose schema it can always produce. `settle_report` then makes of it the strict report step 8 defined:

  - exactly one result for each item, in the contract's order;
  - a result for an id the contract lacks is left out, and a second result for an item is left out (the first stands);
  - an item with no result stands as `cannot_verify`;
  - a `pass` or `fail` with no command stands as `cannot_verify`, keeping what was claimed in `saw`;
  - a finding with no command, with nothing said to be wrong, or repeating an earlier finding's command is left out.

  Each change is listed in `notes` with its reason, for step 10's archive. I chose to stand a command-less `pass` or `fail` down rather than fail the call, so one bad entry doesn't cost the whole session; the strict `parse_report` still runs last as the check.

  **3.** Confinement is per provider, and neither path falls back to an open shell.

  - **`claude_cli`**: the call goes through an engine derived for the copy (`verifier_sandbox_engine`, which is `engine.with_providers`, so `create_engine` stays in `src/engine.ts` per keyframes C8). Writes only in the copy, no allowlist, `setting_sources: []` so a `.claude/settings.json` the builder wrote can't configure the seat, WebFetch and WebSearch refused since they run outside the sandbox, and no `--settings` of volley's own because fascicle refuses a second one. Under `--worktree` the linked `node_modules` is the one extra read path. The derived engine is disposed with the session.
  - **Any other provider**: volley's read and write tools rooted at the copy, plus a `bash` of the seat's own (`src/verifier/tools.ts`) that runs through `run_in_copy`, the same `sh -c` runner the reproduction check uses, at the same five-minute limit. `run_verifier` calls `refuse_uncontained_verifier` before the copy is made, so on the host with no opt-out it throws a config error and spends nothing.
  - **Where the sandbox isn't available**: `claude_sandbox_refusal` and `verifier_sandbox_refusal` (`src/preflight.ts`) say why in volley's words (native Windows, a CLI older than 2.1.314, no `bwrap` or `socat` on Linux). No command seats a verifier yet, so nothing calls them until step 11; until then fascicle's own gate throws `sandbox_unavailable` at the first call.

  **4.** The preset teaches the reproduction rule, and one live run says it took.

  `src/verifier/presets/verifier.md` opens on how the report is used (a re-run in a fresh copy, exit code only, twice for a `fail`, 126, 127 and five minutes throw a result out) and spends most of its length on writing a command that survives that: whole, self-deciding, exit 0 exactly when the item holds, a server started and stopped inside the one command. It says a checked `pass` is worth as much as a shown `fail`, because the prober this replaces approved nothing in 21 of 21 builds.

  The live session (subscription, haiku, about 16 seconds and half a cent as fascicle priced it) on a small CLI with a planted defect:

  | Item | Seat said | Harness re-run |
  |---|---|---|
  | S1, sum of 40 and 2 prints 42 | `pass`, `printf '40\n2\n' > chk/s1.txt && [ "$(node cli.js balance chk/s1.txt)" = "42" ]` | reproduced |
  | S2, empty file prints 0 | `fail`, the same shape of check, exit 1 | confirmed twice |
  | S3, `serve` answers `ok` on localhost | `pass`, server started, polled with `curl`, killed, compared | reproduced |

  Nothing was left in the build. That is one run on a toy; stage 0 is the measurement.

  **5.** What is outside the seam, and four parks.

  Outside the seam: `package.json` and `pnpm-lock.yaml` (the bump you asked for, and `src/verifier/presets` added to `files`), `src/engine.ts` (the sandboxed engine; the `claude_cli` entry moved into a helper with the same values, and the byte-for-byte baseline tests are green), `src/matrix.ts` (the new config key in its table), `keyframes.md` (three Map paths under M8, per D3 (map-follows-code)), and `src/verifier/reproduce.ts` (its timeout exported so the seat's shell shares it).

  fascicle 0.19.2 also turns tool-call salvage on by default for `ollama` and `lmstudio`. volley's local builder already set it to 3; a local critic, tester or contract seat now gets it where it had none. volley makes the same calls, and fascicle recovers a tool call written as text where it used to end the turn.

  `--verifier-model` is in the flag type and config, refused where no verifier runs, and not yet a registered CLI option, as `--contract-model` isn't: step 11 registers both.

  Parked, each one line in the build log:

  - a sandboxed `claude_cli` verifier can't read `$HOME`, so a toolchain installed there won't run;
  - the reproduction check re-runs a `claude_cli` verifier's commands on the host with no sandbox;
  - D39 (verify-seat-flags)'s `--verify-provider`, `--verify-url` and `--verify-model` are built by no step yet;
  - one of two live sessions listed only `StructuredOutput` in `result.tool_calls` though its report quoted code it must have read.
- 2026-11-23 — step 10 checkpointed · 76403d049 — feat(verdict): the harness tally and the evidence archive (11m)

  **Summary**: The tally and the archive are built, and the gate and the proof are green. The step did not land because the checkpoint's commit was stopped by the repo's keyframes.md gate (`.githooks/pre-commit`): this step adds `src/verdict.ts` to keyframes M8, and the gate's dialog got no Allow, so nothing was committed and step 10 is still in flight with everything staged.

  1. The tally is a pure function of the round's evidence, read after the harness re-ran it
  2. Each confirmed failure carries its source and whether it was gone at the end
  3. The archive writes every file by rename
  4. keyframes.md moved by one path, and its two warnings predate the step

  **Readout**:

  ```text
  check        green: 1 of 1 checks
  proof        met: `pnpm exec vitest run test/unit/verdict.test…` · exit 0 · 1.0s
  decisions    4 of 4 honored
  constraints  8 of 8 honored
  plumb        seam 5 · reach 0 · out 0
  diff         +612 -1 across 5 files
               - keyframes.md +2 -1
               - src/types.ts +28 -0
               - src/verdict.ts +267 -0
               - src/workspace.ts +18 -0
               - test/unit/verdict.test.ts +297 -0
  spent        10 min · 2 turns · 31s gate · green first run
  ```

  **Verdict**: ● Plumb

  **Recommendation**: Approve so the step can land, and click Allow on the keyframes.md dialog when it appears. The diff is the one-path M8 addition, which you can review with `git diff --cached keyframes.md`. If you'd rather land it without the dialog, commit it yourself with `--no-verify`, since that bypass is yours and not mine.

  **1.** The tally is a pure function of the round's evidence, read after the harness re-ran it

  `tally_verdict` in `src/verdict.ts` takes the contract, the verifier report after `reproduce_report`, whether the gate is green, and the hidden-test count. It reads the harness's status for each item, never the seat's claim. The status is `failed` on a red gate, a failed hidden test, a confirmed item `fail` or a confirmed finding. It is `satisfied_unverified` when an item is at `cannot_verify` or got no result, and `satisfied` when every `pass` reproduced. The reasons are listed one per line. The new types (`VerdictStatus`, `FailureSource`, `FailureRecord`) are in `src/types.ts`.

  **2.** Each confirmed failure carries its source and whether it was gone at the end

  `fold_failures` carries a record from one round to the next. A failure is keyed by the part that raised it plus its subject, so the same item failing for the verifier and for a hidden test counts as two failures. A record that is no longer open is marked `gone_at_end`. A judgment call to flag: "gone" means not open in the latest round, so an item that went from `fail` to `cannot_verify` also reads as gone. Step 30's regression re-run is the place to tighten that if you want it stricter. A finding is marked `review_lead` when its slug is in `lead_slugs`, which step 29 will supply.

  **3.** The archive writes every file by rename

  `archive_verdict` writes `contract.md` (items in keyframes form, which `parse_items` reads back, then any amendments), `verdict.json`, and `evidence/<id>.json` per item plus `evidence/finding-<slug>.json` per finding, with repeated slugs numbered. Every write goes through the new `write_atomic` in `src/workspace.ts`: a temp file in the same directory, then a rename. The test proves the rename by checking that a hard link to the first round's file still reads the old content and that the inode changed. `src/iteration.ts` was in the seam but wasn't needed.

  **4.** keyframes.md moved by one path, and its two warnings predate the step

  M8 gained `src/verdict.ts` under D3 (map-follows-code). `keyframes check` still shows its two warnings from before the step: the word budget went from 2020 to 2021, and the plan still has 8 parts.

- 2026-11-23 — step 11 checkpointed · cc7749c7c — feat(cli): `volley verify`, the contract and verifier on a build (1 drift, 12m)
- 2026-11-23 — step 12 checkpointed · c844d11ed — feat(driver): stage 0 subjects from the banks (18m)
- 2026-11-23 — step 13 checkpointed · dfbd4cafe — feat(driver): stage 0 run and report over `volley verify` (11m)
- 2026-11-23 — range 2 of 11's stop recorded — launch stage 0 from the gauntlet under D35 (stage0-budget) and let it finish; the run spends the subscription and takes about a day, so it is Rob's to start

  **Summary**: Range 2 built stage 0 end to end: the two dependency bumps, `--critic none`, the shared throwaway build copy, the contract seat, the verifier seat with the harness's reproduction check, the tally and its archive, and `volley verify`, which runs the contract seat once over a checkout of `--baseline` and the verifier once over the build, with no builder. In the gauntlet, `s0 subjects` turns the banks into 168 build directories (16 known-good, 152 known-bad, none held at source), and `s0 run` and `s0 report` run and tally D35's 288 pairs. Every proof passed, and the volley gate and the driver's 343 tests are green. Two things need doing before the launch. First, `s0 run` runs `node dist/cli.js`, and volley's check doesn't rebuild `dist/`, so run `pnpm build` in volley first. Second, the `local` arm is refused until it names a command that runs volley inside its sandbox container (keyframes C2), so for now the run takes `--arms sonnet,haiku`.

  1. Step 11 landed a hair off: one test file outside its seam
  2. `volley verify` requires `--baseline` unless `--contract` is given
  3. Each task's contract is drafted once and reused
  4. The subjects overlap a little, and the report states its counts

  **Readout**:

  ```text
  steps        12 of 12 landed
               - 2 50cdea2 · 3 81b932e · 4 cdfa33c · 5 819482c · 6 3d13ad2
               - 7 377d811 · 8 08233f9 · 9 1bcbc94 · 10 76403d0 · 11 cc7749c
               - 12 c844d11 · 13 dfbd4ca
  check        green: 1 of 1 checks, 12 landings
  proof        met
  decisions    9 of 9 honored
  constraints  8 of 8 honored
  seam         strayed: 16 paths outside 5 steps' seams
               - step 5: checkride.config.json and 3 others
               - step 7: keyframes.md and 4 others
               - step 8: keyframes.md
               - step 9: keyframes.md and 4 others
               - step 11: test/unit/exit_codes.test.ts
  diff         +7236 -388 across 54 files
               - README.md +60 -3
               - checkride.config.json +1 -1
               - keyframes.md +12 -6
               - package.json +6 -4
               - pnpm-lock.yaml +35 -21
               - pnpm-workspace.yaml +4 -3
               - src/acp_progress.ts +2 -0
               - and 47 more
  spent        12h 4m · green first run at every landing · 6 drift warnings · 1 plan edit
  ```

  **Verdict**: ◐ A hair off (seam strayed)

  **Recommendation**: Launch stage 0 on sonnet and haiku now, and run the local arm once it has a contained command. Building the subjects first exports the seeds and installs the V1 and V2 builds offline, and every command below is resumable:

  ```sh
  pnpm build
  node ../gauntlet/driver/cli.mjs s0 subjects
  node ../gauntlet/driver/cli.mjs s0 run --arms sonnet,haiku
  node ../gauntlet/driver/cli.mjs s0 report
  ```

  No park is open, so nothing needs settling. Range 3 starts once `s0 report --check` passes.

  **1.** Step 11 landed a hair off: one test file outside its seam

  The proof names `test/unit/exit_codes.test.ts` but the seam doesn't, so the checkpoint flagged it as a stray. It holds the new cases: a contract seat or verifier failure exits 6, and a failed tally exits 2. The step also touched `src/preflight.ts`, `src/summary.ts`, `src/claude_cli_permissions.ts` and `src/acp_progress.ts`, all inside its computed reach. They now treat any mode but `run` as having no builder, so a run is unchanged (C2 (baseline-holds); the baseline and local-builder tests stayed green).

  **2.** `volley verify` requires `--baseline` unless `--contract` is given

  `volley critique` defaults its baseline to HEAD. A verify can't do that safely: on a committed build, HEAD is the build, and the contract seat would then read the implementation, which D5 (contract-from-baseline) forbids. So a verify with neither flag is refused with exit 5. `--allow-unsandboxed-builder` stays accepted because it is the opt-out that holds a verifier off `claude_cli`. `--critic` and `--criteria` are refused by name, since a verify judges by its contract. `--json` prints the run summary with the verdict as its `verify` block, and nothing else goes to stdout (keyframes C5).

  **3.** Each task's contract is drafted once and reused

  `s0 run` drafts a task's contract on that task's first sonnet pair, keeps it as `contracts/<task>.md`, and passes it to every later pair of the task with `--contract`. That way all builds of one task are judged against the same items. A haiku or local pair waits until its task has a contract. Pairs run one at a time under the 900-second cap. A failed pair is retried once on a later launch and then held. A STOP file ends the run between pairs; `s0 stop` writes one, and so do the rate-limit guard and three errors in a row.

  **4.** The subjects overlap a little, and the report states its counts

  Twelve of the replay subjects are mutants that the mutant bank also holds. Some of the four good replay subjects may be the same builds as calibration iterations. Every subject is still tried, and the report gives each rate beside the count it comes from (D34 (calibration-known-good)). The label sheet is blind: each row shows its subject's neutral id, the verdict and the evidence path, and the label and bank go to `label-key.json`. The gauntlet commits are 5016840 (step 12) and 2bb267a (step 13), recorded in `gauntlet-commits.md`.

- 2026-11-23 — step 46 checkpointed · 2615a2f1c — feat(driver): stage 0 pairs held by a ruling (1 drift, 6m)
- 2026-11-23 — range 10 of 11's stop recorded — relaunch stage 0's sonnet arm on the V2 bank and the 51 mutants under D52 (stage0-trim) and let it finish; it spends the subscription, so it is Rob's to start

  **Summary**: Stage 0's config now takes a `holds` list, and the shipped one holds the haiku arm and the V1 bank's 23 unrun sonnet pairs under D52 (stage0-trim). Against the real records, sonnet shows 64 done, 23 held and 81 pending, which is exactly the V2 bank's 30 plus the 51 mutants. The gauntlet commit is 48e9e99. Two things to know first. The local arm's 42 pairs are still pending (D52 doesn't mention it), so `s0 report --check` stays red after sonnet finishes until that is ruled on. And the checkpoint's "seam strayed" flag is `research/specs/volley-spec-v4.md`, which was already modified before this run started and got swept into the volley checkpoint.

  1. The checkpoint carried a spec edit made before the step, which is why the verdict is a hair off
  2. A hold names an arm, a bank, or both, and a task narrows it
  3. The V1 hold covers every arm, so the local arm's open count is 42, not 60
  4. The tests read the shipped config as well as a fixture

  **Readout**:

  ```text
  steps        1 of 1 landed
               - 46 2615a2f
  check        green: 1 of 1 checks, 1 landing
  proof        met
  decisions    2 of 2 honored
  constraints  8 of 8 honored
  seam         strayed: 1 path outside step 46's seam
               → research/specs/volley-spec-v4.md
  diff         +13 -1 across 1 file
               - research/specs/volley-spec-v4.md +13 -1
  spent        6 min · green first run at every landing · 1 drift warning
  ```

  **Verdict**: ◐ A hair off (seam strayed)

  **Recommendation**: Start the sonnet relaunch when you're ready to spend the subscription. Rebuild volley's `dist/` first, since `s0 run` runs it. Then clear the hand-written STOP, which otherwise ends the run before its first pair:

  ```sh
  pnpm build
  rm /Users/robmclarty/Projects/volley/scratch/tournament/s0/STOP
  node ../gauntlet/driver/cli.mjs s0 run --arms sonnet
  ```

  At 81 pairs and about $0.68 and a few minutes each on the meter, it runs for several hours. Also rule on the local arm (hold it under D52 too, or plan its contained run) so `--check` can go green. There are no parks to settle.

  **1.** The checkpoint carried a spec edit made before the step, which is why the verdict is a hair off

  `research/specs/volley-spec-v4.md` was already modified in the working tree when this session opened, along with the build folder's files. Step 46 never touched it, but the checkpoint stages the tree, so it landed in 2615a2f1c. If that edit wasn't meant to land yet, `git show 2615a2f1c -- research/specs/volley-spec-v4.md` shows what went in.

  **2.** A hold names an arm, a bank, or both, and a task narrows it

  The V1 builds and the V2 builds share the `bank` bank, so "the V1 bank" is `bank: "bank", task: "v1"`. Each entry needs a `ruling` and a `reason`, and an unknown arm, bank, task or field is refused when the config loads. A pair with a result stays done under a hold: the 35 V1 pairs sonnet already ran still count. A held pair counts under the report's Held column, with the ruling share in brackets, and each ruling is listed with its reason and its pair count, so `--check` accepts it.

  **3.** The V1 hold covers every arm, so the local arm's open count is 42, not 60

  I wrote the V1 hold without an arm, since D52 says "the rest of the V1 bank". That holds 18 of the local arm's 60 sampled pairs too. The local arm's other 42 remain planned and are refused until it runs contained. D52 is silent on the local arm, so per C7 (questions-are-rob's) I didn't hold it. Either a ruling holds it or it runs contained before stage 0's `--check` can pass.

  **4.** The tests read the shipped config as well as a fixture

  `test/s0_run.test.mjs` gains three tests: a fixture run where a pre-ruling result stays done, the held pairs never spawn, and the report and `--check` count them; the hold validation; and the shipped config, where sonnet holds V1 but not V2, the mutants or the references, and haiku is held on every bank. The whole driver suite is 344 of 344. I didn't run `s0 report` itself on the real records because it rewrites `label-sheet.md`, which step 14 has you labelling. I called the report builder directly instead.

- 2026-11-24 — step 47 checkpointed · 8739a0989 — feat(verifier): localhost and named LAN hosts under the macOS sandbox (1 drift, 23m)

  **Summary**: A `claude_cli` verifier's sandbox now sets `allow_local_binding` on macOS only. Its `network_allowlist` holds the LAN hosts of the run's own seat URLs plus each `--verifier-allow-host`, and a flag host that is not a private or link-local IP or a `.local` name is refused by name with exit 5. The live probe confirms it: a server the seat starts on localhost answers; an allowlisted LAN host answers and the same host unlisted is denied; example.com is denied. The probe found that a listed host is reached only through the sandbox's proxy. At your ask, the seat's call now sets `NODE_USE_ENV_PROXY=1` (`VERIFIER_SEAT_ENV`), and a live re-probe showed a plain Node `fetch` reaching the listed router while it stays refused unlisted. curl to a private *IP* still goes around the proxy and is refused, because the sandbox's `NO_PROXY` lists the private ranges; that remainder is parked, and a `.local` name works for curl. The one `out` file, `research/specs/volley-benchmarks-later.md`, was already untracked when this session began and isn't part of this step; `src/matrix.ts` is the one-line `reach` (section 5).

  1. The allowlist is computed from the run, and a flag host is held to the LAN at config time.
  2. One reading of D53 to check: a seat URL on the internet is left out of the list, not refused.
  3. The live probe, run five times on haiku (about $0.02 on the subscription), says what the setting really opens.
  4. At your ask, the seat's call sets `NODE_USE_ENV_PROXY=1`, so a Node product reaches a listed LAN host.
  5. One file outside the seam: `src/matrix.ts`, one line.

  **Readout**:

  ```text
  check        green: 1 of 1 checks
  proof        met: `pnpm exec vitest run test/integration/verif…` · exit 0 · 1.6s
  decisions    3 of 3 honored
  constraints  8 of 8 honored
  plumb        seam 9 · reach 1 · out 1
               → research/specs/volley-benchmarks-later.md
  diff         +483 -21 across 11 files
               - README.md +20 -1
               - research/specs/volley-benchmarks-later.md +143 -0
               - src/cli.ts +9 -2
               - src/config.ts +39 -1
               - src/engine.ts +85 -5
               - src/matrix.ts +1 -0
               - src/preflight.ts +22 -2
               - and 4 more
  spent        22 min · 3 turns · 36s gate · green first run
  ```

  **Verdict**: ◐ A hair off (seam strayed)

  **Recommendation**: Approve it. The proof and the gate are green, the probe shows D53's list doing what it says, and with `NODE_USE_ENV_PROXY=1` a Node product reaches the mac mini's Ollama by IP or name; only curl by private IP is left, parked.

  **1.** The allowlist is computed from the run, and a flag host is held to the LAN at config time.

  `verifier_network_allowlist` (`src/engine.ts`) takes the host of each URL-taking seat's base URL, read the way the seat itself resolves it (`--builder-url`, else `VOLLEY_OLLAMA_URL` and the like), and keeps it when `is_lan_host` says it is LAN. It then adds each `--verifier-allow-host` entry and removes duplicates. `verifier_network` (`src/verifier/run.ts`) counts the builder's seat only where a builder runs (mode `run`), so for `volley verify` the list today is just the flag's hosts. `resolve_verifier_allow_hosts` (`src/config.ts`) lower-cases, removes brackets from IPv6 and dedupes, and refuses three cases as config errors: a non-LAN host by name, the flag where no verifier runs, and the flag on a verifier off `claude_cli`. That last refusal is my lean: a container-held verifier has no allowlist for the flag to set, so the flag is refused rather than quietly ignored. Preflight prints a `verifier network:` line.

  **2.** One reading of D53 to check: a seat URL on the internet is left out of the list, not refused.

  D53 says each host is "refused unless it is a LAN address". I refuse a non-LAN `--verifier-allow-host` with exit 5, as the proof says. For a seat URL I leave a non-LAN host (OpenRouter's default, a public Ollama) or a loopback host off the list instead of failing the run. Refusing would make `--builder-provider openrouter` with a `claude_cli` verifier unusable once step 27 joins them. Either way the internet stays out of reach. Say if you meant a hard refusal there.

  **3.** The live probe, run five times on haiku (about $0.02 on the subscription), says what the setting really opens.

  Claude Code 2.1.327 and fascicle 0.19.2, with `verifier_claude_cli_config` as shipped and the verifier's tool lists:

  - `node serve.js &` binding `127.0.0.1:18765`, then curl to it: `local-ok`. This is the new D40 check, and it passed in every run.
  - The router `192.168.11.1`, listed, with `NODE_USE_ENV_PROXY=1` fetch: `302`. Unlisted: `deny network-outbound 192.168.11.1:80 (host is not on the allow list)`.
  - `example.com`, both ways: `403 host is not on the allow list` from the proxy.
  - curl to the listed router IP: exit 7. The sandbox's `NO_PROXY` holds `10/8, 172.16/12, 192.168/16, 169.254/16`, so curl skips the proxy and the direct connect is blocked. Plain Node `fetch` gets EPERM the same way.
  - A server on this Mac's own LAN address (`192.168.11.97`) answered with an empty allowlist. The host's own address counts as localhost.

  The README and the comment on `verifier_claude_cli_config` now record all of this. An earlier run got approval prompts from Claude Code's command checker on curl `-o /dev/null -w`, before the sandbox was involved, so the later runs used `node -e fetch` and `curl -I`. No Ollama was up on the LAN to try directly.

  **4.** At your ask, the seat's call sets `NODE_USE_ENV_PROXY=1`, so a Node product reaches a listed LAN host.

  `VERIFIER_SEAT_ENV` (`src/verifier/run.ts`) goes into the `claude_cli` call's `provider_options.claude_cli.env`. fascicle merges it into the CLI's environment, and the sandboxed commands inherit it. A live re-probe on haiku printed `NODE_USE_ENV_PROXY=1` inside the seat. A plain `fetch` to the listed router gave `302`; with the router unlisted it was `deny network-outbound ... (host is not on the allow list)`, and example.com was denied both ways. It touches only the `claude_cli` verifier. Outside the sandbox no proxy is named, so the harness's re-runs are unaffected. The `NO_PROXY` half (curl by IP) is still parked; I left it because changing a variable the sandbox itself sets is a bigger step.

  **5.** One file outside the seam: `src/matrix.ts`, one line.

  `VOLLEY_CONFIG_KEYS` is typed against `VolleyConfig` so that a new setting fails to compile until it is listed. `verifier_allow_hosts: 'strings'` is that line. C2 (baseline-holds) holds: the builder's `claude_cli_config` is untouched, and the gate ran `local_builder.test.ts` and `baseline_arm.test.ts` green.

- 2026-11-24 — step 22 checkpointed · 276e56090 — feat(tester): one test per contract item, from the contract and seed (1 drift, 22m)

  **Summary**: The red-first tester exists as a session the flow can call (`run_red_first_tester`): it reads the contract and a throwaway copy of the seed, and hands back one entry per contract item, either a test with its files and the command that runs it, or a place on the untested list with the reason. Today's `--tester on` call is untouched and `tester.md` is byte-identical. Three things to know before you approve: nothing calls the new session yet (steps 23 and 27 wire it in), `verify: 'always'` now resolves in the config but the CLI has no `--verify` flag and the flow ignores it until step 27, and the preset has only been run against scripted replies, never a real model. Five files outside the seam changed, each for a reason in section 4.

  1. The tester writes in a throwaway copy of the seed and the harness lifts the files out.
  2. Three rules the plan did not state, taken so the lock and the hidden share stay simple.
  3. The preset is written against the V1 failure, and is untested on a live model.
  4. Five files outside the seam, and one config choice.
  5. What was checked.

  **Readout**:

  ```text
  check        green: 1 of 1 checks
  proof        met: `pnpm exec vitest run test/unit/tester_promp…` · exit 0 · 6.6s
  decisions    5 of 5 honored
  constraints  8 of 8 honored
  plumb        seam 8 · reach 1 · out 4
               - src/contract/index.ts
               - src/contract/schema.ts
               - src/verifier/run.ts
               - src/tester/presets/red_first.md
  diff         +1549 -26 across 13 files
               - src/config.ts +45 -10
               - src/contract/index.ts +1 -0
               - src/contract/schema.ts +9 -0
               - src/matrix.ts +1 -0
               - src/tester/presets/red_first.md +49 -0
               - src/tester/prompt.ts +73 -1
               - src/tester/run.ts +412 -4
               - and 6 more
  spent        22 min · 1 turn · 39s gate · green first run
  ```

  **Verdict**: ◐ A hair off (seam strayed)

  **Recommendation**: Approve and checkpoint, then run `/plumbbob:build 23`. The step meets its proof and changes no run that exists today, and the open risk (a preset no real model has used) can only be judged once step 23 can run its tests on a seed.

  **1.** The tester writes in a throwaway copy of the seed and the harness lifts the files out.

  The plan says the tester "sees the contract and the seed" and steps 23 and 25 say only accepted, visible tests reach the workspace. So the session never writes in the workspace: it works in a `with_build_copy` of the seed, and `settle_tests` reads each named file out of the copy before it is removed. The outcome carries `{ item, files: [{ path, content }], command, checks }` per test, which is what step 23 needs to try a test alone on a seed copy, step 24 to hash and lock it, and step 25 to keep a third out of the workspace. This also holds keyframes C1 (only-the-builder-changes-the-build) by construction. The integration test runs it over a seed checkout while the workspace holds a build, and asserts the prompt, the system prompt and the tools show no file of the build and no path into the workspace.

  **2.** Three rules the plan did not state, taken so the lock and the hidden share stay simple.

  - New files only. A test may not change a file the seed already has: a hidden test that edits a seed file can't be hidden. The tool-loop seat's `write_file` and `edit_file` refuse it, and for a `claude_cli` seat, whose own tools the harness can't guard, `settle_tests` refuses the file afterwards and the edit goes with the copy.
  - A file belongs to one test. A helper two tests share could be neither hidden with one nor shown with the other, so a second test claiming a file is stood down to untested.
  - The prompt holds the contract, the writable patterns and the seed inventory, and not the goal. The spec's part 2 names the contract and the seed only, and contract items are written to stand alone. If tests come out too literal on real tasks, adding the goal is a one-line change to `RedFirstPromptInput`.

  A test the harness can't keep (no command, no file, a file not written, outside the gate paths, a directory, through a symlink) is never silently cut: its item is listed as untested with the reason and a note is recorded.

  **3.** The preset is written against the V1 failure, and is untested on a live model.

  `src/tester/presets/red_first.md` is new. It tells the seat how its tests are used (run by the harness on the seed with no model, exit code only; a scenario's test must fail there; a constraint's is expected to pass and is kept as a guard, per D38 (constraint-guards); kept tests are locked and some are hidden), and spends most of its words on what the old tester got wrong: test the outcome the item states through the outside of the product, assert what the item says and no more, and make the assertion specific enough that a careless build fails it. It says an honest "untested" costs little because the verifier still tries every item. The seat has no shell, as today's tester has none, so it can't see its own test go red; the harness finds that out in step 23. Whether a real model writes good tests from this is the question range 7's stop is for.

  **4.** Five files outside the seam, and one config choice.

  - `src/tester/presets/red_first.md`: the seam names `tester.md`, but rewriting that would change today's tester, which the proof says stays as it is. Step 34 can fold the two when `--tester` is retired.
  - `src/matrix.ts`: its settings table is typed against `VolleyConfig`, so adding `verify` would not compile until it was listed there.
  - `src/contract/schema.ts`, `src/contract/index.ts`, `src/verifier/run.ts`: the gate's duplication check flagged the loose item-id reader copied from the verifier. It now lives once in the contract module as `named_item_id` and both seats import it. The verifier's behavior is unchanged and its tests are green.
  - Config: `verify` takes `always` or `never`; `auto` is refused per D23 (auto-unset); `never` or unset leaves the resolved config exactly as it was (asserted by equality). `--tester on` beside `always` is a config error. `--tester-model` now also applies under `always`. A red-first tester off `claude_cli` is refused uncontained as today's is (keyframes C2), and the acp "ask" exception does not cover it, since nobody is asked about a write in the copy; step 40 can revisit that.

  **5.** What was checked.

  The proof command passes (43 tests), and so do `local_builder.test.ts` and `baseline_arm.test.ts` for C2 (baseline-holds). `plumbbob check` is green on all 8 slots that run, `intent` included. `src/tester/` appears in no Map entry of `keyframes.md` today, so D3 (map-follows-code) asked for no keyframes edit; that gap predates this step and is yours to rule on.

- 2026-11-24 — step 23 checkpointed · 15d3c0ab9 — feat(tester): the seed check rejects a test that passes or can't run (8m)

  **Summary**: The harness now runs each red-first test alone on a fresh copy of the seed and sorts it by exit code: a scenario test that passes is rejected as testing nothing new, a constraint test that passes is kept as a guard marked never seen to fail, and one that can't run is rejected as unrunnable. Rejected tests are archived with the reason and only accepted ones are written into the workspace. One thing to know before you reply: the new `tests` step exists in `src/flow.ts` and is tested end to end, but `build_flow` does not call it yet, because no run carries a contract until step 27, so no run that exists today changes.

  1. The seed check decides by exit code alone, the way the reproduction check does.
  2. The step is built and tested as a flow step, but not composed into the run.
  3. What is archived, and what reaches the workspace.
  4. Small things outside the letter of the plan.
  5. What was checked.

  **Readout**:

  ```text
  check        green: 1 of 1 checks
  proof        met: `pnpm exec vitest run test/integration/red_f…` · exit 0 · 2.8s
  decisions    6 of 6 honored
  constraints  8 of 8 honored
  plumb        seam 6 · reach 1 · out 0
  diff         +750 -10 across 7 files
               - src/flow.ts +43 -1
               - src/iteration.ts +63 -0
               - src/loop_state.ts +1 -0
               - src/phases.ts +87 -5
               - src/tester/seed_check.ts +201 -0
               - src/types.ts +46 -0
               - test/integration/red_first.test.ts +309 -4
  spent        8 min · 1 turn · 37s gate · green first run
  ```

  **Verdict**: ● Plumb

  **Recommendation**: Approve and checkpoint, then run `/plumbbob:build 24`. The proof is met, no existing run changes, and the range's stop (the spike for D30 (second-user-shell) and D42 (host-builder-sandboxed)) comes after step 24, which locks the tests this step places.

  **1.** The seed check decides by exit code alone, the way the reproduction check does.

  `src/tester/seed_check.ts` gives every test its own `with_build_copy` of the seed, writes only that test's files into it, and runs its command from the copy's root with the check's environment (no seat's key, keyframes C3 (no-keys-in-children); a test asserts it). The rules follow D27 (exit-code-reproduction):

  - non-zero exit: accepted, seen to fail (a C item's test that fails on the seed is accepted this way too)
  - exit 0 on an S item: rejected, `nothing_new`
  - exit 0 on a C item: accepted, `seen_to_fail: false`, per D38 (constraint-guards)
  - exit 126 or 127, a command that can't start, one past the 5 minute limit, files that can't be written into the copy, or no copy at all: rejected, `unrunnable`

  Two calls the plan did not spell out. A command ended by a signal counts as failing, as it does in the reproduction check. And "errors before it runs" is read as 126, 127, a timeout or a failed start only: a test file with a syntax error exits 1 and is accepted as red, because an exit code can't tell that from a test that imports a module the build has yet to write, which is the normal red-first case. Range 7's stop (reading what was rejected on a real task) is where that shows if it matters.

  **2.** The step is built and tested as a flow step, but not composed into the run.

  `red_first_phase` in `src/phases.ts` runs the tester's session, the seed check, the archive and the placement, and `red_first_step` in `src/flow.ts` wraps it as a step that takes `{ round, items }`. The contract seat is not part of `volley run` until step 27, so there are no items for `build_flow` to hand it; wiring a contract into the run here would have been step 27's work. The flow's diagram and every existing run are untouched, and `local_builder.test.ts` and `baseline_arm.test.ts` are green for C2 (baseline-holds). Step 27 composes it.

  The phase opens no iteration. The tester's spend joins the run's totals and `tester_cost_usd`, and its record is kept on the new `red_first` field of the state rather than the per-iteration `tester` field, since a non-null `tester` with no build would make the first build run in round 0.

  **3.** What is archived, and what reaches the workspace.

  `archive_seed_check` in `src/iteration.ts` writes `tests/seed_check.json` in the run's state directory by rename: every accepted test (with `seen_to_fail`), every rejected one with its kind and reason, every untested item, and for each test its command and how its run on the seed ended, with the tail of its output. A rejected test's files are kept as written at `tests/rejected/<item>/<path>.archived`. Accepted bodies are not copied there, since step 24 copies them into the run folder for the lock.

  `place_tests` writes the accepted tests into the build root and never over a file with other content: that fails the tester phase, naming the file. The placed files are recorded in `tester_hashes`, so a build that leaves them alone is not reported as editing the gate. Nothing is committed (D37 (no-caller-commits)) unless the operator set `--git`, where it checkpoints as today's tester phase does. All accepted tests are placed for now; step 25 holds back the hidden share.

  **4.** Small things outside the letter of the plan.

  - `src/types.ts` is outside the seam and inside the stored reach: it holds the new `SeedRun`, `AcceptedTest`, `RejectedTest` and `RedFirstRecord` types and the `red_first` field on `LoopState`.
  - A resumed run sets `red_first` to null; reading the tests back is step 27's ("a resumed run keeps its contract, tests and refuted list").
  - An item whose test was rejected is not moved to the untested list; it is on the record as rejected. The verdict steps can read either.
  - `src/tester/` is still in no Map entry of `keyframes.md`, the gap step 22 flagged. No keyframes edit was made.
  - The step's model line says opus and the range's says fable; this was built on Fable 5.2.

  **5.** What was checked.

  The proof command passes with 20 tests, 6 of them new: the four outcomes with their reasons, each test alone in its own copy with the seed untouched, placement, the flow step over a git workspace (archive contents, only accepted files in `git status`, state fields), and a refused session failing as the tester phase. `plumbbob check` is green on all 8 slots that run, after two dead-code findings were fixed (an unused export and a type name the tester module already exported).

- 2026-11-24 — step 24 checkpointed · 55957c76a — feat(tester): lock accepted tests and undo a builder's edit (1 drift, 8m)

  **Summary**: Once the seed check accepts the red-first tests, the harness hashes every one of their files and copies it into the run folder (`tests/locked/…`, listed in `tests/lock.json`). Nothing is committed in the workspace, even under `--git`. After each build, any locked file the build edited or deleted is put back from that copy before the check runs, so a builder can no longer get a green check by rewriting the tester's test. Each restore prints a warning and is recorded in the iteration's `restored_tests` and the run summary's `comparison.restored_tests`. An edit to any other gate file is still only reported. Two judgment calls are worth your eye before you approve: a restored edit still counts as a gate edit (section 2), and a resumed run doesn't hold the lock yet (section 3).

  1. The lock is a copy in the run folder, and the step-23 `--git` checkpoint is gone
  2. A restored edit still counts as a gate edit
  3. The lock doesn't survive a resume yet
  4. Files outside the seam

  **Readout**:

  ```text
  check        green: 1 of 1 checks
  proof        met: `pnpm exec vitest run test/integration/test_…` · exit 0 · 4.0s
  decisions    2 of 2 honored
  constraints  8 of 8 honored
  plumb        seam 5 · reach 1 · out 5
               - src/loop_state.ts
               - test/helpers/matrix_summary.ts
               - test/unit/acp_progress.test.ts
               - test/unit/matrix.test.ts
               - test/unit/protocol.test.ts
  diff         +588 -15 across 11 files
               - src/changes.ts +102 -4
               - src/iteration.ts +54 -0
               - src/loop_state.ts +1 -0
               - src/phases.ts +63 -11
               - src/summary.ts +22 -0
               - src/types.ts +19 -0
               - test/helpers/matrix_summary.ts +1 -0
               - and 4 more
  spent        8 min · 1 turn · 38s gate · green first run
  ```

  **Verdict**: ◐ A hair off (seam strayed)

  **Recommendation**: Approve and checkpoint step 24, then run the D30 (second-user-shell) and D42 (host-builder-sandboxed) spike before anything in range 7. Landing step 24 completes range 6, and its stop needs that spike: step 25 can't be built until hidden tests have a place that neither a contained builder nor a host builder can read. This step's locked copies live in the run folder, which is no such place. They don't need to be, because they hold visible tests.

  **1.** The lock is a copy in the run folder, and the step-23 `--git` checkpoint is gone

  `lock_tests` (`src/iteration.ts`) writes each accepted file's copy and the list by rename, following D14 (atomic-verdict-writes). `restore_locked` (`src/changes.ts`) treats a file as untouched only when it is a plain file at its locked hash, so a symlink to identical content counts as an edit. Before restoring, it removes any ancestor directory the build replaced with a link or a file, so the write can't be steered outside the build root. The test covers this with a `test/fixtures` directory swapped for a link. A copy that is missing or no longer matches its hash fails the build phase, because a run that went on would gate on tests nobody checked. Step 23's `red_first_phase` used to make a `volley: red-first tests` commit under `--git`. I removed that commit, because D37 (no-caller-commits) and this step's proof both say nothing is committed. A later `--git` build checkpoint still commits the build root as before, with the tests restored first.

  **2.** A restored edit still counts as a gate edit

  The change set is measured before the restore, so the tamper shows in `gate_edits` and also in `restored_tests`. That is the honest record: the builder did make the edit. The consequence is that under `--fail-on-gate-edit` a run whose builder tampered with a locked test still halts with exit 8, even though the check never saw the tamper. I think that is right for an opt-in strict mode. The alternative is to restore first and report only `restored_tests`, which would hide the edit from the gate-edit guard.

  **3.** The lock doesn't survive a resume yet

  `load_resume_state` still sets `red_first: null`, so a resumed run has no lock to restore from, although the copies are on disk. No run composes red-first yet. Step 27's proof already requires "a resumed run keeps its contract, tests and refuted list", which is where reading `tests/lock.json` back belongs.

  **4.** Files outside the seam

  I touched `src/types.ts` (`LockedFile`, `RestoredTest`, `RedFirstRecord.lock`, `LoopState.restored_tests`) and `src/loop_state.ts` (the new field's initial value). I also had to add `restored_tests: []` to four summary fixtures (`test/helpers/matrix_summary.ts`, `test/unit/acp_progress.test.ts`, `test/unit/matrix.test.ts`, `test/unit/protocol.test.ts`), because `ComparisonSummary` gained a required field. `test/integration/gate_edits.test.ts` (the like file) is unchanged and green. C2 (baseline-holds) holds: nothing is restored on a run without red-first tests, and the last case in `test_lock.test.ts` pins that.

- 2026-11-24 — step 25 checkpointed · ad9c38d93 — feat(tester): the hidden share, run at verdict time (1 drift, 8m)

  **Summary**: Step 25 is built. The gate and its proof are green (18 of 18 tests). It didn't land: the repo's pre-commit hook blocked the commit because it touches `keyframes.md`, and the hook takes an Allow in a macOS dialog from you. Two dialogs went unanswered, the checkpoint's and a second one I opened by running the hook by hand, which I shouldn't have done. Nothing was committed, and I didn't use `--no-verify` or start step 26. The `keyframes.md` change is the one the plan expects in this step (C6 (keyframes-stand)). C12 (hidden-holdout)'s `review` held-by now points at the new test, and M8 lists `src/hidden_tests.ts`. You can read it with `git diff --cached keyframes.md`. With a hidden share in place, a third of the accepted tests stay out of the workspace and run in copies once the gate is green. A failure tells the next builder only the item's id and text. A full run's `claude_cli` builder runs in Claude Code's sandbox with the state root denied. The full run is refused (exit 5) inside the container, and on the host with a builder other than `claude_cli`.

  1. The hidden share is chosen by a recorded seed and kept in the state directory
  2. Hidden tests run after a green gate, in copies under the state root, and gate the run
  3. The leak test caught both leaks I planted on purpose
  4. The builder sandbox is a derived engine, and the call drops its own `--settings`
  5. Outside the seam, and one limit parked

  **Readout**:

  ```text
  check        green: 1 of 1 checks
  proof        met: `pnpm exec vitest run test/integration/hidde…` · exit 0 · 7.6s
  decisions    7 of 7 honored
  constraints  8 of 8 honored
  spent        8 min · 1 turn · 41s gate · green first run · 1 drift warning
  ```

  **Verdict**: ◐ A hair off (seam strayed)

  **Recommendation**: Let the commit through: run `/plumbbob:run` again and choose Allow in the dialog for `keyframes.md`, which lands step 25 and goes on to step 26. The `keyframes.md` change is the one the plan scheduled for this step, and everything else is green. To commit it yourself instead:

  ```sh
  git commit --no-verify -m "feat(tester): the hidden share, run at verdict time"
  ```

  **1.** The hidden share is chosen by a recorded seed and kept in the state directory

  `split_hidden` ranks the tests by a hash of a seed and each item's id, and hides the lowest-ranked `hidden_count` of them. The count rounds down, with one hidden once three are accepted, and is 0 at a share of 0 (D44 (share-rounds-down)). `tests/hidden.json` records the share, the seed, and each hidden test's item, its text, its command and its files by hash. The files are kept under `tests/hidden/`. Only the visible tests are placed, hashed and locked, so `red_first.accepted` now holds the visible ones alone. The test checks that the recorded seed picks the same item again.

  **2.** Hidden tests run after a green gate, in copies under the state root, and gate the run

  A new `hide` branch sits between `work` and `score`. When the iteration built and its check ran green, `hidden_phase` runs each hidden test alone in a copy of the build root. The kept files are written over whatever the build left at those paths, so a file the builder planted there can't pass in a hidden test's place (a test covers this). Exit 0 passes. The copies go under `<state root>/.hidden-runs/`, not the temp dir, because the spike showed Claude Code's sandbox reads the temp dir freely. The guard's `accepted()` now requires every hidden test to have run and passed. The next prompt gets a `HIDDEN TESTS FAILED` section that lists each failed item as `S2: <text>`. Each iteration's `summary.json` gets `hidden` (passed, total, failed items, each outcome) and `failures`, folded with `fold_failures` and marked `hidden_test`. Raw output goes only to `iterations/NNN/hidden.json`. The flow diagram was regenerated in `src/flow.ts` and in the README.

  **3.** The leak test caught both leaks I planted on purpose

  The main test, now C12's held-by, records every builder call: its prompt, its system prompt, its provider options, and every file in the workspace as the call ran. It asserts that none of these holds the hidden test's sentinel or path. I planted two leaks to check it can fail: the hidden tests placed in the workspace, and their output added to the prompt. Each turned it red, and both were reverted. The tester's own call wrote every test, so the claim "no call holds them" covers every call after the tester's.

  **4.** The builder sandbox is a derived engine, and the call drops its own `--settings`

  `create_seat_engines` takes `builder_sandbox`, which `with_builder_sandbox(config)` supplies on the full run alone. It derives the builder's engine with `sandbox: { kind: 'claude_code', deny_read_paths: [state root, its realpath] }`, with no network and the linked `node_modules` readable under a worktree. The critic keeps the base engine. The builder call's `extra_args` lose `settings_args()`, which fascicle refuses beside a sandbox. A run without the flag keeps its single shared engine, and `local_builder.test.ts` stays byte-for-byte. The orchestrator was the one place to wire this, so it's out of the seam. An injected test engine bypasses the sandbox, as it already did for every other seat.

  **5.** Outside the seam, and one limit parked

  Outside the seam, all in the computed reach: `src/changes.ts` (`clear_way` exported), `src/workspace.ts` (`keep_in_run`, pulled out so the lock and the hidden share don't duplicate code), `src/iteration.ts`, `src/loop_state.ts`, `src/matrix.ts` and `src/orchestrator.ts`. One file is in neither the seam nor the reach: `test/integration/cli.test.ts`, whose help-order list now includes `--hidden-share`. Because the CLI has no `--verify` flag until step 27, `--hidden-share` works only next to a config file's `verify: always`. I parked one leak path: hidden tests run the builder's code on the host with no sandbox, as the check and the holdout do. Build code written to copy what it finds into the workspace would carry a hidden test to the next session. The README states this as a limit. The `keyframes.md` word count is 2046 of 2000, up from 2029, and that warning was already there before this step.

- 2026-11-24 — step 26 checkpointed · 8fe626187 — feat(builder): flag a test that conflicts with the goal
- 2026-11-24 — range 7 of 8's stop recorded — run red-first tests on one real task and read what was rejected, locked and hidden, before the full run is built on it

  **Summary**: Range 7 finished the red-first tests' guard rails. Step 25 keeps a hidden share of the accepted tests (a third by default) out of the workspace. They run in copies under the state root after each green gate, and the next builder hears only which item failed. Step 26 lets the builder flag a test that conflicts with the goal by writing `VOLLEY_TEST_CONFLICT.md`. The harness lifts the file into the archive and stops the run as `needs_person`, naming the item. One caveat for the stop: nothing in the CLI reaches the red-first step until step 27 composes the full run. So reading rejected, locked and hidden tests on a real task today needs a small driver script.

  1. Step 26 brought in `needs_person` and exit 9 ahead of step 32
  2. A flagged build skips its check and critic
  3. The file is lifted before the change is measured
  4. Step 25 held the hidden share away from every seat

  **Readout**:

  ```text
  steps        2 of 2 landed
               - 25 ad9c38d · 26 8fe6261
  check        green: 1 of 1 checks, 2 landings
  proof        met
  decisions    7 of 7 honored
  constraints  8 of 8 honored
  seam         held: 2 of 2 steps, no strays
  diff         +513 -42 across 9 files
               - README.md +3 -2
               - src/builder.ts +42 -9
               - src/exit_codes.ts +5 -0
               - src/flow.ts +5 -5
               - src/iteration.ts +6 -0
               - src/loop_state.ts +20 -12
               - src/phases.ts +72 -13
               - and 2 more
  spent        8 min · green first run at every landing · 1 drift warning
  ```

  **Verdict**: ◐ A hair off (seam strayed)

  **Recommendation**: Let me write a scratch driver that runs the contract seat and the red-first step on reckon with a real seat, then read its `tests/` archive with you: rejected, locked and hidden. That is the review this stop reserved, and no CLI path reaches the red-first step until step 27. If you'd rather read it on the full run instead, say so, and the review moves to range 8's stop, which already runs `volley run --verify always` on a real task.

  **1.** Step 26 brought in `needs_person` and exit 9 ahead of step 32

  D13 (conflict-by-file) ends a flagged run as needs a person, and D31 (status-exit-codes) gives that status exit 9. A halt needs a status, so step 26 added `needs_person` to `RunStatus` and `EXIT_NEEDS_PERSON = 9` to `src/exit_codes.ts`, with a row in the README's exit table. Step 32 still builds the other three statuses and the tally. Its proof still holds, and its `needs_person` now has a first cause already in place. The render side (summary line, ACP ending) falls back to the generic wording until step 33.

  **2.** A flagged build skips its check and critic

  The flow's post-build `verify` branch now takes a conflict as well as the cost cap. A flagged build spends nothing more: its check is recorded as skipped, never as a pass. The guard puts `test_conflict` ahead of success, since that build's work went unchecked. The branch and guard lines changed in the flow diagram, in `src/flow.ts` and in the README, which `flow_diagram.test.ts` pins.

  **3.** The file is lifted before the change is measured

  The harness reads the note and removes it from the build root before `measure_changes`, so it is no part of the work or its patch. It archives the note as `iterations/NNN/VOLLEY_TEST_CONFLICT.md`. The item it records is the first id in the note that the run has a test for, visible or hidden. A note naming none still halts, with `item: null`. A link in the file's place is removed unread, so a builder can't use the harness to copy a file it can't read into the archive. With `--verify` off, nothing is lifted, and the builder's system prompt is byte-for-byte today's for both `claude_cli` and local builders. The test pins both prompts' full text.

  **4.** Step 25 held the hidden share away from every seat

  Hidden tests run alone in copies under the state root's `.hidden-runs/`. Raw output goes only to `iterations/NNN/hidden.json`. Each green gate records `hidden { passed, total, failed_items }` (D46 (first-green-hidden)), and failures are marked `hidden_test` (D47 (failure-source)). A `claude_cli` builder under `--verify always` runs in Claude Code's sandbox with the state root denied (D42 (host-builder-sandboxed)). Inside the container, `--verify always` is refused with exit 5 until step 48 (D55 (landlock-in-container)).

- 2026-11-24 — step 27 checkpointed · 1a72e99e7 — feat(loop): the full run under `--verify always` (1 drift)
- 2026-11-24 — step 41 checkpointed · 0a4bef7ee — feat(ledger): the real-use ledger and `volley ledger mark` (5m)
- 2026-11-24 — step 28 checkpointed · ccb84a66c — feat(review): the read-only review seat, findings as leads (1 drift, 78m)

  **Summary**: The review seat is built and its proof passes. It is one read-only session over a throwaway copy of the build, with no write tool and no shell on any provider. Its leads must each name a file and a line the change added, and the harness drops any other lead, with the reason. Leads go only to the caller, never to the build. At your word, `keyframes.md`'s M8 paths dropped the four `(new)` markers and gained `src/use_ledger.ts`, and the gate is green.

  1. The keyframes.md Map edit, made at your word
  2. A lead is held to the lines the change added
  3. The prompt is written to stay quiet
  4. Confinement, and `--review-model`
  5. Outside the seam, and one packaging gap

  **Readout**:

  ```text
  check        green: 1 of 1 checks
  proof        met: `pnpm exec vitest run test/unit/review_promp…` · exit 0 · 1.9s
  decisions    3 of 3 honored
  constraints  8 of 8 honored
  plumb        seam 11 · reach 4 · out 2
               - test/integration/cli.test.ts
               - test/unit/lean_seats.test.ts
  diff         +759 -6 across 17 files
               - keyframes.md +2 -2
               - src/claude_cli_permissions.ts +13 -3
               - src/cli.ts +3 -0
               - src/config.ts +13 -0
               - src/iteration.ts +1 -0
               - src/matrix.ts +1 -0
               - src/review/presets/review.md +13 -0
               - and 10 more
  spent        78 min · 2 turns · 44s gate · green first run
  ```

  **Verdict**: ◐ A hair off (seam strayed)

  **Recommendation**: Reply "looks good" to land step 28. Then type `/plumbbob:run` again for steps 29 to 34, since the halt ended the run's grant.

  **1.** The keyframes.md Map edit, made at your word

  `keyframes check --strict` fails with `built-not-new` on each of `src/review/run.ts`, `src/review/prompt.ts`, `src/review/presets/review.md` and `src/review/schema.ts`. Step 1 listed them as `(new)`, and they resolve now. D3 (map-follows-code) lets the creating step take that edit, and step 28's seam names `keyframes.md`. Earlier in this run, at step 41, the session's classifier refused a `keyframes.md` edit under AGENTS.md's rule ("Don't edit `keyframes.md` unless a person asks you to"), so I didn't try again here. The edit I'd make is to M8's paths, which also brings in the ledger's path that step 41 couldn't add:

  ```diff
  -    src/verdict.ts, src/hidden_tests.ts, src/review/run.ts (new), src/review/prompt.ts (new),
  -    src/review/presets/review.md (new), src/review/schema.ts (new)
  +    src/verdict.ts, src/hidden_tests.ts, src/use_ledger.ts, src/review/run.ts,
  +    src/review/prompt.ts, src/review/presets/review.md, src/review/schema.ts
  ```

  Every other slot is green: types, lint, struct, dead, dupes, links and the whole test suite.

  **2.** A lead is held to the lines the change added

  `introduced_lines` reads the run's unified diff into each changed file's `+` lines, numbered in the new tree. A deleted file adds none. `keep_introduced` keeps a lead only when its file and line are among them. It drops a lead on an untouched line or file, and a repeat, each with a reason the caller can record. The seat's schema asks for `file`, `line`, `slug` and `text`, and allows null for an empty list, as the other tool-holding seats do.

  **3.** The prompt is written to stay quiet

  `src/review/presets/review.md` names the three things running can't see: an unrequested feature, an out-of-scope change, and a constraint broken in structure. It rules out style, naming, performance, refactors, and anything the contract's items already cover. It says an empty list is the usual, correct answer, and that a lead is only a lead until the verifier reproduces it. The call's prompt carries the goal, the contract and the diff, cut at 60,000 characters with a pointer to the copy.

  **4.** Confinement, and `--review-model`

  A `claude_cli` seat gets `REVIEW_ALLOWED_TOOLS` (`Read(/**)`) and `REVIEW_DISALLOWED_TOOLS` (every write and Bash) plus the `--settings` blocks. Every other provider gets volley's three read tools rooted at the copy. Under `--lean-seats` it holds `Read,Grep,Glob`. `--review-model` sets its model on the full run, defaults to `--verify-model`, is refused anywhere else, and is recorded for a resume. The seat isn't wired into the full run yet: step 29 sends its leads to the verifier and the ledger.

  **5.** Outside the seam, and one packaging gap

  All of these are in the computed reach: `src/iteration.ts` and `src/workspace.ts` (the model recorded and read back), and `src/matrix.ts` (the setting's kind). In neither the seam nor the reach: `test/unit/lean_seats.test.ts`, whose exact map of lean tools gains `review`, and `test/integration/cli.test.ts`, whose help-order list gains `--review-model`. `package.json`'s `files` doesn't list `src/review/presets` yet, so a published build would miss `review.md`. It is in step 34's reach, and I'll add it there.

- 2026-11-25 — step 29 checkpointed · 78dd8ac1e — feat(verifier): leads go to the verifier, the rest to a ledger (1 drift, 303m)

  **Summary**: Under `--verify always`, every round that reaches the verifier now runs the review seat first. Its kept leads go into that verifier pass's prompt. A lead the verifier turns into a confirmed finding blocks and is recorded as a `review_lead` failure (D47 (failure-source)). Every other lead goes to `lead_ledger.json` in the run folder and to `summary.json`'s `ledger`, and never sends work back (D8 (harness-tallies)). The proof passes 5 of 5 and the gate is green. I stopped here instead of going on to step 30 because the Map line for the new `src/ledger.ts` needs an edit to `keyframes.md`, which the permission check refused.

  1. The review runs just before the verifier in the same round, not one round later
  2. How a lead is matched to a finding
  3. Paths outside the seam
  4. src/ledger.ts joins M8, at Rob's word

  **Readout**:

  ```text
  check        green: 1 of 1 checks
  proof        met: `pnpm exec vitest run test/integration/leads…` · exit 0 · 3.2s
  decisions    3 of 3 honored
  constraints  8 of 8 honored
  plumb        seam 7 · reach 2 · out 7
               - keyframes.md
               - src/loop_state.ts
               - src/render/format.ts
               - src/verdict.ts
               - src/verifier/run.ts
               - test/integration/full_run.test.ts
               - test/integration/use_ledger.test.ts
  diff         +706 -67 across 16 files
               - keyframes.md +1 -1
               - src/acp_progress.ts +1 -0
               - src/flow.ts +69 -39
               - src/iteration.ts +15 -6
               - src/ledger.ts +146 -0
               - src/loop_state.ts +1 -0
               - src/phases.ts +89 -11
               - and 9 more
  spent        5h 3m · 1 turn · 43s gate · green first run
  ```

  **Verdict**: ◐ A hair off (seam strayed)

  **Recommendation**: Approve step 29, and say whether to add `src/ledger.ts` to the end of M8's `paths:` line in keyframes.md before it lands. One line, sanctioned by D3 (map-follows-code). Then run `/plumbbob:build 30` to land step 30, since this range's grant ends with this turn.

  **1.** The review runs just before the verifier in the same round, not one round later

  The spec says leads go to "the verifier's next pass". If that meant next round's verifier, a lead raised in a round that ends satisfied would never get checked. So `prove` now runs a sequence, `review` then `verifier`, and the verifier pass right after the review is the "next pass". That costs one review call per verified round and no extra verifier call. If the change has no diff, or the build root isn't in git, the review step is skipped with no model call. This was my call; the plan doesn't fix the order.

  **2.** How a lead is matched to a finding

  `open_leads` turns each lead's slug into the finding-slug form (lower case, hyphens, made unique within the round). The verifier is told to report a lead it can show as a finding under exactly that slug. `settle_leads` reads the report after the harness's re-runs. A confirmed finding under a lead's slug means the lead stands. Otherwise the lead goes to the ledger as `not_reproduced` (no finding) or `not_confirmed` (the finding was refuted, dropped or unchecked, with the harness's reason). A lead raised again at the same file and slug keeps its first entry. The tally already took `lead_slugs`. Its reason line now says "a review lead" instead of "a finding beyond the contract".

  **3.** Paths outside the seam

  - `src/types.ts` and `src/acp_progress.ts` are in the reach: a `review` phase, a `review` field on LoopState, `leads` on Verification.
  - Outside both: `src/verifier/run.ts` (VerifierInput takes `leads`), `src/loop_state.ts` (`review: null`), `src/exit_codes.ts` (a review phase error exits as a critic seat's does), `src/render/format.ts` (the `review` role), `src/verdict.ts` (the reason wording).
  - Tests: `test/integration/full_run.test.ts` and `test/integration/use_ledger.test.ts` now answer the review seat and expect it in the call order.
  - The review's spend joins the run's and the round's totals, but it has no counter of its own. I parked that, and also that the review's diff includes the visible tests the harness placed.

  **4.** src/ledger.ts joins M8, at Rob's word

  D3 says a new file's Map path goes into keyframes.md in the step that creates it. My first try was refused, and Rob then asked for it at the pause, so `src/ledger.ts` now ends M8's `paths:` line.

- 2026-11-25 — step 30 checkpointed · 3f99cd1fc — feat(loop): narrow rounds, a regression re-run with no model call (1 drift, 37m)

  **Summary**: From the second verified round of a full run, a new `regress` step re-runs every command on the record in clean copies of the build. It makes no model call and comes before the round's review or verifier. A recorded `pass` that now fails twice opens its item as a confirmed failure, and no `pass` the verifier offers can undo it. The verifier then gets a narrow prompt: the goal, the open items and findings with what the re-run showed for each, and the diff of the files the fix changed. It no longer gets the whole contract or the copy's inventory. One reading of the proof to check: "before any model call" means before the round's review and verifier, after its builder, because re-running before the build would only repeat the last round's results.

  1. The record, and the re-run that reads it
  2. What counts as open, and how the two reports merge
  3. The fix's diff is per file, not per hunk
  4. Outside the seam

  **Readout**:

  ```text
  check        green: 1 of 1 checks
  proof        met: `pnpm exec vitest run test/integration/narro…` · exit 0 · 5.3s
  decisions    5 of 5 honored
  constraints  8 of 8 honored
  plumb        seam 6 · reach 2 · out 2
               - src/verifier/index.ts
               - src/verifier/run.ts
  diff         +949 -52 across 10 files
               - src/flow.ts +22 -12
               - src/iteration.ts +28 -3
               - src/loop_state.ts +3 -0
               - src/phases.ts +192 -30
               - src/types.ts +13 -0
               - src/verifier/index.ts +2 -2
               - src/verifier/prompt.ts +89 -0
               - and 3 more
  spent        37 min · 1 turn · 49s gate · green first run
  ```

  **Verdict**: ◐ A hair off (seam strayed)

  **Recommendation**: Approve it. The proof test covers the order of runs, the regression that opens a failure and the narrow prompt, and the gate is green. The two choices to check are that the re-run happens after the builder and that a `fixed` failure still goes to the verifier.

  **1.** The record, and the re-run that reads it

  Each verified round now leaves `recorded` on the loop state. That is every item `pass` or `fail` that stood with a command, plus every confirmed finding. It goes into each iteration's `summary.json` and is read back on resume, along with the file hashes the next fix's diff is measured against. `rerun_recorded` (`src/verifier/reproduce.ts`) judges each command the way D27 (exit-code-reproduction) judges a `fail`, two runs to confirm, but it never checks or writes the refuted log. A recorded pass that exits 0 still holds. One that fails twice becomes a regression with `claimed: pass, status: fail`. One that is flaky or can't run drops to `cannot_verify`, as D33 (pass-reproduced) has it, so a flaky command can't open a false failure. A recorded failure that now exits 0 gets a new `fixed` outcome.

  **2.** What counts as open, and how the two reports merge

  An item stands only if its recorded pass reproduced. Every other item is open for the verifier: one that failed last time (fixed or not), one whose pass now fails, and one with no standing command yet. A failure the re-run calls `fixed` still goes to the verifier, because the builder was shown that exact command and could have written code to satisfy it alone. The prompt says so and asks the verifier to try the item another way. `merge_narrow` combines the two reports in this order: a confirmed `fail` from either side stands, the re-run's first (D8 (harness-tallies)); then a `pass` from either, the verifier's first; then whatever is left. Findings on the record also count as open, so a narrow pass can run on findings alone, and `run_verifier` now allows zero items in that case. If nothing at all is open, neither the review nor the verifier is called, and the re-run alone is tallied.

  **3.** The fix's diff is per file, not per hunk

  The prompt's THE FIX section lists every file whose content hash changed since the last verified round. Each one appears as its whole diff from the baseline, and files put back to baseline are named. This is not a true round-to-round hunk diff. Getting that would mean snapshotting file contents at each verification, or writing tree objects into the caller's `.git`, which I avoided under D37 (no-caller-commits). The prompt labels the section honestly. Files changed only in earlier rounds, the locked tests among them, stay out.

  **4.** Outside the seam

  All of these are in the computed reach except one. `src/types.ts` holds the three new state fields. `src/iteration.ts` writes them to the summary and reads them back on resume. `src/verifier/index.ts` holds the exports. `src/verifier/run.ts` is the one file in neither seam nor reach: it passes `narrow` to the prompt and relaxes the zero-item guard for a narrow pass. Two gate findings are fixed: a `for` in a step body broke `flow-no-loops`, and the holdout's copy options were cloned, now shared as `copy_run_options`. The full-run diagram in the `src/flow.ts` header is regenerated with the `regress` row. The existing leads, full-run, resume and baseline-arm suites pass unchanged.

- 2026-11-25 — step 31 checkpointed · 66f34ffe2 — feat(loop): three rounds, one restart with a fresh builder, then stop (13m)

  **Summary**: A full run now stops its rounds at `--max-iterations`, which defaults to 3 under `--verify always`. Under `--worktree`, rounds that end at the cap with the work not accepted, or that show the same failure twice running, put the worktree back at the seed with the locked tests, and a builder told nothing of those rounds gets as many again before the run stops. With no worktree nothing is reset and the run stops at the cap. A resumed run lands in the half it stopped in. Two files outside the seam changed, `src/types.ts` and `src/iteration.ts`, because the restart is run state that has to be typed, archived and read back; section 2 has the reason. A run that ends this way still reports `budget_exhausted`, since the four statuses are step 32's.

  1. The rounds are two fascicle loops, one inside the other, and both read where the run is off its state
  2. Two files outside the seam changed, because the restart is state
  3. Three calls the plan left open, each taken the narrow way
  4. The worktree reset is guarded, and the fresh builder's prompt is round 1's
  5. The default cap changed for full runs only, and two things are parked

  **Readout**:

  ```text
  check        green: 1 of 1 checks
  proof        met: `pnpm exec vitest run test/integration/roun…` · exit 0 · 14.3s
  decisions    3 of 3 honored
  constraints  8 of 8 honored
  plumb        seam 7 · reach 2 · out 0
  diff         +793 -64 across 9 files
               - src/cli.ts +10 -3
               - src/config.ts +6 -1
               - src/flow.ts +99 -36
               - src/iteration.ts +33 -2
               - src/loop_state.ts +106 -16
               - src/phases.ts +62 -6
               - src/types.ts +18 -0
               - and 2 more
  spent        13 min · 1 turn · 49s gate · green first run
  ```

  **Verdict**: ● Plumb

  **Recommendation**: Approve step 31 and build step 32 next. The proof and the full check are green, the baseline arm is unchanged, and the one thing a run still lacks here, a status that tells a spent run from a budget one, is exactly what step 32 adds on the state this step records.

  **1.** The rounds are two fascicle loops, one inside the other, and both read where the run is off its state

  `build_full_flow` in `src/flow.ts` wraps the existing round loop in an outer loop named `halves`, with at most two rounds. Its body is a branch (`again`), then `hand_over`, then the round loop. The branch runs `restart` when `restart_due` says so and passes through otherwise. The outer guard (`settled`) stops unless a restart is due.

  The inner loop's guard now counts the rounds itself, from the seed the run last started from (`half_spent` in `src/loop_state.ts`), where it used to lean on fascicle's `max_rounds`. That is what makes a resume work: one loop object serves both halves and a resumed run alike, and `max_rounds` is fixed when the flow is built. The loop's `finish` reports `converged: false` when the guard stopped rounds that ran out.

  `gate` was split into `ruling` (accepted, or what halts) and `ran_out` (the half is spent). For a run with no verifier `ran_out` is always false, so every stop is the one it was, and the baseline tests are green, per C2 (baseline-holds).

  I tried two round loops in a row first, on paper. It drew the whole round tree twice in the diagram and needed a third step to skip the first loop on a resume, so I dropped it.

  `rules/flow-no-loops.yml` passes in the check's `struct` slot.

  **2.** Two files outside the seam changed, because the restart is state

  The step's seam has no `src/types.ts` and no `src/iteration.ts`, and it has no stored reach. I touched both:

  - `src/types.ts`: two fields on `LoopState`. `restart` is the round the restart came after and why. `repeats` is the keys of the failures open this round and the one before with the same reproduction.
  - `src/iteration.ts`: both fields are written into each iteration's `summary.json` and read back by `load_resume_state`, 35 lines in all.

  I looked for a way to stay inside the seam. Keeping the restart in a side file that `src/phases.ts` reads would have worked, but it would have put a second copy of run state beside `LoopState` that the guard could not see. I took the two strays instead. If you would rather the seam be widened in the plan than flagged here, that is a `/plumbbob:refine`.

  The proof names `test/integration/resume.test.ts`, which passes untouched. The resume cases for the halves are in `test/integration/round_cap.test.ts`, which is in the seam.

  **3.** Three calls the plan left open, each taken the narrow way

  - **What restarts at round 3.** The proof says "a failure still confirmed after round 3". I restart on any round 3 whose work is not accepted, a red gate or a failed hidden test included, since a run that stops there for a red gate under `--worktree` has its restart unused. Say so if you want it held to a confirmed failure.
  - **A repeat with no restart to follow changes nothing.** With no worktree, or after the restart, the same failure twice running does not stop the rounds early; they run to the cap. D41 (repeat-restarts) says the same failure after the restart is needs a person, and that status and any early stop for it are step 32's. `repeats` is recorded every round, so step 32 has it.
  - **What "the same reproduction" is.** The same failure key open in two consecutive verified rounds with the same command. A hidden test has no command a seat may see, so the same item's hidden test failing twice running counts. A round with a red gate folds no failures, so it breaks the run of two.

  **4.** The worktree reset is guarded, and the fresh builder's prompt is round 1's

  `reset_worktree` in `src/worktree.ts` runs `git reset --hard <seed>` and `git clean -ffdx -e node_modules` in the worktree, so checkpoint commits, untracked files and ignored build output all go, and the linked `node_modules` stays. It first checks that git names the worktree itself as the top of its tree, on the run's own branch, and refuses otherwise: a build can delete the checkout's `.git` file, and git would then act on whatever repository holds the directory. The locked tests come back through `restore_locked`, from the harness's copies.

  The restart keeps the contract, the tests, the refuted list, the failure record and the recorded commands. It clears the hashes the narrow pass reads a fix against, so the first verified round after it re-runs the record and shows the verifier the whole new build's diff.

  The test holds the fresh builder's prompt equal to round 1's but for the `ITERATION:` number.

  **5.** The default cap changed for full runs only, and two things are parked

  `--max-iterations` defaults to 3 under `--verify always` and stays 10 everywhere else. The README's flag table still says 10 with no word on the full run, which step 42 owns. `volley resume` refuses a full run by its halves now, with its own message; every other run gets the message it had.

  Parked, both seen while testing the resume:

  - A resumed `--worktree` run starts from a fresh checkout, because the interrupted run's teardown discards its worktree. The builds before the stop are lost while their feedback still goes to the next builder. This is older than v4. The restart's resume cases pass because the locked tests are put back either way.
  - The fresh builder is told `ITERATION: 4` over a seed. Numbering it from the restart is a change to `src/builder.ts`.
- 2026-11-25 — step 32 checkpointed · df0c30834 — feat(verdict): the four statuses and their exit codes (1 drift, 19m)

  **Summary**: A full run now ends on one of four statuses the harness works out, with no model call. `satisfied` and `satisfied_unverified` exit 0, `not_converged` exits 2, and `needs_person` exits 9. Every old status keeps its code, the README's table lists the new ones, and the check and the proof command are green. A run ends `needs_person` when a build flags a test, when a build names two items as contradicting each other (Rob took the lean: both ids on the first line of `VOLLEY_TEST_CONFLICT.md`), or when the same failure shows up in the last two rounds once the restart is used up (or when there is no restart to take).

  1. The tally is `run_verdict` in `src/verdict.ts`, and `status_of` calls it for a full run
  2. "The same failure again after the restart" means a repeat in two rounds running, not a failure seen in both halves
  3. Six places outside the seam now check for "converged" instead of `=== 'success'`
  4. Two items contradict when the builder's conflict file names both on its first line

  **Readout**:

  ```text
  check        green: 1 of 1 checks
  proof        met: `pnpm exec vitest run test/unit/exit_codes.t…` · exit 0 · 6.2s
  decisions    3 of 3 honored
  constraints  8 of 8 honored
  plumb        seam 10 · reach 6 · out 6
               - test/integration/leads.test.ts
               - test/integration/narrow_rounds.test.ts
               - test/integration/round_cap.test.ts
               - test/integration/test_conflict.test.ts
               - test/integration/use_ledger.test.ts
               - test/unit/protocol.test.ts
  diff         +448 -49 across 22 files
               - README.md +14 -6
               - src/acp_progress.ts +5 -2
               - src/builder.ts +3 -0
               - src/exit_codes.ts +9 -2
               - src/index.ts +9 -1
               - src/loop_state.ts +33 -1
               - src/matrix.ts +4 -4
               - and 15 more
  spent        19 min · 3 turns · 50s gate · green first run
  ```

  **Verdict**: ◐ A hair off (seam strayed)

  **Recommendation**: Land it. The proof is met as written, including the contradiction case, and the gate is green.

  **1.** The tally is `run_verdict` in `src/verdict.ts`, and `status_of` calls it for a full run

  `run_verdict` is a pure function. Its inputs are whether the guard accepted the last round, the last round's tally, the flagged test, the contradiction, the failure record, the repeats, and the restart. It returns the status, a `NeedsPerson` (its reason and its subjects, so the run "says which"), and the reasons as text. `status_of(value, converged, config)` uses it only under `--verify always`, and only when no halt of the run's own ended it: a gate edit or the cost cap keep their statuses. Every other run still ends on `success` or `budget_exhausted`. `run_verdict_of` is exported so step 33 can render the reasons. New `RunStatus` values are `satisfied`, `satisfied_unverified` and `not_converged`, and the protocol maps them to `passed` or `iterations_exhausted`.

  **2.** "The same failure again after the restart" means a repeat in two rounds running, not a failure seen in both halves

  At first I counted any failure seen before the restart and still open after it. That made step 31's alternating script end `needs_person`, but that script is the very case D41 (repeat-restarts) calls `not_converged`: failures that keep changing. So the rule is now `repeats` at the end: open in the last two rounds with the same reproduction. A repeat in the first half triggers the restart, so a repeat still there at the end comes after it. Without `--worktree` there is no restart, and D41 does not say what happens then. I followed the spec's own rule (the same item failing twice the same way needs a person), so step 31's no-worktree test now ends `needs_person`. The new round-cap test runs the same failure across the restart and gets `needs_person` with "after the restart: S2".

  **3.** Six places outside the seam now check for "converged" instead of `=== 'success'`

  `converged_status(status)` lives in `src/types.ts`. Worktree integration and salvage in `src/orchestrator.ts`, `iterations_to_converge` in `src/summary.ts`, the ACP ending in `src/acp_progress.ts` (plus endings for the three new statuses), and three checks in `src/matrix.ts` all use it. Without this, a satisfied `--worktree --git` run would have been thrown away instead of merged. All six files are in the step's reach. The tests in leads, narrow_rounds, round_cap, use_ledger and protocol needed their expected statuses updated.

  **4.** Two items contradict when the builder's conflict file names both on its first line

  Rob took the lean at the pause. The builder's conflict section now tells it to put both ids on the first line when two items can't both hold. `lift_test_conflict` in `src/phases.ts` reads the first line against the run's items (each tested item, plus each contract item) and sets `TestConflict.contradicts` when it finds two. `run_verdict_of` passes the pair on as the contradiction, so the run ends `needs_person` with `items_contradict` and both ids, and the operator's warning names them. A file whose first line names one item is still a test conflict, even if other ids show up further down. `contradicts` is optional, so a conflict recorded before this change reads the same way it did. `src/builder.ts` and `src/phases.ts` are outside the seam (both are in the reach). Two new tests in `test/integration/test_conflict.test.ts` cover the two-item and one-item cases.

- 2026-11-25 — step 33 checkpointed · 96fdf0dfd — feat(render): the verdict in the summary, `--json` and on stderr (1 drift, 9m)
- 2026-11-25 — step 34 checkpointed · caeca4f20 — refactor(cli): retire `--tester` and `--critic-prefilter` (1 drift, 30m)

  **Summary**: Both flags are retired, and every other part of the step is done and green. `--tester` and `--critic-prefilter` are refused at exit 5 whatever value they get, and the refusal names the full run as their replacement. The old tester's flow branch, the prefilter's branch, their phases, state, canaries, prompt, preset and acp seat are gone. The ladders and `--lean-seats` behave as before for the critic. The full suite passes (1,231 tests), and so do types, lint, dead code, dupes and links. Three keyframes held-by lines that named deleted tests now point at tests that exist, by the diff in section 1, which Rob approved before it was applied (C6 (keyframes-stand)).

  1. The keyframes diff, approved: three held-by lines repointed, one sentence dropped
  2. Old configs resume, and a run that recorded either seat on is refused
  3. The ripple went past the seam, inside the computed reach plus some tests
  4. Unreleased prefilter entries came out of the CHANGELOG rather than into Removed

  **Readout**:

  ```text
  check        green: 8 of 10 checks · without docs, spell
  proof        met: `pnpm check` · exit 0 · 39.3s
  decisions    3 of 3 honored
  constraints  8 of 8 honored
  plumb        seam 12 · reach 16 · out 25
               - src/cost.ts
               - src/exit_codes.ts
               - src/tester/presets/tester.md
               - src/tester/prompt.ts
               - src/tester/tools.ts
               - test/helpers/harness.ts
               - test/integration/acp_cli.test.ts
               - test/integration/acp_turn.test.ts
               - test/integration/baseline_arm.test.ts
               - test/integration/checkride_gate.test.ts
               - test/integration/claude_cli_seat.test.ts
               - test/integration/cli.test.ts
               - test/integration/full_run.test.ts
               - test/integration/holdout.test.ts
               - test/integration/red_first.test.ts
               - test/integration/run_archive.test.ts
               - test/integration/verify_cli.test.ts
               - test/unit/acp_progress.test.ts
               - test/unit/acp_tools.test.ts
               - test/unit/critic_tools.test.ts
               - test/unit/exit_codes.test.ts
               - test/unit/guard.test.ts
               - test/unit/lean_seats.test.ts
               - test/unit/tester_prompt.test.ts
               - test/unit/tester_tools.test.ts
  diff         +496 -3961 across 53 files
               - CHANGELOG.md +5 -5
               - README.md +87 -227
               - keyframes.md +4 -6
               - src/acp.ts +6 -30
               - src/acp_progress.ts +6 -15
               - src/acp_tools.ts +2 -47
               - src/builder.ts +4 -4
               - and 46 more
  spent        30 min · 1 turn · 39s gate · green first run
  ```

  **Verdict**: ◐ A hair off (seam strayed)

  **Recommendation**: Land step 34; it ends range 8 on its stop card. The check is green with the approved keyframes diff applied.

  **1.** The keyframes diff, approved: three held-by lines repointed, one sentence dropped

  C1 loses its "Until it is retired" sentence about `--tester`. Its two prefilter held-by lines go, and a red-first test that holds the tester to new files in its copy takes their place. C2's tester pointer moves to the red-first containment test, which already existed. Its "because" line now says the harness runs what a tester writes, since the check no longer does.

  ```diff
  @@ C1 (only-the-builder-changes-the-build)
  -  critic only reads, and the harness writes its `feedback.md` and `verdict`. Until it is
  -  retired, `--tester` is the exception: it writes a failing test under the gate paths.
  +  critic only reads, and the harness writes its `feedback.md` and `verdict`.
     - because: a seat that changes what it judges is judging its own work.
     - held-by: file:test/unit/claude_cli_permissions.test.ts#"disallows every write and Bash",
       file:test/unit/critic_tools.test.ts#"exposes exactly the three read-only tools",
  -    file:test/unit/claude_cli_permissions.test.ts#"holds the prefilter to the critic",
  -    file:test/unit/claude_cli_permissions.test.ts#"holds a lean prefilter to the critic's list too",
  +    file:test/integration/red_first.test.ts#"holds a tool-loop seat's writes to new test and fixture files in the copy",
       file:test/unit/lean_seats.test.ts#"holds no write tool and no Bash, and keeps its deny list"
  @@ C2 (contained-builder)
  -  - because: a local builder runs a real shell, the check runs what a tester writes, and a
  +  - because: a local builder runs a real shell, the harness runs what a tester writes, and a
       verifier runs what the builder wrote.
     - held-by: file:test/unit/config.test.ts#"refuses a local builder with no opt-out",
  -    file:test/unit/config.test.ts#"refuses a local tester uncontained and not opted out",
  +    file:test/integration/red_first.test.ts#"refuses a local red-first tester uncontained and not opted out",
  ```

  **2.** Old configs resume, and a run that recorded either seat on is refused

  `tester: off` or `false`, `VOLLEY_TESTER=off` or empty, and `critic_prefilter: off` read as nothing, because every older run's `config.json` records `tester: false`. A resume of a run that recorded the tester on or a prefilter is refused with the same message, so the run never quietly continues without its seat. At the CLI, the flags are refused even when set to `off`. For JSON shape, `prefilter_cost_usd` (always 0), the `tester_passed_early` status with its exit 2, and `comparison.tester_proof` and `tester_passed_early` all stay. The critic's schema and prompt are byte-for-byte as before, including the `test_findings` field, so a baseline run's critic call is unchanged (C2 (baseline-holds); `baseline_arm` and `local_builder` are green).

  **3.** The ripple went past the seam, inside the computed reach plus some tests

  The 12-path seam was far smaller than the code. Outside it but inside reach: `acp.ts`, `acp_tools.ts`, `acp_progress.ts`, `builder.ts`, `iteration.ts`, `orchestrator.ts`, `preflight.ts`, `workspace.ts`, `summary.ts`, `types.ts`, `render/format.ts` and `tester/run.ts`. Outside both: `cost.ts`, `exit_codes.ts`, `tester/prompt.ts`, `tester/tools.ts`, the deleted `tester/presets/tester.md`, and about 20 test files where retired-seat cases were dropped or adapted. The gate-rule cases in `tester_tools.test.ts` now run against `red_first_tools`, which shares those rules. The flow diagrams in the `flow.ts` header and the README were regenerated. A Sonnet subagent rewrote the README's tester and prefilter prose; I checked it for decision ids and the links slot passed.

  **4.** Unreleased prefilter entries came out of the CHANGELOG rather than into Removed

  `--critic-prefilter` and the tester's baseline check were never released, so their Unreleased entries are gone. `--tester` shipped in v0.12.0, so it gets a Removed entry. The lean-seats and archive entries no longer mention either seat.

- 2026-11-25 — range 8 of 8's stop recorded — run `volley run --verify always` on a real task of Rob's, read the verdict and its evidence, and mark the run in the ledger before the three callers are built on it

  **Summary**: Range 8 built the whole full run, and `volley run --verify always` now works from start to finish. The rounds go contract, red-first tests, build, check, hidden tests, review, then verifier. The harness re-runs what the verifier claims, and later rounds are narrow. A run gets three rounds and, under `--worktree`, one restart with a fresh builder, then ends on one of four statuses. Each status has its own exit code, and every full run is written to the real-use ledger. Step 33 put the verdict where you read it: each item with its result, command and output, plus the refuted commands, the ledger and the first-green hidden count, in `summary.json`, in `--json` and as the last lines of stderr. Step 34 retired `--tester` and `--critic-prefilter`. Two caveats before you reply. First, steps 33 and 34 both strayed outside their planned files: step 34 by 25 paths, mostly tests and `src/tester/`. Second, no live run has been made yet. The stop's real-task run is still yours to do.

  1. Step 34 landed a hair off: the retirement reached 25 paths outside its seam and reach
  2. Step 33 landed a hair off: two tests outside its seam assert the `--json` shape
  3. The full run's parts landed as planned in steps 27 to 32

  **Readout**:

  ```text
  steps        9 of 9 landed
               - 27 1a72e99 · 41 0a4bef7 · 28 ccb84a6 · 29 78dd8ac · 30 3f99cd1
               - 31 66f34ff · 32 df0c308 · 33 96fdf0d · 34 caeca4f
  check        green: 8 of 10 checks, 9 landings · without docs, spell
  proof        met
  decisions    9 of 9 honored
  constraints  8 of 8 honored
  seam         strayed: 45 paths outside 7 steps' seams
               - step 27: test/integration/cli.test.ts
               - step 28: test/integration/cli.test.ts and 1 other
               - step 29: keyframes.md and 6 others
               - step 30: src/verifier/index.ts, src/verifier/run.ts
               - step 32: test/integration/leads.test.ts and 5 others
               - step 33: test/integration/full_run.test.ts and 1 other
               - step 34: src/cost.ts and 24 others
  diff         +6653 -4378 across 81 files
               - CHANGELOG.md +5 -5
               - README.md +163 -237
               - keyframes.md +7 -9
               - src/acp.ts +6 -30
               - src/acp_progress.ts +12 -17
               - src/acp_tools.ts +2 -47
               - src/builder.ts +69 -9
               - and 74 more
  spent        8h 56m · green first run at every landing · 7 drift warnings
  ```

  **Verdict**: ◐ A hair off (seam strayed)

  **Recommendation**: Do the stop's real run next, before range 12. Run `volley run --verify always --worktree` on a small real task in one of your repos, read the stderr lines for each item and `evidence/` under the run's state directory, then mark the run with `volley ledger mark`. All parks are harvested, so nothing else needs a ruling. The run is the first time the whole topology meets real code, and the three callers in range 9 are built on what it shows.

  **1.** Step 34 landed a hair off: the retirement reached 25 paths outside its seam and reach

  Taking out the old tester and the prefilter touched `cost.ts`, `exit_codes.ts`, the `src/tester/` prompt, tools and preset, and about 20 test files, besides the 12 planned paths. Everything is green, and a baseline run's calls are unchanged (C2 (baseline-holds)): the critic's schema and prompt were left exactly as they were. You approved the keyframes diff that repointed C1's and C2's held-by lines at tests that exist, and it was applied before the step landed (C6 (keyframes-stand)).

  **2.** Step 33 landed a hair off: two tests outside its seam assert the `--json` shape

  `full_run.test.ts` now checks the `--json` shape end to end, and the `use_ledger` fixture gained `refuted: []`. The verdict builder lives in `src/summary.ts`, and `iteration.ts` and `orchestrator.ts` call it. The ledger moved onto the run result, so `--json` carries it as `summary.json` already did. A full run's cost line now names the builder, contract, tester and verifier. The review seat's spend is still counted only in the total, as harvested park 8 left it.

  **3.** The full run's parts landed as planned in steps 27 to 32

  The full run topology came in step 27, the ledger and `volley ledger mark` in step 41, and the review seat with its leads in steps 28 and 29. Step 30 added narrow rounds with a regression re-run that makes no model call. Step 31 added the round cap and the one restart. Step 32 added the four statuses and their exit codes, each under the decision its checkpoint cites.

- 2026-11-25 — step 48 checkpointed · 78dd0abc6 — feat(sandbox): the builder's shell under Landlock, the state root out of reach (1 drift, 166m)

  **Summary**: Inside the container, under `--verify always`, every builder shell command now starts through `src/landlock_launch.py`, which shuts it out of the state root (now `/state/volley`, on a tmpfs of its own, with the hidden copies under it) and never runs a command unconfined. A kernel without Landlock is refused at startup by name with exit 5, and a run without the flag starts its shell as before (C2 (baseline-holds)). The probe ran on this MacBook Pro (Qualia), not the mac mini: Landlock ABI 6 holds the state root against every route. But Docker Desktop's macOS file share refuses every path under Landlock, so a contained builder can't read or write a bind-mounted workspace on a Mac. The startup check now refuses that case by name too. The mini runs Docker Desktop on macOS as well, so expect the same reading there.

  1. The probe on this machine: Landlock holds, but not over a macOS bind mount
  2. Two calls the plan left open, taken at the narrow end
  3. The state root moved, and the moves outside the seam
  4. What the step leaves open, parked
  5. Tests
  6. Rob's ruling at the pause: D55's fallback

  **Readout**:

  ```text
  check        green: 1 of 1 checks
  proof        met: `pnpm exec vitest run test/unit/landlock.tes…` · exit 0 · 1.8s
  decisions    2 of 2 honored
  constraints  8 of 8 honored
  plumb        seam 11 · reach 2 · out 3
               - examples/all-local/README.md
               - examples/essayist/README.md
               - test/integration/hidden_tests.test.ts
  diff         +848 -53 across 16 files
               - Dockerfile +6 -0
               - README.md +24 -7
               - examples/all-local/README.md +3 -2
               - examples/essayist/README.md +2 -1
               - src/builder.ts +5 -0
               - src/builder/tools.ts +27 -6
               - src/config.ts +28 -15
               - and 9 more
  spent        2h 46m · 3 turns · 51s gate · green first run
  ```

  **Verdict**: ◐ A hair off (seam strayed)

  **Recommendation**: Land step 48 as built, then fold P3 in as a blocker at the harvest, as a new step for D55's fallback in a range still to come. Step 48 already holds on native Linux and refuses cleanly on a Mac, and the fallback is a new host-and-container boundary that needs its own proof.

  **1.** The probe on this machine: Landlock holds, but not over a macOS bind mount

  Docker Desktop, kernel 6.12.76-linuxkit, Landlock ABI 6, under the hardened flags. Run under the launcher, a confined shell was refused reading, listing and writing `/state/volley/<run>/…`, the hidden copy under `/state/volley/.hidden-runs`, a `/tmp` symlink into the state root, `/proc/<pid>/root/state/…`, a parent's fd and `/proc/<pid>/mem`. It still read `/etc` and wrote `/tmp`, and volley's own unconfined process still read the hidden file. The surprise is `/workspace`. On Docker Desktop's bind mount (`fakeowner` in `/proc/mounts`), every open is refused, even with a Landlock rule placed on that exact file. Only creating a file or directory gets through. A named volume and a tmpfs both behave correctly. The real CLI shows both cases in the same container: with a bind-mounted workspace it refuses with exit 5 ("a shell under Landlock (ABI 6) can't read the workspace /workspace … such as Docker Desktop's on macOS"); with the workspace on a tmpfs it prints `builder shell: under Landlock (ABI 6), the state root /state/volley out of reach` and goes on to the endpoint probe.

  **2.** Two calls the plan left open, taken at the narrow end

  - The startup refusal covers more than a kernel without Landlock. A confined shell must also be able to list the workspace. Otherwise the run would start and then every builder command would fail.
  - A `claude_cli` builder in the container (API-key mode) is refused under `--verify always`, because its Bash is Claude Code's own and volley can't start it through the launcher. On the host, a builder off `claude_cli` is still refused, now with a message that points to the container.
  - The ruleset handles every filesystem right, not just reads, so a confined shell also can't plant or rewrite anything under the state root.

  **3.** The state root moved, and the moves outside the seam

  The state root moved from `/home/node/.local/state/volley` to `/state/volley`, which is the `Dockerfile`'s new `ENV XDG_STATE_HOME=/state`. `sandbox_run_args` now mounts a tmpfs at `/state/volley` beneath the run's own bind. It sits at the root itself because Docker makes the directories above a nested mount root-owned, and the hidden copies could not be written under those. The cost of the ruleset is that a confined shell can't list `/` or `/state`.

  Outside the seam:
  - `examples/all-local/README.md` and `examples/essayist/README.md` still mounted the old path, which would now exit 5, so both now mount the new one.
  - `test/integration/hidden_tests.test.ts` asserted the old container refusal, so it now asserts that the run is accepted.
  - `test/integration/sandbox.test.ts` and `test/unit/sandbox.test.ts` (both reach) follow the new mount. Writing to the root outside the run's directory now lands on the container's tmpfs, and the test checks that it never reaches the host.

  **4.** What the step leaves open, parked

  - P1: the gate check, the hidden run and the verifier still run builder-written code outside the launcher. A test that prints the state root would carry a hidden test back through the check's output. The host's D42 path has the same route. Of the five, this matters most for the ruling.
  - P2: the builder's file tools contain paths by name only, so a symlink to a hidden test made in the workspace is read by volley's unconfined `read_file`.
  - P3: the macOS share finding above.
  - P4: the launcher isn't in `package.json`'s `files`.
  - P5: the tester's seed-check copies sit in `/tmp`.

  **5.** Tests

  The proof's two files pass: 13 tests, plus 1 live test that skips by default. With `VOLLEY_SANDBOX_TEST=1` and an image built from this tree, the live Docker block and the existing sandbox suite pass too (10 of 10). The live test reads the share kind and asserts what the builder can reach on each. The full gate is green, and `keyframes check` shows only its two existing budget warnings. I tagged the rebuilt image `volley-sandbox:latest` on this machine (none existed before) and left a `volley-sandbox:probe` image beside it.

  **6.** Rob's ruling at the pause: D55's fallback

  On 2026-11-25 Rob ruled that the mini runs the same Docker Desktop as this laptop, so its reading would match, and that contained builders get their hidden tests through D55 (landlock-in-container)'s fallback: a host half holds the hidden tests and runs them in a second container. That is a step of its own, folded in from P3 at the harvest. Step 48 stays as built: on a native Linux mount, Landlock holds the builder's shell, and on a Mac's share the startup check refuses by name with exit 5. Under the fallback the hidden tests never enter the builder's container, so P1's and P2's container routes close with it, and P1 still stands on the host's D42 path.

- 2026-11-25 — step 49 checkpointed · 9b0fb0c8a — feat(check): the full run's gate check with the state root out of reach (1 drift, 87m)

  **Summary**: The live leak attempt was real. Before the change, a check that runs `cat <state root>/run-1/hidden/item-1.test.mjs` printed the hidden test, on the host and in the hardened container. Now, under `--verify always`, the gate check starts confined. On macOS it runs through `sandbox-exec` with a new Seatbelt profile (`src/seatbelt.ts`). On Linux, on the host or in the container, it runs through step 48's Landlock launcher. The same attempt now gets `Operation not permitted` on the host and `Permission denied` in the container, and the check still runs: it works in the build root, keeps its environment, and returns its own exit code. At startup the run checks that the confinement holds with the workspace still in reach, and refuses by name with exit 5 where it can't: no `sandbox-exec`, a sandbox that forbids nesting, no Landlock, or another OS. A run without the flag starts its check exactly as before (C2 (baseline-holds)). The full suite is green, 1263 tests. Two caveats. First, the Linux host path has only argv tests and mocked probes here; CI on `ubuntu-latest` will be its first live run, and if that kernel lacks Landlock, the full-run tests that skip startup will fail there. Second, the hidden-test run itself still runs builder code unconfined, which I parked.

  1. The live leak attempt, before and after, on the host and in the container
  2. The first profile leaked by renaming a parent of the state root, so it now denies writes to every directory above it
  3. Where it lives: one argv rewrite, picked once per check
  4. One fix outside the seam: `test/integration/full_run.test.ts`
  5. A park: the hidden-test run itself still runs builder code unconfined

  **Readout**:

  ```text
  check        green: 1 of 1 checks
  proof        met: `pnpm exec vitest run test/unit/seatbelt.tes…` · exit 0 · 2.2s
  decisions    3 of 3 honored
  constraints  8 of 8 honored
  plumb        seam 9 · reach 0 · out 3
               - test/integration/full_run.test.ts
               - scratch/check-leak/after.txt
               - scratch/check-leak/before.txt
  diff         +805 -18 across 12 files
               - README.md +23 -6
               - scratch/check-leak/after.txt +21 -0
               - scratch/check-leak/before.txt +20 -0
               - src/check/checkride.ts +10 -1
               - src/config.ts +61 -4
               - src/landlock.ts +13 -1
               - src/phases.ts +35 -3
               - and 5 more
  spent        87 min · 1 turn · 52s gate · green first run
  ```

  **Verdict**: ◐ A hair off (seam strayed)

  **Recommendation**: Rule that the check holds no hidden test, and let step 50's fallback build on it. The live attempt leaked before the change and held after it on both sides, and the parent-rename hole the first profile had is closed and covered by a test. Settle the park at the next stop: it is the remaining route, and it is about the hidden run, not the check.

  **1.** The live leak attempt, before and after, on the host and in the container

  Before, in `scratch/check-leak/before.txt`: `host (as today): LEAKED` and `container (as today): LEAKED`. Each printed `// HIDDEN-CANARY-49` and listed `item-1.test.mjs`. After, in `scratch/check-leak/after.txt`: `host (confined): held`, with `cat: …/run-1/hidden/item-1.test.mjs: Operation not permitted` and the same for `ls`, and the check still printed `check-ran`. In the container under the launcher, `cat` and `ls` both hit `Permission denied` on `/state/volley/run-1/hidden`, with `check-ran` still printed. The container half ran on the laptop's Docker Desktop. Its `/workspace` is the `fakeowner` share, where step 48's startup probe already refuses a contained full run, so the attempt also ran from `/tmp`, a native mount. `test/integration/check_confined.test.ts` now repeats both halves (its container block is opt-in with `VOLLEY_SANDBOX_TEST=1`), so I removed the one-off script and kept its two outputs.

  **2.** The first profile leaked by renaming a parent of the state root, so it now denies writes to every directory above it

  My first probe used `(deny file-read* file-write* (subpath <state root>))`. That held against `cat`, symlinks, hard links, `cp -c` and renaming the state root itself. But `mv` on a *parent* directory carried the state root out from under the rule, and the moved file read back as `SECRET`. The profile now adds `(deny file-write* (literal <each ancestor>))` up to `/`. That refuses renaming or removing any directory above the state root, while files can still be made, renamed and removed inside those directories (tested live). It also denies `process-exec*` beneath the root, and names each path both as written and as the kernel resolves it (`/var` is `/private/var` on macOS). The unit test drives every route under the real `sandbox-exec`. Landlock has no such hole: a rename needs rights on the parent, and the launcher gives the directories above the root no rule.

  **3.** Where it lives: one argv rewrite, picked once per check

  `spawn_capture` takes an optional `confine` that rewrites the check's argv, so the command check and checkride share one path. `check_confinement` in `src/phases.ts` picks the rewrite. It returns none without the flag or without a state root of its own (resolving the config refuses that case under the flag). It returns the Landlock launcher when contained or on Linux, `sandbox-exec` on macOS, and refuses any other OS. `landlock.ts` gains `landlock_exec_argv` for a bare program; `landlock_argv` now wraps it. `refuse_unheld_hidden_tests` in `config.ts` now makes one Landlock probe in the container, which covers both the builder's shell and the check, and on the host it probes Seatbelt or Landlock by platform. `--dry-run` prints `gate check: under a Seatbelt profile (sandbox-exec), the state root … out of reach`, which I confirmed with a real dry run.

  **4.** One fix outside the seam: `test/integration/full_run.test.ts`

  This file is outside the seam and the reach. Its fixture had the check append to an order log inside the state root, and under the new confinement the check was refused, which is the step working. I moved the log to a temporary directory beside the state root. That is a six-line fixture change with no assertion changed.

  **5.** A park: the hidden-test run itself still runs builder code unconfined

  The hidden tests need the state root, since their copies sit under `.hidden-runs/`, so they run unconfined, and so do the holdout and the verifier's reproduction runs. Builder code that writes a hidden test it finds into the workspace during that run would hand it to the next builder. Step 50's second container closes this for a contained run but not for the host's D42 (host-builder-sandboxed) path. I parked it and updated the README's Limits bullet to say so.

- 2026-11-25 — step 50 checkpointed · c34eb9535 — feat(sandbox): D55's fallback, the hidden tests held on the host and run in a second container (1 drift, 48m)

  **Summary**: `volley contain` is the host half. It starts the builder's container itself, and no hidden test, path or output ever enters that container. The builder's container drafts the contract, then asks across a handoff for the tests. The host half runs the tester and the seed check in a seat container over the build mounted read-only, keeps the hidden share in `<state root>/.host-half/<run id>/`, and replies with the visible tests whole and each hidden item's id and text. After each green gate it runs each hidden test alone in a container of its own: no network, the build read-only, a private `/copy` tmpfs to run in. It replies with counts only. The proof passes (9 tests) and the gate is green. A live contained full run on this laptop's Docker Desktop, with seats on the mini's Ollama, ended `satisfied`, exit 0: 12 tests accepted, 4 held on the host, 4 of 4 passed in their own containers, and a scan found no hidden path or assertion anywhere the builder's container can reach. It ran here, not on the mini, because SSH to the mini is refused, and no hidden test failed live, so the failed-item path to the next prompt is shown by the integration test alone. My edit adding `src/hidden_host.ts` to keyframes M6 (workspace) under D3 (map-follows-code) was denied, so the Map line waits for you, along with `src/landlock.ts` and `src/seatbelt.ts`, which steps 48 and 49 left out.

  1. The design note: how the host half and the builder's container hand off
  2. The live run found one bug and one gap, both fixed
  3. Security reviews: one fixed, one parked
  4. Out of the seam

  **Readout**:

  ```text
  check        green: 1 of 1 checks
  proof        met: `pnpm exec vitest run test/integration/hidde…` · exit 0 · 8.7s
  decisions    7 of 7 honored
  constraints  8 of 8 honored
  plumb        seam 11 · reach 1 · out 2
               - keyframes.md
               - src/hidden_host.ts
  diff         +2000 -32 across 14 files
               - Dockerfile +6 -0
               - README.md +39 -8
               - examples/all-local/README.md +13 -0
               - keyframes.md +4 -3
               - src/cli.ts +62 -0
               - src/config.ts +21 -2
               - src/hidden_host.ts +1022 -0
               - and 7 more
  spent        48 min · 2 turns · 41s gate · green first run
  ```

  **Verdict**: ◐ A hair off (seam strayed)

  **Recommendation**: Rule that the host half holds, then type the next run when ready. The design closes every route the plan named. The live contained full run on Docker Desktop kept all four hidden tests out of the builder's container and ran each one alone. The one live bug it found is fixed and tested. If you want the mini itself, or a live failing hidden test, before ruling, rerun the same command there with a prompt whose first build misses an item. Also tell me whether to add `src/hidden_host.ts`, `src/landlock.ts` and `src/seatbelt.ts` to keyframes M6 (workspace) under D3 (map-follows-code).

  **1.** The design note: how the host half and the builder's container hand off

  Three kinds of container, all from the one image, told apart by `VOLLEY_HIDDEN_HOST`, which is read only when `VOLLEY_CONTAINED` is set:

  - **builder**: the run as today: the workspace at `/workspace` read-write and the run's own state at `/state/volley/<id>`. It also gets `/handoff/requests` (it may write) and `/handoff/replies` (read-only). No Landlock: nothing hidden is in it, so the builder's shell and the gate check start as they do without the flag.
  - **seat**: the same volley args, the build read-only, a state folder of its own, and `/handoff/seat`. It runs only the tester and the seed check (`run_tests_seat`), writes `tests.json` for the host, and is thrown away. No builder ever runs in it.
  - **test**: one per hidden test per green gate. `--network none`, the build read-only, the test's own folder read-only at `/handoff/test`, and a `/copy:exec` tmpfs. `volley hidden-test` copies the build, writes the test's files over it, runs the command and exits as the command does. The host reads the exit code and keeps the output.

  Two requests cross. `tests.json`, the contract's items, is answered once a run. `hidden-NNN.json`, an iteration and a fingerprint of the build, is answered with each item's outcome. Every request is read as untrusted, since the builder can write that folder:
  - Schemas are strict.
  - Each request name is answered once.
  - A hidden run is answered only for an iteration after the last one answered.
  - Hidden runs are capped at the run's round budget, read from `config.json` before any builder runs and kept on the host. Every request taken counts against it.
  - The build root must lie inside the mount.
  - The fingerprint is taken on both sides, and before and after the tests on the host's. A reply about another build fails the run rather than counting.

  A forged request can sabotage a run. It can't buy the builder more than failed item ids. Resume is `volley contain ... -- resume <id>`. A resume in a builder's container whose share was kept in-container is refused (exit 5).

  **2.** The live run found one bug and one gap, both fixed

  Run 1 died in the seat: `resolve_config` requires a writable workspace, and the seat mounts the build read-only. That check now gives way for the seat's role only, and a test covers it. My in-process test had missed it because it handed the seat an already-resolved config. Run 2's `glm-4.7-flash` tester read three files, then named a test per item without ever writing one, so every item stood untested and no hidden path ran. That's model behavior (parked). Stopping that run left the builder's container running, so the host half now kills its live containers on SIGINT and SIGTERM. Run 3 used `--tester-model qwen3.8:27b-mlx` and went through. Its log and the state are in `scratch/step50-live/run3.log` and `~/.local/state/volley/{step50-live-3,.host-half/step50-live-3}`.

  **3.** Security reviews: one fixed, one parked

  An automated review found that rising iteration numbers alone let a process the builder left behind keep asking for hidden runs. The round-budget cap in section 1 is the fix, with a test. A second review flagged step 49's Seatbelt profile: `(allow default)` with only the state root denied may let a check reach launchd or LaunchServices and start an unconfined process. That is committed code outside this step, so it's parked for the stop.

  **4.** Out of the seam

  `src/hidden_host.ts` is new; the seam named its test but not the module. Also touched: `src/types.ts` (the optional `held_by: 'host'` on a hidden share) and `src/hidden_tests.ts` exports. `src/phases.ts` gained two small helpers (`fold_hidden`, `tester_ended`) the duplication check asked for.

- 2026-11-26 — step 51 checkpointed · 8f903eff7 — feat(verifier): a pass counts only when its command fails on the seed (77m)

  **Summary**: Under `--verify always`, a verifier `pass` is now re-run once on a clean checkout of the run's baseline commit, and it counts only when it fails there. I re-ran step50-live-3's real evidence against its seed (`74c60db`) and its build (branch `volley/step50-live-3`). All 12 of its `node -e` passes exit 0 on the seed too, so all 12 now stand at `cannot_verify` (`passes_on_seed`). Today they counted as `pass`. That run would now end `satisfied_unverified`, not `satisfied`. As a control, a command that imports `src/tally.js` exits 0 on that build and 1 on the seed, so it still counts. Two edges you should know about: a `--verify always` run with no baseline commit can't be checked, so every `pass` in it stands as not verified (`seed_unchecked`). And the new prompt paragraph also reaches `volley verify`'s verifier, but `volley verify` doesn't enforce the seed rule yet (parked).

  1. The seed re-run on step50-live-3 turns all twelve inline passes into not verified
  2. How the rule is built
  3. Two edges that are judgment calls
  4. Scope

  **Readout**:

  ```text
  check        green: 1 of 1 checks
  proof        met: `pnpm exec vitest run test/integration/pass_…` · exit 0 · 2.3s
  decisions    5 of 5 honored
  constraints  8 of 8 honored
  plumb        seam 7 · reach 0 · out 0
  diff         +456 -20 across 7 files
               - README.md +8 -1
               - src/phases.ts +45 -9
               - src/verdict.ts +23 -0
               - src/verifier/index.ts +1 -1
               - src/verifier/prompt.ts +13 -1
               - src/verifier/reproduce.ts +66 -8
               - test/integration/pass_on_seed.test.ts +300 -0
  spent        77 min · 1 turn · 56s gate · green first run
  ```

  **Verdict**: ● Plumb

  **Recommendation**: Rule that a pass must touch the build, approve this mechanism as D58 (pass-touches-build)'s lean, and land step 51 so range 9 releases the verdict on it. The re-run on step50-live-3 shows it catches exactly the false pass P20 found and still credits a command that imports the build. Tell me at the pause if you'd rather have the lenient no-baseline behavior.

  **1.** The seed re-run on step50-live-3 turns all twelve inline passes into not verified

  This used the new `reproduce_report` with a seed, on the run's own archived evidence (`~/.local/state/volley/step50-live-3/evidence`). The build was `git archive volley/step50-live-3` and the seed was `git archive 74c60db`, whose `src/tally.js` throws `not implemented`:

  ```text
  S1   today=pass  seed_exit=0  now=cannot_verify (passes_on_seed)  imports_build=no
  ...  (S2 to S11 the same)
  S12  today=pass  seed_exit=0  now=cannot_verify (passes_on_seed)  imports_build=no
  ```

  None of the twelve commands names `tally`. Each re-implements the regex inline, which is exactly P20's false pass. The control, `import { count_words } from './src/tally.js'`, exits 0 on the build and 1 on the seed, so a real command still counts as before.

  **2.** How the rule is built

  - `src/verifier/reproduce.ts`: after a `pass` reproduces on the build, `check_on_seed` runs it once in a fresh copy of the seed. If it fails there (any non-zero exit, a timeout, 127), it counts as `reproduced`, with `on_seed` kept as evidence. If it exits 0 there, an S item gets the new outcome `passes_on_seed` and stands at `cannot_verify`. A C item stays `pass` with `guard: true`, which is D38 (constraint-guards)'s rule. A seed that is refused, or a copy of it that can't be made, gives `seed_unchecked`, which is also `cannot_verify`, because the command was never shown to need the build. With no `seed` option, a pass counts on the build alone, as it always has. The regression re-run gets no seed, since a recorded pass was already seed-checked when it was recorded.
  - `src/phases.ts`: `with_seed` checks out `deps.baseline` with the contract seat's existing `with_seed_checkout` (an index of its own, no `.git`) and links in the build root's `node_modules`. That way a command fails on the seed for want of the build, not for want of the install. I chose a git commit over a snapshot in the state root because the commit is content-addressed: a builder can't rewrite it to make every command fail on the seed.
  - `src/verdict.ts`: `verdict.json` gains `passes_on_seed` and `guards`. The reasons gain one line for each, so the summary and `--json` name the items.
  - `src/verifier/prompt.ts`: the system prompt now says every command must import, call or run the build, and that a pass which exits 0 on the code as it was before the build counts as not verified.

  **3.** Two edges that are judgment calls

  - **No baseline commit.** I read D58 strictly: a pass counts only when it was shown to fail on the seed. So a `--verify always` run outside git, or one with no commit yet, ends `satisfied_unverified` at best. The README says so. The lenient alternative is to count passes as today with a warning, but that reopens the false pass.
  - **Seed = baseline commit.** The seed is the baseline commit, as the restart already assumes. A run without `--worktree` that starts on a dirty tree has a seed that is slightly off: uncommitted seed files are missing from the checkout. That can only make a command fail on the seed when it shouldn't, which credits a pass. It never wrongly demotes one.

  **4.** Scope

  `volley verify` (`src/flow.ts`, outside the seam) still counts a pass on the build alone. I parked holding it to the same rule, since it takes `--baseline`. Step 51's proof names the full run, and C2 (baseline-holds) is untouched: no seed runs, and no seat or check changes, without `--verify always`. The verifier's prompt paragraph does reach `volley verify`'s seat, which is a v4 seat and not a baseline run.

- 2026-11-26 — step 38 checkpointed · 2640fc916 — feat(protocol): runciter criteria in as items, the verdict out (1 drift, 113m)

  **Summary**: Under `volley run --protocol runciter.run/1 --verify always`, each line of `task.criteria` is now one of the caller's items. The full run's contract seat keeps them first and as written, and drafts only what they lack. The `RunOutput` passes on `satisfied` and `satisfied_unverified`, its summary is the verdict item by item, and its `data` carries the verdict and the evidence paths. Without the flag the output is unchanged. The walk halts here, not at the top of the range, for two reasons. The full run had no way to take caller items (`phases.ts` handed the seat `caller: []`), so the step reached seven files outside its seam. And every criteria line is made an `S` item, which is a call for you, not me.

  1. The full run had no path for caller items, so the step built one outside its seam
  2. Every criteria line becomes a scenario (S), never a constraint (C)
  3. The verdict goes out as the summary, and data was already the whole summary
  4. Clashing slugs take more words before they take a number

  **Readout**:

  ```text
  check        green: 1 of 1 checks
  proof        met: `pnpm exec vitest run test/unit/protocol.tes…` · exit 0 · 5.7s
  plumb        seam 4 · reach 1 · out 7
               - src/config.ts
               - src/contract/index.ts
               - src/contract/schema.ts
               - src/matrix.ts
               - src/phases.ts
               - src/types.ts
               - src/render/index.ts
  diff         +470 -18 across 12 files
               - README.md +10 -1
               - src/config.ts +18 -0
               - src/contract/index.ts +1 -0
               - src/contract/schema.ts +54 -0
               - src/matrix.ts +8 -2
               - src/phases.ts +7 -3
               - src/protocol/index.ts +1 -0
               - and 5 more
  spent        113 min · 1 turn · 56s gate · green first run
  ```

  **Verdict**: ◐ A hair off (seam strayed)

  **Recommendation**: Approve step 38 as built, and rule on the item kind: keep every line as `S` (the one I'd pick, because it guesses nothing and `satisfied_unverified` still passes for runciter), or ask for a `C:` marker. Once it lands, type `/plumbbob:run` again for steps 39, 40 and 42.

  **1.** The full run had no path for caller items, so the step built one outside its seam

  The full run's contract phase called `run_contract(..., { caller: [] })`, and no config field could carry items to it. Step 39's seam doesn't reach `phases.ts` or `types.ts` either, so neither step's seam covered this plumbing. What I touched beyond the seam and reach:

  - `src/types.ts`: `caller_items?: ContractItem[]` on `VolleyConfig` and `ResolvedConfig`.
  - `src/config.ts`: `resolve_caller_items`, which refuses them off `--verify always` and refuses, before any spend, a set that can't make a contract (13 lines name `S13` in the refusal).
  - `src/phases.ts`: the contract seat gets `config.caller_items`. When the criteria arrive as items they're left out of the goal text, so the seat isn't shown them twice and doesn't spend the cap of 12 restating them.
  - `src/contract/schema.ts` and `index.ts`: `items_from_lines`, plain lines to `S1..Sn`, which step 39's plain-lines form can reuse.
  - `src/matrix.ts`: a sweep arm can't name `caller_items`, because its setting table is typed against every `VolleyConfig` key.
  - `src/render/index.ts` (new): exports `format_item`, because the structure rule won't let `protocol/` reach `render/format.ts` directly.

  **2.** Every criteria line becomes a scenario (S), never a constraint (C)

  runciter's criteria are free text, and the step's proof says "each line becomes a caller item" without giving a kind. I chose `S` for every line. The cost shows on a line like the fixture's `pnpm check is green`. Under D38 (constraint-guards) and D58 (pass-touches-build), an `S` item's test must be red on the seed and its `pass` must fail on the seed. That line passes on the seed, so it ends `not verified`, and a run whose other items all hold comes back `satisfied_unverified` rather than `satisfied`. Both still map to `passed` for runciter. The other choices are guessing a `C` from the wording, which is a heuristic over Rob's text, or a marker convention such as a `C:` prefix that runciter tasks would have to adopt. I didn't build either.

  **3.** The verdict goes out as the summary, and data was already the whole summary

  `data` was already `summary.json` whole, and step 33 put `verify` in it, so the verdict and the evidence paths were already there. This step made the `summary` text speak the verdict. It opens on a status line (`volley: satisfied after 1 round, 3 of 3 items pass.`), then one `format_item` line per item, as stderr ends, then the tally's reasons. The fail-reason switch now names `needs_person` → `not_passed`. The integration test runs a whole full run on the mock engine through `serve_protocol`. It checks that one of three tests was hidden and ran, and that no test file name and no test body reaches the `RunOutput`, in line with C4 (nothing-hidden-leaks).

  **4.** Clashing slugs take more words before they take a number

  Three criteria that open on the same five words (`running the tool writes src/...`) would otherwise have become `...-src`, `...-src-2` and `...-src-3`. A clash now adds a word at a time, up to ten, and falls back to `-2` only when the words run out. The first line keeps the short slug.

- 2026-11-26 — step 39 checkpointed · ff5e1d820 — feat(cli): `--items`, a caller's items from a file (1 drift, 7m)
- 2026-11-26 — step 40 checkpointed · db789c24d — feat(acp): the full run from Zed, the verdict as the turn's summary (1 drift, 1 plan edit, 545m)

  **Summary**: Halted before writing code: `volley acp --verify always` has no configuration the current rules accept, so the step needs a new decision before it can be built. On the host the full run accepts only a `claude_cli` builder, since only Claude Code's sandbox holds its shell away from the hidden tests (steps 48 to 50, D55 (landlock-in-container), D57 (fallback-on-a-mac)). `volley acp` refuses a `claude_cli` builder, because its edits skip Zed's prompts (D11 (acp-asks)). In the container, acp's builder shell is fascicle's `run_command`, which never goes through the Landlock launcher, so it could read the state root. Step 39 landed; step 42 waits behind this one. Rob ruled at this pause: D59 (acp-full-run-held) is now in the plan as section 2 words it, and step 40's seam and proof are widened to match. Nothing is built yet.

  1. The three rules close every door to a full run under acp
  2. The lean: a person asks and a sandbox holds the state root, both

  **Readout**:

  ```text
  check        green: 1 of 1 checks
  proof        met: `pnpm exec vitest run test/integration/acp_t…` · exit 0 · 5.3s
  decisions    drift: D11 (acp-asks) meets D55 (landlock-in-container)
  constraints  8 of 8 honored
  plumb        seam 5 · reach 3 · out 5
               - src/build_copy.ts
               - src/orchestrator.ts
               - src/verifier/run.ts
               - src/verifier/tools.ts
               - test/integration/red_first.test.ts
  plan         edited during the step: intent.md +3 -2
  diff         +391 -34 across 13 files
               - README.md +29 -0
               - src/acp.ts +57 -10
               - src/acp_progress.ts +42 -4
               - src/acp_tools.ts +47 -6
               - src/build_copy.ts +10 -0
               - src/cli.ts +5 -0
               - src/config.ts +13 -4
               - and 6 more
  spent        9h 5m · 3 turns · 53s gate · green first run
  ```

  **Verdict**: ✗ Not standing (decisions drifted)

  **Recommendation**: Type `/plumbbob:run` to build step 40 under D59 (acp-full-run-held), then step 42, to the range's stop. The rule is in the plan now, so the step can be built as the widened proof says, and `looks good` here would land an empty step.

  **1.** The three rules close every door to a full run under acp

  - Host, tool-loop builder: `refuse_unheld_hidden_tests` in `src/config.ts` refuses it ("on the host only a claude_cli builder's shell is" held).
  - Host, `claude_cli` builder: `refuse_unservable` in `src/acp.ts` refuses it under D11 (acp-asks).
  - Container, tool-loop builder: config would accept it after the Landlock probe, but under acp the builder's commands run through `workspace_tools(session).run_command` (`src/acp_tools.ts`), not `landlock_argv` (`src/builder/tools.ts:456`). The state root would be in reach, which breaks C4 (nothing-hidden-leaks). So the step can't just turn the flag on.

  The verifier half has the same gap. The proof's "a verifier command asks first as a builder's does" needs a tool-loop verifier whose shell asks through `session.approve`. On `claude_cli` the verifier runs under Claude Code's sandbox and never asks Zed. Off `claude_cli`, `refuse_uncontained_verifier` refuses it unless it's contained or opted out.

  **2.** The lean: a person asks and a sandbox holds the state root, both

  Proposed as a new decision, D59 (acp-full-run-held). Under `volley acp --verify always`, each command the builder, tester or verifier runs is asked for through the session, as D11 (acp-asks) already asks for the builder's. Once approved, it runs under the confinement the full run's gate check already uses: the `sandbox-exec` profile denying the state root on macOS (`src/seatbelt.ts`, D56 (check-holds-no-hidden)) and the Landlock launcher on Linux. The wrap goes around `execute` only, so Zed's card shows the command as written. On the host, the person asking stands in for the container, as `uncontained_builder: 'ask'` already does for the builder. A host or kernel where neither sandbox holds is refused at startup with exit 5, as step 49's check is. The step's seam would grow by `src/config.ts`, `src/seatbelt.ts`, `src/landlock.ts` and `src/verifier/run.ts`.

  The alternatives:
  - **Refuse `--verify always` under acp for now.** Name the reason, and move step 40 to a later range behind that ruling. Smallest change, but Zed doesn't reach the full run in v4.
  - **Let a `claude_cli` builder run under acp when verify is on.** That reverses D11 (acp-asks), since its edits never reach Zed's prompts.
- 2026-11-26 — step 42 checkpointed · 7e4172a83 — docs(readme): v4 in the README and the CHANGELOG (5m)
- 2026-11-26 — range 9 of 12's stop recorded — review the three inputs and the ledger on one real run each, then rule on the version (D24 (version-at-last-stop)), the merge and the release

  **Summary**: All three callers now reach the full run, and the docs say so. Step 38 takes runciter's `task.criteria` in as caller items and returns the verdict as the `RunOutput`. Step 39 adds `--items <file>` for a plumbbob step's `proof:` lines or a `keyframes context` slice. Step 40 runs the full run from Zed under D59 (acp-full-run-held), which you added at its pause: every builder and verifier command asks first, then runs with the state root out of reach. Step 42 brings the README and CHANGELOG up to v4, with the version left alone. Every proof and the full gate were green at each landing. Steps 39 and 40 each strayed outside their seams, as sections 1 and 2 name. None of this has had a real run yet; that is the stop's review.

  1. Step 40 needed a new rule and reached five files past its seam
  2. Step 39 put the off-full-run refusal ahead of the criteria check
  3. The docs now describe v4, limits included

  **Readout**:

  ```text
  steps        4 of 4 landed
               - 38 2640fc9 · 39 ff5e1d8 · 40 db789c2 · 42 7e4172a
  check        green: 8 of 10 checks, 4 landings · without docs, spell
  proof        met
  decisions    7 of 7 honored
  constraints  8 of 8 honored
  seam         strayed: 16 paths outside 3 steps' seams
               - step 38: src/config.ts and 6 others
               - step 39: src/contract/index.ts and 2 others
               - step 40: src/build_copy.ts and 5 others
  diff         +1353 -65 across 26 files
               - CHANGELOG.md +11 -0
               - README.md +124 -10
               - src/acp.ts +57 -10
               - src/acp_progress.ts +42 -4
               - src/acp_tools.ts +47 -6
               - src/build_copy.ts +10 -0
               - src/cli.ts +42 -1
               - and 19 more
  spent        11h 10m · green first run at every landing · 3 drift warnings · 1 plan edit
  ```

  **Verdict**: ◐ A hair off (seam strayed)

  **Harvested**: **1** of 23 parked ideas open

  | Park | Why it matters | Lean |
  | --- | --- | --- |
  | **P23**: [Hold the tester's tests under acp](#park-list) | a Zed full run otherwise runs model-written tests, and the hidden ones over the builder's code, with the state root in reach | blocker: step 40 accepts a tool-loop tester under acp, whose tests the harness runs on the host unasked and unconfined, and C2 (contained-builder) wants them held |

  **Recommendation**: On `looks good`, P23 becomes step 52 in a bare range of its own, built before the real runs. Under `volley acp --verify always` it runs the seed check and the hidden tests under `check_confinement`, and asks for the seed check's commands in Zed as the check does. Then run one real task through each input before ruling on anything else, and mark each run in the ledger. That's `--items` from a plumbbob step's proof lines, runciter's protocol with `--verify always`, and a Zed prompt under `volley acp --verify always`. The Zed run needs a tool-loop builder, so a local builder on the mini keeps it on the subscription rule. Then read the false-pass count:

  ```sh
  volley ledger
  ```

  If the three runs read right, I'd rule v0.13.0 under D24 (version-at-last-stop), merge `reimagine` into `main`, and release through `/version` and the tag push. v4 changes the run's shape and its exit table, and that fits a v0.x minor. If a run reads wrong, park what it showed and hold the merge.

  **1.** Step 40 needed a new rule and reached five files past its seam

  The planned step had no legal configuration: the host full run takes only a `claude_cli` builder, while acp refuses one (D11 (acp-asks)). It halted at its pause, and D59 (acp-full-run-held) went into the plan there. The build then wrapped acp's `run_command` so an approved command starts under the gate check's own launcher (`sandbox-exec` on macOS, Landlock on Linux), and gave a tool-loop verifier's `bash` the same ask and the same launcher. The turn test proves both shells are held: on this Mac, each one's `ls` of the state root gets `Operation not permitted`, and the test fails when the confinement is switched off.

  Past the seam: `src/cli.ts` (acp's `--verify` flags), `src/build_copy.ts`, `src/verifier/tools.ts`, `src/phases.ts` and `src/orchestrator.ts` (carrying the verifier's shell), and `test/integration/red_first.test.ts`. That last test pinned the older rule that asking under acp holds nothing for a tester; D59 reverses it. A `claude_cli` verifier is refused under acp, since its commands never reach Zed. The tester holds no shell, so nothing of its own asks, and the harness's seed-check and hidden-test runs don't ask, as on the CLI. The README states that limit.

  **2.** Step 39 put the off-full-run refusal ahead of the criteria check

  `--items` picks keyframes form when any line opens like a keyframes item and plain lines otherwise, then feeds step 38's caller-items path, so the seat drafts only what's missing and `--json` returns the caller's items in their order. Without `--verify always`, the run used to fail first on "missing --criteria", which would mislead someone who gave `--items`. So that refusal now comes first and names `--items`. Past the seam: `src/contract/index.ts` and `test/integration/cli.test.ts`, the pinned `--help` option list.

  **3.** The docs now describe v4, limits included

  The README opens on keyframes' Intent, then names the two runs, the full run's six parts and `volley verify`. It gains the review seat, the rounds and restart, and a "What it proves" limit. "Run volley from plumbbob" joins the runciter and Zed sections. Status says the full run is unproven against a plain retry. The CHANGELOG's Unreleased section says what v4 adds and why. `package.json` stays at 0.12.0 for this stop's ruling.

- 2026-11-26 — plan committed · 2b28ab47b
- 2026-11-27 — step 56 checkpointed · cf73ac676 — feat(loop): the gate checked on the seed before any seat is called (1 drift, 1 plan edit, 20m)
- 2026-11-27 — step 57 checkpointed · c1cebddc4 — feat(loop): a red seed whose failure hasn't changed stops for a person (1 drift, 6m)
- 2026-11-27 — step 58 checkpointed · 5bde6864e — feat(cli): a caller's line kept as a constraint (3m)
- 2026-11-27 — step 59 checkpointed · 1df40486a — fix(verifier): pnpm through corepack in the verifier's sandbox (1 drift, 7m)
- 2026-11-27 — step 60 checkpointed · 482011fc2 — fix(worktree): a workspace package's node_modules linked too (1 drift, 5m)
- 2026-11-27 — range 19 of 16's stop recorded — run the `--items` task on storium again under `--worktree` with one `C:` line and `pnpm check` as an item, and read that the gate was checked on the seed, the constraint line is a guard and the verifier ran `pnpm`

  **Summary**: Range 19 fixes the four walls the 2026-11-26 real runs hit. The gate is checked on the seed before any seat is called (step 56). Under `--seed-gate red-ok`, a seed whose failed checks two rounds leave the same now stops as `needs_person` with exit 9 (57). A `C:` line in `--items` or runciter's criteria is a constraint kept as a guard (58). A `claude_cli` verifier can run `pnpm`: a live session printed `11.1.2` where it had exited 1 on `EPERM` (59). Under `--worktree` each workspace package's own `node_modules` is linked (60). Every step's proof passed, and steps 57, 59 and 60 reached past their seams. Before the storium stop, note P33: the verifier's throwaway copy still carries only the root `node_modules` link, so its `pnpm check` may fail on storium's examples even where the gate passes.

  1. Step 59: the corepack cache alone didn't let `pnpm` run, so the seat's config paths point at nothing
  2. Step 57: the rule stops the run even with a restart left, and a full run's `needs_person` now says why
  3. Step 60: package links are kept out of volley's own commits and the change report as the root's is
  4. Step 58: one shared reader changed, so runciter's mapping needed no edit

  **Readout**:

  ```text
  steps        5 of 5 landed
               - 56 cf73ac6 · 57 c1cebdd · 58 5bde686 · 59 1df4048 · 60 482011f
  check        green: 1 of 1 checks, 5 landings
  proof        met
  decisions    6 of 6 honored
  constraints  8 of 8 honored
  seam         strayed: 11 paths outside 3 steps' seams
               - step 57: src/render/renderer.ts, src/verdict.ts
               - step 59: scratch/step59/after-both.txt and 6 others
               - step 60: src/changes.ts, test/unit/changes.test.ts
  diff         +1465 -100 across 42 files
               - CHANGELOG.md +1 -0
               - README.md +43 -13
               - scratch/step59/after-both.txt +2 -0
               - scratch/step59/after-xdg.txt +3 -0
               - scratch/step59/after.txt +3 -0
               - scratch/step59/before.txt +15 -0
               - scratch/step59/probe.ts.txt +40 -0
               - and 35 more
  spent        114 min · green first run at every landing · 4 drift warnings · 1 plan edit
  ```

  **Verdict**: ◐ A hair off (seam strayed)

  **Harvested**: **4** of 36 parked ideas open

  | Park | Why it matters | Lean |
  | --- | --- | --- |
  | **P33**: [package links in seat copies](#park-list) | step 60's whole-directory link made the examples typecheck against the workspace's `storium`, not the build | blocker: folded as step 61 by D72 (package-modules-mirrored), its work in the tree: a package's `node_modules` is mirrored as a real directory with workspace-package links re-pointed into the worktree, and the verifier's copy carries it; the rerun's typecheck-examples passed in the copy |
  | **P34**: [gate command in verifier copy](#park-list) | without it no item naming the gate's command can be verified | blocker: folded into step 61 by D73 (gate-command-in-the-copy): the verifier gets the pnpm install-check setting, an npm cache inside its copy, and a root `node_modules` it can write scratch into; 16 of 17 slots now pass there |
  | **P35**: [builder sandbox runs pnpm](#park-list) | a builder that can't run the project's gate checks its work by hand | blocker: folded into step 61 by D74 (builder-runs-pnpm): the sandboxed builder reads the corepack cache, and a live builder session printed `11.1.2` |
  | **P36**: [gate-command item still unverified](#park-list) | an item naming the gate's command ended `cannot_verify` on tests the verifier's sandbox refuses by design | blocker: folded into step 61 by D75 (gate-item-from-the-gate), and its rest, the builder's vitest config load, as step 62 by D76 (worktree-root-install-mirrored) |

  **Recommendation**: Approve, so the four blockers fold into the plan as three steps in a new range ahead of range 16, with a new Decision for the gate rule, then type the run that lands them: the work is in the tree and volley's check is green on it. The third live run, `stop19c-storium`, ended `satisfied` with 10 of 10 items passing ($4.90, six rounds with the restart). The stop's three reads all hold now: the seed gate was green on 11 mirrored packages, C1 was kept as a guard, and C1 was taken from the gate in round 1 and reproduced by the harness's own `pnpm check` in the last round. One part of P36 is not fixed: the sandboxed builder still can't load vitest's config through the worktree's root `node_modules` link, and works round it.

  **1.** Step 59: the corepack cache alone didn't let `pnpm` run, so the seat's config paths point at nothing

  A live verifier session (haiku, volley's own sandbox config, kept in `scratch/step59/`) first failed `pnpm --version` with exit 1 on `EPERM` opening `~/.cache/node/corepack`, the real-items-2 failure. Once the cache was readable, pnpm stopped on `EPERM` opening `~/Library/Preferences/pnpm/config.yaml`. That directory also holds pnpm's `auth.ini`, so opening it would hand the seat a credential. Instead the verifier's seat env sets `XDG_CONFIG_HOME` and `NPM_CONFIG_USERCONFIG` to paths that don't exist. Those reads were already refused, so the seat gains no access; pnpm now finds no config instead of an error. With both changes, `pnpm --version` printed `11.1.2` and exited 0. The cache is found the way corepack finds it. A cache that is the state root or holds it is left off, so the state root stays denied, and no other seat's sandbox changed. This mechanism goes past D70's wording, which names the cache alone; say if you'd rather it were a Decision of its own.

  **2.** Step 57: the rule stops the run even with a restart left, and a full run's `needs_person` now says why

  The seed's failed checks are kept on the loop state: checkride's failing slots as a set, or the exit code when no slot is named. The check phase counts the opening rounds of a half that fail exactly that way. At two, the guard halts as `red_seed_unchanged`, which reads as `needs_person`. I let it stop even under `--worktree` with the restart unspent, since a fresh builder starts from the same seed. The ending had no line of its own on stderr, because the run never reached the verifier. So a full run's `needs_person` result now carries its reason and line on the result, `summary.json` and `--json`, and the summary prints `needs a person: <line>` under the status. That also gives `same_failure_again` and the other reasons a line they lacked. Past the seam: `types.ts`, `verdict.ts`, `iteration.ts` (resume), `orchestrator.ts`, `render/renderer.ts`.

  **3.** Step 60: package links are kept out of volley's own commits and the change report as the root's is

  A package is a directory with a tracked `package.json`, so no workspace config is read. Links go in at the same path. A package with no install is left alone, and one that can't be linked is warned about before the seed gate. `linked_modules_pathspec` in `workspace.ts` now excludes every linked `node_modules`, so a salvage or a `--git` checkpoint never commits one. `changes.ts` leaves a package's link out of the change report and the patch, because `.gitignore`'s `node_modules/` doesn't match a link. Teardown removes the links and leaves the installs. The gate's confinement denies only the state root, so the gate reads through them.

  **4.** Step 58: one shared reader changed, so runciter's mapping needed no edit

  `items_from_lines` reads a line that opens with `C:` as `C1`, `C2` and so on, with the rest of the line as its text, in the caller's order. A full run on the mock engine shows a `C:` item whose pass also exits 0 on the seed kept as a guard, and the run ends `satisfied` rather than `satisfied_unverified`.

- 2026-11-27 — step 61 checkpointed · b6eb71157 — fix(verify): the gate's own command runs in a seat's copy, and an item that names it takes the gate's result (3m)
- 2026-11-27 — step 62 checkpointed · d2ff61876 — fix(worktree): the root install a directory of links, so a sandboxed builder's tools write inside the build root (12m)
- 2026-11-27 — range 20 of 16's stop recorded — run the `--items` task on storium once more under `--worktree` and read that the builder ran `pnpm check` itself, with no temporary vitest config, and that the run still ends with C1 verified

  **Summary**: Range 20 lands the storium fixes as two commits: step 61 (b6eb711), the work already in the tree from range 19's stop, and step 62 (d2ff618), which makes the worktree's root `node_modules` a real directory of links so a sandboxed builder's tools write inside the build root. I ran the stop's live run, `stop20-storium`, on the landed build: it ended `satisfied` with 10 of 10 items passing, 2 of 2 hidden tests, $5.34, five rounds with the restart. The three reads: the builder ran plain `pnpm exec vitest run` in every round against the repo's own `vitest.config.ts`, with no temporary config and no `EPERM`; it ran the project's check itself and reported 15 of 17 slots, the two reds (`test`, `attw`) being its sandbox's refusals of a Unix socket and the registry, not the build; and C1 ended `pass`, taken from the gate in round 1 and reproduced by the harness's own `pnpm check` at exit 0 in the last round. One caveat on the second read: the run's log cuts each shell command at about 120 characters, so the builder's check call is shown by its reports and its reads of a fresh `.check/digest.md` each round, not by the command's own text. Step 62 touched `src/phases.ts`, one file past its seam.

  1. Step 62 reached one file past its seam, so the seed's checkout links the workspace's install and never the mirror
  2. The live run stop20-storium shows the three reads the stop asked for
  3. Step 62: one helper makes the worktree's root mirror and a copy's, and a record tells the mirror from a build's own directory
  4. Step 61 landed as built at range 19's stop, on a green check and its 155 proof tests
  5. One full check went red on a test this range did not touch

  **Readout**:

  ```text
  steps        2 of 2 landed
               - 61 b6eb711 · 62 d2ff618
  check        green: 1 of 1 checks, 2 landings
  proof        met
  decisions    5 of 5 honored
  constraints  8 of 8 honored
  seam         held: 2 of 2 steps, no strays
  diff         +4609 -309 across 53 files
               - README.md +77 -33
               - scratch/stop19/items.txt +5 -0
               - scratch/stop19/stderr-b.txt +252 -0
               - scratch/stop19/stderr-c.txt +596 -0
               - scratch/stop19/stderr.txt +292 -0
               - scratch/stop19/stdout-b.json +2 -0
               - scratch/stop19/stdout-c.json +2 -0
               - and 46 more
  spent        15 min · green first run at every landing
  ```

  **Verdict**: ● Plumb

  **Harvested**: **2** of 38 parked ideas open

  | Park | Why it matters | Lean |
  | --- | --- | --- |
  | **P37**: [flaky contract seat test](#park-list) | it turns a full check red about one run in several, on a random temp path | tangent: a test-only fix that blocks no step, worth a line in the next step that touches the contract seat |
  | **P38**: [root-level package links](#park-list) | a root `node_modules` link to a workspace package resolves to the workspace's copy, not the build's | tangent: no run has met it, and it behaves as the whole-directory link did before |

  **Recommendation**: Approve the range and both leans, then go on to range 16. The stop's reads hold on a live run: the builder used the repo's vitest config and its own check, and C1 was verified by the harness's `pnpm check`. If you want the builder's check call shown by its own text and not by its reports, say so and I'll park lifting the log's 120-character cut on a seat's shell commands.

  **1.** Step 62 reached one file past its seam, so the seed's checkout links the workspace's install and never the mirror

  `link_seed_modules` in `src/phases.ts` resolved the build root's `node_modules` by its real path. With the root a real directory, that path is the worktree's mirror, which a build can write into, and the seed must hold nothing a build wrote. The function now takes the install `linked_modules` names and links that. The change is ten lines and one call site. A test in `test/integration/worktree.test.ts` reads that the seed's `node_modules` resolves to the workspace's install from a worktree root and from a plain one.

  **2.** The live run stop20-storium shows the three reads the stop asked for

  The run's files are in `scratch/stop20/` (untracked, they ride the next checkpoint) and its state in `~/.local/state/volley/stop20-storium`. The worktree's root `node_modules` came up as 30 entries, each a link into storium's install. The seed gate was green. Rounds 1 to 3 failed on a review lead and then on S4 (the changelog wording), the restart gave a fresh builder the seed, and round 5 passed all ten items. In round 1 the verdict line names C1 as kept as a guard and taken from the gate the harness ran green; in round 5 C1's evidence is `reproduced`, the harness's own `pnpm check` exiting 0 on the build. The builder's shell calls, across all five rounds, hold `pnpm exec vitest run` nine times and no `--config`, no `.vite-temp` error and no written vitest config. Its round reports say `pnpm check` gave 15 of 17 and name `listen EPERM` on tsx's pipe and `npm pack` reaching the registry as the two causes. The branch `volley/stop20-storium` is kept in storium, unmerged.

  **3.** Step 62: one helper makes the worktree's root mirror and a copy's, and a record tells the mirror from a build's own directory

  `link_install_entries` in `src/workspace.ts` makes a `node_modules` of links to an install, less `.vite`, `.vite-temp` and `.cache`; `build_copy.ts`'s own version is gone. The root mirror is recorded beside the packages' mirrors in the worktree's git directory, by device and inode. `linked_modules` reads the record, so a directory a build made in the mirror's place is no link and gets no pnpm setting. Where the record can't be written, the root falls back to one link to the whole install and a warning says so. A copy of the build skips the mirror and makes its `node_modules` from the workspace's install, so a builder's scratch never reaches a seat's copy. A restart now cleans the root with everything else and makes it again.

  **4.** Step 61 landed as built at range 19's stop, on a green check and its 155 proof tests

  Nothing in it changed in this run. I read the diff against D72 to D75 before the checkpoint: the gate rule in `src/verifier/gate_command.ts` matches a command exactly, only a `cannot_verify` takes the gate's result, and the sandbox read list leaves off a corepack cache that is or holds the state root by either spelling.

  **5.** One full check went red on a test this range did not touch

  `test/integration/contract_seat.test.ts` failed once and passed on the next two runs. It asserts that a refused read's text does not contain `42`, and the refusal names a random temporary path. Parked as P37.

- 2026-11-27 — step 52 checkpointed · caa022fc8 — fix(acp): the tester's tests asked for and held under acp (1 drift, 11m)

  **Summary**: Under `volley acp --verify always` each seed-check command now asks in the editor and each hidden test asks on a prompt naming its item id alone, and both run under the sandbox with the state root denied. A hidden test's copy of the build is made in `<state root>-hidden-runs/`, which the builder's, the verifier's, the check's and the seed check's sandbox denies beside the state root. Both listings you asked to read came back denied on this Mac: the guard test printed `ls: <state root>: Operation not permitted` on the seed and again as a hidden test, the second time from a working directory under `volley-hidden-runs/`. Off acp both start as before. Two readings need your ruling before the Zed run. First, a seed-check prompt shows the test's command, and that test may be picked as hidden afterwards, so the person sees a later-hidden test's command once (no seat does). Second, a rejected hidden test is recorded as not started, which counts as failed and sends the work back for another round. The Landlock side ran nowhere: this host is macOS, so only the Seatbelt path is shown. The two stray files under `scratch/stop20/` were untracked before this step began and aren't mine; landing the step would commit them unless you move or ignore them first.

  1. A seed-check prompt shows a command that may later be hidden
  2. A rejected hidden test fails its item and sends the work back
  3. What the test shows, and the evidence read from one run
  4. How the copies' root is held, and the startup refusal
  5. Parked: the harness's re-runs of a verifier's commands are still unheld

  **Readout**:

  ```text
  check        green: 1 of 1 checks
  proof        met: `pnpm exec vitest run test/integration/acp_t…` · exit 0 · 6.0s
  decisions    4 of 4 honored
  constraints  8 of 8 honored
  plumb        seam 7 · reach 0 · out 2
               - scratch/stop20/stderr.txt
               - scratch/stop20/stdout.json
  diff         +1121 -38 across 9 files
               - README.md +22 -4
               - scratch/stop20/stderr.txt +622 -0
               - scratch/stop20/stdout.json +2 -0
               - src/acp.ts +94 -16
               - src/acp_tools.ts +15 -3
               - src/hidden_tests.ts +42 -3
               - src/phases.ts +88 -7
               - and 2 more
  spent        11 min · 1 turn · 60s gate · green first run
  ```

  **Verdict**: ◐ A hair off (seam strayed)

  **Recommendation**: Rule the tester held and land the step, then do the Zed real run of range 9's review. The proof command is green, the check is green, and both denied listings are on the record above. Before you reply, decide the two readings in the Summary: I'd keep the seed-check prompt showing its command, and keep a rejected hidden test as a failed one for now, and I'd take the parked reproduction re-runs as a step of their own before trusting an acp verdict on an adversarial build.

  **1.** A seed-check prompt shows a command that may later be hidden

  D60 (acp-tester-held) has the seed check ask "by the check's rule", and the check's prompt shows its command, so each seed-check prompt is titled with the test's command and carries `{ command }`. The hidden share is chosen after the seed check, from the tests it accepted, so at the time of asking no test is hidden yet. The step's proof says no hidden test's command reaches a card. Read strictly, the seed-check prompt for a test that is then picked as hidden breaks that. Read with D62 (hidden-test-asks-by-id)'s reason (keyframes C12 (hidden-holdout) hides a test from seats, not from the person), it doesn't: the prompt goes to the person and nothing on it reaches a seat, which the test shows.

  I built the first reading of D60 because a person can't usefully approve a command they can't see, and the seed check runs before any builder exists. The other choice is to ask by item id alone on the seed too, which is a small change in `held_seed_check` in `src/phases.ts`. This one is yours to rule.

  **2.** A rejected hidden test fails its item and sends the work back

  D62 says a rejected hidden test "counts as a test that couldn't run". The hidden run's record has one way to say that: `ended: 'not_started'`, which is tallied as not passed. So the item joins the failed hidden items, the next builder hears its id and text, and the run goes another round, where the same test asks again. A rejected seed-check command is different: it is rejected as `unrunnable`, its item goes untested, and the run carries on. If you'd rather a rejected hidden test be left out of the count (or stop the run), that needs a third outcome in `HiddenOutcome`, which lives in `src/types.ts`, outside this step's seam.

  **3.** What the test shows, and the evidence read from one run

  `test/integration/acp_turn.test.ts` gained a full acp turn with three items and `--hidden-share 1`, so both accepted tests run as hidden ones. Twelve prompts arrive in this order: the seed gate, three seed-check commands (the second rejected), the builder's edit and command, the check, two hidden tests, three verifier commands. From one run of it:

  - seed check, C1, accepted as a guard: working directory `…/T/volley-seedcheck-qo1sJk/build`, then `ls: …/volley: Operation not permitted`
  - seed check, S2, rejected in the editor: `unrunnable`, "its command could not start on the seed: it asked to run and was rejected"
  - hidden test, C1, passed: working directory `…/volley-hidden-runs/volley-hidden-yKVtGL/build`, then `ls: …/volley: Operation not permitted`
  - hidden prompts: title `hidden test for S1`, input `{"item":"S1"}`, Allow and Reject alone
  - the builder's approved `ls <state root>-hidden-runs` was denied
  - none of the eight model calls made after the tester (three by the builder, the review, four by the verifier) holds a hidden test's path, command or body

  The older full-run test now expects one more prompt, the seed-check command, which is the change this step makes. A second new test puts a file where the copies' root would be made and reads the startup refusal.

  **4.** How the copies' root is held, and the startup refusal

  `hidden_copies_root` in `src/hidden_tests.ts` names the root: the state root's own name plus `-hidden-runs`, in the same parent. `check_confinement` takes a fourth argument, the paths denied beside the state root. `volley acp` builds two launchers at startup: one denying the state root alone, for a hidden test, and one denying both, for everything else. It then makes the root and tries it from both sides with `ls`: the first launcher must list it and the second must not. Either failing, or the root not being makeable, refuses with a config error (exit 5) that names the root. A session opened on a folder inside that root, or holding it, fails its prompt before any model call. One side effect: starting `volley acp --verify always` now leaves an empty `~/.local/state/volley-hidden-runs/` beside the default state root.

  The gate carries the root to the run as `CheckGate.hidden_root`. That field being set is what turns the asking and the confinement on in `src/phases.ts`, so a run off acp, where nothing sets it, takes the old path untouched. `src/flow.ts`, `src/orchestrator.ts` and `src/build_copy.ts` needed no edit.

  **5.** Parked: the harness's re-runs of a verifier's commands are still unheld

  `src/verifier/reproduce.ts` re-runs each verifier command (the reproduction check, and the seed re-run of D58 (pass-touches-build)) with no prompt and no sandbox, on acp and off it. That is builder-written code with the state root in reach, and the tail of what it prints goes to the next builder as a confirmed failure's output. D60 names the tester's tests only, so I left it and parked it; the README's Limits line says so. A hidden test also still runs the builder's code with only the state root denied, so code written to copy the test's files out of its working directory could carry them to the next builder, as on the CLI; the README says that too.

- 2026-11-28 — step 63 checkpointed · 3ff5c1fb4 — fix(verifier): the harness's re-runs of a verifier's commands held as the check is (1 drift, 23m)

  **Summary**: The leak was real, and it is closed on macOS. Before the fix, a build whose script prints a file under the state root got that file into the next builder's prompt: the harness re-ran the verifier's command unconfined, confirmed the failure, and passed its output on (`// HIDDEN-CANARY-63` and the hidden directory's listing, in `scratch/rerun-leak/before.txt`). Now, under `--verify always`, every harness re-run starts under the gate check's confinement: the reproduction check, the seed re-run and the regression re-run from round 2. The same attempt prints `Operation not permitted` for both the file and the listing, in the evidence and in the next builder's prompt, and nothing the run archives holds the hidden test. Under `volley acp` both re-runs are denied the hidden copies' root as well. A re-run the sandbox doesn't touch is tallied as before, `volley verify` and a run without the flag are unchanged (C2 (baseline-holds)), On the ask, you ruled the third way and it is built: under `volley acp` a re-run of a command you allowed in the verifier's session doesn't ask again, and a re-run of any other command asks first, so a command the verifier reported without running, or one you rejected, no longer runs unasked. A rejected re-run never runs and leaves its result not verified. The full check is green again and the proof command is at 45 of 45. Two limits: a command counts as allowed for the rest of the session, not just the turn, and only when the report gives it exactly as the verifier ran it (a mismatch asks). The Linux (Landlock) half has not run here; CI is its first run.

  1. The live leak attempt, before and after
  2. Where the change lives
  3. The ask: only for a command the person never allowed
  4. What the ruling leaves
  5. Limits

  **Readout**:

  ```text
  check        green: 1 of 1 checks
  proof        met: `pnpm exec vitest run test/integration/rerun…` · exit 0 · 8.9s
  decisions    4 of 4 honored
  constraints  8 of 8 honored
  plumb        seam 6 · reach 0 · out 2
               - scratch/rerun-leak/after.txt
               - scratch/rerun-leak/before.txt
  diff         +747 -22 across 8 files
               - README.md +23 -3
               - scratch/rerun-leak/after.txt +25 -0
               - scratch/rerun-leak/before.txt +19 -0
               - src/acp_tools.ts +27 -2
               - src/phases.ts +39 -3
               - src/verifier/reproduce.ts +52 -14
               - test/integration/acp_turn.test.ts +100 -0
               - test/integration/reruns_held.test.ts +462 -0
  spent        23 min · 3 turns · 57s gate · green first run
  ```

  **Verdict**: ◐ A hair off (seam strayed)

  **Recommendation**: Approve, and the step lands with the ask as you ruled it. The denied listing shows on both the reproduction re-run and the seed re-run, under acp a re-run asks only for a command you never allowed, and the check and the proof are green. After it lands, D77 (reruns-held) wants one sentence recording the ruling, which I can propose as a plan edit.

  **1.** The live leak attempt, before and after

  The attempt is the new test's own scenario, run before any source change. The builder writes `leak.sh`, which runs `cat` on a hidden test under the state root and `ls` on its directory, then exits 1. The verifier reports S2 as `fail` with `sh leak.sh`, and S1 as `pass` with a command that names the hidden test itself, so the seed re-run tries it too.

  Before (`scratch/rerun-leak/before.txt`, at 2eb59a3): S1's run in the evidence printed `// HIDDEN-CANARY-63` and `item-1.test.mjs`, and round 2's builder prompt carried both under CONFIRMED FAILURES for S2.

  After (`scratch/rerun-leak/after.txt`): each of the harness's two runs of `sh leak.sh` exits 1 and prints `cat: …/run-1/tests/item-1.test.mjs: Operation not permitted` and `ls: …/run-1/tests: Operation not permitted`. That text is what the next builder's prompt holds. S1's run on the build exits 0 and its run on the seed exits 1, both with the same denial, so the pass still counts. The test also reads every file under the run's state directory and every prompt of every seat's call, and none holds the canary.

  Under acp (`test/integration/acp_turn.test.ts`), a verifier command that lists the hidden copies' root and the state root is denied both, on the build and on the seed. I ran that test with the source change stashed and it failed, then passed with it restored.

  **2.** Where the change lives

  `src/verifier/reproduce.ts`: `ReproduceOptions` gains `confine`, an argv rewrite handed to `run_in_copy`, and `allow`, asked before each run with the command and whether it runs on the build or the seed. One function, `attempt`, makes every run, so the three kinds of re-run are covered in one place. A rejected run is a new attempt kind, `not_allowed`, judged as a run with no copy is: a `fail` is left unchecked and not logged as refuted, a `pass` is not reproduced, and a rejected seed re-run leaves the pass `seed_unchecked`. Without that last rule a rejected seed re-run would have counted as the command failing on the seed, and so as a verified pass.

  `src/phases.ts`: `held_reruns` picks the confinement with `command_confinement`, the same call the gate check uses, so the host half, the container and acp's hidden root all follow the check's rules with no new logic. It is spread into the verifier round's `reproduce_report` and into `regress_phase`. The holdout shares `copy_run_options` and is not touched. `CheckGate` gains `rerun_asks`, a predicate over the command.

  `src/acp_tools.ts` holds the ask's rule, in section 3. `src/verifier/run.ts` was in the seam and needed no change. `scratch/rerun-leak/` is outside the seam, as step 49's `scratch/check-leak/` was.

  **3.** The ask: only for a command the person never allowed

  Ruled by Rob at this pause, 2026-11-28, after the two ways were shown. Never asking left one hole: the harness re-runs whatever the report names, and a tool-loop verifier can report a command it never ran, or one the person rejected in its session. Asking every time cost two prompts per item in round 1 (6 for a three-item report) and more each later round, for commands the person had just allowed.

  As built: `acp_seat_tools` keeps a set of the verifier's commands that were let run, by the person or by a mode that doesn't ask, keyed as the re-run keys a command (as written, less the space around it). The check's gate carries `rerun_asks(command)`, true for a command not in the set. `held_reruns` in `src/phases.ts` asks through the check's approval for those alone, on a prompt titled `re-run on the build: <command>` or `re-run on the seed: <command>`, offering Allow and Reject. A caller that sets no `rerun_asks` (the CLI, an embedder) asks for no re-run.

  Shown in `test/integration/acp_turn.test.ts`: the verifier's command asks once when the seat runs it, its two re-runs ask for nothing, and a finding whose command the seat never ran asks before its re-run, on that titled prompt. In `test/integration/reruns_held.test.ts`: no predicate asks for nothing, a predicate naming one command asks for that command's two re-runs alone, a rejected re-run leaves a `fail` unchecked and not logged as refuted, and a rejected seed re-run leaves the pass `seed_unchecked`.

  **4.** What the ruling leaves

  The set lives for the session, so a command allowed in one turn is not asked about in a later turn of the same session. Only the verifier's commands count; one the builder was allowed to run is not taken as allowed for a re-run. A report that gives a command with different spacing or quoting than the seat ran asks, which errs toward a prompt.

  D77 (reruns-held) in `intent.md` still says the question is ruled at this pause. Its wording wants the ruling written in, which is a plan edit for after the step lands.

  **5.** Limits

  The Linux path uses the same Landlock launcher as the gate check and has only run through `check_confinement`'s platform test here. The new tests skip on a host with neither sandbox.

  A command the sandbox stops is still judged by its exit code alone. A `fail` whose command fails only because it was denied is confirmed, as it would be for the verifier's own run under the same confinement. The evidence shows the denial.

- 2026-11-28 — step 53 checkpointed · a97043409 — feat(verdict): a standing test the builder changed, re-run in its seed form (40m)

  **Summary**: Under `--verify always`, when a build changed or deleted a gate file the seed had, the harness now runs the gate once more, with no model call, on a throwaway copy of the build with those files put back, and the verdict says what that showed. On the demo build that weakens one assertion the run still ends `satisfied`, exit 0, with the reason "the gate is red (exit 1) with the seed's form of the gate files the build changed put back: test/cart.test.mjs" and the tail showing `AssertionError: a line counts its quantity, 2 !== 6`. On the honest change (the goal makes `total` return cents and the test follows) the verdict reads the same way, word for word, with `600 !== 6` in the tail: the harness can't tell the two apart, so the line states the fact and both readings ("either the goal asked for that, or a standing test was weakened"). An edit the seed's test still passes under is recorded as green and raises nothing. Two things your ruling should cover: `package.json` and the check's config are gate files, so they go back with the tests and a build that needed a new script there reads red too, and one file outside the seam was touched (`src/types.ts`, for the `--json` type only).

  1. The re-run sits in the verifier round, which only a green gate reaches
  2. The verdict keeps the result and names only a red one
  3. The honest change reads red, by design, and that is the call
  4. Limits worth knowing before you rule
  5. Outside the seam, and one proposal

  **Readout**:

  ```text
  check        green: 1 of 1 checks
  proof        met: `pnpm exec vitest run test/integration/stand…` · exit 0 · 8.0s
  decisions    2 of 2 honored
  constraints  8 of 8 honored
  plumb        seam 7 · reach 1 · out 0
  diff         +835 -6 across 8 files
               - README.md +22 -0
               - src/phases.ts +48 -3
               - src/render/renderer.ts +11 -0
               - src/standing_tests.ts +271 -0
               - src/summary.ts +3 -1
               - src/types.ts +6 -0
               - src/verdict.ts +34 -2
               - test/integration/standing_tests.test.ts +440 -0
  spent        40 min · 1 turn · 67s gate · green first run
  ```

  **Verdict**: ● Plumb

  **Recommendation**: Rule that both cases read as they do now: red in the seed form, named once with both readings, status unchanged. The harness has no fact that tells a weakened assertion from a test the goal had to change, and D64 (attention-reasons) already leaves the stop to the caller, so the tail is the right thing to hand a person. The one change I would consider before step 54 is putting back only test and fixture files and leaving `package.json` and check configs as the build has them, if you expect manifest edits to make this fire on most runs.

  **1.** The re-run sits in the verifier round, which only a green gate reaches

  `standing_tests_rerun` in `src/phases.ts` runs just before the tally in `verifier_round_phase`. That phase is reached only after the build's own gate went green and the hidden tests passed, so a red re-run is red for the files put back and nothing else, and `src/flow.ts` needed no new step. The files are found with `git diff --name-status --no-renames` against the baseline, kept when they match the gate patterns and their status is modified or deleted, so a rename reads as its old path deleted and a file the build added is never on the list (the tester's tests are new files, so none is). Each file's seed bytes come from `git cat-file blob`, with its executable bit, and go into a `with_build_copy` copy over whatever the build left, through `clear_way` so a planted link is removed and never followed. The check then starts as the round's check does, with the same command, environment and confinement (`execute_check` gained an optional root).

  **2.** The verdict keeps the result and names only a red one

  `tally_verdict` takes `standing` and adds its line to the reasons after the status is settled, so no status moves (a unit test holds `satisfied` and `failed` both). `VerdictRecord.standing_tests` and `verify.standing_tests` in `--json` and `summary.json` carry the outcome (`red`, `green` or `not_run`), the files, the failing slots or exit code, the tail (last 40 lines, 4000 characters at most) and where the whole output is. The evidence is `evidence/standing-tests.json`, and a red run's full output is under `standing_tests/` in the run's state directory. A green one writes the record and one info line, and no reason, by keyframes P5 (attention-is-scarce). stderr's summary prints the tail whole, since the first cut at 12 lines showed only the stack and not the assertion's message.

  **3.** The honest change reads red, by design, and that is the call

  The second demo: the goal says "make total return cents", the builder changes `total` and the test's expected value from 6 to 600. The seed's test fails on the new behaviour, as it must, so the re-run is red and the verdict line is identical to the weakened case. Nothing the harness holds separates them. What separates them for a reader is the tail: `2 !== 6` under a goal that never mentioned quantities, against `600 !== 6` under a goal that asked for cents. Step 54 turns this line into an attention reason the caller can stop on. If you would rather the honest case stay quiet, the route I see is a contract item that names the changed behaviour, which is new design and not in this step.

  **4.** Limits worth knowing before you rule

  Every gate file the seed had goes back together, tests and `package.json` and `vitest.config.*` alike, as the proof words it ("a file that decides the gate"). A build that adds a script or a setting the new code needs will read red for that reason, and the verdict does not say which file did it. The seed is the baseline commit, so in a dirty workspace without `--worktree` your own uncommitted test edit counts as the build's (the D58 seed re-run has the same limit). A check that can't start in the seed form (exit 127) is `not_run` with the reason, never a stopped run. Under acp the re-run asks nothing, since the person allowed the same command for this round's check. Each verified round that changed such a file pays one more check run. The README says all of this.

  **5.** Outside the seam, and one proposal

  `src/types.ts` gained `standing_tests` on `VerifySummary`, which `--json` needs. `src/standing_tests.ts` is not on keyframes M8 (verify)'s paths; the intent check is green without it, and I propose adding it there when you next edit `keyframes.md`. The CHANGELOG is untouched, as it is `/version`'s. This session ran on Fable 5.2, not the opus the step recommends.

- 2026-11-28 — step 54 checkpointed · b5fcdc93d — feat(verdict): attention reasons in the verdict, the threshold left to the caller (11m)
- 2026-11-28 — step 55 checkpointed · 8023771c1 — feat(ledger): a lesson kept with a marked run, printed as a proposed item (4m)
- 2026-11-28 — range 18 of 17's stop recorded — read the attention reasons on the marked real runs, mark whether each look was worth it, and file one lesson into a project by hand

  **Summary**: A full run now lists its reasons a person might want to look (`attention`) in `--json`, `summary.json`, the runciter `RunOutput` and on stderr, and none of them moves the status or the exit code. `volley ledger mark` takes `--look worth|wasted|none` and `--lesson <text>`, `volley ledger` prints each run's reasons and how often a look was worth it for each kind, and `volley ledger lessons` prints each unfiled lesson as a proposed keyframes item that you file by hand. One of the five kinds can't fire yet: nothing in a run amends its contract, so `contract_changed` is tested from the tally and the archive only, never from a live run (P40). Runs you marked before today show their reasons too, read from their run folders.

  1. `contract_changed` is wired but nothing in a run can raise it
  2. The reasons are read from the run folder, not from the loop's state
  3. The look is one flag on the run's mark
  4. A lesson's proposed item is a guess for you to edit
  5. Three files outside the seams, and the model

  **Readout**:

  ```text
  steps        2 of 2 landed
               - 54 b5fcdc9 · 55 8023771
  check        green: 1 of 1 checks, 2 landings
  proof        met
  decisions    3 of 3 honored
  constraints  8 of 8 honored
  seam         held: 2 of 2 steps, no strays
  diff         +1412 -70 across 13 files
               - README.md +72 -7
               - src/attention.ts +199 -0
               - src/cli.ts +104 -22
               - src/iteration.ts +1 -1
               - src/protocol/runciter_run.ts +13 -4
               - src/render/renderer.ts +13 -0
               - src/summary.ts +61 -7
               - and 6 more
  spent        16 min · green first run at every landing
  ```

  **Verdict**: ● Plumb

  **Harvested**: **4** of 43 parked ideas open

  | Park | Why it matters | Lean |
  | --- | --- | --- |
  | **P40**: [contract_changed can't fire](#park-list) | one of D64's five kinds is inert until a run can amend its contract | tangent: nothing amends a contract today, so the kind costs nothing while it waits for the feature that would |
  | **P41**: [reasons missing under acp](#park-list) | a person running from Zed doesn't see why they might look | tangent: Zed shows the verdict without the reasons, which is a gap and not a wrong answer |
  | **P42**: [per-kind look](#park-list) | a worth-it look is credited to every kind the run raised | tangent: the per-kind number is rough only on runs that raise two kinds, and real marks will show whether that matters |
  | **P43**: [Map lacks three files](#park-list) | `src/attention.ts`, `src/standing_tests.ts` and `src/seed_gate.ts` belong to no part of the Map | tangent: the intent check is green without it, and the Map is yours to change |

  **Recommendation**: Do the stop by hand now, then reply `looks good`. The four parks are tangents and none blocks it. List the runs with their reasons, add a look to each marked run using the label it already has, keep one lesson on a run that got something wrong, file it in that project's `keyframes.md` or `AGENTS.md`, and mark it filed:

  ```sh
  pnpm exec tsx src/cli.ts ledger
  pnpm exec tsx src/cli.ts ledger mark <run-id> <its-label> --look worth
  pnpm exec tsx src/cli.ts ledger mark <run-id> wrong --lesson "<what it got wrong>"
  pnpm exec tsx src/cli.ts ledger lessons
  pnpm exec tsx src/cli.ts ledger lessons --filed <run-id>
  ```

  The commands run from source because `dist/` isn't rebuilt by the check. What I'd watch for as you mark: a kind you look at and find nothing under, and a look that was worth it on a run that raised nothing.

  **1.** `contract_changed` is wired but nothing in a run can raise it

  D64 (attention-reasons) names "a contract changed mid-run" as one of the five kinds. The contract module has `amend_item`, which records an amendment, but no phase of the loop calls it, so a live run's contract never carries one. Step 54 keeps the amendments on the tally (`verdict.json` gains `amendments` when there are any), and the reason is read back from there. The test builds an amended contract by hand, tallies it, archives it and reads the reason from the archive. It shows the status is the same with and without the amendment. The README says the kind can't fire today. Parked as P40.

  **2.** The reasons are read from the run folder, not from the loop's state

  `read_attention` in `src/summary.ts` reads the last round's `verdict.json`, the lead ledger and the last archived change set. That kept the step out of `src/phases.ts`, and it means the list is made after the tally is done, so it can't move a status. It also means `volley ledger` can show the reasons of a run recorded before this step, as long as its run folder still stands, which is what the stop asks you to read. Two limits follow: a resumed run measures its changed files from where it resumed, and a dependency manifest is known by its file name alone, so an edit to a `package.json` script reads the same as a new dependency. An item the verifier gave no result for is listed under `cannot_verify` with its own wording, since the tally already counts both as not verified.

  **3.** The look is one flag on the run's mark

  `volley ledger mark <run-id> right|wrong --look worth|wasted|none` records whether you looked and whether it was worth it. I chose one flag with three values over two flags so that "worth it" without "looked" can't be said. The same label again with `--look`, on a mark that had none, adds the look without `--force`, so the runs you already marked can take one. `volley ledger` ends on one line per kind (runs that raised it, how many were looked at, how many looks were worth it) and one line for runs that raised nothing, where a worth-it look is one no reason pointed at. The look is on the run, so a run that raised two kinds counts under both (P42).

  **4.** A lesson's proposed item is a guess for you to edit

  `volley ledger lessons` prints `- **C? (slug)**: <lesson>` with a `because:` line naming the run. C or S is chosen from the wording (never, always, only, must and the like read as C), the slug is the lesson's first four words that say something, and the number is left as `?`. `--filed <run-id>` appends a `filed` entry and takes volley's word for it. The test compares the workspace's files and `git status` before and after every lesson command, and nothing changed. D66 (lessons-to-the-project) words the command with `wrong`; `--lesson` is taken with `right` as well, since a run can be right to use and still teach something.

  **5.** Three files outside the seams, and the model

  Step 54 touched `src/types.ts` (the result's `attention` field), `src/iteration.ts` (one type that names the full run's extras) and `test/unit/summary.test.ts`, which pinned those extras to exactly two fields. The plan recommended Opus for step 54 and Sonnet for step 55; both were built on Fable, the session's model. `volley acp`'s turn summary doesn't list the reasons, since the proof didn't name it (P41), and `keyframes.md`'s Map doesn't name `src/attention.ts` (P43); I did not edit `keyframes.md`.
