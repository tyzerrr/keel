import { ASTUtils, AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readMemberPropertyName, readStaticString } from '../ast.js';
import { createRule } from '../create-rule.js';

const TEST_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const COMPONENT_NAME_PATTERN = /^[A-Z]/;
const HOOK_NAME_PATTERN = /^use[A-Z0-9]/;
const SINGLE_QUERY_HOOK_PATTERN = /^use(?:Suspense)?(?:Infinite)?Query$/;
const MULTI_QUERY_HOOK_PATTERN = /^use(?:Suspense)?(?:Infinite)?Queries$/;
const NON_NEGATIVE_INTEGER_PATTERN = /^(?:0|[1-9]\d*)$/;
const REF_NAME_PATTERN = /^ref$|Ref$/;
const NAVIGATION_RECEIVER_PATTERN = /^(?:router|history|toast)$|(?:Router|History|Toast)$/;
const MAX_TRACE_DEPTH = 5;
const REF_CURRENT_KEY = 'current';
const QUERY_DATA_KEY = 'data';
const STATE_VALUE_INDEX = '0';
const ARRAY_REST_STEP = '...';

const ARRAY_MUTATORS: ReadonlySet<string> = new Set([
  'push',
  'pop',
  'shift',
  'unshift',
  'splice',
  'sort',
  'reverse',
  'fill',
  'copyWithin',
]);
const STATE_HOOKS: ReadonlySet<string> = new Set([
  'useState',
  'useReducer',
  'useOptimistic',
  'useActionState',
]);
const COMPONENT_WRAPPERS: ReadonlySet<string> = new Set(['memo', 'forwardRef']);
const ITEM_CALLBACK_METHODS: ReadonlySet<string> = new Set(['forEach', 'map', 'filter']);
const QUERY_DATA_UPDATERS: ReadonlySet<string> = new Set(['setQueryData', 'setQueriesData']);

const PROPS_LABEL = 'props';
const STATE_LABEL = 'state';
const QUERY_LABEL = 'query';
const USE_MEMO_LABEL = 'useMemo';
const QUERY_RESULT_LABEL = 'queryResult';
const QUERY_RESULT_LIST_LABEL = 'queryResultList';
const STATE_TUPLE_LABEL = 'stateTuple';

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

const climbExpressionWrappers = (node: TSESTree.Node): TSESTree.Node => {
  const parent = node.parent;
  if (
    parent !== undefined &&
    (parent.type === AST_NODE_TYPES.TSAsExpression ||
      parent.type === AST_NODE_TYPES.TSSatisfiesExpression ||
      parent.type === AST_NODE_TYPES.TSNonNullExpression ||
      parent.type === AST_NODE_TYPES.TSTypeAssertion ||
      parent.type === AST_NODE_TYPES.ChainExpression) &&
    parent.expression === node
  ) {
    return climbExpressionWrappers(parent);
  }
  return node;
};

const contains = (outer: TSESTree.Node, inner: TSESTree.Node): boolean =>
  outer.range[0] <= inner.range[0] && inner.range[1] <= outer.range[1];

const readCalleeName = (callee: TSESTree.Node): string | null => {
  const target = unwrapExpression(callee);
  if (target.type === AST_NODE_TYPES.Identifier) {
    return target.name;
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    return readMemberPropertyName(target);
  }
  return null;
};

const readLastName = (node: TSESTree.Node): string | null => {
  const target = unwrapExpression(node);
  if (target.type === AST_NODE_TYPES.Identifier) {
    return target.name;
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    return readMemberPropertyName(target);
  }
  return null;
};

const readMemberKey = (member: TSESTree.MemberExpression): string | null => {
  const name = readMemberPropertyName(member);
  if (name !== null) {
    return name;
  }
  return member.computed &&
    member.property.type === AST_NODE_TYPES.Literal &&
    typeof member.property.value === 'number'
    ? String(member.property.value)
    : null;
};

