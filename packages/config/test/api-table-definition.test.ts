import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import { newKeelEslintConfig } from '../presets/eslint.config.mjs';

const TABLE_MESSAGE = 'pgTable / pgTableCreator を直接使わず';
const REFERENCES_MESSAGE = '単一列の外部キー（.references()）は';

const SCHEMA_PATH = 'apps/api/src/adapter/infrastructure/db/schema.ts';

const GUARDED_PATHS: readonly string[] = [
  SCHEMA_PATH,
  'apps/api/src/adapter/infrastructure/db/client.ts',
  'apps/api/src/adapter/infrastructure/db/client.type.ts',
  'apps/api/src/domain/invoice.type.ts',
  'apps/api/src/qa-main.ts',
];

const UNGUARDED_PATHS: readonly string[] = [
  'apps/api/src/adapter/infrastructure/db/schema.test.ts',
  'apps/api/src/__qa/schema.ts',
  'apps/api/src/__qa/schema.test.ts',
];

const eslint = new ESLint({
  cwd: '/repo',
  overrideConfigFile: true,
  overrideConfig: newKeelEslintConfig(),
});

const countHits = async (
  code: string,
  filePath: string,
  ruleId: string,
  fragment: string,
): Promise<number> => {
  const results = await eslint.lintText(code, { filePath: `/repo/${filePath}` });
  return results
    .flatMap(({ messages }) => messages)
    .filter((message) => message.ruleId === ruleId && message.message.includes(fragment)).length;
};

const countTableHits = (code: string, filePath: string): Promise<number> =>
  countHits(code, filePath, 'no-restricted-imports', TABLE_MESSAGE);

const countReferencesHits = (code: string, filePath: string): Promise<number> =>
  countHits(code, filePath, 'no-restricted-syntax', REFERENCES_MESSAGE);

const listHits = (
  paths: readonly string[],
  count: (filePath: string) => Promise<number>,
): Promise<readonly (readonly [string, number])[]> =>
  Promise.all(
    paths.map(
      async (filePath): Promise<readonly [string, number]> => [filePath, await count(filePath)],
    ),
  );

const newExpectedHits = (paths: readonly string[], hits: number) =>
  paths.map((filePath) => [filePath, hits]);

const TABLE_IMPORT = "import { pgTable } from 'drizzle-orm/pg-core';\nexport const f = pgTable;\n";

const REFERENCES_CALL = 'export const c = col().references(() => clients.id);\n';

