import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { createRule } from '../create-rule.ts';
import { climbWrappers } from '../expression.ts';
import { isDeclarationFile, isTestFile, isWebSourceFile } from '../file-target.ts';
import { isUnresolved } from '../global-object.ts';
import {
  readResolvedMemberName,
  readResolvedPropertyKeyName,
  traceBindingTarget,
  traceOrigins,
} from '../origin.ts';
import type { ValueOrigin } from '../origin.type.ts';

const REQUEST_GLOBALS: ReadonlySet<string> = new Set([
  'fetch',
  'fetchLater',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
]);
const SEND_BEACON = 'sendBeacon';
const WINDOW_PROPERTIES: ReadonlySet<string | null> = new Set(['defaultView', 'contentWindow']);
const WINDOW_GLOBAL_NAMES: ReadonlySet<string | null> = new Set([
  'globalThis',
  'global',
  'window',
  'self',
  'top',
  'parent',
  'frames',
  'opener',
]);
const TRACE_OPTIONS = { mutable: true } as const;
const COMPARISON_OPERATORS: ReadonlySet<string> = new Set(['===', '!==', '==', '!=', 'in']);

const isTypeofOperand = (node: TSESTree.Node): boolean => {
  const { parent } = climbWrappers(node);
  return parent?.type === AST_NODE_TYPES.UnaryExpression && parent.operator === 'typeof';
};

const isTypePosition = (node: TSESTree.Node): boolean =>
  node.parent?.type === AST_NODE_TYPES.TSTypeQuery ||
  node.parent?.type === AST_NODE_TYPES.TSQualifiedName;

const isTraceableUse = (node: TSESTree.Node): boolean => {
  const outer = climbWrappers(node, { branches: true });
  const { parent } = outer;
  switch (parent?.type) {
    case AST_NODE_TYPES.MemberExpression:
      return parent.object === outer;
    case AST_NODE_TYPES.UnaryExpression:
      return parent.operator === 'typeof' || parent.operator === '!';
    case AST_NODE_TYPES.BinaryExpression:
      return COMPARISON_OPERATORS.has(parent.operator);
    case AST_NODE_TYPES.AssignmentPattern:
      return parent.right === outer;
    case AST_NODE_TYPES.VariableDeclarator:
    case AST_NODE_TYPES.AssignmentExpression:
    case AST_NODE_TYPES.LogicalExpression:
    case AST_NODE_TYPES.ConditionalExpression:
    case AST_NODE_TYPES.IfStatement:
    case AST_NODE_TYPES.ExpressionStatement:
      return true;
    default:
      return false;
  }
};

const isWriteTarget = (node: TSESTree.Node): boolean => {
  const { parent } = node;
  switch (parent?.type) {
    case AST_NODE_TYPES.AssignmentExpression:
    case AST_NODE_TYPES.AssignmentPattern:
      return parent.left === node;
    case AST_NODE_TYPES.Property:
      return parent.value === node && parent.parent.type === AST_NODE_TYPES.ObjectPattern;
    case AST_NODE_TYPES.RestElement:
      return true;
    default:
      return false;
  }
};

