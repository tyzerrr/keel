import { existsSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import {
  type InvalidArgumentError,
  newInvalidArgumentError,
  validateZodSchema,
} from '@keel/runtime';
import { err, ok, Result } from 'neverthrow';
import {
  type CallExpression,
  type Identifier,
  Node,
  type ObjectLiteralElementLike,
  type ObjectLiteralExpression,
  type Project,
  type SourceFile,
  SyntaxKind,
} from 'ts-morph';
import {
  type ApiEndpointRecord,
  type ApiExtraction,
  type FeatureApiEndpoint,
  FeatureApiEndpointSchema,
  type FeatureAuthMissingDiagnostic,
  FeatureAuthMissingDiagnosticSchema,
  type RoleName,
  RoleNameSchema,
  type SeedScenario,
  type SeedScenarioRegistryScan,
  SeedScenarioSchema,
} from './featuremap.type.ts';
import {
  extractStaticString,
  extractStringArray,
  getDestructuredKey,
  getDirectCall,
  getMemberName,
  getObjectPropertyInitializer,
  newTsProject,
  unwrapExpression,
} from './featuremap-ast.ts';
import { extractKeelRouteRecords, newMisplacedKeelRouteErrors } from './featuremap-keel-route.ts';
import type { ApiFileExtraction } from './featuremap-keel-route.type.ts';

const newExtractionError = (filePath: string, reason: string): InvalidArgumentError =>
  newInvalidArgumentError(`${filePath}: ${reason}`);

const compareStrings = (a: string, b: string): number => (a < b ? -1 : Number(a > b));

const compareEndpoints = (
  a: Pick<FeatureApiEndpoint, 'path' | 'method' | 'feature'>,
  b: Pick<FeatureApiEndpoint, 'path' | 'method' | 'feature'>,
): number =>
  compareStrings(a.path, b.path) ||
  compareStrings(a.method, b.method) ||
  compareStrings(a.feature, b.feature);

const compareAuthMissing = (
  a: FeatureAuthMissingDiagnostic,
  b: FeatureAuthMissingDiagnostic,
): number => compareEndpoints(a, b) || compareStrings(a.sourceFile, b.sourceFile);

const MAX_OPENAPI_ARGUMENTS = 3;

const PUBLIC_MIDDLEWARE_NAMES: readonly string[] = ['publicRoute', 'allowPublic'];

const NON_SOURCE_FILE_PATTERN = /\.(?:test|spec|type)\.[cm]?tsx?$|\.d\.[cm]?ts$/;

const SOURCE_EXTENSION_PATTERN = /\.[cm]?tsx?$/;

const SEED_REGISTRY_FUNCTION = 'defineSeedScenarios';

const SEED_REGISTRY_VARIABLE = 'SEED_SCENARIOS';

const resolveImportedName = (identifier: Identifier): string =>
  identifier.getSymbol()?.getDeclarations().find(Node.isImportSpecifier)?.getName() ??
  identifier.getText();

const getCalleeName = (callee: Node): string | null => {
  if (Node.isIdentifier(callee)) {
    return resolveImportedName(callee);
  }
  return getMemberName(callee);
};

const isNamedCall = (call: CallExpression, name: string): boolean =>
  getCalleeName(call.getExpression()) === name;

const findRequireRoleCalls = (nodes: readonly Node[]): readonly CallExpression[] =>
  nodes
    .flatMap((node) => [
      ...(Node.isCallExpression(node) ? [node] : []),
      ...node.getDescendantsOfKind(SyntaxKind.CallExpression),
    ])
    .filter((call) => isNamedCall(call, 'requireRole'));

const parseRoleLiteralArray = (
  node: Node | undefined,
  filePath: string,
): Result<readonly RoleName[], InvalidArgumentError> => {
  const roles = extractStringArray(node);
  if (roles === null || roles.length === 0) {
    return err(
      newExtractionError(
        filePath,
        `requireRole の引数は空でない文字列リテラル配列で指定してください: ${node?.getText() ?? ''}`,
      ),
    );
  }
  return Result.combine(
    roles.map((role) =>
      validateZodSchema(RoleNameSchema, role).mapErr((error) =>
        newExtractionError(filePath, error.message),
      ),
    ),
  );
};

const collectMiddlewareCalls = (
  middlewareNode: Node | undefined,
  filePath: string,
): Result<readonly CallExpression[], InvalidArgumentError> => {
  const rawItems =
    middlewareNode === undefined
      ? []
      : Node.isArrayLiteralExpression(middlewareNode)
        ? middlewareNode.getElements()
        : [middlewareNode];
  return Result.combine(
    rawItems.map((item) => {
      const unwrapped = unwrapExpression(item);
      return unwrapped !== undefined && Node.isCallExpression(unwrapped)
        ? ok(unwrapped)
        : err(
            newExtractionError(
              filePath,
              `ミドルウェアには変数参照やスプレッドを使わず関数呼び出しを直接記述してください: ${item.getText()}`,
            ),
          );
    }),
  );
};

const extractRoles = (
  calls: readonly CallExpression[],
  filePath: string,
): Result<readonly RoleName[], InvalidArgumentError> =>
  Result.combine(
    findRequireRoleCalls(calls).map((call) =>
      parseRoleLiteralArray(call.getArguments()[0], filePath),
    ),
  ).map((roleLists) => [...new Set(roleLists.flat())].toSorted(compareStrings));

const isUnsupportedRouteProperty = (prop: ObjectLiteralElementLike): boolean =>
  Node.isSpreadAssignment(prop) ||
  Node.isComputedPropertyName(prop.getNameNode()) ||
  (!Node.isPropertyAssignment(prop) && prop.getName() === 'middleware');

const hasUnsupportedRouteProperty = (routeObject: ObjectLiteralExpression): boolean =>
  routeObject.getProperties().some(isUnsupportedRouteProperty);

const parseCreateRouteObject = (
  call: CallExpression,
  filePath: string,
): Result<ObjectLiteralExpression, InvalidArgumentError> => {
  const arg = unwrapExpression(call.getArguments()[0]);
  if (!arg || !Node.isObjectLiteralExpression(arg)) {
    return err(
      newExtractionError(filePath, 'createRoute の引数はオブジェクトリテラルで指定してください'),
    );
  }
  return hasUnsupportedRouteProperty(arg)
    ? err(
        newExtractionError(
          filePath,
          'createRoute の設定ではスプレッド構文・計算プロパティ名・middleware の省略記法やアクセサを使用しないでください',
        ),
      )
    : ok(arg);
};

const findCreateRouteCall = (node: Node | undefined): CallExpression | undefined => {
  const unwrapped = unwrapExpression(node);
  return unwrapped !== undefined &&
    Node.isCallExpression(unwrapped) &&
    isNamedCall(unwrapped, 'createRoute')
    ? unwrapped
    : undefined;
};

const resolveCreateRouteCall = (routeArg: Node): CallExpression | undefined => {
  const unwrappedRoute = unwrapExpression(routeArg);
  return (
    findCreateRouteCall(unwrappedRoute) ??
    (unwrappedRoute !== undefined && Node.isIdentifier(unwrappedRoute)
      ? unwrappedRoute
          .getDefinitionNodes()
          .flatMap((definition) =>
            Node.isVariableDeclaration(definition)
              ? [findCreateRouteCall(definition.getInitializer())]
              : [],
          )
          .find((call) => call !== undefined)
      : undefined)
  );
};

const resolveRouteObject = (
  routeArg: Node,
  filePath: string,
): Result<ObjectLiteralExpression, InvalidArgumentError> => {
  const resolved = resolveCreateRouteCall(routeArg);
  return resolved
    ? parseCreateRouteObject(resolved, filePath)
    : err(
        newExtractionError(
          filePath,
          `app.openapi のルートを createRoute の定義に解決できません: ${routeArg.getText()}`,
        ),
      );
};

const isPublicRouteObject = (
  routeObject: ObjectLiteralExpression,
  middlewareCalls: readonly CallExpression[],
): boolean => {
  const publicFlag = getObjectPropertyInitializer(routeObject, 'public');
  return (
    extractStaticString(getObjectPropertyInitializer(routeObject, 'auth')) === 'public' ||
    (publicFlag !== undefined && Node.isTrueLiteral(publicFlag)) ||
    middlewareCalls.some((call) => PUBLIC_MIDDLEWARE_NAMES.some((name) => isNamedCall(call, name)))
  );
};

const extractEndpointRecord = (
  call: CallExpression,
  filePath: string,
  feature: string,
): Result<ApiEndpointRecord, InvalidArgumentError> => {
  const args = call.getArguments();
  if (args.some(Node.isSpreadElement)) {
    return err(
      newExtractionError(filePath, 'app.openapi の引数にスプレッド構文を使用しないでください'),
    );
  }
  const [routeArg, handlerArg, ...restArgs] = args;
  if (!routeArg) {
    return err(newExtractionError(filePath, 'app.openapi にルートが指定されていません'));
  }
  if (!handlerArg) {
    return err(
      newExtractionError(filePath, 'app.openapi にはルートとハンドラの 2 引数を指定してください'),
    );
  }
  if (args.length > MAX_OPENAPI_ARGUMENTS) {
    return err(
      newExtractionError(
        filePath,
        'app.openapi の引数は (route, handler, hook?) の形式で指定し、ミドルウェアは createRoute の middleware に記述してください',
      ),
    );
  }
  if (findRequireRoleCalls([handlerArg, ...restArgs]).length > 0) {
    return err(
      newExtractionError(
        filePath,
        'requireRole は app.openapi の引数ではなく createRoute の middleware に記述してください',
      ),
    );
  }
  return resolveRouteObject(routeArg, filePath).andThen((routeObject) => {
    const method = extractStaticString(getObjectPropertyInitializer(routeObject, 'method'));
    const path = extractStaticString(getObjectPropertyInitializer(routeObject, 'path'));
    if (!method || !path) {
      return err(
        newExtractionError(
          filePath,
          'createRoute の method と path は文字列リテラルで指定してください',
        ),
      );
    }
    const middleware = getObjectPropertyInitializer(routeObject, 'middleware');
    return collectMiddlewareCalls(middleware, filePath).andThen((calls) =>
      extractRoles(calls, filePath)
        .andThen((roles) =>
          validateZodSchema(FeatureApiEndpointSchema, {
            method: method.toUpperCase(),
            path,
            roles,
            feature,
          }).mapErr((error) => newExtractionError(filePath, error.message)),
        )
        .map((endpoint) => ({ endpoint, isPublic: isPublicRouteObject(routeObject, calls) })),
    );
  });
};

const OPENAPI_METHOD = 'openapi';

const isDynamicOpenApiRegistration = (node: Node): boolean => {
  if (!Node.isElementAccessExpression(node) || getMemberName(node) !== null) {
    return false;
  }
  const routeArg = getDirectCall(node)?.getArguments()[0];
  return routeArg !== undefined && resolveCreateRouteCall(routeArg) !== undefined;
};

const isIndirectOpenApiReference = (node: Node): boolean =>
  getDestructuredKey(node) === OPENAPI_METHOD ||
  (getMemberName(node) === OPENAPI_METHOD && getDirectCall(node) === null) ||
  isDynamicOpenApiRegistration(node);

const newIndirectOpenApiErrors = (
  sourceFile: SourceFile,
  filePath: string,
): readonly Result<never, InvalidArgumentError>[] =>
  sourceFile
    .getDescendants()
    .filter(isIndirectOpenApiReference)
    .map((node) =>
      err(
        newExtractionError(
          filePath,
          `ルートは変数への代入・分割代入・bind・call などを介さず、app.openapi(route, handler) の形で直接呼び出してください: ${node.getText()}`,
        ),
      ),
    );

const isOpenApiRegistration = (call: CallExpression): boolean => {
  const callee = unwrapExpression(call.getExpression());
  if (callee === undefined || getMemberName(callee) !== OPENAPI_METHOD) {
    return false;
  }
  const args = call.getArguments();
  if (args.some(Node.isSpreadElement)) {
    return true;
  }
  const [routeArg, handlerArg] = args;
  if (routeArg === undefined) {
    return false;
  }
  if (handlerArg === undefined) {
    return resolveCreateRouteCall(routeArg) !== undefined;
  }
  return extractStaticString(routeArg) === null;
};

const newRelativePath = (root: string, filePath: string): string =>
  relative(root, filePath).replaceAll('\\', '/');

const extractRecordsFromFile = (
  sourceFile: SourceFile,
  scanRoot: string,
): readonly Result<ApiEndpointRecord, InvalidArgumentError>[] => {
  const filePath = newRelativePath(scanRoot, sourceFile.getFilePath());
  const feature = (filePath.split('/')[0] ?? '').replace(SOURCE_EXTENSION_PATTERN, '');
  return [
    ...newIndirectOpenApiErrors(sourceFile, filePath),
    ...sourceFile
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .filter(isOpenApiRegistration)
      .map((call) => extractEndpointRecord(call, filePath, feature)),
    ...extractKeelRouteRecords(sourceFile, { filePath, feature }),
  ];
};

const extractEndpointsFromFile = (
  sourceFile: SourceFile,
  apiFeaturesRoot: string,
): readonly Result<FeatureApiEndpoint, InvalidArgumentError>[] =>
  extractRecordsFromFile(sourceFile, apiFeaturesRoot).map((record) =>
    record.map(({ endpoint }) => endpoint),
  );

export const extractApiEndpoints = (
  project: Project,
  apiRoot: string,
): Result<readonly FeatureApiEndpoint[], InvalidArgumentError> => {
  if (!existsSync(apiRoot)) {
    return ok([]);
  }

  const apiFeaturesRoot = join(apiRoot, 'src', 'features');
  const files = project.addSourceFilesAtPaths(join(apiFeaturesRoot, '**', 'routes.ts'));

  return Result.combine(files.flatMap((sf) => extractEndpointsFromFile(sf, apiFeaturesRoot))).map(
    (endpoints) => endpoints.toSorted(compareEndpoints),
  );
};

const isSourceFile = (sourceFile: SourceFile): boolean =>
  !NON_SOURCE_FILE_PATTERN.test(sourceFile.getFilePath());

const newAuthMissingDiagnostics = (
  records: readonly ApiEndpointRecord[],
  sourceFile: string,
): Result<readonly FeatureAuthMissingDiagnostic[], InvalidArgumentError> =>
  Result.combine(
    records
      .filter((record) => record.endpoint.roles.length === 0 && !record.isPublic)
      .map(({ endpoint }) =>
        validateZodSchema(FeatureAuthMissingDiagnosticSchema, {
          method: endpoint.method,
          path: endpoint.path,
          feature: endpoint.feature,
          sourceFile,
        }),
      ),
  );

const extractApiFile = (
  sourceFile: SourceFile,
  scanRoot: string,
  cwd: string,
): Result<ApiFileExtraction, InvalidArgumentError> => {
  const filePath = newRelativePath(cwd, sourceFile.getFilePath());
  return Result.combine(extractRecordsFromFile(sourceFile, scanRoot)).andThen((records) =>
    newAuthMissingDiagnostics(records, filePath).map((authMissing) => ({
      filePath,
      allApis: records.map(({ endpoint }) => endpoint),
      authMissing,
    })),
  );
};

const newEndpointKey = ({ method, path }: FeatureApiEndpoint): string =>
  `${method} ${path.replaceAll(/\{[^/]*\}/g, '{}')}`;

const rejectDuplicateEndpoints = (
  files: readonly ApiFileExtraction[],
): Result<readonly ApiFileExtraction[], InvalidArgumentError> => {
  const located = files
    .flatMap(({ filePath, allApis }) =>
      allApis.map((endpoint) => ({
        key: newEndpointKey(endpoint),
        label: `${endpoint.method} ${endpoint.path} (${filePath})`,
      })),
    )
    .toSorted((a, b) => compareStrings(a.key, b.key) || compareStrings(a.label, b.label));
  const duplicates = located.flatMap((endpoint) => {
    const first = located.find(({ key }) => key === endpoint.key);
    return first === undefined || first === endpoint ? [] : [`${first.label} と ${endpoint.label}`];
  });
  return duplicates.length === 0
    ? ok(files)
    : err(
        newInvalidArgumentError(
          `同じメソッドとパスのルートが重複しています: ${duplicates.join('、')}。どちらかを消すか、メソッドかパスを変えてください`,
        ),
      );
};

const extractMisplacedRouteErrors = (
  sourceRoot: string,
  scannedFiles: readonly SourceFile[],
  cwd: string,
): readonly Result<never, InvalidArgumentError>[] => {
  const scannedPaths = new Set(scannedFiles.map((sourceFile) => sourceFile.getFilePath()));
  return newTsProject()
    .addSourceFilesAtPaths(join(sourceRoot, '**', '*.{ts,tsx,mts,cts}'))
    .filter(
      (sourceFile) =>
        isSourceFile(sourceFile) &&
        !scannedPaths.has(sourceFile.getFilePath()) &&
        !newRelativePath(sourceRoot, sourceFile.getFilePath()).startsWith('__qa/'),
    )
    .flatMap((sourceFile) =>
      newMisplacedKeelRouteErrors(sourceFile, newRelativePath(cwd, sourceFile.getFilePath())),
    );
};

export const extractApiEndpointsWithDiagnostics = (
  project: Project,
  cwd: string,
): Result<ApiExtraction, InvalidArgumentError> => {
  const apiRoot = resolve(cwd, 'apps', 'api');
  if (!existsSync(apiRoot)) {
    return ok({ allApis: [], authMissing: [] });
  }
  const featuresRoot = join(apiRoot, 'src', 'features');
  const adapterRoutesRoot = join(apiRoot, 'src', 'adapter', 'presentation', 'routes');
  const featureFiles = project.addSourceFilesAtPaths(join(featuresRoot, '**', 'routes.ts'));
  const adapterFiles = project
    .addSourceFilesAtPaths(join(adapterRoutesRoot, '**', '*.{ts,tsx,mts,cts}'))
    .filter(isSourceFile);

  return Result.combine([
    ...featureFiles.map((sf) => extractApiFile(sf, featuresRoot, cwd)),
    ...adapterFiles.map((sf) => extractApiFile(sf, adapterRoutesRoot, cwd)),
    ...extractMisplacedRouteErrors(join(apiRoot, 'src'), [...featureFiles, ...adapterFiles], cwd),
  ])
    .andThen(rejectDuplicateEndpoints)
    .map((perFile) => ({
      allApis: perFile.flatMap((file) => file.allApis).toSorted(compareEndpoints),
      authMissing: perFile.flatMap((file) => file.authMissing).toSorted(compareAuthMissing),
    }));
};

const unwrapRegistryExpression = (node: Node | undefined): Node | undefined => {
  const unwrapped = unwrapExpression(node);
  return unwrapped !== undefined && Node.isAsExpression(unwrapped)
    ? unwrapRegistryExpression(unwrapped.getExpression())
    : unwrapped;
};

const extractStaticPropertyName = (
  prop: ObjectLiteralElementLike,
  filePath: string,
): Result<string, InvalidArgumentError> => {
  if (Node.isSpreadAssignment(prop)) {
    return err(
      newExtractionError(filePath, 'シードシナリオ定義ではスプレッド構文を使用しないでください'),
    );
  }
  const nameNode = prop.getNameNode();
  if (Node.isIdentifier(nameNode)) {
    return ok(nameNode.getText());
  }
  if (Node.isStringLiteral(nameNode) || Node.isNoSubstitutionTemplateLiteral(nameNode)) {
    return ok(nameNode.getLiteralValue());
  }
  return err(
    newExtractionError(
      filePath,
      `シードシナリオ名は静的なキーで指定してください: ${prop.getText()}`,
    ),
  );
};

const isSeedRegistryCall = (node: Node | undefined): boolean => {
  const target = unwrapRegistryExpression(node);
  return (
    target !== undefined &&
    Node.isCallExpression(target) &&
    isNamedCall(target, SEED_REGISTRY_FUNCTION)
  );
};

const describeInvalidRegistry = (label: string): string =>
  label === SEED_REGISTRY_VARIABLE
    ? `${label} は ${SEED_REGISTRY_FUNCTION} の直接呼び出し、または静的なオブジェクトリテラル・文字列リテラル配列で指定してください`
    : `${label} は静的なオブジェクトリテラルまたは文字列リテラル配列で指定してください`;

const extractRegistryNames = (
  node: Node | undefined,
  filePath: string,
  label: string,
): Result<readonly string[], InvalidArgumentError> => {
  const target = unwrapRegistryExpression(node);
  if (target !== undefined && Node.isObjectLiteralExpression(target)) {
    return Result.combine(
      target.getProperties().map((prop) => extractStaticPropertyName(prop, filePath)),
    );
  }
  const names = extractStringArray(target);
  return names === null
    ? err(newExtractionError(filePath, describeInvalidRegistry(label)))
    : ok(names);
};

const extractSeedNamesFromFile = (
  sourceFile: SourceFile,
  cwd: string,
): readonly Result<readonly string[], InvalidArgumentError>[] => {
  const filePath = newRelativePath(cwd, sourceFile.getFilePath());
  return [
    ...sourceFile
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .filter((call) => isNamedCall(call, SEED_REGISTRY_FUNCTION))
      .map((call) =>
        extractRegistryNames(call.getArguments()[0], filePath, SEED_REGISTRY_FUNCTION),
      ),
    ...sourceFile
      .getDescendantsOfKind(SyntaxKind.VariableDeclaration)
      .filter(
        (declaration) =>
          declaration.getName() === SEED_REGISTRY_VARIABLE &&
          !isSeedRegistryCall(declaration.getInitializer()),
      )
      .map((declaration) =>
        extractRegistryNames(declaration.getInitializer(), filePath, SEED_REGISTRY_VARIABLE),
      ),
  ];
};

export const extractSeedScenarioRegistry = (
  project: Project,
  cwd: string,
): Result<SeedScenarioRegistryScan, InvalidArgumentError> => {
  const qaRoot = resolve(cwd, 'apps', 'api', 'src', '__qa');
  if (!existsSync(qaRoot)) {
    return ok({ kind: 'absent' });
  }
  const results = project
    .addSourceFilesAtPaths(join(qaRoot, '**', '*.{ts,tsx,mts,cts}'))
    .filter(isSourceFile)
    .toSorted((a, b) => compareStrings(a.getFilePath(), b.getFilePath()))
    .flatMap((sourceFile) => extractSeedNamesFromFile(sourceFile, cwd));
  if (results.length === 0) {
    return ok({ kind: 'absent' });
  }
  return Result.combine(results).andThen((registries) => {
    const uniqueNames = [...new Set(registries.flat())].toSorted(compareStrings);
    return Result.combine(
      uniqueNames.map(
        (name): Result<SeedScenario, InvalidArgumentError> =>
          validateZodSchema(SeedScenarioSchema, name),
      ),
    ).map((names): SeedScenarioRegistryScan => ({ kind: 'registered', names }));
  });
};
