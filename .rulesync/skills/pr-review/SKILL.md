---
name: pr-review
description: Review someone else's pull request on any git host (GitHub, Bitbucket Cloud, GitLab). Verify every claim against the fetched base branch and the running app, then deliver numbered, line-ordered, pastable, question-first comments. Use whenever a pull request or merge request URL from any host is posted with no other instruction, on "review this PR", on a bare PR number to review, and on "check the responses" or "re-review" for a PR already in progress.
---

# PR review

`$ARGUMENTS` is a PR or MR URL from any host, a PR number (for the current repo), or "check the responses" / "re-review" for a PR already in progress. A bare URL with no other instruction means start a review.

The deliverable is a set of copy-pastable comments, each mapped to an exact file and line, pasted by hand. Never post, reply, approve, request changes, resolve or merge anything on the host. `hosts.md` lists the write tools that are never called.

Host access goes through one adapter and one reference, both in this skill:
- `G=<skill>/scripts/githost.py`, where `<skill>` is this skill's own folder, read-only, for GitHub (`gh`), Bitbucket Cloud (REST with a token) and GitLab (`glab`).
- `<skill>/hosts.md`: which tool to use per host, the MCP stand-ins, tickets, and how each host anchors file-level comments.

## Step 0. Apply the repo's layer

Apply the repo's layer per `the Layers rules` (Layers): read its `CLAUDE.md`, `AGENTS.md`, `.claude/rules/` and PR template, and any same-named repo skill or command (`.claude/skills/pr-review/SKILL.md`, `.claude/commands/pr-review.md`).

What the layer adds (review conventions, the tracker, required checks, the typecheck, lint and test commands, the dev server and its port, extra review lenses) applies on top of this skill. Where it conflicts with this skill, the repo wins.

## Gather

1. `python3 $G detect <url>`: the host and whether its tool works. When `tool` is null, use the stand-in from `hosts.md` if it is connected. When nothing is, say which CLI or MCP is missing and stop.
2. `python3 $G pr <url>`: title, description, author, state, head and base branches, head commit, and `fetch_ref`.
3. `python3 $G files <url>`: the change surface.
4. `python3 $G comments <url>`: every existing comment and reply. Read them BEFORE forming findings. Do not duplicate another reviewer. When a finding overlaps an existing thread, raise it as "reply to X's thread?" instead of a new comment.
5. The ticket: take the key from the branch name or title and read it as `hosts.md` (Tickets) says. `<TICKET>` below is that key, or the PR number when there is none.
6. Fetch both sides and diff from the merge base:
   `git fetch origin <base> "+<fetch_ref>:refs/remotes/origin/pr/<n>"`, then `MB=$(git merge-base origin/<base> origin/pr/<n>)` and `git diff $MB..origin/pr/<n>`. Dump a large diff to the scratchpad and read it from there.

7. Check it is still current, before reviewing a line of it. `git diff --name-status $MB origin/<base> -- <the PR's files>` shows what the base did to those files since the PR forked (`D` means deleted there), and `git merge-tree --write-tree --name-only origin/<base> origin/pr/<n>` lists the files in conflict. When the base has touched them, read what it did first. A PR whose change is already on the base, whose code is gone from the base, that the base has overtaken with a later version, or that a doc or decision on the base now contradicts gets that as its first comment, with the commit or PR that proves it and the question of closing or rebasing. Comments that a rebase would erase are held, not posted.

`<base>` is the PR's actual target branch. Merge base, `git show` and every base-state check run against it.

## Peers, not auditors

The author is a peer who may have context we don't: a design decision, a constraint, a conversation with a designer, a browser quirk. This governs every comment:

- **Assert as fact only what was verified in the code, the UI or the API.** Everything else is a question. "In light the label computes to white on white" is earned (it was measured). "These should use the tokens" is not. That becomes "did you consider our theme vars here?".
- **Never open with what the codebase already has.** "We already have a `Chip` component" reads as *you missed something obvious*. Write "did you try the `Chip` component here?". They may have tried it and hit a wall.
- **Even a proven defect gets a question for the fix.** The measurement is the fact. Which fix to apply is theirs.
- Ask whether a drift or choice was intentional rather than declaring it wrong. "Genuine question, just curious to know the thought process" is the register.

When a value or pattern has no home in the codebase, ask forward, not backward. Not "where did `#7a4a00` come from?" (interrogating) but **"is that a one off or should we add it somewhere?"** (a design-system question they can act on).

## Verify before you claim

Every finding must be proven, not pattern-matched. Expect hard pushback: "show me proof of 1", "are you sure you read main?", "i'm still not buying it, show me in the ui".

