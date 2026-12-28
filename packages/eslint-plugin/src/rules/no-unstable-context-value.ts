import { AST_NODE_TYPES, ASTUtils, TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { findEnclosingFunction, findObjectProperty, readCalleeName } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { listPossibleValues, unwrapExpression } from '../expression.ts';
import { readInvocation } from '../invocation.ts';
import type { Invocation } from '../invocation.type.ts';
import {
  listPossibleInvocations,
  readModuleExport,
  readResolvedMemberName,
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

const isContextOrigin = (origin: ValueOrigin): boolean => {
  const { node, path } = origin;
  if (path.length > 0) {
    return node.type !== AST_NODE_TYPES.ObjectPattern && isContextName(path.at(-1) ?? '');
  }
  return node.type === AST_NODE_TYPES.CallExpression
    ? readCalleeName(readInvocation(node).callee) === 'createContext'
    : isImportedContext(origin);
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

const readArrayPatternSource = (name: TSESTree.Node): TSESTree.Node | null => {
  const element = name.parent?.type === AST_NODE_TYPES.AssignmentPattern ? name.parent : name;
  const pattern = element.parent;
  if (
    pattern?.type !== AST_NODE_TYPES.ArrayPattern ||
    pattern.parent.type !== AST_NODE_TYPES.VariableDeclarator
  ) {
    return null;
  }
  const init = unwrapExpression(pattern.parent.init);
  const source =
    init?.type === AST_NODE_TYPES.ArrayExpression
      ? init.elements[pattern.elements.findIndex((candidate) => candidate === element)]
      : null;
  return source?.type === AST_NODE_TYPES.SpreadElement ? null : (source ?? null);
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

    const listAssignedOrigins = (variable: TSESLint.Scope.Variable): readonly ValueOrigin[] =>
      listBindingNames(variable).flatMap((name) => {
        const source = readArrayPatternSource(name);
        return source === null
          ? traceBindingTarget(name, sourceCode)
          : traceOrigins(source, sourceCode);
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
      expandLocalVariables(traceOrigins(node, sourceCode));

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

    const readFreshCallName = (call: TSESTree.CallExpression): string | null => {
      const { kind, callee } = readInvocation(call);
      if (kind === 'bind') {
        return kind;
      }
      const methodName = listPossibleValues(callee)
        .map((value) =>
          value.type === AST_NODE_TYPES.MemberExpression
            ? readResolvedMemberName(value, sourceCode)
            : null,
        )
        .find((name) => FRESH_METHODS.has(name));
      return (
        methodName ??
        traceOrigins(callee, sourceCode, TRACE_OPTIONS)
          .map(readFreshFunctionName)
          .find((name) => name !== null) ??
        null
      );
    };

    const unstableKindOfCall = (call: TSESTree.CallExpression): string | null => {
      if (STATE_TUPLE_HOOKS.has(readCalleeName(call.callee))) {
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

    const listPropsValues = (props: TSESTree.Node): readonly TSESTree.Node[] =>
      listRenderOrigins(props).flatMap(({ node, path }) => {
        const property =
          path.length === 0 && node.type === AST_NODE_TYPES.ObjectExpression
            ? findObjectProperty(node, VALUE_PROPERTY)
            : undefined;
        return property === undefined ? [] : [property.value];
      });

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
        reportFirstUnstable(providerProps.flatMap(listPropsValues));
      },
    };
  },
});
