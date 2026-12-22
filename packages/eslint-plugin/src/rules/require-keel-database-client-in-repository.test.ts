import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';
import { requireKeelDatabaseClientInRepositoryRule } from './require-keel-database-client-in-repository.ts';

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

ruleTester.run(
  'require-keel-database-client-in-repository',
  requireKeelDatabaseClientInRepositoryRule,
  {
    valid: [
      {
        name: 'KeelDatabaseClient と createScopedRepo を使うリポジトリは許可される',
        filename: '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
        code: "import type { KeelDatabaseClient, ScopedQueryResultHKT } from '@keel/runtime'; import { createScopedRepo } from '@keel/runtime'; export const createClientRepository = <TQueryResult extends ScopedQueryResultHKT>(db: KeelDatabaseClient<TQueryResult, typeof schema>) => ({ findById: (ctx, id) => createScopedRepo(db(ctx), ctx, clientsTable).findById(id) });",
      },
      {
        name: 'KeelDatabaseResolver を使うリポジトリは許可される',
        filename: '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
        code: "import type { KeelDatabaseResolver } from '@keel/runtime'; export const createRepo = (db: KeelDatabaseResolver) => ({ db });",
      },
      {
        name: 'テストファイルは対象外',
        filename:
          '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.test.ts',
        code: "import type { ScopedRepoDb } from '@keel/runtime'; export type T = ScopedRepoDb;",
      },
      {
        name: 'adapter/infrastructure/db/client.ts は対象外',
        filename: '/repo/apps/api/src/adapter/infrastructure/db/client.ts',
        code: "import type { NodePgDatabase } from 'drizzle-orm/node-postgres'; export type AppDatabase = NodePgDatabase;",
      },
    ],
    invalid: [
      {
        name: 'ScopedRepoDb の import と型参照は重複なく 1 回報告される',
        filename: '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
        code: "import type { ScopedQueryResultHKT, ScopedRepoDb } from '@keel/runtime'; import { createScopedRepo } from '@keel/runtime'; export const createClientRepository = <TQueryResult extends ScopedQueryResultHKT>(db: ScopedRepoDb<TQueryResult, typeof schema>) => ({ findById: (ctx, id) => createScopedRepo(db, ctx, clientsTable).findById(id) });",
        errors: [{ messageId: 'rawDbTypeInRepository', data: { name: 'ScopedRepoDb' } }],
      },
      {
        name: '別名 import と ScopedRepoTransaction / AppDatabase / PgDatabase / NodePgDatabase / PgliteDatabase も検出される',
        filename: '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
        code: "import type { ScopedRepoTransaction as Tx, AppDatabase, PgDatabase, NodePgDatabase, PgliteDatabase } from './types.ts'; export type A = Tx;",
        errors: [
          { messageId: 'rawDbTypeInRepository', data: { name: 'ScopedRepoTransaction' } },
          { messageId: 'rawDbTypeInRepository', data: { name: 'AppDatabase' } },
          { messageId: 'rawDbTypeInRepository', data: { name: 'PgDatabase' } },
          { messageId: 'rawDbTypeInRepository', data: { name: 'NodePgDatabase' } },
          { messageId: 'rawDbTypeInRepository', data: { name: 'PgliteDatabase' } },
        ],
      },
      {
        name: '名前空間参照・再 export・TSImportType・アンビエント型参照も検出される',
        filename: '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
        code: "import type * as rt from '@keel/runtime'; export type { ScopedRepoDb } from '@keel/runtime'; export type A = rt.ScopedRepoDb; export type B = import('drizzle-orm/pg-core').PgDatabase; export type C = AppDatabase;",
        errors: [
          { messageId: 'rawDbTypeInRepository', data: { name: 'ScopedRepoDb' } },
          { messageId: 'rawDbTypeInRepository', data: { name: 'ScopedRepoDb' } },
          { messageId: 'rawDbTypeInRepository', data: { name: 'PgDatabase' } },
          { messageId: 'rawDbTypeInRepository', data: { name: 'AppDatabase' } },
        ],
      },
      {
        name: 'PgTransaction / NodePgTransaction / PgliteTransaction も検出される',
        filename: '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
        code: "import type { PgTransaction } from 'drizzle-orm/pg-core'; import type { NodePgTransaction } from 'drizzle-orm/node-postgres'; import type { PgliteTransaction } from 'drizzle-orm/pglite';",
        errors: [
          { messageId: 'rawDbTypeInRepository', data: { name: 'PgTransaction' } },
          { messageId: 'rawDbTypeInRepository', data: { name: 'NodePgTransaction' } },
          { messageId: 'rawDbTypeInRepository', data: { name: 'PgliteTransaction' } },
        ],
      },
      {
        name: 'repositories 配下の型ファイル (*.type.ts) での生 DB 型参照も検出される',
        filename:
          '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.type.ts',
        code: "import type { AppDatabase } from '../client.ts'; export type CreateClientRepository = (db: AppDatabase) => unknown;",
        errors: [{ messageId: 'rawDbTypeInRepository', data: { name: 'AppDatabase' } }],
      },
    ],
  },
);
