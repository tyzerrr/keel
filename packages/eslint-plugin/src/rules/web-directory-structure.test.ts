import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';
import { webDirectoryStructureRule } from './web-directory-structure.ts';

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

ruleTester.run('web-directory-structure', webDirectoryStructureRule, {
  valid: [
    {
      name: 'routes 配下は許可される',
      filename: '/repo/apps/web/src/routes/clients/index.tsx',
      code: 'export const x = 1;',
    },
    {
      name: 'features/<feature>/api.ts は許可される',
      filename: '/repo/apps/web/src/features/clients/api.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'features/<feature>/query-keys.ts は許可される',
      filename: '/repo/apps/web/src/features/clients/query-keys.ts',
      code: 'export const x = 1;',
    },
    {
      name: '機能をまたぐクエリの shared/query-keys.ts は許可される',
      filename: '/repo/apps/web/src/shared/query-keys.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'features/<feature>/index.ts は許可される',
      filename: '/repo/apps/web/src/features/clients/index.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'features/<feature>/*.type.ts は許可される',
      filename: '/repo/apps/web/src/features/clients/client.type.ts',
      code: 'export type X = number;',
    },
    {
      name: 'features/<feature>/components 配下は許可される',
      filename: '/repo/apps/web/src/features/clients/components/ClientForm.tsx',
      code: 'export const x = 1;',
    },
    {
      name: 'features/<feature>/pages 配下は許可される',
      filename: '/repo/apps/web/src/features/clients/pages/ClientsPage.tsx',
      code: 'export const x = 1;',
    },
    {
      name: 'features/<feature>/*.test.tsx は許可される',
      filename: '/repo/apps/web/src/features/clients/clients.test.tsx',
      code: 'export const x = 1;',
    },
    {
      name: 'shared 配下は許可される',
      filename: '/repo/apps/web/src/shared/api-client.ts',
      code: 'export const x = 1;',
    },
    {
      name: 'ルートエントリ (main.tsx / router.type.ts / vite-env.d.ts) は許可される',
      filename: '/repo/apps/web/src/router.type.ts',
      code: 'export type X = number;',
    },
    {
      name: 'vite-env.d.ts は許可される',
      filename: '/repo/apps/web/src/vite-env.d.ts',
      code: 'export {};',
    },
    {
      name: 'Windows パス区切りの許可ファイルも通る',
      filename: 'C:\\repo\\apps\\web\\src\\features\\invoice\\components\\InvoiceBadge.tsx',
      code: 'export const x = 1;',
    },
    {
      name: 'apps/web/src 以外のファイルは対象外',
      filename: '/repo/packages/ui/src/components/Button.tsx',
      code: 'export const x = 1;',
    },
    {
      name: 'my-apps/web/src のように境界が異なるパスは対象外',
      filename: '/repo/my-apps/web/src/components/Button.tsx',
      code: 'export const x = 1;',
    },
  ],
  invalid: [
    {
      name: 'apps/web/src/components 配下は禁止',
      filename: '/repo/apps/web/src/components/Button.tsx',
      code: 'export const x = 1;',
      errors: [
        {
          messageId: 'invalidLocation',
          data: { relPath: 'components/Button.tsx' },
        },
      ],
    },
    {
      name: 'features/<feature>/hooks 配下は禁止',
      filename: '/repo/apps/web/src/features/invoice/hooks/useInvoice.ts',
      code: 'export const x = 1;',
      errors: [
        {
          messageId: 'invalidLocation',
          data: { relPath: 'features/invoice/hooks/useInvoice.ts' },
        },
      ],
    },
    {
      name: 'features/<feature>/helpers 配下は禁止',
      filename: '/repo/apps/web/src/features/clients/helpers/format.ts',
      code: 'export const x = 1;',
      errors: [
        {
          messageId: 'invalidLocation',
          data: { relPath: 'features/clients/helpers/format.ts' },
        },
      ],
    },
    {
      name: 'features 直下の query-keys.ts は禁止',
      filename: '/repo/apps/web/src/features/query-keys.ts',
      code: 'export const x = 1;',
      errors: [{ messageId: 'invalidLocation', data: { relPath: 'features/query-keys.ts' } }],
    },
    {
      name: 'features/<feature>/client-query-keys.ts は禁止',
      filename: '/repo/apps/web/src/features/clients/client-query-keys.ts',
      code: 'export const x = 1;',
      errors: [
        {
          messageId: 'invalidLocation',
          data: { relPath: 'features/clients/client-query-keys.ts' },
        },
      ],
    },
    {
      name: 'Windows パス区切りの不正配置も検出される',
      filename: 'C:\\nested\\apps\\web\\src\\components\\Button.tsx',
      code: 'export const x = 1;',
      errors: [
        {
          messageId: 'invalidLocation',
          data: { relPath: 'components/Button.tsx' },
        },
      ],
    },
    {
      name: '相対パス先頭の apps/web/src/ 配下の不正配置も検出される',
      filename: 'apps/web/src/features/invoice/invoice-badge.tsx',
      code: 'export const x = 1;',
      errors: [
        {
          messageId: 'invalidLocation',
          data: { relPath: 'features/invoice/invoice-badge.tsx' },
        },
      ],
    },
  ],
});
