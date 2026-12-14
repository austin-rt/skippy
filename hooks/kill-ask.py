#!/usr/bin/env python3
"""PreToolUse guard: a session ends its own processes by pid, and every other kill waits for the user at a prompt.

A Bash call whose every kill is `kill [-SIGNAL | -s SIGNAL | -n NUMBER] <pid> ...`, with literal positive pids that are
all this session's own, on a plain line (no quotes, escapes, comments, substitutions, heredocs, globs or
redirections, so the shell
reads it exactly as the hook does), runs. A pid is the session's own when either holds:

1. It is a live Bash call's shell of this session, sits below one, or sits in one's process group. The shell is a
   child of the session's Claude process (CLAUDE_PID) with its stdout or stderr open on a file under
   /private/tmp/claude-<uid>/<project>/<session_id>/tasks/. This covers a pipeline's commands, which carry no mark of
   their own when macOS hides an Apple binary's environment and pipes take their output.
2. It carries the session's mark and sits in a process group one of the session's Bash calls made. Its environment
   has CLAUDE_CODE_SESSION_ID equal to the hook's session_id, or its stdout or stderr is open on the session's task
   file, its process group id is not its own pid, and the group's leader has exited or is a live descendant of the
   session's Claude process.

Services a Bash call started (VS Code, the tmux server, Colima, adb) carry a session's id too, but each detached into
its own group and away from the call that started it, so neither test lets them in. A kill whose pids are all the session's own but some have exited is
refused with that answer, since a free pid can be reused before the kill runs. Processes are read straight from the
kernel, never through ps or lsof, which can take longer than a hook may wait on a loaded Mac. Everything else, pkill and killall included, is held at a prompt,
since a port-based kill once took VS Code's own processes down with every session in them. kill -0 only checks a
process exists and runs.

Fails open: any exception exits 0 with no decision.
"""
import ctypes
import ctypes.util
import errno
import json
import os
import re
import signal
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from plain_ask import hold  # noqa: E402
from shell_words import ASSIGNMENT, KEYWORDS, command_index, commands, expanded  # noqa: E402

KILLERS = {"kill", "pkill", "killall"}
PID = re.compile(r"[1-9][0-9]*")
SIGNAL_NAMES = {s.name[3:] for s in signal.Signals}
# The characters of a line the hook lets a kill run from: words, assignments, paths and the ; & | operators. A > is
# left out: zsh passes the digits before it to kill as a pid, and the shared parser keeps it inside a word.
PLAIN = re.compile(r"[A-Za-z0-9 \t\n_\-./:,+@=~;&|]*")
CTL_KERN, KERN_PROCARGS2 = 1, 49
PROC_PIDFDVNODEPATHINFO, PROC_PIDT_SHORTBSDINFO = 2, 13
GONE = "gone"
LIBC = ctypes.CDLL(ctypes.util.find_library("c"), use_errno=True)
LIBC.proc_pidinfo.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_uint64, ctypes.c_void_p, ctypes.c_int]
LIBC.proc_pidfdinfo.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_void_p, ctypes.c_int]


class ShortInfo(ctypes.Structure):
    """struct proc_bsdshortinfo from <sys/proc_info.h>, which the kernel gives for any user's process."""
    _fields_ = ([(name, ctypes.c_uint32) for name in ("pid", "ppid", "pgid", "status")]
                + [("comm", ctypes.c_char * 16)]
                + [(name, ctypes.c_uint32) for name in ("flags", "uid", "gid", "ruid", "rgid", "svuid", "svgid", "rfu")])


class VnodePath(ctypes.Structure):
    """struct vnode_fdinfowithpath from <sys/proc_info.h>: the file's path follows 176 bytes of file and vnode info."""
    _fields_ = [("info", ctypes.c_byte * 176), ("path", ctypes.c_char * 1024)]


def signal_word(word):
    """Whether word, after a leading dash, names a signal: a number, or a name with or without SIG."""
    name = word.upper().removeprefix("SIG")
    return word.isdigit() or name in SIGNAL_NAMES


