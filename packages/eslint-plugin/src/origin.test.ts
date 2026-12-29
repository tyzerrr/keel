import { describe, expect, it } from 'vitest';
import {
  isMethodReference,
  isModuleExportReference,
  isModuleReference,
  listFirstArgumentCalls,
  listPossibleInvocations,
  reachesOrigin,
  readModuleExport,
  readResolvedMemberName,
  readStaticStringValue,
  readTypeModulePath,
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
    ["probe(require('@hono/zod-openapi').createRoute)", true],
    ["const require = () => fake; probe(require('@hono/zod-openapi').createRoute)", false],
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

describe('isModuleReference', () => {
  const probesModule = (code: string, path: readonly string[], options?: TraceOptions): boolean => {
    const { sourceCode, argument } = locateArgument(code);
    return isModuleReference(argument, sourceCode, (source) => source === 'zod', path, options);
  };

  it.each([
    ["import * as zod from 'zod'; probe(zod)"],
    ["import zod from 'zod'; probe(zod)"],
    ["import { default as zod } from 'zod'; probe(zod)"],
    ["import * as zod from 'zod'; probe(zod.default)"],
    ["import * as zod from 'zod'; const alias = zod; probe(alias!)"],
    ["probe(require('zod'))"],
    ["const zod = await import('zod'); probe(zod)"],
    ["probe((await import('zod')).default)"],
  ])('%s は zod モジュールそのものを指す', (code) => {
    expect(probesModule(code, [])).toBe(true);
    expect(probesModule(code, ['z'])).toBe(false);
  });

  it.each([
    ["import { z } from 'zod'; probe(z.object)"],
    ["import { z as schema } from 'zod'; const { object: o } = schema; probe(o)"],
    ["import * as zod from 'zod'; probe(zod.z['object'])"],
    ["import zod from 'zod'; probe(zod.z.object)"],
    ["const { z } = require('zod'); probe(z.object)"],
  ])('%s は z.object を指す', (code) => {
    expect(probesModule(code, ['z', 'object'])).toBe(true);
    expect(probesModule(code, ['z'])).toBe(false);
  });

  it.each([
    ["import type * as zod from 'zod'; probe(zod)"],
    ["import type zod from 'zod'; probe(zod)"],
    ["import { type default as zod } from 'zod'; probe(zod)"],
    ["import * as zod from 'valibot'; probe(zod)"],
    ["import * as zod from 'zod'; probe(zod[key])"],
    ["import * as zod from 'zod'; const run = (zod) => probe(zod);"],
    ['probe(require(name))'],
    ['probe(zod)'],
    ["const require = () => fake; probe(require('zod'))"],
    ["const run = (require) => probe(require('zod'));"],
    ["import { require } from './custom.ts'; probe(require('zod'))"],
  ])('%s は zod モジュールへの値の参照ではない', (code) => {
    expect(probesModule(code, [])).toBe(false);
  });

  it('値として束縛し直した require の戻り値は、分割代入しても zod とみなさない', () => {
    const code = "const require = () => fake; const { z } = require('zod'); probe(z.object)";

    expect(probesModule(code, ['z', 'object'])).toBe(false);
  });

  it.each([
    ["type require = string; probe(require('zod'))"],
    ["import type { require } from './custom.ts'; probe(require('zod'))"],
    ["declare const require: (name: string) => unknown; probe(require('zod'))"],
    ["declare function require(name: string): unknown; probe(require('zod'))"],
  ])('%s の require は値を束縛し直していないので、zod モジュールを指す', (code) => {
    expect(probesModule(code, [])).toBe(true);
  });

  it('let の別名は mutable を指定したときだけ追う', () => {
    const code = "import * as zod from 'zod'; let alias = zod; probe(alias)";

    expect(probesModule(code, [])).toBe(false);
    expect(probesModule(code, [], { mutable: true })).toBe(true);
  });
});

describe('readTypeModulePath', () => {
  const readReturnTypePath = (code: string) => {
    const { sourceCode, node } = locate(code, 'Probed');
    const declaration = node.parent;
    if (
      declaration?.type !== 'TSTypeAliasDeclaration' ||
      declaration.typeAnnotation.type !== 'TSTypeReference'
    ) {
      throw new Error('前提条件: type Probed = 型参照 があるはず');
    }
    return readTypeModulePath(declaration.typeAnnotation.typeName, sourceCode);
  };

  it.each([
    ["import { Result } from 'neverthrow'; type Probed = Result;"],
    ["import type { Result as R } from 'neverthrow'; type Probed = R<A, B>;"],
    ["import { type Result } from 'neverthrow'; type Probed = Result;"],
    ["import type * as nt from 'neverthrow'; type Probed = nt.Result;"],
    ["import nt from 'neverthrow'; type Probed = nt.Result;"],
  ])('%s は neverthrow の Result と判定する', (code) => {
    expect(readReturnTypePath(code)).toEqual({ source: 'neverthrow', path: ['Result'] });
  });

  it('入れ子の修飾名は順にすべて返す', () => {
    expect(
      readReturnTypePath("import * as nt from 'neverthrow'; type Probed = nt.Inner.Result;"),
    ).toEqual({ source: 'neverthrow', path: ['Inner', 'Result'] });
  });

  it.each([
    [
      "import type { KeelApp } from '@keel/runtime/http'; const run = (path: string) => { const KeelApp = path; type Probed = KeelApp; };",
      { source: '@keel/runtime/http', path: ['KeelApp'] },
    ],
    [
      "import type { Result } from 'neverthrow'; const run = (Result: string) => { type Probed = Result; };",
      { source: 'neverthrow', path: ['Result'] },
    ],
    [
      "import type * as nt from 'neverthrow'; const run = () => { const nt = 1; type Probed = nt.Result; };",
      { source: 'neverthrow', path: ['Result'] },
    ],
    [
      "import type { Result } from 'neverthrow'; const run = () => { function Result() {} type Probed = Result; };",
      { source: 'neverthrow', path: ['Result'] },
    ],
    [
      "import type { Result } from 'neverthrow'; try {} catch (Result) { type Probed = Result; }",
      { source: 'neverthrow', path: ['Result'] },
    ],
  ])('%s の内側の値は型を隠さないので、外側の import を返す', (code, expected) => {
    expect(readReturnTypePath(code)).toEqual(expected);
  });

  it.each([
    ['type Probed = Result;'],
    ['type Result = string; type Probed = Result;'],
    ["import { Result } from 'neverthrow'; const run = <Result,>() => { type Probed = Result; };"],
    ['declare namespace nt { type Result = string } type Probed = nt.Result;'],
    [
      "import type { Result } from 'neverthrow'; const run = () => { class Result {} type Probed = Result; };",
    ],
    [
      "import type { Result } from 'neverthrow'; const run = () => { interface Result {} type Probed = Result; };",
    ],
    [
      "import type { Result } from 'neverthrow'; const run = () => { enum Result { A } type Probed = Result; };",
    ],
  ])('%s は import した型ではない', (code) => {
    expect(readReturnTypePath(code)).toBeNull();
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

  it.each([
    ['const run = enabled ? f.bind(self, a) : g; probe(run(b))'],
    ['probe((enabled ? f.bind(self, a) : g)(b))'],
    ['const runs = { run: enabled ? f.bind(self, a) : g }; probe(runs.run(b))'],
  ])('%s のように bind と bind でない関数が混ざる場合は、両方を返す', (code) => {
    expect(listProbe(code)).toEqual([
      { kind: 'bound', callee: 'f', thisArgument: 'self', arguments: ['a', 'b'] },
      { kind: 'direct', callee: 'g', thisArgument: null, arguments: ['b'] },
    ]);
  });

  it('let に bind と bind でない関数の両方が入る場合は、両方を返す', () => {
    expect(
      listProbe('let run = g; run = f.bind(self, a); probe(run(b))', { mutable: true }),
    ).toEqual([
      { kind: 'direct', callee: 'g', thisArgument: null, arguments: ['b'] },
      { kind: 'bound', callee: 'f', thisArgument: 'self', arguments: ['a', 'b'] },
    ]);
  });

  it.each([
    ['const { run = f.bind(self, a) } = source; probe(run(b))', 'run'],
    ['const all = { run: f.bind(self, a), ...source }; probe(all.run(b))', 'all.run'],
  ])('%s のように bind でない側の式が無い場合は、呼び出し先の式をそのまま返す', (code, callee) => {
    const invocations = listProbe(code);
    expect(invocations).toHaveLength(2);
    expect(invocations).toEqual(
      expect.arrayContaining([
        { kind: 'bound', callee: 'f', thisArgument: 'self', arguments: ['a', 'b'] },
        { kind: 'direct', callee, thisArgument: null, arguments: ['b'] },
      ]),
    );
  });

  it.each([
    ['const run = enabled ? f : g; probe(run(b))', 'run'],
    ['const run = (value) => value; probe(run(b))', 'run'],
    ['probe((enabled ? f : g)(b))', 'enabled ? f : g'],
  ])('%s のように bind を含まない場合は、呼び出し先を置き換えない', (code, callee) => {
    expect(listProbe(code)).toEqual([
      { kind: 'direct', callee, thisArgument: null, arguments: ['b'] },
    ]);
  });

  it.each([
    [
      'const first = f.bind(self, a); const run = first.bind(other, b); probe(run())',
      'bound',
      ['a', 'b'],
    ],
    [
      'const first = f.bind(self, a); const run = first.bind(other, b); probe(run(c))',
      'bound',
      ['a', 'b', 'c'],
    ],
    ['probe(f.bind(self, a).bind(other, b).bind(third, c)(d))', 'bound', ['a', 'b', 'c', 'd']],
    ['const first = f.bind(self, a); probe(first.bind(other, b))', 'bind', ['a', 'b']],
    [
      'const first = f.bind(self, ...rest); const run = first.bind(other, b); probe(run(c))',
      'bound',
      ['...rest', 'b', 'c'],
    ],
    ['const first = f.bind(self, a); const run = first.bind(...all); probe(run(c))', 'bound', null],
  ])('%s は、最も内側の this と、内側から順に並べた引数を返す', (code, kind, args) => {
    expect(listProbe(code)).toEqual([{ kind, callee: 'f', thisArgument: 'self', arguments: args }]);
  });

  it('let に入れた束縛は mutable を指定したときだけ読み、循環していても停止する', () => {
    const code = 'let run = f; run = run.bind(self, a); probe(run())';
    expect(listProbe(code)).toMatchObject([{ kind: 'direct', callee: 'run' }]);
    expect(listProbe(code, { mutable: true })).toMatchObject([
      { kind: 'direct', callee: 'f', arguments: [] },
      { kind: 'bound', callee: 'run', arguments: null },
    ]);
  });

  it('bind の対象が同じ変数の別のプロパティなら、引数を不明にしない', () => {
    expect(
      listProbe('let all = { base: f }; all = { run: all.base.bind(self, a) }; probe(all.run(b))', {
        mutable: true,
      }),
    ).toContainEqual({
      kind: 'bound',
      callee: 'all.base',
      thisArgument: 'self',
      arguments: ['a', 'b'],
    });
  });

  it.each([
    ['let a = b; let b = a; probe(a())', 1],
    ['let a = b.bind(self); let b = a.bind(self); probe(a())', 1],
    [
      `let run = f; ${Array.from({ length: 40 }, (_, index) => `run = run.bind(self, a${index});`).join(' ')} probe(run())`,
      41,
    ],
  ])('循環した束縛でも停止し、候補を増やし続けない（%#）', (code, count) => {
    expect(listProbe(code, { mutable: true })).toHaveLength(count);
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
    ['const run = enabled ? f.bind(self, a) : g; run(b);', [['g', 'b']]],
    ['const first = f.bind(self); const run = first.bind(other, a); run(b);', []],
    ['const first = f.bind(self, a); first.bind(other, b);', []],
    ['const first = f.bind(self); first.bind(other, b);', [['f', 'b']]],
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
