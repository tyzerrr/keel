import { posix } from 'node:path';
import { AST_NODE_TYPES, ASTUtils, type TSESTree } from '@typescript-eslint/utils';
import {
  isTypeFile,
  normalizeFilename,
  readImportedName,
  readMemberPropertyName,
  readPropertyKeyName,
  readStaticString,
} from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { unwrapExpression } from '../expression.ts';
import { extractRelativeSegment, isTestFile, isWebSourceFile } from '../file-target.ts';
import {
  isMethodReference,
  listFirstArgumentCalls,
  reachesOrigin,
  readResolvedMemberName,
  readResolvedPropertyKeyName,
  traceOrigins,
} from '../origin.ts';
import type { ValueOrigin } from '../origin.type.ts';

const WEB_SRC_MARKER = 'apps/web/src/';

const QUERY_KEYS_FILE_PATTERN = /^(?:features\/[^/]+|shared(?:\/.+)?)\/query-keys\.ts$/;

const FEATURE_DIRECTORY_PATTERN = /^features\/(?<directory>[^/]+)\//;

const UI_MODULE = '@keel/ui';

const DEFINE_QUERY_KEYS = 'defineQueryKeys';

const QUERY_PARAMS = 'queryParams';

const QUERY_KEY = 'queryKey';

const POSITIONAL_KEY_METHODS: readonly string[] = [
  'getQueryData',
  'setQueryData',
  'getQueryState',
  'getQueryDefaults',
  'setQueryDefaults',
];

const QUERY_FILTER_METHODS: readonly string[] = [
  'isFetching',
  'getQueriesData',
  'setQueriesData',
  'removeQueries',
  'resetQueries',
  'cancelQueries',
  'invalidateQueries',
  'refetchQueries',
];

const PREDICATE = 'predicate';

const CHECKED_WRAPPERS = { wrappers: 'checked' } as const;

const TRACE_OPTIONS = { mutable: true } as const;

const isQueryKeysFile = (filename: string): boolean =>
  QUERY_KEYS_FILE_PATTERN.test(extractRelativeSegment(filename, WEB_SRC_MARKER) ?? '');

const readFeatureDirectory = (filename: string): string | null =>
  FEATURE_DIRECTORY_PATTERN.exec(extractRelativeSegment(filename, WEB_SRC_MARKER) ?? '')?.groups
    ?.directory ?? null;

const isFactoryPath = (path: readonly string[], member: string): boolean =>
  path.length === 3 && path[1] !== 'all' && path.at(-1) === member;

const isPrefixPath = (path: readonly string[]): boolean =>
  isFactoryPath(path, 'all') || (path.length === 2 && path.at(-1) === 'all');

const listLeadingElements = (
  elements: TSESTree.ArrayExpression['elements'],
): readonly TSESTree.CallExpressionArgument[] => {
  const [first, ...rest] = elements;
  if (!first) {
    return [];
  }
  return first.type === AST_NODE_TYPES.SpreadElement
    ? [first, ...listLeadingElements(rest)]
    : [first];
};

const listKeyBranches = (node: TSESTree.Node): readonly TSESTree.Node[] => {
  const target = unwrapExpression(node, CHECKED_WRAPPERS);
  if (target.type === AST_NODE_TYPES.ConditionalExpression) {
    return [target.consequent, target.alternate].flatMap(listKeyBranches);
  }
  return target.type === AST_NODE_TYPES.LogicalExpression && target.operator !== '&&'
    ? [target.left, target.right].flatMap(listKeyBranches)
    : [target];
};

const isPrototypeSetter = (property: TSESTree.Property): boolean =>
  !property.computed &&
  !property.shorthand &&
  !property.method &&
  property.kind === 'init' &&
  readPropertyKeyName(property) === '__proto__';

const isUiSpecifier = (node: TSESTree.Node, exportName: string): boolean =>
  node.type === AST_NODE_TYPES.ImportSpecifier &&
  node.parent.type === AST_NODE_TYPES.ImportDeclaration &&
  node.parent.source.value === UI_MODULE &&
  readImportedName(node) === exportName;

const isAllowedImport = (node: TSESTree.ImportDeclaration): boolean =>
  node.importKind === 'type' ||
  (node.specifiers.length > 0 &&
    node.specifiers.every(
      (specifier) =>
        (specifier.type === AST_NODE_TYPES.ImportSpecifier && specifier.importKind === 'type') ||
        isUiSpecifier(specifier, DEFINE_QUERY_KEYS) ||
        isUiSpecifier(specifier, QUERY_PARAMS),
    ));

const isTypeExport = ({
  exportKind,
  declaration,
  specifiers,
}: TSESTree.ExportNamedDeclaration): boolean =>
  declaration === null
    ? exportKind === 'type' ||
      (specifiers.length > 0 && specifiers.every((specifier) => specifier.exportKind === 'type'))
    : declaration.type === AST_NODE_TYPES.TSTypeAliasDeclaration ||
      declaration.type === AST_NODE_TYPES.TSInterfaceDeclaration;

