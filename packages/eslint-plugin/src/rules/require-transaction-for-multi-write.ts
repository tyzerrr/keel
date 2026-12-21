import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { isTypeFile, normalizeFilename, readMemberPropertyName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';

const USECASE_TARGET_PATTERN =
  /(?:^|\/)apps\/api\/src\/usecase\/(?:interactors|services)\/.+\.[cm]?[jt]sx?$/;
const TEST_OR_DECL_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$|\.d\.[cm]?ts$/;
const QA_SEGMENT_PATTERN = /(?:^|\/)__qa\//;

const REPO_RECEIVER_PATTERN = /(?:Repo|Repository)$/i;
const TX_FUNCTION_NAMES: ReadonlySet<string> = new Set(['withTransaction', 'withKeelTransaction']);
const INDIRECT_CALL_METHODS: ReadonlySet<string> = new Set(['call', 'apply']);
const WRITE_METHODS: ReadonlySet<string> = new Set([
  'insert',
  'create',
  'update',
  'delete',
  'softDelete',
  'upsert',
  'save',
  'remove',
]);
const LOCK_METHOD = 'lockById';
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

const readPropertyKeyName = (property: TSESTree.Property): string | null =>
  !property.computed && property.key.type === AST_NODE_TYPES.Identifier
    ? property.key.name
    : readStaticString(property.key);

const readRootIdentifier = (node: TSESTree.Node | null | undefined): TSESTree.Identifier | null => {
  const target = unwrapExpression(node);
  if (!target) {
    return null;
  }
  if (target.type === AST_NODE_TYPES.Identifier) {
    return target;
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    return readRootIdentifier(target.object);
  }
  return null;
};

const isVariableDefinedOutside = (
  variable: TSESLint.Scope.Variable,
  boundary: TSESTree.Node,
): boolean =>
  variable.defs.length > 0 && variable.defs.every((def) => !isNodeWithin(def.node, boundary));

const findEnclosingArgumentCall = (node: TSESTree.Node): TSESTree.CallExpression | null => {
  const parent = node.parent;
  if (!parent) {
    return null;
  }
  if (parent.type === AST_NODE_TYPES.CallExpression) {
    return parent.callee === node ? null : parent;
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

const readTransactionCallExpInfo = (
  call: TSESTree.CallExpression,
  sourceCode: Readonly<TSESLint.SourceCode>,
): {
  readonly isTxCallback: boolean;
  readonly outerContainerVar: TSESLint.Scope.Variable | null;
} => {
  const callee = unwrapExpression(call.callee);
  if (callee?.type === AST_NODE_TYPES.Identifier && TX_FUNCTION_NAMES.has(callee.name)) {
    const firstArg =
      callee.name === 'withKeelTransaction' && call.arguments.length >= 2
        ? unwrapExpression(call.arguments[0])
        : null;
    const outerContainerVar =
      firstArg?.type === AST_NODE_TYPES.Identifier
        ? ASTUtils.findVariable(sourceCode.getScope(call), firstArg)
        : null;
    return { isTxCallback: true, outerContainerVar };
  }
  if (callee?.type !== AST_NODE_TYPES.MemberExpression) {
    return { isTxCallback: false, outerContainerVar: null };
  }
  const methodName = readMemberPropertyName(callee);
  if (methodName === null || !TX_FUNCTION_NAMES.has(methodName)) {
    return { isTxCallback: false, outerContainerVar: null };
  }
  const objectNode = unwrapExpression(callee.object);
  const outerContainerVar =
    objectNode?.type === AST_NODE_TYPES.Identifier
      ? ASTUtils.findVariable(sourceCode.getScope(call), objectNode)
      : null;
  return { isTxCallback: true, outerContainerVar };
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

const readFunctionRole = (
  node:
    | TSESTree.FunctionDeclaration
    | TSESTree.FunctionExpression
    | TSESTree.ArrowFunctionExpression,
  hasParentFrame: boolean,
  sourceCode: Readonly<TSESLint.SourceCode>,
): {
  readonly isTxCallback: boolean;
  readonly propagateCount: number;
  readonly outerContainerVar: TSESLint.Scope.Variable | null;
} => {
  const directCall = findEnclosingArgumentCall(node);
  if (directCall !== null) {
    const txInfo = readTransactionCallExpInfo(directCall, sourceCode);
    if (txInfo.isTxCallback) {
      return {
        isTxCallback: true,
        propagateCount: 0,
        outerContainerVar: txInfo.outerContainerVar,
      };
    }
    return {
      isTxCallback: false,
      propagateCount: hasParentFrame ? 1 : 0,
      outerContainerVar: null,
    };
  }
  if (!hasParentFrame) {
    return { isTxCallback: false, propagateCount: 0, outerContainerVar: null };
  }
  const declarator = readConstDeclaratorForFunction(node);
  if (declarator === null) {
    return { isTxCallback: false, propagateCount: 0, outerContainerVar: null };
  }
  const declaredVar = sourceCode.getDeclaredVariables(declarator)[0];
  if (!declaredVar) {
    return { isTxCallback: false, propagateCount: 0, outerContainerVar: null };
  }
  const readRefs = declaredVar.references.filter(
    (ref) => ref.isRead() && ref.isValueReference && !isInsideTypeContext(ref.identifier),
  );
  if (readRefs.length === 0) {
    return { isTxCallback: false, propagateCount: 0, outerContainerVar: null };
  }
  const callInfos = readRefs.map((ref) => {
    const enclosingArgCall = findEnclosingArgumentCall(ref.identifier);
    if (enclosingArgCall !== null) {
      return readTransactionCallExpInfo(enclosingArgCall, sourceCode);
    }
    return { isTxCallback: false, outerContainerVar: null };
  });
  if (callInfos.every((info) => info.isTxCallback)) {
    const uniqueOuter = new Set(
      callInfos.flatMap((info) =>
        info.outerContainerVar === null ? [] : [info.outerContainerVar],
      ),
    );
    const singleOuter = uniqueOuter.size === 1 ? [...uniqueOuter][0] : undefined;
    return {
      isTxCallback: true,
      propagateCount: 0,
      outerContainerVar: singleOuter ?? null,
    };
  }
  const nonTxUsageCount = readRefs.filter((ref, index) => {
    if (callInfos[index]?.isTxCallback === true) {
      return false;
    }
    const argCall = findEnclosingArgumentCall(ref.identifier);
    if (argCall !== null) {
      return true;
    }
    const refParent = ref.identifier.parent;
    return refParent?.type === AST_NODE_TYPES.CallExpression && refParent.callee === ref.identifier;
  }).length;
  return {
    isTxCallback: false,
    propagateCount: nonTxUsageCount,
    outerContainerVar: null,
  };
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
  if (
    !variable ||
    !def ||
    def.node.type !== AST_NODE_TYPES.VariableDeclarator ||
    def.parent?.type !== AST_NODE_TYPES.VariableDeclaration ||
    def.parent.kind !== 'const'
  ) {
    return false;
  }
  if (def.node.id.type === AST_NODE_TYPES.Identifier) {
    return isRepoExpression(def.node.init, variable.scope, depth + 1);
  }
  if (def.node.id.type === AST_NODE_TYPES.ObjectPattern) {
    return def.node.id.properties.some((prop) => {
      if (prop.type !== AST_NODE_TYPES.Property) {
        return false;
      }
      const valueNode =
        prop.value.type === AST_NODE_TYPES.AssignmentPattern ? prop.value.left : prop.value;
      const keyName = readPropertyKeyName(prop);
      return valueNode === def.name && keyName !== null && REPO_RECEIVER_PATTERN.test(keyName);
    });
  }
  return false;
};

const readDestructuredRepoMethod = (
  pattern: TSESTree.ObjectPattern,
  binding: TSESTree.Node,
): string | null => {
  for (const prop of pattern.properties) {
    if (prop.type !== AST_NODE_TYPES.Property) {
      continue;
    }
    const valueNode =
      prop.value.type === AST_NODE_TYPES.AssignmentPattern ? prop.value.left : prop.value;
    const keyName = readPropertyKeyName(prop);
    if (valueNode === binding && keyName !== null) {
      return keyName;
    }
  }
  return null;
};

const readRepoMethodCall = (
  call: TSESTree.CallExpression,
  scope: TSESLint.Scope.Scope,
): { readonly methodName: string; readonly rootId: TSESTree.Identifier | null } | null => {
  const callee = unwrapExpression(call.callee);
  if (callee?.type === AST_NODE_TYPES.MemberExpression) {
    const methodName = readMemberPropertyName(callee);
    if (methodName === null) {
      return null;
    }
    if (INDIRECT_CALL_METHODS.has(methodName)) {
      const inner = unwrapExpression(callee.object);
      if (inner?.type !== AST_NODE_TYPES.MemberExpression) {
        return null;
      }
      const innerMethod = readMemberPropertyName(inner);
      return innerMethod !== null && isRepoExpression(inner.object, scope)
        ? { methodName: innerMethod, rootId: readRootIdentifier(inner.object) }
        : null;
    }
    return isRepoExpression(callee.object, scope)
      ? { methodName, rootId: readRootIdentifier(callee.object) }
      : null;
  }
  if (callee?.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  const variable = ASTUtils.findVariable(scope, callee);
  const def = variable?.defs.length === 1 ? variable.defs[0] : undefined;
  if (
    !variable ||
    !def ||
    def.node.type !== AST_NODE_TYPES.VariableDeclarator ||
    def.parent?.type !== AST_NODE_TYPES.VariableDeclaration ||
    def.parent.kind !== 'const'
  ) {
    return null;
  }
  if (
    def.node.id.type === AST_NODE_TYPES.ObjectPattern &&
    isRepoExpression(def.node.init, variable.scope)
  ) {
    const methodName = readDestructuredRepoMethod(def.node.id, def.name);
    return methodName !== null ? { methodName, rootId: callee } : null;
  }
  if (def.node.id.type === AST_NODE_TYPES.Identifier) {
    const initExpr = unwrapExpression(def.node.init);
    if (
      initExpr?.type === AST_NODE_TYPES.MemberExpression &&
      isRepoExpression(initExpr.object, variable.scope)
    ) {
      const methodName = readMemberPropertyName(initExpr);
      return methodName !== null ? { methodName, rootId: callee } : null;
    }
  }
  return null;
};

export const requireTransactionForMultiWriteRule = createRule<
  [],
  'multiWriteWithoutTransaction' | 'lockOutsideTransaction' | 'outerContainerUsedInTransaction'
>({
  name: 'require-transaction-for-multi-write',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require multi-write operations and lockById calls in usecase interactors/services to run inside withTransaction/withKeelTransaction without reusing the outer container',
    },
    schema: [],
    messages: {
      multiWriteWithoutTransaction:
        '同一ユースケース内の複数リポジトリ書き込みは部分コミットを防ぐため、container.withTransaction((tx) => ...) または withKeelTransaction(db, (tx) => ...) の内側で実行してください。',
      lockOutsideTransaction:
        'lockById (SELECT ... FOR UPDATE) はトランザクション外では即座にロックが解放され効果がありません。container.withTransaction((tx) => ...) または withKeelTransaction(db, (tx) => ...) の内側で実行してください。',
      outerContainerUsedInTransaction:
        'トランザクションコールバック内では外側のコンテナを参照せず、コールバック引数のトランザクション用コンテナ (例: txContainer) を使ってください。外側の参照はトランザクション外のコネクションで実行されロールバックされません。',
    },
  },
  defaultOptions: [],
  create(context) {
    if (!isTargetUsecaseFile(context.filename)) {
      return {};
    }
    const { sourceCode } = context;
    const reportedOuterNodes = new Set<TSESTree.Node>();
    const frames: {
      readonly node:
        | TSESTree.FunctionDeclaration
        | TSESTree.FunctionExpression
        | TSESTree.ArrowFunctionExpression;
      readonly isTxCallback: boolean;
      readonly propagateCount: number;
      readonly outerContainerVar: TSESLint.Scope.Variable | null;
      readonly writeNodes: TSESTree.CallExpression[];
      readonly lockNodes: TSESTree.CallExpression[];
    }[] = [];

    const reportOuterNode = (node: TSESTree.Node): void => {
      if (!reportedOuterNodes.has(node)) {
        reportedOuterNodes.add(node);
        context.report({ node, messageId: 'outerContainerUsedInTransaction' });
      }
    };

    const enterFunction = (
      node:
        | TSESTree.FunctionDeclaration
        | TSESTree.FunctionExpression
        | TSESTree.ArrowFunctionExpression,
    ): void => {
      const role = readFunctionRole(node, frames.length > 0, sourceCode);
      frames.push({
        node,
        isTxCallback: role.isTxCallback,
        propagateCount: role.propagateCount,
        outerContainerVar: role.outerContainerVar,
        writeNodes: [],
        lockNodes: [],
      });
    };

    const exitFunction = (): void => {
      const frame = frames.pop();
      if (!frame) {
        return;
      }
      if (frame.isTxCallback) {
        if (frame.outerContainerVar !== null) {
          frame.outerContainerVar.references.forEach((ref) => {
            if (
              ref.isRead() &&
              ref.isValueReference &&
              isNodeWithin(ref.identifier, frame.node) &&
              !isInsideTypeContext(ref.identifier)
            ) {
              reportOuterNode(ref.identifier);
            }
          });
        }
        return;
      }
      if (frame.propagateCount > 0) {
        const parentFrame = frames.at(-1);
        if (parentFrame) {
          for (let i = 0; i < frame.propagateCount; i += 1) {
            parentFrame.writeNodes.push(...frame.writeNodes);
            parentFrame.lockNodes.push(...frame.lockNodes);
          }
          return;
        }
      }
      frame.lockNodes.forEach((lockNode) => {
        context.report({ node: lockNode, messageId: 'lockOutsideTransaction' });
      });
      if (frame.writeNodes.length >= 2) {
        const reportTarget = frame.writeNodes[1] ?? frame.node;
        context.report({ node: reportTarget, messageId: 'multiWriteWithoutTransaction' });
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
        const scope = sourceCode.getScope(node);
        const repoCall = readRepoMethodCall(node, scope);
        if (repoCall === null) {
          return;
        }
        const txFrame = frames.findLast((frame) => frame.isTxCallback);
        if (txFrame !== undefined) {
          if (repoCall.rootId !== null) {
            const rootVar = ASTUtils.findVariable(scope, repoCall.rootId);
            if (
              rootVar !== null &&
              isVariableDefinedOutside(rootVar, txFrame.node) &&
              !frames.some((frame) => frame.outerContainerVar === rootVar)
            ) {
              reportOuterNode(repoCall.rootId);
            }
          }
          return;
        }
        if (repoCall.methodName === LOCK_METHOD) {
          currentFrame.lockNodes.push(node);
          return;
        }
        if (WRITE_METHODS.has(repoCall.methodName)) {
          currentFrame.writeNodes.push(node);
        }
      },
    };
  },
});
