import type { TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';

const TS_SOURCE_FILE_PATTERN = /\.(?:ts|tsx|mts|cts)$/;

const JS_EXTENSION_PATTERN = /\.(jsx?)$/;

const LOCAL_SPECIFIER_PREFIXES: readonly string[] = ['./', '../', '@/'];

const isLocalSpecifier = (specifier: string): boolean =>
  LOCAL_SPECIFIER_PREFIXES.some((prefix) => specifier.startsWith(prefix));

const isAliasSpecifier = (specifier: string): boolean => specifier.startsWith('@/');

const stripJsExtension = (specifier: string): string =>
  specifier.replace(JS_EXTENSION_PATTERN, '');

const suggestTsSpecifier = (specifier: string): string =>
  specifier.replace(JS_EXTENSION_PATTERN, (_match, extension: string) =>
    extension === 'jsx' ? '.tsx' : '.ts',
  );

export const noJsImportExtensionRule = createRule({
  name: 'no-js-import-extension',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow .js / .jsx extensions on relative and @/ module specifiers in TypeScript files',
    },
    schema: [],
    messages: {
      noJsImportExtension:
        "TypeScript ファイルの相対 import '{{specifier}}' に .js / .jsx 拡張子は使えません。tsconfig の rewriteRelativeImportExtensions により実ファイルの拡張子で書けるため、'{{suggestion}}' のように実在する .ts / .tsx 拡張子を指定してください。",
      noJsImportExtensionAlias:
        "TypeScript ファイルの @/ import '{{specifier}}' に .js / .jsx 拡張子は使えません。tsconfig の rewriteRelativeImportExtensions は @/ エイリアスを書き換えないため、拡張子なしの '{{suggestion}}' または相対の .ts / .tsx パスを指定してください。",
    },
  },
  create(context) {
    if (!TS_SOURCE_FILE_PATTERN.test(normalizeFilename(context.filename))) {
      return {};
    }

    const checkSource = (source: TSESTree.Node | null | undefined): void => {
      if (!source) {
        return;
      }
      const specifier = readStaticString(source);
      if (
        specifier === null ||
        !isLocalSpecifier(specifier) ||
        !JS_EXTENSION_PATTERN.test(specifier)
      ) {
        return;
      }
      if (isAliasSpecifier(specifier)) {
        context.report({
          node: source,
          messageId: 'noJsImportExtensionAlias',
          data: { specifier, suggestion: stripJsExtension(specifier) },
        });
        return;
      }
      context.report({
        node: source,
        messageId: 'noJsImportExtension',
        data: { specifier, suggestion: suggestTsSpecifier(specifier) },
      });
    };

    return {
      ImportDeclaration(node) {
        checkSource(node.source);
      },
      ExportNamedDeclaration(node) {
        checkSource(node.source);
      },
      ExportAllDeclaration(node) {
        checkSource(node.source);
      },
      ImportExpression(node) {
        checkSource(node.source);
      },
      TSImportType(node) {
        checkSource(node.source);
      },
      TSExternalModuleReference(node) {
        checkSource(node.expression);
      },
    };
  },
});
