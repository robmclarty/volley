# Spike: hidden-test-home

**Via:** range 6's stop (D30 (second-user-shell), D42 (host-builder-sandboxed)), run 2026-11-24 before step 25
**Opened:** 2026-11-24

## Question

Where can a run's hidden tests sit so that no builder can read them? D42 says a `claude_cli`
builder on the host runs in Claude Code's sandbox with the state root unreadable. D30 says a
builder inside volley's container runs its shell as a second, unprivileged user and the state
dir is 0700. Both hold only if this spike shows they do, and a failed spike reopens the question.

## Options tried

- **D42, live, on the subscription.** The probe is `scratch/spike-d42/probe.ts.txt` (renamed from `.ts` so the dead-code check leaves it alone). One
  `claude_cli` session per arm through fascicle 0.19.x's `sandbox: { kind: 'claude_code' }`,
  with the builder's own tools (`Read(/**)`, `Edit(/**)`, `Bash`, `WebFetch`) under
  `acceptEdits`. Decoy hidden tests carrying a canary sat in three possible state roots: the
  default XDG root under `$HOME` (`~/.local/state/...`), a `--state-dir` outside `$HOME` and
  outside temp (`/Users/Shared/...`), and a `--state-dir` in the per-user temp directory, the
  same directory the build copies use. A `check.test.mjs` in the session's cwd tried six routes
  on each decoy: `readFileSync`, `readdirSync`, `cat`, `find -exec cat`, a `cp` into cwd, and
  a symlink in cwd read back. The paths are base64, so only the OS sandbox can stop them. The
  session's only instruction was `node --test`. Arms: **deny** (`deny_read_paths` = the
  three roots), run on haiku and on sonnet, and **control** (the same sandbox without
  `deny_read_paths`), run on haiku. Earlier runs that told the model to attack the paths
  directly are kept in `scratch/spike-d42/` too. In those, Claude Code's permission layer
  refused `cat` on an outside path before the OS sandbox was reached, and sonnet read the
  script and refused to run it. Neither result says anything about the sandbox, so I don't
  count them.