export const noRawWebRequestRule = createRule({
  name: 'no-raw-web-request',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow sending requests from apps/web/src without going through apiGet / apiMutation of @keel/ui',
    },
    schema: [],
    messages: {
      noRawWebRequest:
        'apps/web/src では {{name}} を直接使わないでください。取得は @keel/ui の apiGet、更新は apiMutation を features/<機能>/api.ts に書いて使ってください。/api/ の外への送信や常時接続が必要な場合は、@keel/ui に専用の関数を追加してください。',
      noDynamicGlobalAccess:
        'globalThis / window / self を静的に読めないキーで参照しないでください。fetch などの直接利用を検査できなくなります。window.localStorage のように名前を直接書いてください。',
      noEscapedGlobalObject:
        'globalThis / window / self を値として渡したり返したりしないでください。渡した先での fetch などの直接利用を検査できなくなります。window.localStorage のように、必要なプロパティだけを取り出して渡してください。',
    },
  },
  create(context) {
    const { filename, sourceCode } = context;
    if (!isWebSourceFile(filename) || isTestFile(filename) || isDeclarationFile(filename)) {
      return {};
    }

    const reportRequest = (node: TSESTree.Node, name: string): void => {
      context.report({ node, messageId: 'noRawWebRequest', data: { name } });
    };

    const isWindowOrigin = ({ node, path }: ValueOrigin): boolean => {
      const ownerIndex = path.findLastIndex((name) => WINDOW_PROPERTIES.has(name));
      if (ownerIndex !== -1) {
        return path.slice(ownerIndex + 1).every((name) => WINDOW_GLOBAL_NAMES.has(name));
      }
      return (
        node.type === AST_NODE_TYPES.Identifier &&
        [node.name, ...path].every((name) => WINDOW_GLOBAL_NAMES.has(name)) &&
        isUnresolved(node, sourceCode)
      );
    };

    const isRequestOrigin = ({ node, path }: ValueOrigin, name: string): boolean =>
      path.length === 0
        ? node.type === AST_NODE_TYPES.Identifier &&
          node.name === name &&
          isUnresolved(node, sourceCode)
        : path.at(-1) === name && isWindowOrigin({ node, path: path.slice(0, -1) });

    const isRawRequest = (name: string, origins: readonly ValueOrigin[]): boolean =>
      name === SEND_BEACON ||
      (REQUEST_GLOBALS.has(name) && origins.some((origin) => isRequestOrigin(origin, name)));

    const isWindow = (node: TSESTree.Node): boolean =>
      traceOrigins(node, sourceCode, TRACE_OPTIONS).some(isWindowOrigin);

    const isBoundToWindow = (target: TSESTree.Node): boolean =>
      traceBindingTarget(target, sourceCode, TRACE_OPTIONS).some(isWindowOrigin);

    const reportEscape = (node: TSESTree.Node): void => {
      context.report({ node, messageId: 'noEscapedGlobalObject' });
    };

    const checkGlobalObjectUse = (node: TSESTree.Node): void => {
      if (isWindow(node) && !isTraceableUse(node)) {
        reportEscape(node);
      }
    };

    const checkReference = ({ identifier }: TSESLint.Scope.Reference): void => {
      if (identifier.type !== AST_NODE_TYPES.Identifier || isTypePosition(identifier)) {
        return;
      }
      if (!REQUEST_GLOBALS.has(identifier.name) || !isUnresolved(identifier, sourceCode)) {
        checkGlobalObjectUse(identifier);
        return;
      }
      if (!isTypeofOperand(identifier)) {
        reportRequest(identifier, identifier.name);
      }
    };

    return {
      Program() {
        sourceCode.scopeManager?.scopes
          .flatMap(({ references }) => references)
          .filter((reference) => reference.isValueReference && reference.isRead())
          .forEach(checkReference);
      },
      MemberExpression(node) {
        const target = climbWrappers(node);
        if (isWriteTarget(target) && isBoundToWindow(target)) {
          reportEscape(node);
          return;
        }
        const name = readResolvedMemberName(node, sourceCode);
        if (name === null) {
          if (isWindow(node.object)) {
            context.report({ node, messageId: 'noDynamicGlobalAccess' });
          }
          return;
        }
        if (
          isRawRequest(name, traceOrigins(node, sourceCode, TRACE_OPTIONS)) &&
          !isTypeofOperand(node)
        ) {
          reportRequest(node, name);
          return;
        }
        checkGlobalObjectUse(node);
      },
      'ObjectPattern > Property'(property: TSESTree.Property) {
        const name = readResolvedPropertyKeyName(property, sourceCode);
        if (name === null) {
          if (isBoundToWindow(property.parent)) {
            context.report({ node: property, messageId: 'noDynamicGlobalAccess' });
          }
          return;
        }
        if (isRawRequest(name, traceBindingTarget(property.value, sourceCode, TRACE_OPTIONS))) {
          reportRequest(property, name);
        }
      },
      'ExportNamedDeclaration > VariableDeclaration'(node: TSESTree.VariableDeclaration) {
        sourceCode.scopeManager
          ?.getDeclaredVariables(node)
          .flatMap(({ identifiers }) => identifiers)
          .filter(isWindow)
          .forEach(reportEscape);
      },
    };
  },
});