def kill_pids(args):
    """The pids a kill's arguments name, or the reason they are not a plain `kill [signal] <pid> ...`."""
    args = list(args)
    if args[:1] in (["-s"], ["-n"]):
        if len(args) < 2 or not signal_word(args[1]):
            return "its kill names no signal after %s" % args[0]
        args = args[2:]
    elif args[:1] and args[0].startswith("-") and signal_word(args[0][1:]):
        args = args[1:]
    if not args:
        return "its kill names no pid"
    bad = next((a for a in args if not PID.fullmatch(a)), None)
    if bad is not None:
        return "its kill names %s, which is not a literal positive pid" % ("a $ substitution" if bad.startswith("$") else bad)
    return [int(a) for a in args]


def kills(command):
    """Each kill the command runs as ("pids", [pid, ...]), or ("hold", reason) for one only the user can let run."""
    for words in expanded(command):
        j = command_index(words, KILLERS)
        if j >= len(words) or os.path.basename(words[j].lstrip("=")) not in KILLERS:
            continue
        name = os.path.basename(words[j].lstrip("="))
        args = words[j + 1:]
        # kill -0 delivers no signal: it only checks that the process exists.
        if name == "kill" and args[:1] == ["-0"]:
            continue
        if name != "kill":
            yield "hold", "it runs %s" % name
            continue
        start = 0
        while start < len(words) and (words[start] == "!" or words[start] in KEYWORDS or ASSIGNMENT.match(words[start])):
            start += 1
        if j != start:
            yield "hold", "it runs kill through %s" % os.path.basename(words[start])
            continue
        pids = kill_pids(args)
        yield ("hold", pids) if isinstance(pids, str) else ("pids", pids)


def plain(command):
    """Why a line the hook would let run is not plain enough to read for certain, or None. On a plain line, one
    with no quotes, escapes, comments, substitutions, heredocs, globs or redirections, the shell splits words
    and commands exactly as shell_words does, and every kill runs as the command word itself."""
    if not PLAIN.fullmatch(command):
        return "the line has quotes, escapes, comments, substitutions, globs or redirections, and only a plain line is read for a kill it lets run"
    for words in commands(command):
        start = 0
        while start < len(words) and (words[start] in KEYWORDS or ASSIGNMENT.match(words[start])):
            start += 1
        # zsh runs =kill as the kill binary, wherever the word stands.
        if any(os.path.basename(w.lstrip("=")) in KILLERS and (k != start or w.startswith("="))
               for k, w in enumerate(words)):
            return "it names kill past a command's first word"
    return None


def process(pid):
    """The process's (parent pid, process group id), or None when no process has the pid."""
    info = ShortInfo()
    if LIBC.proc_pidinfo(pid, PROC_PIDT_SHORTBSDINFO, 0, ctypes.byref(info), ctypes.sizeof(info)) == ctypes.sizeof(info):
        return info.ppid, info.pgid
    error = ctypes.get_errno()
    if error == errno.ESRCH:
        return None
    raise OSError(error, "pid %d: %s" % (pid, os.strerror(error)))


def procargs(pid):
    """The process's arguments and environment, read through sysctl KERN_PROCARGS2, or None when they cannot be read.
    macOS hides the environment of Apple's own binaries, and for those it is empty."""
    mib = (ctypes.c_int * 3)(CTL_KERN, KERN_PROCARGS2, pid)
    size = ctypes.c_size_t(0)
    if LIBC.sysctl(mib, 3, None, ctypes.byref(size), None, 0) != 0:
        return None
    buffer = ctypes.create_string_buffer(size.value)
    if LIBC.sysctl(mib, 3, buffer, ctypes.byref(size), None, 0) != 0:
        return None
    raw = buffer.raw[:size.value]
    argc = int.from_bytes(raw[:4], sys.byteorder)
    # argc, the executable path, NUL padding, then argc arguments, then the environment, each NUL-terminated.
    parts = raw[4:].split(b"\0")
    i = 1
    while i < len(parts) and parts[i] == b"":
        i += 1
    argv = [part.decode(errors="replace") for part in parts[i:i + argc]]
    env = {}
    for part in parts[i + argc:]:
        if not part:
            break
        key, sep, value = part.partition(b"=")
        if sep:
            env[key.decode(errors="replace")] = value.decode(errors="replace")
    return argv, env


