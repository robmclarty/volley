# Compared with similar tools

volley isn't a coding agent. It runs coding agents, and its work is deciding
whether to believe them. So the useful comparison is with what decides "done"
in other setups. This page describes other tools by their general approach;
they change quickly, so check their own docs for what they do today.

## The short version

| | Who writes the code | Who decides it's done | Can the judge change the work? | Must a proof fail before the change? | Checks the judge can't see |
| --- | --- | --- | --- | --- | --- |
| A coding agent on its own | the agent | the agent, or you | yes, it's the same agent | no | no |
| An agent with an auto-test loop | the agent | the project's tests | the agent can edit the tests | no | no |
| An evaluator–optimizer loop | a generator model | an evaluator model | depends on the setup | no | no |
| volley, builder/critic loop | the builder | a read-only critic over a green check | no | no | an optional `--holdout` that only scores |
| volley, full run | the builder | the harness, from commands it re-ran | no | **yes** | a hidden share of the tests |

## Coding agents: Claude Code, Codex CLI, Aider and others

These are the builders. volley's default builder *is* a Claude Code session,
and a local model can take its place through volley's own tools. On their own,
these agents plan, edit, run tests and report back in one session, and the
report of success comes from the same session that did the work. Some, such
as Aider, can run your lint and test commands after each edit and feed the
failures back, which is close to volley's check.

What volley adds is everything after the agent says it's done: a judge in a
fresh session that can't edit the work, a contract written before the build,
tests that must fail first, tests the agent never sees, and a verdict the
harness tallies from commands it ran itself. If you trust a single session
and read every diff yourself, you may not need volley. It's aimed at the case
where you'd rather not read every diff.

## Autonomous agent platforms: OpenHands, SWE-agent and others

These run an agent end to end on an issue, usually in a sandboxed container,
and they're measured on benchmarks such as SWE-bench, where hidden tests the
agent never sees decide whether a fix counts. volley's hidden tests and
holdout borrow that idea and bring it into ordinary use: instead of a
benchmark's fixed hidden tests, each run writes its own, from its own
contract, and holds a share back.

The platforms give more to the agent (browsing, long-horizon task management,
a web UI). volley gives less to the agent and more to the checking around it,
and leaves the agent's own planning alone.

## The evaluator–optimizer pattern

One model generates, another evaluates and sends feedback, and the loop
repeats. volley's builder/critic loop is this pattern, with three choices
made firmly: the evaluator holds only read tools, each round starts fresh
with only the feedback carried over, and the loop stops only when a
deterministic check agrees with the evaluator.

The full run moves past the pattern. A model evaluator's judgment is still
just another model output, so in the full run no model's judgment decides the
outcome. The verifier must name a command, the harness re-runs it, and a pass
counts only if the same command failed before the build.

## Test-first code generation

Research systems such as CodeT and AlphaCodium generate tests alongside code
and use them to pick or repair solutions, mostly for self-contained
programming problems. volley's red-first tester shares the idea that tests
should come first and that generated tests need checking. Its check is a
specific one: a generated test is kept only if it fails on the untouched
repository, since a test that already passes can't show the change did
anything. volley works on real repositories with their own existing check,
not on isolated problems.

## AI code reviewers

Tools that review a pull request after it's opened play the critic's part,
after the fact. `volley critique` does the same for a change already made.
Inside a run, review is one seat among several: its findings must sit on lines
the change added, and a finding that the verifier can't turn into a failure
the harness confirms is logged, not used to block.

## volley's own family

volley is one of several tools built on the same substrate, each with its own
opinion:

- **[fascicle](https://www.npmjs.com/package/fascicle)**: the composition
  library underneath: the loop, the providers, cost accounting, trajectories.
  volley is one fascicle flow.
- **[checkride](https://www.npmjs.com/package/checkride)**: the deterministic
  check. One command, exit 0 means done, with a structured summary volley
  gates on and hands to its seats.
- **[ridgeline](https://github.com/robmclarty/ridgeline)**: a sibling that
  fixes plan, build and evaluate as three phases with strong context
  boundaries. volley makes the opposite call on planning, leaving it inside
  the builder, and makes evaluation pluggable.
- **runciter**: a scheduler that runs tasks through pipelines of agents.
  volley can be one of its build stages ([volley and runciter](./runciter.md)).
- **[plumbbob](https://www.npmjs.com/package/plumbbob)**: breaks a spec into
  build steps, each with proof lines that volley's full run can take as its
  contract items.
- **keyframes**: the intent format (scenarios, constraints, decisions) that
  volley's contract items are written in.

## When volley is the wrong tool

- **Quick, interactive edits.** A run starts several sessions; a single agent
  session is cheaper and faster when you're watching anyway.
- **No way to run the product.** The full run's evidence comes from commands.
  Work that no command can check (a design document, say) gets only the
  builder/critic loop's judgment.
- **Production use with stability needs.** volley is v0.x, a personal research
  harness, and whether its full run beats a plain retry at the same cost is
  still being measured ([Why it works this way](./why.md#what-isnt-shown-yet)).
