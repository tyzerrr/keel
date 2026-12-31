import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { isAllowedFile, newSafeAllowPattern } from '../allow-pattern.ts';
import { readImportedName, readModuleExportName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { isDbClientSource, isDbHandle, isDbHandleOrigin, isDrizzleSource } from '../db-handle.ts';
import { unwrapExpression } from '../expression.ts';
import { isApiUsecaseFile, isDeclarationFile, isTestFile } from '../file-target.ts';
import { readInvocation } from '../invocation.ts';
import {
  readModuleExport,
  readResolvedMemberName,
  readResolvedPropertyKeyName,
  readTypeModulePath,
  traceBindingTarget,
  traceOrigins,
} from '../origin.ts';
import type { ModulePath, ValueOrigin } from '../origin.type.ts';

const RAW_DB_METHODS: ReadonlySet<string> = new Set([
  'select',
  'selectDistinct',
  'selectDistinctOn',
  'insert',
  'update',
  'delete',
  'execute',
  'transaction',
  'query',
  'with',
  '$with',
  '$count',
  '$client',
  'batch',
]);

const RAW_DB_IDENTIFIERS: ReadonlySet<string> = new Set(['db', 'tx', 'trx']);

const DB_MODULE_PATTERN = /(?:^|\/)db(?:\/|\.(?:[cm]?[jt]s)|$)/;

const DRIZZLE_DRIVER_PATTERN = /^drizzle-orm\/(?![a-z]+-core(?:\/|$))[^/]+/;

const DRIZZLE_DYNAMIC_SUBPATH_PREFIX = 'drizzle-orm/';

const isRawDbSource = (source: string): boolean =>
  isDbClientSource(source) || DRIZZLE_DRIVER_PATTERN.test(source);

const DB_CLIENT_DYNAMIC_SUFFIX_PATTERN = /\/db(?:\/(?:client|index|connection))?(?:\.[cm]?[jt]s)?$/;

const MAX_DYNAMIC_SOURCE_DEPTH = 5;

const RUNTIME_SOURCE_PATTERN = /^@keel\/runtime(?:\/|$)/;

const FORBIDDEN_USECASE_DB_EXPORTS: ReadonlySet<string> = new Set([
  'KeelDatabaseClient',
  'KeelDatabaseResolver',
  'ScopedRepoDb',
  'ScopedRepoTransaction',
]);

const isUsecaseFile = (filename: string): boolean =>
  isApiUsecaseFile(filename) && !isTestFile(filename) && !isDeclarationFile(filename);

const readLeftmostIdentifier = (node: TSESTree.EntityName): TSESTree.Identifier | null => {
  if (node.type === AST_NODE_TYPES.Identifier) {
    return node;
  }
  if (node.type === AST_NODE_TYPES.TSQualifiedName) {
    return readLeftmostIdentifier(node.left);
  }
  return null;
};

const readTsImportSource = (node: TSESTree.TSImportType): string | null => {
  const sourceNode = node.source;
  if (sourceNode.type === AST_NODE_TYPES.Literal && typeof sourceNode.value === 'string') {
    return sourceNode.value;
  }
  return null;
};

const readQualifierRightName = (qualifier: TSESTree.EntityName | null): string | null => {
  if (qualifier === null) {
    return null;
  }
  if (qualifier.type === AST_NODE_TYPES.Identifier) {
    return qualifier.name;
  }
  if (qualifier.type === AST_NODE_TYPES.TSQualifiedName) {
    return qualifier.right.name;
  }
  return null;
};

const isRawDbDynamicPrefix = (prefix: string): boolean =>
  prefix === DRIZZLE_DYNAMIC_SUBPATH_PREFIX || DRIZZLE_DRIVER_PATTERN.test(prefix);

const resolveConstInit = (
  identifier: TSESTree.Identifier,
  scope: TSESLint.Scope.Scope,
): { readonly init: TSESTree.Expression; readonly scope: TSESLint.Scope.Scope } | null => {
  const variable = ASTUtils.findVariable(scope, identifier);
  const definition = variable?.defs.length === 1 ? variable.defs[0] : undefined;
  return variable !== null &&
    definition !== undefined &&
    definition.node.type === AST_NODE_TYPES.VariableDeclarator &&
    definition.node.id.type === AST_NODE_TYPES.Identifier &&
    definition.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
    definition.parent.kind === 'const' &&
    definition.node.init !== null
    ? { init: definition.node.init, scope: variable.scope }
    : null;
};

const evaluateSourceSegments = (
  node: TSESTree.Node,
  scope: TSESLint.Scope.Scope,
  depth: number,
): readonly (string | null)[] => {
  const target = unwrapExpression(node);
  if (target.type === AST_NODE_TYPES.Literal) {
    return [typeof target.value === 'string' ? target.value : null];
  }
  if (target.type === AST_NODE_TYPES.Identifier) {
    const resolved = depth < MAX_DYNAMIC_SOURCE_DEPTH ? resolveConstInit(target, scope) : null;
    return resolved === null
      ? [null]
      : evaluateSourceSegments(resolved.init, resolved.scope, depth + 1);
  }
  if (target.type === AST_NODE_TYPES.BinaryExpression && target.operator === '+') {
    return [
      ...evaluateSourceSegments(target.left, scope, depth),
      ...evaluateSourceSegments(target.right, scope, depth),
    ];
  }
  if (target.type === AST_NODE_TYPES.TemplateLiteral) {
    return target.quasis.flatMap((quasi, index) => {
      const expression = target.expressions[index];
      const text = quasi.value.cooked ?? null;
      return expression === undefined
        ? [text]
        : [text, ...evaluateSourceSegments(expression, scope, depth)];
    });
  }
  return [null];
};

const isRawDbDynamicSource = (
  source: TSESTree.Expression,
  scope: TSESLint.Scope.Scope,
): boolean => {
  const segments = evaluateSourceSegments(source, scope, 0);
  const firstDynamicIndex = segments.indexOf(null);
  if (firstDynamicIndex === -1) {
    return isRawDbSource(segments.join(''));
  }
  const prefix = segments.slice(0, firstDynamicIndex).join('');
  const suffix = segments.slice(segments.lastIndexOf(null) + 1).join('');
  return isRawDbDynamicPrefix(prefix) || DB_CLIENT_DYNAMIC_SUFFIX_PATTERN.test(suffix);
};

const ALLOW_PATTERN = newSafeAllowPattern(['db']);

const COMPUTED_METHOD_LABEL = '[computed]';

const readUnresolvedMethod = (
  key: TSESTree.Node,
  methods: ReadonlySet<string>,
  sourceCode: Readonly<TSESLint.SourceCode>,
): string | null => {
  const target = unwrapExpression(key);
  if (target.type === AST_NODE_TYPES.Literal && typeof target.value !== 'string') {
    return null;
  }
  const candidates = traceOrigins(target, sourceCode, { mutable: true }).map(({ node, path }) =>
    path.length === 0 ? readStaticString(node) : null,
  );
  return candidates.find((name) => name !== null && methods.has(name)) ?? COMPUTED_METHOD_LABEL;
};

const readForbiddenMethod = (
  resolvedName: string | null,
  computedKey: TSESTree.Node | null,
  methods: ReadonlySet<string>,
  sourceCode: Readonly<TSESLint.SourceCode>,
): string | null => {
  if (resolvedName !== null) {
    return methods.has(resolvedName) ? resolvedName : null;
  }
  return computedKey === null ? null : readUnresolvedMethod(computedKey, methods, sourceCode);
};

const DRIVER_SOURCE_PATTERN = /^(?:pg|pg-pool|postgres|@electric-sql\/pglite)(?:\/|$)/;

const PGLITE_SOURCE_PATTERN = /^@electric-sql\/pglite(?:\/|$)/;

const POSTGRES_JS_SOURCE = 'postgres';

const DRIVER_CLASSES: ReadonlySet<string> = new Set(['Pool', 'Client', 'PGlite', 'PGliteWorker']);

const DRIVER_INSTANCE_TYPES: ReadonlySet<string> = new Set([
  ...DRIVER_CLASSES,
  'ClientBase',
  'PoolClient',
  'PGliteInterface',
  'Sql',
  'TransactionSql',
  'ReservedSql',
]);

const DRIVER_METHODS: ReadonlySet<string> = new Set([
  'query',
  'exec',
  'connect',
  'transaction',
  'sql',
  'begin',
  'unsafe',
  'reserve',
  'file',
]);

const readDriverExport = (
  origin: ValueOrigin,
  isDriverSource: (source: string) => boolean,
): ModulePath | null => {
  const { node, path: accessed } = origin;
  const moduleExport =
    readModuleExport(origin) ??
    (accessed.length === 0 ? readModuleExport({ node, path: ['default'] }) : null);
  if (moduleExport === null || !isDriverSource(moduleExport.source)) {
    return null;
  }
  const { source, name, path } = moduleExport;
  return { source, path: name === 'default' ? path : [name, ...path] };
};

const isDriverClassPath = (path: ModulePath['path']): boolean =>
  path.length === 0 || DRIVER_CLASSES.has(path.at(-1) ?? '');

const readNewDriver = (
  origin: ValueOrigin,
  isDriverSource: (source: string) => boolean,
): ModulePath | null => {
  const driver = readDriverExport(origin, isDriverSource);
  return driver !== null && isDriverClassPath(driver.path) ? driver : null;
};

const readCalledDriver = (
  origin: ValueOrigin,
  isDriverSource: (source: string) => boolean,
): ModulePath | null => {
  const driver = readDriverExport(origin, isDriverSource);
  if (driver === null) {
    return null;
  }
  const isStaticFactory = driver.path.at(-1) === 'create' && driver.path.length > 1;
  const isPostgresJs = driver.source === POSTGRES_JS_SOURCE && driver.path.length === 0;
  return isPostgresJs || (isStaticFactory && isDriverClassPath(driver.path.slice(0, -1)))
    ? driver
    : null;
};

const readCreatedDriver = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
  isDriverSource: (source: string) => boolean,
): ModulePath | null => {
  if (node.type === AST_NODE_TYPES.NewExpression) {
    return (
      traceOrigins(node.callee, sourceCode, { mutable: true })
        .map((origin) => readNewDriver(origin, isDriverSource))
        .find((driver) => driver !== null) ?? null
    );
  }
  if (node.type !== AST_NODE_TYPES.CallExpression) {
    return null;
  }
  const { kind, callee } = readInvocation(node);
  return kind === 'bind'
    ? null
    : (traceOrigins(callee, sourceCode, { mutable: true })
        .map((origin) => readCalledDriver(origin, isDriverSource))
        .find((driver) => driver !== null) ?? null);
};

