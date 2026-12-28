import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readMemberPropertyName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';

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

const DB_CLIENT_SOURCE_PATTERN = /(?:^|\/)db(?:\/(?:client|index|connection))?(?:\.[cm]?[jt]s)?$/;

const DRIZZLE_SOURCE_PATTERN = /^drizzle-orm(?:\/|$)/;

const DRIZZLE_DRIVER_PATTERN = /^drizzle-orm\/(?![a-z]+-core(?:\/|$))[^/]+/;

const DRIZZLE_DYNAMIC_SUBPATH_PREFIX = 'drizzle-orm/';

const isRawDbSource = (source: string): boolean =>
  DB_CLIENT_SOURCE_PATTERN.test(source) || DRIZZLE_DRIVER_PATTERN.test(source);

const DB_CLIENT_DYNAMIC_SUFFIX_PATTERN = /\/db(?:\/(?:client|index|connection))?(?:\.[cm]?[jt]s)?$/;

const MAX_DYNAMIC_SOURCE_DEPTH = 5;

const USECASE_FILE_PATTERN = /(?:^|\/)apps\/api\/src\/usecase\/.+\.[cm]?[jt]sx?$/;

const TEST_OR_DECL_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$|\.d\.[cm]?ts$/;

const RUNTIME_SOURCE_PATTERN = /^@keel\/runtime(?:\/|$)/;

const FORBIDDEN_USECASE_DB_EXPORTS: ReadonlySet<string> = new Set([
  'KeelDatabaseClient',
  'KeelDatabaseResolver',
  'ScopedRepoDb',
  'ScopedRepoTransaction',
]);

const isUsecaseFile = (normalizedFilename: string): boolean =>
  USECASE_FILE_PATTERN.test(normalizedFilename) &&
  !TEST_OR_DECL_FILE_PATTERN.test(normalizedFilename);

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

const unwrapTypeWrapper = (node: TSESTree.Node): TSESTree.Node =>
  node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
  node.type === AST_NODE_TYPES.TSAsExpression ||
  node.type === AST_NODE_TYPES.TSNonNullExpression ||
  node.type === AST_NODE_TYPES.TSTypeAssertion
    ? unwrapTypeWrapper(node.expression)
    : node;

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
  const target = unwrapTypeWrapper(node);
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

const ALLOW_SEGMENT = '[A-Za-z0-9_-][A-Za-z0-9_.-]*';

const SAFE_ALLOW_PATTERN = `^(?:${ALLOW_SEGMENT}/)+(?:${ALLOW_SEGMENT}\\.[cm]?[jt]sx?|db/)$`;

const matchesAllowPattern = (normalizedFilename: string, pattern: string): boolean => {
  if (pattern.endsWith('/')) {
    return normalizedFilename.startsWith(pattern) || normalizedFilename.includes(`/${pattern}`);
  }
  return normalizedFilename === pattern || normalizedFilename.endsWith(`/${pattern}`);
};

const FUNCTION_INVOKE_METHODS: ReadonlySet<string> = new Set(['call', 'apply', 'bind']);

const isRuntimeNamespaceVariable = (variable: TSESLint.Scope.Variable): boolean =>
  variable.defs.some(
    (def) =>
      def.node.type === AST_NODE_TYPES.ImportNamespaceSpecifier &&
      def.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
      RUNTIME_SOURCE_PATTERN.test(def.parent.source.value),
  );

const unwrapExpression = (expression: TSESTree.Expression): TSESTree.Expression =>
  expression.type === AST_NODE_TYPES.ChainExpression ||
  expression.type === AST_NODE_TYPES.TSSatisfiesExpression ||
  expression.type === AST_NODE_TYPES.TSAsExpression ||
  expression.type === AST_NODE_TYPES.TSNonNullExpression ||
  expression.type === AST_NODE_TYPES.TSTypeAssertion
    ? unwrapExpression(expression.expression)
    : expression;

const isRawDbCallee = (callee: TSESTree.Expression): boolean => {
  const unwrapped = unwrapExpression(callee);
  if (isRawDbObject(unwrapped)) {
    return true;
  }
  if (unwrapped.type === AST_NODE_TYPES.MemberExpression) {
    const method = readMemberPropertyName(unwrapped);
    return (
      method !== null && FUNCTION_INVOKE_METHODS.has(method) && isRawDbObject(unwrapped.object)
    );
  }
  return false;
};

