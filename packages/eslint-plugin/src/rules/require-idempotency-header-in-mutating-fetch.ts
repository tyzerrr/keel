import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { isTypeFile, normalizeFilename, readMemberPropertyName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';

const WEB_SOURCE_PATTERN = /(?:^|\/)apps\/web\/src\/.+\.[cm]?[jt]sx?$/;
const TEST_OR_DECL_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$|\.d\.[cm]?ts$/;
const API_CLIENT_FILE_PATTERN = /(?:^|\/)apps\/web\/src\/shared\/api-client\.[cm]?[jt]sx?$/;
const API_CLIENT_MODULE_PATTERN = /(?:^|\/)api-client(?:\.[cm]?[jt]sx?)?$/;
const IDEMPOTENCY_MODULES: ReadonlySet<string> = new Set([
  '@keel/runtime/idempotency',
  '@keel/runtime',
]);
const API_FETCH = 'apiFetch';
const IDEMPOTENCY_KEY_HEADER = 'IDEMPOTENCY_KEY_HEADER';
const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD']);
const INDIRECT_CALL_METHODS: ReadonlySet<string> = new Set(['call', 'apply', 'bind']);
const MAX_ALIAS_DEPTH = 5;

const isTargetWebFile = (filename: string): boolean => {
  const normalized = normalizeFilename(filename);
  return (
    WEB_SOURCE_PATTERN.test(normalized) &&
    !API_CLIENT_FILE_PATTERN.test(normalized) &&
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

const readPropertyStaticKey = (property: TSESTree.Property): string | null => {
  if (property.computed) {
    return readStaticString(property.key);
  }
  if (property.key.type === AST_NODE_TYPES.Identifier) {
    return property.key.name;
  }
  if (property.key.type === AST_NODE_TYPES.Literal) {
    return String(property.key.value);
  }
  return null;
};

const readDestructuredKeyForBinding = (binding: TSESTree.Node): string | null => {
  const parent =
    binding.parent?.type === AST_NODE_TYPES.AssignmentPattern && binding.parent.left === binding
      ? binding.parent.parent
      : binding.parent;
  if (
    parent?.type === AST_NODE_TYPES.Property &&
    parent.parent?.type === AST_NODE_TYPES.ObjectPattern
  ) {
    return readPropertyStaticKey(parent);
  }
  return null;
};

const isModuleNamespace = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  matchesModule: (source: string) => boolean,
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
        matchesModule(def.parent.source.value),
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
    isModuleNamespace(def.node.init, variable.scope, matchesModule, depth + 1)
  );
};

const isModuleExportRef = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  exportName: string,
  matchesModule: (source: string) => boolean,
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
      readMemberPropertyName(target) === exportName &&
      isModuleNamespace(target.object, scope, matchesModule, depth + 1)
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
        matchesModule(def.parent.source.value) &&
        readImportedName(def.node) === exportName,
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
    return isModuleExportRef(def.node.init, variable.scope, exportName, matchesModule, depth + 1);
  }
  return (
    def.node.id.type === AST_NODE_TYPES.ObjectPattern &&
    readDestructuredKeyForBinding(def.name) === exportName &&
    isModuleNamespace(def.node.init, variable.scope, matchesModule, depth + 1)
  );
};

const isApiClientModule = (source: string): boolean => API_CLIENT_MODULE_PATTERN.test(source);
const isIdempotencyModule = (source: string): boolean => IDEMPOTENCY_MODULES.has(source);

const isIndirectApiFetchCall = (callee: TSESTree.Node, scope: TSESLint.Scope.Scope): boolean => {
  const target = unwrapExpression(callee);
  if (target?.type !== AST_NODE_TYPES.MemberExpression) {
    return false;
  }
  const methodName = readMemberPropertyName(target);
  return (
    methodName !== null &&
    INDIRECT_CALL_METHODS.has(methodName) &&
    isModuleExportRef(target.object, scope, API_FETCH, isApiClientModule)
  );
};