const isDriverInstanceType = (
  typeNode: TSESTree.TypeNode | undefined,
  sourceCode: Readonly<TSESLint.SourceCode>,
  isDriverSource: (source: string) => boolean,
): boolean => {
  if (
    typeNode?.type === AST_NODE_TYPES.TSUnionType ||
    typeNode?.type === AST_NODE_TYPES.TSIntersectionType
  ) {
    return typeNode.types.some((member) =>
      isDriverInstanceType(member, sourceCode, isDriverSource),
    );
  }
  if (typeNode?.type === AST_NODE_TYPES.TSImportType) {
    const source = readTsImportSource(typeNode);
    const name = readQualifierRightName(typeNode.qualifier) ?? 'default';
    return (
      source !== null &&
      isDriverSource(source) &&
      (name === 'default' || DRIVER_INSTANCE_TYPES.has(name))
    );
  }
  const modulePath =
    typeNode?.type === AST_NODE_TYPES.TSTypeReference
      ? readTypeModulePath(typeNode.typeName, sourceCode)
      : null;
  return (
    modulePath !== null &&
    isDriverSource(modulePath.source) &&
    (modulePath.path.length === 0 || DRIVER_INSTANCE_TYPES.has(modulePath.path.at(-1) ?? ''))
  );
};

const isAnnotatedAsDriver = (
  identifier: TSESTree.Identifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
  isDriverSource: (source: string) => boolean,
): boolean =>
  ASTUtils.findVariable(sourceCode.getScope(identifier), identifier)?.defs.some(
    ({ name }) =>
      name.type === AST_NODE_TYPES.Identifier &&
      isDriverInstanceType(name.typeAnnotation?.typeAnnotation, sourceCode, isDriverSource),
  ) ?? false;