const isRawDbObject = (rawObject: TSESTree.Expression): boolean => {
  const object = unwrapExpression(rawObject);
  if (object.type === AST_NODE_TYPES.Identifier) {
    return RAW_DB_IDENTIFIERS.has(object.name);
  }
  if (object.type === AST_NODE_TYPES.MemberExpression) {
    const propertyName = readMemberPropertyName(object);
    return propertyName !== null && RAW_DB_IDENTIFIERS.has(propertyName);
  }
  if (
    object.type === AST_NODE_TYPES.CallExpression &&
    object.callee.type !== AST_NODE_TYPES.Super
  ) {
    return isRawDbCallee(object.callee);
  }
  return false;
};

const unwrapParentChain = (
  node: TSESTree.Node,
): { readonly node: TSESTree.Node; readonly parent: TSESTree.Node | undefined } => {
  if (
    node.parent !== undefined &&
    (node.parent.type === AST_NODE_TYPES.ChainExpression ||
      node.parent.type === AST_NODE_TYPES.TSSatisfiesExpression ||
      node.parent.type === AST_NODE_TYPES.TSAsExpression ||
      node.parent.type === AST_NODE_TYPES.TSNonNullExpression ||
      node.parent.type === AST_NODE_TYPES.TSTypeAssertion) &&
    node.parent.expression === node
  ) {
    return unwrapParentChain(node.parent);
  }
  return { node, parent: node.parent };
};

const readPropertyKeyName = (property: TSESTree.Property): string | null => {
  if (!property.computed && property.key.type === AST_NODE_TYPES.Identifier) {
    return property.key.name;
  }
  return readStaticString(property.key);
};

