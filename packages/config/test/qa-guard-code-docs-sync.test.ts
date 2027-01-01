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

const FILES_OF_CALLS_TYPED_WITHOUT_GUARD_VIOLATION: readonly string[] = ['qa-env.ts', 'qa-env.ts'];

const collectCalls = (node: ts.Node, callee: string): readonly ts.CallExpression[] => [
  ...(ts.isCallExpression(node) &&
  ts.isIdentifier(node.expression) &&
  node.expression.text === callee
    ? [node]
    : []),
  ...node.getChildren().flatMap((child) => collectCalls(child, callee)),
];

const isDirectUse = (node: ts.Identifier): boolean =>
  (ts.isCallExpression(node.parent) && node.parent.expression === node) ||
  (ts.isVariableDeclaration(node.parent) && node.parent.name === node) ||
  (ts.isImportSpecifier(node.parent) && node.parent.propertyName === undefined);

const collectIndirectUses = (node: ts.Node, callee: string): readonly string[] => [
  ...(ts.isIdentifier(node) && node.text === callee && !isDirectUse(node)
    ? [node.parent.getText()]
    : []),
  ...node.getChildren().flatMap((child) => collectIndirectUses(child, callee)),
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
      ...[
        ...failures.filter(({ category }) => category === undefined),
        ...guardFailures.filter(({ code }) => code === undefined),
      ].map(({ text }) => text),
      ...collectIndirectUses(sourceFile, 'newQaFailure'),
    ],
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
    .map((path) => ({
      path,
      ...readGuardCodes(readFileSync(join(CLI_SOURCE_ROOT, path), 'utf8')),
    }));
  return {
    codes: [...new Set(results.flatMap(({ codes }) => codes))].toSorted(),
    unreadable: results.flatMap(({ path, unreadable }) => unreadable.map(() => path)).toSorted(),
  };
};

