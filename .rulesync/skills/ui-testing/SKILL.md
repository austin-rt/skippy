---
name: ui-testing
description: >-
  Drive and verify app UI headlessly on iOS and Android, on a phone or a
  simulator or emulator, and on web, through a Sonnet tester, then retest anything it reports broken before
  touching code. Use whenever a change needs to be SEEN working, on "test with
  the ui", "test it in the browser", "verify it in the app", when a
  checkpoint's verification flows are to be run, before reporting any UI
  change as tested when only lint and typecheck have run, and for capturing App
  Store screenshots or reproducing a reported UI bug. A flowchart run and its
  reruns replay the repository's end-to-end tests (ux-flowchart), not this. Covers simctl + idb, adb +
  uiautomator, and Camoufox on web, with the Playwright MCP as its fallback,
  plus the coordinate math that is the usual source of wrong taps.
targets:
  - '*'
---
# Headless UI testing

Never claim a UI change works because it typechecks. Tap it and look at a
screenshot. Three platforms, same shape: boot → launch → tap → screenshot → read.

Driving the app step by step is for exploring a change and reproducing a
reported bug. A journey the change adds is an end-to-end test in the repository
(the Testing rules), and a flowchart run and every rerun replay those tests, as
the `ux-flowchart` skill's step 2 says.

## Step 1. App up

Confirm the app is running and serving the change before delegating (for web,
`lsof -iTCP:<port> -sTCP:LISTEN`). If the user runs the dev server and it is
down, ask them to start it and stop. Never start or kill a server the user runs.
A server the run needs that nobody runs starts as its own Bash call with
`run_in_background` and stops with TaskStop as soon as the run ends.

## Step 2. Delegate the testing, keep the fixing

Testing is high-token and low-judgement: many screenshots, most of them fine.
Hand a run to the **`qa-tester` subagent**, which runs on Sonnet, and keep the diagnosis yourself.

    Agent(subagent_type: "<plugin>:qa-tester", model: "sonnet",
          description: "Verify <feature> on iOS",
          prompt: "<see below>")

**Verifying a change:** do not write a test plan. Deciding what to check from
the change is the job being delegated, and a plan written in advance blinds the
tester to anything not on it. The prompt names the repo, branch and base, the
ticket if there is one, what the change does in a few sentences (the pull
request is usually not open yet, so its description is not there to read), the
device or URL, the made-up users this run signs in as, test data to reuse, and any
extra limit for this change. Each run on each platform gets its own made-up users,
set up at the start of the run and used by no other run at the same time. Tell the
tester to:

- Work out the checks from the ticket, that description and the running app or
  service, and read code only when the behavior to test cannot be
  found any other way. Run the happy paths first, then the main edge cases
  (cancel, close, escape, back, reload, error), then the minor ones, and one
  regression on the same screen or endpoint.
- Watch the console errors and the failed requests on every check.
- In the UI, use real input only: taps, clicks, typing, key presses, swipes,
  drags. Never fill a field without typing, focus programmatically, dispatch
  events, inject cookies or storage, or call the API to set up, skip a step of
  or check state in a UI check. Test an endpoint or a service with no screen with requests to the
  running service.
- Stay read-only on the repo: no edits, no git writes, no builds, and no starting
  or stopping processes except what the brief tells it to start. A server,
  Metro, an idb companion or an emulator it starts runs as its own Bash call
  with `run_in_background`, and before its report it stops each with TaskStop
  and shuts down a simulator it booted. Leave existing data alone unless the check needs one new
  record, then name it after the change and report it as residue.
- Never enter credentials. A login screen with no session is BLOCKED.
- When a step fails, look at its screenshot, console and requests before anything
  runs again. Repeat the step only when that shows the tester's own input missed.
  Otherwise report FAIL with what it saw, since Step 3's retest is the second run
  (the Debugging rules, When a test or a check fails). Never work around a failure to get a pass.
- Report one line per check, in order:
  `<check> | PASS|FAIL|BLOCKED | expected: <what> | observed: <concrete value or text> | evidence: <selector, request and status, or screenshot path on FAIL>`,
  then one line of console errors (or `console: none`) and one `env:` line of
  environment notes, each control with no test id among them (or `env: clean`). PASS only when it saw the expected result
  itself.

**Reproducing a reported bug or capturing screenshots:** give the exact steps and
what PASS looks like instead.

Run independent checks (iOS + Android + web) as parallel subagents in one message.

