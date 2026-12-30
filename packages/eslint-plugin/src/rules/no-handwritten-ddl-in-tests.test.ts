import { describe, expect, it } from 'vitest';
import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noHandwrittenDdlInTestsRule } from './no-handwritten-ddl-in-tests.ts';

const ruleTester = newRuleTester();

const TEST_FILE = '/repo/apps/api/src/adapter/infrastructure/db/invoice-repository.test.ts';

ruleTester.run('no-handwritten-ddl-in-tests', noHandwrittenDdlInTestsRule, {
  valid: [
    ...newBypassSnippets({
      target: "'INDEX'",
      use: (x) => `const sql = 'CREATE ' + ${x} + ' idx ON invoices (id)';`,
      filename: TEST_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
    }),
    ...newBypassSnippets({
      target: "'INDEX'",
      use: (x) => `const sql = \`CREATE \${${x}} idx ON invoices (id)\`;`,
      filename: TEST_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
    }),
    {
      name: 'drizzle-kit/api でスキーマから DDL を生成するテストは許可される',
      filename: TEST_FILE,
      code: "import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api'; const statements = await generateMigration(generateDrizzleJson({}), generateDrizzleJson(schema)); for (const s of statements) { await client.exec(s); }",
    },
    {
      name: '通常の SELECT / INSERT / DELETE 文は許可される',
      filename: TEST_FILE,
      code: "await client.exec('SELECT * FROM invoices'); await client.exec(`INSERT INTO invoices (id) VALUES (${id})`); await client.exec('DELETE FROM ' + table);",
    },
    {
      name: 'テストファイル以外は対象外',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/migrate.ts',
      code: "await client.exec('CREATE TABLE invoices (id uuid)');",
    },
    {
      name: 'packages 配下のテストは対象外',
      filename: '/repo/packages/runtime/src/scoped-repo.test.ts',
      code: "await client.exec('CREATE TABLE invoices (id uuid)');",
    },
    {
      name: 'TABLE を伴わない CREATE / DROP やテーブル名を含む識別子は許可される',
      filename: TEST_FILE,
      code: "const a = 'CREATE INDEX idx ON invoices (id)'; const b = 'drop_table_flag'; const c = 'TRUNCATE TABLE invoices';",
    },
    {
      name: 'PGlite 以外を import する apps 配下の非テストファイルは対象外',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/client.ts',
      code: "import { drizzle } from 'drizzle-orm/node-postgres'; export const ddl = 'CREATE TABLE invoices (id uuid)';",
    },
    {
      name: 'packages 配下で PGlite を import するファイルは対象外',
      filename: '/repo/packages/runtime/src/test-client.ts',
      code: "import { PGlite } from '@electric-sql/pglite'; await new PGlite().exec('CREATE TABLE invoices (id uuid)');",
    },
    {
      name: '名前が pglite に似ているだけのモジュールは PGlite とみなさない',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/helper.ts',
      code: "import { x } from '@electric-sql/pglite-tools-fake'; await x.exec('CREATE TABLE invoices (id uuid)');",
    },
    {
      name: '自己参照の再代入を 9 回並べた非 DDL 文字列も既定タイムアウト内で終了する',
      filename: TEST_FILE,
      code: [
        "let s = 'SELECT 1';",
        ...Array.from({ length: 9 }, (_, i) => `s = s + ' AND a${i} = 1';`),
        'await client.exec(s);',
      ].join('\n'),
    },
    {
      name: '40 段の倍々連結でも文字列長上限とメモ化で高速に終了する',
      filename: TEST_FILE,
      code: [
        "const a0 = 'SELECT 1';",
        ...Array.from({ length: 40 }, (_, i) => `const a${i + 1} = a${i} + a${i};`),
        'await client.exec(a40);',
      ].join('\n'),
    },
  ],
  invalid: [
    ...newBypassCases({
      target: "'TABLE'",
      use: (x) => `await client.exec('CREATE ' + ${x} + ' invoices (id uuid)');`,
      filename: TEST_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
      errors: [{ messageId: 'noHandwrittenDdl' }],
    }),
    ...newBypassCases({
      target: "'TABLE'",
      use: (x) => `await client.exec(\`CREATE \${${x}} invoices (id uuid)\`);`,
      filename: TEST_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
      errors: [{ messageId: 'noHandwrittenDdl' }],
    }),
    ...['js', 'jsx', 'mjs', 'cjs'].map((extension) => ({
      name: `.test.${extension} のテストでも手書き DDL はエラーになる`,
      filename: `/repo/apps/api/src/adapter/infrastructure/db/invoice-repository.test.${extension}`,
      code: "await client.exec('CREATE TABLE invoices (id uuid primary key)');",
      errors: [{ messageId: 'noHandwrittenDdl' as const }],
    })),
    {
      name: 'require や動的 import で PGlite を読み込むヘルパーの DDL もエラーになる',
      filename: '/repo/apps/api/test/pglite-helper.ts',
      code: "const { PGlite } = require('@electric-sql/pglite'); export const setup = async () => { const client = new PGlite(); await client.exec('CREATE TABLE invoices (id uuid)'); };",
      errors: [{ messageId: 'noHandwrittenDdl' }],
    },
    {
      name: '動的 import で PGlite を読み込むヘルパーの DDL もエラーになる',
      filename: '/repo/apps/api/test/pglite-dynamic.ts',
      code: "export const setup = async () => { const { PGlite } = await import('@electric-sql/pglite'); const client = new PGlite(); await client.exec('DROP TABLE invoices'); };",
      errors: [{ messageId: 'noHandwrittenDdl' }],
    },
    {
      name: '文字列リテラルの CREATE TABLE はエラーになる',
      filename: TEST_FILE,
      code: "await client.exec('CREATE TABLE invoices (id uuid primary key)');",
      errors: [{ messageId: 'noHandwrittenDdl' }],
    },
    {
      name: 'テンプレートリテラルの ALTER TABLE は小文字でもエラーになる',
      filename: '/repo/apps/web/src/features/invoice/list.spec.tsx',
      code: 'await client.exec(`alter table ${name} add column note text`);',
      errors: [{ messageId: 'noHandwrittenDdl' }],
    },
    {
      name: 'タグ付きテンプレート内の DROP TABLE もエラーになる',
      filename: TEST_FILE,
      code: 'await db.execute(sql`DROP TABLE IF EXISTS invoices`);',
      errors: [{ messageId: 'noHandwrittenDdl' }],
    },
    {
      name: '文字列連結で分割した CREATE TABLE は連結全体で 1 件のエラーになる',
      filename: TEST_FILE,
      code: "await client.exec('CREATE ' + 'TABLE ' + name + ' (id uuid)');",
      errors: [{ messageId: 'noHandwrittenDdl' }],
    },
    {
      name: 'テンプレートリテラルと文字列の連結もエラーになる',
      filename: '/repo/apps/api/test/setup.test.mts',
      code: "const ddl = `DROP` + ' TABLE invoices';",
      errors: [{ messageId: 'noHandwrittenDdl' }],
    },
    {
      name: 'apps 配下で PGlite を値 import する共有ヘルパーの DDL はエラーになる',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/pglite-test-client.ts',
      code: "import { PGlite } from '@electric-sql/pglite'; export const createTestClient = async () => { const client = new PGlite(); await client.exec('CREATE TABLE invoices (id uuid primary key)'); return client; };",
      errors: [{ messageId: 'noHandwrittenDdl' }],
    },
    {
      name: 'PGlite を型 import するだけの setup ファイルの DDL もエラーになる',
      filename: '/repo/apps/api/vitest.setup.ts',
      code: "import type { PGlite } from '@electric-sql/pglite'; export const setup = async (client: PGlite) => { await client.exec('ALTER TABLE invoices ADD COLUMN note text'); };",
      errors: [{ messageId: 'noHandwrittenDdl' }],
    },
    {
      name: 'PGlite のサブパス import でも対象になり、DDL が import より前にあってもエラーになる',
      filename: '/repo/apps/api/test/db.ts',
      code: "export const ddl = 'DROP TABLE invoices'; import { vector } from '@electric-sql/pglite/vector';",
      errors: [{ messageId: 'noHandwrittenDdl' }],
    },
    {
      name: 'CREATE TEMP TABLE と CREATE UNLOGGED TABLE もエラーになる',
      filename: TEST_FILE,
      code: "await client.exec('CREATE TEMP TABLE invoices (id uuid)'); await client.exec('CREATE UNLOGGED TABLE invoices (id uuid)'); await client.exec('create global temporary table t (id uuid)');",
      errors: [
        { messageId: 'noHandwrittenDdl' },
        { messageId: 'noHandwrittenDdl' },
        { messageId: 'noHandwrittenDdl' },
      ],
    },
    {
      name: 'テンプレートリテラル内の静的な文字列式を展開して 1 件のエラーになる',
      filename: TEST_FILE,
      code: "await client.exec(`CREATE ${'TABLE'} invoices (id uuid)`); await client.exec(`${`DROP ${'TABLE'}`} x`);",
      errors: [{ messageId: 'noHandwrittenDdl' }, { messageId: 'noHandwrittenDdl' }],
    },
    {
      name: '自己参照の再代入を 9 回並べた組み立てで CREATE と TABLE をつなぐと高速にエラーになる',
      filename: TEST_FILE,
      code: [
        "let s = 'CREATE ';",
        ...Array.from({ length: 9 }, () => "s = s + ' ';"),
        "await client.exec(s + 'TABLE invoices (id uuid)');",
      ].join('\n'),
      errors: [{ messageId: 'noHandwrittenDdl' }],
    },
  ],
});

describe('no-handwritten-ddl-in-tests のエラーメッセージ', () => {
  it('drizzle-kit/api の generateDrizzleJson / generateMigration を案内する', () => {
    const message = noHandwrittenDdlInTestsRule.meta.messages.noHandwrittenDdl;
    expect(message).toContain('drizzle-kit/api');
    expect(message).toContain('generateDrizzleJson');
    expect(message).toContain('generateMigration');
  });
});
