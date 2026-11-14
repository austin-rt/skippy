# Code comments

- Comment only where the code would otherwise look wrong or get "fixed" back: a counter-intuitive comparison, a workaround, an outside system's quirk, a known limit (the `shortcut:` comment in Simplest complete solution). Code that reads as intended gets no comment.
- One line where possible: the reason, plus a pointer to the doc or contract that explains it.
- Leave out of a comment who decided, when, the evidence, and how to reverse it. That goes in the pull request description and commit message.
- Do not restate what the code says. Code that needs a comment to say what it does should be simpler. `/clean-comments` applies this.
- A decision the code and its tests do not make evident is a one-line comment beside the line it explains, not a separate decisions file.
