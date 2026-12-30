import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { readPropertyKeyName } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { isE2eSpecFile, listMethodReceiverOrigins, listStaticStrings } from '../e2e-spec.ts';
import { climbWrappers, unwrapExpression } from '../expression.ts';
import { hasSpreadBefore } from '../invocation.ts';
import { traceOrigins } from '../origin.ts';
import type { TraceOptions } from '../origin.type.ts';

const TRACE_OPTIONS: TraceOptions = { mutable: true };

const NEW_KEY_METHODS: ReadonlySet<string> = new Set(['newIdempotencyKey']);
const API_REQUEST_METHODS: ReadonlySet<string> = new Set(['apiRequest']);
const IDEMPOTENCY_KEY_PROPERTY = 'idempotencyKey';

const LOOP_TYPES: ReadonlySet<AST_NODE_TYPES> = new Set([
  AST_NODE_TYPES.ForStatement,
  AST_NODE_TYPES.ForInStatement,
  AST_NODE_TYPES.ForOfStatement,
  AST_NODE_TYPES.WhileStatement,
  AST_NODE_TYPES.DoWhileStatement,
]);

const CARRIER_TYPES: ReadonlySet<AST_NODE_TYPES> = new Set([
  AST_NODE_TYPES.Property,
  AST_NODE_TYPES.ObjectExpression,
  AST_NODE_TYPES.ArrayExpression,
  AST_NODE_TYPES.SpreadElement,
]);

const isInRepeatableScope = (node: TSESTree.Node, declarator: TSESTree.Node): boolean => {
  const { parent } = node;
  if (
    !parent ||
    (parent.range[0] <= declarator.range[0] && declarator.range[1] <= parent.range[1])
  ) {
    return false;
  }
  return (
    ASTUtils.isFunction(parent) ||
    LOOP_TYPES.has(parent.type) ||
    isInRepeatableScope(parent, declarator)
  );
};

const climbCarriers = (node: TSESTree.Node): TSESTree.Node => {
  const outer = climbWrappers(node);
  return outer.parent && CARRIER_TYPES.has(outer.parent.type) ? climbCarriers(outer.parent) : outer;
};

const escapesToOtherCall = (
  declarator: TSESTree.VariableDeclarator,
  sourceCode: Readonly<TSESLint.SourceCode>,
  visited: Set<TSESTree.VariableDeclarator> = new Set(),
): boolean => {
  if (visited.has(declarator)) {
    return false;
  }
  visited.add(declarator);
  return sourceCode.getDeclaredVariables(declarator).some(({ references }) =>
    references.some((reference) => {
      if (!reference.isRead()) {
        return false;
      }
      const { parent } = climbCarriers(reference.identifier);
      if (parent?.type === AST_NODE_TYPES.VariableDeclarator) {
        return escapesToOtherCall(parent, sourceCode, visited);
      }
      if (parent?.type === AST_NODE_TYPES.CallExpression) {
        return listMethodReceiverOrigins(parent, API_REQUEST_METHODS, sourceCode).length === 0;
      }
      return !(parent?.type === AST_NODE_TYPES.UnaryExpression && parent.operator === 'void');
    }),
  );
};

const listObjectPropertyValues = (
  node: TSESTree.Node,
  propertyName: string,
  sourceCode: Readonly<TSESLint.SourceCode>,
  visited: Set<TSESTree.Node> = new Set(),
): readonly TSESTree.Node[] =>
  traceOrigins(node, sourceCode, TRACE_OPTIONS).flatMap((origin) => {
    if (
      origin.path.length > 0 ||
      origin.node.type !== AST_NODE_TYPES.ObjectExpression ||
      visited.has(origin.node)
    ) {
      return [];
    }
    visited.add(origin.node);
    const found: TSESTree.Node[] = [];
    for (const property of origin.node.properties.toReversed()) {
      if (property.type === AST_NODE_TYPES.SpreadElement) {
        found.push(
          ...listObjectPropertyValues(property.argument, propertyName, sourceCode, visited),
        );
        continue;
      }
      const keyName =
        readPropertyKeyName(property) ??
        (property.computed ? (listStaticStrings(property.key, sourceCode)[0] ?? null) : null);
      if (keyName === propertyName) {
        return [...found, property.value];
      }
    }
    return found;
  });

export const noInconsistentIdempotencyKeyInE2eRule = createRule<
  [],
  'unusedOrSingleUseKey' | 'mixedMethodKey'
