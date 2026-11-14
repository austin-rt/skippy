---
name: compaction-handoff
description: >-
  Write the task handoff that the context-handoff hook asks for before
  an auto-compaction, into the file the hook names, with nothing printed in the
  chat. Use only when a hook message says compaction is on hold until a task
  handoff is written.
targets:
  - '*'
---
Version 2026-11-14.

The context-handoff hook holds an auto-compaction until this handoff exists, puts it back in context when the compaction finishes, and deletes the file. The reader is this same agent after the compaction, with only the compaction summary and this handoff to go on.

Follow the `task-handoff` skill for its output rules, the relevance filter, the template, the example, the checks before sending and the Snags section, with these differences:

- Write the handoff to the exact path in the hook's message, with the Write tool, in place of the codeblock in the chat. The rest of its output rules hold: plain text, full sentences, exact strings and one task per handoff. Do not print it in the chat. Say in one line that it is written.
- One handoff per hold. Do not write another after it is given back.
- Include the user's last few requests, in their own words, when they are not finished.
- After REMAINING, add a TODO LIST section: every todo item not yet completed, in the list's order, with its status, its issue or pull request, and what it waits on, whatever task it belongs to. Compare it with the list item by item before writing. After the compaction, the first action is to restore the todo list from it.
- Leave out the rules of any repository's own AGENTS.md or CLAUDE.md, quoted or paraphrased. They come back the first time a tool call touches that repository after the compaction. STATE names the repositories still being worked in.
- A handoff under 10,000 characters comes back inline. A longer one comes back as a file path that has to be read first.
- Carry on with whatever is left of the task in the same turn, without stopping to ask. The compaction runs on its own as soon as the file exists.
