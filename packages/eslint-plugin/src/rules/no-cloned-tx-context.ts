import { AST_NODE_TYPES, ASTUtils, TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { isTypeFile, normalizeFilename, readMemberPropertyName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';

const TEST_OR_DECL_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$|\.d\.[cm]?ts$/;
const TX_METHODS: ReadonlySet<string> = new Set(['readOnlyTransaction', 'readWriteTransaction']);
const GLOBAL_OBJECTS: ReadonlySet<string> = new Set(['globalThis', 'global', 'window', 'self']);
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
      node.parent.type === AST_NODE_TYPES.TSTypeAssertion ||
      node.parent.type === AST_NODE_TYPES.ChainExpression) &&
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
  if (depth > 0 && target.type === AST_NODE_TYPES.CallExpression) {
    const callee = unwrapExpression(target.callee);
    return (
      callee?.type === AST_NODE_TYPES.MemberExpression &&
      readMemberPropertyName(callee) === 'bind' &&
      target.arguments.length <= 1 &&
      isTxMethodRef(callee.object, scope, depth + 1)
    );
  }
  if (target.type === AST_NODE_TYPES.ConditionalExpression) {
    return (
      isTxMethodRef(target.consequent, scope, depth + 1) ||
      isTxMethodRef(target.alternate, scope, depth + 1)
    );
  }
  if (target.type === AST_NODE_TYPES.LogicalExpression) {
    return (
      isTxMethodRef(target.left, scope, depth + 1) || isTxMethodRef(target.right, scope, depth + 1)
    );
  }
  if (target.type === AST_NODE_TYPES.SequenceExpression) {
    return isTxMethodRef(target.expressions.at(-1), scope, depth + 1);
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
    if (def.type === TSESLint.Scope.DefinitionType.FunctionName) {
      return false;
    }
    const destructuredKey = readDestructuredKeyForBinding(def.name);
    if (destructuredKey !== null) {
      return TX_METHODS.has(destructuredKey);
    }
    if (def.node.type === AST_NODE_TYPES.ImportSpecifier) {
      const importedName =
        def.node.imported.type === AST_NODE_TYPES.Identifier
          ? def.node.imported.name
          : readStaticString(def.node.imported);
      return importedName !== null && TX_METHODS.has(importedName);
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

const readTxCallbackArgNode = (
  call: TSESTree.CallExpression,
  scope: TSESLint.Scope.Scope,
): TSESTree.Node | null => {
  if (isTxMethodRef(call.callee, scope)) {
    return call.arguments[1] ?? null;
  }
  const callee = unwrapExpression(call.callee);
  if (
    callee?.type === AST_NODE_TYPES.CallExpression &&
    unwrapExpression(callee.callee)?.type === AST_NODE_TYPES.MemberExpression
  ) {
    const bindMember = unwrapExpression(callee.callee);
    if (
      bindMember?.type === AST_NODE_TYPES.MemberExpression &&
      readMemberPropertyName(bindMember) === 'bind' &&
      isTxMethodRef(bindMember.object, scope)
    ) {
      if (callee.arguments.length <= 1) {
        return call.arguments[1] ?? null;
      }
      if (callee.arguments.length === 2) {
        return call.arguments[0] ?? null;
      }
    }
  }
  if (callee?.type !== AST_NODE_TYPES.MemberExpression) {
    return null;
  }
  const methodName = readMemberPropertyName(callee);
  if (!isTxMethodRef(callee.object, scope)) {
    return null;
  }
  if (methodName === 'call' || methodName === 'bind') {
    return call.arguments[2] ?? null;
  }
  if (methodName === 'apply') {
    const argsList = unwrapExpression(call.arguments[1]);
    if (argsList?.type === AST_NODE_TYPES.ArrayExpression) {
      const element = argsList.elements[1];
      return element && element.type !== AST_NODE_TYPES.SpreadElement ? element : null;
    }
  }
  return null;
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

const isBuiltinOwner = (
  node: TSESTree.Node | null | undefined,
  ownerName: string,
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
    return readMemberPropertyName(target) === ownerName && isGlobalObject(target.object, scope);
  }
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = ASTUtils.findVariable(scope, target);
  const defs = variable?.defs ?? [];
  if (defs.length === 0) {
    return target.name === ownerName;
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
        return isBuiltinOwner(def.node.init, ownerName, variable.scope, depth + 1);
      }
      return (
        def.node.id.type === AST_NODE_TYPES.ObjectPattern &&
        isGlobalObject(def.node.init, variable.scope, depth + 1) &&
        readDestructuredKeyForBinding(def.name) === ownerName
      );
    })
  );
};

