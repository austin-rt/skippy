import errno
import importlib.util
import json
import os
import shutil
import signal
import subprocess
import sys
import time
import unittest
import uuid
from pathlib import Path

HOOK = Path(__file__).resolve().parent.parent / "kill-ask.py"
spec = importlib.util.spec_from_file_location("kill_ask", HOOK)
hook = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hook)

SESSION = str(uuid.uuid4())
OTHER = str(uuid.uuid4())
ENDED = str(uuid.uuid4())
SLEEPER = "import time; time.sleep(60)"
SESSIONS = Path("/private/tmp/claude-%d/test-kill-ask-sessions-%s" % (os.getuid(), uuid.uuid4()))


def setUpModule():
    """OTHER runs: its sessions/<pid>.json names a live process. ENDED's names a pid no process has. The test
    processes work in /, since a test run from a session's scratchpad would mark them as that session's."""
    global other_claude, start_folder
    start_folder = os.getcwd()
    os.chdir("/")
    other_claude = subprocess.Popen([sys.executable, "-c", SLEEPER])
    ended = subprocess.Popen(["/usr/bin/true"])
    ended.wait()
    SESSIONS.mkdir(parents=True)
    for session, pid in ((OTHER, other_claude.pid), (ENDED, ended.pid)):
        (SESSIONS / ("%d.json" % pid)).write_text(json.dumps({"pid": pid, "sessionId": session}))
    hook.SESSION_FILES = [str(SESSIONS / "*.json")]


def tearDownModule():
    other_claude.kill()
    other_claude.wait()
    shutil.rmtree(SESSIONS)
    os.chdir(start_folder)


def parsed(command):
    return list(hook.kills(command))


class Parsing(unittest.TestCase):
    def test_a_plain_kill_names_its_pids(self):
        self.assertEqual(parsed("kill 123 456"), [("pids", [123, 456])])

    def test_each_signal_form_names_its_pids(self):
        for command in ("kill -9 123", "kill -TERM 123", "kill -SIGTERM 123", "kill -s TERM 123", "kill -n 9 123"):
            self.assertEqual(parsed(command), [("pids", [123])], command)

    def test_operators_end_a_kill(self):
        self.assertEqual(parsed("kill 123 || true && kill 456 | cat & kill 789"),
                         [("pids", [123]), ("pids", [456]), ("pids", [789])])

    def test_each_kill_of_the_line_is_read(self):
        self.assertEqual(parsed("kill 1234; sleep 1; kill -9 5678"), [("pids", [1234]), ("pids", [5678])])

    def test_kill_0_only_checks_and_is_not_a_kill(self):
        self.assertEqual(parsed("kill -0 123 && echo up"), [])

    def test_pkill_and_killall_are_held(self):
        self.assertEqual(parsed("pkill -f node"), [("hold", "it runs pkill")])
        self.assertEqual(parsed("killall node"), [("hold", "it runs killall")])

    def test_a_pid_that_is_not_a_literal_is_held(self):
        for command in ("kill $(lsof -ti :3000)", "kill $PID", "kill %1", "kill `cat pid`"):
            self.assertEqual(parsed(command)[0][0], "hold", command)

    def test_a_pid_given_a_literal_value_earlier_in_the_line_is_read(self):
        self.assertEqual(parsed("PID=123; kill $PID"), [("pids", [123])])

    def test_zero_and_negative_pids_are_held(self):
        for command in ("kill 0", "kill -9 -123", "kill -123", "kill -- -123"):
            self.assertEqual(parsed(command)[0][0], "hold", command)

    def test_a_kill_through_a_runner_is_held(self):
        self.assertIn("xargs", parsed("echo 123 | xargs kill 456")[0][1])
        self.assertIn("sudo", parsed("sudo kill 123")[0][1])

    def test_a_kill_with_no_pid_or_no_signal_is_held(self):
        self.assertEqual(parsed("kill -9")[0][0], "hold")
        self.assertEqual(parsed("kill -s")[0][0], "hold")

    def test_a_line_that_is_not_plain_is_held(self):
        for command in ("kill 111 ';' 222", "kill 111 '>' 222", 'kill 111 "(" 222', "kill 111 \\; 222",
                        "kill 111 \\\n 222", "bash -c 'kill 111'", 'kill 111; echo "ended"', "# note\nkill 111",
                        "kill 111; echo a\\ #; kill 222", "kill 111; echo $(true)#; kill 222",
                        "kill 111\ncat <<E\\OF\nx\nEOF\nkill 222", "kill 111; ls 2*", "kill 111 2>&1 222",
                        "kill 111 &> 222", "kill 111 2>/dev/null", "kill 111 222>/dev/null",
                        "kill 111 >| x 222", "kill 111; kill>x 222"):
            self.assertIn("only a plain line", hook.reason(command, SESSION, os.getpid()), command)

    def test_kill_past_a_command_word_is_held(self):
        for command in ("kill 111; builtin kill 222", "kill 111; noglob kill 222", "kill 111; =kill 222",
                        "=kill 111"):
            self.assertIn("past a command's first word", hook.reason(command, SESSION, os.getpid()), command)


