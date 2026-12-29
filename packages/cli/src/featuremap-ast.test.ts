import { SyntaxKind } from 'ts-morph';
import { describe, expect, it } from 'vitest';
import {
  extractStaticString,
  extractStringArray,
  getObjectPropertyInitializer,
  newTsProject,
} from './featuremap-ast.ts';

describe('featuremap-ast ヘルパー', () => {
  it('extractStaticString は文字列リテラル・テンプレートリテラル・JSX 式から静的文字列を取り出す', () => {
    const project = newTsProject();
    const sf = project.createSourceFile(
      'sample.tsx',
      `
const a = 'hello';
const b = \`world\`;
const c = \`dynamic \${a}\`;
const d = 42;
const el = <Button testId={"btn.save"} label="保存" />;
`,
    );

    const varDecls = sf.getVariableDeclarations();
    expect(extractStaticString(varDecls[0]?.getInitializer())).toBe('hello');
    expect(extractStaticString(varDecls[1]?.getInitializer())).toBe('world');
    expect(extractStaticString(varDecls[2]?.getInitializer())).toBeNull();
    expect(extractStaticString(varDecls[3]?.getInitializer())).toBeNull();
    expect(extractStaticString(undefined)).toBeNull();

    const attrs = sf.getDescendantsOfKind(SyntaxKind.JsxAttribute);
    expect(extractStaticString(attrs[0]?.getInitializer())).toBe('btn.save');
    expect(extractStaticString(attrs[1]?.getInitializer())).toBe('保存');
  });

  it('extractStringArray は全要素が静的文字列の配列リテラルから文字列配列を抽出する', () => {
    const project = newTsProject();
    const sf = project.createSourceFile(
      'roles.ts',
      `
const roles = ['admin', \`accounting\`];
const satisfied = ['admin', 'accounting'] satisfies readonly string[];
const parenthesized = (['admin']);
const empty = [];
const constant = ['admin', 'viewer'] as const;
const constantSatisfied = (['admin'] as const) satisfies readonly string[];
`,
    );

    const varDecls = sf.getVariableDeclarations();
    expect(extractStringArray(varDecls[0]?.getInitializer())).toEqual(['admin', 'accounting']);
    expect(extractStringArray(varDecls[1]?.getInitializer())).toEqual(['admin', 'accounting']);
    expect(extractStringArray(varDecls[2]?.getInitializer())).toEqual(['admin']);
    expect(extractStringArray(varDecls[3]?.getInitializer())).toEqual([]);
    expect(extractStringArray(varDecls[4]?.getInitializer())).toEqual(['admin', 'viewer']);
    expect(extractStringArray(varDecls[5]?.getInitializer())).toEqual(['admin']);
  });

  it('extractStringArray は静的に解析できない要素や非配列式を含む場合に null を返す', () => {
    const project = newTsProject();
    const sf = project.createSourceFile(
      'dynamic-roles.ts',
      `
const dynamicRole = 'guest';
const extra = ['guest'];
const ADMIN_ROLES = ['admin'];
const withIdentifier = ['admin', dynamicRole];
const withSpread = ['admin', ...extra];
const withNumber = ['admin', 123];
const notArrayIdentifier = ADMIN_ROLES;
const notArrayString = 'admin';
const widened = ['admin'] as string[];
`,
    );

    const varDecls = sf.getVariableDeclarations();
    expect(extractStringArray(varDecls[3]?.getInitializer())).toBeNull();
    expect(extractStringArray(varDecls[4]?.getInitializer())).toBeNull();
    expect(extractStringArray(varDecls[5]?.getInitializer())).toBeNull();
    expect(extractStringArray(varDecls[6]?.getInitializer())).toBeNull();
    expect(extractStringArray(varDecls[7]?.getInitializer())).toBeNull();
    expect(extractStringArray(varDecls[8]?.getInitializer())).toBeNull();
    expect(extractStringArray(undefined)).toBeNull();
  });

  it('getObjectPropertyInitializer はオブジェクトリテラルの指定プロパティ初期化子を返す', () => {
    const project = newTsProject();
    const sf = project.createSourceFile(
      'obj.ts',
      `
const title = '請求書一覧';
const cfg = { featureId: 'invoice.list', title };
`,
    );

    const obj = sf.getFirstDescendantByKindOrThrow(SyntaxKind.ObjectLiteralExpression);
    expect(extractStaticString(getObjectPropertyInitializer(obj, 'featureId'))).toBe(
      'invoice.list',
    );
    expect(getObjectPropertyInitializer(obj, 'title')).toBeUndefined();
    expect(getObjectPropertyInitializer(obj, 'missing')).toBeUndefined();
  });

  it('getObjectPropertyInitializer はクォート付きキーを解決し satisfies 式と括弧を剥がした初期化子を返す', () => {
    const project = newTsProject();
    const sf = project.createSourceFile(
      'quoted.ts',
      `
const cfg = {
  'featureId': 'invoice.list',
  "seedScenario": ('default'),
  nested: { title: '一覧' } satisfies Record<string, string>,
};
`,
    );

    const obj = sf.getFirstDescendantByKindOrThrow(SyntaxKind.ObjectLiteralExpression);
    expect(extractStaticString(getObjectPropertyInitializer(obj, 'featureId'))).toBe(
      'invoice.list',
    );
    expect(extractStaticString(getObjectPropertyInitializer(obj, 'seedScenario'))).toBe('default');
    const nested = getObjectPropertyInitializer(obj, 'nested');
    expect(nested?.getKind()).toBe(SyntaxKind.ObjectLiteralExpression);
  });

  it('getObjectPropertyInitializer は重複キーがある場合に後勝ちの初期化子を返す', () => {
    const project = newTsProject();
    const sf = project.createSourceFile(
      'dup.ts',
      `
const dynamicId = buildId();
const cfg = {
  featureId: 'invoice.list',
  featureId: dynamicId,
};
`,
    );

    const obj = sf.getFirstDescendantByKindOrThrow(SyntaxKind.ObjectLiteralExpression);
    expect(extractStaticString(getObjectPropertyInitializer(obj, 'featureId'))).toBeNull();
  });
});