const isBuiltinMethodRef = (
  node: TSESTree.Node | null | undefined,
  ownerName: string,
  methodName: string,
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
    return (
      callee?.type === AST_NODE_TYPES.MemberExpression &&
      readMemberPropertyName(callee) === 'bind' &&
      target.arguments.length <= 1 &&
      isBuiltinMethodRef(callee.object, ownerName, methodName, scope, depth + 1)
    );
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    return (
      readMemberPropertyName(target) === methodName &&
      isBuiltinOwner(target.object, ownerName, scope, depth + 1)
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
  if (
    def.node.type !== AST_NODE_TYPES.VariableDeclarator ||
    def.parent?.type !== AST_NODE_TYPES.VariableDeclaration ||
    def.parent.kind !== 'const' ||
    def.node.init === null
  ) {
    return false;
  }
  if (def.node.id.type === AST_NODE_TYPES.Identifier) {
    return isBuiltinMethodRef(def.node.init, ownerName, methodName, variable.scope, depth + 1);
  }
  return (
    def.node.id.type === AST_NODE_TYPES.ObjectPattern &&
    readDestructuredKeyForBinding(def.name) === methodName &&
    isBuiltinOwner(def.node.init, ownerName, variable.scope, depth + 1)
  );
};

const isStructuredCloneRef = (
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
    return (
      callee?.type === AST_NODE_TYPES.MemberExpression &&
      readMemberPropertyName(callee) === 'bind' &&
      target.arguments.length <= 1 &&
      isStructuredCloneRef(callee.object, scope, depth + 1)
    );
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    return (
      readMemberPropertyName(target) === 'structuredClone' &&
      isGlobalObject(target.object, scope, depth + 1)
    );
  }
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = ASTUtils.findVariable(scope, target);
  const defs = variable?.defs ?? [];
  if (defs.length === 0) {
    return target.name === 'structuredClone';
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
        return isStructuredCloneRef(def.node.init, variable.scope, depth + 1);
      }
      return (
        def.node.id.type === AST_NODE_TYPES.ObjectPattern &&
        readDestructuredKeyForBinding(def.name) === 'structuredClone' &&
        isGlobalObject(def.node.init, variable.scope, depth + 1)
      );
    })
  );
};

const resolveEnclosingCall = (node: TSESTree.Node): TSESTree.CallExpression | null => {
  const parent = node.parent;
  if (!parent) {
    return null;
  }
  if (parent.type === AST_NODE_TYPES.CallExpression && parent.callee !== node) {
    return parent;
  }
  if (parent.type === AST_NODE_TYPES.ArrayExpression) {
    const arrayWrapped = unwrapParentWrappers(parent);
    if (
      arrayWrapped.parent?.type === AST_NODE_TYPES.CallExpression &&
      arrayWrapped.parent.callee !== arrayWrapped
    ) {
      return arrayWrapped.parent;
    }
  }
  return null;
};