describe('ガードのエラーコードと QA の手順書の同期', () => {
  const { codes, unreadable } = readCliGuardCodes();

  it('guard_violation のコードを、すべて文字列リテラルとして読み取れる', () => {
    expect(
      unreadable,
      "コードを読み取れない newQaFailure の使い方が増えています。guard_violation のコードは、newQaFailure({ category: 'guard_violation', code: '<文字列>' }) の形で直接書いてください",
    ).toEqual(FILES_OF_CALLS_TYPED_WITHOUT_GUARD_VIOLATION);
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

const readGuardReasons = (): ReadonlyMap<string, string> =>
  new Map(
    [
      ...readFileSync(join(CLI_SOURCE_ROOT, 'qa-guard.ts'), 'utf8').matchAll(
        /paths: ((?:frozen|added)\w+),\s+reason: `([^`]*)`/g,
      ),
    ].map(([, name = '', reason = '']) => [name, reason]),
  );

describe('ガードの文面と、手順書が分岐に使う句の同期', () => {
  const FROZEN_PHRASE = '凍結したコミット';
  const ADDED_PHRASE = '以降に';
  const ALIAS_PHRASE = '綴りだけが違う名前';
  const reasons = readGuardReasons();

  it.each([
    { name: 'frozenLinks', phrase: FROZEN_PHRASE, other: ADDED_PHRASE },
    { name: 'frozenSubmodules', phrase: FROZEN_PHRASE, other: ADDED_PHRASE },
    { name: 'addedLinks', phrase: ADDED_PHRASE, other: FROZEN_PHRASE },
    { name: 'addedSubmodules', phrase: ADDED_PHRASE, other: FROZEN_PHRASE },
    { name: 'frozenAliases', phrase: FROZEN_PHRASE, other: ADDED_PHRASE },
    { name: 'addedAliases', phrase: ADDED_PHRASE, other: FROZEN_PHRASE },
  ])('$name の文面に「$phrase」だけが出る', ({ name, phrase, other }) => {
    const reason = reasons.get(name);

    expect(
      reason,
      `手順書が分岐に使う「${phrase}」が、ガードの文面にありません。文面と手順書を一緒に直してください`,
    ).toContain(phrase);
    expect(reason).not.toContain(other);
  });

  it.each([
    '.claude/skills/keel-qa-loop/SKILL.md',
    '.claude/skills/keel-qa-loop/loop-templates.md',
  ])('%s が、2 つの句で分岐している', (path) => {
    const guide = readFileSync(join(REPOSITORY_ROOT, path), 'utf8');

    expect(guide).toContain(`「${FROZEN_PHRASE}」`);
    expect(guide).toContain(`「${ADDED_PHRASE}」`);
  });

  it.each(['frozenAliases', 'addedAliases'])(
    '%s の文面の「綴りだけが違う名前」で、3 つの手順書が分岐している',
    (name) => {
      expect(reasons.get(name)).toContain(ALIAS_PHRASE);
      GUIDES.forEach((path) => {
        expect(readFileSync(join(REPOSITORY_ROOT, path), 'utf8')).toContain(`「${ALIAS_PHRASE}」`);
      });
    },
  );
});

const readGuardSource = (): string => readFileSync(join(CLI_SOURCE_ROOT, 'qa-guard.ts'), 'utf8');

const readNameList = (source: string, name: string): readonly string[] =>
  [
    ...(
      source.match(new RegExp(`const ${name}: readonly string\\[\\] = \\[([^\\]]*)\\]`))?.[1] ?? ''
    ).matchAll(/'([^']+)'/g),
  ].map(([, path = '']) => path);

describe('ガードが守る設定の一覧と、ループ側の手順書の同期', () => {
  const source = readGuardSource();
  const names = [
    ...readNameList(source, 'PROTECTED_CONFIG_PATHS'),
    ...readNameList(source, 'ROOT_TSCONFIG_PATHS'),
  ];

  it('一覧をソースから読み取れる', () => {
    expect(names).toContain('pnpm-workspace.yaml');
    expect(names).toContain('tsconfig.base.json');
  });

  it.each([
    '.claude/skills/keel-qa-loop/SKILL.md',
    '.claude/skills/keel-qa-loop/loop-templates.md',
  ])('%s の、守る設定を挙げた箇所すべてに、同じ名前が並んでいる', (path) => {
    const lists = readFileSync(join(REPOSITORY_ROOT, path), 'utf8')
      .split('\n')
      .filter((line) => line.includes('`keel.config.json`') && line.includes('`.keel-sha`'));

    expect(lists.length).toBeGreaterThan(0);
    lists.forEach((line) => {
      const listed = line.replaceAll('`.pnpmfile.*`', '`.pnpmfile.cjs`・`.pnpmfile.mjs`');
      const missing = names.filter(
        (name) => !listed.includes(`\`${name}\``) && !listed.includes(`\`${name}/\``),
      );
      expect(missing, `守る設定の一覧に足りない名前があります: ${line.slice(0, 80)}`).toEqual([]);
    });
  });
});

describe('ガードの .git の文面と、手順書の同期', () => {
  const HIDDEN_PHRASE = '.git という名前のもの';

  it('ガードの文面に句があり、3 つの手順書が分岐している', () => {
    expect(readGuardSource().match(/HIDDEN_ENTRIES_REASON =\s+'([^']*)'/)?.[1]).toContain(
      HIDDEN_PHRASE,
    );
    GUIDES.forEach((path) => {
      expect(readFileSync(join(REPOSITORY_ROOT, path), 'utf8')).toContain(`「${HIDDEN_PHRASE}」`);
    });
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

describe('readGuardCodes (newQaFailure の間接的な使い方)', () => {
  it.each([
    { source: 'const fail = newQaFailure;', use: 'fail = newQaFailure' },
    {
      source: "guard.newQaFailure({ category: 'guard_violation', code: 'a_code' });",
      use: 'guard.newQaFailure',
    },
    {
      source: "import { newQaFailure as fail } from './qa-guard.ts';",
      use: 'newQaFailure as fail',
    },
  ])('$source は、見落とさずに挙げる', ({ source, use }) => {
    expect(readGuardCodes(source)).toEqual({ codes: [], unreadable: [use] });
  });

  it('宣言と、別名の無い import は挙げない', () => {
    expect(
      readGuardCodes(`
        import { newQaFailure } from './qa-guard.ts';
        export const newQaFailure = (params: Params): QaFailure => params;
      `),
    ).toEqual({ codes: [], unreadable: [] });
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
