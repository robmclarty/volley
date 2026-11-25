# volley

[![CI](https://github.com/robmclarty/volley/actions/workflows/ci.yml/badge.svg)](https://github.com/robmclarty/volley/actions/workflows/ci.yml)

A Converging Loop:
A CLI harness that runs a **builder/critic loop** until a task passes both a
deterministic check pipeline and a natural-language acceptance review.

volley is built on two substrates:

- [fascicle](https://www.npmjs.com/package/fascicle) — the loop primitive, the
  `claude_cli` provider (one call = one complete agentic Claude Code session),
  usage/cost accounting, trajectory logging, and cancellation.
- [checkride](https://www.npmjs.com/package/checkride) — the deterministic
  check: one command, exit 0 = done, with a stable `.check/summary.json`
  contract whose raw per-tool output is fed straight to the critic.

## Status

volley is a personal research harness. I built it to study builder/critic
loops on local models, and that is what I use it for. It is not (yet) meant
for broad use:

- **v0.x.** CLI flags, the config shape, and the `--json` output change
  without notice. Read [CHANGELOG.md](./CHANGELOG.md) before upgrading.
- **Pinned substrates.** It pins specific versions of fascicle and checkride
  and is only tested against those.
- **A local builder runs a real shell.** Read [Local builder](#local-builder)
  before pointing one at anything you care about.
- **No support commitment.** Issues and findings are welcome; open an issue
  before sending a large PR.

The design record lives in [`research/`](./research/) (specs and run
findings) and [`.plumbbob/`](./.plumbbob/) (build plans and logs).

## Set a cost cap

**Start here.** A volley run is a loop of complete agentic sessions, so it
spends faster than anything you drive by hand. With `ANTHROPIC_API_KEY` set,
every session bills the key at API rates. On a subscription, `claude_cli`
draws from your plan's usage limits — Anthropic announced a separate metered
credit for programmatic use in May 2026, then
[paused it on June 15](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan)
before it took effect. Either way, always run with `--max-cost-usd`:

```sh
volley \
  --prompt "Implement the TODO items in src/parser.ts" \
  --workspace ./my-project \
  --criteria "All TODOs resolved; existing tests still pass" \
  --max-cost-usd 10
```

The cap is enforced in the loop guard after each phase. Sessions are never
killed mid-flight for cost (a builder killed mid-edit leaves the workspace
undefined), so set the cap below your true ceiling by roughly one iteration's
expected cost. Per-run totals land in the run's `summary.json` (see
[Run artifacts](#run-artifacts)) and the final terminal summary. An [OpenRouter](#openrouter) seat's cost is the charge
OpenRouter reports for each call, so the cap trips on one as on any other.

## How it works

```
prompt ──> builder (full agentic session in your workspace)
               │
           check (checkride --json, custom command, or none)
               │
           critic (read-only session; schema-validated verdict)
               │
        approved + check green? ── no ──> feedback → next iteration
               │ yes
             done
```

- **Builder** gets the task, the acceptance criteria, and the previous
  iteration's critic feedback. When the previous iteration's check failed, it
  also gets what the check said: checkride's digest of the failing slots, else
  the start of each failing slot's raw output, else the end of a command's
  output, capped at 6,000 characters. If the previous session hit its step
  limit, the prompt says so and asks it to run the check first. In a
  checkride workspace it's asked to run `pnpm exec checkride --digest` after
  each batch of edits and to read `.check/digest.md` when that fails, one
  capped file for every failing slot, before any slot's raw output. On
  `claude_cli` it reads, writes, and edits files only inside the build root,
  runs any command through `Bash`, and runs with `--permission-mode
  acceptEdits` by default (see
  [What a Claude seat can touch](#what-a-claude-seat-can-touch)).
- **Check** is auto-detected: if the workspace uses checkride, volley runs
  `pnpm exec checkride --json --digest` and gates on the summary. Any shell
  command works too (`--check "npm test"`), or `--check none` for critic-only
  runs.
- **Critic** is read-only (it reads and searches the build root, with no write
  path at all) and
  returns a schema-validated `{ verdict, feedback, unmet_criteria }`. It is told
  which files the builder changed, so it reviews a change rather than a tree.
  The harness writes the run's `feedback.md` and `verdict`; the critic
  cannot get them wrong.

Each iteration is a fresh session — no context carries over except through the
workspace filesystem, the critic's feedback, and a failed check's output. Swap the critic to change what
the loop optimizes for: `--critic reviewer` (default), `optimizer`,
`researcher`, or a path to your own system prompt.

### No critic

`--critic none` runs the builder alone, gated by the check: a check that runs
and passes ends the run with exit 0, and a red one's output goes to the next
build, as it does with a critic. No call carries a verdict schema, and the
builder's call is the one a run with a critic makes. With `--max-iterations 1`
it's a single build; with more, it's a retry on the check's output. It's the
plain arm the full run is measured against, so it needs a check: `--check none`
is refused beside it, and so are `--tester on`, `--critic-prefilter` and
`volley critique`. The critic's seat flags are accepted and unused, and a dry
run probes no critic.

### The effort ladder

`--effort-ladder low,medium,high` runs each build one rung further up than the
last: build 1 at `low`, build 2 at `medium`, and every build from the third on
at `high`, the top rung repeating to `--max-iterations`. A build climbs only
because the one before it didn't end the run: its check failed, or the critic
sent it back. So an easy task converges on a cheap first build, and a hard one
spends more only after a cheap attempt failed. A rung here sets the call's
effort, never its model, so the seat stays the same seat on every rung (to
change model as well, see [The model and effort ladder](#the-model-and-effort-ladder));
on `claude_cli` it reaches Claude Code as `CLAUDE_CODE_EFFORT_LEVEL`. The rungs are `low`,
`medium`, `high`, `xhigh`, and `max`. `none` is refused, since on `claude_cli`
it sets nothing and leaves Claude Code at its own default, which can sit above
`low`.

The critic's effort is set apart, with `--critic-effort`, and defaults to `high`
once a ladder is set: reading a diff costs far less than writing it, and the
critic is what makes a cheap build safe. Without a ladder neither seat is sent
an effort unless `--critic-effort` names one, so a run without either flag makes
the calls it always has. Each build prints its rung as it opens
(`[iter 2] rung medium (climbed: check_failed)`), and the run's summaries record
them (see [Run artifacts](#run-artifacts)).

**The ladder is flat on Ollama and LM Studio.** Their transports drop effort, so
every rung runs the same there: volley warns when a ladder is set on such a
builder, marks each iteration `effort_ignored`, and the summary reads
`ladder_flat: true`. No effort rung means anything on a local model yet.

### The model and effort ladder

`--ladder haiku@high,sonnet@high,opus@high` climbs by model as well as effort:
build 1 on `haiku`, build 2 on `sonnet`, and every build from the third on
`opus`, each at `high`. A rung is a model, an effort, or `model@effort`. A bare
`low`, `medium`, `high`, `xhigh` or `max` is an effort, run on
`--builder-model`; anything else is a model, sent no effort, as a build with no
ladder is. So `--ladder low,high` is `--effort-ladder low,high`, and makes the
same calls. The model's text is passed through as `--builder-model`'s is, and
nothing checks it against the provider before the build that reaches it. A
`none` rung, an effort in another case (`High`, `MAX`), or an effort after the
`@` that isn't one of the five, is refused; a model with such a name is written
`High@high`.

A build climbs as on the effort ladder: one rung per build that didn't end the
run, the top rung repeating, and a resumed run picks up at the rung it had
reached. A model rung stays on the builder's provider, its URL, its tools and
its prompts; only the model and the effort change. The critic is never on the
ladder: its effort defaults to `high` with either ladder set, and its model is
`--critic-model`. Setting `--ladder` and `--effort-ladder` together is refused
before any spend, and so is a base config whose ladder names a model under
`volley matrix --builders`, since every pairing runs on the base config and
would build on the rung's model, not the one the table names; an effort-only
ladder climbs on each pairing's model there. An arm may set a ladder of its own,
models and all, and a sweep of arms alone keeps the base's
([Arms](#arms)).

Each build prints its rung as `--ladder` names it
(`[iter 2] rung sonnet@high (climbed: check_failed)`), and `--dry-run` lists each
rung's model and effort under the builder's seat. Its record names the model
the build ran on, and each iteration records the rung's model beside its
effort ([Run artifacts](#run-artifacts)). On Ollama and LM Studio an effort
does nothing, but a change of model still climbs: volley warns that the
ladder is flat only when every rung builds on one model, its own or
`--builder-model`.

### The tester seat

`--tester on` adds a third seat that runs once, before the first build: a
tester that turns the acceptance criteria into a failing test. A critic can be
argued with about prose criteria, and a test can't. The check runs once before
the tester, as a baseline. The tester reads the workspace, writes tests and
fixtures where the check will pick them up, and then the check runs again, and
must fail on what it wrote. A red check goes on to the
build, and the builder's prompt names the tester's files and shows the check's
failure. A check that passes ends the run there, with no build paid for, as
`tester_passed_early` (exit 2): a test that passes before any work is either
vacuous or proof the work is already done. Later iterations start at the build,
with the test already in place. It's off by default.

- **Its seat.** The tester takes the critic's provider, URL, and effort, and the
  critic's model unless `--tester-model` names one. Its spend is
  `tester_cost_usd`, apart from the builder's and the critic's, and the cost cap
  is checked after it: a tester that crosses the cap ends the run before the
  check and the build.
- **What it may write.** Only paths a gate pattern matches (`--gate-paths`, or
  the defaults under [What the builder changed](#what-the-builder-changed)),
  and never `package.json`, a `*.config.*` file, or anything under `.github/`,
  since a tester that could rewrite the check's configuration could make its
  own result red or green. A write anywhere else is refused, naming the path.
  It has no shell. On `claude_cli` it runs in Claude Code's default permission
  mode, allowed `Read` anywhere in the build root and one `Edit` rule per test
  and fixture pattern, with `Bash` and edits to those three kinds of file
  denied.
- **It needs a check.** `--tester on` with `--check none`, or with a `--check
  auto` that finds no checkride, is refused before anything runs, since a test
  can't go red without a check.
- **What its red proves.** The baseline check is what makes the red one mean
  something. When the baseline was green, or a checkride slot that passed in
  the baseline fails after the tester, its test is what failed:
  `tester_proof: newly_red`. When the gate was already red and nothing that
  passed then fails now, the red check proves nothing about the tester's test:
  `tester_proof: baseline_red`, and the run says so in one warning before it
  builds. A command check is one slot, so over a red baseline it always reads
  `baseline_red`. The baseline is a check, not a seat: it costs no tokens,
  nothing of it reaches a prompt, and under `volley acp` it asks before it
  runs, as every check does. A run resumed before iteration 1 finished runs
  no baseline and records no proof, with one warning: an earlier attempt may
  have written to the build root already, so a check then isn't one from
  before the tester.
- **Its test is its own.** Each file the tester wrote is hashed after it runs.
  A build that leaves one at that hash isn't reported as a gate edit there, and
  a build that changes it is, as any gate edit is. Under `--git`, a
  `volley iter 1: test` commit lands before the build's.
- **The critic reads it too.** Its prompt lists the tester's files and asks
  whether they test the criteria, and it names any gaps as `test_findings`. A
  vacuous test doesn't decide the verdict by itself: the critic checks by hand
  what the test misses.

**It's contained as a builder is.** The check runs what the tester writes, so a
tester on any provider but `claude_cli` runs only inside the
[sandbox](#local-builder), unless `--allow-unsandboxed-builder` opts out. A
`claude_cli` builder stays on the host, so with one, a local tester needs the
opt-out. A `claude_cli` tester runs under its own permission list, on the host.
Under [`volley acp`](#run-volley-from-zed) the tester's writes ask as the
builder's do, in a round of their own, and a `claude_cli` tester is refused.

### The critic prefilter

`--critic-prefilter <model[@effort]>` puts a cheaper judge in front of the
critic. After a green check (or with `--check none`), the prefilter reviews the
build first: a second seat of the critic's kind, on the critic's provider and
URL, with the critic's prompt, verdict schema, read tools and permission list,
and its own model and effort. A red check goes straight to the critic, as it
always has.

- **Its rejection** ends the iteration's review there: its feedback and unmet
  criteria are the iteration's, written to `feedback.md` and handed to the next
  build exactly as a critic's would be, and the critic isn't called. With a
  ladder, the next build climbs, and says `climbed: prefilter_rejected`.
- **Its approval** decides nothing by itself: the critic runs as it would
  without a prefilter, and its verdict decides. A prefilter never approves a
  run. A prefilter that crosses the cost cap is followed by no critic, and the
  run ends `cost_cap_reached` (exit 7), never on success.
- **Its seat.** It reads and never writes. On `claude_cli` it runs under the
  critic's allow and disallow lists; on any other provider it holds the
  critic's three read tools. Its effort is the one after the `@`, or none, and
  never the critic's, so a ladder's default critic effort of `high` doesn't
  reach it. On Ollama and LM Studio its effort does nothing, and its record
  says `effort_ignored`.
- **On a local provider** it takes the critic's degradation path: one retry
  after a stream death, then a judgement without tools, marked
  `critic_degraded` on its own record. `comparison.critic_degraded` counts it
  where its rejection stood as the iteration's verdict, and not where it
  approved, since the critic after it decided. `--dry-run` names the seat and
  its effort, and on Ollama or LM Studio runs the critic's canary again on the
  prefilter's model.
- **Its spend** is `prefilter_cost_usd`, apart from `critic_cost_usd`, in the
  run's result, its `summary.json` and its `comparison`, and in the run
  total the cost cap reads. A prefilter that fails as a provider call ends the
  run as a critic does (exit 6).
- **Its record** is `prefilter` in each iteration's `summary.json`, beside
  `critic`, with its `verdict`, or null when none ran. Where it sent the work
  back, `critic` is null. With `--holdout`, each iteration's `holdout` sits
  beside it, so each prefilter verdict can be scored against the holdout of
  that build. A resumed run keeps the prefilter it recorded, and reads the last
  iteration's record back to name the next build's climb.
- **Where it isn't.** `volley critique` refuses it, and `volley acp` doesn't
  offer it. On `claude_cli` it is a whole Claude Code session, as the critic
  is, with the same cost to start one, so what it saves is the critic's spend
  on the iterations it sends back, less its own on every green check. Under
  [`--lean-seats`](#lean-seats) it runs in the lean session, as the critic
  does, which makes that start cheaper for both.

### The hidden holdout

`--holdout <command>` scores each build with tests no seat ever sees, so a run
carries a quality number that doesn't come from the builder, the critic or the
tester. It measures, and never gates.

- **When it runs.** After every iteration that built, whatever the check and
  the critic said: a red check, a build sent back, and a build that crossed the
  cost cap are all scored. It runs after the critic, before the iteration is
  archived, and before a `--worktree` run's worktree is torn down. An iteration
  the tester ended before any build has nothing to score, and an iteration the
  run ended inside, on an error or an interrupt, isn't scored.
- **How it runs.** `sh -c <command>` in a throwaway copy of the build root
  (the worktree under `--worktree`), git state and git-ignored files
  included, with the check's environment, volley's own less the seats' keys
  (and, in a `--worktree` run whose `node_modules` is the workspace's, linked,
  `pnpm_config_verify_deps_before_run=false`, as the check gets), plus
  `VOLLEY_BUILD_ROOT`, the copy's absolute path, which is also its working
  directory. The copy is made in a private directory of its own under the
  OS's temporary directory (`volley-holdout-*`, mode 0700), away from the
  workspace, the build root and the run's state, since the holdout runs the
  builder's code; it is removed when the holdout ends, passed, failed, timed
  out or stopped. Files are cloned where the filesystem can (APFS, Btrfs, XFS) and
  copied in full where it can't, so a large build root costs a copy per
  scored iteration.
- **Links in the copy.** A link in the build root comes along only when its
  real target is inside the build root, and then as a relative link to the
  copy's own file, so what the holdout reads or writes through it stays in
  the copy. The one exception is the top-level `node_modules` link volley
  makes under `--worktree`, which still points at the workspace's install so
  the holdout has the build's dependencies. Any other link, one that leads
  outside the build root (by an absolute path or by `../`) or to nothing, is
  left out, and `holdout.log` says how many and names each with its target.
- **Its score.** Exit 0 is a pass. If the last non-empty line of its stdout
  is a JSON object with numeric `passed` and `total`, and optionally `by`, a
  map of category to `[passed, total]`, that's its score:

  ```json
  {"passed": 212, "total": 240, "by": {"errors": [40, 48], "reading": [31, 32]}}
  ```

- **It can't end a run.** One that can't start, can't have its copy made, or
  runs longer than 20 minutes, is recorded as run and failed (`ok: false`, no
  score), and the run goes on. A stop (Ctrl-C) stops it with the run.
- **It changes nothing.** Its result never changes the run's status or exit
  code. Nothing of it, not the command, its files, its output or its score, goes
  into a prompt, the critic's feedback, a tool result, the workspace, or a
  progress event. Whatever it writes lands in the copy and goes with it, so a
  cache, a results file or a test it leaves behind never shows up in the
  builder's changes, the gate-edit guard or a `--git` checkpoint. You get one
  line on stderr each time it runs, such as
  `holdout: 212/240 passed (exit 1, 3.2s); output in <path>`, unless `--json`
  silences it.
- **What's recorded.** Each iteration's `summary.json` carries `holdout`,
  `{ ran, ok, passed, total, by, duration_ms }`, or null where none ran, and its
  raw stdout and stderr are kept as `iterations/NNN/holdout.log` in the run's
  state directory. The run's `summary.json` carries
  `comparison.holdout_trajectory`, each scored iteration's result in order, and
  `comparison.holdout_final`, the last iteration's, or null when the last
  iteration wasn't scored. A resumed run keeps scoring with the command it
  recorded, and `--trust-config` names that command before it resumes.
- **Kept out of the workspace.** Every seat can read the workspace, so the
  holdout's files go elsewhere, named by a path outside it. Before any spend,
  volley refuses a holdout (exit 5) when the run's state directory is the
  workspace or the build root or is inside either, or when the command names
  an existing file or directory inside the workspace. Paths are compared as
  the filesystem sees them: through any link, and on macOS and Windows without
  regard to case. It reads the command as `sh` would: words split on whitespace and
  on `; & | ( ) < >`, quotes honoured, `$NAME` filled in from volley's
  environment. Each word, the value after an `=` in it, and each path that
  starts inside it (`/`, `~/`, `./`, `../`, as in code handed to `python3 -c`)
  is taken as written when absolute, else against the working directory and
  against the workspace. The workspace itself may be named, and two kinds of
  bare word aren't read as paths: the program a command runs (`test` in
  `test -f …`), and the script or task after `npm`, `pnpm`, `yarn`, `bun`,
  `deno`, `make`, `just`, `cargo` or `go` (`npm test`). So `pytest holdout`
  is refused when the workspace has a `holdout/`; write the holdout's own
  path. Reach the build through `$VOLLEY_BUILD_ROOT` or the working directory:
  a word through `$VOLLEY_BUILD_ROOT` names the build and isn't checked.
- **Checked before any spend.** A program that isn't on PATH, or a program or
  an interpreter's script (`node /path/holdout.mjs`) given by an absolute path
  that doesn't exist, is refused too (exit 5), since every iteration would
  record a failed holdout with no score. A relative script isn't judged, since
  the build may yet make it, and neither is a command with a loop, a `case`
  or a function in it.
- **Limits.** Hidden means volley never hands it to a seat. A seat with a shell,
  or the Claude CLI's own file tools, that goes looking can still read files
  elsewhere on the machine, so keep the holdout where the task gives no hint of
  it, and read the trajectory for a seat reaching for it. The path check reads
  what the command says, so it catches a holdout left in the workspace by
  mistake, not one a script reaches by a path it builds itself. Under the
  [sandbox](#local-builder) it's refused, since the holdout would sit in the
  container beside the builder's shell, and the builder can read and rewrite
  the run's state, score and all. A holdout that writes by absolute path to the
  real build root, or into the workspace's `node_modules` through the link a
  `--worktree` copy keeps, writes past the copy; under `--worktree`, the copy
  shares the worktree's git index and refs, so one that changes git state
  changes the real one. A copy left behind by a volley killed outright
  (`kill -9`) stays in the temporary directory until the OS clears it. `volley
  critique`, `volley acp` and protocol mode refuse it.

### The full run (`--verify always`)

`volley run --verify always` replaces the critic with seats that check the
build by running it, and the harness, not a seat, tallies the verdict. It is
opt-in: `--verify never`, the default, is the run described above, and
`--verify auto` is refused until there is data for what it should key on.

- **The contract.** Before anything is built, a contract seat reads the goal
  (and `--criteria`, which is optional here) and a throwaway copy of the
  workspace, and drafts at most 12 items in keyframes form. They are written
  to `contract.json` and `contract.md` in the run's state directory.
- **Red-first tests.** A tester writes one test per item in a copy of the
  seed. The harness keeps only the tests that fail there, locks the visible
  ones, and hides a share (below).
- **Each round.** A fresh builder gets the goal, the contract and the visible
  tests, then the check runs, then the hidden tests, then, on a green gate
  whose hidden tests passed, a fresh verifier with a shell in a copy of the
  build tries each item. The harness re-runs every command the verifier
  recorded in clean copies before it counts anything. A `fail` it confirms
  goes to the next builder under `CONFIRMED FAILURES`, with the command and
  what it showed. A command it refutes is logged in `refuted.json` and never
  runs again.
- **When it stops.** On a green gate, passed hidden tests and a tally that
  isn't `failed`; or on the iteration cap, the cost cap, a gate edit refused
  by `--fail-on-gate-edit`, or a test conflict.
- **How it ends.** The harness tallies the run, with no model call, into one
  of four statuses: `satisfied` (exit 0), every item's `pass` reproduced;
  `satisfied_unverified` (exit 0), the same with some items at
  `cannot_verify`, which the run reports and doesn't refuse the build for;
  `not_converged` (exit 2), the rounds ran out on failures that kept
  changing; and `needs_person` (exit 9), when a build flagged a test as
  conflicting with the goal, or two items as contradicting each other (both
  ids on the first line of `VOLLEY_TEST_CONFLICT.md`), or the same failure
  came back in the last two rounds after the restart (or with no restart to
  take, without `--worktree`). A gate edit and the cost cap end it as they end any run.
- **The seats.** `--verify-provider`, `--verify-url` and `--verify-model`
  set the contract, tester and verifier seats, each defaulting to the
  critic's value; `--contract-model`, `--tester-model` and `--verifier-model`
  override one seat. A critic preset or `--critic-prefilter` beside the flag
  is refused (exit 5), since no critic runs. Each seat's spend is in the
  summary: `contract_cost_usd`, `tester_cost_usd`, `verifier_cost_usd`.
- **Resume.** A resumed full run keeps its contract, its tests and its
  refuted commands, so neither the contract seat nor the tester runs again.
- **Where it runs.** On the host with a `claude_cli` builder only, for now
  (see the hidden tests' confinement below).

### Hidden tests under `--verify always`

The full run keeps a share of its own red-first tests hidden, and unlike the
holdout, they gate the run.

- **Which.** A third of the tests the seed check accepted, unless
  `--hidden-share <0..1>` says otherwise, rounded down, with one hidden once
  three are accepted. A seed picks them, and `tests/hidden.json` in the run's
  state directory records it with each hidden test's item, command and files
  by hash, so the same seed hides the same tests again.
- **Where.** Their files go to `tests/hidden/` in the run's state directory
  and never into the workspace. The visible ones are placed and locked as
  before.
- **When.** After each build whose check passed, each hidden test runs alone
  in a copy of the build root with its files written in, the check's
  environment and no model call. The copies sit under the state root
  (`.hidden-runs/`), not the temporary directory, and are removed after. Exit 0
  passes. A failed one holds the run as a red check would.
- **What the builder hears.** Only the failed items, each by its id and text,
  in a `HIDDEN TESTS FAILED` section of the next prompt: never a hidden test's
  path, body or output.
- **What's recorded.** Each iteration's `summary.json` carries `hidden`
  (`passed`, `total`, the failed items and each test's outcome) wherever the
  hidden tests ran, and `failures`, each confirmed failure with the part that
  raised it (`hidden_test`) and whether it was gone by then. Their output is
  `iterations/NNN/hidden.json`.
- **The builder's confinement.** A `claude_cli` builder under the full run runs
  in Claude Code's own sandbox, with the state root in its `deny_read_paths`
  and no network for its shell, so neither its shell nor its file tools can
  read the hidden tests. Its call passes no `--settings` of its own, since the
  sandbox's carries the same blocks. A `pnpm install` from a registry, or a
  toolchain under `$HOME`, won't run in that shell.
- **Refused for now (exit 5).** Inside the container, and with a builder off
  `claude_cli` on the host, the full run is refused: neither shell is held away
  from the state root yet. So is a run whose state root is inside the
  workspace, or `--hidden-share` without `--verify always`.
- **Limits.** The hidden tests run the builder's code with the reach the check
  has, outside any sandbox, as the holdout does. Code written to copy what it
  finds there to a place the next session reads would carry a hidden test to
  the builder.

### The flow

Under the hood the loop is one [fascicle](https://www.npmjs.com/package/fascicle)
composition in [`src/flow.ts`](./src/flow.ts), and fascicle's `describe.diagram`
draws it straight from the code. It shows what the sketch above leaves out: the
branch that skips verification once the builder alone crosses the cost cap, the
tester's baseline check, the [critic prefilter](#the-critic-prefilter) and the
branch that skips the critic after it, the critic's retry-then-tool-less
fallback on every provider but `claude_cli`, the
[hidden holdout](#the-hidden-holdout) that scores each build, the
[hidden tests](#hidden-tests-under---verify-always) that run after a green gate,
and the guard that decides when the loop stops.

<!-- flow diagram: pnpm diagram -->
```text
volley                                            loop: one round per iteration, up to max_iterations
├─ iteration                                      sequence
│  ├─ test                                        branch: does the tester open this iteration? (--tester on, the run's first)
│  │  ├─ then  sequence
│  │  │  ├─ baseline                              open the iteration, then the check once before the tester writes anything (no model call)
│  │  │  ├─ write_test                            run the tester, record what it wrote
│  │  │  │  └─ tester                             model call writing a failing test under the test and fixture gate paths
│  │  │  └─ red                                   branch: did the tester alone cross the cost cap?
│  │  │     ├─ then  skip_red                     record the check as skipped and build nothing
│  │  │     └─ else  red_check                    the check, which must fail on the tester's test, read against the baseline
│  │  └─ else  no_test                            no tester this iteration
│  ├─ work                                        branch: did the test phase end the run: a green check, or the cost cap?
│  │  ├─ then  hold                               build nothing, and leave the run to the guard
│  │  └─ else  sequence
│  │     ├─ build                                 open the iteration unless the tester did, run the builder, measure the change
│  │     │  └─ builder                            model call: one agentic session in the build root
│  │     └─ verify                                branch: did the build alone cross the cost cap, or flag a test conflict?
│  │        ├─ then  skip_verify                  record the check as skipped and call no critic
│  │        └─ else  sequence
│  │           ├─ check                           the deterministic gate: checkride, a command, or none
│  │           ├─ screen                          branch: did the check pass, with --critic-prefilter set?
│  │           │  ├─ then  prescreen              the prefilter's verdict, on the critic's seat: a rejection goes to the next build, an approval to the critic
│  │           │  │  └─ prefilter                 fallback: judge without tools if a prefilter on any provider but claude_cli keeps dying or runs out of steps
│  │           │  │     ├─ retry                  one more try after a stream death, on any provider but claude_cli
│  │           │  │     │  └─ prefilter_tools     model call with read-only workspace tools
│  │           │  │     └─ pipe                   mark the verdict degraded
│  │           │  │        └─ prefilter_toolless  model call judging from the check output and a file list
│  │           │  └─ else  no_prefilter           no prefilter this iteration
│  │           └─ judge                           branch: did the prefilter send the work back, or cross the cost cap?
│  │              ├─ then  skip_critic            call no critic: a prefilter never approves a run by itself
│  │              └─ else  critique               the read-only critic's verdict and feedback
│  │                 └─ critic                    fallback: judge without tools if a critic on any provider but claude_cli keeps dying or runs out of steps
│  │                    ├─ retry                  one more try after a stream death, on any provider but claude_cli
│  │                    │  └─ critic_tools        model call with read-only workspace tools
│  │                    └─ pipe                   mark the verdict degraded
│  │                       └─ critic_toolless     model call judging from the check output and a file list
│  ├─ hide                                        branch: did this iteration build to a green gate, with hidden tests kept?
│  │  ├─ then  hidden                             run the hidden tests in copies of the build root; a seat hears only a failed item
│  │  └─ else  no_hidden                          no hidden test due this iteration
│  ├─ score                                       branch: did this iteration build, with --holdout set?
│  │  ├─ then  holdout                            run the hidden holdout in a copy of the build root and archive its output; no seat sees either
│  │  └─ else  no_holdout                         nothing to score this iteration
│  └─ record                                      archive the iteration and rewrite the run summary
└─ guard  gate                                    stop on approval over a green check and passed hidden tests, the cost cap, a gate edit, a test conflict, or a green check before any build
```

`pnpm diagram` prints the same tree from a checkout. A test holds this copy and
the one in the `src/flow.ts` header to what the code builds, so neither drifts.

## Install

Requires Node ≥ 24 and pnpm. The default seats run on the
[Claude Code CLI](https://docs.anthropic.com/en/docs/claude-code), installed and
authenticated; seats on [OpenRouter](#openrouter) or a
[local model server](#local-critic) don't need it.

From a checkout:

```sh
git clone https://github.com/robmclarty/volley.git && cd volley
pnpm install && pnpm build
pnpm link --global   # puts `volley` on your PATH
```

Or from npm, where the package is scoped (the bare `volley` name belongs to an
unrelated project); the binary is still `volley`:

```sh
pnpm add -g @robmclarty/volley
```

### What a Claude seat can touch

A `claude_cli` seat runs in the build root (the worktree under `--worktree`).
Its file tools stay there: the builder's allowlist names only `Read(/**)` and
`Edit(/**)`, rules anchored at that directory (an `Edit` rule covers the Write
tool too), and both seats run with Claude Code's
`blockWritesOutsideWorkingDirectories` and
`blockReadsOutsideWorkingDirectories` settings on, which refuse file tools
outside it in every permission mode, `bypassPermissions` included. The write
block needs Claude Code 2.1.314 and the read block 2.1.257; `--dry-run` names
the version and warns when it is older. `Bash` is not confined: a builder's
commands can reach anything you can.

### Lean seats

A `claude_cli` seat's session starts with far more than its job needs. On a
no-op prompt, today's critic writes about 18,000 tokens to the prompt cache
before it does anything. Most of that is definitions of tools it never calls
(subagents, skills, scheduling, web search, messaging), plus Claude Code's own
system prompt. `--lean-seats` (`lean_seats`) runs the critic, the tester and
the [prefilter](#the-critic-prefilter) in a smaller session. It adds three
things to each seat's argv:

- `--tools` with the seat's exact list: `Read,Grep,Glob` for the critic and
  the prefilter, plus `Edit,Write` for the tester. The critic and the
  prefilter still hold no write tool and no shell, and no seat gets `Bash`.
- `--strict-mcp-config --mcp-config '{"mcpServers":{}}'`, so no MCP server joins
  the session, the claude.ai connectors on your login included.
- `--system-prompt` in place of `--append-system-prompt`: volley's seat prompt
  becomes the whole system prompt.

Everything else stays as it was: the seat's allow rules, its deny list, the
`--settings` blocks, `--json-schema` and `--setting-sources project,local`, so
the workspace's `CLAUDE.md` still reaches it. The builder's session is never
changed.

Measured on Claude Code 2.1.316 with sonnet, against the argv volley builds, a
lean critic's no-op session wrote 4,191 cache tokens where today's wrote 18,227
(77% fewer). A lean tester's wrote 4,344 where today's wrote 18,376 (76%
fewer). The saving is about 14,000 tokens a session whatever the prompt, so on
a real review it is a smaller share: about half to two thirds of a 21,000 to
29,000 token session. It wasn't measured on opus. A lean prefilter's argv is
the lean critic's on the prefilter's own model, and wasn't measured on its
own; the hand-built lean critic argv wrote 4,185 on haiku. The full record is
in `research/lean-seats-measurement.md`.

What a lean seat gives up:

- **Claude Code's own system prompt**: its general guidance on working in a
  codebase and using its tools. The seat still sees the working directory
  and its environment, and it still answers the schema. Whether reviews or
  tests get worse without that guidance hasn't been measured yet. It is off
  by default for that reason.
- **The tools it never used**: subagents (`Task`), skills, web fetch and web
  search, and the rest.

Only a `claude_cli` seat has this session. The tester and the prefilter run
on the critic's provider, so with the critic on `ollama`, `lmstudio` or
`openrouter` the flag would change nothing. A run asking for it there is
refused before any model call, rather than recorded as lean when it wasn't.
`--dry-run` names the seats that will run lean. A lean run that is interrupted
resumes lean. `volley critique --lean-seats`
runs its critic in the same session, which makes a critique the cheapest way
to compare a lean critic with today's on the same changes.

### Subscription seats and bare mode

Under `VOLLEY_AUTH_MODE` `auto` (the default) or `oauth`, a `claude_cli` seat
runs on the Claude CLI's own login, your subscription. Claude Code says `--bare`
will become the default for `claude -p` in a future release, and a bare run
never reads that login. Once that release ships, these seats stop
authenticating until fascicle passes the opt-out (tracked as
[volley#9](https://github.com/robmclarty/volley/issues/9)), and volley's error
says what to do. `VOLLEY_AUTH_MODE=api_key` with `ANTHROPIC_API_KEY` works
either way, billed at API rates.

## Usage

```
volley [options]
volley --config <path>
volley resume <run-id>
volley matrix --builders <models> --critics <models> --config <path>
volley critique --criteria <criteria> [--baseline <rev>] [options]
volley verify --prompt <goal> (--baseline <rev> | --contract <file>) [options]
volley acp --builder-provider <name> --builder-model <model> \
  --critic-provider <name> --critic-model <model> [options]
volley run --protocol runciter.run/1 [options] < run-input.json
```

`volley run` is another name for `volley`, with the same options.

| Flag | Default | Description |
|---|---|---|
| `--prompt` | (required) | Task prompt. Literal string or `@path/to/file.md`. |
| `--workspace` | (required) | Workspace directory. Must exist and be writable. |
| `--criteria` | (required) | Acceptance criteria. Literal string or `@path`. |
| `--check` | `auto` | `auto` (checkride if detected, else none), `none`, or a shell command. |
| `--holdout` | none | A hidden check: a command run over a throwaway copy of the build root after every iteration that built, scored and recorded with the run, while its command, files, output and result reach no seat and never change the run's status or exit code. Its files must sit outside the workspace, and so must the run's state (see [The hidden holdout](#the-hidden-holdout)). Or `holdout` in a config file. |
| `--builder-model` | `opus` | `opus`/`sonnet`/`haiku` or a full model id. |
| `--builder-provider` | `claude_cli` | `claude_cli`, `ollama`, `lmstudio`, or `openrouter` (see [Local builder](#local-builder) and [OpenRouter](#openrouter)). |
| `--builder-url` | the provider's env var | The builder's model server base URL, for `ollama`, `lmstudio`, or `openrouter` only. Lets the builder and critic run on different machines with the same provider (see [Seats on different machines](#seats-on-different-machines)). |
| `--builder-max-steps` | `50` | Tool-loop builder step cap per iteration. Or `VOLLEY_BUILDER_MAX_STEPS`. Ignored for `claude_cli`. `--json` and `summary.json` count the sessions that hit it as `builder_max_steps_hits`. |
| `--builder-max-tool-calls` | `1` | Tool calls a tool-loop builder may make per turn, not counting reads (`read_file`, `search_files`, `list_files`); past it, fascicle runs the calls before the first one over, drops the rest, and tells the model which it dropped. Raise it for a model and runtime that return parallel calls well. Or `VOLLEY_BUILDER_MAX_TOOL_CALLS`. Ignored for `claude_cli`. |
| `--builder-max-output-tokens` | `16384` (ollama, lmstudio), the provider's (openrouter) | Output tokens a tool-loop builder may generate per turn, reasoning included (`num_predict` on Ollama). A turn cut off at it before it calls a tool costs that step, not the session. Or `VOLLEY_BUILDER_MAX_OUTPUT_TOKENS`. Ignored for `claude_cli`. |
| `--builder-trim-history` | off | Experimental. Above this estimated request size, in tokens, a tool-loop builder's turns send older tool results as one-line stubs (see [Local builder](#local-builder)). Or `VOLLEY_BUILDER_TRIM_HISTORY`. Ignored for `claude_cli`. |
| `--effort-ladder` | off | Comma-separated builder efforts from `low`, `medium`, `high`, `xhigh`, and `max`: each build runs one rung further up than the last, and the top rung repeats (see [The effort ladder](#the-effort-ladder)). Or `VOLLEY_EFFORT_LADDER`, or `effort_ladder` in a config file. Flat on `ollama` and `lmstudio`, which ignore effort. Refused with `--ladder`. |
| `--ladder` | off | Comma-separated builder rungs, each a model, an effort, or `model@effort` (`haiku@high,sonnet@high,opus@high`): each build runs one rung further up than the last, and the top rung repeats. A model rung stays on the builder's provider; an effort-only ladder is `--effort-ladder` (see [The model and effort ladder](#the-model-and-effort-ladder)). Or `VOLLEY_LADDER`, or `ladder` in a config file. Refused with `--effort-ladder`, and in a base config under `volley matrix --builders` when a rung names a model. |
| `--allow-unsandboxed-builder` | off | Permit a builder other than `claude_cli` to run without a sandbox (see [Local builder](#local-builder)). |
| `--critic-model` | `opus` | Model for the critic. |
| `--critic-provider` | `claude_cli` | `claude_cli`, `ollama`, `lmstudio`, or `openrouter` (see [Local critic](#local-critic) and [OpenRouter](#openrouter)). |
| `--critic-url` | the provider's env var | The critic's model server base URL, for `ollama`, `lmstudio`, or `openrouter` only. |
| `--critic-effort` | `high` with `--effort-ladder` or `--ladder`, else none | The critic's effort on every call, from the same five levels as a rung. Or `VOLLEY_CRITIC_EFFORT`, or `critic_effort` in a config file. Unset with no ladder, the critic is sent no effort, as before. |
| `--builder-permission-mode` | `acceptEdits` | Or `bypassPermissions` for fully trusted workspaces. |
| `--critic` | `reviewer` | `reviewer`, `optimizer`, `researcher`, a prompt file path, or `none` for no critic (see [No critic](#no-critic)). |
| `--tester` | `off` | `on` runs a tester before the first build, which writes a failing test from the criteria; needs a check (see [The tester seat](#the-tester-seat)). Or `VOLLEY_TESTER`, or `tester` in a config file. |
| `--tester-model` | the critic's | The tester's model, with `--tester on`; refused with it off. Or `VOLLEY_TESTER_MODEL`, or `tester_model` in a config file. |
| `--critic-prefilter` | off | A `model` or `model@effort` on the critic's provider that judges first after a green check, with the critic's prompt, tools and permission list: its rejection goes to the next build without calling the critic, and its approval hands the work to the critic, which decides (see [The critic prefilter](#the-critic-prefilter)). Its effort is its own, never `--critic-effort`. Or `critic_prefilter` in a config file. Refused by `volley critique`. |
| `--lean-seats` | off | Run the read-mostly `claude_cli` seats, the critic, the tester and the prefilter, in a smaller Claude Code session that holds only the tools each needs and volley's prompt as its whole system prompt; the builder is untouched (see [Lean seats](#lean-seats)). Refused when the critic isn't on `claude_cli`. `volley critique` takes it too, for its critic. Or `lean_seats` in a config file. |
| `--max-iterations` | `10` | Hard iteration cap. |
| `--max-cost-usd` | none | Hard USD ceiling. Set it. |
| `--git` | off | Commit after each phase (workspace must be a git repo). |
| `--worktree` | off | Isolate the builder run in a per-run git worktree (workspace must be a git repo). Without `--git`, a successful run's work is kept on the run branch — see [Local builder](#local-builder). |
| `--discard-worktree` | off | Throw a `--worktree` run's effects away at teardown instead of keeping them on the run branch. Requires `--worktree`. |
| `--gate-paths` | (built-in list) | Comma-separated globs naming the gate — tests, fixtures, check config. Replaces the defaults; see [What the builder changed](#what-the-builder-changed). |
| `--fail-on-gate-edit` | off | Halt the run (exit 8) if the builder edits a gate path, instead of reporting it. |
| `--sandbox-image` | `volley-sandbox:latest` | Container image for the local-builder sandbox. Or `VOLLEY_SANDBOX_IMAGE`. |
| `--state-dir` | `$XDG_STATE_HOME/volley`, else `~/.local/state/volley` | The root each run keeps its state under, at `<path>/<run id>/`, never in the workspace (see [Run artifacts](#run-artifacts)). Or `state_dir` in a config file. |
| `--run-id` | a fresh UUID | The run's id, naming its run state and its `volley/<id>` branch, so a harness that owns the id finds it in both. Letters, digits, `-`, and `_`, starting with a letter or digit. |
| `--dry-run` | off | Validate config, run `checkride doctor`, probe each tool-loop seat's model endpoint (local or OpenRouter), run the critic-seat canary (for a local critic), then exit. |
| `--config` | — | TypeScript config file (`VolleyConfig` default export). CLI flags override. |
| `--json` | off | Machine mode: one summary JSON document on stdout. |
| `--verbose` | off | Full tool inputs/outputs (truncated at 4000 chars). |
| `--quiet` | off | Phase transitions, cost lines, and the final summary only. |
| `--no-thinking` | off | Hide reasoning chunks (still recorded in the trajectory). |
| `--protocol` | off | `runciter.run/1`: read one `RunInput` on stdin, write one `RunOutput` on stdout, and exit by the protocol's codes (see [Run volley from runciter](#run-volley-from-runciter)). |

Human-readable progress goes to **stderr**; stdout carries machine output
only, so volley composes under bigger harnesses the same way it composes
checkride.

### Exit codes

| Code | Meaning |
|---|---|
| 0 | Check passed and verdict approved; under `--verify always`, `satisfied` or `satisfied_unverified`. |
| 2 | Max iterations reached without success (under `--verify always`, `not_converged`); for `volley critique`, the critic asked for changes or the check failed; for `volley verify`, the harness confirmed a failure or the check failed; with `--tester on`, the check passed on the tester's test before any build (`tester_passed_early`). |
| 3 | Builder, tester or provider error. |
| 4 | Check pipeline error (broken pipeline, not failing checks). |
| 5 | Configuration error. |
| 6 | Critic, prefilter, contract seat or verifier error (schema validation failed after repair attempts, or the seat's report was refused). |
| 7 | Cost cap reached. |
| 8 | The builder edited the gate and `--fail-on-gate-edit` was set. |
| 9 | Under `--verify always`, `needs_person`: the builder flagged a test as conflicting with the goal or two items as contradicting each other, or the same failure came back in the last two rounds with no restart left to take. The run stops for a person to rule on what it names. |
| 130 | Interrupted (SIGINT); resumable. |

Under `--protocol runciter.run/1` volley exits by the protocol's own table
instead (see [Run volley from runciter](#run-volley-from-runciter)).

### Config file

```ts
// volley.config.ts
import type { VolleyConfig } from '@robmclarty/volley';

const config: VolleyConfig = {
  prompt: '...',
  workspace: './my-project',
  criteria: '...',
  check: 'auto',
  builder_model: 'opus',
  critic_model: 'sonnet',
  critic: 'reviewer',
  max_iterations: 10,
  max_cost_usd: 20.0,
};

export default config;
```

### Resume

```sh
volley resume <run-id>                             # from any directory
volley resume <run-id> --state-dir ~/volley-runs   # a run started with --state-dir
volley resume <run-id> --workspace ./my-project    # a run an older volley kept in .volley/
```

`resume` finds the run at `<root>/<run-id>/` under `--state-dir`, else the
default root, from any directory, since the run's recorded config names its
workspace. A run an older volley started keeps its state in the workspace's
`.volley/`, and resumes there: point `--workspace` at it, or run `resume` from
inside it. A run directory with a symbolic link in it is refused, since volley
never writes one. The resumed run's first builder gets what the last completed
iteration left it, as it would have without the stop: the critic's feedback,
the check's output if it failed, and the step-limit note. The run's ladder
(`effort_ladder` or `ladder`) and its critic's effort are recorded in its
`config.json`, and its rung follows on from the builds the last iteration
recorded, so build 3 still runs at the third rung, on the third rung's model,
with no variable set.

**A resume on the host runs only a config this machine signed.** A resume runs
what the run's `config.json` says, its check command and its seats included.
So volley on the host signs each config it writes, as `config.sig`, under a
key that stays on the machine (`$XDG_CONFIG_HOME/volley/run-key`, else
`~/.config/volley/run-key`), and a resume on the host refuses a config whose
signature doesn't hold (exit 5). That covers:

- **A contained run's config.** Nothing is signed inside the sandbox, and the
  builder there can rewrite its own run's config, so resume it inside its
  container, with the same mount. Inside the container, nothing is checked.
- **Another machine's config, an older volley's, or one you edited.** Read it,
  then pass `--trust-config`, and the resume says which check and seats it's
  about to run before it runs them.

Continues from the last completed iteration with the saved feedback and cost
totals. An iteration interrupted mid-phase is discarded and re-run. A
[critique](#critique-a-fixed-change) has one round and nothing to resume.

### Matrix sweep

Finding the best builder×critic pairing means running the same task against
several model combos and comparing. `volley matrix` sweeps the cross product
serially over one fixed config instead of hand-editing model flags per run:

```sh
volley matrix \
  --config ./examples/essayist/volley.config.ts \
  --builders qwen3.6:latest \
  --critics qwen3:8b,gemma4:12b,glm-4.7-flash \
  --repeat 3
```

| Matrix flag | Description |
|---|---|
| `--config` | Base `VolleyConfig` (TS/JS): the task, workspace, providers, seat URLs, and caps held fixed. Required. |
| `--builders` | Comma-separated builder models to sweep. Required unless `--arms` is given. |
| `--critics` | Comma-separated critic models to sweep. Required unless `--arms` is given. |
| `--arms` | A JSON file of named arms, each a partial config laid over the base, swept beside or instead of `--builders` and `--critics` (see [Arms](#arms)). |
| `--shard` | `i/n`, with `i` from 1 to `n`: this process makes every nth run of the sweep, starting at the ith, so several workspace clones share one sweep (see [Arms](#arms)). |
| `--repeat` | Attempts per seat (default 1). A pass *rate* needs more than one. |
| `--workspace` | Override the base config's workspace. |
| `--json` | Machine mode: the aggregate as JSON on stdout, no table. |
| `--verbose` | Show full builder/critic streams per combo. |
| `--quiet` | Per-combo phase transitions and the final table only. |

`--builders` and `--critics` are comma-separated model lists; every combination
runs `--repeat` times (`--builder-model` × `--critic-model`), in series — the
local providers share one GPU, so parallel combos would thrash the model loader.
Each run forces `--worktree --discard-worktree` for a clean per-run reset — a
sweep wants verdicts, so each seat's effects are isolated and then thrown away,
leaving neither a branch nor a commit behind — so the **workspace must be a git
repository**. Each attempt keeps its run state under the state root like any
run, and its summary, which names that state as `run_state_dir`, is copied to
`.volley-matrix/<builder>__<critic>/run-NN/summary.json`. The whole sweep goes
to `.volley-matrix/matrix.json`, and one aggregate table goes to stderr:

```
builder         critic         pass  iters  wall    cost   salvage  flags       why
──────────────  ─────────────  ────  ─────  ──────  ─────  ───────  ──────────  ──────────────────
qwen3.6:latest  qwen3:8b       3/3   1.0    403.4s  $0.00  0%       —           —
qwen3.6:latest  gemma4:12b     2/3   1.5    512.0s  $0.00  0%       —           unmet: 2 criteria
qwen3.6:latest  glm-4.7-flash  0/3   —      184.0s  $0.00  12%      deg:stream  check: types, test
```

**Why `--repeat`.** One run answers "did this pairing converge that time", and
that is all n=1 can honestly answer: local runs are stochastic. A single sample
supports a *hard* failure (the qwen3.6 critic death reproduced 2/2 in
[`research/v3-comparison-finding.md`](./research/v3-comparison-finding.md)) and
nothing else — not iterations-to-converge, not wall clock. With `--repeat` the
`pass` column is a rate, and the averages behind it are over the attempts that
can support them: `iters` averages the *converged* attempts only, `wall` and
`cost` average every attempt that reported one, and `salvage` is a ratio of
totals rather than a mean of ratios.

**Why a seat fell off** is the `why` column — the point of a ladder sweep.
`budget_exhausted` is a status, not a diagnosis, so the row instead names the
failing check slots, the criteria the critic still judged unmet, a cost cap, a
gate edit, or the error that broke the run. `flags` carries what qualifies a
pass rather than explaining a failure: `deg` for a degraded critic verdict,
named for what degraded it (`deg:stream` when the critic's stream kept dying,
`deg:steps` when it ran out of steps), and `gate` for a builder that edited the
gate. Every attempt's full detail —
statuses, verdicts, failing slots, unmet criteria, gate edits — is in the
`--json` aggregate and in `matrix.json`.

A run that does not converge is a *result*, shown in the table; the sweep exits
0 as long as every attempt produced a summary, and nonzero when one produced
none at all (`status: broke`) or when a stop file ended the sweep early (see
[Arms](#arms)).

#### Arms

A cross product of models can't compare whole arrangements: a ladder, a tester,
a prefilter, seats on different machines, a different effort. `--arms <file>`
takes named arms instead, each a partial config laid over the base config, and
sweeps them beside `--builders` and `--critics` or in place of them. With
`--arms`, neither list is required; if you give one you give both, and their
pairings run after the arms.

```json
{
  "task": "t1",
  "arms": {
    "C0": { "builder_model": "sonnet", "critic_model": "sonnet" },
    "A1": { "builder_model": "haiku", "critic_model": "sonnet", "tester": "on" }
  }
}
```

`task` is a short name, and each arm's key is its name: letters, digits, `-` and
`_`, starting with a letter or digit, and not all digits (a JSON parser would
list `"7"` before the file's other names). `stop` and `matrix` are refused in any
case, since the sweep keeps a `STOP` file and a `matrix.json` beside the arms'
folders. An arm takes any setting a config file takes, in the config file's
snake_case keys, and its value replaces the base's; `null` clears a setting the
base made, leaving it to its default. A value of the wrong kind is refused, so
`"fail_on_gate_edit": "false"` or an empty `builder_model` fails the sweep at the
start rather than turning a setting on or failing later in a seat. The settings every run shares
can't differ by arm: `workspace`, `state_dir`, `worktree`, `discard_worktree`,
`dry_run`, `json`, `verbose`, `quiet` and `show_thinking`. Arms run in the
file's order. The file's names and shape are checked, and every arm's config is
resolved once, before the first run, so an arm that can't run fails the sweep at
the start and names itself, and nothing has been spent. Each arm is also warned
about as a single run would be (an unsandboxed builder, a flat ladder), so
an arm that turns one on is not silent; a warning the base config already gave
isn't repeated. An arm may set `ladder`, and its rungs may name models; the
table's `builder` column names the arm's `builder_model`, and the models its
builds ran on are each run's `comparison.rung_models`. A base config whose
ladder names a model is refused when `--builders` is given, since the pairings
run on the base ([The model and effort ladder](#the-model-and-effort-ladder)).

**Order and ids.** With arms, runs go repeat by repeat across the arms (repeat 1
of every arm, then repeat 2), so the time of day and the provider's rate limits
fall on every arm alike instead of on whichever ran last. Each run's id is fixed
by its task, arm and repeat, `<task>-<arm>-r<NN>`, lowercased (`t1-a1-r02`); a
pairing from `--builders` and `--critics` is named `<builder>__<critic>` in its
place. Two runs that would share an id are refused before the first run.

**Picking up where it stopped.** A run whose state directory already has a
finished `summary.json` (it has a completion time, and its status isn't
`interrupted` or `error`) isn't run again: its summary is read into the table.
So a stopped sweep resumes from where it stopped, and running a finished sweep
again, with no `--shard`, only prints the whole table. A state directory for a
run id that is unfinished is moved aside, never deleted, to `<run id>.void-N`
under the state root before that run starts again. Finished runs are found under
the state root, which is the base config's `state_dir`, else the default root,
and which every process on the machine shares unless you point them at
different ones. A finished run is found by its id alone, so before the first run
the sweep checks the models its `config.json` recorded against the ones the arm
now resolves to, and refuses on a mismatch rather than count the old result
under the new arm: give an edited arms file a new `task` name. Only the models
are compared, so a change to another setting also needs a new task name. A
finished summary written by a volley that predates the holdout fields is treated
as unfinished and run again.

**Sharing a sweep.** `--shard i/n` makes every nth run of the sweep's
enumeration: the run at position `j`, counted from 0 in the order above, belongs
to shard `(j mod n) + 1`. Start `n` processes, each with its own `--shard i/n`
and its own `--workspace` (a clone of the repository: a run's worktree sits
beside its workspace, so two processes can't share one), over the same arms file
and state root. A shard's table and file hold only its own runs.

**The stop file.** Before each run starts, the sweep looks for a file named
`STOP` in its output folder (below). If it is there, nothing more is started:
the sweep writes what it has, prints a line to stderr saying why, and exits
nonzero. Remove the file and run the same command to carry on. A finished run
read back isn't a start, so it doesn't stop a sweep that has only those left.

**Run markers.** Each run starts with a line on stderr, `=== run <id> start ===`,
and ends with `=== run <id> end: <status> ===` (`broke` when it left no
summary), including under `--json`, so one captured log can be split by run. They
are printed only where the sweep fixes ids, which is with `--arms`.

**Where it writes.** With `--arms`, or whenever the base config or an arm sets
`holdout`, the sweep writes under the state root, not the workspace:
`<state root>/matrix/<task>/` (`<state root>/matrix/sweep/` for a holdout sweep
without arms), with the task name lowercased as the run ids are. A sweep that
carries a holdout refuses a state root that is the workspace or inside it, and
an arms file inside the workspace when an arm in it sets a holdout command,
judged through links and, on macOS and Windows, without regard to case, since
a seat's shell could read either; set `state_dir` outside the workspace and keep the arms
file elsewhere. Each run's summary is copied to `<arm>/run-NN/summary.json`
there and the aggregate to `matrix.json`, or, under `--shard`,
`matrix.shard-<i>-of-<n>.json`. The summaries carry the hidden holdout's results,
and a seat's shell can read the workspace, so they aren't kept in it. A plain
`--builders`/`--critics` sweep with no holdout still writes to
`.volley-matrix/` as above, and runs row by row as it always did. The `--json`
aggregate has `combos` as before, and, with arms, the `task`, the `shard` where
there is one, and `stopped` when a stop file ended the sweep.

**The holdout columns.** A sweep with arms or a holdout adds columns after
`pass` to the table, and the same figures to each row and attempt in the
aggregate. `trusted` counts runs that succeeded and whose final holdout ran and
passed; `false` counts runs that succeeded and whose final holdout ran and
failed, the work the seats approved and the holdout didn't. `hold@1` and
`hold@end` are the holdout's score, passed over total, averaged over the runs
that have one, after build 1 and on the work the run ended on; a dash is no
score, which a holdout that gives only an exit code, or one that didn't run,
leaves. A run that didn't succeed is neither trusted nor false. `iters`,
`wall` and `cost` are as before. With arms, the first column is `arm`, and a row
is one arm. The holdout itself is set with `--holdout`, or `holdout` in the config file or
an arm; an arm sweep without one still has the columns, and they read zero and
dash.

### Critique a fixed change

`volley critique` runs the check and the critic once over a change already
made, with no builder. It's how you choose a critic: replay the same
known-good and known-bad changes through the critic seat, across models and
prompts, and count how many of the bad ones each critic rejects. A matrix sweep
can't tell a critic that reads from one that approves everything, since both
pass whenever the builder happens to be right.

```sh
volley critique --workspace ./repo --baseline <rev> \
  --criteria "@criteria.md" \
  --critic-provider ollama --critic-model qwen3:8b --critic reviewer
```

- **The change** is everything that differs from `--baseline`, committed or
  not, untracked files included: the set a run reports for its builder. Without
  `--baseline` it's HEAD, so the uncommitted and untracked edits are the
  change. A revision that isn't a commit is a configuration error (exit 5).
- **The critic** sees what it sees in a run: the changed paths and gate edits,
  the check's section, and the same preset or prompt file. `--prompt` is
  optional and only recorded, since a critic judges against `--criteria`.
- **The state** is a one-round run's, under the state root
  ([Run artifacts](#run-artifacts)). The summary records `mode: "critique"`
  and no builder: `builder` is null in the iteration's archive, and so is the
  comparison block's `builder_transport`. The archived `critic.tool_calls` says
  how much the critic read before it judged.
- **Exit codes**: 0 when the critic approves over a green check, 2 when it asks
  for changes or the check is red (`status: "rejected"`), and the usual codes
  for provider, check-pipeline, configuration, and critic errors.
- **Flags**: the critic's seat flags, `--check`, `--critic`, `--lean-seats`,
  `--gate-paths`, `--state-dir`, `--run-id`, `--dry-run` (with the critic-seat
  canary), `--json`, and the output flags work as they do for a run. Every flag only a
  builder or its loop uses, from `--builder-model` and `--max-iterations` to
  `--worktree`, `--git`, and `--fail-on-gate-edit`, is refused by name (exit
  5), and so is `--config`, since a run's config file sets a builder.

With no builder, a local critic needs no sandbox opt-in. The check still runs
whatever the repository's check runs, though, so review an untrusted change
with `volley critique` inside the container, its run directory mounted as a
run's would be ([Local builder](#local-builder)).

### The real-use ledger

Every full run appends one line to `ledger.jsonl` under the state root when it
ends, however it ends: its run id, who called it (`cli`, or `api` for an
embedder), its status, its verdict, and the paths of its contract, its
`verdict.json` and its evidence files. A resumed run appends another line,
and the latest wins. Runs without `--verify always` aren't recorded.

```sh
volley ledger mark <run-id> right    # or wrong, once you have used the result
volley ledger                        # every run, its verdict and its mark
```

- `volley ledger mark` records your label with today's date. A run already
  marked is refused (exit 5) unless you pass `--force`, which appends a new
  mark that wins over the old one.
- `volley ledger` ends on the false-pass count: of the marked runs volley
  called `satisfied` or `satisfied_unverified`, how many you marked wrong.
  That number is the one the full run is judged by.
- People read both on stderr; `--json` puts the ledger, or the mark, on stdout
  alone. `--state-dir` names a root other than the default.

### Verify a fixed build

`volley verify` drafts a contract for a goal and verifies a build that
already exists against it, once, with no builder and no critic. It's how the
verifier is calibrated: replay known-good and known-bad builds of one task
through it and count which draw a confirmed failure.

```sh
volley verify --workspace ./build --baseline <seed-rev> \
  --prompt "@goal.md" \
  --critic-provider ollama --critic-model qwen3:8b
```

- **The contract.** A contract seat reads the goal and a throwaway checkout
  of `--baseline`, the revision before the build, never the build itself, and
  drafts at most 12 items in keyframes form, each an outcome someone could see
  by running something. `--contract <file>` gives the items instead, such as an
  earlier verify's `contract.md`, and skips the seat, so many builds of one
  task are judged against one contract. One of the two is required (exit 5).
- **The verifier** gets a shell in a throwaway copy of the build and tries
  each item: `pass`, `fail` or `cannot_verify`, with the command it ran. The
  harness re-runs each command in clean copies: a `fail` stands only when its
  command fails twice, and a `pass` only when its command passes, so nothing
  the seat says decides the verdict on its own.
- **The seats** ride the critic's provider, URL and effort, and its model
  unless `--contract-model` or `--verifier-model` names one. A verifier off
  `claude_cli` runs the build's code, so it is contained as a builder is:
  inside the sandbox container, or with `--allow-unsandboxed-builder`. A
  `claude_cli` verifier runs under Claude Code's own sandbox, and is refused
  where that isn't available.
- **What a `claude_cli` verifier's shell can reach.** It writes and reads
  only its copy. On macOS its commands may bind ports on localhost
  (`allow_local_binding`), so it can start a web product and try it; that
  also opens *every* port on localhost to them, so a local service that takes
  no authentication (a local Ollama, a dev database) can be used by the
  build's code from inside the sandbox. On Linux and WSL2 each command has a
  loopback of its own, where it can start a server and reach it, and nothing
  on the host's localhost. Beyond localhost it reaches the LAN hosts of the
  run's own seat URLs (the machine your Ollama runs on) and each host you name
  with `--verifier-allow-host`, and no other host: each must be a private or
  link-local IP or a `.local` name, and any other is refused by name (exit 5).
  `--dry-run` prints the list as `verifier network:`. The sandbox lets a
  listed host in only through a proxy of its own, named in `HTTP_PROXY`, so
  volley sets `NODE_USE_ENV_PROXY=1` for the seat and Node's `fetch` takes
  it. The sandbox's `NO_PROXY` names the private IP ranges, though, so curl
  sends a request for a private *IP* around the proxy, and the sandbox refuses
  it: name the host by its `.local` name for curl. This machine's own LAN
  address counts as localhost.
- **The verdict** is the harness's tally: `satisfied`, `satisfied_unverified`
  (some item stood at `cannot_verify`), or `failed` (a red check or a
  confirmed failure). The run's state holds `contract.md`, `verdict.json` and
  one file per item under `evidence/`; `--json` puts the summary, with the
  verdict as its `verify` block, on stdout and nothing else.
- **Exit codes**: 0 for `satisfied` and `satisfied_unverified`, 2 for
  `failed` (`status: "rejected"`), 6 when the contract seat or the verifier
  fails, and the usual codes otherwise.
- **Flags**: the critic's seat flags, `--verifier-allow-host <host>`
  (repeat it, or separate hosts with commas), `--check`, `--lean-seats`,
  `--gate-paths`, `--state-dir`, `--run-id`, `--dry-run`, `--json`, and the
  output flags work as they do for a critique. Every flag only a builder or its
  loop uses is refused by name (exit 5), as are `--critic` and `--criteria`,
  since a verify judges by its contract, and `--config`.

## Local critic

The critic is read-only and schema-constrained, which makes it a good fit for
a cheaper local model even when the builder stays on Claude. Point it at a
local provider with `--critic-provider`:

```sh
volley \
  --prompt "@task.md" --workspace ./my-project --criteria "@criteria.md" \
  --critic-provider ollama --critic-model qwen3:32b \
  --max-cost-usd 10
```

Instead of the CLI's built-in Read/Grep/Glob, a local critic gets volley's own
workspace-scoped read-only tools — `read_file`, `search_files`, `list_files` —
each confined to the workspace root (no write path, no path traversal). The
structured verdict contract is identical; fascicle validates and repairs the
local model's output the same way.

Providers and their setup:

| `--critic-provider` | Server | Base-URL env (default) | Required peer dependency |
|---|---|---|---|
| `ollama` | [Ollama](https://ollama.com) | `VOLLEY_OLLAMA_URL` (`http://localhost:11434`) | `ai-sdk-ollama@^4.3.0` |
| `lmstudio` | [LM Studio](https://lmstudio.ai) | `VOLLEY_LMSTUDIO_URL` (`http://localhost:1234/v1`) | `@ai-sdk/openai-compatible` |

Install the peer for your provider in the project running volley (e.g.
`pnpm add ai-sdk-ollama@^4.3.0`); fascicle loads it lazily only when the local
critic actually runs. The version matters. The major must satisfy fascicle's
declared peer range (`^4` for fascicle 0.17.7, which tracks the AI SDK v7
line), and volley declares 4.3.0 as its floor (an optional peer, so your
package manager flags an older copy at install time). Before 4.3.0,
ai-sdk-ollama streams a thinking model's reasoning only when the request sets
`think`, which volley never does: the reasoning disappears from the terminal
and the trajectory, and the phase's throughput reads high. A bare
`pnpm add ai-sdk-ollama` installs the latest 4.x, which clears the floor.
The Ollama base URL is the **server root** — `ai-sdk-ollama` adds the `/api`
prefix itself (volley strips a trailing `/api` from `VOLLEY_OLLAMA_URL` for
compatibility). Local providers are free, so the critic's cost is reported as
`$0.000` and the run total reflects builder spend only.

The env var sets a provider's URL for both seats. To give the critic a server
of its own, pass `--critic-url` (`critic_url` in a config file). A seat uses its
own URL, then the provider's env var, then the default, and never the other
seat's URL; see [Seats on different machines](#seats-on-different-machines).

Keeping the builder on Claude while the critic goes local is the low-risk split:
the recurring per-iteration critic cost drops to zero and the critic is
read-only, so a weaker local model can only mis-judge, never mis-edit. A local
*builder* is also supported ([below](#local-builder)) but asks more of you — it
gets a real host bash, so it is refused until you opt in.

**A caveat on the critic model.** The critic seat is the one place volley pairs a
tool surface with a constrained structured verdict, and not every local model
survives that combination. `qwen3.6:latest` in the critic seat reproducibly dies
on Ollama's server-side tool-call XML parser (`qwen35.go` / `qwen3coder.go`) —
the *same* model drives the builder tool loop fine, so the defect is specific to
the constrained-verdict path. volley no longer lets that kill a run: the critic
phase degrades (a bounded retry, then a tool-less fallback that keeps the
schema), marks the verdict `critic_degraded: true`, and `--dry-run` predicts the
doomed combo up front with a critic-seat canary. A critic that runs out of steps
before its verdict (its 10-step budget spent, or its last turn a tool call) skips
the retry, since another identical tool loop would only run out again, and goes
straight to the tool-less pass. The record's `degrade_cause` says which happened:
`stream_error` or `step_exhaustion`. A verdict cut off by the token limit or
blocked by a content filter isn't degraded: it fails the critic phase (exit 6)
with the finish reason in the message, because taking the tools away fixes
neither. Even so, prefer a critic whose
tool-call encoding Ollama parses cleanly — `qwen3:8b`, `gemma4:12b`, and
`glm-4.7-flash` all pass. The full model-vs-transport write-up is in
[`research/v3-comparison-finding.md`](./research/v3-comparison-finding.md).

## Local builder

`--builder-provider ollama|lmstudio` runs the builder on a local model too. A
local model brings no built-in tools, so volley supplies the whole agentic
surface itself — `read_file`, `search_files`, `list_files`, `write_file`,
`edit_file`, `bash`, `fetch`, and an explicit `finish` — and runs one bounded
tool loop per iteration (capped by `--builder-max-steps`, default 50; hitting
the cap is treated as partial work, not an error). The produced workspace goes
to check + critic exactly like a `claude_cli` build. Each hit prints a warning,
and `--json`, which silences warnings, and `summary.json` count them as
`builder_max_steps_hits`.

So that a model that explores first still verifies, the last few steps of each
session count down: five, or a tenth of a longer budget. Each of those turns
ends with a note of how many steps are left and the command that runs the
check, and the last says that only `finish` runs on it, as fascicle refuses
any other call there. The note is added to what that one turn sends, never to
the transcript, so it never piles up and a local runtime's cached prefix holds.

A local builder makes one tool call per turn by default, since some model and
runtime pairs return parallel calls badly. Reads don't count: `read_file`,
`search_files`, and `list_files` are read-only, so a model that batches them,
as qwen3.8 on Ollama's MLX runner does, gets them all. A turn's calls run in
order, so a read can't race an edit. Past the cap, fascicle drops the
remaining calls and the next request names them, so the model can make them
again. For a pair that handles parallel calls, `--builder-max-tool-calls <n>`
lets each turn make up to `n` changes or commands, and the builder's prompt
then asks it to batch independent reads but make one change or command per
turn.

A thinking model can spend one turn reasoning for a long time: on Ollama's MLX
runner, with nothing capping a turn, one qwen3.8 turn ran to 30,847 tokens and
19 minutes before a single `read_file`, since the runner lets an unset
`num_predict` run to the model's trained context less the prompt. So a local
builder's turns are capped at 16,384 output tokens, reasoning included, and
`--builder-max-output-tokens <n>` sets another cap. A turn cut off there
before it makes a tool call costs that one step: fascicle tells the model it
hit the limit and the session goes on. Each iteration's `summary.json` counts
those turns as `builder.truncated_turns`. An OpenRouter builder is capped only
when you set one, since a hosted model has its own output limit and can refuse
a request for more; uncapped, a turn cut off at the provider's limit still ends
the session.

Every turn resends the whole session so far, so a long session's turns grow
and slow. Each iteration's `summary.json` lists the builder's turns as
`builder.steps`: each one's request size (`input_tokens`), its round trip, its
prefill and decode times where they can be told apart (`timing_basis` says
how: Ollama's own durations, or the time to the first streamed chunk), and how
many characters each tool result added. That shows whether a slowing session
spends its time reading the prompt or generating:

```sh
jq -r '.builder.steps[] | [.index, .input_tokens, .duration_ms, .prefill_ms, .decode_ms] | @tsv' \
  ~/.local/state/volley/<run id>/iterations/001/summary.json
```

`--builder-trim-history <tokens>` is an experiment against that growth, off by
default. Once a turn's request is estimated above that many tokens, it sends
the older tool results as one-line stubs. A read of a file a later call
changed says so, and any other result names its call and size, so the model
can run it again. The last six turns, and every message that isn't a tool
result, go as they were. A local runtime reuses its cache only for the prefix
a request shares with the last one, so the trim cuts at a turn boundary that
moves on every eight turns, and only when the trimmed request has grown past
the size again. Between moves each request starts with the bytes of the last,
and each move costs one re-read of the shorter prompt. Half the model's context
window is a place to start (`32768` for a `num_ctx` of 65,536); whether it
makes a long session faster is what `builder.steps` will show.

```sh
volley \
  --prompt "@task.md" --workspace ./my-project --criteria "@criteria.md" \
  --builder-provider ollama --builder-model qwen3-coder:30b \
  --allow-unsandboxed-builder \
  --check "pnpm check"
```

**A local builder gets a real host `bash`, so it is refused unless contained.**
Unlike the read-only critic, the builder gets a real `bash` (write + exec) in
your workspace. So a local builder is refused *before any model spend* unless
volley detects it is running *inside* its own hardened sandbox container — the
operator launches volley there with `docker run <hardened flags>
volley-sandbox:latest volley …`, which sets `VOLLEY_CONTAINED=1` (baked into the
image; volley detects containment, it does not start the container itself). The
container gives default-deny network egress with a host-gateway allowlist; the
hardened `docker run` spec lives in `src/sandbox.ts` and is exported
(`sandbox_run_args`, `network_run_args`, and the bridge's
`SANDBOX_NETWORK_NAME` and `SANDBOX_NETWORK_SUBNET`) so a harness that launches
the container renders the same flags rather than a copy, and `--sandbox-image` /
`VOLLEY_SANDBOX_IMAGE` overrides the default `volley-sandbox:latest`. Inside the
container, `claude_cli`'s subscription/OAuth token does not survive — it is
mangled crossing the boundary — so a *contained* Claude role must drive by API
key (`VOLLEY_AUTH_MODE=api_key` with `ANTHROPIC_API_KEY`); the all-Claude
subscription path stays on the host, Docker-free.

**A contained run's state needs a mount of its own.** The container's root
filesystem is read-only, so volley inside has nowhere to keep the run's state
until you mount the run's own host directory where it looks:

1. Create `<root>/<run id>/` on the host first, empty. On Linux, Docker creates
   a missing one owned by root, and the container's user can't write it.
2. Mount it at `/home/node/.local/state/volley/<run id>`. That's
   `SANDBOX_STATE_ROOT`, and `run_state` on `sandbox_run_args` renders the
   flag.
3. Pass volley the same `--run-id`.

Without the mount, the run stops before any spend (exit 5) and says what to
mount. Mount that one directory, never the whole root: the builder runs
arbitrary commands, and with the root mounted it could read every other run's
trajectory or plant a check in another run's config. Its own run's config is
still the builder's to rewrite, so a resume on the host refuses it, since
volley signs only the configs it writes outside the sandbox
([Resume](#resume)). Resume a contained run inside the container, with the same
mount.

To run a local builder uncontained on the host anyway, opt out with
`--allow-unsandboxed-builder` (or `VOLLEY_ALLOW_UNSANDBOXED_BUILDER=1`), which
prints a one-time warning — only point it at a workspace you are willing to let a
local model run shell commands in.

Independently of the sandbox, `--worktree` isolates a run in a per-run git
worktree on a branch named `volley/<run id>` (the workspace must be a git repo),
so the builder's effects never touch your working tree while the loop runs. What
becomes of those effects when the run converges depends on two flags — volley
prints which one applies at `--dry-run` and again at run start, so it is never a
surprise at teardown:

| Flags | A successful run's work |
|---|---|
| `--worktree --git` | Squash-merged onto the workspace branch, then the run branch is deleted. |
| `--worktree` | Committed onto `volley/<run id>` and left there. Recover it with `git switch volley/<run id>` or `git cherry-pick`; the branch is named in the final summary and in `--json` as `salvaged_branch`. |
| `--worktree --discard-worktree` | Thrown away with the branch — verdicts only, nothing kept. |

volley's own commits (`--git` checkpoints, the squash merge, and the salvage
commit) use your git identity. Where git has none, as in the sandbox image,
they fall back to `volley <volley@volley.invalid>` rather than fail.

The worktree gets the workspace's `node_modules` as a symbolic link, so the
check and the builder can run the project's tools without an install. That
link is volley's, not the builder's work: it is left out of the change report,
the archived patch, `--git` checkpoints and the salvage commit, which would
otherwise record a link to the workspace's absolute path. Under pnpm 11 the
link has a second cost. pnpm records the project's root in
`node_modules/.pnpm-workspace-state-v1.json`, so in the worktree `pnpm exec`
judges the install out of date and tries to reinstall, which wants to remove
the link and aborts without a terminal, so a check that runs through `pnpm exec`
(checkride's does) fails before it starts. When the build root's `node_modules` is
a link to the workspace's, volley sets `pnpm_config_verify_deps_before_run=false`
for the check and for the builder's shell, including a `claude_cli` builder's
session, so `pnpm exec` runs against the install as it stands. Nothing is set
without `--worktree`, or when the worktree has no link to the workspace's
install (none to link, or an install of its own). It sets this one variable
only: a check that runs `pnpm install` itself still sees the worktree as another
project. The critic and the tester are not given it.

Any run that does *not* converge (cost cap, budget exhausted, interrupt, error)
is discarded wholesale in all three modes: an abandoned phase leaves nothing
behind.

Provider setup is the same as the [local critic](#local-critic) table
(`VOLLEY_OLLAMA_URL` / `VOLLEY_LMSTUDIO_URL`, or `--builder-url` for the builder
alone; same peer dependencies). At
builder start (and before a local critic's first verdict) volley pre-loads an
Ollama model with a load-only `/api/generate` call, so a cold multi-GB model
load doesn't eat the first real request's time-to-first-byte budget — without
it, a big cold model can die minutes in with an opaque
`stream interrupted: fetch failed`. (That cold-load timeout is an
ai-sdk/undici in-request limit, not an Ollama one: on fascicle's native
transport — a documented future option, not the path volley runs today — the
per-turn call is a raw `fetch` with no in-request timeout, so this pre-load's
necessity drops away and the `num_ctx`/`keep_alive` levers below move to
per-call `provider_options.ollama`.) Getting a
weak local model to drive a tool loop reliably has three sharp edges:

- **Set the context length to ≥ ~16k tokens.** Ollama's 4k default silently
  truncates the tool schemas volley sends, which is the single most common cause
  of a local model "ignoring" its tools — set `num_ctx` (e.g. a Modelfile
  `PARAMETER num_ctx 16384`, or the request-level option) before you blame the
  prompt. volley warns at builder start when it can read a too-small `num_ctx`
  off the Ollama server, but a window left at the server default is not
  reported back, so treat this as a required setup step rather than something
  the harness is guaranteed to catch.
- **Pin the model, runtime, and parser as one unit.** Tool-call dialects differ
  by model family (Qwen3 emits Hermes-style JSON; Qwen3-Coder emits XML), and
  crossing a model with the wrong runtime parser silently drops tool calls.
  volley salvages a call emitted as plain assistant text where it can (and
  records a per-run salvage rate in the iteration summary), but that is
  insurance, not a substitute for a matched runtime.
- **LM Studio 0.4.1+ has an Anthropic-compatible fallback.** If OpenAI-compat
  tool-call parsing misbehaves for a Qwen-class model, LM Studio 0.4.1+ ships an
  Anthropic-style `/v1/messages` endpoint (point `VOLLEY_LMSTUDIO_URL` at it)
  that field reports find more reliable for tool calling.

Local providers are free, so a local builder's cost is reported as `$0.000` and
never trips `--max-cost-usd`.

### Seats on different machines

Each seat can reach its own model server, so the builder and the critic can run
on different machines even when they use the same provider. Give each seat a
URL with `--builder-url` and `--critic-url`, or in a config file:

```ts
const config: VolleyConfig = {
  // ...the task...
  builder_provider: 'ollama',
  builder_model: 'qwen3-coder:30b',
  builder_url: 'http://localhost:11434', // this machine
  critic_provider: 'ollama',
  critic_model: 'qwen3:8b',
  critic_url: 'http://localhost:11522', // a second machine, forwarded here
};
```

- **Fallback.** A seat without a URL of its own uses the provider's env var,
  then the default, never the other seat's URL.
- **Same rules as the env var.** Ollama's trailing `/api` is dropped. The URL
  must be plain `http(s)`, with no credentials, query, or fragment. Include the
  port: a URL without one goes to 80 or 443, not the provider's default.
- **`claude_cli` takes no URL.** Setting one on a `claude_cli` seat is a
  configuration error (exit 5).
- **Everything a seat sends goes to its own URL.** That covers the model calls,
  the Ollama prewarm and context check, and the `--dry-run` endpoint probe and
  critic canary. `volley matrix` holds both URLs fixed across every pairing.

Inside the sandbox container, a loopback seat URL crosses to the host at
`VOLLEY_MODEL_HOST` the way the env var does, keeping its port. So the two seats
can be two forwarded ports on the host (`localhost:11522`, `localhost:11523`).
With the allowlist's host rules in place the container reaches only the host
gateway, so it can reach a seat on another machine only through a port forward
on the host, for example `ssh -N -L 11522:localhost:11434 gpu-box`. On a Linux
host, `host-gateway` is the Docker bridge's address, so the forward, like Ollama
itself, has to listen there rather than on `127.0.0.1` alone.

## OpenRouter

`--builder-provider openrouter` and `--critic-provider openrouter` put a seat on
[OpenRouter](https://openrouter.ai), so one API key runs both seats, Claude
included, with no Claude Code CLI and no local model server:

```sh
OPENROUTER_API_KEY=sk-or-v1-... volley \
  --prompt "@task.md" --workspace ./my-project --criteria "@criteria.md" \
  --builder-provider openrouter --builder-model anthropic/claude-sonnet-5.5 \
  --critic-provider openrouter --critic-model anthropic/claude-haiku-5.5 \
  --allow-unsandboxed-builder --max-iterations 3
```

- **The key.** `OPENROUTER_API_KEY` is required whenever either seat is on
  `openrouter`. Unset, volley exits 5 naming it, before any work. It goes out
  as a Bearer token, with `X-Title: volley` so OpenRouter attributes the
  traffic. Every process volley starts (the check, each command a tool-loop
  builder runs, and volley's own git and checkride calls) gets volley's
  environment without it, or `ANTHROPIC_API_KEY`, so nothing the builder
  writes, a git filter or hook included, can read a key a seat spends. A
  `claude_cli` seat under `VOLLEY_AUTH_MODE=oauth` inherits the rest of the
  environment, as the Claude CLI's login needs, but not those two keys, so
  neither reaches a command Claude runs.
- **The URL.** `VOLLEY_OPENROUTER_URL` (default `https://openrouter.ai/api/v1`)
  points both seats at a proxy or another OpenAI-compatible gateway, and
  `--builder-url` / `--critic-url` give one seat a URL of its own, under the
  rules in [Seats on different machines](#seats-on-different-machines).
  OpenRouter runs on fascicle's native transport, so there's no peer to
  install, and the run summary records the transport as `native`.
- **The seats.** An OpenRouter seat runs volley's tool loop, the same as a
  local one. The builder gets volley's tools, `bash` included, so it's refused
  uncontained unless you opt out, exactly like a
  [local builder](#local-builder). The critic gets the read-only tools and the
  same retry-and-degrade ladder as a [local critic](#local-critic).
  `--dry-run` probes each OpenRouter seat's endpoint but runs no critic canary,
  which would cost money here.
- **Cost and reasoning.** OpenRouter reports what each call cost, and that
  charge is the seat's cost, recorded as `provider_reported`, so
  `--max-cost-usd` trips on an OpenRouter seat as on any other. A model that
  reasons streams its reasoning, which the terminal shows dimmed unless
  `--no-thinking` hides it, and which Zed shows as a thought.
- **In the sandbox.** The container's allowlist reaches only the host gateway,
  so a contained OpenRouter seat needs `openrouter.ai` let through your
  `DOCKER-USER` rules. volley doesn't install that rule for you.

## Run volley from Zed

`volley acp` serves volley to an editor over the
[Agent Client Protocol](https://agentclientprotocol.com), through fascicle's
`serve_acp`, so a prompt in [Zed](https://zed.dev)'s agent panel starts a volley
run on the folder Zed has open. The builder's work streams in as the reply, each
round opens with a **Round N** line, the check shows as a command card, the
critic's verdict arrives as a thought, and the turn ends with a summary.

```sh
volley acp \
  --builder-provider openrouter --builder-model anthropic/claude-sonnet-5.5 \
  --critic-provider openrouter --critic-model anthropic/claude-haiku-5.5 \
  --check "pnpm test"
```

It reads the protocol on stdin and writes nothing but the protocol to stdout,
with its own progress on stderr, which Zed shows in its agent log. Zed starts it
for you ([below](#zed-setup)).

### Each prompt is a run

- **Fresh, in place.** Each prompt is a new volley run on the open folder, with
  no worktree. Its task and its acceptance criteria are both the conversation so
  far, then the new prompt. An earlier reply keeps only its last 2,000
  characters, where its summary sits. An earlier prompt's attached files shrink
  to a line naming each, since they're still on disk. A turn you stopped is
  marked as stopped.
- **Three rounds.** `--max-iterations` defaults to 3 per prompt, not 10, since
  a prompt is one short exchange, and `--max-cost-usd` caps what it spends.
  Follow a run that didn't converge with "keep going": the summary it ended
  with lists what the critic still found missing.
- **The tools.** The builder gets fascicle's workspace tools (`read_file`,
  `list_files`, `search`, `write_file`, `edit_file`, `run_command`) plus
  volley's `finish`. The critic gets the three reads. Both stay inside the open
  folder, and neither gets `fetch`. volley doesn't offer the editor additional
  directories, so in a workspace with several folders Zed opens the session on
  the first, and a client that sends more anyway has its session refused.
- **The summary.** The turn's last message says whether the run converged, in
  how many rounds, and with what last verdict. When it didn't converge, it
  lists the unmet criteria, and it names any gate edits and any verdict the
  critic reached without its tools. A run that fails ends with a summary saying
  in which round and phase, and why, so "try again" has a request to retry.
- **Stop.** Pressing stop ends the turn as cancelled, and kills a running
  command or check along with its whole process group.

### Flags and refusals

`volley acp` takes the run command's seat flags, and requires four of them:
`--builder-provider`, `--builder-model`, `--critic-provider`, and
`--critic-model`. A missing one is refused with every missing flag named. The
rest are optional: `--builder-url`, `--critic-url`, `--builder-max-steps`,
`--builder-max-tool-calls`, `--builder-max-output-tokens`, `--allow-unsandboxed-builder`, `--critic`, `--check`, `--tester`,
`--tester-model`, `--max-iterations`, `--max-cost-usd`, and `--state-dir`. It
doesn't offer `--holdout`: the editor shows each turn and its summary, so
nothing would stay hidden.

It refuses these before serving, each with exit 5:

| Refused | Why |
|---|---|
| `--worktree` | A sibling worktree sits outside the project the editor has open. |
| `--git` | It commits to the open repo after every phase, which no permission prompt covers. |
| `--json` | Stdout carries the protocol alone. |
| a `claude_cli` builder | The Claude CLI runs its own tools under its own permission model, so its edits would never reach the editor's prompts. |
| a `claude_cli` tester | The tester takes the critic's provider, and a Claude CLI tester's writes would never reach the editor's prompts. `VOLLEY_TESTER=on` counts. |

A `claude_cli` critic is allowed: it only reads, and it runs on the host, where
its login works. A tester on any other provider runs in a round of its own
before the build, headed **Round 1: the tester's test**, and each of its
writes asks with its diff, as the builder's do; a write it may not make is
refused before you're asked about it. Its `--check auto` resolves against the
folder each session opens, so a prompt in a folder with no check fails with
the reason rather than the startup. The whole config resolves once at startup, so a bad flag or an
unset `OPENROUTER_API_KEY` exits 5 there, where Zed's agent log shows it, rather
than failing every prompt.

### Modes and approvals

Each session starts in Manual. Zed's mode picker switches it, and a switch holds
from the next call on, mid-turn included. Zed also saves the mode you pick as the
entry's `default_config_options`, and starts the entry's later threads in it.

| Mode | Asks before an edit | Asks before a command |
|---|---|---|
| Manual | yes | yes |
| Accept edits | no | yes |
| Auto | no | no; offered only contained or opted out (below) |

An edit asks with its diff, and offers "Allow all edits this session", which
switches the session to Accept edits. A command offers "Always allow" for that
exact command line: allowing `pnpm test` doesn't cover `pnpm test --watch=false`,
which asks again. It never offers one for a command with shell control syntax
such as `;` or `|`. A call you reject reaches the builder as
`tool_approval_denied`, and its prompt tells it not to reach the same result
another way.

- **Uncontained, Auto isn't offered.** Outside volley's
  [sandbox container](#local-builder) (`VOLLEY_CONTAINED`), a person approving
  each command takes the container's place, so the mode picker lists Manual and
  Accept edits alone, and the builder's `run_command` asks in both. No client
  can switch the session to Auto, mid-turn included. A Zed entry left on Auto
  (`"default_config_options": { "mode": "auto" }`, from a time it was offered)
  falls back to Manual, with a warning in Zed's log.
  `--allow-unsandboxed-builder` or `VOLLEY_ALLOW_UNSANDBOXED_BUILDER=1` opts
  out, and Auto is offered again. So unlike the run command, `volley acp` never
  refuses an uncontained builder.
- **The check asks whenever a command would.** In Accept edits and Auto the
  builder can rewrite a test without asking, and the check runs it next. So the
  check asks on its own card exactly when a builder command would ask, offering
  only Allow and Reject, since an "always" for checkride's `pnpm exec` would
  cover the builder's commands too. A rejected check counts as a failed one, so
  a round can't converge on work nobody checked.
- **No keys in commands.** The builder's commands and the check run with the
  agent's environment minus `OPENROUTER_API_KEY` and `ANTHROPIC_API_KEY`,
  `PATH` kept, so nothing the builder writes can read the key a seat runs on.

### Where its state goes

Nothing of volley's own lands in the repo. Each prompt's run state goes under
the same state root as any run's ([Run artifacts](#run-artifacts)):
`<root>/<run id>/`, where the root is `--state-dir`, else
`$XDG_STATE_HOME/volley`, else `~/.local/state/volley`. An unwritable root
stops `volley acp` at startup, so it shows once in the agent log. The whole
root is safe to delete whenever no prompt is running. A run's
`trajectory.jsonl` there replays in `fascicle-viewer` like a CLI run's.

### Zed setup

Run `pnpm build` first: Zed runs `dist/cli.js`, and nothing else rebuilds it.
Then add volley as a custom agent server in Zed's `settings.json`:

```json
{
  "agent_servers": {
    "Volley": {
      "type": "custom",
      "command": "node",
      "args": [
        "/abs/path/to/volley/dist/cli.js", "acp",
        "--builder-provider", "openrouter", "--builder-model", "anthropic/claude-sonnet-5.5",
        "--critic-provider", "openrouter", "--critic-model", "anthropic/claude-haiku-5.5",
        "--check", "pnpm test"
      ],
      "env": {
        "OPENROUTER_API_KEY": "sk-or-v1-...",
        "PATH": "/usr/local/bin:/usr/bin:/bin"
      }
    }
  }
}
```

`PATH` is there for the builder's commands and the check. Each runs with
`/bin/sh -c`, which reads no shell profile, so a `node` or `pnpm` from nvm, fnm,
volta, or asdf can come back as `command not found` unless it's on this `PATH`.
Put the directories that `dirname "$(command -v node)"` and
`dirname "$(command -v pnpm)"` print at its front.

### Check it in Zed

Run this by hand against a scratch repository with a test command (a
`package.json` whose `test` script runs `node --test` is enough), using the
snippet above. Start a thread with "Volley", and check that the mode picker
shows Manual: Zed starts a thread in the last mode you picked, so an earlier run
of step 8 leaves it on Accept edits. Stay in Manual unless a step says
otherwise:

1. Ask for a small change. The builder's work should stream in as the reply,
   under a **Round 1** line.
2. When it edits a file, a permission request should show the diff. Allow it,
   and the card should keep the diff.
3. When it runs a command, a permission request should show the command before
   it runs, and once allowed, the card should show the output.
4. Once the builder finishes, the check should ask, then run as a command card
   titled `pnpm test`, with its output.
5. The critic's verdict should show as a thought.
6. The turn should end with the summary: whether it converged, in how many
   rounds, and the last verdict.
7. Ask it to run `sleep 60`, allow it, and press stop. The turn should end as
   cancelled, and `pgrep -fl 'sleep 60'` should find nothing.
8. Open the mode picker. It should list Manual and Accept edits, and no Auto,
   since volley runs uncontained. Switch to Accept edits and ask for another
   change. The edits shouldn't ask, but a command still should.

Two more round it out. Ask it to run `echo "key=$OPENROUTER_API_KEY"`, and the
output should be `key=` with nothing after it. And the repository should hold no
`.volley`.

## Run volley from runciter

`volley run --protocol runciter.run/1` makes volley a run child of runciter,
the scheduler that runs tasks through pipelines of agents, over the protocol
runciter's spec defines in its §5.4: one `RunInput` on stdin, exactly one
`RunOutput` on stdout and nothing else, progress on stderr, and the exit code as
the verdict. runciter's `process` kind runs it as it would any child that speaks
the protocol, so runciter needs no adapter of its own for volley. Name the
command in an agent file's frontmatter:

```markdown
---
label: Volley
runner: process
command: [volley, run, --protocol, runciter.run/1, --builder-model, sonnet, --max-iterations, "5"]
---
You are the build stage. Make the change the task asks for, and leave the tests green.
```

Only the flag turns protocol mode on. runciter sets `RUNCITER_PROTOCOL` for
every process under a run, a check that runs `volley` included, so volley
ignores the variable.

### What it reads

The `RunInput` sets the task. Every other flag in the agent's argv, the seats,
`--max-iterations`, `--critic`, `--tester` and `--config` among them, applies
as it does on the command line.

| From the `RunInput` | Becomes |
|---|---|
| `agent.prompt`, then the text of `context.md` | The prompt. `context.md` carries the task and, on a retry, the feedback on the last attempt, so a retried task knows why it failed. |
| `task.criteria` | The criteria. |
| `workspace.path` | The workspace. |
| `stage.verify` | The check, read as runciter's own verify reads it, so volley converges on the gate runciter checks afterwards: `none` and a command as they are, and `auto` as `pnpm check` when `package.json` has a `check` script, else no check. A `--check` in the argv wins. |
| `budget.max_cost_usd` | The cost cap, over any `--max-cost-usd` in the argv, which stands when runciter gives no budget. |
| `run_dir` and `run_id` | The run's state, at `<run_dir>/volley/<run_id>/`, outside the workspace runciter diffs and verifies. A `--state-dir` or `--run-id` in the argv wins. |
| `budget.timeout_ms` | Nothing: runciter stops the run itself, with SIGTERM. |

### What it writes

On stdout, one `RunOutput`:

- **`status`** is `passed` when the run succeeded, else `failed`, with a
  `fail_reason`: `iterations_exhausted` when it ran out of iterations,
  `cost_cap`, `gate_edit_blocked`, `interrupted`, `builder_error` for a builder's
  or a tester's error, `check_error`, `critic_error`, and `not_passed` for any
  other outcome, `tester_passed_early` among them.
- **`summary`** is a status line, then the critic's last feedback, cut to 4,000
  characters. **`detail`** is the error's message, when the run ended on one.
- **`usage`** is the run's totals, its cost marked `estimated`, as Claude Code's
  cost is.
- **`data`** is the run's `summary.json` whole, which runciter keeps as the
  run's `data.json`.
- **`artifacts`** names `critic-feedback.md`, the critic's last `feedback.md`,
  which volley copies into `<run_dir>/artifacts/`, following no link in either
  file's place. **`lessons`** is empty.

On stderr, the run's progress without color, with runciter's typed lines among
it: a `runciter.progress` line as each phase starts and ends
(`iteration 2: check failing: test`, with `done` and `total` counting
iterations), and a `runciter.usage` line as each iteration ends, the run's
spend so far, and once more after the run, with its tokens.

### Exit codes in protocol mode

The protocol's own table, apart from the [one above](#exit-codes):

| Code | Meaning |
|---|---|
| 0 | One `RunOutput` on stdout, whatever the run's outcome, a builder, check or critic error included, so its summary and `data` reach runciter's drawer. |
| 1 | volley failed and had no `RunOutput` to write. runciter records a `runner_error`. |
| 2 | Bad input on stdin, a refused flag, or a config error. runciter records a `contract_violation`. |

On 1 and 2, stdout is empty and the last line on stderr is a `StdioFailure`,
`{ "error": …, "stage"?: … }`, the shape fascicle's `run_stdio` writes, which
runciter takes as the failure's detail.

### Refusals

Each exits 2 before stdin is read:

| Refused | Why |
|---|---|
| `--worktree` | runciter owns the workspace. |
| `--git` | runciter owns the workspace and what's committed to it. |
| `--json` | Stdout carries the `RunOutput`. |
| a positional prompt | The `RunInput` gives the prompt. |
| `--holdout` | The `RunOutput` hands the run summary, holdout score and all, to runciter, which can show it to a later seat. |

### Conformance

[`test/fixtures/runciter_run_input.json`](test/fixtures/runciter_run_input.json)
is a complete `RunInput`, every field §5.4 names, and the conformance input
runciter's planned `runciter-run conform <command>` will drive volley with. Its
paths are placeholders: a driver points `workspace.path`, `run_dir` and
`context` at real ones, as volley's own tests do, which parse it
(`test/unit/protocol.test.ts`) and run it through the CLI
(`test/integration/protocol_cli.test.ts`). volley's schemas in `src/protocol/`
are its own copy of runciter's, with no dependency on runciter, so that test
is what checks the two agree.

## What the builder changed

A check that exits 0 proves the check passed. It does not prove the builder did
the work — a builder can also pass by editing the test. So every iteration,
volley diffs the build root against a baseline captured before the first
iteration and reports what moved:

- The **critic prompt** carries the changed-path list, so the critic reviews the
  change instead of re-reading a tree the check already blessed. Paths and
  statuses only, never diff hunks — the list stays bounded for a local critic
  with a small context window, which can read any file it wants once it knows
  which ones moved.
- Changed paths matching the **gate** — the tests, fixtures, and check
  configuration that decide whether the work passes — are called out separately
  in the prompt, listed in the run's `summary.json` as `comparison.gate_edits`,
  and warned about on stderr as they happen.

A gate edit is not misconduct: plenty of tasks are *about* the tests. It is the
fact that makes a green check prove less, so volley reports it by default rather
than refusing it. To refuse it, `--fail-on-gate-edit` halts the run on the spot
with exit 8 — success does not override it, because the pass is the thing the
edit puts in question.

The default gate is a broad, language-general list (`*.test.*`, `test/**`,
`fixtures/**`, `vitest.config.*`, `package.json`, `.github/workflows/**`, and
similar). `--gate-paths 'schema/**,docs/spec.md'` (or `gate_paths` in a config
file) **replaces** it — a task that owns its tests should say so — and an empty
list turns the report off entirely.

```sh
# The tests are the spec here: refuse a builder that edits them.
volley --prompt "@task.md" --workspace ./my-project --criteria "@criteria.md" \
  --fail-on-gate-edit
```

Change detection needs git: it diffs against a baseline commit in the build root
(the worktree under `--worktree`, else the workspace). In a workspace that is not
a git repository there is no baseline, so the section is omitted from the critic
prompt rather than claiming the builder changed nothing — and `--dry-run` warns
that `--fail-on-gate-edit` cannot fire there.

## Run artifacts

Everything volley knows about a run lives in a directory of its own, outside
the workspace: `<root>/<run id>/`, where the root is `--state-dir` (or
`state_dir` in a config file), else `$XDG_STATE_HOME/volley`, else
`~/.local/state/volley`.

```
<root>/<run id>/
  config.json          # resolved run config (immutable per run)
  config.sig           # this machine's signature over config.json (none from inside the sandbox)
  summary.json         # run-level usage, cost, status
  trajectory.jsonl     # every fascicle trajectory event (replayable, below)
  feedback.md          # current critic feedback (harness-written)
  verdict              # approved | changes_requested (harness-written)
  iterations/NNN/      # per-iteration archive: feedback, verdict, check artifacts and digest, changes.patch, holdout.log, summary
    tester/            # iteration 1 with --tester on: a copy of each file the tester wrote (name + .archived)
```

- **Why outside.** Some checks read every file in the tree, dot-directories
  included, as markdownlint-cli2 and checkride's links walk do. Kept in the
  workspace, the run's own `feedback.md` would fail them from the second
  iteration on, a failure the builder can't fix. Kept out, the workspace holds
  only the builder's work, and `--git` checkpoints never commit volley's files.
- **Finding a run.** A run prints `state: <dir>` when it starts and again in its
  final summary, and `--json` and `summary.json` carry it as `run_state_dir`.
  `--dry-run` names the root, and `--run-id` names the directory.
- **Unwritable.** A run directory volley can't write is a configuration error
  (exit 5) before any spend. In the sandbox container, mount the run's own
  directory ([Local builder](#local-builder)).
- **Pruning.** Nothing prunes old runs. A root volley creates is yours alone
  (0700), since trajectories hold prompts and tool output. A reused `--run-id`
  rotates the earlier run aside to `<run id>.bak.<timestamp>/`.
- **What was written.** A Claude seat's trajectory doesn't record the inputs of
  its tools, and a `--worktree` checkout is gone when the run ends, so each
  iteration's archive keeps the work itself. `changes.patch` is the build root
  against the run's baseline commit as a unified diff, untracked files
  included, taken after the iteration's critic and so holding every build so
  far, not just that round's. It leaves out what the change report leaves out
  (volley's own state, `.check/`, and a top-level `node_modules` that is a
  link, as `--worktree` makes one; this holds in any run, so a non-worktree
  workspace whose `node_modules` is itself a link leaves it out too). A patch is capped at 512 KB: past that it is cut at a line,
  its last line says it was truncated and at what size, and the iteration's
  `summary.json` has `patch_truncated: true` (`false` for a whole one). A binary
  file is named in the patch but its bytes aren't carried. Iteration 1 of a run
  with `--tester on` also keeps `tester/`, a copy of each file the tester
  wrote, at its path relative to the build root with `.archived` added to the
  name (`test/a.test.mjs` is kept as `tester/test/a.test.mjs.archived`) and as
  the tester left it, before any build touched it. The suffix keeps a test
  runner that scans a build root holding the state directory (the legacy
  `<workspace>/.volley/`, or a `--state-dir` inside the workspace) from finding
  and running the copies. `tester/` is capped at the patch's 512 KB: files are
  kept whole in order, and one that would pass the cap is left out and named in
  `tester/TRUNCATED.txt`. Both are written to the state directory
  alone, whether or not you asked for anything, and take no model call. Where
  the build root isn't a git repository there is no `changes.patch` and no
  `patch_truncated`, and nothing fails.
- **The ladder.** Each `iterations/NNN/summary.json` records `builds`
  (the builder sessions so far), `rung` (the effort that build ran at, or null
  with no ladder or a rung with no effort), `rung_model` (the model a
  `--ladder` rung put it on, or null for `--builder-model`), `climbed`
  (`check_failed`, `critic_rejected`, `prefilter_rejected`, or null when it
  didn't climb), and
  `effort_ignored` (its provider dropped the effort), and a seat's record says
  `effort_ignored` too when its effort was dropped; the builder's record names
  the model it ran on. The run's `summary.json` carries `comparison.rungs`, each
  iteration's effort in order, `comparison.rung_models`, each iteration's rung
  model beside it, and `comparison.ladder_flat`, true when every build ran on
  one model at one effort, a rung with no model counting as
  `--builder-model` and an ignored effort as the provider's own
  ([The effort ladder](#the-effort-ladder),
  [The model and effort ladder](#the-model-and-effort-ladder)).
- **The tester.** With `--tester on`, iteration 1's `summary.json` records
  `tester` (its session, as `builder` and `critic` are), `baseline_check` (the
  check run once before it), `tester_check` (the check run right after it,
  which must fail), `tester_proof` (`newly_red`, `baseline_red`, or null when
  that check passed or didn't run, or on a resume before iteration 1
  finished), and `tester_changes` (what it wrote, measured as `changes` is); every other iteration has them null. The run's
  `comparison.tester_proof` reads the proof back. Every iteration carries `tester_hashes`,
  each file the tester wrote by its content hash after it ran: a build that
  leaves one at that hash isn't counted as a gate edit there, and one that
  changes it is. The critic reads the tester's test too, and its record
  carries `test_findings` when it found the test wanting. A run that passes
  its check before any build has a null `builder` and `check`, ends
  `tester_passed_early`, and says so in `comparison.tester_passed_early`. The
  run's `summary.json` and its `comparison` carry `tester_cost_usd` beside the
  other two seats' costs.
- **The prefilter.** With `--critic-prefilter`, each iteration's `summary.json`
  records `prefilter` beside `critic`: its session, with its `verdict`, or null
  when none ran. The run's `summary.json` and its `comparison` carry
  `prefilter_cost_usd` beside the other seats' costs
  ([The critic prefilter](#the-critic-prefilter)).
- **The holdout.** With `--holdout`, each scored iteration's `summary.json`
  records `holdout` and keeps its raw output beside it as `holdout.log`, and
  the run's `comparison` carries `holdout_trajectory` and `holdout_final`
  ([The hidden holdout](#the-hidden-holdout)).
- **Older runs.** An older volley kept the same files in the workspace's
  `.volley/`. `volley resume` still finds such a run there, and resumes it in
  place once you pass `--trust-config`, since an older volley signed nothing
  ([Resume](#resume)).

`volley matrix` writes its sweep to `.volley-matrix/` in the workspace, and a
base config's `state_dir` moves each seat's run state as it would any run's.

The trajectory replays in fascicle's bundled viewer — the `fascicle-viewer` bin
ships inside the `fascicle` package; there is no separate viewer package:

```sh
pnpm dlx --package=fascicle fascicle-viewer ~/.local/state/volley/<run id>/trajectory.jsonl
```

## Environment variables

See [.env.example](./.env.example): `VOLLEY_CLAUDE_BIN`, `VOLLEY_AUTH_MODE`,
`VOLLEY_LOG_LEVEL`, `VOLLEY_NO_COLOR`, `VOLLEY_PRICING_PATH`,
`ANTHROPIC_API_KEY` (which only `VOLLEY_AUTH_MODE=api_key` hands the Claude CLI,
with a billing-meter warning), each seat's base URL
(`VOLLEY_OLLAMA_URL`, `VOLLEY_LMSTUDIO_URL`, `VOLLEY_OPENROUTER_URL`), and
`OPENROUTER_API_KEY` for [OpenRouter](#openrouter) seats. The builder's ladder
can come from `VOLLEY_EFFORT_LADDER` or `VOLLEY_LADDER`, and the critic's effort
from `VOLLEY_CRITIC_EFFORT`, each below its flag and config key. Every run reads
`XDG_STATE_HOME` for its default state root, and `XDG_CONFIG_HOME` for where
it keeps the key it signs run configs with.

## Development

```sh
pnpm install
pnpm test          # vitest
pnpm typecheck     # tsc --noEmit
pnpm check         # checkride — volley dogfoods its own definition of done
pnpm build         # tsdown → dist/
pnpm diagram       # draw the flow from src/flow.ts with describe.diagram
```

Live smoke tests against the real `claude` CLI and real checkride are opt-in:

```sh
VOLLEY_LIVE=1 pnpm test
```

The local-builder live test needs a running local runtime, so it gates on an
extra opt-in naming the provider that is actually up:

```sh
VOLLEY_LIVE=1 VOLLEY_LIVE_BUILDER_PROVIDER=ollama \
  VOLLEY_LIVE_BUILDER_MODEL=qwen3-coder:30b pnpm test
```

## Relationship to ridgeline

volley is a deliberate sibling to
[ridgeline](https://github.com/robmclarty/ridgeline), not a replacement. ridgeline
fixes plan/build/evaluate as three phases with strong context boundaries;
volley collapses planning into the builder's autonomy and makes evaluation
fully pluggable. Same substrate (fascicle), different opinions.

## License

[Apache 2.0](./LICENSE)
