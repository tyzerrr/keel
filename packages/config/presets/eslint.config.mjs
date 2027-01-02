import {
  JS_SOURCE_EXTENSIONS,
  JSX_EXTENSION_GLOB,
  SOURCE_EXTENSION_GLOB,
  TS_EXTENSION_GLOB,
} from '@keel/eslint-plugin';
import { defineConfig } from 'eslint/config';
import playwright from 'eslint-plugin-playwright';
import { crossCuttingConfigs, newFileIntersection, newRestrictionConfigs } from './eslint-base.mjs';

const sourceExtensions = SOURCE_EXTENSION_GLOB;
const jsExtensions = `{${JS_SOURCE_EXTENSIONS.join(',')}}`;
const appSrcJsFiles = [`apps/*/src/**/*.${jsExtensions}`];
const packageSrcJsFiles = [`packages/*/src/**/*.${jsExtensions}`];

const e2eFiles = [`e2e/**/*.${sourceExtensions}`];
const e2eSpecFiles = [`e2e/**/*.spec.${sourceExtensions}`];
const e2eQaSpecFiles = [`e2e/qa/**/*.qa.spec.${sourceExtensions}`];
const e2eFixtureFiles = [`e2e/fixtures.${TS_EXTENSION_GLOB}`];

const appFiles = [`apps/**/*.${sourceExtensions}`];
const appSourceFiles = [`apps/*/src/**/*.${sourceExtensions}`];
const packageSourceFiles = [`packages/*/src/**/*.${sourceExtensions}`];
const qaExemptAppFiles = [
  `apps/api/src/__qa/**/*.${sourceExtensions}`,
  `apps/**/qa-main.${sourceExtensions}`,
  `apps/**/qa-auth*.${sourceExtensions}`,
  `apps/**/qa-auth/**/*.${sourceExtensions}`,
];

const apiSourceFiles = [`apps/api/src/**/*.${sourceExtensions}`];
const apiDbClientFiles = ['apps/api/src/adapter/infrastructure/db/client.ts'];
const apiDbClientTypeFiles = ['apps/api/src/adapter/infrastructure/db/client.type.ts'];
const apiArchiveRepositoryFiles = [
  'apps/api/src/adapter/infrastructure/db/repositories/*-archive-repository.ts',
];
const apiQaMainFiles = ['apps/api/src/qa-main.ts'];
const apiQaFiles = [`apps/api/src/__qa/**/*.${sourceExtensions}`];

const webFiles = [`apps/web/**/*.${sourceExtensions}`];
const webSourceFiles = [`apps/web/src/**/*.${sourceExtensions}`];
const webSourceTestFiles = [`apps/web/src/**/*.{test,spec}.${sourceExtensions}`];
const webQaAuthFiles = [
  `apps/web/src/shared/qa-auth*.${sourceExtensions}`,
  `apps/web/src/shared/qa-auth/**/*.${sourceExtensions}`,
];

const playwrightRules = {
  'playwright/no-skipped-test': 'error',
  'playwright/no-focused-test': 'error',
  'playwright/no-conditional-expect': 'error',
  'playwright/no-conditional-in-test': 'error',
  'playwright/expect-expect': ['error', { assertFunctionNames: ['expect', 'expectResponse'] }],
  'playwright/no-wait-for-timeout': 'error',
  'playwright/no-force-option': 'error',
  'playwright/valid-expect': 'error',
  'playwright/prefer-web-first-assertions': 'error',
  'playwright/missing-playwright-await': 'error',
  'playwright/no-networkidle': 'error',
  'playwright/no-page-pause': 'error',
};

const e2eEscapeHatches = [
  ['test', 'fail', 'test.fail は失敗を成功扱いにするため禁止です。不具合は修正してください。'],
  ['test', 'fixme', 'test.fixme はテストを無効化するため禁止です。'],
  ['test', 'skip', 'test.skip はテストを無効化するため禁止です。'],
  ['expect', 'soft', 'expect.soft は失敗を握りつぶすため禁止です。expect を使ってください。'],
  ['page', 'route', 'page.route による通信の差し替えは禁止です。実 API に対して検証してください。'],
  ['context', 'route', 'context.route による通信の差し替えは禁止です。実 API に対して検証してください。'],
  [
    'browser',
    'newContext',
    'browser.newContext は QA セッションを迂回するため禁止です。fixtures の newSession を使ってください。',
  ],
  ['testInfo', 'skip', 'testInfo.skip はテストを無効化するため禁止です。'],
  ['testInfo', 'fail', 'testInfo.fail は失敗を成功扱いにするため禁止です。'],
];

const e2eUnrouteAllMessage =
  'unrouteAll は、QA フィクスチャが HTTP キャッシュを切るために登録した経路も外し、操作者の判定を誤らせるため禁止です。経路の差し替えは使わず、実 API に対して検証してください。';

const e2eRestrictedProperties = [
  ...e2eEscapeHatches.map(([object, property, message]) => ({ object, property, message })),
  { property: 'unrouteAll', message: e2eUnrouteAllMessage },
];

const expectResponseCall =
  ":matches(CallExpression[callee.type='Identifier'][callee.name='expectResponse'], CallExpression[callee.type='MemberExpression']:matches([callee.property.name='expectResponse'], [callee.property.value='expectResponse']))";
const expectResponseRule = `${expectResponseCall} > ObjectExpression`;
const expectResponseMessage =
  'expectResponse には method / route / status / code / count を静的なリテラルで直接記述したオブジェクトリテラルを渡してください。';
const e2eRoleSchemaMessage =
  'roleSchema を e2e 側で定義しないでください。サーバーと食い違うと操作者の判定が誤ります。サーバーの認証ミドルウェアに渡しているのと同じスキーマを import して渡してください。';
const e2eInlineIdempotencyKeyMessage =
  'idempotencyKey に newIdempotencyKey() を直接書くと、毎回別のキーになり再送になりません。const key = qa.newIdempotencyKey(); で変数に取り、同じ key を各 apiRequest に渡してください。再送を検証しない場合は idempotencyKey を省略してください（自動で付きます）。';

const e2eSyntax = [
  ...e2eEscapeHatches.map(([object, property, message]) => ({
    selector: `MemberExpression[computed=true][object.name='${object}'][property.value='${property}']`,
    message,
  })),
  ...e2eEscapeHatches.map(([object, property, message]) => ({
    selector: `VariableDeclarator[init.name='${object}'] > ObjectPattern > Property:matches([key.name='${property}'], [key.value='${property}'])`,
    message,
  })),
  {
    selector: `${expectResponseCall}[arguments.0.type!='ObjectExpression']`,
    message: expectResponseMessage,
  },
  {
    selector: `${expectResponseRule} > SpreadElement`,
    message: expectResponseMessage,
  },
  {
    selector: `${expectResponseRule} > Property[computed=true]`,
    message: expectResponseMessage,
  },
  {
    selector: `${expectResponseRule} > Property:matches([key.name=/^(method|route|status|code)$/], [key.value=/^(method|route|status|code)$/])[value.type!='Literal']`,
    message: expectResponseMessage,
  },
  {
    selector: `${expectResponseRule} > Property:matches([key.name='count'], [key.value='count'])[value.type!='ObjectExpression']`,
    message: expectResponseMessage,
  },
  {
    selector: `${expectResponseRule} > Property:matches([key.name='count'], [key.value='count']) > ObjectExpression > :matches(SpreadElement, Property[computed=true], Property[value.type!='Literal'])`,
    message: expectResponseMessage,
  },
  {
    selector: 'Literal[value=/127\\.0\\.0\\.1|localhost:\\d+/i]',
    message:
      'ホストやポートをハードコードせず、Playwright の baseURL からの相対パスを使ってください。',
  },
  {
    selector: 'TemplateElement[value.raw=/127\\.0\\.0\\.1|localhost:\\d+/i]',
    message:
      'ホストやポートをハードコードせず、Playwright の baseURL からの相対パスを使ってください。',
  },
  {
    selector:
      "CallExpression[callee.name='createKeelTest'] > ObjectExpression > Property:matches([key.name='roleSchema'], [key.value='roleSchema'])[value.type!='Identifier']",
    message: e2eRoleSchemaMessage,
  },
  {
    selector:
      "CallExpression:matches([callee.name='apiRequest'], [callee.property.name='apiRequest'], [callee.property.value='apiRequest']) > ObjectExpression > Property:matches([key.name='idempotencyKey'], [key.value='idempotencyKey']) > CallExpression:matches([callee.name='newIdempotencyKey'], [callee.property.name='newIdempotencyKey'], [callee.property.value='newIdempotencyKey'])",
    message: e2eInlineIdempotencyKeyMessage,
  },
];

