---
name: ux-flowchart
description: >-
  Build a UX flowchart artifact for a feature, where every screen is a real
  screenshot taken before and after each interaction, light and dark, phone and
  desktop, joined by labeled arrows that show the direction of the flow and
  where it branches, with every possible ending reached. Also sets the order new
  features are built in, from artifact mockups to local, dev and prod passes.
  Use whenever a feature or a UI change needs to be shown working, on "ux
  flowchart", "flow chart", "flowchart artifact", "every possible ending",
  "every screen before and after", "trace every flow", "show me what the
  interactions do", and when a feature reaches its local, dev or prod pass.
targets:
  - '*'
---
Version 2026-12-10.

## The order new features are built in

Build every new feature in this order.

1. Plan the UI with artifact mockups, before any code.
2. Build the UI locally and finish the code and its code check first: the `flow-check` subagent on the largest model (in Claude Code, `Agent(subagent_type: "<plugin>:flow-check", model: "opus", ...)`) checks the code and the list of flows against the issue. Then run every flow once per platform and make one UX flowchart artifact from that run, with every possible ending.
3. Have the `chart-check` subagent on the largest model (in Claude Code, `Agent(subagent_type: "<plugin>:chart-check", model: "opus", ...)`), since deciding what the issue implies is reasoning and not a set list of steps, given the issue, the list of flows and the flowchart's screenshots and log but none of the builder's conclusions, check that the chart shows every flow and ending the issue implies and that each screen shows what its label says. Answer all its findings in one batch, fixing each valid one and defending each one that isn't:
   - A finding about the chart's own wording (a label, an arrow, a cluster, the intro) is fixed in `charts.ts` and the page rebuilt from the same run, with no rerun.
   - A finding that needs a code fix reruns only the flows that fix touched, each flow whole and at every view, so every flow's screenshots come from one run.
   - A finding that a flow or ending is missing runs only that flow.

   The recheck is a fresh `chart-check` given the earlier findings and the answers to them, and it checks only those and the screens the fixes changed, not the whole chart again. Once no finding is open, the last step before the pull request is one full clean rerun of every flow and a full `chart-check` of the chart built from it, so every screen comes from one run and a fix that broke a flow it did not touch shows. That check gets the first round's brief, every flow against the issue, plus the earlier findings and their answers, so a point already answered is not raised again. Its findings are answered the same way as any round's. When one needs a code fix, the fix goes in, and the clean rerun and full check are done again. The pull request opens ready once that check passes.
4. Merge, and run the same flows on dev, the deployed dev build using the dev environment, never a build served from a local machine. Put the dev screenshots into the existing chart in place of the local ones, with the same nodes, arrows and labels. The issue check is already done, so dev is not checked against the issue again: the `screenshot-reviewer` subagent (in Claude Code, `Agent(subagent_type: "<plugin>:screenshot-reviewer", model: "sonnet", ...)`) checks that each dev screen shows what its label says. A screen that does not is a finding about the deploy or the environment, and only that flow is rerun once it is fixed. When every screen shows its expected result, dev is approved.
5. Merge the release, and do the same on prod.

A full run of every flow happens twice: once after the code is done, to build the first chart, and once as the last step before the pull request, after every fix is in. Between them, the fixes from a check go in together before anything is rerun, and each round reruns only what those fixes touched. Merge it all once and run the same flows on dev. A point the developer raises during review is taken out of the pull request at once.

## What the flowchart shows

- Every screen before and after each interaction. When the feature asks a question with Yes and No, the chart has the question with both buttons showing, the press, and the answered state. The same goes for every button, field, key press, error and its recovery, close, Escape and reload.
- Every screen light and dark, before and after every interaction, at phone and desktop width: four views, phone light, phone dark, desktop light and desktop dark, switched by one control at the top. A native app's run names its own views instead, such as iOS light and dark and Android light and dark (`VIEWS` under How to build it).
- Every flow traced out and labeled, with arrows showing the direction of the flow and where it branches: an explore chart of screenshots joined by arrows.
  - Each screen is a node holding its screenshot, and selecting it opens the screenshot full size.
  - Each arrow names the interaction that leads from one screen to the next, in the user's words ("Select Continue here", "Press Escape", "Type a wrong code").
  - A screen with more than one way on gets one arrow per way, drawn in the branch color, with an "N ways on" mark on the node. Both outcomes of every branch are run and shown: an empty and a filled field, a wrong and a right code, Yes and No, a failed and a sent message.
  - Related screens are grouped into labeled clusters (Opening, Email step, Code step).
  - Paths that are plain chains with no branch go on their own charts, so the main chart stays readable.
- Every ending is reached: each path runs until it stops, whether that's a success, an error the user can't get past, a close or a hand-off to another tab.
- A "What the run checked" list under each chart, taken from the run's log. A check line may cite the pull request it covers as `[repo#N](https://github.com/...)`, and the page draws it as a link.
- Made-up names, emails and lines only. Say so in the page's opening line.

## How to build it

The build script is `build.ts` in this skill's own folder, written `<skill>/build.ts` below, wherever the agent installed the skill. It reads `template.html` from the same folder. Node 24.2 or newer runs it as it is.

