const { existsSync, readdirSync, realpathSync } = require('node:fs');
const { join, relative, sep } = require('node:path');
const allowlist = require('./dependency-allowlist.cjs');

const API_ENTRYPOINT_PATTERN = '^apps/api/src/(app|index|main|qa-main|openapi-print)(\\.type)?\\.ts$';
const TEST_SOURCE_FILE_PATTERN = '\\.(test|spec)\\.[cm]?[jt]sx?$';
const TEST_TARGET_FILE_PATTERN = '\\.(test|spec)\\.(?:d\\.)?[cm]?[jt]sx?$';
const ARCHIVE_REPOSITORY_PATTERN =
  '^apps/api/src/adapter/infrastructure/db/repositories/[^/]+-archive-repository\\.ts$';

const E2E_SCOPE_PATTERN = '^e2e/(?!node_modules/)';
const SOURCE_SCOPE_PATTERN = '^((?:apps|packages)/[^/]+/src)/';
const PACKAGE_SCOPES = [
  { scope: 'web', path: '^apps/web/src/' },
  { scope: 'api', path: '^apps/api/src/' },
  { scope: 'shared', path: '^packages/[^/]+/src/' },
  { scope: 'e2e', path: E2E_SCOPE_PATTERN },
  { scope: 'config', path: '^(apps|packages)/[^/]+/(?!(src|node_modules)/)' },
];
const WORKSPACE_DIRECTORY_PATTERN = /^(apps|packages)\/[^/]+$/;
const APP_DIRECTORY_PATTERN = /^apps\/(?!(?:.*\/)?node_modules(?:\/|$))/;
const SHARED_DIRECTORY_PATTERN = /^packages\/[^/]+$/;
const NODE_MODULES_PATH = '((apps|packages)/[^/]+/|e2e/|)node_modules/';
const EXTERNAL_PACKAGE_DIRECTORY_PATTERN = new RegExp(`^(\\.\\./|${NODE_MODULES_PATH})`);

const listEntries = (directory) => (existsSync(directory) ? readdirSync(directory) : []);

const listInstalledPackages = (workspace) => {
  const directory = join(workspace, 'node_modules');
  return listEntries(directory)
    .flatMap((entry) =>
      entry.startsWith('@')
        ? listEntries(join(directory, entry)).map((name) => `${entry}/${name}`)
        : [entry],
    )
    .map((name) => ({ name, path: join(directory, name) }));
};

const readLinkedDirectory = ({ path }) =>
  existsSync(path) ? relative(realpathSync('.'), realpathSync(path)).replaceAll(sep, '/') : '';

const isWorkspaceLink = (entry) => WORKSPACE_DIRECTORY_PATTERN.test(readLinkedDirectory(entry));

const installed = [
  '.',
  'e2e',
  ...['apps', 'packages'].flatMap((parent) =>
    listEntries(parent).map((name) => join(parent, name)),
  ),
].flatMap(listInstalledPackages);

const listWorkspacePackageNames = () => {
  const external = new Set(
    installed.filter((entry) => !isWorkspaceLink(entry)).map(({ name }) => name),
  );
  return [...new Set(installed.map(({ name }) => name))].filter((name) => !external.has(name));
};

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

const workspacePackageNames = listWorkspacePackageNames();
const appPackageNames = [
  ...new Set(
    installed
      .filter((entry) => APP_DIRECTORY_PATTERN.test(readLinkedDirectory(entry)))
      .map(({ name }) => name),
  ),
];

const newNamePattern = (names) => `(${names.map(escapeRegExp).join('|')})`;

const APP_TARGET_PATTERN =
  appPackageNames.length === 0
    ? '^apps/'
    : `^apps/|^(${NODE_MODULES_PATH}|)${newNamePattern(appPackageNames)}(/|$)`;

const localPackages = installed
  .filter((entry) => !EXTERNAL_PACKAGE_DIRECTORY_PATTERN.test(readLinkedDirectory(entry)))
  .map((entry) => ({
    path: entry.path.replaceAll(sep, '/'),
    isShared: SHARED_DIRECTORY_PATTERN.test(readLinkedDirectory(entry)),
  }));
const sharedPackagePaths = localPackages.filter(({ isShared }) => isShared).map(({ path }) => path);