const playwrightImportMessage =
  '@playwright/test を直接 import せず、e2e/fixtures.ts が公開する test / expect を使ってください。';

const e2eGroup = {
  name: 'e2e',
  scope: 'all',
  syntax: e2eSyntax,
  properties: e2eRestrictedProperties,
  rules: playwrightRules,
};
const playwrightImportGroup = {
  name: 'playwright-import',
  scope: 'all',
  importPaths: [{ name: '@playwright/test', message: playwrightImportMessage }],
  importPatterns: [{ group: ['@playwright/test/*'], message: playwrightImportMessage }],
};

const e2eSpecDateMessage =
  "E2E の期待値を Date で計算すると、実行時刻によって検出力が変わります。シードの固定時刻を使い、期待する JST 表示を '2026/04/01 00:30' のようなリテラルで書いてください。";
const e2eSpecTemporalMessage =
  "E2E の期待値を Temporal で計算すると、実行時刻によって検出力が変わります。シードの固定時刻を使い、期待する JST 表示を '2026/04/01 00:30' のようなリテラルで書いてください。";
const e2eSpecConditionalMessage =
  'E2E の spec では、ヘルパー関数を含めて条件分岐と既定値（??・||）を使わないでください。前提は expect で確かめ、分岐が必要ならテストを分けてください。';
const e2eSpecDestructuringDefaultMessage =
  'E2E の spec では、分割代入の既定値（{ a = 0 } / [a = 0]）で値の欠落を埋めないでください。値はそのまま取り出し、前提は expect で確かめてください。';
const e2eSpecAwaitAndMessage =
  'E2E の spec では、&& で操作や検証の実行を分岐させないでください。前提は expect で確かめ、分岐が必要ならテストを分けてください。';
const e2eSpecVersionLiteralMessage =
  'version の初期値と増え方は楽観ロックの仕様ではありません。作成時や更新前のレスポンスの version と比べてください。';

const newVersionArgMatch = (prefix) =>
  `:matches([${prefix}.computed=false][${prefix}.property.name='version'], [${prefix}.computed=true][${prefix}.property.value='version'], [${prefix}.expression.computed=false][${prefix}.expression.property.name='version'], [${prefix}.expression.computed=true][${prefix}.expression.property.value='version'])`;
const e2eEqualityMatcherCall =
  "CallExpression:matches([callee.property.name=/^(toBe|toEqual|toStrictEqual)$/], [callee.property.value=/^(toBe|toEqual|toStrictEqual)$/])[arguments.0.type='Literal'][arguments.0.value=type(number)]";
const e2eExpectReceiver =
  ":matches([callee.object.type='CallExpression'][callee.object.callee.name='expect'], [callee.object.type='MemberExpression']:matches([callee.object.property.name='not'], [callee.object.property.value='not'])[callee.object.object.type='CallExpression'][callee.object.object.callee.name='expect'])";
const e2eObjectMatcherCall = `CallExpression:matches([callee.property.name=/^(toMatchObject|toEqual|toStrictEqual|toContainEqual)$/], [callee.property.value=/^(toMatchObject|toEqual|toStrictEqual|toContainEqual)$/])${e2eExpectReceiver}`;
const e2eHavePropertyCall = `CallExpression:matches([callee.property.name='toHaveProperty'], [callee.property.value='toHaveProperty'])${e2eExpectReceiver}`;
const e2eVersionLiteralProperty =
  "Property:matches([computed=false][key.name='version'], [key.value='version'])[value.type='Literal'][value.value=type(number)]";

const e2eSpecGlobals = [
  { name: 'Date', message: e2eSpecDateMessage },
  { name: 'Temporal', message: e2eSpecTemporalMessage },
];

const e2eSpecProperties = ['globalThis', 'window', 'self', 'global'].flatMap((object) => [
  { object, property: 'Date', message: e2eSpecDateMessage },
  { object, property: 'Temporal', message: e2eSpecTemporalMessage },
]);

const e2eSpecSyntax = [
  {
    selector:
      "MemberExpression[object.property.name=/^(globalThis|window|self|global)$/]:matches([computed=false][property.name='Date'], [computed=true][property.value='Date'])",
    message: e2eSpecDateMessage,
  },
  {
    selector:
      "VariableDeclarator[init.property.name=/^(globalThis|window|self|global)$/] > ObjectPattern > Property:matches([key.name='Date'], [key.value='Date'])",
    message: e2eSpecDateMessage,
  },
  {
    selector:
      "MemberExpression[object.property.name=/^(globalThis|window|self|global)$/]:matches([computed=false][property.name='Temporal'], [computed=true][property.value='Temporal'])",
    message: e2eSpecTemporalMessage,
  },
  {
    selector:
      "VariableDeclarator[init.property.name=/^(globalThis|window|self|global)$/] > ObjectPattern > Property:matches([key.name='Temporal'], [key.value='Temporal'])",
    message: e2eSpecTemporalMessage,
  },
  {
    selector:
      'ConditionalExpression, IfStatement, SwitchStatement, LogicalExpression[operator=/^(\\|\\||\\?\\?)$/], AssignmentExpression[operator=/^(\\|\\|=|\\?\\?=)$/]',
    message: e2eSpecConditionalMessage,
  },
  {
    selector:
      'ObjectPattern > Property > AssignmentPattern.value, ArrayPattern > AssignmentPattern',
    message: e2eSpecDestructuringDefaultMessage,
  },
  {
    selector: "LogicalExpression[operator='&&'][right.type='AwaitExpression']",
    message: e2eSpecAwaitAndMessage,
  },
  {
    selector: `${e2eEqualityMatcherCall}[callee.object.callee.name='expect']${newVersionArgMatch('callee.object.arguments.0')}`,
    message: e2eSpecVersionLiteralMessage,
  },
  {
    selector: `${e2eEqualityMatcherCall}:matches([callee.object.property.name='not'], [callee.object.property.value='not'])[callee.object.object.callee.name='expect']${newVersionArgMatch('callee.object.object.arguments.0')}`,
    message: e2eSpecVersionLiteralMessage,
  },
  {
    selector: `${e2eObjectMatcherCall} > :matches(ObjectExpression, ArrayExpression).arguments ${e2eVersionLiteralProperty}`,
    message: e2eSpecVersionLiteralMessage,
  },
  {
    selector: `${e2eObjectMatcherCall} > CallExpression.arguments[callee.object.name='expect'][callee.property.name=/^(objectContaining|arrayContaining)$/] > :matches(ObjectExpression, ArrayExpression).arguments ${e2eVersionLiteralProperty}`,
    message: e2eSpecVersionLiteralMessage,
  },
  {
    selector: `${e2eHavePropertyCall}[arguments.0.value=/(^|\\.)version$/][arguments.1.type='Literal'][arguments.1.value=type(number)]`,
    message: e2eSpecVersionLiteralMessage,
  },
];

const e2eSpecOnlyRules = [
  '@keel/no-repeated-empty-count-in-e2e',
  '@keel/no-implicit-partial-search-in-e2e',
  '@keel/require-count-before-read-all-in-e2e',
  '@keel/no-inconsistent-idempotency-key-in-e2e',
  '@keel/require-state-check-after-idempotent-write-in-e2e',
];

const e2eSpecGroup = {
  name: 'e2e-spec',
  scope: 'all',
  globals: e2eSpecGlobals,
  properties: e2eSpecProperties,
  syntax: e2eSpecSyntax,
  rules: Object.fromEntries(e2eSpecOnlyRules.map((ruleId) => [ruleId, 'error'])),
};

const e2eQaSpecOnlyRules = [
  '@keel/static-qa-test-title',
  '@keel/require-qa-reset-in-qa-spec',
];

const e2eQaSpecGroup = {
  name: 'e2e-qa-spec',
  scope: 'all',
  rules: Object.fromEntries(e2eQaSpecOnlyRules.map((ruleId) => [ruleId, 'error'])),
};

const appRestrictedProperties = [
  {
    property: 'KEEL_ENV',
    message:
      'アプリコードで KEEL_ENV を参照して QA 時だけ挙動を変えることは禁止です。依存の差し替えは qa-main で行ってください。',
  },
  {
    object: 'navigator',
    property: 'webdriver',
    message: 'navigator.webdriver で自動テストを検知して挙動を変えることは禁止です。',
  },
];

const queryHookPattern =
  '/^(useQuery|useSuspenseQuery|useInfiniteQuery|useSuspenseInfiniteQuery|useMutation|queryOptions|infiniteQueryOptions|mutationOptions)$/';