export const requireQueryKeyFactoryRule = createRule({
  name: 'require-query-key-factory',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require apps/web query keys to come from defineQueryKeys declarations in query-keys.ts',
    },
    schema: [],
    messages: {
      queryKeyOutsideFactory:
        'クエリキーは query-keys.ts から import した値を、clientQueryKeys.list.key(page, q)・clientQueryKeys.list.all・clientQueryKeys.all の形でこの場所に直接書いてください。配列や変数で渡すと、一覧と詳細を区別できないキーが混ざり、無効化で無関係なクエリまで再取得します。',
      predicateFilter:
        'predicate で対象のクエリを選ばないでください。キーの形に依存した条件が画面に散らばり、無関係なクエリまで対象になります。{ queryKey: clientQueryKeys.list.all } のように、query-keys.ts のキーか接頭辞で指定してください。',
      invalidQueryKeysFile:
        "query-keys.ts には、'@keel/ui' から直接 import した defineQueryKeys と queryParams だけを使い、export const clientQueryKeys = defineQueryKeys('clients', { list: queryParams<[page: number]>() }) の形で書いてください。第 1 引数は空でない文字列リテラル、スコープの値は型引数を付けた queryParams の呼び出しにします（引数のないクエリは queryParams<[]>()）。ほかに書けるのは型の import と export だけです。",
      featureNameMismatch:
        "defineQueryKeys の第 1 引数を、このファイルが置かれた機能のディレクトリ名 '{{directory}}' にしてください（今は '{{feature}}'）。別の機能と同じ名前になると、無効化がその機能のクエリまで再取得します。機能をまたぐキーは shared/query-keys.ts に定義してください。",
    },
  },
  create(context) {
    const filename = normalizeFilename(context.filename);
    if (!isWebSourceFile(filename) || isTestFile(filename) || isTypeFile(filename)) {
      return {};
    }
    const { sourceCode } = context;

    const findDefinitionNode = (identifier: TSESTree.Identifier): TSESTree.Node | null =>
      ASTUtils.findVariable(sourceCode.getScope(identifier), identifier)?.defs[0]?.node ?? null;

    if (isQueryKeysFile(filename)) {
      const readUiCall = (
        node: TSESTree.Node | null | undefined,
        exportName: string,
      ): TSESTree.CallExpression | null => {
        const call = unwrapExpression(node, CHECKED_WRAPPERS);
        if (
          call?.type !== AST_NODE_TYPES.CallExpression ||
          call.callee.type !== AST_NODE_TYPES.Identifier ||
          call.optional
        ) {
          return null;
        }
        const definition = findDefinitionNode(call.callee);
        return definition !== null && isUiSpecifier(definition, exportName) ? call : null;
      };

      const isParamsScope = (property: TSESTree.ObjectLiteralElement): boolean => {
        if (property.type !== AST_NODE_TYPES.Property || property.computed) {
          return false;
        }
        const call = readUiCall(property.value, QUERY_PARAMS);
        return call !== null && call.typeArguments !== undefined && call.arguments.length === 0;
      };

      const directory = readFeatureDirectory(filename);

      const readFeatureName = (node: TSESTree.Expression | null): string | null => {
        const [feature, scopes, ...rest] = readUiCall(node, DEFINE_QUERY_KEYS)?.arguments ?? [];
        const scopeObject = unwrapExpression(scopes, CHECKED_WRAPPERS);
        const hasValidScopes =
          scopeObject?.type === AST_NODE_TYPES.ObjectExpression &&
          scopeObject.properties.every(isParamsScope) &&
          rest.length === 0;
        return hasValidScopes ? readStaticString(feature) || null : null;
      };

      const isAllowedExport = (node: TSESTree.ExportNamedDeclaration): boolean =>
        isTypeExport(node) ||
        (node.declaration?.type === AST_NODE_TYPES.VariableDeclaration &&
          node.declaration.kind === 'const' &&
          node.declaration.declarations.every(
            ({ id, init }) =>
              id.type === AST_NODE_TYPES.Identifier && readFeatureName(init) !== null,
          ));

      const isAllowedStatement = (node: TSESTree.ProgramStatement): boolean =>
        (node.type === AST_NODE_TYPES.ImportDeclaration && isAllowedImport(node)) ||
        (node.type === AST_NODE_TYPES.ExportNamedDeclaration && isAllowedExport(node));

      return {
        Program(program) {
          for (const node of program.body) {
            if (!isAllowedStatement(node)) {
              context.report({ node, messageId: 'invalidQueryKeysFile' });
            }
          }
        },
        'ExportNamedDeclaration > VariableDeclaration > VariableDeclarator'(
          node: TSESTree.VariableDeclarator,
        ) {
          const feature = readFeatureName(node.init);
          if (directory !== null && feature !== null && feature !== directory) {
            context.report({
              node,
              messageId: 'featureNameMismatch',
              data: { directory, feature },
            });
          }
        },
      };
    }

    const isQueryKeysSource = (source: string): boolean =>
      source.startsWith('.') &&
      isQueryKeysFile(posix.normalize(posix.join(posix.dirname(filename), source)));

    const readImportedPath = (node: TSESTree.Node): readonly string[] | null => {
      if (node.type === AST_NODE_TYPES.MemberExpression) {
        const ownerPath = readImportedPath(node.object);
        const propertyName = readMemberPropertyName(node);
        return ownerPath === null || propertyName === null ? null : [...ownerPath, propertyName];
      }
      const definition = node.type === AST_NODE_TYPES.Identifier ? findDefinitionNode(node) : null;
      if (
        definition?.parent?.type !== AST_NODE_TYPES.ImportDeclaration ||
        !isQueryKeysSource(definition.parent.source.value)
      ) {
        return null;
      }
      if (definition.type === AST_NODE_TYPES.ImportNamespaceSpecifier) {
        return [];
      }
      return definition.type === AST_NODE_TYPES.ImportSpecifier
        ? [readImportedName(definition)]
        : null;
    };

    const isFactoryKey = (node: TSESTree.Node): boolean =>
      listKeyBranches(node).every((value) =>
        value.type === AST_NODE_TYPES.CallExpression
          ? isFactoryPath(readImportedPath(value.callee) ?? [], 'key')
          : isPrefixPath(readImportedPath(value) ?? []),
      );

    const checkKey = (node: TSESTree.Node): void => {
      if (!isFactoryKey(node)) {
        context.report({ node, messageId: 'queryKeyOutsideFactory' });
      }
    };

    const isPredicateObject = ({ node, path }: ValueOrigin): boolean =>
      path.length === 0 &&
      node.type === AST_NODE_TYPES.ObjectExpression &&
      node.properties.some(
        (property) =>
          property.type === AST_NODE_TYPES.Property &&
          readResolvedPropertyKeyName(property, sourceCode) === PREDICATE,
      );

    const listInheritedOrigins = (node: TSESTree.Node): readonly ValueOrigin[] =>
      node.type === AST_NODE_TYPES.ObjectExpression
        ? node.properties.flatMap((property) => {
            if (property.type === AST_NODE_TYPES.SpreadElement) {
              return traceOrigins(property.argument, sourceCode, TRACE_OPTIONS);
            }
            return isPrototypeSetter(property)
              ? traceOrigins(property.value, sourceCode, TRACE_OPTIONS)
              : [];
          })
        : [];

    const listFilterOrigins = (
      filters: TSESTree.CallExpressionArgument,
    ): readonly ValueOrigin[] => {
      const visited = new Set<TSESTree.Node>();
      const listArgumentOrigins = (
        argument: TSESTree.CallExpressionArgument,
      ): readonly ValueOrigin[] => {
        if (argument.type !== AST_NODE_TYPES.SpreadElement) {
          return traceOrigins(argument, sourceCode, TRACE_OPTIONS);
        }
        return traceOrigins(argument.argument, sourceCode, TRACE_OPTIONS).flatMap(
          ({ node, path }) => {
            if (
              path.length > 0 ||
              node.type !== AST_NODE_TYPES.ArrayExpression ||
              visited.has(node)
            ) {
              return [];
            }
            visited.add(node);
            return listLeadingElements(node.elements).flatMap(listArgumentOrigins);
          },
        );
      };
      return listArgumentOrigins(filters);
    };

    const hasPredicate = (filters: TSESTree.CallExpressionArgument): boolean =>
      reachesOrigin(listFilterOrigins(filters), isPredicateObject, listInheritedOrigins);

    return {
      'ObjectExpression > Property'(node: TSESTree.Property) {
        if (readResolvedPropertyKeyName(node, sourceCode) === QUERY_KEY) {
          checkKey(node.value);
        }
      },
      AssignmentExpression(node) {
        if (
          node.left.type === AST_NODE_TYPES.MemberExpression &&
          readResolvedMemberName(node.left, sourceCode) === QUERY_KEY
        ) {
          checkKey(node.right);
        }
      },
      CallExpression(node) {
        const calls = listFirstArgumentCalls(node, sourceCode, TRACE_OPTIONS);
        const listArguments = (
          methods: readonly string[],
        ): ReadonlySet<TSESTree.CallExpressionArgument> =>
          new Set(
            calls
              .filter(({ callee }) =>
                methods.some((method) => isMethodReference(callee, sourceCode, method)),
              )
              .map(({ firstArgument }) => firstArgument),
          );
        listArguments(POSITIONAL_KEY_METHODS).forEach(checkKey);
        for (const filters of listArguments(QUERY_FILTER_METHODS)) {
          if (hasPredicate(filters)) {
            context.report({ node: filters, messageId: 'predicateFilter' });
          }
        }
      },
    };
  },
});
