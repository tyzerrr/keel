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
  type SourceFile,
  SyntaxKind,
} from 'ts-morph';
import {
  type ApiEndpointRecord,
  FeatureApiEndpointSchema,
  type RoleName,
  RoleNameSchema,
} from './featuremap.type.ts';
import {
  extractStaticString,
  extractStringArray,
  getDirectCall,
  getMemberName,
  getObjectPropertyInitializer,
  unwrapExpression,
} from './featuremap-ast.ts';
import type {
  RouteFactoryName,
  RouteFactoryReference,
  RouteFileScope,
} from './featuremap-keel-route.type.ts';

const ROUTE_FACTORIES: readonly RouteFactoryName[] = [
  'keelPublicRoute',
  'keelRoute',
  'keelMutationRoute',
];

const ROUTE_MODULE = '@keel/runtime/http';

const STATIC_PROPERTIES: readonly string[] = ['method', 'path', 'access'];

const newRouteError = (filePath: string, reason: string): InvalidArgumentError =>
  newInvalidArgumentError(`${filePath}: ${reason}`);

const findFactoryName = (name: string): RouteFactoryName | undefined =>
  ROUTE_FACTORIES.find((factory) => factory === name);

const isTypePosition = (node: Node): boolean =>
  node.getFirstAncestorByKind(SyntaxKind.TypeQuery) !== undefined;

const collectFactoryAliases = (sourceFile: SourceFile): ReadonlyMap<string, RouteFactoryName> =>
  new Map(
    sourceFile
      .getImportDeclarations()
      .flatMap((declaration) => declaration.getNamedImports())
      .flatMap((specifier) => {
        const alias = specifier.getAliasNode()?.getText();
        const factory = findFactoryName(specifier.getName());
        return alias !== undefined && factory !== undefined ? [[alias, factory] as const] : [];
      }),
  );

const isPropertyName = (identifier: Identifier): boolean => {
  const parent = identifier.getParent();
  return (
    (Node.isPropertyAccessExpression(parent) || Node.isPropertyAssignment(parent)) &&
    parent.getNameNode() === identifier
  );
};

const newIdentifierReferences = (
  identifier: Identifier,
  aliases: ReadonlyMap<string, RouteFactoryName>,
): readonly RouteFactoryReference[] => {
  const parent = identifier.getParent();
  if (Node.isImportSpecifier(parent) || isTypePosition(identifier)) {
    return [];
  }
  const name = identifier.getText();
  const direct = findFactoryName(name);
  if (direct !== undefined) {
    const isMember = Node.isPropertyAccessExpression(parent) && isPropertyName(identifier);
    return [{ kind: 'factory', factory: direct, node: isMember ? parent : identifier }];
  }
  const aliased = aliases.get(name);
  return aliased === undefined || isPropertyName(identifier)
    ? []
    : [{ kind: 'factory', factory: aliased, node: identifier }];
};

const newStringReferences = (node: Node): readonly RouteFactoryReference[] => {
  const factory = findFactoryName(extractStaticString(node) ?? '');
  if (factory === undefined) {
    return [];
  }
  const elementAccess = node.getFirstAncestorByKind(SyntaxKind.ElementAccessExpression);
  const isMember = elementAccess !== undefined && getMemberName(elementAccess) === factory;
  return [{ kind: 'factory', factory, node: isMember ? elementAccess : node }];
};

const newNamespaceReferences = (
  identifier: Identifier,
  namespaces: ReadonlySet<string>,
): readonly RouteFactoryReference[] => {
  const parent = identifier.getParent();
  if (
    !namespaces.has(identifier.getText()) ||
    Node.isNamespaceImport(parent) ||
    Node.isQualifiedName(parent) ||
    isPropertyName(identifier) ||
    isTypePosition(identifier) ||
    getMemberName(parent) !== null
  ) {
    return [];
  }
  return [{ kind: 'namespace', node: parent }];
};

const collectNamespaces = (sourceFile: SourceFile): ReadonlySet<string> =>
  new Set(
    sourceFile
      .getImportDeclarations()
      .filter((declaration) => declaration.getModuleSpecifierValue() === ROUTE_MODULE)
      .flatMap((declaration) => declaration.getNamespaceImport()?.getText() ?? []),
  );

