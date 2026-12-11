---
name: generated-messages
description: Write any message the user will send to another person, in their voice, as one markdown block quote. Use whenever the user asks to generate, write, draft, word, or sum something up for someone to read, in any phrasing, including an email, a direct message, a pull request or inline code comment, a comment on a ticket, a reply or response, a question to ask a teammate, a blurb, a note, a one-liner, a description, or an explanation for the BE, FE, or QA team. Also triggers on "so i can paste this", "so i can send it to", "explain it in a dm", "how do i ask", and "in a block quote".
---

Produce the message the user asked for, ready to paste, and nothing else.

The recipient is not your concern. The content is the whole point, so start on the first real fact and let the user handle who it goes to and how it opens.

## Scope

This covers short messages another person reads. Writing a ticket or a bug report is deliberately out of scope, those carry their own structure. So is anything written for an agent to consume, and so are commit messages, PR descriptions, and test handoff docs, which have their own commands.

## Questions

Find the answer yourself. Read the code, the diff, the callers, the branch, the ticket, and the conversation so far. Almost everything needed to write the message is already discoverable, and looking is faster than asking.

Ask only when the answer cannot be found and the message would be wrong without it, such as which of two people it is going to, or a decision only the user has made. Ask before generating, not after, and ask once, plainly, then write the message when it is answered.

Never ask to confirm something already verifiable, never ask which phrasing is preferred, and never ask whether the finished message is right. A question asked for the sake of asking costs more than a wrong guess that can be corrected.

## Output contract

One markdown block quote, never a fenced codeblock. Every line of the message starts with `> `, a code snippet's lines included. Nothing before it, nothing after it. No preamble, no explanation of choices, no offer to revise.

## Formatting inside the quote

- Plain prose in complete sentences. No headers, bullets, bold, numbering, or blank-line sections.
- Backticks only on things the reader would grep: `FileName.ts:42`, `methodName`, `variableName`, `column_name`, `ClassName`, endpoint paths. The quote renders them as code, and so does any destination that reads markdown.
- No backticks on ordinary nouns, feature names, or UI labels. "the orders list" stays bare.
- Code snippets only when a sentence cannot carry the meaning. Brevity beats completeness.
- No em dashes, no semicolons, no parentheses. Use a comma or a second sentence.
- Lowercase `i`. Say "i think we should" rather than "i'd".
- Present tense. Describe what the code does and what the change does, never what it did. "computes the total but never applies the discount, so i point the summary at `discountedTotal`".
- Every citation is an inline markdown link on the citation itself, to the tracker or host the project uses: `[PROJ-123](<ticket url>)`, `[#482](<pull request url>)`, advisories, specs and schemas to their page or file. Never a bare key, never a raw URL, never a list of sources at the end, unless the destination cannot render markdown links, then the bare key with the URL beside it.

## Voice

The user's voice, not yours. Clear and direct, and as few sentences as the message allows.

Kind and level. Describe the mechanism, never judge the person or the code. No "broken", "wrong", "sloppy", "obviously", "just". No praise either, and no assigning blame for how something got this way. State what the code does and what happens because of it, and let the reader draw the conclusion.

Every fact researched before it is written. Read the code, confirm the value, check the callers. No hedging language standing in for verification, and nothing carried over from a commit message, a ticket, or an assumption.

Backticks quote exact values. Copy the identifier, path, line number, column, or literal exactly as it appears in the code, never a paraphrase or an approximation of it. If the exact value is not known, find it before writing the sentence or leave it out.

## Shape

Fewest complete sentences that do the job. Two is common, three is the ceiling unless the last one earns its place. The rules above hold for every message. The order below changes with what the message is for, so pick the structure that matches and stop at the sentence the reader needs.

- **Change summary.** Current behavior, the result of that behavior, the fix, then a fallout, tradeoff, or open question only when one genuinely exists.
- **Comment questioning a decision.** The question first, then the one fact that makes it worth asking, then the alternative if there is a real one.
- **Comment reporting a problem in a diff.** What the code does, what happens because of it, then what would need to change. No verdict on the author.
- **Ask or question to a teammate.** The ask, the least context needed to answer it, then what you need back and by when if it matters.
- **Reply to someone's claim.** What holds, what does not, then what changes as a result. Answer only the part that was actually wrong.

## Content rules

- Name the mechanism, not the symptom. "X never stamps Y" beats "the date was wrong".
- Say where precisely enough to open the file, and no further. One location, not a tour.
- Cut the ticket recap, the repro steps, the verification story, and the file inventory. The reader has the diff and the ticket.
- Only claims verified in the code. If it rests on a commit message or an assumption, leave it out.
- Fallout means what the reader would otherwise find late: another consumer of the same field, a behavior change beyond the reported bug, a pre-existing quirk the fix now leans on.
- Vary the wording every time. The order is fixed, the phrasing is not, so never reuse a previous message's sentence skeleton.

## Examples

A change summary for a backend dev.

> `OrderSummary.tsx:118` computes the total from the line items but never applies the stored discount, which causes the confirmation email to show a higher price than the checkout page, so i point the summary at the `discountedTotal` the API already returns. The invoice PDF reads that same field, so it now matches checkout too.

An inline comment questioning a decision.

> i remove this because `formatTotal` now applies the discount itself, but the cart badge still calls the old helper so the two can disagree while both are on screen. is this correct or should the badge switch to `formatTotal` here?
