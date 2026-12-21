import { createRule } from '../create-rule.ts';

export const noHandwrittenTypeGuardsRule = createRule({
  name: 'no-handwritten-type-guards',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow handwritten type predicates (x is T / asserts x is T / asserts x / this is T) in favor of Zod validation or discriminated unions',
    },
    schema: [],
    messages: {
      noHandwrittenTypeGuard:
        '手書きの型述語 (x is T / asserts x) は型と実装の乖離を検出できないため禁止です。外部入力は Zod の validateZodSchema(schema, value) / .safeParse(...) で検証し、内部の分岐は kind タグ付きの判別共用体で絞り込んでください。',
    },
  },
  create(context) {
    return {
      TSTypePredicate(node) {
        context.report({ node, messageId: 'noHandwrittenTypeGuard' });
      },
    };
  },
});