const readPatternPropertyKey = (property: TSESTree.Property): string | null => {
  if (!property.computed && property.key.type === AST_NODE_TYPES.Identifier) {
    return property.key.name;
  }
  if (
    property.key.type === AST_NODE_TYPES.Literal &&
    (typeof property.key.value === 'string' || typeof property.key.value === 'number')
  ) {
    return String(property.key.value);
  }
  return readStaticString(property.key);
};

const isRefCurrentStep = (previousName: string | null, key: string | null): boolean =>
  key === REF_CURRENT_KEY && REF_NAME_PATTERN.test(previousName ?? '');

const isRefCurrentPath = (node: TSESTree.Node): boolean => {
  const target = unwrapExpression(node);
  if (target.type !== AST_NODE_TYPES.MemberExpression) {
    return false;
  }
  return (
    isRefCurrentStep(readLastName(target.object), readMemberPropertyName(target)) ||
    isRefCurrentPath(target.object)
  );
};

const readPatternSteps = (
  pattern: TSESTree.Node,
  name: TSESTree.Node,
): readonly (string | null)[] | null => {
  if (pattern === name) {
    return [];
  }
  if (pattern.type === AST_NODE_TYPES.AssignmentPattern) {
    return readPatternSteps(pattern.left, name);
  }
  if (pattern.type === AST_NODE_TYPES.ObjectPattern) {
    for (const property of pattern.properties) {
      if (property.type === AST_NODE_TYPES.RestElement) {
        const rest = readPatternSteps(property.argument, name);
        if (rest !== null) {
          return rest;
        }
        continue;
      }
      const steps = readPatternSteps(property.value, name);
      if (steps !== null) {
        return [readPatternPropertyKey(property), ...steps];
      }
    }
    return null;
  }
  if (pattern.type === AST_NODE_TYPES.ArrayPattern) {
    for (const [index, element] of pattern.elements.entries()) {
      if (element === null) {
        continue;
      }
      if (element.type === AST_NODE_TYPES.RestElement) {
        const rest = readPatternSteps(element.argument, name);
        if (rest !== null) {
          return [ARRAY_REST_STEP, ...rest];
        }
        continue;
      }
      const steps = readPatternSteps(element, name);
      if (steps !== null) {
        return [String(index), ...steps];
      }
    }
  }
  return null;
};

const stepOrigin = (
  origin: { readonly label: string; readonly fromParameter: boolean },
  key: string | null,
): { readonly label: string; readonly fromParameter: boolean } | null => {
  const { fromParameter } = origin;
  if (origin.label === STATE_TUPLE_LABEL) {
    return key === STATE_VALUE_INDEX ? { label: STATE_LABEL, fromParameter } : null;
  }
  if (origin.label === QUERY_RESULT_LABEL) {
    return key === QUERY_DATA_KEY ? { label: QUERY_LABEL, fromParameter } : null;
  }
  if (origin.label === QUERY_RESULT_LIST_LABEL) {
    if (key === QUERY_DATA_KEY) {
      return { label: QUERY_LABEL, fromParameter };
    }
    if (key === ARRAY_REST_STEP) {
      return origin;
    }
    return key === null || NON_NEGATIVE_INTEGER_PATTERN.test(key)
      ? { label: QUERY_RESULT_LABEL, fromParameter }
      : null;
  }
  return origin;
};

const stepPatternOrigin = (
  origin: { readonly label: string; readonly fromParameter: boolean },
  steps: readonly (string | null)[],
  previousName: string | null,
): { readonly label: string; readonly fromParameter: boolean } | null => {
  const [key, ...rest] = steps;
  if (key === undefined) {
    return origin;
  }
  if (isRefCurrentStep(previousName, key)) {
    return null;
  }
  const next = stepOrigin(origin, key);
  return next === null ? null : stepPatternOrigin(next, rest, key);
};

