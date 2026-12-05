# volley

<!--
Agent draft, 2026-11-02, from the README, the CHANGELOG, research/ and .plumbbob/builds/. The
owner hasn't confirmed any of it yet: keep, change or cut each item, then delete this comment.
Run `npx @robmclarty/keyframes check` after each edit.
-->

## Intent

volley is a build step that turns a goal into code and an evidence-backed verdict. A builder, an
agent with autonomy over a workspace, makes the change. Other seats, each fresh and unable to
change the build, say what the goal requires, write tests that fail first, and run the product
against each item, recording the command and what they saw. The harness, not a seat, tallies
the verdict, so a "satisfied" is usable without a person reviewing the diff. The verdict also
lists any reason a person might want to look, and the caller decides whether to stop for one.

It's a personal harness, not yet meant for broad use, and whether the full run beats a plain
retry is still being measured; the builder/critic loop stays available meanwhile. It stands on
fascicle for the loop and checkride for the check. It's opinionated about role separation and
evidence. Planning stays inside the builder's own autonomy, with one exception a run opts into:
for a small builder, a larger model's seat may lay the work out before the builder starts
(D16 (larger-model-lays-out-the-work)).

The aim is to be as autonomous as is reasonable. A person's attention goes to goals, designs
and the few changes that matter most, and volley fills in the rest. Each task sets how closely
a person follows it: run on for volume, or stop where accuracy matters.

## Principles

- **P1 (fail-before-spend)**: A run that can't succeed stops at config or preflight, before any
  model call costs money.
  - because: a run is a loop of complete agentic sessions, so it spends faster than anything
    driven by hand.
- **P2 (report-not-refuse)**: When volley can't tell good from bad, it reports what it saw instead
  of refusing it. The operator can opt into refusing a gate edit, but not a degraded verdict.
  - because: a gate edit or a degraded verdict makes a result prove less, not wrong.
- **P3 (partial-is-data)**: A partial result is recorded and carried on, not treated as a failure.
  - because: a run shouldn't die after the builder did good work.
- **P4 (no-model-preference)**: No seat is tied to a model: any seat runs on any provider volley
  supports.
  - because: a seat's model is chosen by the outcome it gets, not by preference.
- **P5 (attention-is-scarce)**: volley asks a person to look only for a fact the harness saw
  or a finding with a file and line, from a short fixed list.
  - because: a signal that fires on most runs gets ignored.

## Map

- **M1 (cli)**: The ways in: the `volley` CLI and its subcommands, `volley acp` for editors,
  `volley run --protocol runciter.run/1` for a host that speaks runciter's run protocol, config
  resolution, exit codes, the `--dry-run` preflight, live progress on stderr, and the public API
  a parent harness embeds.
  - paths: src/cli.ts, src/acp.ts, src/acp_progress.ts, src/acp_tools.ts, src/config.ts,
    src/exit_codes.ts, src/matrix.ts, src/preflight.ts, src/protocol/, src/render/, src/index.ts,
    src/types.ts
- **M2 (loop)**: One run as a fascicle flow: its topology, the step bodies, the stopping rule,
  cost accounting, each iteration's archive and the run summary, and the flow drawn as a diagram.
  - paths: src/flow.ts, src/phases.ts, src/orchestrator.ts, src/loop_state.ts, src/iteration.ts,
    src/summary.ts, src/cost.ts, src/diagram.ts
- **M3 (builder)**: The builder's session each iteration: Claude Code, or a model driving volley's
  tools, with its presets, history trim and step countdown, and the measure of what it changed.
  - paths: src/builder.ts, src/builder/, src/changes.ts
- **M4 (check)**: The deterministic gate: checkride's structured runner, any shell command, or
  none. And the hidden holdout, which scores a build and gates nothing.
  - paths: src/check/, src/holdout.ts
- **M5 (critic)**: The read-only critic: its presets, prompt composition, tools and
  schema-validated verdict.
  - paths: src/critic/
- **M6 (workspace)**: Where a run's effects land and what a seat can touch: run state, path
  confinement and the shared read tools, per-run git worktrees, the Docker sandbox and its host
  half, which configs a resume trusts, and Claude seat permissions.
  - paths: src/workspace.ts, src/workspace_tools.ts, src/worktree.ts, src/sandbox.ts,
    src/containment.ts, src/trust.ts, src/claude_cli_permissions.ts, src/landlock.ts,
    src/landlock_launch.py, src/seatbelt.ts, src/hidden_host.ts
