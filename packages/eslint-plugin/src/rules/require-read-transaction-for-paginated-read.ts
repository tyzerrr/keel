import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { isTypeFile, normalizeFilename, readMemberPropertyName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';

const USECASE_TARGET_PATTERN =
  /(?:^|\/)apps\/api\/src\/usecase\/(?:interactors|services)\/.+\.[cm]?[jt]sx?$/;
const TEST_OR_DECL_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$|\.d\.[cm]?ts$/;
const QA_SEGMENT_PATTERN = /(?:^|\/)__qa\//;
const REPO_RECEIVER_PATTERN = /(?:Repo|Repository)$/i;
const TX_METHODS: ReadonlySet<string> = new Set(['readOnlyTransaction', 'readWriteTransaction']);
const LIST_METHODS: ReadonlySet<string> = new Set(['list', 'findPage', 'findAllBounded']);
const COUNT_METHOD = 'count';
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

const intersectTxCallSets = (
  sets: readonly ReadonlySet<TSESTree.CallExpression>[],
): ReadonlySet<TSESTree.CallExpression> => {
  const first = sets[0];
  if (!first) {
    return new Set<TSESTree.CallExpression>();
  }
  const result = new Set<TSESTree.CallExpression>();
  for (const txCall of first) {
    if (sets.every((set) => set.has(txCall))) {
      result.add(txCall);
    }
  }
  return result;
};

const findEnclosingTxCallsForRef = (
  identifier: TSESTree.Identifier | TSESTree.JSXIdentifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
  visitedVars: ReadonlySet<TSESLint.Scope.Variable>,
): ReadonlySet<TSESTree.CallExpression> => {
  const directArg = findEnclosingArgumentCall(identifier);
  if (directArg !== null) {
    const cbIndex = readTxCallbackArgIndex(directArg.call, sourceCode.getScope(directArg.call));
    if (cbIndex !== null && directArg.argIndex === cbIndex) {
      return new Set<TSESTree.CallExpression>([directArg.call]);
    }
  }
  const isInvoked =
    directArg !== null ||
    (identifier.parent?.type === AST_NODE_TYPES.CallExpression &&
      identifier.parent.callee === identifier);
  if (!isInvoked) {
    return new Set<TSESTree.CallExpression>();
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
            return new Set<TSESTree.CallExpression>([arg.call]);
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
        if (refs.length > 0) {
          const shared = intersectTxCallSets(
            refs.map((ref) => findEnclosingTxCallsForRef(ref.identifier, sourceCode, nextVisited)),
          );
          if (shared.size > 0) {
            return shared;
          }
        }
      }
    }
    current = current.parent;
  }
  return new Set<TSESTree.CallExpression>();
};

const readFunctionRole = (
  node:
    | TSESTree.FunctionDeclaration
    | TSESTree.FunctionExpression
    | TSESTree.ArrowFunctionExpression,
  enclosingFrames: readonly { readonly txCalls: ReadonlySet<TSESTree.CallExpression> }[],
  sourceCode: Readonly<TSESLint.SourceCode>,
): {
  readonly txCalls: ReadonlySet<TSESTree.CallExpression>;
  readonly shouldPropagate: boolean;
} => {
  const directArg = findEnclosingArgumentCall(node);
  if (directArg !== null) {
    const cbIndex = readTxCallbackArgIndex(directArg.call, sourceCode.getScope(directArg.call));
    if (cbIndex !== null && directArg.argIndex === cbIndex) {
      return {
        txCalls: new Set<TSESTree.CallExpression>([directArg.call]),
        shouldPropagate: enclosingFrames.length > 0,
      };
    }
    return {
      txCalls: new Set<TSESTree.CallExpression>(),
      shouldPropagate: enclosingFrames.length > 0,
    };
  }
  if (enclosingFrames.length === 0) {
    return { txCalls: new Set<TSESTree.CallExpression>(), shouldPropagate: false };
  }
  if (enclosingFrames.some((frame) => frame.txCalls.size > 0)) {
    return { txCalls: new Set<TSESTree.CallExpression>(), shouldPropagate: true };
  }
  const declaredVar = readDeclaredFunctionVar(node, sourceCode);
  if (!declaredVar) {
    return { txCalls: new Set<TSESTree.CallExpression>(), shouldPropagate: false };
  }
  const readRefs = declaredVar.references.filter(
    (ref) => ref.isRead() && ref.isValueReference && !isInsideTypeContext(ref.identifier),
  );
  if (readRefs.length === 0) {
    return { txCalls: new Set<TSESTree.CallExpression>(), shouldPropagate: false };
  }
  const refTxSets = readRefs.map((ref) =>
    findEnclosingTxCallsForRef(ref.identifier, sourceCode, new Set([declaredVar])),
  );
  const sharedTxCalls = intersectTxCallSets(refTxSets);
  if (sharedTxCalls.size > 0) {
    return { txCalls: sharedTxCalls, shouldPropagate: true };
  }
  const hasNonTxUsage = readRefs.some((ref, index) => {
    if ((refTxSets[index]?.size ?? 0) > 0) {
      return false;
    }
    const arg = findEnclosingArgumentCall(ref.identifier);
    if (arg !== null) {
      return true;
    }
    const refParent = ref.identifier.parent;
    return refParent?.type === AST_NODE_TYPES.CallExpression && refParent.callee === ref.identifier;
  });
  return { txCalls: new Set<TSESTree.CallExpression>(), shouldPropagate: hasNonTxUsage };
};

