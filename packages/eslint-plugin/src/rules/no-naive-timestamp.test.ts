import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, expect, it } from 'vitest';
import { noNaiveTimestampRule } from './no-naive-timestamp.js';

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    ecmaVersion: 2023,
    sourceType: 'module',
  },
});

ruleTester.run('no-naive-timestamp', noNaiveTimestampRule, {
  valid: [
    {
      name: 'withTimezone: true を指定した timestamp は許可される',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const col = timestamp('issued_at', { withTimezone: true });",
    },
    {
      name: '他オプションと併用して withTimezone: true を指定した場合も許可される',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const col = timestamp('issued_at', { mode: 'date', withTimezone: true });",
    },
    {
      name: 'timestamp 以外のカラム定義関数は対象外',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const col = text('invoice_number');",
    },
    {
      name: 'カラム名を省略した 1 引数構文で withTimezone: true を指定した場合は許可される',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const col = timestamp({ withTimezone: true, mode: 'date' });",
    },
    {
      name: 'drizzle 以外のモジュールから import した同名関数は対象外',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "import { timestamp } from './logger.js'; const t = timestamp('boot');",
    },
    {
      name: 'ローカルで宣言した同名関数は対象外',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const timestamp = (label: string) => label; timestamp('boot');",
    },
    {
      name: 'ローカルの関数宣言で定義した同名関数は対象外',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "function timestamp(label: string) { return label; } timestamp('boot');",
    },
    {
      name: 'pgTable コールバックの t.timestamp に withTimezone: true を指定した場合は許可される',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "import { pgTable } from 'drizzle-orm/pg-core'; const invoices = pgTable('invoices', (t) => ({ issuedAt: t.timestamp('issued_at', { withTimezone: true }) }));",
    },
    {
      name: '別名 import した timestamp に withTimezone: true を指定した場合は許可される',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "import { timestamp as ts } from 'drizzle-orm/pg-core'; const c = ts('issued_at', { withTimezone: true });",
    },
    {
      name: '名前空間 import の timestamp に withTimezone: true を指定した場合は許可される',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "import * as pg from 'drizzle-orm/pg-core'; const c = pg.timestamp('issued_at', { withTimezone: true });",
    },
    {
      name: 'スプレッドの後に withTimezone: true を指定した場合は許可される',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const col = timestamp('issued_at', { ...opts, withTimezone: true });",
    },
    {
      name: 'drizzle 以外のオブジェクトの timestamp メソッドは対象外',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const t = logger.timestamp('boot');",
    },
    {
      name: 'pgSchema().table コールバックの t.timestamp に withTimezone: true を指定した場合は許可される',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "import { pgSchema } from 'drizzle-orm/pg-core'; pgSchema('s').table('i', (t) => ({ a: t.timestamp('a', { withTimezone: true }) }));",
    },
    {
      name: 'as const を付けたオプションで withTimezone: true を指定した場合は許可される',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const col = timestamp('issued_at', { withTimezone: true } as const);",
    },
    {
      name: '1 引数形式で as const を付けたオプションに withTimezone: true を指定した場合は許可される',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const col = timestamp({ withTimezone: true } as const);",
    },
    {
      name: 'satisfies を付けたオプションで withTimezone: true を指定した場合は許可される',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const col = timestamp('issued_at', { withTimezone: true } satisfies object);",
    },
    {
      name: 'drizzle 以外の関数が返すオブジェクトの table コールバックは対象外',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const s = other('s'); s.table('i', (t) => ({ a: t.timestamp('a') }));",
    },
    {
      name: 'drizzle-orm/pg-core 以外のサブパスに似たモジュールの timestamp は対象外',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "import { timestamp } from 'drizzle-orm/pg-core-extra'; timestamp('a');",
    },
    {
      name: 'drizzle 以外の名前空間のメンバーを別名にした timestamp は対象外',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "import * as other from 'other'; const ts = other.timestamp; ts('a');",
    },
    {
      name: 'drizzle 以外の名前空間から分割代入した timestamp は対象外',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "import * as other from 'other'; const { timestamp } = other; timestamp('a');",
    },
  ],
  invalid: [
    {
      name: 'オプションなしの timestamp はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const col = timestamp('issued_at');",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: '空オブジェクトを渡した timestamp はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const col = timestamp('issued_at', {});",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: 'withTimezone: false を指定した timestamp はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const col = timestamp('issued_at', { withTimezone: false });",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: 'withTimezone に変数や式を渡した timestamp はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const col = timestamp('issued_at', { withTimezone: useTz });",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: '第 2 引数がオブジェクトリテラルでない timestamp はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const col = timestamp('issued_at', options);",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: '1 引数構文で空オブジェクトを渡した timestamp はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const col = timestamp({});",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: '1 引数構文で withTimezone: false を指定した timestamp はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const col = timestamp({ withTimezone: false });",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: '引数なしの timestamp はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const col = timestamp();",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: 'drizzle-orm/pg-core から import した timestamp のオプション省略はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "import { timestamp } from 'drizzle-orm/pg-core'; const c = timestamp('issued_at');",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: 'pgTable コールバックの t.timestamp のオプション省略はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "import { pgTable } from 'drizzle-orm/pg-core'; const invoices = pgTable('invoices', (t) => ({ issuedAt: t.timestamp('issued_at') }));",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: '別名 import した timestamp のオプション省略はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "import { timestamp as ts } from 'drizzle-orm/pg-core'; const c = ts('issued_at');",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: '名前空間 import の timestamp のオプション省略はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "import * as pg from 'drizzle-orm/pg-core'; const c = pg.timestamp('issued_at');",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: '名前空間 import の timestamp をブラケット記法で呼んだ場合もエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "import * as pg from 'drizzle-orm/pg-core'; const c = pg['timestamp']('issued_at');",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: 'drizzle の timestamp を変数に代入した別名のオプション省略はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "import { timestamp } from 'drizzle-orm/pg-core'; const ts = timestamp; const c = ts('issued_at');",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: 'withTimezone: true の後にスプレッドがある timestamp はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const col = timestamp('issued_at', { withTimezone: true, ...opts });",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: 'withTimezone を後勝ちで false に上書きした timestamp はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const col = timestamp('issued_at', { withTimezone: true, withTimezone: false });",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: 'withTimezone を計算プロパティで上書きした timestamp はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const col = timestamp('issued_at', { withTimezone: true, [key]: false });",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: 'pgTable コールバックで分割代入した timestamp のオプション省略はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "import { pgTable } from 'drizzle-orm/pg-core'; const invoices = pgTable('invoices', ({ timestamp: ts }) => ({ issuedAt: ts('issued_at') }));",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: '別スコープで同名変数に遮蔽された drizzle の timestamp 別名もエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "import { timestamp } from 'drizzle-orm/pg-core'; const ts = timestamp; const f = (timestamp: string) => ts(timestamp);",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: 'pgSchema().table コールバックの t.timestamp のオプション省略はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "import { pgSchema } from 'drizzle-orm/pg-core'; pgSchema('s').table('i', (t) => ({ a: t.timestamp('a') }));",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: '変数に束縛した pgSchema の table コールバックの t.timestamp のオプション省略はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "import { pgSchema } from 'drizzle-orm/pg-core'; const s = pgSchema('s'); s.table('i', (t) => ({ a: t.timestamp('a') }));",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: '名前空間 import の pgSchema().table コールバックの t.timestamp のオプション省略はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "import * as pg from 'drizzle-orm/pg-core'; pg.pgSchema('s').table('i', (t) => ({ a: t.timestamp('a') }));",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: 'pgTableCreator() の直接呼び出しのコールバックの t.timestamp のオプション省略はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "import { pgTableCreator } from 'drizzle-orm/pg-core'; pgTableCreator((n) => n)('i', (t) => ({ a: t.timestamp('a') }));",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: 'pgTableCreator() で作ったテーブル関数のコールバックの t.timestamp のオプション省略はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "import { pgTableCreator } from 'drizzle-orm/pg-core'; const createTable = pgTableCreator((n) => n); createTable('i', (t) => ({ a: t.timestamp('a') }));",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: 'as const を付けたオプションで withTimezone: false を指定した場合はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const col = timestamp('issued_at', { withTimezone: false } as const);",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: 'drizzle-orm/pg-core/columns/timestamp から直接 import した timestamp はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "import { timestamp } from 'drizzle-orm/pg-core/columns/timestamp'; timestamp('a');",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: 'drizzle-orm/pg-core/columns から import した timestamp はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "import { timestamp } from 'drizzle-orm/pg-core/columns'; timestamp('a');",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: 'drizzle 名前空間のメンバーを別名にした timestamp はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "import * as pg from 'drizzle-orm/pg-core'; const ts = pg.timestamp; ts('a');",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: 'drizzle 名前空間から分割代入した timestamp はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "import * as pg from 'drizzle-orm/pg-core'; const { timestamp } = pg; timestamp('a');",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: 'drizzle 名前空間から別名で分割代入した timestamp はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "import * as pg from 'drizzle-orm/pg-core'; const { timestamp: ts } = pg; ts('a');",
      errors: [{ messageId: 'requireTimezone' }],
    },
  ],
});

describe('no-naive-timestamp messages', () => {
  it('修正例と keelBaseColumns() への誘導を含む', () => {
    const message = noNaiveTimestampRule.meta.messages.requireTimezone;
    expect(message).toContain("timestamp('issued_at', { withTimezone: true })");
    expect(message).toContain('keelBaseColumns()');
  });
});
