import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { isTypeFile, normalizeFilename, readMemberPropertyName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';

const USECASE_TARGET_PATTERN =
  /(?:^|\/)apps\/api\/src\/usecase\/(?:interactors|services)\/.+\.[cm]?[jt]sx?$/;
const TEST_OR_DECL_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$|\.d\.[cm]?ts$/;
const QA_SEGMENT_PATTERN = /(?:^|\/)__qa\//;
const TX_METHODS: ReadonlySet<string> = new Set(['readOnlyTransaction', 'readWriteTransaction']);
const NEVERTHROW_MODULE = 'neverthrow';
const COMBINE_METHODS: ReadonlySet<string> = new Set(['combine', 'combineWithAllErrors']);
const PROMISE_PARALLEL_METHODS: ReadonlySet<string> = new Set(['all', 'allSettled']);
const GLOBAL_OBJECTS: ReadonlySet<string> = new Set(['globalThis', 'global', 'window', 'self']);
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

const isTargetUsecaseFile = (filename: string): boolean => {
  const normalized = normalizeFilename(filename);
  return (
    !isTypeFile(normalized) &&
    !TEST_OR_DECL_FILE_PATTERN.test(normalized) &&
    !QA_SEGMENT_PATTERN.test(normalized) &&
    USECASE_TARGET_PATTERN.test(normalized)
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

const isTxMethodRef = (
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
    const propName = readMemberPropertyName(target);
    return propName !== null && TX_METHODS.has(propName);
  }
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = ASTUtils.findVariable(scope, target);
  const def = variable?.defs.length === 1 ? variable.defs[0] : undefined;
  if (variable && def) {
    const destructuredKey = readDestructuredKeyForBinding(def.name);
    if (destructuredKey !== null) {
      return TX_METHODS.has(destructuredKey);
    }
    if (
      def.node.type === AST_NODE_TYPES.VariableDeclarator &&
      def.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
      def.parent.kind === 'const' &&
      def.node.id.type === AST_NODE_TYPES.Identifier
    ) {
      return isTxMethodRef(def.node.init, variable.scope, depth + 1);
    }
  }
  return TX_METHODS.has(target.name);
};

const readTxCallbackArgIndex = (
  call: TSESTree.CallExpression,
  scope: TSESLint.Scope.Scope,
): number | null => {
  if (isTxMethodRef(call.callee, scope)) {
    return 1;
  }
  const callee = unwrapExpression(call.callee);
  if (callee?.type === AST_NODE_TYPES.MemberExpression) {
    const methodName = readMemberPropertyName(callee);
    if (methodName === 'call' && isTxMethodRef(callee.object, scope)) {
      return 2;
    }
  }
  return null;
};

const findEnclosingArgumentCall = (
  node: TSESTree.Node,
): { readonly call: TSESTree.CallExpression; readonly argIndex: number } | null => {
  const parent = node.parent;
  if (!parent) {
    return null;
  }
  if (parent.type === AST_NODE_TYPES.CallExpression) {
    const argIndex = parent.arguments.findIndex((arg) => arg === node);
    return parent.callee === node || argIndex === -1 ? null : { call: parent, argIndex };
  }
  if (
    ((parent.type === AST_NODE_TYPES.TSSatisfiesExpression ||
      parent.type === AST_NODE_TYPES.TSAsExpression ||
      parent.type === AST_NODE_TYPES.TSNonNullExpression ||
      parent.type === AST_NODE_TYPES.TSTypeAssertion) &&
      parent.expression === node) ||
    (parent.type === AST_NODE_TYPES.ConditionalExpression &&
      (parent.consequent === node || parent.alternate === node))
  ) {
    return findEnclosingArgumentCall(parent);
  }
  return null;
};

const readConstDeclaratorForFunction = (
  node:
    | TSESTree.FunctionDeclaration
    | TSESTree.FunctionExpression
    | TSESTree.ArrowFunctionExpression,
): TSESTree.VariableDeclarator | null => {
  const parent = node.parent;
  if (
    parent?.type === AST_NODE_TYPES.VariableDeclarator &&
    parent.id.type === AST_NODE_TYPES.Identifier &&
    parent.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
    parent.parent.kind === 'const'
  ) {
    return parent;
  }
  if (
    (parent?.type === AST_NODE_TYPES.TSSatisfiesExpression ||
      parent?.type === AST_NODE_TYPES.TSAsExpression) &&
    parent.expression === node &&
    parent.parent?.type === AST_NODE_TYPES.VariableDeclarator &&
    parent.parent.id.type === AST_NODE_TYPES.Identifier &&
    parent.parent.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
    parent.parent.parent.kind === 'const'
  ) {
    return parent.parent;
  }
  return null;
};

const readDeclaredFunctionVar = (
  node:
    | TSESTree.FunctionDeclaration
    | TSESTree.FunctionExpression
    | TSESTree.ArrowFunctionExpression,
  sourceCode: Readonly<TSESLint.SourceCode>,
): TSESLint.Scope.Variable | null => {
  if (node.type === AST_NODE_TYPES.FunctionDeclaration && node.id !== null) {
    return sourceCode.getDeclaredVariables(node)[0] ?? null;
  }
  const declarator = readConstDeclaratorForFunction(node);
  return declarator === null ? null : (sourceCode.getDeclaredVariables(declarator)[0] ?? null);
};

const isRefInTx = (
  identifier: TSESTree.Identifier | TSESTree.JSXIdentifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
  visitedVars: Set<TSESLint.Scope.Variable>,
): boolean => {
  const directArg = findEnclosingArgumentCall(identifier);
  if (directArg !== null) {
    const cbIndex = readTxCallbackArgIndex(directArg.call, sourceCode.getScope(directArg.call));
    if (cbIndex !== null && directArg.argIndex === cbIndex) {
      return true;
    }
  }
  const isInvoked =
    directArg !== null ||
    (identifier.parent?.type === AST_NODE_TYPES.CallExpression &&
      identifier.parent.callee === identifier);
  if (!isInvoked) {
    return false;
  }
  let current: TSESTree.Node | undefined = identifier.parent;
  while (current) {
    if (
      current.type === AST_NODE_TYPES.ArrowFunctionExpression ||
      current.type === AST_NODE_TYPES.FunctionExpression ||
      current.type === AST_NODE_TYPES.FunctionDeclaration
    ) {
      if (current.type !== AST_NODE_TYPES.FunctionDeclaration) {
        const arg = findEnclosingArgumentCall(current);
        if (arg !== null) {
          const cbIndex = readTxCallbackArgIndex(arg.call, sourceCode.getScope(arg.call));
          if (cbIndex !== null && arg.argIndex === cbIndex) {
            return true;
          }
        }
      }
      const fnVar = readDeclaredFunctionVar(current, sourceCode);
      if (fnVar !== null && !visitedVars.has(fnVar)) {
        const nextVisited = new Set(visitedVars);
        nextVisited.add(fnVar);
        const refs = fnVar.references.filter(
          (ref) => ref.isRead() && ref.isValueReference && !isInsideTypeContext(ref.identifier),
        );
        if (refs.some((ref) => isRefInTx(ref.identifier, sourceCode, nextVisited))) {
          return true;
        }
      }
    }
    current = current.parent;
  }
  return false;
};

const isFunctionInTx = (
  node:
    | TSESTree.FunctionDeclaration
    | TSESTree.FunctionExpression
    | TSESTree.ArrowFunctionExpression,
  enclosingFrames: readonly { readonly inTx: boolean }[],
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const directArg = findEnclosingArgumentCall(node);
  if (directArg !== null) {
    const cbIndex = readTxCallbackArgIndex(directArg.call, sourceCode.getScope(directArg.call));
    return cbIndex !== null && directArg.argIndex === cbIndex;
  }
  if (enclosingFrames.some((frame) => frame.inTx)) {
    return true;
  }
  const declaredVar = readDeclaredFunctionVar(node, sourceCode);
  if (!declaredVar) {
    return false;
  }
  const readRefs = declaredVar.references.filter(
    (ref) => ref.isRead() && ref.isValueReference && !isInsideTypeContext(ref.identifier),
  );
  return readRefs.some((ref) => isRefInTx(ref.identifier, sourceCode, new Set([declaredVar])));
};

const isNeverthrowNamespace = (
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
        def.parent.source.value === NEVERTHROW_MODULE,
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
    isNeverthrowNamespace(def.node.init, variable.scope, depth + 1)
  );
};

const isResultAsyncOwner = (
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
      readMemberPropertyName(target) === 'ResultAsync' &&
      isNeverthrowNamespace(target.object, scope, depth + 1)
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
        def.parent.source.value === NEVERTHROW_MODULE &&
        readImportedName(def.node) === 'ResultAsync',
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
    return isResultAsyncOwner(def.node.init, variable.scope, depth + 1);
  }
  return (
    def.node.id.type === AST_NODE_TYPES.ObjectPattern &&
    readDestructuredKeyForBinding(def.name) === 'ResultAsync' &&
    isNeverthrowNamespace(def.node.init, variable.scope, depth + 1)
  );
};