const rawRouteRegistrationMessage =
  'Hono の app.get などで直接ルートを登録せず、@keel/runtime/http の keelPublicRoute / keelRoute / keelMutationRoute で定義し、createKeelApp の routes に渡してください。';

const appSyntax = [
  {
    selector: `CallExpression:matches([callee.type='Identifier'][callee.name=${queryHookPattern}], [callee.type='MemberExpression']:matches([callee.property.name=${queryHookPattern}], [callee.property.value=${queryHookPattern}])) > ObjectExpression > Property:matches([key.name='retry'], [key.value='retry'])`,
    message:
      'useQuery / useMutation で retry を個別に上書きせず、@keel/ui の createKeelQueryClient の既定のリトライ方針に従ってください。',
  },
  {
    selector: "ObjectPattern > Property:matches([key.name='KEEL_ENV'], [key.value='KEEL_ENV'])",
    message: 'KEEL_ENV を分割代入で取り出して QA 時だけ挙動を変えることは禁止です。',
  },
  {
    selector: "MemberExpression[computed=true][property.value='KEEL_ENV']",
    message: 'KEEL_ENV をブラケット記法で参照して QA 時だけ挙動を変えることは禁止です。',
  },
  {
    selector:
      "MemberExpression:matches([computed=true][property.value='webdriver'], [property.name='webdriver'][object.property.name='navigator'])",
    message: 'navigator.webdriver で自動テストを検知して挙動を変えることは禁止です。',
  },
  {
    selector:
      "VariableDeclarator[init.name='navigator'] > ObjectPattern > Property[key.name='webdriver']",
    message: 'navigator.webdriver で自動テストを検知して挙動を変えることは禁止です。',
  },
  {
    selector:
      "AssignmentExpression > MemberExpression.left:matches([object.name='console'], [object.property.name='console'], [object.property.value='console'])",
    message: 'console を上書きしてエラー検知を握りつぶすことは禁止です。',
  },
  {
    selector:
      "AssignmentExpression > MemberExpression.left:matches([property.name='onerror'], [property.value='onerror'])",
    message: 'onerror を上書きしてエラー検知を握りつぶすことは禁止です。',
  },
  {
    selector: "AssignmentExpression > Identifier.left[name='onerror']",
    message: 'onerror を上書きしてエラー検知を握りつぶすことは禁止です。',
  },
  {
    selector:
      "CallExpression[callee.type='MemberExpression'][callee.object.name=/^(app|api|router)$/]:matches([callee.property.name=/^(get|post|put|patch|delete|all|on|options|head)$/], [callee.property.value=/^(get|post|put|patch|delete|all|on|options|head)$/])",
    message: rawRouteRegistrationMessage,
  },
  {
    selector:
      "VariableDeclarator[init.name=/^(app|api|router)$/] > ObjectPattern > Property:matches([key.name=/^(get|post|put|patch|delete|all|on|options|head)$/], [key.value=/^(get|post|put|patch|delete|all|on|options|head)$/])",
    message: rawRouteRegistrationMessage,
  },
  {
    selector:
      "NewExpression:matches([callee.type='Identifier'][callee.name=/^(Hono|OpenAPIHono)$/], [callee.type='MemberExpression']:matches([callee.property.name=/^(Hono|OpenAPIHono)$/], [callee.property.value=/^(Hono|OpenAPIHono)$/]))",
    message: 'Hono / OpenAPIHono を直接 new せず、@keel/runtime/http の createKeelApp を使ってください。',
  },
  {
    selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
    message: 'dangerouslySetInnerHTML は XSS の原因になるため禁止です。文字列は JSX の子要素として描画してください。',
  },
  {
    selector:
      "Property:matches([key.name='dangerouslySetInnerHTML'], [key.value='dangerouslySetInnerHTML'])",
    message: 'dangerouslySetInnerHTML は XSS の原因になるため禁止です。文字列は JSX の子要素として描画してください。',
  },
  {
    selector:
      'AssignmentExpression > MemberExpression.left:matches([property.name=/^(innerHTML|outerHTML)$/], [property.value=/^(innerHTML|outerHTML)$/])',
    message: 'innerHTML / outerHTML への代入は XSS の原因になるため禁止です。textContent か JSX を使ってください。',
  },
  {
    selector:
      "CallExpression[callee.object.name='Object'][callee.property.name='assign'] > ObjectExpression > Property:matches([key.name=/^(innerHTML|outerHTML)$/], [key.value=/^(innerHTML|outerHTML)$/])",
    message: 'innerHTML / outerHTML への代入は XSS の原因になるため禁止です。textContent か JSX を使ってください。',
  },
  {
    selector:
      "MemberExpression:matches([property.name='insertAdjacentHTML'], [property.value='insertAdjacentHTML'])",
    message: 'insertAdjacentHTML は XSS の原因になるため禁止です。JSX で描画してください。',
  },
  {
    selector:
      "CallExpression:matches([callee.object.name='document'], [callee.object.property.name=/^(document|ownerDocument|contentDocument)$/], [callee.object.property.value=/^(document|ownerDocument|contentDocument)$/]):matches([callee.property.name=/^(write|writeln)$/], [callee.property.value=/^(write|writeln)$/])",
    message: 'document.write / document.writeln は XSS の原因になるため禁止です。JSX で描画してください。',
  },
  {
    selector: 'Literal[value=/^[\\s\\u0000-\\u001f]*javascript:/i]',
    message: 'javascript: URL は XSS の原因になるため禁止です。イベントハンドラかルーターのリンクを使ってください。',
  },
  {
    selector: 'TemplateElement[value.raw=/^[\\s\\u0000-\\u001f]*javascript:/i]',
    message: 'javascript: URL は XSS の原因になるため禁止です。イベントハンドラかルーターのリンクを使ってください。',
  },
];

const queryClientMessage =
  'QueryClient を直接生成せず、@keel/ui の createKeelQueryClient を使ってください。型注釈だけなら import type { QueryClient } を使ってください。';
const queryClientImportPaths = ['@tanstack/react-query', '@tanstack/query-core'].map((name) => ({
  name,
  importNames: ['QueryClient'],
  allowTypeImports: true,
  message: queryClientMessage,
}));

const appGroup = {
  name: 'app',
  scope: 'all',
  syntax: appSyntax,
  properties: appRestrictedProperties,
  importPaths: queryClientImportPaths,
};

const runtimeTestingImportMessage =
  '@keel/runtime/testing はテスト専用です。本番コードから import しないでください。';

const runtimeTestingImportGroup = {
  name: 'no-runtime-testing-import',
  scope: 'non-test',
  importPatterns: [
    {
      regex: '^@keel/runtime/testing(/|$)',
      message: runtimeTestingImportMessage,
    },
  ],
};

const runtimeQaImportMessage =
  '@keel/runtime/qa はサーバー専用の QA 起動口です。apps/api/src/__qa/** と apps/api/src/qa-main.ts 以外の本番コードから import しないでください。';

const runtimeQaImportGroup = {
  name: 'no-runtime-qa-import',
  scope: 'non-test',
  importPatterns: [
    {
      regex: '^@keel/runtime/qa(/|$)',
      message: runtimeQaImportMessage,
    },
  ],
  syntax: [
    {
      selector: 'TSImportType > Literal.source[value=/^@keel\\/runtime\\/qa(\\/|$)/]',
      message: runtimeQaImportMessage,
    },
    {
      selector:
        'TSExternalModuleReference > Literal.expression[value=/^@keel\\/runtime\\/qa(\\/|$)/]',
      message: runtimeQaImportMessage,
    },
  ],
};

const runtimeQaProtocolImportMessage =
  '@keel/runtime/qa-protocol は QA 境界専用のモジュールです。apps/api/src/__qa/**・apps/api/src/qa-main.ts・apps/web/src/shared/qa-auth*・e2e/** 以外の本番コードから import しないでください。';

const runtimeQaProtocolImportGroup = {
  name: 'no-runtime-qa-protocol-import',
  scope: 'non-test',
  importPatterns: [
    {
      regex: '^@keel/runtime/qa-protocol(/|$)',
      message: runtimeQaProtocolImportMessage,
    },
  ],
  syntax: [
    {
      selector: 'TSImportType > Literal.source[value=/^@keel\\/runtime\\/qa-protocol(\\/|$)/]',
      message: runtimeQaProtocolImportMessage,
    },
    {
      selector:
        'TSExternalModuleReference > Literal.expression[value=/^@keel\\/runtime\\/qa-protocol(\\/|$)/]',
      message: runtimeQaProtocolImportMessage,
    },
  ],
};

