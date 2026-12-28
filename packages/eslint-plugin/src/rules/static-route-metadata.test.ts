import { describe, expect, it } from 'vitest';
import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { staticRouteMetadataRule } from './static-route-metadata.ts';

const ruleTester = newRuleTester();

const ROUTE_TS_FILE = '/repo/apps/web/src/routes/invoices.ts';
const MOCK_HELPER_FILE = '/repo/apps/web/src/routes/helper.test.ts';

ruleTester.run('static-route-metadata', staticRouteMetadataRule, {
  valid: [
    ...newBypassSnippets({
      target: 'createFileRoute',
      args: "'/invoices'",
      prelude: "import { createFileRoute } from './mock-router.js';",
      use: (call) => `export const route = ${call}({ component: Page });`,
      filename: MOCK_HELPER_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container', 'invocation'],
    }),
    ...newBypassSnippets({
      target: 'Mock.createFileRoute',
      args: "'/invoices'",
      prelude: "import * as Mock from './mock-router.js';",
      use: (call) => `export const route = ${call}({ component: Page });`,
      filename: MOCK_HELPER_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container', 'invocation'],
    }),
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
    {
      name: '@tanstack/react-router から import した createFileRoute で必須キーが揃っていれば許可される',
      filename: '/repo/apps/web/src/routes/invoices.tsx',
      code: `
        import { createFileRoute } from '@tanstack/react-router';
        export const Route = createFileRoute('/invoices')({
          staticData: {
            featureId: 'invoice.list',
            title: '請求書一覧',
            allowedRoles: ['admin'],
            seedScenario: 'default',
          },
          component: Page,
        });
      `,
    },
    {
      name: 'staticData より前に置かれたスプレッドは staticData を上書きできないため許可される',
      filename: '/repo/apps/web/src/routes/invoices.tsx',
      code: `
        export const Route = createFileRoute('/invoices')({
          ...baseOptions,
          staticData: {
            featureId: 'invoice.list',
            title: '請求書一覧',
            allowedRoles: ['admin'],
            seedScenario: 'default',
          },
          component: Page,
        });
      `,
    },
    {
      name: '__root.tsx の createRootRoute は対象外',
      filename: '/repo/apps/web/src/routes/__root.tsx',
      code: `
        import { createRootRoute } from '@tanstack/react-router';
        export const Route = createRootRoute({ component: RootLayout });
      `,
    },
    {
      name: '別モジュールから import した同名の createFileRoute は対象外',
      filename: '/repo/apps/web/src/routes/helper.test.ts',
      code: `
        import { createFileRoute } from './mock-router.js';
        export const route = createFileRoute(path)({ component: Page });
      `,
    },
    {
      name: 'ローカルで宣言された同名の createFileRoute は対象外',
      filename: '/repo/apps/web/src/routes/helper.test.ts',
      code: `
        const createFileRoute = (path) => (options) => ({ path, options });
        export const route = createFileRoute(path)({ component: Page });
      `,
    },
    {
      name: '別モジュールの名前空間から分割代入した同名の createFileRoute は対象外',
      filename: '/repo/apps/web/src/routes/helper.test.ts',
      code: `
        import * as Mock from './mock-router.js';
        const { createFileRoute } = Mock;
        const fileRoute = Mock.createFileRoute;
        export const route = createFileRoute(path)({ component: Page });
      `,
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'createFileRoute',
      args: "'/invoices'",
      prelude: "import { createFileRoute } from '@tanstack/react-router';",
      use: (call) => `export const Route = ${call}({ component: Page });`,
      filename: ROUTE_TS_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container', 'invocation'],
      errors: [{ messageId: 'aliasedCreateFileRoute' }],
    }),
    ...newBypassCases({
      target: 'Router.createFileRoute',
      args: "'/invoices'",
      prelude: "import * as Router from '@tanstack/react-router';",
      use: (call) => `export const Route = ${call}({ component: Page });`,
      filename: ROUTE_TS_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container', 'invocation'],
      errors: [{ messageId: 'aliasedCreateFileRoute' }],
    }),
    {
      name: 'default import や require 経由の createFileRoute 呼び出しもエラーになる',
      filename: ROUTE_TS_FILE,
      code: [
        "import Router from '@tanstack/react-router';",
        "const { createFileRoute } = require('@tanstack/react-router');",
        "export const RouteA = Router.createFileRoute('/a')({ component: Page });",
        "export const RouteB = createFileRoute('/b')({ component: Page });",
      ].join('\n'),
      errors: [{ messageId: 'aliasedCreateFileRoute' }, { messageId: 'aliasedCreateFileRoute' }],
    },
    {
      name: 'ラップされた未宣言 createFileRoute は staticData が揃っていてもエラーになる',
      filename: ROUTE_TS_FILE,
      code: `
        export const Route = (0, createFileRoute)('/invoices')({
          staticData: {
            featureId: 'invoice.list',
            title: '請求書一覧',
            allowedRoles: ['admin'],
            seedScenario: 'default',
          },
          component: Page,
        });
      `,
      errors: [{ messageId: 'aliasedCreateFileRoute' }],
    },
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
    {
      name: 'ルートパスが動的な値の場合はエラーになる',
      filename: '/repo/apps/web/src/routes/invoices.tsx',
      code: `
        export const Route = createFileRoute(ROUTES.invoices)({
          staticData: {
            featureId: 'invoice.list',
            title: '請求書一覧',
            allowedRoles: ['admin'],
            seedScenario: 'default',
          },
          component: Page,
        });
      `,
      errors: [{ messageId: 'dynamicRoutePath' }],
    },
    {
      name: 'ルートパスが空文字または未指定の場合はエラーになる',
      filename: '/repo/apps/web/src/routes/invoices.tsx',
      code: `
        export const RouteA = createFileRoute('')({
          staticData: {
            featureId: 'invoice.list',
            title: '請求書一覧',
            allowedRoles: ['admin'],
            seedScenario: 'default',
          },
        });
        export const RouteB = createFileRoute()({
          staticData: {
            featureId: 'invoice.list',
            title: '請求書一覧',
            allowedRoles: ['admin'],
            seedScenario: 'default',
          },
        });
      `,
      errors: [{ messageId: 'dynamicRoutePath' }, { messageId: 'dynamicRoutePath' }],
    },
    {
      name: 'カリー化呼び出しを変数で分割した場合はエラーになる',
      filename: '/repo/apps/web/src/routes/invoices.tsx',
      code: `
        const route = createFileRoute('/invoices');
        export const Route = route({ component: Page });
      `,
      errors: [{ messageId: 'missingStaticData' }],
    },
    {
      name: '別名 import した createFileRoute は staticData が揃っていても直接呼び出しを求めてエラーになる',
      filename: '/repo/apps/web/src/routes/invoices.tsx',
      code: `
        import { createFileRoute as fileRoute } from '@tanstack/react-router';
        export const RouteA = fileRoute('/a')({ component: Page });
        export const RouteB = fileRoute('/b')({
          staticData: {
            featureId: 'b',
            title: 'B',
            allowedRoles: ['admin'],
            seedScenario: 'default',
          },
        });
      `,
      errors: [{ messageId: 'aliasedCreateFileRoute' }, { messageId: 'aliasedCreateFileRoute' }],
    },
    {
      name: '名前空間 import 経由の createFileRoute は staticData が揃っていても直接呼び出しを求めてエラーになる',
      filename: '/repo/apps/web/src/routes/invoices.tsx',
      code: `
        import * as Router from '@tanstack/react-router';
        export const RouteA = Router.createFileRoute('/a')({ component: Page });
        export const RouteB = Router['createFileRoute']('/b')({ component: Page });
        export const RouteC = Router.createFileRoute('/c')({
          staticData: {
            featureId: 'c',
            title: 'C',
            allowedRoles: ['admin'],
            seedScenario: 'default',
          },
        });
      `,
      errors: [
        { messageId: 'aliasedCreateFileRoute' },
        { messageId: 'aliasedCreateFileRoute' },
        { messageId: 'aliasedCreateFileRoute' },
      ],
    },
    {
      name: 'staticData 内のスプレッドや動的な計算キーはエラーになる',
      filename: '/repo/apps/web/src/routes/invoices.tsx',
      code: `
        export const RouteA = createFileRoute('/a')({
          staticData: {
            featureId: 'a',
            title: 'A',
            allowedRoles: ['admin'],
            seedScenario: 'default',
            ...overrides,
          },
        });
        export const RouteB = createFileRoute('/b')({
          staticData: {
            featureId: 'b',
            title: 'B',
            allowedRoles: ['admin'],
            seedScenario: 'default',
            [roleKey]: roles,
          },
        });
      `,
      errors: [{ messageId: 'dynamicStaticData' }, { messageId: 'dynamicStaticData' }],
    },
    {
      name: 'staticData より後ろのスプレッドは staticData を上書きし得るためエラーになる',
      filename: '/repo/apps/web/src/routes/invoices.tsx',
      code: `
        export const Route = createFileRoute('/invoices')({
          staticData: {
            featureId: 'invoice.list',
            title: '請求書一覧',
            allowedRoles: ['admin'],
            seedScenario: 'default',
          },
          ...routeOverrides,
        });
      `,
      errors: [{ messageId: 'dynamicStaticData' }],
    },
    {
      name: 'staticData 内の静的な計算キーも上書き経路になるためエラーになる',
      filename: '/repo/apps/web/src/routes/invoices.tsx',
      code: `
        export const Route = createFileRoute('/invoices')({
          staticData: {
            featureId: 'invoice.list',
            title: '請求書一覧',
            allowedRoles: ['admin'],
            seedScenario: 'default',
            ['allowedRoles']: roles,
          },
        });
      `,
      errors: [{ messageId: 'dynamicStaticData' }],
    },
    {
      name: 'staticData より後ろの計算キーは staticData を上書きし得るためエラーになる',
      filename: '/repo/apps/web/src/routes/invoices.tsx',
      code: `
        export const RouteA = createFileRoute('/a')({
          staticData: {
            featureId: 'a',
            title: 'A',
            allowedRoles: ['admin'],
            seedScenario: 'default',
          },
          [key]: other,
        });
        export const RouteB = createFileRoute('/b')({
          staticData: {
            featureId: 'b',
            title: 'B',
            allowedRoles: ['admin'],
            seedScenario: 'default',
          },
          ['staticData']: other,
        });
      `,
      errors: [{ messageId: 'dynamicStaticData' }, { messageId: 'dynamicStaticData' }],
    },
    {
      name: 'createFileRoute を変数へ再代入して使う場合はエラーになる',
      filename: '/repo/apps/web/src/routes/invoices.tsx',
      code: `
        import { createFileRoute } from '@tanstack/react-router';
        import * as Router from '@tanstack/react-router';
        const fileRouteA = createFileRoute;
        const fileRouteB = Router.createFileRoute;
        export const RouteA = fileRouteA('/a')({ component: Page });
        export const RouteB = fileRouteB('/b')({ component: Page });
      `,
      errors: [{ messageId: 'aliasedCreateFileRoute' }, { messageId: 'aliasedCreateFileRoute' }],
    },
    {
      name: '名前空間 import から createFileRoute を分割代入して使う場合はエラーになる',
      filename: '/repo/apps/web/src/routes/invoices.tsx',
      code: `
        import * as Router from '@tanstack/react-router';
        const { createFileRoute: fileRoute } = Router;
        export const Route = fileRoute('/a')({ component: Page });
      `,
      errors: [{ messageId: 'aliasedCreateFileRoute' }],
    },
  ],
});

describe('static-route-metadata のメッセージ', () => {
  it('aliasedCreateFileRoute は別名 import と名前空間呼び出しも禁止対象として示す', () => {
    expect(staticRouteMetadataRule.meta.messages.aliasedCreateFileRoute).toContain(
      'import { createFileRoute } from',
    );
    expect(staticRouteMetadataRule.meta.messages.aliasedCreateFileRoute).toContain(
      'Router.createFileRoute',
    );
  });

  it('missingStaticData は必須キーを揃えた具体的な記述例を含む', () => {
    expect(staticRouteMetadataRule.meta.messages.missingStaticData).toContain(
      "createFileRoute('/invoices')({ staticData: { featureId: 'invoice.list', title: '請求書一覧', allowedRoles: ['admin'], seedScenario: 'default' }, component: Page })",
    );
  });
});
