import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readMemberPropertyName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';

const SCHEMA_FILE_PATTERN = /(?:^|\/)db\/schema\.[cm]?ts$/;
const PG_CORE_MODULE = 'drizzle-orm/pg-core';
const PG_CORE_SUBPATH_PREFIX = 'drizzle-orm/pg-core/';
const DRIZZLE_MODULE = 'drizzle-orm';
const DRIZZLE_SUBPATH_PREFIX = 'drizzle-orm/';
const KEEL_MODULES: ReadonlySet<string> = new Set(['@keel/runtime', '@keel/runtime/table']);
const KEEL_IDEMPOTENCY_COLUMNS = 'keelIdempotencyColumns';
const REQUIRED_INDEX_COLUMNS: readonly string[] = [
  'tenantId',
  'idempotencyScope',
  'idempotencyKey',
];
const INDIRECT_CALL_METHODS: ReadonlySet<string> = new Set(['call', 'apply', 'bind']);
const MAX_ALIAS_DEPTH = 8;

const isPgCoreModule = (source: string | null): boolean =>
  source === PG_CORE_MODULE || (source?.startsWith(PG_CORE_SUBPATH_PREFIX) ?? false);

const isDrizzleModule = (source: string | null): boolean =>
  source === DRIZZLE_MODULE ||
  ((source?.startsWith(DRIZZLE_SUBPATH_PREFIX) ?? false) && !isPgCoreModule(source));

const isKeelModule = (source: string | null): boolean =>
  source !== null && KEEL_MODULES.has(source);

