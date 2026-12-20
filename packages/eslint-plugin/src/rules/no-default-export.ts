import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename } from '../ast.js';
import { createRule } from '../create-rule.js';

const EXEMPT_FILE_PATTERNS: readonly RegExp[] = [
  /(?:^|\/)[^/]+\.config\.(?:d\.)?(?:ts|tsx|mts|cts|js|mjs|cjs)$/,
  /(?:^|\/)packages\/eslint-plugin\/src\/index\.ts$/,
];

const ALLOW_SEGMENT = '[A-Za-z0-9_-][A-Za-z0-9_.-]*';

const SAFE_ALLOW_FILE_PATTERN = `^(?:${ALLOW_SEGMENT}/)+${ALLOW_SEGMENT}\\.(?:d\\.)?[cm]?[jt]sx?$`;

const matchesAllowFile = (normalizedFilename: string, pattern: string): boolean =>
  normalizedFilename === pattern || normalizedFilename.endsWith(`/${pattern}`);

const isDefaultExportName = (node: TSESTree.Identifier | TSESTree.StringLiteral): boolean =>
  (node.type === AST_NODE_TYPES.Identifier && node.name === 'default') ||
  (node.type === AST_NODE_TYPES.Literal && node.value === 'default');

export const noDefaultExportRule = createRule<
  [{ readonly allowFiles?: readonly string[] }],
  'noDefaultExport'
>({
  name: 'no-default-export',
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow default exports outside config files and explicitly allowed files',
    },
    defaultOptions: [{ allowFiles: [] }],
    schema: [
      {
        type: 'object',
        properties: {
          allowFiles: {
            type: 'array',
            items: { type: 'string', pattern: SAFE_ALLOW_FILE_PATTERN },
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      noDefaultExport:
        'default export はインポート側で任意の名前を付けられて公開 API 境界やリネーム追跡が曖昧になるため禁止です。export const foo = ... や export { foo } のような名前付きエクスポート (named export) を使ってください。',
    },
  },
  create(context, [options]) {
    const normalizedFilename = normalizeFilename(context.filename);
    const allowFiles = options.allowFiles ?? [];
    if (
      EXEMPT_FILE_PATTERNS.some((pattern) => pattern.test(normalizedFilename)) ||
      allowFiles.some((pattern) => matchesAllowFile(normalizedFilename, pattern))
    ) {
      return {};
    }

    return {
      ExportDefaultDeclaration(node) {
        context.report({ node, messageId: 'noDefaultExport' });
      },
      ExportNamedDeclaration(node) {
        for (const specifier of node.specifiers) {
          if (isDefaultExportName(specifier.exported)) {
            context.report({ node: specifier, messageId: 'noDefaultExport' });
          }
        }
      },
      ExportAllDeclaration(node) {
        if (node.exported !== null && isDefaultExportName(node.exported)) {
          context.report({ node, messageId: 'noDefaultExport' });
        }
      },
    };
  },
});
