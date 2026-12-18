import { SyntaxKind } from 'ts-morph';
import { describe, expect, it } from 'vitest';
import {
  extractStaticString,
  extractStringArray,
  getObjectPropertyInitializer,
  newTsProject,
} from './featuremap-ast.js';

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

  it('extractStringArray は配列リテラルから静的文字列のみを抽出する', () => {
    const project = newTsProject();
    const sf = project.createSourceFile(
      'roles.ts',
      `
const dynamicRole = 'guest';
const roles = ['admin', \`accounting\`, dynamicRole, 123];
const notArray = 'admin';
`,
    );

    const varDecls = sf.getVariableDeclarations();
    expect(extractStringArray(varDecls[1]?.getInitializer())).toEqual(['admin', 'accounting']);
    expect(extractStringArray(varDecls[2]?.getInitializer())).toEqual([]);
    expect(extractStringArray(undefined)).toEqual([]);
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
});
