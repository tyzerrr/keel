import { ASTUtils, AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readMemberPropertyName } from '../ast.js';
import { createRule } from '../create-rule.js';

const WEB_SRC_PATTERN = /(?:^|\/)apps\/web\/src\//;
const API_CLIENT_PATTERN = /(?:^|\/)apps\/web\/src\/shared\/api-client\.[^/]+$/;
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

const findConstDeclarator = (
  identifier: TSESTree.Identifier,
  scope: TSESLint.Scope.Scope,
): TSESTree.VariableDeclarator | null => {
  const definition = ASTUtils.findVariable(scope, identifier.name)?.defs[0];
  if (
    definition === undefined ||
    definition.type !== 'Variable' ||
    definition.node.type !== AST_NODE_TYPES.VariableDeclarator ||
    definition.parent?.type !== AST_NODE_TYPES.VariableDeclaration ||
    definition.parent.kind !== 'const'
  ) {
    return null;
  }
  return definition.node;
};

const isStatusMember = (node: TSESTree.Node): boolean =>
  node.type === AST_NODE_TYPES.MemberExpression && readMemberPropertyName(node) === STATUS_PROPERTY;

const readPatternKeyName = (property: TSESTree.Property): string | null => {
  if (!property.computed && property.key.type === AST_NODE_TYPES.Identifier) {
    return property.key.name;
  }
  if (property.key.type === AST_NODE_TYPES.Literal && typeof property.key.value === 'string') {
    return property.key.value;
  }
  return null;
};

const isDestructuredStatus = (
  declarator: TSESTree.VariableDeclarator,
  identifier: TSESTree.Identifier,
): boolean =>
  declarator.id.type === AST_NODE_TYPES.ObjectPattern &&
  declarator.id.properties.some(
    (property) =>
      property.type === AST_NODE_TYPES.Property &&
      readPatternKeyName(property) === STATUS_PROPERTY &&
      property.value.type === AST_NODE_TYPES.Identifier &&
      property.value.name === identifier.name,
  );

const isTrackedStatus = (node: TSESTree.Node, scope: TSESLint.Scope.Scope): boolean => {
  const target = unwrapExpression(node);
  if (isStatusMember(target)) {
    return true;
  }
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const declarator = findConstDeclarator(target, scope);
  if (declarator === null) {
    return false;
  }
  if (isDestructuredStatus(declarator, target)) {
    return true;
  }
  return (
    declarator.id.type === AST_NODE_TYPES.Identifier &&
    declarator.init !== null &&
    isStatusMember(unwrapExpression(declarator.init))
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

const readHttpStatus = (node: TSESTree.Node, scope: TSESLint.Scope.Scope): number | null => {
  const literal = readHttpStatusLiteral(node);
  if (literal !== null) {
    return literal;
  }
  const target = unwrapExpression(node);
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  const declarator = findConstDeclarator(target, scope);
  if (
    declarator === null ||
    declarator.id.type !== AST_NODE_TYPES.Identifier ||
    declarator.init === null
  ) {
    return null;
  }
  return readHttpStatusLiteral(declarator.init);
};

const readStatusArrayElement = (
  node: TSESTree.Node,
  scope: TSESLint.Scope.Scope,
): number | null => {
  const target = unwrapExpression(node);
  if (target.type !== AST_NODE_TYPES.ArrayExpression) {
    return null;
  }
  for (const element of target.elements) {
    if (element !== null && element.type !== AST_NODE_TYPES.SpreadElement) {
      const status = readHttpStatus(element, scope);
      if (status !== null) {
        return status;
      }
    }
  }
  return null;
};

const readStatusSetElement = (node: TSESTree.Node, scope: TSESLint.Scope.Scope): number | null => {
  const target = unwrapExpression(node);
  if (
    target.type !== AST_NODE_TYPES.NewExpression ||
    target.callee.type !== AST_NODE_TYPES.Identifier ||
    target.callee.name !== 'Set'
  ) {
    return null;
  }
  const [first] = target.arguments;
  return first === undefined ? null : readStatusArrayElement(first, scope);
};

const readStatusCollection = (
  receiver: TSESTree.Node,
  method: string,
  scope: TSESLint.Scope.Scope,
): number | null => {
  const read = method === 'includes' ? readStatusArrayElement : readStatusSetElement;
  const direct = read(receiver, scope);
  if (direct !== null) {
    return direct;
  }
  const target = unwrapExpression(receiver);
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  const declarator = findConstDeclarator(target, scope);
  if (
    declarator === null ||
    declarator.id.type !== AST_NODE_TYPES.Identifier ||
    declarator.init === null
  ) {
    return null;
  }
  return read(declarator.init, scope);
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
