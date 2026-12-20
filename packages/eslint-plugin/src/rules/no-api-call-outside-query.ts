import { posix } from 'node:path';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readMemberPropertyName, readStaticString } from '../ast.js';
import { createRule } from '../create-rule.js';

const WEB_SRC_PATTERN = /(?:^|\/)apps\/web\/src\//;
const API_FILE_PATTERN =
  /(?:^|\/)apps\/web\/src\/(?:features\/[^/]+\/api|shared\/(?:[^/]*[-_.])?api(?:[-_.][^/]*)?)\.[cm]?[jt]sx?$/;
const TEST_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const ROUTE_FILE_PATTERN = /(?:^|\/)apps\/web\/src\/routes\//;
const API_MODULE_PATTERN =
  /(?:^|[/@~#])(?:features\/[^/]+\/api|shared\/(?:[^/]*[-_.])?api(?:[-_.][^/]*)?)$/;
const SOURCE_EXTENSION_PATTERN = /\.[cm]?[jt]sx?$/;

const QUERY_CARRIERS: ReadonlySet<string> = new Set([
  'useQuery',
  'useSuspenseQuery',
  'useInfiniteQuery',
  'useSuspenseInfiniteQuery',
  'queryOptions',
  'infiniteQueryOptions',
  'resultQueryOptions',
]);
const QUERY_CLIENT_METHODS: ReadonlySet<string> = new Set([
  'prefetchQuery',
  'fetchQuery',
  'ensureQueryData',
  'prefetchInfiniteQuery',
  'fetchInfiniteQuery',
  'ensureInfiniteQueryData',
]);
const QUERIES_CARRIERS: ReadonlySet<string> = new Set(['useQueries', 'useSuspenseQueries']);
const MUTATION_CARRIERS: ReadonlySet<string> = new Set(['useAppMutation']);
const QUERY_FN_KEY = 'queryFn';
const SKIP_TOKEN_NAME = 'skipToken';
const MUTATION_FN_KEY = 'mutationFn';
const MIN_BRANCHING_API_COUNT = 2;

const isTargetFile = (filename: string): boolean =>
  WEB_SRC_PATTERN.test(filename) &&
  !API_FILE_PATTERN.test(filename) &&
  !TEST_FILE_PATTERN.test(filename);

const isApiModuleSource = (filename: string, source: string | null): boolean => {
  if (source === null) {
    return false;
  }
  const resolved = source.startsWith('.')
    ? posix.normalize(posix.join(posix.dirname(filename), source))
    : source;
  return API_MODULE_PATTERN.test(resolved.replace(SOURCE_EXTENSION_PATTERN, ''));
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

const climbWrappers = (node: TSESTree.Node): TSESTree.Node => {
  const parent = node.parent;
  if (
    parent &&
    (parent.type === AST_NODE_TYPES.TSAsExpression ||
      parent.type === AST_NODE_TYPES.TSSatisfiesExpression ||
      parent.type === AST_NODE_TYPES.TSNonNullExpression ||
      parent.type === AST_NODE_TYPES.TSTypeAssertion ||
      parent.type === AST_NODE_TYPES.ChainExpression) &&
    parent.expression === node
  ) {
    return climbWrappers(parent);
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

const readPropertyKey = (property: TSESTree.Property): string | null => {
  if (property.computed) {
    return readStaticString(property.key);
  }
  if (property.key.type === AST_NODE_TYPES.Identifier) {
    return property.key.name;
  }
  return readStaticString(property.key);
};

const readCarrierCallName = (node: TSESTree.Node): string | null => {
  const outer = climbWrappers(node);
  const parent = outer.parent;
  if (parent?.type !== AST_NODE_TYPES.CallExpression || parent.arguments[0] !== outer) {
    return null;
  }
  return readCalleeName(parent.callee);
};

const isQueryClientMethodArgument = (node: TSESTree.Node, filename: string): boolean => {
  if (!ROUTE_FILE_PATTERN.test(filename)) {
    return false;
  }
  const outer = climbWrappers(node);
  const parent = outer.parent;
  if (parent?.type !== AST_NODE_TYPES.CallExpression || parent.arguments[0] !== outer) {
    return false;
  }
  const callee = unwrapExpression(parent.callee);
  return (
    callee.type === AST_NODE_TYPES.MemberExpression &&
    QUERY_CLIENT_METHODS.has(readMemberPropertyName(callee) ?? '')
  );
};

const isQueriesPropertyValue = (node: TSESTree.Node): boolean => {
  const outer = climbWrappers(node);
  const property = outer.parent;
  if (
    property?.type !== AST_NODE_TYPES.Property ||
    property.value !== outer ||
    readPropertyKey(property) !== 'queries'
  ) {
    return false;
  }
  return QUERIES_CARRIERS.has(readCarrierCallName(property.parent) ?? '');
};

const isQueriesMapCallback = (fn: TSESTree.Node): boolean => {
  const call = fn.parent;
  if (call?.type !== AST_NODE_TYPES.CallExpression || call.arguments[0] !== fn) {
    return false;
  }
  const callee = unwrapExpression(call.callee);
  return (
    callee.type === AST_NODE_TYPES.MemberExpression &&
    readMemberPropertyName(callee) === 'map' &&
    isQueriesPropertyValue(call)
  );
};

const findReturningFunction = (node: TSESTree.Node): TSESTree.Node | null => {
  const parent = node.parent;
  if (parent?.type === AST_NODE_TYPES.ArrowFunctionExpression && parent.body === node) {
    return parent;
  }
  if (parent?.type !== AST_NODE_TYPES.ReturnStatement) {
    return null;
  }
  const block = parent.parent;
  const fn = block?.parent;
  if (
    block?.type === AST_NODE_TYPES.BlockStatement &&
    (fn?.type === AST_NODE_TYPES.ArrowFunctionExpression ||
      fn?.type === AST_NODE_TYPES.FunctionExpression)
  ) {
    return fn;
  }
  return null;
};

const isUseQueriesElement = (objectExpression: TSESTree.Node): boolean => {
  const outer = climbWrappers(objectExpression);
  const parent = outer.parent;
  if (parent?.type === AST_NODE_TYPES.ArrayExpression) {
    return isQueriesPropertyValue(parent);
  }
  const fn = findReturningFunction(outer);
  return fn !== null && isQueriesMapCallback(fn);
};

const isQueryCarrierObject = (
  objectExpression: TSESTree.ObjectExpression,
  filename: string,
): boolean =>
  QUERY_CARRIERS.has(readCarrierCallName(objectExpression) ?? '') ||
  isQueryClientMethodArgument(objectExpression, filename) ||
  isUseQueriesElement(objectExpression);

const isMutationCarrierObject = (objectExpression: TSESTree.ObjectExpression): boolean =>
  MUTATION_CARRIERS.has(readCarrierCallName(objectExpression) ?? '');

const isSkipToken = (node: TSESTree.Node): boolean => {
  const target = unwrapExpression(node);
  if (target.type === AST_NODE_TYPES.Identifier) {
    return target.name === SKIP_TOKEN_NAME;
  }
  return (
    target.type === AST_NODE_TYPES.MemberExpression &&
    readMemberPropertyName(target) === SKIP_TOKEN_NAME
  );
};

const climbSkipTokenConditional = (node: TSESTree.Node): TSESTree.Node | null => {
  const parent = node.parent;
  if (parent?.type !== AST_NODE_TYPES.ConditionalExpression || parent.test === node) {
    return null;
  }
  const other = parent.consequent === node ? parent.alternate : parent.consequent;
  return isSkipToken(other) ? climbWrappers(parent) : null;
};

const findAllowedCarrierProperty = (
  value: TSESTree.Node,
  filename: string,
): TSESTree.Property | null => {
  const wrapped = climbWrappers(value);
  const skipTokenBranch = climbSkipTokenConditional(wrapped);
  const outer = skipTokenBranch ?? wrapped;
  const property = outer.parent;
  if (
    property?.type !== AST_NODE_TYPES.Property ||
    property.value !== outer ||
    property.parent.type !== AST_NODE_TYPES.ObjectExpression
  ) {
    return null;
  }
  const key = readPropertyKey(property);
  if (key === QUERY_FN_KEY && isQueryCarrierObject(property.parent, filename)) {
    return property;
  }
  if (
    skipTokenBranch === null &&
    key === MUTATION_FN_KEY &&
    isMutationCarrierObject(property.parent)
  ) {
    return property;
  }
  return null;
};

const climbMemberChain = (node: TSESTree.Node): TSESTree.Node => {
  const parent = node.parent;
  if (parent?.type === AST_NODE_TYPES.MemberExpression && parent.object === node) {
    return climbMemberChain(parent);
  }
  if (parent?.type === AST_NODE_TYPES.ChainExpression) {
    return climbMemberChain(parent);
  }
  return node;
};

const hasTypeQueryAncestor = (node: TSESTree.Node): boolean => {
  const parent = node.parent;
  if (!parent) {
    return false;
  }
  return parent.type === AST_NODE_TYPES.TSTypeQuery || hasTypeQueryAncestor(parent);
};

const findEnclosingCarrierProperty = (
  node: TSESTree.Node,
  filename: string,
): TSESTree.Property | null => {
  const parent = node.parent;
  if (!parent) {
    return null;
  }
  if (
    parent.type === AST_NODE_TYPES.ArrowFunctionExpression ||
    parent.type === AST_NODE_TYPES.FunctionExpression
  ) {
    const carrier = findAllowedCarrierProperty(parent, filename);
    if (carrier !== null) {
      return carrier;
    }
  }
  return findEnclosingCarrierProperty(parent, filename);
};

const readNamespaceMember = (
  identifier: TSESTree.Identifier,
  qualified: string | null,
): TSESTree.MemberExpression | null => {
  const parent = identifier.parent;
  return qualified !== null &&
    parent?.type === AST_NODE_TYPES.MemberExpression &&
    parent.object === identifier
    ? parent
    : null;
};

const readApiSymbolKey = (identifier: TSESTree.Identifier, qualified: string | null): string => {
  const member = readNamespaceMember(identifier, qualified);
  return member === null
    ? identifier.name
    : `${identifier.name}.${readMemberPropertyName(member) ?? '?'}`;
};

const isDynamicNamespaceAccess = (
  identifier: TSESTree.Identifier,
  qualified: string | null,
): boolean => {
  const member = readNamespaceMember(identifier, qualified);
  return member !== null && readMemberPropertyName(member) === null;
};

const hasValueSpecifier = (
  node: TSESTree.ExportNamedDeclaration | TSESTree.ExportAllDeclaration,
): boolean => {
  if (node.exportKind === 'type') {
    return false;
  }
  if (node.type === AST_NODE_TYPES.ExportAllDeclaration) {
    return true;
  }
  return node.specifiers.some((specifier) => specifier.exportKind !== 'type');
};

export const noApiCallOutsideQueryRule = createRule({
  name: 'no-api-call-outside-query',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require apps/web API functions to be referenced only from queryFn / mutationFn of TanStack Query or useAppMutation',
    },
    schema: [],
    messages: {
      noApiCallOutsideQuery:
        'API 関数 {{name}} は useQuery / queryOptions などの queryFn、または useAppMutation の mutationFn に渡す関数の中でのみ参照してください。useEffect やイベントハンドラ、レンダー中に直接呼ばないでください。',
      noBranchingMutationFn:
        'mutationFn の中で複数の API 関数 ({{names}}) を呼び分けないでください。作成と更新などは別々の useAppMutation に分けてください。',
      noApiReexport:
        'API モジュール ({{source}}) を再エクスポートしないでください。API 関数は利用側で直接 import し、queryFn / mutationFn の中で呼んでください。',
      noDynamicApiImport:
        'API モジュール ({{source}}) を動的 import しないでください。静的に import して queryFn / mutationFn の中で呼んでください。',
    },
  },
  create(context) {
    const filename = normalizeFilename(context.filename);
    if (!isTargetFile(filename)) {
      return {};
    }

    const mutationFnSymbols = new Map<TSESTree.Property, Set<string>>();

    const recordMutationSymbol = (property: TSESTree.Property, key: string): void => {
      if (readPropertyKey(property) !== MUTATION_FN_KEY) {
        return;
      }
      const symbols = mutationFnSymbols.get(property) ?? new Set<string>();
      symbols.add(key);
      mutationFnSymbols.set(property, symbols);
    };

    const checkReference = (identifier: TSESTree.Identifier, qualified: string | null): void => {
      if (hasTypeQueryAncestor(identifier)) {
        return;
      }
      const symbolKey = readApiSymbolKey(identifier, qualified);
      const carrier =
        findAllowedCarrierProperty(climbMemberChain(identifier), filename) ??
        findEnclosingCarrierProperty(identifier, filename);
      const isDynamicInMutationFn =
        carrier !== null &&
        readPropertyKey(carrier) === MUTATION_FN_KEY &&
        isDynamicNamespaceAccess(identifier, qualified);
      if (carrier === null || isDynamicInMutationFn) {
        context.report({
          node: identifier,
          messageId: 'noApiCallOutsideQuery',
          data: { name: symbolKey },
        });
        return;
      }
      recordMutationSymbol(carrier, symbolKey);
    };

    const checkVariable = (variable: TSESLint.Scope.Variable, qualified: string | null): void => {
      for (const reference of variable.references) {
        if (reference.isValueReference && reference.identifier.type === AST_NODE_TYPES.Identifier) {
          checkReference(reference.identifier, qualified);
        }
      }
    };

    return {
      ImportDeclaration(node) {
        if (node.importKind === 'type' || !isApiModuleSource(filename, node.source.value)) {
          return;
        }
        for (const specifier of node.specifiers) {
          if (
            specifier.type === AST_NODE_TYPES.ImportSpecifier &&
            specifier.importKind === 'type'
          ) {
            continue;
          }
          const qualified =
            specifier.type === AST_NODE_TYPES.ImportSpecifier ? null : specifier.local.name;
          for (const variable of context.sourceCode.getDeclaredVariables(specifier)) {
            checkVariable(variable, qualified);
          }
        }
      },
      ExportNamedDeclaration(node) {
        if (
          node.source !== null &&
          isApiModuleSource(filename, node.source.value) &&
          hasValueSpecifier(node)
        ) {
          context.report({
            node,
            messageId: 'noApiReexport',
            data: { source: node.source.value },
          });
        }
      },
      ExportAllDeclaration(node) {
        if (isApiModuleSource(filename, node.source.value) && hasValueSpecifier(node)) {
          context.report({
            node,
            messageId: 'noApiReexport',
            data: { source: node.source.value },
          });
        }
      },
      ImportExpression(node) {
        const source = readStaticString(node.source);
        if (isApiModuleSource(filename, source)) {
          context.report({
            node,
            messageId: 'noDynamicApiImport',
            data: { source: source ?? '' },
          });
        }
      },
      'Program:exit'() {
        for (const [property, symbols] of mutationFnSymbols) {
          if (symbols.size >= MIN_BRANCHING_API_COUNT) {
            context.report({
              node: property,
              messageId: 'noBranchingMutationFn',
              data: { names: [...symbols].toSorted().join(', ') },
            });
          }
        }
      },
    };
  },
});
