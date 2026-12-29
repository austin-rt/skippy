---
name: root-cause
description: Chase a failure to its true root before fixing anything, then fix the root and unwind the symptom fixes. Use for any failure, delay, wrong behaviour or repeated waste, and whenever the user asks "what's the root", "what's the root of this issue", "why did this happen", "5 whys", "find the root cause", "fix the root", "/root-cause", or rejects a fix as treating a symptom.
targets:
  - '*'
---
Version 2026-12-24.

The first mechanism found is almost never the root. Patching it fixes one path and leaves the failure free to come back another way. This skill keeps asking until the answer stops changing, then fixes what it finds.

## Steps

1. **State what was lost, before any mechanism.** Time, money, or a flow a person could not finish, in the words of the person who lost it: "the team made no progress for 7 hours", not "a lock was held for 7 hours". The chain starts here. A chain that starts at a mechanism only ever explains that mechanism.
2. **Change nothing while the chain is open.** No patch, no config change, no message to another session. A fix made mid-chain lands on a symptom and has to be unwound later.
3. **Ask "what's the root of this issue?" of the last answer, and answer it.** Each answer cites evidence: a file and line, a log line, a transcript entry, a run, a command's output. Read the evidence fresh. A claim from a summary, a relayed report or memory is checked before it goes in the chain. An answer with no evidence is labelled a guess, and is checked before the next question. Judge each source, and test each cause against a baseline, as the Research rules say.
4. **Repeat until the answer stops changing.** When asking again only repeats the last answer, or only gives history no change can remove, the last answer that a change can remove is the root.
5. **Check the chain for these traps before calling it done:**
   - The answer names a mechanism (a script, a lock, a timeout) when what was lost is people or sessions not acting. Ask who should have acted and why they did not.
   - An agent behaved wrongly. "The agent made a mistake" is not a root. Find the text it was told (a rule, a skill, an agent file, a hook message, a prompt) that produced the behaviour. That text is usually the root, and the fix rewords or removes it.
   - The answer blames something that never happened. Prove it happened from the record, not from the report of it.
   - The answer moves to a different failure from the one in step 1. Go back to step 1's failure.
6. **When the user corrects an answer, restart from the step they corrected,** with their correction as the new answer to check. Do not defend the old chain or start fixing.
7. **Fix the root.** Change what the last answer names, with a test or check that would fail without the fix where one can exist.
8. **When two fixes for the same failure have not held, question what both assumed before trying a third.** Before you change anything, and even when the cause already looks clear, write the assumption as one sentence. Name something you could observe that would come out differently if it were false, and go and observe it, with the sentence as a comment at the top of the command that does. If the sentence is false, go back to the first step of the chain that relied on it. If it holds, say what you saw, then go on with the chain.
9. **Unwind the symptom fixes.** List every fix made earlier for this failure, and remove each one the root fix makes unnecessary. Keep one only when it fixes a separate defect, and name it as kept and why.
10. **Report.** The chain, one line per step with its evidence, the root, the root fix, what was unwound, and what was kept.
