---
name: open-session
description: >-
  Open a given Claude session in a terminal. Finds the session by its id, by a
  description of the conversation, or as the current session, optionally copies
  it to a folder or forks it from a given point under a new id, then puts the
  command that opens it with permissions skipped in the chat and on the
  clipboard. Use whenever the user asks to open, resume, continue, copy, move or
  fork a session, in any phrasing, including "give me the command to open this",
  "open <id> in terminal", "open the session where we did X", "copy this session
  to ~ and give me the command to open it", "fork this session from before I
  asked X and open it" and "/open-session".
---
Script: `bash <skill>/open-session.sh`, where `<skill>` is this skill's own folder.

1. **Find the session.**
   - Current session: `this`.
   - An id: use it as given.
   - A description of the conversation: run `--list 40` (id, last write, folder, title, first prompt per line, newest first). Pick the one that fits. When none clearly does, run `--prompts <id>` on the closest few and match the description against what was said. When two still fit, give both with one line each and name the one you would open.
2. **Find the point, for a fork.** Run `--prompts <this | id>` (uuid, time, text of every prompt the user typed). The fork keeps everything before the prompt you pass. "From before I asked X" passes X's uuid. "Right after X" passes the uuid of the prompt that followed X.
3. **Run it.**

   ```
   bash <skill>/open-session.sh <this | id> [--to <folder>] [--fork-before <prompt uuid>]
   ```

   - With neither flag, the command opens the session itself, from the folder it started in.
   - `--to` or `--fork-before` makes a copy under a new id, so it never clashes with the original, which is left as it was. `--to` files the copy under that folder, making the folder when it is missing. Without `--to`, a fork stays in the original's folder.
4. **Reply.** The command line goes in a codeblock, with one sentence saying it is on the clipboard. Pass on a "copied to" or "still running" line in one sentence each. A non-zero exit prints why it stopped: pass that on.
