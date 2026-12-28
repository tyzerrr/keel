import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { isAllowedFile, newSafeAllowPattern } from '../allow-pattern.ts';
import { readImportedName, readModuleExportName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { isDbClientSource, isDbHandle, isDbHandleOrigin, isDrizzleSource } from '../db-handle.ts';
import { unwrapExpression } from '../expression.ts';
import { isApiUsecaseFile, isDeclarationFile, isTestFile } from '../file-target.ts';
import {
  readResolvedMemberName,
  readResolvedPropertyKeyName,
  traceBindingTarget,
  traceOrigins,
} from '../origin.ts';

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
  sourceCode: Readonly<TSESLint.SourceCode>,
): string | null => {
  const target = unwrapExpression(key);
  if (target.type === AST_NODE_TYPES.Literal && typeof target.value !== 'string') {
    return null;
  }
  const candidates = traceOrigins(target, sourceCode, { mutable: true }).map(({ node, path }) =>
    path.length === 0 ? readStaticString(node) : null,
  );
  return (
    candidates.find((name) => name !== null && RAW_DB_METHODS.has(name)) ?? COMPUTED_METHOD_LABEL
  );
};

const readForbiddenMethod = (
  resolvedName: string | null,
  computedKey: TSESTree.Node | null,
  sourceCode: Readonly<TSESLint.SourceCode>,
): string | null => {
  if (resolvedName !== null) {
    return RAW_DB_METHODS.has(resolvedName) ? resolvedName : null;
  }
  return computedKey === null ? null : readUnresolvedMethod(computedKey, sourceCode);
};

const isRuntimeNamespaceVariable = (variable: TSESLint.Scope.Variable): boolean =>
  variable.defs.some(
    (def) =>
      def.node.type === AST_NODE_TYPES.ImportNamespaceSpecifier &&
      def.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
      RUNTIME_SOURCE_PATTERN.test(def.parent.source.value),
  );

export const noRawDbRule = createRule<
  [{ readonly allow?: readonly string[] }],
  'noRawDbImport' | 'noRawDbCall' | 'noResolverDbInUsecase'
>({
  name: 'no-raw-db',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow importing or calling the raw Drizzle db handle in application code; use createScopedRepo instead',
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
        '生の db を直接 import / export できません。createScopedRepo(db, ctx, table) で生成した ScopedRepo を経由してアクセスしてください。',
      noRawDbCall:
        '生の db.{{method}} は直接使用できません。createScopedRepo(db, ctx, table) で生成した ScopedRepo を経由してアクセスしてください。',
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
      ObjectPattern(node) {
        if (!isBoundToRawDb(node)) {
          return;
        }
        for (const property of node.properties) {
          const method =
            property.type === AST_NODE_TYPES.Property
              ? readForbiddenMethod(
                  readResolvedPropertyKeyName(property, sourceCode),
                  property.computed ? property.key : null,
                  sourceCode,
                )
              : null;
          if (method !== null) {
            reportCall(property, method);
          }
        }
      },
      MemberExpression(node) {
        const method = readForbiddenMethod(
          readResolvedMemberName(node, sourceCode),
          node.computed ? node.property : null,
          sourceCode,
        );
        if (method !== null && isDbHandle(node.object, RAW_DB_IDENTIFIERS, sourceCode)) {
          reportCall(node, method);
        }
      },
    };
  },
});
