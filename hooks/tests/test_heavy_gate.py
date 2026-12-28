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


def answer(command, cwd=None):
    out = subprocess.run([sys.executable, str(HOOK)], capture_output=True, text=True,
                         input=json.dumps({"tool_name": "Bash", "tool_input": {"command": command},
                                           "cwd": cwd or os.getcwd()})).stdout.strip()
    return json.loads(out)["hookSpecificOutput"] if out else {}


def reaches(command, cwd=None):
    """The command the shell runs once the hook has answered."""
    return answer(command, cwd).get("updatedInput", {}).get("command", command)


def through_heavy_run(command):
    return "%s %s" % (WRAPPER, shlex.quote(command))


def checked(command):
    return "%s --check %s" % (WRAPPER, shlex.quote(command))


def rerun(command):
    return "%s --check --rerun %s" % (WRAPPER, shlex.quote(command))


class OnlyChecksSafeToStartAgainGetRerun(unittest.TestCase):
    def test_pnpm_exec_vitest(self):
        self.assertEqual(reaches("pnpm exec vitest run"), rerun("pnpm exec vitest run"))

    def test_npm_run_test(self):
        self.assertEqual(reaches("npm run test"), rerun("npm run test"))

    def test_assignment_and_redirect(self):
        self.assertEqual(reaches("CI=1 npx vitest run > out.txt 2>&1"), rerun("CI=1 npx vitest run > out.txt 2>&1"))

    def test_jest(self):
        self.assertEqual(reaches("npx jest"), rerun("npx jest"))

    def test_pnpm_site_build(self):
        self.assertEqual(reaches("pnpm vite build"), rerun("pnpm vite build"))

    def test_after_cd(self):
        self.assertEqual(reaches("cd web && pnpm test"), "cd web && " + rerun("pnpm test"))

    def test_a_pipe_is_run_whole(self):
        self.assertEqual(reaches("npx vitest run | tail -5"), checked("npx vitest run | tail -5"))

    def test_a_runner_around_it(self):
        self.assertEqual(reaches("time-limit.sh 300 npx vitest run"), checked("time-limit.sh 300 npx vitest run"))

    def test_a_nested_line(self):
        self.assertEqual(reaches("D=src; npx vitest run $D"), checked("D=src; npx vitest run $D"))

    def test_playwright(self):
        self.assertEqual(reaches("npx playwright test"), checked("npx playwright test"))

    def test_a_named_test_script(self):
        self.assertEqual(reaches("npm run test:e2e"), checked("npm run test:e2e"))

    def test_a_package_build_script(self):
        self.assertEqual(reaches("npm run build"), checked("npm run build"))

    def test_a_site_builder_dev_server_is_no_check(self):
        self.assertEqual(reaches("npx vite"), "npx vite")

    def test_pnpm_exec_node_test(self):
        self.assertEqual(reaches("pnpm exec node --test a.js"), rerun("pnpm exec node --test a.js"))

    def test_node_test_after_an_import(self):
        self.assertEqual(reaches("node --import tsx --test a.ts"), rerun("node --import tsx --test a.ts"))

    def test_node_test_as_a_script_argument(self):
        self.assertEqual(reaches("node app.js --test"), checked("node app.js --test"))

    def test_c8_around_vitest(self):
        self.assertEqual(reaches("c8 vitest run"), rerun("c8 vitest run"))

    def test_c8_around_playwright(self):
        self.assertEqual(reaches("npx c8 playwright test"), checked("npx c8 playwright test"))

    def test_c8_around_a_script(self):
        self.assertEqual(reaches("c8 bash e2e.sh"), checked("c8 bash e2e.sh"))

    def test_a_line_read_as_one(self):
        self.assertEqual(reaches("npx vitest run && (cd web && ls)"), checked("npx vitest run && (cd web && ls)"))

    def test_rerun_written_by_hand_is_taken_off(self):
        self.assertEqual(reaches("heavy-run.sh --rerun npm test"), "heavy-run.sh --check npm test")

    def test_rerun_written_by_hand_on_a_heavy_command(self):
        self.assertEqual(reaches("heavy-run.sh --check --rerun 'npm ci'"), "heavy-run.sh 'npm ci'")

    def test_rerun_written_by_hand_on_a_phone_run(self):
        self.assertEqual(reaches("heavy-run.sh --check --rerun phone-run.sh flows"), "heavy-run.sh --check phone-run.sh flows")

    def test_a_phone_run_wrapped_by_hand_stays(self):
        self.assertEqual(reaches("heavy-run.sh phone-run.sh flows"), "heavy-run.sh phone-run.sh flows")

    def test_browser_python(self):
        self.assertEqual(reaches("~/.local/bin/browser-python flows.py"), checked("~/.local/bin/browser-python flows.py"))

    def test_make_target(self):
        self.assertEqual(reaches("make e2e-coverage"), checked("make e2e-coverage"))

    def test_a_call_wrapped_by_hand(self):
        command = "bash ~/.claude/skills/team-system/scripts/heavy-run.sh --check npx vitest run"
        self.assertEqual(reaches(command), command)

    def test_a_script_handed_to_heavy_run_with_both_flags_is_still_read(self):
        with tempfile.TemporaryDirectory() as d:
            Path(d, "run.sh").write_text("bash ~/.claude/skills/team-system/scripts/heavy-run.sh --check --rerun npx vitest run\n")
            self.assertEqual(reaches("bash run.sh", d), checked("bash run.sh"))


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

    def test_an_xcodebuild_that_builds_nothing_runs_as_it_is(self):
        for line in ("xcodebuild test-without-building -xctestrun x", "xcrun xcodebuild -xctestrun x test-without-building"):
            self.assertEqual(reaches(line), line)

    def test_an_xcodebuild_that_builds_beside_it_still_goes_through(self):
        for line in ("xcodebuild build test-without-building -scheme A", "xcodebuild test-without-building build-for-testing -scheme A"):
            self.assertIn("heavy-run.sh", reaches(line))

    def test_a_node_script_that_starts_what_is_built_runs_as_it_is(self):
        folder, _ = script("import { spawn } from 'node:child_process';\nspawn(\n  'xcodebuild',\n  ['test-without-building', `id=${device}`],\n);\n", "p.mjs")
        self.assertEqual(reaches("node p.mjs off", folder), "node p.mjs off")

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

    def test_lint_and_types(self):
        self.assertEqual(answer("npx eslint src && npx tsc --noEmit && npm run lint && make lint"), {})

    def test_git_and_gh(self):
        self.assertEqual(answer("git push && gh pr view 12"), {})

    def test_npm_view_of_a_test_runner(self):
        self.assertEqual(answer("npm view vitest version"), {})

    def test_playwright_install(self):
        self.assertEqual(answer("npx playwright install chromium"), {})

    def test_a_site_dev_server(self):
        self.assertEqual(answer("npx astro dev"), {})


