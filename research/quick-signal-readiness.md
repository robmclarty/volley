# Builder integration and the local repair screen

17 December 2026. Follow-up to the [builder review](runciter-builder-review.md)
and [preregistered screen](quick-signal-plan.md). Working copies started at
Volley `a1b11c3`, Runciter `0d7bf9c`, Gauntlet `8899895` and a separate pilot harness.
The review, micro driver and pilot design included uncommitted work. A Git SHA
alone cannot identify this experiment. Preserve the files and screen manifest.

**This work made no model calls. Volley's screen has zero comparable pairs.** The next paid decision
is whether to reserve an isolated host for the two current arms and both fixes.
There is no basis yet for a larger local study or changing today's steps.

## What to run in Runciter

For a small edit in a **trusted** repository, try the opt-in agent and pipeline
under Runciter's `docs/examples/claude-edit/`. Neither is installed. The example
requires criteria and an edit, uses Sonnet on subscription, allows a 20 minute
run, an 8k context pack and a $3 budget, then requires `pnpm check` before
human Review. These are pilot settings. Adapt the command to the project.
Keep the starter agents. The native prompt runner can retry a malformed answer.
Record retries when comparing it with a single fresh coding session.

| Path | Requested Claude access | Consequence |
| --- | --- | --- |
| Runciter prompt, edits | Project settings, strict MCP, `dontAsk`, worktree Edit/Write rules and source edit denials. The example lists Read, Grep and Glob, with no Bash. | Prefer for narrow edits. Source reads remain possible. Verify the actual CLI's file and shell denials before relying on them. |
| Runciter Claude CLI preset | Project settings. Edits selects `acceptEdits`, full selects `bypassPermissions`. | The existing full starter has broader authority. |
| Volley Claude builder | Project and local settings, scoped Read/Edit and file-tool blocks, Bash and WebFetch. Read-only roles deny writes and Bash. The verifier loads no project settings and uses its own sandbox. | Bash can go beyond file-tool rules. Review project settings, local settings and hooks. Pin the CLI and compare matched permissions before attributing a difference to orchestration. |

The review used stand-ins, as did the new tests. They check the requested
arguments and the behavior of both harnesses. Real subscription login, CLI
enforcement, hooks and local settings still need a no-secret host trial.
Leave [Q1 (bare-mode)] open. A separate hardened policy needs its own baseline.

### What the tests establish

- Repository setup, checks, proof, re-verification and Git helpers now receive
  a tool environment built separately from agent grants. It contains path,
  home, user, locale and temporary-directory variables, with run metadata
  where applicable. Credential-bearing URLs are excluded. Tests use canaries
  and cover failed commands. Grant credentials only to a trusted provider
  process. An agent can still pass its own grants to its children. Never put
  literal secrets in agent configuration, snapshots or prompts. HOME, PATH,
  Git configuration, filters, credential stores and services remain trusted.
- Volley consumes `agent.pre_prompt` ahead of the regular instructions once.
  The new worktree fixture supplies a real linked task branch, a draft attempt
  after the original base, and review feedback. The host checks the worktree,
  HEAD, exact change and contents before it commits. Scratch conformance stays
  available. Its nested workspace is unsuitable for Volley's sealed runs root.
- Tests exercise malformed inputs, refusals, budget stops, usage, artifacts,
  cancellation and a detached provider with a stubborn child. The scoped
  agent's failed host check saves a patch, resets the attempt and blocks the
  commit. A zero protocol exit only means a result was delivered. Check
  status, reasons, artifacts, usage and the host's verdict. An automatic
  gate holds an otherwise passing result with attention for review.
- Repeating a check can catch environment differences. An editable test suite
  gives weak independent evidence. Keep additional proof outside the editable
  tree and holdout scores outside agent feedback. `auto` can find no check.
  A phase limit can overshoot during an active session.

Reproduce the optional live-code integration from Runciter with installed
development dependencies and a fake provider. No build or installed agent
change is needed.

```sh
VOLLEY_SOURCE="$HOME/Projects/volley/code/volley" pnpm test \
  test/integration/conform-volley.test.ts test/integration/conform.test.ts \
  test/integration/repository-env.test.ts test/integration/claude-edit.test.ts
```

### What still blocks local builders

Keep Runciter's refusal of `--allow-unsandboxed-builder` and its stripping of
containment overrides. The micro driver uses that explicit standalone option
with other controls on a trusted research machine. A worktree, CLI flags and
an environment allowlist do not isolate an untrusted checkout.

The next engineering step is one disposable executor test with **no opt-out**.
Broker provider access outside the execution environment. Expose only the
required endpoint and filesystem, including private scratch and bounded
outputs. Protect the linked Git common directory, siblings, source checkout,
tokens and state. Cover setup, generated code, verification and proof as well
as the builder shell. Require denied reads, writes and outbound calls, a
successful real check, and whole-job cancellation even for detached children
that discard process markers. Check process discovery under the actual macOS
profile and fail closed if unavailable. Keep commit and independent proof
under host control. No such end-to-end boundary was demonstrated here.

