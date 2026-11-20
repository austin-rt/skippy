---
name: ui-testing
description: >-
  Drive and verify app UI headlessly on iOS simulators, Android emulators, and
  web, through a Sonnet tester, then retest anything it reports broken before
  touching code. Use whenever a change needs to be SEEN working, on "test with
  the ui", "test it in the browser", "verify it in the app", "run the flows",
  when a checkpoint's verification flows are to be run, before reporting any UI
  change as tested when only lint and typecheck have run, and for capturing App
  Store screenshots or reproducing a reported UI bug. Covers simctl + idb, adb +
  uiautomator, and Playwright, plus the coordinate math that is the usual source
  of wrong taps.
targets:
  - '*'
---
# Headless UI testing

Never claim a UI change works because it typechecks. Tap it and look at a
screenshot. Three platforms, same shape: boot → launch → tap → screenshot → read.

## Step 1. App up

Confirm the app is running and serving the change before delegating (for web,
`lsof -iTCP:<port> -sTCP:LISTEN`). If the user runs the dev server and it is
down, ask them to start it and stop. Never start or kill a server the user runs.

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
device or URL, test data to reuse, and any extra limit for this change. Tell the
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
- Stay read-only on the repo: no edits, no git writes, no builds, no starting or
  stopping processes. Leave existing data alone unless the check needs one new
  record, then name it after the change and report it as residue.
- Never enter credentials. A login screen with no session is BLOCKED.
- Retry a failing step at most twice and never work around a failure to get a pass.
- Report one line per check, in order:
  `<check> | PASS|FAIL|BLOCKED | expected: <what> | observed: <concrete value or text> | evidence: <selector, request and status, or screenshot path on FAIL>`,
  then one line of console errors (or `console: none`) and one line of
  environment notes (or `env: clean`). PASS only when it saw the expected result
  itself.

**Reproducing a reported bug or capturing screenshots:** give the exact steps and
what PASS looks like instead.

Run independent checks (iOS + Android + web) as parallel subagents in one message.

## Step 3. Retest every FAIL and BLOCKED yourself

Subagents misread screenshots and mis-tap. Before any report and before any code
change, rerun each FAIL and BLOCKED check yourself under the same input rule and
classify it: **confirmed** (same wrong result), **tester error** (passes for you,
name what the tester got wrong) or **environment** (blocked for you too). Do not
investigate the cause in code yet. Never fix from a report alone.

## Step 4. Report, then stop

Lead with the count. One row per check: check, tester verdict, your retest
(`not run` for a pass), observed. Under it, one sentence per confirmed failure
stating expected against actual, with no cause and no fix. All passed: one line,
then continue the task. Anything confirmed or environment: end the turn and make
no code change until the user replies.

---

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
    xcrun simctl boot "$SIM" 2>/dev/null
    xcrun simctl status_bar "$SIM" override --time "9:41" \
      --cellularBars 4 --wifiBars 3 --batteryState charged --batteryLevel 100
    xcrun simctl launch "$SIM" <bundle.id>

`status_bar override` is required for App Store screenshots and makes any
screenshot diff stable. For anything location-driven:

    xcrun simctl location "$SIM" set 37.7749,-122.4194

### Start the idb companion explicitly

`idb ui tap` fails with "Connection refused" if no companion owns the UDID:

    pkill -f "idb_companion --udid $SIM"; rm -f /tmp/idb/${SIM}_companion.sock; mkdir -p /tmp/idb
    nohup idb_companion --udid "$SIM" \
      --grpc-domain-sock /tmp/idb/${SIM}_companion.sock > /tmp/idb-companion.log 2>&1 &
    sleep 5

### Coordinates: idb takes POINTS, screenshots are PIXELS

This is the number one cause of taps landing in the wrong place.

    xcrun simctl io "$SIM" screenshot /tmp/s.png     # e.g. 1320x2868 px

A 3x device is 440x956 **points**. idb wants points:

    points = screenshot_pixels / scale        # scale 3 on Pro/Max, 2 on some

If you are reading coordinates off a *displayed/downscaled* image, convert twice:

    px     = displayed * (orig_width / displayed_width)
    points = px / scale

Sanity-check one known target (a tab bar item) before trusting a sequence.

    idb ui tap --udid "$SIM" <x_points> <y_points>
    idb ui text --udid "$SIM" "typed text"
    idb ui swipe --udid "$SIM" <x1> <y1> <x2> <y2>

### Verify by cropping, not squinting

Crop the region under test and read that, rather than a full screenshot:

    python3 -c "
    from PIL import Image
    Image.open('/tmp/s.png').crop((30,1060,800,1220)).save('/tmp/crop.png')"

For Expo dev builds, Metro must be running (`npx expo start --port 8081`) and a
dev build installed. Relaunch the app to pick up a change if Fast Refresh missed it.

---

## Android — adb

    adb devices
    adb shell am start -n <pkg>/.MainActivity
    adb shell input tap <x> <y>          # PIXELS, unlike idb
    adb shell input text "hello"
    adb shell input swipe <x1> <y1> <x2> <y2> 300
    adb exec-out screencap -p > /tmp/a.png

Find elements without guessing pixels — **but only if the app labels them**:

    adb shell uiautomator dump /sdcard/ui.xml && adb pull /sdcard/ui.xml /tmp/
    # bounds="[x1,y1][x2,y2]" — tap the centre

React Native exposes NOTHING to uiautomator unless the element carries
`accessibilityLabel` (and ideally `accessibilityRole`). Icon-only Pressables
without labels are invisible to it — the dump comes back with no matching
nodes and it looks like the tool is broken. On an app with no accessibility
props the dump finds no tabs at all. If the dump is empty while the command
printed "UI hierchary dumped to" (Android's spelling) and a screencap shows the
expected screen, that is an accessibility bug in the app, not a tooling problem; fall back to
pixel coordinates from a screencap, and file the missing labels.

On Apple Silicon this needs an arm64 emulator image. Emulator location:

    adb emu geo fix -122.4194 37.7749

---

## Web — Playwright

Use the Playwright MCP tools (`mcp__playwright__browser_*`). Prefer
`browser_snapshot` (accessibility tree) over screenshots — it gives stable refs
to click instead of coordinates. Open a NEW tab; never disturb existing ones.

    browser_navigate → browser_snapshot → browser_click(ref) → browser_take_screenshot

`browser_console_messages` catches errors a screenshot cannot show.

To read a result, prefer `browser_run_code_unsafe` returning one compact
PASS/FAIL line or small JSON object per check, and read it only after the request
or element it depends on has settled (`browser_wait_for`, or
`browser_network_requests` with a URL `filter`). Save screenshots to disk and
read them only for a visual question. Delete the screenshots once read.

---

## Reporting

State what you tapped, what you saw, and paste the evidence. If you could not
verify something, say which part and why — do not describe untested behaviour as
working. A typecheck is not a test.
