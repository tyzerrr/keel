import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { z as foreignZod } from '../node_modules/zod/index.cjs';
import { listInputKinds, readSchemaDef, readSchemaKind } from './keel-route-schema.ts';

const NON_SCHEMAS: readonly (readonly [string, unknown])[] = [
  ['undefined', undefined],
  ['null', null],
  ['文字列', 'ZodString'],
  ['_def のないオブジェクト', { typeName: 'ZodString' }],
];

describe('readSchemaDef', () => {
  it('スキーマの定義を、複製せずにそのまま返す', () => {
    const schema = z.string();

    expect(readSchemaDef(schema)).toBe(Reflect.get(schema, '_def'));
  });

  it.each(NON_SCHEMAS)('スキーマでない値（%s）には undefined を返す', (_name, value) => {
    expect(readSchemaDef(value)).toBeUndefined();
  });
});

describe('readSchemaKind', () => {
  it.each<readonly [string, unknown]>([
    ['ZodString', z.string()],
    ['ZodOptional', z.string().optional()],
    ['ZodArray', foreignZod.array(foreignZod.string())],
  ])('一番外側の種類 %s を返す', (kind, schema) => {
    expect(readSchemaKind(schema)).toBe(kind);
  });

  it.each([...NON_SCHEMAS, ['種類のない定義', { _def: {} }] as const])(
    'スキーマでない値（%s）は「不明な型」とする',
    (_name, value) => {
      expect(readSchemaKind(value)).toBe('不明な型');
    },
  );
});

describe('listInputKinds', () => {
  const Tags = z.array(z.string());

  it.each<readonly [string, z.ZodTypeAny]>([
    ['包みなし', Tags],
    ['optional', Tags.optional()],
    ['nullable', Tags.nullable()],
    ['default', Tags.default([])],
    ['catch', Tags.catch([])],
    ['readonly', Tags.readonly()],
    ['brand', Tags.brand<'Tags'>()],
    ['refine', Tags.refine(() => true)],
    ['transform', Tags.transform((values) => values.length)],
    ['重ねた包み', Tags.brand<'Tags'>().nullable().optional().readonly()],
    ['別インスタンスの Zod', foreignZod.array(foreignZod.string()).optional()],
  ])('%sの内側の種類を返す', (_name, schema) => {
    expect(listInputKinds(schema)).toEqual(['ZodArray']);
  });

  it('pipe は、入力を受け取る側だけをたどる', () => {
    expect(listInputKinds(z.string().pipe(z.lazy(() => z.string())))).toEqual(['ZodString']);
  });

  it('union は、入れ子も含めて全部の選択肢を順に並べる', () => {
    expect(
      listInputKinds(z.union([z.literal('all'), z.union([Tags.optional(), z.number()])])),
    ).toEqual(['ZodLiteral', 'ZodArray', 'ZodNumber']);
  });

  it.each<readonly [string, z.ZodTypeAny]>([
    ['ZodLazy', z.lazy(() => Tags)],
    ['ZodIntersection', Tags.and(Tags)],
    ['ZodObject', z.object({ tags: Tags })],
  ])('%s の中身はたどらない', (kind, schema) => {
    expect(listInputKinds(schema)).toEqual([kind]);
  });

  it('スキーマでない値は「不明な型」とする', () => {
    expect(listInputKinds(undefined)).toEqual(['不明な型']);
  });
});
