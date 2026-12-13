#!/usr/bin/env python3
"""PreToolUse guard: a session ends its own processes by pid, and every other kill waits for the user at a prompt.

A Bash call whose every kill is `kill [-SIGNAL | -s SIGNAL | -n NUMBER] <pid> ...`, with literal positive pids that are
all this session's own, on a plain line (no quotes, escapes, comments, substitutions, heredocs or globs, so the shell
reads it exactly as the hook does), runs. A pid is the session's own when both hold:

1. It carries the session's mark: its environment has CLAUDE_CODE_SESSION_ID equal to the hook's session_id, or its
   stdout or stderr is open on a file under /private/tmp/claude-<uid>/<project>/<session_id>/tasks/.
2. It sits in a process group one of the session's Bash calls made: its process group id is not its own pid, and the
   group's leader has exited or is a live descendant of the session's Claude process.

Services a Bash call started (VS Code, the tmux server, Colima, adb) carry a session's id too, but each detached into
its own group, so the second test keeps them out. Everything else, pkill and killall included, is held at a prompt,
since a port-based kill once took VS Code's own processes down with every session in them. kill -0 only checks a
process exists and runs.

Fails open: any exception exits 0 with no decision.
"""
import ctypes
import ctypes.util
import json
import os
import re
import signal
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from plain_ask import hold  # noqa: E402
from shell_words import ASSIGNMENT, KEYWORDS, command_index, commands, expanded  # noqa: E402

KILLERS = {"kill", "pkill", "killall"}
PID = re.compile(r"[1-9][0-9]*")
# A redirection word: one that names its target (2>/dev/null) or one whose target is the next word (2> file).
REDIRECT_WITH_TARGET = re.compile(r"\d*(?:>>?|<|&>)\S+")
REDIRECT_ALONE = re.compile(r"\d*(?:>>?|<|&>)")
SIGNAL_NAMES = {s.name[3:] for s in signal.Signals}
# The characters of a line the hook lets a kill run from: words, assignments, paths and the ; & | > operators.
PLAIN = re.compile(r"[A-Za-z0-9 \t\n_\-./:,+@=~;&|>]*")
# 2>&1 and &> copy a descriptor, and the & in them would split the line where the shell does not.
DESCRIPTOR_COPY = re.compile(r">&|&>")
CTL_KERN, KERN_PROCARGS2 = 1, 49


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


def without_redirections(words):
    """The words with each redirection and its target left out."""
    kept, skip = [], False
    for word in words:
        if skip:
            skip = False
        elif REDIRECT_ALONE.fullmatch(word):
            skip = True
        elif not REDIRECT_WITH_TARGET.fullmatch(word):
            kept.append(word)
    return kept


def kills(command):
    """Each kill the command runs as ("pids", [pid, ...]), or ("hold", reason) for one only the user can let run."""
    for words in expanded(command):
        j = command_index(words, KILLERS)
        if j >= len(words) or os.path.basename(words[j].lstrip("=")) not in KILLERS:
            continue
        name = os.path.basename(words[j].lstrip("="))
        args = without_redirections(words[j + 1:])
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
    with no quotes, escapes, comments, substitutions, heredocs, globs or descriptor copies, the shell splits words
    and commands exactly as shell_words does, and every kill runs as the command word itself."""
    if not PLAIN.fullmatch(command) or DESCRIPTOR_COPY.search(command):
        return "the line has quotes, escapes, comments, substitutions, globs or descriptor copies, and only a plain line is read for a kill it lets run"
    for words in commands(command):
        start = 0
        while start < len(words) and (words[start] in KEYWORDS or ASSIGNMENT.match(words[start])):
            start += 1
        # zsh runs =kill as the kill binary, wherever the word stands.
        if any(os.path.basename(w.lstrip("=")) in KILLERS and (k != start or w.startswith("="))
               for k, w in enumerate(words)):
            return "it names kill past a command's first word"
    return None


def processes():
    """Each live process as pid: (ppid, pgid, command name)."""
    out = subprocess.run(["ps", "-axo", "pid=,ppid=,pgid=,comm="], capture_output=True, text=True, timeout=10).stdout
    table = {}
    for line in out.splitlines():
        parts = line.split(None, 3)
        if len(parts) == 4:
            table[int(parts[0])] = (int(parts[1]), int(parts[2]), parts[3])
    return table


def environment(pid):
    """The process's environment, read through sysctl KERN_PROCARGS2. macOS hides it for Apple's own binaries, and
    for those this is empty."""
    libc = ctypes.CDLL(ctypes.util.find_library("c"), use_errno=True)
    mib = (ctypes.c_int * 3)(CTL_KERN, KERN_PROCARGS2, pid)
    size = ctypes.c_size_t(0)
    if libc.sysctl(mib, 3, None, ctypes.byref(size), None, 0) != 0:
        return None
    buffer = ctypes.create_string_buffer(size.value)
    if libc.sysctl(mib, 3, buffer, ctypes.byref(size), None, 0) != 0:
        return None
    raw = buffer.raw[:size.value]
    argc = int.from_bytes(raw[:4], sys.byteorder)
    # argc, the executable path, NUL padding, then argc arguments, then the environment, each NUL-terminated.
    parts = raw[4:].split(b"\0")
    i = 1
    while i < len(parts) and parts[i] == b"":
        i += 1
    env = {}
    for part in parts[i + argc:]:
        if not part:
            break
        key, sep, value = part.partition(b"=")
        if sep:
            env[key.decode(errors="replace")] = value.decode(errors="replace")
    return env


def output_files(pid):
    """The files the process's stdout and stderr are open on."""
    out = subprocess.run(["lsof", "-w", "-a", "-p", str(pid), "-d", "1,2", "-Fn"],
                         capture_output=True, text=True, timeout=10).stdout
    return [line[1:] for line in out.splitlines() if line.startswith("n")]