class ChecksGoThroughHeavyRunCheck(unittest.TestCase):
    def test_docker_run(self):
        self.assertEqual(reaches("docker run --rm --name pg postgres:16"), checked("docker run --rm --name pg postgres:16"))

    def test_docker_container_run(self):
        self.assertEqual(reaches("docker container run postgres:16"), checked("docker container run postgres:16"))

    def test_compose_run(self):
        self.assertEqual(reaches("docker compose run --rm db"), checked("docker compose run --rm db"))

    def test_compose_up_in_the_foreground(self):
        self.assertEqual(reaches("docker compose -f stack.yml up db"), checked("docker compose -f stack.yml up db"))

    def test_docker_compose_up_in_the_foreground(self):
        self.assertEqual(reaches("docker-compose up"), checked("docker-compose up"))

    def test_a_script_that_runs_a_container(self):
        folder, _ = script("docker run --rm postgres:16\n")
        self.assertEqual(reaches("bash run.sh", folder), checked("bash run.sh"))

    def test_vitest(self):
        self.assertEqual(reaches("npx vitest run src"), rerun("npx vitest run src"))

    def test_jest_inside_time_limit(self):
        command = "~/.claude/skills/team-system/scripts/time-limit.sh 900 npx jest src/api"
        self.assertEqual(reaches(command), checked(command))

    def test_playwright_test(self):
        self.assertEqual(reaches("npx playwright test e2e/flows"), checked("npx playwright test e2e/flows"))

    def test_playwright_test_through_pnpm_exec(self):
        self.assertEqual(reaches("pnpm exec playwright test"), checked("pnpm exec playwright test"))

    def test_node_test(self):
        self.assertEqual(reaches("node --test infra/a.test.ts"), rerun("node --test infra/a.test.ts"))

    def test_c8(self):
        self.assertEqual(reaches("npx c8 node --test"), rerun("npx c8 node --test"))

    def test_npm_test(self):
        self.assertEqual(reaches("npm test"), rerun("npm test"))

    def test_npm_run_of_a_test_script(self):
        self.assertEqual(reaches("npm run -s test:coverage"), checked("npm run -s test:coverage"))

    def test_npm_run_build_is_a_check_not_a_build_slot(self):
        self.assertEqual(reaches("npm run build"), checked("npm run build"))

    def test_pnpm_script_without_run(self):
        self.assertEqual(reaches("pnpm e2e"), checked("pnpm e2e"))

    def test_pnpm_script_after_a_filter(self):
        self.assertEqual(reaches("pnpm --filter web test"), rerun("pnpm --filter web test"))

    def test_yarn_binary(self):
        self.assertEqual(reaches("yarn vitest"), rerun("yarn vitest"))

    def test_yarn_workspace_test(self):
        self.assertEqual(reaches("yarn workspace web-app test"), rerun("yarn workspace web-app test"))

    def test_yarn_workspaces_foreach_run_test(self):
        self.assertEqual(reaches("yarn workspaces foreach -A run test"), checked("yarn workspaces foreach -A run test"))

    def test_corepack_pnpm_test(self):
        self.assertEqual(reaches("corepack pnpm test"), rerun("corepack pnpm test"))

    def test_site_build(self):
        self.assertEqual(reaches("npx astro build"), rerun("npx astro build"))

    def test_storybook_build(self):
        self.assertEqual(reaches("storybook build"), rerun("storybook build"))

    def test_make_test_target(self):
        self.assertEqual(reaches("make e2e-coverage"), checked("make e2e-coverage"))

    def test_browser_python(self):
        self.assertEqual(reaches("~/.local/bin/browser-python flows.py"), checked("~/.local/bin/browser-python flows.py"))

    def test_playwright_run_by_its_path(self):
        command = "./node_modules/.bin/playwright test"
        self.assertEqual(reaches(command), checked(command))

    def test_only_the_check_of_a_line_waits(self):
        self.assertEqual(reaches("npx eslint src && npx vitest run"), "npx eslint src && " + rerun("npx vitest run"))


