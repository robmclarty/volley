"""volley's Landlock launcher: start one command with a path's subtree out of reach.

Inside volley's container, under `--verify always`, every builder shell command
starts through this file (`src/landlock.ts` builds the argv). It makes a
Landlock ruleset that handles every filesystem right the kernel knows, allows
all of them everywhere except beneath each `--deny` path, applies it to itself,
and execs the command, which inherits the ruleset and can never drop it.

Landlock is an allow-list, so "everything but X" is written by walking from `/`
down to X and allowing, at each level, every entry except the one on the way to
X. The directories on the way get no rule of their own (a rule on one would
cover X too), so listing `/`, or any other directory above X, is refused. Mount
the state root at a path of its own (`/state/volley`) and that costs only
`ls /`. A symbolic link gets no rule: the path it names is checked where it
lands.

    python3 -I landlock_launch.py --abi
        prints the kernel's Landlock ABI version and exits 0, or names why there
        is none and exits 1.
    python3 -I landlock_launch.py --deny <path> [--deny <path> ...] -- <program> [<arg> ...]
        execs <program> under the ruleset. Any failure before the exec exits 126
        with the reason on stderr, and the program never runs unconfined.

Python 3 standard library only (the image already carries python3): Node can't
make the three Landlock syscalls itself.
"""

import ctypes
import os
import stat
import struct
import sys

# The generic syscall numbers, the same on x86_64 and aarch64.
SYS_CREATE_RULESET = 444
SYS_ADD_RULE = 445
SYS_RESTRICT_SELF = 446
CREATE_RULESET_VERSION = 1
RULE_PATH_BENEATH = 1
PR_SET_NO_NEW_PRIVS = 38

EXECUTE = 1 << 0
WRITE_FILE = 1 << 1
READ_FILE = 1 << 2
TRUNCATE = 1 << 14
IOCTL_DEV = 1 << 15
# The rights a rule on a file (not a directory) may carry.
FILE_RIGHTS = EXECUTE | WRITE_FILE | READ_FILE | TRUNCATE | IOCTL_DEV

REFUSED = 126
PREFIX = "volley landlock: "


def refuse(reason):
    sys.stderr.write(PREFIX + reason + "\n")
    sys.exit(REFUSED)


def libc():
    return ctypes.CDLL(None, use_errno=True)


def abi_version(c):
    """The kernel's Landlock ABI, or a negative errno. Off Linux the syscall
    numbers mean something else, so none is made."""
    if not sys.platform.startswith("linux"):
        return -38  # ENOSYS
    version = c.syscall(SYS_CREATE_RULESET, None, ctypes.c_size_t(0), CREATE_RULESET_VERSION)
    return version if version >= 0 else -ctypes.get_errno()


def fs_rights(abi):
    """Every filesystem right the ABI knows: 13 bits at ABI 1, then REFER at 2,
    TRUNCATE at 3, and IOCTL_DEV at 5."""
    rights = (1 << 13) - 1
    if abi >= 2:
        rights |= 1 << 13
    if abi >= 3:
        rights |= TRUNCATE
    if abi >= 5:
        rights |= IOCTL_DEV
    return rights


def chain(path):
    """The directories from `/` down to `path`'s parent, each paired with the
    name of its entry on the way to `path`."""
    parts = [part for part in path.split("/") if part != ""]
    steps = []
    here = "/"
    for part in parts:
        steps.append((here, part))
        here = os.path.join(here, part)
    return steps


def allowed_entries(denied):
    """Every path to allow: at each directory on the way to a denied path, each
    entry except the one leading on, and except anything on the way to (or
    beneath) another denied path."""
    keep = {}
    blocked = set()
    for path in denied:
        for parent, name in chain(path):
            blocked.add(os.path.join(parent, name))
            keep.setdefault(parent, set()).add(name)
    entries = []
    for parent in sorted(keep):
        try:
            names = sorted(os.listdir(parent))
        except FileNotFoundError:
            # A denied path that isn't made yet, under a directory that isn't
            # either: nothing here to allow, and no rule will reach it later.
            continue
        for name in names:
            entry = os.path.join(parent, name)
            if entry in blocked or any(entry == d or entry.startswith(d + "/") for d in denied):
                continue
            entries.append(entry)
    return entries


def add_rule(c, ruleset, path, rights):
    try:
        fd = os.open(path, os.O_PATH | os.O_NOFOLLOW | os.O_CLOEXEC)
    except OSError:
        return  # gone since the listing: no rule only narrows what is allowed
    try:
        mode = os.fstat(fd).st_mode
        if stat.S_ISLNK(mode):
            return
        allowed = rights if stat.S_ISDIR(mode) else rights & FILE_RIGHTS
        attr = struct.pack("=Qi", allowed, fd)
        # A rule the kernel refuses only narrows what is allowed, never widens it.
        c.syscall(SYS_ADD_RULE, ruleset, RULE_PATH_BENEATH, attr, 0)
    finally:
        os.close(fd)


def launch(denied, argv):
    c = libc()
    abi = abi_version(c)
    if abi < 1:
        refuse("this kernel has no Landlock (errno " + str(-abi) + "), so the command was not run")
    real = []
    for path in denied:
        if not os.path.isabs(path):
            refuse("a denied path must be absolute: " + path)
        real.append(os.path.realpath(path))
    if "/" in real:
        refuse("refusing to deny the whole filesystem")
    rights = fs_rights(abi)
    attr = struct.pack("=Q", rights)
    ruleset = c.syscall(SYS_CREATE_RULESET, attr, ctypes.c_size_t(len(attr)), 0)
    if ruleset < 0:
        refuse("the ruleset could not be made (errno " + str(ctypes.get_errno()) + ")")
    try:
        entries = allowed_entries(real)
    except OSError as err:
        refuse("the directories above a denied path could not be listed: " + str(err))
    for entry in entries:
        add_rule(c, ruleset, entry, rights)
    if c.prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0:
        refuse("no_new_privs could not be set (errno " + str(ctypes.get_errno()) + ")")
    if c.syscall(SYS_RESTRICT_SELF, ruleset, 0) != 0:
        refuse("the ruleset could not be applied (errno " + str(ctypes.get_errno()) + ")")
    os.close(ruleset)
    try:
        os.execvp(argv[0], argv)
    except OSError as err:
        sys.stderr.write(PREFIX + "could not start " + argv[0] + ": " + err.strerror + "\n")
        sys.exit(127)


def main(args):
    if args == ["--abi"]:
        abi = abi_version(libc())
        if abi < 1:
            sys.stderr.write(PREFIX + "no Landlock in this kernel (errno " + str(-abi) + ")\n")
            sys.exit(1)
        print(abi)
        return
    denied = []
    rest = list(args)
    while len(rest) >= 2 and rest[0] == "--deny":
        denied.append(rest[1])
        rest = rest[2:]
    if len(denied) == 0 or len(rest) < 2 or rest[0] != "--":
        refuse("usage: landlock_launch.py --deny <path> [--deny <path> ...] -- <program> [<arg> ...]")
    launch(denied, rest[1:])


if __name__ == "__main__":
    main(sys.argv[1:])
