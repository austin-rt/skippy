#!/usr/bin/env python3
"""Opening a session takes it over: any other running copy of it is closed.

SessionStart, every source. Claude Code records each running process in
~/.claude/sessions/<pid>.json with its sessionId. When another live process
holds the session id this one just started with, as when a tmux session is
opened again in VS Code with "open anyway" or resumed from Remote Control, that
copy is closed: its tmux pane is killed, then the process gets SIGTERM and,
after 5 seconds, SIGKILL. The newest copy always wins.

VS Code reattaches the session's Remote Control link itself once the old copy
is gone. A terminal claims Remote Control before this hook runs, so it refuses
while the old copy holds it; when the new copy runs in tmux, this hook types
/remote-control <session name> into its pane after that refusal.

Fails open: any exception exits 0 with no decision.
"""
import json
import os
import shutil
import subprocess
import sys
import time

SESSIONS = os.path.expanduser("~/.claude/sessions")
GRACE_SECONDS = 5
# Only a cap: the wait ends when the copy holds Remote Control or its startup prints this notice.
REMOTE_CONTROL_WAIT_SECONDS = 60
REMOTE_CONTROL_REFUSED = "Remote Control not started here"
# Hooks run without Homebrew on PATH.
TMUX = shutil.which("tmux") or next((p for p in ("/opt/homebrew/bin/tmux", "/usr/local/bin/tmux") if os.path.exists(p)), None)


def parent(pid):
    out = subprocess.run(["ps", "-o", "ppid=", "-p", str(pid)], capture_output=True, text=True).stdout.strip()
    return int(out) if out.isdigit() else 0


def ancestors(pid):
    """This hook's own process chain, so the copy that runs it is never closed."""
    chain = set()
    while pid > 1 and pid not in chain:
        chain.add(pid)
        pid = parent(pid)
    return chain


def started(pid):
    # The session record writes procStart in UTC, in the C locale's date format.
    return subprocess.run(["ps", "-o", "lstart=", "-p", str(pid)], capture_output=True, text=True,
                          env={**os.environ, "TZ": "UTC", "LC_ALL": "C"}).stdout.strip()


def other_copies(session_id):
    """Each other live process on this session, with whether it holds Remote Control."""
    mine = ancestors(os.getpid())
    copies = []
    for name in os.listdir(SESSIONS):
        if not name.endswith(".json") or not name[:-5].isdigit():
            continue
        pid = int(name[:-5])
        if pid in mine:
            continue
        try:
            with open(os.path.join(SESSIONS, name)) as f:
                record = json.load(f)
        except (OSError, ValueError):
            continue
        if record.get("sessionId") != session_id:
            continue
        # A record left behind by a process that exited can name a pid the system has since reused.
        if not record.get("procStart") or " ".join(started(pid).split()) != " ".join(record["procStart"].split()):
            continue
        copies.append((pid, bool(record.get("bridgeSessionId"))))
    return copies


def tmux_panes():
    if not TMUX:
        return {}
    out = subprocess.run([TMUX, "list-panes", "-a", "-F", "#{pane_pid} #{pane_id} #{session_name}"],
                         capture_output=True, text=True).stdout
    panes = {}
    for line in out.splitlines():
        pane_pid, pane_id, session = line.split(" ", 2)
        panes[int(pane_pid)] = (pane_id, session)
    return panes


def pane_of(pid, panes):
    while pid > 1:
        if pid in panes:
            return panes[pid]
        pid = parent(pid)
    return None


def alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def close(pids, panes):
    for pid in pids:
        pane = pane_of(pid, panes)
        if pane:
            subprocess.run([TMUX, "kill-pane", "-t", pane[0]], capture_output=True)
        if alive(pid):
            os.kill(pid, 15)
    deadline = time.time() + GRACE_SECONDS
    while time.time() < deadline and any(alive(pid) for pid in pids):
        time.sleep(0.25)
    for pid in pids:
        if alive(pid):
            os.kill(pid, 9)


def take_over(session_id):
    """Closes every other live copy of the session. Returns where they ran and whether one held Remote Control."""
    if not os.path.isdir(SESSIONS):
        return "", False
    copies = other_copies(session_id)
    if not copies:
        return "", False
    panes = tmux_panes()
    pids = [pid for pid, _ in copies]
    where = ", ".join(f"tmux {pane[1]}" if pane else f"pid {pid}" for pid in pids for pane in [pane_of(pid, panes)])
    close(pids, panes)
    return where, any(remote for _, remote in copies)


def own_claude_pid():
    for pid in sorted(ancestors(os.getpid())):
        if os.path.exists(os.path.join(SESSIONS, f"{pid}.json")):
            return pid
    return None


def session_record(pid):
    try:
        with open(os.path.join(SESSIONS, f"{pid}.json")) as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def holds_remote_control(pid):
    return bool(session_record(pid).get("bridgeSessionId"))


def startup_refused_remote_control(pane):
    # A resumed session replays its history, which can hold an earlier copy's notice and the /remote-control that answered it.
    screen = " ".join(subprocess.run([TMUX, "capture-pane", "-p", "-S", "-", "-t", pane[0]],
                                     capture_output=True, text=True).stdout.split())
    refused = screen.rfind(REMOTE_CONTROL_REFUSED)
    return refused >= 0 and screen.rfind("❯ /remote-control") < refused


def claim_remote_control_later(pid, pane):
    """Types /remote-control into this copy's tmux pane once its startup has said it could not take Remote Control."""
    if os.fork():
        return
    os.setsid()
    deadline = time.time() + REMOTE_CONTROL_WAIT_SECONDS
    while time.time() < deadline and alive(pid):
        if holds_remote_control(pid):
            os._exit(0)
        if startup_refused_remote_control(pane):
            # A bare /remote-control registers an auto name (<host>-<adjective>-<noun>), not the session's name.
            name = session_record(pid).get("name") or ""
            subprocess.run([TMUX, "send-keys", "-t", pane[0], "-l", f"/remote-control {name}".rstrip()], capture_output=True)
            subprocess.run([TMUX, "send-keys", "-t", pane[0], "Enter"], capture_output=True)
            os._exit(0)
        time.sleep(0.5)
    os._exit(0)


def main():
    session_id = json.load(sys.stdin).get("session_id")
    if not session_id:
        return
    where, held_remote = take_over(session_id)
    if not where:
        return
    print(json.dumps({"systemMessage": f"Took this session over and closed its other copy: {where}."}))
    sys.stdout.flush()
    pid = own_claude_pid() if held_remote else None
    pane = pane_of(pid, tmux_panes()) if pid else None
    if pane:
        claim_remote_control_later(pid, pane)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
