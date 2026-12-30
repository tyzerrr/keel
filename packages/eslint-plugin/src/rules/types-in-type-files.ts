import { isTypeFile } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { isDeclarationFile, isTestFile } from '../file-target.ts';

const TS_FILE_PATTERN = /\.(?:[cm]?ts|tsx)$/;

const isExemptFile = (filename: string): boolean =>
  isTypeFile(filename) ||
  isDeclarationFile(filename) ||
  (isTestFile(filename) && TS_FILE_PATTERN.test(filename));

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