>({
  name: 'no-inconsistent-idempotency-key-in-e2e',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow single-use or cross-method reuse of qa.newIdempotencyKey() values in E2E specs',
    },
    schema: [],
    messages: {
      unusedOrSingleUseKey:
        '作った Idempotency-Key が再送に使われていません。同じキーを 2 回以上の qa.apiRequest に渡してください。再送を確かめないなら、idempotencyKey を省いて自動生成のキーを使ってください。',
      mixedMethodKey:
        '同じ Idempotency-Key を別のメソッドに使い回しています。基盤はキーをメソッドとパスごとに区別するため、操作ごとに qa.newIdempotencyKey() で別のキーを作ってください。',
    },
  },
  defaultOptions: [],
  create(context) {
    if (!isE2eSpecFile(context.filename)) {
      return {};
    }
    const { sourceCode } = context;
    const declaratorByKeyCall = new Map<TSESTree.CallExpression, TSESTree.VariableDeclarator>();
    const usagesByKeyCall = new Map<
      TSESTree.CallExpression,
      { readonly callNode: TSESTree.CallExpression; readonly methods: readonly string[] }[]
    >();

    return {
      VariableDeclarator(node) {
        if (node.id.type !== AST_NODE_TYPES.Identifier || node.init === null) {
          return;
        }
        const init = unwrapExpression(node.init);
        if (init.type !== AST_NODE_TYPES.CallExpression) {
          return;
        }
        if (listMethodReceiverOrigins(init, NEW_KEY_METHODS, sourceCode).length === 0) {
          return;
        }
        declaratorByKeyCall.set(init, node);
        if (!usagesByKeyCall.has(init)) {
          usagesByKeyCall.set(init, []);
        }
      },
      CallExpression(node) {
        const apiCalls = listMethodReceiverOrigins(node, API_REQUEST_METHODS, sourceCode);
        if (apiCalls.length === 0) {
          return;
        }

        const matchedKeyCalls = new Set<TSESTree.CallExpression>();
        const methodSet = new Set<string>();

        for (const { args } of apiCalls) {
          if (args === null) {
            continue;
          }
          if (!hasSpreadBefore(args, 0) && args[0] !== undefined) {
            for (const method of listStaticStrings(args[0], sourceCode)) {
              methodSet.add(method.toUpperCase());
            }
          }
          if (hasSpreadBefore(args, 2) || args[2] === undefined) {
            continue;
          }
          const valueNodes = listObjectPropertyValues(
            args[2],
            IDEMPOTENCY_KEY_PROPERTY,
            sourceCode,
          );
          for (const valueNode of valueNodes) {
            for (const origin of traceOrigins(valueNode, sourceCode, TRACE_OPTIONS)) {
              if (origin.path.length !== 0 || origin.node.type !== AST_NODE_TYPES.CallExpression) {
                continue;
              }
              if (
                !usagesByKeyCall.has(origin.node) &&
                listMethodReceiverOrigins(origin.node, NEW_KEY_METHODS, sourceCode).length > 0
              ) {
                usagesByKeyCall.set(origin.node, []);
              }
              if (usagesByKeyCall.has(origin.node)) {
                matchedKeyCalls.add(origin.node);
              }
            }
          }
        }

        const methods = methodSet.size === 1 && matchedKeyCalls.size === 1 ? [...methodSet] : [];
        for (const keyCall of matchedKeyCalls) {
          usagesByKeyCall.get(keyCall)?.push({ callNode: node, methods });
        }
      },
      'Program:exit'() {
        for (const [keyCall, usages] of usagesByKeyCall) {
          if (usages.length <= 1) {
            const declarator = declaratorByKeyCall.get(keyCall);
            if (
              declarator === undefined ||
              usages.some(({ callNode }) => isInRepeatableScope(callNode, declarator)) ||
              escapesToOtherCall(declarator, sourceCode)
            ) {
              continue;
            }
            context.report({ node: declarator, messageId: 'unusedOrSingleUseKey' });
            continue;
          }
          const baseMethod = usages.flatMap(({ methods }) => methods)[0];
          if (baseMethod === undefined) {
            continue;
          }
          for (const { callNode, methods } of usages) {
            if (methods.some((method) => method !== baseMethod)) {
              context.report({ node: callNode, messageId: 'mixedMethodKey' });
            }
          }
        }
      },
    };
  },
});
