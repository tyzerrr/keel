import tsParser from '@typescript-eslint/parser';
import { TSESLint } from '@typescript-eslint/utils';

export const inspectCode = (
  code: string,
  extension: 'ts' | 'tsx' = 'ts',
): Readonly<TSESLint.SourceCode> => {
  const linter = new TSESLint.Linter({ configType: 'flat', cwd: '/repo' });
  linter.verify(
    code,
    [
      {
        files: ['**/*.ts', '**/*.tsx'],
        languageOptions: {
          parser: tsParser,
          ecmaVersion: 2023,
          sourceType: 'module',
          parserOptions: { ecmaFeatures: { jsx: extension === 'tsx' } },
        },
      },
    ],
    { filename: `/repo/inspect.${extension}` },
  );
  return linter.getSourceCode();
};
