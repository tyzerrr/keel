import { describe, expect, it } from 'vitest';
import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noRawFormElementsRule } from './no-raw-form-elements.ts';

const ruleTester = newRuleTester();

const FORM_FILE = '/repo/apps/web/src/features/invoice/Form.tsx';

const HELPER_FILE = '/repo/apps/web/src/features/invoice/elements.ts';

ruleTester.run('no-raw-form-elements', noRawFormElementsRule, {
  valid: [
    ...newBypassSnippets({
      target: 'React.createElement',
      args: "'div', null",
      prelude: "import React from 'react';",
      use: (call) => `export const view = ${call};`,
      filename: HELPER_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container', 'invocation'],
    }),
    ...newBypassSnippets({
      target: 'document.createElement',
      args: "'button'",
      use: (call) => `export const element = ${call};`,
      filename: HELPER_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container', 'invocation'],
    }),
    {
      name: '引数が不明な createElement と、import されていないタグ変数は許可される',
      filename: FORM_FILE,
      code: "import { createElement } from 'react'; export const F = (args, name) => [createElement(...args), createElement.apply(null, args), createElement(name), <Missing />];",
    },
    {
      name: '@keel/ui のコンポーネントは許可される',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { Button, TextField } from '@keel/ui'; export const Form = () => <form><TextField testId='invoice.title' /><Button testId='invoice.save'>保存</Button></form>;",
    },
    {
      name: '@keel/ui の Checkbox は許可される',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { Checkbox } from '@keel/ui'; export const Form = () => <Checkbox testId='invoice.agree' label='同意' />;",
    },
    {
      name: '@keel/ui の RadioGroup は許可される',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'import { RadioGroup } from \'@keel/ui\'; export const Form = () => <RadioGroup testId="invoice.payment" label="支払方法" options={[]} />;',
    },
    {
      name: '@keel/ui の FileInput は許可される',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'import { FileInput } from \'@keel/ui\'; export const Form = () => <FileInput testId="invoice.attachment" label="添付" />;',
    },
    {
      name: '@keel/ui の ConfirmDialog は許可される',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'import { ConfirmDialog } from \'@keel/ui\'; export const Form = () => <ConfirmDialog testId="invoice.delete" open={false} title="削除" description="削除します" onConfirm={() => {}} onCancel={() => {}} />;',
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
    {
      name: '$ や _ で始まる JSX タグでも、禁止要素名を持たない変数は許可される',
      filename: FORM_FILE,
      code: "const $Comp = () => <div />; const _tag = 'div'; export const H = () => [<$Comp />, <_tag />, <$missing />];",
    },
    {
      name: '禁止要素以外を束縛した createElement と、要素名を束縛していない createElement は許可される',
      filename: HELPER_FILE,
      code: "import { createElement } from 'react'; export const newDiv = createElement.bind(null, 'div'); export const make = createElement.bind(null);",
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'React.createElement',
      args: "'button', null",
      prelude: "import React from 'react';",
      use: (call) => `export const view = ${call};`,
      filename: HELPER_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container', 'invocation'],
      errors: [{ messageId: 'noRawElement', data: { name: 'button', replacement: 'Button' } }],
    }),
    ...newBypassCases({
      target: 'h',
      args: "'input', { type: 'checkbox' }",
      prelude: "import { createElement as h } from 'react';",
      use: (call) => `export const view = ${call};`,
      filename: HELPER_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container', 'invocation'],
      errors: [{ messageId: 'noRawElement', data: { name: 'input', replacement: 'Checkbox' } }],
    }),
    ...newBypassCases({
      target: "'select'",
      prelude: "import { jsx } from 'react/jsx-runtime';",
      use: (x) => `export const view = jsx(${x}, {});`,
      filename: HELPER_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
      errors: [{ messageId: 'noRawElement', data: { name: 'select', replacement: 'Select' } }],
    }),
    ...newBypassCases({
      target: "'textarea'",
      use: (x) => `const Tag = ${x}; export const View = () => <Tag />;`,
      filename: FORM_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
      errors: [{ messageId: 'noRawElement', data: { name: 'textarea', replacement: 'TextArea' } }],
    }),
    {
      name: 'let へ再代入したタグ、分割代入の既定値で受け取ったタグもエラーになる',
      filename: FORM_FILE,
      code: "let Tag = 'div'; Tag = 'button'; export const A = () => <Tag />; export const B = ({ as: Root = 'select' }) => <Root />;",
      errors: [
        { messageId: 'noRawElement', data: { name: 'button', replacement: 'Button' } },
        { messageId: 'noRawElement', data: { name: 'select', replacement: 'Select' } },
      ],
    },
    {
      name: '要素名を束縛した createElement は束縛した場所で 1 件だけ報告し、props も束縛していれば type に応じた部品を案内する',
      filename: HELPER_FILE,
      code: "import { createElement } from 'react'; const file = createElement.bind(null, 'input', { type: 'file' }); const input = createElement.bind(null, 'input'); export const view = [file(), input({ type: 'file' }), input({ type: kind })];",
      errors: [
        { messageId: 'noRawElement', data: { name: 'input', replacement: 'FileInput' } },
        {
          messageId: 'noRawDynamicInput',
          data: { name: 'input', replacement: 'TextField / Checkbox / RadioGroup / FileInput' },
        },
      ],
    },
    {
      name: '名前空間の default と require を経由した createElement もエラーになる',
      filename: HELPER_FILE,
      code: "import * as R from 'react'; const { createElement } = require('react'); export const view = [R.default.createElement('button'), createElement('select')];",
      errors: [
        { messageId: 'noRawElement', data: { name: 'button', replacement: 'Button' } },
        { messageId: 'noRawElement', data: { name: 'select', replacement: 'Select' } },
      ],
    },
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
    {
      name: 'type 属性のない input には TextField を案内する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'export const Form = () => <input />;',
      errors: [{ messageId: 'noRawElement', data: { name: 'input', replacement: 'TextField' } }],
    },
    {
      name: 'checkbox 以外の静的 type を持つ input には TextField を案内する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'export const Form = () => <input type="email" />;',
      errors: [{ messageId: 'noRawElement', data: { name: 'input', replacement: 'TextField' } }],
    },
    {
      name: 'type="checkbox" の input には Checkbox を案内する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'export const Form = () => <input type="checkbox" />;',
      errors: [{ messageId: 'noRawElement', data: { name: 'input', replacement: 'Checkbox' } }],
    },
    {
      name: 'type="radio" の input には RadioGroup を案内する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'export const Form = () => <input type="radio" name="payment" value="bank_transfer" />;',
      errors: [{ messageId: 'noRawElement', data: { name: 'input', replacement: 'RadioGroup' } }],
    },
    {
      name: 'type="file" の input には FileInput を案内する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'export const Form = () => <input type="file" />;',
      errors: [{ messageId: 'noRawElement', data: { name: 'input', replacement: 'FileInput' } }],
    },
    {
      name: '式コンテナ・テンプレートリテラル・大文字の静的 type でも対応部品を案内する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "export const Form = () => <><input type={'checkbox'} /><input type={`file`} /><input type='RADIO' /></>;",
      errors: [
        { messageId: 'noRawElement', data: { name: 'input', replacement: 'Checkbox' } },
        { messageId: 'noRawElement', data: { name: 'input', replacement: 'FileInput' } },
        { messageId: 'noRawElement', data: { name: 'input', replacement: 'RadioGroup' } },
      ],
    },
    {
      name: '定数タグの input でも type に応じた部品を案内する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "const Tag = 'input'; export const Form = () => <Tag type='checkbox' />;",
      errors: [{ messageId: 'noRawElement', data: { name: 'input', replacement: 'Checkbox' } }],
    },
    {
      name: 'type が動的な式の input には候補部品を並べて案内する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'export const Form = ({ kind }: { kind: string }) => <input type={kind} />;',
      errors: [
        {
          messageId: 'noRawDynamicInput',
          data: { name: 'input', replacement: 'TextField / Checkbox / RadioGroup / FileInput' },
        },
      ],
    },
    {
      name: 'スプレッド属性だけの input には候補部品を並べて案内する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'export const Form = (props: Record<string, unknown>) => <input {...props} />;',
      errors: [
        {
          messageId: 'noRawDynamicInput',
          data: { name: 'input', replacement: 'TextField / Checkbox / RadioGroup / FileInput' },
        },
      ],
    },
    {
      name: 'type の後ろにスプレッド属性がある input には候補部品を並べて案内する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'export const Form = (props: Record<string, unknown>) => <input type="checkbox" {...props} />;',
      errors: [
        {
          messageId: 'noRawDynamicInput',
          data: { name: 'input', replacement: 'TextField / Checkbox / RadioGroup / FileInput' },
        },
      ],
    },
    {
      name: 'スプレッド属性より後ろに静的な type がある input にはその部品を案内する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'export const Form = (props: Record<string, unknown>) => <input {...props} type="checkbox" />;',
      errors: [{ messageId: 'noRawElement', data: { name: 'input', replacement: 'Checkbox' } }],
    },
    {
      name: '重複した type 属性がある input は後勝ちで案内する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'export const Form = () => <input type="checkbox" type="file" />;',
      errors: [{ messageId: 'noRawElement', data: { name: 'input', replacement: 'FileInput' } }],
    },
    {
      name: 'createElement の checkbox input には Checkbox を案内する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { createElement } from 'react'; export const F = () => createElement('input', { type: 'checkbox' });",
      errors: [{ messageId: 'noRawElement', data: { name: 'input', replacement: 'Checkbox' } }],
    },
    {
      name: 'createElement の radio input には RadioGroup を案内する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { createElement } from 'react'; export const F = () => createElement('input', { type: 'radio' });",
      errors: [{ messageId: 'noRawElement', data: { name: 'input', replacement: 'RadioGroup' } }],
    },
    {
      name: 'createElement の file input には FileInput を案内する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { createElement } from 'react'; export const F = () => createElement('input', { type: 'file' });",
      errors: [{ messageId: 'noRawElement', data: { name: 'input', replacement: 'FileInput' } }],
    },
    {
      name: 'jsx ランタイム関数の checkbox / file input にも対応部品を案内する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { jsx } from 'react/jsx-runtime'; import { jsxDEV } from 'react/jsx-dev-runtime'; export const F = () => [jsx('input', { type: 'checkbox' }), jsxDEV('input', { type: 'file' })];",
      errors: [
        { messageId: 'noRawElement', data: { name: 'input', replacement: 'Checkbox' } },
        { messageId: 'noRawElement', data: { name: 'input', replacement: 'FileInput' } },
      ],
    },
    {
      name: 'createElement で props や type がない input には TextField を案内する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { createElement } from 'react'; export const F = () => [createElement('input'), createElement('input', {}), createElement('input', undefined)];",
      errors: [
        { messageId: 'noRawElement', data: { name: 'input', replacement: 'TextField' } },
        { messageId: 'noRawElement', data: { name: 'input', replacement: 'TextField' } },
        { messageId: 'noRawElement', data: { name: 'input', replacement: 'TextField' } },
      ],
    },
    {
      name: 'createElement で動的な type を渡した input には候補部品を並べて案内する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { createElement } from 'react'; export const F = (kind: string) => createElement('input', { type: kind });",
      errors: [
        {
          messageId: 'noRawDynamicInput',
          data: { name: 'input', replacement: 'TextField / Checkbox / RadioGroup / FileInput' },
        },
      ],
    },
    {
      name: 'createElement で type の後ろにスプレッドがある input には候補部品を並べて案内する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { createElement } from 'react'; export const F = (props: Record<string, unknown>) => createElement('input', { type: 'checkbox', ...props });",
      errors: [
        {
          messageId: 'noRawDynamicInput',
          data: { name: 'input', replacement: 'TextField / Checkbox / RadioGroup / FileInput' },
        },
      ],
    },
    {
      name: 'createElement でスプレッドより後ろに静的な type がある input にはその部品を案内する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { createElement } from 'react'; export const F = (props: Record<string, unknown>) => createElement('input', { ...props, type: 'radio' });",
      errors: [{ messageId: 'noRawElement', data: { name: 'input', replacement: 'RadioGroup' } }],
    },
    {
      name: 'createElement で動的オブジェクトや動的キーを渡した input には候補部品を並べて案内する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { createElement } from 'react'; export const F = (props: Record<string, unknown>, key: string) => [createElement('input', props), createElement('input', { [key]: 'checkbox' })];",
      errors: [
        {
          messageId: 'noRawDynamicInput',
          data: { name: 'input', replacement: 'TextField / Checkbox / RadioGroup / FileInput' },
        },
        {
          messageId: 'noRawDynamicInput',
          data: { name: 'input', replacement: 'TextField / Checkbox / RadioGroup / FileInput' },
        },
      ],
    },
    {
      name: '$ や _ で始まる変数を JSX タグに使ってもエラーになる',
      filename: FORM_FILE,
      code: "const $tag = 'button'; const _tag = 'input'; export const F = () => <$tag />; export const G = () => <_tag type=\"checkbox\" />;",
      errors: [
        { messageId: 'noRawElement', data: { name: 'button', replacement: 'Button' } },
        { messageId: 'noRawElement', data: { name: 'input', replacement: 'Checkbox' } },
      ],
    },
    {
      name: '要素名を束縛した createElement は、コールバック渡し・export・動的な apply でも束縛した場所でエラーになる',
      filename: HELPER_FILE,
      code: "import { createElement } from 'react'; export const Buttons = (xs: readonly object[]) => xs.map(createElement.bind(null, 'button')); export const newSelect = createElement.bind(null, 'select'); const make = createElement.bind(null, 'textarea'); export const view = (args: unknown[]) => make.apply(null, args);",
      errors: [
        { messageId: 'noRawElement', data: { name: 'button', replacement: 'Button' } },
        { messageId: 'noRawElement', data: { name: 'select', replacement: 'Select' } },
        { messageId: 'noRawElement', data: { name: 'textarea', replacement: 'TextArea' } },
      ],
    },
  ],
});

describe('no-raw-form-elements messages', () => {
  it('代替コンポーネントと testId 必須の案内をメッセージに含める', () => {
    expect(noRawFormElementsRule.meta.messages.noRawElement).toContain('{{replacement}}');
    expect(noRawFormElementsRule.meta.messages.noRawElement).toContain('testId 必須');
    expect(noRawFormElementsRule.meta.messages.noRawDynamicInput).toContain('{{replacement}}');
    expect(noRawFormElementsRule.meta.messages.noRawDynamicInput).toContain('testId 必須');
  });
});
