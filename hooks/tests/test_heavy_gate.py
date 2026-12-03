import json
import subprocess
import sys
import unittest
from pathlib import Path

HOOK = Path(__file__).resolve().parent.parent / "heavy-gate.py"


def decision(command):
    out = subprocess.run([sys.executable, str(HOOK)], capture_output=True, text=True,
                         input=json.dumps({"tool_name": "Bash", "tool_input": {"command": command}})).stdout.strip()
    return json.loads(out)["hookSpecificOutput"]["permissionDecision"] if out else "allow"


class HeavyGate(unittest.TestCase):
    def test_compose_up_is_sent_to_heavy_run(self):
        self.assertEqual(decision("docker compose -f stack.yml up -d"), "deny")

    def test_compose_down_is_sent_to_heavy_run(self):
        self.assertEqual(decision("docker compose -p postgres down"), "deny")

    def test_compose_stop_is_sent_to_heavy_run(self):
        self.assertEqual(decision("docker-compose stop"), "deny")

    def test_compose_ps_runs(self):
        self.assertEqual(decision("docker compose ps"), "allow")

    def test_words_inside_a_quoted_argument_run(self):
        self.assertEqual(decision('git commit -m "docker compose down"'), "allow")

    def test_a_command_already_through_heavy_run_runs(self):
        self.assertEqual(decision("bash ~/.claude/skills/team-system/scripts/heavy-run.sh 'docker compose down'"), "allow")

    def test_npm_ci_is_sent_to_heavy_run(self):
        self.assertEqual(decision("npm ci"), "deny")

    def test_simulator_boot_is_sent_to_heavy_run(self):
        self.assertEqual(decision("xcrun simctl boot 00000001-0000-4000-8000-000000000000"), "deny")

    def test_simulator_shutdown_is_sent_to_heavy_run(self):
        self.assertEqual(decision("xcrun simctl shutdown all"), "deny")

    def test_emulator_launch_is_sent_to_heavy_run(self):
        self.assertEqual(decision("emulator -avd test_pixel -no-window"), "deny")

    def test_emulator_launch_by_at_name_is_sent_to_heavy_run(self):
        self.assertEqual(decision("$ANDROID_HOME/emulator/emulator @test_pixel"), "deny")

    def test_emulator_list_avds_runs(self):
        self.assertEqual(decision("emulator -list-avds"), "allow")

    def test_adb_emu_kill_is_sent_to_heavy_run(self):
        self.assertEqual(decision("adb -s emulator-5554 emu kill"), "deny")

    def test_adb_shell_runs(self):
        self.assertEqual(decision("adb -s emulator-5554 shell getprop sys.boot_completed"), "allow")

    def test_simctl_list_runs(self):
        self.assertEqual(decision("xcrun simctl list devices booted"), "allow")

    def test_expo_run_ios_through_pnpm_exec_is_sent_to_heavy_run(self):
        self.assertEqual(decision("corepack pnpm exec expo run:ios --no-bundler"), "deny")

    def test_npx_expo_run_ios_is_sent_to_heavy_run(self):
        self.assertEqual(decision("npx expo run:ios"), "deny")

    def test_expo_start_runs(self):
        self.assertEqual(decision("npx expo start --port 8081"), "allow")


class Colima(unittest.TestCase):
    def test_colima_stop_goes_through_heavy_run(self):
        self.assertEqual(decision("colima stop"), "deny")

    def test_colima_status_does_not(self):
        self.assertEqual(decision("colima status"), "allow")


if __name__ == "__main__":
    unittest.main()
