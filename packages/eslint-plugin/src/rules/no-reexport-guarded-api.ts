import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { readModuleExportName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { unwrapExpression } from '../expression.ts';
import { readModuleExport, traceOrigins } from '../origin.ts';
import type { ValueOrigin } from '../origin.type.ts';
import { SCOPED_REPO_FACTORIES } from '../scoped-repo-factory.ts';

const WHOLE_MODULE_PATTERN = /^(?:hono|pg|pg-pool|@electric-sql\/pglite|postgres)(?:\/|$)/;

const ARCHIVE_MODULE_PATTERN = /^@keel\/runtime\/archive$/;

const GUARDED_EXPORTS: readonly {
  readonly module: RegExp;
  readonly names: ReadonlySet<string>;
}[] = [
  { module: /^@hono\/zod-openapi$/, names: new Set(['createRoute', 'OpenAPIHono']) },
  {
    module: /^drizzle-orm(?:\/|$)/,
    names: new Set(['sql', 'drizzle', 'like', 'ilike', 'notLike', 'notIlike']),
  },
  {
    module: /^@tanstack\/react-query$/,
    names: new Set(['QueryClient', 'useMutation', 'mutationOptions']),
  },
  { module: /^@tanstack\/query-core$/, names: new Set(['QueryClient', 'MutationObserver']) },
  {
    module: /^@keel\/runtime\/http$/,
    names: new Set(['requireRole', 'requireIdempotency', 'publicRoute', 'createKeelApp']),
  },
  { module: /^neverthrow$/, names: new Set(['safeTry']) },
];

const isGuardedModule = (source: string): boolean =>
  WHOLE_MODULE_PATTERN.test(source) ||
  GUARDED_EXPORTS.some(({ module }) => module.test(source)) ||
  SCOPED_REPO_FACTORIES.some((scoped) => scoped.source === source);

const isGuardedExport = (source: string, name: string): boolean =>
  WHOLE_MODULE_PATTERN.test(source) ||
  GUARDED_EXPORTS.some(({ module, names }) => module.test(source) && names.has(name)) ||
  SCOPED_REPO_FACTORIES.some((scoped) => scoped.source === source && scoped.factory === name);

const readGuardedExport = (
  origin: ValueOrigin,
): { readonly source: string; readonly name: string } | null => {
  const moduleExport = readModuleExport(origin);
  if (moduleExport === null) {
    return null;
  }
  const { source, path } = moduleExport;
  const [member, ...rest] = path;
  const isDefaultMember = moduleExport.name === 'default' && typeof member === 'string';
  const name = isDefaultMember ? member : moduleExport.name;
  const isWholeValue = (isDefaultMember ? rest : path).length === 0;
  return (isWholeValue || WHOLE_MODULE_PATTERN.test(source)) && isGuardedExport(source, name)
    ? { source, name }
    : null;
};

const readNamespaceSource = (node: TSESTree.Node): string | null => {
  if (node.type === AST_NODE_TYPES.ImportExpression) {
    return readStaticString(unwrapExpression(node.source));
  }
  return node.type === AST_NODE_TYPES.ImportNamespaceSpecifier &&
    node.parent.type === AST_NODE_TYPES.ImportDeclaration &&
    node.parent.importKind !== 'type'
    ? node.parent.source.value
    : null;
};

const readGuardedNamespace = ({
  node,
  path,
}: ValueOrigin): { readonly source: string; readonly name: string } | null => {
  const source = path.length === 0 ? readNamespaceSource(node) : null;
  return source !== null && isGuardedModule(source) ? { source, name: '*' } : null;
};

const listContainedValues = (node: TSESTree.Node): readonly TSESTree.Node[] => {
  if (node.type === AST_NODE_TYPES.ObjectExpression) {
    return node.properties.map((property) =>
      property.type === AST_NODE_TYPES.SpreadElement ? property.argument : property.value,
    );
  }
  if (node.type === AST_NODE_TYPES.ArrayExpression) {
    return node.elements.flatMap((element) => {
      if (element === null) {
        return [];
      }
      return [element.type === AST_NODE_TYPES.SpreadElement ? element.argument : element];
    });
  }
  return [];
};

export const noReexportGuardedApiRule = createRule({
  name: 'no-reexport-guarded-api',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow re-exporting APIs whose usage is guarded by import-based lint rules, because an alias hides them from those rules',
    },
    schema: [],
    messages: {
      noReexportGuardedApi:
        "'{{source}}' の {{name}} を再 export しないでください。import 元で判定するガードレールが、再 export した先では効かなくなります。使うファイルで '{{source}}' から直接 import してください。",
    },
  },
  create(context) {
    const { sourceCode } = context;
    const visited = new Set<TSESTree.Node>();

    const checkExportedValue = (value: TSESTree.Node): void => {
      const origins = traceOrigins(value, sourceCode, { mutable: true });
      const guarded = origins
        .map((origin) => readGuardedExport(origin) ?? readGuardedNamespace(origin))
        .find((api) => api !== null);
      if (guarded) {
        context.report({ node: value, messageId: 'noReexportGuardedApi', data: guarded });
        return;
      }
      for (const { node, path } of origins) {
        if (path.length > 0 || visited.has(node)) {
          continue;
        }
        visited.add(node);
        for (const contained of listContainedValues(node)) {
          checkExportedValue(contained);
        }
      }
    };

    const checkSourceSpecifiers = (
      specifiers: readonly TSESTree.ExportSpecifier[],
      source: string,
    ): void => {
      for (const specifier of specifiers) {
        const name = readModuleExportName(specifier.local);
        if (specifier.exportKind !== 'type' && isGuardedExport(source, name)) {
          context.report({
            node: specifier,
            messageId: 'noReexportGuardedApi',
            data: { source, name },
          });
        }
      }
    };

    return {
      ExportAllDeclaration(node) {
        const source = node.source.value;
        if (node.exportKind !== 'type' && ARCHIVE_MODULE_PATTERN.test(source)) {
          context.report({
            node,
            messageId: 'noReexportGuardedApi',
            data: { source, name: '*' },
          });
        }
      },
      ExportNamedDeclaration(node) {
        if (node.exportKind === 'type') {
          return;
        }
        if (node.source !== null) {
          checkSourceSpecifiers(node.specifiers, node.source.value);
          return;
        }
        for (const specifier of node.specifiers) {
          if (specifier.exportKind !== 'type') {
            checkExportedValue(specifier.local);
          }
        }
        if (node.declaration?.type === AST_NODE_TYPES.VariableDeclaration) {
          for (const { identifiers } of sourceCode.getDeclaredVariables(node.declaration)) {
            for (const identifier of identifiers) {
              checkExportedValue(identifier);
            }
          }
        }
      },
      ExportDefaultDeclaration(node) {
        checkExportedValue(node.declaration);
      },
    };
  },
});
