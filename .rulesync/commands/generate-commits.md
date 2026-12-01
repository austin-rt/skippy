---
targets:
  - '*'
description: >-
  Analyse uncommitted changes and print a copy-paste list of minimal buildable
  commits, one code block each. Does not run them.
---
# generate-commits

Analyse all uncommitted changes with `git diff`, `git diff --cached` and `git status` and print a structured list of commits. Each add and commit pair goes in its own code block in the chat for copy and paste. Do not run them. Use `commit` to execute instead.

## Detect first

Follow the project's commit message convention and any tracker key format, found the same way `commit` finds them: `git log --oneline -20`, `CONTRIBUTING.md`, commit-msg hook or commitlint config, the branch name. If the project uses ticket keys, take the key from the branch name and append it in the project's format. If none can be confirmed, ask. If still unclear, omit it.

## Granularity

- Smallest logical unit that leaves the tree buildable.
- One file per commit by default, unless splitting would break the build.
- Dependent changes split into ordered commits, each building (for example, add the constant, then use it).
- Imports, trivial formatting and whitespace do not get their own commit. Join them to the change they belong to.
- All changes to one file go in one commit.
- Interdependent changes across files go together.
- Deleted files in a separate commit, last, if that does not break the build.
- Tests go with the implementation they cover when possible.

## Untracked files

- `git diff` does not show them. Read `git status`.
- Include ones other commits need to build or work (new source, config, migrations).
- Leave out personal notes, scratch files, local-only config, editor artifacts and debugging aids. Do not ask.
- If purpose is ambiguous, ask.

## Output format

One block per commit. Naming the files after `--` commits only them, whatever else is staged.

```bash
git add <file-path>
git commit -m "<single line message>" -- <file-path>
```

## Messages

Follow the project's convention. Where it has none, or the `conventional-commits` hook is on, each commit is a [Conventional Commit](https://www.conventionalcommits.org/en/v1.0.0/): `<type>(<scope>): <what>`, lowercase start, imperative mood ("feat: add feature", not "Added feature"), specific, one line, with the scopes the repository's `commitlint.config.ts` lists where it has one. No AI attribution trailer or line of any kind. Writing style: the Writing style rules. No em dashes, no semicolons.

## Examples

```bash
git add src/utils/constants.js
git commit -m "feat: add API_BASE_URL constant" -- src/utils/constants.js

git add src/services/api.js
git commit -m "refactor: use API_BASE_URL constant" -- src/services/api.js
```

```bash
git add src/components/Form.js src/components/Form.test.js
git commit -m "feat: add Form component with validation" -- src/components/Form.js src/components/Form.test.js
```

## Workflow

1. Analyse unstaged changes with `git diff`, staged ones with `git diff --cached`, and untracked files with `git status`.
2. Triage untracked files.
3. Group by file and find dependencies.
4. Order commits so none breaks the build.
5. Print one block per commit.
6. Check each commit leaves the project buildable.
