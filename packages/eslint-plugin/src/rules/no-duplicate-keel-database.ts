import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { isTypeFile, normalizeFilename, readMemberPropertyName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';

const DI_TARGET_PATTERN = /(?:^|\/)apps\/api\/src\/adapter\/di\/.+\.[cm]?[jt]sx?$/;
const TEST_OR_DECL_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$|\.d\.[cm]?ts$/;
const RUNTIME_SOURCE_PATTERN = /^@keel\/runtime(?:\/|$)/;
const CREATE_KEEL_DATABASE = 'createKeelDatabase';
const INDIRECT_CALL_METHODS: ReadonlySet<string> = new Set(['call', 'apply', 'bind']);
const MAX_ALIAS_DEPTH = 5;

const isTargetDiFile = (filename: string): boolean => {
  const normalized = normalizeFilename(filename);
  return (
    DI_TARGET_PATTERN.test(normalized) &&
    !isTypeFile(normalized) &&
    !TEST_OR_DECL_FILE_PATTERN.test(normalized)
  );
};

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
  return node;
};

const readImportedName = (specifier: TSESTree.ImportSpecifier): string =>
  specifier.imported.type === AST_NODE_TYPES.Identifier
    ? specifier.imported.name
    : specifier.imported.value;

const readPropertyKeyName = (property: TSESTree.Property): string | null =>
  !property.computed && property.key.type === AST_NODE_TYPES.Identifier
    ? property.key.name
    : readStaticString(property.key);

const readDestructuredKeyForBinding = (binding: TSESTree.Node): string | null => {
  const parent =
    binding.parent?.type === AST_NODE_TYPES.AssignmentPattern && binding.parent.left === binding
      ? binding.parent.parent
      : binding.parent;
  if (
    parent?.type === AST_NODE_TYPES.Property &&
    parent.parent?.type === AST_NODE_TYPES.ObjectPattern
  ) {
    return readPropertyKeyName(parent);
  }
  return null;
};

const readDestructuredPath = (
  pattern: TSESTree.ObjectPattern,
  binding: TSESTree.Node,
): readonly string[] | null => {
  const segments: string[] = [];
  let current: TSESTree.Node = binding;
  while (current !== pattern) {
    const parent: TSESTree.Node | undefined = current.parent;
    if (!parent) {
      return null;
    }
    if (parent.type === AST_NODE_TYPES.AssignmentPattern && parent.left === current) {
      current = parent;
      continue;
    }
    if (
      parent.type === AST_NODE_TYPES.Property &&
      parent.value === current &&
      parent.parent?.type === AST_NODE_TYPES.ObjectPattern
    ) {
      const keyName = readPropertyKeyName(parent);
      if (keyName === null) {
        return null;
      }
      segments.unshift(keyName);
      current = parent.parent;
      continue;
    }
    return null;
  }
  return segments;
};

const isRuntimeNamespace = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): boolean => {
  if (depth > MAX_ALIAS_DEPTH) {
    return false;
  }
  const target = unwrapExpression(node);
  if (target?.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = ASTUtils.findVariable(scope, target);
  if (!variable || variable.defs.length === 0) {
    return false;
  }
  if (
    variable.defs.some(
      (def) =>
        def.node.type === AST_NODE_TYPES.ImportNamespaceSpecifier &&
        def.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
        def.parent.importKind !== 'type' &&
        RUNTIME_SOURCE_PATTERN.test(def.parent.source.value),
    )
  ) {
    return true;
  }
  const [def] = variable.defs;
  return (
    def?.node.type === AST_NODE_TYPES.VariableDeclarator &&
    def.node.id.type === AST_NODE_TYPES.Identifier &&
    def.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
    def.parent.kind === 'const' &&
    isRuntimeNamespace(def.node.init, variable.scope, depth + 1)
  );
};

const isCreateKeelDatabaseRef = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): boolean => {
  if (depth > MAX_ALIAS_DEPTH) {
    return false;
  }
  const target = unwrapExpression(node);
  if (!target) {
    return false;
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    return (
      readMemberPropertyName(target) === CREATE_KEEL_DATABASE &&
      isRuntimeNamespace(target.object, scope, depth + 1)
    );
  }
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = ASTUtils.findVariable(scope, target);
  if (!variable || variable.defs.length === 0) {
    return false;
  }
  if (
    variable.defs.some(
      (def) =>
        def.node.type === AST_NODE_TYPES.ImportSpecifier &&
        def.node.importKind !== 'type' &&
        def.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
        def.parent.importKind !== 'type' &&
        RUNTIME_SOURCE_PATTERN.test(def.parent.source.value) &&
        readImportedName(def.node) === CREATE_KEEL_DATABASE,
    )
  ) {
    return true;
  }
  const [def] = variable.defs;
  if (
    def?.node.type !== AST_NODE_TYPES.VariableDeclarator ||
    def.parent?.type !== AST_NODE_TYPES.VariableDeclaration ||
    def.parent.kind !== 'const' ||
    def.node.init === null
  ) {
    return false;
  }
  if (def.node.id.type === AST_NODE_TYPES.Identifier) {
    return isCreateKeelDatabaseRef(def.node.init, variable.scope, depth + 1);
  }
  return (
    def.node.id.type === AST_NODE_TYPES.ObjectPattern &&
    readDestructuredKeyForBinding(def.name) === CREATE_KEEL_DATABASE &&
    isRuntimeNamespace(def.node.init, variable.scope, depth + 1)
  );
};

