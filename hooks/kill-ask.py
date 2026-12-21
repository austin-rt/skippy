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
its own group and away from the call that started it, so neither test lets them in.

A pid that is not the session's own also runs when it is a stray another session's work left: a process of this user
that every session marking it has left, or, with no mark, one whose working folder no longer exists. A mark is the
session id in the environment, a session's task file on stdout or stderr, or a working folder in a session's
scratchpad, read from the process and each of its parents up to launchd. A session runs while the pid its
sessions/<pid>.json names is live. A stray is held whenever its parents include a live Claude process, or it or any
parent is a Claude process, VS Code, tmux, iTerm, Colima or Lima (QEMU and the ssh connection included), Docker,
an MCP server, a phone run, the adb server, a build daemon sessions share (Gradle, Kotlin, watchman) or a binary of
macOS's own.

A kill whose pids are all the session's own or strays but some have exited is
refused with that answer, since a free pid can be reused before the kill runs. Processes are read straight from the
kernel, never through ps or lsof, which can take longer than a hook may wait on a loaded Mac. Everything else, pkill and killall included, is held at a prompt,
since a port-based kill once took VS Code's own processes down with every session in them. kill -0 only checks a
process exists and runs.

Fails open: any exception exits 0 with no decision.
"""
import ctypes
import ctypes.util
import errno
import glob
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
PROC_PIDFDVNODEPATHINFO, PROC_PIDVNODEPATHINFO, PROC_PIDT_SHORTBSDINFO = 2, 9, 13
GONE = "gone"
SESSION_FILES = [os.path.expanduser("~/.claude/sessions/*.json"),
                 os.path.expanduser("~/.claude-accounts/*/sessions/*.json")]
MACOS = ("/System/", "/usr/libexec/", "/usr/sbin/", "/sbin/", "/Library/Apple/")
SERVICES = ("tmux", "iterm", "colima", "lima", "docker", "com.docker", "containerd", "adb", "watchman")
PHONE_RUN = {"phone-run.sh", "phone_run.py"}
# Colima's ssh control connection and QEMU are plain binaries, known only by the instance folder in their arguments.
COLIMA = ("/.colima/", "/.lima/", "/_lima/")
# Build daemons any session's build reuses, whichever session started them.
SHARED_DAEMONS = ("GradleDaemon", "KotlinCompileDaemon")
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


class VnodeInfoPath(ctypes.Structure):
    """struct vnode_info_path from <sys/proc_info.h>: vinfo_stat opens with a uint32 device and, at byte 8, the inode."""
    _fields_ = [("dev", ctypes.c_uint32), ("mode_nlink", ctypes.c_uint32), ("ino", ctypes.c_uint64),
                ("rest", ctypes.c_byte * 136), ("path", ctypes.c_char * 1024)]


class ProcVnodePathInfo(ctypes.Structure):
    """struct proc_vnodepathinfo from <sys/proc_info.h>: the process's working folder, then its root folder."""
    _fields_ = [("cdir", VnodeInfoPath), ("rdir", VnodeInfoPath)]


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


def short_info(pid):
    """The kernel's short record of the process, or None when no process has the pid."""
    info = ShortInfo()
    if LIBC.proc_pidinfo(pid, PROC_PIDT_SHORTBSDINFO, 0, ctypes.byref(info), ctypes.sizeof(info)) == ctypes.sizeof(info):
        return info
    error = ctypes.get_errno()
    if error == errno.ESRCH:
        return None
    raise OSError(error, "pid %d: %s" % (pid, os.strerror(error)))


def process(pid):
    """The process's (parent pid, process group id), or None when no process has the pid."""
    info = short_info(pid)
    return None if info is None else (info.ppid, info.pgid)


def procargs(pid):
    """The process's arguments, environment and executable path, read through sysctl KERN_PROCARGS2, or None when they
    cannot be read.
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
    return argv, env, parts[0].decode(errors="replace")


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


def working_folder(pid):
    """The process's working folder as (path, device, inode), or None when it cannot be read."""
    info = ProcVnodePathInfo()
    if LIBC.proc_pidinfo(pid, PROC_PIDVNODEPATHINFO, 0, ctypes.byref(info), ctypes.sizeof(info)) != ctypes.sizeof(info):
        return None
    return info.cdir.path.decode(errors="replace"), info.cdir.dev, info.cdir.ino