const runtimeArchiveImportMessage =
  '削除済みの行を含めて読む口は、apps/api/src/adapter/infrastructure/db/repositories/*-archive-repository.ts とテスト以外で import できません（型だけの import も同じです）。有効な行だけを読むなら @keel/runtime の createScopedReader を使ってください。削除済みも見せる画面だけ、アーカイブ用のリポジトリを分けて、@keel/runtime/archive の createScopedArchiveReader を使ってください。';

const runtimeArchiveImportGroup = {
  name: 'no-runtime-archive-import',
  scope: 'non-test',
  importPatterns: [
    {
      regex: '^@keel/runtime/archive(/|$)',
      message: runtimeArchiveImportMessage,
    },
  ],
  syntax: [
    {
      selector: 'TSImportType > Literal.source[value=/^@keel\\/runtime\\/archive(\\/|$)/]',
      message: runtimeArchiveImportMessage,
    },
  ],
};

const rawHonoAppMessage =
  'Hono のアプリを直接作らないでください。createKeelApp() が入れる認証・パスの検査・冪等性の準備を通らなくなります。@keel/runtime/http の createKeelApp() が返すアプリを使ってください。';

const rawHonoAppImportPaths = [
  { name: 'hono', importNames: ['Hono', 'default'] },
  { name: 'hono/quick', importNames: ['Hono', 'default'] },
  { name: 'hono/tiny', importNames: ['Hono', 'default'] },
  { name: 'hono/hono-base', importNames: ['HonoBase', 'default'] },
  { name: 'hono/factory', importNames: ['Factory', 'createFactory', 'default'] },
  { name: '@hono/zod-openapi', importNames: ['OpenAPIHono', 'default'] },
].map((entry) => ({
  ...entry,
  allowTypeImports: true,
  message: rawHonoAppMessage,
}));

const rawHonoBaseNewSyntax = {
  selector:
    "NewExpression:matches([callee.type='Identifier'][callee.name='HonoBase'], [callee.type='MemberExpression']:matches([callee.property.name='HonoBase'], [callee.property.value='HonoBase']))",
  message: rawHonoAppMessage,
};

const rawHonoAllNewSyntax = {
  selector:
    "NewExpression:matches([callee.type='Identifier'][callee.name=/^(Hono|OpenAPIHono|HonoBase)$/], [callee.type='MemberExpression']:matches([callee.property.name=/^(Hono|OpenAPIHono|HonoBase)$/], [callee.property.value=/^(Hono|OpenAPIHono|HonoBase)$/]))",
  message: rawHonoAppMessage,
};

const packageRawHonoAppGroup = {
  name: 'package-no-raw-hono-app',
  scope: 'non-test',
  importPaths: rawHonoAppImportPaths,
  syntax: [rawHonoAllNewSyntax],
};

const packageAllowedImportsMessage =
  'packages/shared/src の本番コードで import できるのは相対パス・zod・neverthrow・@keel/runtime のブラウザ安全サブパス（auth-context / http-error / pagination / idempotency / record-id）のみです。型専用 import も同じ許可セットに従ってください。';

const packageAllowedImportValuePattern =
  '/^(\\.\\.?\\/|zod$|neverthrow$|@keel\\/runtime\\/(auth-context|http-error|pagination|idempotency|record-id)$)/';

const packageAllowedImportsGroup = {
  name: 'package-allowed-imports',
  scope: 'non-test',
  syntax: [
    {
      selector: `:matches(ImportDeclaration, ExportNamedDeclaration[source], ExportAllDeclaration, TSImportType) > Literal.source[value!=${packageAllowedImportValuePattern}]`,
      message: packageAllowedImportsMessage,
    },
    {
      selector: `TSExternalModuleReference > Literal.expression[value!=${packageAllowedImportValuePattern}]`,
      message: packageAllowedImportsMessage,
    },
  ],
};

const appRawHonoAppGroup = {
  name: 'app-no-raw-hono-app',
  scope: 'non-test',
  importPaths: rawHonoAppImportPaths,
  syntax: [rawHonoBaseNewSyntax],
};

const apiRawHonoAppGroup = {
  name: 'api-no-raw-hono-app',
  scope: 'non-test',
  importPaths: [
    {
      name: '@hono/zod-openapi',
      importNames: ['default'],
      message: rawHonoAppMessage,
    },
  ],
  syntax: [rawHonoBaseNewSyntax],
};

const appImmutableDataMessage =
  'オブジェクトや配列を書き換えないでください。新しい値を作って返してください（スプレッド、toSorted、toSpliced など）。書き換えると、Lint が値の出どころを追えなくなります。';

const mutatingArrayMethodPattern =
  '/^(push|pop|shift|unshift|splice|sort|reverse|fill|copyWithin)$/';
const mutatingArrayMethodMatch = `:matches([computed=false][property.name=${mutatingArrayMethodPattern}], [computed=true][property.value=${mutatingArrayMethodPattern}], [computed=true][property.type='TemplateLiteral'][property.expressions.length=0][property.quasis.0.value.cooked=${mutatingArrayMethodPattern}])`;

const appImmutableDataGroup = {
  name: 'app-immutable-data',
  scope: 'non-test',
  syntax: [
    {
      selector: "AssignmentExpression[left.type='MemberExpression']",
      message: appImmutableDataMessage,
    },
    {
      selector:
        "ForInStatement[left.type='MemberExpression'], ForOfStatement[left.type='MemberExpression']",
      message: appImmutableDataMessage,
    },
    {
      selector:
        'ArrayPattern > MemberExpression.elements, ObjectPattern > Property > MemberExpression.value, AssignmentPattern > MemberExpression.left, RestElement > MemberExpression.argument',
      message: appImmutableDataMessage,
    },
    {
      selector:
        'AssignmentExpression > TSSatisfiesExpression.left, UpdateExpression > TSSatisfiesExpression.argument, ForInStatement > TSSatisfiesExpression.left, ForOfStatement > TSSatisfiesExpression.left, ArrayPattern > TSSatisfiesExpression.elements, ObjectPattern > Property > TSSatisfiesExpression.value, AssignmentPattern > TSSatisfiesExpression.left, RestElement > TSSatisfiesExpression.argument',
      message: appImmutableDataMessage,
    },
    {
      selector: "UnaryExpression[operator='delete']",
      message: appImmutableDataMessage,
    },
    {
      selector: "UpdateExpression[argument.type='MemberExpression']",
      message: appImmutableDataMessage,
    },
    {
      selector: [
        `CallExpression > MemberExpression.callee${mutatingArrayMethodMatch}`,
        `CallExpression > ChainExpression.callee > MemberExpression${mutatingArrayMethodMatch}`,
        `CallExpression > TSSatisfiesExpression.callee > MemberExpression${mutatingArrayMethodMatch}`,
        `CallExpression > TSSatisfiesExpression.callee > ChainExpression.expression > MemberExpression.expression${mutatingArrayMethodMatch}`,
        `TaggedTemplateExpression > MemberExpression.tag${mutatingArrayMethodMatch}`,
      ].join(', '),
      message: appImmutableDataMessage,
    },
  ],
};

const appImmutableEntryMessage =
  'オブジェクトや配列を書き換える関数（Object.assign・defineProperty・setPrototypeOf・Reflect・Proxy・アクセサなど）を使わないでください。スプレッド構文で新しいオブジェクトを作って返してください。書き換えると、Lint が値の出どころを追えなくなります。';

const appImmutableEntryGroup = {
  name: 'app-immutable-entries',
  scope: 'non-test',
  properties: [
    'assign',
    'defineProperty',
    'defineProperties',
    'setPrototypeOf',
    'deleteProperty',
    '__defineGetter__',
    '__defineSetter__',
    'Reflect',
    'Proxy',
  ].map((property) => ({
    property,
    message: appImmutableEntryMessage,
  })),
  syntax: [
    {
      selector: "ObjectExpression > Property[kind='get'], ObjectExpression > Property[kind='set']",
      message: appImmutableEntryMessage,
    },
  ],
};

const apiGroup = {
  name: 'api',
  scope: 'all',
  importPaths: [
    {
      name: '@hono/zod-openapi',
      importNames: ['OpenAPIHono'],
      message: 'OpenAPIHono を直接生成せず、@keel/runtime/http の createKeelApp を使ってください。',
    },
  ],
  importPatterns: [
    {
      regex: '^hono(/|$)',
      message:
        'apps/api では hono を直接 import せず、@keel/runtime/http の createKeelApp / keelPublicRoute / keelRoute / keelMutationRoute を使ってください。',
    },
  ],
};