const isRepoExpression = (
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
    return propName !== null && REPO_RECEIVER_PATTERN.test(propName);
  }
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  if (REPO_RECEIVER_PATTERN.test(target.name)) {
    return true;
  }
  const variable = ASTUtils.findVariable(scope, target);
  const def = variable?.defs.length === 1 ? variable.defs[0] : undefined;
  if (!variable || !def) {
    return false;
  }
  const destructuredKey = readDestructuredKeyForBinding(def.name);
  if (destructuredKey !== null) {
    return REPO_RECEIVER_PATTERN.test(destructuredKey);
  }
  if (
    def.node.type === AST_NODE_TYPES.VariableDeclarator &&
    def.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
    def.parent.kind === 'const' &&
    def.node.id.type === AST_NODE_TYPES.Identifier
  ) {
    return isRepoExpression(def.node.init, variable.scope, depth + 1);
  }
  return false;
};

const isDestructuredFromRepoBinding = (
  nameNode: TSESTree.Node,
  declarator: TSESTree.VariableDeclarator | null,
  scope: TSESLint.Scope.Scope,
): boolean => {
  const propParent =
    nameNode.parent?.type === AST_NODE_TYPES.AssignmentPattern && nameNode.parent.left === nameNode
      ? nameNode.parent.parent
      : nameNode.parent;
  const objectPattern =
    propParent?.type === AST_NODE_TYPES.Property &&
    propParent.parent?.type === AST_NODE_TYPES.ObjectPattern
      ? propParent.parent
      : null;
  if (!objectPattern) {
    return false;
  }
  if (declarator !== null && declarator.id === objectPattern) {
    return isRepoExpression(declarator.init, scope);
  }
  const enclosingRepoKey = readDestructuredKeyForBinding(objectPattern);
  return enclosingRepoKey !== null && REPO_RECEIVER_PATTERN.test(enclosingRepoKey);
};

