import { posix } from 'node:path';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import {
  normalizeFilename,
  readCalleeName,
  readMemberPropertyName,
  readPropertyKeyName,
  readStaticString,
} from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { climbWrappers, unwrapExpression } from '../expression.ts';
import { extractRelativeSegment, isTestFile, isWebSourceFile } from '../file-target.ts';
import { traceOrigins } from '../origin.ts';

const API_RELATIVE_FILE_PATTERN =
  /^(?:features\/[^/]+\/api|shared\/(?:[^/]*[-_.])?api(?:[-_.][^/]*)?)\.[cm]?[jt]sx?$/;
const ROUTE_RELATIVE_PATTERN = /^routes\//;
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
const REQUEST_KEY = 'request';
const MUTATION_KEYS: ReadonlySet<string | null> = new Set([REQUEST_KEY, MUTATION_FN_KEY]);
const MIN_BRANCHING_API_COUNT = 2;
const CHECKED_WRAPPERS = { wrappers: 'checked' } as const;

const isApiModuleSource = (filename: string, source: string | null): boolean => {
  if (source === null) {
    return false;
  }
  const resolved = source.startsWith('.')
    ? posix.normalize(posix.join(posix.dirname(filename), source))
    : source;
  return API_MODULE_PATTERN.test(resolved.replace(SOURCE_EXTENSION_PATTERN, ''));
};

const readCarrierCallName = (node: TSESTree.Node): string | null => {
  const outer = climbWrappers(node, CHECKED_WRAPPERS);
  const parent = outer.parent;
  if (parent?.type !== AST_NODE_TYPES.CallExpression || parent.arguments[0] !== outer) {
    return null;
  }
  return readCalleeName(parent.callee);
};

const isQueryClientMethodArgument = (node: TSESTree.Node, inRouteFile: boolean): boolean => {
  if (!inRouteFile) {
    return false;
  }
  const outer = climbWrappers(node, CHECKED_WRAPPERS);
  const parent = outer.parent;
  if (parent?.type !== AST_NODE_TYPES.CallExpression || parent.arguments[0] !== outer) {
    return false;
  }
  const callee = unwrapExpression(parent.callee, CHECKED_WRAPPERS);
  return (
    callee.type === AST_NODE_TYPES.MemberExpression &&
    QUERY_CLIENT_METHODS.has(readMemberPropertyName(callee) ?? '')
  );
};

