import { ASTUtils, AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { findObjectProperty, readMemberPropertyName } from '../ast.js';
import { createRule } from '../create-rule.js';

const CONTEXT_NAME_PATTERN = /(?:Context|Ctx)$/;
const COMPONENT_NAME_PATTERN = /^[A-Z]/;
const MAX_TRACE_DEPTH = 6;
const PROVIDER_PROPERTY = 'Provider';
const VALUE_PROPERTY = 'value';

const ELEMENT_FACTORIES: ReadonlySet<string> = new Set(['createElement', 'jsx', 'jsxs', 'jsxDEV']);
const STATE_TUPLE_HOOKS: ReadonlySet<string> = new Set(['useState', 'useReducer']);
const FRESH_STATIC_CALLS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['Object', new Set(['assign', 'fromEntries', 'create', 'keys', 'values', 'entries'])],
  ['Array', new Set(['from', 'of'])],
]);
const FRESH_GLOBAL_CALLS: ReadonlySet<string> = new Set(['structuredClone']);
const FRESH_METHODS: ReadonlySet<string> = new Set([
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
const FUNCTION_NODE_TYPES: ReadonlySet<string> = new Set([
  AST_NODE_TYPES.FunctionDeclaration,
  AST_NODE_TYPES.FunctionExpression,
  AST_NODE_TYPES.ArrowFunctionExpression,
]);
const LOOP_BINDING_NODE_TYPES: ReadonlySet<string> = new Set([
  AST_NODE_TYPES.ForOfStatement,
  AST_NODE_TYPES.ForInStatement,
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

const readImportedName = (specifier: TSESTree.Node): string | null => {
  if (specifier.type === AST_NODE_TYPES.ImportSpecifier) {
    return specifier.imported.type === AST_NODE_TYPES.Identifier
      ? specifier.imported.name
      : specifier.imported.value;
  }
  if (specifier.type === AST_NODE_TYPES.ImportDefaultSpecifier) {
    return specifier.local.name;
  }
  return null;
};

const isTypeOnlyImport = (specifier: TSESTree.Node): boolean =>
  (specifier.type === AST_NODE_TYPES.ImportSpecifier && specifier.importKind === 'type') ||
  (specifier.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
    specifier.parent.importKind === 'type');

const isFreshReferenceCall = (call: TSESTree.CallExpression): boolean => {
  const callee = unwrapExpression(call.callee);
  if (callee.type === AST_NODE_TYPES.Identifier) {
    return FRESH_GLOBAL_CALLS.has(callee.name);
  }
  if (callee.type !== AST_NODE_TYPES.MemberExpression) {
    return false;
  }
  const method = readMemberPropertyName(callee) ?? '';
  const receiver = unwrapExpression(callee.object);
  if (receiver.type === AST_NODE_TYPES.Identifier && FRESH_STATIC_CALLS.has(receiver.name)) {
    return FRESH_STATIC_CALLS.get(receiver.name)?.has(method) === true;
  }
  return FRESH_METHODS.has(method);
};

const readPatternKey = (property: TSESTree.Property): string | null => {
  if (!property.computed && property.key.type === AST_NODE_TYPES.Identifier) {
    return property.key.name;
  }
  if (property.key.type === AST_NODE_TYPES.Literal) {
    return String(property.key.value);
  }
  return null;
};

const bindsName = (pattern: TSESTree.Node | null, name: TSESTree.Node): boolean => {
  if (pattern === null) {
    return false;
  }
  if (pattern.type === AST_NODE_TYPES.AssignmentPattern) {
    return pattern.left === name;
  }
  return pattern === name;
};

const readDestructuredSource = (
  declarator: TSESTree.VariableDeclarator,
  name: TSESTree.Node,
): TSESTree.Node | null => {
  const init = declarator.init === null ? null : unwrapExpression(declarator.init);
  if (
    declarator.id.type === AST_NODE_TYPES.ObjectPattern &&
    init?.type === AST_NODE_TYPES.ObjectExpression
  ) {
    for (const property of declarator.id.properties) {
      if (property.type === AST_NODE_TYPES.Property && bindsName(property.value, name)) {
        const key = readPatternKey(property);
        return key === null ? null : (findObjectProperty(init, key)?.value ?? null);
      }
    }
    return null;
  }
  if (
    declarator.id.type === AST_NODE_TYPES.ArrayPattern &&
    init?.type === AST_NODE_TYPES.ArrayExpression
  ) {
    const index = declarator.id.elements.findIndex((element) => bindsName(element, name));
    const element = index < 0 ? null : init.elements[index];
    return element === undefined ||
      element === null ||
      element.type === AST_NODE_TYPES.SpreadElement
      ? null
      : element;
  }
  return null;
};

const readWriteExpressions = (variable: TSESLint.Scope.Variable): readonly TSESTree.Node[] =>
  variable.references.flatMap((reference) =>
    reference.isWrite() &&
    reference.writeExpr &&
    !LOOP_BINDING_NODE_TYPES.has(reference.writeExpr.parent?.type ?? '')
      ? [reference.writeExpr]
      : [],
  );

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
    const findVariable = (node: TSESTree.Node, name: string) =>
      ASTUtils.findVariable(context.sourceCode.getScope(node), name);

    const isEvaluatedPerCall = (node: TSESTree.Node): boolean =>
      context.sourceCode
        .getAncestors(node)
        .some((ancestor) => FUNCTION_NODE_TYPES.has(ancestor.type));

    const isContextExpression = (node: TSESTree.Node, depth: number): boolean => {
      if (depth > MAX_TRACE_DEPTH) {
        return false;
      }
      const target = unwrapExpression(node);
      if (target.type === AST_NODE_TYPES.MemberExpression) {
        const property = readMemberPropertyName(target) ?? '';
        return property === PROVIDER_PROPERTY || CONTEXT_NAME_PATTERN.test(property);
      }
      if (target.type === AST_NODE_TYPES.CallExpression) {
        return readCalleeName(target.callee) === 'createContext';
      }
      return (
        target.type === AST_NODE_TYPES.Identifier && isContextBinding(target, target.name, depth)
      );
    };

    const isContextBinding = (node: TSESTree.Node, name: string, depth: number): boolean => {
      const definition = findVariable(node, name)?.defs[0];
      if (definition === undefined) {
        return false;
      }
      if (definition.type === 'ImportBinding') {
        return (
          !isTypeOnlyImport(definition.node) &&
          CONTEXT_NAME_PATTERN.test(readImportedName(definition.node) ?? '')
        );
      }
      if (definition.type !== 'Variable') {
        return false;
      }
      const declarator = definition.node;
      const init = declarator.init;
      if (init === null) {
        return false;
      }
      if (declarator.id.type === AST_NODE_TYPES.Identifier) {
        return isContextExpression(init, depth + 1);
      }
      if (declarator.id.type !== AST_NODE_TYPES.ObjectPattern) {
        return false;
      }
      const bindsProvider = declarator.id.properties.some(
        (property) =>
          property.type === AST_NODE_TYPES.Property &&
          readPatternKey(property) === PROVIDER_PROPERTY &&
          bindsName(property.value, definition.name),
      );
      return bindsProvider && isContextExpression(init, depth + 1);
    };

    const isProviderJsxName = (name: TSESTree.JSXTagNameExpression): boolean => {
      if (name.type === AST_NODE_TYPES.JSXMemberExpression) {
        return (
          name.property.name === PROVIDER_PROPERTY || CONTEXT_NAME_PATTERN.test(name.property.name)
        );
      }
      return (
        name.type === AST_NODE_TYPES.JSXIdentifier &&
        COMPONENT_NAME_PATTERN.test(name.name) &&
        isContextBinding(name, name.name, 0)
      );
    };

    const unstableKindOfIdentifier = (
      identifier: TSESTree.Identifier,
      depth: number,
    ): string | null => {
      const variable = findVariable(identifier, identifier.name);
      const definition = variable?.defs[0];
      if (
        !variable ||
        definition === undefined ||
        variable.scope.type === 'module' ||
        variable.scope.type === 'global'
      ) {
        return null;
      }
      if (definition.name.parent?.type === AST_NODE_TYPES.RestElement) {
        return 'rest 要素';
      }
      if (definition.type === 'FunctionName') {
        return '関数宣言';
      }
      if (definition.type !== 'Variable') {
        return null;
      }
      const declarator = definition.node;
      if (declarator.id.type !== AST_NODE_TYPES.Identifier) {
        const source = readDestructuredSource(declarator, definition.name);
        return source === null ? null : unstableKindOf(source, depth + 1);
      }
      const init = declarator.init === null ? null : unwrapExpression(declarator.init);
      if (
        init?.type === AST_NODE_TYPES.CallExpression &&
        STATE_TUPLE_HOOKS.has(readCalleeName(init.callee) ?? '')
      ) {
        return '分割代入していない state タプル';
      }
      for (const write of readWriteExpressions(variable)) {
        const kind = unstableKindOf(write, depth + 1);
        if (kind !== null) {
          return kind;
        }
      }
      return null;
    };

    const unstableKindOf = (node: TSESTree.Node, depth: number): string | null => {
      if (depth > MAX_TRACE_DEPTH || !isEvaluatedPerCall(node)) {
        return null;
      }
      const target = unwrapExpression(node);
      const literalKind = UNSTABLE_NODE_KINDS.get(target.type);
      if (literalKind !== undefined) {
        return literalKind;
      }
      if (target.type === AST_NODE_TYPES.Literal && 'regex' in target) {
        return '正規表現リテラル';
      }
      if (target.type === AST_NODE_TYPES.ConditionalExpression) {
        return (
          unstableKindOf(target.consequent, depth + 1) ??
          unstableKindOf(target.alternate, depth + 1)
        );
      }
      if (target.type === AST_NODE_TYPES.LogicalExpression) {
        return unstableKindOf(target.left, depth + 1) ?? unstableKindOf(target.right, depth + 1);
      }
      if (target.type === AST_NODE_TYPES.CallExpression) {
        return isFreshReferenceCall(target)
          ? `${readCalleeName(target.callee) ?? ''}() の結果`
          : null;
      }
      if (target.type === AST_NODE_TYPES.Identifier) {
        return unstableKindOfIdentifier(target, depth);
      }
      return null;
    };

    const report = (node: TSESTree.Node): void => {
      const kind = unstableKindOf(node, 0);
      if (kind !== null) {
        context.report({ node, messageId: 'noUnstableContextValue', data: { kind } });
      }
    };

    const readLocalObject = (node: TSESTree.Node): TSESTree.ObjectExpression | null => {
      const target = unwrapExpression(node);
      if (target.type === AST_NODE_TYPES.ObjectExpression) {
        return target;
      }
      if (target.type !== AST_NODE_TYPES.Identifier) {
        return null;
      }
      const definition = findVariable(target, target.name)?.defs[0];
      if (
        definition?.type !== 'Variable' ||
        definition.node.id.type !== AST_NODE_TYPES.Identifier ||
        definition.node.init === null
      ) {
        return null;
      }
      const init = unwrapExpression(definition.node.init);
      return init.type === AST_NODE_TYPES.ObjectExpression ? init : null;
    };

    const checkPropsObject = (node: TSESTree.Node): void => {
      const props = readLocalObject(node);
      const value = props === null ? undefined : findObjectProperty(props, VALUE_PROPERTY);
      if (value !== undefined) {
        report(value.value);
      }
    };

    return {
      JSXOpeningElement(node) {
        if (!isProviderJsxName(node.name)) {
          return;
        }
        for (const attribute of node.attributes) {
          if (attribute.type === AST_NODE_TYPES.JSXSpreadAttribute) {
            checkPropsObject(attribute.argument);
          } else if (
            attribute.name.type === AST_NODE_TYPES.JSXIdentifier &&
            attribute.name.name === VALUE_PROPERTY &&
            attribute.value?.type === AST_NODE_TYPES.JSXExpressionContainer &&
            attribute.value.expression.type !== AST_NODE_TYPES.JSXEmptyExpression
          ) {
            report(attribute.value.expression);
          }
        }
      },
      CallExpression(node) {
        if (!ELEMENT_FACTORIES.has(readCalleeName(node.callee) ?? '')) {
          return;
        }
        const [type, props] = node.arguments;
        if (
          type === undefined ||
          props === undefined ||
          type.type === AST_NODE_TYPES.SpreadElement ||
          props.type === AST_NODE_TYPES.SpreadElement ||
          !isContextExpression(type, 0)
        ) {
          return;
        }
        checkPropsObject(props);
      },
    };
  },
});
