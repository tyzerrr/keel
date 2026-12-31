import { describe, expect, it } from 'vitest';
import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { staticRouteMetadataRule } from './static-route-metadata.ts';

const ruleTester = newRuleTester();

const ROUTE_TS_FILE = '/repo/apps/web/src/routes/invoices.ts';
const MOCK_HELPER_FILE = '/repo/apps/web/src/routes/helper.test.ts';
const ROOT_FILE = '/repo/apps/web/src/routes/__root.ts';

const IMPORT_ROOT_FACTORIES =
  "import { createRootRoute, createRootRouteWithContext } from '@tanstack/react-router';";

const UNUSED_ROOT_STATIC_DATA = [{ messageId: 'unusedRootStaticData' }] as const;
const DYNAMIC_ROOT_OPTIONS = [{ messageId: 'dynamicRootOptions' }] as const;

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
      name: '__root.tsx の createRootRoute は staticData を持たなければ許可される',
      filename: ROOT_FILE,
      code: `
        import { createRootRoute } from '@tanstack/react-router';
        export const Route = createRootRoute({ component: RootLayout });
      `,
    },
    ...newBypassSnippets({
      target: 'createRootRoute',
      args: '{ ...base, component: RootLayout }',
      prelude: IMPORT_ROOT_FACTORIES,
      use: (call) => `export const Route = ${call};`,
      filename: ROOT_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container', 'invocation'],
    }),
    {
      name: '引数のない createRootRoute と、staticData を持たない createRootRouteWithContext',
      filename: ROOT_FILE,
      code: `${IMPORT_ROOT_FACTORIES} export const A = createRootRoute(); export const B = createRootRouteWithContext<Context>()({ component: RootLayout }); export const C = createRootRouteWithContext()();`,
    },
    {
      name: '入れ子の staticData や、別モジュールの同名関数は対象外',
      filename: ROOT_FILE,
      code: `${IMPORT_ROOT_FACTORIES} import { createRootRoute as mockRoute } from './mock-router.ts'; export const A = createRootRoute({ context: { staticData: {} } }); export const B = mockRoute({ staticData: {} });`,
    },
    {
      name: '自分を展開するオプションでも停止する',
      filename: ROOT_FILE,
      code: `${IMPORT_ROOT_FACTORIES} let options = {}; options = { ...options, component: RootLayout }; export const Route = createRootRoute(options);`,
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
    {
      name: 'JSX のあるファイルで React から得た値を通しても、余分に報告しない',
      filename: '/repo/apps/web/src/routes/__root.tsx',
      code: "import React from 'react'; import { createRootRoute } from '@tanstack/react-router'; let newRoute = createRootRoute; newRoute = newRoute ?? React.useContext(RouterContext); export const Route = newRoute({ ...base, component: RootLayout }); export const View = () => <i />;",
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
    ...newBypassCases({
      target: 'createRootRoute',
      args: '{ staticData: SHELL, component: RootLayout }',
      prelude: IMPORT_ROOT_FACTORIES,
      use: (call) => `export const Route = ${call};`,
      filename: ROOT_FILE,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'container', 'invocation'],
      errors: UNUSED_ROOT_STATIC_DATA,
    }),
    ...newBypassCases({
      target: 'Router.createRootRoute',
      args: '{ staticData: SHELL, component: RootLayout }',
      prelude: "import * as Router from '@tanstack/react-router';",
      use: (call) => `export const Route = ${call};`,
      filename: ROOT_FILE,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation'],
      errors: UNUSED_ROOT_STATIC_DATA,
    }),
    ...newBypassCases({
      target: 'createRootRouteWithContext',
      args: '',
      prelude: IMPORT_ROOT_FACTORIES,
      use: (call) =>
        `const newRoot = ${call}; export const Route = newRoot({ staticData: SHELL });`,
      filename: ROOT_FILE,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'container', 'invocation'],
      errors: UNUSED_ROOT_STATIC_DATA,
    }),
    ...newBypassCases({
      target: '{ staticData: SHELL }',
      prelude: IMPORT_ROOT_FACTORIES,
      use: (x) => `export const Route = createRootRoute(${x});`,
      filename: ROOT_FILE,
      covers: ['wrapper', 'branch', 'alias', 'container'],
      errors: UNUSED_ROOT_STATIC_DATA,
    }),
    ...newBypassCases({
      target: '{ staticData: SHELL }',
      prelude: IMPORT_ROOT_FACTORIES,
      use: (x) => `export const Route = createRootRoute({ ...${x}, component: RootLayout });`,
      filename: ROOT_FILE,
      covers: ['wrapper', 'branch', 'alias', 'container', 'copy'],
      except: ['objectAssign', 'objectFromEntries', 'structuredCloneCall', 'cloneHelper'],
      errors: UNUSED_ROOT_STATIC_DATA,
    }),
    ...[
      "import { createRootRoute as rootRoute } from '@tanstack/react-router'; export const Route = rootRoute({ staticData: {} });",
      `${IMPORT_ROOT_FACTORIES} export const Route = createRootRouteWithContext<Context>()({ staticData: {} });`,
      `${IMPORT_ROOT_FACTORIES} export const Route = createRootRoute({ ['staticData']: {} });`,
      `${IMPORT_ROOT_FACTORIES} const KEY = 'staticData'; export const Route = createRootRoute({ [KEY]: {} });`,
      `${IMPORT_ROOT_FACTORIES} const staticData = {}; export const Route = createRootRoute({ staticData });`,
      `${IMPORT_ROOT_FACTORIES} export const Route = createRootRoute({ ...(dev && { staticData: {} }) });`,
      'export const Route = createRootRoute({ staticData: {} });',
    ].map((code) => ({ name: code, filename: ROOT_FILE, code, errors: UNUSED_ROOT_STATIC_DATA })),
    {
      name: '直接書いた staticData は、そのプロパティの位置で報告する',
      filename: ROOT_FILE,
      code: `
        export const Route = createRootRoute({
          component: RootLayout,
          staticData: { featureId: 'shell.root' },
        });
      `,
      errors: [{ messageId: 'unusedRootStaticData', line: 4 }],
    },
    ...['createRootRoute(...args)', 'createRootRoute.apply(undefined, args)'].map((call) => ({
      name: `渡す値を読み取れない ${call}`,
      filename: ROOT_FILE,
      code: `${IMPORT_ROOT_FACTORIES} export const Route = ${call};`,
      errors: DYNAMIC_ROOT_OPTIONS,
    })),
  ],
});

describe('static-route-metadata のメッセージ', () => {
  it('unusedRootStaticData は削除することと、shell に自動で出ることを示す', () => {
    expect(staticRouteMetadataRule.meta.messages.unusedRootStaticData).toContain(
      '共有レイアウトの staticData はどこからも読まれないので、削除してください',
    );
    expect(staticRouteMetadataRule.meta.messages.unusedRootStaticData).toContain(
      'featuremap.json の shell に自動で出ます',
    );
  });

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
