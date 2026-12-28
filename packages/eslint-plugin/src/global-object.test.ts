import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { describe, expect, it } from 'vitest';
import { isGlobalObject, isGlobalReference } from './global-object.ts';
import type { TraceOptions } from './origin.type.ts';
import { inspectCode } from './testing/inspect-code.ts';

const locateProbe = (code: string) => {
  const sourceCode = inspectCode(code);
  const call = sourceCode.getNodeByRangeIndex(code.lastIndexOf('probe('))?.parent;
  const argument: TSESTree.Node | undefined =
    call?.type === AST_NODE_TYPES.CallExpression ? call.arguments[0] : undefined;
  if (argument === undefined) {
    throw new Error('前提条件: probe(引数) があるはず');
  }
  return { sourceCode, argument };
};

const probesGlobalObject = (code: string, options?: TraceOptions): boolean => {
  const { sourceCode, argument } = locateProbe(code);
  return isGlobalObject(argument, sourceCode, options);
};

const probesGlobal = (code: string, path: readonly string[], options?: TraceOptions): boolean => {
  const { sourceCode, argument } = locateProbe(code);
  return isGlobalReference(argument, sourceCode, path, options);
};

describe('isGlobalObject', () => {
  it.each([
    ['probe(globalThis)'],
    ['probe(global)'],
    ['probe(window)'],
    ['probe(self)'],
    ['probe((globalThis as any)!)'],
    ['const root = globalThis; probe(root)'],
    ['const a = globalThis; const b = a; probe(b)'],
    ['probe(globalThis.window)'],
    ["probe(globalThis['self'].global)"],
    ['const { window: w } = globalThis; probe(w)'],
    ['type self = string; probe(self)'],
  ])('%s はグローバルオブジェクトである', (code) => {
    expect(probesGlobalObject(code)).toBe(true);
  });

  it.each([
    ['probe(process)'],
    ['probe(globalThis.process)'],
    ['probe(box.window)'],
    ['const window = newFakeWindow(); probe(window)'],
    ['const run = (self) => probe(self)'],
    ["import { global } from './global.ts'; probe(global)"],
    ['probe(globalThis[key])'],
  ])('%s はグローバルオブジェクトではない', (code) => {
    expect(probesGlobalObject(code)).toBe(false);
  });

  it('let の別名は mutable を指定したときだけ追う', () => {
    const code = 'let root = globalThis; probe(root)';

    expect(probesGlobalObject(code)).toBe(false);
    expect(probesGlobalObject(code, { mutable: true })).toBe(true);
  });
});

describe('isGlobalReference', () => {
  it.each([
    ['probe(Promise)', ['Promise']],
    ['probe(globalThis.Promise)', ['Promise']],
    ['probe(globalThis.window.Promise)', ['Promise']],
    ['const { Promise: P } = globalThis; probe(P)', ['Promise']],
    ['const P = Promise; probe(P)', ['Promise']],
    ['probe(Promise.resolve)', ['Promise', 'resolve']],
    ['const { resolve } = Promise; probe(resolve)', ['Promise', 'resolve']],
    ["probe(window['process'].env)", ['process', 'env']],
    ['probe(flag ? setTimeout : other)', ['setTimeout']],
  ])('%s は %j への参照である', (code, path) => {
    expect(probesGlobal(code, path)).toBe(true);
  });

  it.each([
    ['probe(Promise)', ['Promise', 'resolve']],
    ['probe(Promise.resolve)', ['Promise']],
    ['probe(Promise.all)', ['Promise', 'resolve']],
    ['probe(box.Promise)', ['Promise']],
    ["import { Promise } from './promise.ts'; probe(Promise)", ['Promise']],
    ['const run = (setTimeout) => probe(setTimeout)', ['setTimeout']],
    ['probe(Promise())', ['Promise']],
    ['probe(Promise[key])', ['Promise', 'resolve']],
  ])('%s は %j への参照ではない', (code, path) => {
    expect(probesGlobal(code, path)).toBe(false);
  });

  it('let の別名は mutable を指定したときだけ追う', () => {
    const code = 'let P = Promise; probe(P)';

    expect(probesGlobal(code, ['Promise'])).toBe(false);
    expect(probesGlobal(code, ['Promise'], { mutable: true })).toBe(true);
  });
});
