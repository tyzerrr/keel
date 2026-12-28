import { AST_NODE_TYPES } from '@typescript-eslint/utils';
import { describe, expect, it } from 'vitest';
import { isDbHandle, isDbMethodReference } from './db-handle.ts';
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
  ])('%s は DB ハンドルと判定しない', (code) => {
    const { sourceCode, argument } = locateArgument(code);
    expect(isDbHandle(argument, HANDLE_NAMES, sourceCode)).toBe(false);
  });

  it('let の別名は mutable: false を渡すとたどらない', () => {
    const { sourceCode, argument } = locateArgument('let conn = ctx.db; probe(conn)');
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
