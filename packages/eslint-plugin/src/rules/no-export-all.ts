import { createRule } from '../create-rule.js';

export const noExportAllRule = createRule({
  name: 'no-export-all',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow export * / export * as ns re-exports so that every public symbol is listed explicitly',
    },
    schema: [],
    messages: {
      noExportAll:
        'export * は内部のスキーマや型を意図せず公開してしまうため禁止です。export { foo, type Bar } from "..." のように公開するシンボルを明示的に列挙してください。',
    },
  },
  create(context) {
    return {
      ExportAllDeclaration(node) {
        context.report({ node, messageId: 'noExportAll' });
      },
    };
  },
});