const isQueriesPropertyValue = (node: TSESTree.Node): boolean => {
  const outer = climbWrappers(node, CHECKED_WRAPPERS);
  const property = outer.parent;
  if (
    property?.type !== AST_NODE_TYPES.Property ||
    property.value !== outer ||
    readPropertyKeyName(property) !== 'queries'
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
  const callee = unwrapExpression(call.callee, CHECKED_WRAPPERS);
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
  const outer = climbWrappers(objectExpression, CHECKED_WRAPPERS);
  const parent = outer.parent;
  if (parent?.type === AST_NODE_TYPES.ArrayExpression) {
    return isQueriesPropertyValue(parent);
  }
  const fn = findReturningFunction(outer);
  return fn !== null && isQueriesMapCallback(fn);
};

const isQueryCarrierObject = (
  objectExpression: TSESTree.ObjectExpression,
  inRouteFile: boolean,
): boolean =>
  QUERY_CARRIERS.has(readCarrierCallName(objectExpression) ?? '') ||
  isQueryClientMethodArgument(objectExpression, inRouteFile) ||
  isUseQueriesElement(objectExpression);

const isMutationCarrierObject = (objectExpression: TSESTree.ObjectExpression): boolean =>
  MUTATION_CARRIERS.has(readCarrierCallName(objectExpression) ?? '');

const isSkipToken = (node: TSESTree.Node): boolean => {
  const target = unwrapExpression(node, CHECKED_WRAPPERS);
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
  return isSkipToken(other) ? climbWrappers(parent, CHECKED_WRAPPERS) : null;
};

const findAllowedCarrierProperty = (
  value: TSESTree.Node,
  inRouteFile: boolean,
): TSESTree.Property | null => {
  const wrapped = climbWrappers(value, CHECKED_WRAPPERS);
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
  const key = readPropertyKeyName(property);
  if (key === QUERY_FN_KEY && isQueryCarrierObject(property.parent, inRouteFile)) {
    return property;
  }
  if (
    skipTokenBranch === null &&
    MUTATION_KEYS.has(key) &&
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
  inRouteFile: boolean,
): TSESTree.Property | null => {
  const parent = node.parent;
  if (!parent) {
    return null;
  }
  if (
    parent.type === AST_NODE_TYPES.ArrowFunctionExpression ||
    parent.type === AST_NODE_TYPES.FunctionExpression
  ) {
    const carrier = findAllowedCarrierProperty(parent, inRouteFile);
    if (carrier !== null) {
      return carrier;
    }
  }
  return findEnclosingCarrierProperty(parent, inRouteFile);
};

const readNamespaceMember = (
  identifier: TSESTree.Identifier,
  qualified: string | null,
): TSESTree.MemberExpression | null => {
  if (qualified === null) {
    return null;
  }
  const outer = climbWrappers(identifier);
  const parent = outer.parent;
  return parent?.type === AST_NODE_TYPES.MemberExpression && parent.object === outer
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
        'Require apps/web API functions to be referenced only from queryFn of TanStack Query or request / mutationFn of useAppMutation',
    },
    schema: [],
    messages: {
      noApiCallOutsideQuery:
        'API 関数 {{name}} は useQuery / queryOptions などの queryFn、または useAppMutation の request に渡す関数の中でのみ参照してください。useEffect やイベントハンドラ、レンダー中に直接呼ばないでください。',
      noBranchingMutationFn:
        'mutationFn の中で複数の API 関数 ({{names}}) を呼び分けないでください。作成と更新などは別々の useAppMutation に分けてください。',
      noBranchingRequest:
        'request の中で複数の API 関数 ({{names}}) を呼び分けないでください。作成と更新などは別々の useAppMutation に分けてください。',
      noApiReexport:
        'API モジュール ({{source}}) を再エクスポートしないでください。API 関数は利用側で直接 import し、queryFn / request の中で呼んでください。',
      noDynamicApiImport:
        'API モジュール ({{source}}) を動的 import しないでください。静的に import して queryFn / request の中で呼んでください。',
    },
  },
  create(context) {
    const filename = normalizeFilename(context.filename);
    const relativeWebPath = extractRelativeSegment(filename, 'apps/web/src/');
    if (
      !isWebSourceFile(filename) ||
      relativeWebPath === null ||
      API_RELATIVE_FILE_PATTERN.test(relativeWebPath) ||
      isTestFile(filename)
    ) {
      return {};
    }
    const inRouteFile = ROUTE_RELATIVE_PATTERN.test(relativeWebPath);
    const { sourceCode } = context;

    const mutationSymbols = new Map<TSESTree.Property, Set<string>>();

    const recordMutationSymbol = (property: TSESTree.Property, key: string): void => {
      if (!MUTATION_KEYS.has(readPropertyKeyName(property))) {
        return;
      }
      const symbols = mutationSymbols.get(property) ?? new Set<string>();
      symbols.add(key);
      mutationSymbols.set(property, symbols);
    };

    const checkReference = (identifier: TSESTree.Identifier, qualified: string | null): void => {
      if (hasTypeQueryAncestor(identifier)) {
        return;
      }
      const symbolKey = readApiSymbolKey(identifier, qualified);
      const carrier =
        findAllowedCarrierProperty(climbMemberChain(identifier), inRouteFile) ??
        findEnclosingCarrierProperty(identifier, inRouteFile);
      const isDynamicInMutation =
        carrier !== null &&
        MUTATION_KEYS.has(readPropertyKeyName(carrier)) &&
        isDynamicNamespaceAccess(identifier, qualified);
      if (carrier === null || isDynamicInMutation) {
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
          for (const variable of sourceCode.getDeclaredVariables(specifier)) {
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
        const apiSource = traceOrigins(node.source, sourceCode, { mutable: true })
          .flatMap(({ node: originNode, path }) => {
            const text = path.length === 0 ? readStaticString(originNode) : null;
            return text !== null && isApiModuleSource(filename, text) ? [text] : [];
          })
          .at(0);
        if (apiSource !== undefined) {
          context.report({
            node,
            messageId: 'noDynamicApiImport',
            data: { source: apiSource },
          });
        }
      },
      'Program:exit'() {
        for (const [property, symbols] of mutationSymbols) {
          if (symbols.size >= MIN_BRANCHING_API_COUNT) {
            context.report({
              node: property,
              messageId:
                readPropertyKeyName(property) === REQUEST_KEY
                  ? 'noBranchingRequest'
                  : 'noBranchingMutationFn',
              data: { names: [...symbols].toSorted().join(', ') },
            });
          }
        }
      },
    };
  },
});