- **Base state.** Claims such as "this already exists" or "the base already handles this" come from `git show origin/<base>:<path>` after fetching today. Never from the local checkout (it may sit on someone's feature branch), and never from the PR's own description or comments. A fact taken from the PR's claims is re-verified on the base before it goes in a comment.
- **Another repo.** For backend or frontend claims, verify in the sibling repo the change pairs with. Fetch its base too. Before claiming a contract mismatch, check for an open pairing PR: `python3 $G prs --repo <sibling checkout or URL> --state open`. For a repo not checked out locally, use `python3 $G search --repo <url> "<query>"` (add `--all-repos` to search its owner) and `python3 $G file --repo <url> --ref <branch or sha> <path>`.
- **Platform behavior** (fetch does not reject on 4xx, and the like): cite an authoritative link such as MDN and quote the relevant line, not memory.
- **Counts and log evidence.** Run the query and read the result. Scope it and say what the scope excludes. The link will get opened and the rows counted.
- **Search for the thing before suggesting it be built.** Before "this should be a shared component, helper or token", search for one. A shared `Chip` component existed the whole time a hand-rolled chip was under review. The same goes for helpers and prior art, which `git log -S"<symbol>"` finds.
- **Suggest our own vars and components, never a third party's.** A UI library's internal SCSS variable is not our token. The design system's own custom property is.
- **Exhaust every source before a finding becomes a question.** That means code search across the owner's other repos, vendor docs, seed and migration files, the built third-party bundle and the running UI. Expect "can't you figure it out yourself?".
- **Line numbers come from the file.** Take every file:line by reading the file at the PR head, never from diff display offsets, which have shipped wrong line numbers repeatedly. Re-check them all before finalizing.

Be ready to produce a proof chain on demand: the exact lines on each side, the commit hashes, what was checked and when. **If a finding dies under scrutiny, kill it. Do not defend it, and say plainly that it is dead.** Two died this way in one session: a checkbox that "couldn't change the payload" but could, and an "overlap" that turned out to be a different category entirely.

## Local checkout and checks

Always, whether or not runtime testing is planned:

- Confirm `git status` is clean, then `git checkout -b <TICKET>-review origin/pr/<n>` (in both repos when there is a pairing PR). If the branch already exists from a prior round, first record its head (`git rev-parse <TICKET>-review`, the previously reviewed commit), then `git checkout <TICKET>-review && git merge --ff-only origin/pr/<n>`. If it will not fast-forward, ask.
- If a working tree is dirty, do not stash or discard without asking. Use `git worktree add` instead, and remove the worktree when done. For a pairing repo, prefer reading with `git show <ref>:<path>` so its tree is never touched.
- Run the repo's typecheck and lint on the changed files, using the commands its layer names (for a TypeScript repo, typically `npx tsc --noEmit` and `npx eslint <changed files>`).

**Never run the package manager's install, and never log in to a private registry, during a review.** If installed dependencies are out of sync with the PR's lockfile, report the specific gap ("`react-grid-layout` is missing, the installed tree matches the base lockfile") and stop. The install happens by hand, then continue. Measure the gap with a lockfile-against-disk comparison that ignores optional dependencies for other platforms, so the report is the real gap and not hundreds of phantom binaries.

## Test in the real app

Never guess at runtime or visual behavior. If a claim is about what the app does or looks like, drive the app.

- **Dev server.** Check whether it is already up on the port the repo's layer names (`lsof -nP -iTCP:<port> -sTCP:LISTEN`). If not, and a finding needs it, start it: the standing expectation on behavior findings is "run the app yourself and don't guess". Leave it running and close with a state report: which branch each tree is on, what is on which port, and an offer to switch back.
- **Driving it.** Drive web apps headless with Camoufox (`~/.local/bin/camoufox-python`). Use the `ui-testing` skill for iOS and Android. If a login screen shows, stop and ask for the login to be completed in that browser.
- **When the page has no data, stub it rather than giving up.** Patch `window.fetch` with `browser_evaluate` to return a canned payload for the endpoint, then trigger the query (click the tab). That is how you get a flag-on table to look at.
- **For a pure CSS claim, measure it.** Inject the exact DOM the component renders (read the library's source for the class structure), read `getComputedStyle` in every theme, then remove it. That settles white-on-white without real rows.
- **Reproduce each suspected bug** and put the first-hand result in the comment: "in light the label computes to `rgb(255,255,255)` on a `rgb(255,255,255)` modal body."
- **Check the base.** When a bug reproduces, rerun it on the base branch before drafting. A pre-existing bug is reported in chat as "not this PR's fault" and gets no PR comment.
- **Screenshots.** Read every screenshot, because the picture routinely changes the finding, then delete the files from the repo tree.

## Check conventions

- **Tests.** See Tests for what the diff adds, below. If the repo has Storybook, the `storybook-play-tests` skill sets which play tests earn their place.
- **Structure.** Does it follow the existing patterns (component structure, barrel exports, constants derived from types)? When suggesting a pattern, find a working in-repo example first and point to it.
- **Theming and tokens.** Know which token system a file is in before commenting. A repo can have tokens that switch with the theme on their own and older static light and dark pairs that each consumer switches by hand. Using one system's variable inside the other's files can pull in more than intended.

## Reuse and the smallest change

Check this on every PR. Code written by an agent tends to be written from scratch: it re-implements what the repo already has, hand-rolls what the platform or an installed library does, and rewrites where a small edit would do. The result is more code and more layers than the job needs, and it is harder to review. The target is the simplest change that does the job in full.

- **Something in the repo already does it.** For each function, component, hook, helper, constant, type or script the PR adds, search for one that does the same job: by name, by what it does, and with `git log -S"<symbol>"`. When one exists, ask whether it was tried and point to it: "did you try `formatPrice` in `lib/dates.ts:40` here? it already does this." When the existing one covers most of the job, ask whether extending it fits better than a second implementation.
- **The PR repeats itself.** Two new blocks that do the same thing are one helper. Two that only look alike are not. Leave those.
- **Hand-rolled.** When the language, the platform or an installed dependency already does it, name the built-in and link its doc.
- **A bigger change than the problem.** For a fix, find the smallest change that fixes it in full, then compare. If changing a condition fixes the bug and the PR rewrites the function, ask what the rewrite covers that the condition does not. The same goes for a new wrapper, option or layer with one caller: ask what the second caller is.
- **Bigger is sometimes right.** A larger change earns its place when the small one leaves a case broken, or when it widens something to cover cases that are real. Before asking for the smaller change, trace the failing case through it and confirm it holds, and say in the comment which case you checked.

An exact or near copy of existing code, where the existing code drops in, is an ask for a change. Anything less certain is a question, as Peers says.

## Tests for what the diff adds

Check this on every PR, and only inside the diff. Do not go looking for tests the rest of the codebase is missing. The standard is the Testing rules and the `writing-tests` skill plus the repo's own testing rules. This is a reading job: no test run, no coverage run and no mutation run is needed for it. A test is cheapest to write while the code is new, so the ask belongs in this PR and not in a later one.

- **A feature.** Owned logic the diff adds (a branch, a rule, a validator, a mapper, a derive) gets a test in the same PR, at the layer that can prove it. When it has none, ask for it and name the cases: the branch, the boundary, the error path.
- **A bug fix.** It gets a test that fails without the fix, or a corrected test when an existing one asserted the wrong thing. When it has neither, ask for it and give the input that reproduces the bug.
- **A defect you found.** The comment asks for the fix and for the test that would have caught it.
- **Logic a test cannot reach.** When owned logic sits inside a handler, a component or a script body, ask for it to come out into a pure function so a unit test can cover it: "could the date check come out into a pure function so the three cases get a test?"
- **The tests the diff touches.** Read every test the diff adds, changes or removes against the Testing rules and ask whether each earns its place. Does it test behavior this application owns, or the language, the framework or a mock's return value? Would it still pass with the branch it claims to cover deleted? Does another test in the file already catch the same bug? Which case of the new logic has no test? For a removed or loosened test, what covers that behavior now?
- **No owned logic, no ask.** Wiring, config, copy and passthrough get no test request, as the Testing rules say.

A missing test is anchored on the source line that lacks it. A test that does not earn its place gets one comment on its file, naming the tests and the reason.

## How many comments

Fewer than feels natural. Six comments on a six-line diff is noise.

- **Only comment on things that ask for a change.** A comment that says "this is correct, here's why" is not a review comment. Say it in chat instead. This alone cut one set from nine to six.
- No general comment praising the work. Good work gets said in chat, and the PR gets the asks.
- Never comment on a test file to describe what a test does. The test names carry that job. A test that does not earn its place is the one thing a test file gets a comment for, as Tests for what the diff adds says.
- One comment per real decision or defect. If two findings share a root cause, they are one comment.

## Comment format

Present findings as a numbered list **ordered by file, then line number**, not severity. Each entry:

**N.** `src/path/file.ts:123` - optional short context

```
the exact comment text to paste
```

Always wrap the pastable text in a fence, even a one-liner, so it copies clean. If the comment itself contains a fenced code snippet, use a four-backtick outer fence and say the outer fence is only for copying.

### Anchoring

- **One rule, one thread.** Two adjacent style rules that both need scoping are two comments on two lines, not one comment mentioning both.
- **A single function or call site gets that line.** A unit-test ask for a parser belongs on its declaration line, not on the PR as a general comment.
- **Feedback spanning several lines or values is file-level**, anchored as `hosts.md` describes for the host. A token-migration table covering five values across one stylesheet is file-level.
- Anchor on the line that owns the behavior (the call or consumption site, the renderer beside the siblings it should match), not a related type or declaration. Expect placement to be challenged.

### Numbering

Numbers are the shared vocabulary of the loop ("show me proof of 1", "we are working on 2-end now"). **No sub-letters.** When the set changes, renumber flat over what is left: the ask is "the number on only what's left". Numbers already pasted on the host are frozen and never reused.

End the package with the reviewed commit: `git rev-parse origin/pr/<n>` at review time.

## Comment craft

This is where the loop burns time. Get it right on the first pass. Every comment also follows the Writing style rules.

- **Length.** The ask plus only the evidence that makes it land. Proofs, computed-value dumps, method essays and pre-empted counterarguments get cut, because the author can ask. A ten-line comment about restoring a deleted build plugin became: *"any objection to bringing this back since you fixed the version? this is what puts lint output in the terminal."* The deleted line is right there in the diff and does not need quoting back.
- **Backtick every identifier, file name and line reference.** Line references use the colon form: `:150` for another line in the same file, `portal.ts:222` for another file. Never "line 150".
- **State the fix when nobody would have intended the outcome.** "Is the white label intentional?" is theatre, because of course it isn't. Write ``i think this should be scoped to `.dark-theme` `` and give the one fact that proves it. Keep "was this intentional?" for choices a reasonable person could have made on purpose.
- **Name subjectivity inside the comment.** When it is a preference, say "subjective either way." Do not dress a preference as a defect, and do not silently drop it either. Raise it and label it.
- **No jargon, ever.** If a phrase needs translating, cut it, don't reword it. "A seam for real validation later" failed. "so someone can pass a stricter check later without editing this function" passes.
- **Neutral words for tradeoffs.** A change that removes two call-site guards and adds one cast is "traded for", not "costs". "Costs" argues one side.
- **Give the values, don't send anyone looking.** When suggesting replacements, include a small table with the current value, the target, and what it resolves to in each theme.
- **Complete sentences.** A fragment-stuffed comment reads as "caveman".

## Working from dictated drafts

Comments and fragments get handed over mid-loop.

- **Do not rewrite the wording.** A dictated sentence ships as written. Reverting it to your own phrasing is the fastest way to waste a round.
- **Placeholders are yours to fill.** `{file-path-from-repo-root}`, `{whatever}` and `{this ticket}` are slots. Substitute the real path, name or ticket key (find the ticket with `git log -S"<symbol>"`), and never paste the placeholder back.
- Given a template ("this seems to overlap with {X} from {ticket}. do you think we should consolidate to {Y}?"), fill it and stop. Don't expand it.
- On "make it better", add the one clause that closes the obvious counterargument. Don't hand back what was typed.
- Every edit made to a comment is deliberate. Carry it into every later regeneration and into the other comments.

## Reviewing the reviewer's own PR

When the PR belongs to the person reviewing it and the decisions were made by an agent, the comments surface those decisions for the team rather than critique someone else. Attribute the decision:

```
{context, in their voice}
{what was tried, and why the alternative does or doesn't work}

claude suggested this:

> {claude explaining its own reasoning, in its own register}

{the real question}
```

A short form also works on other people's PRs when the catch came from analysis rather than from the reviewer: `claude catch:` followed by a blockquote of the finding, then a one-line take. Offer it for findings that rest on a long chain of tracing.

Address specific people by `@` name. When the call belongs to product or business users, ask the developers what they think those users want rather than addressing the users directly.

## Iterate

Expect many rounds before anything is pasted.

- **Re-fetch the PR comments before every regeneration** (`python3 $G comments <url>`). Comments get pasted along the way, and "check the pr again" is a standing request. Compare against the current set, then output only what is not yet posted. Also re-check the head commit for new pushes.
- When a finding is questioned, re-verify and show proof. Do not paraphrase the old answer. On "i'm still not buying it", the answer is a browser session, not a longer argument.
- A global style change regenerates ALL remaining comments with it applied. Substantive iteration on one finding outputs only that comment. Do not re-dump the set.
- When a refactor suggestion supersedes line comments, fold their principles into a "things to carry into the refactor" addendum rather than commenting on code about to be rewritten.
- Keep a short "not posted and why" list for the end: findings that died, and correct-as-is observations that never became comments.

## Follow-ups

- **"check the responses":** fetch the PR comments, summarize each author reply against the original comment, and say which need action. Draft or improve the replies in the same voice.
- **Re-review after updates:** the previously reviewed commit is the local `<TICKET>-review` branch head. Capture it with `git rev-parse <TICKET>-review` BEFORE re-fetching or fast-forwarding. Then re-fetch, diff the old head against the new one, and check each earlier comment: addressed, partially, or open.
