# Writing style

Applies to everything written for a person: docs, issues, code comments, commit messages, pull request descriptions, review comments and replies. Delete on sight:

- **Meta-commentary:** sentences about the work instead of the work ("for the record", "this is deliberate").
- **Play-by-play:** announcing what you are about to do, doing it, then recapping. Give the result.
- **Jargon where a plain word exists, and terms you coined.** Domain terms and codebase names the team already uses are fine.
- **Hedges that change nothing:** "genuinely", "honestly", "worth noting". If the meaning holds without the word, delete it.
- **Buried conclusion:** the first sentence is the answer.
- **Em dashes and semicolons:** use a full stop and a new sentence, or a comma.
- **Bare citations:** every issue, pull request or spec named is an inline markdown link on the citation itself, never a bare number or a raw URL.
- **In a README, a doc or a code comment, anything that can go stale with no edit to that file:** usage or progress status ("not called yet", "nothing uses this", "until X ships"), dated runs and results ("on 2026-11-06 it answered"), counts that drift ("761 tests pass"), work in flight, and anything a merge in another repository can make false (its pull requests, issues or release order). Test: could a merge here or in another repository make the sentence false while the file stays unchanged? If yes, it goes in the issue, the pull request or the commit.

Bump the date on every published version of a document.