[M1 (cli)] [C2 (contained-builder)] [C3 (no-keys-in-children)]
[C12 (hidden-holdout)] [D6 (cap-between-phases)] [D13 (caller-sets-the-threshold)]
[D17 (host-builder-held)]

## Evidence and exclusions

| Observation | What it supports |
| --- | --- |
| [V1 corrected scores](loop-value-finding.md), Sonnet | Six plain sessions averaged 77.3%, five loop runs 76.7%. The loop cost 1.41× as much. Zero trusted passes. All four plain and five loop completion claims were false. No default critic loop on this evidence. |
| [Probe findings](runciter-builder-review.md) | A single executable probe and fix removed one leak in five counted V1 builds, three held aside. Other misses remained. On V2 it beat self-check on only two of six and caused regressions. Selective probing needs its extra-fix control. |
| [Local signals](quick-signal-plan.md) | One Shinbun repair went from the wrong fix in 232 minutes to the right fix in 117 with a brief and 13 with steps. A timed-out T1 build went from 442 to 489/491 after a $1.58 probe and a 107 minute local fix. Neither isolates the probe's contribution. |
| Saved micro runs | m09 bare reached 491/491 from 487 in 179.93 s, eight turns. Earlier prompt and 50k trim. m01 was interrupted at 169.718 s after five responses, no edit and no score. Only m09 appears in the old results file. Rerun both. |

### A separate pilot

The pilot harness changed during this review. Its own record reports two
m09 pairs comparing a direct session with its bare recipe, using Qwen 3 4B,
16k context and file tools. The first pair stopped after two turns on a large
read. Both follow-up sessions hit twelve turns with five repeated ranges and
no edit. All four scored the seed's 487/491. Different wait times on a shared
server prevent a speed claim. A separate scripted negative control on disk
shows two false claims after green gates at 487/491. Its re-evaluation of
Volley's older 27B build gives 491/491. That comparison changes model, tools,
prompt, iteration allowance and runtime. Keep it outside both paired tallies.

A subsequent window experiment there was in progress during the final checks.
One saved m09 control and treatment both scored 487/491, with one false claim
in the treatment under its any-miss rule. Its working note reconstructs
411 repeated lines of 971 in the earlier pilot after previous results had
left the request. That is reason to measure eviction alongside repeated reads.
These preliminary records do not change the Volley decision.

The pilot also records separate integration proofs. These are
observations from that checkout, not runs commissioned here. For the next
integration test, reuse the same failed-proof and send-back cases for both
builders and join the child trace with a separate host receipt. A child's
final event alone cannot establish that the host committed the edit.

The [metric reconciliation](cold-turn-reconciliation.md) explains why m09
changes from one cold turn to zero under `calibrated-prefix-v2`. The crude
rule reproduces 305/825 in the assay table. The original depth-fit scripts
are missing. Keep 275/1,369 and the 37% loss estimate as historical. The saved
calibration gives 111/1,369 with session resets. Compare only like methods.

### Offline checks on disposable copies

The reference scored 491/491. All twelve seeds passed visible tests. In m01
through m12 order, their scores were 468, 460, 477, 479, 486, 459, 456, 460,
487, 483, 473 and 482. Every failed ID set matched the task record. No guard
failed. The scorer runs candidate imports, workers and CLI commands under
Seatbelt. Workers receive the observations they must evaluate without the
expected answers. The scorer and reference remain trusted. A missing worker,
invalid score or inconsistent log must never become a clean pass.

Gauntlet's opt-in integration test exercised m01 with synthetic agents, real
Git, Seatbelt, the real scorer and a loopback metadata server. All four claims
had misses at 468/491. This also illustrates why to report **any miss** beside
the local plan's **below 95%** false-pass threshold. The test checked source
identity, transcript and key canaries, mode restoration, skipping completed
attempts and refusal after tampering. A first restriction on log metadata
aborted Node at startup. The corrected profile permits descriptor metadata
and denies reopening log contents. This is infrastructure evidence only.

## Launch proposal

1. Use an exclusive macOS account and a private evaluation checkout containing
   these uncommitted changes. The supplied driver builds Volley under
   `.check/micro-build`. A temporary checkout test left `dist/cli.js` intact
   and produced identical CLI hashes on two builds. Avoid running project
   checks concurrently. Use Node 24, pnpm, installed dependencies,
   Git, GNU timeout, Seatbelt, working `ps` and `lsof`, and the subscription
   Claude CLI. Verify the resolved Opus version and record it. Reserve the
   48 GB mini for `qwen3.8:27b-mlx`, one slot, no competing clients.
   Keep both hosts awake.
2. Review every path in Gauntlet's `driver/micro.config.json`. For a different
   checkout or account use `MICRO_CONFIG` with a complete adapted copy. Include
   all prior results, transcripts and hidden copies in the deny set. The
   separate pilot left a private copy of the scorer and frozen m09 work in a
   temporary folder. The example now covers it and that harness's results,
   window studies, docs and m09 fixtures. Include any custom state roots. A read-only inventory here
   found over 1,300 existing lock targets before preparing the new screen.
   No real host lock was taken. Use
   fresh `~/volley-qs-v2` and `scratch/micro-v2` roots. Keep the seed hints,
   softened prompts and saved calibration fixed unless explicitly reopening
   the study. Leave the old scan file locked if present.
