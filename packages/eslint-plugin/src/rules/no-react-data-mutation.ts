import { ASTUtils, AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readMemberPropertyName } from '../ast.js';
import { createRule } from '../create-rule.js';

const TEST_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const COMPONENT_NAME_PATTERN = /^[A-Z]/;
const HOOK_NAME_PATTERN = /^use[A-Z0-9]/;
const QUERY_HOOK_PATTERN = /^use(?:Suspense)?(?:Infinite)?Quer(?:y|ies)$/;
const REF_NAME_PATTERN = /^ref$|Ref$/;
const NAVIGATION_RECEIVER_PATTERN = /^(?:router|history|toast)$|(?:Router|History|Toast)$/;
const MAX_TRACE_DEPTH = 5;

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

const readRootIdentifier = (node: TSESTree.Node): TSESTree.Identifier | null => {
  const target = unwrapExpression(node);
  if (target.type === AST_NODE_TYPES.Identifier) {
    return target;
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    return readRootIdentifier(target.object);
  }
  return null;
};

const readFirstPropertyName = (node: TSESTree.Node): string | null => {
  const target = unwrapExpression(node);
  if (target.type !== AST_NODE_TYPES.MemberExpression) {
    return null;
  }
  const object = unwrapExpression(target.object);
  return object.type === AST_NODE_TYPES.MemberExpression
    ? readFirstPropertyName(object)
    : readMemberPropertyName(target);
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

const isRefCurrentPath = (node: TSESTree.Node): boolean => {
  const target = unwrapExpression(node);
  if (target.type !== AST_NODE_TYPES.MemberExpression) {
    return false;
  }
  if (
    readMemberPropertyName(target) === 'current' &&
    REF_NAME_PATTERN.test(readLastName(target.object) ?? '')
  ) {
    return true;
  }
  return isRefCurrentPath(target.object);
};

const climbComponentWrappers = (node: TSESTree.Node): TSESTree.Node => {
  const parent = node.parent;
  if (
    parent?.type === AST_NODE_TYPES.CallExpression &&
    parent.arguments.some((argument) => argument === node) &&
    COMPONENT_WRAPPERS.has(readCalleeName(parent.callee) ?? '')
  ) {
    return climbComponentWrappers(parent);
  }
  return node;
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

const readQueryBinding = (
  id: TSESTree.Node,
  name: TSESTree.Node,
  source: { readonly fromParameter: boolean },
): { readonly label: string; readonly fromParameter: boolean } | null => {
  const { fromParameter } = source;
  if (id.type === AST_NODE_TYPES.Identifier) {
    return { label: QUERY_RESULT_LABEL, fromParameter };
  }
  if (id.type !== AST_NODE_TYPES.ObjectPattern) {
    return null;
  }
  const isData = id.properties.some(
    (property) =>
      property.type === AST_NODE_TYPES.Property &&
      !property.computed &&
      property.key.type === AST_NODE_TYPES.Identifier &&
      property.key.name === 'data' &&
      contains(property.value, name),
  );
  return isData ? { label: QUERY_LABEL, fromParameter } : null;
};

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

    const isNamedReducer = (fn: TSESTree.Node): boolean => {
      const declared =
        fn.type === AST_NODE_TYPES.FunctionDeclaration
          ? fn
          : fn.parent?.type === AST_NODE_TYPES.VariableDeclarator && fn.parent.init === fn
            ? fn.parent
            : null;
      if (declared === null) {
        return false;
      }
      return context.sourceCode.getDeclaredVariables(declared).some((variable) =>
        variable.references.some((reference) => {
          const call = reference.identifier.parent;
          return (
            call?.type === AST_NODE_TYPES.CallExpression &&
            call.arguments[0] === reference.identifier &&
            readCalleeName(call.callee) === 'useReducer'
          );
        }),
      );
    };

    const classifyParameter = (
      fn: TSESTree.Node,
      name: TSESTree.Node,
      depth: number,
    ): { readonly label: string; readonly fromParameter: boolean } | null => {
      const index = readParameterIndex(fn, name);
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
      const call = fn.parent;
      if (call?.type === AST_NODE_TYPES.CallExpression) {
        const callee = unwrapExpression(call.callee);
        const calleeName = readCalleeName(callee);
        if (call.arguments[0] === fn) {
          if (calleeName === 'useReducer') {
            return { label: STATE_LABEL, fromParameter: true };
          }
          if (callee.type === AST_NODE_TYPES.Identifier && isStateSetter(callee)) {
            return { label: STATE_LABEL, fromParameter: true };
          }
          if (
            callee.type === AST_NODE_TYPES.MemberExpression &&
            ITEM_CALLBACK_METHODS.has(calleeName ?? '')
          ) {
            const receiver = originOf(callee.object, depth + 1);
            return receiver === null ? null : { label: receiver.label, fromParameter: true };
          }
        }
        if (
          call.arguments[1] === fn &&
          callee.type === AST_NODE_TYPES.MemberExpression &&
          QUERY_DATA_UPDATERS.has(calleeName ?? '')
        ) {
          return { label: QUERY_LABEL, fromParameter: true };
        }
      }
      return isNamedReducer(fn) ? { label: STATE_LABEL, fromParameter: true } : null;
    };

    const classifyDeclarator = (
      declarator: TSESTree.VariableDeclarator,
      name: TSESTree.Node,
      depth: number,
    ): { readonly label: string; readonly fromParameter: boolean } | null => {
      if (declarator.init === null) {
        return null;
      }
      const init = unwrapExpression(declarator.init);
      if (init.type === AST_NODE_TYPES.CallExpression) {
        const calleeName = readCalleeName(init.callee) ?? '';
        if (STATE_HOOKS.has(calleeName)) {
          const first =
            declarator.id.type === AST_NODE_TYPES.ArrayPattern ? declarator.id.elements[0] : null;
          return first !== null && first !== undefined && contains(first, name)
            ? { label: STATE_LABEL, fromParameter: false }
            : null;
        }
        if (calleeName === 'useMemo') {
          return { label: USE_MEMO_LABEL, fromParameter: false };
        }
        return QUERY_HOOK_PATTERN.test(calleeName)
          ? readQueryBinding(declarator.id, name, { fromParameter: false })
          : null;
      }
      const root = readRootIdentifier(init);
      if (root === null) {
        return null;
      }
      const origin = classifyIdentifier(root, depth + 1);
      if (origin === null || origin.label !== QUERY_RESULT_LABEL) {
        return origin;
      }
      if (init.type === AST_NODE_TYPES.MemberExpression) {
        return readFirstPropertyName(init) === 'data'
          ? { label: QUERY_LABEL, fromParameter: origin.fromParameter }
          : null;
      }
      return readQueryBinding(declarator.id, name, origin);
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

    const originOf = (
      node: TSESTree.Node,
      depth: number,
    ): { readonly label: string; readonly fromParameter: boolean } | null => {
      const root = readRootIdentifier(node);
      if (root === null) {
        return null;
      }
      const origin = classifyIdentifier(root, depth);
      if (origin === null || origin.label !== QUERY_RESULT_LABEL) {
        return origin;
      }
      return readFirstPropertyName(node) === 'data'
        ? { label: QUERY_LABEL, fromParameter: origin.fromParameter }
        : null;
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
      const origin = originOf(target, 0);
      if (origin !== null) {
        reportMutation(node, target, method, origin);
      }
    };

    const checkMemberWrite = (node: TSESTree.Node, member: TSESTree.Node, method: string) => {
      const target = unwrapExpression(member);
      if (target.type !== AST_NODE_TYPES.MemberExpression || isRefCurrentPath(target)) {
        return;
      }
      const origin = originOf(target.object, 0);
      if (origin?.fromParameter === true) {
        reportMutation(node, target.object, method, origin);
      }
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
        checkMemberWrite(node, node.left, '代入');
      },
      UpdateExpression(node) {
        checkMemberWrite(node, node.argument, `${node.operator}`);
      },
    };
  },
});
