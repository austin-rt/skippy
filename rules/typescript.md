# TypeScript

- Code is TypeScript, never JavaScript: source, tests, scripts, Lambdas, Workers, actions and tool configs. This holds where the code around it is JavaScript, and in a new repository.
- Node 22.18 and later runs a `.ts` file itself. Where a runtime loads only JavaScript (a Lambda handler, a GitHub action, a Worker, a CloudFront Function, a page's script, a script pasted into another system), the JavaScript is built from the TypeScript, with esbuild or the bundler the project already has.
- A repository with no TypeScript setup gets one before its first `.ts` file, and a new repository starts with one. Copy [api's `tsconfig.json`](https://github.com/acme/api/blob/develop/tsconfig.json) and [`eslint.config.js`](https://github.com/acme/api/blob/develop/eslint.config.js) for Node code, or [example.com's `eslint.config.js`](https://github.com/acme/example.com/blob/develop/eslint.config.js) for a front end, with `typescript` and `typescript-eslint` as pinned dev dependencies.
- The rules those files enforce hold in tests as much as in code:
  - No `as` and no angle-bracket assertions. A value is declared with a named type after a colon.
  - No non-null `!`.
  - No `@ts-` comments and no `eslint-disable` comments.
  - No inline object types. A shape is an interface or a type alias.
  - No `any` and no `const enum`.
  - Code Node runs directly uses only syntax Node can strip (`erasableSyntaxOnly`), and its imports name the `.ts` file.
- A rule the code fails is fixed in the code, never turned off.
