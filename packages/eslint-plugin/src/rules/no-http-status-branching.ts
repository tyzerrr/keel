import { ASTUtils, AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import {
  findObjectProperty,
  normalizeFilename,
  readMemberPropertyName,
  readStaticString,
} from '../ast.ts';
import { createRule } from '../create-rule.ts';

const WEB_SRC_PATTERN = /(?:^|\/)apps\/web\/src\//;
const API_CLIENT_PATTERN = /(?:^|\/)apps\/web\/src\/shared\/api-client\.[cm]?[jt]sx?$/;
const TEST_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

const COMPARISON_OPERATORS: ReadonlySet<string> = new Set([
  '===',
  '!==',
  '==',
  '!=',
  '<',
  '<=',
  '>',
  '>=',
]);

const MIN_HTTP_STATUS = 100;
const MAX_HTTP_STATUS = 599;
const STATUS_PROPERTY = 'status';

const isTargetFile = (filename: string): boolean => {
  const normalized = normalizeFilename(filename);
  return (
    WEB_SRC_PATTERN.test(normalized) &&
    !API_CLIENT_PATTERN.test(normalized) &&
    !TEST_FILE_PATTERN.test(normalized)
  );
};

const unwrapExpression = (node: TSESTree.Node): TSESTree.Node => {
  if (
    node.type === AST_NODE_TYPES.TSAsExpression ||
    node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
    node.type === AST_NODE_TYPES.TSNonNullExpression ||
    node.type === AST_NODE_TYPES.TSTypeAssertion ||
    node.type === AST_NODE_TYPES.ChainExpression
  ) {
    return unwrapExpression(node.expression);
  }
  return node;
};

const MAX_TRACK_DEPTH = 5;

const findConstVariable = (
  identifier: TSESTree.Identifier,
  scope: TSESLint.Scope.Scope,
): {
  readonly declarator: TSESTree.VariableDeclarator;
  readonly definition: TSESLint.Scope.Definition;
  readonly scope: TSESLint.Scope.Scope;
} | null => {
  const variable = ASTUtils.findVariable(scope, identifier);
  const definition = variable?.defs[0];
  if (
    variable === null ||
    definition === undefined ||
    definition.type !== 'Variable' ||
    definition.node.type !== AST_NODE_TYPES.VariableDeclarator ||
    definition.parent?.type !== AST_NODE_TYPES.VariableDeclaration ||
    definition.parent.kind !== 'const'
  ) {
    return null;
  }
  return { declarator: definition.node, definition, scope: variable.scope };
};

const isStatusMember = (node: TSESTree.Node): boolean =>
  node.type === AST_NODE_TYPES.MemberExpression && readMemberPropertyName(node) === STATUS_PROPERTY;

const readPatternKeyName = (property: TSESTree.Property): string | null =>
  !property.computed && property.key.type === AST_NODE_TYPES.Identifier
    ? property.key.name
    : readStaticString(property.key);

const readDestructuredPropertyKey = (nameNode: TSESTree.Node): string | null => {
  const parent = nameNode.parent;
  if (parent === undefined) {
    return null;
  }
  const candidate =
    parent.type === AST_NODE_TYPES.AssignmentPattern && parent.left === nameNode
      ? parent.parent
      : parent;
  if (
    candidate === undefined ||
    candidate.type !== AST_NODE_TYPES.Property ||
    candidate.parent?.type !== AST_NODE_TYPES.ObjectPattern
  ) {
    return null;
  }
  const valueNode =
    candidate.value.type === AST_NODE_TYPES.AssignmentPattern
      ? candidate.value.left
      : candidate.value;
  return valueNode === nameNode ? readPatternKeyName(candidate) : null;
};

const isGlobalNumberCoercion = (
  node: TSESTree.CallExpression,
  scope: TSESLint.Scope.Scope,
): boolean =>
  node.callee.type === AST_NODE_TYPES.Identifier &&
  node.callee.name === 'Number' &&
  node.arguments.length === 1 &&
  (ASTUtils.findVariable(scope, node.callee)?.defs.length ?? 0) === 0;

const isTrackedStatusIdentifier = (
  identifier: TSESTree.Identifier,
  scope: TSESLint.Scope.Scope,
  depth: number,
): boolean => {
  const variable = ASTUtils.findVariable(scope, identifier);
  const definition = variable?.defs[0];
  if (variable === null || definition === undefined) {
    return false;
  }
  if (definition.type === 'Parameter') {
    const isReassigned = variable.references.some(
      (reference) => reference.isWrite() && reference.identifier !== definition.name,
    );
    return !isReassigned && readDestructuredPropertyKey(definition.name) === STATUS_PROPERTY;
  }
  const found = findConstVariable(identifier, scope);
  if (found === null) {
    return false;
  }
  if (readDestructuredPropertyKey(found.definition.name) === STATUS_PROPERTY) {
    return true;
  }
  return (
    found.declarator.id.type === AST_NODE_TYPES.Identifier &&
    found.declarator.init !== null &&
    isTrackedStatus(found.declarator.init, found.scope, depth + 1)
  );
};

const isTrackedStatus = (node: TSESTree.Node, scope: TSESLint.Scope.Scope, depth = 0): boolean => {
  if (depth > MAX_TRACK_DEPTH) {
    return false;
  }
  const target = unwrapExpression(node);
  if (isStatusMember(target)) {
    return true;
  }
  if (target.type === AST_NODE_TYPES.UnaryExpression && target.operator === '+') {
    return isTrackedStatus(target.argument, scope, depth + 1);
  }
  if (target.type === AST_NODE_TYPES.CallExpression && isGlobalNumberCoercion(target, scope)) {
    const [first] = target.arguments;
    return (
      first !== undefined &&
      first.type !== AST_NODE_TYPES.SpreadElement &&
      isTrackedStatus(first, scope, depth + 1)
    );
  }
  if (target.type === AST_NODE_TYPES.LogicalExpression) {
    return target.operator === '&&'
      ? isTrackedStatus(target.right, scope, depth + 1)
      : isTrackedStatus(target.left, scope, depth + 1) ||
          isTrackedStatus(target.right, scope, depth + 1);
  }
  if (target.type === AST_NODE_TYPES.ConditionalExpression) {
    return (
      isTrackedStatus(target.consequent, scope, depth + 1) ||
      isTrackedStatus(target.alternate, scope, depth + 1)
    );
  }
  return (
    target.type === AST_NODE_TYPES.Identifier && isTrackedStatusIdentifier(target, scope, depth)
  );
};

const readHttpStatusLiteral = (node: TSESTree.Node): number | null => {
  const target = unwrapExpression(node);
  if (
    target.type === AST_NODE_TYPES.Literal &&
    typeof target.value === 'number' &&
    Number.isInteger(target.value) &&
    target.value >= MIN_HTTP_STATUS &&
    target.value <= MAX_HTTP_STATUS
  ) {
    return target.value;
  }
  return null;
};

const unwrapObjectExpression = (node: TSESTree.Node): TSESTree.ObjectExpression | null => {
  const target = unwrapExpression(node);
  if (target.type === AST_NODE_TYPES.ObjectExpression) {
    return target;
  }
  if (
    target.type !== AST_NODE_TYPES.CallExpression ||
    target.callee.type !== AST_NODE_TYPES.MemberExpression ||
    target.callee.object.type !== AST_NODE_TYPES.Identifier ||
    target.callee.object.name !== 'Object' ||
    readMemberPropertyName(target.callee) !== 'freeze'
  ) {
    return null;
  }
  const [first] = target.arguments;
  if (first === undefined || first.type === AST_NODE_TYPES.SpreadElement) {
    return null;
  }
  const inner = unwrapExpression(first);
  return inner.type === AST_NODE_TYPES.ObjectExpression ? inner : null;
};

const resolveConstObject = (
  node: TSESTree.Node,
  scope: TSESLint.Scope.Scope,
  depth: number,
): { readonly object: TSESTree.ObjectExpression; readonly scope: TSESLint.Scope.Scope } | null => {
  if (depth > MAX_TRACK_DEPTH) {
    return null;
  }
  const direct = unwrapObjectExpression(node);
  if (direct !== null) {
    return { object: direct, scope };
  }
  const target = unwrapExpression(node);
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  const found = findConstVariable(target, scope);
  if (
    found === null ||
    found.declarator.id.type !== AST_NODE_TYPES.Identifier ||
    found.declarator.init === null
  ) {
    return null;
  }
  return resolveConstObject(found.declarator.init, found.scope, depth + 1);
};

const readConstObjectStatus = (
  objectNode: TSESTree.Node,
  key: string,
  scope: TSESLint.Scope.Scope,
  depth: number,
): number | null => {
  const resolved = resolveConstObject(objectNode, scope, depth + 1);
  const property = resolved === null ? undefined : findObjectProperty(resolved.object, key);
  return property === undefined || resolved === null
    ? null
    : readHttpStatus(property.value, resolved.scope, depth + 1);
};

const readHttpStatus = (
  node: TSESTree.Node,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): number | null => {
  if (depth > MAX_TRACK_DEPTH) {
    return null;
  }
  const literal = readHttpStatusLiteral(node);
  if (literal !== null) {
    return literal;
  }
  const target = unwrapExpression(node);
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    const propertyName = readMemberPropertyName(target);
    return propertyName === null
      ? null
      : readConstObjectStatus(target.object, propertyName, scope, depth);
  }
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  const found = findConstVariable(target, scope);
  if (found === null || found.declarator.init === null) {
    return null;
  }
  if (found.declarator.id.type === AST_NODE_TYPES.Identifier) {
    return readHttpStatus(found.declarator.init, found.scope, depth + 1);
  }
  const destructuredKey = readDestructuredPropertyKey(found.definition.name);
  return destructuredKey !== null && found.declarator.id.type === AST_NODE_TYPES.ObjectPattern
    ? readConstObjectStatus(found.declarator.init, destructuredKey, found.scope, depth)
    : null;
};

