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

type PragmaOptions = NonNullable<Parameters<typeof inspectCode>[2]>;

const locate = (code: string, marker: string, sourceCode = inspectCode(code)) => {
  const node = sourceCode.getNodeByRangeIndex(code.lastIndexOf(marker));
  if (node === null) {
    throw new Error(`前提条件: ${marker} があるはず`);
  }
  return { sourceCode, node };
};

const locateArgument = (code: string, inspected?: ReturnType<typeof inspectCode>) => {
  const { sourceCode, node } = locate(code, 'probe(', inspected);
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

const aliasChain = (length: number): string =>
  Array.from({ length }, (_, index) => `const v${index + 1} = v${index};`).join(' ');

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

  it.each([
    ['Object.freeze', 'const box = Object.freeze(ctx); probe(box.db)'],
    ['Object.assign', 'const box = Object.assign({}, ctx); probe(box.db)'],
    ['分割代入した Object.freeze', 'const { db } = Object.freeze(ctx); probe(db)'],
  ])('%s が返した値からも ctx の db を突き止める', (_name, code) => {
    expect(traceProbe(code)).toContain('ctx > db');
  });

  it.each([
    ['Object.create', 'probe(Object.create(ctx.db))'],
    ['Object.create の別名', 'const box = Object.create(ctx); probe(box.db)'],
    ['Object.values', 'const [raw] = Object.values({ held: ctx.db }); probe(raw)'],
    ['Array.from', 'const [raw] = Array.from([ctx.db]); probe(raw)'],
    ['Array.of', 'const [raw] = Array.of(ctx.db); probe(raw)'],
  ])('%s が包んで返した値からも ctx の db を突き止める', (_name, code) => {
    expect(traceProbe(code)).toContain('ctx > db');
  });

  it.each([
    [
      '「()」という名前のプロパティの分割代入',
      "const { '()': raw } = { '()': ctx.db }; probe(raw)",
    ],
    ['「()」という名前のプロパティの読み取り', "const box = { '()': ctx.db }; probe(box['()'])"],
    [
      '__proto__ の分割代入',
      'const { __proto__: proto } = { __proto__: { raw: ctx.db } }; probe(proto.raw)',
    ],
    [
      '__proto__ の読み取り',
      'const box = { __proto__: { raw: ctx.db } }; probe(box.__proto__.raw)',
    ],
    ['__proto__ への動的なキー', 'const box = { __proto__: { raw: ctx.db } }; probe(box[key].raw)'],
    [
      '算出キーで定義した自前の __proto__',
      "const box = { ['__proto__']: { raw: ctx.db } }; probe(box.__proto__.raw)",
    ],
    [
      '短縮記法で定義した自前の __proto__',
      'const __proto__ = { raw: ctx.db }; const box = { __proto__ }; probe(box.__proto__.raw)',
    ],
  ])('%s からも ctx の db を突き止める', (_name, code) => {
    expect(traceProbe(code)).toContain('ctx > db');
  });

  it('短縮記法の __proto__ はプロトタイプを設定しないので、受け継いだ値の候補にしない', () => {
    const code = 'const __proto__ = { raw: ctx.db }; const box = { __proto__ }; probe(box.raw)';

    expect(traceProbe(code)).not.toContain('ctx > db');
  });

  it.each([
    [
      '配列の残余',
      "const arr = [other, other]; arr['1'] = ctx.db; const [, ...rest] = arr; probe(rest['0'])",
    ],
    [
      '__proto__ に入れた入れ物',
      'const box = { a: {} }; ({ __proto__: box }).a.inner = ctx.db; probe(box.a.inner)',
    ],
    [
      '配列の残余で受け取った入れ物',
      "const outer = [{}, {}]; const [, ...rest] = outer; rest['0'].inner = ctx.db; probe(outer['1'].inner)",
    ],
    [
      '配列の残余に入れた入れ物',
      "const outer = [{}, { a: {} }]; const [, ...rest] = outer; const box = { inner: other }; rest['0'].a = box; outer['1'].a.inner = ctx.db; probe(box.inner)",
    ],
    [
      '__proto__ の分割代入で受け取った入れ物',
      'const outer = { a: {} }; const { __proto__: box } = outer; const held = { inner: other }; box.a = held; outer.a.inner = ctx.db; probe(held.inner)',
    ],
  ])('%s を通した代入でも ctx の db を突き止める', (_name, code) => {
    expect(traceProbe(code, { mutable: true })).toContain('ctx > db');
  });

  it('Object.assign の写し元は、写し先そのものの候補にしない', () => {
    expect(traceProbe('probe(Object.assign(target, source))')).toEqual([
      'Object.assign(target, source)',
      'target',
    ]);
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

  it.each([
    ['動的な算出キー', 'const box = { held: other, [key]: ctx.db }; probe(box.held)'],
    ['動的なキーでの読み取り', 'const box = { held: ctx.db }; probe(box[key])'],
    ['配列の要素', 'const [raw] = [ctx.db]; probe(raw)'],
    ['数字のキーでの配列の分割代入', 'const { 0: raw } = [ctx.db]; probe(raw)'],
    ['配列リテラルの添字', 'probe([other, ctx.db][1])'],
    ['スプレッドした配列', 'const all = [ctx.db]; const [raw] = [...all]; probe(raw)'],
    ['for..of の変数', 'for (const raw of [ctx.db]) { probe(raw); }'],
    ['__proto__ で受け継いだ値', 'const box = { __proto__: { held: ctx.db } }; probe(box.held)'],
  ])('%s に入り得る値も候補に残す', (_name, code) => {
    expect(traceProbe(code)).toContain('ctx > db');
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

  it('相互に別名になった変数が多くても、出どころを重複なく返して停止する', () => {
    const names = Array.from({ length: 24 }, (_, index) => `v${index}`);
    const aliases = names.flatMap((name) => names.map((other) => `${name} = ${other};`));
    const code = `let ${names.join(', ')}; ${aliases.join(' ')} v23 = ctx.db; probe(v0)`;
    const origins = traceProbe(code, { mutable: true });
    expect(origins.filter((origin) => origin === 'ctx > db')).toHaveLength(1);
  });

  it('遠回りの経路が先に見つかっても、近い経路の先までたどる', () => {
    const code = `const v0 = { held: { held: { held: { held: ctx.db } } } }; ${aliasChain(6)}`;
    const near = 'const near = { held: { held: { held: { held: v0 } } } };';
    expect(
      traceProbe(
        `${code} ${near} probe((enabled ? near.held.held.held.held : v6).held.held.held.held)`,
      ),
    ).toContain('ctx > db');
  });

  it('長い別名の連鎖は 8 段までたどる', () => {
    expect(traceProbe(`const v0 = ctx.db; ${aliasChain(7)} probe(v7)`)).toContain('ctx > db');
    expect(traceProbe(`const v0 = ctx.db; ${aliasChain(8)} probe(v8)`)).not.toContain('ctx > db');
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
    [
      "const cfg = { method: 'get' }; const alias = cfg; alias.method = 'post'; probe(cfg.method)",
      null,
    ],
    [
      "const cfg = { method: 'get' }; (enabled ? cfg : other).method = 'post'; probe(cfg.method)",
      null,
    ],
    ["const cfg = { method: 'get' }; delete cfg.method; probe(cfg.method)", null],
    [
      "const cfg = { in: { method: 'get' } }; const { in: alias } = cfg; alias.method = 'post'; probe(cfg.in.method)",
      null,
    ],
    [
      "const cfg = { method: 'get' }; Object.defineProperty(cfg, 'method', { value: 'post' }); probe(cfg.method)",
      null,
    ],
    ["const cfg = { method: 'get' }; Reflect.set(cfg, 'method', 'post'); probe(cfg.method)", null],
    ["const cfg = { method: 'get' }; register(cfg); probe(cfg.method)", null],
    ["const cfg = { method: 'get' }; const alias = cfg; register(alias); probe(cfg.method)", null],
    ["const cfg = { method: 'get' }; register(cfg.method); probe(cfg.method)", 'get'],
    ["const method = 'get'; register(method); probe(method)", 'get'],
    ["const cfg = { method: 'post' }; probe(cfg)", null],
    ["const cfg = { method: 'post' }; probe(cfg.path)", null],
    ["const run = (method = 'post') => probe(method)", null],
    ['const a = b; const b = a; probe(a)', null],
    ["const cfg = { method: 'post' }; cfg.method = 'get'; probe(cfg.method)", null],
    ["const cfg = { method: 'post' }; cfg[key] = 'get'; probe(cfg.method)", null],
    ["const cfg = { '()': 'get' }; cfg['()'] = 'post'; probe(cfg['()'])", null],
    ["const cfg = { '()': 'get' }; probe(cfg['()'])", 'get'],
    ["const cfg = { method: 'post' }; cfg.path = 'get'; probe(cfg.method)", 'post'],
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

const nestObject = (keys: readonly string[], value: string): string =>
  keys.reduceRight((inner, key) => `{ ${key}: ${inner} }`, value);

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

  it.each([
    [
      '「()」という名前のプロパティ',
      "const { '()': run } = { '()': f.bind(self, 'first') }; probe(run('second'))",
    ],
    [
      '__proto__',
      "const { __proto__: proto } = { __proto__: { run: f.bind(self, 'first') } }; probe(proto.run('second'))",
    ],
  ])('%s から取り出した bind の引数も読む', (_name, code) => {
    expect(listProbe(code)).toEqual([
      { kind: 'bound', callee: 'f', thisArgument: 'self', arguments: ["'first'", "'second'"] },
    ]);
  });

  it('配列の残余で添字がずれても、代入した bind の引数を読む', () => {
    const code =
      "const arr = [other, other]; arr['1'] = f.bind(self, 'first'); const [, ...rest] = arr; probe(rest['0']('second'))";

    expect(listProbe(code, { mutable: true })).toContainEqual({
      kind: 'bound',
      callee: 'f',
      thisArgument: 'self',
      arguments: ["'first'", "'second'"],
    });
  });

  it.each(['{ get value() { return f.bind(self, a); } }', '{ set value(v) {} }'])(
    'Object.defineProperty の記述子 %s の値は読めないので、引数を不明にした候補を加える',
    (descriptor) => {
      const code = `const all = Object.defineProperty({ run: g }, 'run', ${descriptor}); probe(all.run(b))`;

      expect(listProbe(code)).toContainEqual(expect.objectContaining({ arguments: null }));
    },
  );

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

  it.each([
    ['let run = f.bind(self, a); probe(run(b))', 'run'],
    ['let run; run = f.bind(self, a); const alias = run; probe(alias(b))', 'run'],
  ])(
    '%s のように既定のオプションで追わない let に bind が入る場合は、引数を不明にする',
    (code, callee) => {
      expect(listProbe(code)).toEqual([
        { kind: 'direct', callee, thisArgument: null, arguments: null },
      ]);
    },
  );

  it('既定のオプションで追わない let に bind が入っていなければ、呼び出し先も引数も変えない', () => {
    expect(listProbe('let run = f; run = g; probe(run(b))')).toEqual([
      { kind: 'direct', callee: 'run', thisArgument: null, arguments: ['b'] },
    ]);
  });

  it('仮引数に bind を再代入しても、渡された関数をそのまま呼ぶ場合の引数を不明にしない', () => {
    expect(
      listProbe('const start = (run) => { run = f.bind(self, a); probe(run(b)); };', {
        mutable: true,
      }),
    ).toEqual([
      { kind: 'direct', callee: 'run', thisArgument: null, arguments: ['b'] },
      { kind: 'bound', callee: 'f', thisArgument: 'self', arguments: ['a', 'b'] },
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

  it('循環で止まった枝があっても、止まっていない枝の引数を不明にしない', () => {
    const invocations = listProbe('let a = f; let b = a.bind(self); a = b; probe(b(x))', {
      mutable: true,
    });
    expect(invocations).toHaveLength(2);
    expect(invocations).toEqual(
      expect.arrayContaining([
        { kind: 'bound', callee: 'f', thisArgument: 'self', arguments: ['x'] },
        { kind: 'bound', callee: 'b', thisArgument: 'self', arguments: null },
      ]),
    );
  });

  it('追跡の上限で止まった枝があっても、止まっていない枝の引数を不明にしない', () => {
    const invocations = listProbe(
      `const v0 = g.bind(other, y); ${aliasChain(6)} const branch = enabled ? v6 : f; const run = branch.bind(self); probe(run(x))`,
    );
    expect(invocations).toHaveLength(2);
    expect(invocations).toEqual(
      expect.arrayContaining([
        { kind: 'bound', callee: 'f', thisArgument: 'self', arguments: ['x'] },
        { kind: 'bound', callee: 'v0', thisArgument: 'self', arguments: null },
      ]),
    );
  });

  it('分割代入の元が循環して止まった場合は、その枝の引数を不明にする', () => {
    const invocations = listProbe(
      'let obj = { run: f.bind(self, a) }; const { run = g.bind(other, b) } = obj; obj = { run: run.bind(self) }; probe(obj.run(c))',
      { mutable: true },
    );
    expect(invocations).toHaveLength(3);
    expect(invocations).toEqual(
      expect.arrayContaining([
        { kind: 'bound', callee: 'f', thisArgument: 'self', arguments: ['a', 'c'] },
        { kind: 'bound', callee: 'g', thisArgument: 'other', arguments: ['b', 'c'] },
        { kind: 'bound', callee: 'run', thisArgument: 'self', arguments: null },
      ]),
    );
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

  it.each([
    ["const KEY = 'run'; let all = { [KEY]: f.bind(self, a) }; probe(all.run(b))", 'all.run'],
    [
      "const KEY = 'run'; const all = { run: f.bind(self, a) }; let run = all[KEY]; probe(run(b))",
      'run',
    ],
    [
      "const KEY = 'run'; const all = { run: f.bind(self, a) }; let { [KEY]: run } = all; probe(run(b))",
      'run',
    ],
  ])(
    '%s のように算出キーの先に bind があっても、追わない let の引数を不明にする',
    (code, callee) => {
      expect(listProbe(code)).toEqual([
        { kind: 'direct', callee, thisArgument: null, arguments: null },
      ]);
    },
  );

  it('算出キーの先の bind が循環で止まった場合も、その枝の引数を不明にする', () => {
    expect(
      listProbe(
        "const KEY = 'run'; let all = { [KEY]: f.bind(self, a) }; all = all; probe(all.run(b))",
        { mutable: true },
      ),
    ).toEqual([
      { kind: 'bound', callee: 'f', thisArgument: 'self', arguments: ['a', 'b'] },
      { kind: 'direct', callee: 'all.run', thisArgument: null, arguments: null },
    ]);
  });

  it.each([[{}], [{ mutable: true }]])(
    '別名の鎖が上限の長さでも、その先の算出キーを読む（%j）',
    (options) => {
      expect(
        listProbe(
          `const KEY = 'run'; const v0 = { [KEY]: f.bind(self, a) }; ${aliasChain(7)} probe(v7.run(b))`,
          options,
        ),
      ).toEqual([{ kind: 'bound', callee: 'f', thisArgument: 'self', arguments: ['a', 'b'] }]);
    },
  );

  it.each([
    [
      '動的な算出キーが後ろにあるオブジェクト',
      'const all = { run: g.bind(self, a), [key]: f }; probe(all.run(b))',
    ],
    ['function 宣言', 'function f() {} if (enabled) f = g.bind(self, a); probe(f(b))'],
    [
      'catch の変数',
      'try { start(); } catch (f) { if (enabled) f = g.bind(self, a); probe(f(b)); }',
    ],
    ['for..of で受け取る変数', 'let run; for (run of [f]) {} run = g.bind(self, a); probe(run(b))'],
    [
      'for..of で宣言した変数',
      'for (let run of [f]) { if (enabled) run = g.bind(self, a); probe(run(b)); }',
    ],
    ['配列の分割代入', 'let [run] = [f]; run = g.bind(self, a); probe(run(b))'],
  ])('%s では、bind した側だけでなく、元の関数の呼び出しも返す', (_name, code) => {
    const invocations = listProbe(code, { mutable: true });
    expect(invocations).toHaveLength(2);
    expect(invocations).toEqual(
      expect.arrayContaining([
        { kind: 'bound', callee: 'g', thisArgument: 'self', arguments: ['a', 'b'] },
        { kind: 'direct', callee: 'f', thisArgument: null, arguments: ['b'] },
      ]),
    );
  });

  it('配列の残余への再代入では、受け取った配列の側も候補に残す', () => {
    expect(
      listProbe('let run; [...run] = [f]; run = g.bind(self, a); probe(run(b))', {
        mutable: true,
      }),
    ).toEqual([
      { kind: 'direct', callee: '[f]', thisArgument: null, arguments: ['b'] },
      { kind: 'bound', callee: 'g', thisArgument: 'self', arguments: ['a', 'b'] },
    ]);
  });

  it('動的な算出キーの値が bind なら、追わない let の引数を不明にする', () => {
    expect(listProbe('let all = { run: f, [key]: g.bind(self, a) }; probe(all.run(b))')).toEqual([
      { kind: 'direct', callee: 'all.run', thisArgument: null, arguments: null },
    ]);
  });

  it.each([
    ['const start = (run) => { run = f.bind(self, a); probe(run(b)); };', 'run'],
    ['const start = (run = g) => { run = f.bind(self, a); probe(run(b)); };', 'g'],
    ['const start = ({ run = g }) => { run = f.bind(self, a); probe(run(b)); };', 'g'],
    ['function run() {} run = f.bind(self, a); probe(run(b));', 'run'],
  ])('既定のオプションで %s の再代入に bind があれば、不明の候補を足す', (code, callee) => {
    const invocations = listProbe(code);
    expect(invocations).toContainEqual({
      kind: 'direct',
      callee,
      thisArgument: null,
      arguments: ['b'],
    });
    expect(invocations).toContainEqual({
      kind: 'direct',
      callee: 'run',
      thisArgument: null,
      arguments: null,
    });
  });

  const DEEP_KEYS = Array.from({ length: 9 }, (_, index) => `p${index}`);

  const DEEP_BIND = nestObject(DEEP_KEYS, 'f.bind(self, a)');

  it.each([
    [
      '追わない let の深いプロパティ',
      `let v0 = ${DEEP_BIND}; probe(v0.${DEEP_KEYS.join('.')}(b))`,
      {},
    ],
    [
      '上限を超える別名の先の深いプロパティ',
      `const v0 = ${DEEP_BIND}; ${aliasChain(8)} probe(v8.${DEEP_KEYS.join('.')}(b))`,
      { mutable: true },
    ],
    ['関数の戻り値', 'const make = () => f.bind(self, a); probe(make()(b))', {}],
    [
      '文の中から返す関数の戻り値',
      'function make() { for (;;) { try { return f.bind(self, a); } catch {} } } probe(make()(b))',
      {},
    ],
    ['オブジェクトの getter', 'probe({ get run() { return f.bind(self, a); } }.run(b))', {}],
    ['クラスのフィールド', 'class All { static run = f.bind(self, a); } probe(All.run(b))', {}],
    ['インスタンス', 'class All { run = f.bind(self, a); } probe(new All().run(b))', {}],
    [
      'コンストラクタとして呼んだ関数が返すオブジェクト',
      'function Make() { return { run: f.bind(self, a) }; } probe(new Make().run(b))',
      {},
    ],
    [
      'クラスのコンストラクタが返すオブジェクト',
      'class Make { constructor() { return { run: f.bind(self, a) }; } } probe(new Make().run(b))',
      {},
    ],
    ['変数に入れたメソッド名', "const NAME = 'bind'; probe(f[NAME](self, a)(b))", {}],
    ['call で呼んだ bind', 'const run = f.bind.call(f, self, a); probe(run(b))', {}],
  ])('%s に bind があるときは、引数を不明にする', (_name, code, options) => {
    const invocations = listProbe(code, options);
    expect(invocations).toHaveLength(1);
    expect(invocations).toMatchObject([{ kind: 'direct', arguments: null }]);
  });

  it('経路が伸び続ける循環の先に bind があるときは、循環した側の引数を不明にする', () => {
    const invocations = listProbe(
      `let all = ${nestObject(Array(9).fill('next'), 'f.bind(self, a)')}; const { next } = all; all = next; probe(all(b))`,
      { mutable: true },
    );
    expect(invocations.filter(({ callee }) => !callee.startsWith('{'))).toEqual([
      { kind: 'direct', callee: 'next', thisArgument: null, arguments: null },
    ]);
  });

  it.each([
    ['動的なキーで読むオブジェクト', 'const all = { run: f.bind(self, a) }; probe(all[key](b))'],
    ['配列の要素', 'const [run] = [f.bind(self, a)]; probe(run(b))'],
  ])('%s に bind があるときは、束縛した関数まで読む', (_name, code) => {
    expect(listProbe(code)).toEqual([
      { kind: 'bound', callee: 'f', thisArgument: 'self', arguments: ['a', 'b'] },
    ]);
  });

  it.each([
    ['let node = head; node = node.parent; probe(node.run(b))', 'node.run'],
    ['const make = () => { f.bind(self, a); return g; }; probe(make()(b))', 'make()'],
    ['const make = () => () => f.bind(self, a); probe(make()(b))', 'make()'],
    ['probe(makeRunner(f.bind(self, a))(b))', 'makeRunner(f.bind(self, a))'],
    ['probe(new Runner().run(b))', 'new Runner().run'],
    ['const all = [make]; probe(all[0]()(b))', 'all[0]()'],
    [
      'class Runner { constructor() { this.other = f.bind(self, a); } run() {} } probe(new Runner().run(b))',
      'new Runner().run',
    ],
  ])('%s のように bind が呼び出し先に届かない場合は、引数を不明にしない', (code, callee) => {
    expect(listProbe(code, { mutable: true })).toEqual([
      { kind: 'direct', callee, thisArgument: null, arguments: ['b'] },
    ]);
  });

  it.each([
    ['代入', 'const all = { run: g.bind(self, a) }; all.run = f; probe(all.run(b))'],
    ['動的なキーへの代入', 'const all = { run: g.bind(self, a) }; all[key] = f; probe(all.run(b))'],
    [
      '入れ子のプロパティへの代入',
      'const all = { in: { run: g.bind(self, a) } }; all.in.run = f; probe(all.in.run(b))',
    ],
    [
      '途中のプロパティへの代入',
      'const all = { in: { run: g.bind(self, a) } }; all.in = { run: f }; probe(all.in.run(b))',
    ],
    [
      '分割代入での代入',
      'const all = { run: g.bind(self, a) }; ({ run: all.run } = { run: f }); probe(all.run(b))',
    ],
    [
      'for..of での代入',
      'const all = { run: g.bind(self, a) }; for (all.run of [f]) {} probe(all.run(b))',
    ],
    [
      'Object.assign',
      'const all = { run: g.bind(self, a) }; Object.assign(all, { run: f }); probe(all.run(b))',
    ],
    [
      '別名越しの代入',
      'const all = { run: g.bind(self, a) }; const alias = all; alias.run = f; probe(all.run(b))',
    ],
    [
      '別名の別名越しの代入',
      'const all = { run: g.bind(self, a) }; const alias = all; const last = alias; last.run = f; probe(all.run(b))',
    ],
    [
      '後から代入した別名越しの代入',
      'const all = { run: g.bind(self, a) }; let alias; alias = all; alias.run = f; probe(all.run(b))',
    ],
    [
      '続けて代入した別名越しの代入',
      'const all = { run: g.bind(self, a) }; let alias; let last; last = alias = all; last.run = f; probe(all.run(b))',
    ],
    [
      '条件つきの別名越しの代入',
      'const all = { run: g.bind(self, a) }; const alias = enabled ? all : other; alias.run = f; probe(all.run(b))',
    ],
    [
      '途中のプロパティを取り出した別名越しの代入',
      'const all = { in: { run: g.bind(self, a) } }; const alias = all.in; alias.run = f; probe(all.in.run(b))',
    ],
    [
      '別名越しの Object.assign',
      'const all = { run: g.bind(self, a) }; const alias = all; Object.assign(alias, { run: f }); probe(all.run(b))',
    ],
    [
      '元の変数への代入を別名から読む場合の代入',
      'const all = { run: g.bind(self, a) }; const alias = all; all.run = f; probe(alias.run(b))',
    ],
  ])('プロパティへの%sがあれば、代入した関数と元の関数の両方を返す', (_name, code) => {
    const invocations = listProbe(code);
    expect(invocations).toHaveLength(2);
    expect(invocations).toEqual(
      expect.arrayContaining([
        { kind: 'bound', callee: 'g', thisArgument: 'self', arguments: ['a', 'b'] },
        { kind: 'direct', callee: 'f', thisArgument: null, arguments: ['b'] },
      ]),
    );
  });

  it('プロパティに代入した bind を呼ぶときは、引数を取り違えない', () => {
    expect(listProbe('const all = {}; all.run = f.bind(self, a); probe(all.run(b))')).toEqual([
      { kind: 'bound', callee: 'f', thisArgument: 'self', arguments: ['a', 'b'] },
    ]);
  });

  it.each([
    [
      '上限の外から来た値の別名',
      `const v0 = { run: g.bind(self, a) }; ${aliasChain(8)} const alias = v8; alias.run = f; probe(v8.run(b))`,
    ],
    [
      '条件式の結果',
      'const all = { run: g.bind(self, a) }; (enabled ? all : other).run = f; probe(all.run(b))',
    ],
    [
      '?? の左辺',
      'const all = { run: g.bind(self, a) }; (all ?? other).run = f; probe(all.run(b))',
    ],
    [
      '|| の左辺',
      'const all = { run: g.bind(self, a) }; (all || other).run = f; probe(all.run(b))',
    ],
    [
      '写しを入れてから元のオブジェクトを入れ直した別名',
      'const all = { in: { run: g.bind(self, a) } }; let alias = { ...all }; alias = all; alias.in = { run: f }; probe(all.in.run(b))',
    ],
    [
      '代入式の結果',
      'let alias; const all = { run: g.bind(self, a) }; (alias = all).run = f; probe(all.run(b))',
    ],
    [
      '条件式の結果への Object.assign',
      'const all = { run: g.bind(self, a) }; Object.assign(enabled ? all : other, { run: f }); probe(all.run(b))',
    ],
    [
      'await した別名',
      'const all = { run: g.bind(self, a) }; const alias = await all; alias.run = f; probe(all.run(b))',
    ],
    [
      '分割代入で取り出した別名',
      'const all = { in: { run: g.bind(self, a) } }; const { in: alias } = all; alias.run = f; probe(all.in.run(b))',
    ],
    [
      '代入式の分割代入で取り出した別名',
      'let alias; const all = { in: { run: g.bind(self, a) } }; ({ in: alias } = all); alias.run = f; probe(all.in.run(b))',
    ],
    [
      '既定値のある分割代入で取り出した別名',
      'const all = { in: { run: g.bind(self, a) } }; const { in: alias = {} } = all; alias.run = f; probe(all.in.run(b))',
    ],
    [
      '残余で取り出した別名',
      'const all = { in: { run: g.bind(self, a) } }; const { ...alias } = all; alias.in.run = f; probe(all.in.run(b))',
    ],
    [
      '既定値として渡した別名',
      'const all = { run: g.bind(self, a) }; const { alias = all } = other; alias.run = f; probe(all.run(b))',
    ],
    [
      '配列の分割代入で取り出した別名',
      'const all = { run: g.bind(self, a) }; const [alias] = [all]; alias.run = f; probe(all.run(b))',
    ],
    [
      'for..of で取り出した別名',
      'const all = { run: g.bind(self, a) }; for (const alias of [all]) { alias.run = f; } probe(all.run(b))',
    ],
    [
      'オブジェクトに入れた別名',
      'const all = { run: g.bind(self, a) }; const box = { inner: all }; box.inner.run = f; probe(all.run(b))',
    ],
    [
      '配列に入れた別名',
      'const all = { run: g.bind(self, a) }; const list = [all]; list[0].run = f; probe(all.run(b))',
    ],
    [
      '配列の at で取り出した別名',
      'const all = { run: g.bind(self, a) }; const list = [all]; list.at(0).run = f; probe(all.run(b))',
    ],
    [
      '配列の pop で取り出した別名',
      'const all = { run: g.bind(self, a) }; const list = [all]; const last = list.pop(); last.run = f; probe(all.run(b))',
    ],
    [
      '写した配列から取り出した別名',
      'const all = { run: g.bind(self, a) }; const list = [all]; list.slice()[0].run = f; probe(all.run(b))',
    ],
    [
      '__proto__ で読んだプロトタイプ',
      'const all = { __proto__: { run: g.bind(self, a) } }; all.__proto__.run = f; probe(all.run(b))',
    ],
    [
      '分割代入で取り出したプロトタイプ',
      'const all = { __proto__: { run: g.bind(self, a) } }; const { __proto__: base } = all; base.run = f; probe(all.run(b))',
    ],
    [
      'プロパティに代入した別名',
      'const box = {}; const all = { run: g.bind(self, a) }; box.inner = all; box.inner.run = f; probe(all.run(b))',
    ],
    [
      'スプレッドで写した入れ子の別名',
      'const all = { in: { run: g.bind(self, a) } }; const copy = { ...all }; copy.in.run = f; probe(all.in.run(b))',
    ],
    [
      'Object.assign で写した入れ子の別名',
      'const copy = {}; const all = { in: { run: g.bind(self, a) } }; Object.assign(copy, all); copy.in.run = f; probe(all.in.run(b))',
    ],
    [
      'Object.freeze が返した別名',
      'const all = { in: { run: g.bind(self, a) } }; const alias = Object.freeze(all); alias.in.run = f; probe(all.in.run(b))',
    ],
    [
      '関数が返した別名',
      'const all = { run: g.bind(self, a) }; const read = () => all; read().run = f; probe(all.run(b))',
    ],
    [
      '関数宣言が返した別名',
      'const all = { run: g.bind(self, a) }; function read() { return all; } read().run = f; probe(all.run(b))',
    ],
    [
      'コンストラクタとして呼んだ関数が返した別名',
      'const all = { run: g.bind(self, a) }; function Make() { return all; } new Make().run = f; probe(all.run(b))',
    ],
    [
      'getter が返した別名',
      'const all = { run: g.bind(self, a) }; const box = { get inner() { return all; } }; box.inner.run = f; probe(all.run(b))',
    ],
    [
      '別名のある入れ物に入れた別名',
      'const base = make(); const box = base; const all = { run: g.bind(self, a) }; box.inner = all; base.inner.run = f; probe(all.run(b))',
    ],
    [
      '後から代入した入れ物に入れた別名',
      'const base = make(); let box; box = base.in; const all = { run: g.bind(self, a) }; box.inner = all; base.in.inner.run = f; probe(all.run(b))',
    ],
    [
      '分割代入で取り出した入れ物に入れた別名',
      'const outer = { box: {} }; const { box } = outer; const all = { run: g.bind(self, a) }; box.inner = all; outer.box.inner.run = f; probe(all.run(b))',
    ],
    [
      '配列の分割代入で取り出した入れ物に入れた別名',
      'const outer = [{}]; const [box] = outer; const all = { run: g.bind(self, a) }; box.inner = all; outer[0].inner.run = f; probe(all.run(b))',
    ],
    [
      'オブジェクトリテラルから取り出した入れ物に入れた別名',
      'const box = {}; const all = { run: g.bind(self, a) }; ({ box }).box.inner = all; box.inner.run = f; probe(all.run(b))',
    ],
    [
      'Object.assign が返した入れ物に入れた別名',
      'const outer = { box: {} }; const box = Object.assign(outer.box, {}); const all = { run: g.bind(self, a) }; box.inner = all; outer.box.inner.run = f; probe(all.run(b))',
    ],
    [
      'async 関数が返した別名',
      'const all = { run: g.bind(self, a) }; const read = async () => all; (await read()).run = f; probe(all.run(b))',
    ],
  ])('%sを通した書き換えで入る関数も、候補に含める', (_name, code) => {
    for (const options of [{}, { mutable: true }]) {
      expect(listProbe(code, options)).toContainEqual({
        kind: 'direct',
        callee: 'f',
        thisArgument: null,
        arguments: ['b'],
      });
    }
  });

  it.each([
    [
      'グローバルの別名の別名',
      (value: string) =>
        `const all = outside; const alias = all; alias.run = ${value}; probe(all.run(b))`,
    ],
    [
      'グローバルを入れた let の別名',
      (value: string) =>
        `let all = outside; const alias = all; alias.run = ${value}; probe(all.run(b))`,
    ],
    [
      '循環した別名の別名',
      (value: string) =>
        `const all = back; const back = all; const alias = all; alias.run = ${value}; probe(all.run(b))`,
    ],
    [
      '代入された変数から見た代入式の結果',
      (value: string) => `let all; (all = outside).run = ${value}; probe(all.run(b))`,
    ],
  ])('%sを通して代入した bind も、代入した関数の出どころも見落とさない', (_name, build) => {
    expect(listProbe(build('f.bind(self, a)'), { mutable: true })).toContainEqual({
      kind: 'bound',
      callee: 'f',
      thisArgument: 'self',
      arguments: ['a', 'b'],
    });
    const { sourceCode, argument } = locateArgument(build('db.execute').replace('(b))', ')'));
    expect(
      traceOrigins(argument, sourceCode, { mutable: true }).map(({ node, path }) => [
        sourceCode.getText(node),
        ...path,
      ]),
    ).toContainEqual(['db', 'execute']);
  });

  it.each([
    ['Object.defineProperty', "Object.defineProperty(all, 'run', { value: f });"],
    ['Reflect.defineProperty', "Reflect.defineProperty(all, 'run', { value: f });"],
    ['Reflect.set', "Reflect.set(all, 'run', f);"],
    ['Object.setPrototypeOf', 'Object.setPrototypeOf(all, { run: f });'],
  ])('%sで入る関数も、候補に含める', (_name, statement) => {
    const code = `const all = { run: g.bind(self, a) }; ${statement} probe(all.run(b))`;
    expect(listProbe(code)).toContainEqual({
      kind: 'direct',
      callee: 'f',
      thisArgument: null,
      arguments: ['b'],
    });
  });

  it.each([
    ['関数の引数に渡した', 'register(all);'],
    ['別名を関数の引数に渡した', 'const alias = all; register(alias);'],
    ['入れ物に入れて関数の引数に渡した', 'register({ all });'],
    ['Object.defineProperties に渡した', 'Object.defineProperties(all, descriptors);'],
    ['export = で公開した', 'export = all;'],
    ['仮引数の入れ物に入れた', 'const put = (box) => { box.inner = all; };'],
    ['関数が返した入れ物に入れた', 'const box = make(); box.inner = all;'],
  ])(
    '%sオブジェクトリテラルのメソッド呼び出しには、引数が不明の候補を加える',
    (_name, statement) => {
      const code = `const all = { run: g.bind(self, a) }; ${statement} probe(all.run(b))`;
      expect(listProbe(code)).toEqual([
        { kind: 'bound', callee: 'g', thisArgument: 'self', arguments: ['a', 'b'] },
        { kind: 'direct', callee: 'all.run', thisArgument: null, arguments: null },
      ]);
    },
  );

  it.each([
    ['オブジェクトリテラルでない変数を関数に渡した', 'const all = make(); register(all);'],
    ['入れ物の変数を関数に渡した', 'const all = { run: g }; const box = { all }; register(box);'],
    ['オブジェクトリテラルでない変数を new に渡した', 'const all = make(); new Reader(all);'],
    ['オブジェクトリテラルでない変数を展開して渡した', 'const all = make(); read(...all);'],
    [
      '入れ物の配列のメソッドに関数を渡した',
      'const all = { run: g }; const list = [all]; list.forEach(read);',
    ],
    ['引数を関数に渡した', 'const all = { other: g }; register(all.other);'],
    ['公開した', 'const all = { run: g }; export { all };'],
  ])(
    '%sだけでは、メソッド呼び出しを不明にしない（渡した先の書き換えは、依存の許可一覧・書き換えの禁止・テストの import の禁止で囲う）',
    (_name, statements) => {
      expect(listProbe(`${statements} probe(all.run(b))`)).toEqual([
        { kind: 'direct', callee: 'all.run', thisArgument: null, arguments: ['b'] },
      ]);
    },
  );

  it.each([
    ['push', 'list.push(f.bind(self, a));'],
    ['展開した push', 'list.push(...[f.bind(self, a)]);'],
    ['splice', 'list.splice(0, 0, f.bind(self, a));'],
  ])('%sで配列に入る関数も、候補に含める', (_name, statement) => {
    expect(listProbe(`const list = [g]; ${statement} probe(list[0](b))`)).toContainEqual({
      kind: 'bound',
      callee: 'f',
      thisArgument: 'self',
      arguments: ['a', 'b'],
    });
  });

  it('候補の多い変数が 2 段に重なっても、1 つの bind ごとに候補を返す', () => {
    const outer = 'b = a.bind(other, x); '.repeat(1024);
    const inner = 'a = f.bind(self, y); '.repeat(2000);
    const invocations = listProbe(`let a; ${inner} let b; ${outer} probe(b(z))`, { mutable: true });
    expect(invocations).toHaveLength(1024);
    expect(invocations.every(({ arguments: args }) => args === null)).toBe(true);
  });

  it('同じ変数を、再代入をたどる設定とたどらない設定で続けて調べても、結果が混ざらない', () => {
    const { sourceCode, argument } = locateArgument(
      'let all = { run: f.bind(self, a) }; probe(all.run(b))',
    );
    if (argument.type !== 'CallExpression') {
      throw new Error('前提条件: 呼び出し式のはず');
    }
    const listKinds = (options: TraceOptions) =>
      listPossibleInvocations(argument, sourceCode, options).map(({ kind }) => kind);
    expect(listKinds({ mutable: true })).toEqual(['bound']);
    expect(listKinds({})).toEqual(['direct']);
    expect(listKinds({ mutable: true })).toEqual(['bound']);
  });

  it.each([
    ['let に入れた', "let NAME = 'bind'; probe(f[NAME](self, a)(b))", 'f[NAME](self, a)'],
    [
      '分岐で決まる',
      "probe(f[enabled ? 'bind' : other](self, a)(b))",
      "f[enabled ? 'bind' : other](self, a)",
    ],
    ['外から来た', 'const run = f[key](self, a); probe(run(b))', 'f[key](self, a)'],
  ])('%sキーで呼んだ結果は bind かもしれないので、引数を不明にする', (_name, code, callee) => {
    expect(listProbe(code, { mutable: true })).toEqual([
      { kind: 'direct', callee, thisArgument: null, arguments: null },
    ]);
  });

  it.each([
    [
      '動的なキーで束縛した関数を呼んだ結果',
      'const make = () => f[key](null, a); const bound = make[key](null); probe(bound()(b))',
      'bound()',
    ],
    [
      '動的なキーで束縛した関数が返すオブジェクト',
      'const make = () => ({ run: f[key](null, a) }); const bound = make[key](null); probe(bound().run(b))',
      'bound().run',
    ],
    [
      '上限を超える別名の先で、変数に入れたメソッド名で束縛した関数が返すオブジェクト',
      `const NAME = 'bind'; const make = () => ({ run: f[key](null, a) }); const v0 = { made: make[NAME](null)() }; ${aliasChain(8)} probe(v8.made.run(b))`,
      'v8.made.run',
    ],
    [
      '動的なキーで呼んだ関数が返すオブジェクト',
      'const make = () => ({ run: f.bind(null, a) }); probe(make[key](null).run(b))',
      'make[key](null).run',
    ],
    [
      '動的なキーの分割代入で取り出したメソッドの結果',
      'const { [key]: method } = f; probe(method.call(f, self, a)(b))',
      'method.call(f, self, a)',
    ],
    [
      '動的なキーの分割代入で取り出したメソッドで束縛した関数が返すオブジェクト',
      'const make = () => ({ run: f.bind(null, a) }); const { [key]: method } = make; probe(method.call(make, null)().run(b))',
      'method.call(make, null)().run',
    ],
    [
      '変数に入れたメソッド名で呼んだ関数が返すオブジェクト',
      "const NAME = 'call'; const make = () => ({ run: f.bind(null, a) }); probe(make[NAME](null).run(b))",
      'make[NAME](null).run',
    ],
    [
      '変数に入れた apply で呼んだ関数が返すオブジェクト',
      "const NAME = 'apply'; const make = () => ({ run: f[key](null, a) }); probe(make[NAME](null, []).run(b))",
      'make[NAME](null, []).run',
    ],
  ])('%sに bind があるときは、引数を不明にする', (_name, code, callee) => {
    expect(listProbe(code, { mutable: true })).toEqual([
      { kind: 'direct', callee, thisArgument: null, arguments: null },
    ]);
  });

  it.each([
    ['動的なキーで呼んだ', 'const made = make[key](null); probe(made.run(b))', 'made.run'],
    ['束縛してから呼んだ', 'const made = make.bind(null); probe(made().run(b))', 'made().run'],
    ['そのまま呼んだ', 'const made = make(); probe(made.run(b))', 'made.run'],
    [
      '動的なキーの分割代入で取り出したメソッドで呼んだ',
      'const { [key]: method } = make; const made = method.call(make, null); probe(made.run(b))',
      'made.run',
    ],
    [
      '配列の分割代入で取り出して呼んだ',
      'const [create] = [make]; probe(create().run(b))',
      'create().run',
    ],
    [
      'リテラルの算出キーで分割代入して呼んだ',
      'const all = { 0: make }; const { [0]: create } = all; probe(create().run(b))',
      'create().run',
    ],
  ])('%s関数が bind を返さなければ、引数を不明にしない', (_name, code, callee) => {
    expect(listProbe(`const make = () => ({ run: g }); ${code}`, { mutable: true })).toEqual([
      { kind: 'direct', callee, thisArgument: null, arguments: ['b'] },
    ]);
  });

  it('リテラルの算出キーは動的なキーではないので、取り出した関数の戻り値の引数を不明にしない', () => {
    const code =
      'const make = () => g; const all = { 0: make }; const { [0]: create } = all; probe(create()(b))';

    expect(listProbe(code, { mutable: true })).toEqual([
      { kind: 'direct', callee: 'create()', thisArgument: null, arguments: ['b'] },
    ]);
  });

  it.each([
    ['Object.freeze', 'const Object = { freeze: () => ({ run: f.bind(self, a) }) };'],
    ['Object.seal', 'const Object = { seal: () => ({ run: f.bind(self, a) }) };'],
    ['Object.assign', 'const Object = { assign: () => ({ run: f.bind(self, a) }) };'],
  ])('同じ名前の変数で隠した %s は、引数を返すとみなさない', (method, declaration) => {
    expect(
      listProbe(`${declaration} const all = ${method}({ run: g }); probe(all.run(b))`),
    ).toEqual([{ kind: 'direct', callee: 'all.run', thisArgument: null, arguments: null }]);
  });

  it.each([
    ['Object.keys', 'const Object = { keys: mutate };'],
    ['Object.hasOwn', "import { Object } from './object.ts';"],
    ['Array.isArray', 'const Array = { isArray: mutate };'],
  ])('同じ名前の変数で隠した %s は、渡したオブジェクトを書き換え得る', (method, declaration) => {
    expect(
      listProbe(`${declaration} const all = { run: g }; ${method}(all); probe(all.run(b))`),
    ).toContainEqual({ kind: 'direct', callee: 'all.run', thisArgument: null, arguments: null });
  });

  it('同じ名前の型があっても、Object.freeze はビルトインとして読む', () => {
    const code =
      'interface Object {} const all = Object.freeze({ run: f.bind(self, a) }); probe(all.run(b))';
    expect(listProbe(code)).toEqual([
      { kind: 'bound', callee: 'f', thisArgument: 'self', arguments: ['a', 'b'] },
    ]);
  });

  it('同じ名前の変数で隠した Reflect.apply は、変数のメソッドの呼び出しとして読む', () => {
    const declaration = 'const Reflect = { apply: () => f.bind(self, a) };';
    expect(listProbe(`${declaration} probe(Reflect.apply(g, null, [b]))`)).toEqual([
      {
        kind: 'direct',
        callee: 'Reflect.apply',
        thisArgument: null,
        arguments: ['g', 'null', '[b]'],
      },
    ]);
    expect(listProbe(`${declaration} probe(Reflect.apply(g, null, [])(b))`)).toEqual([
      {
        kind: 'direct',
        callee: 'Reflect.apply(g, null, [])',
        thisArgument: null,
        arguments: null,
      },
    ]);
  });

  it('経路が伸び続ける 50 個の分割代入の循環でも、短い時間で停止し、元の関数の引数を不明にしない', () => {
    const keys = Array.from({ length: 50 }, (_, index) => `k${index}`);
    const values = `{ ${keys.map((key) => `${key}: f`).join(', ')} }`;
    const pattern = `{ ${keys.map((key) => `${key}: v_${key}`).join(', ')} }`;
    const code = `let all = ${values}; const ${pattern} = all; ${keys.map((key) => `all = v_${key};`).join(' ')} probe(all(b))`;
    const invocations = listProbe(code, { mutable: true });
    expect(invocations.map(({ arguments: args }) => args?.length ?? null)).toEqual([
      1,
      ...keys.map(() => null),
    ]);
  });

  it('1 つの変数の多数のプロパティを読み分けても、引数を不明にしない', () => {
    const keys = Array.from({ length: 100 }, (_, index) => `k${index}`);
    const code = `const all = { ${keys.map((key) => `${key}: f`).join(', ')} };
      const pick = (key) => { switch (key) { ${keys.map((key) => `case '${key}': return all.${key};`).join(' ')} } };
      probe(pick(name)(b))`;
    expect(listProbe(code, { mutable: true })).toEqual([
      { kind: 'direct', callee: 'pick(name)', thisArgument: null, arguments: ['b'] },
    ]);
  });

  it.each([
    [
      'Object.defineProperty の value',
      "Object.defineProperty({ run: g.bind(self, a) }, 'run', { value: f })",
    ],
    [
      '動的なキーの Object.defineProperty',
      'Object.defineProperty({ run: g.bind(self, a) }, key, { value: f })',
    ],
  ])('%s で定義して返したメソッドも、候補に含める', (_name, init) => {
    expect(listProbe(`const all = ${init}; probe(all.run(b))`)).toContainEqual({
      kind: 'direct',
      callee: 'f',
      thisArgument: null,
      arguments: ['b'],
    });
  });

  it.each([
    [
      'getter を定義した Object.defineProperty',
      "Object.defineProperty({ run: g }, 'run', { get: () => f.bind(self, a) })",
    ],
    [
      '記述子が変数の Object.defineProperty',
      "Object.defineProperty({ run: g }, 'run', descriptor)",
    ],
    [
      'Object.defineProperties',
      'Object.defineProperties({ run: g }, { run: { value: f.bind(self, a) } })',
    ],
  ])('%s が返すオブジェクトのメソッド呼び出しには、引数が不明の候補を加える', (_name, init) => {
    expect(listProbe(`const all = ${init}; probe(all.run(b))`)).toContainEqual(
      expect.objectContaining({ arguments: null }),
    );
  });

  it('Object.defineProperty で別のプロパティを定義しても、メソッドの引数を不明にしない', () => {
    const code =
      "const all = Object.defineProperty({ run: g }, 'other', descriptor); probe(all.run(b))";
    expect(listProbe(code)).toEqual([
      { kind: 'direct', callee: 'all.run', thisArgument: null, arguments: ['b'] },
    ]);
  });

  it('Object.defineProperty が返す入れ物を通した書き換えで入る関数も、候補に含める', () => {
    const code = `const all = { run: g.bind(self, a) };
      const box = Object.defineProperty({}, 'inner', { value: all }); box.inner.run = f; probe(all.run(b))`;
    expect(listProbe(code)).toContainEqual({
      kind: 'direct',
      callee: 'f',
      thisArgument: null,
      arguments: ['b'],
    });
  });

  it('呼んだ結果が bind かもしれない枝があっても、bind でない枝の引数を不明にしない', () => {
    expect(listProbe('probe((f[key] ?? make)()(b))')).toEqual([
      { kind: 'direct', callee: '(f[key] ?? make)()', thisArgument: null, arguments: null },
      { kind: 'direct', callee: '(f[key] ?? make)()', thisArgument: null, arguments: ['b'] },
    ]);
  });

  it('動的なキーで入れたオブジェクトは呼び出せないので、配列のメソッドの結果を不明にしない', () => {
    const code =
      'const rows = [first]; rows[index] = { ...rows[key] }; probe(rows.filter(a).slice(b))';
    expect(listProbe(code)).toEqual([
      { kind: 'direct', callee: 'rows.filter(a).slice', thisArgument: null, arguments: ['b'] },
    ]);
  });

  it.each([
    ['Object.freeze', 'Object.freeze({ run: f.bind(self, a) })'],
    ['Object.seal', 'Object.seal({ run: f.bind(self, a) })'],
    ['globalThis.Object.freeze', 'globalThis.Object.freeze({ run: f.bind(self, a) })'],
    ['Object.preventExtensions', 'Object.preventExtensions({ run: f.bind(self, a) })'],
    ['Object.assign の写し元', 'Object.assign({}, { run: f.bind(self, a) })'],
    ['Object.assign の写し先', 'Object.assign({ run: f.bind(self, a) }, {})'],
    ['Object.assign に展開した写し元', 'Object.assign({}, ...[{ run: f.bind(self, a) }])'],
    ['Object.defineProperties', 'Object.defineProperties({ run: f.bind(self, a) }, {})'],
    ['Object.setPrototypeOf', 'Object.setPrototypeOf({ run: f.bind(self, a) }, base)'],
    ['Object.setPrototypeOf のプロトタイプ', 'Object.setPrototypeOf({}, { run: f.bind(self, a) })'],
    ['Object.defineProperty', "Object.defineProperty({ run: f.bind(self, a) }, 'other', {})"],
  ])('%s が返すオブジェクトのメソッドも、元の関数までたどる', (_name, init) => {
    expect(listProbe(`const all = ${init}; probe(all.run(b))`)).toContainEqual({
      kind: 'bound',
      callee: 'f',
      thisArgument: 'self',
      arguments: ['a', 'b'],
    });
  });

  it.each([
    [
      '分割代入で受け取る',
      `const all = { first: f, second: g.bind(self, a) };
        const { first: one = h.bind(self) } = all; const { second: two } = all; one('1'); two('2');`,
      "one('1')",
      "two('2')",
    ],
    [
      '後から代入した',
      `const all = { first: f, second: f }; all.second = g.bind(self, a);
        all.first('1'); all.second('2');`,
      "all.first('1')",
      "all.second('2')",
    ],
  ])('%s別々のプロパティを続けて調べても、結果が混ざらない', (_name, code, first, second) => {
    const sourceCode = inspectCode(code);
    const listArguments = (marker: string) => {
      const call = sourceCode.getNodeByRangeIndex(code.indexOf(marker) + marker.length - 1);
      if (call?.type !== 'CallExpression') {
        throw new Error(`前提条件: ${marker} があるはず`);
      }
      return listPossibleInvocations(call, sourceCode).map(({ arguments: args }) =>
        args?.map((argument) => sourceCode.getText(argument)),
      );
    };
    expect(listArguments(first)).toContainEqual(["'1'"]);
    expect(listArguments(second)).toContainEqual(['a', "'2'"]);
  });

  it('同じオブジェクトの別のプロパティから入る 2 つの bind を、1 つにまとめない', () => {
    const code = `const all = { first: f.bind(self, a), second: g.bind(other, c) };
      let run; ({ first: run } = all); ({ second: run } = all); probe(run(b))`;
    expect(listProbe(code, { mutable: true })).toEqual([
      { kind: 'bound', callee: 'f', thisArgument: 'self', arguments: ['a', 'b'] },
      { kind: 'bound', callee: 'g', thisArgument: 'other', arguments: ['c', 'b'] },
    ]);
  });

  it('深いプロパティに入れた関数が bind を返すときは、引数を不明にする', () => {
    const code = `const make = () => f.bind(self, a);
      let box = { a: { b: { c: { run: make } } } }; probe(box.a.b.c.run()(b))`;
    expect(listProbe(code, { mutable: true })).toEqual([
      { kind: 'direct', callee: 'box.a.b.c.run()', thisArgument: null, arguments: null },
    ]);
  });

  it.each([
    ['プロパティへの代入', 'outside.run = f.bind(self, a); probe(outside.run(b))', 'outside.run'],
    [
      '別名越しのプロパティへの代入',
      'const all = outside; all.run = f.bind(self, a); probe(outside.run(b))',
      'outside.run',
    ],
    ['変数への代入', 'outside = f.bind(self, a); probe(outside(b))', 'outside'],
  ])('宣言のないグローバルは、%sで入る関数と元の値の両方を候補にする', (_name, code, callee) => {
    expect(listProbe(code, { mutable: true })).toEqual(
      expect.arrayContaining([
        { kind: 'bound', callee: 'f', thisArgument: 'self', arguments: ['a', 'b'] },
        { kind: 'direct', callee, thisArgument: null, arguments: ['b'] },
      ]),
    );
  });

  it('別名と元の変数の両方から届く同じ代入を、1 回だけ返す', () => {
    const code =
      'const all = outside; const alias = all; alias.run = f.bind(self, a); probe(all.run(b))';
    expect(listProbe(code)).toEqual([
      { kind: 'direct', callee: 'all.run', thisArgument: null, arguments: ['b'] },
      { kind: 'bound', callee: 'f', thisArgument: 'self', arguments: ['a', 'b'] },
    ]);
  });

  it('自分自身を入れ続ける入れ物では、引数が不明の候補を加えて止まる', () => {
    const code = 'let all = { run: f }; all = { inner: all }; all.inner.run = g; probe(all.run(b))';
    expect(listProbe(code, { mutable: true })).toContainEqual({
      kind: 'direct',
      callee: 'all.run',
      thisArgument: null,
      arguments: null,
    });
  });

  it.each([
    ['入れ物のプロパティの差し替え', 'const box = { inner: all }; box.inner = { run: g };'],
    ['別名の変数への再代入', 'let alias = all; alias = { run: g };'],
    ['写したオブジェクトへの代入', 'const copy = { ...all }; copy.run = g;'],
    ['写した先への Object.assign', 'const copy = Object.assign({}, all); copy.run = g;'],
    ['残余への代入', 'const { ...rest } = all; rest.run = g;'],
    ['別のプロパティの分割代入', 'const { other } = all; other.run = g;'],
    ['比較や型の判定', 'if (all === other || typeof all === key || !all) { all.other(); }'],
  ])('%sは、元のオブジェクトの書き換えとみなさない', (_name, statements) => {
    const code = `const all = { run: f.bind(self, a) }; ${statements} probe(all.run(b))`;
    expect(listProbe(code, { mutable: true })).toEqual([
      { kind: 'bound', callee: 'f', thisArgument: 'self', arguments: ['a', 'b'] },
    ]);
  });

  it.each([
    ['delete', 'delete all.run;'],
    ['条件式の結果の delete', 'delete (enabled ? all : other).run;'],
    ['動的なキーの delete', 'delete all[key];'],
  ])('%sで消えたプロパティを呼ぶときは、引数が不明の候補を加える', (_name, statement) => {
    const code = `const all = { __proto__: { run: g.bind(self, a) }, run: f }; ${statement} probe(all.run(b))`;
    expect(listProbe(code)).toContainEqual({
      kind: 'direct',
      callee: 'all.run',
      thisArgument: null,
      arguments: null,
    });
  });

  it('互いに別名になった変数越しの代入でも停止し、代入した関数を候補に含める', () => {
    const names = Array.from({ length: 24 }, (_, index) => `v${index}`);
    const aliases = names.flatMap((name) => names.map((other) => `${name} = ${other};`));
    const invocations = listProbe(
      `const all = {}; let ${names.join(', ')}; v0 = all; ${aliases.join(' ')} v23.run = f.bind(self, a); probe(all.run(b))`,
    );
    expect(invocations).toEqual([
      { kind: 'bound', callee: 'f', thisArgument: 'self', arguments: ['a', 'b'] },
    ]);
  });

  it('別のプロパティへの代入や、値の中への代入では、候補を増やさない', () => {
    expect(
      listProbe('const all = { run: f }; all.other = g; all.run.memo = g; probe(all.run(b))'),
    ).toEqual([{ kind: 'direct', callee: 'all.run', thisArgument: null, arguments: ['b'] }]);
  });

  it.each([
    [
      '後ろに setter がある',
      'const all = { get run() { return f.bind(self, a); }, set run(v) {} };',
    ],
    [
      '後ろに setter がある、動的な算出キーの',
      'const all = { get [key]() { return f.bind(self, a); }, set run(v) {} };',
    ],
    ['前に setter がある', 'const all = { set run(v) {}, get run() { return f.bind(self, a); } };'],
  ])('%s getter が bind を返すときは、引数を不明にする', (_name, declaration) => {
    const code = `${declaration} probe(all.run(b))`;
    const expected = [{ kind: 'direct', callee: 'all.run', thisArgument: null, arguments: null }];
    expect(listProbe(code)).toEqual(expected);
    expect(listProbe(code, { mutable: true })).toEqual(expected);
  });

  it('後ろの setter に置き換えられた値は、呼び出し先の候補に含めない', () => {
    expect(
      listProbe('const all = { run: f.bind(self, a), set run(v) {} }; probe(all.run(b))'),
    ).toEqual([{ kind: 'direct', callee: 'all.run', thisArgument: null, arguments: ['b'] }]);
  });

  it.each([
    [
      'bind を返す関数を bind',
      'const make = () => f.bind(self, a); const bound = make.bind(null); probe(bound()(b))',
      'bound()',
    ],
    [
      'bind を含むオブジェクトを返す関数を bind',
      'const make = () => ({ run: f.bind(self, a) }); const bound = make.bind(null); probe(bound().run(b))',
      'bound().run',
    ],
    [
      'bind を返す関数を 2 重に bind',
      'const make = () => f.bind(self, a); const once = make.bind(null); const twice = once.bind(null); probe(twice()(b))',
      'twice()',
    ],
  ])('%sして呼んだ結果の引数を不明にする', (_name, code, callee) => {
    expect(listProbe(code)).toEqual([
      { kind: 'direct', callee, thisArgument: null, arguments: null },
    ]);
  });

  it('大量の bind と並んでいても、追える枝の引数を不明にしない', () => {
    const noise = 'noise = g.bind(self, a); '.repeat(1100);
    const invocations = listProbe(
      `let noise; ${noise} const run = f.bind(self); probe((enabled ? noise : run)(x))`,
      { mutable: true },
    );
    expect(invocations).toEqual([
      { kind: 'direct', callee: 'noise', thisArgument: null, arguments: null },
      { kind: 'bound', callee: 'f', thisArgument: 'self', arguments: ['x'] },
    ]);
  });

  it.each([
    [1024, 1024, ['a', 'x']],
    [1025, 1, null],
  ])(
    '%i 個の bind が入る変数を呼ぶとき、候補は %i 個で、引数は %j になる',
    (count, length, args) => {
      const rebinds = 'run = f.bind(self, a); '.repeat(count);
      const invocations = listProbe(`let run; ${rebinds} probe(run(x))`, { mutable: true });
      expect(invocations).toHaveLength(length);
      expect(
        new Set(invocations.map((invocation) => JSON.stringify(invocation.arguments))),
      ).toEqual(new Set([JSON.stringify(args)]));
    },
  );

  it.each([
    ['1025 個の bind', 'run = g.bind(self, a); '.repeat(1025), 'run'],
    ['1024 個の別の関数と 1 個の bind', `${'run = g; '.repeat(1024)} run = h.bind(self, a);`, 'h'],
  ])(
    '%s が同じ変数に入っても、bind でない関数の引数を不明にしない',
    (_name, rebinds, bindCallee) => {
      const code = `let run = db.execute; ${rebinds} probe(run(x))`;
      const invocations = listProbe(code, { mutable: true });
      expect(invocations).toContainEqual({
        kind: 'direct',
        callee: 'db.execute',
        thisArgument: null,
        arguments: ['x'],
      });
      expect(invocations.at(-1)?.callee).toBe(bindCallee);
    },
  );

  it('bind の先で bind でない候補が掛け算で増える場合も、増える前に引数を不明にする', () => {
    const plain = Array.from({ length: 50 }, (_, index) => `first = f${index};`).join(' ');
    const second = 'second = first.bind(other, b); '.repeat(100);
    const invocations = listProbe(
      `let first; ${plain} first = g.bind(self, a); let second; ${second} probe(second(x))`,
      { mutable: true },
    );
    expect(invocations).toHaveLength(100);
    expect(new Set(invocations.map((invocation) => invocation.arguments))).toEqual(new Set([null]));
  });

  it('bind の候補が掛け算で増える場合は、増える前に引数を不明にする', () => {
    const first = 'first = f.bind(self, a); '.repeat(50);
    const second = 'second = first.bind(other, b); '.repeat(100);
    const invocations = listProbe(`let first; ${first} let second; ${second} probe(second(x))`, {
      mutable: true,
    });
    expect(invocations).toHaveLength(100);
    expect(invocations[0]).toEqual({
      kind: 'bound',
      callee: 'first',
      thisArgument: 'other',
      arguments: null,
    });
  });

  it('同じ変数へ何度も合流する別名の先の bind も読む', () => {
    const layers = Array.from(
      { length: 7 },
      (_, index) =>
        `const v${index + 1} = ${Array.from({ length: 9 }, (_item, branch) => `c${branch} ? v${index} : `).join('')}v${index};`,
    ).join(' ');
    expect(listProbe(`const v0 = f.bind(self, a); ${layers} probe(v7(b))`)).toEqual([
      { kind: 'bound', callee: 'f', thisArgument: 'self', arguments: ['a', 'b'] },
    ]);
  });
});

describe('listFirstArgumentCalls', () => {
  const listFirstArguments = (
    code: string,
    options?: TraceOptions,
  ): readonly (readonly string[])[] => {
    const sourceCode = inspectCode(code);
    return sourceCode.ast.body
      .flatMap((statement) =>
        statement.type === 'ExpressionStatement' ? [statement.expression] : [],
      )
      .flatMap((expression) => (expression.type === 'CallExpression' ? [expression] : []))
      .flatMap((call) => [call, call.callee])
      .flatMap((node) =>
        node.type === 'CallExpression' ? listFirstArgumentCalls(node, sourceCode, options) : [],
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
    ['let run = f.bind(self, a); run(b);', []],
    ['f();', []],
    ['f.apply(self, args);', []],
  ])('%s では、第 1 引数を渡した呼び出しだけを返す', (code, expected) => {
    expect(listFirstArguments(code)).toEqual(expected);
  });

  it.each([
    ['let a = f; let b = a.bind(self); a = b; b(x);', [['f', 'x']]],
    [
      'let obj = { run: f.bind(self, a) }; const { run = g.bind(other, b) } = obj; obj = { run: run.bind(self) }; obj.run(c);',
      [],
    ],
  ])('%s のように循環する束縛でも、第 1 引数と分かる呼び出しだけを返す', (code, expected) => {
    expect(listFirstArguments(code, { mutable: true })).toEqual(expected);
  });

  it('追跡の上限で止まった枝があっても、追える枝の第 1 引数を返す', () => {
    expect(
      listFirstArguments(
        `const v0 = g.bind(other, y); ${aliasChain(6)} const branch = enabled ? v6 : f; const run = branch.bind(self); run(x);`,
      ),
    ).toEqual([['f', 'x']]);
  });
});

describe('JSX のために足される、宣言を指す参照', () => {
  const inspectJsx = (code: string, pragma: PragmaOptions = {}) => {
    const { sourceCode, argument } = locateArgument(code, inspectCode(code, 'tsx', pragma));
    if (argument.type !== 'CallExpression') {
      throw new Error('前提条件: 呼び出し式のはず');
    }
    return { sourceCode, call: argument };
  };

  const listArguments = (code: string, pragma: PragmaOptions = {}) => {
    const { sourceCode, call } = inspectJsx(code, pragma);
    return listPossibleInvocations(call, sourceCode, { mutable: true }).map(
      (invocation) => invocation.arguments?.map((arg) => sourceCode.getText(arg)) ?? null,
    );
  };

  it.each<[string, string, string, string, PragmaOptions]>([
    ['default import', "import React from 'react';", 'React', '<i />', {}],
    ['名前空間 import', "import * as React from 'react';", 'React', '<i />', {}],
    ['default の別名 import', "import { default as React } from 'react';", 'React', '<i />', {}],
    ['フラグメントだけ', "import React from 'react';", 'React', '<>x</>', {}],
    ['jsxPragma: h', "import h from 'preact';", 'h', '<i />', { jsxPragma: 'h' }],
    [
      'jsxPragma: h の名前付き import',
      "import { h } from 'preact';",
      'h',
      '<i />',
      { jsxPragma: 'h' },
    ],
    [
      'jsxFragmentName: Frag',
      "import Frag from 'preact';",
      'Frag',
      '<>x</>',
      { jsxFragmentName: 'Frag' },
    ],
    ['@jsx h のコメントと React', "/** @jsx h */ import React from 'react';", 'React', '<i />', {}],
  ])(
    '%s でも、import から得た関数の呼び出しの引数を不明にしない',
    (_name, declaration, name, jsx, pragma) => {
      const code = `${declaration} const run = ${name}.useCallback(f, []); probe(run(a)); const View = () => ${jsx};`;

      expect(listArguments(code, pragma)).toEqual([['a']]);
    },
  );

  it.each([
    [
      'require-route-auth-middleware（直書きの openapi）',
      "const app = React.useContext(AppContext); probe(app.openapi({ method: 'get' }, handler));",
      [{ callee: 'app.openapi', arguments: ["{ method: 'get' }", 'handler'] }],
    ],
    [
      'static-api-route（openapi の中の requireRole）',
      "const app = React.useContext(AppContext); probe(app.openapi(listRoute, requireRole(['admin']), handler));",
      [{ callee: 'app.openapi', arguments: ['listRoute', "requireRole(['admin'])", 'handler'] }],
    ],
    [
      'no-raw-route-registration（動的な名前の登録）',
      "const app = React.useRef(createApp).current(); probe(app[method]('/api/x', handler));",
      [{ callee: 'app[method]', arguments: ["'/api/x'", 'handler'] }],
    ],
    [
      'no-raw-route-registration（登録ではない use の余分な報告）',
      'const store = React.useContext(StoreContext); probe(store.use(plugin));',
      [{ callee: 'store.use', arguments: ['plugin'] }],
    ],
    [
      'no-parallel-queries-in-transaction（Reflect.apply）',
      'const container = React.useContext(ContainerContext); probe(Reflect.apply(container.db.readOnlyTransaction, undefined, [ctx, run]));',
      [{ callee: 'container.db.readOnlyTransaction', arguments: ['ctx', 'run'] }],
    ],
  ])('%s の検査に渡す呼び出し先と引数を読む', (_name, body, expected) => {
    const code = `import React from 'react'; ${body} const View = () => <i />;`;
    const { sourceCode, call } = inspectJsx(code);

    expect(
      listPossibleInvocations(call, sourceCode).map((invocation) => ({
        callee: sourceCode.getText(invocation.callee),
        arguments: invocation.arguments?.map((arg) => sourceCode.getText(arg)) ?? null,
      })),
    ).toEqual(expected);
  });

  it('listFirstArgumentCalls も、React から得た値のメソッドの第 1 引数を返す', () => {
    const code =
      "import React from 'react'; const db = React.useContext(DbContext); probe(db.execute('SELECT 1')); const View = () => <i />;";
    const { sourceCode, call } = inspectJsx(code);

    expect(
      listFirstArgumentCalls(call, sourceCode).map(({ firstArgument }) =>
        sourceCode.getText(firstArgument),
      ),
    ).toEqual(["'SELECT 1'"]);
  });

  it.each([
    ['初期化の値', 'const React = { run: f.bind(self, x) };', [['x', 'a']]],
    [
      '分割代入の既定値',
      'const { React = { run: f.bind(self, x) } } = source;',
      [['x', 'a'], ['a']],
    ],
    ['再代入', 'let React = { run: f }; React = { run: f.bind(self, x) };', [['a'], ['x', 'a']]],
    [
      'プロパティへの代入',
      'const React = { run: f }; React.run = f.bind(self, x);',
      [['a'], ['x', 'a']],
    ],
    ['追えない関数への受け渡し', 'const React = { run: f }; mutate(React);', [['a'], null]],
    ['追えない使用箇所', "import React from 'react'; class Child extends React {}", [['a'], null]],
  ])('宣言を指す参照を飛ばしても、%s の結果は変わらない', (_name, declaration, expected) => {
    const code = `${declaration} probe(React.run(a)); const View = () => <i />;`;

    expect(listArguments(code)).toEqual(expected);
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