const collectRouteFactoryReferences = (
  sourceFile: SourceFile,
): readonly RouteFactoryReference[] => {
  const aliases = collectFactoryAliases(sourceFile);
  const namespaces = collectNamespaces(sourceFile);
  return sourceFile.getDescendants().flatMap((node) => {
    if (Node.isIdentifier(node)) {
      return [
        ...newIdentifierReferences(node, aliases),
        ...newNamespaceReferences(node, namespaces),
      ];
    }
    return Node.isStringLiteral(node) || Node.isNoSubstitutionTemplateLiteral(node)
      ? newStringReferences(node)
      : [];
  });
};

const isUnsupportedProperty = (prop: ObjectLiteralElementLike): boolean =>
  Node.isSpreadAssignment(prop) ||
  Node.isComputedPropertyName(prop.getNameNode()) ||
  (!Node.isPropertyAssignment(prop) && STATIC_PROPERTIES.includes(prop.getName()));

const parseRouteConfig = (
  factory: RouteFactoryName,
  call: CallExpression,
  filePath: string,
): Result<ObjectLiteralExpression, InvalidArgumentError> => {
  const config = unwrapExpression(call.getArguments()[0]);
  if (config === undefined || !Node.isObjectLiteralExpression(config)) {
    return err(
      newRouteError(filePath, `${factory} の引数はオブジェクトリテラルで指定してください`),
    );
  }
  return config.getProperties().some(isUnsupportedProperty)
    ? err(
        newRouteError(
          filePath,
          `${factory} の設定ではスプレッド構文・計算プロパティ名と、method・path・access の省略記法やアクセサを使用しないでください`,
        ),
      )
    : ok(config);
};

const parseAccess = (
  factory: RouteFactoryName,
  config: ObjectLiteralExpression,
  filePath: string,
): Result<readonly RoleName[], InvalidArgumentError> => {
  if (factory === 'keelPublicRoute') {
    return ok([]);
  }
  const access = getObjectPropertyInitializer(config, 'access');
  const roles = extractStringArray(access);
  if (roles === null || roles.length === 0) {
    return err(
      newRouteError(
        filePath,
        `${factory} の access は空でない文字列リテラル配列で指定してください: ${access?.getText() ?? ''}`,
      ),
    );
  }
  return Result.combine(
    [...new Set(roles)]
      .toSorted()
      .map((role) =>
        validateZodSchema(RoleNameSchema, role).mapErr((error) =>
          newRouteError(filePath, error.message),
        ),
      ),
  );
};

const extractRouteRecord = (
  factory: RouteFactoryName,
  call: CallExpression,
  { filePath, feature }: RouteFileScope,
): Result<ApiEndpointRecord, InvalidArgumentError> =>
  parseRouteConfig(factory, call, filePath).andThen((config) => {
    const method = extractStaticString(getObjectPropertyInitializer(config, 'method'));
    const path = extractStaticString(getObjectPropertyInitializer(config, 'path'));
    if (!method || !path) {
      return err(
        newRouteError(filePath, `${factory} の method と path は文字列リテラルで指定してください`),
      );
    }
    return parseAccess(factory, config, filePath)
      .andThen((roles) =>
        validateZodSchema(FeatureApiEndpointSchema, {
          method: method.toUpperCase(),
          path,
          roles,
          feature,
        }).mapErr((error) => newRouteError(filePath, error.message)),
      )
      .map((endpoint) => ({ endpoint, isPublic: factory === 'keelPublicRoute' }));
  });

export const extractKeelRouteRecords = (
  sourceFile: SourceFile,
  scope: RouteFileScope,
): readonly Result<ApiEndpointRecord, InvalidArgumentError>[] =>
  collectRouteFactoryReferences(sourceFile).map((reference) => {
    const call = reference.kind === 'factory' ? getDirectCall(reference.node) : null;
    return reference.kind === 'namespace' || call === null
      ? err(
          newRouteError(
            scope.filePath,
            `ルートは変数への代入・分割代入・bind・call などを介さず、keelRoute({ ... }) の形で直接呼び出してください: ${reference.node.getText()}`,
          ),
        )
      : extractRouteRecord(reference.factory, call, scope);
  });

export const newMisplacedKeelRouteErrors = (
  sourceFile: SourceFile,
  filePath: string,
): readonly Result<never, InvalidArgumentError>[] =>
  collectRouteFactoryReferences(sourceFile).map(({ kind, node }) =>
    err(
      newRouteError(
        filePath,
        kind === 'factory'
          ? `ルートの定義は apps/api/src の features/**/routes.ts または adapter/presentation/routes/** に置いてください: ${node.getText()}`
          : `${ROUTE_MODULE} の名前空間 import は動的なキー・変数への代入・分割代入・再エクスポートなどに使わず、http.xxx の形で直接参照してください: ${node.getText()}`,
      ),
    ),
  );
