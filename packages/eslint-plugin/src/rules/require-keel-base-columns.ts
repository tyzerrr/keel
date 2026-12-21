import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readMemberPropertyName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';

const SCHEMA_FILE_PATTERN = /(?:^|\/)db\/schema\.[cm]?ts$/;

const PG_CORE_MODULE = 'drizzle-orm/pg-core';

const PG_CORE_SUBPATH_PREFIX = 'drizzle-orm/pg-core/';

const KEEL_MODULES: ReadonlySet<string> = new Set(['@keel/runtime', '@keel/runtime/table']);

const KEEL_BASE_COLUMNS = 'keelBaseColumns';

const BASE_COLUMN_NAMES: ReadonlySet<string> = new Set([
  'id',
  'tenantId',
  'version',
  'createdAt',
  'updatedAt',
  'deletedAt',
]);

const INDIRECT_CALL_METHODS: ReadonlySet<string> = new Set(['call', 'apply', 'bind']);

const MAX_ALIAS_DEPTH = 8;

const TABLE_EXAMPLE =
  "import { keelBaseColumns } from '@keel/runtime/table'; export const invoices = pgTable('invoices', { ...keelBaseColumns(), title: text('title').notNull() });";

const isPgCoreModule = (source: string | null): boolean =>
  source === PG_CORE_MODULE || (source?.startsWith(PG_CORE_SUBPATH_PREFIX) ?? false);

const unwrapExpression = (node: TSESTree.Node): TSESTree.Node => {
  if (
    node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
    node.type === AST_NODE_TYPES.TSAsExpression ||
    node.type === AST_NODE_TYPES.TSNonNullExpression ||
    node.type === AST_NODE_TYPES.ChainExpression
  ) {
    return unwrapExpression(node.expression);
  }
  if (node.type !== AST_NODE_TYPES.SequenceExpression) {
    return node;
  }
  const last = node.expressions.at(-1);
  return last ? unwrapExpression(last) : node;
};

const readImportedName = (specifier: TSESTree.ImportSpecifier): string =>
  specifier.imported.type === AST_NODE_TYPES.Identifier
    ? specifier.imported.name
    : specifier.imported.value;

const readPropertyKey = (property: TSESTree.Property): string | null =>
  !property.computed && property.key.type === AST_NODE_TYPES.Identifier
    ? property.key.name
    : readStaticString(property.key);