const apiRawDbDriverGroup = {
  name: 'api-raw-db-driver',
  scope: 'non-test',
  importPatterns: [
    {
      regex: '^(pg|pg-pool|@electric-sql/pglite|postgres)(/|$)',
      message:
        'pg / pg-pool / @electric-sql/pglite / postgres の直接 import は禁止です。DB 操作は adapter/infrastructure/db/client.ts と @keel/runtime の createScopedRepo を経由してください。',
    },
  ],
};

const apiTableDefinitionMessage =
  'pgTable / pgTableCreator を直接使わず、@keel/runtime/table の keelTable（冪等キーのテーブルは keelIdempotencyTable）を使ってください。素の定義では、テナントを含む一意制約と複合外部キーが張られません。';
const apiSingleColumnReferencesMessage =
  '単一列の外部キー（.references()）は tenant_id を含まず、別テナントの行への参照を DB で止められないため禁止です。@keel/runtime/table の tenantRef / optionalTenantRef / optionalTenantSelfRef を使ってください。';
const referencesPropertyMatch =
  ":matches([computed=false][property.name='references'], [computed=true][property.value='references'], [computed=true][property.type='TemplateLiteral'][property.expressions.length=0][property.quasis.0.value.cooked='references'])";

const apiTableDefinitionGroup = {
  name: 'api-table-definition',
  scope: 'non-test',
  importPatterns: [
    {
      regex: '^drizzle-orm(/pg-core(/|$)|$)',
      importNames: ['pgTable', 'pgTableCreator'],
      allowTypeImports: true,
      message: apiTableDefinitionMessage,
    },
  ],
  syntax: [
    {
      selector:
        "TSImportEqualsDeclaration[importKind!='type'] > TSExternalModuleReference > Literal.expression[value=/^drizzle-orm(\\/pg-core(\\/|$)|$)/]",
      message: apiTableDefinitionMessage,
    },
    {
      selector: [
        `CallExpression > MemberExpression.callee${referencesPropertyMatch}`,
        `CallExpression > ChainExpression.callee > MemberExpression.expression${referencesPropertyMatch}`,
        `CallExpression > TSSatisfiesExpression.callee > MemberExpression.expression${referencesPropertyMatch}`,
        `CallExpression > TSSatisfiesExpression.callee > ChainExpression.expression > MemberExpression.expression${referencesPropertyMatch}`,
      ].join(', '),
      message: apiSingleColumnReferencesMessage,
    },
  ],
};

const apiRouteDefinitionMessage =
  '@hono/zod-openapi の createRoute や旧ルート構築 API を直接使わず、@keel/runtime/http の keelPublicRoute / keelRoute / keelMutationRoute を使ってください。';

const apiRouteDefinitionGroup = {
  name: 'api-route-definition',
  scope: 'non-test',
  importPatterns: [
    {
      regex: '^@hono/zod-openapi(/|$)',
      importNames: [
        'createRoute',
        'RouteConfig',
        'RouteHandler',
        'RouteHook',
        'RouteConfigToEnv',
        'RouteConfigToTypedResponse',
        'extendZodWithOpenApi',
      ],
      allowTypeImports: true,
      message: apiRouteDefinitionMessage,
    },
  ],
  syntax: [
    {
      selector:
        "TSImportEqualsDeclaration[importKind!='type'] > TSExternalModuleReference > Literal.expression[value=/^@hono\\/zod-openapi(\\/|$)/]",
      message: apiRouteDefinitionMessage,
    },
  ],
};

const reportInternalErrorProperty =
  "Property:matches([computed=false][key.name='reportInternalError'], [key.value='reportInternalError'])";
const emptyReportInternalErrorMessage =
  'reportInternalError に中身のない空関数を渡さないでください。500 エラーが記録に残らなくなるため、構造化ログや監視基盤への送信処理を実装してください。';

const apiReportInternalErrorGroup = {
  name: 'api-report-internal-error',
  scope: 'non-test',
  syntax: [
    {
      selector: `${reportInternalErrorProperty} > :matches(ArrowFunctionExpression, FunctionExpression)[body.type='BlockStatement'][body.body.length=0]`,
      message: emptyReportInternalErrorMessage,
    },
    {
      selector: `${reportInternalErrorProperty} > ArrowFunctionExpression:matches([body.type='Identifier'][body.name='undefined'], [body.type='UnaryExpression'][body.operator='void'][body.argument.type=/^(Literal|Identifier)$/])`,
      message: emptyReportInternalErrorMessage,
    },
    {
      selector: `${reportInternalErrorProperty} > :matches(ArrowFunctionExpression, FunctionExpression)[body.type='BlockStatement'][body.body.length=1] > BlockStatement.body > ReturnStatement:matches([argument=null], [argument.type='Identifier'][argument.name='undefined'], [argument.type='UnaryExpression'][argument.operator='void'][argument.argument.type=/^(Literal|Identifier)$/])`,
      message: emptyReportInternalErrorMessage,
    },
  ],
};

const mutationMessage =
  'useMutation / mutationOptions / MutationObserver を直接使わず、@keel/ui の useAppMutation を使ってください。';

const webRuntimeMessage =
  '@keel/runtime のルート・/http・/table はサーバー専用 (drizzle-orm / pg / hono を含む) です。web ではブラウザで安全な @keel/runtime/auth-context・@keel/runtime/http-error・@keel/runtime/pagination だけを使ってください。';

const webGroup = {
  name: 'web',
  scope: 'all',
  importPaths: [
    {
      name: '@tanstack/react-query',
      importNames: ['useMutation', 'mutationOptions'],
      message: mutationMessage,
    },
    {
      name: '@tanstack/query-core',
      importNames: ['MutationObserver'],
      message: mutationMessage,
    },
    ...['@keel/runtime', '@keel/runtime/http', '@keel/runtime/table'].map((name) => ({
      name,
      message: webRuntimeMessage,
    })),
  ],
  importPatterns: [
    {
      group: ['node:*'],
      message: 'web はブラウザで動くため Node.js の組み込みモジュールを import できません。',
    },
    {
      regex: '^(drizzle-orm|pg|hono)(/|$)|^@hono/',
      message:
        'web からサーバー専用パッケージ (drizzle-orm / pg / hono) を import できません。API は features/*/api.ts 経由で呼んでください。',
    },
    {
      regex:
        '^(axios|ky|ofetch|got|superagent|wretch|undici|cross-fetch|node-fetch|isomorphic-fetch|whatwg-fetch|graphql-request|socket\\.io-client|jquery)(/|$)',
      message:
        'web から HTTP クライアントのライブラリを import できません。取得は @keel/ui の apiGet、更新は apiMutation を features/*/api.ts に書いて使ってください。',
    },
  ],
};

const webApiInternalImportPath = {
  name: '@keel/ui',
  importNames: ['newNetworkError', 'parseApiError', 'parseApiResponse'],
  message:
    'API エラーやレスポンスをアプリ側で組み立てず、@keel/ui の apiGet が返す Result と useAppMutation の結果を使ってください。',
};

const webFetchGlobals = [
  {
    name: 'fetch',
    message: 'fetch を直接呼ばないでください。取得は @keel/ui の apiGet、更新は apiMutation を features/*/api.ts に書いて使ってください。',
  },
  {
    name: 'XMLHttpRequest',
    message:
      'XMLHttpRequest を直接使わないでください。取得は @keel/ui の apiGet、更新は apiMutation を features/*/api.ts に書いて使ってください。',
  },
];

const webFetchProperties = [
  ...['window', 'globalThis', 'self'].flatMap((object) => [
    {
      object,
      property: 'fetch',
      message: 'fetch を直接呼ばないでください。取得は @keel/ui の apiGet、更新は apiMutation を features/*/api.ts に書いて使ってください。',
    },
    {
      object,
      property: 'XMLHttpRequest',
      message:
        'XMLHttpRequest を直接使わないでください。取得は @keel/ui の apiGet、更新は apiMutation を features/*/api.ts に書いて使ってください。',
    },
  ]),
  {
    object: 'navigator',
    property: 'sendBeacon',
    message:
      'navigator.sendBeacon を直接使わないでください。取得は @keel/ui の apiGet、更新は apiMutation を features/*/api.ts に書いて使ってください。',
  },
];

const webFetchGroup = {
  name: 'web-fetch',
  scope: 'non-test',
  importPaths: [webApiInternalImportPath],
  properties: webFetchProperties,
  globals: webFetchGlobals,
};

const qaLiteralPattern = '/(^|[^a-z0-9_-])(x-keel-|keel_qa_|tenant-[a-z]($|[^a-z0-9_-]))/i';