const unwrapIndirectCall = (
  callee: TSESTree.Node,
): { readonly target: TSESTree.Node; readonly mode: 'direct' | 'call' | 'apply' | 'bind' } => {
  const unwrapped = unwrapExpression(callee);
  if (unwrapped?.type === AST_NODE_TYPES.CallExpression) {
    const innerCallee = unwrapExpression(unwrapped.callee);
    if (
      innerCallee?.type === AST_NODE_TYPES.MemberExpression &&
      readMemberPropertyName(innerCallee) === 'bind'
    ) {
      return { target: innerCallee.object, mode: 'direct' };
    }
  }
  if (unwrapped?.type === AST_NODE_TYPES.MemberExpression) {
    const methodName = readMemberPropertyName(unwrapped);
    if (methodName === 'call' || methodName === 'apply' || methodName === 'bind') {
      return { target: unwrapped.object, mode: methodName };
    }
  }
  return { target: unwrapped ?? callee, mode: 'direct' };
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
    const parent = unwrapParentWrappers(ref.identifier).parent;
    if (
      parent?.type !== AST_NODE_TYPES.VariableDeclarator ||
      parent.id.type !== AST_NODE_TYPES.Identifier ||
      parent.parent?.type !== AST_NODE_TYPES.VariableDeclaration ||
      parent.parent.kind !== 'const' ||
      parent.init !== unwrapParentWrappers(ref.identifier)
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

const collectCallbackNodes = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): readonly (
  | TSESTree.ArrowFunctionExpression
  | TSESTree.FunctionExpression
  | TSESTree.FunctionDeclaration
)[] => {
  if (depth > MAX_ALIAS_DEPTH) {
    return [];
  }
  const target = unwrapExpression(node);
  if (!target) {
    return [];
  }
  if (
    target.type === AST_NODE_TYPES.ArrowFunctionExpression ||
    target.type === AST_NODE_TYPES.FunctionExpression
  ) {
    return [target];
  }
  if (target.type === AST_NODE_TYPES.ConditionalExpression) {
    return [
      ...collectCallbackNodes(target.consequent, scope, depth + 1),
      ...collectCallbackNodes(target.alternate, scope, depth + 1),
    ];
  }
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return [];
  }
  const variable = ASTUtils.findVariable(scope, target);
  const def = variable?.defs.length === 1 ? variable.defs[0] : undefined;
  if (!variable || !def) {
    return [];
  }
  if (
    def.type === TSESLint.Scope.DefinitionType.FunctionName &&
    def.node.type === AST_NODE_TYPES.FunctionDeclaration
  ) {
    return [def.node];
  }
  if (
    def.node.type === AST_NODE_TYPES.VariableDeclarator &&
    def.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
    def.parent.kind === 'const' &&
    def.node.id.type === AST_NODE_TYPES.Identifier
  ) {
    return collectCallbackNodes(def.node.init, variable.scope, depth + 1);
  }
  return [];
};

