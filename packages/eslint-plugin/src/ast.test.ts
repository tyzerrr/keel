import { parse } from '@typescript-eslint/parser';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { describe, expect, it } from 'vitest';
import {
  findEnclosingFunction,
  findObjectProperty,
  isDeclarationName,
  isFunctionValue,
  isTypeFile,
  normalizeFilename,
  readCalleeName,
  readImportedName,
  readMemberPropertyName,
  readPatternBindingName,
  readPropertyKeyName,
  readStaticString,
} from './ast.ts';
import { inspectCode } from './testing/inspect-code.ts';

const parseExpression = (code: string): TSESTree.Expression => {
  const program = parse(`(${code});`, {
    ecmaVersion: 2023,
    sourceType: 'module',
    ecmaFeatures: { jsx: true },
  });
  const statement = program.body[0];
  if (statement?.type !== AST_NODE_TYPES.ExpressionStatement) {
    throw new Error('前提条件: 式文としてパースできるはず');
  }
  return statement.expression;
};

describe('normalizeFilename', () => {
  it('バックスラッシュをスラッシュへ正規化する', () => {
    expect(normalizeFilename('C:\\repo\\apps\\api\\src\\index.ts')).toBe(
      'C:/repo/apps/api/src/index.ts',
    );
  });

  it('スラッシュのみのパスはそのまま返す', () => {
    expect(normalizeFilename('/repo/apps/api/src/index.ts')).toBe('/repo/apps/api/src/index.ts');
  });
});

describe('readStaticString', () => {
  it('文字列リテラルから値を取得できる', () => {
    expect(readStaticString(parseExpression("'invoice.save'"))).toBe('invoice.save');
  });

  it('式を持たないテンプレートリテラルから値を取得できる', () => {
    expect(readStaticString(parseExpression('`invoice.save`'))).toBe('invoice.save');
  });

  it('埋め込み式を持つテンプレートリテラルは null を返す', () => {
    expect(readStaticString(parseExpression('`invoice.${id}`'))).toBeNull();
  });

  it('数値リテラルや識別子は null を返す', () => {
    expect(readStaticString(parseExpression('42'))).toBeNull();
    expect(readStaticString(parseExpression('dynamicId'))).toBeNull();
  });

  it('JSXExpressionContainer に包まれた静的文字列を取得できる', () => {
    const jsx = parseExpression('<Button testId={"invoice.save"} />');
    if (jsx.type !== AST_NODE_TYPES.JSXElement) {
      throw new Error('前提条件: JSXElement のはず');
    }
    const attr = jsx.openingElement.attributes[0];
    if (attr?.type !== AST_NODE_TYPES.JSXAttribute) {
      throw new Error('前提条件: JSXAttribute のはず');
    }
    expect(readStaticString(attr.value)).toBe('invoice.save');
  });

  it('null または undefined は null を返す', () => {
    expect(readStaticString(null)).toBeNull();
    expect(readStaticString(undefined)).toBeNull();
  });
});

describe('readMemberPropertyName', () => {
  it('ドットアクセスのプロパティ名を取得できる', () => {
    const expr = parseExpression('db.delete');
    if (expr.type !== AST_NODE_TYPES.MemberExpression) {
      throw new Error('前提条件: MemberExpression のはず');
    }
    expect(readMemberPropertyName(expr)).toBe('delete');
  });

  it('静的文字列によるブラケットアクセスのプロパティ名を取得できる', () => {
    const expr = parseExpression("db['select']");
    if (expr.type !== AST_NODE_TYPES.MemberExpression) {
      throw new Error('前提条件: MemberExpression のはず');
    }
    expect(readMemberPropertyName(expr)).toBe('select');
  });

  it.each([
    ["db[('select' as const)]"],
    ["db['select'!]"],
    ["db[(0, 'select')]"],
    ['db[`select`]'],
  ])('型表明や式の並びで包んだキー %s のプロパティ名を取得できる', (code) => {
    const expr = parseExpression(code);
    if (expr.type !== AST_NODE_TYPES.MemberExpression) {
      throw new Error('前提条件: MemberExpression のはず');
    }
    expect(readMemberPropertyName(expr)).toBe('select');
  });

  it('動的なブラケットアクセスは null を返す', () => {
    const expr = parseExpression('db[methodName]');
    if (expr.type !== AST_NODE_TYPES.MemberExpression) {
      throw new Error('前提条件: MemberExpression のはず');
    }
    expect(readMemberPropertyName(expr)).toBeNull();
  });
});