const isDriverInstanceOrigin = (
  { node, path }: ValueOrigin,
  sourceCode: Readonly<TSESLint.SourceCode>,
  isDriverSource: (source: string) => boolean,
): boolean =>
  path.length === 0 &&
  (readCreatedDriver(node, sourceCode, isDriverSource) !== null ||
    (node.type === AST_NODE_TYPES.Identifier &&
      isAnnotatedAsDriver(node, sourceCode, isDriverSource)));

const extractOwners = (
  origins: readonly ValueOrigin[],
  memberName: string | null,
): readonly ValueOrigin[] =>
  origins
    .filter(({ path }) => path.length > 0 && path.at(-1) === memberName)
    .map(({ node: owner, path }) => ({ node: owner, path: path.slice(0, -1) }));

const isRuntimeNamespaceVariable = (variable: TSESLint.Scope.Variable): boolean =>
  variable.defs.some(
    (def) =>
      def.node.type === AST_NODE_TYPES.ImportNamespaceSpecifier &&
      def.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
      RUNTIME_SOURCE_PATTERN.test(def.parent.source.value),
  );

export const noRawDbRule = createRule<
  [{ readonly allow?: readonly string[] }],
  'noRawDbImport' | 'noRawDbCall' | 'noRawDriver' | 'noResolverDbInUsecase'
