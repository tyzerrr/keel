import { existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { newInvalidArgumentError, validate, type InvalidArgumentError } from '@keel/runtime';
import { err, ok, Result } from 'neverthrow';
import {
  Node,
  SyntaxKind,
  type CallExpression,
  type ObjectLiteralExpression,
  type Project,
  type SourceFile,
} from 'ts-morph';
import { extractStaticString, getObjectPropertyInitializer } from './featuremap-ast.js';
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

const isCallTo = (node: Node, name: string): node is CallExpression =>
  Node.isCallExpression(node) && node.getExpression().getText() === name;

const parseRoleLiteralArray = (
  node: Node | undefined,
  filePath: string,
): Result<readonly RoleName[], InvalidArgumentError> => {
  if (!node || !Node.isArrayLiteralExpression(node) || node.getElements().length === 0) {
    return err(
      newExtractionError(
        filePath,
        'requireRole の引数は空でない文字列リテラル配列で指定してください',
      ),
    );
  }
  return Result.combine(
    node.getElements().map((element) => {
      const role = extractStaticString(element);
      return role === null
        ? err(
            newExtractionError(
              filePath,
              `requireRole のロールは文字列リテラルで指定してください: ${element.getText()}`,
            ),
          )
        : validate(RoleNameSchema, role).mapErr((error) =>
            newExtractionError(filePath, error.message),
          );
    }),
  );
};

const extractRoles = (
  nodes: readonly Node[],
  filePath: string,
): Result<readonly RoleName[], InvalidArgumentError> =>
  Result.combine(
    nodes
      .flatMap((node) => [node, ...node.getDescendants()])
      .filter((node) => isCallTo(node, 'requireRole'))
      .map((call) => parseRoleLiteralArray(call.getArguments()[0], filePath)),
  ).map((roleLists) => [...new Set(roleLists.flat())].toSorted(compareStrings));

const parseCreateRouteObject = (
  call: CallExpression,
  filePath: string,
): Result<ObjectLiteralExpression, InvalidArgumentError> => {
  const arg = call.getArguments()[0];
  return arg && Node.isObjectLiteralExpression(arg)
    ? ok(arg)
    : err(newExtractionError(filePath, 'createRoute の引数はオブジェクトリテラルで指定してください'));
};

const resolveRouteObject = (
  routeArg: Node,
  filePath: string,
): Result<ObjectLiteralExpression, InvalidArgumentError> => {
  if (isCallTo(routeArg, 'createRoute')) {
    return parseCreateRouteObject(routeArg, filePath);
  }
  const resolved = Node.isIdentifier(routeArg)
    ? routeArg
        .getDefinitionNodes()
        .flatMap((definition) =>
          Node.isVariableDeclaration(definition) ? [definition.getInitializer()] : [],
        )
        .find((init) => init !== undefined && isCallTo(init, 'createRoute'))
    : undefined;
  return resolved && Node.isCallExpression(resolved)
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
    return extractRoles([...(middleware ? [middleware] : []), ...restArgs], filePath).andThen(
      (roles) =>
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
