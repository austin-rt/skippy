import comments from '@eslint-community/eslint-plugin-eslint-comments/configs';
import promisePlugin from 'eslint-plugin-promise';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/node_modules/', '**/coverage/', '.rulesync/', 'local-plugins/', 'eslint.config.ts'] },
  {
    files: ['**/*.ts'],
    extends: [...tseslint.configs.strictTypeChecked, ...tseslint.configs.stylisticTypeChecked, comments.recommended,
      promisePlugin.configs['flat/recommended']],
    languageOptions: {
      globals: { ...globals.node },
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      // No casts: a value gets a declared type and the compiler checks it meets the contract.
      '@typescript-eslint/consistent-type-assertions': ['error', { assertionStyle: 'never' }],
      '@typescript-eslint/no-non-null-assertion': 'error',
      // No silencing: not a line, not a file.
      '@typescript-eslint/ban-ts-comment': ['error', { 'ts-expect-error': true, 'ts-ignore': true, 'ts-nocheck': true, 'ts-check': false }],
      '@eslint-community/eslint-comments/no-use': ['error', { allow: [] }],
      '@eslint-community/eslint-comments/no-unused-disable': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', ignoreRestSiblings: true }],
      '@typescript-eslint/no-explicit-any': 'error',
      'no-var': 'error',
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      curly: ['error', 'multi-line'],
      'default-case': 'error',
      'no-proto': 'error',
      'no-extend-native': 'error',
      'no-with': 'error',
      'promise/prefer-await-to-then': 'error',
      'promise/prefer-await-to-callbacks': 'error',
      'no-restricted-syntax': ['error',
        { selector: 'TSAsExpression', message: 'No "as": declare the value with a named type after a colon' },
        { selector: 'TSTypeAssertion', message: 'No angle-bracket assertions: declare the value with a named type after a colon' },
        { selector: ':not(TSTypeAliasDeclaration) > TSTypeLiteral', message: 'No inline object types: name it as an interface or a type alias' },
        { selector: 'Identifier[name="arguments"]', message: 'Do not name a local variable or parameter "arguments"' },
        { selector: 'TSEnumDeclaration[const=true]', message: 'Do not use const enum; prefer regular enum' }],
    },
  },
);
