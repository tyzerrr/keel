import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readMemberPropertyName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';

const TEST_FILE_PATTERN = /(?:^|\/)[^/]+\.(?:test|spec)\.[^/]+$/;

const QA_PATH_PATTERN = /(?:^|\/)apps\/api\/src\/__qa\//;

const APPS_TYPE_FILE_PATTERN = /(?:^|\/)apps\/(?:[^/]+\/)*src\/.+\.type\.(?:[cm]?ts|tsx)$/;

const SHARED_TYPE_FILE_PATTERN = /(?:^|\/)packages\/shared\/src\/.+\.type\.(?:[cm]?ts|tsx)$/;

const UNDO_STRICT_METHODS: ReadonlySet<string> = new Set(['passthrough', 'strip', 'catchall']);

const MAX_ALIAS_DEPTH = 5;

const isTargetFilename = (filename: string): boolean => {
  const normalized = normalizeFilename(filename);
  if (TEST_FILE_PATTERN.test(normalized) || QA_PATH_PATTERN.test(normalized)) {
    return false;
  }
  return APPS_TYPE_FILE_PATTERN.test(normalized) || SHARED_TYPE_FILE_PATTERN.test(normalized);
};

const isZodModule = (source: string): boolean =>
  source === 'zod' || source === '@hono/zod-openapi' || source.startsWith('zod/');

const unwrapExpression = (node: TSESTree.Node): TSESTree.Node =>
  node.type === AST_NODE_TYPES.ChainExpression ||
  node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
  node.type === AST_NODE_TYPES.TSAsExpression ||
  node.type === AST_NODE_TYPES.TSNonNullExpression
    ? unwrapExpression(node.expression)
    : node;

const readImportedName = (specifier: TSESTree.ImportSpecifier): string =>
  specifier.imported.type === AST_NODE_TYPES.Identifier
    ? specifier.imported.name
    : specifier.imported.value;

const readPatternKeyName = (property: TSESTree.Property): string | null =>
  !property.computed && property.key.type === AST_NODE_TYPES.Identifier
    ? property.key.name
    : readStaticString(property.key);

const readPatternBindingName = (property: TSESTree.Property): string | null => {
  const value =
    property.value.type === AST_NODE_TYPES.AssignmentPattern ? property.value.left : property.value;
  return value.type === AST_NODE_TYPES.Identifier ? value.name : null;
};

const readDestructuredKeyName = (
  pattern: TSESTree.ObjectPattern,
  localName: string,
): string | null => {
  for (const property of pattern.properties) {
    if (property.type !== AST_NODE_TYPES.Property) {
      continue;
    }
    if (readPatternBindingName(property) !== localName) {
      continue;
    }
    const keyName = readPatternKeyName(property);
    if (keyName !== null) {
      return keyName;
    }
  }
  return null;
};

const readRequireSource = (node: TSESTree.Node): string | null =>
  node.type === AST_NODE_TYPES.CallExpression &&
  node.callee.type === AST_NODE_TYPES.Identifier &&
  node.callee.name === 'require' &&
  node.arguments.length === 1
    ? readStaticString(node.arguments[0])
    : null;

const isZodNamespaceExpr = (
  node: TSESTree.Node | null,
  scope: TSESLint.Scope.Scope,
  depth: number,
): boolean => {
  if (node === null || depth > MAX_ALIAS_DEPTH) {
    return false;
  }
  const target = unwrapExpression(node);
  const requireSource = readRequireSource(target);
  if (requireSource !== null) {
    return isZodModule(requireSource);
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    return (
      readMemberPropertyName(target) === 'z' && isZodNamespaceExpr(target.object, scope, depth + 1)
    );
  }
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = ASTUtils.findVariable(scope, target);
  if (variable === null) {
    return false;
  }
  return variable.defs.some((definition) => {
    const defNode = definition.node;
    if (
      (defNode.type === AST_NODE_TYPES.ImportNamespaceSpecifier ||
        defNode.type === AST_NODE_TYPES.ImportDefaultSpecifier) &&
      definition.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
      definition.parent.importKind !== 'type' &&
      isZodModule(definition.parent.source.value)
    ) {
      return true;
    }
    if (
      defNode.type === AST_NODE_TYPES.ImportSpecifier &&
      defNode.importKind !== 'type' &&
      definition.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
      definition.parent.importKind !== 'type' &&
      isZodModule(definition.parent.source.value)
    ) {
      return readImportedName(defNode) === 'z';
    }
    if (defNode.type === AST_NODE_TYPES.VariableDeclarator && defNode.init !== null) {
      if (defNode.id.type === AST_NODE_TYPES.Identifier) {
        return isZodNamespaceExpr(defNode.init, variable.scope, depth + 1);
      }
      if (
        defNode.id.type === AST_NODE_TYPES.ObjectPattern &&
        isZodNamespaceExpr(defNode.init, variable.scope, depth + 1)
      ) {
        return readDestructuredKeyName(defNode.id, target.name) === 'z';
      }
    }
    return false;
  });
};

