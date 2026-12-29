import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { describe, expect, it } from 'vitest';
import { hasSpreadBefore, isImmediatelyInvoked, readInvocation } from './invocation.ts';
import { inspectCode } from './testing/inspect-code.ts';

const locateCall = (code: string) => {
  const sourceCode = inspectCode(`(${code});`);
  const [statement] = sourceCode.ast.body;
  const expression =
    statement?.type === AST_NODE_TYPES.ExpressionStatement ? statement.expression : undefined;
  const call =
    expression?.type === AST_NODE_TYPES.ChainExpression ? expression.expression : expression;
  if (call?.type !== AST_NODE_TYPES.CallExpression) {
    throw new Error('前提条件: 呼び出し式のはず');
  }
  return { sourceCode, call };
};

const readCall = (code: string) => {
  const { sourceCode, call } = locateCall(code);
  const invocation = readInvocation(call);
  const readText = (node: TSESTree.Node): string => sourceCode.getText(node);
  return {
    kind: invocation.kind,
    callee: readText(invocation.callee),
    arguments: invocation.arguments?.map(readText) ?? null,
  };
};

describe('readInvocation', () => {
  it.each([
    ['f(a, b)', 'direct', 'f', ['a', 'b']],
    ['f?.(a)', 'direct', 'f', ['a']],
    ['(0, f)(a)', 'direct', '0, f', ['a']],
    ['f.call(self, a, b)', 'call', 'f', ['a', 'b']],
    ["f['call'](self, a)", 'call', 'f', ['a']],
    ['f?.call(self, a)', 'call', 'f', ['a']],
    ['f.apply(self, [a, ...rest])', 'apply', 'f', ['a', '...rest']],
    ['f.apply(self)', 'apply', 'f', []],
    ['f.bind(self, a)', 'bind', 'f', ['a']],
    ['f.bind(self, a)(b)', 'bound', 'f', ['a', 'b']],
    ['(f.bind(self))!(a)', 'bound', 'f', ['a']],
    ['Reflect.apply(f, self, [a, b])', 'apply', 'f', ['a', 'b']],
    ['a.b(c)', 'direct', 'a.b', ['c']],
    ['f(a)(b)', 'direct', 'f(a)', ['b']],
  ])('%s は %s 呼び出しで、対象は %s、引数は %j になる', (code, kind, callee, args) => {
    expect(readCall(code)).toEqual({ kind, callee, arguments: args });
  });

  it.each([
    ['f.apply(self, args)'],
    ['f.apply(self, [a, , b])'],
    ['f.apply(...all)'],
    ['f.call(...all)'],
    ['Reflect.apply(f, self, args)'],
    ['Reflect.apply(f, ...rest)'],
    ['Reflect.apply(f, self, ...rest)'],
    ['f.bind(...all)(a)'],
  ])('%s は引数を静的に決められないため null になる', (code) => {
    expect(readCall(code)).toMatchObject({ callee: 'f', arguments: null });
  });

  it('対象が無い Reflect.apply() は通常の呼び出しとして扱う', () => {
    expect(readCall('Reflect.apply()')).toEqual({
      kind: 'direct',
      callee: 'Reflect.apply',
      arguments: [],
    });
  });
});

describe('readInvocation の thisArgument', () => {
  const readThisArgument = (code: string): string | null => {
    const { sourceCode, call } = locateCall(code);
    const { thisArgument } = readInvocation(call);
    return thisArgument === null ? null : sourceCode.getText(thisArgument);
  };

  it.each([
    ['f.call(self, a)', 'self'],
    ['f.apply(self, [a])', 'self'],
    ['f.bind(self, a)', 'self'],
    ['f.bind(self, a)(b)', 'self'],
    ['Reflect.apply(f, self, [a])', 'self'],
    ['f.call(...all)', '...all'],
    ['Reflect.apply(f, ...rest)', '...rest'],
    ['f.call()', null],
    ['a.b(c)', null],
  ])('%s の this として渡す値は %s になる', (code, expected) => {
    expect(readThisArgument(code)).toBe(expected);
  });
});

describe('isImmediatelyInvoked', () => {
  it.each([
    ['f.bind(self)(a)', true],
    ['(0, f.bind(self))!(a)', true],
    ['f.bind(self)?.(a)', true],
    ['run(f.bind(self))', false],
    ['(enabled ? f.bind(self) : g)(a)', false],
  ])('%s の bind がその場で呼ばれるかの判定は %s になる', (code, expected) => {
    const sourceCode = inspectCode(`(${code});`);
    const bind = sourceCode.getNodeByRangeIndex(sourceCode.getText().indexOf('bind'))?.parent
      ?.parent;
    if (bind?.type !== AST_NODE_TYPES.CallExpression) {
      throw new Error('前提条件: bind の呼び出しがあるはず');
    }
    expect(isImmediatelyInvoked(bind)).toBe(expected);
  });
});

describe('hasSpreadBefore', () => {
  it.each([
    ['run(...args, 0)', 1, true],
    ['run(a, ...args)', 1, false],
    ['run(a, ...args)', 2, true],
    ['run(...args)', 0, false],
    ['run(a, 0)', 1, false],
    ['run()', 1, false],
    ['run(...args, 0)', -1, false],
    ['run(a, ...args, b)', -1, false],
  ])('%s の %i 番目より前の判定は %s になる', (code, index, expected) => {
    const call = inspectCode(code).getNodeByRangeIndex(code.indexOf('('));
    if (call?.type !== 'CallExpression') {
      throw new Error('前提条件: 呼び出し式のはず');
    }
    expect(hasSpreadBefore(call.arguments, index)).toBe(expected);
  });

  it('配列の空要素は展開とみなさない', () => {
    expect(hasSpreadBefore([null], 1)).toBe(false);
  });
});
