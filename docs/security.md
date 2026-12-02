# Security and sandboxing

volley runs code no person has reviewed: the builder's, and the tests a model
wrote. It also has to keep some things from its own seats: the hidden tests,
the holdout, the API keys. This page says what each part can reach and what
holds it there. The README's sections on
[what a Claude seat can touch](../README.md#what-a-claude-seat-can-touch),
[hidden tests](../README.md#hidden-tests-under---verify-always) and the
[local builder](../README.md#local-builder) have the full detail.

![Where each part runs and what it can reach](./diagrams/trust-boundaries.svg)

## What volley protects

1. **Your machine** from a builder with a real shell.
2. **The build** from every seat but the builder, so no judge changes what it
   judges.
3. **The hidden tests and the holdout** from every seat, so none can build to
   them.
4. **API keys** from every process volley starts, since those processes run
   code a model wrote.
5. **Your money**, by refusing an unsafe or impossible run before any model
   call.

## The keys never reach a child

`ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY` and each seat's key are removed
from the environment of every process volley starts: the check, the hidden
tests, the holdout, the harness's re-runs. A lint rule in the repo holds every
spawn to an explicit environment. A Claude seat gets `ANTHROPIC_API_KEY` only
under `VOLLEY_AUTH_MODE=api_key`, and volley warns that it bills at API rates.

## Each seat's reach

| Seat | Where it works | What it holds |
| --- | --- | --- |
| Builder | the build root (the worktree under `--worktree`) | file tools and a shell |
| Critic | the build root | `Read`, `Grep` and `Glob` only: no write tool, no shell |
| Contract seat | a throwaway copy of the seed | reads |
| Red-first tester | a throwaway copy of the seed | writes held to new test and fixture files in that copy |
| Review seat | a throwaway copy of the build | reads only |
| Verifier | a throwaway copy of the build | a shell, in the copy |

Copies are made under the system's temporary directory (or the state root,
for hidden tests) and removed after. Nothing a seat writes there reaches the
build.

## A Claude Code builder

A `claude_cli` seat's file tools are confined to the build root by Claude
Code's own `blockWritesOutsideWorkingDirectories` and
`blockReadsOutsideWorkingDirectories` settings, which hold in every permission
mode, `bypassPermissions` included. `--dry-run` warns when the installed
Claude Code is too old for them. The builder runs with
`--permission-mode acceptEdits` unless you choose otherwise.

**In the default run, the builder's `Bash` is not confined.** Its commands
can reach anything you can. Use `--worktree` to keep its file changes off
your working tree, and point it only at a workspace you're willing to let it
run commands in.

In the full run, a Claude builder runs inside Claude Code's own sandbox, with
the state root in its `deny_read_paths` and no network for its shell. Its
`XDG_CONFIG_HOME` and `NPM_CONFIG_USERCONFIG` point at nothing, so its shell
doesn't see your pnpm config or auth files.

## A local or OpenRouter builder: the container

A local model brings no tools, so volley gives it its own: file tools, a
`bash` and a `fetch`. That `bash` is a real shell, so **volley refuses a
builder other than `claude_cli` unless volley itself runs inside its sandbox
container**. The image sets `VOLLEY_CONTAINED=1`, and volley checks for it
before any model call. `--allow-unsandboxed-builder` opts out with a warning.

volley detects the container; you (or a harness) start it. The hardened
`docker run` flags are exported from `src/sandbox.ts` as `sandbox_run_args`,
so a harness renders the same ones rather than a copy:

- every Linux capability dropped, `no-new-privileges`, the default seccomp
  profile, never `--privileged`
- a read-only root filesystem, with tmpfs for `/tmp`, `/run` and the cache
- 4 GB of memory, 2 CPUs, 1,024 processes
- network egress denied by default, with model hosts allowed through the host
  gateway
- only this run's state directory mounted, never the whole state root, so a
  builder can't read other runs or plant a check in their config

A Claude subscription login doesn't survive into the container, so a Claude
seat inside it has to use an API key. The all-Claude path stays on the host
and never needs Docker.

## Keeping the hidden tests hidden

The full run's hidden tests and the holdout live in the state root, outside
the workspace. Everything that runs the builder's code is held away from it:

| What | macOS | Linux and the container |
| --- | --- | --- |
| a Claude builder's shell | Claude Code's sandbox, state root denied | the same |
| a local builder's shell | (runs in the container) | Landlock, through `src/landlock_launch.py` |
| the gate check | `sandbox-exec` with a Seatbelt profile | Landlock |
| the harness's re-runs of a seat's commands | Seatbelt | Landlock |

The Seatbelt profile also denies writes to the directories above the state
root, since renaming one would carry the state root out from under the rule.
At startup volley checks that the confinement holds and the workspace is still
in reach, and refuses (exit 5) where it can't: no `sandbox-exec`, a kernel
without Landlock, or a state root inside the workspace.

What a seat hears about a hidden test is only the failed item's id and text.
The artifacts handed to runciter are copied by a fixed list of names,
following no link, so none can come from a hidden test.

On a Mac, Docker Desktop's file share defeats Landlock on bind-mounted
folders. `volley contain` solves this by keeping the hidden tests on the host
entirely: the builder's container asks the host for the tests over a
`requests` folder, and the host runs each hidden test in its own container
with no network and the build mounted read-only.

### Limits

- Outside `volley contain`, the hidden tests themselves run the builder's code
  unconfined, in copies under the state root. Code written to copy what it
  finds there to somewhere the next session reads could leak a hidden test.
- A local builder run with `--allow-unsandboxed-builder` has a real shell on
  your host.

## Integrity of a run

- **Signed configs.** volley signs each run config it writes on the host, with
  a key kept under `XDG_CONFIG_HOME`. A resume on the host refuses a config
  it didn't sign, such as one written inside the container, where the builder
  could have rewritten it.
- **Edits to the gate** (tests, fixtures, the check's config) are reported in
  every run, and refused with exit 8 under `--fail-on-gate-edit`.
- **Standing tests** are re-run with the seed's version put back, so a build
  that weakened a test to get green is named.
- **Stray processes.** Full-run seats and the harness's own commands carry a
  `VOLLEY_RUN_ID` mark. When the run ends, volley stops every process of yours
  still carrying that mark (SIGTERM, then SIGKILL), such as a browser a test
  left open.
- **Private state.** A state root volley creates is mode 0700, since
  trajectories hold prompts and tool output.

## Under an editor

`volley acp`, outside the container, asks before every builder command and
every check: a person approving each command takes the container's place. Its
Auto mode, which asks for nothing, is offered only inside the container or
under `--allow-unsandboxed-builder`. It refuses a `claude_cli` builder, whose
own permissions would bypass the editor's prompts.