const readZodObjectFactoryKind = (
  node: TSESTree.Node,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): 'object' | 'looseObject' | null => {
  if (depth > MAX_ALIAS_DEPTH) {
    return null;
  }
  const target = unwrapExpression(node);
  if (target.type === AST_NODE_TYPES.Identifier) {
    const variable = ASTUtils.findVariable(scope, target);
    if (variable === null) {
      return null;
    }
    for (const definition of variable.defs) {
      const defNode = definition.node;
      if (
        defNode.type === AST_NODE_TYPES.ImportSpecifier &&
        defNode.importKind !== 'type' &&
        definition.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
        definition.parent.importKind !== 'type' &&
        isZodModule(definition.parent.source.value)
      ) {
        const imported = readImportedName(defNode);
        if (imported === 'object' || imported === 'looseObject') {
          return imported;
        }
      }
      if (defNode.type === AST_NODE_TYPES.VariableDeclarator && defNode.init !== null) {
        if (defNode.id.type === AST_NODE_TYPES.Identifier) {
          const resolved = readZodObjectFactoryKind(defNode.init, variable.scope, depth + 1);
          if (resolved !== null) {
            return resolved;
          }
        }
        if (
          defNode.id.type === AST_NODE_TYPES.ObjectPattern &&
          isZodNamespaceExpr(defNode.init, variable.scope, depth + 1)
        ) {
          const key = readDestructuredKeyName(defNode.id, target.name);
          if (key === 'object' || key === 'looseObject') {
            return key;
          }
        }
      }
    }
    return null;
  }
  if (target.type === AST_NODE_TYPES.CallExpression) {
    const callee = unwrapExpression(target.callee);
    if (
      callee.type === AST_NODE_TYPES.MemberExpression &&
      readMemberPropertyName(callee) === 'bind'
    ) {
      return readZodObjectFactoryKind(callee.object, scope, depth + 1);
    }
    return null;
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    const propertyName = readMemberPropertyName(target);
    if (propertyName === 'call' || propertyName === 'apply') {
      return readZodObjectFactoryKind(target.object, scope, depth + 1);
    }
    if (
      (propertyName === 'object' || propertyName === 'looseObject') &&
      isZodNamespaceExpr(target.object, scope, depth + 1)
    ) {
      return propertyName;
    }
  }
  return null;
};

const hasStrictInChain = (call: TSESTree.CallExpression): boolean => {
  let strict = false;
  let current: TSESTree.Node = call;
  while (current.parent !== undefined) {
    const parent: TSESTree.Node = current.parent;
    if (
      parent.type === AST_NODE_TYPES.ChainExpression ||
      parent.type === AST_NODE_TYPES.TSSatisfiesExpression ||
      parent.type === AST_NODE_TYPES.TSAsExpression ||
      parent.type === AST_NODE_TYPES.TSNonNullExpression
    ) {
      current = parent;
      continue;
    }
    if (parent.type !== AST_NODE_TYPES.MemberExpression || parent.object !== current) {
      return strict;
    }
    const outerCall: TSESTree.Node | undefined = parent.parent;
    if (
      outerCall === undefined ||
      outerCall.type !== AST_NODE_TYPES.CallExpression ||
      outerCall.callee !== parent
    ) {
      return strict;
    }
    const methodName = readMemberPropertyName(parent);
    if (methodName === 'strict' && !parent.optional && !outerCall.optional) {
      strict = true;
    } else if (methodName !== null && UNDO_STRICT_METHODS.has(methodName)) {
      strict = false;
    }
    current = outerCall;
  }
  return strict;
};

export const noNonStrictZodObjectRule = createRule<[], 'requireStrictZodObject'>({
  name: 'no-non-strict-zod-object',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require .strict() on every Zod / @hono/zod-openapi z.object(...) schema chain in application and shared *.type.* files',
    },
    schema: [],
    messages: {
      requireStrictZodObject:
        'z.object(...) のスキーマには .strict() を付けて未知キーを拒否してください（例: z.object({ ... }).strict()）。',
    },
  },
  defaultOptions: [],
  create(context) {
    if (!isTargetFilename(context.filename)) {
      return {};
    }

    return {
      CallExpression(node) {
        const scope = context.sourceCode.getScope(node);
        const factoryKind = readZodObjectFactoryKind(node.callee, scope);
        if (factoryKind === null) {
          return;
        }
        if (factoryKind === 'looseObject' || !hasStrictInChain(node)) {
          context.report({ node, messageId: 'requireStrictZodObject' });
        }
      },
    };
  },
});
