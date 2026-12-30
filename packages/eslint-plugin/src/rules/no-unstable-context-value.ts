import { AST_NODE_TYPES, ASTUtils, TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { findEnclosingFunction } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { listPossibleValues, unwrapExpression } from '../expression.ts';
import { hasSpreadBefore, readInvocation } from '../invocation.ts';
import type { Invocation } from '../invocation.type.ts';
import {
  listPossibleInvocations,
  readModuleExport,
  readResolvedMemberName,
  readResolvedPropertyKeyName,
  traceBindingTarget,
  traceOrigins,
} from '../origin.ts';
import type { TraceOptions, ValueOrigin } from '../origin.type.ts';
import { isComponentName, isElementFactoryName } from '../react-name.ts';

const CONTEXT_NAME_PATTERN = /(?:Context|Ctx)$/;
const PROVIDER_PROPERTY = 'Provider';
const VALUE_PROPERTY = 'value';

const TRACE_OPTIONS: TraceOptions = { mutable: true };

const STATE_TUPLE_HOOKS: ReadonlySet<string | null> = new Set(['useState', 'useReducer']);
const FRESH_STATIC_CALLS: ReadonlyMap<
  string | null | undefined,
  ReadonlySet<string | null>
> = new Map([
  ['Object', new Set(['assign', 'fromEntries', 'create', 'keys', 'values', 'entries'])],
  ['Array', new Set(['from', 'of'])],
]);
const FRESH_GLOBAL_CALLS: ReadonlySet<string | null> = new Set(['structuredClone']);
const FRESH_METHODS: ReadonlySet<string | null> = new Set([
  'map',
  'filter',
  'flatMap',
  'flat',
  'toSorted',
  'toReversed',
  'toSpliced',
  'with',
  'bind',
]);
const UNSTABLE_NODE_KINDS: ReadonlyMap<string, string> = new Map([
  [AST_NODE_TYPES.ObjectExpression, 'オブジェクトリテラル'],
  [AST_NODE_TYPES.ArrayExpression, '配列リテラル'],
  [AST_NODE_TYPES.ArrowFunctionExpression, '関数'],
  [AST_NODE_TYPES.FunctionExpression, '関数'],
  [AST_NODE_TYPES.ClassExpression, 'クラス'],
  [AST_NODE_TYPES.NewExpression, 'new 式'],
  [AST_NODE_TYPES.JSXElement, 'JSX'],
  [AST_NODE_TYPES.JSXFragment, 'JSX'],
]);

const isModuleVariable = (variable: TSESLint.Scope.Variable): boolean =>
  variable.scope.type === TSESLint.Scope.ScopeType.module ||
  variable.scope.type === TSESLint.Scope.ScopeType.global;

const isContextName = (name: string): boolean =>
  name === PROVIDER_PROPERTY || CONTEXT_NAME_PATTERN.test(name);

const isImportedContext = (origin: ValueOrigin): boolean => {
  const moduleExport = readModuleExport(origin);
  if (moduleExport === null) {
    return false;
  }
  return CONTEXT_NAME_PATTERN.test(
    origin.node.type === AST_NODE_TYPES.ImportDefaultSpecifier
      ? origin.node.local.name
      : moduleExport.name,
  );
};

const readOriginName = ({ node, path }: ValueOrigin): string | null => {
  if (path.length > 0) {
    return path.at(-1) ?? null;
  }
  return node.type === AST_NODE_TYPES.Identifier
    ? node.name
    : (readModuleExport({ node, path })?.name ?? null);
};

const readFreshFunctionName = (origin: ValueOrigin): string | null => {
  const { node, path } = origin;
  const names = node.type === AST_NODE_TYPES.Identifier ? [node.name, ...path] : path;
  const name = names.at(-1) ?? null;
  return FRESH_GLOBAL_CALLS.has(name) || FRESH_STATIC_CALLS.get(names.at(-2))?.has(name) === true
    ? name
    : null;
};

const expandArraySpreads = (
  elements: TSESTree.ArrayExpression['elements'],
): TSESTree.ArrayExpression['elements'] =>
  elements.flatMap((element) => {
    const spread =
      element?.type === AST_NODE_TYPES.SpreadElement ? unwrapExpression(element.argument) : null;
    return spread?.type === AST_NODE_TYPES.ArrayExpression
      ? expandArraySpreads(spread.elements)
      : [element];
  });

const listArrayPatternValues = (name: TSESTree.Node): readonly TSESTree.Node[] => {
  const element = name.parent?.type === AST_NODE_TYPES.AssignmentPattern ? name.parent : name;
  const pattern = element.parent;
  if (
    pattern?.type !== AST_NODE_TYPES.ArrayPattern ||
    pattern.parent.type !== AST_NODE_TYPES.VariableDeclarator
  ) {
    return [];
  }
  const init = unwrapExpression(pattern.parent.init);
  if (init?.type !== AST_NODE_TYPES.ArrayExpression) {
    return [];
  }
  const index = pattern.elements.findIndex((candidate) => candidate === element);
  const sources = expandArraySpreads(init.elements);
  const source = hasSpreadBefore(sources, index) ? null : sources[index];
  if (!source || source.type === AST_NODE_TYPES.SpreadElement) {
    return [];
  }
  return element.type === AST_NODE_TYPES.AssignmentPattern ? [source, element.right] : [source];
};

const listBindingNames = (variable: TSESLint.Scope.Variable): readonly TSESTree.Node[] => [
  ...variable.defs.map((definition) => definition.name),
  ...variable.references
    .filter((reference) => reference.isWrite())
    .map((reference) => reference.identifier),
];

export const noUnstableContextValueRule = createRule({
  name: 'no-unstable-context-value',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow passing values re-created on every render (object / array / function literals, fresh-reference calls, unmemoised locals) as a React Context value',
    },
    schema: [],
    messages: {
      noUnstableContextValue:
        'Context の value に毎レンダー新しく生成される値 ({{kind}}) を渡さないでください。すべての利用側が再レンダリングされます。useMemo / useCallback で安定化するか、モジュールスコープに移動してください。',
    },
  },
  create(context) {
    const { sourceCode } = context;

    const readLocalVariable = ({ node, path }: ValueOrigin): TSESLint.Scope.Variable | null => {
      if (path.length > 0 || node.type !== AST_NODE_TYPES.Identifier) {
        return null;
      }
      const variable = ASTUtils.findVariable(sourceCode.getScope(node), node);
      return variable === null || isModuleVariable(variable) ? null : variable;
    };

    const isArrayElementBinding = (node: TSESTree.Node): boolean =>
      readLocalVariable({ node, path: [] })?.defs.some(
        ({ name }) => listArrayPatternValues(name).length > 0,
      ) === true;

    const traceRenderValue = (node: TSESTree.Node): readonly ValueOrigin[] =>
      listPossibleValues(node, { awaited: true }).flatMap((value) =>
        isArrayElementBinding(value)
          ? [{ node: value, path: [] }]
          : traceOrigins(value, sourceCode),
      );

    const listAssignedOrigins = (variable: TSESLint.Scope.Variable): readonly ValueOrigin[] =>
      listBindingNames(variable).flatMap((name) => {
        const values = listArrayPatternValues(name);
        return values.length === 0
          ? traceBindingTarget(name, sourceCode)
          : values.flatMap(traceRenderValue);
      });

    const expandLocalVariables = (
      origins: readonly ValueOrigin[],
      expanded: ReadonlySet<TSESLint.Scope.Variable> = new Set(),
    ): readonly ValueOrigin[] => {
      const pending = new Set(
        origins.flatMap((origin) => {
          const variable = readLocalVariable(origin);
          return variable === null || expanded.has(variable) ? [] : [variable];
        }),
      );
      return pending.size === 0
        ? origins
        : [
            ...origins,
            ...expandLocalVariables(
              [...pending].flatMap(listAssignedOrigins),
              new Set([...expanded, ...pending]),
            ),
          ];
    };

    const listRenderOrigins = (node: TSESTree.Node): readonly ValueOrigin[] =>
      expandLocalVariables(traceRenderValue(node));

    const listCallTargetOrigins = (call: TSESTree.CallExpression): readonly ValueOrigin[] =>
      listPossibleInvocations(call, sourceCode, TRACE_OPTIONS).flatMap(({ kind, callee }) =>
        kind === 'bind' ? [] : traceOrigins(callee, sourceCode, TRACE_OPTIONS),
      );

    const isContextOrigin = (origin: ValueOrigin): boolean => {
      const { node, path } = origin;
      if (path.length > 0) {
        return node.type !== AST_NODE_TYPES.ObjectPattern && isContextName(path.at(-1) ?? '');
      }
      return node.type === AST_NODE_TYPES.CallExpression
        ? listCallTargetOrigins(node).some((target) => readOriginName(target) === 'createContext')
        : isImportedContext(origin);
    };

    const isContextExpression = (node: TSESTree.Node): boolean =>
      traceOrigins(node, sourceCode, TRACE_OPTIONS).some(isContextOrigin);

    const isContextBinding = (name: TSESTree.JSXIdentifier): boolean => {
      const variable = ASTUtils.findVariable(sourceCode.getScope(name), name.name);
      if (variable === null) {
        return false;
      }
      return (
        variable.defs.some(({ node }) => isImportedContext({ node, path: [] })) ||
        listBindingNames(variable).some((binding) =>
          traceBindingTarget(binding, sourceCode, TRACE_OPTIONS).some(isContextOrigin),
        )
      );
    };

    const isProviderJsxName = (name: TSESTree.JSXTagNameExpression): boolean => {
      if (name.type === AST_NODE_TYPES.JSXMemberExpression) {
        return isContextName(name.property.name);
      }
      return (
        name.type === AST_NODE_TYPES.JSXIdentifier &&
        isComponentName(name.name) &&
        isContextBinding(name)
      );
    };

    const readFreshMethodName = ({ kind, callee }: Invocation): string | null => {
      const names =
        kind === 'direct'
          ? listPossibleValues(callee).map((value) =>
              value.type === AST_NODE_TYPES.MemberExpression
                ? readResolvedMemberName(value, sourceCode)
                : null,
            )
          : traceOrigins(callee, sourceCode, TRACE_OPTIONS)
              .filter(({ node }) => node.type !== AST_NODE_TYPES.ObjectPattern)
              .map(({ path }) => path.at(-1) ?? null);
      return names.find((name) => FRESH_METHODS.has(name)) ?? null;
    };

    const readFreshCallName = (call: TSESTree.CallExpression): string | null => {
      const { kind } = readInvocation(call);
      if (kind === 'bind') {
        return kind;
      }
      return (
        listPossibleInvocations(call, sourceCode, TRACE_OPTIONS)
          .map(readFreshMethodName)
          .find((name) => name !== null) ??
        listCallTargetOrigins(call)
          .map(readFreshFunctionName)
          .find((name) => name !== null) ??
        null
      );
    };

    const unstableKindOfCall = (call: TSESTree.CallExpression): string | null => {
      if (
        listCallTargetOrigins(call).some((origin) => STATE_TUPLE_HOOKS.has(readOriginName(origin)))
      ) {
        return '分割代入していない state タプル';
      }
      const name = readFreshCallName(call);
      return name === null ? null : `${name}() の結果`;
    };

    const unstableKindOfBinding = (origin: ValueOrigin): string | null => {
      const definition = readLocalVariable(origin)?.defs[0];
      if (definition?.name.parent?.type === AST_NODE_TYPES.RestElement) {
        return 'rest 要素';
      }
      return definition?.type === TSESLint.Scope.DefinitionType.FunctionName ? '関数宣言' : null;
    };

    const unstableKindOfOrigin = (origin: ValueOrigin): string | null => {
      const { node, path } = origin;
      if (path.length > 0 || findEnclosingFunction(node) === null) {
        return null;
      }
      if (node.type === AST_NODE_TYPES.Identifier) {
        return unstableKindOfBinding(origin);
      }
      if (node.type === AST_NODE_TYPES.CallExpression) {
        return unstableKindOfCall(node);
      }
      return node.type === AST_NODE_TYPES.Literal && 'regex' in node
        ? '正規表現リテラル'
        : (UNSTABLE_NODE_KINDS.get(node.type) ?? null);
    };

    const reportFirstUnstable = (nodes: readonly TSESTree.Node[]): void => {
      const [unstable] = nodes.flatMap((node) =>
        listRenderOrigins(node).flatMap((origin) => {
          const kind = unstableKindOfOrigin(origin);
          return kind === null ? [] : [{ node, data: { kind } }];
        }),
      );
      if (unstable !== undefined) {
        context.report({ ...unstable, messageId: 'noUnstableContextValue' });
      }
    };

    const listObjectPropertyValues = (
      properties: readonly TSESTree.ObjectLiteralElement[],
      seen: ReadonlySet<TSESTree.Node>,
    ): readonly TSESTree.Node[] => {
      const [property, ...rest] = properties;
      if (property === undefined) {
        return [];
      }
      if (property.type === AST_NODE_TYPES.SpreadElement) {
        return [
          ...listPropsValues(property.argument, seen),
          ...listObjectPropertyValues(rest, seen),
        ];
      }
      return readResolvedPropertyKeyName(property, sourceCode) === VALUE_PROPERTY
        ? [property.value]
        : listObjectPropertyValues(rest, seen);
    };

    const listPropsValues = (
      props: TSESTree.Node,
      seen: ReadonlySet<TSESTree.Node> = new Set(),
    ): readonly TSESTree.Node[] =>
      listRenderOrigins(props).flatMap(({ node, path }) =>
        path.length === 0 && node.type === AST_NODE_TYPES.ObjectExpression && !seen.has(node)
          ? listObjectPropertyValues(node.properties.toReversed(), new Set([...seen, node]))
          : [],
      );

    const listProviderProps = ({
      kind,
      callee,
      arguments: args,
    }: Invocation): readonly TSESTree.Node[] => {
      const [type, props] = args ?? [];
      return kind !== 'bind' &&
        type !== undefined &&
        props !== undefined &&
        type.type !== AST_NODE_TYPES.SpreadElement &&
        props.type !== AST_NODE_TYPES.SpreadElement &&
        traceOrigins(callee, sourceCode, TRACE_OPTIONS).some((origin) =>
          isElementFactoryName(readOriginName(origin)),
        ) &&
        isContextExpression(type)
        ? [props]
        : [];
    };

    return {
      JSXOpeningElement(node) {
        if (!isProviderJsxName(node.name)) {
          return;
        }
        for (const attribute of node.attributes) {
          if (attribute.type === AST_NODE_TYPES.JSXSpreadAttribute) {
            reportFirstUnstable(listPropsValues(attribute.argument));
          } else if (
            attribute.name.type === AST_NODE_TYPES.JSXIdentifier &&
            attribute.name.name === VALUE_PROPERTY &&
            attribute.value?.type === AST_NODE_TYPES.JSXExpressionContainer &&
            attribute.value.expression.type !== AST_NODE_TYPES.JSXEmptyExpression
          ) {
            reportFirstUnstable([attribute.value.expression]);
          }
        }
      },
      CallExpression(node) {
        const providerProps = listPossibleInvocations(node, sourceCode, TRACE_OPTIONS).flatMap(
          listProviderProps,
        );
        reportFirstUnstable(providerProps.flatMap((props) => listPropsValues(props)));
      },
    };
  },
});