- **M7 (engine)**: The one seam to fascicle's engine, where provider knowledge stays, and the
  best-effort Ollama pre-load.
  - paths: src/engine.ts, src/prewarm.ts
- **M8 (verify)**: The evidence-backed verdict: the contract, the verifier, the review seat, the
  harness's tally, and the throwaway build copy every seat that runs the builder's code works in.
  - paths: src/build_copy.ts, src/contract/schema.ts, src/contract/index.ts, src/contract/run.ts,
    src/contract/prompt.ts, src/verifier/schema.ts, src/verifier/reproduce.ts,
    src/verifier/index.ts, src/verifier/run.ts, src/verifier/prompt.ts, src/verifier/tools.ts,
    src/verdict.ts, src/hidden_tests.ts, src/use_ledger.ts, src/review/run.ts,
    src/review/prompt.ts, src/review/presets/review.md, src/review/schema.ts, src/ledger.ts

## Constraints

- **C1 (only-the-builder-changes-the-build)**: Only the builder changes the build. The contract,
  tester, verifier and review seats work in throwaway copies or on files the harness owns. The
  critic only reads, and the harness writes its `feedback.md` and `verdict`.
  - because: a seat that changes what it judges is judging its own work.
  - held-by: file:test/unit/claude_cli_permissions.test.ts#"disallows every write and Bash",
    file:test/unit/critic_tools.test.ts#"exposes exactly the three read-only tools",
    file:test/integration/red_first.test.ts#"holds a tool-loop seat's writes to new test and fixture files in the copy",
    file:test/unit/lean_seats.test.ts#"holds no write tool and no Bash, and keeps its deny list"
- **C2 (contained-builder)**: A builder other than `claude_cli`, and any seat off `claude_cli`
  that runs builder-written code (a tester or a verifier), runs only inside the sandbox, unless
  the operator opts out with `--allow-unsandboxed-builder`. The all-Claude path never needs
  Docker.
  - because: a local builder runs a real shell, the harness runs what a tester writes, and a
    verifier runs what the builder wrote.
  - held-by: file:test/unit/config.test.ts#"refuses a local builder with no opt-out",
    file:test/integration/red_first.test.ts#"refuses a local red-first tester uncontained and not opted out",
    file:test/unit/preflight.test.ts#"skips the containment checks even when the probes would fail"
- **C3 (no-keys-in-children)**: No process volley starts can read a seat's key,
  `OPENROUTER_API_KEY` or `ANTHROPIC_API_KEY`.
  - because: the check runs tests the builder wrote.
  - held-by: file:rules/spawn-sets-env.yml#"id: spawn-sets-env",
    file:test/integration/checkride_gate.test.ts#"runs checkride with the environment it is handed"
- **C4 (baseline-arm-stays)**: A plain single-builder run with no other seat stays available and
  unchanged while the experiment runs.
  - because: it is the control arm the full run is measured against, and a change to it skews
    the comparison.
  - held-by: file:test/integration/local_builder.test.ts#"leaves the claude_cli builder arm byte-for-byte unchanged"
- **C5 (machine-stdout)**: stdout carries machine output only, `--json` or the ACP protocol.
  Human progress goes to stderr.
  - held-by: review,
    file:test/integration/acp_cli.test.ts#"exactly one JSON-RPC response on stdout"
- **C6 (stable-exit-codes)**: Each exit code keeps the meaning the README's table gives it.
  - held-by: file:test/unit/exit_codes.test.ts#"maps run statuses to exit codes"
- **C7 (pricing-in-fascicle)**: All pricing knowledge lives in fascicle. volley holds no price
  tables or token math.
  - held-by: file:rules/no-pricing-constants.yml#"id: no-pricing-constants"
- **C8 (one-engine-seam)**: Only `src/engine.ts` creates fascicle's engine. Every other module is
  handed one.
  - because: it keeps the engine mockable in tests and provider knowledge in one place.
  - held-by: file:rules/create-engine-only-in-engine.yml#"id: create-engine-only-in-engine"
- **C9 (flow-owns-iteration)**: Iteration belongs to the flow's fascicle `loop`, with no
  hand-written loops in `src/flow.ts`, `src/phases.ts` or `src/orchestrator.ts`.
  - held-by: file:rules/flow-no-loops.yml#"id: flow-no-loops"
