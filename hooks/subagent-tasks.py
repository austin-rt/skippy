#!/usr/bin/env python3
"""SubagentStop guard: a subagent cannot finish while a background Bash task it started is still running.

Claude Code keeps a background subagent's background tasks running after the subagent ends, and nothing then stops
them. The subagent's transcript records each task it started ("Command running in background with ID: <id>. Output is
being written to: <file>"), and a task still runs while any process holds its output file open. The first stop with a
task still running is blocked, naming each task id to stop with TaskStop. A second stop with one still running, after
that block, ends what the subagent left itself: the process groups of the processes holding the task's output file,
which only that task's processes hold.

Fails open: any exception exits 0 with no decision.
"""
import json
import os
import re
import signal
import subprocess
import sys

STARTED = re.compile(r"Command running in background with ID: (\w+)\. Output is being written to: (\S+?\.output)")


def started_tasks(transcript):
    """Each background task the transcript's Bash calls started, as (task id, output file), in order."""
    tasks = {}
    with open(transcript, encoding="utf-8", errors="replace") as lines:
        for line in lines:
            if "Command running in background with ID" not in line:
                continue
            content = (json.loads(line).get("message") or {}).get("content")
            for block in content if isinstance(content, list) else []:
                if block.get("type") != "tool_result":
                    continue
                text = block.get("content")
                text = " ".join(b.get("text", "") for b in text if isinstance(b, dict)) if isinstance(text, list) else str(text)
                for task_id, output in STARTED.findall(text):
                    tasks[task_id] = output
    return list(tasks.items())


def holders(output):
    """The pids of the processes holding the file open."""
    result = subprocess.run(["lsof", "-w", "-t", output], capture_output=True, text=True, timeout=10)
    return [int(p) for p in result.stdout.split() if p.isdigit()]


def running(transcript):
    """Each task the transcript started that still runs, as (task id, [pids holding its output])."""
    found = []
    for task_id, output in started_tasks(transcript):
        if os.path.exists(output):
            pids = holders(output)
            if pids:
                found.append((task_id, pids))
    return found


def end(pids):
    """Ends each process's group, and the process itself where it leads none."""
    for pid in pids:
        try:
            pgid = os.getpgid(pid)
            if pgid > 1 and pgid not in (os.getpgrp(), os.getpgid(os.getppid())):
                os.killpg(pgid, signal.SIGTERM)
            else:
                os.kill(pid, signal.SIGTERM)
        except ProcessLookupError:
            pass


def main():
    data = json.load(sys.stdin)
    transcript = data.get("agent_transcript_path")
    if not transcript or not os.path.isfile(transcript):
        return
    tasks = running(transcript)
    if not tasks:
        return
    ids = ", ".join(task_id for task_id, _ in tasks)
    if data.get("stop_hook_active"):
        end([pid for _, pids in tasks for pid in pids])
        print(json.dumps({"systemMessage": "subagent-tasks.py ended the background tasks the subagent left running: %s." % ids}))
        return
    print(json.dumps({"decision": "block", "reason": (
        "~/.claude/hooks/subagent-tasks.py: background tasks you started are still running: %s. Stop each with TaskStop "
        "(task_id is the id above), shut down any simulator or emulator you booted, and name what you stopped in your "
        "report. Then finish." % ids)}))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
