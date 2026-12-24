# volley and runciter

runciter schedules tasks through pipelines of agents. volley fits into a
runciter pipeline as a **build stage**: runciter owns the task, the worktree,
the retries and the decision to merge, and volley turns one task into a change
and a verdict. They talk over `runciter.run/1`, the run-child protocol that
runciter's spec defines, so neither needs an adapter for the other.

![volley as a runciter run child](./diagrams/runciter-protocol.svg)

## Wiring it up

Name volley's command in a runciter agent file. runciter's `process` runner
starts it like any child that speaks the protocol:

```markdown
---
label: Volley
runner: process
command: [volley, run, --protocol, runciter.run/1, --verify, always, --builder-model, sonnet]
---
You are the build stage. Make the change the task asks for, and leave the tests green.
```

Only the `--protocol` flag turns protocol mode on. Every other flag in the
argv (the seats, `--max-iterations`, `--critic`, `--config`) applies as it
does on the command line. Use runciter 0.5.1 or later; older versions reject
the `needs_person`, `seed_red` and `attention` words volley sends.

## The exchange

**stdin: one `RunInput`.**

| From the RunInput | Becomes |
| --- | --- |
| Optional `agent.pre_prompt`, then `agent.prompt`, then `context.md` | The prompt, each part trimmed and a blank part left out, joined by a blank line. On a retry `context.md` carries the feedback on the last attempt. The builder gets it first on every round, before the criteria, the critic's feedback and the check's output. Under `--verify always`, the contract, review, verifier and prober seats get it as part of the goal, and so do the pinner (`--lean --pin`, or `--lean` with a constraint in the criteria), the spec seat (`--lean --spec`) and the seat that lays out a defect's fix in steps (`--steps`); the tester does not. The critic reads the criteria only, so it sees neither the pre-prompt nor the body. With no `pre_prompt`, or a blank one, the prompt is what it was before. Volley passes a prompt or criteria that open with `@` on as words and reads no file for them, in the first round and on a resume. A builder's own CLI may still treat `@name` as a file of the workspace: Claude Code, the default builder, attaches a workspace file named `team` when its prompt says `@team`, and the words arrive too. |
| `task.criteria` | The criteria. Under `--verify always`, each line is also one of your contract items. |
| `workspace.path` | The workspace. |
| `workspace.base_commit` | The seed for a rebuild (below). |
| `stage.verify` | The check, read as runciter reads it, so volley converges on the gate runciter checks afterwards. A `--check` in the argv wins. |
| `budget.max_cost_usd` | The cost cap. |
| `run_dir`, `run_id` | Where volley keeps its state: `<run_dir>/volley/<run_id>/`. |

**stdout: exactly one `RunOutput`, and nothing else.**

- `status`: `passed` on success (and on `satisfied` or
  `satisfied_unverified`), else `failed` with a `fail_reason` such as
  `iterations_exhausted`, `cost_cap`, `needs_person` or `seed_red`.
- `summary`: under the full run, the verdict: a status line, one line per
  item with the command that showed it, and what kept the run from
  `satisfied`.
- `detail`: what a failure asks for, such as why the run stopped for a person.
- `attention`: the reasons to look, each `{ kind, where, fact }`. They never
  change `status`; whether a stage stops for one is runciter's rule. A passed
  run that carries any is held at an `auto` gate.
- `usage`, `data` (the run's `summary.json` whole) and `artifacts` (the
  contract, the verdict and similar, copied into `<run_dir>/artifacts/`).

**stderr: progress**, with typed `runciter.progress` lines as each phase
starts and ends, and `runciter.usage` lines with the spend so far.

**Exit code:** 0 whenever a `RunOutput` was written, whatever the run's
outcome, so its summary always reaches runciter. 1 means volley failed with
no output (runciter records a `runner_error`); 2 means bad input or a refused
flag (a `contract_violation`).

## A rebuild

When runciter sends a task back, it runs volley again in the same worktree,
which still holds the first attempt. If volley took that worktree as its seed,
every item the first attempt already met would pass on the seed too, and come
back `cannot_verify`. So when `workspace.base_commit` is set and the worktree
has moved past it, the full run takes its seed from that commit instead:

- the contract and the tests are written against a checkout of it
- a verifier's pass counts when its command fails on that commit
- the change set covers the whole task, first attempt included
- a red seed gate doesn't stop the run, since what's red may be the attempt
  this run is there to fix

A worktree still at `base_commit` with nothing changed is a first run, and
runs exactly as before.

## Who owns what

volley refuses, with exit 2 and before reading stdin, the flags that would
step on runciter: `--worktree` and `--git` (runciter owns the workspace and
its commits), `--json` (stdout is the protocol's), a positional prompt (the
`RunInput` gives it) and `--holdout` (the output goes to runciter, which could
show it to a later seat).

## Security across runs

runciter keeps its runs as siblings under one directory, so an earlier run's
hidden tests sit beside this one's. Under `--verify always`, whatever keeps
the check and the seats out of volley's state directory keeps them out of
that whole parent directory too. The workspace and the temporary directory
must not be inside it; volley refuses with exit 2 if either is.

runciter sets `RUNCITER_RUN_ID` for its runs. volley hands it on to the
builder's and the verifier's sessions, so runciter's own sweep finds anything
they leave running.

## Conformance

Use Runciter's `runciter-run conform --workspace worktree` with a disposable
repository and a fake provider. The `--workspace` option needs Runciter 0.16.0
or later. An earlier one answers it with `unknown option "--workspace"`. The
default scratch layout puts work inside the sealed runs directory and Volley
refuses it. A successful wire exchange alone says nothing about the resulting
code. Check the task branch, the host verification result and any reasons for
attention before landing it.

Use an explicit stage command for trusted projects. With `auto` and no
package check script the stage supplies no check. A second run of a check
that the builder can edit provides no independent assertions. Keep those
outside its writable tree. Local builders require confinement or the explicit
standalone opt-out, which Runciter refuses. Do not forward that flag.

volley's protocol schemas in `src/protocol/` are its own copy of runciter's,
with no dependency on runciter. `test/fixtures/runciter_run_input.json` has
every required `RunInput` field, but not `agent.pre_prompt`, `step`, `move` or
`plumbbob`. The tests that parse it, and conform, passed on a volley that
dropped `pre_prompt` as an unknown key. Runciter's own
`test/integration/conform-volley.test.ts` caught it: it runs volley and checks
that the words a person wrote reach the builder.