- **C10 (house-style)**: No classes or `this`, named exports only, explicit `.js` import
  extensions, and no reaching past a sibling module's index.
  - held-by: file:rules/no-class.yml#"id: no-class", file:rules/no-this.yml#"id: no-this",
    file:rules/no-default-export.yml#"id: no-default-export",
    file:rules/require-js-extension.yml#"id: require-js-extension",
    file:rules/no-deep-sibling-import.yml#"id: no-deep-sibling-import"
- **C11 (exact-pins)**: Dependencies are pinned exactly, at versions past pnpm's 48-hour
  release-age window. fascicle, checkride and keyframes are exempt.
  - held-by: file:.npmrc#"save-exact=true", file:pnpm-workspace.yaml#"minimumReleaseAgeExclude"
- **C12 (hidden-holdout)**: Nothing of a `--holdout` reaches a seat: not its command, its files,
  its output or its score. It scores a build and never changes a run's status or exit code. A
  run's own hidden tests do gate the verdict, and of them the builder learns only which item
  failed.
  - because: a seat that can see a hidden check can build to it, and it stops measuring.
  - held-by: file:test/integration/hidden_tests.test.ts#"reaches no seat across a run: the next builder hears only a failed item's id and text",
    file:test/integration/holdout.test.ts#"reaches no seat across a run whose first build is sent back",
    file:test/integration/holdout.test.ts#"throws away what it writes, so its files reach no seat",
    file:test/integration/holdout.test.ts#"leaves the status, the exit code and every model call as they are without it"

## Scenarios

- **S1 (converge)**: A builder makes the change, the check passes, the critic approves, and the run
  exits 0.
  - held-by: file:test/integration/happy_path.test.ts#"critic approves -> success"
- **S2 (sent-back)**: The critic sends the work back, and its feedback reaches the next builder's
  prompt, along with a failed check's output.
  - held-by: file:test/integration/happy_path.test.ts#"feeds critic feedback into the next builder prompt",
    file:test/integration/checkride_gate.test.ts#"critic sees the raw slot"
- **S3 (cost-cap)**: With `--max-cost-usd` set, a run that crosses the cap stops with exit 7, and
  the iteration it was in stays intact.
  - held-by: file:test/integration/budget_and_cap.test.ts#"builder crossing the cap skips check and critic",
    file:test/integration/budget_and_cap.test.ts#"stops the loop with the iteration intact"
- **S4 (local-builder)**: A local model on Ollama builds through volley's own tools, and work cut
  off at its step cap still goes to check and critic.
  - held-by: file:test/integration/local_builder.test.ts#"treats a max_steps cutoff as data"
- **S5 (resume)**: An interrupted run resumes with its feedback and totals carried over.
  - held-by: file:test/integration/resume.test.ts#"continues after an interrupted iteration with feedback and totals carried"
- **S6 (zed)**: In Zed, `volley acp` runs each prompt as a fresh run, asks before each edit and
  command, and ends the turn with the summary.
  - held-by: file:test/integration/acp_turn.test.ts#"lands the allowed edit"
- **S7 (critique)**: `volley critique` reviews a change already made, asking only the critic.
  - held-by: file:test/integration/critique_cli.test.ts#"with only the critic asked"
- **S8 (worktree)**: Under `--worktree`, the builder runs in a per-run worktree that's torn down
  when the run ends.
  - held-by: file:test/integration/worktree.test.ts#"wraps the builder loop in a per-run worktree and tears it down after"

## Decisions

- **D1 (two-substrates)**: Build on fascicle (the loop, providers, cost and trajectories) and
  checkride (the check), pinned to the versions volley is tested against.
  - because: volley's own opinion is role separation, and the rest belongs to its substrates.
- **D2 (fresh-context)**: Every builder and critic call is a fresh session. Only the workspace,
  the critic's feedback and a failed check's output carry between iterations.
  - because: it makes each iteration independently reproducible and debuggable.
- **D3 (pluggable-critic)**: The critic is a system prompt: `reviewer` (the default),
  `optimizer`, `researcher`, or a path to your own.
  - because: same harness, different objective function.
- **D4 (harness-writes-verdict)**: The critic returns a schema-validated
  `{ verdict, feedback, unmet_criteria }`, and the harness writes `feedback.md` and `verdict`
  from it.
  - because: then the critic can't get them wrong.
- **D5 (gate-edits-reported)**: A builder's edit to the gate (tests, fixtures, check config) is
  reported by default, and refused only under `--fail-on-gate-edit`, with exit 8.
  - because: plenty of tasks are about the tests, and a gate edit makes a green check prove less,
    not wrong.