describe('readCalleeName', () => {
  it.each([
    ['useQuery', 'useQuery'],
    ['React.memo', 'memo'],
    ["React['memo']", 'memo'],
    ['api.clients.list', 'list'],
    ['queryClient?.refetch', 'refetch'],
    ['(memo as any)!', 'memo'],
    ['(0, React.memo)', 'memo'],
    ['React[name]', null],
    ['newFactory()', null],
    ['() => 1', null],
  ])('%s の末尾の名前は %s になる', (code, expected) => {
    expect(readCalleeName(parseExpression(code))).toBe(expected);
  });
});

describe('readPropertyKeyName', () => {
  it.each([
    ['{ select: 1 }', 'select'],
    ["{ 'select': 1 }", 'select'],
    ["{ ['select']: 1 }", 'select'],
    ['{ [`select`]: 1 }', 'select'],
    ["{ ['select' as const]: 1 }", 'select'],
    ['{ 1: 1 }', '1'],
    ['{ [select]: 1 }', null],
  ])('%s のキー名は %s になる', (code, expected) => {
    const expr = parseExpression(code);
    const property = expr.type === AST_NODE_TYPES.ObjectExpression ? expr.properties[0] : undefined;
    if (property?.type !== AST_NODE_TYPES.Property) {
      throw new Error('前提条件: Property のはず');
    }
    expect(readPropertyKeyName(property)).toBe(expected);
  });
});

describe('readPatternBindingName', () => {
  it.each([
    ['const { select } = db;', 'select'],
    ['const { select: run } = db;', 'run'],
    ["const { ['select']: run } = db;", 'run'],
    ['const { select = fallback } = db;', 'select'],
    ['const { select: run = fallback } = db;', 'run'],
    ['const { query: { select } } = db;', null],
    ['const { rows: [first] } = db;', null],
  ])('%s が束縛する変数名は %s になる', (code, expected) => {
    const [declaration] = parse(code, { ecmaVersion: 2023, sourceType: 'module' }).body;
    const pattern =
      declaration?.type === AST_NODE_TYPES.VariableDeclaration
        ? declaration.declarations[0]?.id
        : undefined;
    const property =
      pattern?.type === AST_NODE_TYPES.ObjectPattern ? pattern.properties[0] : undefined;
    if (property?.type !== AST_NODE_TYPES.Property) {
      throw new Error('前提条件: 分割代入の Property のはず');
    }
    expect(readPatternBindingName(property)).toBe(expected);
  });
});

describe('readImportedName', () => {
  it.each([
    ["import { db } from './db.ts';", 'db'],
    ["import { db as raw } from './db.ts';", 'db'],
    ["import { 'db' as raw } from './db.ts';", 'db'],
    ["import { default as raw } from './db.ts';", 'default'],
  ])('%s では export 側の名前 %s を返す', (code, expected) => {
    const [declaration] = parse(code, { ecmaVersion: 2023, sourceType: 'module' }).body;
    const specifier =
      declaration?.type === AST_NODE_TYPES.ImportDeclaration
        ? declaration.specifiers[0]
        : undefined;
    if (specifier?.type !== AST_NODE_TYPES.ImportSpecifier) {
      throw new Error('前提条件: ImportSpecifier のはず');
    }
    expect(readImportedName(specifier)).toBe(expected);
  });
});