const EXTERNAL_PACKAGE_PATTERN =
  localPackages.length === 0
    ? `^${NODE_MODULES_PATH}`
    : `^(?!${newNamePattern(localPackages.map(({ path }) => path))}/)${NODE_MODULES_PATH}`;
const SHARED_DESTINATION_PATTERNS = [
  '^packages/[^/]+/src/',
  EXTERNAL_PACKAGE_PATTERN,
  ...(sharedPackagePaths.length === 0 ? [] : [`^${newNamePattern(sharedPackagePaths)}/src/`]),
];
const E2E_DESTINATION_PATTERN = '^e2e/(?!(node_modules|playwright-report|test-results)/)';
const UNCHECKED_FILE_NAME_PATTERN = '[._-]min\\.([^/]*\\.[cm]?[jt]sx?|[cm]?[jt]sx?)$';
const UNBUILT_ROUTE_TREE_PATTERN = '^\\.\\.?/[./]*routeTree\\.gen\\.ts$';
const UNRESOLVED_LOCAL_PATTERN =
  appPackageNames.length === 0
    ? '^\\.{0,2}/'
    : `^(\\.{0,2}/|${newNamePattern(appPackageNames)}(/|$))`;

const nonWorkspaceLocalPackageNames = [
  ...new Set(
    installed
      .filter((entry) => {
        const directory = readLinkedDirectory(entry);
        return (
          existsSync(entry.path) &&
          !EXTERNAL_PACKAGE_DIRECTORY_PATTERN.test(directory) &&
          !WORKSPACE_DIRECTORY_PATTERN.test(directory)
        );
      })
      .map(({ name }) => name),
  ),
];

const newLocalDirectoryRules = (names) =>
  names.length === 0
    ? []
    : [
        { path: `^${NODE_MODULES_PATH}${newNamePattern(names)}(/|$)` },
        { couldNotResolve: true, path: `^${newNamePattern(names)}(/|$)` },
      ].map((to) => ({
        name: 'packages-no-local-directories',
        severity: 'error',
        comment:
          'このパッケージの名前は、リポジトリの中の、ワークスペースではないディレクトリに向いています。package.json の依存をバージョンの指定に直して、pnpm install を実行してください。',
        from: { path: PACKAGE_SCOPES.map(({ path }) => path) },
        to,
      }));

const newDestinationRules = ({ scope, path, destinations, comment }) => [
  {
    name: `${scope}-imports-only-allowed-places`,
    severity: 'error',
    comment,
    from: { path },
    to: {
      couldNotResolve: false,
      dependencyTypesNot: ['core'],
      pathNot: [...destinations, ...SHARED_DESTINATION_PATTERNS],
    },
  },
  {
    name: `${scope}-imports-must-resolve`,
    severity: 'error',
    comment:
      '解決できない import は使えません。import 先のファイルを作るか、import のパスを直してください。',
    from: { path },
    to: {
      couldNotResolve: true,
      path: UNRESOLVED_LOCAL_PATTERN,
      pathNot: UNBUILT_ROUTE_TREE_PATTERN,
    },
  },
];

const newAllowlistRules = ({ scope, path }) => {
  const production = allowlist[scope];
  const widest = allowlist[`${scope}-test`] ?? production;
  const testOnly = widest.filter((name) => !production.includes(name));
  const allowed = newNamePattern([...widest, ...workspacePackageNames]);
  const rule = {
    severity: 'error',
    comment:
      'このパッケージは、keel の一覧にありません。アプリには足せません。必要な場合は、keel の一覧に足す提案をしてください（人の確認が要ります）。',
    from: { path },
  };
  return [
    {
      ...rule,
      name: `${scope}-packages-allowlist`,
      to: {
        path: '(^|/)node_modules/',
        pathNot: `^${NODE_MODULES_PATH}${allowed}/(?!.*node_modules/)`,
      },
    },
    {
      ...rule,
      name: `${scope}-packages-allowlist-unresolved`,
      to: {
        dependencyTypes: ['unknown'],
        path: '^(?!\\.{0,2}/)',
        pathNot: `^${allowed}(/|$)`,
      },
    },
    ...(testOnly.length === 0
      ? []
      : [
          {
            ...rule,
            name: `${scope}-packages-allowlist-test-only`,
            from: { path, pathNot: TEST_SOURCE_FILE_PATTERN },
            to: { path: `(^|/node_modules/|^node_modules/)${newNamePattern(testOnly)}(/|$)` },
          },
        ]),
  ];
};