const readStatusArrayElement = (
  node: TSESTree.Node,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): number | null => {
  if (depth > MAX_TRACK_DEPTH) {
    return null;
  }
  const target = unwrapExpression(node);
  if (target.type === AST_NODE_TYPES.Identifier) {
    const found = findConstVariable(target, scope);
    return found !== null &&
      found.declarator.id.type === AST_NODE_TYPES.Identifier &&
      found.declarator.init !== null
      ? readStatusArrayElement(found.declarator.init, found.scope, depth + 1)
      : null;
  }
  if (target.type !== AST_NODE_TYPES.ArrayExpression) {
    return null;
  }
  for (const element of target.elements) {
    if (element === null) {
      continue;
    }
    const status =
      element.type === AST_NODE_TYPES.SpreadElement
        ? readStatusArrayElement(element.argument, scope, depth + 1)
        : readHttpStatus(element, scope, depth + 1);
    if (status !== null) {
      return status;
    }
  }
  return null;
};

const readStatusSetElement = (
  node: TSESTree.Node,
  scope: TSESLint.Scope.Scope,
  depth: number,
): number | null => {
  const target = unwrapExpression(node);
  if (
    target.type !== AST_NODE_TYPES.NewExpression ||
    target.callee.type !== AST_NODE_TYPES.Identifier ||
    target.callee.name !== 'Set'
  ) {
    return null;
  }
  const [first] = target.arguments;
  return first === undefined || first.type === AST_NODE_TYPES.SpreadElement
    ? null
    : readStatusArrayElement(first, scope, depth + 1);
};

