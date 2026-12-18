import type { TSESTree } from '@typescript-eslint/utils';
import { createRule } from '../create-rule.js';

const isLeadingShebang = (comment: TSESTree.Comment, sourceText: string): boolean =>
  comment.loc.start.line === 1 &&
  comment.loc.start.column === 0 &&
  sourceText.slice(comment.range[0], comment.range[0] + 2) === '#!';

export const noCommentsRule = createRule({
  name: 'no-comments',
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow source code comments except a leading shebang directive',
    },
    schema: [],
    messages: {
      noComments:
        'ソースコード内のコメントは禁止されています。型と明確な命名で意図を表現してください。',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode;
    return {
      Program() {
        for (const comment of sourceCode.getAllComments()) {
          if (isLeadingShebang(comment, sourceCode.text)) {
            continue;
          }
          context.report({
            loc: comment.loc,
            messageId: 'noComments',
          });
        }
      },
    };
  },
});
