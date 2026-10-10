# Clean code

- Names say what a thing is or does, in the words the business uses. A number or string with meaning gets a name.
- One function, one job. If describing it needs "and", it is two.
- Match the code around it: its style, idiom, error handling and comment density.
- Logic lives in one place. Two copies that must change together are one function. Two blocks that merely look alike are not.
- Errors surface. No empty catch, no swallowed exception, no default that hides a missing value.
- Dead code is deleted, not commented out. Git keeps the history.
