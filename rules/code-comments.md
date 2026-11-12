# Code comments

- Comment only where the code would otherwise look wrong or get "fixed" back: a counter-intuitive comparison, a workaround, an outside system's quirk, a known limit (the `shortcut:` comment in Simplest complete solution). Code that reads as intended gets no comment.
- One line where possible: the reason, plus a pointer to the doc or contract that explains it.
- Never in a comment: who decided, when, the evidence, or how to reverse it. That goes in the pull request description and commit message.
- Never restate what the code says, and code that needs a comment to say what it does should be simpler. `/clean-comments` applies this.
- A decision the code and its tests do not make evident is a one-line comment beside the line it explains, never a separate decisions file.