1. **List the flows from the feature, not from memory.** Read the diff and the screens it touches. Write down every path to every ending and every branch on the way, the error and the recovery paths included.
2. **Replay the repository's end-to-end tests.** Each flow is one of the repository's end-to-end tests on every platform the feature ships to (Playwright on web, Maestro on iOS and Android, AGENTS.md, Testing), written in the change where it is missing, with real input only: clicks, taps, typing, keys. The run is those tests, and the repository's README says how to run them into a run folder, added in the change where it is missing. A rerun after a fix replays only the tests the fix touched. The tests save one screenshot per screen at each view as `<RUN>/<view>/<flow>--<NN>-<step>.png`, for example `phone-light/code-wrong-and-resend--03-wrong-code.png`. They also write the checks to `<RUN>/phone-light/log*.txt`, one file or one per flow and view, with a `== <flow>` line before each flow's checks. The log goes in `phone-light` whichever views the run has, and the build says so when `VIEWS` has no `phone-light` and it reads no log.
   - iOS and Android run on physical phones, the local pass and the dev pass alike, wherever a phone can reach the state. A simulator or emulator runs only a state no phone can reach, and the chart's intro names those screens. The repository's README says how to point its tests at a phone.
   - A server, Metro or emulator the run starts runs as its own Bash call with `run_in_background` and stops with TaskStop, and a simulator it booted shuts down, as soon as the run ends (`ui-testing`, iOS and Android).
3. **Have every screenshot looked at before publishing.** A script takes the shots, and a script can miss what is wrong in them. The `screenshot-reviewer` subagent (in Claude Code, `Agent(subagent_type: "<plugin>:screenshot-reviewer", model: "sonnet", ...)`) reads each one and reports in text what is wrong, screen by screen. The session building the chart never reads screenshots into its own context, since every later turn would pay for them. Anything wrong goes back to the code, not into the chart.
4. **Describe the charts** in a `charts.ts` that exports `CHARTS`, typed with the `Chart` type `<skill>/build.ts` exports, imported as `import type { Chart } from '<skill>/build.ts'`, since Node drops only imports marked `type`: nodes (id, the `flow/step` screenshots, the label, its cluster) and edges (from, to, the interaction).
5. **Build the page:** `RUN=<run folder> CHARTS=<charts.ts> TITLE='<name>' INTRO='<one paragraph>' node "<skill>/build.ts" <out folder>`. It turns the screenshots into half-size WebP images with ImageMagick's `magick` (`brew install imagemagick` gives it), lays the charts out in the browser with dagre for whichever view is picked, writes the page as `<out>/index.html` and the charts and what the run checked as `<out>/data.json`, which the page loads, and lists every screen missing at a view. Each file a build changes (an image remade, `data.json`, or `index.html` when the page itself changed) is added to `<out>/changed.json`. Each artifact builds into an out folder of its own, empty at its first build, so the first `changed.json` lists every file. The page fetches `data.json`, so look at it through a local server (`npx http-server <out>`, as its own Bash call with `run_in_background`, stopped with TaskStop once it has been looked at), since a browser refuses the fetch on a page opened from disk. A screen that exists only at some views is marked `optional: true`, and its arrows join across it where it's missing. Every other missing screen is a gap in the run: fix the run, not the chart.
   - `VIEWS` names the run's views as comma-separated `id:Label` pairs, in the order the page shows them, opening at the first. Each id is a screenshot folder under `RUN`, and an id alone is its own label. Unset, it is `phone-light:Phone light,phone-dark:Phone dark,desktop-light:Desktop light,desktop-dark:Desktop dark`.
   - `ASPECT` is the screenshots' height over their width at every view whose id does not start with `phone`. Those screens are drawn 380 wide, at 1280x800 when it is unset. A view whose id starts with `phone` is drawn 200 wide at 390x844.
   - A native iOS run on an iPhone 14 Pro, whose screenshots are 1179x2556 at views that are not named phone: `VIEWS='ios-light:iOS light,ios-dark:iOS dark' ASPECT=2.1679`, since 2556/1179 is 2.1679.
   - A malformed `VIEWS` entry, a repeated id or an `ASPECT` that is not a positive number stops the build with an error naming it.
6. **Publish** once per finished pass, not after each fix, from the files on disk with the claude-artifacts server's `publish_files`, following the page rules its `guide` gives. Each file goes up at its path under `<out>` (`index.html`, `data.json`, `img/<name>.webp`), at most 256 a call.
   - The first publish makes the artifact from every file `changed.json` lists. Give the link.
   - A later pass sends only the files `changed.json` lists, in the default patch mode, so every other file stays as it is. Never send `index.html` unless the page itself changed, and the build lists it only then.
   - Other sessions may publish to the same chart, so treat it like a shared branch. Right before publishing, take `version` from `get_artifact`, list the live files with `list_files`, and read each text file you will send with `read_file`. Where a live file holds a change that is not yours, carry it into `charts.ts` or the run and rebuild, so what you send keeps it. Then publish with `base_version` set to that live version. A publish refused as a conflict starts again from reading the live version. Never send a file from your own older copy: the server compares only version ids, not what the files hold.
   - Delete `changed.json` once the publish has sent its files, so the next build lists only what changes after it.
   - An agent without the claude-artifacts server hands `<out>` to the developer to publish.

One flowchart per feature. The local run builds it, and dev and prod each put their screenshots into the same chart, published as a new version of the same artifact, so its history keeps each environment's run.

## Prod

- A full flow and regression run on prod may send messages, where the flow needs it. Each message a prod run sends needs the developer's go first, and goes only to the fixed test addresses.
- It ends with a cleanup step. Check that every record the run opened behaved right, then close them so the staff who work that queue never see them.
- Test traffic uses fixed test addresses, made as aliases of one address the team owns, so it can be routed apart from real customers. That routing must exist before a prod pass. These addresses are the one exception to made-up emails.
