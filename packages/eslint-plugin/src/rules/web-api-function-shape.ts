import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { readImportedName, readModuleExportName } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import {
  isDeclarationFile,
  isTestFile,
  isWebFeatureApiFile,
  isWebSourceFile,
} from '../file-target.ts';

const KEEL_UI_SOURCE = '@keel/ui';
const API_CALLS: ReadonlySet<string> = new Set(['apiGet', 'apiMutation']);
const DEFAULT_EXPORT_NAME = 'default';
const EXPORT_ALL_NAME = '*';

const readImportDefinition = (definition: TSESLint.Scope.Definition | undefined): string | null => {
  const node = definition?.node;
  return node?.type === AST_NODE_TYPES.ImportSpecifier &&
    node.parent.type === AST_NODE_TYPES.ImportDeclaration &&
    node.parent.source.value === KEEL_UI_SOURCE
    ? readImportedName(node)
    : null;
};

export const webApiFunctionShapeRule = createRule({
  name: 'web-api-function-shape',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require apiGet / apiMutation calls to live in apps/web/src/features/*/api.ts, one call per exported arrow function, so that keel featuremap can trace API usage by named imports',
    },
    schema: [],
    messages: {
      misplacedCall:
        '{{name}} の呼び出しは、features/<機能>/api.ts の関数に書いてください。ページがどの API を呼ぶかを、関数の import から追えるようにするためです。',
      invalidApiExport:
        "API 関数のファイルから export する値 {{name}} は、apiGet か apiMutation の呼び出し 1 つをそのまま返す関数にしてください。例: export const listClients = (query: ClientsQuery): ResultAsync<Clients, ApiError> => apiGet({ path: '/api/clients', query, schema }); 定数や変換の関数は別のファイルに置き、型は export type で出してください。",
      unexportedCall:
        '{{name}} の呼び出しは、export する関数の本体として 1 つだけ書いてください。補助関数の中や、ほかの式の一部として呼ばないでください。',
    },
  },
  create(context) {
    const { filename, sourceCode } = context;
    if (!isWebSourceFile(filename) || isTestFile(filename) || isDeclarationFile(filename)) {
      return {};
    }

    const readApiCallName = (node: TSESTree.Node): string | null => {
      if (
        node.type !== AST_NODE_TYPES.CallExpression ||
        node.callee.type !== AST_NODE_TYPES.Identifier
      ) {
        return null;
      }
      const { callee } = node;
      const reference = sourceCode
        .getScope(callee)
        .references.find(({ identifier }) => identifier === callee);
      const name = readImportDefinition(reference?.resolved?.defs[0]);
      return name !== null && API_CALLS.has(name) ? name : null;
    };

    if (!isWebFeatureApiFile(filename)) {
      return {
        CallExpression(node) {
          const name = readApiCallName(node);
          if (name !== null) {
            context.report({ node, messageId: 'misplacedCall', data: { name } });
          }
        },
      };
    }

    const readReturnedCall = (declarator: TSESTree.VariableDeclarator): TSESTree.Node | null => {
      const fn = declarator.init;
      return declarator.id.type === AST_NODE_TYPES.Identifier &&
        fn?.type === AST_NODE_TYPES.ArrowFunctionExpression &&
        !fn.async &&
        readApiCallName(fn.body) !== null
        ? fn.body
        : null;
    };

    const isApprovedCall = (call: TSESTree.CallExpression): boolean => {
      const declarator = call.parent.parent;
      return (
        declarator?.type === AST_NODE_TYPES.VariableDeclarator &&
        readReturnedCall(declarator) === call &&
        declarator.parent.kind === 'const' &&
        declarator.parent.parent.type === AST_NODE_TYPES.ExportNamedDeclaration
      );
    };

    const reportExport = (node: TSESTree.Node, name: string): void => {
      context.report({ node, messageId: 'invalidApiExport', data: { name } });
    };

    const checkVariables = (declaration: TSESTree.VariableDeclaration): void => {
      declaration.declarations
        .filter(
          (declarator) => declaration.kind !== 'const' || readReturnedCall(declarator) === null,
        )
        .forEach(({ id }) => {
          reportExport(id, sourceCode.getText(id));
        });
    };

    const checkDeclaration = (declaration: TSESTree.NamedExportDeclarations): void => {
      if (declaration.type === AST_NODE_TYPES.VariableDeclaration) {
        checkVariables(declaration);
        return;
      }
      if (
        declaration.type !== AST_NODE_TYPES.TSTypeAliasDeclaration &&
        declaration.type !== AST_NODE_TYPES.TSInterfaceDeclaration
      ) {
        const id = declaration.id ?? declaration;
        reportExport(id, sourceCode.getText(id));
      }
    };

    return {
      CallExpression(node) {
        const name = readApiCallName(node);
        if (name !== null && !isApprovedCall(node)) {
          context.report({ node, messageId: 'unexportedCall', data: { name } });
        }
      },
      ExportNamedDeclaration(node) {
        if (node.exportKind === 'type') {
          return;
        }
        if (node.declaration !== null) {
          checkDeclaration(node.declaration);
          return;
        }
        node.specifiers
          .filter(({ exportKind }) => exportKind !== 'type')
          .forEach(({ exported }) => {
            reportExport(exported, readModuleExportName(exported));
          });
      },
      ExportAllDeclaration(node) {
        if (node.exportKind !== 'type') {
          reportExport(
            node,
            node.exported === null ? EXPORT_ALL_NAME : readModuleExportName(node.exported),
          );
        }
      },
      ExportDefaultDeclaration(node) {
        if (node.declaration.type !== AST_NODE_TYPES.TSInterfaceDeclaration) {
          reportExport(node, DEFAULT_EXPORT_NAME);
        }
      },
    };
  },
});