def folder_gone(pid):
    """Whether the process's working folder was deleted. The kernel keeps a deleted folder's last path, so the folder
    at that path now must be the same one."""
    folder = working_folder(pid)
    if not folder or not folder[0]:
        return False
    try:
        now = os.stat(folder[0])
    except (FileNotFoundError, NotADirectoryError):
        return True
    except OSError:
        return False
    return (now.st_dev & 0xFFFFFFFF, now.st_ino) != folder[1:]


def scratchpad_mark(pid):
    """The id of the session whose scratchpad the process works in, or None."""
    folder = working_folder(pid)
    found = folder and re.match(r"/private/tmp/claude-%d/[^/]+/([0-9a-f-]{36})(/|$)" % os.getuid(), folder[0])
    return found.group(1) if found else None


def running_sessions():
    """{session id: Claude pid} for each session whose sessions/<pid>.json names a live process."""
    running = {}
    for path in {os.path.realpath(p) for pattern in SESSION_FILES for p in glob.glob(pattern)}:
        try:
            with open(path) as f:
                record = json.load(f)
            pid, session = int(record["pid"]), record["sessionId"]
        except (OSError, ValueError, KeyError, TypeError):
            continue
        if pid > 1 and short_info(pid) is not None:
            running[session] = pid
    return running


def service(exe, argv, comm):
    """What the process is when it is one nobody ends as a stray, or None."""
    names = [os.path.basename(w).lower() for w in (exe, argv[0] if argv else "", comm)]
    if exe.startswith(MACOS):
        return "macOS's own %s" % os.path.basename(exe)
    if "claude" in names:
        return "a Claude session"
    if any("visual studio code" in w.lower() or "/.vscode/" in w for w in (exe, *argv[:1])) or \
            any(n.startswith("code helper") for n in names):
        return "VS Code"
    found = next((s for s in SERVICES for n in names if n.startswith(s)), None)
    if found:
        return found
    if any(marker in w for w in argv for marker in COLIMA):
        return "Colima"
    if any(daemon in w for w in argv for daemon in SHARED_DAEMONS):
        return "a build daemon every session's build shares"
    if any(os.path.basename(w) in PHONE_RUN for w in argv):
        return "a phone run"
    if any("mcp" in os.path.basename(w).lower() for w in argv):
        return "an MCP server"
    return None


def not_stray(pid, session_id, claude_pid):
    """Why the pid is not a stray another session's work left, or None when it is one: a process of this user that no
    running session or service holds, marked only by sessions that have ended, or with no mark and a deleted working
    folder."""
    running = running_sessions()
    running[session_id] = claude_pid
    sessions = {claude: session for session, claude in running.items()}
    marks, seen, at = set(), set(), pid
    while at > 1 and at not in seen:
        seen.add(at)
        info = short_info(at)
        if info is None:
            break
        if at == pid and info.uid != os.getuid():
            return "pid %d runs as another user" % pid
        if at in sessions:
            return "pid %d runs below session %s, which is still running" % (pid, sessions[at])
        args = procargs(at)
        if args is None:
            return "pid %d is not a process the hook can read" % at
        argv, env, exe = args
        what = service(exe, argv, info.comm.decode(errors="replace"))
        if what:
            return "pid %d %s %s, which nobody ends as a stray" % (pid, "is" if at == pid else "runs below", what)
        marks |= session_marks(at) | {env.get("CLAUDE_CODE_SESSION_ID"), scratchpad_mark(at)}
        at = info.ppid
    marks.discard(None)
    live = sorted(marks & running.keys())
    if live:
        return "pid %d belongs to session %s, which is still running" % (pid, live[0])
    if marks or folder_gone(pid):
        return None
    return "pid %d carries no mark of an ended session and its working folder still exists" % pid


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
    """Why the command's kills need the user's go, or None when it runs no kill or ends only this session's processes
    and strays.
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
                    stray = not_stray(pid, session_id, claude_pid)
                    if stray:
                        return "%s, and %s" % (why, stray)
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
        hold(data, "%s. Only a kill by pid of this session's own processes or of a stray an ended session left runs without the user's go" % why)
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
