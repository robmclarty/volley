# Move 1 finding: the effort ladder and the tester seat on real tasks

*The evidence for move 1's two open stops, from the plumbbob build
`.plumbbob/builds/2026-11-08-move-1-tester-seat-effort-ladder-and-runciter-run-1/`: range 1's
stop (run the ladder on a real task and decide its default) and range 2's (run the tester on two
real tasks and decide its default). Both stops were recorded with the defaults kept off, D4
(ladder-off-by-default) and D8 (tester-off-by-default), before any real run. This note sets the
criteria first, then records the runs against them. Numbers quote each run's `summary.json` and
its iteration archives under `~/.local/state/volley/<run id>/`, reproduced here because run
state lives outside the repo. Criteria written 2026-11-09, before the first run.*

## The experiment

Four runs on volley 0.12.0 (`baa1483`), each on the host, with Claude seats on the
subscription: `claude_cli` / `sonnet` for the builder and the critic, and for the tester, which
takes the critic's seat. One setting varies per run.

| Run | Run id | Workspace | Varied | Cap | Iterations |
|---|---|---|---|---|---|
| R0 | `move1-r0-control` | reckon | nothing: no ladder, no tester | $6 | 4 |
| R1 | `move1-r1-ladder` | reckon | `--effort-ladder low,medium,high` | $6 | 4 |
| R2 | `move1-r2-tester` | reckon | `--tester on` | $7 | 4 |
| R3 | `move1-r3-tester-volley` | volley | `--tester on`, on a green gate | $6 | 3 |

**Reckon** (`~/Projects/volley/code/reckon` at `a9685ad`) is a four-module plaintext ledger
whose 29 tests are written and red (each module throws `not implemented`). Its gate is
`node --test`, and its config (`volley/volley.config.ts`) sets `worktree: true`, so its `main`
stays red for the next run. A reference implementation made all 29 tests pass before the stubs
went back, so a run that doesn't converge there is a finding about the run, not the gate. R0 is
the control the two stops didn't ask for. Without it, neither "the ladder is cheaper" nor "the
tester's added cost" has anything to be measured against.

**R3** runs on volley itself, under `--worktree`, with `--check auto` (checkride: `types`,
`lint`, `struct`, `dead`, `dupes`, `test`, `links`, `intent`, green at `baa1483` in a fresh
worktree, 19 s). The task is a small real gap: a dry run names the tester seat but says nothing
about the effort ladder or the critic's effort. The prompt and criteria are in
`~/Projects/volley/scratch/move1/r3-prompt.md` and `r3-criteria.md`:

> `volley --dry-run` reports the tester seat but says nothing about the effort ladder or the
> critic's effort, so a dry run can't confirm a ladder before a run spends. Make the dry run's
> report name both. Follow AGENTS.md and keyframes.md.

> - With `--effort-ladder low,medium,high`, the dry run's report on stderr names the rungs in
>   order.
> - With a ladder set, the report names the critic's effort: `high` when `--critic-effort` is
>   unset, and the given level when it's set.
> - With no ladder and no `--critic-effort`, the report says the ladder is off and names no
>   critic effort.
> - stdout stays empty, and the dry run's exit code is unchanged.
> - The README's `--dry-run` row says the dry run names them.
> - The check passes.

On reckon the gate is red before anyone writes, so `tester_passed_early` can't fire there. R2
measures the tester's cost and how sharp its test is beside the 29 tests already in place. R3
is where red-before-green is tested: a green gate, and a feature that is missing.

## Criteria

Set before the runs. One run against one run can't resolve small differences, so the thresholds
are wide, and anything between pass and fail reads "inconclusive: keep off".

**A void run decides nothing.** A provider or usage-limit error (exit 3), an interrupt (130),
or a cap hit before the first critic verdict (exit 7) is recorded and not counted.

### The ladder: on by default? (D4, ladder-off-by-default)

Evidence: R1 against R0.

- **Fail, keep off.** Any of: R1 doesn't end `success` with `approved` where R0 does; R1's
  `total_cost_usd` is above R0's; R1 takes two or more builds beyond R0's.
- **Pass.** All of: both end `success`, `approved`; R1's total is at most 75% of R0's; R1's
  `builder_cost_usd` is below R0's; R1's builds are at most R0's plus one; `config.json` and
  the rung lines show the ladder was in force.
- **What a pass buys.** Not a flipped default. D4's reason is that the default arm stays the
  control (C4, claude-arm-unchanged), and a cost result on one task doesn't answer that. A pass
  means volley's default stays off, and the scheduler's agent argv for move 3 gets
  `--effort-ladder low,medium,high`.