3. Use a plain terminal outside coding agents. Even a dry run takes the real
   lock. It temporarily changes modes to 000 on the configured Gauntlet,
   scratch, state, history, transcript, research, Reckon and evaluation
   paths, including earlier temporary leftovers. It affects other sessions.
   Shut them down first. This protects against accidental leakage. A process
   with the same UID can undo modes, and steps' host Claude processes still
   have broad access. Use a clean account with no other secrets. If this
   boundary is unacceptable, defer spending until the executor above exists.
4. From Gauntlet, run the offline test, prepare and dry runs. Inspect the
   manifest, denials and commands. A dry probe tests login only. Preserve
   `hidden/screen.json`, the frozen builds, score logs and append-only rows.
   Changes to sources, calibration, config, CLI or model identity require
   fresh roots. Keep all such roots inaccessible to subsequent seats.

```sh
MICRO_PIPELINE_TEST=1 node --test driver/test/micro_pipeline.test.mjs
node driver/cli.mjs micro prepare
export MICRO_EXCLUSIVE=1
node driver/cli.mjs micro run --arms bare,steps-probe --cap-min 20 --dry-run
node driver/cli.mjs micro replay --control --cap-min 20 --dry-run
```

**Only after approval**, start with m01, inspect isolation and infrastructure,
then finish the same screen. Keep the pilot if valid. Matching rows are
skipped. Preserve failed attempts. Do not choose reruns based on scores.

```sh
MICRO_LIVE=1 node driver/cli.mjs micro run --tasks m01 --arms bare,steps-probe --cap-min 20
MICRO_LIVE=1 node driver/cli.mjs micro run --arms bare,steps-probe --cap-min 20
MICRO_LIVE=1 node driver/cli.mjs micro replay --control --cap-min 20
node driver/cli.mjs micro report
node driver/cli.mjs micro report --json
```

After an interruption confirm all seats and descendants stopped before using
`node driver/cli.mjs micro restore` with the same config. Inspect any failure
to restore modes, scorer change, audit hit or leaked file before continuing.
Stop on a broken lock, competing workload, changed model or unsafe permissions.

**Time and spend.** The m01 pair allows 40 active minutes and one $4 phase
budget. The old estimate of 6–10 hours and $15–40 list-price equivalent was
for 36 runs. Reserve a day for the full controlled screen. The arms have
24 × 20 minutes (8 hours). Each bare miss adds three separately capped
invocations for probe, fix and control, up to another 12 hours. That is at
most 48 result rows and 60 invocations before retries. Add scoring, preflight,
kill grace and possible usage waits of up to six hours per reset. Local calls
have zero recorded provider cost. Twelve $4 phase budgets total $48 nominal,
can overshoot and exclude replay probes. Subscription cost estimates measure
usage, with no hard aggregate dollar ceiling. Agree on a quota or stop point
and the exclusive window before live work.

## Read the results before building more

- The single-session baseline is one fresh coding session with its own tool
  loop. Micro bare permits ten iterations with no critic or verification seat.
  Steps-probe uses today's layout and probe with three configured iterations.
  Both use 28k history trimming and the same visible gate. Neither changes
  the single-builder control.
- Require all twelve comparable pairs. Higher hidden score wins. At least
  eight **wins** is promising. Fewer wins with wins and losses within two is
  flat. A bare lead of three or more is worse. The remaining region is
  inconclusive. Report ties and m01/m02 overlap. Keep caps, guard failures,
  new failed cases, gate edits, false passes, costs, wall and wait times,
  first edit, repeated reads, token peaks and cold estimates visible. Separate
  invalid attempts and infrastructure failures. A scorer timeout scores zero
  with unknown guards. Never infer safety from absent guard data.
- For every eligible bare miss compare a restored frozen build plus one
  probe-informed fix with the same build plus one fix without the report.
  The registered replay signal is gain on at least half of missed builds and
  no broken guard. Compare paired deltas against the control separately before
  crediting the report. Do not promote a single screen to a general claim.
- Only pursue [fitted steps](context-fit-steps.md) if there is a reason to keep
  steps and the traces show pressure. Preserve today's arm. Compare a third
  arm separately, requiring no score losses versus steps-probe and median
  wall time or input tokens down by a third. Recalibration, read budgets,
  excerpts and ledger changes remain open.
- For the pilot harness retain a measurable plain baseline, bounded execution, independent
  scoring, reproducible traces and paired controls. Defer default critic loops,
  repeated probes and generalized recipes. Test the existing pilot's file
  broker and disposable gate against the same containment cases as Volley.
  The pilot takes a selective borrowing approach. Whether to borrow or
  depend, and which recipes come first, are still open there. Reconcile the
  former with the pilot if the approach is now settled.

Volley [C4 (baseline-arm-stays)] [D2 (fresh-context)]
[D16 (larger-model-lays-out-the-work)].