const readStatusCollection = (
  receiver: TSESTree.Node,
  method: 'includes' | 'has',
  scope: TSESLint.Scope.Scope,
  depth = 0,
): number | null => {
  if (depth > MAX_TRACK_DEPTH) {
    return null;
  }
  if (method === 'includes') {
    return readStatusArrayElement(receiver, scope, depth);
  }
  const direct = readStatusSetElement(receiver, scope, depth);
  if (direct !== null) {
    return direct;
  }
  const target = unwrapExpression(receiver);
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  const found = findConstVariable(target, scope);
  return found !== null &&
    found.declarator.id.type === AST_NODE_TYPES.Identifier &&
    found.declarator.init !== null
    ? readStatusCollection(found.declarator.init, method, found.scope, depth + 1)
    : null;
};

export const noHttpStatusBranchingRule = createRule({
  name: 'no-http-status-branching',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow branching on HTTP status integers in apps/web; branch on error.kind and error.code instead',
    },
    schema: [],
    messages: {
      noHttpStatusBranching:
        "HTTP ステータスコード ({{status}}) で分岐しないでください。error.kind と error.code ('ABORTED'・'ALREADY_EXISTS'・'UNAUTHENTICATED' など) で分岐してください。",
    },
  },
  create(context) {
    if (!isTargetFile(context.filename)) {
      return {};
    }

    const report = (node: TSESTree.Node, status: number): void => {
      context.report({ node, messageId: 'noHttpStatusBranching', data: { status } });
    };

    return {
      BinaryExpression(node) {
        if (!COMPARISON_OPERATORS.has(node.operator)) {
          return;
        }
        const scope = context.sourceCode.getScope(node);
        const rightStatus = isTrackedStatus(node.left, scope)
          ? readHttpStatus(node.right, scope)
          : null;
        const leftStatus = isTrackedStatus(node.right, scope)
          ? readHttpStatus(node.left, scope)
          : null;
        const status = rightStatus ?? leftStatus;
        if (status !== null) {
          report(node, status);
        }
      },
      SwitchStatement(node) {
        const scope = context.sourceCode.getScope(node);
        if (!isTrackedStatus(node.discriminant, scope)) {
          return;
        }
        for (const switchCase of node.cases) {
          const status = switchCase.test === null ? null : readHttpStatus(switchCase.test, scope);
          if (status !== null) {
            report(node.discriminant, status);
            return;
          }
        }
      },
      CallExpression(node) {
        const callee = unwrapExpression(node.callee);
        if (callee.type !== AST_NODE_TYPES.MemberExpression) {
          return;
        }
        const method = readMemberPropertyName(callee);
        const [first] = node.arguments;
        if ((method !== 'includes' && method !== 'has') || first === undefined) {
          return;
        }
        const scope = context.sourceCode.getScope(node);
        if (!isTrackedStatus(first, scope)) {
          return;
        }
        const status = readStatusCollection(callee.object, method, scope);
        if (status !== null) {
          report(node, status);
        }
      },
    };
  },
});
