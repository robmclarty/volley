# How volley works

volley is a build step. You hand it a goal and a workspace; it hands back
changed code and a verdict on that code. Inside, it runs a small team of
model **seats**, each a fresh agent session with one job, and a **harness**:
the deterministic code that starts each seat, runs every command whose result
matters, and decides when the run is done.

There are two runs:

- **The builder/critic loop**, the default. A builder makes the change, a
  check runs, a read-only critic judges, and the loop goes round until both
  pass.
- **The full run**, `--verify always`. Before anything is built, a contract
  says what the goal requires and tests are written that fail first. After
  each build, a verifier runs the product against each item, and the harness
  re-runs everything it claims before counting it.

Both are one [fascicle](https://www.npmjs.com/package/fascicle) flow, in
`src/flow.ts`. fascicle supplies the loop, the model providers, cost
accounting and trajectory logging. [checkride](https://www.npmjs.com/package/checkride)
supplies the default check.

## The parts

| Part | Kind | Writes to the build? | Job |
| --- | --- | --- | --- |
| Builder | model seat | **yes, the only one** | Makes the change: one full agentic session |
| Check | harness | no | The deterministic gate: checkride, any shell command, or none |
| Critic | model seat (default run) | no, read-only | Judges the change against the criteria |
| Contract seat | model seat (full run) | no, works in a copy | Writes at most 12 items the goal requires |
| Red-first tester | model seat (full run) | no, works in a copy | Writes one test per item |
| Review seat | model seat (full run) | no, read-only copy | Names leads on lines the change added |
| Verifier | model seat (full run) | no, works in a copy | Runs the build against each item and records the command |
| Tally | harness | no | Decides the status from what the harness saw |

"Fresh" is literal. Every seat call is a new session with no memory of the
last one. What carries between rounds is the workspace on disk and a short,
explicit message the harness writes.

## The builder/critic loop

![The builder/critic loop](./diagrams/builder-critic-loop.svg)

1. **Builder.** It gets the task, the acceptance criteria, the critic's last
   feedback and, if the last check failed, what the check said (capped at
   6,000 characters). By default it's a Claude Code session; it can also be
   a local model on Ollama or LM Studio, or a model on OpenRouter, driving
   volley's own file and shell tools.
2. **Check.** `--check auto` finds checkride and gates on its summary. Any
   shell command works (`--check "npm test"`), or `--check none`.
3. **Critic.** It can read and search the build root and nothing else. It is
   told which files changed, and returns `{ verdict, feedback, unmet_criteria }`
   against a schema. The harness, not the critic, writes `feedback.md` and
   `verdict`.
4. **Decide.** Approved over a green check ends the run with exit 0.
   Otherwise the feedback goes to a fresh builder.

The critic is a system prompt you can swap: `reviewer` (the default),
`optimizer`, `researcher`, or a file of your own. `--critic none` drops it,
which makes the run a plain retry on the check's output. That plain run is
the baseline the full run is measured against, so it stays unchanged.

## The full run

![The full run](./diagrams/full-run-flowchart.svg)

So, to the question "does it make tests first, and plan?": the full run
writes tests first, one per contract item, and keeps only the ones that fail
before the build. It doesn't make a plan. How to build is left to the
builder's own session; volley's opinions are about who checks the work and
what counts as evidence.

### Once, before any build

1. **Preflight.** Config, model endpoints, the sandbox and the run's state
   directory are checked before any model call. A run that can't succeed
   stops here (exit 5) and costs nothing.
2. **Seed gate.** The check runs once on the workspace as it stands. If it's
   already red, no builder can be blamed for it, so the run stops (exit 5)
   and says what failed. When making it green *is* the goal, pass
   `--seed-gate red-ok`.
3. **Contract.** A contract seat reads the goal and a throwaway copy of the
   workspace and writes at most 12 items, as scenarios (things that should
   now work) and constraints (things that must keep working). They land in
   `contract.json` and `contract.md`. Items you pass with `--items` come
   first, word for word, and the seat drafts only what they lack.
4. **Red-first tests.** A tester writes one test per item in a copy of the
   seed. The harness runs each one there and **keeps only those that fail**:
   a test that already passes before the build can't show the build did
   anything. The kept tests are locked. About a third are **hidden**: held
   in the run's state directory, never in the workspace. The visible ones are
   placed beside the project's own tests and stay when the run ends.

### Each round

1. **Build.** A fresh builder gets the goal, the contract, the visible tests
   and what was confirmed broken last round.
2. **Check.** The gate runs, held away from the state directory so it can't
   read a hidden test. A red check sends its output to the next builder.
3. **Hidden tests.** On a green gate, each hidden test runs alone in a copy
   of the build. A failure holds the run like a red check, but the next
   builder hears only the item's id and text, never the test's path, body or
   output.
4. **Review.** A read-only seat reads the goal, the contract and the diff and
   names **leads**, each tied to a line the change added. The harness drops
   any lead that isn't.
5. **Verify.** A fresh verifier with a shell, in a copy of the build, tries
   each item and the review's leads. For each item it reports `pass`, `fail`,
   `cannot_verify` or `hand_over`, with the command it ran and what it saw.
6. **Reproduce.** The harness re-runs every recorded command in clean copies
   before it counts anything. See below.
7. **Tally and guard.** The harness counts what it confirmed. A run stops on a
   green gate, passed hidden tests and no confirmed failure; or on the round
   cap, the cost cap, a refused gate edit, or a test conflict.

Rounds default to three. From the second round, the harness first re-runs
every earlier pass (a regression check, no model call), and the verifier is
handed only what's still open and the diff since its last look. Under
`--worktree`, a run stuck on the same failure restarts once from the seed
with the locked tests and a fresh builder.

### How a claim becomes evidence

![How a verifier's claim becomes evidence](./diagrams/verify-evidence.svg)

The verifier is a model, so its word isn't counted on its own:

- A **pass** counts only if its command passes on a clean copy of the build
  **and fails on the seed**, the run's baseline commit. A command that passes
  on the seed too never touched the build (say, a `node -e` that re-implements
  the function inline), so its item stays at `cannot_verify`.
- A **fail** is re-run on a clean copy. If it fails again, it's a confirmed
  failure and goes to the next builder with the command and its output. If it
  doesn't, it's refuted, logged in `refuted.json`, and never run again.
- **cannot_verify** stands, unless the command is exactly the run's gate, in
  which case the item takes the gate's own result from that round.
- **hand_over** is for a command the verifier's sandbox can't start, such as
  a browser. The harness runs it on the build and on the seed. It can become a
  pass, never a fail.

### Things the harness watches without sending work back

- **Standing tests.** If the build changed a test the seed already had, the
  harness re-runs the gate with the seed's version put back. Red there means
  the build may have weakened a test to get green. It's reported, not refused:
  sometimes the goal really does change a test.
- **Leads the verifier didn't confirm** go to `lead_ledger.json`.
- **Dependency manifests** the build changed (`package.json`, a lockfile and
  the like) are named.

### How it ends

The harness tallies the run with no model call:

| Status | Exit | Meaning |
| --- | --- | --- |
| `satisfied` | 0 | Every item's pass was reproduced by the harness |
| `satisfied_unverified` | 0 | The same, with some items at `cannot_verify` |
| `not_converged` | 2 | The rounds ran out on failures that kept changing |
| `needs_person` | 9 | A test conflicts with the goal, two items contradict, or the same failure came back |

Every full run also lists its **reasons to look**, from a fixed set of five
(`standing_test`, `review_lead`, `cannot_verify`, `contract_changed`,
`dependency_manifest`), each with where to look. None of them changes the
status or the exit code. Whether to stop for one is the caller's choice, per
task.

## What a run leaves behind

Everything volley knows about a run lives outside the workspace, at
`~/.local/state/volley/<run id>/` by default (`--state-dir` moves it):

```text
<run id>/
  config.json, config.sig    the resolved config and this machine's signature
  summary.json               status, usage, cost, the verdict
  trajectory.jsonl           every event, replayable
  contract.md, verdict.md    the full run's contract and verdict
  evidence/                  each item's commands and what they showed
  refuted.json               commands the harness couldn't reproduce
  lead_ledger.json           review leads that didn't send work back
  iterations/NNN/            each round: feedback, check output, changes.patch
```

In the workspace you get the build, plus any visible tests the tester wrote,
listed by path as `tester_files` so you can tell them from the builder's work.

## Other ways in

- `volley critique` reviews a change already made, with the critic alone.
- `volley verify` runs the contract and the verifier once on a build already
  made.
- `volley resume <run id>` continues an interrupted run with its feedback and
  totals.
- `volley matrix` sweeps builder and critic models over the same task.
- `volley acp` serves volley to an editor such as Zed, asking before each
  edit and command.
- `volley run --protocol runciter.run/1` runs as a stage inside runciter
  ([volley and runciter](./runciter.md)).
- The package exports the same run as a library, for a harness that embeds it.
