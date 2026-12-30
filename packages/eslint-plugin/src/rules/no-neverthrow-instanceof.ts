import type { TSESTree } from '@typescript-eslint/utils';
import { createRule } from '../create-rule.ts';
import { isTestFile } from '../file-target.ts';
import { isModuleReference } from '../origin.ts';

const NEVERTHROW_CLASSES: readonly string[] = ['ResultAsync', 'Ok', 'Err'];

const INSPECTED_JSX_FILE_PATTERN = /\.jsx$/;

const isExemptFile = (filename: string): boolean =>
  isTestFile(filename) && !INSPECTED_JSX_FILE_PATTERN.test(filename);

const isNeverthrowModule = (source: string): boolean => source === 'neverthrow';

export const noNeverthrowInstanceofRule = createRule<[], 'noNeverthrowInstanceof'>({
  name: 'no-neverthrow-instanceof',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow instanceof checks against neverthrow ResultAsync / Ok / Err in production code because dual-installed copies fail cross-realm instanceof',
    },
    schema: [],
    messages: {
      noNeverthrowInstanceof:
        'neverthrow の {{name}} に対する instanceof 判定はパッケージ二重解決時に偽陰性になるため禁止です。構造的判定（isOk / isErr / thenable の ResultAsync.fromPromise）を使ってください。',
    },
  },
  defaultOptions: [],
  create(context) {
    if (isExemptFile(context.filename)) {
      return {};
    }

    const readNeverthrowClassName = (node: TSESTree.Expression): string | undefined =>
      NEVERTHROW_CLASSES.find((name) =>
        isModuleReference(node, context.sourceCode, isNeverthrowModule, [name], { mutable: true }),
      );

    return {
      BinaryExpression(node) {
        if (node.operator !== 'instanceof') {
          return;
        }
        const name = readNeverthrowClassName(node.right);
        if (name !== undefined) {
          context.report({
            node,
            messageId: 'noNeverthrowInstanceof',
            data: { name },
          });
        }
      },
    };
  },
});
