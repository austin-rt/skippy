#!/usr/bin/env python3
"""For each process whose number starts a line of standard input: `<pid> <physical footprint in MB> <CPU seconds used>
<CPU seconds used, with those of its ended children>`. A process that is gone, or another user's, gets no line. budget.sh
reads it.

A footprint counts the pages macOS compressed, which `ps` leaves out of resident memory. It comes from the kernel's own
record (proc_pid_rusage), since `top` has sysmond read every process each time."""
import ctypes
import sys


class Usage(ctypes.Structure):  # rusage_info_v1, in <sys/resource.h>
    _fields_ = [("uuid", ctypes.c_uint8 * 16)] + [(name, ctypes.c_uint64) for name in (
        "user", "system", "idle_wakeups", "interrupt_wakeups", "pageins", "wired", "resident", "footprint", "start", "exit",
        "child_user", "child_system", "child_idle_wakeups", "child_interrupt_wakeups", "child_pageins", "child_elapsed")]


class Timebase(ctypes.Structure):
    _fields_ = [("numer", ctypes.c_uint32), ("denom", ctypes.c_uint32)]


system = ctypes.CDLL("/usr/lib/libSystem.dylib")
base = Timebase()
system.mach_timebase_info(ctypes.byref(base))
second = 1e9 * base.denom / base.numer  # the times are in Mach ticks: 1 ns on Intel, 125/3 ns on Apple silicon

for line in sys.stdin:
    if not line.strip():
        continue
    pid, use = int(line.split()[0]), Usage()
    if system.proc_pid_rusage(pid, 1, ctypes.byref(use)) == 0:
        own = use.user + use.system
        print(pid, use.footprint >> 20, int(own / second), "%.1f" % ((own + use.child_user + use.child_system) / second))
