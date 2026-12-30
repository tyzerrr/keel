import { AST_NODE_TYPES, ASTUtils, TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { createRule } from '../create-rule.ts';
import { unwrapExpression } from '../expression.ts';
import { extractRelativeSegment, isTestFile, isWebSourceFile } from '../file-target.ts';
import { isGlobalReference } from '../global-object.ts';
import {
  listPossibleInvocations,
  reachesOrigin,
  readResolvedPropertyKeyName,
  traceOrigins,
} from '../origin.ts';
import type { ValueOrigin } from '../origin.type.ts';

const API_CLIENT_RELATIVE_PATTERN = /^shared\/api-client\.[cm]?[jt]sx?$/;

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

const isReassignedParameter = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const target = unwrapExpression(node);
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = ASTUtils.findVariable(sourceCode.getScope(target), target);
  const [definition] = variable?.defs ?? [];
  return (
    variable !== null &&
    definition?.type === TSESLint.Scope.DefinitionType.Parameter &&
    variable.references.some(
      (reference) => reference.isWrite() && reference.identifier !== definition.name,
    )
  );
};

const findPatternBinding = (
  pattern: TSESTree.ObjectPattern,
  path: ValueOrigin['path'],
  sourceCode: Readonly<TSESLint.SourceCode>,
): TSESTree.Identifier | null => {
  const [key, ...rest] = path;
  if (key === undefined || key === null) {
    return null;
  }
  for (const property of pattern.properties) {
    if (
      property.type !== AST_NODE_TYPES.Property ||
      readResolvedPropertyKeyName(property, sourceCode) !== key
    ) {
      continue;
    }
    const target =
      property.value.type === AST_NODE_TYPES.AssignmentPattern
        ? property.value.left
        : property.value;
    if (rest.length === 0) {
      return target.type === AST_NODE_TYPES.Identifier ? target : null;
    }
    if (target.type === AST_NODE_TYPES.ObjectPattern) {
      return findPatternBinding(target, rest, sourceCode);
    }
  }
  return null;
};

const readParameterPattern = (node: TSESTree.Node): TSESTree.ObjectPattern | null => {
  if (node.type === AST_NODE_TYPES.ObjectPattern) {
    return node;
  }
  const assignment = node.type === AST_NODE_TYPES.AssignmentPattern ? node : node.parent;
  return assignment?.type === AST_NODE_TYPES.AssignmentPattern &&
    (assignment === node || assignment.right === node) &&
    assignment.left.type === AST_NODE_TYPES.ObjectPattern
    ? assignment.left
    : null;
};

const isReassignedParameterOrigin = (
  { node, path }: ValueOrigin,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const pattern = readParameterPattern(node);
  const binding = pattern === null ? null : findPatternBinding(pattern, path, sourceCode);
  return binding !== null && isReassignedParameter(binding, sourceCode);
};

const isTrackedStatus = (node: TSESTree.Node, sourceCode: Readonly<TSESLint.SourceCode>): boolean =>
  !isReassignedParameter(node, sourceCode) &&
  reachesOrigin(
    traceOrigins(node, sourceCode),
    (origin) =>
      origin.path.at(-1) === STATUS_PROPERTY && !isReassignedParameterOrigin(origin, sourceCode),
    (originNode) => {
      if (originNode.type === AST_NODE_TYPES.UnaryExpression && originNode.operator === '+') {
        return isReassignedParameter(originNode.argument, sourceCode)
          ? []
          : traceOrigins(originNode.argument, sourceCode);
      }
      if (originNode.type === AST_NODE_TYPES.CallExpression) {
        return listPossibleInvocations(originNode, sourceCode).flatMap((invocation) => {
          const first = invocation.arguments?.[0];
          return invocation.kind !== 'bind' &&
            first !== undefined &&
            first.type !== AST_NODE_TYPES.SpreadElement &&
            !isReassignedParameter(first, sourceCode) &&
            isGlobalReference(invocation.callee, sourceCode, ['Number'])
            ? traceOrigins(first, sourceCode)
            : [];
        });
      }
      return [];
    },
  );

const readHttpStatusLiteral = (node: TSESTree.Node): number | null =>
  node.type === AST_NODE_TYPES.Literal &&
  typeof node.value === 'number' &&
  Number.isInteger(node.value) &&
  node.value >= MIN_HTTP_STATUS &&
  node.value <= MAX_HTTP_STATUS
    ? node.value
    : null;