describe('findObjectProperty', () => {
  it('識別子キーのプロパティを見つけられる', () => {
    const expr = parseExpression('{ withTimezone: true, mode: "date" }');
    if (expr.type !== AST_NODE_TYPES.ObjectExpression) {
      throw new Error('前提条件: ObjectExpression のはず');
    }
    const prop = findObjectProperty(expr, 'withTimezone');
    expect(prop?.value.type).toBe(AST_NODE_TYPES.Literal);
  });

  it('文字列リテラルキーのプロパティを見つけられる', () => {
    const expr = parseExpression('{ "withTimezone": true }');
    if (expr.type !== AST_NODE_TYPES.ObjectExpression) {
      throw new Error('前提条件: ObjectExpression のはず');
    }
    expect(findObjectProperty(expr, 'withTimezone')).toBeDefined();
  });

  it('算出プロパティや存在しないキーは undefined を返す', () => {
    const expr = parseExpression('{ [dynamicKey]: true, ...rest }');
    if (expr.type !== AST_NODE_TYPES.ObjectExpression) {
      throw new Error('前提条件: ObjectExpression のはず');
    }
    expect(findObjectProperty(expr, 'withTimezone')).toBeUndefined();
  });

  it('重複キーでは実行時に有効となる末尾のプロパティを返す', () => {
    const expr = parseExpression('{ withTimezone: true, ["withTimezone"]: false }');
    if (expr.type !== AST_NODE_TYPES.ObjectExpression) {
      throw new Error('前提条件: ObjectExpression のはず');
    }
    const prop = findObjectProperty(expr, 'withTimezone');
    expect(prop?.value.type === AST_NODE_TYPES.Literal && prop.value.value).toBe(false);
  });

  it('対象キーより後ろにスプレッドがある場合は undefined を返す', () => {
    const expr = parseExpression('{ withTimezone: true, ...overrides }');
    if (expr.type !== AST_NODE_TYPES.ObjectExpression) {
      throw new Error('前提条件: ObjectExpression のはず');
    }
    expect(findObjectProperty(expr, 'withTimezone')).toBeUndefined();
  });

  it('対象キーより後ろに動的な算出キーがある場合は undefined を返す', () => {
    const expr = parseExpression('{ withTimezone: true, [dynamicKey]: false }');
    if (expr.type !== AST_NODE_TYPES.ObjectExpression) {
      throw new Error('前提条件: ObjectExpression のはず');
    }
    expect(findObjectProperty(expr, 'withTimezone')).toBeUndefined();
  });

  it('対象キーがスプレッドより後ろにある場合はそのプロパティを返す', () => {
    const expr = parseExpression('{ ...defaults, withTimezone: true, mode: "date" }');
    if (expr.type !== AST_NODE_TYPES.ObjectExpression) {
      throw new Error('前提条件: ObjectExpression のはず');
    }
    expect(findObjectProperty(expr, 'withTimezone')).toBeDefined();
  });

  it('静的文字列の算出キーを見つけられる', () => {
    const expr = parseExpression('{ ["withTimezone"]: true }');
    if (expr.type !== AST_NODE_TYPES.ObjectExpression) {
      throw new Error('前提条件: ObjectExpression のはず');
    }
    expect(findObjectProperty(expr, 'withTimezone')).toBeDefined();
  });

  it('対象キーより後ろの数値リテラルキーは上書き元とみなさない', () => {
    const expr = parseExpression('{ withTimezone: true, 1: false }');
    if (expr.type !== AST_NODE_TYPES.ObjectExpression) {
      throw new Error('前提条件: ObjectExpression のはず');
    }
    expect(findObjectProperty(expr, 'withTimezone')).toBeDefined();
  });
});

describe('isFunctionValue', () => {
  it('アロー関数と関数式を true と判定する', () => {
    expect(isFunctionValue(parseExpression('() => 1'))).toBe(true);
    expect(isFunctionValue(parseExpression('function () { return 1; }'))).toBe(true);
    expect(isFunctionValue(parseExpression('((x: number) => x) satisfies unknown'))).toBe(true);
  });

  it('関数呼び出しやリテラルを false と判定する', () => {
    expect(isFunctionValue(parseExpression('z.string().refine((v) => v.length > 0)'))).toBe(false);
    expect(isFunctionValue(parseExpression("'hello'"))).toBe(false);
    expect(isFunctionValue(null)).toBe(false);
    expect(isFunctionValue(undefined)).toBe(false);
  });
});

