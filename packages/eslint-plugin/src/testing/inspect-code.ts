import tsParser from '@typescript-eslint/parser';
import { TSESLint } from '@typescript-eslint/utils';

export const inspectCode = (code: string): Readonly<TSESLint.SourceCode> => {
  const linter = new TSESLint.Linter({ configType: 'flat', cwd: '/repo' });
  linter.verify(
    code,
    [
      {
        files: ['**/*.ts'],
        languageOptions: { parser: tsParser, ecmaVersion: 2023, sourceType: 'module' },
      },
    ],
    { filename: '/repo/inspect.ts' },
  );
  return linter.getSourceCode();
};
