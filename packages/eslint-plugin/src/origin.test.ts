import { describe, expect, it } from 'vitest';
import {
  isMethodReference,
  isModuleExportReference,
  listFirstArgumentCalls,
  listPossibleInvocations,
  reachesOrigin,
  readModuleExport,
  readResolvedMemberName,
  readStaticStringValue,
  traceBindingTarget,
  traceOrigins,
} from './origin.ts';
import type { TraceOptions, ValueOrigin } from './origin.type.ts';
import { inspectCode } from './testing/inspect-code.ts';

const locate = (code: string, marker: string) => {
  const sourceCode = inspectCode(code);
  const node = sourceCode.getNodeByRangeIndex(code.lastIndexOf(marker));
  if (node === null) {
    throw new Error(`前提条件: ${marker} があるはず`);
  }
  return { sourceCode, node };
};

const locateArgument = (code: string) => {
  const { sourceCode, node } = locate(code, 'probe(');
  const [argument] = node.parent?.type === 'CallExpression' ? node.parent.arguments : [];
  if (argument === undefined) {
    throw new Error('前提条件: probe(引数) があるはず');
  }
  return { sourceCode, argument };
};

const traceProbe = (code: string, options?: TraceOptions): readonly string[] => {
  const { sourceCode, argument } = locateArgument(code);
  return traceOrigins(argument, sourceCode, options).map(({ node, path }) =>
    [sourceCode.getText(node), ...path.map((key) => key ?? '?')].join(' > '),
  );
};

describe('traceOrigins', () => {
  it.each([
    ['ctx.db', 'probe(ctx.db)'],
    ['ブラケット記法', "probe(ctx['db'])"],
    ['const に入れたキー', "const KEY = 'db'; probe(ctx[KEY])"],
    ['別名', 'const raw = ctx.db; probe(raw)'],
    ['別名の別名', 'const a = ctx.db; const b = a!; probe((0, b))'],
    ['分割代入', 'const { db: raw } = ctx; probe(raw)'],
    ['静的な算出キーの分割代入', "const { ['db']: raw } = ctx; probe(raw)"],
    ['残余プロパティ', 'const { other, ...rest } = ctx; probe(rest.db)'],
    ['オブジェクトリテラル', 'const box = { held: ctx.db }; probe(box.held)'],
    ['直書きのオブジェクトリテラル', 'probe({ held: ctx.db }.held)'],
    ['スプレッドで写したオブジェクト', 'const box = { ...ctx, a: 1 }; probe(box.db)'],
    ['オブジェクトリテラルの分割代入', 'const { held: raw } = { held: ctx.db }; probe(raw)'],
    ['nullish 合体', 'probe(other ?? ctx.db)'],
    ['条件式の別名', 'const raw = enabled ? ctx.db : other; probe(raw)'],
    ['await', 'const raw = await ctx.db; probe(raw)'],
  ])('%s から ctx の db を突き止める', (_name, code) => {
    expect(traceProbe(code)).toContain('ctx > db');
  });

  it('ネストした分割代入と既定値の両方をたどる', () => {
    const origins = traceProbe('const { deps: { db: raw = fallback } } = ctx; probe(raw)');
    expect(origins).toEqual(['raw', 'fallback', 'ctx > deps > db']);
  });

  it('途中の別名もすべて候補に残す', () => {
    expect(traceProbe('const db = createDb(); probe(db)')).toEqual(['db', 'createDb()']);
  });

  it('同名キーは実行時に有効な末尾のプロパティだけをたどる', () => {
    expect(traceProbe('probe({ held: a, held: b }.held)')).toEqual([
      '{ held: a, held: b } > held',
      'b',
    ]);
  });

  it('仮引数の分割代入は引数のパターンまでたどる', () => {
    expect(traceProbe('const run = ({ db: raw }) => probe(raw);')).toEqual([
      'raw',
      '{ db: raw } > db',
    ]);
  });

  it('動的なキーは ? として残す', () => {
    expect(traceProbe('probe(ctx[key].db)')).toEqual(['ctx > ? > db']);
  });

  it('bind した関数は元の関数までたどる', () => {
    expect(traceProbe('const del = db.delete.bind(db); probe(del)')).toContain('db > delete');
  });

  it('import した名前は import 指定子までたどる', () => {
    expect(traceProbe("import { sql as q } from 'drizzle-orm'; probe(q.raw)")).toEqual([
      'q > raw',
      'sql as q > raw',
    ]);
  });

  it('内側のスコープで隠された同名変数はたどらない', () => {
    expect(traceProbe('const raw = ctx.db; const view = (raw) => probe(raw);')).not.toContain(
      'ctx > db',
    );
  });

  it('let は mutable を指定したときだけ、宣言と再代入の両方をたどる', () => {
    const code = 'let raw = first; raw = ctx.db; ({ db: raw } = other); probe(raw)';
    expect(traceProbe(code)).toEqual(['raw']);
    expect(traceProbe(code, { mutable: true })).toEqual(['raw', 'first', 'ctx > db', 'other > db']);
  });

  it('自己参照や相互参照でも停止する', () => {
    expect(traceProbe('const a = b; const b = a; probe(a)')).toEqual(['a', 'b', 'a']);
  });

  it.each([
    ['const o = { [k]: 1 }; const k = o.x; probe(k);', 'o > x'],
    ['const k = obj[k]; probe(obj[k]);', 'obj > ?'],
    ['const { [k]: v } = obj; const k = v; probe(v);', 'obj > ?'],
  ])('%s のように算出キーが循環していても停止する', (code, expected) => {
    expect(traceProbe(code)).toContain(expected);
    expect(traceProbe(code, { mutable: true })).toContain(expected);
  });

  it('長い別名の連鎖は 8 段までたどる', () => {
    const chain = (length: number): string =>
      Array.from({ length }, (_, index) => `const v${index + 1} = v${index};`).join(' ');
    expect(traceProbe(`const v0 = ctx.db; ${chain(7)} probe(v7)`)).toContain('ctx > db');
    expect(traceProbe(`const v0 = ctx.db; ${chain(8)} probe(v8)`)).not.toContain('ctx > db');
  });
});

