import { AST_NODE_TYPES, ASTUtils, TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { readMemberPropertyName, readPropertyKeyName } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { climbWrappers, unwrapExpression } from '../expression.ts';
import {
  isSamePath,
  reachesOrigin,
  readModuleExport,
  readTypeModulePath,
  traceBindingTarget,
  traceOrigins,
} from '../origin.ts';
import type { TraceOptions, ValueOrigin } from '../origin.type.ts';

const TRACE_OPTIONS: TraceOptions = { mutable: true };
const PROCESS_MODULES: ReadonlySet<string> = new Set(['node:process', 'process']);
const UTILITY_WRAPPERS: ReadonlySet<string> = new Set(['Readonly', 'Partial', 'Required']);
const GLOBAL_ROOTS: ReadonlySet<string> = new Set(['globalThis', 'global', 'window', 'self']);

const isStaticStringLiteralKey = (node: TSESTree.Node): boolean => {
  const target = unwrapExpression(node, { wrappers: 'checked' });
  return target.type === AST_NODE_TYPES.Literal && typeof target.value === 'string';
};

const isPureWriteOrDelete = (member: TSESTree.MemberExpression): boolean => {
  const outermost = climbWrappers(member);
  const { parent } = outermost;
  if (!parent) {
    return false;
  }
  if (
    parent.type === AST_NODE_TYPES.AssignmentExpression &&
    parent.operator === '=' &&
    parent.left === outermost
  ) {
    return true;
  }
  if (
    parent.type === AST_NODE_TYPES.UnaryExpression &&
    parent.operator === 'delete' &&
    parent.argument === outermost
  ) {
    return true;
  }
  return (
    (parent.type === AST_NODE_TYPES.ForInStatement ||
      parent.type === AST_NODE_TYPES.ForOfStatement) &&
    parent.left === outermost
  );
};

const readEntityNameParts = (name: TSESTree.EntityName): readonly string[] | null => {
  if (name.type === AST_NODE_TYPES.Identifier) {
    return [name.name];
  }
  if (name.type === AST_NODE_TYPES.TSQualifiedName) {
    const left = readEntityNameParts(name.left);
    return left === null ? null : [...left, name.right.name];
  }
  return null;
};

const readLeftmostIdentifier = (name: TSESTree.EntityName): TSESTree.Identifier | null => {
  if (name.type === AST_NODE_TYPES.Identifier) {
    return name;
  }
  return name.type === AST_NODE_TYPES.TSQualifiedName ? readLeftmostIdentifier(name.left) : null;
};

const stripLeadingGlobals = (parts: readonly string[]): readonly string[] => {
  const start = parts.findIndex((part) => !GLOBAL_ROOTS.has(part));
  return start === -1 ? [] : parts.slice(start);
};

const findLocalTypeDef = (
  identifier: TSESTree.Identifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
): TSESTree.TSTypeAliasDeclaration | TSESTree.TSInterfaceDeclaration | null => {
  const definitions =
    ASTUtils.findVariable(sourceCode.getScope(identifier), identifier)?.defs ?? [];
  const typeDef = definitions.find(
    (definition) =>
      definition.type === TSESLint.Scope.DefinitionType.Type &&
      (definition.node.type === AST_NODE_TYPES.TSTypeAliasDeclaration ||
        definition.node.type === AST_NODE_TYPES.TSInterfaceDeclaration),
  );
  if (
    typeDef?.node.type === AST_NODE_TYPES.TSTypeAliasDeclaration ||
    typeDef?.node.type === AST_NODE_TYPES.TSInterfaceDeclaration
  ) {
    return typeDef.node;
  }
  return null;
};

const isTypeOnlyImport = (node: TSESTree.Node): boolean =>
  ((node.type === AST_NODE_TYPES.ImportSpecifier ||
    node.type === AST_NODE_TYPES.TSImportEqualsDeclaration) &&
    node.importKind === 'type') ||
  (node.parent?.type === AST_NODE_TYPES.ImportDeclaration && node.parent.importKind === 'type');

const isDeclarableNode = ASTUtils.isNodeOfTypes([
  AST_NODE_TYPES.TSDeclareFunction,
  AST_NODE_TYPES.ClassDeclaration,
  AST_NODE_TYPES.TSModuleDeclaration,
  AST_NODE_TYPES.TSEnumDeclaration,
]);

const isAmbientDefinition = ({ node, parent }: TSESLint.Scope.Definition): boolean =>
  (isDeclarableNode(node) && node.declare) ||
  (parent?.type === AST_NODE_TYPES.VariableDeclaration && parent.declare);

const hasValueDefinition = (scope: TSESLint.Scope.Scope | null, name: string): boolean => {
  if (scope === null) {
    return false;
  }
  const hasLocalValue = (scope.set.get(name)?.defs ?? []).some(
    (definition) =>
      definition.type !== TSESLint.Scope.DefinitionType.Type &&
      !isTypeOnlyImport(definition.node) &&
      !isAmbientDefinition(definition),
  );
  return hasLocalValue || hasValueDefinition(scope.upper, name);
};

const isUnresolvedGlobal = (
  identifier: TSESTree.Identifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => !hasValueDefinition(sourceCode.getScope(identifier), identifier.name);

const isProcessEnvTypeName = (
  typeName: TSESTree.EntityName,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const modulePath = readTypeModulePath(typeName, sourceCode);
  if (
    modulePath !== null &&
    (isSamePath(modulePath.path, ['ProcessEnv']) ||
      isSamePath(modulePath.path, ['NodeJS', 'ProcessEnv']))
  ) {
    return true;
  }
  const rawParts = readEntityNameParts(typeName);
  const root = readLeftmostIdentifier(typeName);
  if (rawParts === null || root === null) {
    return false;
  }
  const parts = stripLeadingGlobals(rawParts);
  if (!isSamePath(parts, ['NodeJS', 'ProcessEnv'])) {
    return false;
  }
  const definitions = ASTUtils.findVariable(sourceCode.getScope(root), root)?.defs ?? [];
  return definitions.every(isAmbientDefinition);
};

const isProcessEnvValue = (
  origin: ValueOrigin,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const { node, path } = origin;
  const moduleExport = readModuleExport(origin);
  if (
    moduleExport !== null &&
    PROCESS_MODULES.has(moduleExport.source) &&
    ((moduleExport.name === 'env' && moduleExport.path.length === 0) ||
      (moduleExport.name === 'default' && isSamePath(moduleExport.path, ['env'])))
  ) {
    return true;
  }
  if (node.type !== AST_NODE_TYPES.Identifier || !isUnresolvedGlobal(node, sourceCode)) {
    return false;
  }
  const names = [node.name, ...path];
  const start = names.findIndex((name) => name === null || !GLOBAL_ROOTS.has(name));
  return isSamePath(start === -1 ? [] : names.slice(start), ['process', 'env']);
};

const isTypeQueryProcessEnv = (
  query: TSESTree.TSTypeQuery,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  if (query.exprName.type === AST_NODE_TYPES.TSImportType) {
    return false;
  }
  const rawParts = readEntityNameParts(query.exprName);
  const root = readLeftmostIdentifier(query.exprName);
  if (rawParts === null || root === null) {
    return false;
  }
  return traceOrigins(root, sourceCode, TRACE_OPTIONS).some((origin) =>
    isProcessEnvValue({ ...origin, path: [...origin.path, ...rawParts.slice(1)] }, sourceCode),
  );
};

const readSignatureKeyName = (key: TSESTree.PropertyName, computed: boolean): string | null => {
  if (computed) {
    const target = unwrapExpression(key, { wrappers: 'checked' });
    return target.type === AST_NODE_TYPES.Literal && typeof target.value === 'string'
      ? target.value
      : null;
  }
  if (key.type === AST_NODE_TYPES.Identifier) {
    return key.name;
  }
  return key.type === AST_NODE_TYPES.Literal ? String(key.value) : null;
};

const readPropertyType = (
  members: readonly TSESTree.TypeElement[],
  key: string,
): TSESTree.TypeNode | null => {
  for (const member of members) {
    if (
      member.type === AST_NODE_TYPES.TSPropertySignature &&
      readSignatureKeyName(member.key, member.computed) === key
    ) {
      return member.typeAnnotation?.typeAnnotation ?? null;
    }
  }
  return null;
};

const isProcessEnvType = (
  typeNode: TSESTree.TypeNode | null | undefined,
  path: ValueOrigin['path'],
  sourceCode: Readonly<TSESLint.SourceCode>,
  visited: ReadonlySet<TSESTree.Node> = new Set(),
): boolean => {
  if (!typeNode || visited.has(typeNode)) {
    return false;
  }
  const nextVisited = new Set([...visited, typeNode]);
  switch (typeNode.type) {
    case AST_NODE_TYPES.TSUnionType:
    case AST_NODE_TYPES.TSIntersectionType:
      return typeNode.types.some((member) =>
        isProcessEnvType(member, path, sourceCode, nextVisited),
      );
    case AST_NODE_TYPES.TSTypeQuery:
      return path.length === 0 && isTypeQueryProcessEnv(typeNode, sourceCode);
    case AST_NODE_TYPES.TSTypeLiteral: {
      const [key, ...rest] = path;
      if (key === undefined || key === null) {
        return false;
      }
      return isProcessEnvType(
        readPropertyType(typeNode.members, key),
        rest,
        sourceCode,
        nextVisited,
      );
    }
    case AST_NODE_TYPES.TSTypeReference: {
      if (path.length === 0 && isProcessEnvTypeName(typeNode.typeName, sourceCode)) {
        return true;
      }
      if (typeNode.typeName.type !== AST_NODE_TYPES.Identifier) {
        return false;
      }
      const localDef = findLocalTypeDef(typeNode.typeName, sourceCode);
      if (localDef === null && UTILITY_WRAPPERS.has(typeNode.typeName.name)) {
        return isProcessEnvType(typeNode.typeArguments?.params[0], path, sourceCode, nextVisited);
      }
      if (localDef?.type === AST_NODE_TYPES.TSTypeAliasDeclaration) {
        return isProcessEnvType(localDef.typeAnnotation, path, sourceCode, nextVisited);
      }
      if (localDef?.type === AST_NODE_TYPES.TSInterfaceDeclaration) {
        const [key, ...rest] = path;
        if (key !== undefined && key !== null) {
          const propType = readPropertyType(localDef.body.body, key);
          if (isProcessEnvType(propType, rest, sourceCode, nextVisited)) {
            return true;
          }
        }
        return localDef.extends.some((clause) => {
          if (clause.expression.type !== AST_NODE_TYPES.Identifier) {
            return false;
          }
          const parentDef = findLocalTypeDef(clause.expression, sourceCode);
          return (
            parentDef?.type === AST_NODE_TYPES.TSInterfaceDeclaration &&
            key !== undefined &&
            key !== null &&
            isProcessEnvType(
              readPropertyType(parentDef.body.body, key),
              rest,
              sourceCode,
              nextVisited,
            )
          );
        });
      }
      return false;
    }
    default:
      return false;
  }
};

const readBindingAnnotationType = (node: TSESTree.Node): TSESTree.TypeNode | null => {
  if (
    node.type === AST_NODE_TYPES.Identifier ||
    node.type === AST_NODE_TYPES.ObjectPattern ||
    node.type === AST_NODE_TYPES.ArrayPattern ||
    node.type === AST_NODE_TYPES.RestElement
  ) {
    return node.typeAnnotation?.typeAnnotation ?? null;
  }
  if (node.type === AST_NODE_TYPES.AssignmentPattern) {
    return readBindingAnnotationType(node.left);
  }
  return null;
};

const hasProcessEnvBindingAnnotation = (
  target: TSESTree.Node,
  path: ValueOrigin['path'],
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  if (isProcessEnvType(readBindingAnnotationType(target), path, sourceCode)) {
    return true;
  }
  const { parent } = target;
  if (!parent) {
    return false;
  }
  if (parent.type === AST_NODE_TYPES.AssignmentPattern && parent.left === target) {
    return hasProcessEnvBindingAnnotation(parent, path, sourceCode);
  }
  if (parent.type === AST_NODE_TYPES.Property && parent.value === target) {
    const key = readPropertyKeyName(parent);
    return hasProcessEnvBindingAnnotation(parent.parent, [key, ...path], sourceCode);
  }
  return false;
};

const hasSurroundingProcessEnvWrapper = (
  node: TSESTree.Node,
  path: ValueOrigin['path'],
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const { parent } = node;
  if (!parent) {
    return false;
  }
  if (
    (parent.type === AST_NODE_TYPES.TSAsExpression ||
      parent.type === AST_NODE_TYPES.TSSatisfiesExpression ||
      parent.type === AST_NODE_TYPES.TSTypeAssertion) &&
    parent.expression === node
  ) {
    return (
      isProcessEnvType(parent.typeAnnotation, path, sourceCode) ||
      hasSurroundingProcessEnvWrapper(parent, path, sourceCode)
    );
  }
  if (
    (parent.type === AST_NODE_TYPES.TSNonNullExpression ||
      parent.type === AST_NODE_TYPES.ChainExpression ||
      parent.type === AST_NODE_TYPES.TSInstantiationExpression) &&
    parent.expression === node
  ) {
    return hasSurroundingProcessEnvWrapper(parent, path, sourceCode);
  }
  if (parent.type === AST_NODE_TYPES.SequenceExpression && parent.expressions.at(-1) === node) {
    return hasSurroundingProcessEnvWrapper(parent, path, sourceCode);
  }
  return false;
};

const readReturnTypeOfFunction = (
  callee: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): readonly TSESTree.TypeNode[] =>
  traceOrigins(callee, sourceCode, TRACE_OPTIONS).flatMap(({ node, path }) => {
    if (path.length > 0) {
      return [];
    }
    if (
      node.type === AST_NODE_TYPES.ArrowFunctionExpression ||
      node.type === AST_NODE_TYPES.FunctionExpression ||
      node.type === AST_NODE_TYPES.FunctionDeclaration
    ) {
      return node.returnType ? [node.returnType.typeAnnotation] : [];
    }
    if (node.type === AST_NODE_TYPES.Identifier) {
      const defs = ASTUtils.findVariable(sourceCode.getScope(node), node)?.defs ?? [];
      return defs.flatMap((def) =>
        def.node.type === AST_NODE_TYPES.FunctionDeclaration && def.node.returnType
          ? [def.node.returnType.typeAnnotation]
          : [],
      );
    }
    return [];
  });

const isProcessEnvOrigin = (
  origin: ValueOrigin,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const { node, path } = origin;
  if (hasSurroundingProcessEnvWrapper(node, path, sourceCode)) {
    return true;
  }
  if (isProcessEnvValue(origin, sourceCode)) {
    return true;
  }
  if (hasProcessEnvBindingAnnotation(node, path, sourceCode)) {
    return true;
  }
  if (node.type === AST_NODE_TYPES.Identifier) {
    const definitions = ASTUtils.findVariable(sourceCode.getScope(node), node)?.defs ?? [];
    if (
      definitions.some((definition) =>
        hasProcessEnvBindingAnnotation(definition.name, path, sourceCode),
      )
    ) {
      return true;
    }
  }
  if (node.type === AST_NODE_TYPES.CallExpression) {
    return readReturnTypeOfFunction(node.callee, sourceCode).some((returnType) =>
      isProcessEnvType(returnType, path, sourceCode),
    );
  }
  return false;
};

const expandObjectSpreads = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): readonly ValueOrigin[] =>
  node.type === AST_NODE_TYPES.ObjectExpression
    ? node.properties.flatMap((property) =>
        property.type === AST_NODE_TYPES.SpreadElement
          ? traceOrigins(property.argument, sourceCode, TRACE_OPTIONS)
          : [],
      )
    : [];

const isEnvOrigins = (
  origins: readonly ValueOrigin[],
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean =>
  reachesOrigin(
    origins,
    (origin) => isProcessEnvOrigin(origin, sourceCode),
    (inner) => expandObjectSpreads(inner, sourceCode),
  );

const readStableReferencePath = (
  rawNode: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): {
  readonly root: TSESLint.Scope.Variable | string;
  readonly segments: readonly string[];
} | null => {
  const node = unwrapExpression(rawNode, { wrappers: 'checked' });
  if (node.type === AST_NODE_TYPES.Identifier) {
    const variable = ASTUtils.findVariable(sourceCode.getScope(node), node);
    if (variable !== null && !isUnresolvedGlobal(node, sourceCode)) {
      const hasReassignment = variable.references.some(
        (reference) => reference.isWrite() && reference.init !== true,
      );
      return hasReassignment ? null : { root: variable, segments: [] };
    }
    return { root: node.name, segments: [] };
  }
  if (node.type === AST_NODE_TYPES.MemberExpression && !node.optional) {
    const propName = node.computed
      ? isStaticStringLiteralKey(node.property)
        ? readMemberPropertyName(node)
        : null
      : readMemberPropertyName(node);
    if (propName === null) {
      return null;
    }
    const base = readStableReferencePath(node.object, sourceCode);
    if (base === null) {
      return null;
    }
    if (
      typeof base.root === 'string' &&
      GLOBAL_ROOTS.has(base.root) &&
      base.segments.length === 0
    ) {
      return { root: propName, segments: [] };
    }
    return { root: base.root, segments: [...base.segments, propName] };
  }
  return null;
};

const isSameStableReference = (
  left: TSESTree.Node,
  right: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const leftPath = readStableReferencePath(left, sourceCode);
  const rightPath = readStableReferencePath(right, sourceCode);
  return (
    leftPath !== null &&
    rightPath !== null &&
    leftPath.root === rightPath.root &&
    leftPath.segments.length === rightPath.segments.length &&
    leftPath.segments.every((segment, index) => segment === rightPath.segments[index])
  );
};

const isDirectObjectHasOwnCall = (
  rawNode: TSESTree.Node,
  accessObj: TSESTree.Node,
  accessKey: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const node = unwrapExpression(rawNode, { wrappers: 'checked' });
  if (node.type !== AST_NODE_TYPES.CallExpression || node.optional || node.arguments.length !== 2) {
    return false;
  }
  const [firstArg, secondArg] = node.arguments;
  if (
    !firstArg ||
    !secondArg ||
    firstArg.type === AST_NODE_TYPES.SpreadElement ||
    secondArg.type === AST_NODE_TYPES.SpreadElement
  ) {
    return false;
  }
  const callee = unwrapExpression(node.callee, { wrappers: 'checked' });
  if (callee.type !== AST_NODE_TYPES.MemberExpression || callee.optional) {
    return false;
  }
  const methodName = callee.computed
    ? isStaticStringLiteralKey(callee.property)
      ? readMemberPropertyName(callee)
      : null
    : readMemberPropertyName(callee);
  if (methodName !== 'hasOwn') {
    return false;
  }
  const objectRef = readStableReferencePath(callee.object, sourceCode);
  if (objectRef === null || objectRef.root !== 'Object' || objectRef.segments.length > 0) {
    return false;
  }
  return (
    isSameStableReference(firstArg, accessObj, sourceCode) &&
    isSameStableReference(secondArg, accessKey, sourceCode)
  );
};

const readBooleanComparison = (
  node: TSESTree.BinaryExpression,
): { readonly expr: TSESTree.Node; readonly expected: boolean } | null => {
  if (node.operator !== '===' && node.operator !== '!==') {
    return null;
  }
  const left = unwrapExpression(node.left, { wrappers: 'checked' });
  const right = unwrapExpression(node.right, { wrappers: 'checked' });
  const invert = node.operator === '!==';
  if (right.type === AST_NODE_TYPES.Literal && typeof right.value === 'boolean') {
    return { expr: node.left, expected: invert ? !right.value : right.value };
  }
  if (left.type === AST_NODE_TYPES.Literal && typeof left.value === 'boolean') {
    return { expr: node.right, expected: invert ? !left.value : left.value };
  }
  return null;
};

const guaranteesHasOwnWhenTruthy = (
  rawExpr: TSESTree.Node,
  accessObj: TSESTree.Node,
  accessKey: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const expr = unwrapExpression(rawExpr, { wrappers: 'checked' });
  if (isDirectObjectHasOwnCall(expr, accessObj, accessKey, sourceCode)) {
    return true;
  }
  if (expr.type === AST_NODE_TYPES.UnaryExpression && expr.operator === '!') {
    return guaranteesHasOwnWhenFalsy(expr.argument, accessObj, accessKey, sourceCode);
  }
  if (expr.type === AST_NODE_TYPES.LogicalExpression) {
    if (expr.operator === '&&') {
      return (
        guaranteesHasOwnWhenTruthy(expr.left, accessObj, accessKey, sourceCode) ||
        guaranteesHasOwnWhenTruthy(expr.right, accessObj, accessKey, sourceCode)
      );
    }
    if (expr.operator === '||') {
      return (
        guaranteesHasOwnWhenTruthy(expr.left, accessObj, accessKey, sourceCode) &&
        guaranteesHasOwnWhenTruthy(expr.right, accessObj, accessKey, sourceCode)
      );
    }
  }
  if (expr.type === AST_NODE_TYPES.BinaryExpression) {
    const cmp = readBooleanComparison(expr);
    if (cmp !== null) {
      return cmp.expected
        ? guaranteesHasOwnWhenTruthy(cmp.expr, accessObj, accessKey, sourceCode)
        : guaranteesHasOwnWhenFalsy(cmp.expr, accessObj, accessKey, sourceCode);
    }
  }
  return false;
};

const guaranteesHasOwnWhenFalsy = (
  rawExpr: TSESTree.Node,
  accessObj: TSESTree.Node,
  accessKey: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const expr = unwrapExpression(rawExpr, { wrappers: 'checked' });
  if (expr.type === AST_NODE_TYPES.UnaryExpression && expr.operator === '!') {
    return guaranteesHasOwnWhenTruthy(expr.argument, accessObj, accessKey, sourceCode);
  }
  if (expr.type === AST_NODE_TYPES.LogicalExpression) {
    if (expr.operator === '||') {
      return (
        guaranteesHasOwnWhenFalsy(expr.left, accessObj, accessKey, sourceCode) ||
        guaranteesHasOwnWhenFalsy(expr.right, accessObj, accessKey, sourceCode)
      );
    }
    if (expr.operator === '&&') {
      return (
        guaranteesHasOwnWhenFalsy(expr.left, accessObj, accessKey, sourceCode) &&
        guaranteesHasOwnWhenFalsy(expr.right, accessObj, accessKey, sourceCode)
      );
    }
  }
  if (expr.type === AST_NODE_TYPES.BinaryExpression) {
    const cmp = readBooleanComparison(expr);
    if (cmp !== null) {
      return cmp.expected
        ? guaranteesHasOwnWhenFalsy(cmp.expr, accessObj, accessKey, sourceCode)
        : guaranteesHasOwnWhenTruthy(cmp.expr, accessObj, accessKey, sourceCode);
    }
  }
  return false;
};

const alwaysTerminates = (statement: TSESTree.Statement): boolean => {
  switch (statement.type) {
    case AST_NODE_TYPES.ReturnStatement:
    case AST_NODE_TYPES.ThrowStatement:
    case AST_NODE_TYPES.BreakStatement:
    case AST_NODE_TYPES.ContinueStatement:
      return true;
    case AST_NODE_TYPES.BlockStatement:
      return statement.body.some(alwaysTerminates);
    case AST_NODE_TYPES.IfStatement:
      return (
        statement.alternate !== null &&
        alwaysTerminates(statement.consequent) &&
        alwaysTerminates(statement.alternate)
      );
    default:
      return false;
  }
};

const hasPrecedingExitGuard = (
  statements: readonly TSESTree.Statement[],
  currentStatement: TSESTree.Node,
  accessObj: TSESTree.Node,
  accessKey: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const currentIndex = statements.findIndex((statement) => statement === currentStatement);
  if (currentIndex <= 0) {
    return false;
  }
  return statements.slice(0, currentIndex).some((previous) => {
    if (previous.type !== AST_NODE_TYPES.IfStatement) {
      return false;
    }
    if (
      alwaysTerminates(previous.consequent) &&
      guaranteesHasOwnWhenFalsy(previous.test, accessObj, accessKey, sourceCode)
    ) {
      return true;
    }
    return (
      previous.alternate !== null &&
      alwaysTerminates(previous.alternate) &&
      guaranteesHasOwnWhenTruthy(previous.test, accessObj, accessKey, sourceCode)
    );
  });
};

const isGuardedByHasOwn = (
  startNode: TSESTree.Node,
  accessObj: TSESTree.Node,
  accessKey: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const checkFrom = (child: TSESTree.Node): boolean => {
    const { parent } = child;
    if (!parent || ASTUtils.isFunction(parent)) {
      return false;
    }
    if (parent.type === AST_NODE_TYPES.LogicalExpression && parent.right === child) {
      if (
        parent.operator === '&&' &&
        guaranteesHasOwnWhenTruthy(parent.left, accessObj, accessKey, sourceCode)
      ) {
        return true;
      }
      if (
        parent.operator === '||' &&
        guaranteesHasOwnWhenFalsy(parent.left, accessObj, accessKey, sourceCode)
      ) {
        return true;
      }
    }
    if (parent.type === AST_NODE_TYPES.ConditionalExpression) {
      if (
        parent.consequent === child &&
        guaranteesHasOwnWhenTruthy(parent.test, accessObj, accessKey, sourceCode)
      ) {
        return true;
      }
      if (
        parent.alternate === child &&
        guaranteesHasOwnWhenFalsy(parent.test, accessObj, accessKey, sourceCode)
      ) {
        return true;
      }
    }
    if (parent.type === AST_NODE_TYPES.IfStatement) {
      if (
        parent.consequent === child &&
        guaranteesHasOwnWhenTruthy(parent.test, accessObj, accessKey, sourceCode)
      ) {
        return true;
      }
      if (
        parent.alternate === child &&
        guaranteesHasOwnWhenFalsy(parent.test, accessObj, accessKey, sourceCode)
      ) {
        return true;
      }
    }
    if (
      (parent.type === AST_NODE_TYPES.BlockStatement || parent.type === AST_NODE_TYPES.Program) &&
      hasPrecedingExitGuard(parent.body, child, accessObj, accessKey, sourceCode)
    ) {
      return true;
    }
    if (
      parent.type === AST_NODE_TYPES.SwitchCase &&
      hasPrecedingExitGuard(parent.consequent, child, accessObj, accessKey, sourceCode)
    ) {
      return true;
    }
    return checkFrom(parent);
  };
  return checkFrom(startNode);
};

const readDestructuredObjectExpression = (
  pattern: TSESTree.ObjectPattern,
): TSESTree.Node | null => {
  const { parent } = pattern;
  if (parent?.type === AST_NODE_TYPES.VariableDeclarator && parent.id === pattern) {
    return parent.init;
  }
  if (parent?.type === AST_NODE_TYPES.AssignmentExpression && parent.left === pattern) {
    return parent.right;
  }
  return null;
};

export const noDynamicEnvLookupRule = createRule<[], 'noDynamicEnvLookup'>({
  name: 'no-dynamic-env-lookup',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow dynamic key reads on process.env and NodeJS.ProcessEnv values without an Object.hasOwn guard',
    },
    schema: [],
    messages: {
      noDynamicEnvLookup:
        '環境変数オブジェクトへの動的なキーでの読み取りは、未設定のキーに対して Object.prototype 由来の値（toString / __proto__ 等）を返す恐れがあります。先に Object.hasOwn(env, key) で所有プロパティであることを確かめるか、渡せる環境変数名を z.enum([...]) で限定して固定キーで参照してください。',
    },
  },
  defaultOptions: [],
  create(context) {
    const { sourceCode } = context;

    return {
      MemberExpression(node) {
        if (
          !node.computed ||
          isStaticStringLiteralKey(node.property) ||
          isPureWriteOrDelete(node)
        ) {
          return;
        }
        const origins = traceOrigins(node.object, sourceCode, TRACE_OPTIONS);
        if (!isEnvOrigins(origins, sourceCode)) {
          return;
        }
        if (isGuardedByHasOwn(node, node.object, node.property, sourceCode)) {
          return;
        }
        context.report({ node, messageId: 'noDynamicEnvLookup' });
      },
      'ObjectPattern > Property[computed=true]'(node: TSESTree.Property) {
        if (isStaticStringLiteralKey(node.key)) {
          return;
        }
        const pattern = node.parent;
        if (pattern.type !== AST_NODE_TYPES.ObjectPattern) {
          return;
        }
        const isEnv =
          hasProcessEnvBindingAnnotation(pattern, [], sourceCode) ||
          isEnvOrigins(traceBindingTarget(pattern, sourceCode, TRACE_OPTIONS), sourceCode);
        if (!isEnv) {
          return;
        }
        const targetExpr = readDestructuredObjectExpression(pattern);
        if (targetExpr !== null && isGuardedByHasOwn(node, targetExpr, node.key, sourceCode)) {
          return;
        }
        context.report({ node, messageId: 'noDynamicEnvLookup' });
      },
    };
  },
});