const appQaLiteralSyntax = [
  {
    selector: `Literal[value=${qaLiteralPattern}]`,
    message:
      'QA 用のヘッダ・Cookie・テナント固定値は __qa / qa-main / 認証アダプタ以外で使用しないでください。',
  },
  {
    selector: `TemplateElement[value.raw=${qaLiteralPattern}]`,
    message:
      'QA 用のヘッダ・Cookie・テナント固定値は __qa / qa-main / 認証アダプタ以外で使用しないでください。',
  },
];

const appQaLiteralGroup = { name: 'app-qa-literal', scope: 'all', syntax: appQaLiteralSyntax };

const webTestIdMessage =
  'data-testid は Feature Map と E2E の静的解析のため、ドット区切りの文字列リテラル（例: data-testid="shell.nav-home"）で直接書いてください。操作系 UI は @keel/ui コンポーネントの testId prop を使ってください。';
const webTestIdAttribute = 'JSXAttribute[name.name=/^data-testid$/i]';

const typeWrapperSelector =
  ':matches(TSAsExpression, TSSatisfiesExpression, TSTypeAssertion, TSNonNullExpression)';
const wrappedObjectPaths = (prefix) => [
  `${prefix} > ObjectExpression`,
  `${prefix} > ${typeWrapperSelector} > ObjectExpression`,
  `${prefix} > ${typeWrapperSelector} > ${typeWrapperSelector} > ObjectExpression`,
];
const webTestIdSpreadProperty = 'Property[key.value=/^data-testid$/i]';
const webTestIdSpreadDepth0 = wrappedObjectPaths('JSXSpreadAttribute');
const webTestIdSpreadDepth1 = webTestIdSpreadDepth0.flatMap((path) =>
  wrappedObjectPaths(`${path} > SpreadElement`),
);
const webTestIdSpreadDepth2 = webTestIdSpreadDepth1.flatMap((path) =>
  wrappedObjectPaths(`${path} > SpreadElement`),
);
const webTestIdSpreadSelector = [
  ...webTestIdSpreadDepth0,
  ...webTestIdSpreadDepth1,
  ...webTestIdSpreadDepth2,
]
  .map((path) => `${path} > ${webTestIdSpreadProperty}`)
  .join(', ');

const webImportMetaGlobMessage =
  'import.meta.glob は Feature Map の静的解析で追えないため禁止です。静的な import 文で明示的に読み込んでください。';
const webTestIdSpreadAfterMessage =
  'data-testid の後ろに JSX スプレッド属性を書くと、静的な testId が実行時に上書きされ Feature Map 抽出でもエラーになります。スプレッド属性を先に書き、後ろに静的な data-testid を配置してください。';

const webTestIdSyntax = [
  {
    selector: `${webTestIdAttribute}[value.type!='Literal']`,
    message: webTestIdMessage,
  },
  {
    selector: `${webTestIdAttribute} > Literal[value!=/^[^\\s.]+(?:\\.[^\\s.]+)+$/]`,
    message: webTestIdMessage,
  },
  {
    selector: webTestIdSpreadSelector,
    message: webTestIdMessage,
  },
  {
    selector: `JSXOpeningElement > ${webTestIdAttribute} ~ JSXSpreadAttribute`,
    message: webTestIdSpreadAfterMessage,
  },
  {
    selector:
      "MemberExpression[object.type='MetaProperty'][object.meta.name='import'][object.property.name='meta']:matches([computed=false][property.name='glob'], [computed=true][property.value='glob'])",
    message: webImportMetaGlobMessage,
  },
  {
    selector:
      "VariableDeclarator[init.type='MetaProperty'][init.meta.name='import'][init.property.name='meta'] > ObjectPattern > Property:matches([key.name='glob'], [key.value='glob'])",
    message: webImportMetaGlobMessage,
  },
];

const webTestIdGroup = { name: 'web-test-id', scope: 'all', syntax: webTestIdSyntax };

const newApiErrorKindProperty = (kindPattern) =>
  `Property:matches([computed=false][key.name='kind'], [key.value='kind']):matches([value.value=${kindPattern}], [value.expression.value=${kindPattern}], [value.type='TemplateLiteral'][value.expressions.length=0][value.quasis.0.value.cooked=${kindPattern}], [value.expression.type='TemplateLiteral'][value.expression.expressions.length=0][value.expression.quasis.0.value.cooked=${kindPattern}])`;
const apiErrorFieldPattern = '/^(status|code|message|cause|fieldErrors|retryable)$/';
const webApiErrorMessage =
  '画面側で ApiError を手組みしないでください。@keel/ui の apiGet が返す Result と useAppMutation の結果を使い、前提条件が揃わないクエリは skipToken で無効化してください。';

const webApiErrorSyntax = [
  {
    selector: `ObjectExpression:has(> ${newApiErrorKindProperty('/^NetworkError$/')})`,
    message: webApiErrorMessage,
  },
  {
    selector: `ObjectExpression:has(> ${newApiErrorKindProperty('/^(UnexpectedResponse|ApiError)$/')}):has(> :matches(SpreadElement, Property[computed=false][key.name=${apiErrorFieldPattern}], Property[key.value=${apiErrorFieldPattern}]))`,
    message: webApiErrorMessage,
  },
];

const webApiErrorGroup = { name: 'web-api-error', scope: 'all', syntax: webApiErrorSyntax };

const webQueryCacheMessage =
  'React Query のキャッシュを直接取り出さないでください。再取得の対象は useAppMutation の affectedQueries で宣言してください。';

const webQueryCacheGroup = {
  name: 'web-no-query-cache',
  scope: 'all',
  properties: [
    { property: 'getQueryCache', message: webQueryCacheMessage },
    { property: 'getMutationCache', message: webQueryCacheMessage },
  ],
};

const apiDbClientDynamicImportGroup = {
  name: 'api-db-client-dynamic-import',
  scope: 'non-test',
  syntax: [
    {
      selector:
        "ImportExpression:matches([source.type!='Literal'], [source.value!='drizzle-orm/pglite'])",
      message:
        "動的 import() は依存関係やガードレールの静的解析をすり抜けるため禁止です。このファイルで許可されているのはリテラルの import('drizzle-orm/pglite') のみです。",
    },
  ],
};

const appNoJsSourceGroup = {
  name: 'app-no-js-source',
  scope: 'all',
  syntax: [
    {
      selector: 'Program',
      message:
        'apps/*/src 配下に JavaScript ソースファイル（.js / .jsx / .mjs / .cjs）を置かないでください。TypeScript（.ts / .tsx / .mts / .cts）で記述してください。',
    },
  ],
};

const appNoBindCallApplyMessage =
  'bind・call・apply を使わないでください。this を使わない書き方では不要で、Lint が呼び出しを追えなくなります。関数をそのまま呼ぶか、必要な値を引数で受け取る関数を書いてください。';

const appNoBindCallApplyGroup = {
  name: 'app-no-bind-call-apply',
  scope: 'all',
  properties: ['bind', 'call', 'apply'].map((property) => ({
    property,
    message: appNoBindCallApplyMessage,
  })),
  syntax: [
    {
      selector:
        "MemberExpression:matches([object.name='Function'], [object.property.name='Function'], [object.property.value='Function']):matches([computed=false][property.name='prototype'], [computed=true][property.value='prototype'], [computed=true][property.type='TemplateLiteral'][property.expressions.length=0][property.quasis.0.value.cooked='prototype'])",
      message: appNoBindCallApplyMessage,
    },
    {
      selector:
        "VariableDeclarator:matches([init.name='Function'], [init.property.name='Function'], [init.property.value='Function']) > ObjectPattern > Property:matches([computed=false][key.name='prototype'], [key.value='prototype'], [key.type='TemplateLiteral'][key.expressions.length=0][key.quasis.0.value.cooked='prototype'])",
      message: appNoBindCallApplyMessage,
    },
  ],
};

const appNoNodeModuleMessage =
  '案件のコードでは node:module / module を読み込めません。モジュールの読み込み方を実行時に差し替えられ、依存関係の静的解析をすり抜けるためです。必要なものは、トップレベルの静的な import 文で直接読み込んでください。';

const nodeModuleName = '/^(node:)?module$/';
const nodeModuleSpecifier = `:matches(Literal[value=${nodeModuleName}], TemplateLiteral[expressions.length=0][quasis.0.value.cooked=${nodeModuleName}])`;
const requireCall =
  "CallExpression:matches([callee.name='require'], [callee.property.name='require'], [callee.property.value='require'], [callee.property.quasis.0.value.cooked='require'])";