class Ownership(unittest.TestCase):
    """Real processes, started the way a Bash call starts them: a shell that leads a new process group."""

    def setUp(self):
        self.pids, self.shells = [], []
        self.tasks = None

    def tearDown(self):
        for pid in self.pids:
            try:
                os.kill(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        for shell in self.shells:
            shell.wait()
        if self.tasks:
            shutil.rmtree(self.tasks.parent.parent)

    def start(self, code=SLEEPER, session=SESSION, stdout="/dev/null", leader_waits=False, cwd=None, name=""):
        """The pid of a python process started in the background by a shell that leads its own group. The shell
        exits at once, leaving the process an orphan, unless leader_waits."""
        env = {k: v for k, v in os.environ.items() if k != "CLAUDE_CODE_SESSION_ID"}
        if session:
            env["CLAUDE_CODE_SESSION_ID"] = session
        script = "%s -c '%s' %s >%s 2>&1 & echo $!; %s" % (sys.executable, code, name, stdout,
                                                           "wait" if leader_waits else "")
        shell = subprocess.Popen(["/bin/sh", "-c", script], env=env, stdout=subprocess.PIPE, text=True,
                                 process_group=0, cwd=cwd)
        pid = int(shell.stdout.readline())
        shell.stdout.close()
        self.pids.append(pid)
        self.shells.append(shell)
        if leader_waits:
            self.pids.append(shell.pid)
            self.leader = shell.pid
        else:
            shell.wait()
        time.sleep(0.3)
        return pid

    def why(self, pid, claude_pid=None):
        return hook.reason("kill %d" % pid, SESSION, claude_pid or os.getpid())

    def test_an_orphan_carrying_the_session_id_is_its_own(self):
        self.assertIsNone(self.why(self.start()))

    def test_an_orphan_carrying_another_session_id_is_held_and_named(self):
        self.assertIn(OTHER, self.why(self.start(session=OTHER)))

    def test_a_process_that_detached_into_its_own_group_is_held(self):
        pid = self.start(code="import os, time; os.setsid(); time.sleep(60)")
        self.assertIn("its own process group", self.why(pid))

    def test_an_orphan_writing_to_the_session_task_file_is_its_own(self):
        self.tasks = Path("/private/tmp/claude-%d/test-kill-ask-%s/%s/tasks" % (os.getuid(), uuid.uuid4(), SESSION))
        self.tasks.mkdir(parents=True)
        self.assertIsNone(self.why(self.start(session=None, stdout=self.tasks / "t.output")))

    def test_an_orphan_with_no_mark_is_held(self):
        self.assertIn("no mark", self.why(self.start(session=None)))

    def test_a_live_group_leader_below_the_claude_process_is_its_own(self):
        self.assertIsNone(self.why(self.start(leader_waits=True)))

    def test_a_live_group_leader_that_is_the_claude_process_itself_is_held(self):
        pid = self.start(leader_waits=True)
        self.assertIn("none of this session's Bash calls made", self.why(pid, claude_pid=self.leader))

    def test_one_pid_not_its_own_holds_the_whole_kill(self):
        own, other = self.start(), self.start(session=OTHER)
        self.assertIn(OTHER, hook.reason("kill %d %d" % (own, other), SESSION, os.getpid()))

    def test_a_plain_line_with_operators_leaves_its_own_kill_running(self):
        pid = self.start()
        command = "kill -TERM %d || true; sleep 0; ps -p %d && echo up" % (pid, pid)
        self.assertIsNone(hook.reason(command, SESSION, os.getpid()))

    def test_another_session_marked_only_by_its_task_file_is_named(self):
        self.tasks = Path("/private/tmp/claude-%d/test-kill-ask-%s/%s/tasks" % (os.getuid(), uuid.uuid4(), OTHER))
        self.tasks.mkdir(parents=True)
        self.assertIn(OTHER, self.why(self.start(session=None, stdout=self.tasks / "t.output")))

    def test_a_group_leader_is_held_as_one_before_its_owner_is_named(self):
        pid = self.start(code="import os, time; os.setsid(); time.sleep(60)", session=OTHER)
        self.assertIn("its own process group", self.why(pid))

    def test_a_process_read_that_fails_holds_the_kill(self):
        pid = self.start()
        real = hook.process

        def refused(pid):
            raise OSError(errno.EPERM, "refused")
        hook.process = refused
        try:
            self.assertIn("could not read", self.why(pid))
        finally:
            hook.process = real

    def task_file(self, session):
        self.tasks = Path("/private/tmp/claude-%d/test-kill-ask-%s/%s/tasks" % (os.getuid(), uuid.uuid4(), session))
        self.tasks.mkdir(parents=True)
        return self.tasks / "t.output"

    def leader(self, stdout, session=None):
        """The pid of a process that leads its own group as a Bash call's shell does, a child of this test process."""
        env = {k: v for k, v in os.environ.items() if k != "CLAUDE_CODE_SESSION_ID"}
        if session:
            env["CLAUDE_CODE_SESSION_ID"] = session
        with open(stdout, "w") as out:
            shell = subprocess.Popen([sys.executable, "-c", SLEEPER], env=env, stdout=out, process_group=0)
        self.pids.append(shell.pid)
        self.shells.append(shell)
        time.sleep(0.3)
        return shell.pid

    def run_hook(self, command, path=None):
        """The decision the hook prints for a Bash call, as this test process's Claude process would get it."""
        env = dict(os.environ, PATH=path or os.environ["PATH"], CLAUDE_PID=str(os.getpid()))
        call = {"tool_name": "Bash", "session_id": SESSION,
                "tool_input": {"command": command, "description": "End this session's own test sleepers"}}
        done = subprocess.run([sys.executable, str(HOOK)], input=json.dumps(call), env=env, capture_output=True,
                              text=True, timeout=5)
        return json.loads(done.stdout)["hookSpecificOutput"] if done.stdout else None

    def test_a_pid_with_no_process_is_answered_as_gone(self):
        own, gone = self.start(), self.start()
        os.kill(gone, signal.SIGKILL)
        time.sleep(0.3)
        decision = self.run_hook("kill %d %d" % (own, gone))
        self.assertEqual((decision["permissionDecision"], "pid %d has already exited" % gone in
                          decision["permissionDecisionReason"]), ("deny", True))

    def test_a_pid_whose_arguments_cannot_be_read_is_held(self):
        real = hook.procargs
        hook.procargs = lambda pid: None
        try:
            self.assertIn("not a process the hook can read", self.why(self.start()))
        finally:
            hook.procargs = real

    def test_a_bash_call_shell_that_leads_its_group_below_the_claude_process_is_its_own(self):
        self.assertIsNone(self.why(self.leader(self.task_file(SESSION))))

    def test_a_group_leader_writing_to_the_session_task_file_under_another_parent_is_held(self):
        pid = self.leader(self.task_file(SESSION))
        self.assertIn("its own process group", self.why(pid, claude_pid=1))

    def test_a_group_leader_below_the_claude_process_that_is_not_a_bash_call_is_held(self):
        pid = self.leader("/dev/null", session=SESSION)
        self.assertIn("its own process group", self.why(pid))

    def test_another_sessions_bash_call_shell_is_named(self):
        self.assertIn(OTHER, self.why(self.leader(self.task_file(OTHER))))

    def pipeline(self, stdout):
        """The pids of a Bash call's shell, its xargs and the sleep xargs started: Apple binaries, whose environment
        macOS hides, in the shell's group and writing to pipes, as `... | xargs grep ... 2>/dev/null | head` runs."""
        env = {k: v for k, v in os.environ.items() if k != "CLAUDE_CODE_SESSION_ID"}
        with open(stdout, "w") as out:
            shell = subprocess.Popen(["/bin/sh", "-c", "echo 60 | /usr/bin/xargs /bin/sleep 2>/dev/null | /bin/cat"],
                                     stdout=out, stderr=out, env=env, process_group=0)
        self.shells.append(shell)
        tree = [shell.pid]
        for _ in range(50):
            time.sleep(0.1)
            children = subprocess.run(["pgrep", "-P", str(tree[-1])], capture_output=True, text=True).stdout.split()
            named = {int(pid): subprocess.run(["ps", "-o", "comm=", "-p", pid], capture_output=True,
                                              text=True).stdout.strip() for pid in children}
            step = next((pid for pid, comm in named.items() if comm.endswith(("xargs", "sleep"))), None)
            if step:
                tree.append(step)
                if len(tree) == 3:
                    break
        self.pids.extend(reversed(tree))
        return tree

    def test_a_grandchild_of_the_sessions_bash_call_shell_is_its_own(self):
        shell, xargs, sleep = self.pipeline(self.task_file(SESSION))
        self.assertIsNone(hook.reason("kill %d %d %d" % (sleep, xargs, shell), SESSION, os.getpid()))

    def test_a_descendant_of_another_sessions_bash_call_shell_is_held(self):
        _, _, sleep = self.pipeline(self.task_file(OTHER))
        self.assertIn("no mark", self.why(sleep))

    def test_a_descendant_of_a_claude_child_that_is_not_a_bash_call_is_held(self):
        _, _, sleep = self.pipeline("/dev/null")
        self.assertIn("no mark", self.why(sleep))

    def test_a_descendant_of_a_session_bash_call_shell_under_another_claude_is_held(self):
        _, _, sleep = self.pipeline(self.task_file(SESSION))
        self.assertIn("no mark", self.why(sleep, claude_pid=1))

    def orphan_in_shell_group(self, stdout):
        """The pid of a sleep left in a live Bash call shell's group once its parent exited, launchd now its parent."""
        env = {k: v for k, v in os.environ.items() if k != "CLAUDE_CODE_SESSION_ID"}
        with open(stdout, "w") as out:
            script = "/bin/sh -c '/bin/sleep 60 >/dev/null 2>&1 &'; exec /bin/sleep 61"
            shell = subprocess.Popen(["/bin/sh", "-c", script],
                                     stdout=out, stderr=out, env=env, process_group=0)
        self.shells.append(shell)
        self.pids.append(shell.pid)
        for _ in range(50):
            time.sleep(0.1)
            members = subprocess.run(["pgrep", "-g", str(shell.pid)], capture_output=True, text=True).stdout.split()
            orphan = next((int(pid) for pid in members if hook.process(int(pid))[0] == 1), None)
            if orphan:
                self.pids.append(orphan)
                return orphan
        self.fail("no orphan appeared in group %d" % shell.pid)

    def test_an_orphan_in_the_group_of_the_sessions_live_bash_call_shell_is_its_own(self):
        self.assertIsNone(self.why(self.orphan_in_shell_group(self.task_file(SESSION))))

    def test_an_orphan_in_the_group_of_another_sessions_bash_call_shell_is_held(self):
        self.assertIn("no mark", self.why(self.orphan_in_shell_group(self.task_file(OTHER))))

    def test_no_claude_process_is_known_without_claude_pid(self):
        real = os.environ.pop("CLAUDE_PID", None)
        try:
            self.assertIsNone(hook.claude_process())
        finally:
            if real is not None:
                os.environ["CLAUDE_PID"] = real

    def test_its_own_kill_runs_while_ps_and_lsof_hang(self):
        marked_by_file, marked_by_env = self.start(session=None, stdout=self.task_file(SESSION)), self.start()
        hanging = self.tasks.parent / "bin"
        hanging.mkdir()
        for tool in ("ps", "lsof"):
            (hanging / tool).write_text("#!/bin/sh\nsleep 30\n")
            (hanging / tool).chmod(0o755)
        path = "%s:%s" % (hanging, os.environ["PATH"])
        self.assertIsNone(self.run_hook("kill %d %d" % (marked_by_file, marked_by_env), path))

    def folder(self, session=None):
        """A new working folder: in that session's scratchpad when given, else one with no session in its path."""
        root = Path("/private/tmp/claude-%d/test-kill-ask-%s" % (os.getuid(), uuid.uuid4()))
        self.tasks = root / "x" / "tasks"
        folder = root / session / "scratchpad" if session else root / "scratch"
        folder.mkdir(parents=True)
        return folder

    def test_an_orphan_of_an_ended_session_is_a_stray(self):
        self.assertIsNone(self.why(self.start(session=ENDED)))

    def test_an_orphan_of_a_session_with_no_sessions_file_is_a_stray(self):
        missing = str(uuid.uuid4())
        self.assertIsNone(self.why(self.start(session=missing)))

    def test_an_orphan_writing_to_an_ended_sessions_task_file_is_a_stray(self):
        self.assertIsNone(self.why(self.start(session=None, stdout=self.task_file(ENDED))))

    def test_an_orphan_working_in_an_ended_sessions_scratchpad_is_a_stray(self):
        self.assertIsNone(self.why(self.start(session=None, cwd=self.folder(ENDED))))

    def test_an_orphan_working_in_a_running_sessions_scratchpad_is_held_and_named(self):
        self.assertIn("%s, which is still running" % OTHER, self.why(self.start(session=None, cwd=self.folder(OTHER))))

    def test_an_orphan_with_no_mark_whose_working_folder_was_deleted_is_a_stray(self):
        folder = self.folder()
        pid = self.start(session=None, cwd=folder)
        folder.rmdir()
        self.assertIsNone(self.why(pid))

    def test_an_orphan_whose_working_folder_was_replaced_by_a_new_one_is_a_stray(self):
        folder = self.folder()
        pid = self.start(session=None, cwd=folder)
        folder.rmdir()
        folder.mkdir()
        self.assertIsNone(self.why(pid))

    def test_a_running_sessions_orphan_with_a_deleted_working_folder_is_held(self):
        folder = self.folder()
        pid = self.start(session=OTHER, cwd=folder)
        folder.rmdir()
        self.assertIn("%s, which is still running" % OTHER, self.why(pid))

    def test_an_ended_sessions_process_below_a_live_claude_process_is_held(self):
        _, _, sleep = self.pipeline(self.task_file(ENDED))
        self.assertIn("below session %s, which is still running" % SESSION, self.why(sleep))

    def test_an_ended_sessions_orphan_that_is_a_service_is_held(self):
        self.assertIn("an MCP server, which nobody ends", self.why(self.start(session=ENDED, name="serena-mcp")))

    def test_a_process_of_another_user_is_held(self):
        logd = int(subprocess.run(["pgrep", "-u", "0", "-x", "logd"], capture_output=True, text=True).stdout.split()[0])
        self.assertIn("pid %d runs as another user" % logd, self.why(logd))

    def test_the_hook_lets_a_stray_kill_run(self):
        self.assertIsNone(self.run_hook("kill %d" % self.start(session=ENDED)))


class Services(unittest.TestCase):
    def test_each_service_nobody_ends_is_named(self):
        for exe, argv, comm in (
                ("/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder", ["Finder"], "Finder"),
                ("/usr/libexec/trustd", ["trustd"], "trustd"),
                ("/usr/sbin/cfprefsd", ["cfprefsd"], "cfprefsd"),
                ("/sbin/launchd", ["launchd"], "launchd"),
                ("/Library/Apple/System/Library/x", ["x"], "x"),
                ("/Users/a/.local/share/claude/versions/2.1.332", ["claude"], "claude"),
                ("/Applications/Visual Studio Code.app/Contents/MacOS/Electron", ["Electron"], "Electron"),
                ("/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper.app/Contents/MacOS/Code Helper",
                 ["Code Helper"], "Code Helper"),
                ("/Users/a/.vscode/extensions/x/server", ["server"], "server"),
                ("/opt/homebrew/bin/tmux", ["tmux"], "tmux"),
                ("/Applications/iTerm.app/Contents/MacOS/iTerm2", ["iTerm2"], "iTerm2"),
                ("/opt/homebrew/bin/colima", ["colima", "start"], "colima"),
                ("/opt/homebrew/bin/limactl", ["limactl", "hostagent"], "limactl"),
                ("/opt/homebrew/bin/qemu-system-aarch64",
                 ["qemu-system-aarch64", "-drive", "file=/Users/a/.colima/_lima/colima/diffdisk"], "qemu-system-aarc"),
                ("/usr/bin/ssh", ["ssh: /Users/a/.colima/_lima/colima/ssh.sock [mux]"], "ssh"),
                ("/usr/bin/java", ["java", "-cp", "gradle-daemon-main.jar",
                                   "org.gradle.launcher.daemon.bootstrap.GradleDaemon", "9.3.1"], "java"),
                ("/usr/bin/java", ["java", "-cp", "kotlin-compiler.jar",
                                   "org.jetbrains.kotlin.daemon.KotlinCompileDaemon"], "java"),
                ("/opt/homebrew/bin/watchman", ["watchman", "--foreground"], "watchman"),
                ("/usr/local/bin/docker", ["docker", "compose", "up"], "docker"),
                ("/Applications/Docker.app/Contents/MacOS/com.docker.backend", ["com.docker.backend"], "com.docker.backe"),
                ("/opt/homebrew/bin/containerd", ["containerd"], "containerd"),
                ("/opt/homebrew/bin/adb", ["adb", "-L", "tcp:5037", "fork-server"], "adb"),
                ("/bin/bash", ["bash", "/Users/a/.claude/skills/team-system/scripts/phone-run.sh", "android"], "bash"),
                ("/usr/local/bin/python3", ["python3", "/Users/a/.claude/skills/team-system/scripts/phone_run.py"], "Python"),
                ("/usr/local/bin/node", ["node", "/Users/a/.npm/_npx/x/node_modules/.bin/mcp-server-playwright"], "node"),
                ("/Users/a/.local/bin/uv", ["uv", "run", "serena", "start-mcp-server"], "uv")):
            self.assertIsNotNone(hook.service(exe, argv, comm), exe)

    def test_a_server_a_session_left_is_no_service(self):
        for exe, argv, comm in (
                ("/Users/a/.nvm/versions/node/v24/bin/node", ["node", "/w/node_modules/.bin/vite", "preview"], "node"),
                ("/bin/sleep", ["sleep", "600"], "sleep"),
                ("/opt/homebrew/bin/idb_companion", ["idb_companion", "--udid", "x"], "idb_companion"),
                ("/Users/a/Library/Android/sdk/emulator/emulator", ["emulator", "-avd", "x"], "emulator"),
                ("/Users/a/Library/Android/sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64",
                 ["qemu-system-aarch64", "-avd", "x"], "qemu-system-aarc"),
                ("/usr/bin/ssh", ["ssh", "-N", "-L", "8080:localhost:80", "dev-box"], "ssh"),
                ("/usr/local/bin/python3", ["python3", "-m", "http.server"], "Python"),
                ("/Users/a/Library/Caches/camoufox/Camoufox.app/Contents/MacOS/camoufox", ["camoufox"], "camoufox")):
            self.assertIsNone(hook.service(exe, argv, comm), exe)