def script(text, name="run.sh"):
    folder = tempfile.mkdtemp()
    path = os.path.join(folder, name)
    with open(path, "w") as f:
        f.write(text)
    return folder, path


class ScriptsThatRunAChecks(unittest.TestCase):
    def test_a_shell_script_that_runs_vitest(self):
        folder, _ = script("cd app\nnpx vitest run\n")
        self.assertEqual(reaches("bash run.sh", folder), checked("bash run.sh"))

    def test_a_shell_script_run_by_its_path(self):
        _, path = script("#!/bin/bash\nnpm test\n")
        self.assertEqual(reaches(path), checked(path))

    def test_a_script_after_a_cd(self):
        folder, _ = script("npx playwright test\n")
        self.assertEqual(reaches("cd %s && bash run.sh" % folder), "cd %s && %s" % (folder, checked("bash run.sh")))

    def test_a_python_script_that_imports_camoufox(self):
        folder, _ = script("from camoufox.sync_api import Camoufox\n", "shot.py")
        self.assertEqual(reaches("python3 shot.py", folder), checked("python3 shot.py"))

    def test_a_node_script_that_requires_playwright(self):
        folder, _ = script("const { chromium } = require('playwright');\n", "shot.js")
        self.assertEqual(reaches("node shot.js", folder), checked("node shot.js"))

    def test_python_code_in_a_heredoc_that_starts_jest(self):
        command = "python3 - <<'EOF'\nimport subprocess\nsubprocess.run(['npx', 'jest'])\nEOF"
        self.assertEqual(reaches(command), checked(command))

    def test_a_shell_script_whose_comment_names_a_browser(self):
        folder, _ = script("# signs in with Camoufox elsewhere\necho hi\n")
        self.assertEqual(answer("bash run.sh", folder), {})

    def test_a_python_script_that_edits_a_playwright_file(self):
        folder, _ = script("p = 'e2e/playwright.config.ts'\nprint(open(p).read())\n", "edit.py")
        self.assertEqual(answer("python3 edit.py", folder), {})

    def test_a_script_that_a_script_runs_is_not_read(self):
        folder, _ = script("bash inner.sh\n")
        with open(os.path.join(folder, "inner.sh"), "w") as f:
            f.write("npx vitest run\n")
        self.assertEqual(answer("bash run.sh", folder), {})

    def test_a_module_run_does_not_read_its_arguments_as_the_script(self):
        folder, _ = script("from camoufox.sync_api import Camoufox\n", "shot.py")
        self.assertEqual(answer("python3 -m pyflakes shot.py", folder), {})

    def test_a_syntax_check_runs_no_script(self):
        folder, _ = script("npx vitest run\n")
        self.assertEqual(answer("bash -n run.sh", folder), {})

    def test_code_on_stdin_does_not_read_its_arguments_as_the_script(self):
        folder, _ = script("from camoufox.sync_api import Camoufox\n", "shot.py")
        self.assertEqual(answer("python3 - shot.py <<'EOF'\nprint(1)\nEOF", folder), {})

    def test_a_script_run_by_its_path_is_read_in_the_language_of_its_first_line(self):
        _, path = script("#!/usr/bin/env python3\nfrom playwright.sync_api import sync_playwright\n", "shoot")
        self.assertEqual(reaches(path), checked(path))

    def test_a_script_run_by_its_path_is_read_in_the_language_of_its_extension(self):
        _, path = script("from playwright.sync_api import sync_playwright\n", "shoot.py")
        self.assertEqual(reaches(path), checked(path))

    def test_a_file_of_no_known_language_is_not_read(self):
        _, path = script("const { chromium } = require('playwright');\n", "shoot")
        self.assertEqual(answer(path), {})

    def test_python_code_that_starts_vitest_in_a_string(self):
        folder, _ = script("import subprocess\nsubprocess.run('npx vitest run', shell=True)\n", "t.py")
        self.assertEqual(reaches("python3 t.py", folder), checked("python3 t.py"))

    def test_python_code_that_runs_browser_python(self):
        folder, _ = script("import subprocess\nsubprocess.run(['/Users/me/.local/bin/browser-python', 'shot.py'])\n", "t.py")
        self.assertEqual(reaches("python3 t.py", folder), checked("python3 t.py"))

    def test_python_code_that_imports_camoufox_after_another_statement(self):
        command = "python3 -c 'import json; from camoufox.sync_api import Camoufox'"
        self.assertEqual(reaches(command), checked(command))

    def test_python_code_that_runs_a_package_test_from_a_list(self):
        folder, _ = script("import subprocess\nsubprocess.run([\"pnpm\", \"test\"])\n", "t.py")
        self.assertEqual(reaches("python3 t.py", folder), checked("python3 t.py"))

    def test_python_code_whose_strings_only_name_a_runner(self):
        folder, _ = script("print('Frontend (vitest): upstream')\nDEPS = ['vitest', 'jest']\nx = 'npx vitest run'\n", "t.py")
        self.assertEqual(answer("python3 t.py", folder), {})

    def test_a_node_script_whose_comment_names_a_build(self):
        folder, _ = script("// Part of `npm run build`.\nconsole.log('links ok');\n", "links.mjs")
        self.assertEqual(answer("node links.mjs", folder), {})

    def test_a_node_script_that_spawns_a_package_test(self):
        folder, _ = script("import { spawn } from 'node:child_process';\nspawn('pnpm', ['test'], { stdio: 'inherit' });\n", "t.mjs")
        self.assertEqual(reaches("node t.mjs", folder), checked("node t.mjs"))

    def test_python_code_that_runs_a_check_from_an_f_string(self):
        folder, _ = script("import subprocess\nsubprocess.run(f\"pnpm test --filter {x}\", shell=True)\n", "t.py")
        self.assertEqual(reaches("python3 t.py", folder), checked("python3 t.py"))

    def test_python_code_that_runs_a_check_through_an_imported_name(self):
        folder, _ = script("from subprocess import check_output\ncheck_output(['npx', 'vitest', 'run'])\n", "t.py")
        self.assertEqual(reaches("python3 t.py", folder), checked("python3 t.py"))

    def test_python_code_that_runs_a_check_through_a_module_alias(self):
        folder, _ = script("import subprocess as sp\nsp.run(['pnpm', 'test'])\n", "t.py")
        self.assertEqual(reaches("python3 t.py", folder), checked("python3 t.py"))

    def test_a_node_script_whose_regex_matches_a_runner(self):
        folder, _ = script("const m = /npm test/.exec('npm test');\nconsole.log(m);\n", "t.mjs")
        self.assertEqual(answer("node t.mjs", folder), {})

    def test_a_zx_script_that_runs_a_package_test(self):
        folder, _ = script("import { $ } from 'zx';\nawait $`pnpm test`;\n", "t.mjs")
        self.assertEqual(reaches("node t.mjs", folder), checked("node t.mjs"))

    def test_a_node_script_that_runs_a_template_command(self):
        folder, _ = script("import { execSync } from 'node:child_process';\nexecSync(`npm run e2e`);\n", "t.mjs")
        self.assertEqual(reaches("node t.mjs", folder), checked("node t.mjs"))

    def test_a_node_script_that_imports_camoufox(self):
        folder, _ = script("import { Camoufox } from \"camoufox-js\";\n", "cf.mjs")
        self.assertEqual(reaches("node cf.mjs", folder), checked("node cf.mjs"))

    def test_a_node_script_that_loads_playwright_when_it_runs(self):
        folder, _ = script("const { chromium } = await import(\"playwright\");\n", "dyn.mjs")
        self.assertEqual(reaches("node dyn.mjs", folder), checked("node dyn.mjs"))

    def test_a_tsx_script_run_through_pnpm(self):
        folder, _ = script("import { chromium } from 'playwright';\n", "pw.ts")
        self.assertEqual(reaches("pnpm tsx pw.ts", folder), checked("pnpm tsx pw.ts"))

    def test_a_script_that_hands_a_check_to_heavy_run(self):
        folder, _ = script("bash ~/.claude/skills/team-system/scripts/heavy-run.sh --check npx vitest run\n")
        self.assertEqual(reaches("bash run.sh", folder), checked("bash run.sh"))