const isUndefinedNode = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
): boolean => {
  const target = unwrapExpression(node);
  if (!target) {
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

const isInvalidHeaderValue = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): boolean => {
  if (depth > MAX_ALIAS_DEPTH) {
    return false;
  }
  const target = unwrapExpression(node);
  if (!target) {
    return true;
  }
  if (isUndefinedNode(target, scope)) {
    return true;
  }
  if (target.type === AST_NODE_TYPES.Identifier) {
    const variable = ASTUtils.findVariable(scope, target);
    if (variable && variable.defs.length === 1) {
      const [def] = variable.defs;
      if (
        def?.node.type === AST_NODE_TYPES.VariableDeclarator &&
        def.node.id.type === AST_NODE_TYPES.Identifier &&
        def.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
        def.parent.kind === 'const' &&
        def.node.init !== null
      ) {
        return isInvalidHeaderValue(def.node.init, variable.scope, depth + 1);
      }
    }
    return false;
  }
  return (
    target.type === AST_NODE_TYPES.Literal ||
    target.type === AST_NODE_TYPES.TemplateLiteral ||
    target.type === AST_NODE_TYPES.ObjectExpression ||
    target.type === AST_NODE_TYPES.ArrayExpression ||
    target.type === AST_NODE_TYPES.ArrowFunctionExpression ||
    target.type === AST_NODE_TYPES.FunctionExpression
  );
};

const readStaticInitProperties = (
  obj: TSESTree.ObjectExpression,
): ReadonlyMap<string, TSESTree.Property> | null => {
  const props = new Map<string, TSESTree.Property>();
  for (const property of obj.properties) {
    if (property.type !== AST_NODE_TYPES.Property) {
      return null;
    }
    const key = readPropertyStaticKey(property);
    if (key === null) {
      return null;
    }
    props.set(key, property);
  }
  return props;
};

const hasValidIdempotencyHeader = (
  headersObj: TSESTree.ObjectExpression,
  scope: TSESLint.Scope.Scope,
): boolean => {
  for (const property of headersObj.properties.toReversed()) {
    if (property.type !== AST_NODE_TYPES.Property || property.kind !== 'init' || property.method) {
      return false;
    }
    const staticKey = readPropertyStaticKey(property);
    if (staticKey !== null) {
      if (staticKey.toLowerCase() === 'idempotency-key') {
        return !isInvalidHeaderValue(property.value, scope);
      }
      continue;
    }
    if (
      property.computed &&
      isModuleExportRef(property.key, scope, IDEMPOTENCY_KEY_HEADER, isIdempotencyModule)
    ) {
      return !isInvalidHeaderValue(property.value, scope);
    }
    return false;
  }
  return false;
};

export const requireIdempotencyHeaderInMutatingFetchRule = createRule<
  [],
  'missingIdempotencyHeader'
>({
  name: 'require-idempotency-header-in-mutating-fetch',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require mutating apiFetch() calls in apps/web/src to pass a dynamic Idempotency-Key header in a static headers object literal',
    },
    schema: [],
    messages: {
      missingIdempotencyHeader:
        '書き込み系 apiFetch 呼び出し（POST / PUT / PATCH / DELETE）には Idempotency-Key ヘッダが必須です。引数で IdempotencyKey（@keel/runtime/idempotency）を受け取り、静的なオブジェクトリテラルで headers: { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey } を指定してください。',
    },
  },
  defaultOptions: [],
  create(context) {
    if (!isTargetWebFile(context.filename)) {
      return {};
    }
    const { sourceCode } = context;

    return {
      CallExpression(node) {
        const scope = sourceCode.getScope(node);
        if (isIndirectApiFetchCall(node.callee, scope)) {
          context.report({ node, messageId: 'missingIdempotencyHeader' });
          return;
        }
        if (!isModuleExportRef(node.callee, scope, API_FETCH, isApiClientModule)) {
          return;
        }
        if (node.arguments.some((arg) => arg.type === AST_NODE_TYPES.SpreadElement)) {
          context.report({ node, messageId: 'missingIdempotencyHeader' });
          return;
        }
        if (node.arguments.length <= 2 || isUndefinedNode(node.arguments[2], scope)) {
          return;
        }
        const initArg = unwrapExpression(node.arguments[2]);
        if (initArg?.type !== AST_NODE_TYPES.ObjectExpression) {
          context.report({
            node: node.arguments[2] ?? node,
            messageId: 'missingIdempotencyHeader',
          });
          return;
        }
        const props = readStaticInitProperties(initArg);
        if (props === null) {
          context.report({ node: initArg, messageId: 'missingIdempotencyHeader' });
          return;
        }
        const methodProp = props.get('method');
        if (!methodProp) {
          return;
        }
        const methodStr = readStaticString(unwrapExpression(methodProp.value));
        if (methodStr === null) {
          context.report({ node: methodProp, messageId: 'missingIdempotencyHeader' });
          return;
        }
        if (SAFE_METHODS.has(methodStr.toUpperCase())) {
          return;
        }
        const headersProp = props.get('headers');
        const headersObj = unwrapExpression(headersProp?.value);
        if (
          headersObj?.type !== AST_NODE_TYPES.ObjectExpression ||
          !hasValidIdempotencyHeader(headersObj, scope)
        ) {
          context.report({
            node: headersProp ?? initArg,
            messageId: 'missingIdempotencyHeader',
          });
        }
      },
    };
  },
});