const isIndirectCreateKeelDatabaseCall = (
  callee: TSESTree.Node,
  scope: TSESLint.Scope.Scope,
): boolean => {
  const target = unwrapExpression(callee);
  if (target?.type !== AST_NODE_TYPES.MemberExpression) {
    return false;
  }
  const methodName = readMemberPropertyName(target);
  return (
    methodName !== null &&
    INDIRECT_CALL_METHODS.has(methodName) &&
    isCreateKeelDatabaseRef(target.object, scope)
  );
};

const resolveCanonicalConnection = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): { readonly rootVar: TSESLint.Scope.Variable; readonly path: readonly string[] } | null => {
  if (depth > MAX_ALIAS_DEPTH) {
    return null;
  }
  const target = unwrapExpression(node);
  if (!target) {
    return null;
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    const propName = readMemberPropertyName(target);
    if (propName === null) {
      return null;
    }
    const base = resolveCanonicalConnection(target.object, scope, depth + 1);
    return base === null ? null : { rootVar: base.rootVar, path: [...base.path, propName] };
  }
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  const variable = ASTUtils.findVariable(scope, target);
  if (!variable) {
    return null;
  }
  const def = variable.defs.length === 1 ? variable.defs[0] : undefined;
  if (
    def?.node.type === AST_NODE_TYPES.VariableDeclarator &&
    def.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
    def.parent.kind === 'const' &&
    def.node.init !== null
  ) {
    if (def.node.id.type === AST_NODE_TYPES.Identifier) {
      const aliased = resolveCanonicalConnection(def.node.init, variable.scope, depth + 1);
      if (aliased !== null) {
        return aliased;
      }
    } else if (def.node.id.type === AST_NODE_TYPES.ObjectPattern) {
      const subPath = readDestructuredPath(def.node.id, def.name);
      if (subPath !== null && subPath.length > 0) {
        const aliased = resolveCanonicalConnection(def.node.init, variable.scope, depth + 1);
        if (aliased !== null) {
          return { rootVar: aliased.rootVar, path: [...aliased.path, ...subPath] };
        }
      }
    }
  }
  return { rootVar: variable, path: [] };
};

const findTopLevelOwner = (node: TSESTree.Node): TSESTree.Node => {
  let current: TSESTree.Node = node;
  let owner: TSESTree.Node | null = null;
  while (current.parent) {
    if (
      current.type === AST_NODE_TYPES.FunctionDeclaration ||
      current.type === AST_NODE_TYPES.FunctionExpression ||
      current.type === AST_NODE_TYPES.ArrowFunctionExpression
    ) {
      owner = current;
    }
    current = current.parent;
  }
  return owner ?? current;
};

export const noDuplicateKeelDatabaseRule = createRule<[], 'duplicateKeelDatabase'>({
  name: 'no-duplicate-keel-database',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow calling createKeelDatabase() multiple times on the same DB connection inside apps/api/src/adapter/di/',
    },
    schema: [],
    messages: {
      duplicateKeelDatabase:
        'createKeelDatabase() は同じ DB 接続に対してコンテナ内で 1 回だけ呼び出し、生成した同一の db インスタンスを AppContainer.db と各リポジトリの両方へ渡してください。別インスタンスを生成するとトランザクションコンテキストが解決できず実行時に失敗します。',
    },
  },
  defaultOptions: [],
  create(context) {
    if (!isTargetDiFile(context.filename)) {
      return {};
    }
    const { sourceCode } = context;
    const seenByVar = new Map<TSESLint.Scope.Variable, Set<string>>();
    const seenByExpr = new Map<TSESTree.Node, Set<string>>();

    return {
      CallExpression(node) {
        const scope = sourceCode.getScope(node);
        if (isIndirectCreateKeelDatabaseCall(node.callee, scope)) {
          context.report({ node, messageId: 'duplicateKeelDatabase' });
          return;
        }
        if (!isCreateKeelDatabaseRef(node.callee, scope)) {
          return;
        }
        const connArg = node.arguments[0];
        if (!connArg) {
          return;
        }
        const canonical = resolveCanonicalConnection(connArg, scope);
        if (canonical !== null) {
          const pathKey = JSON.stringify(canonical.path);
          const existing = seenByVar.get(canonical.rootVar);
          if (existing?.has(pathKey)) {
            context.report({ node, messageId: 'duplicateKeelDatabase' });
            return;
          }
          if (existing) {
            existing.add(pathKey);
          } else {
            seenByVar.set(canonical.rootVar, new Set([pathKey]));
          }
          return;
        }
        const owner = findTopLevelOwner(node);
        const normalizedText = sourceCode.getText(connArg).replace(/\s+/g, '');
        const existingExprs = seenByExpr.get(owner);
        if (existingExprs?.has(normalizedText)) {
          context.report({ node, messageId: 'duplicateKeelDatabase' });
          return;
        }
        if (existingExprs) {
          existingExprs.add(normalizedText);
        } else {
          seenByExpr.set(owner, new Set([normalizedText]));
        }
      },
    };
  },
});
