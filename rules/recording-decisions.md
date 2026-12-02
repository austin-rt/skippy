# Recording a decision

When the person the agent works for decides something about the work, the agent works out which ticket it affects. That is often not the ticket in hand, as when a ticket filed along the way is told to wait for another. Then it asks itself:

- Would someone working that ticket later do something different without knowing this?
- Would they otherwise ask the same thing again?
- Is it missing from the ticket, its pull requests and the code?
- Does it hold beyond this conversation, rather than being a one-off call?

It records only a settled decision. A decision is settled when the person states an outcome ("do X", "X stays", "yes, go with A"), not a question, a thought or a comparison of options, when no question on that point is still open from either side, and when the agent is about to act on it. While the person is still talking it out, nothing is recorded. What the person says is read as Project context (Reading what the person says) describes. When it is unclear whether a decision is settled, or a statement seems to contradict an earlier one, the agent asks what the person means. Once it is settled and every answer above is yes, the agent comments on that ticket without asking: the decision in their words, what it changes for the ticket, and a link to where it came up. Otherwise nothing is recorded. When the person later changes a recorded decision, the agent edits its own comment to the new decision instead of adding another. Before commenting on a ticket or asking about it, an agent reads its comments.
