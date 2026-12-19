import { existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { newInvalidArgumentError, validate, type InvalidArgumentError } from '@keel/runtime';
import { err, ok, Result } from 'neverthrow';
import {
  Node,
  SyntaxKind,
  type CallExpression,
  type Identifier,
  type ObjectLiteralElementLike,
  type ObjectLiteralExpression,
  type Project,
  type SourceFile,
} from 'ts-morph';
import {
  extractStaticString,
  extractStringArray,
  getObjectPropertyInitializer,
  unwrapExpression,
} from './featuremap-ast.js';
import {
  FeatureApiEndpointSchema,
  RoleNameSchema,
  type FeatureApiEndpoint,
  type RoleName,
} from './featuremap.type.js';

const newExtractionError = (filePath: string, reason: string): InvalidArgumentError =>
  newInvalidArgumentError(`${filePath}: ${reason}`);

const compareStrings = (a: string, b: string): number => (a < b ? -1 : Number(a > b));

const compareEndpoints = (a: FeatureApiEndpoint, b: FeatureApiEndpoint): number =>
  compareStrings(a.path, b.path) ||
  compareStrings(a.method, b.method) ||
  compareStrings(a.feature, b.feature);

const MAX_OPENAPI_ARGUMENTS = 3;

const resolveImportedName = (identifier: Identifier): string =>
  identifier.getSymbol()?.getDeclarations().find(Node.isImportSpecifier)?.getName() ??
  identifier.getText();

const getCalleeName = (callee: Node): string | null => {
  if (Node.isIdentifier(callee)) {
    return resolveImportedName(callee);
  }
  if (Node.isPropertyAccessExpression(callee)) {
    return callee.getName();
  }
  if (Node.isElementAccessExpression(callee)) {
    return extractStaticString(callee.getArgumentExpression());
  }
  return null;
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
      validate(RoleNameSchema, role).mapErr((error) =>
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

const resolveRouteObject = (
  routeArg: Node,
  filePath: string,
): Result<ObjectLiteralExpression, InvalidArgumentError> => {
  const unwrappedRoute = unwrapExpression(routeArg);
  const resolved =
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
      : undefined);
  return resolved
    ? parseCreateRouteObject(resolved, filePath)
    : err(
        newExtractionError(
          filePath,
          `app.openapi のルートを createRoute の定義に解決できません: ${routeArg.getText()}`,
        ),
      );
};

const extractEndpoint = (
  call: CallExpression,
  filePath: string,
  feature: string,
): Result<FeatureApiEndpoint, InvalidArgumentError> => {
  const [routeArg, ...restArgs] = call.getArguments();
  if (!routeArg) {
    return err(newExtractionError(filePath, 'app.openapi にルートが指定されていません'));
  }
  if (call.getArguments().length > MAX_OPENAPI_ARGUMENTS) {
    return err(
      newExtractionError(
        filePath,
        'app.openapi の引数は (route, handler, hook?) の形式で指定し、ミドルウェアは createRoute の middleware に記述してください',
      ),
    );
  }
  if (findRequireRoleCalls(restArgs).length > 0) {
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
    return collectMiddlewareCalls(middleware, filePath)
      .andThen((calls) => extractRoles(calls, filePath))
      .andThen((roles) =>
        validate(FeatureApiEndpointSchema, {
          method: method.toUpperCase(),
          path,
          roles,
          feature,
        }).mapErr((error) => newExtractionError(filePath, error.message)),
      );
  });
};

const isOpenApiRegistration = (call: CallExpression): boolean => {
  const expr = call.getExpression();
  const [routeArg, handlerArg] = call.getArguments();
  return (
    Node.isPropertyAccessExpression(expr) &&
    expr.getName() === 'openapi' &&
    handlerArg !== undefined &&
    routeArg !== undefined &&
    extractStaticString(routeArg) === null
  );
};

const extractEndpointsFromFile = (
  sourceFile: SourceFile,
  apiFeaturesRoot: string,
): readonly Result<FeatureApiEndpoint, InvalidArgumentError>[] => {
  const filePath = relative(apiFeaturesRoot, sourceFile.getFilePath()).replaceAll('\\', '/');
  const feature = filePath.split('/')[0] ?? '';
  return sourceFile
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .filter(isOpenApiRegistration)
    .map((call) => extractEndpoint(call, filePath, feature));
};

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
