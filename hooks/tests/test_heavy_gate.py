import json
import os
import shlex
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HOOK = Path(__file__).resolve().parent.parent / "heavy-gate.py"
WRAPPER = "bash ~/.claude/skills/team-system/scripts/heavy-run.sh"


def answer(command):
    out = subprocess.run([sys.executable, str(HOOK)], capture_output=True, text=True,
                         input=json.dumps({"tool_name": "Bash", "tool_input": {"command": command}})).stdout.strip()
    return json.loads(out)["hookSpecificOutput"] if out else {}


def reaches(command):
    """The command the shell runs once the hook has answered."""
    return answer(command).get("updatedInput", {}).get("command", command)


def through_heavy_run(command):
    return "%s %s" % (WRAPPER, shlex.quote(command))


class HeavyCommandsGoThroughHeavyRun(unittest.TestCase):
    def test_compose_up(self):
        self.assertEqual(reaches("docker compose -f stack.yml up -d"), through_heavy_run("docker compose -f stack.yml up -d"))

    def test_compose_down(self):
        self.assertEqual(reaches("docker compose -p postgres down"), through_heavy_run("docker compose -p postgres down"))

    def test_compose_stop(self):
        self.assertEqual(reaches("docker-compose stop"), through_heavy_run("docker-compose stop"))

    def test_npm_ci_is_allowed_rewritten_not_denied(self):
        self.assertEqual(answer("npm ci")["permissionDecision"], "allow")

    def test_npm_ci(self):
        self.assertEqual(reaches("npm ci"), through_heavy_run("npm ci"))

    def test_npm_ci_inside_time_limit(self):
        command = "~/.claude/skills/team-system/scripts/time-limit.sh 60 npm ci"
        self.assertEqual(reaches(command), through_heavy_run(command))

    def test_expo_run_android_inside_time_limit(self):
        command = "time-limit.sh 2400 npx expo run:android"
        self.assertEqual(reaches(command), through_heavy_run(command))

    def test_expo_export(self):
        self.assertEqual(reaches("npx expo export --platform web"), through_heavy_run("npx expo export --platform web"))

    def test_gradlew_assemble(self):
        self.assertEqual(reaches("./gradlew assembleDebug"), through_heavy_run("./gradlew assembleDebug"))

    def test_docker_run(self):
        command = "docker run --rm -v $PWD:/app node:22 npm ci"
        self.assertEqual(reaches(command), through_heavy_run(command))

    def test_eas_local_build(self):
        self.assertEqual(reaches("eas build --local -p ios"), through_heavy_run("eas build --local -p ios"))

    def test_fastlane(self):
        self.assertEqual(reaches("fastlane ios beta"), through_heavy_run("fastlane ios beta"))

    def test_fastlane_through_bundle_exec(self):
        self.assertEqual(reaches("bundle exec fastlane ios beta"), through_heavy_run("bundle exec fastlane ios beta"))

    def test_eas_local_build_through_npx(self):
        self.assertEqual(reaches("npx eas build --local -p ios"), through_heavy_run("npx eas build --local -p ios"))

    def test_adding_the_eas_package_is_an_install(self):
        self.assertEqual(reaches("yarn add eas"), through_heavy_run("yarn add eas"))

    def test_xcodebuild_through_xcrun(self):
        self.assertEqual(reaches("xcrun xcodebuild -scheme App build"), through_heavy_run("xcrun xcodebuild -scheme App build"))

    def test_compose_run(self):
        self.assertEqual(reaches("docker compose run --rm app npm ci"), through_heavy_run("docker compose run --rm app npm ci"))

    def test_simulator_boot(self):
        command = "xcrun simctl boot 00000001-0000-4000-8000-000000000000"
        self.assertEqual(reaches(command), through_heavy_run(command))

    def test_simulator_shutdown(self):
        self.assertEqual(reaches("xcrun simctl shutdown all"), through_heavy_run("xcrun simctl shutdown all"))

    def test_emulator_launch(self):
        self.assertEqual(reaches("emulator -avd test_pixel -no-window"), through_heavy_run("emulator -avd test_pixel -no-window"))

    def test_emulator_launch_by_at_name(self):
        command = "$ANDROID_HOME/emulator/emulator @test_pixel"
        self.assertEqual(reaches(command), through_heavy_run(command))

    def test_adb_emu_kill(self):
        self.assertEqual(reaches("adb -s emulator-5554 emu kill"), through_heavy_run("adb -s emulator-5554 emu kill"))

    def test_expo_run_ios_through_pnpm_exec(self):
        command = "corepack pnpm exec expo run:ios --no-bundler"
        self.assertEqual(reaches(command), through_heavy_run(command))

    def test_npx_expo_run_ios(self):
        self.assertEqual(reaches("npx expo run:ios"), through_heavy_run("npx expo run:ios"))

    def test_colima_stop(self):
        self.assertEqual(reaches("colima stop"), through_heavy_run("colima stop"))


