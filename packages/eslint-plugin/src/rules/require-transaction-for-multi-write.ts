import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { isTypeFile, normalizeFilename, readMemberPropertyName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';

const USECASE_TARGET_PATTERN =
  /(?:^|\/)apps\/api\/src\/usecase\/(?:interactors|services)\/.+\.[cm]?[jt]sx?$/;
const TEST_OR_DECL_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$|\.d\.[cm]?ts$/;
const QA_SEGMENT_PATTERN = /(?:^|\/)__qa\//;

const REPO_RECEIVER_PATTERN = /(?:Repo|Repository)$/i;
const TX_METHOD_KINDS: ReadonlyMap<string, 'readOnly' | 'readWrite'> = new Map([
  ['readOnlyTransaction', 'readOnly'],
  ['readWriteTransaction', 'readWrite'],
]);
const INDIRECT_CALL_METHODS: ReadonlySet<string> = new Set(['call', 'apply', 'bind']);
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

const unwrapParentWrappers = (node: TSESTree.Node): TSESTree.Node => {
  let current = node;
  while (
    current.parent &&
    (current.parent.type === AST_NODE_TYPES.TSSatisfiesExpression ||
      current.parent.type === AST_NODE_TYPES.TSAsExpression ||
      current.parent.type === AST_NODE_TYPES.TSNonNullExpression ||
      current.parent.type === AST_NODE_TYPES.TSTypeAssertion) &&
    current.parent.expression === current
  ) {
    current = current.parent;
  }
  return current;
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

const findBindingInObjectPattern = (
  pattern: TSESTree.ObjectPattern,
  path: readonly string[],
): TSESTree.Identifier | null => {
  if (path.length === 0) {
    return null;
  }
  const [head, ...rest] = path;
  for (const prop of pattern.properties) {
    if (prop.type !== AST_NODE_TYPES.Property || readPropertyKeyName(prop) !== head) {
      continue;
    }
    const target =
      prop.value.type === AST_NODE_TYPES.AssignmentPattern ? prop.value.left : prop.value;
    if (rest.length === 0) {
      return target.type === AST_NODE_TYPES.Identifier ? target : null;
    }
    return target.type === AST_NODE_TYPES.ObjectPattern
      ? findBindingInObjectPattern(target, rest)
      : null;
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

const readSingleConstDef = (
  identifier: TSESTree.Identifier,
  scope: TSESLint.Scope.Scope,
): {
  readonly variable: TSESLint.Scope.Variable;
  readonly declarator: TSESTree.VariableDeclarator;
  readonly nameNode: TSESTree.Node;
} | null => {
  const variable = ASTUtils.findVariable(scope, identifier);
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
  return { variable, declarator: def.node, nameNode: def.name };
};

const resolveTxMethodKind = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): 'readOnly' | 'readWrite' | null => {
  if (depth > MAX_ALIAS_DEPTH) {
    return null;
  }
  const target = unwrapExpression(node);
  if (!target) {
    return null;
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    const propName = readMemberPropertyName(target);
    return propName !== null ? (TX_METHOD_KINDS.get(propName) ?? null) : null;
  }
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  const variable = ASTUtils.findVariable(scope, target);
  const def = variable?.defs.length === 1 ? variable.defs[0] : undefined;
  if (variable && def) {
    const destructuredKey = readDestructuredKeyForBinding(def.name);
    if (destructuredKey !== null) {
      return TX_METHOD_KINDS.get(destructuredKey) ?? null;
    }
    if (
      def.node.type === AST_NODE_TYPES.VariableDeclarator &&
      def.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
      def.parent.kind === 'const' &&
      def.node.id.type === AST_NODE_TYPES.Identifier
    ) {
      return resolveTxMethodKind(def.node.init, variable.scope, depth + 1);
    }
  }
  return TX_METHOD_KINDS.get(target.name) ?? null;
};

const isIndirectTxCall = (call: TSESTree.CallExpression, scope: TSESLint.Scope.Scope): boolean => {
  const callee = unwrapExpression(call.callee);
  if (callee?.type !== AST_NODE_TYPES.MemberExpression) {
    return false;
  }
  const methodName = readMemberPropertyName(callee);
  return (
    methodName !== null &&
    INDIRECT_CALL_METHODS.has(methodName) &&
    resolveTxMethodKind(callee.object, scope) !== null
  );
};

const readMemberPath = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
): {
  readonly rootNode: TSESTree.Identifier;
  readonly rootVar: TSESLint.Scope.Variable | null;
  readonly path: readonly string[];
} | null => {
  const segments: string[] = [];
  let current = unwrapExpression(node);
  while (current?.type === AST_NODE_TYPES.MemberExpression) {
    const propName = readMemberPropertyName(current);
    if (propName === null) {
      return null;
    }
    segments.unshift(propName);
    current = unwrapExpression(current.object);
  }
  if (current?.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  const rootVar = ASTUtils.findVariable(scope, current);
  return { rootNode: current, rootVar, path: segments };
};

const isSamePath = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((part, index) => right[index] === part);

const appendUniqueOuterCtx = (
  list: {
    readonly rootVar: TSESLint.Scope.Variable | null;
    readonly memberPath: readonly string[] | null;
  }[],
  entry: {
    readonly rootVar: TSESLint.Scope.Variable | null;
    readonly memberPath: readonly string[] | null;
  },
): void => {
  if (entry.rootVar === null) {
    return;
  }
  const exists = list.some(
    (item) =>
      item.rootVar === entry.rootVar &&
      ((item.memberPath === null && entry.memberPath === null) ||
        (item.memberPath !== null &&
          entry.memberPath !== null &&
          isSamePath(item.memberPath, entry.memberPath))),
  );
  if (!exists) {
    list.push(entry);
  }
};

const readOuterCtxInfos = (
  arg: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): readonly {
  readonly rootVar: TSESLint.Scope.Variable | null;
  readonly memberPath: readonly string[] | null;
}[] => {
  if (depth > MAX_ALIAS_DEPTH) {
    return [];
  }
  const target = unwrapExpression(arg);
  if (!target) {
    return [];
  }
  const results: {
    readonly rootVar: TSESLint.Scope.Variable | null;
    readonly memberPath: readonly string[] | null;
  }[] = [];
  if (target.type === AST_NODE_TYPES.Identifier) {
    const variable = ASTUtils.findVariable(scope, target);
    if (!variable) {
      return [];
    }
    appendUniqueOuterCtx(results, { rootVar: variable, memberPath: null });
    const def = variable.defs.length === 1 ? variable.defs[0] : undefined;
    if (
      def &&
      def.node.type === AST_NODE_TYPES.VariableDeclarator &&
      def.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
      def.parent.kind === 'const'
    ) {
      if (def.node.id.type === AST_NODE_TYPES.Identifier) {
        readOuterCtxInfos(def.node.init, variable.scope, depth + 1).forEach((info) => {
          appendUniqueOuterCtx(results, info);
        });
      } else if (def.node.id.type === AST_NODE_TYPES.ObjectPattern) {
        const subPath = readDestructuredPath(def.node.id, def.name);
        if (subPath !== null && subPath.length > 0) {
          readOuterCtxInfos(def.node.init, variable.scope, depth + 1).forEach((info) => {
            appendUniqueOuterCtx(results, {
              rootVar: info.rootVar,
              memberPath: info.memberPath === null ? subPath : [...info.memberPath, ...subPath],
            });
          });
        }
      }
    }
    return results;
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    const resolved = readMemberPath(target, scope);
    if (resolved === null || resolved.rootVar === null) {
      return [];
    }
    appendUniqueOuterCtx(results, { rootVar: resolved.rootVar, memberPath: resolved.path });
    readOuterCtxInfos(resolved.rootNode, scope, depth + 1).forEach((info) => {
      appendUniqueOuterCtx(results, {
        rootVar: info.rootVar,
        memberPath:
          info.memberPath === null ? resolved.path : [...info.memberPath, ...resolved.path],
      });
    });
    return results;
  }
  return [];
};

const callbackHasParam = (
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
  if (
    target.type === AST_NODE_TYPES.ArrowFunctionExpression ||
    target.type === AST_NODE_TYPES.FunctionExpression
  ) {
    return target.params.length > 0;
  }
  if (target.type === AST_NODE_TYPES.ConditionalExpression) {
    return (
      callbackHasParam(target.consequent, scope, depth + 1) &&
      callbackHasParam(target.alternate, scope, depth + 1)
    );
  }
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = ASTUtils.findVariable(scope, target);
  const def = variable?.defs.length === 1 ? variable.defs[0] : undefined;
  if (!variable || !def) {
    return false;
  }
  if (def.node.type === AST_NODE_TYPES.FunctionDeclaration) {
    return def.node.params.length > 0;
  }
  if (
    def.node.type === AST_NODE_TYPES.VariableDeclarator &&
    def.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
    def.parent.kind === 'const' &&
    def.node.id.type === AST_NODE_TYPES.Identifier
  ) {
    return callbackHasParam(def.node.init, variable.scope, depth + 1);
  }
  return false;
};

const readTxCallInfo = (
  call: TSESTree.CallExpression,
  sourceCode: Readonly<TSESLint.SourceCode>,
): {
  readonly kind: 'readOnly' | 'readWrite';
  readonly outerCtxs: readonly {
    readonly rootVar: TSESLint.Scope.Variable | null;
    readonly memberPath: readonly string[] | null;
  }[];
  readonly hasCallbackParam: boolean;
  readonly call: TSESTree.CallExpression;
} | null => {
  const scope = sourceCode.getScope(call);
  const kind = resolveTxMethodKind(call.callee, scope);
  if (kind === null) {
    return null;
  }
  const outerCtxs = readOuterCtxInfos(call.arguments[0], scope);
  const hasCallbackParam = callbackHasParam(call.arguments[1], scope);
  return { kind, outerCtxs, hasCallbackParam, call };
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

const readValueReadRefs = (
  variable: TSESLint.Scope.Variable,
): readonly TSESLint.Scope.Reference[] =>
  variable.references.filter(
    (ref) => ref.isRead() && ref.isValueReference && !isInsideTypeContext(ref.identifier),
  );

const findEnclosingTxCallsForRef = (
  identifier: TSESTree.Identifier | TSESTree.JSXIdentifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
  visitedVars: Set<TSESLint.Scope.Variable>,
): readonly NonNullable<ReturnType<typeof readTxCallInfo>>[] => {
  const directArg = findEnclosingArgumentCall(identifier);
  if (directArg !== null && directArg.argIndex === 1) {
    const directTx = readTxCallInfo(directArg.call, sourceCode);
    if (directTx !== null) {
      return [directTx];
    }
  }
  const isInvoked =
    directArg !== null ||
    (identifier.parent?.type === AST_NODE_TYPES.CallExpression &&
      identifier.parent.callee === identifier);
  if (!isInvoked) {
    return [];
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
        if (arg !== null && arg.argIndex === 1) {
          const info = readTxCallInfo(arg.call, sourceCode);
          if (info !== null) {
            return [info];
          }
        }
      }
      const fnVar = readDeclaredFunctionVar(current, sourceCode);
      if (fnVar !== null && !visitedVars.has(fnVar)) {
        visitedVars.add(fnVar);
        const refs = readValueReadRefs(fnVar);
        const allNested = refs.map((ref) =>
          findEnclosingTxCallsForRef(ref.identifier, sourceCode, visitedVars),
        );
        if (allNested.length > 0 && allNested.every((list) => list.length > 0)) {
          return allNested.flat();
        }
      }
    }
    current = current.parent;
  }
  return [];
};

const mergeOuterCtxLists = (
  callInfos: readonly NonNullable<ReturnType<typeof readTxCallInfo>>[],
): readonly {
  readonly rootVar: TSESLint.Scope.Variable | null;
  readonly memberPath: readonly string[] | null;
}[] => {
  const merged: {
    readonly rootVar: TSESLint.Scope.Variable | null;
    readonly memberPath: readonly string[] | null;
  }[] = [];
  callInfos.forEach((info) => {
    info.outerCtxs.forEach((outer) => {
      appendUniqueOuterCtx(merged, outer);
    });
  });
  return merged;
};

const readFunctionRole = (
  node:
    | TSESTree.FunctionDeclaration
    | TSESTree.FunctionExpression
    | TSESTree.ArrowFunctionExpression,
  enclosingFrames: readonly { readonly txKind: 'readOnly' | 'readWrite' | null }[],
  sourceCode: Readonly<TSESLint.SourceCode>,
): {
  readonly txKind: 'readOnly' | 'readWrite' | null;
  readonly usedInAnyTx: boolean;
  readonly usedInReadOnlyTx: boolean;
  readonly missingTxParam: boolean;
  readonly propagateCount: number;
  readonly outerCtxs: readonly {
    readonly rootVar: TSESLint.Scope.Variable | null;
    readonly memberPath: readonly string[] | null;
  }[];
} => {
  const directArg = findEnclosingArgumentCall(node);
  if (directArg !== null) {
    const txInfo = directArg.argIndex === 1 ? readTxCallInfo(directArg.call, sourceCode) : null;
    if (txInfo !== null) {
      return {
        txKind: txInfo.kind,
        usedInAnyTx: true,
        usedInReadOnlyTx: txInfo.kind === 'readOnly',
        missingTxParam: node.params.length === 0,
        propagateCount: 0,
        outerCtxs: txInfo.outerCtxs,
      };
    }
    return {
      txKind: null,
      usedInAnyTx: false,
      usedInReadOnlyTx: false,
      missingTxParam: false,
      propagateCount: enclosingFrames.length > 0 ? 1 : 0,
      outerCtxs: [],
    };
  }
  if (enclosingFrames.length === 0 || enclosingFrames.some((frame) => frame.txKind !== null)) {
    return {
      txKind: null,
      usedInAnyTx: false,
      usedInReadOnlyTx: false,
      missingTxParam: false,
      propagateCount: 0,
      outerCtxs: [],
    };
  }
  const declaredVar = readDeclaredFunctionVar(node, sourceCode);
  if (!declaredVar) {
    return {
      txKind: null,
      usedInAnyTx: false,
      usedInReadOnlyTx: false,
      missingTxParam: false,
      propagateCount: 0,
      outerCtxs: [],
    };
  }
  const readRefs = readValueReadRefs(declaredVar);
  if (readRefs.length === 0) {
    return {
      txKind: null,
      usedInAnyTx: false,
      usedInReadOnlyTx: false,
      missingTxParam: false,
      propagateCount: 0,
      outerCtxs: [],
    };
  }
  const refTxCalls = readRefs.map((ref) =>
    findEnclosingTxCallsForRef(ref.identifier, sourceCode, new Set([declaredVar])),
  );
  const allCalls = refTxCalls.flat();
  if (refTxCalls.every((calls) => calls.length > 0)) {
    const hasReadOnly = allCalls.some((info) => info.kind === 'readOnly');
    return {
      txKind: hasReadOnly ? 'readOnly' : 'readWrite',
      usedInAnyTx: true,
      usedInReadOnlyTx: hasReadOnly,
      missingTxParam: node.params.length === 0 || allCalls.some((info) => !info.hasCallbackParam),
      propagateCount: 0,
      outerCtxs: mergeOuterCtxLists(allCalls),
    };
  }
  const nonTxUsageCount = readRefs.filter((ref, index) => {
    if ((refTxCalls[index]?.length ?? 0) > 0) {
      return false;
    }
    const arg = findEnclosingArgumentCall(ref.identifier);
    if (arg !== null) {
      return true;
    }
    const refParent = ref.identifier.parent;
    return refParent?.type === AST_NODE_TYPES.CallExpression && refParent.callee === ref.identifier;
  }).length;
  return {
    txKind: null,
    usedInAnyTx: allCalls.length > 0,
    usedInReadOnlyTx: allCalls.some((info) => info.kind === 'readOnly'),
    missingTxParam: false,
    propagateCount: nonTxUsageCount,
    outerCtxs: mergeOuterCtxLists(allCalls),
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

const readRepoMethodCall = (
  call: TSESTree.CallExpression,
  scope: TSESLint.Scope.Scope,
): string | null => {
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
      return innerMethod !== null && isRepoExpression(inner.object, scope) ? innerMethod : null;
    }
    return isRepoExpression(callee.object, scope) ? methodName : null;
  }
  if (callee?.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  const resolved = readSingleConstDef(callee, scope);
  if (!resolved) {
    return null;
  }
  if (
    resolved.declarator.id.type === AST_NODE_TYPES.ObjectPattern &&
    isRepoExpression(resolved.declarator.init, resolved.variable.scope)
  ) {
    return readDestructuredKeyForBinding(resolved.nameNode);
  }
  if (resolved.declarator.id.type === AST_NODE_TYPES.Identifier) {
    const initExpr = unwrapExpression(resolved.declarator.init);
    if (
      initExpr?.type === AST_NODE_TYPES.MemberExpression &&
      isRepoExpression(initExpr.object, resolved.variable.scope)
    ) {
      return readMemberPropertyName(initExpr);
    }
  }
  return null;
};

const collectOuterCtxAliases = (
  rootVar: TSESLint.Scope.Variable,
  sourceCode: Readonly<TSESLint.SourceCode>,
  txNode: TSESTree.Node,
  depth = 0,
): readonly TSESLint.Scope.Variable[] => {
  if (depth >= MAX_ALIAS_DEPTH) {
    return [];
  }
  return rootVar.references.flatMap((ref) => {
    if (!ref.isRead() || !ref.isValueReference || isNodeWithin(ref.identifier, txNode)) {
      return [];
    }
    const unwrapped = unwrapParentWrappers(ref.identifier).parent;
    if (
      unwrapped?.type !== AST_NODE_TYPES.VariableDeclarator ||
      unwrapped.id.type !== AST_NODE_TYPES.Identifier ||
      unwrapped.parent?.type !== AST_NODE_TYPES.VariableDeclaration ||
      unwrapped.parent.kind !== 'const'
    ) {
      return [];
    }
    const aliasVar = sourceCode.getDeclaredVariables(unwrapped)[0];
    if (!aliasVar) {
      return [];
    }
    return [aliasVar, ...collectOuterCtxAliases(aliasVar, sourceCode, txNode, depth + 1)];
  });
};

const readAscendingMemberChain = (
  identifier: TSESTree.Identifier | TSESTree.JSXIdentifier,
): { readonly path: readonly string[]; readonly topNode: TSESTree.Node } | null => {
  const segments: string[] = [];
  let current: TSESTree.Node = unwrapParentWrappers(identifier);
  while (
    current.parent?.type === AST_NODE_TYPES.MemberExpression &&
    current.parent.object === current
  ) {
    const propName = readMemberPropertyName(current.parent);
    if (propName === null) {
      return null;
    }
    segments.push(propName);
    current = unwrapParentWrappers(current.parent);
  }
  return { path: segments, topNode: current };
};

const collectMemberAliases = (
  rootVar: TSESLint.Scope.Variable,
  memberPath: readonly string[],
  sourceCode: Readonly<TSESLint.SourceCode>,
  txNode: TSESTree.Node,
  depth = 0,
): readonly TSESLint.Scope.Variable[] => {
  if (depth >= MAX_ALIAS_DEPTH || memberPath.length === 0) {
    return [];
  }
  const rootVars = [rootVar, ...collectOuterCtxAliases(rootVar, sourceCode, txNode)];
  return rootVars.flatMap((candidateVar) =>
    candidateVar.references.flatMap((ref) => {
      if (!ref.isRead() || !ref.isValueReference || isNodeWithin(ref.identifier, txNode)) {
        return [];
      }
      const chain = readAscendingMemberChain(ref.identifier);
      if (chain === null) {
        return [];
      }
      const parent = chain.topNode.parent;
      if (
        parent?.type !== AST_NODE_TYPES.VariableDeclarator ||
        parent.init !== chain.topNode ||
        parent.parent?.type !== AST_NODE_TYPES.VariableDeclaration ||
        parent.parent.kind !== 'const'
      ) {
        return [];
      }
      if (isSamePath(chain.path, memberPath) && parent.id.type === AST_NODE_TYPES.Identifier) {
        const aliasVar = sourceCode.getDeclaredVariables(parent)[0];
        if (!aliasVar) {
          return [];
        }
        return [aliasVar, ...collectOuterCtxAliases(aliasVar, sourceCode, txNode, depth + 1)];
      }
      const isPrefix =
        chain.path.length < memberPath.length &&
        chain.path.every((segment, index) => memberPath[index] === segment);
      if (isPrefix && parent.id.type === AST_NODE_TYPES.ObjectPattern) {
        const rest = memberPath.slice(chain.path.length);
        const targetId = findBindingInObjectPattern(parent.id, rest);
        if (targetId === null) {
          return [];
        }
        const aliasVar = sourceCode
          .getDeclaredVariables(parent)
          .find((variable) => variable.defs.some((def) => def.name === targetId));
        if (!aliasVar) {
          return [];
        }
        return [aliasVar, ...collectOuterCtxAliases(aliasVar, sourceCode, txNode, depth + 1)];
      }
      return [];
    }),
  );
};

export const requireTransactionForMultiWriteRule = createRule<
  [],
  | 'multiWriteWithoutTransaction'
  | 'lockOutsideTransaction'
  | 'writeInReadOnlyTransaction'
  | 'outerContextUsedInTransaction'
  | 'nestedTransaction'
  | 'indirectTransactionCall'
>({
  name: 'require-transaction-for-multi-write',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require multi-write operations and lockById calls in usecase interactors/services to run inside readWriteTransaction, forbid writes/locks in readOnlyTransaction, forbid nested transactions, and require passing the transaction ctx',
    },
    schema: [],
    messages: {
      multiWriteWithoutTransaction:
        '同一ユースケース内の複数リポジトリ書き込みは部分コミットを防ぐため、container.db.readWriteTransaction(ctx, (txCtx) => ...) の内側で実行してください。',
      lockOutsideTransaction:
        'lockById (SELECT ... FOR UPDATE) は readWriteTransaction 外（および readOnlyTransaction 内）では使用できません。container.db.readWriteTransaction(ctx, (txCtx) => ...) の内側で実行してください。',
      writeInReadOnlyTransaction:
        'readOnlyTransaction 内ではリポジトリへの書き込みはできません。書き込みが必要なユースケースでは container.db.readWriteTransaction(ctx, (txCtx) => ...) を使用してください。',
      outerContextUsedInTransaction:
        'トランザクションコールバック内では外側の ctx を参照せず、コールバック引数の txCtx をすべてのリポジトリ呼び出しへ渡してください。外側の ctx を使うとトランザクション外の接続で実行されます。',
      nestedTransaction:
        'Keel ではトランザクションのネスト（readOnlyTransaction / readWriteTransaction の入れ子）は禁止です。入り口のインターアクター 1 箇所だけでトランザクション境界を貼ってください。',
      indirectTransactionCall:
        'readOnlyTransaction / readWriteTransaction を .call / .apply / .bind で間接呼び出しするとコンテキスト伝播を静的に検証できないため禁止です。container.db.readOnlyTransaction(ctx, (txCtx) => ...) / container.db.readWriteTransaction(ctx, (txCtx) => ...) として直接呼び出してください。',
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
      readonly txKind: 'readOnly' | 'readWrite' | null;
      readonly usedInAnyTx: boolean;
      readonly usedInReadOnlyTx: boolean;
      readonly missingTxParam: boolean;
      readonly propagateCount: number;
      readonly outerCtxs: readonly {
        readonly rootVar: TSESLint.Scope.Variable | null;
        readonly memberPath: readonly string[] | null;
      }[];
      readonly writeNodes: TSESTree.CallExpression[];
      readonly lockNodes: TSESTree.CallExpression[];
    }[] = [];

    const reportOuterNode = (node: TSESTree.Node): void => {
      if (!reportedOuterNodes.has(node)) {
        reportedOuterNodes.add(node);
        context.report({ node, messageId: 'outerContextUsedInTransaction' });
      }
    };

    const reportVarRefsWithin = (
      targetVar: TSESLint.Scope.Variable,
      boundary: TSESTree.Node,
    ): void => {
      targetVar.references.forEach((ref) => {
        if (
          ref.isRead() &&
          ref.isValueReference &&
          isNodeWithin(ref.identifier, boundary) &&
          !isInsideTypeContext(ref.identifier)
        ) {
          reportOuterNode(ref.identifier);
        }
      });
    };

    const enterFunction = (
      node:
        | TSESTree.FunctionDeclaration
        | TSESTree.FunctionExpression
        | TSESTree.ArrowFunctionExpression,
    ): void => {
      const role = readFunctionRole(node, frames, sourceCode);
      frames.push({
        node,
        txKind: role.txKind,
        usedInAnyTx: role.usedInAnyTx,
        usedInReadOnlyTx: role.usedInReadOnlyTx,
        missingTxParam: role.missingTxParam,
        propagateCount: role.propagateCount,
        outerCtxs: role.outerCtxs,
        writeNodes: [],
        lockNodes: [],
      });
    };

    const exitFunction = (): void => {
      const frame = frames.pop();
      if (!frame) {
        return;
      }
      if (frame.outerCtxs.length > 0) {
        frame.outerCtxs.forEach((outer) => {
          if (outer.rootVar === null) {
            return;
          }
          const targets =
            outer.memberPath === null
              ? [outer.rootVar, ...collectOuterCtxAliases(outer.rootVar, sourceCode, frame.node)]
              : collectMemberAliases(outer.rootVar, outer.memberPath, sourceCode, frame.node);
          targets.forEach((targetVar) => {
            reportVarRefsWithin(targetVar, frame.node);
          });
        });
      }
      if (frame.txKind !== null) {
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
      MemberExpression(node) {
        const txFrame = frames.findLast((frame) => frame.outerCtxs.length > 0);
        if (txFrame === undefined || isInsideTypeContext(node)) {
          return;
        }
        const resolved = readMemberPath(node, sourceCode.getScope(node));
        if (resolved === null || resolved.rootVar === null) {
          return;
        }
        const resolvedRootVar = resolved.rootVar;
        const matches = txFrame.outerCtxs.some((outer) => {
          if (outer.rootVar === null || outer.memberPath === null) {
            return false;
          }
          const rootVars = [
            outer.rootVar,
            ...collectOuterCtxAliases(outer.rootVar, sourceCode, txFrame.node),
          ];
          return rootVars.includes(resolvedRootVar) && isSamePath(resolved.path, outer.memberPath);
        });
        if (matches) {
          reportOuterNode(node);
        }
      },
      CallExpression(node) {
        const currentFrame = frames.at(-1);
        if (!currentFrame) {
          return;
        }
        const scope = sourceCode.getScope(node);
        if (isIndirectTxCall(node, scope)) {
          context.report({ node, messageId: 'indirectTransactionCall' });
          return;
        }
        const txCall = readTxCallInfo(node, sourceCode);
        if (txCall !== null) {
          const enclosingTx = frames.findLast(
            (frame) => frame.txKind !== null || frame.usedInAnyTx,
          );
          if (enclosingTx !== undefined) {
            context.report({ node, messageId: 'nestedTransaction' });
          }
          if (node.arguments.length < 2) {
            reportOuterNode(node);
          }
          return;
        }
        const repoMethod = readRepoMethodCall(node, scope);
        if (repoMethod === null) {
          return;
        }
        const txFrame = frames.findLast((frame) => frame.txKind !== null);
        if (txFrame !== undefined) {
          if (txFrame.missingTxParam) {
            reportOuterNode(node);
          }
          if (txFrame.txKind === 'readOnly') {
            if (repoMethod === LOCK_METHOD) {
              context.report({ node, messageId: 'lockOutsideTransaction' });
            } else if (WRITE_METHODS.has(repoMethod)) {
              context.report({ node, messageId: 'writeInReadOnlyTransaction' });
            }
          }
          return;
        }
        const partialRoFrame = frames.findLast((frame) => frame.usedInReadOnlyTx);
        if (partialRoFrame !== undefined) {
          if (repoMethod === LOCK_METHOD) {
            context.report({ node, messageId: 'lockOutsideTransaction' });
          } else if (WRITE_METHODS.has(repoMethod)) {
            context.report({ node, messageId: 'writeInReadOnlyTransaction' });
          }
          return;
        }
        if (repoMethod === LOCK_METHOD) {
          currentFrame.lockNodes.push(node);
          return;
        }
        if (WRITE_METHODS.has(repoMethod)) {
          currentFrame.writeNodes.push(node);
        }
      },
    };
  },
});
