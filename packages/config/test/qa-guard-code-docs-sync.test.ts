import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const CLI_SOURCE_ROOT = join(REPOSITORY_ROOT, 'packages/cli/src');

const GUIDES: readonly string[] = [
  '.claude/skills/keel-qa/SKILL.md',
  '.claude/skills/keel-qa-loop/SKILL.md',
  '.claude/skills/keel-qa-loop/loop-templates.md',
];

const collectCalls = (node: ts.Node, callee: string): readonly ts.CallExpression[] => [
  ...(ts.isCallExpression(node) &&
  ts.isIdentifier(node.expression) &&
  node.expression.text === callee
    ? [node]
    : []),
  ...node.getChildren().flatMap((child) => collectCalls(child, callee)),
];

const readStringProperty = (
  argument: ts.Expression | undefined,
  name: string,
): string | undefined => {
  if (argument === undefined || !ts.isObjectLiteralExpression(argument)) {
    return undefined;
  }
  const property = argument.properties
    .filter(ts.isPropertyAssignment)
    .find((candidate) => ts.isIdentifier(candidate.name) && candidate.name.text === name);
  return property !== undefined && ts.isStringLiteral(property.initializer)
    ? property.initializer.text
    : undefined;
};

const readGuardCodes = (
  sourceText: string,
): { readonly codes: readonly string[]; readonly unreadable: readonly string[] } => {
  const sourceFile = ts.createSourceFile('source.ts', sourceText, ts.ScriptTarget.Latest, true);
  const failures = collectCalls(sourceFile, 'newQaFailure').map((call) => ({
    text: call.getText(sourceFile),
    category: readStringProperty(call.arguments[0], 'category'),
    code: readStringProperty(call.arguments[0], 'code'),
  }));
  const guardFailures = failures.filter(({ category }) => category === 'guard_violation');
  return {
    codes: guardFailures.flatMap(({ code }) => (code === undefined ? [] : [code])),
    unreadable: [
      ...failures.filter(({ category }) => category === undefined),
      ...guardFailures.filter(({ code }) => code === undefined),
    ].map(({ text }) => text),
  };
};

const findMissingCodes = (guide: string, codes: readonly string[]): readonly string[] => {
  const words = new Set(
    [...guide.matchAll(/`([^`\n]+)`/g)].flatMap(([, span = '']) => span.match(/\w+/g) ?? []),
  );
  return codes.filter((code) => !words.has(code));
};

const readCliGuardCodes = () => {
  const results = readdirSync(CLI_SOURCE_ROOT, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.ts') && !path.endsWith('.test.ts'))
    .map((path) => readFileSync(join(CLI_SOURCE_ROOT, path), 'utf8'))
    .filter((sourceText) => /guard_violation|QaFailureCategory/.test(sourceText))
    .map(readGuardCodes);
  return {
    codes: [...new Set(results.flatMap(({ codes }) => codes))].toSorted(),
    unreadable: results.flatMap(({ unreadable }) => unreadable),
  };
};

describe('ガードのエラーコードと QA の手順書の同期', () => {
  const { codes, unreadable } = readCliGuardCodes();

  it('guard_violation のコードを、すべて文字列リテラルとして読み取れる', () => {
    expect(unreadable).toEqual([]);
    expect(codes).toContain('tracked_link_or_submodule');
    expect(codes).toContain('project_not_at_git_root');
    expect(codes).toContain('post_run_guard_failed');
  });

  it.each(GUIDES)('%s に、guard_violation のすべてのコードの扱いがある', (path) => {
    const missing = findMissingCodes(readFileSync(join(REPOSITORY_ROOT, path), 'utf8'), codes);

    expect(
      missing,
      `${path} に guard_violation のコード ${missing.join(', ')} の扱いがありません。終了コード 6 の分岐に足してください`,
    ).toEqual([]);
  });
});

describe('readGuardCodes', () => {
  it('guard_violation のコードだけを取り出す', () => {
    expect(
      readGuardCodes(`
        newQaFailure({ category: 'guard_violation', code: 'a_code', phase: 'GUARD' });
        newQaFailure({ category: 'infra_error', code, phase: 'LIST' });
      `),
    ).toEqual({ codes: ['a_code'], unreadable: [] });
  });

  it.each([
    "newQaFailure({ category: 'guard_violation', code })",
    "newQaFailure({ category: 'guard_violation', code: isLink ? 'a' : 'b' })",
    "newQaFailure({ category, code: 'a_code' })",
    'newQaFailure({ ...params })',
    'newQaFailure(params)',
  ])('%s のように文字列リテラルで読めない呼び出しは、見落とさずに挙げる', (call) => {
    expect(readGuardCodes(call)).toEqual({ codes: [], unreadable: [call] });
  });
});

describe('findMissingCodes', () => {
  it('バッククォートの中に語として出ないコードを返す', () => {
    const guide = '`a_code`・`error.code === "b_code"`・c_code・`d_code_extra`・`x` e_code `y`\n';

    expect(findMissingCodes(guide, ['a_code', 'b_code', 'c_code', 'd_code', 'e_code'])).toEqual([
      'c_code',
      'd_code',
      'e_code',
    ]);
  });
});
