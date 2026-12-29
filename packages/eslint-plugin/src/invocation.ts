import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { readMemberPropertyName } from './ast.ts';
import { climbWrappers, unwrapExpression } from './expression.ts';
import type { Invocation } from './invocation.type.ts';

const dropThisArgument = (
  args: readonly TSESTree.CallExpressionArgument[],
): Invocation['arguments'] =>
  args[0]?.type === AST_NODE_TYPES.SpreadElement ? null : args.slice(1);

const readArgumentList = (
  node: TSESTree.CallExpressionArgument | undefined,
): Invocation['arguments'] => {
  if (node === undefined) {
    return [];
  }
  const list = unwrapExpression(node);
  if (list.type !== AST_NODE_TYPES.ArrayExpression) {
    return null;
  }
  const elements = list.elements.filter((element) => element !== null);
  return elements.length === list.elements.length ? elements : null;
};

const readApplyArguments = (
  receiver: TSESTree.CallExpressionArgument | undefined,
  list: TSESTree.CallExpressionArgument | undefined,
): Invocation['arguments'] =>
  receiver?.type === AST_NODE_TYPES.SpreadElement ? null : readArgumentList(list);

const isReflectApply = (callee: TSESTree.MemberExpression): boolean => {
  const receiver = unwrapExpression(callee.object);
  return (
    receiver.type === AST_NODE_TYPES.Identifier &&
    receiver.name === 'Reflect' &&
    readMemberPropertyName(callee) === 'apply'
  );
};

const readMemberInvocation = (
  call: TSESTree.CallExpression,
  callee: TSESTree.MemberExpression,
): Invocation | null => {
  if (isReflectApply(callee)) {
    const [target, receiver, list] = call.arguments;
    return target === undefined || target.type === AST_NODE_TYPES.SpreadElement
      ? null
      : {
          kind: 'apply',
          callee: target,
          thisArgument: receiver ?? null,
          arguments: readApplyArguments(receiver, list),
        };
  }
  const method = readMemberPropertyName(callee);
  if (method === 'call' || method === 'bind') {
    return {
      kind: method,
      callee: callee.object,
      thisArgument: call.arguments[0] ?? null,
      arguments: dropThisArgument(call.arguments),
    };
  }
  if (method === 'apply') {
    const [receiver, list] = call.arguments;
    return {
      kind: 'apply',
      callee: callee.object,
      thisArgument: receiver ?? null,
      arguments: readApplyArguments(receiver, list),
    };
  }
  return null;
};

export const readInvocation = (call: TSESTree.CallExpression): Invocation => {
  const direct: Invocation = {
    kind: 'direct',
    callee: call.callee,
    thisArgument: null,
    arguments: call.arguments,
  };
  const callee = unwrapExpression(call.callee);
  if (callee.type === AST_NODE_TYPES.MemberExpression) {
    return readMemberInvocation(call, callee) ?? direct;
  }
  if (callee.type !== AST_NODE_TYPES.CallExpression) {
    return direct;
  }
  const inner = readInvocation(callee);
  return inner.kind === 'bind'
    ? {
        kind: 'bound',
        callee: inner.callee,
        thisArgument: inner.thisArgument,
        arguments: inner.arguments === null ? null : [...inner.arguments, ...call.arguments],
      }
    : direct;
};

export const isImmediatelyInvoked = (call: TSESTree.CallExpression): boolean => {
  const outermost = climbWrappers(call);
  const { parent } = outermost;
  return parent?.type === AST_NODE_TYPES.CallExpression && parent.callee === outermost;
};

export const hasSpreadBefore = (
  elements: readonly (TSESTree.Node | null)[],
  index: number,
): boolean =>
  index > 0 &&
  elements.slice(0, index).some((element) => element?.type === AST_NODE_TYPES.SpreadElement);