class LightCommandsRunAsTheyAre(unittest.TestCase):
    def test_compose_ps(self):
        self.assertEqual(answer("docker compose ps"), {})

    def test_words_inside_a_quoted_argument(self):
        self.assertEqual(answer('git commit -m "docker compose down"'), {})

    def test_emulator_list_avds(self):
        self.assertEqual(answer("emulator -list-avds"), {})

    def test_adb_shell(self):
        self.assertEqual(answer("adb -s emulator-5554 shell getprop sys.boot_completed"), {})

    def test_simctl_list(self):
        self.assertEqual(answer("xcrun simctl list devices booted"), {})

    def test_expo_start(self):
        self.assertEqual(answer("npx expo start --port 8081"), {})

    def test_colima_status(self):
        self.assertEqual(answer("colima status"), {})

    def test_eas_cloud_build(self):
        self.assertEqual(answer("eas build -p ios"), {})

    def test_eas_without_a_build_through_npx(self):
        self.assertEqual(answer("npx eas whoami"), {})

    def test_bundle_exec_of_a_light_tool(self):
        self.assertEqual(answer("bundle exec rake test"), {})

    def test_gradlew_tasks(self):
        self.assertEqual(answer("./gradlew tasks"), {})


UNWRAPPED = "bash -c 'eval \"$*\"' bash"


