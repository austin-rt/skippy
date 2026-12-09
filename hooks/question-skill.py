#!/usr/bin/env python3
"""UserPromptSubmit hook: when the message asks a question, tells the model to load the answer-questions skill.
A skill's description alone did not get it loaded in a fresh session. Blocks nothing."""
import json, re, sys

# A "?" that ends a sentence, not one inside a URL's query string.
QUESTION_MARK = re.compile(r'\?(?=\s|$|["\')\]])')
# "do" and "have" are left out: a message starting with either is usually an instruction.
QUESTION_START = re.compile(
    r"(?:^|[.!?\n]\s*)(?:so\s+|and\s+|but\s+|or\s+)?(?:why|what|how|when|where|who|which|whose|is|are|was|were|does|did|"
    r"can't|cannot|couldn't|could|can we|should|shouldn't|would|wouldn't|isn't|aren't|doesn't|don't|didn't|"
    r"hasn't|haven't|has)\b",
    re.IGNORECASE)
CONTEXT = 'This message asks a question. Load the answer-questions skill before any other tool call.'


def asks(prompt):
    """True when the message holds a question."""
    if prompt.lstrip().startswith('/'):
        return False
    return bool(QUESTION_MARK.search(prompt) or QUESTION_START.search(prompt.strip()))


if __name__ == '__main__':
    try:
        if asks(json.load(sys.stdin).get('prompt', '')):
            print(json.dumps({'hookSpecificOutput': {'hookEventName': 'UserPromptSubmit', 'additionalContext': CONTEXT}}))
    except Exception:
        pass
    sys.exit(0)