describe('traceBindingTarget', () => {
  it.each([
    ['const { select } = ctx.db;'],
    ['const { db: { select } } = ctx;'],
    ['const raw = ctx.db; const { select } = raw;'],
    ['({ select } = ctx.db);'],
  ])('%s のパターンが受け取る値の出どころを返す', (code) => {
    const { sourceCode, node } = locate(code, 'select');
    const pattern = [node, node.parent, node.parent?.parent].find(
      (candidate) => candidate?.type === 'ObjectPattern',
    );
    if (pattern === undefined) {
      throw new Error('前提条件: 分割代入パターンのはず');
    }
    expect(
      traceBindingTarget(pattern, sourceCode).map(({ node: origin, path }) =>
        [sourceCode.getText(origin), ...path].join(' > '),
      ),
    ).toContain('ctx > db');
  });
});

describe('readModuleExport', () => {
  const readProbeExports = (code: string) => {
    const { sourceCode, argument } = locateArgument(code);
    return traceOrigins(argument, sourceCode)
      .map(readModuleExport)
      .filter((moduleExport) => moduleExport !== null);
  };

  it.each([
    ["import { sql } from 'drizzle-orm'; probe(sql.raw)"],
    ["import { sql as q } from 'drizzle-orm'; probe(q.raw)"],
    ["import * as orm from 'drizzle-orm'; probe(orm.sql.raw)"],
    ["import * as orm from 'drizzle-orm'; const { sql: q } = orm; probe(q['raw'])"],
    ["const orm = await import('drizzle-orm'); probe(orm.sql.raw)"],
    ["const { sql } = require('drizzle-orm'); probe(sql.raw)"],
    ["const orm = await import('drizzle-orm' as const); probe(orm.sql.raw)"],
    ["const orm = await import((0, 'drizzle-orm')); probe(orm.sql.raw)"],
    ["const { sql } = require('drizzle-orm' as const); probe(sql.raw)"],
    ["const { sql } = (0, require)('drizzle-orm'); probe(sql.raw)"],
    ["const { sql } = require.call(null, 'drizzle-orm'); probe(sql.raw)"],
  ])('%s は drizzle-orm の sql の raw と判定する', (code) => {
    expect(readProbeExports(code)).toEqual([{ source: 'drizzle-orm', name: 'sql', path: ['raw'] }]);
  });

  it('default import は default という名前になる', () => {
    expect(readProbeExports("import client from './db/client.ts'; probe(client)")).toEqual([
      { source: './db/client.ts', name: 'default', path: [] },
    ]);
  });

  it.each([
    ["import type { sql } from 'drizzle-orm'; probe(sql)"],
    ["import { type sql } from 'drizzle-orm'; probe(sql)"],
    ["import type * as orm from 'drizzle-orm'; probe(orm.sql)"],
    ["import * as orm from 'drizzle-orm'; probe(orm)"],
    ['probe(sql)'],
    ["probe(require.bind(null, 'drizzle-orm').sql)"],
    ['probe(require().sql)'],
  ])('%s は値の export 参照とみなさない', (code) => {
    expect(readProbeExports(code)).toEqual([]);
  });
});

