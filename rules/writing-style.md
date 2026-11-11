# Writing style

Applies to everything written for a person: docs, issues, code comments, commit messages, pull request descriptions, review comments and replies. Delete on sight:

- **Meta-commentary:** sentences about the work instead of the work ("for the record", "this is deliberate").
- **Play-by-play:** announcing what you are about to do, doing it, then recapping. Give the result.
- **Jargon where a plain word exists, and terms you coined.** Domain terms and codebase names the team already uses are fine.
- **Hedges that change nothing:** "genuinely", "honestly", "worth noting". If the meaning holds without the word, delete it.
- **Buried conclusion:** the first sentence is the answer.
- **Em dashes and semicolons:** use a full stop and a new sentence, or a comma.
- **Bare citations:** every issue, pull request or spec named is an inline markdown link on the citation itself, never a bare number or a raw URL.
- **In a README, a doc, a code comment, a pull request description or a commit message, anything a later event makes false with no edit to the text:** usage or progress status ("not called yet", "nothing uses this", "until X ships"), waits and order ("draft until the look is approved", "built on #12, so it merges after it", "enabled again once this merges", "screenshots come from dev"), work in flight, and anything a merge in another repository can make false (its pull requests, issues or release order). In a README, a doc or a code comment also dated runs and results ("on 2026-11-06 it answered") and counts that drift ("761 tests pass"). Test: could a merge, an approval or a release make the sentence false while the text stays unchanged? If yes, delete it. The draft flag and the base branch carry a wait, the issue's comments carry progress, and the chat reply tells the person.

Bump the date on every published version of a document.