- **What a flip would need.** A pass, a second pair on a task where the ladder climbs at least
  once and still ends at or below its control, and a ruling on C4; then a plumbbob plan.

### The tester: on wherever a check exists? (D8, tester-off-by-default)

Evidence: R2 against R0, and R3.

- **Fail, keep off.** Any of:
  - R3's `tester_check.ok` is true: it passed early though the feature is missing;
  - R3's red check doesn't include the `test` slot, or the tester's file fails only on lint,
    types or syntax;
  - `tester_changes` lists anything but test and fixture files;
  - a build had to change one of the tester's assertions to converge (the file is in
    `gate_edits` and the diff touches an assertion), or an assertion contradicts the criteria;
  - R2 or R3 doesn't end `success`, `approved` within its iterations (R2 only where R0 did);
  - `tester_cost_usd` is over 30% of either run's total, or R2's total is over 125% of R0's.
- **Pass.** All of: R3 goes red on `test` for the missing behaviour; only tests and fixtures
  written; every criterion a test can check has an assertion, as tabled below, and the critic's
  `test_findings` name no vacuous or missing test; the tester's files end at their recorded
  hashes, or changed only for lint or format; both runs end `success`, `approved`; the tester
  costs at most 30% of each total; R2's total is at most 125% of R0's; R2 takes no more
  iterations than R0.
- **What a pass buys.** These runs can show the tester works and is affordable, not that it
  raises the first build's quality, since R3 has no control. A pass means volley's default
  stays off, and the scheduler's agent argv for move 3 gets `--tester on`.
- **What a flip would need.** A pass, plus R3's task run again without the tester, with the
  tester's run converging at least as early and costing at most 125% of it; then a plumbbob
  plan.

## Found in preflight

**A `--worktree` run whose check goes through `pnpm exec` dies on pnpm 11.** volley links the
workspace's `node_modules` into the worktree (`create_worktree`, `src/worktree.ts`). pnpm 11.1.2
records the project root in `node_modules/.pnpm-workspace-state-v1.json`, so in the worktree it
judges the linked deps out of date and, before `pnpm exec checkride`, runs `pnpm install`, which
asks to purge the modules directory and aborts with no TTY
(`ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY`). The check exits 1 with no summary. pnpm's
message says that with `CI=true` it would purge without asking. Whether that would empty the
workspace's own `node_modules` through the link is untested, and I didn't try it.
`pnpm_config_verify_deps_before_run=false` skips the verify, and with it the baseline check ran
green. R3 runs with that prefix. Reckon's check is `node --test`, so R0 to R2 never meet it. The same
setting was already noted for the sandbox image in an earlier park.

## Results

### R0: the control

Run `move1-r0-control`, 2026-11-09, exit 0. Converged on the first iteration, cold.

```json
{
  "status": "success",
  "iterations_to_converge": 1,
  "wall_clock_ms": 64026,
  "total_cost_usd": 0.2982,
  "builder_cost_usd": 0.1784,
  "critic_cost_usd": 0.1199,
  "tester_cost_usd": 0,
  "rungs": [null],
  "ladder_flat": true,
  "check_trajectory": [{ "iteration": 1, "ran": true, "ok": true, "failing_slots": [] }],
  "gate_edits": [],
  "unmet_criteria": []
}
```

64 s and $0.30, with 209,766 tokens in (159,744 of them cache reads and 50,006 cache writes)
and 8,221 out. The builder took 48 s and 8 tool calls: it read the spec, the stubs and the tests
in two `Bash` calls, wrote the four modules (+144 −10), ran `node --test` once and finished. The
check was green on its first run. The critic took 16 s and 8 tool calls, re-read each module,
grepped for `not implemented`, and approved. The work is on `volley/move1-r0-control`. The
builder never looked at the older salvaged branch still in reckon.

### R1: the ladder

Run `move1-r1-ladder`, 2026-11-09, exit 0. `config.json` records
`effort_ladder: ["low","medium","high"]` and `critic_effort: "high"`. Converged on the second
build.

```json
{
  "status": "success",
  "iterations_to_converge": 2,
  "wall_clock_ms": 109887,
  "total_cost_usd": 0.4693,
  "builder_cost_usd": 0.2219,
  "critic_cost_usd": 0.2475,
  "rungs": ["low", "medium"],
  "ladder_flat": false,
  "check_trajectory": [
    { "iteration": 1, "ran": true, "ok": true, "failing_slots": [] },
    { "iteration": 2, "ran": true, "ok": true, "failing_slots": [] }
  ],
  "gate_edits": [],
  "unmet_criteria": []
}
```

The rung lines on stderr:

```
  [iter 1] rung low
  [iter 2] rung medium (climbed: critic_rejected)
```

