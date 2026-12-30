import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import {
  findObjectProperty,
  isTypeFile,
  normalizeFilename,
  readMemberPropertyName,
  readStaticString,
} from '../ast.ts';
import { createRule } from '../create-rule.ts';

const WEB_SOURCE_PATTERN = /(?:^|\/)apps\/web\/src\/.+\.[cm]?[jt]sx?$/;
const TEST_OR_DECL_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$|\.d\.[cm]?ts$/;
const KEEL_UI_MODULE_PATTERN = /^@keel\/ui(?:\/|$)/;
const USE_APP_MUTATION = 'useAppMutation';
const MUTATION_FN = 'mutationFn';
const REQUEST = 'request';
const IDEMPOTENCY_KEY = 'idempotencyKey';
const INDIRECT_CALL_METHODS: ReadonlySet<string> = new Set(['call', 'apply', 'bind']);
const MAX_ALIAS_DEPTH = 5;

const TYPE_CONTEXT_NODE_TYPES: ReadonlySet<AST_NODE_TYPES> = new Set([
  AST_NODE_TYPES.TSTypeAnnotation,
  AST_NODE_TYPES.TSTypeQuery,
  AST_NODE_TYPES.TSTypeReference,
  AST_NODE_TYPES.TSTypeLiteral,
  AST_NODE_TYPES.TSPropertySignature,
  AST_NODE_TYPES.TSMethodSignature,
  AST_NODE_TYPES.TSFunctionType,
  AST_NODE_TYPES.TSConstructorType,
  AST_NODE_TYPES.TSTypeParameterDeclaration,
  AST_NODE_TYPES.TSTypeParameterInstantiation,
  AST_NODE_TYPES.TSTypeAliasDeclaration,
  AST_NODE_TYPES.TSInterfaceDeclaration,
  AST_NODE_TYPES.TSQualifiedName,
]);

const isTargetWebFile = (filename: string): boolean => {
  const normalized = normalizeFilename(filename);
  return (
    WEB_SOURCE_PATTERN.test(normalized) &&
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

const unwrapParentWrappers = (node: TSESTree.Node): TSESTree.Node => {
  if (
    node.parent &&
    (node.parent.type === AST_NODE_TYPES.TSSatisfiesExpression ||
      node.parent.type === AST_NODE_TYPES.TSAsExpression ||
      node.parent.type === AST_NODE_TYPES.TSNonNullExpression ||
      node.parent.type === AST_NODE_TYPES.TSTypeAssertion) &&
    node.parent.expression === node
  ) {
    return unwrapParentWrappers(node.parent);
  }
  return node;
};

const isNodeWithin = (target: TSESTree.Node, boundary: TSESTree.Node): boolean =>
  target.range[0] >= boundary.range[0] && target.range[1] <= boundary.range[1];

const isInsideTypeContext = (node: TSESTree.Node): boolean => {
  const parent = node.parent;
  if (!parent) {
    return false;
  }
  if (TYPE_CONTEXT_NODE_TYPES.has(parent.type)) {
    return true;
  }
  if (
    (parent.type === AST_NODE_TYPES.TSAsExpression ||
      parent.type === AST_NODE_TYPES.TSSatisfiesExpression ||
      parent.type === AST_NODE_TYPES.TSTypeAssertion) &&
    parent.typeAnnotation === node
  ) {
    return true;
  }
  return isInsideTypeContext(parent);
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

const isKeelUiNamespace = (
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
        KEEL_UI_MODULE_PATTERN.test(def.parent.source.value),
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
    isKeelUiNamespace(def.node.init, variable.scope, depth + 1)
  );
};

const isUseAppMutationRef = (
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
      readMemberPropertyName(target) === USE_APP_MUTATION &&
      isKeelUiNamespace(target.object, scope, depth + 1)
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
        KEEL_UI_MODULE_PATTERN.test(def.parent.source.value) &&
        readImportedName(def.node) === USE_APP_MUTATION,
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
    return isUseAppMutationRef(def.node.init, variable.scope, depth + 1);
  }
  return (
    def.node.id.type === AST_NODE_TYPES.ObjectPattern &&
    readDestructuredKeyForBinding(def.name) === USE_APP_MUTATION &&
    isKeelUiNamespace(def.node.init, variable.scope, depth + 1)
  );
};

const isIndirectUseAppMutationCall = (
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
    isUseAppMutationRef(target.object, scope)
  );
};

const collectConstAliases = (
  rootVar: TSESLint.Scope.Variable,
  sourceCode: Readonly<TSESLint.SourceCode>,
  boundary: TSESTree.Node,
  depth = 0,
): readonly TSESLint.Scope.Variable[] => {
  if (depth >= MAX_ALIAS_DEPTH) {
    return [];
  }
  return rootVar.references.flatMap((ref) => {
    if (!ref.isRead() || !ref.isValueReference || !isNodeWithin(ref.identifier, boundary)) {
      return [];
    }
    const wrapped = unwrapParentWrappers(ref.identifier);
    const parent = wrapped.parent;
    if (
      parent?.type !== AST_NODE_TYPES.VariableDeclarator ||
      parent.id.type !== AST_NODE_TYPES.Identifier ||
      parent.parent?.type !== AST_NODE_TYPES.VariableDeclaration ||
      parent.parent.kind !== 'const' ||
      parent.init !== wrapped
    ) {
      return [];
    }
    const aliasVar = sourceCode.getDeclaredVariables(parent)[0];
    if (!aliasVar) {
      return [];
    }
    return [aliasVar, ...collectConstAliases(aliasVar, sourceCode, boundary, depth + 1)];
  });
};

