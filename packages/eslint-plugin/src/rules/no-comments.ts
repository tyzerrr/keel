import { AST_TOKEN_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename } from '../ast.js';
import { createRule } from '../create-rule.js';

const DECLARATION_FILE_PATTERN = /\.d\.[cm]?ts$/;

const TRIPLE_SLASH_TYPES_OR_LIB_PATTERN =
  /^\/\s*<reference\s+(?:types|lib)\s*=\s*(?:"[^"\r\n]+"|'[^'\r\n]+')\s*\/>\s*$/;

const isLeadingShebang = (comment: TSESTree.Comment, sourceText: string): boolean =>
  comment.loc.start.line === 1 &&
  comment.loc.start.column === 0 &&
  sourceText.slice(comment.range[0], comment.range[0] + 2) === '#!';

const isLeadingTripleSlashReference = (
  comment: TSESTree.Comment,
  firstStatementStart: number | undefined,
): boolean =>
  comment.type === AST_TOKEN_TYPES.Line &&
  (firstStatementStart === undefined || comment.range[1] <= firstStatementStart) &&
  TRIPLE_SLASH_TYPES_OR_LIB_PATTERN.test(comment.value);

export const noCommentsRule = createRule({
  name: 'no-comments',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow source code comments except a leading shebang and leading types/lib triple-slash references in declaration files',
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
      Program(programNode) {
        const firstStatementStart = programNode.body[0]?.range[0];
        const inDeclarationFile = DECLARATION_FILE_PATTERN.test(
          normalizeFilename(context.filename),
        );
        for (const comment of sourceCode.getAllComments()) {
          if (
            isLeadingShebang(comment, sourceCode.text) ||
            (inDeclarationFile && isLeadingTripleSlashReference(comment, firstStatementStart))
          ) {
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
