import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import {
  findObjectProperty,
  isTypeFile,
  normalizeFilename,
  readMemberPropertyName,
  readStaticString,
} from '../ast.ts';
import { createRule } from '../create-rule.ts';

const API_SOURCE_PATTERN = /(?:^|\/)apps\/api\/src\/.+\.[cm]?[jt]sx?$/;
const TEST_OR_DECL_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$|\.d\.[cm]?ts$/;
const QA_SEGMENT_PATTERN = /(?:^|\/)__qa\//;
const KEEL_HTTP_MODULES: ReadonlySet<string> = new Set(['@keel/runtime/http', '@keel/runtime']);
const CREATE_KEEL_APP = 'createKeelApp';
const IDEMPOTENCY_STORE = 'idempotencyStore';
const INDIRECT_CALL_METHODS: ReadonlySet<string> = new Set(['call', 'apply', 'bind']);
const MAX_ALIAS_DEPTH = 5;

const isTargetApiFile = (filename: string): boolean => {
  const normalized = normalizeFilename(filename);
  return (
    API_SOURCE_PATTERN.test(normalized) &&
    !isTypeFile(normalized) &&
    !TEST_OR_DECL_FILE_PATTERN.test(normalized) &&
    !QA_SEGMENT_PATTERN.test(normalized)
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

const isKeelHttpNamespace = (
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
        KEEL_HTTP_MODULES.has(def.parent.source.value),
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
    isKeelHttpNamespace(def.node.init, variable.scope, depth + 1)
  );
};

const isCreateKeelAppRef = (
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
      readMemberPropertyName(target) === CREATE_KEEL_APP &&
      isKeelHttpNamespace(target.object, scope, depth + 1)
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
        KEEL_HTTP_MODULES.has(def.parent.source.value) &&
        readImportedName(def.node) === CREATE_KEEL_APP,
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
    return isCreateKeelAppRef(def.node.init, variable.scope, depth + 1);
  }
  return (
    def.node.id.type === AST_NODE_TYPES.ObjectPattern &&
    readDestructuredKeyForBinding(def.name) === CREATE_KEEL_APP &&
    isKeelHttpNamespace(def.node.init, variable.scope, depth + 1)
  );
};

const isIndirectCreateKeelAppCall = (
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
    isCreateKeelAppRef(target.object, scope)
  );
};

const isMissingOrNullishValue = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
): boolean => {
  const target = unwrapExpression(node);
  if (!target) {
    return true;
  }
  if (target.type === AST_NODE_TYPES.Literal && target.value === null) {
    return true;
  }
  if (target.type === AST_NODE_TYPES.UnaryExpression && target.operator === 'void') {
    return true;
  }
  if (target.type === AST_NODE_TYPES.Identifier && target.name === 'undefined') {
    const variable = ASTUtils.findVariable(scope, target);
    return !variable || variable.defs.length === 0;
  }
  return false;
};

export const requireIdempotencyStoreInAppRule = createRule<[], 'missingIdempotencyStore'>({
  name: 'require-idempotency-store-in-app',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require createKeelApp() calls in apps/api/src (excluding __qa/) to explicitly provide a non-nullish idempotencyStore property',
    },
    schema: [],
    messages: {
      missingIdempotencyStore:
        'createKeelApp の呼び出しで idempotencyStore を省略すると書き込み系 API がすべて 503 UNAVAILABLE で fail-closed します。idempotencyStore: container.idempotencyStore（未接続シェルでは createUnavailableIdempotencyStore()）を明示的に渡してください。',
    },
  },
  defaultOptions: [],
  create(context) {
    if (!isTargetApiFile(context.filename)) {
      return {};
    }
    const { sourceCode } = context;

    return {
      CallExpression(node) {
        const scope = sourceCode.getScope(node);
        if (isIndirectCreateKeelAppCall(node.callee, scope)) {
          context.report({ node, messageId: 'missingIdempotencyStore' });
          return;
        }
        if (!isCreateKeelAppRef(node.callee, scope)) {
          return;
        }
        const optionsArg = unwrapExpression(node.arguments[0]);
        if (optionsArg?.type !== AST_NODE_TYPES.ObjectExpression) {
          context.report({ node: node.arguments[0] ?? node, messageId: 'missingIdempotencyStore' });
          return;
        }
        const storeProp = findObjectProperty(optionsArg, IDEMPOTENCY_STORE);
        if (!storeProp || storeProp.kind !== 'init' || storeProp.method) {
          context.report({ node: optionsArg, messageId: 'missingIdempotencyStore' });
          return;
        }
        if (isMissingOrNullishValue(storeProp.value, scope)) {
          context.report({ node: storeProp, messageId: 'missingIdempotencyStore' });
        }
      },
    };
  },
});