const isConsoleCall = (call: TSESTree.CallExpression): boolean => {
  const callee = unwrapExpression(call.callee);
  if (callee?.type !== AST_NODE_TYPES.MemberExpression) {
    return false;
  }
  const obj = unwrapExpression(callee.object);
  return obj?.type === AST_NODE_TYPES.Identifier && obj.name === 'console';
};

const isPassedToNonConsoleCall = (node: TSESTree.Node): boolean => {
  const wrapped = unwrapParentWrappers(node);
  const parent = wrapped.parent;
  if (!parent) {
    return false;
  }
  if (parent.type === AST_NODE_TYPES.CallExpression && parent.callee !== wrapped) {
    return !isConsoleCall(parent);
  }
  if (
    parent.type === AST_NODE_TYPES.Property &&
    parent.value === wrapped &&
    parent.parent?.type === AST_NODE_TYPES.ObjectExpression
  ) {
    const key = readPropertyStaticKey(parent);
    if (key === null) {
      return false;
    }
    const effective = findObjectProperty(parent.parent, key);
    if (effective !== parent) {
      return false;
    }
    const objWrapped = unwrapParentWrappers(parent.parent);
    return (
      objWrapped.parent?.type === AST_NODE_TYPES.CallExpression &&
      objWrapped.parent.callee !== objWrapped &&
      !isConsoleCall(objWrapped.parent)
    );
  }
  return false;
};

const collectMetaKeyVars = (
  metaVars: ReadonlySet<TSESLint.Scope.Variable>,
  sourceCode: Readonly<TSESLint.SourceCode>,
  boundary: TSESTree.Node,
): {
  readonly keyVars: ReadonlySet<TSESLint.Scope.Variable>;
  readonly memberExpressions: readonly TSESTree.MemberExpression[];
} => {
  const keyVars = new Set<TSESLint.Scope.Variable>();
  const memberExpressions: TSESTree.MemberExpression[] = [];
  for (const metaVar of metaVars) {
    for (const ref of metaVar.references) {
      if (
        !ref.isRead() ||
        !ref.isValueReference ||
        !isNodeWithin(ref.identifier, boundary) ||
        isInsideTypeContext(ref.identifier)
      ) {
        continue;
      }
      const wrapped = unwrapParentWrappers(ref.identifier);
      const parent = wrapped.parent;
      if (
        parent?.type === AST_NODE_TYPES.MemberExpression &&
        parent.object === wrapped &&
        readMemberPropertyName(parent) === IDEMPOTENCY_KEY
      ) {
        memberExpressions.push(parent);
        const memberWrapped = unwrapParentWrappers(parent);
        const memberParent = memberWrapped.parent;
        if (
          memberParent?.type === AST_NODE_TYPES.VariableDeclarator &&
          memberParent.id.type === AST_NODE_TYPES.Identifier &&
          memberParent.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
          memberParent.parent.kind === 'const' &&
          memberParent.init === memberWrapped
        ) {
          const aliasVar = sourceCode.getDeclaredVariables(memberParent)[0];
          if (aliasVar) {
            keyVars.add(aliasVar);
            collectConstAliases(aliasVar, sourceCode, boundary).forEach((v) => {
              keyVars.add(v);
            });
          }
        }
        continue;
      }
      if (
        parent?.type === AST_NODE_TYPES.VariableDeclarator &&
        parent.id.type === AST_NODE_TYPES.ObjectPattern &&
        parent.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
        parent.parent.kind === 'const' &&
        parent.init === wrapped
      ) {
        for (const prop of parent.id.properties) {
          if (
            prop.type === AST_NODE_TYPES.Property &&
            readPropertyStaticKey(prop) === IDEMPOTENCY_KEY &&
            prop.value.type === AST_NODE_TYPES.Identifier
          ) {
            const targetId = prop.value;
            const aliasVar = sourceCode
              .getDeclaredVariables(parent)
              .find((variable) => variable.defs.some((def) => def.name === targetId));
            if (aliasVar) {
              keyVars.add(aliasVar);
              collectConstAliases(aliasVar, sourceCode, boundary).forEach((v) => {
                keyVars.add(v);
              });
            }
          }
        }
      }
    }
  }
  return { keyVars, memberExpressions };
};