const someAliasedInit = (
  scope: TSESLint.Scope.Scope,
  expression: TSESTree.Node,
  predicate: (aliasScope: TSESLint.Scope.Scope, init: TSESTree.Expression) => boolean,
): boolean => {
  if (expression.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = ASTUtils.findVariable(scope, expression);
  const declaration = variable?.defs[0]?.node;
  return (
    variable !== null &&
    declaration?.type === AST_NODE_TYPES.VariableDeclarator &&
    declaration.id.type === AST_NODE_TYPES.Identifier &&
    declaration.init !== null &&
    predicate(variable.scope, declaration.init)
  );
};

const isPgCoreNamespace = (
  scope: TSESLint.Scope.Scope,
  node: TSESTree.Node,
  depth: number,
): boolean => {
  const expression = unwrapExpression(node);
  if (expression.type === AST_NODE_TYPES.AwaitExpression) {
    return (
      expression.argument.type === AST_NODE_TYPES.ImportExpression &&
      isPgCoreModule(readStaticString(expression.argument.source))
    );
  }
  if (expression.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const declaration = ASTUtils.findVariable(scope, expression)?.defs[0]?.node;
  if (declaration?.type === AST_NODE_TYPES.ImportNamespaceSpecifier) {
    return isPgCoreModule(declaration.parent.source.value);
  }
  return (
    depth < MAX_ALIAS_DEPTH &&
    someAliasedInit(scope, expression, (aliasScope, init) =>
      isPgCoreNamespace(aliasScope, init, depth + 1),
    )
  );
};

const readDestructuredExportName = (
  scope: TSESLint.Scope.Scope,
  declaration: TSESTree.VariableDeclarator,
  binding: TSESTree.Node,
): string | null => {
  const property = binding.parent;
  if (
    declaration.init === null ||
    property?.type !== AST_NODE_TYPES.Property ||
    property.value !== binding ||
    property.parent !== declaration.id
  ) {
    return null;
  }
  return isPgCoreNamespace(scope, declaration.init, 0) ? readPropertyKey(property) : null;
};

const readPgCoreExportName = (
  scope: TSESLint.Scope.Scope,
  node: TSESTree.Node,
  depth: number,
): string | null => {
  const expression = unwrapExpression(node);
  if (expression.type === AST_NODE_TYPES.MemberExpression) {
    return isPgCoreNamespace(scope, expression.object, 0)
      ? readMemberPropertyName(expression)
      : null;
  }
  if (expression.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  const variable = ASTUtils.findVariable(scope, expression);
  const definition = variable?.defs[0];
  if (!variable || !definition) {
    return expression.name;
  }
  const declaration = definition.node;
  if (declaration.type === AST_NODE_TYPES.ImportSpecifier) {
    return isPgCoreModule(declaration.parent.source?.value ?? null)
      ? readImportedName(declaration)
      : null;
  }
  if (
    declaration.type !== AST_NODE_TYPES.VariableDeclarator ||
    declaration.init === null ||
    depth >= MAX_ALIAS_DEPTH
  ) {
    return null;
  }
  return declaration.id.type === AST_NODE_TYPES.Identifier
    ? readPgCoreExportName(variable.scope, declaration.init, depth + 1)
    : readDestructuredExportName(variable.scope, declaration, definition.name);
};

const isPgSchemaInstance = (
  scope: TSESLint.Scope.Scope,
  node: TSESTree.Node,
  depth: number,
): boolean => {
  const expression = unwrapExpression(node);
  if (expression.type === AST_NODE_TYPES.CallExpression) {
    return readPgCoreExportName(scope, expression.callee, 0) === 'pgSchema';
  }
  return (
    depth < MAX_ALIAS_DEPTH &&
    someAliasedInit(scope, expression, (aliasScope, init) =>
      isPgSchemaInstance(aliasScope, init, depth + 1),
    )
  );
};

const isTableFactory = (
  scope: TSESLint.Scope.Scope,
  node: TSESTree.Node,
  depth: number,
): boolean => {
  const expression = unwrapExpression(node);
  if (readPgCoreExportName(scope, expression, 0) === 'pgTable') {
    return true;
  }
  if (expression.type === AST_NODE_TYPES.CallExpression) {
    return readPgCoreExportName(scope, expression.callee, 0) === 'pgTableCreator';
  }
  if (expression.type === AST_NODE_TYPES.MemberExpression) {
    return (
      readMemberPropertyName(expression) === 'table' &&
      isPgSchemaInstance(scope, expression.object, 0)
    );
  }
  return (
    depth < MAX_ALIAS_DEPTH &&
    someAliasedInit(scope, expression, (aliasScope, init) =>
      isTableFactory(aliasScope, init, depth + 1),
    )
  );
};

const isIndirectTableFactoryCall = (scope: TSESLint.Scope.Scope, callee: TSESTree.Node): boolean =>
  callee.type === AST_NODE_TYPES.MemberExpression &&
  INDIRECT_CALL_METHODS.has(readMemberPropertyName(callee) ?? '') &&
  isTableFactory(scope, callee.object, 0);

const readReturnedExpression = (
  fn: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression,
): TSESTree.Node | null => {
  if (fn.body.type !== AST_NODE_TYPES.BlockStatement) {
    return fn.body;
  }
  const [statement, ...rest] = fn.body.body;
  return rest.length === 0 && statement?.type === AST_NODE_TYPES.ReturnStatement
    ? statement.argument
    : null;
};

const findColumnsObject = (node: TSESTree.Node | undefined): TSESTree.ObjectExpression | null => {
  if (!node) {
    return null;
  }
  const expression = unwrapExpression(node);
  if (expression.type === AST_NODE_TYPES.ObjectExpression) {
    return expression;
  }
  if (
    expression.type !== AST_NODE_TYPES.ArrowFunctionExpression &&
    expression.type !== AST_NODE_TYPES.FunctionExpression
  ) {
    return null;
  }
  const returned = readReturnedExpression(expression);
  const columns = returned ? unwrapExpression(returned) : null;
  return columns?.type === AST_NODE_TYPES.ObjectExpression ? columns : null;
};

const isKeelModule = (source: string | undefined): boolean =>
  source !== undefined && KEEL_MODULES.has(source);

const isKeelBaseColumnsCall = (scope: TSESLint.Scope.Scope, node: TSESTree.Node): boolean => {
  const expression = unwrapExpression(node);
  if (expression.type !== AST_NODE_TYPES.CallExpression) {
    return false;
  }
  const callee = unwrapExpression(expression.callee);
  if (callee.type === AST_NODE_TYPES.Identifier) {
    const declaration = ASTUtils.findVariable(scope, callee)?.defs[0]?.node;
    return (
      declaration?.type === AST_NODE_TYPES.ImportSpecifier &&
      isKeelModule(declaration.parent.source?.value) &&
      readImportedName(declaration) === KEEL_BASE_COLUMNS
    );
  }
  if (
    callee.type !== AST_NODE_TYPES.MemberExpression ||
    callee.object.type !== AST_NODE_TYPES.Identifier ||
    readMemberPropertyName(callee) !== KEEL_BASE_COLUMNS
  ) {
    return false;
  }
  const declaration = ASTUtils.findVariable(scope, callee.object)?.defs[0]?.node;
  return (
    declaration?.type === AST_NODE_TYPES.ImportNamespaceSpecifier &&
    isKeelModule(declaration.parent.source.value)
  );
};

const isBaseColumnsSpread = (
  sourceCode: Readonly<TSESLint.SourceCode>,
  property: TSESTree.ObjectLiteralElement,
): boolean => {
  if (property.type !== AST_NODE_TYPES.SpreadElement) {
    return false;
  }
  const scope = sourceCode.getScope(property);
  const argument = unwrapExpression(property.argument);
  if (isKeelBaseColumnsCall(scope, argument)) {
    return true;
  }
  if (argument.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = ASTUtils.findVariable(scope, argument);
  const declaration = variable?.defs[0]?.node;
  return (
    variable !== null &&
    declaration?.type === AST_NODE_TYPES.VariableDeclarator &&
    declaration.id.type === AST_NODE_TYPES.Identifier &&
    declaration.parent.kind === 'const' &&
    declaration.init !== null &&
    isKeelBaseColumnsCall(variable.scope, declaration.init)
  );
};

export const requireKeelBaseColumnsRule = createRule({
  name: 'require-keel-base-columns',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require Drizzle tables in db/schema.ts to spread keelBaseColumns() from @keel/runtime',
    },
    schema: [],
    messages: {
      missingBaseColumns: `db/schema.ts のテーブル定義には keel の基底カラム (id / tenantId / version / createdAt / updatedAt / deletedAt) が必須です。手書きすると createScopedRepo のテナント分離・楽観ロック・論理削除が効かなくなるため、pgTable を直接呼び出し、第 2 引数のオブジェクトリテラルへ ...keelBaseColumns() を展開してください (カラム定義を変数で渡す・条件付きで展開する・.call / .apply / .bind で呼ぶ書き方は不可。@keel/runtime からの import も可)。例: ${TABLE_EXAMPLE}`,
      overriddenBaseColumn: `基底カラム {{name}} を ...keelBaseColumns() の後ろで上書きしないでください。上書きすると型と制約が keel の規約 (テナント分離・楽観ロック・論理削除) から外れます。{{name}} の定義を削除して ...keelBaseColumns() が提供するカラムをそのまま使い、業務固有の値は別名のカラムとして追加してください。例: ${TABLE_EXAMPLE}`,
    },
  },
  create(context) {
    if (!SCHEMA_FILE_PATTERN.test(normalizeFilename(context.filename))) {
      return {};
    }
    const { sourceCode } = context;

    const checkColumns = (call: TSESTree.CallExpression): void => {
      const columns = findColumnsObject(call.arguments[1]);
      const baseIndex =
        columns?.properties.findLastIndex((property) =>
          isBaseColumnsSpread(sourceCode, property),
        ) ?? -1;
      if (!columns || baseIndex === -1) {
        context.report({ node: call.arguments[1] ?? call, messageId: 'missingBaseColumns' });
        return;
      }
      columns.properties.slice(baseIndex + 1).forEach((property) => {
        const name = property.type === AST_NODE_TYPES.Property ? readPropertyKey(property) : null;
        if (name !== null && BASE_COLUMN_NAMES.has(name)) {
          context.report({ node: property, messageId: 'overriddenBaseColumn', data: { name } });
        }
      });
    };

    return {
      CallExpression(node) {
        const scope = sourceCode.getScope(node);
        const callee = unwrapExpression(node.callee);
        if (isIndirectTableFactoryCall(scope, callee)) {
          context.report({ node, messageId: 'missingBaseColumns' });
          return;
        }
        if (isTableFactory(scope, callee, 0)) {
          checkColumns(node);
        }
      },
    };
  },
});
