import { existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  Node,
  SyntaxKind,
  type CallExpression,
  type Project,
  type SourceFile,
} from 'ts-morph';
import {
  extractStaticString,
  extractStringArray,
  getObjectPropertyInitializer,
} from './featuremap-ast.js';
import {
  ApiRouteDefinitionSchema,
  FeatureApiEndpointSchema,
  RoleNameSchema,
  RouteVarNameSchema,
  type ApiRouteDefinition,
  type FeatureApiEndpoint,
  type OpenApiRegistration,
  type RoleName,
  type RouteVarName,
} from './featuremap.type.js';

const extractCreateRouteDefinition = (call: CallExpression): ApiRouteDefinition | null => {
  if (call.getExpression().getText() !== 'createRoute') {
    return null;
  }
  const arg = call.getArguments()[0];
  if (!arg || !Node.isObjectLiteralExpression(arg)) {
    return null;
  }
  const method = extractStaticString(getObjectPropertyInitializer(arg, 'method'));
  const path = extractStaticString(getObjectPropertyInitializer(arg, 'path'));
  if (!method || !path) {
    return null;
  }
  return ApiRouteDefinitionSchema.parse({
    method: method.toUpperCase(),
    path,
  });
};

const collectRouteDefinitions = (
  sourceFile: SourceFile,
): ReadonlyMap<RouteVarName, ApiRouteDefinition> =>
  sourceFile
    .getDescendantsOfKind(SyntaxKind.VariableDeclaration)
    .reduce<ReadonlyMap<RouteVarName, ApiRouteDefinition>>((acc, varDecl) => {
      const init = varDecl.getInitializer();
      if (!init || !Node.isCallExpression(init)) {
        return acc;
      }
      const def = extractCreateRouteDefinition(init);
      if (!def) {
        return acc;
      }
      return new Map([...acc, [RouteVarNameSchema.parse(varDecl.getName()), def]]);
    }, new Map());

const extractRolesFromNode = (node: Node): readonly RoleName[] => {
  const directRoles =
    Node.isCallExpression(node) && node.getExpression().getText() === 'requireRole'
      ? extractStringArray(node.getArguments()[0])
      : [];

  const nestedRoles = node
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .filter((innerCall) => innerCall.getExpression().getText() === 'requireRole')
    .flatMap((innerCall) => extractStringArray(innerCall.getArguments()[0]));

  return [...new Set([...directRoles, ...nestedRoles])].map((role) => RoleNameSchema.parse(role));
};

const extractOpenApiRegistration = (call: CallExpression): OpenApiRegistration | null => {
  const expr = call.getExpression();
  if (!Node.isPropertyAccessExpression(expr) || expr.getName() !== 'openapi') {
    return null;
  }

  const args = call.getArguments();
  const routeArg = args[0];
  if (!routeArg) {
    return null;
  }

  const roles = [...new Set(args.slice(1).flatMap((arg) => extractRolesFromNode(arg)))];

  if (Node.isIdentifier(routeArg)) {
    return {
      kind: 'reference',
      routeVarName: RouteVarNameSchema.parse(routeArg.getText()),
      roles,
    };
  }

  if (Node.isCallExpression(routeArg)) {
    const definition = extractCreateRouteDefinition(routeArg);
    if (definition) {
      return {
        kind: 'inline',
        definition,
        roles,
      };
    }
  }

  return null;
};

const extractEndpointsFromFile = (
  sourceFile: SourceFile,
  apiFeaturesRoot: string,
): readonly FeatureApiEndpoint[] => {
  const rel = relative(apiFeaturesRoot, sourceFile.getFilePath()).replaceAll('\\', '/');
  const featureName = rel.split('/')[0] ?? 'unknown';

  const routeDefs = collectRouteDefinitions(sourceFile);
  const registrations = sourceFile
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .flatMap((call) => {
      const registration = extractOpenApiRegistration(call);
      return registration ? [registration] : [];
    });

  const rolesByRouteVar = registrations.reduce<ReadonlyMap<RouteVarName, readonly RoleName[]>>(
    (acc, reg) =>
      reg.kind === 'reference' && routeDefs.has(reg.routeVarName)
        ? new Map([...acc, [reg.routeVarName, reg.roles]])
        : acc,
    new Map(),
  );

  const inlineEndpoints = registrations.flatMap((reg) =>
    reg.kind === 'inline'
      ? [
          FeatureApiEndpointSchema.parse({
            method: reg.definition.method,
            path: reg.definition.path,
            roles: reg.roles,
            feature: featureName,
          }),
        ]
      : [],
  );

  const declaredEndpoints = [...routeDefs.entries()].map(([varName, def]) =>
    FeatureApiEndpointSchema.parse({
      method: def.method,
      path: def.path,
      roles: rolesByRouteVar.get(varName) ?? [],
      feature: featureName,
    }),
  );

  return [...inlineEndpoints, ...declaredEndpoints];
};

export const extractApiEndpoints = (
  project: Project,
  apiRoot: string,
): readonly FeatureApiEndpoint[] => {
  if (!existsSync(apiRoot)) {
    return [];
  }

  const apiFeaturesRoot = join(apiRoot, 'src', 'features');
  const files = project.addSourceFilesAtPaths(join(apiFeaturesRoot, '**', 'routes.ts'));

  return files
    .flatMap((sf) => extractEndpointsFromFile(sf, apiFeaturesRoot))
    .sort((a, b) => `${a.path}:${a.method}`.localeCompare(`${b.path}:${b.method}`));
};
