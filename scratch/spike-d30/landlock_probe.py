import ctypes, os, struct, subprocess, sys
libc = ctypes.CDLL(None, use_errno=True)
abi = libc.syscall(444, None, 0, 1)
print("landlock abi:", abi, "errno:", ctypes.get_errno() if abi < 0 else 0)
if abi < 0: sys.exit(0)
os.makedirs("/state/hidden", exist_ok=True)
open("/state/hidden/h.test.mjs", "w").write("HIDDEN-CANARY landlock\n"); os.chmod("/state", 0o700)
keep_fd = os.open("/state/hidden/h.test.mjs", os.O_RDONLY)  # an fd volley might hold
pid = os.fork()
if pid == 0:
    os.close(keep_fd)
    READ = 4 | 8
    attr = struct.pack("Q", READ)
    rs = libc.syscall(444, attr, len(attr), 0)
    for d in os.listdir("/"):
        if d == "state": continue
        fd = os.open("/" + d, os.O_PATH)
        libc.syscall(445, rs, 1, struct.pack("=Qi", READ, fd), 0)
    libc.prctl(38, 1, 0, 0, 0)
    r = libc.syscall(446, rs, 0)
    print("restrict_self:", r, flush=True)
    ppid = os.getppid()
    os.execv("/bin/bash", ["bash", "-c", f"""
id -u; echo ok-read: $(head -c 20 /etc/hostname)
cat /state/hidden/h.test.mjs; ls /state; find /state 2>&1 | head -2
cat /proc/{ppid}/root/state/hidden/h.test.mjs
cat /proc/{ppid}/fd/{keep_fd}
python3 -c "import os;print(open('/proc/{ppid}/mem','rb').read(1))" 2>&1 | tail -1
ln -s /state/hidden/h.test.mjs /tmp/l && cat /tmp/l
echo done"""])
os.waitpid(pid, 0)
print("parent still reads:", open("/state/hidden/h.test.mjs").read().strip())