def output_files(pid):
    """The files the process's stdout and stderr are open on."""
    paths = []
    for fd in (1, 2):
        info = VnodePath()
        size = LIBC.proc_pidfdinfo(pid, fd, PROC_PIDFDVNODEPATHINFO, ctypes.byref(info), ctypes.sizeof(info))
        if size == ctypes.sizeof(info):
            paths.append(info.path.decode(errors="replace"))
    return paths


def claude_child(pid, claude_pid):
    """The pid, or its ancestor, that the Claude process started directly, or None when the pid is not below it."""
    seen = set()
    while pid > 1 and pid not in seen:
        seen.add(pid)
        found = process(pid)
        if found is None:
            return None
        if found[0] == claude_pid:
            return pid
        pid = found[0]
    return None


def session_marks(pid):
    """The ids of the sessions whose task files the process's stdout and stderr are open on."""
    tasks = re.compile(r"/private/tmp/claude-%d/.+/([0-9a-f-]{36})/tasks/" % os.getuid())
    return {m.group(1) for m in map(tasks.match, output_files(pid)) if m}


def not_owned(pid, session_id, claude_pid):
    """Why the pid is not this session's own, GONE when no process has it, or None when it is the session's own."""
    found = process(pid)
    if found is None:
        return GONE
    pgid = found[1]
    args = procargs(pid)
    if args is None:
        return GONE if process(pid) is None else "pid %d is not a process the hook can read" % pid
    shell = claude_child(pid, claude_pid)
    if shell is None and pgid != pid and claude_child(pgid, claude_pid) == pgid:
        shell = pgid
    # A Bash call's shell writes to the session's task file, and marks the pipeline below it whose commands cannot.
    if shell is not None and session_id in session_marks(shell):
        return None
    env = args[1]
    owners = session_marks(pid)
    others = owners - {session_id}
    if pgid == pid:
        if others:
            return "pid %d belongs to session %s, not this one" % (pid, next(iter(others)))
        return "pid %d leads its own process group, as a detached service does" % pid
    if env.get("CLAUDE_CODE_SESSION_ID") != session_id and session_id not in owners:
        other = next(iter(others), None) or env.get("CLAUDE_CODE_SESSION_ID")
        if other:
            return "pid %d belongs to session %s, not this one" % (pid, other)
        return "pid %d carries no mark of this session" % pid
    if process(pgid) is not None and claude_child(pgid, claude_pid) is None:
        return "pid %d sits in process group %d, which none of this session's Bash calls made" % (pid, pgid)
    return None


def claude_process():
    """This session's Claude process, from the CLAUDE_PID Claude Code gives every hook, or None without it."""
    pid = os.environ.get("CLAUDE_PID", "")
    return int(pid) if pid.isdigit() else None


def reason(command, session_id, claude_pid=None, gone=None):
    """Why the command's kills need the user's go, or None when it runs no kill or ends only this session's processes.
    Each pid no process has is added to gone, when given."""
    found = list(kills(command))
    if not found:
        return None
    not_plain = plain(command)
    if not_plain:
        return not_plain
    held = next((why for kind, why in found if kind == "hold"), None)
    if held:
        return held
    if not session_id:
        return "the hook was given no session id"
    try:
        claude_pid = claude_process() if claude_pid is None else claude_pid
        for _, pids in found:
            for pid in pids:
                why = not_owned(pid, session_id, claude_pid)
                if why == GONE:
                    if gone is not None:
                        gone.append(pid)
                elif why:
                    return why
    except OSError as error:
        return "the hook could not read the processes it names (%s)" % error
    return None


def main():
    data = json.load(sys.stdin)
    if data.get("tool_name") != "Bash":
        return
    gone = []
    why = reason((data.get("tool_input") or {}).get("command", ""), data.get("session_id", ""), gone=gone)
    if why:
        hold(data, "%s, and only a kill by pid of this session's own processes runs without the user's go" % why)
    elif gone:
        print(json.dumps({"hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": "%s already exited, so there is nothing to end. Run the call again without %s." % (
                "pid %d has" % gone[0] if len(gone) == 1 else "pids %s have" % ", ".join(map(str, gone)),
                "it" if len(gone) == 1 else "them"),
        }}))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
