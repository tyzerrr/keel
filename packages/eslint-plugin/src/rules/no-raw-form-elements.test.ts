import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';
import { noRawFormElementsRule } from './no-raw-form-elements.js';

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    ecmaVersion: 2023,
    sourceType: 'module',
    parserOptions: {
      ecmaFeatures: { jsx: true },
    },
  },
});

ruleTester.run('no-raw-form-elements', noRawFormElementsRule, {
  valid: [
    {
      name: '@keel/ui のコンポーネントは許可される',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { Button, TextField } from '@keel/ui'; export const Form = () => <form><TextField testId='invoice.title' /><Button testId='invoice.save'>保存</Button></form>;",
    },
    {
      name: 'form や div などのレイアウト・ラッパー要素は許可される',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'export const Form = () => <form><div><label>件名</label></div></form>;',
    },
    {
      name: 'packages/ui 配下では生のフォーム要素をラップできる',
      filename: '/repo/packages/ui/src/Button.tsx',
      code: 'export const Button = () => <button type="button">OK</button>;',
    },
  ],
  invalid: [
    {
      name: '生の button 要素はエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'export const Form = () => <button type="button">保存</button>;',
      errors: [{ messageId: 'noRawElement', data: { name: 'button' } }],
    },
    {
      name: '生の input 要素はエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'export const Form = () => <input type="text" />;',
      errors: [{ messageId: 'noRawElement', data: { name: 'input' } }],
    },
    {
      name: '生の select 要素はエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'export const Form = () => <select><option>A</option></select>;',
      errors: [{ messageId: 'noRawElement', data: { name: 'select' } }],
    },
    {
      name: '生の textarea 要素はエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'export const Form = () => <textarea />;',
      errors: [{ messageId: 'noRawElement', data: { name: 'textarea' } }],
    },
  ],
});