const readModuleExportName = (name: TSESTree.Identifier | TSESTree.StringLiteral): string =>
  name.type === AST_NODE_TYPES.Identifier ? name.name : name.value;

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
            items: { type: 'string', pattern: SAFE_ALLOW_PATTERN },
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
    const normalizedFilename = normalizeFilename(context.filename);
    const allowList = options.allow ?? [];
    if (allowList.some((pattern) => matchesAllowPattern(normalizedFilename, pattern))) {
      return {};
    }

    const inUsecase = isUsecaseFile(normalizedFilename);
    const aliasVariables = new Set<TSESLint.Scope.Variable>();

    const reportImport = (node: TSESTree.Node): void => {
      context.report({ node, messageId: 'noRawDbImport' });
    };

    const reportCall = (node: TSESTree.Node, method: string): void => {
      context.report({ node, messageId: 'noRawDbCall', data: { method } });
    };

    const reportResolverDb = (node: TSESTree.Node, name: string): void => {
      context.report({ node, messageId: 'noResolverDbInUsecase', data: { name } });
    };

    const reportAliasReference = (identifier: TSESTree.Node): void => {
      const { node: unwrappedNode, parent } = unwrapParentChain(identifier);
      if (parent === undefined) {
        return;
      }
      if (parent.type === AST_NODE_TYPES.MemberExpression && parent.object === unwrappedNode) {
        const method = readMemberPropertyName(parent);
        if (method !== null && RAW_DB_METHODS.has(method)) {
          reportCall(parent, method);
        } else if (method !== null && FUNCTION_INVOKE_METHODS.has(method)) {
          reportAliasReference(parent);
        }
        return;
      }
      if (parent.type === AST_NODE_TYPES.CallExpression && parent.callee === unwrappedNode) {
        const { node: callNode, parent: callParent } = unwrapParentChain(parent);
        if (
          callParent?.type === AST_NODE_TYPES.VariableDeclarator &&
          callParent.init === callNode
        ) {
          bindPattern(callParent, callParent.id, true);
          return;
        }
        reportAliasReference(parent);
        return;
      }
      if (parent.type === AST_NODE_TYPES.VariableDeclarator && parent.init === unwrappedNode) {
        bindPattern(parent, parent.id, true);
        return;
      }
      if (parent.type === AST_NODE_TYPES.ExportSpecifier && parent.local === unwrappedNode) {
        reportImport(parent);
      }
    };

    const trackAlias = (declaration: TSESTree.Node, name: string): void => {
      if (RAW_DB_IDENTIFIERS.has(name)) {
        return;
      }
      for (const variable of context.sourceCode.getDeclaredVariables(declaration)) {
        if (variable.name !== name || aliasVariables.has(variable)) {
          continue;
        }
        aliasVariables.add(variable);
        for (const reference of variable.references) {
          reportAliasReference(reference.identifier);
        }
      }
    };

    const bindAlias = (
      declarator: TSESTree.VariableDeclarator,
      identifier: TSESTree.Identifier,
    ): void => {
      if (declarator.parent.parent?.type === AST_NODE_TYPES.ExportNamedDeclaration) {
        reportImport(identifier);
      }
      trackAlias(declarator, identifier.name);
    };

    const bindPattern = (
      declarator: TSESTree.VariableDeclarator,
      pattern: TSESTree.Node,
      valueIsRawDb: boolean,
    ): void => {
      const target = pattern.type === AST_NODE_TYPES.AssignmentPattern ? pattern.left : pattern;
      if (target.type === AST_NODE_TYPES.Identifier) {
        if (valueIsRawDb) {
          bindAlias(declarator, target);
        }
        return;
      }
      if (target.type !== AST_NODE_TYPES.ObjectPattern) {
        return;
      }
      for (const property of target.properties) {
        if (property.type !== AST_NODE_TYPES.Property) {
          continue;
        }
        const keyName = readPropertyKeyName(property);
        if (keyName === null) {
          continue;
        }
        if (valueIsRawDb) {
          if (RAW_DB_METHODS.has(keyName)) {
            reportCall(property, keyName);
          }
          continue;
        }
        bindPattern(declarator, property.value, RAW_DB_IDENTIFIERS.has(keyName));
      }
    };

    return {
      ImportDeclaration(node) {
        const source = node.source.value;
        if (inUsecase && RUNTIME_SOURCE_PATTERN.test(source)) {
          for (const specifier of node.specifiers) {
            if (specifier.type === AST_NODE_TYPES.ImportSpecifier) {
              const importedName = readModuleExportName(specifier.imported);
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
            const importedName = readModuleExportName(specifier.imported);
            const isDefaultDbImport =
              importedName === 'default' &&
              (DB_CLIENT_SOURCE_PATTERN.test(source) ||
                (specifier.local.name === 'db' && DB_MODULE_PATTERN.test(source)));
            if (importedName === 'db' || isDefaultDbImport) {
              reportImport(specifier);
              trackAlias(specifier, specifier.local.name);
            } else if (importedName === 'drizzle' && DRIZZLE_SOURCE_PATTERN.test(source)) {
              reportImport(specifier);
            }
          } else if (specifier.type === AST_NODE_TYPES.ImportDefaultSpecifier) {
            if (
              DB_CLIENT_SOURCE_PATTERN.test(source) ||
              (specifier.local.name === 'db' && DB_MODULE_PATTERN.test(source))
            ) {
              reportImport(specifier);
              trackAlias(specifier, specifier.local.name);
            }
          } else if (DB_CLIENT_SOURCE_PATTERN.test(source) || DRIZZLE_DRIVER_PATTERN.test(source)) {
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
              ? RAW_DB_IDENTIFIERS.has(localName)
              : localName === 'db' ||
                (localName === 'default' && DB_CLIENT_SOURCE_PATTERN.test(source)) ||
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
        const variable = ASTUtils.findVariable(context.sourceCode.getScope(node), leftId);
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
        if (isRawDbDynamicSource(node.source, context.sourceCode.getScope(node))) {
          reportImport(node);
        }
      },
      VariableDeclarator(node) {
        if (node.init === null) {
          return;
        }
        bindPattern(node, node.id, isRawDbObject(node.init));
      },
      MemberExpression(node) {
        const method = readMemberPropertyName(node);
        if (method === null || !RAW_DB_METHODS.has(method)) {
          return;
        }
        if (!isRawDbObject(node.object)) {
          return;
        }
        reportCall(node, method);
      },
    };
  },
});