class HeavyRunCalls(unittest.TestCase):
    def test_a_heavy_command_stays_through_heavy_run(self):
        self.assertEqual(answer("bash ~/.claude/skills/team-system/scripts/heavy-run.sh 'docker compose down'"), {})

    def test_a_device_script_runs_without_heavy_run(self):
        self.assertEqual(reaches("bash ~/.claude/skills/team-system/scripts/heavy-run.sh bash wait-queue.sh"),
                         UNWRAPPED + " bash wait-queue.sh")

    def test_a_test_run_runs_without_heavy_run(self):
        self.assertEqual(reaches("cd ~/code/web-app && heavy-run.sh 'npx playwright test' > run.log"),
                         "cd ~/code/web-app && " + UNWRAPPED + " 'npx playwright test' > run.log")

    def test_an_unwrapped_command_runs_in_a_child_shell(self):
        with tempfile.TemporaryDirectory() as here:
            out = subprocess.run(["bash", "-c", reaches("heavy-run.sh 'cd / && echo moved'") + "; pwd"], cwd=here,
                                 capture_output=True, text=True).stdout.split()
        self.assertEqual(out, ["moved", os.path.realpath(here)])

    def test_a_call_behind_time_limit_runs_without_heavy_run(self):
        self.assertEqual(reaches("time-limit.sh 3600 bash ~/.claude/skills/team-system/scripts/heavy-run.sh bash wait-queue.sh"),
                         "time-limit.sh 3600 " + UNWRAPPED + " bash wait-queue.sh")

    def test_a_quoted_mention_of_heavy_run_stays(self):
        self.assertEqual(reaches("git commit -m 'retry; heavy-run.sh adb' && heavy-run.sh adb devices"),
                         "git commit -m 'retry; heavy-run.sh adb' && " + UNWRAPPED + " adb devices")

    def test_each_call_is_routed_by_its_own_command(self):
        self.assertEqual(reaches("heavy-run.sh 'npm ci' && heavy-run.sh 'npx playwright test'"),
                         "heavy-run.sh 'npm ci' && " + UNWRAPPED + " 'npx playwright test'")

    def test_only_the_heavy_command_of_a_line_goes_through_heavy_run(self):
        self.assertEqual(reaches("cd app && npm ci && npx playwright test"),
                         "cd app && " + through_heavy_run("npm ci") + " && npx playwright test")

    def test_an_unwrapped_call_beside_a_heavy_command_stays_out_of_heavy_run(self):
        self.assertEqual(reaches("heavy-run.sh bash wait-queue.sh; npm ci"),
                         UNWRAPPED + " bash wait-queue.sh; " + through_heavy_run("npm ci"))

    def test_a_redirect_to_stdout_does_not_split_the_command(self):
        self.assertEqual(reaches("npm ci > ci.log 2>&1"), through_heavy_run("npm ci > ci.log 2>&1"))

    def test_a_braced_variable_does_not_make_a_line_nested(self):
        self.assertEqual(reaches("npm ci --prefix ${APP} && bash wait-queue.sh"),
                         through_heavy_run("npm ci --prefix ${APP}") + " && bash wait-queue.sh")

    def test_a_heavy_command_using_an_unexported_variable_goes_through_heavy_run_with_it(self):
        self.assertEqual(reaches("D=apps/web; npm ci --prefix $D"), through_heavy_run("D=apps/web; npm ci --prefix $D"))

    def test_a_heavy_command_after_a_sourced_file_goes_through_heavy_run_with_it(self):
        self.assertEqual(reaches("source .env && npm ci"), through_heavy_run("source .env && npm ci"))

    def test_a_heavy_command_after_a_read_variable_goes_through_heavy_run_with_it(self):
        self.assertEqual(reaches("read D < .app; npm ci --prefix $D"), through_heavy_run("read D < .app; npm ci --prefix $D"))

    def test_a_read_behind_an_assignment_keeps_the_line_whole(self):
        self.assertEqual(reaches("IFS= read -r D < .app; npm ci --prefix $D"),
                         through_heavy_run("IFS= read -r D < .app; npm ci --prefix $D"))

    def test_an_eval_behind_command_keeps_the_line_whole(self):
        self.assertEqual(reaches("command eval D=web; npm ci --prefix $D"), through_heavy_run("command eval D=web; npm ci --prefix $D"))

    def test_a_heavy_command_after_printf_v_goes_through_heavy_run_with_it(self):
        self.assertEqual(reaches("printf -v D %s web; npm ci --prefix $D"), through_heavy_run("printf -v D %s web; npm ci --prefix $D"))

    def test_an_exported_variable_still_lets_the_line_split(self):
        self.assertEqual(reaches("export D=web; npm ci --prefix $D && bash queue.sh"),
                         "export D=web; " + through_heavy_run("npm ci --prefix $D") + " && bash queue.sh")

    def test_a_light_call_after_an_unexported_variable_runs_without_heavy_run(self):
        self.assertEqual(reaches("D=apps/web; heavy-run.sh bash queue.sh $D"), "D=apps/web; " + UNWRAPPED + " bash queue.sh $D")

    def test_a_command_naming_heavy_run_as_a_file_stays(self):
        self.assertEqual(answer("time-limit.sh 60 shellcheck ~/.claude/skills/team-system/scripts/heavy-run.sh"), {})

    def test_a_call_through_zsh_runs_without_heavy_run(self):
        self.assertEqual(reaches("zsh heavy-run.sh bash queue.sh"), UNWRAPPED + " bash queue.sh")

    def test_a_nested_line_goes_through_heavy_run_whole(self):
        self.assertEqual(reaches("if true; then npm ci; fi"), through_heavy_run("if true; then npm ci; fi"))

    def test_a_nested_line_with_a_heavy_run_call_is_never_wrapped_again(self):
        self.assertEqual(answer("( heavy-run.sh adb devices ) && npm ci"), {})


if __name__ == "__main__":
    unittest.main()
