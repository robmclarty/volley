# Why volley works the way it does

## The problem

A coding agent can make a large change in minutes. Checking that change still
takes a person, and that's now the slow part. Worse, the agent's own "done"
can't be relied on: an agent that writes the code, writes the tests, runs them
and reports success is grading its own homework. It can pass by writing a test
that can't fail, by weakening a test that did, or by checking something next
to the change instead of the change itself.

volley's aim is to be as autonomous as is reasonable: a person's attention
goes to goals, designs and the few changes that matter most, and the rest is
filled in. That only works if a "done" from the machine means something
without a person reading the diff, and if the machine asks for a person rarely
enough that the asking is noticed.

## The ideas, and the part each one became

### Whoever judges the work can't change it

Only the builder writes to the build. The contract seat, the tester, the
reviewer and the verifier each work in a throwaway copy or only read; the
critic has no write tool and no shell at all. This is enforced by where each
seat runs and what tools it's given, not by asking it to behave. A seat that
can change what it judges is judging its own work.

### The harness writes the verdict, not a model

Seats return structured, schema-checked results. The harness turns them into
`feedback.md`, `verdict` and the final status. In the full run, the tally
uses only what the harness ran itself. A model can't get the verdict file
wrong, and it can't talk its way into a pass.

### A test has to fail before it can prove anything

The tester's tests are kept only if they fail on the untouched workspace, and
the verifier's pass counts only if its command fails on the seed too. A check
that passes before and after the build says nothing about the build. This one
rule catches a whole family of empty proofs: the test that asserts nothing,
the command that re-implements the function inline, the check of a file the
build never touched.

### Some tests stay hidden

A third of the red-first tests are held back from every seat. The builder
learns only which item a hidden test covers when it fails, never the test.
A builder that can see every check can build to the checks instead of the
goal; one that can't has to build to the goal. The separate `--holdout`
goes further: a check no seat ever hears of, which scores a build and never
changes its outcome, so a run carries a quality number that doesn't come from
the builder or its judges.

### Fresh sessions, with a short explicit handoff

Every seat call is a new session. Between rounds, only the workspace and a
short message carry over: the critic's feedback, a red check's output, the
failures the harness confirmed. That makes each round reproducible and
debuggable on its own, and keeps a session from carrying its own earlier
mistakes forward as context.

### Report, don't refuse, when the harness can't tell

A builder that edits a test, a standing test that goes red with the seed's
version put back, an item no one could verify: each is a reason the result
proves *less*, not a sign it's *wrong*. Plenty of real tasks are about the
tests. So volley reports these by default and refuses them only when you ask
(`--fail-on-gate-edit`). A partial result, such as a local builder cut off at
its step limit, still goes to the check and the verifier, since the work may
be good.

### Ask a person rarely, and specifically

A signal that fires on most runs gets ignored. volley raises a reason to look
only for something the harness saw, or a finding with a file and line, from a
fixed list of five kinds. It never stops a run for one. The caller decides
per task whether to stop or run on, because only the caller knows whether the
task wants volume or accuracy.

### Fail before spending

A run is a loop of complete agentic sessions, so it spends faster than
anything you drive by hand. Anything that would make a run fail is checked
before the first model call: config, endpoints, the sandbox, a red seed. The
cost cap is checked between phases, never mid-session, since a builder killed
mid-edit leaves the workspace in an unknown state.

### No model is favoured

Any seat can run on any provider volley supports: Claude Code, Ollama,
LM Studio or OpenRouter. A seat's model is chosen by the results it gets. This
also makes volley a test bench: the same task can be run with a local builder
and a Claude critic, or the other way round, and compared.

### Planning stays with the builder

volley doesn't split work into a plan and steps. A capable builder plans
better inside its own session, with the code in front of it, than a separate
planner does from outside. volley's opinions are only about role separation
and evidence. Its sibling [ridgeline](https://github.com/robmclarty/ridgeline)
takes the other view, with fixed plan, build and evaluate phases.

## Why it matters

If a "satisfied" from volley can be trusted, a person can hand off whole
classes of change and look only where the run says to look. The evidence is
what makes that possible: every pass names the command that showed it, the
harness ran that command itself, and it failed before the build.

The same structure is useful even when the answer is no. A `needs_person`
names the conflict. A `cannot_verify` names the item nobody could show. A
`not_converged` hands the next attempt the failures the harness confirmed,
not a model's opinion of them.

## What isn't shown yet

volley is a personal research harness, and its central bet is still being
measured:

- **The full run is opt-in** because whether it ends right more often than a
  plain retry at the same cost hasn't been shown. Each real full run is
  recorded in a ledger (`volley ledger`), where you mark it right or wrong.
- **One measured result was neutral.** On a feature task scored by a hidden
  36-case holdout, the builder/critic loop scored about the same as one plain
  Claude Code session (76.7% against 77.3% on average) and cost a little more.
  Both claimed done on builds the holdout showed incomplete. The write-up is
  in `research/loop-value-finding.md`.
- **A verdict is only as good as its contract.** The contract and the
  verifier's commands both come from models. If the contract misses what you
  meant, a `satisfied` won't catch it. Read the contract and the evidence
  before relying on a result that matters.
