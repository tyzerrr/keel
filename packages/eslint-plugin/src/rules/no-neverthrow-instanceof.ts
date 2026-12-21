import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readMemberPropertyName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';

const TEST_FILE_PATTERN = /\.(?:test|spec)\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/;
const NEVERTHROW_MODULE = 'neverthrow';
const NEVERTHROW_CLASSES: ReadonlySet<string> = new Set(['ResultAsync', 'Ok', 'Err']);
const MAX_ALIAS_DEPTH = 5;

const unwrapExpression = (node: TSESTree.Node): TSESTree.Node =>
  node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
  node.type === AST_NODE_TYPES.TSAsExpression ||
  node.type === AST_NODE_TYPES.TSNonNullExpression ||
  node.type === AST_NODE_TYPES.ChainExpression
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

const isRequireOfNeverthrow = (node: TSESTree.Expression | null): boolean => {
  if (node === null) {
    return false;
  }
  const target = unwrapExpression(node);
  return (
    target.type === AST_NODE_TYPES.CallExpression &&
    target.callee.type === AST_NODE_TYPES.Identifier &&
    target.callee.name === 'require' &&
    target.arguments.length === 1 &&
    readStaticString(target.arguments[0]) === NEVERTHROW_MODULE
  );
};

const isNeverthrowModuleExpr = (
  node: TSESTree.Expression | null,
  scope: TSESLint.Scope.Scope,
  depth: number,
): boolean => {
  if (node === null || depth > MAX_ALIAS_DEPTH) {
    return false;
  }
  if (isRequireOfNeverthrow(node)) {
    return true;
  }
  const target = unwrapExpression(node);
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
      definition.parent.source.value === NEVERTHROW_MODULE
    ) {
      return true;
    }
    return (
      defNode.type === AST_NODE_TYPES.VariableDeclarator &&
      defNode.id.type === AST_NODE_TYPES.Identifier &&
      isNeverthrowModuleExpr(defNode.init, variable.scope, depth + 1)
    );
  });
};

const readDestructuredClassName = (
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
    if (keyName !== null && NEVERTHROW_CLASSES.has(keyName)) {
      return keyName;
    }
  }
  return null;
};

const readNeverthrowClassName = (
  node: TSESTree.Expression,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): string | null => {
  if (depth > MAX_ALIAS_DEPTH) {
    return null;
  }
  const target = unwrapExpression(node);
  if (target.type === AST_NODE_TYPES.Identifier) {
    const variable = ASTUtils.findVariable(scope, target);
    if (variable === null) {
      return null;
    }
    for (const def of variable.defs) {
      const defNode = def.node;
      if (
        defNode.type === AST_NODE_TYPES.ImportSpecifier &&
        defNode.importKind !== 'type' &&
        def.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
        def.parent.importKind !== 'type' &&
        def.parent.source.value === NEVERTHROW_MODULE
      ) {
        const imported = readImportedName(defNode);
        if (NEVERTHROW_CLASSES.has(imported)) {
          return imported;
        }
      }
      if (defNode.type === AST_NODE_TYPES.VariableDeclarator && defNode.init !== null) {
        if (defNode.id.type === AST_NODE_TYPES.Identifier) {
          const aliased = readNeverthrowClassName(defNode.init, variable.scope, depth + 1);
          if (aliased !== null) {
            return aliased;
          }
        }
        if (
          defNode.id.type === AST_NODE_TYPES.ObjectPattern &&
          isNeverthrowModuleExpr(defNode.init, variable.scope, depth + 1)
        ) {
          const matched = readDestructuredClassName(defNode.id, target.name);
          if (matched !== null) {
            return matched;
          }
        }
      }
    }
    return null;
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    const prop = readMemberPropertyName(target);
    if (prop === null || !NEVERTHROW_CLASSES.has(prop)) {
      return null;
    }
    return isNeverthrowModuleExpr(target.object, scope, depth + 1) ? prop : null;
  }
  return null;
};

export const noNeverthrowInstanceofRule = createRule<[], 'noNeverthrowInstanceof'>({
  name: 'no-neverthrow-instanceof',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow instanceof checks against neverthrow ResultAsync / Ok / Err in production code because dual-installed copies fail cross-realm instanceof',
    },
    schema: [],
    messages: {
      noNeverthrowInstanceof:
        'neverthrow の {{name}} に対する instanceof 判定はパッケージ二重解決時に偽陰性になるため禁止です。構造的判定（isOk / isErr / thenable の ResultAsync.fromPromise）を使ってください。',
    },
  },
  defaultOptions: [],
  create(context) {
    const filename = normalizeFilename(context.filename);
    if (TEST_FILE_PATTERN.test(filename)) {
      return {};
    }

    return {
      BinaryExpression(node) {
        if (node.operator !== 'instanceof') {
          return;
        }
        const scope = context.sourceCode.getScope(node);
        const name = readNeverthrowClassName(node.right, scope);
        if (name !== null) {
          context.report({
            node,
            messageId: 'noNeverthrowInstanceof',
            data: { name },
          });
        }
      },
    };
  },
});