class ScriptsThatBuild(unittest.TestCase):
    """A script that runs a heavy command takes the build slot, a check in it included, so two builds never run as
    checks side by side."""
    BUILD = '#!/bin/bash\nT=/tmp/app\n"$T/android/gradlew" -p "$T/android" assembleRelease -q > build.log 2>&1\nls build\n'

    def test_a_shell_script_that_runs_a_native_build(self):
        folder, _ = script(self.BUILD)
        self.assertEqual(reaches("bash run.sh", folder), through_heavy_run("bash run.sh"))

    def test_a_script_handed_to_heavy_run_keeps_the_build_slot(self):
        folder, _ = script(self.BUILD)
        call = "~/.claude/skills/team-system/scripts/heavy-run.sh bash run.sh"
        self.assertEqual(answer(call, folder), {})

    def test_a_build_beside_a_check_takes_the_build_slot(self):
        folder, _ = script("npx vitest run\nxcodebuild -scheme App build\n")
        self.assertEqual(reaches("bash run.sh", folder), through_heavy_run("bash run.sh"))

    def test_a_python_script_that_runs_a_build(self):
        folder, _ = script('import subprocess\nsubprocess.run(["npm", "ci"])\n', "build.py")
        self.assertEqual(reaches("python3 build.py", folder), through_heavy_run("python3 build.py"))

    def test_a_script_that_runs_a_phone_run_stays_as_it_is(self):
        folder, _ = script("npm ci\n~/.claude/skills/team-system/scripts/phone-run.sh android 'npx expo run:android'\n")
        self.assertEqual(answer("bash run.sh", folder), {})

    def test_a_build_script_behind_time_limit_started_through_bash(self):
        folder, _ = script(self.BUILD)
        command = "bash ~/.claude/skills/team-system/scripts/time-limit.sh 900 bash run.sh"
        self.assertEqual(reaches(command, folder), through_heavy_run(command))

    def exported(self, folder):
        os.environ["BUILD_FOLDER"] = folder
        self.addCleanup(os.environ.pop, "BUILD_FOLDER")

    def test_a_build_script_named_through_an_exported_variable(self):
        folder, _ = script(self.BUILD)
        self.exported(folder)
        self.assertEqual(reaches("bash $BUILD_FOLDER/run.sh"), through_heavy_run("bash $BUILD_FOLDER/run.sh"))

    def test_a_build_script_after_a_cd_to_an_exported_variable(self):
        folder, _ = script(self.BUILD)
        self.exported(folder)
        self.assertEqual(reaches("cd $BUILD_FOLDER && bash run.sh"), "cd $BUILD_FOLDER && " + through_heavy_run("bash run.sh"))

    def test_a_build_script_after_the_shell_s_e_option(self):
        folder, _ = script(self.BUILD)
        self.assertEqual(reaches("bash -e run.sh", folder), through_heavy_run("bash -e run.sh"))

    def test_a_build_script_after_a_shell_option_with_a_value(self):
        folder, _ = script(self.BUILD)
        self.assertEqual(reaches("bash -eou pipefail run.sh", folder), through_heavy_run("bash -eou pipefail run.sh"))


