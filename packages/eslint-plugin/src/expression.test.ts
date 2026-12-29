import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { describe, expect, it } from 'vitest';
import { climbWrappers, listPossibleValues, unwrapExpression } from './expression.ts';
import { inspectCode } from './testing/inspect-code.ts';

const parseInit = (code: string) => {
  const sourceCode = inspectCode(`const value = ${code};`);
  const [statement] = sourceCode.ast.body;
  if (statement?.type !== AST_NODE_TYPES.VariableDeclaration || !statement.declarations[0].init) {
    throw new Error('前提条件: 初期化式を持つ変数宣言のはず');
  }
  const findIdentifier = (name: string): TSESTree.Node => {
    const token = sourceCode.ast.tokens.find((candidate) => candidate.value === name);
    const node = token ? sourceCode.getNodeByRangeIndex(token.range[0]) : null;
    if (node === null) {
      throw new Error(`前提条件: 識別子 ${name} があるはず`);
    }
    return node;
  };
  return {
    init: statement.declarations[0].init,
    readText: (node: TSESTree.Node): string => sourceCode.getText(node),
    findIdentifier,
  };
};

const unwrapText = (code: string, options?: Parameters<typeof unwrapExpression>[1]) => {
  const { init, readText } = parseInit(code);
  return readText(unwrapExpression(init, options));
};

const listTexts = (code: string, options?: Parameters<typeof listPossibleValues>[1]) => {
  const { init, readText } = parseInit(code);
  return listPossibleValues(init, options).map(readText);
};

const climbText = (code: string, options?: Parameters<typeof climbWrappers>[1]) => {
  const { readText, findIdentifier } = parseInit(code);
  return readText(climbWrappers(findIdentifier('x'), options));
};

describe('unwrapExpression', () => {
  it.each([
    ['x'],
    ['(0, x)'],
    ['(log(), 1, x)'],
    ['x!'],
    ['x as unknown'],
    ['x satisfies unknown'],
    ['<unknown>x'],
    ['x<string>'],
    ['((0, x) as unknown)!'],
    ['<unknown>(x satisfies unknown)'],
  ])('%s は x まで剥がれる', (code) => {
    expect(unwrapText(code)).toBe('x');
  });

  it('オプショナルチェーンの ChainExpression は内側のメンバーアクセスまで剥がれる', () => {
    const { init } = parseInit('(a?.b)!');
    expect(unwrapExpression(init).type).toBe(AST_NODE_TYPES.MemberExpression);
  });

  it.each([['x ?? y'], ['c ? x : y'], ['x()'], ['x.y'], ['{ ...x }'], ['[x]'], ['!x']])(
    '値を変える・選ぶ式 %s は剥がさない',
    (code) => {
      expect(unwrapText(code)).toBe(code);
    },
  );

  it('await は awaited を指定したときだけ剥がれる', () => {
    expect(unwrapText('await (0, x)')).toBe('await (0, x)');
    expect(unwrapText('await (0, x)', { awaited: true })).toBe('x');
    expect(unwrapText('(await x)!', { awaited: true })).toBe('x');
  });

  it.each([
    ['x satisfies unknown', 'x'],
    ['x as const', 'x'],
    ['(x as const) satisfies unknown', 'x'],
    ['x as unknown', 'x as unknown'],
    ['x!', 'x!'],
    ['<unknown>x', '<unknown>x'],
    ['(0, x)', '0, x'],
  ])('wrappers: checked では %s が %s になる', (code, expected) => {
    expect(unwrapText(code, { wrappers: 'checked' })).toBe(expected);
  });

  it('null と undefined には null を返す', () => {
    expect(unwrapExpression(null)).toBeNull();
    expect(unwrapExpression(undefined)).toBeNull();
  });
});

describe('listPossibleValues', () => {
  it.each([
    ['x', ['x']],
    ['x ?? y', ['x', 'y']],
    ['x || y', ['x', 'y']],
    ['c ? x : y', ['x', 'y']],
    ['c ? (0, x) : (y ?? z)!', ['x', 'y', 'z']],
    ['(target = x)', ['x']],
    ['(target ??= x)', ['target', 'x']],
    ['(target ||= x)', ['target', 'x']],
    ['(target &&= x)', ['x']],
    ['x + y', ['x + y']],
    ['(target += x)', ['target += x']],
  ])('%s の候補は %j になる', (code, expected) => {
    expect(listTexts(code)).toEqual(expected);
  });

  it('a && b の左辺は falsy のときしか値にならないため候補に含めない', () => {
    expect(listTexts('enabled && x')).toEqual(['x']);
  });

  it('枝の中の await も awaited を指定したときだけ剥がれる', () => {
    expect(listTexts('(await x) ?? y')).toEqual(['await x', 'y']);
    expect(listTexts('(await x) ?? y', { awaited: true })).toEqual(['x', 'y']);
  });
});

describe('climbWrappers', () => {
  it.each([
    ['(0, x)', '0, x'],
    ['x!', 'x!'],
    ['((0, x) as unknown)!', '((0, x) as unknown)!'],
    ['<unknown>x', '<unknown>x'],
    ['x<string>', 'x<string>'],
    ['(x satisfies unknown)(1)', 'x satisfies unknown'],
    ['x!.member', 'x!'],
    ['(x, 0)', 'x'],
    ['x ?? y', 'x'],
    ['f(x)', 'x'],
    ['x(1)', 'x'],
  ])('%s では %s まで登る', (code, expected) => {
    expect(climbText(code)).toBe(expected);
  });

  it('オプショナルチェーンの起点は ChainExpression へ登らない', () => {
    expect(climbText('x?.member')).toBe('x');
  });

  it('await は awaited を指定したときだけ越える', () => {
    expect(climbText('(await x).member')).toBe('x');
    expect(climbText('(await x).member', { awaited: true })).toBe('await x');
  });

  it.each([
    ['(x ?? y)!', '(x ?? y)!'],
    ['y || x', 'y || x'],
    ['c && x', 'c && x'],
    ['x && y', 'x'],
    ['c ? x : y', 'c ? x : y'],
    ['x ? a : b', 'x'],
    ['(target = x)', 'target = x'],
    ['(x = value)', 'x'],
  ])('branches を指定すると %s では %s まで登る', (code, expected) => {
    expect(climbText(code, { branches: true })).toBe(expected);
  });

  it('wrappers: checked では as や ! を越えない', () => {
    expect(climbText('x!', { wrappers: 'checked' })).toBe('x');
    expect(climbText('x satisfies unknown', { wrappers: 'checked' })).toBe('x satisfies unknown');
  });
});
