import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { readMemberPropertyName, readStaticString } from '../ast.js';
import { createRule } from '../create-rule.js';

const DRIZZLE_MODULES: ReadonlySet<string> = new Set(['drizzle-orm', 'drizzle-orm/pg-core']);

const MAX_ALIAS_DEPTH = 8;

const readImportedName = (specifier: TSESTree.ImportSpecifier): string | null =>
  specifier.imported.type === AST_NODE_TYPES.Identifier
    ? specifier.imported.name
    : readStaticString(specifier.imported);

const isDrizzleImportDeclaration = (node: TSESTree.Node | undefined): boolean =>
  node?.type === AST_NODE_TYPES.ImportDeclaration && DRIZZLE_MODULES.has(node.source.value);

const isDrizzleNamespace = (
  scope: TSESLint.Scope.Scope,
  identifier: TSESTree.Identifier,
): boolean => {
  const declaration = ASTUtils.findVariable(scope, identifier)?.defs[0]?.node;
  return (
    declaration?.type === AST_NODE_TYPES.ImportNamespaceSpecifier &&
    isDrizzleImportDeclaration(declaration.parent)
  );
};

const isDrizzleMemberCall = (
  scope: TSESLint.Scope.Scope,
  callee: TSESTree.Expression,
  exportName: string,
): boolean =>
  callee.type === AST_NODE_TYPES.MemberExpression &&
  callee.object.type === AST_NODE_TYPES.Identifier &&
  readMemberPropertyName(callee) === exportName &&
  isDrizzleNamespace(scope, callee.object);

const readPropertyKey = (property: TSESTree.Property): string | null =>
  !property.computed && property.key.type === AST_NODE_TYPES.Identifier
    ? property.key.name
    : readStaticString(property.key);

const isDestructuredBuilderProperty = (
  fn: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression,
  binding: TSESTree.Node,
  exportName: string,
): boolean => {
  const property = binding.parent;
  return (
    property?.type === AST_NODE_TYPES.Property &&
    property.value === binding &&
    property.parent.type === AST_NODE_TYPES.ObjectPattern &&
    property.parent === fn.params[0] &&
    readPropertyKey(property) === exportName
  );
};

const isPgTableBuilderParam = (
  sourceCode: Readonly<TSESLint.SourceCode>,
  definition: TSESLint.Scope.Definition,
  exportName: string | null,
): boolean => {
  const fn = definition.node;
  if (
    fn.type !== AST_NODE_TYPES.ArrowFunctionExpression &&
    fn.type !== AST_NODE_TYPES.FunctionExpression
  ) {
    return false;
  }
  const bindsBuilder =
    exportName === null
      ? fn.params[0] === definition.name
      : isDestructuredBuilderProperty(fn, definition.name, exportName);
  const call = fn.parent;
  return (
    bindsBuilder &&
    call.type === AST_NODE_TYPES.CallExpression &&
    call.arguments.some((argument) => argument === fn) &&
    isPgTableCallee(sourceCode, call)
  );
};

const resolvesToDrizzleExport = (
  sourceCode: Readonly<TSESLint.SourceCode>,
  scope: TSESLint.Scope.Scope,
  identifier: TSESTree.Identifier,
  exportName: string,
  depth: number,
): boolean => {
  const variable = ASTUtils.findVariable(scope, identifier);
  const definition = variable?.defs[0];
  if (!variable || !definition) {
    return identifier.name === exportName;
  }
  const declaration = definition.node;
  if (declaration.type === AST_NODE_TYPES.ImportSpecifier) {
    return (
      isDrizzleImportDeclaration(declaration.parent) &&
      readImportedName(declaration) === exportName
    );
  }
  if (
    declaration.type === AST_NODE_TYPES.VariableDeclarator &&
    declaration.init?.type === AST_NODE_TYPES.Identifier &&
    depth < MAX_ALIAS_DEPTH
  ) {
    return resolvesToDrizzleExport(
      sourceCode,
      variable.scope,
      declaration.init,
      exportName,
      depth + 1,
    );
  }
  return isPgTableBuilderParam(sourceCode, definition, exportName);
};

const isPgTableCallee = (
  sourceCode: Readonly<TSESLint.SourceCode>,
  call: TSESTree.CallExpression,
): boolean => {
  const scope = sourceCode.getScope(call);
  return call.callee.type === AST_NODE_TYPES.Identifier
    ? resolvesToDrizzleExport(sourceCode, scope, call.callee, 'pgTable', 0)
    : isDrizzleMemberCall(scope, call.callee, 'pgTable');
};

const isColumnBuilderParam = (
  sourceCode: Readonly<TSESLint.SourceCode>,
  scope: TSESLint.Scope.Scope,
  identifier: TSESTree.Identifier,
): boolean => {
  const definition = ASTUtils.findVariable(scope, identifier)?.defs[0];
  return definition !== undefined && isPgTableBuilderParam(sourceCode, definition, null);
};

const isDrizzleTimestampCall = (
  sourceCode: Readonly<TSESLint.SourceCode>,
  node: TSESTree.CallExpression,
): boolean => {
  const scope = sourceCode.getScope(node);
  const { callee } = node;
  if (callee.type === AST_NODE_TYPES.Identifier) {
    return resolvesToDrizzleExport(sourceCode, scope, callee, 'timestamp', 0);
  }
  if (
    callee.type !== AST_NODE_TYPES.MemberExpression ||
    callee.object.type !== AST_NODE_TYPES.Identifier ||
    readMemberPropertyName(callee) !== 'timestamp'
  ) {
    return false;
  }
  return (
    isDrizzleNamespace(scope, callee.object) ||
    isColumnBuilderParam(sourceCode, scope, callee.object)
  );
};

const selectOptionsArg = (
  args: readonly TSESTree.CallExpressionArgument[],
): TSESTree.CallExpressionArgument | undefined => {
  const first = args[0];
  return first?.type === AST_NODE_TYPES.ObjectExpression ? first : args[1];
};

const isTimezoneEnabled = (options: TSESTree.ObjectExpression): boolean =>
  options.properties.reduce<boolean>((enabled, property) => {
    if (property.type === AST_NODE_TYPES.SpreadElement) {
      return false;
    }
    const key = readPropertyKey(property);
    if (key === null) {
      return property.computed ? false : enabled;
    }
    if (key !== 'withTimezone') {
      return enabled;
    }
    return property.value.type === AST_NODE_TYPES.Literal && property.value.value === true;
  }, false);

export const noNaiveTimestampRule = createRule({
  name: 'no-naive-timestamp',
  meta: {
    type: 'problem',
    docs: {
      description: 'Require { withTimezone: true } on Drizzle PostgreSQL timestamp() columns',
    },
    schema: [],
    messages: {
      requireTimezone:
        "Drizzle の timestamp() には timestamp('issued_at', { withTimezone: true }) のように { withTimezone: true } を必ず指定してください（UTC 保存規約）。共通監査カラム（created_at / updated_at / deleted_at）は @keel/runtime の keelBaseColumns() を使用してください。",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        if (!isDrizzleTimestampCall(context.sourceCode, node)) {
          return;
        }
        const optionsArg = selectOptionsArg(node.arguments);
        if (optionsArg?.type !== AST_NODE_TYPES.ObjectExpression || !isTimezoneEnabled(optionsArg)) {
          context.report({ node, messageId: 'requireTimezone' });
        }
      },
    };
  },
});