const readHttpStatus = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): number | null => {
  for (const { node: originNode, path } of traceOrigins(node, sourceCode)) {
    if (path.length === 0) {
      const literal = readHttpStatusLiteral(originNode);
      if (literal !== null) {
        return literal;
      }
    }
  }
  return null;
};

const readStatusArrayElement = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
  visited: ReadonlySet<TSESTree.Node> = new Set(),
): number | null => {
  if (visited.has(node)) {
    return null;
  }
  const nextVisited = new Set([...visited, node]);
  for (const { node: originNode, path } of traceOrigins(node, sourceCode)) {
    if (path.length > 0 || originNode.type !== AST_NODE_TYPES.ArrayExpression) {
      continue;
    }
    for (const element of originNode.elements) {
      if (element === null) {
        continue;
      }
      const status =
        element.type === AST_NODE_TYPES.SpreadElement
          ? readStatusArrayElement(element.argument, sourceCode, nextVisited)
          : readHttpStatus(element, sourceCode);
      if (status !== null) {
        return status;
      }
    }
  }
  return null;
};

const readCollectionStatus = (
  receiverOrigins: readonly ValueOrigin[],
  method: 'includes' | 'has',
  sourceCode: Readonly<TSESLint.SourceCode>,
): number | null => {
  for (const { node, path } of receiverOrigins) {
    if (path.length > 0) {
      continue;
    }
    if (method === 'includes' && node.type === AST_NODE_TYPES.ArrayExpression) {
      const status = readStatusArrayElement(node, sourceCode);
      if (status !== null) {
        return status;
      }
    }
    if (
      method === 'has' &&
      node.type === AST_NODE_TYPES.NewExpression &&
      isGlobalReference(node.callee, sourceCode, ['Set'])
    ) {
      const [first] = node.arguments;
      if (first !== undefined && first.type !== AST_NODE_TYPES.SpreadElement) {
        const status = readStatusArrayElement(first, sourceCode);
        if (status !== null) {
          return status;
        }
      }
    }
  }
  return null;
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
    const relativeWebPath = extractRelativeSegment(context.filename, 'apps/web/src/');
    if (
      !isWebSourceFile(context.filename) ||
      relativeWebPath === null ||
      API_CLIENT_RELATIVE_PATTERN.test(relativeWebPath) ||
      isTestFile(context.filename)
    ) {
      return {};
    }

    const { sourceCode } = context;

    const report = (node: TSESTree.Node, status: number): void => {
      context.report({ node, messageId: 'noHttpStatusBranching', data: { status } });
    };

    return {
      BinaryExpression(node) {
        if (!COMPARISON_OPERATORS.has(node.operator)) {
          return;
        }
        const rightStatus = isTrackedStatus(node.left, sourceCode)
          ? readHttpStatus(node.right, sourceCode)
          : null;
        const leftStatus = isTrackedStatus(node.right, sourceCode)
          ? readHttpStatus(node.left, sourceCode)
          : null;
        const status = rightStatus ?? leftStatus;
        if (status !== null) {
          report(node, status);
        }
      },
      SwitchStatement(node) {
        if (!isTrackedStatus(node.discriminant, sourceCode)) {
          return;
        }
        for (const switchCase of node.cases) {
          const status =
            switchCase.test === null ? null : readHttpStatus(switchCase.test, sourceCode);
          if (status !== null) {
            report(node.discriminant, status);
            return;
          }
        }
      },
      CallExpression(node) {
        for (const invocation of listPossibleInvocations(node, sourceCode)) {
          if (invocation.kind === 'bind') {
            continue;
          }
          const first = invocation.arguments?.[0];
          if (first === undefined || !isTrackedStatus(first, sourceCode)) {
            continue;
          }
          const thisOrigins =
            invocation.kind !== 'direct' && invocation.thisArgument !== null
              ? traceOrigins(invocation.thisArgument, sourceCode)
              : [];
          for (const origin of traceOrigins(invocation.callee, sourceCode)) {
            const method = origin.path.at(-1);
            if (method !== 'includes' && method !== 'has') {
              continue;
            }
            const receiverOrigins: readonly ValueOrigin[] = [
              { node: origin.node, path: origin.path.slice(0, -1) },
              ...thisOrigins,
            ];
            const status = readCollectionStatus(receiverOrigins, method, sourceCode);
            if (status !== null) {
              report(node, status);
              return;
            }
          }
        }
      },
    };
  },
});
