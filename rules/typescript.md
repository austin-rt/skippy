# TypeScript

- Code is TypeScript, never JavaScript or Python: source, tests, scripts, Lambdas, Workers, actions and tool configs. This holds where the code around it is JavaScript or Python, and in a new repository.
- A job a tool's own command already does is that command, not a script. Python stays only where the runtime that runs it has nothing else, and there it has tests and coverage like any code.
- Where a runtime loads only JavaScript (a Lambda handler, a GitHub action, a Worker, a page's script, a script pasted into another system), build the JavaScript from the TypeScript with the bundler the project already has.
- A repository with no TypeScript setup gets one before its first `.ts` file, with the type-check and lint config of the team's repository of the same kind, so the same rules hold. Tests are held to the same lint as code.
- Fix what the lint finds in the code, not in its config.