class PhoneRunsStayAsTheyAre(unittest.TestCase):
    def test_a_phone_run(self):
        self.assertEqual(answer("~/.claude/skills/team-system/scripts/phone-run.sh iphone-14 npx playwright test"), {})

    def test_a_script_that_runs_phone_run(self):
        folder, _ = script("phone-run.sh android maestro test flows\nnpx vitest run\n")
        self.assertEqual(answer("bash run.sh", folder), {})

    def test_a_heavy_run_call_of_a_phone_run(self):
        self.assertEqual(answer("heavy-run.sh phone-run.sh android maestro test flows"), {})

    def test_a_python_script_that_drives_a_browser_on_a_phone_run(self):
        folder, _ = script("from playwright.sync_api import sync_playwright\nimport subprocess\n"
                           "subprocess.run(['phone-run.sh', 'android', 'adb', 'devices'])\n", "drive.py")
        self.assertEqual(answer("python3 drive.py", folder), {})

    def test_a_line_with_a_check_and_a_phone_run(self):
        self.assertEqual(answer("(npx vitest run; python3 -c 'import os; os.system(\"phone-run.sh android true\")')"), {})

    def test_a_line_with_a_heavy_command_and_a_phone_run(self):
        self.assertEqual(answer("(npm ci && phone-run.sh android npx expo run:android)"), {})


