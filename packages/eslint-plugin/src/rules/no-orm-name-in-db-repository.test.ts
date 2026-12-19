import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';
import { noOrmNameInDbRepositoryRule } from './no-orm-name-in-db-repository.js';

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

ruleTester.run('no-orm-name-in-db-repository', noOrmNameInDbRepositoryRule, {
  valid: [
    {
      name: 'ドメイン名ベースの repository ファイルと export は許可される',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
      code: 'export function createClientRepository() { return {}; }',
    },
    {
      name: 'repository 以外の db/client.ts での drizzleClient は許可される',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/client.ts',
      code: 'export const drizzleClient = {};',
    },
    {
      name: 'ORM 名を含まない re-export は許可される',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/repositories/index.ts',
      code: 'export { createClientRepository } from "./impl.js";',
    },
    {
      name: 'db/schema.ts での drizzleSchema は許可される',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/schema.ts',
      code: 'export const drizzleSchema = {};',
    },
    {
      name: 'reporting/ ディレクトリは repo 語と誤判定しない',
      filename: '/repo/apps/api/src/adapter/infrastructure/reporting/drizzle-client.ts',
      code: 'export const drizzleClient = 1;',
    },
    {
      name: 'report-export/ ディレクトリは repo 語と誤判定しない',
      filename: '/repo/apps/api/src/adapter/infrastructure/report-export/prisma-client.ts',
      code: 'export const prismaClient = 1;',
    },
    {
      name: 'drizzleReportClient のような report を含む識別子は誤判定しない',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/client.ts',
      code: 'export const drizzleReportClient = 1;',
    },
    {
      name: 'drizzleReposition のような reposition を含む識別子は誤判定しない',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/client.ts',
      code: 'export const drizzleReposition = 1;',
    },
    {
      name: 'apps/api/src/adapter/infrastructure 以外のファイルは対象外',
      filename: '/repo/packages/runtime/src/repositories/drizzle-client-repository.ts',
      code: 'export const createDrizzleClientRepository = () => ({});',
    },
  ],
  invalid: [
    {
      name: 'repositories 配下のファイル名に drizzle を含むとエラー',
      filename:
        '/repo/apps/api/src/adapter/infrastructure/db/repositories/drizzle-client-repository.ts',
      code: 'export function createClientRepository() { return {}; }',
      errors: [
        {
          messageId: 'ormInFilename',
          data: {
            relPath: 'adapter/infrastructure/db/repositories/drizzle-client-repository.ts',
            orm: 'drizzle',
          },
        },
      ],
    },
    {
      name: 'repository の関数 export に Drizzle を含むとエラー',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
      code: 'export function createDrizzleClientRepository() { return {}; }',
      errors: [
        {
          messageId: 'ormInExport',
          data: { name: 'createDrizzleClientRepository', orm: 'Drizzle' },
        },
      ],
    },
    {
      name: 'repository の定数 export に Prisma を含むとエラー',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/repositories/invoice-repository.ts',
      code: 'export const PrismaInvoiceRepository = {};',
      errors: [
        {
          messageId: 'ormInExport',
          data: { name: 'PrismaInvoiceRepository', orm: 'Prisma' },
        },
      ],
    },
    {
      name: 'export default 識別子に ORM 名を含むとエラー',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
      code: 'const createDrizzleClientRepository = () => ({}); export default createDrizzleClientRepository;',
      errors: [
        {
          messageId: 'ormInExport',
          data: { name: 'createDrizzleClientRepository', orm: 'Drizzle' },
        },
      ],
    },
    {
      name: 'オブジェクト分割代入と rest による export に ORM 名を含むとエラー',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
      code: 'const bundle = { a: {} }; export const { a: drizzleRepo, ...prismaRest } = bundle;',
      errors: [
        { messageId: 'ormInExport', data: { name: 'drizzleRepo', orm: 'drizzle' } },
        { messageId: 'ormInExport', data: { name: 'prismaRest', orm: 'prisma' } },
      ],
    },
    {
      name: '配列分割代入とデフォルト値による export に ORM 名を含むとエラー',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
      code: 'const list = [{}]; export const [kyselyRepo = {}] = list;',
      errors: [{ messageId: 'ormInExport', data: { name: 'kyselyRepo', orm: 'kysely' } }],
    },
    {
      name: 'export * as による名前空間再エクスポートに ORM 名を含むとエラー',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
      code: 'export * as drizzleClientRepository from "./impl.js";',
      errors: [
        {
          messageId: 'ormInExport',
          data: { name: 'drizzleClientRepository', orm: 'drizzle' },
        },
      ],
    },
    {
      name: '別名 export 元のローカル名に ORM 名を含むとエラー',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
      code: 'const createDrizzleRepo = () => ({}); export { createDrizzleRepo as createRepo };',
      errors: [{ messageId: 'ormInExport', data: { name: 'createDrizzleRepo', orm: 'Drizzle' } }],
    },
    {
      name: '文字列リテラル別名 export に ORM 名を含むとエラー',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
      code: 'const repo = {}; export { repo as "drizzleRepo" };',
      errors: [{ messageId: 'ormInExport', data: { name: 'drizzleRepo', orm: 'drizzle' } }],
    },
    {
      name: 'infrastructure/repositories 直下のファイル名に ORM 名を含むとエラー',
      filename:
        '/repo/apps/api/src/adapter/infrastructure/repositories/drizzle-client-repository.ts',
      code: 'export const createClientRepository = () => ({});',
      errors: [{ messageId: 'ormInFilename' }],
    },
    {
      name: 'infrastructure 直下の repository ファイル名に ORM 名を含むとエラー',
      filename: '/repo/apps/api/src/adapter/infrastructure/prisma-client-repository.ts',
      code: 'export const createClientRepository = () => ({});',
      errors: [{ messageId: 'ormInFilename' }],
    },
    {
      name: 'repos/ 配下のファイル名に ORM 名を含むとエラー',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/repos/drizzle-client.ts',
      code: 'export const createClientRepository = () => ({});',
      errors: [{ messageId: 'ormInFilename' }],
    },
    {
      name: 'repos/ 配下の export に ORM 名を含むとエラー',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/repos/client.ts',
      code: 'export const createDrizzleClientRepository = () => ({});',
      errors: [{ messageId: 'ormInExport' }],
    },
    {
      name: 'ディレクトリ名と export の両方に ORM 名を含むと両方エラー',
      filename: '/repo/apps/api/src/adapter/infrastructure/drizzle-repositories/client.ts',
      code: 'export const createDrizzleClientRepository = () => ({});',
      errors: [{ messageId: 'ormInFilename' }, { messageId: 'ormInExport' }],
    },
    {
      name: 'ファイル名に repo がなくても export 名に repository 語と ORM 名があればエラー',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/client-store.ts',
      code: 'export const createDrizzleClientRepository = () => ({});',
      errors: [{ messageId: 'ormInExport' }],
    },
    {
      name: 'repos/drizzle-client-repo.ts はエラー',
      filename: '/repo/apps/api/src/adapter/infrastructure/repos/drizzle-client-repo.ts',
      code: 'export const createClientRepository = () => ({});',
      errors: [{ messageId: 'ormInFilename' }],
    },
    {
      name: 'reporting/ 配下でも export 名に Repository 語と ORM 名があればエラー',
      filename: '/repo/apps/api/src/adapter/infrastructure/reporting/client.ts',
      code: 'export const drizzleClientRepository = 1;',
      errors: [{ messageId: 'ormInExport' }],
    },
    {
      name: 'スネークケースの drizzle_client_repo もエラー',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/client.ts',
      code: 'export const drizzle_client_repo = 1;',
      errors: [{ messageId: 'ormInExport' }],
    },
    {
      name: '大文字連続を含む PrismaDBRepo もエラー',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/client.ts',
      code: 'export const PrismaDBRepo = 1;',
      errors: [{ messageId: 'ormInExport' }],
    },
    {
      name: 'Windows パス区切りの repository ファイル名も検出される',
      filename:
        'C:\\repo\\apps\\api\\src\\adapter\\infrastructure\\db\\repositories\\typeorm-client-repository.ts',
      code: 'export const newClientRepository = () => ({});',
      errors: [
        {
          messageId: 'ormInFilename',
          data: {
            relPath: 'adapter/infrastructure/db/repositories/typeorm-client-repository.ts',
            orm: 'typeorm',
          },
        },
      ],
    },
  ],
});