## Step 3. Retest every FAIL and BLOCKED

Subagents misread screenshots and mis-tap. Before any report and before any code
change, rerun each FAIL and BLOCKED check in a fresh tester subagent, given only
that check's steps and none of the first tester's verdict, under the same input
rule. Its brief tells it to leave out the `tested:` and `verdict:` lines, since
the pull request gate keeps the last verdict on a commit and only a run that is
not a retest may set it. Read its text. Open a screenshot in your own context only when the two
testers disagree, cropped to the region under test, since every later turn pays
for an image read there. Then classify each check: **confirmed** (same wrong result), **tester error** (passes on the retest,
name what the tester got wrong) or **environment** (blocked on the retest too). Do not
investigate the cause in code yet. Never fix from a report alone.

## Step 4. Report, then stop

Lead with the count. One row per check: check, tester verdict, the fresh tester's retest
(`not run` for a pass), observed. Under it, one sentence per confirmed failure
stating expected against actual, with no cause and no fix, and one line naming each
control an `env:` line gives as having no test id. All passed: the count and any
such line, then continue the task. Anything confirmed or environment: end the turn and make
no code change until the user replies.

---

## The device

iOS and Android run on the device the setup has: a phone, or a simulator or
emulator, whichever the brief names. adb drives an Android phone, over USB or
Wi-Fi debugging, as it drives an emulator, by its `adb devices` serial
(`adb -s <serial>`). simctl drives only a simulator. On a physical iPhone, the
repository's own runner replays its written flows, as its README says.

## iOS — simctl + idb

`simctl` boots/launches/screenshots. `idb` injects taps. No GUI needed.

### Xcode 27 broke the old tooling — read this first

* **Simulator.app no longer exists.** Renamed to `DeviceHub.app` and moved to
  `/Applications/Xcode.app/Contents/Applications/`. Anything hardcoding
  `Contents/Developer/Applications/Simulator.app` (Expo, RN CLI, Flutter) fails.
* **`SimulatorKit.framework` moved** to `Contents/SharedFrameworks/`. idb older
  than 1.6.x dies with "SimulatorKit is required for HID interactions".
  Fix: `brew upgrade idb-companion` (need >= 1.6.1).
* Do NOT symlink Simulator.app inside Xcode.app to "fix" other tools — it writes
  into a signed bundle and breaks Xcode's signature. Drive via simctl + idb.

### Boot and launch

    SIM=$(xcrun simctl list devices available | grep "iPhone 17 Pro Max" | grep -oE "[0-9A-F-]{36}" | head -1)
    xcrun simctl boot "$SIM"
    xcrun simctl status_bar "$SIM" override --time "9:41" \
      --cellularBars 4 --wifiBars 3 --batteryState charged --batteryLevel 100
    xcrun simctl launch "$SIM" <bundle.id>

`simctl boot` answers "Unable to boot device in current state: Booted" for a
device that was already up, and the run leaves that one as it was. A device the
run booted shuts down as soon as the run ends: `xcrun simctl shutdown "$SIM"`.

`status_bar override` is required for App Store screenshots and makes any
screenshot diff stable. For anything location-driven:

    xcrun simctl location "$SIM" set 37.7749,-122.4194

### Start the idb companion as a task

`idb ui tap` fails with "Connection refused" if no companion owns the UDID.
`pgrep -f "idb_companion --udid $SIM"` prints the pid of one that does, and the
run uses it. When it prints nothing, start one as its own Bash call with
`run_in_background`, so it is a task, and stop it with TaskStop as soon as the
run ends:

    SIM=<udid>; rm -f /tmp/idb/${SIM}_companion.sock; mkdir -p /tmp/idb
    idb_companion --udid "$SIM" --grpc-domain-sock /tmp/idb/${SIM}_companion.sock

