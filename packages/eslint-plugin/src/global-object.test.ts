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
    ["import type * as window from './t.ts'; probe(window)"],
    ['declare namespace window { const x: number; } probe(window)'],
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
    ['const self = fake; { type self = string; probe(self); }'],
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
    ["import type { Promise } from './t.ts'; probe(Promise)", ['Promise']],
    ["import { type Promise } from './t.ts'; probe(Promise)", ['Promise']],
    ["import type Promise from './t.ts'; probe(Promise)", ['Promise']],
    ["import type Promise = require('./t.ts'); probe(Promise)", ['Promise']],
    ["import type { Date } from './t.ts'; const D = Date; probe(D.now)", ['Date', 'now']],
    ['declare const Promise: PromiseConstructor; probe(Promise)', ['Promise']],
    ['export declare const Date: DateConstructor; probe(Date.now)', ['Date', 'now']],
    [
      'declare function setTimeout(cb: () => void, ms: number): number; probe(setTimeout)',
      ['setTimeout'],
    ],
    ['declare class Promise {} probe(Promise)', ['Promise']],
    ['declare enum Date { A } probe(Date)', ['Date']],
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
    [
      'const Date = { now: (): number => 42 }; export const f = <Date,>(_x: Date): number => probe(Date.now);',
      ['Date', 'now'],
    ],
    ["import { Date } from './t.ts'; { type Date = string; probe(Date); }", ['Date']],
    ["import { Date } from './t.ts'; { type Date = string; probe(Date.now); }", ['Date', 'now']],
    ['const Date = fake; { declare const Date: DateConstructor; probe(Date); }', ['Date']],
    ['class Promise {} probe(Promise)', ['Promise']],
    ['enum Date { A } probe(Date)', ['Date']],
    ['namespace Date { export const now = 1; } probe(Date.now)', ['Date', 'now']],
    ['function setTimeout() {} probe(setTimeout)', ['setTimeout']],
  ])('%s は %j への参照ではない', (code, path) => {
    expect(probesGlobal(code, path)).toBe(false);
  });

  it('let の別名は mutable を指定したときだけ追う', () => {
    const code = 'let P = Promise; probe(P)';

    expect(probesGlobal(code, ['Promise'])).toBe(false);
    expect(probesGlobal(code, ['Promise'], { mutable: true })).toBe(true);
  });
});
