import { isTypeFile, normalizeFilename } from '../ast.ts';
import { createRule } from '../create-rule.ts';

const EXEMPT_TYPE_OR_TEST_FILE_PATTERN = /\.(?:type|test|spec)\.(?:[cm]?ts|tsx)$/;
const DECLARATION_FILE_PATTERN = /\.d\.[cm]?ts$/;

const isExemptFile = (filename: string): boolean => {
  const normalized = normalizeFilename(filename);
  return (
    isTypeFile(normalized) ||
    EXEMPT_TYPE_OR_TEST_FILE_PATTERN.test(normalized) ||
    DECLARATION_FILE_PATTERN.test(normalized)
  );
};

export const typesInTypeFilesRule = createRule({
  name: 'types-in-type-files',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require type aliases and interfaces to be declared only in *.type.ts or *.type.tsx files, and disallow enums in implementation files',
    },
    schema: [],
    messages: {
      typesInTypeFiles:
        '型定義（type / interface）は *.type.ts または *.type.tsx に分離してください。',
      enumNotAllowedInImplFiles:
        'enum は使わず、*.type.ts または *.type.tsx にリテラルユニオン型（または z.enum([...])）として定義してください。',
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
          messageId: 'enumNotAllowedInImplFiles',
        });
      },
    };
  },
});