describe('isModuleExportReference', () => {
  it.each([
    ["import { createRoute as cr } from '@hono/zod-openapi'; probe((0, cr))", true],
    ["import * as api from '@hono/zod-openapi'; let cr; cr = api.createRoute; probe(cr)", true],
    ["import { createRoute } from '@tanstack/react-router'; probe(createRoute)", false],
    ["import { z } from '@hono/zod-openapi'; probe(z)", false],
    ["import { createRoute } from '@hono/zod-openapi'; probe(createRoute.name)", false],
    ["import { createRoute } from '@hono/zod-openapi'; probe(createRoute({}))", false],
    ['probe(createRoute)', false],
  ])('%s の判定は %s になる', (code, expected) => {
    const { sourceCode, argument } = locateArgument(code);
    const isOpenApiModule = (source: string): boolean => source === '@hono/zod-openapi';
    expect(isModuleExportReference(argument, sourceCode, isOpenApiModule, 'createRoute')).toBe(
      expected,
    );
  });

  it('ノードが無い場合は false を返す', () => {
    expect(isModuleExportReference(null, inspectCode(''), () => true, 'createRoute')).toBe(false);
  });
});

describe('readStaticStringValue', () => {
  it.each([
    ["probe('post')", 'post'],
    ["probe('post' as const)", 'post'],
    ["const METHOD = 'post'; probe(METHOD)", 'post'],
    ["const METHODS = { create: 'post' }; probe(METHODS.create)", 'post'],
    ["const { create } = { create: 'post' }; probe(create)", 'post'],
    ["const KEY = 'create'; probe({ [KEY]: 'post' }.create)", 'post'],
    ["probe({ method: 'get', method: 'post' }.method)", 'post'],
    ["probe({ ...override, method: 'post' }.method)", 'post'],
    ["let method = 'post'; probe(method)", null],
    ["probe(enabled ? 'post' : method)", null],
    ["probe(method ?? 'post')", null],
    ["probe(enabled && 'post')", null],
    ["const { method = 'post' } = config; probe(method)", null],
    ["const cfg = { method: 'post', ...override }; probe(cfg.method)", null],
    ["const cfg = { method: 'post', [key]: 'get' }; probe(cfg.method)", null],
    ["const cfg = { method: 'post' }; probe(cfg)", null],
    ["const cfg = { method: 'post' }; probe(cfg.path)", null],
    ["const run = (method = 'post') => probe(method)", null],
    ['const a = b; const b = a; probe(a)', null],
    ["probe(enabled ? 'post' : 'get')", null],
    ['probe(method)', null],
    ['probe(`${method}`)', null],
  ])('%s の値は %s になる', (code, expected) => {
    const { sourceCode, argument } = locateArgument(code);
    expect(readStaticStringValue(argument, sourceCode)).toBe(expected);
  });
});

describe('readResolvedMemberName', () => {
  it.each([
    ["const KEY = 'db'; probe(ctx[KEY])", 'db'],
    ["probe(ctx[dynamicKey ?? 'other'])", null],
  ])('%s のプロパティ名は %s になる', (code, expected) => {
    const { sourceCode, argument } = locateArgument(code);
    if (argument.type !== 'MemberExpression') {
      throw new Error('前提条件: メンバーアクセスのはず');
    }
    expect(readResolvedMemberName(argument, sourceCode)).toBe(expected);
  });
});

describe('isMethodReference', () => {
  it.each([
    ['probe(app.openapi)', true],
    ['const { openapi: register } = app; probe(register)', true],
    ['let register = fallback; register = app.openapi; probe(register)', true],
    ['probe(app.openapi.name)', false],
    ['probe(openapi)', false],
  ])('%s が openapi メソッドかどうかの判定は %s になる', (code, expected) => {
    const { sourceCode, argument } = locateArgument(code);
    expect(isMethodReference(argument, sourceCode, 'openapi')).toBe(expected);
  });
});

