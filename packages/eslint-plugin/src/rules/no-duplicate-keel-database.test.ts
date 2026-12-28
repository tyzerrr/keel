import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';
import { noDuplicateKeelDatabaseRule } from './no-duplicate-keel-database.ts';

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

ruleTester.run('no-duplicate-keel-database', noDuplicateKeelDatabaseRule, {
  valid: [
    {
      name: '1 回だけ createKeelDatabase(rawDb) を呼んで共有するコンテナは許可される',
      filename: '/repo/apps/api/src/adapter/di/container.ts',
      code: "import { createKeelDatabase } from '@keel/runtime'; export const createAppContainer = (rawDb) => { const db = createKeelDatabase(rawDb); return { db, clientRepository: createClientRepository(db) }; };",
    },
    {
      name: '別々のコンテナ関数が各自の rawDb 引数で 1 回ずつ呼ぶ記述は許可される',
      filename: '/repo/apps/api/src/adapter/di/container.ts',
      code: "import { createKeelDatabase } from '@keel/runtime'; export const createProd = (rawDb) => createKeelDatabase(rawDb); export const createQa = (rawDb) => createKeelDatabase(rawDb);",
    },
    {
      name: '別の接続変数 (primaryDb と replicaDb) に対する呼び出しは許可される',
      filename: '/repo/apps/api/src/adapter/di/container.ts',
      code: "import { createKeelDatabase } from '@keel/runtime'; export const create = (primaryDb, replicaDb) => ({ primary: createKeelDatabase(primaryDb), replica: createKeelDatabase(replicaDb) });",
    },
    {
      name: 'di ディレクトリ外のファイルやテストファイルは対象外',
      filename: '/repo/apps/api/src/adapter/di/container.test.ts',
      code: "import { createKeelDatabase } from '@keel/runtime'; export const create = (rawDb) => ({ a: createKeelDatabase(rawDb), b: createKeelDatabase(rawDb) });",
    },
    {
      name: '無関係なモジュールの createKeelDatabase は対象外',
      filename: '/repo/apps/api/src/adapter/di/container.ts',
      code: "import { createKeelDatabase } from './local'; export const create = (rawDb) => ({ a: createKeelDatabase(rawDb), b: createKeelDatabase(rawDb) });",
    },
  ],
  invalid: [
    {
      name: '同一関数内で createKeelDatabase(rawDb) を 2 回呼ぶとエラーになる',
      filename: '/repo/apps/api/src/adapter/di/container.ts',
      code: "import { createKeelDatabase } from '@keel/runtime'; export const createAppContainer = (rawDb) => ({ db: createKeelDatabase(rawDb), clientRepository: createClientRepository(createKeelDatabase(rawDb)) });",
      errors: [{ messageId: 'duplicateKeelDatabase' }],
    },
    {
      name: 'const エイリアスや分割代入・名前空間・別名 import 越しの重複呼び出しもエラーになる',
      filename: '/repo/apps/api/src/adapter/di/container.ts',
      code: "import { createKeelDatabase as makeDb } from '@keel/runtime'; import * as rt from '@keel/runtime'; export const create = (deps) => { const poolA = deps.rawDb; const { rawDb: poolB } = deps; return { a: makeDb(poolA), b: rt.createKeelDatabase(poolB) }; };",
      errors: [{ messageId: 'duplicateKeelDatabase' }],
    },
    {
      name: 'ネストしたクロージャ内での同一接続に対する重複呼び出しもエラーになる',
      filename: '/repo/apps/api/src/adapter/di/container.ts',
      code: "import { createKeelDatabase } from '@keel/runtime'; export const create = (rawDb) => { const db = createKeelDatabase(rawDb); const lazy = () => createKeelDatabase(rawDb); return { db, lazy }; };",
      errors: [{ messageId: 'duplicateKeelDatabase' }],
    },
    {
      name: '.call / .apply / .bind による間接呼び出しはエラーになる',
      filename: '/repo/apps/api/src/adapter/di/container.ts',
      code: "import { createKeelDatabase } from '@keel/runtime'; export const create = (rawDb) => createKeelDatabase.call(null, rawDb);",
      errors: [{ messageId: 'duplicateKeelDatabase' }],
    },
    {
      name: '同一式 (getDb()) の重複呼び出しもエラーになる',
      filename: '/repo/apps/api/src/adapter/di/container.ts',
      code: "import { createKeelDatabase } from '@keel/runtime'; export const create = () => ({ a: createKeelDatabase(getDb()), b: createKeelDatabase(getDb()) });",
      errors: [{ messageId: 'duplicateKeelDatabase' }],
    },
  ],
});
