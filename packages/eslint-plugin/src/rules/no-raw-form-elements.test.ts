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
    {
      name: 'Windows 区切りの packages/ui 配下でも除外される',
      filename: 'C:\\repo\\packages\\ui\\src\\Button.tsx',
      code: 'export const Button = () => <button type="button">OK</button>;',
    },
    {
      name: '禁止要素以外の文字列を createElement に渡すのは許可される',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { createElement } from 'react'; export const F = () => createElement('div', null);",
    },
    {
      name: '禁止要素以外の文字列を代入した変数タグは許可される',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "const Tag = 'section'; export const F = () => <Tag />;",
    },
    {
      name: '無関係な関数の第 1 引数に禁止要素名が渡されても許可される',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "export const label = translate('button');",
    },
    {
      name: 'DOM の document.createElement は React の描画ではないため許可される',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "export const pick = () => { const el = document.createElement('input'); el.type = 'file'; el.click(); };",
    },
    {
      name: 'react 以外で定義された createElement は許可される',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "const createElement = (tag: string) => tag; export const t = createElement('button');",
    },
    {
      name: '小文字の JSX タグは同名変数があっても組み込み要素として扱われる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "const p = 'button'; export const F = () => <p />;",
    },
  ],
  invalid: [
    {
      name: '生の button 要素はエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'export const Form = () => <button type="button">保存</button>;',
      errors: [{ messageId: 'noRawElement', data: { name: 'button', replacement: 'Button' } }],
    },
    {
      name: '生の input 要素はエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'export const Form = () => <input type="text" />;',
      errors: [{ messageId: 'noRawElement', data: { name: 'input', replacement: 'TextField' } }],
    },
    {
      name: '生の select 要素はエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'export const Form = () => <select><option>A</option></select>;',
      errors: [{ messageId: 'noRawElement', data: { name: 'select', replacement: 'Select' } }],
    },
    {
      name: '生の textarea 要素はエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'export const Form = () => <textarea />;',
      errors: [{ messageId: 'noRawElement', data: { name: 'textarea', replacement: 'TextArea' } }],
    },
    {
      name: 'React.createElement で生の button を描画するとエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import React from 'react'; export const F = () => React.createElement('button', null, '保存');",
      errors: [{ messageId: 'noRawElement', data: { name: 'button', replacement: 'Button' } }],
    },
    {
      name: 'createElement で生の input を描画するとエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { createElement } from 'react'; export const F = () => createElement('input', { type: 'text' });",
      errors: [{ messageId: 'noRawElement', data: { name: 'input', replacement: 'TextField' } }],
    },
    {
      name: '別名で import した createElement で生の button を描画するとエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { createElement as h } from 'react'; export const F = () => h('button', null);",
      errors: [{ messageId: 'noRawElement', data: { name: 'button', replacement: 'Button' } }],
    },
    {
      name: '名前空間 import 経由の createElement で生の input を描画するとエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import * as R from 'react'; export const F = () => R.createElement('input', null);",
      errors: [{ messageId: 'noRawElement', data: { name: 'input', replacement: 'TextField' } }],
    },
    {
      name: 'jsx-dev-runtime の jsxDEV で生の textarea を描画するとエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { jsxDEV } from 'react/jsx-dev-runtime'; export const F = () => jsxDEV('textarea', {});",
      errors: [{ messageId: 'noRawElement', data: { name: 'textarea', replacement: 'TextArea' } }],
    },
    {
      name: 'jsx ランタイム関数で生の select を描画するとエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { jsx } from 'react/jsx-runtime'; export const F = () => jsx('select', {});",
      errors: [{ messageId: 'noRawElement', data: { name: 'select', replacement: 'Select' } }],
    },
    {
      name: '定数に代入した禁止要素名を JSX タグに使うとエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "const Tag = 'button'; export const F = () => <Tag>保存</Tag>;",
      errors: [{ messageId: 'noRawElement', data: { name: 'button', replacement: 'Button' } }],
    },
    {
      name: '使用箇所より後で宣言された定数タグもエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "export const F = () => <Tag />; const Tag = 'textarea';",
      errors: [{ messageId: 'noRawElement', data: { name: 'textarea', replacement: 'TextArea' } }],
    },
    {
      name: 'packages/ui で終わる別ディレクトリ配下は除外されない',
      filename: '/repo/apps/web/src/subpackages/ui/Form.tsx',
      code: 'export const Form = () => <button type="button">保存</button>;',
      errors: [{ messageId: 'noRawElement', data: { name: 'button', replacement: 'Button' } }],
    },
  ],
});