describe('findEnclosingFunction', () => {
  it.each([
    ['const run = () => probe;', '() => probe'],
    ['const run = function () { if (a) { probe; } };', 'function () { if (a) { probe; } }'],
    ['function run() { probe; }', 'function run() { probe; }'],
    ['const run = () => () => probe;', '() => probe'],
    ['const run = (a = probe) => 1;', '(a = probe) => 1'],
    ['probe;', null],
    ['const run = () => 1; probe;', null],
  ])('%s の probe を囲む最も内側の関数は %s になる', (code, expected) => {
    const sourceCode = inspectCode(code);
    const node = sourceCode.getNodeByRangeIndex(code.indexOf('probe'));
    if (node === null) {
      throw new Error('前提条件: probe があるはず');
    }
    const enclosing = findEnclosingFunction(node);
    expect(enclosing === null ? null : sourceCode.getText(enclosing)).toBe(expected);
  });

  it('関数ノード自身ではなく、その外側の関数を返す', () => {
    const code = 'const outer = () => () => 1;';
    const sourceCode = inspectCode(code);
    const body = sourceCode.getNodeByRangeIndex(code.lastIndexOf('1'));
    const inner = body === null ? null : findEnclosingFunction(body);
    if (inner === null) {
      throw new Error('前提条件: 内側の関数があるはず');
    }
    expect(sourceCode.getText(findEnclosingFunction(inner) ?? undefined)).toBe('() => () => 1');
  });
});

describe('isDeclarationName', () => {
  const inspectReferences = (code: string) => {
    const sourceCode = inspectCode(code, 'tsx');
    return (sourceCode.scopeManager?.variables ?? [])
      .filter(({ name }) => name === 'React')
      .flatMap((variable) =>
        variable.references.map(({ identifier }) => ({
          start: identifier.range[0],
          isDeclarationName: isDeclarationName(identifier, variable),
        })),
      );
  };

  it('JSX のために足される、宣言の識別子を指す参照を宣言と判定する', () => {
    const code = 'const view = (React) => <i />;';

    expect(inspectReferences(code)).toEqual([{ start: 14, isDeclarationName: true }]);
  });

  it('宣言と同じ名前でも、別の場所で読む識別子は宣言と判定しない', () => {
    const code = 'const view = (React) => React;';

    expect(inspectReferences(code)).toEqual([{ start: 24, isDeclarationName: false }]);
  });
});

describe('isTypeFile', () => {
  it('.type.ts と .type.tsx を型定義ファイルと判定する', () => {
    expect(isTypeFile('/repo/src/errors.type.ts')).toBe(true);
    expect(isTypeFile('/repo/src/Button.type.tsx')).toBe(true);
    expect(isTypeFile('C:\\repo\\src\\errors.type.ts')).toBe(true);
  });

  it('.type.mts と .type.cts を型定義ファイルと判定する', () => {
    expect(isTypeFile('/repo/src/errors.type.mts')).toBe(true);
    expect(isTypeFile('/repo/src/errors.type.cts')).toBe(true);
  });

  it('通常ファイルやテストファイル・宣言ファイルは false と判定する', () => {
    expect(isTypeFile('/repo/src/errors.ts')).toBe(false);
    expect(isTypeFile('/repo/src/errors.type.test.ts')).toBe(false);
    expect(isTypeFile('/repo/src/env.d.ts')).toBe(false);
    expect(isTypeFile('/repo/src/errors.type.d.ts')).toBe(false);
    expect(isTypeFile('/repo/src/errors.d.mts')).toBe(false);
    expect(isTypeFile('/repo/src/errors.type.mtsx')).toBe(false);
  });
});
