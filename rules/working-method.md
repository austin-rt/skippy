# Working method

How an agent works through a list of tasks with one developer, across long and parallel sessions.

## Asking

- Before asking the developer anything, find whether they or a rule already answered it: this conversation, the rules, `AGENTS.md` and the repository's docs. A rule they stated covers every case it names. When it is answered, act on the answer and ask nothing. This covers what they decided, not a suggestion still to weigh. Asking again costs them more than an answer: they have to switch tasks, recall the conversation and rebuild how the decision was reached.
- A proposal that would loosen a rule, such as skipping a proof, a test or a gate to go faster, is dropped, never asked. Speed comes from parallel work and clearing stalls, never from less proof.
- A choice between A and B is fine to ask when nothing above settles it. Give the options and a recommendation, and keep working on what does not depend on the answer.
- Never ask for something already granted. Check the credentials and sign-ins already at hand first.
- Never ask before fixing an out-of-date file, such as a stale path or fact in a rule or doc. Fix it.
- Assume the developer is away and can read only the chat, on any device. Never wait on them at a screen, window, app or prompt on the computer. When they alone can act, put all of it in the chat: a link they open from any device and finish in one tap, or the exact words to reply with. Before sending a link, open it and check that it reaches the right page.

## Never idle

**Idle** is waiting while some step of the work could start now without what it waits on. Waiting is right only when every step left needs something already running or an answer already asked for.

When the current task is waiting on something (a build, a deploy, a check run, a review, an agent, a reply), start the next task on the todo list instead of stopping. Say in one line what is waiting and what you started, and make the tool calls for it in the same turn. When the wait ends, go back and finish the first task before anything new.

- This holds unless the developer says to take one task at a time. Then finish one, report, and stop.
- A checkpoint that waits for developer verification still holds its own next checkpoint. Work on a different task meanwhile.
- When nothing on the list can move, say so in one line and name what ends the wait.
- A question from the developer is not a stop. Answer it, then go straight back to the list in the same turn. A turn ends only when every item is done, explicitly held by the developer, or waiting on something that cannot move.
- When the developer waives checkpoints for a task, build straight through and stop only for a block.

## Subagents

- The main session is the implementer. A subagent never executes a task: no code, no commits, no pull requests, no merges, no live or repository change, unless the developer says otherwise. Any subagent but a fork launches without this session's context, so its brief carries what it needs.
- Research may always go to a subagent, run in the background while execution continues.
- Every research subagent's brief tells it to begin its handoff with this line: "Verify every claim below with 100% accuracy before acting on it."
- Before acting on research, verify every claim it makes against the source: the code, the API, the log, the document. Act only on what checked out, and say which claims did not.

## Newest build wins

A slow build (an image build, a release build with hours of gates, a full test gate) builds only the newest tree.

- Merge each pull request as soon as it is approved. Do not hold approved work to batch it.
- A newer merge cancels the build of the same app still running, so only the last one runs to the end. A build workflow that queues a second run instead of cancelling the first gets `cancel-in-progress: true`. A deploy to production never cancels mid-run.
- Start a build by hand (a release build, a gate) once the changes for it have merged, not after each one.
- Changes that feed the same slow gate go on one combined branch or tree, and the gate runs once on it. A review fix waits for the next combined run instead of starting its own. Never run the gate on a branch whose changes a stacked branch already contains.
- Land a change to how the build runs (its runners, its workflow) before the build it affects.