const elementOriginOf = (receiver: {
  readonly label: string;
  readonly fromParameter: boolean;
}): { readonly label: string; readonly fromParameter: boolean } | null => {
  if (receiver.label === QUERY_RESULT_LIST_LABEL) {
    return { label: QUERY_RESULT_LABEL, fromParameter: true };
  }
  if (receiver.label === QUERY_RESULT_LABEL || receiver.label === STATE_TUPLE_LABEL) {
    return null;
  }
  return { label: receiver.label, fromParameter: true };
};

const reportableLabelOf = (label: string): string | null => {
  if (label === QUERY_RESULT_LABEL || label === STATE_TUPLE_LABEL) {
    return null;
  }
  return label === QUERY_RESULT_LIST_LABEL ? QUERY_LABEL : label;
};

const classifyHookCall = (
  call: TSESTree.CallExpression,
): { readonly label: string; readonly fromParameter: boolean } | null => {
  const calleeName = readCalleeName(call.callee) ?? '';
  if (STATE_HOOKS.has(calleeName)) {
    return { label: STATE_TUPLE_LABEL, fromParameter: false };
  }
  if (calleeName === 'useMemo') {
    return { label: USE_MEMO_LABEL, fromParameter: false };
  }
  if (SINGLE_QUERY_HOOK_PATTERN.test(calleeName)) {
    return { label: QUERY_RESULT_LABEL, fromParameter: false };
  }
  return MULTI_QUERY_HOOK_PATTERN.test(calleeName)
    ? { label: QUERY_RESULT_LIST_LABEL, fromParameter: false }
    : null;
};

const climbComponentWrappers = (node: TSESTree.Node): TSESTree.Node => {
  const current = climbExpressionWrappers(node);
  const parent = current.parent;
  if (
    parent?.type === AST_NODE_TYPES.CallExpression &&
    parent.arguments.some((argument) => argument === current) &&
    COMPONENT_WRAPPERS.has(readCalleeName(parent.callee) ?? '')
  ) {
    return climbComponentWrappers(parent);
  }
  return current;
};

const readFunctionName = (fn: TSESTree.Node): string | null => {
  if (fn.type === AST_NODE_TYPES.FunctionDeclaration) {
    return fn.id?.name ?? null;
  }
  const outer = climbComponentWrappers(fn);
  const parent = outer.parent;
  if (
    parent?.type === AST_NODE_TYPES.VariableDeclarator &&
    parent.init === outer &&
    parent.id.type === AST_NODE_TYPES.Identifier
  ) {
    return parent.id.name;
  }
  if (fn.type === AST_NODE_TYPES.FunctionExpression) {
    return fn.id?.name ?? null;
  }
  return null;
};

const readParameterIndex = (fn: TSESTree.Node, name: TSESTree.Node): number => {
  if (
    fn.type !== AST_NODE_TYPES.ArrowFunctionExpression &&
    fn.type !== AST_NODE_TYPES.FunctionExpression &&
    fn.type !== AST_NODE_TYPES.FunctionDeclaration
  ) {
    return -1;
  }
  return fn.params.findIndex((param) => contains(param, name));
};

const readParameter = (fn: TSESTree.Node, index: number): TSESTree.Parameter | undefined =>
  fn.type === AST_NODE_TYPES.ArrowFunctionExpression ||
  fn.type === AST_NODE_TYPES.FunctionExpression ||
  fn.type === AST_NODE_TYPES.FunctionDeclaration
    ? fn.params[index]
    : undefined;

const isArrayMutatorMember = (node: TSESTree.Node | undefined): boolean => {
  if (node === undefined) {
    return false;
  }
  const target = unwrapExpression(node);
  return (
    target.type === AST_NODE_TYPES.MemberExpression &&
    ARRAY_MUTATORS.has(readMemberPropertyName(target) ?? '')
  );
};