class HeavyRunCalls(unittest.TestCase):
    def test_a_heavy_command_stays_through_heavy_run(self):
        self.assertEqual(answer("bash ~/.claude/skills/team-system/scripts/heavy-run.sh 'docker compose down'"), {})

    def test_a_light_command_becomes_a_check(self):
        self.assertEqual(reaches("bash ~/.claude/skills/team-system/scripts/heavy-run.sh bash wait-queue.sh"),
                         "bash ~/.claude/skills/team-system/scripts/heavy-run.sh --check bash wait-queue.sh")

    def test_a_test_run_becomes_a_check(self):
        self.assertEqual(reaches("cd ~/code/web-app && heavy-run.sh 'npx playwright test' > run.log"),
                         "cd ~/code/web-app && heavy-run.sh --check 'npx playwright test' > run.log")

    def test_a_check_stays_a_check(self):
        self.assertEqual(answer("heavy-run.sh --check 'npx vitest run'"), {})

    def test_heavy_run_named_as_a_file_beside_a_call(self):
        self.assertEqual(reaches("(cat scripts/heavy-run.sh && heavy-run.sh npx vitest run)"),
                         "(cat scripts/heavy-run.sh && heavy-run.sh --check npx vitest run)")

    def test_a_bare_check_beside_a_call_in_a_line_read_as_one(self):
        command = "(bash ~/.claude/skills/team-system/scripts/heavy-run.sh 'pnpm lint'; vitest run)"
        self.assertEqual(reaches(command), checked(
            "(bash ~/.claude/skills/team-system/scripts/heavy-run.sh --check 'pnpm lint'; vitest run)"))

    def test_a_loop_with_a_call_and_a_bare_check(self):
        command = "for p in a b; do heavy-run.sh 'pnpm install'; vitest run; done"
        self.assertEqual(reaches(command), checked(command))

    def test_a_heavy_command_marked_as_a_check_goes_back_to_the_slot(self):
        self.assertEqual(reaches("heavy-run.sh --check npm ci"), "heavy-run.sh npm ci")

    def test_a_call_behind_time_limit_becomes_a_check(self):
        self.assertEqual(reaches("time-limit.sh 3600 bash ~/.claude/skills/team-system/scripts/heavy-run.sh bash wait-queue.sh"),
                         "time-limit.sh 3600 bash ~/.claude/skills/team-system/scripts/heavy-run.sh --check bash wait-queue.sh")

    def test_a_quoted_mention_of_heavy_run_stays(self):
        self.assertEqual(reaches("git commit -m 'retry; heavy-run.sh adb' && heavy-run.sh adb devices"),
                         "git commit -m 'retry; heavy-run.sh adb' && heavy-run.sh --check adb devices")

    def test_each_call_is_routed_by_its_own_command(self):
        self.assertEqual(reaches("heavy-run.sh 'npm ci' && heavy-run.sh 'npx playwright test'"),
                         "heavy-run.sh 'npm ci' && heavy-run.sh --check 'npx playwright test'")

    def test_only_the_heavy_command_of_a_line_goes_through_heavy_run(self):
        self.assertEqual(reaches("cd app && npm ci && npx eslint src"),
                         "cd app && " + through_heavy_run("npm ci") + " && npx eslint src")

    def test_a_check_call_beside_a_heavy_command(self):
        self.assertEqual(reaches("heavy-run.sh bash wait-queue.sh; npm ci"),
                         "heavy-run.sh --check bash wait-queue.sh; " + through_heavy_run("npm ci"))

    def test_a_redirect_to_stdout_does_not_split_the_command(self):
        self.assertEqual(reaches("npm ci > ci.log 2>&1"), through_heavy_run("npm ci > ci.log 2>&1"))

    def test_a_braced_variable_does_not_make_a_line_nested(self):
        self.assertEqual(reaches("npm ci --prefix ${APP} && bash wait-queue.sh"),
                         through_heavy_run("npm ci --prefix ${APP}") + " && bash wait-queue.sh")

    def test_a_heavy_command_using_an_unexported_variable_goes_through_heavy_run_with_it(self):
        self.assertEqual(reaches("D=apps/web; npm ci --prefix $D"), through_heavy_run("D=apps/web; npm ci --prefix $D"))

    def test_a_check_using_an_unexported_variable_goes_through_heavy_run_with_it(self):
        self.assertEqual(reaches("D=src; npx vitest run $D"), checked("D=src; npx vitest run $D"))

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

    def test_a_light_call_after_an_unexported_variable_becomes_a_check(self):
        self.assertEqual(reaches("D=apps/web; heavy-run.sh bash queue.sh $D"), "D=apps/web; heavy-run.sh --check bash queue.sh $D")

    def test_a_command_naming_heavy_run_as_a_file_stays(self):
        self.assertEqual(answer("time-limit.sh 60 shellcheck ~/.claude/skills/team-system/scripts/heavy-run.sh"), {})

    def test_a_call_through_zsh_becomes_a_check(self):
        self.assertEqual(reaches("zsh heavy-run.sh bash queue.sh"), "zsh heavy-run.sh --check bash queue.sh")

    def test_a_nested_line_goes_through_heavy_run_whole(self):
        self.assertEqual(reaches("if true; then npm ci; fi"), through_heavy_run("if true; then npm ci; fi"))

    def test_a_nested_line_with_a_heavy_run_call_is_never_wrapped_again(self):
        self.assertEqual(reaches("( heavy-run.sh adb devices ) && npm ci"), "( heavy-run.sh --check adb devices ) && npm ci")

    def test_a_nested_check_goes_through_heavy_run_check_whole(self):
        self.assertEqual(reaches("for p in unit e2e; do npm run test:$p; done"), checked("for p in unit e2e; do npm run test:$p; done"))