>({
  name: 'no-raw-db',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow importing or calling the raw Drizzle db handle or a database driver in application code; use createScopedRepo instead',
    },
    defaultOptions: [{ allow: [] }],
    schema: [
      {
        type: 'object',
        properties: {
          allow: {
            type: 'array',
            items: { type: 'string', pattern: ALLOW_PATTERN },
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      noRawDbImport:
        '生の db を直接 import / export できません。readOnlyTransaction / readWriteTransaction のコールバックで受け取る @keel/runtime の RoTxContext / RwTxContext（tx）を使い、createScopedReader(tx, table) または createScopedRepo(tx, table) 経由でアクセスしてください。',
      noRawDbCall:
        '生の db.{{method}} は直接使用できません。readOnlyTransaction / readWriteTransaction のコールバックで受け取る @keel/runtime の RoTxContext / RwTxContext（tx）を使い、createScopedReader(tx, table) または createScopedRepo(tx, table) 経由でアクセスしてください。',
      noRawDriver:
        'DB ドライバの {{name}} を直接使用できません。接続を作るのは allow で許可した DB クライアント（db/client.ts）だけにし、データへは readOnlyTransaction / readWriteTransaction のコールバックで受け取る @keel/runtime の RoTxContext / RwTxContext（tx）を使い、createScopedReader(tx, table) または createScopedRepo(tx, table) 経由でアクセスしてください。',
      noResolverDbInUsecase:
        'usecase 層では {{name}} を import / 参照できません。トランザクション境界のみを公開する KeelDatabase 型を使用してください。',
    },
  },
  create(context, [options]) {
    if (isAllowedFile(context.filename, options.allow)) {
      return {};
    }

    const { sourceCode } = context;
    const inUsecase = isUsecaseFile(context.filename);

    const reportImport = (node: TSESTree.Node): void => {
      context.report({ node, messageId: 'noRawDbImport' });
    };

    const reportCall = (node: TSESTree.Node, method: string): void => {
      context.report({ node, messageId: 'noRawDbCall', data: { method } });
    };

    const reportResolverDb = (node: TSESTree.Node, name: string): void => {
      context.report({ node, messageId: 'noResolverDbInUsecase', data: { name } });
    };

    const reportDriver = (node: TSESTree.Node, name: string): void => {
      context.report({ node, messageId: 'noRawDriver', data: { name } });
    };

    const isDriverSource = (source: string): boolean =>
      DRIVER_SOURCE_PATTERN.test(source) &&
      !(isTestFile(context.filename) && PGLITE_SOURCE_PATTERN.test(source));

    const checkCreation = (node: TSESTree.NewExpression | TSESTree.CallExpression): void => {
      const driver = readCreatedDriver(node, sourceCode, isDriverSource);
      if (driver !== null) {
        reportDriver(node, driver.path.join('.') || driver.source);
      }
    };

    const checkAccess = (
      node: TSESTree.MemberExpression | TSESTree.Property,
      resolvedName: string | null,
      listOwners: () => readonly ValueOrigin[],
    ): void => {
      const computedKey = node.computed
        ? node.type === AST_NODE_TYPES.Property
          ? node.key
          : node.property
        : null;
      const dbMethod = readForbiddenMethod(resolvedName, computedKey, RAW_DB_METHODS, sourceCode);
      const owners = dbMethod === null ? null : listOwners();
      if (
        dbMethod !== null &&
        owners !== null &&
        owners.some((origin) => isDbHandleOrigin(origin, RAW_DB_IDENTIFIERS, sourceCode))
      ) {
        reportCall(node, dbMethod);
        return;
      }
      const method = readForbiddenMethod(resolvedName, computedKey, DRIVER_METHODS, sourceCode);
      const isAnnotatedDriver =
        node.type === AST_NODE_TYPES.Property &&
        node.parent.type === AST_NODE_TYPES.ObjectPattern &&
        isDriverInstanceType(
          node.parent.typeAnnotation?.typeAnnotation,
          sourceCode,
          isDriverSource,
        );
      if (
        method !== null &&
        (isAnnotatedDriver ||
          (owners ?? listOwners()).some((origin) =>
            isDriverInstanceOrigin(origin, sourceCode, isDriverSource),
          ))
      ) {
        reportDriver(node, method);
      }
    };

    const isDriverInstance = (target: TSESTree.Node): boolean =>
      traceOrigins(target, sourceCode, { mutable: true }).some((origin) =>
        isDriverInstanceOrigin(origin, sourceCode, isDriverSource),
      );

    const isBoundToRawDb = (target: TSESTree.Node): boolean =>
      traceBindingTarget(target, sourceCode, { mutable: true }).some((origin) =>
        isDbHandleOrigin(origin, RAW_DB_IDENTIFIERS, sourceCode),
      );

    return {
      ImportDeclaration(node) {
        const source = node.source.value;
        if (inUsecase && RUNTIME_SOURCE_PATTERN.test(source)) {
          for (const specifier of node.specifiers) {
            if (specifier.type === AST_NODE_TYPES.ImportSpecifier) {
              const importedName = readImportedName(specifier);
              if (FORBIDDEN_USECASE_DB_EXPORTS.has(importedName)) {
                reportResolverDb(specifier, importedName);
              }
            }
          }
        }
        if (node.importKind === 'type') {
          return;
        }
        for (const specifier of node.specifiers) {
          if (specifier.type === AST_NODE_TYPES.ImportSpecifier) {
            if (specifier.importKind === 'type') {
              continue;
            }
            const importedName = readImportedName(specifier);
            const isDefaultDbImport =
              importedName === 'default' &&
              (isDbClientSource(source) ||
                (specifier.local.name === 'db' && DB_MODULE_PATTERN.test(source)));
            if (importedName === 'db' || isDefaultDbImport) {
              reportImport(specifier);
            } else if (importedName === 'drizzle' && isDrizzleSource(source)) {
              reportImport(specifier);
            }
          } else if (specifier.type === AST_NODE_TYPES.ImportDefaultSpecifier) {
            if (
              isDbClientSource(source) ||
              (specifier.local.name === 'db' && DB_MODULE_PATTERN.test(source))
            ) {
              reportImport(specifier);
            }
          } else if (isDbClientSource(source) || DRIZZLE_DRIVER_PATTERN.test(source)) {
            reportImport(specifier);
          }
        }
      },
      ExportNamedDeclaration(node) {
        const source = node.source?.value ?? null;
        if (inUsecase && source !== null && RUNTIME_SOURCE_PATTERN.test(source)) {
          for (const specifier of node.specifiers) {
            const localName = readModuleExportName(specifier.local);
            if (FORBIDDEN_USECASE_DB_EXPORTS.has(localName)) {
              reportResolverDb(specifier, localName);
            }
          }
        }
        if (node.exportKind === 'type') {
          return;
        }
        for (const specifier of node.specifiers) {
          if (specifier.exportKind === 'type') {
            continue;
          }
          const localName = readModuleExportName(specifier.local);
          const exportsRawDb =
            source === null
              ? isDbHandle(specifier.local, RAW_DB_IDENTIFIERS, sourceCode)
              : localName === 'db' ||
                (localName === 'default' && isDbClientSource(source)) ||
                (localName === 'drizzle' && DRIZZLE_DRIVER_PATTERN.test(source));
          if (exportsRawDb) {
            reportImport(specifier);
          }
        }
      },
      TSQualifiedName(node) {
        if (!inUsecase) {
          return;
        }
        const leftId = readLeftmostIdentifier(node.left);
        if (leftId === null) {
          return;
        }
        const variable = ASTUtils.findVariable(sourceCode.getScope(node), leftId);
        if (
          variable !== null &&
          isRuntimeNamespaceVariable(variable) &&
          FORBIDDEN_USECASE_DB_EXPORTS.has(node.right.name)
        ) {
          reportResolverDb(node, node.right.name);
        }
      },
      TSImportType(node) {
        if (!inUsecase) {
          return;
        }
        const source = readTsImportSource(node);
        const qualifierName = readQualifierRightName(node.qualifier);
        if (
          source !== null &&
          RUNTIME_SOURCE_PATTERN.test(source) &&
          qualifierName !== null &&
          FORBIDDEN_USECASE_DB_EXPORTS.has(qualifierName)
        ) {
          reportResolverDb(node, qualifierName);
        }
      },
      ExportAllDeclaration(node) {
        if (node.exportKind === 'type') {
          return;
        }
        const source = node.source.value;
        if (isRawDbSource(source)) {
          reportImport(node);
        }
      },
      ImportExpression(node) {
        if (isRawDbDynamicSource(node.source, sourceCode.getScope(node))) {
          reportImport(node);
        }
      },
      VariableDeclarator(node) {
        if (node.parent.parent.type !== AST_NODE_TYPES.ExportNamedDeclaration) {
          return;
        }
        for (const { identifiers } of sourceCode.getDeclaredVariables(node)) {
          for (const identifier of identifiers.filter(isBoundToRawDb)) {
            reportImport(identifier);
          }
        }
      },
      NewExpression: checkCreation,
      CallExpression: checkCreation,
      ObjectPattern(node) {
        for (const property of node.properties) {
          if (property.type === AST_NODE_TYPES.Property) {
            const resolvedName = readResolvedPropertyKeyName(property, sourceCode);
            checkAccess(property, resolvedName, () =>
              extractOwners(
                traceBindingTarget(property.value, sourceCode, { mutable: true }),
                resolvedName,
              ),
            );
          }
        }
      },
      MemberExpression(node) {
        const resolvedName = readResolvedMemberName(node, sourceCode);
        checkAccess(node, resolvedName, () =>
          extractOwners(traceOrigins(node, sourceCode, { mutable: true }), resolvedName),
        );
      },
      TaggedTemplateExpression(node) {
        if (isDriverInstance(node.tag)) {
          reportDriver(node, 'sql');
        }
      },
    };
  },
});