const isGlobalObject = (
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
  const defs = variable?.defs ?? [];
  if (defs.length === 0) {
    return GLOBAL_OBJECTS.has(target.name);
  }
  return (
    variable !== null &&
    defs.some(
      (def) =>
        def.node.type === AST_NODE_TYPES.VariableDeclarator &&
        def.node.id.type === AST_NODE_TYPES.Identifier &&
        def.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
        def.parent.kind === 'const' &&
        isGlobalObject(def.node.init, variable.scope, depth + 1),
    )
  );
};

const isPromiseOwner = (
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
      readMemberPropertyName(target) === 'Promise' &&
      isGlobalObject(target.object, scope, depth + 1)
    );
  }
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = ASTUtils.findVariable(scope, target);
  const defs = variable?.defs ?? [];
  if (defs.length === 0) {
    return target.name === 'Promise';
  }
  return (
    variable !== null &&
    defs.some((def) => {
      if (
        def.node.type !== AST_NODE_TYPES.VariableDeclarator ||
        def.parent?.type !== AST_NODE_TYPES.VariableDeclaration ||
        def.parent.kind !== 'const' ||
        def.node.init === null
      ) {
        return false;
      }
      if (def.node.id.type === AST_NODE_TYPES.Identifier) {
        return isPromiseOwner(def.node.init, variable.scope, depth + 1);
      }
      return (
        def.node.id.type === AST_NODE_TYPES.ObjectPattern &&
        readDestructuredKeyForBinding(def.name) === 'Promise' &&
        isGlobalObject(def.node.init, variable.scope, depth + 1)
      );
    })
  );
};