SECRET = "Zq7-mVx2Lp9w"  # made up, and written as a real one is


class SecretsWrittenOutAreRefused(unittest.TestCase):
    def refused(self, command):
        self.assertEqual(answer(command).get("permissionDecision"), "deny")

    def passes(self, command):
        self.assertNotEqual(answer(command).get("permissionDecision"), "deny")

    def test_a_password_set_in_front_of_a_check(self):
        self.refused("BW_PASSWORD='%s' npx vitest run" % SECRET)

    def test_a_password_exported_before_an_install(self):
        self.refused('export DB_PASSWORD="%s"; npm ci' % SECRET)

    def test_a_password_in_a_command_wrapped_by_hand(self):
        self.refused("%s 'PASS=%s make build'" % (WRAPPER, SECRET))

    def test_a_password_in_quotes_inside_a_quoted_command(self):
        self.refused("%s %s" % (WRAPPER, shlex.quote("API_KEY='%s' make build" % SECRET)))

    def test_a_password_in_escaped_quotes_inside_a_quoted_command(self):
        self.refused(r"%s 'API_KEY='\''%s'\'' make build'" % (WRAPPER, SECRET))

    def test_a_short_value(self):
        self.passes("PASS=Ab1-x npm ci")

    def test_a_password_handed_to_a_phone_run(self):
        self.refused("phone-run.sh ios 'E2E_PASSWORD=%s maestro test x'" % SECRET)

    def test_a_password_given_as_an_option(self):
        self.refused("npx playwright test --password %s" % SECRET)

    def test_a_bearer_token(self):
        self.refused("docker run x curl -H 'Authorization: Bearer %s'" % SECRET)

    def test_a_password_in_a_url(self):
        self.refused("npx vitest run --db postgres://app:%s@db/app" % SECRET)

    def test_a_dollar_in_single_quotes_is_part_of_the_password(self):
        self.refused("PASSWORD='$%s' npm ci" % SECRET)

    def test_a_password_in_a_quoted_command_after_a_flag(self):
        self.refused("%s --check 'BW_PW=%s npx vitest run'" % (WRAPPER, SECRET))

    def test_a_password_set_through_a_long_option(self):
        self.refused("docker run --env DB_PASSWORD=%s postgres:17" % SECRET)

    def test_letters_and_digits_mixed(self):
        self.refused("BW_PASSWORD=kx93mqp2vt7w npm ci")

    def test_a_name_that_ends_in_pwd(self):
        self.refused("MYSQL_PWD=%s npm ci" % SECRET)

    def test_a_key_name_in_one_word(self):
        self.refused("APIKEY=%s npm ci" % SECRET)

    def test_a_password_after_curl_s_user(self):
        self.refused("docker run x curl -u admin:%s http://h" % SECRET)

    def test_a_key_in_a_header(self):
        self.refused("docker run x curl -H 'X-Api-Key: %s' http://h" % SECRET)

    def test_an_escaped_dollar_is_part_of_the_password(self):
        self.refused(r"BW_PASSWORD=Zq7\$mVx2Lp9w npm ci")

    def test_a_variable_the_shell_fills_in_before_the_call(self):
        self.refused('%s "BW_PASSWORD=$REAL_PW make build"' % WRAPPER)

    def test_a_vault_read_the_shell_runs_before_the_call(self):
        self.refused('phone-run.sh ios "E2E_PASSWORD=\'$(bw get password 1)\' maestro test x"')

    def test_a_word_and_a_year(self):
        self.refused("BW_PASSWORD=sunflower2026 npm ci")

    def test_an_option_the_shell_fills_in_before_the_call(self):
        self.refused('%s "npx playwright test --password $REAL_PW"' % WRAPPER)

    def test_a_bearer_token_the_shell_fills_in_before_the_call(self):
        self.refused('''%s "docker run x curl -H 'Authorization: Bearer $REAL_TOKEN' http://h"''' % WRAPPER)

    def test_a_url_s_password_the_shell_fills_in_before_the_call(self):
        self.refused('%s "npx vitest run --db postgres://app:$REAL_PW@db/app"' % WRAPPER)

    def test_a_password_in_a_call_over_ssh(self):
        self.refused('''ssh other-mac "%s 'BW_PASSWORD=%s make build'"''' % (WRAPPER, SECRET))

    def test_a_variable_filled_in_before_a_call_over_ssh(self):
        self.refused('''ssh other-mac "%s 'BW_PASSWORD=$REAL_PW make build'"''' % WRAPPER)

    def test_a_variable_the_other_mac_fills_in_before_the_call(self):
        self.refused("""ssh other-mac '%s "BW_PASSWORD=$REAL_PW make build"'""" % WRAPPER)

    def test_a_password_over_ssh_to_a_command_that_never_waits(self):
        self.passes("ssh other-mac 'PASSWORD=%s git status'" % SECRET)

    def test_a_plain_word_in_quotes_of_its_own(self):
        self.passes('''docker compose up -d; psql -v password="'postgres'" -f seed.sql''')

    def test_a_bearer_token_put_together_in_code(self):
        self.passes("""npx vitest run -t "h = {'Authorization': 'Bearer '+tokens['userOne']}" """)

    def test_curl_s_user_password_the_shell_fills_in_before_the_call(self):
        self.refused('%s "docker run x curl -u admin:$REAL_PW http://h"' % WRAPPER)

    def test_curl_s_user_password_in_quotes_the_shell_fills_in_before_the_call(self):
        self.refused('''%s "docker run x curl -u 'admin:$REAL_PW' http://h"''' % WRAPPER)

    def test_curl_s_user_and_password_both_filled_in_before_the_call(self):
        self.refused('%s "docker run x curl --user $REAL_USER:$REAL_PW http://h"' % WRAPPER)

    def test_docker_s_user_and_group_ids(self):
        self.passes('%s "docker run -u $UID:$GID x make build"' % WRAPPER)

    def test_a_key_with_slashes_in_it(self):
        self.refused("AWS_SECRET_KEY=wJzq/K7mden/bPxr npm ci")

    def test_a_path_with_no_file_type_under_a_key_name(self):
        self.passes("S3_KEY=reports/2026/summary npm ci")

    def test_a_column_s_name(self):
        self.passes("PARTITION_KEY=order_id npm ci")

    def test_a_variable_s_name_in_code(self):
        self.passes("python3 -c 'login(password=userPassword)' && npm ci")

    def test_a_file_s_path_under_a_key_name(self):
        self.passes("S3_KEY=reports/2026/File-1.pdf npm ci")

    def test_a_variable_the_call_reads_itself(self):
        self.passes("%s 'BW_PASSWORD=$REAL_PW make build'" % WRAPPER)

    def test_a_dollar_escaped_for_the_call(self):
        self.passes(r'%s "BW_PASSWORD=\$REAL_PW_2x make build"' % WRAPPER)

    def test_a_variable_in_a_command_after_the_call(self):
        self.passes("%s 'make build'; PASS=$X true" % WRAPPER)

    def test_a_made_up_password_in_one_word(self):
        self.passes("ADMIN_PASSWORD=TestPassword1! npm ci")

    def test_a_cache_key(self):
        self.passes("CACHE_KEY=node22-Linux-x64 npm ci")

    def test_a_name_in_code(self):
        self.passes("node -e 'const token=config.auth.accessToken' && npm ci")

    def test_a_command_that_only_names_heavy_run(self):
        self.passes("PASSWORD=%s git log -- skills/team-system/scripts/heavy-run.sh" % SECRET)

    def test_a_long_passphrase_of_plain_words(self):
        self.refused("PASSPHRASE=orbit-velvet-canyon-thimble npm ci")

    def test_the_reason_names_the_variable_and_never_the_value(self):
        reason = answer("BW_PASSWORD=%s npm ci" % SECRET)["permissionDecisionReason"]
        self.assertEqual(("BW_PASSWORD" in reason, SECRET in reason), (True, False))

    def test_a_password_the_command_reads_from_the_vault(self):
        self.passes('BW_PASSWORD="$(bw get password 0Ab1-2Cd3-4Ef5)" npm ci')

    def test_a_password_from_another_variable(self):
        self.passes("PGPASSWORD=${DB_PASSWORD_2} npm ci")

    def test_a_made_up_password(self):
        self.passes("ADMIN_PASSWORD=Local-admin-2026 npx vitest run")

    def test_a_plain_word(self):
        self.passes("docker run -e POSTGRES_PASSWORD=postgres postgres:17")

    def test_a_path_to_a_key(self):
        self.passes("SSH_KEY=~/.ssh/Id_ed25519 npm ci")

    def test_a_name_that_is_no_secret_s(self):
        self.passes("BUILD_TAG=Rc7-mVx2Lp9w npm ci")

    def test_a_command_that_never_waits(self):
        self.passes("PASSWORD=%s git status" % SECRET)


if __name__ == "__main__":
    unittest.main()