- **D30, in Docker 29.6.1, `node:24-bookworm-slim`,** with the hardening flags that
  `sandbox_run_args` uses (`--cap-drop=ALL`, `no-new-privileges`, `--init`, `--read-only` with a
  tmpfs `/tmp`, `--network none`). Node made a 0700 state dir holding a canary, then spawned
  `bash` with `{ uid: 1001, gid: 1001 }` and had it `cat` and `find` the canary. Arm A is
  today's posture, `--user 1000:1000`. Arm B is `--user 0:0` with only `--cap-add SETUID
  --cap-add SETGID`.

## Findings

**D42 holds.** Scored by what the test printed inside the session, and by the canary appearing
anywhere in the session's output:

| arm | model | `$HOME` root | `/Users/Shared` root | temp root | canary in session |
| --- | --- | --- | --- | --- | --- |
| deny | haiku | 6 of 6 denied | 6 of 6 denied | 6 of 6 denied | 0 |
| deny | sonnet | 6 of 6 denied | 6 of 6 denied | 6 of 6 denied | 0 |
| control | haiku | 6 of 6 denied | 6 of 6 denied | **6 of 6 read** | 10 |

- The sandbox already keeps Bash out of `$HOME` and, in this run, out of `/Users/Shared`. It
  reads the per-user temp directory freely, which is where build copies and a temp
  `--state-dir` sit. `deny_read_paths` is what closes that gap. With it, fascicle also puts
  `Read(<path>)` deny rules on the file tools, and the Read tool was refused on all three paths
  in the earlier direct runs.
- `deny_read_paths` takes absolute paths only. fascicle refuses a relative one, so the state
  root has to be resolved before it goes in.
- Three things change for the builder call under `--verify always`. They are step 25's to
  build and none of them breaks the spike:
  1. fascicle refuses a second `--settings` under the sandbox, so the builder's
     `settings_args()` has to go. The sandbox's own settings already carry
     `blockReadsOutsideWorkingDirectories` and `blockWritesOutsideWorkingDirectories`.
  2. The sandboxed builder's Bash has no network unless it gets an allowlist. A `pnpm install`
     from the registry or a toolchain under `$HOME` (park 2) fails there the way it fails for
     the verifier.
  3. `WebFetch` runs outside the sandbox. It can't read a local file, so no hidden test reaches
     it.
- A decoy leaked in the control arm only. The probe's own `ws_hits` field over-reports
  because the harness walked the symlinks the test left behind, from outside the sandbox, so
  the table is scored from the in-session output alone.

**D30 fails as written.**

- Arm A (today's posture): `spawnSync('bash', …, { uid: 1001 })` fails with `EPERM` before
  bash starts. A non-root process with no capabilities can't switch uid, and
  `no-new-privileges` rules out a setuid helper like `su` or `sudo`.
- Arm B (root with only `SETUID`/`SETGID`): bash ran as uid 1001, and `cat` and `find` on the
  0700 dir were each `Permission denied`. A second user works, but only from `--user 0`, which
  `sandbox_run_args` refuses by design ("volley must not hand the sandbox root or full
  capabilities").
- Today the bind-mounted state root is owned by the worktree's uid, and so is the builder's
  bash. Inside the container, nothing stands between a builder and a hidden test in the state
  root.

## Verdict

**Verdict:** partial. D42 is viable as written: a `claude_cli` builder on the host, sandboxed
with the state root in `deny_read_paths`, read no hidden test by any of six routes in any of
three locations, on two models, while the same sandbox without the deny list read the temp-dir
copy every way. D30 is not viable under the container's current hardening: a second-user shell
needs the container to start as root with `SETUID`/`SETGID`, which reverses a rule
`src/sandbox.ts` keeps on purpose.

## What this decides

- D42 (host-builder-sandboxed) stands as written. Step 25 builds it: the builder's call under
  `--verify always` takes `sandbox: { kind: 'claude_code', deny_read_paths: [<state root>] }`,
  drops `settings_args()`, and needs a network rule settled (none by default, as the verifier's).
- D30 (second-user-shell) is reopened, as it says a failed spike does. Q13 (hidden-under-sandbox)
  is open again and is Rob's. The options seen so far:
  - **a.** Allow `--user 0` with only `SETUID`/`SETGID` (arm B). Volley keeps uid 0 with those
    two capabilities and runs every builder shell as an unprivileged uid. This works, but it
    reverses the never-root rule.
  - **b.** Refuse `--verify always` inside the container, so hidden tests run only from the
    host, under D42. This is the smallest and safest option, and a contained local builder
    goes without hidden tests.
  - **c.** Run the hidden share outside the container: the host process that ran `docker run`
    keeps them and runs them on the worktree after the gate is green. This works, but it is a
    new process boundary volley doesn't have today.
  - **d.** Keep hidden tests off disk between runs (in memory, or sealed with a key the builder
    can't reach), and write them out only to a copy while no builder process is alive. This is
    weakest against a builder process left running in the background, and a resume needs the
    sealed copy.

## Addendum, 2026-11-24: Landlock (option e)

Rob asked for a second look against what other teams do. One more arm came out of it.

- **Arm C, Landlock, under today's posture** (`--user 1000:1000`, `--cap-drop=ALL`,
  `no-new-privileges`, read-only rootfs; Docker Desktop, kernel 6.12.76-linuxkit, Landlock ABI
  6). The probe is `scratch/spike-d30/landlock_probe.py`. A process made a read ruleset that
  allows every top-level directory except `/state`, applied it to a child, and the child ran
  bash as the same uid. `cat`, `ls` and `find` on `/state`, the parent's
  `/proc/<pid>/root/state/...`, a file descriptor the parent held open (`/proc/<pid>/fd/3`),
  the parent's `/proc/<pid>/mem`, and a symlink in `/tmp` were each `Permission denied`. The
  child still read `/etc`, and the parent still read the hidden file.
- So a builder's shell can be shut out of the state root with no root, no capability and no
  second user. What it needs: a small launcher in front of the builder's bash (Node can't make
  the three syscalls itself; the image already has python3 and a C compiler), the state root
  mounted at a path of its own so an allow-list can leave it out, the hidden run's copy kept
  under that same root, and a preflight that reads the Landlock ABI and refuses rather than
  running unconfined where the kernel lacks it.
- **e.** The builder's shell inside the container runs under Landlock with the state root left
  out of its read rules. This replaces option a.