const appNoNodeModuleGroup = {
  name: 'app-no-node-module',
  scope: 'all',
  importPaths: ['node:module', 'module'].map((name) => ({
    name,
    message: appNoNodeModuleMessage,
  })),
  syntax: [
    {
      selector: [
        `ImportExpression > ${nodeModuleSpecifier}.source`,
        `ImportExpression > TSSatisfiesExpression.source > ${nodeModuleSpecifier}.expression`,
      ].join(', '),
      message: appNoNodeModuleMessage,
    },
    {
      selector: [
        `${requireCall} > ${nodeModuleSpecifier}.arguments`,
        `${requireCall} > TSSatisfiesExpression.arguments > ${nodeModuleSpecifier}.expression`,
      ].join(', '),
      message: appNoNodeModuleMessage,
    },
  ],
};

const appImportMetaUrlMessage =
  'import.meta.url を基準にする new URL の行き先は、同じディレクトリから下のファイルを ./ で始まる文字列リテラルで直接書いてください（..・node_modules・dist・playwright-report・test-results・圧縮済みの .min. のファイル・\\・%・?・# は使えません）。ほかの場所のファイルは、静的な import 文（アセットは ?url、ワーカーは ?worker）で読み込んでください。';
const appImportMetaResolveMessage =
  'import.meta.resolve は、依存関係の静的解析をすり抜けてファイルの場所を取り出せるため禁止です。必要なモジュールは、トップレベルの静的な import 文で読み込んでください。';

const importMetaObject =
  "[object.type='MetaProperty'][object.meta.name='import'][object.property.name='meta']";
const importMetaUrl = `MemberExpression${importMetaObject}:matches([computed=false][property.name='url'], [property.value='url'], [property.quasis.0.value.cooked='url'])`;
const safeModuleRelativePath = String.raw`/^\.\/(?!(?:[^\/]*\/)*(?:\.\.?|node_modules|dist|playwright-report|test-results)(?:\/|$))(?![^]*[.\-_]min\.[^\/]*$)[^\\%?#\u0000-\u001f]*(?<! )$/i`;
const unsafeUrlConstruction = `NewExpression:matches([callee.name='URL'], [callee.property.name='URL'], [callee.property.value='URL'], [callee.property.quasis.0.value.cooked='URL']):not([arguments.0.type='Literal'][arguments.0.value=${safeModuleRelativePath}]):not([arguments.0.type='TemplateLiteral'][arguments.0.expressions.length=0][arguments.0.quasis.0.value.cooked=${safeModuleRelativePath}])`;

const appSafeImportMetaUrlGroup = {
  name: 'app-safe-import-meta-url',
  scope: 'all',
  syntax: [
    {
      selector: [
        `${unsafeUrlConstruction} > ${importMetaUrl}:nth-child(2).arguments`,
        `${unsafeUrlConstruction} > :nth-child(2).arguments ${importMetaUrl}`,
      ].join(', '),
      message: appImportMetaUrlMessage,
    },
    {
      selector: `MemberExpression${importMetaObject}:matches([computed=false][property.name='resolve'], [property.value='resolve'], [property.quasis.0.value.cooked='resolve'])`,
      message: appImportMetaResolveMessage,
    },
    {
      selector:
        "VariableDeclarator[init.type='MetaProperty'][init.meta.name='import'][init.property.name='meta'] > ObjectPattern > Property:matches([computed=false][key.name='resolve'], [key.value='resolve'], [key.quasis.0.value.cooked='resolve'])",
      message: appImportMetaResolveMessage,
    },
  ],
};

const appNoDynamicMethodCallMessage =
  '動的なキーでのメソッド呼び出し（obj[key](...)）は、呼び出し先の静的解析と不変条件の検査を迂回するため禁止です。明示的なプロパティ名でメソッドを呼ぶか、switch で分岐してください。';

const dynamicComputedPropertyMatch =
  "[computed=true]:not([property.type='Literal']):not([property.type='TemplateLiteral'][property.expressions.length=0])";

const appNoDynamicMethodCallGroup = {
  name: 'app-no-dynamic-method-call',
  scope: 'non-test',
  syntax: [
    {
      selector: [
        `CallExpression > MemberExpression.callee${dynamicComputedPropertyMatch}`,
        `CallExpression > ChainExpression.callee > MemberExpression.expression${dynamicComputedPropertyMatch}`,
        `CallExpression > TSSatisfiesExpression.callee > MemberExpression.expression${dynamicComputedPropertyMatch}`,
        `CallExpression > TSSatisfiesExpression.callee > ChainExpression.expression > MemberExpression.expression${dynamicComputedPropertyMatch}`,
      ].join(', '),
      message: appNoDynamicMethodCallMessage,
    },
  ],
};

const newAppConfigs = ({ files, ignores = [], groups, exemptGroupNames = [] }) => {
  const qaFiles = newFileIntersection(files, qaExemptAppFiles);
  return [
    ...newRestrictionConfigs({
      files,
      ignores: [...ignores, ...qaExemptAppFiles],
      groups: [
        appNoBindCallApplyGroup,
        appNoNodeModuleGroup,
        appSafeImportMetaUrlGroup,
        appGroup,
        appQaLiteralGroup,
        ...groups,
      ],
      exemptGroupNames,
    }),
    ...newRestrictionConfigs({
      files: qaFiles,
      ignores,
      groups: [
        appNoBindCallApplyGroup,
        appNoNodeModuleGroup,
        appSafeImportMetaUrlGroup,
        appGroup,
        ...groups,
      ],
      exemptGroupNames,
    }),
    ...newRestrictionConfigs({
      files: newFileIntersection(files, appSrcJsFiles),
      ignores: [...ignores, ...qaExemptAppFiles],
      groups: [
        appNoBindCallApplyGroup,
        appNoNodeModuleGroup,
        appSafeImportMetaUrlGroup,
        appGroup,
        appQaLiteralGroup,
        appNoJsSourceGroup,
        ...groups,
      ],
      exemptGroupNames,
    }),
    ...newRestrictionConfigs({
      files: newFileIntersection(qaFiles, appSrcJsFiles),
      ignores,
      groups: [
        appNoBindCallApplyGroup,
        appNoNodeModuleGroup,
        appSafeImportMetaUrlGroup,
        appGroup,
        appNoJsSourceGroup,
        ...groups,
      ],
      exemptGroupNames,
    }),
  ];
};

const defaultIgnores = [
  'docs/**',
  '.keel/**',
  '.direnv/**',
  'playwright-report/**',
  'test-results/**',
  'e2e/playwright-report/**',
  'e2e/test-results/**',
  'apps/*/dist/**',
  'packages/*/dist/**',
  'apps/web/src/routeTree.gen.ts',
  '*.config.*',
  'apps/*/*.config.*',
  'packages/*/*.config.*',
];

const packageSourceGroups = [
  appNoBindCallApplyGroup,
  appNoNodeModuleGroup,
  appSafeImportMetaUrlGroup,
  appGroup,
  appQaLiteralGroup,
  runtimeTestingImportGroup,
  runtimeQaImportGroup,
  runtimeArchiveImportGroup,
  runtimeQaProtocolImportGroup,
  packageRawHonoAppGroup,
  packageAllowedImportsGroup,
  appImmutableDataGroup,
  appImmutableEntryGroup,
  appNoDynamicMethodCallGroup,
  apiRawDbDriverGroup,
  apiReportInternalErrorGroup,
  webGroup,
  webFetchGroup,
  webTestIdGroup,
  webApiErrorGroup,
  webQueryCacheGroup,
];

export const presetRestrictionGroups = [
  e2eGroup,
  playwrightImportGroup,
  e2eSpecGroup,
  e2eQaSpecGroup,
  appGroup,
  runtimeTestingImportGroup,
  runtimeQaImportGroup,
  runtimeArchiveImportGroup,
  runtimeQaProtocolImportGroup,
  packageRawHonoAppGroup,
  packageAllowedImportsGroup,
  appRawHonoAppGroup,
  apiRawHonoAppGroup,
  appImmutableDataGroup,
  appImmutableEntryGroup,
  appNoDynamicMethodCallGroup,
  apiGroup,
  apiRawDbDriverGroup,
  apiTableDefinitionGroup,
  apiRouteDefinitionGroup,
  apiReportInternalErrorGroup,
  webGroup,
  webFetchGroup,
  appQaLiteralGroup,
  webTestIdGroup,
  webApiErrorGroup,
  webQueryCacheGroup,
  apiDbClientDynamicImportGroup,
  appNoJsSourceGroup,
  appNoBindCallApplyGroup,
  appNoNodeModuleGroup,
  appSafeImportMetaUrlGroup,
];