const isParallelQueryRef = (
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
  if (depth > 0 && target.type === AST_NODE_TYPES.CallExpression) {
    const callee = unwrapExpression(target.callee);
    if (
      callee?.type === AST_NODE_TYPES.MemberExpression &&
      readMemberPropertyName(callee) === 'bind'
    ) {
      return isParallelQueryRef(callee.object, scope, depth + 1);
    }
    return false;
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    const methodName = readMemberPropertyName(target);
    if (methodName === null) {
      return false;
    }
    return (
      (COMBINE_METHODS.has(methodName) && isResultAsyncOwner(target.object, scope, depth + 1)) ||
      (PROMISE_PARALLEL_METHODS.has(methodName) && isPromiseOwner(target.object, scope, depth + 1))
    );
  }
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = ASTUtils.findVariable(scope, target);
  const def = variable?.defs.length === 1 ? variable.defs[0] : undefined;
  if (
    !variable ||
    !def ||
    def.node.type !== AST_NODE_TYPES.VariableDeclarator ||
    def.parent?.type !== AST_NODE_TYPES.VariableDeclaration ||
    def.parent.kind !== 'const' ||
    def.node.init === null
  ) {
    return false;
  }
  if (def.node.id.type === AST_NODE_TYPES.Identifier) {
    return isParallelQueryRef(def.node.init, variable.scope, depth + 1);
  }
  if (def.node.id.type === AST_NODE_TYPES.ObjectPattern) {
    const key = readDestructuredKeyForBinding(def.name);
    if (key === null) {
      return false;
    }
    return (
      (COMBINE_METHODS.has(key) && isResultAsyncOwner(def.node.init, variable.scope, depth + 1)) ||
      (PROMISE_PARALLEL_METHODS.has(key) &&
        isPromiseOwner(def.node.init, variable.scope, depth + 1))
    );
  }
  return false;
};

const isParallelQueryCall = (
  call: TSESTree.CallExpression,
  scope: TSESLint.Scope.Scope,
): boolean => {
  if (isParallelQueryRef(call.callee, scope)) {
    return true;
  }
  const callee = unwrapExpression(call.callee);
  if (callee?.type !== AST_NODE_TYPES.MemberExpression) {
    return false;
  }
  const methodName = readMemberPropertyName(callee);
  return (
    methodName !== null &&
    INDIRECT_CALL_METHODS.has(methodName) &&
    isParallelQueryRef(callee.object, scope)
  );
};

export const noParallelQueriesInTransactionRule = createRule<[], 'parallelQueriesInTransaction'>({
  name: 'no-parallel-queries-in-transaction',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow ResultAsync.combine, ResultAsync.combineWithAllErrors, Promise.all, and Promise.allSettled inside readOnlyTransaction or readWriteTransaction callbacks',
    },
    schema: [],
    messages: {
      parallelQueriesInTransaction:
        'readOnlyTransaction / readWriteTransaction 内で ResultAsync.combine / ResultAsync.combineWithAllErrors / Promise.all / Promise.allSettled を使うと単一トランザクション接続上でクエリが並行実行され、異常時のロールバック競合や 25P02 エラーの原因になります。.andThen(...) で直列に連結してください。',
    },
  },
  defaultOptions: [],
  create(context) {
    if (!isTargetUsecaseFile(context.filename)) {
      return {};
    }
    const { sourceCode } = context;
    const frames: { readonly inTx: boolean }[] = [];

    const enterFunction = (
      node:
        | TSESTree.FunctionDeclaration
        | TSESTree.FunctionExpression
        | TSESTree.ArrowFunctionExpression,
    ): void => {
      frames.push({ inTx: isFunctionInTx(node, frames, sourceCode) });
    };

    const exitFunction = (): void => {
      frames.pop();
    };

    return {
      FunctionDeclaration: enterFunction,
      'FunctionDeclaration:exit': exitFunction,
      FunctionExpression: enterFunction,
      'FunctionExpression:exit': exitFunction,
      ArrowFunctionExpression: enterFunction,
      'ArrowFunctionExpression:exit': exitFunction,
      CallExpression(node) {
        if (!frames.some((frame) => frame.inTx)) {
          return;
        }
        if (isParallelQueryCall(node, sourceCode.getScope(node))) {
          context.report({ node, messageId: 'parallelQueriesInTransaction' });
        }
      },
    };
  },
});
