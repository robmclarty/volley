#!/usr/bin/env bash
# Run volley's check on Linux, from a Mac, in a container.
#
# Why it exists: v0.13.0's publish failed on eight tests that pass on macOS.
# 161 commits had only ever run on the Mac they were written on, and the first
# Linux run was the release's own CI. This runs the same check CI runs, on the
# working tree as it stands (tracked files and new ones, uncommitted edits
# included), before anything is pushed.
#
#   pnpm check:linux                        # the whole check, as CI runs it
#   pnpm check:linux test/unit/x.test.ts    # only these test files, under vitest
#
# What it sets up, each for a failure it would otherwise hide or invent:
#   - a copy of the tree inside the container, since Landlock can't see through
#     Docker Desktop's file share and the Mac's node_modules holds Mac binaries
#   - the `node` user, since some tests skip as root
#   - `--init`, since without it a killed process stays a zombie and the tests
#     that wait for one to die fail
#   - no `~/.local/state`, as on a fresh CI runner: pnpm's install makes it, and
#     the v0.13.0 Landlock bug only showed where it was missing
#
# It is close to CI and not the same: the kernel is Docker Desktop's, not
# GitHub's Ubuntu one. The real `docker run` suites (VOLLEY_SANDBOX_TEST) don't
# run here; CI's `container` job runs those.
set -euo pipefail

IMAGE="${VOLLEY_CHECK_LINUX_IMAGE:-node:24}"

root="$(git rev-parse --show-toplevel)"
cd "$root"

if ! docker info >/dev/null 2>&1; then
  echo "check:linux: docker isn't running. Start Docker Desktop and run it again." >&2
  exit 1
fi

if [ "$#" -gt 0 ]; then
  run="pnpm exec vitest run $(printf '%q ' "$@")"
else
  run="pnpm check"
fi

inside='
set -euo pipefail
mkdir -p "$HOME/work" "$HOME/bin"
cd "$HOME/work"
tar -xf -
git init -q
git add -A
git -c user.name=check -c user.email=check@localhost commit -q -m tree
corepack enable --install-directory "$HOME/bin"
export PATH="$HOME/bin:$PATH" COREPACK_ENABLE_DOWNLOAD_PROMPT=0 CI=true
pnpm install --frozen-lockfile
rm -rf "$HOME/.local/state"
echo "check:linux: $(uname -sr), node $(node --version), as $(id -un)"
status=0
eval "$RUN" || status=$?
# A failing slot prints only its status line: what broke is in .check/, which
# goes when the container does.
if [ "$status" -ne 0 ] && [ -f .check/summary.json ]; then
  failed=$(node -e "
    const s = require(\"./.check/summary.json\");
    console.log(s.checks.filter((c) => c.ok === false).map((c) => c.name).join(\" \"));
  " 2>/dev/null) || failed=""
  for slot in $failed; do
    for f in ".check/$slot.stdout.txt" ".check/$slot.stderr.txt"; do
      [ -s "$f" ] || continue
      echo "----- $f (last 200 lines) -----"
      tail -n 200 "$f"
    done
  done
fi
exit "$status"
'

# Every tracked file and every new one git doesn't ignore, as it is on disk.
# A tracked file deleted in the working tree is left out, as a commit would.
git ls-files -z --cached --others --exclude-standard \
  | while IFS= read -r -d '' path; do
      if [ -e "$path" ] || [ -L "$path" ]; then printf '%s\0' "$path"; fi
    done \
  | COPYFILE_DISABLE=1 tar --null -T - -cf - \
  | docker run --rm -i --init --user node -e RUN="$run" "$IMAGE" bash -c "$inside"