export const noReactDataMutationRule = createRule({
  name: 'no-react-data-mutation',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow in-place mutation of React props, state, reducer / updater arguments, useMemo results and TanStack Query data',
    },
    schema: [],
    messages: {
      noReactDataMutation:
        '{{origin}} 由来の値 {{name}} を {{method}} で破壊的に変更しないでください。スプレッド構文や toSorted / toSpliced / with などで新しい値を作ってから setState / setQueryData に渡してください。',
    },
  },
  create(context) {
    if (TEST_FILE_PATTERN.test(normalizeFilename(context.filename))) {
      return {};
    }

    const findDefinition = (identifier: TSESTree.Identifier) =>
      ASTUtils.findVariable(context.sourceCode.getScope(identifier), identifier.name)?.defs[0];

    const isStateSetter = (identifier: TSESTree.Identifier): boolean => {
      const definition = findDefinition(identifier);
      if (definition?.type !== 'Variable') {
        return false;
      }
      const declarator = definition.node;
      const init = declarator.init === null ? null : unwrapExpression(declarator.init);
      return (
        declarator.id.type === AST_NODE_TYPES.ArrayPattern &&
        declarator.id.elements[1] === definition.name &&
        init?.type === AST_NODE_TYPES.CallExpression &&
        readCalleeName(init.callee) === 'useState'
      );
    };

    const readUpdaterLabel = (
      call: TSESTree.CallExpression,
      argument: TSESTree.Node,
    ): string | null => {
      const callee = unwrapExpression(call.callee);
      const calleeName = readCalleeName(callee) ?? '';
      if (call.arguments[0] === argument) {
        if (calleeName === 'useReducer') {
          return STATE_LABEL;
        }
        if (callee.type === AST_NODE_TYPES.Identifier && isStateSetter(callee)) {
          return STATE_LABEL;
        }
      }
      return call.arguments[1] === argument && QUERY_DATA_UPDATERS.has(calleeName)
        ? QUERY_LABEL
        : null;
    };

    const readNamedUpdaterLabel = (fn: TSESTree.Node): string | null => {
      const outer = climbExpressionWrappers(fn);
      const declared =
        fn.type === AST_NODE_TYPES.FunctionDeclaration
          ? fn
          : outer.parent?.type === AST_NODE_TYPES.VariableDeclarator && outer.parent.init === outer
            ? outer.parent
            : null;
      if (declared === null) {
        return null;
      }
      for (const variable of context.sourceCode.getDeclaredVariables(declared)) {
        for (const reference of variable.references) {
          const argument = climbExpressionWrappers(reference.identifier);
          const call = argument.parent;
          const label =
            call?.type === AST_NODE_TYPES.CallExpression ? readUpdaterLabel(call, argument) : null;
          if (label !== null) {
            return label;
          }
        }
      }
      return null;
    };

    const classifyParameterRoot = (
      fn: TSESTree.Node,
      index: number,
      depth: number,
    ): { readonly label: string; readonly fromParameter: boolean } | null => {
      const fnName = readFunctionName(fn);
      if (index >= 0 && fnName !== null && HOOK_NAME_PATTERN.test(fnName)) {
        return { label: PROPS_LABEL, fromParameter: true };
      }
      if (index !== 0) {
        return null;
      }
      if (fnName !== null && COMPONENT_NAME_PATTERN.test(fnName)) {
        return { label: PROPS_LABEL, fromParameter: true };
      }
      const argument = climbExpressionWrappers(fn);
      const call = argument.parent;
      if (call?.type === AST_NODE_TYPES.CallExpression) {
        const updaterLabel = readUpdaterLabel(call, argument);
        if (updaterLabel !== null) {
          return { label: updaterLabel, fromParameter: true };
        }
        const callee = unwrapExpression(call.callee);
        if (
          call.arguments[0] === argument &&
          callee.type === AST_NODE_TYPES.MemberExpression &&
          ITEM_CALLBACK_METHODS.has(readMemberPropertyName(callee) ?? '')
        ) {
          const receiver = rawOriginOf(callee.object, depth + 1);
          return receiver === null ? null : elementOriginOf(receiver);
        }
      }
      const namedLabel = readNamedUpdaterLabel(fn);
      return namedLabel === null ? null : { label: namedLabel, fromParameter: true };
    };

    const classifyParameter = (
      fn: TSESTree.Node,
      name: TSESTree.Node,
      depth: number,
    ): { readonly label: string; readonly fromParameter: boolean } | null => {
      const index = readParameterIndex(fn, name);
      const param = readParameter(fn, index);
      const root = classifyParameterRoot(fn, index, depth);
      const steps = param === undefined ? null : readPatternSteps(param, name);
      return root === null || steps === null ? null : stepPatternOrigin(root, steps, null);
    };

    const classifyDeclarator = (
      declarator: TSESTree.VariableDeclarator,
      name: TSESTree.Node,
      depth: number,
    ): { readonly label: string; readonly fromParameter: boolean } | null => {
      if (declarator.init === null) {
        return null;
      }
      const init = declarator.init;
      if (isRefCurrentPath(init)) {
        return null;
      }
      const origin = rawOriginOf(init, depth + 1);
      const steps = readPatternSteps(declarator.id, name);
      return origin === null || steps === null
        ? null
        : stepPatternOrigin(origin, steps, readLastName(init));
    };

    const classifyIdentifier = (
      identifier: TSESTree.Identifier,
      depth: number,
    ): { readonly label: string; readonly fromParameter: boolean } | null => {
      if (depth > MAX_TRACE_DEPTH) {
        return null;
      }
      const definition = findDefinition(identifier);
      if (definition?.type === 'Parameter') {
        return classifyParameter(definition.node, definition.name, depth);
      }
      if (definition?.type === 'Variable') {
        return classifyDeclarator(definition.node, definition.name, depth);
      }
      return null;
    };

    const rawOriginOf = (
      node: TSESTree.Node,
      depth: number,
    ): { readonly label: string; readonly fromParameter: boolean } | null => {
      if (depth > MAX_TRACE_DEPTH) {
        return null;
      }
      const target = unwrapExpression(node);
      if (target.type === AST_NODE_TYPES.Identifier) {
        return classifyIdentifier(target, depth);
      }
      if (target.type === AST_NODE_TYPES.MemberExpression) {
        const object = rawOriginOf(target.object, depth);
        const key = readMemberKey(target);
        return object === null || isRefCurrentStep(readLastName(target.object), key)
          ? null
          : stepOrigin(object, key);
      }
      if (target.type === AST_NODE_TYPES.CallExpression) {
        return classifyHookCall(target);
      }
      if (target.type === AST_NODE_TYPES.LogicalExpression) {
        return target.operator === '&&'
          ? rawOriginOf(target.right, depth + 1)
          : (rawOriginOf(target.left, depth + 1) ?? rawOriginOf(target.right, depth + 1));
      }
      if (target.type === AST_NODE_TYPES.ConditionalExpression) {
        return (
          rawOriginOf(target.consequent, depth + 1) ?? rawOriginOf(target.alternate, depth + 1)
        );
      }
      return null;
    };

    const originOf = (
      node: TSESTree.Node,
    ): { readonly label: string; readonly fromParameter: boolean } | null => {
      const origin = rawOriginOf(node, 0);
      const label = origin === null ? null : reportableLabelOf(origin.label);
      return origin === null || label === null
        ? null
        : { label, fromParameter: origin.fromParameter };
    };

    const reportMutation = (
      node: TSESTree.Node,
      target: TSESTree.Node,
      method: string,
      origin: { readonly label: string; readonly fromParameter: boolean },
    ): void => {
      context.report({
        node,
        messageId: 'noReactDataMutation',
        data: { origin: origin.label, name: context.sourceCode.getText(target), method },
      });
    };

    const checkMutatingCall = (node: TSESTree.Node, target: TSESTree.Node, method: string) => {
      if (isRefCurrentPath(target)) {
        return;
      }
      const origin = originOf(target);
      if (origin !== null) {
        reportMutation(node, target, method, origin);
      }
    };

    const checkMemberWrite = (
      node: TSESTree.Node,
      member: TSESTree.Node,
      method: string,
    ): boolean => {
      const target = unwrapExpression(member);
      if (target.type !== AST_NODE_TYPES.MemberExpression || isRefCurrentPath(target)) {
        return false;
      }
      const origin = originOf(target.object);
      if (origin?.fromParameter !== true) {
        return false;
      }
      reportMutation(node, target.object, method, origin);
      return true;
    };

    const checkAssignmentTarget = (node: TSESTree.Node, left: TSESTree.Node): boolean => {
      const target = unwrapExpression(left);
      if (target.type === AST_NODE_TYPES.MemberExpression) {
        return checkMemberWrite(node, target, '代入');
      }
      if (target.type === AST_NODE_TYPES.ArrayPattern) {
        return target.elements.some(
          (element) => element !== null && checkAssignmentTarget(node, element),
        );
      }
      if (target.type === AST_NODE_TYPES.ObjectPattern) {
        return target.properties.some((property) =>
          checkAssignmentTarget(
            node,
            property.type === AST_NODE_TYPES.Property ? property.value : property.argument,
          ),
        );
      }
      if (target.type === AST_NODE_TYPES.RestElement) {
        return checkAssignmentTarget(node, target.argument);
      }
      return (
        target.type === AST_NODE_TYPES.AssignmentPattern && checkAssignmentTarget(node, target.left)
      );
    };

    return {
      CallExpression(node) {
        const callee = unwrapExpression(node.callee);
        if (callee.type !== AST_NODE_TYPES.MemberExpression) {
          return;
        }
        const method = readMemberPropertyName(callee) ?? '';
        const [first, second] = node.arguments;
        if (ARRAY_MUTATORS.has(method)) {
          if (
            method === 'push' &&
            NAVIGATION_RECEIVER_PATTERN.test(readLastName(callee.object) ?? '')
          ) {
            return;
          }
          checkMutatingCall(node, callee.object, `${method}()`);
          return;
        }
        const receiver = unwrapExpression(callee.object);
        if (
          (method === 'call' || method === 'apply') &&
          first !== undefined &&
          first.type !== AST_NODE_TYPES.SpreadElement &&
          isArrayMutatorMember(receiver)
        ) {
          checkMutatingCall(node, first, `${readLastName(receiver) ?? method}.${method}()`);
          return;
        }
        if (
          receiver.type === AST_NODE_TYPES.Identifier &&
          receiver.name === 'Reflect' &&
          method === 'apply' &&
          isArrayMutatorMember(first) &&
          second !== undefined &&
          second.type !== AST_NODE_TYPES.SpreadElement
        ) {
          checkMutatingCall(node, second, 'Reflect.apply()');
          return;
        }
        if (
          receiver.type === AST_NODE_TYPES.Identifier &&
          receiver.name === 'Object' &&
          method === 'assign' &&
          first !== undefined &&
          first.type !== AST_NODE_TYPES.SpreadElement
        ) {
          checkMutatingCall(node, first, 'Object.assign()');
        }
      },
      UnaryExpression(node) {
        if (node.operator !== 'delete') {
          return;
        }
        const target = unwrapExpression(node.argument);
        if (target.type === AST_NODE_TYPES.MemberExpression) {
          checkMutatingCall(node, target.object, 'delete');
        }
      },
      AssignmentExpression(node) {
        checkAssignmentTarget(node, node.left);
      },
      UpdateExpression(node) {
        checkMemberWrite(node, node.argument, `${node.operator}`);
      },
    };
  },
});