const isJsonParseOfStringify = (
  call: TSESTree.CallExpression,
  scope: TSESLint.Scope.Scope,
  txVars: ReadonlySet<TSESLint.Scope.Variable>,
): boolean => {
  const { target, mode } = unwrapIndirectCall(call.callee);
  if (!isBuiltinMethodRef(target, 'JSON', 'stringify', scope)) {
    return false;
  }
  const targetArg = (() => {
    if (mode === 'apply') {
      const argsList = unwrapExpression(call.arguments[1]);
      return argsList?.type === AST_NODE_TYPES.ArrayExpression
        ? (argsList.elements[0] ?? null)
        : null;
    }
    return mode === 'call' || mode === 'bind' ? call.arguments[1] : call.arguments[0];
  })();
  const argNode = unwrapExpression(targetArg);
  if (argNode?.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const argVar = ASTUtils.findVariable(scope, argNode);
  if (argVar === null || !txVars.has(argVar)) {
    return false;
  }
  const callNode = unwrapParentWrappers(call);
  if (
    mode === 'bind' &&
    (callNode.parent?.type !== AST_NODE_TYPES.CallExpression || callNode.parent.callee !== callNode)
  ) {
    return false;
  }
  const enclosingNode =
    mode === 'bind' && callNode.parent ? unwrapParentWrappers(callNode.parent) : callNode;
  const parent = resolveEnclosingCall(enclosingNode);
  if (!parent) {
    return false;
  }
  const parseTarget = unwrapIndirectCall(parent.callee);
  return isBuiltinMethodRef(parseTarget.target, 'JSON', 'parse', scope);
};

const isObjectAssignArg = (
  call: TSESTree.CallExpression,
  scope: TSESLint.Scope.Scope,
  txNode: TSESTree.Node,
): boolean => {
  const { target, mode } = unwrapIndirectCall(call.callee);
  if (!isBuiltinMethodRef(target, 'Object', 'assign', scope)) {
    return false;
  }
  const normalizedTx = unwrapExpression(txNode);
  if (!normalizedTx) {
    return false;
  }
  if (mode === 'apply') {
    const argsList = unwrapExpression(call.arguments[1]);
    return (
      argsList?.type === AST_NODE_TYPES.ArrayExpression &&
      argsList.elements.some((el) => el !== null && unwrapExpression(el) === normalizedTx)
    );
  }
  const startIndex = mode === 'call' || mode === 'bind' ? 1 : 0;
  return call.arguments.slice(startIndex).some((arg) => unwrapExpression(arg) === normalizedTx);
};

const isStructuredCloneArg = (
  call: TSESTree.CallExpression,
  scope: TSESLint.Scope.Scope,
  txNode: TSESTree.Node,
): boolean => {
  const { target, mode } = unwrapIndirectCall(call.callee);
  if (!isStructuredCloneRef(target, scope)) {
    return false;
  }
  const normalizedTx = unwrapExpression(txNode);
  if (!normalizedTx) {
    return false;
  }
  if (mode === 'apply') {
    const argsList = unwrapExpression(call.arguments[1]);
    return (
      argsList?.type === AST_NODE_TYPES.ArrayExpression &&
      unwrapExpression(argsList.elements[0] ?? null) === normalizedTx
    );
  }
  const targetArg = mode === 'call' || mode === 'bind' ? call.arguments[1] : call.arguments[0];
  return unwrapExpression(targetArg) === normalizedTx;
};

const TRACKED_CTX_KEYS: ReadonlySet<string> = new Set(['tenantId', 'userId', 'role']);
const REQUIRED_CTX_KEYS: readonly string[] = ['tenantId', 'userId', 'role'];

const findRestElement = (pattern: TSESTree.ObjectPattern): TSESTree.RestElement | null => {
  for (const prop of pattern.properties) {
    if (prop.type === AST_NODE_TYPES.RestElement) {
      return prop;
    }
  }
  return null;
};

const mergeFieldVars = (
  target: Map<string, Set<TSESLint.Scope.Variable>>,
  key: string,
  vars: Iterable<TSESLint.Scope.Variable>,
): void => {
  const existing = target.get(key) ?? new Set<TSESLint.Scope.Variable>();
  for (const variable of vars) {
    existing.add(variable);
  }
  target.set(key, existing);
};

const extractDestructuredCtxFields = (
  pattern: TSESTree.ObjectPattern,
  sourceCode: Readonly<TSESLint.SourceCode>,
  boundary: TSESTree.Node,
): ReadonlyMap<string, ReadonlySet<TSESLint.Scope.Variable>> => {
  const fields = new Map<string, Set<TSESLint.Scope.Variable>>();
  for (const prop of pattern.properties) {
    if (prop.type !== AST_NODE_TYPES.Property) {
      continue;
    }
    const keyName = readPropertyKeyName(prop);
    if (keyName === null || !TRACKED_CTX_KEYS.has(keyName)) {
      continue;
    }
    const valueNode =
      prop.value.type === AST_NODE_TYPES.AssignmentPattern ? prop.value.left : prop.value;
    if (valueNode.type !== AST_NODE_TYPES.Identifier) {
      continue;
    }
    const variable = ASTUtils.findVariable(sourceCode.getScope(valueNode), valueNode);
    if (!variable) {
      continue;
    }
    mergeFieldVars(fields, keyName, [
      variable,
      ...collectConstAliases(variable, sourceCode, boundary),
    ]);
  }
  return fields;
};

const isMemberOfTxVar = (
  node: TSESTree.Expression,
  scope: TSESLint.Scope.Scope,
  txVars: ReadonlySet<TSESLint.Scope.Variable>,
  expectedKey: string,
): boolean => {
  if (node.type !== AST_NODE_TYPES.MemberExpression) {
    return false;
  }
  if (readMemberPropertyName(node) !== expectedKey) {
    return false;
  }
  const obj = unwrapExpression(node.object);
  if (obj?.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const objVar = ASTUtils.findVariable(scope, obj);
  return objVar !== null && txVars.has(objVar);
};

const inspectDestructuredReconstruction = (
  fields: ReadonlyMap<string, ReadonlySet<TSESLint.Scope.Variable>>,
  txVars: ReadonlySet<TSESLint.Scope.Variable>,
  extraCandidates: ReadonlySet<TSESTree.ObjectExpression>,
  boundary: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
  reportName: string,
  reportClone: (node: TSESTree.Node, name: string) => void,
): void => {
  const candidateObjects = new Set<TSESTree.ObjectExpression>(extraCandidates);
  const tenantVars = fields.get('tenantId');
  if (tenantVars) {
    for (const tenantVar of tenantVars) {
      for (const ref of tenantVar.references) {
        if (
          !ref.isRead() ||
          !ref.isValueReference ||
          !isNodeWithin(ref.identifier, boundary) ||
          isInsideTypeContext(ref.identifier)
        ) {
          continue;
        }
        const wrapped = unwrapParentWrappers(ref.identifier);
        const prop = wrapped.parent;
        if (
          prop?.type === AST_NODE_TYPES.Property &&
          prop.value === wrapped &&
          prop.parent?.type === AST_NODE_TYPES.ObjectExpression
        ) {
          candidateObjects.add(prop.parent);
        }
      }
    }
  }
  for (const objectExpr of candidateObjects) {
    const scope = sourceCode.getScope(objectExpr);
    const matchedKeys = new Set<string>();
    for (const prop of objectExpr.properties) {
      if (prop.type !== AST_NODE_TYPES.Property) {
        continue;
      }
      const keyName = readPropertyKeyName(prop);
      if (keyName === null || !TRACKED_CTX_KEYS.has(keyName)) {
        continue;
      }
      const valueNode = unwrapExpression(prop.value);
      if (!valueNode) {
        continue;
      }
      if (valueNode.type === AST_NODE_TYPES.Identifier) {
        const vars = fields.get(keyName);
        if (vars) {
          const refVar = ASTUtils.findVariable(scope, valueNode);
          if (refVar !== null && vars.has(refVar)) {
            matchedKeys.add(keyName);
          }
        }
      } else if (
        valueNode.type === AST_NODE_TYPES.MemberExpression &&
        isMemberOfTxVar(valueNode, scope, txVars, keyName)
      ) {
        matchedKeys.add(keyName);
      }
    }
    if (REQUIRED_CTX_KEYS.every((key) => matchedKeys.has(key))) {
      reportClone(objectExpr, reportName);
    }
  }
};

export const noClonedTxContextRule = createRule<[], 'clonedTxContext'>({
  name: 'no-cloned-tx-context',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow cloning the transaction AuthContext parameter via spread, Object.assign, structuredClone, JSON round-trip, or object reconstruction',
    },
    schema: [],
    messages: {
      clonedTxContext:
        "トランザクション用コンテキスト '{{name}}' をスプレッドや Object.assign / structuredClone で複製すると WeakMap の参照が切れてトランザクション外で実行されます。'{{name}}' をそのまま渡すか、必要なフィールド（tenantId / userId / role）だけを参照してください。",
    },
  },
  defaultOptions: [],
  create(context) {
    const normalized = normalizeFilename(context.filename);
    if (isTypeFile(normalized) || TEST_OR_DECL_FILE_PATTERN.test(normalized)) {
      return {};
    }
    const { sourceCode } = context;
    const reportedNodes = new Set<TSESTree.Node>();
    const trackedCallbacks = new Set<
      TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression | TSESTree.FunctionDeclaration
    >();

    const reportClone = (node: TSESTree.Node, name: string): void => {
      if (!reportedNodes.has(node)) {
        reportedNodes.add(node);
        context.report({ node, messageId: 'clonedTxContext', data: { name } });
      }
    };

    const inspectCallback = (
      fn:
        | TSESTree.ArrowFunctionExpression
        | TSESTree.FunctionExpression
        | TSESTree.FunctionDeclaration,
    ): void => {
      if (trackedCallbacks.has(fn) || fn.params.length === 0) {
        return;
      }
      trackedCallbacks.add(fn);
      const firstParam = fn.params[0];
      if (!firstParam) {
        return;
      }
      const paramTarget =
        firstParam.type === AST_NODE_TYPES.AssignmentPattern ? firstParam.left : firstParam;
      if (paramTarget.type === AST_NODE_TYPES.ObjectPattern) {
        const restElement = findRestElement(paramTarget);
        if (restElement) {
          const restName =
            restElement.argument.type === AST_NODE_TYPES.Identifier
              ? restElement.argument.name
              : 'txCtx';
          reportClone(restElement, restName);
        }
        const fields = extractDestructuredCtxFields(paramTarget, sourceCode, fn.body);
        inspectDestructuredReconstruction(
          fields,
          new Set<TSESLint.Scope.Variable>(),
          new Set<TSESTree.ObjectExpression>(),
          fn.body,
          sourceCode,
          'txCtx',
          reportClone,
        );
        return;
      }
      if (paramTarget.type !== AST_NODE_TYPES.Identifier) {
        return;
      }
      const txParamVar = sourceCode
        .getDeclaredVariables(fn)
        .find((variable) => variable.defs.some((def) => def.name === paramTarget));
      if (!txParamVar) {
        return;
      }
      const txVars = new Set<TSESLint.Scope.Variable>([
        txParamVar,
        ...collectConstAliases(txParamVar, sourceCode, fn.body),
      ]);
      const fieldVars = new Map<string, Set<TSESLint.Scope.Variable>>();
      const memberCandidates = new Set<TSESTree.ObjectExpression>();
      for (const candidateVar of txVars) {
        for (const ref of candidateVar.references) {
          if (
            !ref.isRead() ||
            !ref.isValueReference ||
            !isNodeWithin(ref.identifier, fn.body) ||
            isInsideTypeContext(ref.identifier)
          ) {
            continue;
          }
          const wrapped = unwrapParentWrappers(ref.identifier);
          const parent = wrapped.parent;
          if (!parent) {
            continue;
          }
          if (
            parent.type === AST_NODE_TYPES.SpreadElement &&
            parent.parent?.type === AST_NODE_TYPES.ObjectExpression
          ) {
            reportClone(parent, ref.identifier.name);
            continue;
          }
          if (
            parent.type === AST_NODE_TYPES.VariableDeclarator &&
            parent.init === wrapped &&
            parent.id.type === AST_NODE_TYPES.ObjectPattern
          ) {
            const restElement = findRestElement(parent.id);
            if (restElement) {
              reportClone(restElement, ref.identifier.name);
            }
            const extracted = extractDestructuredCtxFields(parent.id, sourceCode, fn.body);
            for (const [key, vars] of extracted) {
              mergeFieldVars(fieldVars, key, vars);
            }
            continue;
          }
          if (parent.type === AST_NODE_TYPES.MemberExpression && parent.object === wrapped) {
            const propName = readMemberPropertyName(parent);
            if (propName !== null && TRACKED_CTX_KEYS.has(propName)) {
              const memberWrapped = unwrapParentWrappers(parent);
              const memberParent = memberWrapped.parent;
              if (
                propName === 'tenantId' &&
                memberParent?.type === AST_NODE_TYPES.Property &&
                memberParent.value === memberWrapped &&
                memberParent.parent?.type === AST_NODE_TYPES.ObjectExpression
              ) {
                memberCandidates.add(memberParent.parent);
              } else if (
                memberParent?.type === AST_NODE_TYPES.VariableDeclarator &&
                memberParent.init === memberWrapped &&
                memberParent.id.type === AST_NODE_TYPES.Identifier &&
                memberParent.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
                memberParent.parent.kind === 'const'
              ) {
                const aliasVar = sourceCode.getDeclaredVariables(memberParent)[0];
                if (aliasVar) {
                  mergeFieldVars(fieldVars, propName, [
                    aliasVar,
                    ...collectConstAliases(aliasVar, sourceCode, fn.body),
                  ]);
                }
              }
            }
            continue;
          }
          const enclosingCall = resolveEnclosingCall(wrapped);
          if (enclosingCall) {
            const scope = sourceCode.getScope(enclosingCall);
            if (
              isObjectAssignArg(enclosingCall, scope, ref.identifier) ||
              isStructuredCloneArg(enclosingCall, scope, ref.identifier) ||
              isJsonParseOfStringify(enclosingCall, scope, txVars)
            ) {
              reportClone(enclosingCall, ref.identifier.name);
            }
          }
        }
      }
      inspectDestructuredReconstruction(
        fieldVars,
        txVars,
        memberCandidates,
        fn.body,
        sourceCode,
        txParamVar.name,
        reportClone,
      );
    };

    return {
      CallExpression(node) {
        const scope = sourceCode.getScope(node);
        const cbArg = readTxCallbackArgNode(node, scope);
        if (!cbArg) {
          return;
        }
        const callbacks = collectCallbackNodes(cbArg, scope);
        callbacks.forEach((cb) => {
          inspectCallback(cb);
        });
      },
    };
  },
});
