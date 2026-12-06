---
name: open-session
description: Open a given Claude session in a terminal. Prints the command that opens it with permissions skipped, puts it in the chat and copies it to the clipboard, and first copies the session to another folder when asked, so it opens from there. Use whenever the user asks to open, resume or continue a session in a terminal, or to copy or move a session to a folder, in any phrasing, including "give me the command to open this", "how do i open this session in terminal", "open <session> in terminal", "copy this session to ~ and give me the command to open it", "copy <session> to <folder>" and "/open-session".
---

Run:

```
bash ~/.claude/skills/open-session/open-session.sh "<this | session id | session name>" [--to <folder>]
```

- With no session or `this`, it takes the session that runs it. A name matches a running session's name first, then the newest transcript whose last title is that name.
- Without `--to`, the command opens the session from the folder it started in.
- With `--to`, it copies the session's transcript, tool results and subagent transcripts into that folder's session list, making the folder when it is missing, and the command opens the copy from there. The original stays where it was. It refuses to overwrite a copy that is already there.

Put the command line in the reply as a codeblock and say it is on the clipboard. Pass on a "copied to" line, and a "still running" line, in one sentence each. A non-zero exit prints why it stopped: pass that on.
