import { isTypeFile, normalizeFilename } from '../ast.js';
import { createRule } from '../create-rule.js';

const isExemptFile = (filename: string): boolean => {
  const normalized = normalizeFilename(filename);
  return (
    isTypeFile(normalized) ||
    normalized.endsWith('.test.ts') ||
    normalized.endsWith('.test.tsx') ||
    /\.d\.[cm]?ts$/.test(normalized)
  );
};

export const typesInTypeFilesRule = createRule({
  name: 'types-in-type-files',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require type aliases, interfaces, and enums to be declared only in *.type.ts or *.type.tsx files',
    },
    schema: [],
    messages: {
      typesInTypeFiles:
        '型定義（type / interface / enum）は *.type.ts または *.type.tsx に分離してください。',
    },
  },
  create(context) {
    if (isExemptFile(context.filename)) {
      return {};
    }

    return {
      TSTypeAliasDeclaration(node) {
        context.report({
          node,
          messageId: 'typesInTypeFiles',
        });
      },
      TSInterfaceDeclaration(node) {
        context.report({
          node,
          messageId: 'typesInTypeFiles',
        });
      },
      TSEnumDeclaration(node) {
        context.report({
          node,
          messageId: 'typesInTypeFiles',
        });
      },
    };
  },
});
