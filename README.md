# volley

![volley: turn a goal into code and an evidence-backed verdict](./hero.svg)

[![CI](https://github.com/robmclarty/volley/actions/workflows/ci.yml/badge.svg)](https://github.com/robmclarty/volley/actions/workflows/ci.yml)

A build step that turns a goal into code and an evidence-backed verdict. A
builder, an agent with autonomy over your workspace, makes the change. Under
`--verify always`, other seats, each fresh and unable to change the build, say
what the goal requires, write tests that fail first, and run the product
against each item, recording the command and what they saw. The harness, not a
seat, tallies the verdict, so a "satisfied" names the evidence behind it.
Without the flag, volley runs its original **builder/critic loop**: a builder,
a deterministic check and a read-only critic, round after round, until both
pass.

New here? [`docs/`](./docs/README.md) explains the system with diagrams:
[how it works](./docs/how-it-works.md), [why](./docs/why.md),
[getting started](./docs/getting-started.md),
[security and sandboxing](./docs/security.md),
[runciter](./docs/runciter.md) and
[similar tools](./docs/comparison.md). This README is the full reference.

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
- **The full run is unproven.** Whether `--verify always` ends right more
  often than a plain retry at the same cost is still being measured, so the
  builder/critic loop stays the default. Each real full run is recorded in the
  [real-use ledger](#the-real-use-ledger), where you mark it right or wrong.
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

volley has two runs. The default is the builder/critic loop drawn below. The
[full run](#the-full-run---verify-always), `--verify always`, has six parts: a
contract of at most 12 items, tests written red first, the build, a read-only
review, a verifier that runs the build against each item, and a verdict the
harness tallies into one of four statuses. `volley verify` runs the contract
and the verifier alone, once, on a build already made
([Verify a fixed build](#verify-a-fixed-build)). Three callers reach the full
run: [plumbbob](#run-volley-from-plumbbob), [runciter](#run-volley-from-runciter)
and [Zed](#the-full-run-from-zed).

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
is refused beside it, and so is `volley critique`. The critic's seat flags are accepted and unused, and a dry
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

### Retired: `--tester` and `--critic-prefilter`

`--tester` and `--critic-prefilter` are refused, with exit 5, whatever value
they get. In a config file or the environment, `--tester`'s `on` and any
`critic_prefilter` value other than `off` are refused the same way. The full
run ([`--verify always`](#the-full-run---verify-always)) replaces both. It
writes a failing test for each contract item before the first build, checks
each on the seed and locks the ones it keeps. It has a verifier run the build
in a throwaway copy, and the harness re-runs what it claims, in place of a
cheap judge before the critic.

An older run's config that recorded `off` for either still resumes, and reads
as if it had recorded nothing. A resumed run whose config recorded the tester
on, or a prefilter, is refused.

### The hidden holdout

`--holdout <command>` scores each build with tests no seat ever sees, so a run
carries a quality number that doesn't come from the builder or the critic. It
measures, and never gates.

- **When it runs.** After every iteration that built, whatever the check and
  the critic said: a red check, a build sent back, and a build that crossed the
  cost cap are all scored. It runs after the critic, before the iteration is
  archived, and before a `--worktree` run's worktree is torn down. An iteration the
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
  the copy. The one exception is the workspace's install under `--worktree`:
  the copy's top-level `node_modules` is a real directory with one link for
  each entry of the workspace's (less the scratch tools write there, `.vite`,
  `.vite-temp` and `.cache`, which are made in the copy), and a link anywhere
  in the build that leads into that install, as a package's mirrored
  `node_modules` holds, comes along pointing at it, so the holdout has the
  build's dependencies. Any other link, one that leads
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
  real build root, or into a package of the workspace's `node_modules` through
  the links a `--worktree` copy keeps, writes past the copy; under `--worktree`, the copy
  shares the worktree's git index and refs, so one that changes git state
  changes the real one. A copy left behind by a volley killed outright
  (`kill -9`) stays in the temporary directory until the OS clears it. `volley
  critique`, `volley acp` and protocol mode refuse it.

### The full run (`--verify always`)

`volley run --verify always` replaces the critic with seats that check the
build by running it, and the harness, not a seat, tallies the verdict. It is
opt-in: `--verify never`, the default, is the run described above, and
`--verify auto` is refused until there is data for what it should key on.

- **The seed gate.** Before any seat is called, the harness runs the check
  once on the workspace as it stands, started as every later check is. A gate
  that is red there stops the run with exit 5, naming what failed and where
  its output is kept (`seed_gate/` in the run's state directory), so a gate no
  builder can fix costs nothing. When making the gate green is the goal, as
  with a failing test you want fixed, pass `--seed-gate red-ok` and the run
  goes on. It keeps which checks failed on the seed, and when the first two
  rounds each end on a failed check with exactly those, the builds haven't
  moved the gate, so the run stops as `needs_person` (exit 9), saying the gate
  was red before the build and the same checks are still red; a round that
  changes which checks fail keeps the run going. A run with `--check none`
  has no gate to check, and a resumed run checked when it began. Under
  `--protocol runciter.run/1` a red seed ends as a `seed_red` `RunOutput`
  with exit 0 instead ([Run volley from runciter](#run-volley-from-runciter)).
- **The contract.** Before anything is built, a contract seat reads the goal
  (and `--criteria`, which is optional here) and a throwaway copy of the
  workspace, and drafts at most 12 items in keyframes form. They are written
  to `contract.json` and `contract.md` in the run's state directory.
- **Your items.** `--items <file>` hands the contract items you already have.
  A file in keyframes form, such as a `keyframes context` slice, gives its S
  and C items with their ids and slugs, and its headings and other items are
  passed over; any other file gives one scenario item per non-blank line
  (`S1`, `S2` and on), such as a plumbbob step's `proof:` lines, less each
  line's list marker. A plain line that opens with `C:` is a constraint
  instead (`C1`, `C2` and on, its text the rest of the line): something that
  must keep working, such as `C: pnpm check still passes`, whose pass may
  pass on the seed too and is kept as a guard rather than left not verified.
  Every item keeps its text word for word and comes first,
  in your order, and the contract seat drafts only what the goal still lacks,
  up to the cap of 12 counting yours. `--json`'s `verify.items` then holds a
  result for each of your items in that order, the seat's after them. Refused
  (exit 5): `--items` without `--verify always`, beside `--criteria`, or
  under `--protocol`; a file that holds no item; and more items than the cap.
- **Red-first tests.** A tester writes one test per item in a copy of the
  seed. The harness keeps only the tests that fail there, locks the visible
  ones, and hides a share (below). A kept visible test is part of the work:
  the tester is told to put it where the project's own tests live and write
  it the way they are written, it stays in the workspace when the run ends,
  and the summary and `--json` list its files by path as `tester_files`,
  never a hidden one's. Commit it with the build, or delete it yourself;
  volley removes none.
- **Each round.** A fresh builder gets the goal, the contract and the visible
  tests, then the check runs, then the hidden tests, then, on a green gate
  whose hidden tests passed, a fresh verifier with a shell in a copy of the
  build tries each item. The harness re-runs every command the verifier
  recorded in clean copies before it counts anything. A `fail` it confirms
  goes to the next builder under `CONFIRMED FAILURES`, with the command and
  what it showed. A command it refutes is logged in `refuted.json` and never
  runs again. A `pass` counts only when its command also fails on a clean
  checkout of the seed (the run's baseline commit), as a red-first test
  must: one that exits 0 there too, say a `node -e` that re-implements the
  function inline, never touched the build, and its item stands at
  `cannot_verify`, named in the reasons and in its evidence file as
  `passes_on_seed`. A constraint item's `pass` that holds on the seed is
  kept as a guard and named so. A run with no baseline commit can't check
  this, and every `pass` in it stands at `cannot_verify`.
- **Review.** Before the verifier, each round runs a fresh read-only review
  seat over a copy of the build. It reads the goal, the contract and the diff,
  and names leads, each on a line the change added; the harness drops any
  other. The verifier is handed the leads to reproduce. A lead it turns into a
  failure the harness confirms blocks like any other. Every other lead goes to
  the run's ledger (`lead_ledger.json`, and `ledger` in the summary) and never
  sends work back, so a run whose only findings are ledger entries can end
  satisfied. A round with no diff skips the review.
- **A standing test the builder changed.** A test that was in the workspace
  before the run isn't locked, as the tester's are, and a build can make the
  gate green by weakening one. So when a build changed or deleted a gate file
  the seed had, the harness runs the check once more, with no model call, on
  a throwaway copy of the build with those files put back as the seed had
  them. A check that is red there while the build's own is green is named in
  the verdict's reasons, and `verify.standing_tests` in `--json` and
  `summary.json` carries the files, the failing checks and the tail of the
  output, with the whole of it under `standing_tests/` in the run's state
  directory and the record in `evidence/standing-tests.json`. A green one is
  recorded as an edit that changed nothing the seed's tests saw. It is a
  report and never a refusal: the status and the exit code stay as they were,
  because the harness can't tell a weakened assertion from a test the goal
  had to change, and both read red. Every gate file goes back together,
  `package.json` and the check's config included, so a build that needed a
  new script or setting there reads red too. The seed is the baseline
  commit, so in a workspace that was dirty when the run began, without
  `--worktree`, an uncommitted test edit of yours counts as the build's.
- **Rounds.** Three from the seed unless `--max-iterations` says otherwise.
  From the second verified round, the harness re-runs every recorded command
  in clean copies before any model call: a `pass` that now fails opens its
  item as a confirmed failure, and the verifier is handed only what is open
  and the diff since the last verified round. Under `--worktree`, a run that
  uses its rounds with the work not accepted, or sees the same failure two
  rounds running, restarts once from the seed with the locked tests and a
  fresh builder, for as many rounds again. Without a worktree nothing in your
  workspace is reset or committed, and the run stops at the cap.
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
  take, without `--worktree`), or under `--seed-gate red-ok` the first two
  rounds left the seed's failed checks red; its summary's first line after
  the status, and `needs_person` in `--json`, say why. A gate edit and the cost cap end it as they end any run.
- **An item that names the gate.** A `claude_cli` verifier's sandbox is
  tighter than the gate's, so a project's whole check can fail there for
  reasons that are the sandbox's (a test that writes to a fixed `/tmp` path, a
  tool that binds a Unix socket). When the verifier gives `cannot_verify` for
  an item and its command is exactly the run's gate (checkride as volley
  starts it, your `--check` command as written, or a package script such as
  `pnpm check` whose whole body is one of those), the item takes the result of
  the gate the harness itself ran green that round, and the verdict says so.
  It is held as any pass is: counted where the gate was red on the seed, kept
  as a guard for a constraint where it was green there too, and left not
  verified for a scenario. A `pass` or a `fail` the verifier claims is re-run
  as ever.
- **A command the verifier can't run.** A browser, a container or a simulator
  doesn't start in a `claude_cli` seat's sandbox: headless Chromium there
  can't read its own files, and macOS then refuses a service it registers,
  whatever the sandbox is told to allow. The gate check and the harness's own
  re-runs are held only out of the state root, and all three start there. So
  the verifier has a fourth thing to say, `hand_over`: it wrote a command that
  decides the item and couldn't run it where it is. The harness runs that
  command as it runs a `pass`, once in a clean copy of the build, and once on
  the seed. One that exits 0 on the build, and not on the seed, is a `pass`,
  and the verdict names it as resting on the harness's run and not the
  seat's; a constraint's that holds on the seed too is kept as a guard. Any
  other stays `cannot_verify`. A handed-over command never becomes a `fail`
  and never sends a build back, since the seat didn't see it run and a
  non-zero exit may be the command's own fault. Nothing about it is a
  browser's: whatever runtime the gate can start, the verifier can get
  evidence from, with nothing to configure per project. The builder's own
  shell is as tight as the verifier's, so a full run's builder is told not to
  run a test that launches one, and learns what failed from the gate.
- **Reasons to look.** The summary, `--json` (`attention`) and stderr list
  each reason a person might want to look at the run, from a fixed set of
  five kinds, each with where to look:

  | kind | what the harness saw | where it points |
  | --- | --- | --- |
  | `standing_test` | the gate is red with the seed's form of a gate file the build changed put back | `evidence/standing-tests.json` in the run's state directory |
  | `review_lead` | a review lead the verifier did not turn into a confirmed failure | the lead's file and line |
  | `cannot_verify` | an item at `cannot_verify`, or one the verifier gave no result for | the item's id |
  | `contract_changed` | an item amended during the run | the item's id |
  | `dependency_manifest` | the build changed a dependency manifest or its lockfile (`package.json`, `pnpm-lock.yaml`, `Cargo.toml`, `requirements.txt` and the like, known by file name) | the file's path |

  A run that raised none carries an empty list and prints `attention: none`.
  volley sets no threshold: a reason never stops a run and never changes its
  status or its exit code, so whether to stop for one is the caller's rule,
  per task. Two limits today. Nothing in a run amends its contract yet, so
  `contract_changed` is wired and tested but can't fire. And a manifest is
  known by its name alone: an edit to a `package.json` script reads the same
  as a new dependency. A resumed run measures its changed files from where
  it resumed.
- **The seats.** `--verify-provider`, `--verify-url` and `--verify-model`
  set the contract, tester and verifier seats, each defaulting to the
  critic's value; `--contract-model`, `--tester-model`, `--verifier-model`
  and `--review-model` override one seat. `--tester-model` is read only here. A critic preset
  beside the flag is refused (exit 5), since no critic runs. Each seat's spend is in the
  summary: `contract_cost_usd`, `tester_cost_usd`, `verifier_cost_usd`.
- **The prober (`--probe`, off by default).** The contract is one reading
  of the goal, and the verifier checks that reading: an outcome the contract
  seat missed is one the verifier is never asked about. With `--probe`
  (config `probe`), each wide verifier round has a second fresh session of
  the verifier's seat, in a copy of its own under the same shell, told to
  break the build against the goal's own words. It is never shown the
  contract. It reports only findings, each with a command, and they join the
  verifier's findings beyond the contract: the harness re-runs each one in
  clean copies, a confirmed one sends the build back with its text and
  what was seen, and one that doesn't reproduce is thrown out. The builder
  is never shown a prober's command or what it printed: a check a builder
  can read is one it can build to, so the command stays the harness's, as a
  hidden test's does. The prober runs once, on the wide round, and its
  confirmed findings are the bar: each later round re-runs them and adds
  none, so the bar a build is held to stops moving. Probing again after each
  fix was tried by hand: every probe found more, on a nearly right build
  too, and the later fix rounds lost as many hidden cases as they gained.
  A finding whose command still fails after a fix is put to the prober's
  seat once, in a copy of the fixed build, to rule on: `stands`, and its
  reason is what the builder then reads; `rewrite`, with a new command the
  harness runs, which closes the finding if it exits 0 and replaces the old
  command if it fails twice; or `withdraw`, which drops it. The call adds no
  finding. It is there because a hidden command can insist on one remedy: a
  builder that closed a defect by refusing the bad input failed a command
  that expected the input handled, three rounds running.
  It runs on the verifier's model, its spend is counted in
  `verifier_cost_usd`, and each round's record holds it under
  `verification.probe`. It was added after one comparison on 2026-12-02: on
  a task where a bare session and a full run both kept the same defect, a
  session told to break the build from the goal alone showed it on both
  builds tried, on opus and not on sonnet. Inside a run it has not yet
  raised that task's score: the first live run with it, which probed only
  the first round and showed the builder each command, scored 28 of 36
  where the run without it scored 27, and withholding the command came of
  that run. `volley verify --probe` adds the same pass to a
  verify of a build already made.
- **The lean run (`--lean`, off by default).** `--verify always --lean`
  (config `lean`) drops every seat but two. No contract is drafted, no tester
  writes tests, and neither the review seat nor the verifier's pass over
  items runs. A round is the builder, then the gate. After the first green
  gate the prober attacks the build once, and the findings the harness
  confirms are the bar. The builder hears each in words, without its
  command, and each later round is the builder, the gate and the harness's
  re-run of that bar, with no model call but the builder's, until every
  finding's command passes or the rounds run out, with the one ruling call
  above for a finding a fix left failing. Its rounds are counted from the
  probed round, so rounds spent reaching a green gate leave the fix its
  budget. A probe that shows nothing ends the run `satisfied` after one
  round. The verdict then rests on the
  gate and on what one probe found: it says nothing about what the prober
  didn't try. `--lean` turns `--probe` on, is refused without
  `--verify always` (exit 5), and its seed gate, cost cap and holdout are
  the full run's. **Guards (`--pin`, `--items`).** A goal seldom says what
  must not change, and a fix for a real finding can change it: in two lean
  runs a fix for colliding run ids changed how every run id is made, the
  gate stayed green, every finding passed, and the run ended `satisfied`
  two hidden cases down. With `--pin` (config `pin`), before the first
  build one session of the verifier's seat, in a copy of the code as it is,
  writes checks of how the code beside the change behaves today. The
  harness runs each on a clean copy of the same code and keeps those that
  exit 0. The builder is told from its first prompt what must still hold,
  in words; the commands stay in the run's state directory. Every verified
  round re-runs them with no model call, and one that stops passing sends
  the build back as behaviour its work changed. With `--items`, a lean run
  pins each of the caller's constraints (its `C` items) the same way, with
  or without `--pin`; its scenario items are not read. A guard the goal in
  fact requires changing can't be passed, and the run then stops for a
  person on the same failure twice: no ruling is made on a guard yet.
  `--pin` is refused without `--lean` (exit 5). Whether pinning protects
  what it is for is not measured yet. It came of six full runs on
  one task on 2026-12-02 and 2026-12-03, three of which the contract, the
  tester's own files or a stalled session ended before any verification,
  and of a hand-run build, probe and fix that scored higher than any of them
  on the hidden suite at under half the cost. What the lean run itself
  scores is not measured yet.
- **A lean run with a spec (`--spec`, off by default).** `--lean --spec`
  (config `spec`) puts a larger model in front of the builder. Before the
  first build the contract seat, on the seats' model, turns the caller's
  goal into items and writes a brief for the builder: what to build, where
  it goes, the steps, the rules that are easy to miss and how to check the
  work. The tester then writes a failing test for each item, as in the full
  run. The builder gets the caller's goal whole, then the brief, then the
  items, and is told that where the brief and the goal differ, the goal
  wins. The gate and the hidden tests judge the items, the prober still
  attacks the build against the goal's own words and is never shown the
  brief, and no review or verifier pass runs. The intent is a small or local
  builder following a large model's instructions; whether that beats the
  lean run alone is not measured yet. Refused without `--lean` and beside
  `--pin` (exit 5). A test the tester wrote that the goal contradicts still
  stops the run for a person: nothing amends a test yet.
- **A stepped build (`--steps`, off by default).** `--lean --spec --steps`
  (config `steps`) is for a small builder that does badly in one long
  session. The spec seat also returns the build as two to eight steps, each
  written to stand alone. Each round until they are done is one step in a
  fresh session: the builder is shown the goal, the brief, its one step,
  and a ledger the harness keeps of the steps before it (what each asked,
  what its session said as it finished, the files the build had changed,
  and how the check stood). A step need not leave the check green, so a
  stepped round's failed check goes in the ledger in a word and its output
  is not handed on. The hidden tests and the prober wait for the last step,
  and `--max-iterations` counts from the round after it. This puts part of
  the planning in the harness, where volley otherwise leaves it to the
  builder. When a verified round's tally then fails, the verifier's seat
  lays the fix out the same way: handed each confirmed failure in words,
  never a recorded command, it returns one to three steps that the next
  rounds do one a session, and the harness re-runs its recorded commands
  after the last. A run gets at most six fix steps. On one task a qwen3.8
  27B builder reached a green gate in 13 minutes stepped, against 117 with
  the brief alone; one run each, so the size of the gain is not settled.
  Refused without `--spec` (exit 5).
- **Resume.** A resumed full run keeps its contract, its tests and its
  refuted commands, so neither the contract seat nor the tester runs again.
- **Where it runs.** On the host with a `claude_cli` builder; in volley's
  container with a local or OpenRouter builder (below); and from Zed under
  `volley acp`, where a person approves each command
  ([The full run from Zed](#the-full-run-from-zed)).
- **What it leaves running.** A sandboxed `claude_cli` builder's session, the
  verifier's, and the commands the harness runs itself (the gate check, a
  test in a throwaway copy) carry `VOLLEY_RUN_ID`, a mark made of the run id
  and a nonce of this volley process's own, and so does everything they
  start. When the run ends volley stops every process of yours that still
  carries that mark, SIGTERM and then SIGKILL two seconds later, and says so
  in one `strays:` line: a browser a test runner launched into a process
  group of its own and never closed is the usual one. Only a process with
  the mark in its environment is signalled, never volley or its parents, and
  never the seats of another volley working under the same run id. Its
  limits: on macOS the look is one `ps` call, which a Seatbelt sandbox around
  volley itself refuses, and Apple's own binaries show no environment to it;
  a seat on a provider other than `claude_cli` isn't marked. On Linux it
  reads `/proc`. `volley verify` does the same.
- **What it proves.** A verdict is only as good as its contract and the
  commands the verifier ran, and both come from models. The contract can miss
  what you meant, and an item at `cannot_verify` was never shown to hold.
  Read the contract and the evidence files the summary names before you rely
  on a `satisfied` for anything that matters.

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
  sandbox's carries the same blocks. Beyond the build root its shell reads
  corepack's cache, as the verifier's does (left off when it is or holds the
  state root), and its `XDG_CONFIG_HOME` and `NPM_CONFIG_USERCONFIG` point at
  nothing, so the `pnpm` shim runs there without your pnpm config or the
  `auth.ini` beside it. A `pnpm install` from a registry, or a toolchain
  under `$HOME`, won't run in that shell.
- **Inside the container**, a local or `openrouter` builder's every shell
  command starts through a small launcher
  ([`src/landlock_launch.py`](./src/landlock_launch.py)) that puts it under
  [Landlock](https://docs.kernel.org/userspace-api/landlock.html) with the
  state root out of reach: it can't read, list or write anything beneath
  `/state/volley`, by any path, a symlink or `/proc` included, and the
  hidden tests' copies sit there too. The cost is that the shell can't list
  `/` or `/state`. The run checks at startup that the kernel has Landlock and
  that a confined shell can still read the workspace, and refuses (exit 5),
  naming why, before anything runs unconfined. Docker Desktop's file share
  on macOS fails that second check: Landlock refuses every path on a
  bind-mounted macOS folder, so on a Mac start the run with `volley contain`
  (below), or put the workspace on a native Linux mount. A `claude_cli`
  builder in the container is refused, since its shell is Claude Code's own.
  A run without `--verify always` starts its shell as it always has.
- **On a Mac: `volley contain`**, the hidden tests held on the host. Run on
  the host, it starts the builder's container itself, and no hidden test, its
  path or its output ever enters that container:

  ```sh
  volley contain --mount "$PWD/examples/all-local" --run-id "$RUN_ID" -- \
    --config /workspace/volley.config.ts --workspace /workspace/workspace --verify always
  ```

  The args after `--` are the run's, as you'd pass them after the image tag
  (`-- resume <run id>` resumes). The builder's container gets the run's
  state as before, a `requests` folder it may write, and a `replies` folder
  it may only read. It drafts the contract, then asks for the tests: the host
  half runs the tester and the seed check in a seat container of its own,
  over the build mounted read-only, keeps the hidden share under
  `<state root>/.host-half/<run id>/`, and replies with the visible tests and
  each hidden item's id and text. After each green gate it runs each hidden
  test alone in a container of its own, with no network, the build
  read-only and a private copy of it to run in, keeps the output, and
  replies with the counts. Both sides take a fingerprint of the build, and a
  reply about another build fails the run rather than count. Under the host
  half the builder's shell and the check start as they do without the flag,
  since nothing hidden is in their container. The flags: `--mount` (bound at
  `/workspace` in every container), `--image`, `--network none|allowlist`
  (the hidden tests' containers always have none), `--model-host`,
  `--store-volume` (or `none`), `--state-dir` and `--run-id`. It needs the
  image built from this tree and the run's other prerequisites (the
  network, the store, the workspace's install), as the
  [all-local example](./examples/all-local/README.md) sets them up.
- **The gate check's confinement.** The check runs the builder's code, and its
  output reaches the next builder, so under the full run it starts with the
  state root out of reach too: on macOS through `sandbox-exec`, with a
  Seatbelt profile ([`src/seatbelt.ts`](./src/seatbelt.ts)) that denies every
  read, write and exec beneath the state root and every write to the
  directories above it (renaming one would carry the state root out from
  under the rule), and on Linux, on the host or in the container, through the
  same Landlock launcher as the builder's shell. Everything else the check
  does is as before: it runs in the build root with its own environment, and
  its exit code is its own. On a Linux host the check can't list the
  directories above the state root (`~`, `~/.local`, `/`). The run checks at
  startup that the confinement holds with the workspace still in reach, and
  refuses (exit 5), naming why, where it doesn't: no `sandbox-exec`, volley
  already inside a sandbox that forbids another, a kernel without Landlock,
  or a platform with neither. `--dry-run` names the check's confinement. A
  run without `--verify always` runs its check as it always has.
- **The re-runs' confinement.** The harness's own re-runs of a verifier's
  commands start the same way, with the state root out of reach: the
  reproduction check on the build, the re-run of a `pass` on the seed, and
  the regression re-run from the second verified round. Each runs the
  builder's code, and the tail of what a confirmed failure's command printed
  goes into the next builder's prompt, so a build that printed a file under
  the state root would otherwise hand a hidden test over. A command the
  sandbox stops is judged by its exit code like any other, and its evidence
  holds the denial it printed. `volley verify`, which has no builder and no
  hidden test, re-runs its commands as it always has.
- **Refused (exit 5).** A builder off `claude_cli` on the host outside
  `volley acp`, whose shell nothing holds away from the state root; a host where the gate check can't
  be held away from it; a run whose state root is inside the workspace; a
  gate that is red on the seed without `--seed-gate red-ok`; and
  `--hidden-share` or `--seed-gate` without `--verify always`.
- **Limits.** Outside `volley contain` the hidden tests themselves run the
  builder's code with the check's environment and no confinement, since their
  copies sit under the state root, as the holdout does. Code written to copy
  what it finds there to a place the next session reads would carry a hidden
  test to the builder. Under `volley contain` each runs in a container with
  the build read-only and no network, so there is no such place.

### The flow

Under the hood the loop is one [fascicle](https://www.npmjs.com/package/fascicle)
composition in [`src/flow.ts`](./src/flow.ts), and fascicle's `describe.diagram`
draws it straight from the code. It shows what the sketch above leaves out: the
branch that skips verification once the builder alone crosses the cost cap, the
critic's retry-then-tool-less
fallback on every provider but `claude_cli`, the
[hidden holdout](#the-hidden-holdout) that scores each build, the
[hidden tests](#hidden-tests-under---verify-always) that run after a green gate,
and the guard that decides when the loop stops.

<!-- flow diagram: pnpm diagram -->
```text
volley                                loop: one round per iteration, up to max_iterations
├─ iteration                          sequence
│  ├─ build                           open the iteration, run the builder, measure the change
│  │  └─ builder                      model call: one agentic session in the build root
│  ├─ verify                          branch: did the build alone cross the cost cap, or flag a test conflict?
│  │  ├─ then  skip_verify            record the check as skipped and call no critic
│  │  └─ else  sequence
│  │     ├─ check                     the deterministic gate: checkride, a command, or none
│  │     └─ critique                  the read-only critic's verdict and feedback
│  │        └─ critic                 fallback: judge without tools if a critic on any provider but claude_cli keeps dying or runs out of steps
│  │           ├─ retry               one more try after a stream death, on any provider but claude_cli
│  │           │  └─ critic_tools     model call with read-only workspace tools
│  │           └─ pipe                mark the verdict degraded
│  │              └─ critic_toolless  model call judging from the check output and a file list
│  ├─ hide                            branch: did this iteration build to a green gate, with hidden tests kept?
│  │  ├─ then  hidden                 run the hidden tests in copies of the build root; a seat hears only a failed item
│  │  └─ else  no_hidden              no hidden test due this iteration
│  ├─ score                           branch: did this iteration build, with --holdout set?
│  │  ├─ then  holdout                run the hidden holdout in a copy of the build root and archive its output; no seat sees either
│  │  └─ else  no_holdout             nothing to score this iteration
│  └─ record                          archive the iteration and rewrite the run summary
└─ guard  gate                        stop on approval over a green check and passed hidden tests, the cost cap, a gate edit, or a test conflict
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
system prompt. `--lean-seats` (`lean_seats`) runs the critic in a smaller
session. Under `--verify always` it does the same for the contract, red-first
tester and review seats. It adds three things to each seat's argv:

- `--tools` with the seat's exact list: `Read,Grep,Glob` for the critic,
  plus `Edit,Write` for the red-first tester. The critic still holds no write
  tool and no shell, and no seat gets `Bash`.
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
fewer; that was the retired `--tester` seat, on the same lean argv). The saving is about 14,000 tokens a session whatever the prompt, so on
a real review it is a smaller share: about half to two thirds of a 21,000 to
29,000 token session. It wasn't measured on opus. The hand-built lean critic argv
wrote 4,185 on haiku. The full record is
in `research/lean-seats-measurement.md`.

What a lean seat gives up:

- **Claude Code's own system prompt**: its general guidance on working in a
  codebase and using its tools. The seat still sees the working directory
  and its environment, and it still answers the schema. Whether reviews or
  tests get worse without that guidance hasn't been measured yet. It is off
  by default for that reason.
- **The tools it never used**: subagents (`Task`), skills, web fetch and web
  search, and the rest.

Only a `claude_cli` seat has this session. With the critic on `ollama`,
`lmstudio` or `openrouter` the flag would change nothing. A run asking for it there is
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
| `--tester` | retired | Retired: refused with exit 5, any value (see [Retired: `--tester` and `--critic-prefilter`](#retired---tester-and---critic-prefilter)). In a config file or `VOLLEY_TESTER`, `on` is refused and `off` reads as nothing. |
| `--tester-model` | the critic's | The red-first tester's model, under `--verify always` only; refused otherwise (it applies only with `--verify always`). Or `VOLLEY_TESTER_MODEL`, or `tester_model` in a config file. |
| `--critic-prefilter` | retired | Retired: refused with exit 5, any value (see [Retired: `--tester` and `--critic-prefilter`](#retired---tester-and---critic-prefilter)). In a config file, `off` reads as nothing and any other value is refused. |
| `--lean-seats` | off | Run the read-mostly `claude_cli` seats in a smaller Claude Code session that holds only the tools each needs and volley's prompt as its whole system prompt: the critic, and under `--verify always` the contract, red-first tester and review seats too. The builder is untouched (see [Lean seats](#lean-seats)). Refused when the critic isn't on `claude_cli`. `volley critique` takes it too, for its critic. Or `lean_seats` in a config file. |
| `--probe` | off | With `--verify always`: a prober beside the verifier on the wide round, told to break the build against the goal's own words and never shown the contract; each finding it shows by a command is re-run by the harness and, confirmed, sends the build back without that command, and later rounds re-run those findings and add none (see [The full run](#the-full-run---verify-always)). Refused without a verifier (exit 5). |
| `--lean` | off | With `--verify always`: the lean run. No contract, tester, review or verifier pass; a round is the builder, the gate and, once, the prober, whose confirmed findings are the bar every later round re-runs until they pass (see [The full run](#the-full-run---verify-always)). Turns `--probe` on. Refused without `--verify always` (exit 5). |
| `--pin` | off | With `--lean`: a pinner before the first build writes checks of how the code beside the change behaves today; the harness keeps those that pass on the untouched code, re-runs them on every verified build, and sends back a build that breaks one. A caller's `--items` constraints are pinned in a lean run either way. Refused without `--lean` (exit 5). |
| `--spec` | off | With `--lean`: a spec seat before the first build. The seats' larger model turns the goal into items and a brief for the builder, and the tester writes a failing test for each item; the builder gets the goal whole, then the brief (see [The full run](#the-full-run---verify-always)). Refused without `--lean` or beside `--pin` (exit 5). |
| `--steps` | off | With `--spec`: the spec seat also writes the build as two to eight steps, and the builder gets one fresh session a step, shown the goal, the brief, its step and a ledger the harness keeps of the steps before it. The hidden tests, the prober and the round budget start after the last step. Or `steps` in a config file. |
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
| 2 | Max iterations reached without success (under `--verify always`, `not_converged`); for `volley critique`, the critic asked for changes or the check failed; for `volley verify`, the harness confirmed a failure or the check failed; `tester_passed_early` is kept in the table for shape, and only an older run produced it. |
| 3 | Builder, tester or provider error. |
| 4 | Check pipeline error (broken pipeline, not failing checks). |
| 5 | Configuration error. |
| 6 | Critic, contract seat or verifier error (schema validation failed after repair attempts, or the seat's report was refused). |
| 7 | Cost cap reached. |
| 8 | The builder edited the gate and `--fail-on-gate-edit` was set. |
| 9 | Under `--verify always`, `needs_person`: the builder flagged a test as conflicting with the goal or two items as contradicting each other, or the same failure came back in the last two rounds with no restart left to take, or under `--seed-gate red-ok` the first two rounds failed exactly the checks that failed on the seed. The run stops for a person to rule on what it names. |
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

A cross product of models can't compare whole arrangements: a ladder,
seats on different machines, a different effort. `--arms <file>`
takes named arms instead, each a partial config laid over the base config, and
sweeps them beside `--builders` and `--critics` or in place of them. With
`--arms`, neither list is required; if you give one you give both, and their
pairings run after the arms.

```json
{
  "task": "t1",
  "arms": {
    "C0": { "builder_model": "sonnet", "critic_model": "sonnet" },
    "A1": { "builder_model": "haiku", "critic_model": "sonnet", "critic_effort": "high" }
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
`verdict.json` and its evidence files, and its reasons to look (`attention`).
A resumed run appends another line, and the latest wins. Runs without
`--verify always` aren't recorded.

```sh
volley ledger mark <run-id> right    # or wrong, once you have used the result
volley ledger mark <run-id> right --look worth   # and whether you looked
volley ledger                        # every run, its verdict, its mark and its reasons
```

- `volley ledger mark` records your label with today's date. A run already
  marked is refused (exit 5) unless you pass `--force`, which appends a new
  mark that wins over the old one.
- `--look` says whether you looked at the run yourself and whether that was
  worth it: `worth` (you looked, and it was), `wasted` (you looked, and it
  wasn't) or `none` (you didn't look). The same label again with `--look`, on
  a mark that had none, adds the look without `--force`; any other second
  mark needs it. A forced mark without `--look` keeps the look it replaces.
- `volley ledger` prints each run with its reasons to look beneath it, then
  the false-pass count: of the marked runs volley called `satisfied` or
  `satisfied_unverified`, how many you marked wrong. That number is the one
  the full run is judged by.
- It ends on one line for each kind of reason: how many runs raised it, how
  many of those you looked at, and how many of those looks were worth it. A
  kind you look at and find nothing under is noise. The last line counts the
  runs that raised no reason, where a look that was worth it is one no reason
  pointed at. The look is on the run, so a run that raised two kinds counts
  under both. A run recorded before volley listed reasons has them read from
  its run folder, while the folder stands.
- People read both on stderr; `--json` puts the ledger, or the mark, on stdout
  alone. `--state-dir` names a root other than the default.
- `--under <dir>`, in place of `--state-dir`, is for runs that each have a
  state root of their own. runciter gives every run one, at
  `<run_dir>/volley`, so each run's ledger holds that run alone and a count
  over one root counts one run:

  ```sh
  volley ledger --under ~/.local/state/runciter/runs               # every run under it, as one ledger
  volley ledger mark <run-id> wrong --under ~/.local/state/runciter/runs
  ```

  It reads every `ledger.jsonl` within three levels of the directory (the
  directory's own, one in a directory beneath it, and
  `<dir>/<run>/volley/ledger.jsonl`), follows no link, and reads nothing
  deeper. No ledger moves: a mark, and a lesson's `--filed`, is appended to
  the ledger of the root that holds the run, and the mark says which. A run
  id that no ledger there holds, or that two hold, is refused (exit 5), and
  for the second `--state-dir` names the one you mean. The path above is an
  example: point it at wherever your runs' directories are kept.

A run you mark can keep a lesson: what it got wrong, in a sentence a later
run could be held to. Every seat starts fresh, so a mistake you correct once
is made again unless the project's own files say otherwise.

```sh
volley ledger mark <run-id> wrong --lesson "The importer never writes outside the data directory."
volley ledger lessons                    # each unfiled lesson, as a proposed item
volley ledger lessons --filed <run-id>   # once you have filed it
```

- `--lesson` keeps the text with the run's mark. The same label again with
  `--lesson`, on a mark that had none, adds it without `--force`.
- `volley ledger lessons` prints each lesson no one has filed with its run,
  its workspace and a proposed item in keyframes form, such as
  `- **C? (importer-never-writes-outside)**: …` with a `because:` line naming
  the run. `C` or `S` is a guess from the wording, the slug is the lesson's
  first words, and the number is left as `?` for the project's own.
- You file it by hand: a checkable lesson as a C or S item in the project's
  `keyframes.md`, which comes back to a run through `--items`, and a habit as
  a line in its `AGENTS.md`, which a builder already reads. volley writes
  neither file and nothing under a workspace, since a rule no person approved
  would be one seat steering the next.
- `--filed <run-id>` records that you filed it, which takes it off the list.
  volley takes your word and checks no project file. A forced mark with
  another lesson puts the run back on the list.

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
  only its copy, and beyond it reads corepack's cache alone (`COREPACK_HOME`,
  else `node/corepack` under `XDG_CACHE_HOME` or `~/.cache`), so a command
  that starts with the `pnpm` shim runs; a cache that is or holds the state
  root is left off. Its `XDG_CONFIG_HOME` and `NPM_CONFIG_USERCONFIG` point at
  nothing, since your own pnpm and npm config (and the `auth.ini` beside it)
  are not the seat's to read. In a `--worktree` run whose `node_modules` is
  the workspace's, linked, its commands get
  `pnpm_config_verify_deps_before_run=false`, as the check and the harness's
  re-runs do, so `pnpm check` in the copy doesn't try an install. npm's cache
  is `node_modules/.cache/npm` in the copy (`NPM_CONFIG_CACHE`), since
  `~/.npm` is out of reach and `npm pack` won't run without one, and npm's
  update check is off (`NPM_CONFIG_UPDATE_NOTIFIER=false`). Two things a
  project's check may do are still refused there: a write to a fixed path
  outside the copy and the sandbox's own temporary directory (`/tmp/x`,
  say, where `$TMPDIR` would do), and a Unix socket, which a command can't
  bind anywhere, so the `tsx` command line doesn't start. A check that
  does either fails in the seat's copy though the gate was green. On macOS its commands may bind ports on localhost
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
  `--probe`, `--gate-paths`, `--state-dir`, `--run-id`, `--dry-run`, `--json`, and the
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
and each move costs one re-read of the shorter prompt. The stubbed results
are where the builder learned the code, so with the trim on it also gets a
`note` tool and is told to note what it finds, decides and finishes. A note is
never stubbed, and on the turn a boundary moves the request ends with the
notes so far. Half the model's context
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
2. Mount it at `/state/volley/<run id>`, over a tmpfs at `/state/volley`.
   That's `SANDBOX_STATE_ROOT` (the image sets `XDG_STATE_HOME=/state`, a
   top-level path of its own, so the full run's Landlock rules can leave it
   out), and `run_state` on `sandbox_run_args` renders both flags. The tmpfs
   is where the full run's hidden tests are copied to run, and it leaves with
   the container.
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

The worktree gets the workspace's `node_modules` as a real directory with one
link for each entry of the install, so the check and the builder can run the
project's tools without an install. The scratch directories a tool writes
into (`.vite`, `.vite-temp`, `.cache`) get no link: vitest, say, makes its
`node_modules/.vite-temp` in the worktree, where a sandboxed builder may
write, and nothing is written through a link into your install. In a
workspace of packages (pnpm, npm or yarn), each package with an install of its
own gets its `node_modules` mirrored at the same path too, a package being a
directory with a tracked `package.json`. A package's mirror is a real
directory as well: a link to another package of the workspace points at that
package in the worktree, so the build is what resolves, every other link
points at the workspace's install, and `.bin` is copied. One that can't be
mirrored is named in a warning before the seed gate runs. The mirrors are
volley's, not the builder's work: they are left out of the change report,
the archived patch, `--git` checkpoints and the salvage commit, which would
otherwise record links to the workspace's absolute path, whether the repo
ignores `node_modules` or not; a restart makes them again; and teardown
removes them and nothing they point at. The same holds outside `--worktree`
for a package's `node_modules` that holds no tracked file: it is an install,
and no checkpoint commits it. Under pnpm 11 the
mirror has a second cost. pnpm records the project's root in
`node_modules/.pnpm-workspace-state-v1.json`, so in the worktree `pnpm exec`
judges the install out of date and tries to reinstall, which wants to remove
the directory and aborts without a terminal, so a check that runs through `pnpm exec`
(checkride's does) fails before it starts. When the build root's `node_modules` is
volley's mirror of the workspace's, volley sets `pnpm_config_verify_deps_before_run=false`
for the check and for the builder's shell, including a `claude_cli` builder's
session, so `pnpm exec` runs against the install as it stands. Nothing is set
without `--worktree`, or when the worktree has no mirror of the workspace's
install (none to mirror, an install of its own, or a directory a build made
in the mirror's place). It sets this one variable
only: a check that runs `pnpm install` itself still sees the worktree as another
project. The critic is not given it.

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

### Calibrate a model server

A local turn costs what its server makes it cost, and that differs by model
and machine. `volley calibrate` measures it and suggests settings:

```sh
volley calibrate --model qwen3.8:27b-mlx --url http://192.168.1.20:11434
```

It runs one conversation that grows by a block of the workspace's own files
each turn, the way a builder's session grows by a tool result, and records:

- how fast the server reads a request, at the start and at depth;
- how fast it writes;
- how many characters this text runs to a token;
- the deepest session a later turn resumed from. A turn whose first token
  takes much longer than its new block alone was read again from further
  back, and two in a row end the session.

From those it suggests, in the order to try them:

1. freeing memory on the server, or a smaller model, when it found a limit on
   what the server resumes;
2. a `--builder-trim-history` value that holds a session to 70% of that depth,
   given in the trim's own count of four characters a token;
3. a `--builder-max-output-tokens` value of about three minutes' writing;
4. whether reading a whole session again fits the 1,800 s volley waits for a
   local model's first token.

Change one thing, then calibrate again: each calibration is kept under
`<state root>/calibration/` and the next one prints what moved since. `--step`
(default 8,000 tokens) sets what each turn adds, `--max-tokens` (default
80,000) how deep to go, and `--budget` (default 45) the minutes after which no
further turn starts. A calibration to 80,000 tokens reads at least that many,
so on a machine that reads 100 a second it takes a quarter of an hour or more.
`--json` prints the calibration, its suggestions and the last one on stdout.

It measures and suggests; it changes no setting, and a run doesn't read the
kept calibration. It works on Ollama only, whose API reports token counts and
durations, and it takes the server as it finds it: calibrate while a build is
using the same server and both are slowed. It doesn't measure how much a model
reasons before it acts, and volley has no setting for that.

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

## Run volley from plumbbob

A [plumbbob](https://www.npmjs.com/package/plumbbob) build step already says
what done means, in its `proof:` lines and in the slice of `keyframes.md` its
seam touches. `--items <file>` hands those to the full run's contract as the
caller's items, word for word, and the contract seat drafts only what they
lack:

```sh
npx @robmclarty/keyframes context src/ledger.ts > items.md
volley run --verify always --items items.md --prompt @step.md --worktree
```

A keyframes-form file keeps its S and C items with their ids and slugs and
passes over everything else; any other file gives one scenario item per line,
so the step's `proof:` lines can go in as they are, and a line that opens with
`C:` gives a constraint, for what must keep working. Each item comes back in
`--json`'s `verify.items`, in your order, with its status, the command that
showed it and what that showed ([Your items](#the-full-run---verify-always)).
volley never commits or resets in your workspace, so the restart needs
`--worktree`, and plumbbob's checkpoint stays the one commit on the step.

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
`--builder-max-tool-calls`, `--builder-max-output-tokens`, `--allow-unsandboxed-builder`, `--critic`, `--check`,
`--max-iterations`, `--max-cost-usd`, and `--state-dir`. It
has no tester seat: `--tester` is declared only to be refused, and
`--tester-model` is gone. It doesn't offer `--holdout`: the editor shows each turn and its summary, so
nothing would stay hidden.

It refuses these before serving, each with exit 5:

| Refused | Why |
|---|---|
| `--worktree` | A sibling worktree sits outside the project the editor has open. |
| `--git` | It commits to the open repo after every phase, which no permission prompt covers. |
| `--json` | Stdout carries the protocol alone. |
| a `claude_cli` builder | The Claude CLI runs its own tools under its own permission model, so its edits would never reach the editor's prompts. |

A `claude_cli` critic is allowed: it only reads, and it runs on the host, where
its login works. Its `--check auto` resolves against the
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

### The full run from Zed

`volley acp --verify always` makes each prompt a
[full run](#the-full-run---verify-always): a contract, red-first tests, then
rounds of build, check, review and verifier, with the verdict tallied by the
harness. The prompt is the task, and its contract takes the criteria's place.

- **Every command asks.** The builder's `run_command`, the check and the
  verifier's `bash` each ask first, by the same rule: whenever a builder
  command would ask. Once allowed, each one starts with the state root out of
  reach, the way the full run's gate check starts: under a `sandbox-exec`
  profile on macOS and under the Landlock launcher on Linux. Only the start is
  wrapped, so the card and the prompt show the command as the seat wrote it.
  A host where neither sandbox holds is refused at startup with exit 5.
- **Tool-loop seats only.** A person asking takes the container's place, so
  a builder, tester and verifier off `claude_cli` run on the host here, where
  the CLI would refuse them. A `claude_cli` verifier is refused (exit 5),
  since its commands run under the Claude CLI's own permissions and would
  never reach Zed's prompts. Pick the seats with `--verify-provider`,
  `--verify-url` and `--verify-model`; `--hidden-share` works as on the CLI.
- **What the reply shows.** Each seat opens its own part of the reply, under
  **Contract**, **Tests**, **Review** or **Verifier**, beside the **Round N**
  lines. The turn ends on how the run ended, then one line per item: its
  status, the command that showed it and what that showed.
- **The tester's tests ask too.** The tester holds no shell, so the harness
  runs what it writes, and each of those runs is held as a builder's command
  is. Each test's command asks before it runs on the seed, on a prompt showing
  the command, and a rejected one is recorded as a test that can't run, so
  its item goes untested. After a green gate each hidden test asks on a
  prompt that names its item's id and nothing else: no command, path or file.
  A rejected hidden test counts as failed, since it never ran. Nothing shown
  on a prompt goes to a seat.
- **Where a hidden test runs.** Here its copy of the build is made beside the
  state root, in `<state root>-hidden-runs/`, and removed when the test ends.
  The hidden test starts with the state root out of reach and its own copy in
  reach. Every other command the run starts (the builder's, the verifier's,
  the check and the seed check) is denied that directory as well as the state
  root. `volley acp` makes the directory at startup and tries it from both
  sides, and refuses with exit 5 where it can't be held. A folder opened
  inside it, or holding it, fails the prompt before any model call.
- **The harness's re-runs ask only for a command you haven't allowed.**
  After the verifier's session the harness re-runs each command the verifier
  reported, on a copy of the build and, for a `pass`, on a copy of the seed.
  Each re-run starts with the state root and the hidden tests' directory out
  of reach. A re-run of a command you allowed in the verifier's session
  doesn't ask again. A verifier can report a command it never ran, or one
  you rejected, and a re-run of one of those asks first, on a prompt titled
  `re-run on the build:` or `re-run on the seed:` with the command. A
  re-run you reject never runs: a `fail` is left unchecked, a `pass` is not
  verified. A command counts as allowed when the report gives it exactly as
  the verifier ran it, and for the rest of the session.
- **Limits.** A hidden test still runs the builder's code, and the sandbox
  keeps it out of the state root alone: code written to copy the test's files
  from its working directory to a place the next builder reads would carry
  them over, as on the CLI. Without `--verify always` a turn is the one
  described above.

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
`--max-iterations`, `--critic` and `--config` among them, applies
as it does on the command line.

| From the `RunInput` | Becomes |
|---|---|
| Optional `agent.pre_prompt`, then `agent.prompt`, then the text of `context.md` | The prompt, each part trimmed and a blank part left out, joined by a blank line. `context.md` carries the task and, on a retry, the feedback on the last attempt, so a retried task knows why it failed. [docs/runciter.md](docs/runciter.md#the-exchange) says which seats read it and what happens to words that open with `@`. |
| `task.criteria` | The criteria. Under `--verify always` in the argv, each non-blank line is also one of the caller's items (`S1`, `S2` and on, its text as runciter gave it but for a list marker; a line that opens with `C:` is a constraint, `C1` and on, its text the rest of the line), which the contract keeps first and as they are, the contract seat drafting only what they lack. More lines than a contract holds (12) is a bad input, exit 2, before any seat is called. |
| `workspace.path` | The workspace. |
| `workspace.base_commit` | Under `--verify always`, the commit the task's worktree began from. When the worktree is past it, the run is a rebuild and takes its seed from that commit (see [A rebuild](#a-rebuild)). A value that names no commit in the workspace exits 2, by name. `null`, and any run without `--verify always`, reads nothing from it. |
| `stage.verify` | The check, read as runciter's own verify reads it, so volley converges on the gate runciter checks afterwards: `none` and a command as they are, and `auto` as `pnpm check` when `package.json` has a `check` script, else no check. A `--check` in the argv wins. |
| `budget.max_cost_usd` | The cost cap, over any `--max-cost-usd` in the argv, which stands when runciter gives no budget. |
| `run_dir` and `run_id` | The run's state, at `<run_dir>/volley/<run_id>/`, outside the workspace runciter diffs and verifies. A `--state-dir` or `--run-id` in the argv wins. |
| `budget.timeout_ms` | Nothing: runciter stops the run itself, with SIGTERM. |
| `RUNCITER_RUN_ID` in the environment | Handed on to a `claude_cli` builder's session and the verifier's, so what their commands start carries it and runciter's sweep of the run's strays finds it. |

The run directory's parent is out of reach of every run. runciter keeps its
runs as siblings under one directory, so an earlier run's hidden tests and
ledger sit beside this one's. Under `--verify always`, whatever keeps the
check, the harness's re-runs and a seat's shell out of the state root keeps
them out of that whole directory too. So the workspace can't be inside it,
and neither can the temporary directory, where volley makes each seat's
throwaway copy: either is refused with exit 2, by name, before any seat is
called. This assumes run directories are siblings with nothing else beside
them that a build needs to read. A run without `--verify always` holds no
check and no seat out of anything, here as elsewhere.

### A rebuild

After a send-back runciter runs volley again in the same worktree, which
still holds the first attempt. volley used to take that worktree as its seed,
so every item the first attempt already met passed on the seed too and came
back `cannot_verify`. With `workspace.base_commit` set and the worktree past
it (its `HEAD` is another commit, or a tracked file is changed), a full run
takes every seed from that commit instead:

- The contract seat reads a checkout of it, and the tester writes its tests
  in a copy of that checkout and has each one run on it. The checkout holds
  the commit's tracked files, with the worktree's `node_modules` linked in.
  Anything else untracked, such as a `.env`, is not there.
- A verifier's `pass` counts when its command fails on that commit, and the
  standing tests are the ones that commit held.
- The change set is measured from that commit, so it is the whole task's,
  first attempt included: the first attempt's gate edits and changed
  manifests are reported again, and the tests the first run kept are plain
  build files this time, which the builder may edit.
- A red seed gate does not end the run as `seed_red`. The check still runs
  in the worktree, where the install is, and what is red may be the attempt
  this run is there to fix, so the run goes on as it does under
  `--seed-gate red-ok`, and says so on stderr.
- A test the tester writes at a path the worktree already holds with other
  content is stood down as untested, with a warning that names the file, and
  the run goes on. The verifier still judges its item.

A worktree that is at `base_commit` with no tracked file changed is a first
run, and is exactly the run it was before. runciter sets `base_commit` on
every worktree run, so this is what keeps a first run unchanged.

### What it writes

On stdout, one `RunOutput`. `needs_person`, `seed_red` and the top-level
`attention` are runciter 0.5.1's words: an older runciter refuses an output
that carries one as a `protocol_error`, so run volley under runciter 0.5.1
or later.

- **`status`** is `passed` when the run succeeded, else `failed`, with one of
  the ten `fail_reason`s a runner may report: `iterations_exhausted` when it
  ran out of iterations, `cost_cap`, `gate_edit_blocked`, `interrupted`,
  `builder_error` for a builder's or the red-first tester's error,
  `check_error`, `critic_error`, `needs_person` when a full run stopped for a
  person, `seed_red` when the check was red on the seed before any build, and
  `not_passed` for any other outcome.
- **`summary`** is a status line, then the critic's last feedback, cut to 4,000
  characters.
- **`detail`** is the call a failure asks for, cut to 4,000 characters: the
  error's message when the run ended on one; on `needs_person`, the line that
  says why the run stopped, then, when a build flagged a test as conflicting
  with the goal or two items as contradicting each other, the opening of the
  note it wrote, which holds its own question; on `seed_red`, the seed gate's
  refusal, naming what failed.
- **Under `--verify always`**, `status` is `passed` on `satisfied` and
  `satisfied_unverified`, and `failed` on `not_converged`
  (`iterations_exhausted`) and `needs_person` (`needs_person`). The `summary` is
  the verdict: a line with the status, the rounds and how many items pass, then
  one line per item with the command that showed it and what it showed, then
  what kept the run from `satisfied`, then a `tests:` line with how many test
  files the tester left in the workspace, when it left any, then the reasons
  a person might look, one a line under `attention:`, when the run raised
  any. `data`'s `tester_files` lists those test files by path, so a caller
  that commits the worktree can tell the tester's files from the build's; it
  never lists a hidden test. `data`'s
  `attention` carries them whole, each with its kind and where to look, and
  is empty when there were none. `data`'s `verify` carries the verdict,
  each item's result, the refuted commands, and the paths of the contract,
  verdict and evidence under `<run_dir>/volley/<run_id>/`. Of the hidden tests
  it carries only counts and the failed items' ids.
- **`attention`** lists the same reasons at the top level, where runciter
  reads them, on a pass or a failure, and is left out when the run raised
  none. Each entry is `{ kind, where, fact }`: the reason's kind, where to look
  as stderr prints it (`path:line` for a file and line, an item's id, or a
  path), and the fact. `kind` is cut to 64 characters and the other two to 500
  rather than refused, and every reason is sent; runciter keeps the first 20.
  None changes `status`, `fail_reason` or the exit code, so whether a stage
  stops for one is runciter's rule: a passed run that carries any is held at
  an `auto` gate.
- **`usage`** is the run's totals, its cost marked `estimated`, as Claude Code's
  cost is.
- **`data`** is the run's `summary.json` whole, which runciter keeps as the
  run's `data.json`.
- **`artifacts`** are files volley copies into `<run_dir>/artifacts/` from the
  run's state directory, by a fixed list of names and following no link at
  the file or on the way to it, so none can come from a hidden test:
  `contract.md` when the run wrote a contract; `verdict.md`, the verdict as
  the summary opens on it but uncut; `test-conflict.md`, the note a build
  wrote, when the run stopped for a person over one; `standing-tests.json`
  when a `standing_test` reason points at it; `critic-feedback.md`, the
  critic's last `feedback.md`; and on a red seed, the seed gate's kept files
  under `seed-gate/` (`check.log` and `check.exit` for a command, or
  checkride's `summary.json`, slot files and `digest.md`). A file that can't
  be copied is left off the list, never the output. **`lessons`** is empty.
- **On a red seed** the output is `failed` with `seed_red`, a one-line
  summary, the refusal as `detail`, zero cost, the seed gate's files as
  artifacts, and no `data` or `attention`, since no run summary exists that
  early.

On stderr, the run's progress without color, with runciter's typed lines among
it: a `runciter.progress` line as each phase starts and ends
(`iteration 2: check failing: test`, with `done` the iterations finished and
`total` the cap), and a `runciter.usage` line as each iteration ends, the run's
spend so far, and once more after the run, with its tokens. A full run's
contract and tester phases, which come before the first build, send no
iteration: the phase's name is the message as it starts (`contract`,
`tester`), `done` is 0 and there is no `total`. `done` is never below 0.

### Exit codes in protocol mode

The protocol's own table, apart from the [one above](#exit-codes):

| Code | Meaning |
|---|---|
| 0 | One `RunOutput` on stdout, whatever the run's outcome, a builder, check or critic error included, so its summary and `data` reach runciter's drawer. A seed whose check is red ends here too, as a `seed_red` output: the input was fine and the repo was red. |
| 1 | volley failed and had no `RunOutput` to write. runciter records a `runner_error`. |
| 2 | Bad input on stdin, a refused flag, or any other config error. runciter records a `contract_violation`. |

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
is a `RunInput` with every required field, for volley's own tests.
`runciter-run conform` drives volley with inputs of its own, and needs
`--workspace worktree` to do it ([Conformance](docs/runciter.md#conformance)).
The fixture's paths and its `base_commit` are placeholders: a driver points
`workspace.path`, `run_dir` and `context` at real ones, and sets
`workspace.base_commit` to a real commit or to `null`, as volley's own tests do, which parse it
(`test/unit/protocol.test.ts`) and run it through the CLI
(`test/integration/protocol_cli.test.ts`). volley's schemas in `src/protocol/`
are its own copy of runciter's, with no dependency on runciter. Runciter's
own `test/integration/conform-volley.test.ts` is what checks the two agree.
[`test/fixtures/runciter_attentive_outputs.json`](test/fixtures/runciter_attentive_outputs.json)
holds the six outputs runciter 0.5.1's own `attentive.ts` fixture prints, one
for each of its words, and volley's copy of the schema is held to parse each.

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

Under `--verify always` a gate edit to a file the seed had is also checked:
the harness re-runs the gate with the seed's form of it and says whether it
still passes (see "A standing test the builder changed" above).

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
  (volley's own state, `.check/`, a top-level `node_modules`, a link or the
  directory of links `--worktree` makes, and a package's `node_modules` that
  holds no tracked file, as `--worktree` mirrors one; this holds in any run, so a
  non-worktree workspace whose `node_modules` is itself a link leaves it out
  too). A patch is capped at 512 KB: past that it is cut at a line,
  its last line says it was truncated and at what size, and the iteration's
  `summary.json` has `patch_truncated: true` (`false` for a whole one). A binary
  file is named in the patch but its bytes aren't carried. The patch is written to the state directory
  alone, whether or not you asked for anything, and takes no model call. Where
  the build root isn't a git repository there is no `changes.patch` and no
  `patch_truncated`, and nothing fails.
- **The ladder.** Each `iterations/NNN/summary.json` records `builds`
  (the builder sessions so far), `rung` (the effort that build ran at, or null
  with no ladder or a rung with no effort), `rung_model` (the model a
  `--ladder` rung put it on, or null for `--builder-model`), `climbed`
  (`check_failed`, `critic_rejected`, or null when it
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
- **The tester and the prefilter.** The retired `--tester` and
  `--critic-prefilter` write nothing now: an iteration's `summary.json` no
  longer carries `tester`, `tester_check`, `baseline_check`, `tester_proof`,
  `tester_changes` or `prefilter`, and there is no `tester/` folder of copied
  files. Every iteration still carries `tester_hashes`, each file the full
  run's red-first tester wrote by its content hash: a build that leaves one at
  that hash isn't counted as a gate edit there, and one that changes it is.
  The run's `summary.json` and its `comparison` carry `tester_cost_usd`, the
  red-first tester's spend, beside the other seats' costs. They keep
  `prefilter_cost_usd` (always 0), `comparison.tester_proof` (null) and
  `comparison.tester_passed_early` (false) for shape, so an older reader
  still finds them. The `tester_passed_early` status is kept the same way, and
  no run produces it now ([Retired](#retired---tester-and---critic-prefilter)).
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

Two variables mark a run's processes. volley sets `VOLLEY_RUN_ID` on the
sessions of a full run's seats that run commands and on the commands it runs
itself, and stops what still carries it when the run ends ([The full run](#the-full-run---verify-always)). A host
that marks the run it starts, as runciter does with `RUNCITER_RUN_ID`, has its
mark handed on to those sessions too, so its own sweep finds what they left.

## Development

```sh
pnpm install
pnpm test          # vitest
pnpm typecheck     # tsc --noEmit
pnpm check         # checkride — volley dogfoods its own definition of done
pnpm check:linux   # the same check on Linux, in a container (needs Docker)
pnpm build         # tsdown → dist/
pnpm diagram       # draw the flow from src/flow.ts with describe.diagram
```

`pnpm check` runs on the machine you are on, and volley holds a seat out of
the state root one way on macOS (Seatbelt) and another on Linux (Landlock).
`pnpm check:linux` copies the working tree, uncommitted edits included, into a
`node:24` container and runs the check there as CI does, so a Mac finds a
Linux-only failure before a push. `pnpm check:linux test/unit/x.test.ts` runs
only those test files. Its kernel is Docker Desktop's, not GitHub's, so CI is
still the last word.

The suites that start real containers are opt-in, and CI's `container` job
runs them on every push:

```sh
docker build -t volley-sandbox:latest .
VOLLEY_SANDBOX_TEST=1 pnpm test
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