module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      comment: 'Circular dependencies are forbidden',
      from: {},
      to: { circular: true },
    },
    {
      name: 'api-domain-no-outer-layers',
      severity: 'error',
      comment: 'domain layer must not depend on usecase, adapter, or app entrypoints',
      from: { path: '^apps/api/src/domain/' },
      to: {
        path: `^apps/api/src/(usecase|adapter|__qa)/|${API_ENTRYPOINT_PATTERN}`,
      },
    },
    {
      name: 'api-core-no-framework-or-orm',
      severity: 'error',
      comment:
        'domain and usecase core layers must not depend on HTTP frameworks or database/ORM libraries',
      from: { path: '^apps/api/src/(domain|usecase/(interfaces|interactors))/' },
      to: {
        path: '(^|node_modules/)(hono|@hono/[^/]+|drizzle-orm|pg)(/|$)',
      },
    },
    {
      name: 'api-usecase-interfaces-only-domain',
      severity: 'error',
      comment: 'usecase/interfaces must only depend on domain and other interfaces',
      from: { path: '^apps/api/src/usecase/interfaces/' },
      to: {
        path: `^apps/api/src/(usecase/(interactors|services|repositories)|adapter|__qa)/|${API_ENTRYPOINT_PATTERN}`,
      },
    },
    {
      name: 'api-usecase-interactors-only-domain-and-interfaces',
      severity: 'error',
      comment:
        'usecase/interactors must depend only on domain and usecase/interfaces (inject concrete implementations via IContainer)',
      from: {
        path: '^apps/api/src/usecase/interactors/',
        pathNot: '\\.(test|spec)\\.[cm]?[jt]sx?$',
      },
      to: {
        path: `^apps/api/src/(adapter|usecase/(interactors|services|repositories)|__qa)/|${API_ENTRYPOINT_PATTERN}`,
      },
    },
    {
      name: 'api-usecase-interactor-tests-only-own-subject',
      severity: 'error',
      comment:
        '#32 R1: an interactor test may depend on domain and usecase/interfaces plus its own subject only; other interactors, services, repositories, adapter and __qa must be replaced by IContainer fakes',
      from: { path: '^apps/api/src/usecase/interactors/(.+)\\.(test|spec)\\.[cm]?[jt]sx?$' },
      to: {
        path: `^apps/api/src/(adapter|usecase/(interactors|services|repositories)|__qa)/|${API_ENTRYPOINT_PATTERN}`,
        pathNot: '^apps/api/src/usecase/interactors/$1\\.ts$',
      },
    },
    {
      name: 'api-usecase-services-no-adapter-or-interactors',
      severity: 'error',
      comment: 'usecase/services must not depend on adapter or usecase/interactors',
      from: { path: '^apps/api/src/usecase/services/' },
      to: {
        path: `^apps/api/src/(adapter|usecase/interactors|__qa)/|${API_ENTRYPOINT_PATTERN}`,
      },
    },
    {
      name: 'api-usecase-repositories-no-adapter-or-upper',
      severity: 'error',
      comment: 'usecase/repositories must not depend on adapter, interactors, or services',
      from: { path: '^apps/api/src/usecase/repositories/' },
      to: {
        path: `^apps/api/src/(adapter|usecase/(interactors|services)|__qa)/|${API_ENTRYPOINT_PATTERN}`,
      },
    },
    {
      name: 'api-presentation-no-infrastructure-or-di',
      severity: 'error',
      comment:
        'adapter/presentation must call usecase/interactors and must not depend on infrastructure, di, services, repositories, or __qa directly',
      from: { path: '^apps/api/src/adapter/presentation/' },
      to: {
        path: '^apps/api/src/(adapter/(infrastructure|di)|usecase/(services|repositories)|__qa)/',
      },
    },
    {
      name: 'api-infrastructure-no-presentation-di-or-interactors',
      severity: 'error',
      comment:
        'adapter/infrastructure must implement usecase/interfaces and must not depend on presentation, di, interactors, services, external repositories, or __qa',
      from: { path: '^apps/api/src/adapter/infrastructure/' },
      to: {
        path: '^apps/api/src/(adapter/(presentation|di)|usecase/(interactors|services|repositories)|__qa)/',
      },
    },
    {
      name: 'api-di-no-presentation-or-qa',
      severity: 'error',
      comment: 'adapter/di must not depend on adapter/presentation or __qa',
      from: { path: '^apps/api/src/adapter/di/' },
      to: { path: '^apps/api/src/(adapter/presentation|__qa)/' },
    },
    {
      name: 'api-main-no-qa-imports',
      severity: 'error',
      comment:
        'Non-QA API entrypoints (main, app, index, openapi-print) must not reach apps/api/src/__qa/, qa-auth modules, @keel/runtime/qa, or the fake database in @keel/runtime/testing',
      from: { path: '^apps/api/src/(app|index|main|openapi-print)(\\.type)?\\.ts$' },
      to: {
        path: '^apps/api/src/__qa/|(^|/)qa-auth([^/]*$|/)|(^|/)(@keel/runtime/(qa|testing)(/|$)|(@keel|packages)/runtime/(dist|src)/(qa|testing)(\\.|/|$))',
        reachable: true,
      },
    },
    {
      name: 'no-runtime-qa-outside-api-qa',
      severity: 'error',
      comment:
        '@keel/runtime/qa is the server-side QA entrypoint and must only be imported from apps/api/src/__qa/**, apps/api/src/qa-main.ts, or test files',
      from: {
        pathNot: `^(apps/api/src/__qa/|apps/api/src/qa-main\\.ts$)|${TEST_SOURCE_FILE_PATTERN}`,
      },
      to: {
        path: '(^|/)(@keel/runtime/qa(/|$)|(@keel|packages)/runtime/(dist|src)/qa(\\.|/|$))',
      },
    },
    {
      name: 'no-runtime-archive-outside-archive-repositories',
      severity: 'error',
      comment:
        'The reader that includes soft-deleted rows must only be imported from apps/api/src/adapter/infrastructure/db/repositories/*-archive-repository.ts or test files; read active rows with the default scoped reader',
      from: { pathNot: `${ARCHIVE_REPOSITORY_PATTERN}|${TEST_SOURCE_FILE_PATTERN}` },
      to: {
        path: '(^|/)(@keel/runtime/archive(/|$)|(@keel|packages)/runtime/(dist|src)/archive(\\.|/|$))',
      },
    },
    {
      name: 'api-archive-repositories-only-from-di',
      severity: 'error',
      comment:
        '*-archive-repository.ts returns soft-deleted rows and must only be imported from adapter/di or test files, never borrowed by another repository',
      from: { pathNot: `^apps/api/src/adapter/di/|${TEST_SOURCE_FILE_PATTERN}` },
      to: { path: ARCHIVE_REPOSITORY_PATTERN },
    },
    {
      name: 'api-repository-tests-no-fake-database',
      severity: 'error',
      comment:
        'Tests under apps/api/src/adapter/infrastructure/** must not reach anything in @keel/runtime/testing (createFakeKeelDatabase, createFakeRepositories, readTxNow), directly or through a helper file; run the real repository against PGlite instead',
      from: { path: `^apps/api/src/adapter/infrastructure/.*${TEST_SOURCE_FILE_PATTERN}` },
      to: {
        path: '(^|/)(@keel/runtime/testing(/|$)|(@keel|packages)/runtime/(dist|src)/testing(\\.|/|$))',
        reachable: true,
      },
    },
    {
      name: 'api-qa-top-level-only',
      severity: 'error',
      comment: '__qa is only allowed directly under apps/api/src so the __qa isolation rules apply to it',
      from: {},
      to: { path: '^apps/api/src/.+/__qa/' },
    },
    {
      name: 'api-runtime-no-dev-deps',
      severity: 'error',
      comment:
        '#37 R2: apps/api production code must not import devDependencies at runtime (type-only imports and test files are exempt)',
      from: { path: '^apps/api/src/', pathNot: '\\.(test|spec)\\.[cm]?[jt]sx?$' },
      to: { dependencyTypes: ['npm-dev'], dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'api-runtime-no-static-pglite-driver',
      severity: 'error',
      comment:
        '#37 R2: apps/api production code must not statically import the drizzle-orm/pglite driver; load it with a dynamic import() only on the QA / test path',
      from: { path: '^apps/api/src/', pathNot: '\\.(test|spec)\\.[cm]?[jt]sx?$' },
      to: {
        path: '(^|node_modules/)drizzle-orm/pglite(/|$)',
        dynamic: false,
        dependencyTypesNot: ['type-only'],
      },
    },
    {
      name: 'api-no-direct-hono-import',
      severity: 'error',
      comment:
        'apps/api must not import hono directly; use createKeelApp / keelPublicRoute / keelRoute / keelMutationRoute from @keel/runtime/http',
      from: { path: '^apps/api/src/' },
      to: { path: '(^|node_modules/)hono(/|$)' },
    },
    {
      name: 'api-no-raw-db-driver-import',
      severity: 'error',
      comment:
        'apps/api must not import raw database drivers (pg, pg-pool, @electric-sql/pglite, postgres) outside adapter/infrastructure/db/client(.type).ts, __qa/, and tests',
      from: {
        path: '^apps/api/src/',
        pathNot:
          '^(apps/api/src/adapter/infrastructure/db/client(\\.type)?\\.ts$|apps/api/src/__qa/)|\\.(test|spec)\\.[cm]?[jt]sx?$',
      },
      to: {
        path: '(^|node_modules/)(pg|pg-pool|@electric-sql/pglite|postgres)(/|$)',
      },
    },
    {
      name: 'web-no-cross-feature-imports',
      severity: 'error',
      comment: 'Web features must not import internals of other web features',
      from: { path: '^apps/web/src/features/([^/]+)/' },
      to: {
        path: '^apps/web/src/features/',
        pathNot: '^apps/web/src/features/$1/',
      },
    },
    {
      name: 'web-features-no-routes',
      severity: 'error',
      comment: 'Web features must not depend on routes',
      from: { path: '^apps/web/src/features/' },
      to: { path: '^apps/web/src/routes/' },
    },
    {
      name: 'web-shared-no-features-or-routes',
      severity: 'error',
      comment: 'Web shared modules must not depend on features or routes',
      from: { path: '^apps/web/src/shared/' },
      to: { path: '^apps/web/src/(features|routes)/' },
    },
    {
      name: 'web-no-node-builtins',
      severity: 'error',
      comment: 'Web app code runs in the browser and must not import Node.js built-in modules',
      from: { path: '^apps/web/src/' },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'web-no-server-runtime-or-packages',
      severity: 'error',
      comment:
        'Web app code must not import server-only packages (drizzle-orm, pg, hono), the @keel/runtime root, or its /http, /qa, /table and /testing subpaths; use @keel/runtime/auth-context, /http-error or /pagination instead',
      from: { path: '^apps/web/src/' },
      to: {
        path: '(^|node_modules/)(drizzle-orm|pg|hono|@hono/[^/]+)(/|$)|(^|node_modules/)@keel/runtime($|/(http|qa|table|testing)(/|$)|/(dist|src)/(index|http|qa|table|testing)(/|\\.|$))|(^|/)packages/runtime/(dist|src)/(index|http|qa|table|testing)(/|\\.|$)',
      },
    },
    {
      name: 'shared-must-not-import-apps',
      severity: 'error',
      comment: 'Shared package cannot depend on apps',
      from: { path: '^packages/shared/' },
      to: { path: '^apps/' },
    },
    {
      name: 'no-cross-app-imports',
      severity: 'error',
      comment:
        'Apps must share types and schemas via packages/shared, never by importing another app directly',
      from: { path: '^apps/([^/]+)/' },
      to: { path: '^apps/', pathNot: '^apps/$1/' },
    },
    {
      name: 'no-production-to-test-imports',
      severity: 'error',
      comment:
        'Production files must not import test or spec files (*.test.* / *.spec.*) so non-test lint rules cannot be bypassed',
      from: { pathNot: TEST_SOURCE_FILE_PATTERN },
      to: { path: TEST_TARGET_FILE_PATTERN },
    },
    {
      name: 'packages-only-shared-from',
      severity: 'error',
      comment:
        'Only packages/shared is allowed under packages/ (forbid dependencies originating from non-shared packages)',
      from: { path: '^packages/(?!shared(/|$))' },
      to: {},
    },
    {
      name: 'packages-only-shared-orphan',
      severity: 'error',
      comment:
        'Only packages/shared is allowed under packages/ (forbid standalone files in non-shared packages)',
      from: { path: '^packages/(?!shared(/|$))', orphan: true },
      to: {},
    },
    {
      name: 'packages-only-shared-to',
      severity: 'error',
      comment:
        'Only packages/shared is allowed under packages/ (forbid importing non-shared packages)',
      from: {},
      to: { path: '^packages/(?!shared(/|$))' },
    },
    {
      name: 'packages-must-not-import-apps',
      severity: 'error',
      comment: 'Workspace packages under packages/ must not depend on apps/',
      from: { path: '^packages/' },
      to: { path: '^apps/' },
    },
    {
      name: 'e2e-must-not-import-apps',
      severity: 'error',
      comment:
        'E2E はアプリを外から確かめます。アプリの実装を import せず、画面と API を通してください。共有するスキーマは packages/shared から import してください',
      from: { path: '^e2e/' },
      to: { path: APP_TARGET_PATTERN },
    },
    {
      name: 'shared-no-node-builtins',
      severity: 'error',
      comment:
        'packages/shared is imported by both API and Web and must not import Node.js built-in modules',
      from: { path: '^packages/shared/src/' },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'shared-no-server-runtime-or-packages',
      severity: 'error',
      comment:
        'packages/shared must not import server-only packages, raw DB drivers, or server subpaths of @keel/runtime',
      from: { path: '^packages/shared/src/' },
      to: {
        path: '(^|node_modules/)(drizzle-orm|pg|pg-pool|@electric-sql/pglite|postgres|hono|@hono/[^/]+)(/|$)|(^|node_modules/)@keel/runtime($|/(http|qa|table|testing)(/|$)|/(dist|src)/(index|http|qa|table|testing)(/|\\.|$))|(^|/)packages/runtime/(dist|src)/(index|http|qa|table|testing)(/|\\.|$)',
      },
    },
    {
      name: 'shared-runtime-no-qa-protocol',
      severity: 'error',
      comment:
        'packages/shared production code must not import @keel/runtime/qa-protocol (QA boundary only)',
      from: { path: '^packages/shared/src/', pathNot: TEST_SOURCE_FILE_PATTERN },
      to: {
        path: '(^|node_modules/)@keel/runtime(/qa-protocol(/|$)|/(dist|src)/qa-protocol(/|\\.|$))|(^|/)packages/runtime/(dist|src)/qa-protocol(/|\\.|$)',
      },
    },
    {
      name: 'shared-runtime-no-dev-deps',
      severity: 'error',
      comment:
        'packages/shared production code must not import devDependencies (including type-only imports)',
      from: { path: '^packages/shared/src/', pathNot: TEST_SOURCE_FILE_PATTERN },
      to: {
        dependencyTypes: ['npm-dev'],
        dependencyTypesNot: ['npm', 'npm-peer', 'npm-optional'],
      },
    },
    ...newDestinationRules({
      scope: 'src',
      path: SOURCE_SCOPE_PATTERN,
      destinations: ['^$1/'],
      comment:
        'src の外のファイルは import できません。src の中へ移してください。import できるのは、同じワークスペースの src、packages/*/src、許可されたパッケージだけです。',
    }),
    ...newDestinationRules({
      scope: 'e2e',
      path: E2E_SCOPE_PATTERN,
      destinations: [E2E_DESTINATION_PATTERN],
      comment:
        'e2e から import できるのは、e2e の中（レポートの出力先を除く）、packages/*/src、許可されたパッケージだけです。e2e の中へ移してください。',
    }),
    {
      name: 'no-unchecked-file-name-imports',
      severity: 'error',
      comment:
        '名前に .min.・-min.・_min. が入ったファイルは、検査の道具が読みません。名前を変えてください。',
      from: { path: [SOURCE_SCOPE_PATTERN, E2E_SCOPE_PATTERN] },
      to: { path: UNCHECKED_FILE_NAME_PATTERN, pathNot: EXTERNAL_PACKAGE_PATTERN },
    },
    ...newLocalDirectoryRules(nonWorkspaceLocalPackageNames),
    ...PACKAGE_SCOPES.flatMap(newAllowlistRules),
  ],
  options: {
    exclude: {
      path: '^apps/web/src/routeTree\\.gen\\.ts$',
    },
    doNotFollow: {
      path: '(^|/)node_modules/|^\\.\\.|^(dist|(apps|packages)/[^/]+/dist)/',
    },
    enhancedResolveOptions: {
      extensions: ['.ts', '.tsx', '.mts', '.js', '.jsx', '.mjs', '.cjs'],
    },
    preserveSymlinks: true,
    tsPreCompilationDeps: true,
    combinedDependencies: true,
  },
};
