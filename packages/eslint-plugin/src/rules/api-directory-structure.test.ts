import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';
import { apiDirectoryStructureRule } from './api-directory-structure.ts';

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

ruleTester.run('api-directory-structure', apiDirectoryStructureRule, {
  valid: [
    {
      name: 'domain 配下は許可される',
      filename: '/repo/apps/api/src/domain/client/client.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'usecase/interfaces 配下は許可される',
      filename: '/repo/apps/api/src/usecase/interfaces/container.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'usecase/interactors 配下は許可される',
      filename: '/repo/apps/api/src/usecase/interactors/client-interactor.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'usecase/services 配下は許可される',
      filename: '/repo/apps/api/src/usecase/services/billing-service.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'usecase/repositories 配下は許可される',
      filename: '/repo/apps/api/src/usecase/repositories/billing-repository.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'adapter/di 配下は許可される',
      filename: '/repo/apps/api/src/adapter/di/container.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'adapter/presentation 配下は許可される',
      filename: '/repo/apps/api/src/adapter/presentation/routes/clients.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'adapter/infrastructure 配下は許可される',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
      code: 'export const x = 1;',
    },
    {
      name: '__qa 配下は許可される',
      filename: '/repo/apps/api/src/__qa/seed.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'ルートエントリ (app.ts / app.type.ts / index.ts / main.ts / qa-main.ts / openapi-check.ts) は許可される',
      filename: '/repo/apps/api/src/app.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'main.ts は許可される',
      filename: '/repo/apps/api/src/main.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'qa-main.ts は許可される',
      filename: '/repo/apps/api/src/qa-main.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'qa-main.type.ts は許可される',
      filename: '/repo/apps/api/src/qa-main.type.ts',
      code: 'export type X = number;',
    },
    {
      name: 'app.type.ts は許可される',
      filename: '/repo/apps/api/src/app.type.ts',
      code: 'export type X = number;',
    },
    {
      name: 'ルート直下の *.test.ts は許可される',
      filename: '/repo/apps/api/src/app.test.ts',
      code: 'export const x = 1;',
    },
    {
      name: '相対パス先頭の apps/api/src/ も正規化して許可判定される',
      filename: 'apps/api/src/domain/invoice.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'Windows バックスラッシュ区切りのパスも許可判定される',
      filename: 'C:\\workspace\\apps\\api\\src\\domain\\invoice.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'apps/api/src 以外のファイルは対象外',
      filename: '/repo/packages/runtime/src/utils/helper.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'my-apps/api/src のように境界が異なるパスは対象外',
      filename: '/repo/my-apps/api/src/db/schema.ts',
      code: 'export const x = 1;',
    },
  ],
  invalid: [
    {
      name: 'features 配下は禁止',
      filename: '/repo/apps/api/src/features/invoice/service.ts',
      code: 'export const x = 1;',
      errors: [
        {
          messageId: 'invalidLocation',
          data: { relPath: 'features/invoice/service.ts' },
        },
      ],
    },
    {
      name: 'utils 配下は禁止',
      filename: '/repo/apps/api/src/utils/helper.ts',
      code: 'export const x = 1;',
      errors: [
        {
          messageId: 'invalidLocation',
          data: { relPath: 'utils/helper.ts' },
        },
      ],
    },
    {
      name: 'db 配下は禁止',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: 'export const x = 1;',
      errors: [
        {
          messageId: 'invalidLocation',
          data: { relPath: 'db/schema.ts' },
        },
      ],
    },
    {
      name: 'usecase 直下のファイルは禁止',
      filename: '/repo/apps/api/src/usecase/client-usecase.ts',
      code: 'export const x = 1;',
      errors: [
        {
          messageId: 'invalidLocation',
          data: { relPath: 'usecase/client-usecase.ts' },
        },
      ],
    },
    {
      name: 'ルート直下の未許可型ファイルは禁止',
      filename: '/repo/apps/api/src/misc.type.ts',
      code: 'export type X = number;',
      errors: [
        {
          messageId: 'invalidLocation',
          data: { relPath: 'misc.type.ts' },
        },
      ],
    },
    {
      name: 'main / qa-main 以外の *-main.ts は禁止',
      filename: '/repo/apps/api/src/foo-main.ts',
      code: 'export const x = 1;',
      errors: [
        {
          messageId: 'invalidLocation',
          data: { relPath: 'foo-main.ts' },
        },
      ],
    },
    {
      name: 'Windows パス区切りの不正配置も検出される',
      filename: 'C:\\repo\\nested\\apps\\api\\src\\features\\invoice\\service.ts',
      code: 'export const x = 1;',
      errors: [
        {
          messageId: 'invalidLocation',
          data: { relPath: 'features/invoice/service.ts' },
        },
      ],
    },
    {
      name: '相対パス先頭の apps/api/src/ 配下の不正配置も検出される',
      filename: 'apps/api/src/utils/helper.ts',
      code: 'export const x = 1;',
      errors: [
        {
          messageId: 'invalidLocation',
          data: { relPath: 'utils/helper.ts' },
        },
      ],
    },
  ],
});
