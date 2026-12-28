import { AST_NODE_TYPES } from '@typescript-eslint/utils';
import { describe, expect, it } from 'vitest';
import { isDbHandle, isDbMethodCall, isDbMethodReference, listMethodOwners } from './db-handle.ts';
import { readInvocation } from './invocation.ts';
import { inspectCode } from './testing/inspect-code.ts';

const HANDLE_NAMES: ReadonlySet<string> = new Set(['db', 'tx']);

const locateArgument = (code: string) => {
  const sourceCode = inspectCode(code);
  const probe = sourceCode.getNodeByRangeIndex(code.lastIndexOf('probe('));
  const [argument] =
    probe?.parent?.type === AST_NODE_TYPES.CallExpression ? probe.parent.arguments : [];
  if (argument === undefined) {
    throw new Error('前提条件: probe(引数) があるはず');
  }
  return { sourceCode, argument };
};

describe('isDbHandle', () => {
  it.each([
    ['probe(db)'],
    ['probe(ctx.tx)'],
    ['probe(deps.db(ctx))'],
    ['probe(db.bind(undefined)(ctx))'],
    ['const conn = deps.db(ctx); probe(conn)'],
    ["import { db as client } from './anywhere.ts'; probe(client)"],
    ["import client from '../../db/client.ts'; probe(client)"],
    ['ctx.db.transaction(async (t) => probe(t))'],
    ['ctx.db.transaction.call(ctx.db, async (t) => probe(t))'],
    ['const run = ({ db: raw }) => probe(raw);'],
    ["import * as dbMod from '../../db/client.ts'; probe(dbMod.default)"],
    ["const { default: c } = await import('../../db/client.ts'); probe(c)"],
    ['ctx.db.transaction.apply(ctx.db, [async (t) => probe(t)])'],
    ['Reflect.apply(ctx.db.transaction, ctx.db, [async (t) => probe(t)])'],
    ['let fn = deps.db; fn = fn(ctx); probe(fn)'],
  ])('%s は DB ハンドルと判定する', (code) => {
    const { sourceCode, argument } = locateArgument(code);
    expect(isDbHandle(argument, HANDLE_NAMES, sourceCode)).toBe(true);
  });

  it.each([
    ['probe(ctx)'],
    ['probe(createScopedRepo(ctx.db, ctx, invoices))'],
    ['probe(ctx.db.name)'],
    ["import client from '../../http/client.ts'; probe(client)"],
    ['items.forEach((t) => probe(t))'],
    ['ctx.db.transaction(async (t, other) => probe(other))'],
    ['queue.transaction(async (t) => probe(t))'],
    ['ctx.db.transaction([async (t) => probe(t)])'],
    ["import * as dbMod from '../../db/client.ts'; probe(dbMod.default.name)"],
    ["import * as httpMod from '../../http/client.ts'; probe(httpMod.default)"],
  ])('%s は DB ハンドルと判定しない', (code) => {
    const { sourceCode, argument } = locateArgument(code);
    expect(isDbHandle(argument, HANDLE_NAMES, sourceCode)).toBe(false);
  });

  it.each([
    ['let fn = init(); fn = fn(ctx); probe(fn)'],
    ['const a = b(); const b = a(); probe(a)'],
    ['let client = getClient(); client.transaction((t) => { client = t; return probe(t); });'],
  ])('%s のように呼び出しが循環していても停止し、DB ハンドルと判定しない', (code) => {
    const { sourceCode, argument } = locateArgument(code);
    expect(isDbHandle(argument, HANDLE_NAMES, sourceCode)).toBe(false);
  });

  it.each([
    ['let conn = ctx.db; probe(conn)'],
    ['let resolver = deps.db; const conn = resolver(ctx); probe(conn)'],
    ['let conn = ctx.db; conn.transaction((t) => probe(t))'],
  ])('%s の let は mutable: false を渡すとたどらない', (code) => {
    const { sourceCode, argument } = locateArgument(code);
    expect(isDbHandle(argument, HANDLE_NAMES, sourceCode)).toBe(true);
    expect(isDbHandle(argument, HANDLE_NAMES, sourceCode, { mutable: false })).toBe(false);
  });
});

describe('isDbMethodReference', () => {
  it.each([
    ['probe(ctx.db.execute)', true],
    ['const { execute: run } = ctx.db; probe(run)', true],
    ['probe(ctx.db.select)', false],
    ['probe(runner.execute)', false],
    ['probe(execute)', false],
  ])('%s が DB ハンドルの execute かどうかの判定は %s になる', (code, expected) => {
    const { sourceCode, argument } = locateArgument(code);
    expect(isDbMethodReference(argument, 'execute', HANDLE_NAMES, sourceCode)).toBe(expected);
  });
});

describe('isDbMethodCall', () => {
  it.each([
    ['probe(ctx.db.execute(q))', true],
    ['probe(runner.execute.call(ctx.db, q))', true],
    ['probe(Reflect.apply(PgDatabase.prototype.execute, db, [q]))', true],
    ['probe(runner.execute.call(runner, q))', false],
    ['probe(runner.run.call(db, q))', false],
    ['probe(runner.execute(q))', false],
  ])('%s が DB ハンドルの execute の呼び出しかどうかの判定は %s になる', (code, expected) => {
    const { sourceCode, argument } = locateArgument(code);
    if (argument.type !== AST_NODE_TYPES.CallExpression) {
      throw new Error('前提条件: 呼び出し式のはず');
    }
    expect(isDbMethodCall(readInvocation(argument), 'execute', HANDLE_NAMES, sourceCode)).toBe(
      expected,
    );
  });
});

describe('listMethodOwners', () => {
  it('メソッドの持ち主だけを、別名と分割代入を越えて返す', () => {
    const { sourceCode, argument } = locateArgument(
      'const { with: begin } = ctx.db; probe(begin ?? cache.get)',
    );
    expect(
      listMethodOwners(argument, 'with', sourceCode, {}).map(({ node, path }) =>
        [sourceCode.getText(node), ...path].join(' > '),
      ),
    ).toEqual(['ctx > db']);
  });
});