const readRepoMethodRef = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): string | null => {
  if (depth > MAX_ALIAS_DEPTH) {
    return null;
  }
  const target = unwrapExpression(node);
  if (target?.type === AST_NODE_TYPES.MemberExpression) {
    const methodName = readMemberPropertyName(target);
    return methodName !== null && isRepoExpression(target.object, scope) ? methodName : null;
  }
  if (target?.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  const variable = ASTUtils.findVariable(scope, target);
  const def = variable?.defs.length === 1 ? variable.defs[0] : undefined;
  if (!variable || !def) {
    return null;
  }
  if (
    def.node.type === AST_NODE_TYPES.VariableDeclarator &&
    def.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
    def.parent.kind === 'const'
  ) {
    if (def.node.id.type === AST_NODE_TYPES.Identifier) {
      return readRepoMethodRef(def.node.init, variable.scope, depth + 1);
    }
    if (isDestructuredFromRepoBinding(def.name, def.node, variable.scope)) {
      return readDestructuredKeyForBinding(def.name);
    }
    return null;
  }
  if (isDestructuredFromRepoBinding(def.name, null, variable.scope)) {
    return readDestructuredKeyForBinding(def.name);
  }
  return null;
};

const hasSharedTx = (
  left: ReadonlySet<TSESTree.CallExpression>,
  right: ReadonlySet<TSESTree.CallExpression>,
): boolean => {
  for (const txCall of left) {
    if (right.has(txCall)) {
      return true;
    }
  }
  return false;
};

const readRepoMethodCall = (
  call: TSESTree.CallExpression,
  scope: TSESLint.Scope.Scope,
): string | null => {
  const callee = unwrapExpression(call.callee);
  if (callee?.type === AST_NODE_TYPES.MemberExpression) {
    const methodName = readMemberPropertyName(callee);
    if (methodName !== null && INDIRECT_CALL_METHODS.has(methodName)) {
      return readRepoMethodRef(callee.object, scope);
    }
  }
  return readRepoMethodRef(callee, scope);
};

export const requireReadTransactionForPaginatedReadRule = createRule<
  [],
  'paginatedReadWithoutTransaction'
>({
  name: 'require-read-transaction-for-paginated-read',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require repository list/findPage/findAllBounded + count calls in the same usecase function frame to execute inside readOnlyTransaction or readWriteTransaction',
    },
    schema: [],
    messages: {
      paginatedReadWithoutTransaction:
        '同一ユースケース内でリポジトリの list / findPage / findAllBounded と count をトランザクション外で実行すると並行更新時に一覧と件数のスナップショット不整合が起きます。container.db.readOnlyTransaction(ctx, (txCtx) => ...)（書き込みも伴う場合は readWriteTransaction）の内側で txCtx を渡して実行してください。',
    },
  },
  defaultOptions: [],
  create(context) {
    if (!isTargetUsecaseFile(context.filename)) {
      return {};
    }
    const { sourceCode } = context;
    const frames: {
      readonly node:
        | TSESTree.FunctionDeclaration
        | TSESTree.FunctionExpression
        | TSESTree.ArrowFunctionExpression;
      readonly txCalls: ReadonlySet<TSESTree.CallExpression>;
      readonly shouldPropagate: boolean;
      readonly listNodes: {
        readonly node: TSESTree.CallExpression;
        readonly txCalls: ReadonlySet<TSESTree.CallExpression>;
      }[];
      readonly countNodes: {
        readonly node: TSESTree.CallExpression;
        readonly txCalls: ReadonlySet<TSESTree.CallExpression>;
      }[];
    }[] = [];

    const enterFunction = (
      node:
        | TSESTree.FunctionDeclaration
        | TSESTree.FunctionExpression
        | TSESTree.ArrowFunctionExpression,
    ): void => {
      const role = readFunctionRole(node, frames, sourceCode);
      frames.push({
        node,
        txCalls: role.txCalls,
        shouldPropagate: role.shouldPropagate,
        listNodes: [],
        countNodes: [],
      });
    };

    const exitFunction = (): void => {
      const frame = frames.pop();
      if (!frame) {
        return;
      }
      if (frame.shouldPropagate) {
        const parentFrame = frames.at(-1);
        if (parentFrame) {
          parentFrame.listNodes.push(...frame.listNodes);
          parentFrame.countNodes.push(...frame.countNodes);
          return;
        }
      }
      const unpairedLists = frame.listNodes.filter(
        (entry) => !frame.countNodes.some((other) => hasSharedTx(entry.txCalls, other.txCalls)),
      );
      const unpairedCounts = frame.countNodes.filter(
        (entry) => !frame.listNodes.some((other) => hasSharedTx(entry.txCalls, other.txCalls)),
      );
      const firstList = unpairedLists[0]?.node;
      const firstCount = unpairedCounts[0]?.node;
      if (firstList && firstCount) {
        const reportTarget = firstList.range[0] <= firstCount.range[0] ? firstCount : firstList;
        context.report({ node: reportTarget, messageId: 'paginatedReadWithoutTransaction' });
      }
    };

    return {
      FunctionDeclaration: enterFunction,
      'FunctionDeclaration:exit': exitFunction,
      FunctionExpression: enterFunction,
      'FunctionExpression:exit': exitFunction,
      ArrowFunctionExpression: enterFunction,
      'ArrowFunctionExpression:exit': exitFunction,
      CallExpression(node) {
        const currentFrame = frames.at(-1);
        if (!currentFrame) {
          return;
        }
        const repoMethod = readRepoMethodCall(node, sourceCode.getScope(node));
        if (repoMethod === null) {
          return;
        }
        const activeTxCalls = new Set<TSESTree.CallExpression>(
          frames.flatMap((frame) => [...frame.txCalls]),
        );
        if (LIST_METHODS.has(repoMethod)) {
          currentFrame.listNodes.push({ node, txCalls: activeTxCalls });
        } else if (repoMethod === COUNT_METHOD) {
          currentFrame.countNodes.push({ node, txCalls: activeTxCalls });
        }
      },
    };
  },
});