Wait for its socket before the first tap. The wait is its own Bash call, so it sets `SIM` again, and it fails after 30 seconds when the companion died on start (read the companion task's output):

    SIM=<udid>; for i in $(seq 30); do [ -S /tmp/idb/${SIM}_companion.sock ] && break; sleep 1; done; [ -S /tmp/idb/${SIM}_companion.sock ]

### Coordinates: idb takes POINTS, screenshots are PIXELS

This is the number one cause of taps landing in the wrong place.

    xcrun simctl io "$SIM" screenshot /tmp/s.png     # e.g. 1320x2868 px

A 3x device is 440x956 **points**. idb wants points:

    points = screenshot_pixels / scale        # scale 3 on Pro/Max, 2 on some

If you are reading coordinates off a *displayed/downscaled* image, convert twice:

    px     = displayed * (orig_width / displayed_width)
    points = px / scale

`idb ui describe-all --udid "$SIM"` lists each element with its frame in points,
and a React Native `testID` is its `AXUniqueId`. Tap the centre of the frame
whose `AXUniqueId` is the control's test id. A control with no `testID` is a gap
in the app: name it in the report's `env:` line, and take its place from a
screenshot for that run.

Sanity-check one known target (a tab bar item) before trusting a sequence.

    idb ui tap --udid "$SIM" <x_points> <y_points>
    idb ui text --udid "$SIM" "typed text"
    idb ui swipe --udid "$SIM" <x1> <y1> <x2> <y2>

### Verify by cropping, not squinting

Crop the region under test and read that, rather than a full screenshot:

    python3 -c "
    from PIL import Image
    Image.open('/tmp/s.png').crop((30,1060,800,1220)).save('/tmp/crop.png')"

For Expo dev builds, Metro must be running (`npx expo start --port 8081`, as its
own Bash call with `run_in_background`, stopped with TaskStop once the run ends)
and a dev build installed. Relaunch the app to pick up a change if Fast Refresh missed it.

---

## Android — adb

    adb devices
    adb shell am start -n <pkg>/.MainActivity
    adb shell input tap <x> <y>          # PIXELS, unlike idb
    adb shell input text "hello"
    adb shell input swipe <x1> <y1> <x2> <y2> 300
    adb exec-out screencap -p > /tmp/a.png

An emulator the run starts (`emulator -avd <name>`) runs as its own Bash call
with `run_in_background` and stops with TaskStop as soon as the run ends. One
`adb devices` already listed is left running.

Find elements by test id without guessing pixels. A React Native `testID` is the
node's `resource-id` in the dump:

    adb shell uiautomator dump /sdcard/ui.xml && adb pull /sdcard/ui.xml /tmp/
    # the node with resource-id="<test id>": bounds="[x1,y1][x2,y2]", tap the centre

A control with no `testID` is a gap in the app, not a tooling problem, and so is
a dump with no matching nodes while the command printed "UI hierchary dumped to"
(Android's spelling) and a screencap shows the expected screen. Name it in the
report's `env:` line and take its pixel coordinates from a screencap for
that run. An icon-only control with no `accessibilityLabel` is an accessibility
bug as well: report it as one.

On Apple Silicon this needs an arm64 emulator image. Emulator location:

    adb emu geo fix -122.4194 37.7749

---

## Web — Camoufox

A browser for testing is [Camoufox](https://github.com/daijro/camoufox), a
Firefox build, driven from a TypeScript script through the maintainers' npm
package `camoufox` on `playwright-core`. The Playwright MCP is only the fallback
below. A repository's own test suites keep their own runner.

### Install where it is missing

The pair is pinned here and nowhere else: `camoufox@0.5.9` and
`playwright-core@1.62.1`, below the package's `playwright-core <1.63` ceiling. It needs Node 22.18 or later: the package needs 22.15, and `node`
runs a `.ts` script with no flag from 22.18.

1. On the dev box or a GitHub Actions runner, install the libraries the
   maintainers' own CI installs on `ubuntu-24.04` first:

       sudo apt-get install -y --no-install-recommends xvfb libgtk-3-0 \
         libasound2t64 libdbus-glib-1-2 libx11-xcb1 libxcb-shm0 libxcomposite1 \
         libxcursor1 libxdamage1 libxfixes3 libxi6 libxrandr2 libxtst6 libpci3 zstd

2. Put the pair in a scratch folder, never in a repository, so no repository
   gains a dependency:

       mkdir -p <scratch>/camoufox && cd <scratch>/camoufox
       printf '{"private":true,"type":"module"}\n' > package.json
       npm install --no-save --no-audit --no-fund camoufox@0.5.9 playwright-core@1.62.1

3. Check for the browser with `npx camoufox active`. It prints the build paired
   with this release, and ends the line with `(not fetched)` when that build is
   missing. Only then run `npx camoufox fetch`. The browser goes to the user cache that `npx camoufox path` prints
   (`~/Library/Caches/camoufox` on macOS, `~/.cache/camoufox` on Linux), which
   the Python package shares, so a machine downloads it once. On a shared CI
   runner, set `GITHUB_TOKEN` before `fetch`: it reads the release with one
   GitHub API call, and the token raises the API rate limit.

### Drive it

Write the script in the scratch folder, next to its `node_modules`, and run it
with `node <script>.ts`:

    import { firefox } from 'playwright-core';
    import { NewBrowser } from 'camoufox';

    // The host's OS keeps canvas readback, scrollbars and keys true to this machine.
    const HOST_OS = { darwin: 'macos', linux: 'linux', win32: 'windows' }[process.platform as string];
    const browser = await NewBrowser(firefox, { headless: true, os: HOST_OS });
    try {
      // The viewport is set because tests need the phone width, and Camoufox claims desktop identities only.
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      page.on('console', (m) => { if (m.type() === 'error') console.log(`console error: ${m.text()}`); });
      page.on('requestfailed', (r) => console.log(`request failed: ${r.url()}`));
      page.on('response', (r) => { if (r.status() >= 400) console.log(`${r.status()} ${r.url()}`); });
      await page.goto('<url>');
      console.log(await page.locator('body').ariaSnapshot());
      await page.getByTestId('<test id>').click();
      await page.screenshot({ path: '<scratch>/shots/<flow>--01-<step>.png' });
    } finally {
      await browser.close();
    }

- Find controls by test id (`getByTestId`), as Selectors in the `writing-tests`
  skill says, not by words, role or coordinates.
  `await page.getByTestId(/./).evaluateAll((els) => els.map((el) => el.dataset['testid']))`
  lists the page's test ids, and `locator.ariaSnapshot()` gives the accessibility
  tree, to check what a control says. A control with no test id is a gap: name it
  in the report's `env:` line, and take its place on the screen from a
  screenshot for that run.
- Real input is `click`, `keyboard.type`, `keyboard.press` and `dragTo`. A
  `fill`, a `dispatchEvent` or a `page.evaluate` that changes state is not.
  `page.evaluate` only reads a result.
- The console and response listeners catch what a screenshot cannot show. Every
  line they print belongs in the report.
- Print one compact PASS or FAIL line per check, read only after the request or
  element it depends on has settled (`page.waitForResponse`, `locator.waitFor`).
- Desktop width is a second page with `viewport: { width: 1280, height: 800 }`.
- Screenshots of a dev site for a ticket or a flowchart carry the session
  cookie `dev-banner=off`, so they show the page as prod does: it hides
  the dev banner on every app, and leaves the dev favicon. Add it before the first `goto`, with
  `await page.context().addCookies([{ name: 'dev-banner', value: 'off', url: '<site>' }])`.
  A check of the banner itself runs without it.
- Save screenshots to disk, read them only for a visual question, and delete
  them once read. Delete the scratch folder at the end. The browser stays in
  the cache.

### Fallback: the Playwright MCP

Use the Playwright MCP tools (`mcp__playwright__browser_*`), headless, only for
what Camoufox cannot do, and say in the report what that was and why. It is
the headless Chrome step of the browser order in AGENTS.md (Persistence). Camoufox claims
desktop identities only, so touch input and a mobile user agent are tested here.
A page behind Cloudflare Access, such as a dev website, is tested here too,
since a Camoufox run starts with an empty profile and the Playwright MCP's
profile keeps a sign-in. With no session in that profile, the check is BLOCKED.
Local runs stay in Camoufox.
The Playwright MCP has no supported route to drive Camoufox
([playwright-mcp#1380](https://github.com/microsoft/playwright-mcp/issues/1380)).
Open a new tab, never disturb the others, and close the browser with
`browser_close` when done, since every session shares it.

    browser_navigate → browser_snapshot → browser_click(target: '[data-testid="<test id>"]') → browser_take_screenshot

`browser_console_messages` and `browser_network_requests` give the console and
the requests.

A screenshot of a dev site for a ticket or a flowchart carries the
`dev-banner=off` cookie here too (Drive it). The MCP has no
`addCookies`, so open the site first, set the cookie with `browser_evaluate`
running `() => { document.cookie = 'dev-banner=off; path=/' }`, then
`browser_navigate` to the page to screenshot. A check of the banner itself runs
without it.

---

## Reporting

State what you tapped, what you saw, and paste the evidence. If you could not
verify something, say which part and why — do not describe untested behaviour as
working. A typecheck is not a test.
