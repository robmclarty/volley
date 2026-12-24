# Which builder should Runciter run?

17 December 2026. Review of Volley `probe-pass` at `a1b11c3` (14 commits beyond
`main` at `31223bc`) and Runciter `main` at `0d7bf9c` (0.13.0). Local checkouts
and disposable tests only. This is a recommendation. No installed agent, service,
default, permission or runtime changed.

**Use Volley today on a trusted worktree with an explicit check.** Keep the starter
available. For a small, well-specified edit, try one scoped Claude Code session with
Runciter checking the result. Pick Volley when a failed check should feed another
attempt or a particular task warrants executable evidence. Keep human Review while
measuring misses. Put the next engineering effort into the shared execution boundary
and a measured baseline. A fifth builder can wait.

## What actually worked

The local `volley` symlink points to this checkout's `dist/cli.js`. The binary reports
0.15.2. The latest flags are under Unreleased in the [changelog](../CHANGELOG.md).
Pin the executable build or revision in comparisons. The version string alone cannot
identify these experiments.

I exercised Runciter's test harness with its real reconciler, executor and Git helpers
(`test/support/{harness,git-repo,runs}.ts`), temporary repositories and a Claude stand-in
adapted from [Volley's fixture](../test/helpers/fake_claude.ts). The stand-in answered
subscription and version probes, wrote a marker and returned the requested output
format. The stage used a worktree, an automatic gate and `test -f claude-was-here.txt`
before Review. Separate fixtures changed the gate. The tests exercise wiring, error
handling and environment propagation. They cannot establish live authentication,
provider tool enforcement, daemon deployment or quality.

| Case | Result |
| --- | --- |
| Starter `builder` command | One builder and one critic. Host verify passed, task branch committed, card reached Review. |
| Same command plus `--critic none --verify never --max-iterations 1` | One builder, same verify and commit outcome. Without a gate, rejected before a seat as `contract_violation`. |
| Native `prompt` with scoped edits and native `cli` with Claude preset and edits | Both verified, committed and reached Review. A forced red outer verify saved `failed.patch`, reset the worktree and reported `verify_failed` on the prompt path. |
| `--verify always`, red seed | Host recorded `seed_red` before a model session. The macOS probe required Seatbelt to be available. No live full build tested. |
| A unique `agent.pre_prompt` | Both native agents received it. Neither Volley builder received it. |
| Explicitly inherited dummy `OPENROUTER_API_KEY` | Runciter's setup and outer verify could both read it. Volley's own check and both stub Claude sessions could not. No actual key used. |
| `runciter-run conform` with fake Claude | The default and full output cases refused the scratch layout before spend. Default wrong protocol and malformed input correctly exited 2. The stop case ended too early to test cancellation. |

The focused Volley suite passed 82 tests across `test/unit/protocol.test.ts`,
`test/unit/protocol_artifacts.test.ts` and `test/integration/protocol_cli.test.ts`
with Seatbelt available. The parent development sandbox initially blocked nesting
Seatbelt. Run this suite on a host that permits the profile. Keep the refusal path.

## What to change first

1. **Split the host environments.** Runciter's `src/runs/prepare.ts` supplies the
   agent environment to setup, and `executor.ts` and `finish-worktree.ts` reuse it for
   verify and step proof. An agent's `inherit_env` can therefore grant credentials
   to repository code outside Volley. Give setup, verify, proof and Git helpers a
   minimal toolchain environment independent of provider grants. Keep authentication
   with the trusted client. Regression-test with a canary required at the authorized
   client and forbidden at all repository commands. Until then leave keys out of
   these agents. A worktree, process group and timeout do not contain arbitrary code.
   Include setup and verify in future host filesystem and egress isolation.
2. **Honor the operator's instructions.** In [the mapper](../src/protocol/runciter_run.ts)
   accept optional `agent.pre_prompt` and prepend it to the agent body, then read
   `context.md` once. Preserve existing prompts when absent. Test present, absent,
   feedback, plan step, rebuild and unknown input keys against Runciter's actual
   schemas. Until fixed, put essential Volley instructions in the agent body.
   Evaluate matching Runciter's project-only Claude settings in a separate hardened
   profile. [Volley's engine](../src/engine.ts) currently includes local settings.
   Keep the control unchanged [C4 (baseline-arm-stays)].
3. **Add a worktree case to conformance.** Runciter ships the checker that
   [Volley's integration note](../docs/runciter.md) still calls planned. Its scratch
   fixture gives the child `<run_dir>/work`. [Protocol mapping](../src/protocol/runciter_run.ts)
   seals the parent of `run_dir`. [Config](../src/config.ts) refuses nested workspaces
   in every mode. Use sibling `runs/` and `worktrees/`, real Git history, an explicit
   verify, an artifact, a slow fake for stop and a send-back at the original base.
   Test actual change and host commit separately from schema validity. Preserve the
   seal. Only add scratch support if a real task needs it, with isolated input and
   validated output slots. Update both projects' docs and fixtures together.
4. **Keep local builders behind a demonstrated boundary.** Runciter rejects
   `--allow-unsandboxed-builder` and strips the containment switches. The branch's
   macOS shell profile still requires the opt-out on the host. It limits writes,
   protects Git and denies sealed roots. It is not general secret or network isolation.
   Use a supported confined executor before offering this as an ordinary local agent.
   Probe linked worktrees, sibling checkouts, metadata, credentials, network, scratch,
   checks and descendant cleanup. Avoid forwarding switches through a wrapper.
   [C2 (contained-builder)] [C3 (no-keys-in-children)] [D17 (host-builder-held)]

## A bare agent to pilot now

Proposed `agents/claude-edit.md` for small edits in trusted repos. Choose it per card.
The starter `claude-builder` uses `permission: full`, which the CLI preset translates
to `bypassPermissions`. Its `edits` translates to `acceptEdits`. The **prompt**
runner's `edits` instead uses `dontAsk`, adds workspace-scoped Edit and Write,
denies edits in the explicitly added source checkout, and denies Bash unless listed.
See Runciter `src/shim/kinds/prompt.ts` and `src/shim/presets/claude.ts`.

```markdown
---
label: Claude edit
runner: prompt
class: builder
provider: claude_cli
model: sonnet
auth: subscription
permission: edits
allowed_tools: [Read, Grep, Glob]
requires: [criteria]
expects_changes: true
timeout_minutes: 20
budget_usd: 3
context_budget: 8000
---
Implement only the requested change in this worktree. Preserve the supplied
constraints. Leave verification to Runciter. Report changed files, assumptions
and anything you could not verify. Leave the work uncommitted.
```

The limits and model are trial settings. Choose a worktree stage with a known command,
for example `verify: pnpm check` where that is the project's gate. `auto` skips if
there is no package check script. No shell means the model cannot execute tests. A
successful answer with the wrong edit must still fail the outer proof. Gate edits
warrant review. Independently maintained regression tests matter when a builder can
change the test suite. This policy still permits reads of the source checkout and
depends on Claude's tool enforcement. Test it on the pinned CLI with harmless denial
fixtures before unattended use. Keep untrusted repositories off the host.

**Bare means one fresh coding session.** Claude Code already has its own tool loop.
Runciter provides login checks, prompt assembly, accounting, supervision and result
handling. Its prompt runner may resume once to repair an invalid response. Record that
separately. For a strict one-invocation comparison, use the native `cli` preset with a
turn cap (`args: ["--max-turns", "12"]` passed config validation) under an equivalent
external boundary. Do not compare unlike permissions as if only orchestration changed.
A literal single inference can return a patch proposal, but cannot inspect, edit and
recheck a repo over several turns. Also keep the vendor's `--bare` login question open
[Q1 (bare-mode)].

**Build a thin standalone harness only for capabilities the native runners lack.**
Use the separate pilot's proposed bare recipe as that implementation. One provider session, a fixed
tool policy, a measured diff, one deterministic check, a compact event stream and a
verdict. No plan, critic, model retry or autonomous delegation. Add explicit time,
turn and output limits even for zero-dollar models. Scope tools to the workspace
and private scratch, protect Git and sibling state, separate provider credentials,
restrict egress and fail before spend if the required controls cannot be enforced.
Keep partial changes and evidence on interruption. Use the same core standalone
and via `runner: process`. Give Runciter ownership of checkout, host proof, commit,
retry and approval. Avoid a second scheduler or a Claude-specific runner kind.

## When to select Volley

Use the existing `builder.md` as the template. Keep `preflight: claude-subscription`
for subscription seats and verify the actual config on older installations. Runciter
checks the `claude` on PATH. Avoid a separate `VOLLEY_CLAUDE_BIN` in normal use.
For the one-builder control, change only the command in a **new** agent.

```yaml
command: [volley, run, --protocol, runciter.run/1, --critic, none, --verify, never, --max-iterations, "1"]
```

This gives Volley a check it also runs internally. Its ordinary builder can run Bash.
Reserve it for trusted work. For an evidence experiment, try `--verify always --lean`
on a repo with a compatible green seed. The lean path tries one adversarial probe
after a green build and replays confirmed findings. For item-by-item evidence use
`--verify always` without lean, with at most 12 criterion lines including any `C:`
constraints. Preflight the project check under the actual profile. Runciter's own
macOS `ps` failure is documented in `docs/specs/runciter-volley-full-run-seatbelt.md`.
Recheck compatibility before spending. Never drop the outer gate to make it green.

Exit 0 on the wire means a result was delivered. Inspect `status`, `fail_reason`,
`attention`, `data.status` and host verify. Even `satisfied_unverified` maps to
`passed`. Ordinary automatic gates hold a pass with attention for a person. A repeated
visible check can catch environment differences but cannot supply missing assertions.
Keep evaluation holdouts outside the protocol. [D13 (caller-sets-the-threshold)]
[C12 (hidden-holdout)] [M1 (cli)]

## The experiment worth doing next

On [V1](loop-value-finding.md), the plain session averaged 77.3% versus 76.7% for
the builder/critic loop at 1.41× the estimated cost. Neither cleared the holdout.
One probe and fix removed the leak on five counted V1 builds, with three held aside,
and still missed other cases. On [V2](v2-prober-plan.md) it beat self-check on two
of six and regressed nearby behavior. That is enough to test selective escalation.

- Freeze the [micro screen](quick-signal-plan.md), including the currently uncommitted
  Gauntlet driver, prompt revisions, calibration, isolation and scoring rules. Resolve
  transcript exposure across arms before scoring. The local records show a pre-change
  m09 smoke success and an interrupted m01, no completed paired screen.
- Run all twelve paired repairs with the existing 20-minute cap. Preserve today's steps
  first. The micro bare arm permits ten iterations, distinct from a single session.
  Eight task wins justify a larger evaluation. Report ties, caps and voids. Replay each
  missed frozen build with and without a probe report for the same extra fix budget.
  Look for improvement on at least half with no guard regressions, then compare to
  the control before crediting the probe.
- If the signal warrants it, measure shared read budgets and fitted step excerpts
  separately. The branch already windows search and list results and marks clipped
  steps. [The context study](context-fit-steps.md) found 44% of local time before
  first edits and estimated 37% lost to repeated prefill. Those overlap. Track time to
  first edit, repeated ranges, cold estimates with method, false passes, wall time and
  total spend. Keep the original goal and fresh-session controls intact.
  [D2 (fresh-context)] [D16 (larger-model-lays-out-the-work)]

Keep Volley runnable as the comparator. First prove that harness's small
baseline and export one real trace. Measure an upstream spike as an optional expense
against the same downstream builder. Test dynamic fan-out separately against a
one-call negative control. Prefer the simpler route on a tie. Keep orchestration
choices with the operator until repeated independent scores and actual send-backs
justify changing them.