- **D6 (cap-between-phases)**: The loop guard checks the cost cap after each phase. No session is
  killed mid-flight for cost.
  - because: a builder killed mid-edit leaves the workspace undefined.
- **D7 (checkride-auto)**: `--check auto` finds checkride and gates on its summary. Any shell
  command, or `none`, works too.
  - because: checkride's raw per-tool output goes straight to the critic.
- **D8 (local-tool-loop)**: A local builder gets volley's own tools and one bounded tool loop per
  iteration, making one change or command per turn by default.
  - because: a local model brings no tools, and some model and runtime pairs return parallel
    calls badly.
- **D9 (critic-ladder)**: A critic on any provider but `claude_cli` retries once after a stream
  death, then judges without tools, and that verdict is marked degraded.
  - because: a fragile local critic was killing runs after the builder had done good work.
- **D10 (state-dir)**: `--state-dir` keeps each run at `<root>/<run_id>/`, outside the workspace.
  Without it, the CLI and `volley acp` default to the XDG state root. Only an embedder that
  passes `state_dir: null` keeps `<workspace>/.volley/`.
  - because: a per-run directory never needs rotating, and under acp nothing of volley's should
    appear in the repo.
- **D11 (acp-asks)**: Under `volley acp`, uncontained and not opted out, every builder command and
  every check asks first. A `claude_cli` builder is refused there.
  - because: volley's own tools never ask, and the Claude CLI's permissions bypass Zed's prompts.
- **D12 (v0-no-promises)**: While volley is v0.x, flags, the config shape and `--json` output
  change without notice.
  - because: it's a personal research harness, not a product.
- **D13 (caller-sets-the-threshold)**: volley lists its reasons to look on every full run and
  never stops a run or changes its status for one. The caller chooses per task whether to stop
  or run on.
  - because: only the caller knows whether the work wants volume or accuracy.
- **D14 (lessons-to-the-project)**: A lesson from a run belongs to the project. volley proposes
  it as an item and a person files it. volley never writes a project's `keyframes.md` or
  `AGENTS.md`.
  - because: an unfiled lesson is learned again, and a rule no person approved is one seat
    steering the next.
- **D15 (kept-tests-are-work)**: A test the tester wrote and the harness kept is part of the
  work. It is written beside the project's own tests, in their form, it stays in the workspace
  when the run ends, and the run's summary lists it by path. A hidden test is never left there
  and never listed.
  - because: removing it would remove the tests the build was made to pass, and a caller that
    commits the workspace has to tell the tester's files from the build's.

- **D16 (larger-model-lays-out-the-work)**: A run may seat a larger model in front of a
  smaller builder (`--spec`, `--steps`), to turn what the caller asked into a brief and into
  steps done one fresh session at a time, with a ledger the harness keeps. The caller's own
  words still reach the builder whole, and where the brief differs the goal wins. Off by
  default.
  - because: on a shinbun task a qwen3.8 27B builder alone built the wrong fix in 232 minutes
    (3 of 7 held-out tests), with a brief the right one in 117, and with steps in 13, while a
    frontier builder passed the same task bare.

- **D17 (host-builder-held)**: On a macOS host a full run's builder off `claude_cli` runs its
  shell under Seatbelt: nothing beneath the state root or a sealed root is read, and nothing
  is written outside the build root, scratch space and the tool caches. So a local builder can
  sit beside `claude_cli` seats, which run only on the host.
  - because: the first such run unheld ran commands 43 times in another checkout that held a
    finished fix.

## Taste

- **T1 (snake-case)**: snake_case for values, functions and file names, PascalCase for types.
- **T2 (errors-say-next)**: An error names what to check or what to try, such as the variable
  that's unset.
- **T3 (why-comments)**: Each module opens with a doc comment that says why it exists, citing the
  run or issue that showed the need.
- **T4 (truthful-docs)**: The README says what's true today, limits included. The CHANGELOG says
  what changed and why, in full sentences.

## Questions

- **Q1 (bare-mode)**: Once `claude -p` defaults to `--bare`, how do subscription seats keep
  authenticating? Tracked as volley#9, and waiting on fascicle.

## Ideas

From `research/agent-native-upgrades.md`, none built yet:

- **I3 (instructions-are-gate)**: Count agent-instruction files, such as `AGENTS.md`, as gate
  files.
- **I4 (loop-breaker)**: A loop breaker for local builders.
- **I5 (atomic-writes)**: Atomic `.volley/` writes, so a crash can't tear a summary that
  `volley resume` reads back.