| Iteration | Rung | Builder | Critic | Check | Verdict |
|---|---|---|---|---|---|
| 1 | low | $0.156, 43 s, 7 tool calls | $0.151, 25 s | green | changes requested |
| 2 | medium | $0.066, 16 s, 6 tool calls | $0.097, 26 s | green | approved |

Build 1 at `low` passed all 29 tests, but its direct-execution guard in `src/cli.mjs` compared
`import.meta.url` with `` `file://${process.argv[1]}` ``, which fails silently for a path that
percent-encodes or comes through a symlink. The critic at `high` named it, with the fix, as the
one unmet criterion ("`node src/cli.mjs <cmd> <file>` execution"), and the `medium` build fixed
it in 16 s. R0's builder, at Claude Code's default effort, had written the sound guard
(`realpathSync` on both sides) on its first try, so this isn't a stricter critic finding a bug
the control also had. The cheap build was worse, and paying for the second build made the run
dearer.

### R2: the tester on a red gate

Run `move1-r2-tester`, 2026-11-09, exit 0. Converged on the first iteration.

```json
{
  "status": "success",
  "iterations_to_converge": 1,
  "wall_clock_ms": 122973,
  "total_cost_usd": 0.4730,
  "builder_cost_usd": 0.2139,
  "critic_cost_usd": 0.1061,
  "tester_cost_usd": 0.1531,
  "tester_passed_early": false,
  "check_trajectory": [{ "iteration": 1, "ran": true, "ok": true, "failing_slots": [] }],
  "gate_edits": [],
  "unmet_criteria": []
}
```

- **The tester** took 40 s and 8 tool calls, and wrote `test/edge.test.mjs` (17 tests, 188
  lines: account names with spaces, `#` mid-line, a parse that doesn't balance, inference in the
  middle of three postings, exact cent sums, `balance` returning new objects, the CLI's usage and
  error paths) and `fixtures/bad-date.ledger`. `tester_changes` lists those two and nothing else.
- **Its check** (`tester_check`) was red, exit 1, as reckon's gate is before anything is written.
- **The build** left both files at their recorded hashes, so `gate_edits` is empty.
- **The critic** approved, with three `test_findings`, each a minor gap it checked by hand: no
  test of an unknown CLI command (the existing suite has one), none of very large amounts (not a
  criterion), and nothing asserting no dependencies or that `amount` stays apart from journals.
  None calls the test vacuous.
- **How sharp the test is.** All 17 of the tester's tests pass against R0's implementation, which
  no tester ever saw. On this task the tester's test caught nothing the control's builder didn't
  already get right, so its $0.15 bought no information.

### R3: the tester on a green gate

Run `move1-r3-tester-volley`, 2026-11-09, exit 0, with
`pnpm_config_verify_deps_before_run=false` in front (see Found in preflight). Converged on the
first iteration.

```json
{
  "status": "success",
  "iterations_to_converge": 1,
  "wall_clock_ms": 124205,
  "total_cost_usd": 0.4763,
  "builder_cost_usd": 0.1421,
  "critic_cost_usd": 0.1626,
  "tester_cost_usd": 0.1717,
  "tester_passed_early": false,
  "check_trajectory": [{ "iteration": 1, "ran": true, "ok": true, "failing_slots": [] }],
  "gate_edits": [],
  "unmet_criteria": []
}
```

- **The tester** took 23 s and 9 tool calls. With no shell, it found the dry-run helper in
  `test/integration/cli.test.ts`, widened it to return stdout, and added seven tests there.
  `tester_changes` lists that one file.
- **Its check** was red on the `test` slot and no other: `tester_check` is
  `{ "ok": false, "failing_slots": ["test"] }`. A test written blind passed types, lint, the
  structural rules and dead-code on its first try, over a gate that was green before it.
- **The build** (36 s) added `report_effort` beside `report_tester` in `src/preflight.ts`, 12
  lines, and the README row. It left the tester's file at its recorded hash, so `gate_edits` is
  empty, and the check went green on its first run.
- **The critic** approved, and its `test_findings` named two gaps. One holds: no test uses a
  ladder out of sorted order, so an implementation that sorted the rungs would pass. The other
  is wrong: it says the "ladder off" test doesn't look for the `off` text, and the test does.

| Criterion | The tester's assertion |
|---|---|
| The rungs, in order, with a ladder | A `ladder` line on stderr matches `low`, `medium`, `high` in that order. |
| The critic's effort, `high` when unset | A `critic effort` line names `high`. |
| The critic's effort as given | With `--critic-effort medium`, that line names `medium` and not `high`. |
| No ladder: says off, names no effort | A `ladder` line says `off`, and no `critic effort` line names a level. |
| stdout empty, exit code unchanged | stdout is empty in each case, and a config error still exits as one. |
| The README's `--dry-run` row | The row names the effort ladder and the critic effort. |

