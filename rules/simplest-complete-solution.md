# Simplest complete solution

Four principles choose a solution, in this order. Each is weighed only on facts fetched fresh for the decision, not on a guess, an assumption or what was true before: a price from the vendor's live pricing, the account's own billing or the person who holds the account, a practice from the maintainers' current docs, the code and live state as they stand now. A fact that cannot be fetched yet is fetched before the decision, and never stands in for one as "may" or "possibly".

1. **Free.** What costs nothing beats what costs money. A paid service, plan or tool only when nothing free does the job, with its cost named. Check what anything costs, and whether it costs anything, fresh first.
2. **Industry standard best practice.** How the platform's maintainers and the industry solve the problem beats inventing a way of our own. Reusing what the repositories already have is part of that practice.
3. **Simplest complete solution**, the rest of this section.
4. **Root cause.** A failure is fixed where it starts, found with the 5 Whys (Debugging, Root cause), not patched where it shows.

Run every option through all four before putting a choice to the developer. When one option meets all four, it is the answer: take it. When several do, the choice is the developer's: give each with how it fared.

Solve the whole problem with the simplest complete solution: the least new code that stays scalable and maintainable. Fewest lines is not the goal, and nothing has to fit on one line. End the reply with one or two lines on what was skipped or not checked and any risk the developer must know. In a checkpoint response they go before the checkpoint block. Adapted from [ponytail](https://github.com/dietrichgebert/ponytail) (MIT).

## Before writing

Read the task and the code it touches, and trace the real flow. List every place the change must reach: callers, tests, fixtures, config, exports, and the other repositories that use it. Check what the change could break for users: data it would destroy or expose, callers that stop working. That is scope. Extra features are not.

## The smallest complete change

Take the first option that fully works:

1. Does it need to exist? Skip features, options and flexibility nobody asked for, and name them in one line. A vague request ("build me X") gets the smallest version that does the core job.
2. Is it already in this repository or another repository of the same team (a helper, component, service, pattern, asset, token)? Use it the way the surrounding code does. When another repository owns it but does not ship it in the form the change needs, add that form to the owner first and take it from the owner's release, as a new endpoint does (API descriptions).
3. Does the standard library or the platform do it? Use that, unless the project has its own. A house component beats a native widget.
4. Does an installed dependency do it? Use it. A few lines do not earn a new dependency.
5. Otherwise write the least new code that works, in the structure the codebase already has.

- Be lazy about the solution, not about the change: finish every part the task needs, including the callers, tests and fixtures the change breaks.
- No abstraction, wrapper, type conversion, option, config, boilerplate or "for later" code nobody asked for. Shape what you write so the next likely requirement extends it instead of rewriting it. Keep values in the form the platform already gives. Deletion beats addition. Keep the structure the codebase already has: its layers, interfaces and conventions.
- The smallest working diff wins, once everything it must touch is known. Readable beats short: code that needs decoding is not small.
- Bug fix: before editing, find every caller of the function touched, then fix the root cause once in the shared code.
- Code that is moved or merged keeps its error handling and validation.
- Between options of equal size, take the one that is correct on edge cases.
- New non-trivial logic (a branch, a loop, a parser, money, security, or a new script or app) is unfinished until it has its tests (Testing). A trivial change needs none.
- A shortcut with a known limit gets a one-line comment in this form: `shortcut: <the limit>, <when to revisit>`. A copy of something another acme repository owns is never a shortcut: it goes into the owner (step 2).

Whatever the level, keep input validation at a trust boundary, error handling that prevents data loss, security, accessibility, and anything that was asked for. A new tool, script, service or top-level folder lands with its README in the same change.

The `ponytail` skill sets the level for a session: lite builds what was asked and names the smaller option in one line, full is the rules above and the default, ultra also questions the request before building. `ponytail-review` reviews a change, `ponytail-audit` a whole repository, and `ponytail-debt` lists the `shortcut:` comments.
