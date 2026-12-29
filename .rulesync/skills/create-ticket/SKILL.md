---
name: create-ticket
description: >-
  Write a ticket for the developer to review and file it as a GitHub issue in the
  repository that owns the work, once it is proven not already filed. Use for
  every GitHub issue an agent files, a bug met during other work included, when
  someone asks for a ticket, and on /create-ticket.
targets:
  - '*'
---
Write this as a ticket for the developer to review, with a concise Condition, Expected result, Otherwise, Specifics, Acceptance checks and Not filed before.

A ticket describes the problem, never its fix. Specifics say what was seen and where: the screen, the words on it, the file and line, the log line, the record's id. A problem seen on a screen carries its screenshots there, embedded with the `github-images` skill. The Expected result and the Acceptance checks say what a person sees or a system does once it works, not how it is built. Leave out any change to make, any function, field or setting to add, and any "should" about the code. The agent that takes the ticket finds the cause and chooses the fix.

## Prove it is not already filed

Every ticket starts here, and none is filed until this shows that no issue covers the problem.

1. Search the issues of the repository that owns the work, open and closed, at least three ways, plus any other repository the problem could live in:
   - the symptom in the words a person would use (`underline`),
   - the screen, component or file it shows in (`Orders`, `StoreChooser`),
   - the platform or system with the thing that goes wrong (`Android link`).

   `gh issue list -R <owner>/<repo> --state all --search "<words>" --limit 50` runs each one.
2. Open every hit that could be the same problem and read its body and comments, not only its title. The same problem is the same thing going wrong, however it was worded and wherever else it shows. "Bold text links have no underline on Android" and "underlined links lose their underline after a dark-mode switch" can be one bug filed twice.
3. When one matches, file nothing. Add what you saw to that issue as a comment: the screen, the steps, the evidence. Reopen a closed match that shows again, with the comment saying where.
4. When none matches, the ticket carries a **Not filed before** section: each search you ran, and each near hit with why it is a different problem.

## Write it

Before writing, trace the change end to end. Where it touches a live system, name every domain, job, table and record id it touches, and verify accounts and names against the live system, not the repository. A change with no live system, such as a rule or a document, skips that. Find what else shares the code or config, and add an acceptance check that it is unaffected. Leave out systems the work does not touch.

Settle every open decision with the requester first, so the ticket holds answers and no questions.

File the GitHub issue in the repository that owns the work, with no draft shown first, and give its link. Give it the type, labels and parent that repository's own rules ask for, in the call that files it: `gh api repos/<owner>/<repo>/issues -f title='<what>' -f type=Bug -F parent_issue_id=$(gh api repos/<owner>/<repo>/issues/<parent> --jq .id) -f body='<the ticket>' -f 'labels[]=<label>'`. Leave out what that repository does not use. File it with no assignee: an issue is assigned when work on it starts.
