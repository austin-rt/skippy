---
targets:
  - '*'
description: >-
  Hand a task to a new Claude Code agent in its own tmux session, with the task handoff as its first prompt. Run it only when the user types /tmux-handoff or asks in their own words for a tmux handoff. Never on your own judgement, and never in place of a subagent.
claudecode:
  argument-hint: '[the task to hand over, or leave empty for the current task]'
---

Hand this task to a new agent in its own tmux session: $ARGUMENTS

With no task named, hand over the task this session is on. The handoff itself is the `task-handoff` skill's: load it and follow its template, filter and checks. This command changes only where the handoff goes. Instead of a codeblock in the chat, it goes to a new agent as its first prompt.

## Steps

1. **Write the handoff** with the `task-handoff` template, to `<scratchpad>/handoff-<short-name>.md`. Name the task with its issue where there is one, such as `docs-12`.
2. **Pick the folder.** The root of the repository the task lives in, or the folder that holds them all when it spans several, with the target repository named inside the handoff.
3. **Open the session**, named like the file, never reusing a name that exists:

   ```sh
   tmux has-session -t <name> 2>/dev/null && echo "name taken" || \
     tmux new-session -d -s <name> -c <folder> -x 220 -y 50 'cd <folder> && claude'
   ```

   The command changes folder itself, since tmux 3.8 and older ignore `-c` once the tmux server's own folder is deleted ([tmux#5658](https://github.com/tmux/tmux/issues/5658)).

4. **Wait for the prompt.** Read the pane every few seconds with `tmux capture-pane -p -t <name>` until the input line (`❯`) shows. Confirm the header names the right folder. A trust or login screen is a stop: tell the user which session is waiting and on what.
5. **Hand it over** as one bracketed paste, so the handoff's line breaks do not submit it early, then submit:

   ```sh
   tmux load-buffer -b handoff <file> && tmux paste-buffer -p -b handoff -t <name> \
     && sleep 2 && tmux send-keys -t <name> Enter && tmux delete-buffer -b handoff
   ```

6. **Confirm it started.** Read the pane once more and check the agent answered with its first step. Then reply to the user in one or two lines: the session name, what the agent is on, and `tmux attach -t <name>` to watch it.

## Rules

- The new agent owns the task from here. Do not keep working on it in this session, and do not send it more prompts unless the user asks.
- The handoff file holds no secret values. It is read from the scratchpad, so delete it once the agent has started.
- One task per session. Two tasks are two sessions.
