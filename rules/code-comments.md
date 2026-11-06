# Code comments

- Comment only where the code would otherwise look wrong or get "fixed" back: a counter-intuitive comparison, a workaround, an outside system's quirk, a known limit (the `shortcut:` comment in Simplest complete solution). Code that reads as intended gets no comment.
- One line where possible: the reason, plus a pointer to the doc or contract that explains it.
- Never in a comment: who decided, when, the evidence, or how to reverse it. That goes in the pull request description and commit message.
- Never restate what the code says. `/clean-comments` applies this.