const unwrapExpression = (node: TSESTree.Node | null | undefined): TSESTree.Node | null => {
  if (!node) {
    return null;
  }
  if (
    node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
    node.type === AST_NODE_TYPES.TSAsExpression ||
    node.type === AST_NODE_TYPES.TSNonNullExpression ||
    node.type === AST_NODE_TYPES.TSTypeAssertion ||
    node.type === AST_NODE_TYPES.ChainExpression
  ) {
    return unwrapExpression(node.expression);
  }
  if (node.type === AST_NODE_TYPES.SequenceExpression) {
    const last = node.expressions.at(-1);
    return last ? unwrapExpression(last) : node;
  }
  return node;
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
  node: TSESTree.Node | null | undefined,
  predicate: (aliasScope: TSESLint.Scope.Scope, init: TSESTree.Expression) => boolean,
): boolean => {
  const target = unwrapExpression(node);
  if (target?.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = ASTUtils.findVariable(scope, target);
  const declaration = variable?.defs[0]?.node;
  return (
    variable !== null &&
    declaration?.type === AST_NODE_TYPES.VariableDeclarator &&
    declaration.id.type === AST_NODE_TYPES.Identifier &&
    declaration.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
    declaration.parent.kind === 'const' &&
    declaration.init !== null &&
    predicate(variable.scope, declaration.init)
  );
};

const isModuleNamespace = (
  scope: TSESLint.Scope.Scope,
  node: TSESTree.Node | null | undefined,
  matchesModule: (source: string | null) => boolean,
  depth: number,
): boolean => {
  const expression = unwrapExpression(node);
  if (expression?.type === AST_NODE_TYPES.AwaitExpression) {
    return (
      expression.argument.type === AST_NODE_TYPES.ImportExpression &&
      matchesModule(readStaticString(expression.argument.source))
    );
  }
  if (expression?.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const declaration = ASTUtils.findVariable(scope, expression)?.defs[0]?.node;
  if (declaration?.type === AST_NODE_TYPES.ImportNamespaceSpecifier) {
    return matchesModule(declaration.parent.source.value);
  }
  return (
    depth < MAX_ALIAS_DEPTH &&
    someAliasedInit(scope, expression, (aliasScope, init) =>
      isModuleNamespace(aliasScope, init, matchesModule, depth + 1),
    )
  );
};

const readDestructuredExportName = (
  scope: TSESLint.Scope.Scope,
  declaration: TSESTree.VariableDeclarator,
  binding: TSESTree.Node,
  matchesModule: (source: string | null) => boolean,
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
  return isModuleNamespace(scope, declaration.init, matchesModule, 0)
    ? readPropertyKey(property)
    : null;
};

const readModuleExportName = (
  scope: TSESLint.Scope.Scope,
  node: TSESTree.Node | null | undefined,
  matchesModule: (source: string | null) => boolean,
  depth: number,
): string | null => {
  const expression = unwrapExpression(node);
  if (!expression) {
    return null;
  }
  if (expression.type === AST_NODE_TYPES.MemberExpression) {
    return isModuleNamespace(scope, expression.object, matchesModule, 0)
      ? readMemberPropertyName(expression)
      : null;
  }
  if (expression.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  const variable = ASTUtils.findVariable(scope, expression);
  const definition = variable?.defs[0];
  if (!variable || !definition) {
    return null;
  }
  const declaration = definition.node;
  if (declaration.type === AST_NODE_TYPES.ImportSpecifier) {
    return declaration.importKind !== 'type' &&
      declaration.parent.type === AST_NODE_TYPES.ImportDeclaration &&
      declaration.parent.importKind !== 'type' &&
      matchesModule(declaration.parent.source.value)
      ? readImportedName(declaration)
      : null;
  }
  if (
    declaration.type !== AST_NODE_TYPES.VariableDeclarator ||
    declaration.init === null ||
    declaration.parent?.type !== AST_NODE_TYPES.VariableDeclaration ||
    declaration.parent.kind !== 'const' ||
    depth >= MAX_ALIAS_DEPTH
  ) {
    return null;
  }
  return declaration.id.type === AST_NODE_TYPES.Identifier
    ? readModuleExportName(variable.scope, declaration.init, matchesModule, depth + 1)
    : readDestructuredExportName(variable.scope, declaration, definition.name, matchesModule);
};

const isPgSchemaInstance = (
  scope: TSESLint.Scope.Scope,
  node: TSESTree.Node | null | undefined,
  depth: number,
): boolean => {
  const expression = unwrapExpression(node);
  if (expression?.type === AST_NODE_TYPES.CallExpression) {
    return readModuleExportName(scope, expression.callee, isPgCoreModule, 0) === 'pgSchema';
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
  node: TSESTree.Node | null | undefined,
  depth: number,
): boolean => {
  const expression = unwrapExpression(node);
  if (!expression) {
    return false;
  }
  if (readModuleExportName(scope, expression, isPgCoreModule, 0) === 'pgTable') {
    return true;
  }
  if (expression.type === AST_NODE_TYPES.CallExpression) {
    return readModuleExportName(scope, expression.callee, isPgCoreModule, 0) === 'pgTableCreator';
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

const isIdempotencyColumnsRef = (
  scope: TSESLint.Scope.Scope,
  node: TSESTree.Node | null | undefined,
): boolean => readModuleExportName(scope, node, isKeelModule, 0) === KEEL_IDEMPOTENCY_COLUMNS;

const isIndirectIdempotencyColumnsCall = (
  scope: TSESLint.Scope.Scope,
  callee: TSESTree.Node | null | undefined,
): boolean => {
  const target = unwrapExpression(callee);
  return (
    target?.type === AST_NODE_TYPES.MemberExpression &&
    INDIRECT_CALL_METHODS.has(readMemberPropertyName(target) ?? '') &&
    isIdempotencyColumnsRef(scope, target.object)
  );
};

const readUnconditionalReturn = (
  fn: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression,
): TSESTree.Node | null => {
  if (fn.body.type !== AST_NODE_TYPES.BlockStatement) {
    return fn.body;
  }
  const statements = fn.body.body;
  const lastStatement = statements.at(-1);
  if (lastStatement?.type !== AST_NODE_TYPES.ReturnStatement) {
    return null;
  }
  const hasOnlyDeclarationsBeforeReturn = statements
    .slice(0, -1)
    .every((statement) => statement.type === AST_NODE_TYPES.VariableDeclaration);
  return hasOnlyDeclarationsBeforeReturn ? lastStatement.argument : null;
};

const findColumnsObject = (node: TSESTree.Node | undefined): TSESTree.ObjectExpression | null => {
  if (!node) {
    return null;
  }
  const expression = unwrapExpression(node);
  if (expression?.type === AST_NODE_TYPES.ObjectExpression) {
    return expression;
  }
  if (
    expression?.type !== AST_NODE_TYPES.ArrowFunctionExpression &&
    expression?.type !== AST_NODE_TYPES.FunctionExpression
  ) {
    return null;
  }
  const returned = readUnconditionalReturn(expression);
  const columns = returned ? unwrapExpression(returned) : null;
  return columns?.type === AST_NODE_TYPES.ObjectExpression ? columns : null;
};

const collectSpreadIdempotencyCalls = (
  scope: TSESLint.Scope.Scope,
  node: TSESTree.Node | null | undefined,
  depth: number,
  collected: Set<TSESTree.CallExpression>,
): boolean => {
  if (depth > MAX_ALIAS_DEPTH) {
    return false;
  }
  const expression = unwrapExpression(node);
  if (!expression) {
    return false;
  }
  if (expression.type === AST_NODE_TYPES.CallExpression) {
    if (isIdempotencyColumnsRef(scope, expression.callee)) {
      collected.add(expression);
      return true;
    }
    return false;
  }
  if (expression.type === AST_NODE_TYPES.ObjectExpression) {
    return expression.properties.reduce(
      (found, prop) =>
        prop.type === AST_NODE_TYPES.SpreadElement &&
        collectSpreadIdempotencyCalls(scope, prop.argument, depth + 1, collected)
          ? true
          : found,
      false,
    );
  }
  return someAliasedInit(scope, expression, (aliasScope, init) =>
    collectSpreadIdempotencyCalls(aliasScope, init, depth + 1, collected),
  );
};

const readDestructuredKeyForBinding = (
  binding: TSESTree.Node,
  objectPattern: TSESTree.ObjectPattern,
): string | null => {
  const parent =
    binding.parent?.type === AST_NODE_TYPES.AssignmentPattern && binding.parent.left === binding
      ? binding.parent.parent
      : binding.parent;
  if (parent?.type === AST_NODE_TYPES.Property && parent.parent === objectPattern) {
    return readPropertyKey(parent);
  }
  return null;
};

const readColumnRefName = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  paramInfo:
    | { readonly kind: 'identifier'; readonly tableParamVar: TSESLint.Scope.Variable }
    | {
        readonly kind: 'destructured';
        readonly destructuredCols: ReadonlyMap<TSESLint.Scope.Variable, string>;
      },
  depth = 0,
): string | null => {
  if (depth > MAX_ALIAS_DEPTH) {
    return null;
  }
  const target = unwrapExpression(node);
  if (!target) {
    return null;
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    if (paramInfo.kind !== 'identifier') {
      return null;
    }
    const propName = readMemberPropertyName(target);
    if (propName === null) {
      return null;
    }
    const obj = unwrapExpression(target.object);
    if (obj?.type !== AST_NODE_TYPES.Identifier) {
      return null;
    }
    const objVar = ASTUtils.findVariable(scope, obj);
    if (objVar !== null && objVar === paramInfo.tableParamVar) {
      return propName;
    }
    if (
      objVar !== null &&
      someAliasedInit(scope, obj, (aliasScope, init) => {
        const initTarget = unwrapExpression(init);
        return (
          initTarget?.type === AST_NODE_TYPES.Identifier &&
          ASTUtils.findVariable(aliasScope, initTarget) === paramInfo.tableParamVar
        );
      })
    ) {
      return propName;
    }
    return null;
  }
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  const variable = ASTUtils.findVariable(scope, target);
  if (!variable) {
    return null;
  }
  if (paramInfo.kind === 'destructured') {
    const mappedCol = paramInfo.destructuredCols.get(variable);
    if (mappedCol !== undefined) {
      return mappedCol;
    }
  }
  const def = variable.defs.length === 1 ? variable.defs[0] : undefined;
  if (
    def?.node.type === AST_NODE_TYPES.VariableDeclarator &&
    def.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
    def.parent.kind === 'const'
  ) {
    if (def.node.id.type === AST_NODE_TYPES.Identifier) {
      return readColumnRefName(def.node.init, variable.scope, paramInfo, depth + 1);
    }
    if (paramInfo.kind === 'identifier' && def.node.id.type === AST_NODE_TYPES.ObjectPattern) {
      const key = readDestructuredKeyForBinding(def.name, def.node.id);
      if (key !== null) {
        const initTarget = unwrapExpression(def.node.init);
        if (
          initTarget?.type === AST_NODE_TYPES.Identifier &&
          ASTUtils.findVariable(variable.scope, initTarget) === paramInfo.tableParamVar
        ) {
          return key;
        }
      }
    }
  }
  return null;
};

const readExtraConfigParam = (
  fn: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression,
  sourceCode: Readonly<TSESLint.SourceCode>,
):
  | { readonly kind: 'identifier'; readonly tableParamVar: TSESLint.Scope.Variable }
  | {
      readonly kind: 'destructured';
      readonly destructuredCols: ReadonlyMap<TSESLint.Scope.Variable, string>;
    }
  | null => {
  const firstParam = fn.params[0];
  if (!firstParam) {
    return null;
  }
  const target =
    firstParam.type === AST_NODE_TYPES.AssignmentPattern ? firstParam.left : firstParam;
  const declaredVars = sourceCode.getDeclaredVariables(fn);
  if (target.type === AST_NODE_TYPES.Identifier) {
    const tableParamVar =
      declaredVars.find((variable) => variable.defs.some((def) => def.name === target)) ?? null;
    return tableParamVar === null ? null : { kind: 'identifier', tableParamVar };
  }
  if (target.type === AST_NODE_TYPES.ObjectPattern) {
    const destructuredCols = new Map<TSESLint.Scope.Variable, string>();
    for (const variable of declaredVars) {
      const def = variable.defs[0];
      if (!def) {
        continue;
      }
      const key = readDestructuredKeyForBinding(def.name, target);
      if (key !== null) {
        destructuredCols.set(variable, key);
      }
    }
    return { kind: 'destructured', destructuredCols };
  }
  return null;
};

const isValidIdempotencyUniqueIndex = (
  element: TSESTree.Expression | TSESTree.SpreadElement | null,
  paramInfo:
    | { readonly kind: 'identifier'; readonly tableParamVar: TSESLint.Scope.Variable }
    | {
        readonly kind: 'destructured';
        readonly destructuredCols: ReadonlyMap<TSESLint.Scope.Variable, string>;
      },
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const whereCall = unwrapExpression(element);
  if (
    whereCall?.type !== AST_NODE_TYPES.CallExpression ||
    whereCall.arguments.length !== 1 ||
    whereCall.callee.type !== AST_NODE_TYPES.MemberExpression ||
    readMemberPropertyName(whereCall.callee) !== 'where'
  ) {
    return false;
  }
  const whereScope = sourceCode.getScope(whereCall);
  const pred = unwrapExpression(whereCall.arguments[0]);
  if (
    pred?.type !== AST_NODE_TYPES.CallExpression ||
    pred.arguments.length !== 1 ||
    readModuleExportName(whereScope, pred.callee, isDrizzleModule, 0) !== 'isNull' ||
    readColumnRefName(pred.arguments[0], whereScope, paramInfo) !== 'deletedAt'
  ) {
    return false;
  }
  const onCall = unwrapExpression(whereCall.callee.object);
  if (
    onCall?.type !== AST_NODE_TYPES.CallExpression ||
    onCall.arguments.length !== REQUIRED_INDEX_COLUMNS.length ||
    onCall.callee.type !== AST_NODE_TYPES.MemberExpression ||
    readMemberPropertyName(onCall.callee) !== 'on'
  ) {
    return false;
  }
  const onScope = sourceCode.getScope(onCall);
  const colsMatch = REQUIRED_INDEX_COLUMNS.every(
    (expectedCol, index) =>
      readColumnRefName(onCall.arguments[index], onScope, paramInfo) === expectedCol,
  );
  if (!colsMatch) {
    return false;
  }
  const indexCall = unwrapExpression(onCall.callee.object);
  if (indexCall?.type !== AST_NODE_TYPES.CallExpression) {
    return false;
  }
  return (
    readModuleExportName(sourceCode.getScope(indexCall), indexCall.callee, isPgCoreModule, 0) ===
    'uniqueIndex'
  );
};

export const requireIdempotencyUniqueIndexRule = createRule<[], 'missingIdempotencyUniqueIndex'>({
  name: 'require-idempotency-unique-index',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require pgTable definitions spreading keelIdempotencyColumns() to define the active partial uniqueIndex on (tenantId, idempotencyScope, idempotencyKey) where isNull(deletedAt)',
    },
    schema: [],
    messages: {
      missingIdempotencyUniqueIndex:
        "keelIdempotencyColumns() を展開するテーブルには createPostgresIdempotencyStore の ON CONFLICT 推論先となる部分ユニークインデックスが必須です。pgTable の第 3 引数に (t) => [uniqueIndex('<table>_active_unique_idx').on(t.tenantId, t.idempotencyScope, t.idempotencyKey).where(isNull(t.deletedAt))] を追加してください。",
    },
  },
  defaultOptions: [],
  create(context) {
    if (!SCHEMA_FILE_PATTERN.test(normalizeFilename(context.filename))) {
      return {};
    }
    const { sourceCode } = context;
    const idempotencyCalls = new Set<TSESTree.CallExpression>();
    const checkedCalls = new Set<TSESTree.CallExpression>();

    return {
      CallExpression(node) {
        const scope = sourceCode.getScope(node);
        if (isIndirectIdempotencyColumnsCall(scope, node.callee)) {
          context.report({ node, messageId: 'missingIdempotencyUniqueIndex' });
          return;
        }
        if (isIdempotencyColumnsRef(scope, node.callee)) {
          idempotencyCalls.add(node);
          return;
        }
        if (!isTableFactory(scope, node.callee, 0)) {
          return;
        }
        const columns = findColumnsObject(node.arguments[1]);
        if (!columns) {
          return;
        }
        const hasIdempotencyCols = columns.properties.reduce(
          (found, prop) =>
            prop.type === AST_NODE_TYPES.SpreadElement &&
            collectSpreadIdempotencyCalls(sourceCode.getScope(prop), prop.argument, 0, checkedCalls)
              ? true
              : found,
          false,
        );
        if (!hasIdempotencyCols) {
          return;
        }
        const extraConfig = unwrapExpression(node.arguments[2]);
        if (
          !extraConfig ||
          (extraConfig.type !== AST_NODE_TYPES.ArrowFunctionExpression &&
            extraConfig.type !== AST_NODE_TYPES.FunctionExpression)
        ) {
          context.report({
            node: node.arguments[2] ?? node,
            messageId: 'missingIdempotencyUniqueIndex',
          });
          return;
        }
        const paramInfo = readExtraConfigParam(extraConfig, sourceCode);
        const returned = readUnconditionalReturn(extraConfig);
        const arrayExpr = returned ? unwrapExpression(returned) : null;
        if (!paramInfo || arrayExpr?.type !== AST_NODE_TYPES.ArrayExpression) {
          context.report({ node: extraConfig, messageId: 'missingIdempotencyUniqueIndex' });
          return;
        }
        const hasValidIndex = arrayExpr.elements.some((element) =>
          isValidIdempotencyUniqueIndex(element, paramInfo, sourceCode),
        );
        if (!hasValidIndex) {
          context.report({ node: extraConfig, messageId: 'missingIdempotencyUniqueIndex' });
        }
      },
      'Program:exit'() {
        for (const call of idempotencyCalls) {
          if (!checkedCalls.has(call)) {
            context.report({ node: call, messageId: 'missingIdempotencyUniqueIndex' });
          }
        }
      },
    };
  },
});
