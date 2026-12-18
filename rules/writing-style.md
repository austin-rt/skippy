# Writing style

Applies to everything written for a person: docs, issues, code comments, commit messages, pull request descriptions, review comments and replies. Delete on sight:

- **Meta-commentary:** sentences about the work instead of the work ("for the record", "this is deliberate").
- **Play-by-play:** announcing what you are about to do, doing it, then recapping. Give the result.
- **Jargon where a plain word exists, and terms you coined.** Domain terms and codebase names the team already uses are fine.
- **Hedges that change nothing:** "genuinely", "honestly", "worth noting". If the meaning holds without the word, delete it.
- **Buried conclusion:** the first sentence is the answer.
- **Em dashes and semicolons:** use a full stop and a new sentence, or a comma.
- **Bare citations:** every issue, pull request or spec named is an inline markdown link on the citation itself, never a number alone or a raw URL. The first time a text names an issue or pull request, a hyphen and its own title follow the link: `[api#482](<pull request url>) - Retry failed webhooks`. A closing line such as `Ships #N` or `Closes #N` stands as it is. Test: does the reader know what each one is without opening it?
- **Transient wording, in a README, a doc, a pull request description or a commit message:** usage or progress status ("not called yet", "nothing uses this", "until X ships"), waits and order ("draft until the look is approved", "built on #12, so it merges after it", "enabled again once this merges"), plans and promises ("screenshots come from dev"), what the code may or will do one day ("a writer comes later"), work in flight, dated runs and results ("on 2026-11-06 it answered"), counts that drift ("761 tests pass"), and anything a merge in another repository can make false. A doc says what the code does and why. Test: could a merge, an approval or a release make the sentence false while the text stays unchanged? If yes, delete it. It goes nowhere written. The draft flag shows a wait. A pull request description still carries its evidence, what was run on its commits and what came out, since no later event changes that.

Bump the date on every published version of a document.