const hasForwardedIdempotencyKey = (
  fn: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  if (fn.params.length < 2) {
    return false;
  }
  const firstParam = fn.params[0];
  const secondParam = fn.params[1];
  if (
    !firstParam ||
    !secondParam ||
    firstParam.type === AST_NODE_TYPES.RestElement ||
    secondParam.type === AST_NODE_TYPES.RestElement ||
    secondParam.type === AST_NODE_TYPES.AssignmentPattern
  ) {
    return false;
  }
  const declaredVars = sourceCode.getDeclaredVariables(fn);
  if (secondParam.type === AST_NODE_TYPES.ObjectPattern) {
    const keyProp = secondParam.properties.find(
      (prop) =>
        prop.type === AST_NODE_TYPES.Property &&
        prop.kind === 'init' &&
        !prop.method &&
        readPropertyStaticKey(prop) === IDEMPOTENCY_KEY,
    );
    if (
      keyProp?.type !== AST_NODE_TYPES.Property ||
      keyProp.value.type !== AST_NODE_TYPES.Identifier
    ) {
      return false;
    }
    const targetId = keyProp.value;
    const keyVar = declaredVars.find((variable) =>
      variable.defs.some((def) => def.name === targetId),
    );
    if (!keyVar) {
      return false;
    }
    const allKeyVars = new Set<TSESLint.Scope.Variable>([
      keyVar,
      ...collectConstAliases(keyVar, sourceCode, fn.body),
    ]);
    return [...allKeyVars].some((variable) =>
      variable.references.some(
        (ref) =>
          ref.isRead() &&
          ref.isValueReference &&
          isNodeWithin(ref.identifier, fn.body) &&
          !isInsideTypeContext(ref.identifier) &&
          isPassedToNonConsoleCall(ref.identifier),
      ),
    );
  }
  if (secondParam.type === AST_NODE_TYPES.Identifier) {
    const metaVar = declaredVars.find((variable) =>
      variable.defs.some((def) => def.name === secondParam),
    );
    if (!metaVar) {
      return false;
    }
    const metaVars = new Set<TSESLint.Scope.Variable>([
      metaVar,
      ...collectConstAliases(metaVar, sourceCode, fn.body),
    ]);
    const { keyVars, memberExpressions } = collectMetaKeyVars(metaVars, sourceCode, fn.body);
    if (memberExpressions.some((expr) => isPassedToNonConsoleCall(expr))) {
      return true;
    }
    return [...keyVars].some((variable) =>
      variable.references.some(
        (ref) =>
          ref.isRead() &&
          ref.isValueReference &&
          isNodeWithin(ref.identifier, fn.body) &&
          !isInsideTypeContext(ref.identifier) &&
          isPassedToNonConsoleCall(ref.identifier),
      ),
    );
  }
  return false;
};

export const requireIdempotencyKeyInAppMutationRule = createRule<
  [],
  'missingIdempotencyKeyInAppMutation'
>({
  name: 'require-idempotency-key-in-app-mutation',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require useAppMutation() calls in apps/web/src that use mutationFn to accept { idempotencyKey } (or meta) as the 2nd mutationFn parameter and forward it to a call inside mutationFn',
    },
    schema: [],
    messages: {
      missingIdempotencyKeyInAppMutation:
        '更新は useAppMutation の request に API 関数を渡してください（冪等キーは @keel/ui が付けます）。mutationFn を使う場合は第 2 引数 { idempotencyKey } を受け取り、features/*/api.ts の書き込み関数へそのまま渡してください。第 2 引数を省略したり独自にキーを生成すると、リトライ時の同一キー再利用と resetIdempotencyKey() が機能しません。',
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
        if (isIndirectUseAppMutationCall(node.callee, scope)) {
          context.report({ node, messageId: 'missingIdempotencyKeyInAppMutation' });
          return;
        }
        if (!isUseAppMutationRef(node.callee, scope)) {
          return;
        }
        const optionsArg = unwrapExpression(node.arguments[0]);
        if (optionsArg?.type !== AST_NODE_TYPES.ObjectExpression) {
          context.report({
            node: node.arguments[0] ?? node,
            messageId: 'missingIdempotencyKeyInAppMutation',
          });
          return;
        }
        const mutationFnProp = findObjectProperty(optionsArg, MUTATION_FN);
        if (!mutationFnProp && findObjectProperty(optionsArg, REQUEST)) {
          return;
        }
        const mutationFnNode = unwrapExpression(mutationFnProp?.value);
        if (
          !mutationFnProp ||
          mutationFnProp.kind !== 'init' ||
          mutationFnProp.method ||
          (mutationFnNode?.type !== AST_NODE_TYPES.ArrowFunctionExpression &&
            mutationFnNode?.type !== AST_NODE_TYPES.FunctionExpression)
        ) {
          context.report({
            node: mutationFnProp ?? optionsArg,
            messageId: 'missingIdempotencyKeyInAppMutation',
          });
          return;
        }
        if (!hasForwardedIdempotencyKey(mutationFnNode, sourceCode)) {
          context.report({
            node: mutationFnNode,
            messageId: 'missingIdempotencyKeyInAppMutation',
          });
        }
      },
    };
  },
});