Every criterion a test can check has an assertion. Against the tester's criteria: the mechanics
pass (red on `test` for the missing behaviour, tests only, untouched by the build, converged
and approved). The cost clause fails again: the tester is 36% of the run, against 30%. And by
the letter the critic's findings do call one test vacuous, though that finding is mistaken.
There was no control, so the run can't say the test made the build better.

## Head to head

| | R0 control | R1 ladder | R2 tester |
|---|---|---|---|
| iterations | 1 | 2 (`low`, then `medium`) | 1 |
| check | green first try | green both times | green first try |
| wall clock | 64 s | 110 s | 123 s |
| total | $0.298 | $0.469 (157%) | $0.473 (159%) |
| builder | $0.178 | $0.222 | $0.214 |
| critic | $0.120 | $0.247 | $0.106 |
| tester | none | none | $0.153 (32% of the run) |
| verdict | approved | rejected, then approved | approved |

## Stop 3, for the record

Run `r1djnh77qie2q89xmlm15`, from runciter's `process` kind on the sandbox repo with a Claude
seat: 2 iterations, approved, runciter's verify passed, `ff5287a` committed on its task branch,
$0.527 (builder $0.233, critic $0.294), `critic-feedback.md` in the drawer.

## What the runs surfaced

- **The task was at the ceiling.** The control converged in one build, so neither feature could
  do better, only cost more. These runs measure overhead on an easy step, and nothing else.
- **Effort is a small lever here.** `low` cut the builder's output from 7,396 to 6,042 tokens
  and its cost by 12%. The critic at `high` cost $0.03 more a pass, so R1's first iteration
  ($0.307) already cost more than all of R0. No success rate at `low` would have paid.
- **A session has a floor.** Each Claude seat wrote 21k to 29k tokens of cache before working.
  R0's critic wrote 825 tokens of output and cost $0.12. A third seat, or a second iteration,
  costs about $0.10 a session before it does anything.
- **The ladder's control was the wrong one.** Its claim is against always paying for the top
  rung, not against the provider's default, and the critic's effort differed between the arms.
- **A red check over a red gate proves nothing.** `tester_check` was red on reckon whatever the
  tester wrote. A check before the tester would say whether its test made the difference.
- **A Claude seat's trajectory holds no tool inputs.** What a seat wrote survives only on the
  salvaged branch, or in the stderr log.
- **A dry run doesn't name the ladder**, so it can't confirm one before a run spends. R3 built
  that, on `volley/move1-r3-tester-volley`.
- **The tester's mechanics hold on a strict green gate.** In R3 the red check came from the
  `test` slot alone, the test covered every criterion, and the build passed it untouched.
- **A critic can be wrong about a test.** One of R3's two `test_findings` describes a gap the
  test doesn't have. The critic said it hadn't run the tests.
- **A `--worktree` run reports its own `node_modules` link as a change.** `.gitignore`'s
  `node_modules/` matches a directory, not the link volley makes, and the change report excludes
  the prefix `node_modules/`, not the path itself. So R3's change list says
  `added node_modules`, the critic was shown it, and the salvage commit carries the link.

## Decisions

By the criteria above, set before the runs:

- **D4 (ladder-off-by-default) stands.** R1 fails: its total is above R0's, and so is its
  builder cost.
- **D8 (tester-off-by-default) stands.** R2 fails on cost: 159% of R0's total against a limit
  of 125%, and the tester at 32% of the run against 30%. Its conduct was sound: tests and
  fixtures only, untouched by the build, nothing vacuous in the critic's eyes. All 17 of its
  tests pass on R0's work, so here it found nothing. R3 fails the same cost clause, at 36%, and
  passes everything about how the tester behaves on a green gate.

Both verdicts answer "on for every run". Neither says whether the approach works where a first
build can fail, and the three runs couldn't have. That question, with a model and effort ladder
in place of D1 (rung-is-effort), a harder task and a hidden holdout to score it, is
`research/seat-tournament-spec.md`.

## Confounds

- One run per arm, so a difference is one sample.
- Under the ladder the critic runs at `high` (D3's default once a ladder is set), and in R0 at
  Claude Code's own default, so R1 against R0 varies the critic's effort too. That's the feature
  as shipped.
- The cost meter is fascicle's estimate at API prices. On a subscription it draws on the plan's
  limits, not a bill.
- A live run can't show Claude Code acting on `CLAUDE_CODE_EFFORT_LEVEL` except as a difference
  from the control. volley's tests show the variable reaching the child.
