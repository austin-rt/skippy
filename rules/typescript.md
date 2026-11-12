# TypeScript

- Code is TypeScript, never JavaScript or Python: source, tests, scripts, Lambdas, Workers, actions and tool configs. This holds where the code around it is JavaScript or Python, and in a new repository.
- A job a native command already does (git, jq, the aws, gh and docker CLIs, a tool's own command) is that command, not a script. Python stays only where the runtime that runs it has nothing else, and there it has tests and coverage like any code.
- Node 22.18 and later runs a `.ts` file itself. Where a runtime loads only JavaScript (a Lambda handler, a GitHub action, a Worker, a CloudFront Function, a page's script, a script pasted into another system), the JavaScript is built from the TypeScript, with esbuild or the bundler the project already has.
- A repository with no TypeScript setup gets one before its first `.ts` file, and a new repository starts with one. Copy [api's](https://github.com/acme/api/tree/develop) `tsconfig.json` and ESLint config for Node code, or [example.com's](https://github.com/acme/example.com/tree/develop) ESLint config for a front end, as `eslint.config.ts`, with `typescript`, `typescript-eslint` and `jiti` (which ESLint loads a TypeScript config through) as dev dependencies.
- The rules those files enforce hold in tests as much as in code:
  - No `as` and no angle-bracket assertions. A value is declared with a named type after a colon.
  - No non-null `!`.
  - No `@ts-` comments and no `eslint-disable` comments.
  - No inline object types. A shape is an interface or a type alias.
  - No `any` and no `const enum`.
  - Code Node runs directly uses only syntax Node can strip (`erasableSyntaxOnly`), and its imports name the `.ts` file.
- A rule the code fails is fixed in the code, never turned off.