export const newKeelEslintConfig = () =>
  defineConfig(
    {
      ignores: defaultIgnores,
    },
    crossCuttingConfigs,
    newRestrictionConfigs({
      files: [`**/*.${sourceExtensions}`],
      groups: [
        appNoBindCallApplyGroup,
        appNoNodeModuleGroup,
        appSafeImportMetaUrlGroup,
        runtimeQaImportGroup,
        runtimeArchiveImportGroup,
        runtimeQaProtocolImportGroup,
      ],
    }),
    {
      files: [`**/*.${sourceExtensions}`],
      rules: {
        'functional/no-let': 'error',
      },
    },
    {
      files: [`**/*.${sourceExtensions}`],
      ignores: e2eSpecFiles,
      rules: Object.fromEntries(e2eSpecOnlyRules.map((ruleId) => [ruleId, 'off'])),
    },
    {
      files: [`**/*.${sourceExtensions}`],
      ignores: e2eQaSpecFiles,
      rules: Object.fromEntries(e2eQaSpecOnlyRules.map((ruleId) => [ruleId, 'off'])),
    },
    {
      files: [`**/*.${JSX_EXTENSION_GLOB}`],
      languageOptions: {
        parserOptions: {
          ecmaFeatures: { jsx: true },
          jsxPragma: null,
        },
      },
    },
    {
      files: e2eFiles,
      plugins: { playwright },
    },
    newRestrictionConfigs({
      files: e2eFiles,
      groups: [
        appNoBindCallApplyGroup,
        appNoNodeModuleGroup,
        appSafeImportMetaUrlGroup,
        runtimeQaImportGroup,
        runtimeArchiveImportGroup,
        e2eGroup,
        playwrightImportGroup,
      ],
    }),
    newRestrictionConfigs({
      files: e2eSpecFiles,
      groups: [
        appNoBindCallApplyGroup,
        appNoNodeModuleGroup,
        appSafeImportMetaUrlGroup,
        runtimeQaImportGroup,
        runtimeArchiveImportGroup,
        e2eGroup,
        playwrightImportGroup,
        e2eSpecGroup,
      ],
    }),
    newRestrictionConfigs({
      files: e2eQaSpecFiles,
      groups: [
        appNoBindCallApplyGroup,
        appNoNodeModuleGroup,
        appSafeImportMetaUrlGroup,
        runtimeQaImportGroup,
        runtimeArchiveImportGroup,
        e2eGroup,
        playwrightImportGroup,
        e2eSpecGroup,
        e2eQaSpecGroup,
      ],
    }),
    newRestrictionConfigs({
      files: e2eFixtureFiles,
      groups: [
        appNoBindCallApplyGroup,
        appNoNodeModuleGroup,
        appSafeImportMetaUrlGroup,
        runtimeQaImportGroup,
        runtimeArchiveImportGroup,
        e2eGroup,
      ],
    }),
    newRestrictionConfigs({
      files: packageSourceFiles,
      groups: packageSourceGroups,
    }),
    newRestrictionConfigs({
      files: packageSrcJsFiles,
      groups: [...packageSourceGroups, appNoJsSourceGroup],
    }),
    newAppConfigs({
      files: appFiles,
      groups: [
        runtimeQaImportGroup,
        runtimeArchiveImportGroup,
        runtimeQaProtocolImportGroup,
        appRawHonoAppGroup,
      ],
    }),
    newAppConfigs({
      files: appSourceFiles,
      groups: [
        runtimeTestingImportGroup,
        runtimeQaImportGroup,
        runtimeArchiveImportGroup,
        runtimeQaProtocolImportGroup,
        appRawHonoAppGroup,
        appImmutableDataGroup,
        appImmutableEntryGroup,
        appNoDynamicMethodCallGroup,
      ],
    }),
    newAppConfigs({
      files: apiSourceFiles,
      groups: [
        apiGroup,
        apiRawHonoAppGroup,
        apiRawDbDriverGroup,
        apiTableDefinitionGroup,
        apiRouteDefinitionGroup,
        apiReportInternalErrorGroup,
        runtimeTestingImportGroup,
        runtimeQaImportGroup,
        runtimeArchiveImportGroup,
        runtimeQaProtocolImportGroup,
        appImmutableDataGroup,
        appImmutableEntryGroup,
        appNoDynamicMethodCallGroup,
      ],
    }),
    newAppConfigs({
      files: apiDbClientFiles,
      groups: [
        apiGroup,
        apiRawHonoAppGroup,
        apiTableDefinitionGroup,
        apiRouteDefinitionGroup,
        apiReportInternalErrorGroup,
        apiDbClientDynamicImportGroup,
        runtimeTestingImportGroup,
        runtimeQaImportGroup,
        runtimeArchiveImportGroup,
        runtimeQaProtocolImportGroup,
        appImmutableDataGroup,
        appImmutableEntryGroup,
        appNoDynamicMethodCallGroup,
      ],
      exemptGroupNames: ['no-dynamic-import'],
    }),
    newAppConfigs({
      files: apiDbClientTypeFiles,
      groups: [
        apiGroup,
        apiRawHonoAppGroup,
        apiTableDefinitionGroup,
        apiRouteDefinitionGroup,
        apiReportInternalErrorGroup,
        runtimeTestingImportGroup,
        runtimeQaImportGroup,
        runtimeArchiveImportGroup,
        runtimeQaProtocolImportGroup,
        appImmutableDataGroup,
        appImmutableEntryGroup,
        appNoDynamicMethodCallGroup,
      ],
    }),
    newAppConfigs({
      files: apiArchiveRepositoryFiles,
      groups: [
        apiGroup,
        apiRawHonoAppGroup,
        apiRawDbDriverGroup,
        apiTableDefinitionGroup,
        apiRouteDefinitionGroup,
        apiReportInternalErrorGroup,
        runtimeTestingImportGroup,
        runtimeQaImportGroup,
        runtimeQaProtocolImportGroup,
        appImmutableDataGroup,
        appImmutableEntryGroup,
        appNoDynamicMethodCallGroup,
      ],
    }),
    newAppConfigs({
      files: apiQaMainFiles,
      groups: [
        apiGroup,
        apiRawHonoAppGroup,
        apiRawDbDriverGroup,
        apiTableDefinitionGroup,
        apiRouteDefinitionGroup,
        apiReportInternalErrorGroup,
        runtimeTestingImportGroup,
        runtimeArchiveImportGroup,
        appImmutableDataGroup,
        appImmutableEntryGroup,
        appNoDynamicMethodCallGroup,
      ],
    }),
    newAppConfigs({
      files: apiQaFiles,
      groups: [
        apiGroup,
        apiRawHonoAppGroup,
        apiRouteDefinitionGroup,
        apiReportInternalErrorGroup,
        runtimeTestingImportGroup,
        runtimeArchiveImportGroup,
        appImmutableDataGroup,
        appImmutableEntryGroup,
        appNoDynamicMethodCallGroup,
      ],
    }),
    newAppConfigs({
      files: webFiles,
      groups: [
        webGroup,
        webFetchGroup,
        runtimeQaImportGroup,
        runtimeArchiveImportGroup,
        runtimeQaProtocolImportGroup,
      ],
    }),
    newAppConfigs({
      files: webSourceFiles,
      groups: [
        webGroup,
        webFetchGroup,
        webQueryCacheGroup,
        runtimeTestingImportGroup,
        runtimeQaImportGroup,
        runtimeArchiveImportGroup,
        runtimeQaProtocolImportGroup,
      ],
    }),
    newAppConfigs({
      files: webSourceFiles,
      ignores: webSourceTestFiles,
      groups: [
        webGroup,
        webFetchGroup,
        webTestIdGroup,
        webApiErrorGroup,
        webQueryCacheGroup,
        runtimeTestingImportGroup,
        runtimeQaImportGroup,
        runtimeArchiveImportGroup,
        runtimeQaProtocolImportGroup,
        appImmutableDataGroup,
        appImmutableEntryGroup,
        appNoDynamicMethodCallGroup,
      ],
    }),
    newAppConfigs({
      files: webQaAuthFiles,
      ignores: webSourceTestFiles,
      groups: [
        webGroup,
        webFetchGroup,
        webTestIdGroup,
        webApiErrorGroup,
        webQueryCacheGroup,
        runtimeTestingImportGroup,
        runtimeQaImportGroup,
        runtimeArchiveImportGroup,
        appImmutableDataGroup,
        appImmutableEntryGroup,
        appNoDynamicMethodCallGroup,
      ],
    }),
    {
      files: ['apps/api/src/adapter/infrastructure/db/client.ts'],
      rules: {
        '@keel/no-raw-db': [
          'error',
          { allow: ['apps/api/src/adapter/infrastructure/db/client.ts'] },
        ],
      },
    },
    {
      files: apiQaFiles,
      rules: {
        '@keel/no-raw-db': 'off',
      },
    },
  );

export default newKeelEslintConfig();