describe('api-table-definition: 素の pgTable / pgTableCreator の import の禁止', () => {
  it.each([
    ['pgTable', TABLE_IMPORT],
    [
      'pgTableCreator',
      "import { pgTableCreator } from 'drizzle-orm/pg-core';\nexport const f = pgTableCreator;\n",
    ],
    [
      '別名 import',
      "import { pgTable as table } from 'drizzle-orm/pg-core';\nexport const f = table;\n",
    ],
    [
      '文字列名の import',
      "import { 'pgTable' as table } from 'drizzle-orm/pg-core';\nexport const f = table;\n",
    ],
    [
      'カラム関数と並べた import',
      "import { index, pgTable, text } from 'drizzle-orm/pg-core';\nexport const f = [index, pgTable, text];\n",
    ],
    [
      '名前空間 import',
      "import * as pg from 'drizzle-orm/pg-core';\nexport const f = pg.pgTable;\n",
    ],
    ['再 export', "export { pgTable } from 'drizzle-orm/pg-core';\n"],
    ['別名の再 export', "export { pgTable as table } from 'drizzle-orm/pg-core';\n"],
    ['すべての再 export', "export * from 'drizzle-orm/pg-core';\n"],
    [
      'サブパス drizzle-orm/pg-core/table',
      "import { pgTable } from 'drizzle-orm/pg-core/table';\nexport const f = pgTable;\n",
    ],
    ['ルートの drizzle-orm', "import { pgTable } from 'drizzle-orm';\nexport const f = pgTable;\n"],
    [
      'ルートの drizzle-orm の pgTableCreator',
      "import { pgTableCreator } from 'drizzle-orm';\nexport const f = pgTableCreator;\n",
    ],
  ])('__qa 以外の apps/api/src の本番コードで禁止する: %s', async (_label, code) => {
    expect(await listHits(GUARDED_PATHS, (filePath) => countTableHits(code, filePath))).toEqual(
      newExpectedHits(GUARDED_PATHS, 1),
    );
  });

  it.each([
    "import pg = require('drizzle-orm/pg-core');\nexport const f = pg.pgTable;\n",
    "import pg = require('drizzle-orm/pg-core/table');\nexport const f = pg.pgTable;\n",
    "import pg = require('drizzle-orm');\nexport const f = pg;\n",
  ])('require による import 代入も禁止する: %s', async (code) => {
    expect(
      await listHits(GUARDED_PATHS, (filePath) =>
        countHits(code, filePath, 'no-restricted-syntax', TABLE_MESSAGE),
      ),
    ).toEqual(newExpectedHits(GUARDED_PATHS, 1));
  });

  it.each([
    "import type pg = require('drizzle-orm/pg-core');\nexport type F = typeof pg.pgTable;\n",
    "import pg = require('drizzle-orm/node-postgres');\nexport const f = pg;\n",
  ])('型だけの import 代入と、テーブル定義を含まないモジュールは誤検知しない: %s', async (code) => {
    expect(
      await listHits(GUARDED_PATHS, (filePath) =>
        countHits(code, filePath, 'no-restricted-syntax', TABLE_MESSAGE),
      ),
    ).toEqual(newExpectedHits(GUARDED_PATHS, 0));
  });

  it('pgTable と pgTableCreator を並べた import は、名前ごとに指摘する', async () => {
    expect(
      await countTableHits(
        "import { pgTable, pgTableCreator } from 'drizzle-orm/pg-core';\nexport const f = [pgTable, pgTableCreator];\n",
        SCHEMA_PATH,
      ),
    ).toBe(2);
  });

  it.each([
    [
      '型だけの import',
      "import type { pgTable } from 'drizzle-orm/pg-core';\nexport type F = typeof pgTable;\n",
    ],
    [
      'カラム関数とインデックスの import',
      "import { index, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';\nexport const f = [index, text, uniqueIndex, uuid];\n",
    ],
    [
      '演算子の import',
      "import { desc, ilike, isNull, sql } from 'drizzle-orm';\nexport const f = [desc, ilike, isNull, sql];\n",
    ],
    [
      'keelTable と keelIdempotencyTable の import',
      "import { keelIdempotencyTable, keelTable } from '@keel/runtime/table';\nexport const f = [keelIdempotencyTable, keelTable];\n",
    ],
    [
      '別モジュールの同名の関数',
      "import { pgTable } from './local.ts';\nexport const f = pgTable;\n",
    ],
  ])('誤検知しない: %s', async (_label, code) => {
    expect(await listHits(GUARDED_PATHS, (filePath) => countTableHits(code, filePath))).toEqual(
      newExpectedHits(GUARDED_PATHS, 0),
    );
  });

  it('テストと __qa では許可する', async () => {
    expect(
      await listHits(UNGUARDED_PATHS, (filePath) => countTableHits(TABLE_IMPORT, filePath)),
    ).toEqual(newExpectedHits(UNGUARDED_PATHS, 0));
  });
});

describe('api-table-definition: 単一列の外部キー .references() の禁止', () => {
  it.each([
    ['ドット呼び出し', REFERENCES_CALL],
    ['ブラケット記法', "export const c = col()['references'](() => clients.id);\n"],
    [
      '補間のないテンプレートリテラルのキー',
      'export const c = col()[`references`](() => clients.id);\n',
    ],
    ['オプショナルメンバー', 'export const c = col()?.references(() => clients.id);\n'],
    ['オプショナル呼び出し', 'export const c = col().references?.(() => clients.id);\n'],
    ['括弧付きのオプショナル', 'export const c = (col()?.references)(() => clients.id);\n'],
    [
      'satisfies を挟んだ呼び出し',
      'export const c = (col().references satisfies unknown)(() => clients.id);\n',
    ],
    [
      'satisfies とオプショナルを挟んだ呼び出し',
      'export const c = (col()?.references satisfies unknown)(() => clients.id);\n',
    ],
    [
      '後ろにメソッドを続けた呼び出し',
      "export const c = col().references(() => clients.id, { onDelete: 'cascade' }).notNull();\n",
    ],
  ])('__qa 以外の apps/api/src の本番コードで禁止する: %s', async (_label, code) => {
    expect(
      await listHits(GUARDED_PATHS, (filePath) => countReferencesHits(code, filePath)),
    ).toEqual(newExpectedHits(GUARDED_PATHS, 1));
  });

  it.each([
    ['プロパティの読み取り', 'export const c = invoice.references;\n'],
    ['読み取った値のメソッド呼び出し', 'export const c = invoice.references.map(String);\n'],
    ['同名の関数の呼び出し', 'export const c = references(invoice);\n'],
    [
      'tenantRef の呼び出し',
      "import { tenantRef } from '@keel/runtime/table';\nexport const c = tenantRef(clients, 'client_id');\n",
    ],
  ])('誤検知しない: %s', async (_label, code) => {
    expect(
      await listHits(GUARDED_PATHS, (filePath) => countReferencesHits(code, filePath)),
    ).toEqual(newExpectedHits(GUARDED_PATHS, 0));
  });

  it('テストと __qa では許可する', async () => {
    expect(
      await listHits(UNGUARDED_PATHS, (filePath) => countReferencesHits(REFERENCES_CALL, filePath)),
    ).toEqual(newExpectedHits(UNGUARDED_PATHS, 0));
  });
});
