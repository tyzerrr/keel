import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const readTopLevelConstInitializer = (sourceText: string, name: string): string | undefined => {
  const sourceFile = ts.createSourceFile('source.ts', sourceText, ts.ScriptTarget.Latest, true);
  const printer = ts.createPrinter({ removeComments: true });
  const declaration = sourceFile.statements
    .filter(ts.isVariableStatement)
    .flatMap((statement) => [...statement.declarationList.declarations])
    .find(
      (candidate) =>
        ts.isIdentifier(candidate.name) &&
        candidate.name.text === name &&
        candidate.initializer !== undefined,
    );
  return declaration?.initializer === undefined
    ? undefined
    : printer.printNode(ts.EmitHint.Expression, declaration.initializer, sourceFile);
};

const readDefinitionFromRepo = (relativePath: string, name: string): string | undefined =>
  readTopLevelConstInitializer(readFileSync(resolve(REPOSITORY_ROOT, relativePath), 'utf8'), name);

const SYNCED_QA_GRAMMAR_CONSTANTS: readonly (readonly [
  name: string,
  cliPath: string,
  lintPath: string,
])[] = [
  [
    'QA_ASSUMPTION_ID_SOURCE',
    'packages/cli/src/qa.type.ts',
    'packages/eslint-plugin/src/e2e-spec.ts',
  ],
  [
    'QA_ASSUMPTION_ID_PATTERN',
    'packages/cli/src/qa.type.ts',
    'packages/eslint-plugin/src/e2e-spec.ts',
  ],
  [
    'QA_TITLE_PATTERN',
    'packages/cli/src/qa-guard.ts',
    'packages/eslint-plugin/src/rules/static-qa-test-title.ts',
  ],
  [
    'SPEC_ORACLE_PATTERN',
    'packages/cli/src/qa-guard.ts',
    'packages/eslint-plugin/src/rules/static-qa-test-title.ts',
  ],
  [
    'B2B_ORACLE_PATTERN',
    'packages/cli/src/qa-guard.ts',
    'packages/eslint-plugin/src/rules/static-qa-test-title.ts',
  ],
  [
    'PENDING_IN_TITLE_CANDIDATE_PATTERN',
    'packages/cli/src/qa-guard.ts',
    'packages/eslint-plugin/src/rules/static-qa-test-title.ts',
  ],
  [
    'PENDING_CHUNK_BODY_PATTERN',
    'packages/cli/src/qa-guard.ts',
    'packages/eslint-plugin/src/rules/static-qa-test-title.ts',
  ],
  [
    'ZERO_WIDTH_PATTERN',
    'packages/cli/src/qa-guard.ts',
    'packages/eslint-plugin/src/rules/static-qa-test-title.ts',
  ],
  [
    'PENDING_LOOKALIKE_PATTERN',
    'packages/cli/src/qa-guard.ts',
    'packages/eslint-plugin/src/rules/static-qa-test-title.ts',
  ],
  [
    'PENDING_MARKER_IN_QUOTE_PATTERN',
    'packages/cli/src/qa-guard.ts',
    'packages/eslint-plugin/src/rules/static-qa-test-title.ts',
  ],
  [
    'PENDING_PREFIX_PATTERN',
    'packages/cli/src/qa-guard.ts',
    'packages/eslint-plugin/src/rules/static-qa-test-title.ts',
  ],
  [
    'PENDING_CHUNK_OR_BARE_ID_PATTERN',
    'packages/cli/src/qa-guard.ts',
    'packages/eslint-plugin/src/rules/static-qa-test-title.ts',
  ],
  [
    'findBareIdAfterPending',
    'packages/cli/src/qa-guard.ts',
    'packages/eslint-plugin/src/rules/static-qa-test-title.ts',
  ],
];

describe('QA タイトル・前提 ID 文法の CLI と Lint の同期', () => {
  it.each(SYNCED_QA_GRAMMAR_CONSTANTS)(
    '%s は CLI (%s) と Lint (%s) で一致する',
    (name, cliPath, lintPath) => {
      const cliDefinition = readDefinitionFromRepo(cliPath, name);
      const lintDefinition = readDefinitionFromRepo(lintPath, name);

      expect(cliDefinition).toBeDefined();
      expect(lintDefinition).toBeDefined();
      expect(lintDefinition).toBe(cliDefinition);
    },
  );
});

describe('readTopLevelConstInitializer', () => {
  it('単一行・複数行の定数定義を同じ表現として取り出し、未定義なら undefined を返す', () => {
    const singleLine = "export const QA_ASSUMPTION_ID_SOURCE = '(?:[A-Z][A-Z0-9]*-)?A\\\\d+';";
    const multiLine = "const QA_ASSUMPTION_ID_SOURCE =\n  '(?:[A-Z][A-Z0-9]*-)?A\\\\d+';";
    const drifted = "export const QA_ASSUMPTION_ID_SOURCE = 'A\\\\d+';";

    expect(readTopLevelConstInitializer(multiLine, 'QA_ASSUMPTION_ID_SOURCE')).toBe(
      readTopLevelConstInitializer(singleLine, 'QA_ASSUMPTION_ID_SOURCE'),
    );
    expect(readTopLevelConstInitializer(drifted, 'QA_ASSUMPTION_ID_SOURCE')).not.toBe(
      readTopLevelConstInitializer(singleLine, 'QA_ASSUMPTION_ID_SOURCE'),
    );
    expect(readTopLevelConstInitializer(singleLine, 'MISSING_CONST')).toBeUndefined();
  });
});