describe('listPossibleInvocations', () => {
  const listProbe = (code: string, options?: TraceOptions) => {
    const { sourceCode, argument } = locateArgument(code);
    if (argument.type !== 'CallExpression') {
      throw new Error('前提条件: 呼び出し式のはず');
    }
    return listPossibleInvocations(argument, sourceCode, options).map((invocation) => ({
      kind: invocation.kind,
      callee: sourceCode.getText(invocation.callee),
      thisArgument:
        invocation.thisArgument === null ? null : sourceCode.getText(invocation.thisArgument),
      arguments: invocation.arguments?.map((arg) => sourceCode.getText(arg)) ?? null,
    }));
  };

  it.each([
    ['probe(f(a))', 'direct', null, ['a']],
    ['probe(f.call(self, a))', 'call', 'self', ['a']],
    ['probe(f.bind(self, a))', 'bind', 'self', ['a']],
    ['const run = f.bind(self, a); probe(run(b))', 'bound', 'self', ['a', 'b']],
    ['const run = f.bind(self, a); probe(run.call(other, b))', 'bound', 'self', ['a', 'b']],
    ['probe(f.bind(self, a).bind(other, b)())', 'bound', 'self', ['a', 'b']],
    ['const run = f.bind(...all); probe(run(b))', 'bound', '...all', null],
    ['const run = f.bind(self, a); probe(run(...rest))', 'bound', 'self', ['a', '...rest']],
  ])('%s は事前に束縛した引数も含めて読む', (code, kind, thisArgument, args) => {
    expect(listProbe(code)).toEqual([{ kind, callee: 'f', thisArgument, arguments: args }]);
  });

  it('分岐で束縛が分かれる場合は、候補をすべて返す', () => {
    expect(
      listProbe('const run = enabled ? f.bind(self, a) : g.bind(self, b); probe(run())'),
    ).toEqual([
      { kind: 'bound', callee: 'f', thisArgument: 'self', arguments: ['a'] },
      { kind: 'bound', callee: 'g', thisArgument: 'self', arguments: ['b'] },
    ]);
  });

  it('変数を挟んで bind を重ねた場合は、外側の引数を不明にする', () => {
    expect(
      listProbe('const first = f.bind(self, a); const run = first.bind(self, b); probe(run())'),
    ).toEqual([
      { kind: 'bound', callee: 'first', thisArgument: 'self', arguments: null },
      { kind: 'bound', callee: 'f', thisArgument: 'self', arguments: ['a'] },
    ]);
  });

  it('let に入れた束縛は mutable を指定したときだけ読み、循環していても停止する', () => {
    const code = 'let run = f; run = run.bind(self, a); probe(run())';
    expect(listProbe(code)).toMatchObject([{ kind: 'direct', callee: 'run' }]);
    expect(listProbe(code, { mutable: true })).toMatchObject([
      { kind: 'bound', callee: 'run', arguments: null },
    ]);
  });
});

describe('listFirstArgumentCalls', () => {
  const listFirstArguments = (code: string): readonly (readonly string[])[] => {
    const sourceCode = inspectCode(code);
    return sourceCode.ast.body
      .flatMap((statement) =>
        statement.type === 'ExpressionStatement' ? [statement.expression] : [],
      )
      .flatMap((expression) => (expression.type === 'CallExpression' ? [expression] : []))
      .flatMap((call) => [call, call.callee])
      .flatMap((node) =>
        node.type === 'CallExpression' ? listFirstArgumentCalls(node, sourceCode) : [],
      )
      .map(({ callee, firstArgument }) => [
        sourceCode.getText(callee),
        sourceCode.getText(firstArgument),
      ]);
  };

  it.each([
    ['f(a, b);', [['f', 'a']]],
    ['f.bind(self, a)(b);', [['f', 'a']]],
    ['f.bind(self)(b);', [['f', 'b']]],
    ['f.bind(self, a);', [['f', 'a']]],
    ['const run = f.bind(self, a); run(b);', []],
    ['const run = f.bind(self); run(b);', [['f', 'b']]],
    ['f();', []],
    ['f.apply(self, args);', []],
  ])('%s では、第 1 引数を渡した呼び出しだけを返す', (code, expected) => {
    expect(listFirstArguments(code)).toEqual(expected);
  });
});

describe('reachesOrigin', () => {
  const reachesDb = (code: string): boolean => {
    const { sourceCode, argument } = locateArgument(code);
    const trace = (node: ValueOrigin['node']): readonly ValueOrigin[] =>
      traceOrigins(node, sourceCode, { mutable: true });
    return reachesOrigin(
      trace(argument),
      ({ path }) => path.at(-1) === 'db',
      (node) => (node.type === 'CallExpression' ? trace(node.callee) : []),
    );
  };

  it.each([
    ['probe(ctx.db)', true],
    ['probe(ctx.db(a)(b))', true],
    ['let f = ctx.db; f = f(a); probe(f)', true],
    ['probe(ctx.cache(a))', false],
    ['let f = init(); f = f(a); probe(f)', false],
    ['const a = b(); const b = a(); probe(a)', false],
  ])('%s から呼び出しをさかのぼって ctx.db に届くかの判定は %s になる', (code, expected) => {
    expect(reachesDb(code)).toBe(expected);
  });

  it('同じ変数へ何度も再代入していても、各ノードを 1 度だけ調べる', () => {
    const steps = Array.from({ length: 40 }, (_, index) => `f = f(a${index});`).join(' ');
    expect(reachesDb(`let f = init(); ${steps} probe(f)`)).toBe(false);
  });
});
