import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';
import { staticRouteMetadataRule } from './static-route-metadata.js';

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    ecmaVersion: 2023,
    sourceType: 'module',
    parserOptions: {
      ecmaFeatures: { jsx: true },
    },
  },
});

ruleTester.run('static-route-metadata', staticRouteMetadataRule, {
  valid: [
    {
      name: '必須キーがすべて静的リテラルで定義された staticData は許可される',
      filename: '/repo/apps/web/src/routes/invoices.tsx',
      code: `
        export const Route = createFileRoute('/invoices')({
          staticData: {
            featureId: 'invoice.list',
            title: '請求書一覧',
            allowedRoles: ['admin', 'accounting', 'viewer'],
            seedScenario: 'default',
          },
          component: Page,
        });
      `,
    },
    {
      name: '式を含まないテンプレートリテラルも静的文字列として許可される',
      filename: '/repo/apps/web/src/routes/invoices.tsx',
      code: `
        export const Route = createFileRoute('/invoices')({
          staticData: {
            featureId: \`invoice.list\`,
            title: \`請求書一覧\`,
            allowedRoles: [\`admin\`],
            seedScenario: \`default\`,
          },
          component: Page,
        });
      `,
    },
    {
      name: 'createFileRoute 以外のカリー化呼び出しは対象外',
      filename: '/repo/apps/web/src/routes/helper.ts',
      code: `
        export const handler = createHandler('/invoices')({ component: Page });
      `,
    },
  ],
  invalid: [
    {
      name: 'staticData が存在しない場合はエラーになる',
      filename: '/repo/apps/web/src/routes/invoices.tsx',
      code: `
        export const Route = createFileRoute('/invoices')({
          component: Page,
        });
      `,
      errors: [{ messageId: 'missingStaticData' }],
    },
    {
      name: 'createFileRoute の設定オブジェクトがリテラルでない場合はエラーになる',
      filename: '/repo/apps/web/src/routes/invoices.tsx',
      code: `
        export const Route = createFileRoute('/invoices')(routeConfig);
      `,
      errors: [{ messageId: 'missingStaticData' }],
    },
    {
      name: 'staticData がオブジェクトリテラルでない場合はエラーになる',
      filename: '/repo/apps/web/src/routes/invoices.tsx',
      code: `
        export const Route = createFileRoute('/invoices')({
          staticData: sharedMeta,
          component: Page,
        });
      `,
      errors: [{ messageId: 'missingStaticData' }],
    },
    {
      name: 'featureId が動的変数の場合はエラーになる',
      filename: '/repo/apps/web/src/routes/invoices.tsx',
      code: `
        export const Route = createFileRoute('/invoices')({
          staticData: {
            featureId: dynamicId,
            title: '請求書一覧',
            allowedRoles: ['admin'],
            seedScenario: 'default',
          },
          component: Page,
        });
      `,
      errors: [{ messageId: 'invalidField', data: { field: 'featureId' } }],
    },
    {
      name: 'title の欠落や seedScenario の空文字はそれぞれエラーになる',
      filename: '/repo/apps/web/src/routes/invoices.tsx',
      code: `
        export const Route = createFileRoute('/invoices')({
          staticData: {
            featureId: 'invoice.list',
            allowedRoles: ['admin'],
            seedScenario: '   ',
          },
          component: Page,
        });
      `,
      errors: [
        { messageId: 'invalidField', data: { field: 'title' } },
        { messageId: 'invalidField', data: { field: 'seedScenario' } },
      ],
    },
    {
      name: 'allowedRoles が空配列の場合はエラーになる',
      filename: '/repo/apps/web/src/routes/invoices.tsx',
      code: `
        export const Route = createFileRoute('/invoices')({
          staticData: {
            featureId: 'invoice.list',
            title: '請求書一覧',
            allowedRoles: [],
            seedScenario: 'default',
          },
          component: Page,
        });
      `,
      errors: [{ messageId: 'invalidField', data: { field: 'allowedRoles' } }],
    },
    {
      name: 'allowedRoles に動的な値・スプレッド・空文字が含まれる場合はエラーになる',
      filename: '/repo/apps/web/src/routes/invoices.tsx',
      code: `
        export const RouteA = createFileRoute('/a')({
          staticData: {
            featureId: 'a',
            title: 'A',
            allowedRoles: ['admin', role],
            seedScenario: 'default',
          },
        });
        export const RouteB = createFileRoute('/b')({
          staticData: {
            featureId: 'b',
            title: 'B',
            allowedRoles: [...roles],
            seedScenario: 'default',
          },
        });
        export const RouteC = createFileRoute('/c')({
          staticData: {
            featureId: 'c',
            title: 'C',
            allowedRoles: [''],
            seedScenario: 'default',
          },
        });
      `,
      errors: [
        { messageId: 'invalidField', data: { field: 'allowedRoles' } },
        { messageId: 'invalidField', data: { field: 'allowedRoles' } },
        { messageId: 'invalidField', data: { field: 'allowedRoles' } },
      ],
    },
  ],
});