def descends_from(pid, ancestor, table):
    """Whether pid is a live process below ancestor in the process tree, ancestor itself excluded."""
    seen = set()
    while pid in table and pid not in seen and pid > 1:
        seen.add(pid)
        pid = table[pid][0]
        if pid == ancestor:
            return True
    return False


def not_owned(pid, session_id, claude_pid, table):
    """Why the pid is not this session's own, or None when it is."""
    env = environment(pid) if pid in table else None
    if env is None:
        return "pid %d is not a process the hook can read" % pid
    pgid = table[pid][1]
    if pgid == pid:
        return "pid %d leads its own process group, as a detached service does" % pid
    marked = env.get("CLAUDE_CODE_SESSION_ID") == session_id
    owners = set()
    if not marked:
        tasks = re.compile(r"/private/tmp/claude-%d/.+/([0-9a-f-]{36})/tasks/" % os.getuid())
        owners = {m.group(1) for m in map(tasks.match, output_files(pid)) if m}
        marked = session_id in owners
    if not marked:
        other = next(iter(owners), None) or env.get("CLAUDE_CODE_SESSION_ID")
        if other:
            return "pid %d belongs to session %s, not this one" % (pid, other)
        return "pid %d carries no mark of this session" % pid
    if pgid in table and not descends_from(pgid, claude_pid, table):
        return "pid %d sits in process group %d, which none of this session's Bash calls made" % (pid, pgid)
    return None


def claude_process(table):
    """This session's Claude process: CLAUDE_PID when set, else the hook's nearest ancestor that is the Claude binary."""
    if os.environ.get("CLAUDE_PID", "").isdigit():
        return int(os.environ["CLAUDE_PID"])
    pid = os.getppid()
    while pid in table and pid > 1:
        if os.path.basename(table[pid][2]) == "claude":
            return pid
        pid = table[pid][0]
    return None


def reason(command, session_id, claude_pid=None, table=None):
    """Why the command's kills need the user's go, or None when it runs no kill or ends only this session's processes."""
    found = list(kills(command))
    if not found:
        return None
    held = next((why for kind, why in found if kind == "hold"), None)
    if held:
        return held
    not_plain = plain(command)
    if not_plain:
        return not_plain
    if not session_id:
        return "the hook was given no session id"
    try:
        table = processes() if table is None else table
        claude_pid = claude_process(table) if claude_pid is None else claude_pid
        for _, pids in found:
            for pid in pids:
                why = not_owned(pid, session_id, claude_pid, table)
                if why:
                    return why
    except (OSError, subprocess.SubprocessError) as error:
        return "the hook could not read the processes it names (%s)" % error
    return None


def main():
    data = json.load(sys.stdin)
    if data.get("tool_name") != "Bash":
        return
    why = reason((data.get("tool_input") or {}).get("command", ""), data.get("session_id", ""))
    if why:
        hold(data, "%s, and only a kill by pid of this session's own processes runs without the user's go" % why)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
