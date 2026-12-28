import type { TSESTree } from '@typescript-eslint/utils';
import { readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { traceOrigins } from '../origin.ts';

const RELATIVE_SPECIFIER_PATTERN = /^\.\.?(?:\/|$)/;

const QUERY_PATTERN = /[?#].*$/;

const ASSET_EXTENSIONS: readonly string[] = [
  '.json',
  '.css',
  '.scss',
  '.svg',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.wasm',
];

const SOURCE_EXTENSIONS: readonly string[] = ['.ts', '.tsx', '.mts', '.cts'];

const JS_EXTENSIONS: readonly string[] = ['.js', '.jsx', '.mjs', '.cjs'];

const FILE_EXTENSIONS: readonly string[] = [
  ...SOURCE_EXTENSIONS,
  ...JS_EXTENSIONS,
  ...ASSET_EXTENSIONS,
];

const isMissingExtension = (specifier: string): boolean => {
  const path = specifier.replace(QUERY_PATTERN, '');
  return (
    RELATIVE_SPECIFIER_PATTERN.test(specifier) &&
    !FILE_EXTENSIONS.some((extension) => path.endsWith(extension))
  );
};

export const requireRelativeImportExtensionRule = createRule({
  name: 'require-relative-import-extension',
  meta: {
    type: 'problem',
    docs: {
      description: 'Require relative module specifiers to end with the extension of the real file',
    },
    schema: [],
    messages: {
      missingExtension:
        "相対 import '{{specifier}}' に実ファイルの拡張子がありません。'./invoice.type.ts' や './invoice/index.ts' のように、実在するファイル名を拡張子まで書いてください（使える拡張子: {{extensions}}）。",
    },
  },
  create(context) {
    const checkSource = (source: TSESTree.Node | null): void => {
      if (source === null) {
        return;
      }
      const specifier = traceOrigins(source, context.sourceCode, { mutable: true })
        .map(({ node, path }) => (path.length === 0 ? readStaticString(node) : null))
        .find((candidate) => candidate !== null && isMissingExtension(candidate));
      if (specifier) {
        context.report({
          node: source,
          messageId: 'missingExtension',
          data: {
            specifier,
            extensions: [...SOURCE_EXTENSIONS, ...ASSET_EXTENSIONS].join(' '),
          },
        });
      }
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
