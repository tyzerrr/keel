import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from '@typescript-eslint/parser';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { describe, expect, it } from 'vitest';
import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { KEEL_UI_TESTID_EXEMPT_COMPONENTS, staticTestIdRule } from './static-testid.ts';

const ruleTester = newRuleTester();

const FORM_FILE = '/repo/apps/web/src/features/invoice/Form.tsx';
const INDEX_FILE = '/repo/apps/web/src/features/invoice/index.ts';

ruleTester.run('static-testid', staticTestIdRule, {
  valid: [
    ...newBypassSnippets({
      target: 'Button',
      prelude: "import { Button } from './local-ui.js';",
      use: (expression) =>
        `const Target = ${expression}; export const F = () => <Target>保存</Target>;`,
      filename: FORM_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
    }),
    ...newBypassSnippets({
      target: 'ToastProvider',
      prelude: "import { ToastProvider } from '@keel/ui';",
      use: (expression) =>
        `const Target = ${expression}; export const F = () => <Target>x</Target>;`,
      filename: FORM_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
    }),
    ...newBypassSnippets({
      target: 'Ui.ToastProvider',
      prelude: "import * as Ui from '@keel/ui';",
      use: (expression) =>
        `const Target = ${expression}; export const F = () => <Target>x</Target>;`,
      filename: FORM_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container'],
    }),
    {
      name: '全対象コンポーネントに静的文字列リテラルの testId を渡せば許可される',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: `
        import {
          Button,
          Checkbox,
          ConfirmDialog,
          DateTime,
          FieldGroup,
          FileInput,
          Modal,
          RadioGroup,
          Select,
          Table,
          TextArea,
          TextField,
        } from '@keel/ui';
        export const Page = () => (
          <>
            <Button testId="invoice.save">保存</Button>
            <Checkbox testId="invoice.agree" label="同意する" />
            <ConfirmDialog testId="invoice.delete-confirm" />
            <DateTime testId="invoice.issuedAt" />
            <FieldGroup testId="invoice.lines" label="明細" error={undefined}>
              <TextField testId="invoice.line-item" label="品名" />
            </FieldGroup>
            <FileInput testId="invoice.attachment" label="添付" />
            <Modal testId="invoice.confirm" />
            <RadioGroup testId="invoice.payment" label="支払方法" options={[]} />
            <Select testId="invoice.status" />
            <Table testId="invoice.list" />
            <TextArea testId="invoice.note" />
            <TextField testId="invoice.title" />
          </>
        );
      `,
    },
    {
      name: 'Checkbox に静的な testId を渡せば許可される',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { Checkbox } from '@keel/ui'; export const F = () => <Checkbox testId='invoice.agree' label='同意' />;",
    },
    {
      name: 'RadioGroup に静的な testId を渡せば許可される',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'import { RadioGroup } from \'@keel/ui\'; export const F = () => <RadioGroup testId="invoice.payment" label="支払方法" options={[]} />;',
    },
    {
      name: 'FieldGroup に静的な testId を渡せば許可される',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'import { FieldGroup } from \'@keel/ui\'; export const F = () => <FieldGroup testId="invoice.lines" label="明細" error={undefined}>x</FieldGroup>;',
    },
    {
      name: 'FileInput に静的な testId を渡せば許可される',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'import { FileInput } from \'@keel/ui\'; export const F = () => <FileInput testId="invoice.attachment" label="添付" />;',
    },
    {
      name: 'ConfirmDialog に静的な testId を渡せば許可される',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { ConfirmDialog } from '@keel/ui'; export const F = () => <ConfirmDialog testId='invoice.delete-confirm' />;",
    },
    {
      name: '一覧にない未知の PascalCase コンポーネントでも静的な testId を渡せば許可される',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { FutureWidget } from '@keel/ui'; export const F = () => <FutureWidget testId='invoice.future' />;",
    },
    {
      name: 'JSX 式コンテナ内の文字列リテラルと式なしテンプレートリテラルは許可される',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { Button, TextField } from '@keel/ui'; export const F = () => <><Button testId={'invoice.save'}>保存</Button><TextField testId={`invoice.title`} /></>;",
    },
    {
      name: '@keel/ui 以外から import した同名コンポーネントは対象外',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { Button } from './local-ui.js'; export const F = () => <Button>保存</Button>;",
    },
    {
      name: 'testId を持たない ToastProvider は対象外',
      filename: '/repo/apps/web/src/app.tsx',
      code: "import { ToastProvider } from '@keel/ui'; export const App = () => <ToastProvider>x</ToastProvider>;",
    },
    {
      name: '名前空間経由の ToastProvider は対象外',
      filename: '/repo/apps/web/src/app.tsx',
      code: "import * as Ui from '@keel/ui'; export const App = () => <Ui.ToastProvider>x</Ui.ToastProvider>;",
    },
    {
      name: '名前空間から分割代入した ToastProvider は対象外',
      filename: '/repo/apps/web/src/app.tsx',
      code: "import * as Ui from '@keel/ui'; const { ToastProvider } = Ui; export const App = () => <ToastProvider>x</ToastProvider>;",
    },
    {
      name: '名前空間 import で静的な testId を渡せば許可される',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import * as Ui from '@keel/ui'; export const F = () => <Ui.Button testId='invoice.save'>保存</Ui.Button>;",
    },
    {
      name: 'スプレッド属性より後ろに静的な testId を置けば許可される',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'import { Button } from \'@keel/ui\'; export const F = (props: Record<string, unknown>) => <Button {...props} testId="invoice.save">保存</Button>;',
    },
    {
      name: '多階層のドット区切り testId は許可される',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'import { Button } from \'@keel/ui\'; export const F = () => <Button testId="invoice.detail.save">保存</Button>;',
    },
    {
      name: '@keel/ui の対象外コンポーネント ToastProvider の再 export は許可される',
      filename: '/repo/apps/web/src/features/invoice/index.ts',
      code: "export { ToastProvider } from '@keel/ui';",
    },
    {
      name: '@keel/ui の対象外コンポーネント ToastProvider を import してローカル export するのは許可される',
      filename: '/repo/apps/web/src/features/invoice/index.ts',
      code: "import { ToastProvider } from '@keel/ui'; export { ToastProvider };",
    },
    {
      name: '定数の再 export は対象外',
      filename: '/repo/apps/web/src/query.ts',
      code: "export { MAX_KEEL_QUERY_RETRIES } from '@keel/ui';",
    },
    {
      name: '関数の再 export は対象外',
      filename: '/repo/apps/web/src/query.ts',
      code: "export { useToast, parseApiError } from '@keel/ui';",
    },
    {
      name: '定数と関数を import してローカル export するのは対象外',
      filename: '/repo/apps/web/src/query.ts',
      code: "import { MAX_KEEL_QUERY_RETRIES, useToast, parseApiError } from '@keel/ui'; export { MAX_KEEL_QUERY_RETRIES, useToast, parseApiError };",
    },
    {
      name: '型のみの再 export は対象外',
      filename: '/repo/apps/web/src/features/invoice/index.ts',
      code: "export type { Checkbox, CheckboxProps } from '@keel/ui';",
    },
    {
      name: 'インライン type 指定子での再 export は対象外',
      filename: '/repo/apps/web/src/features/invoice/index.ts',
      code: "export { type Checkbox, type CheckboxProps } from '@keel/ui';",
    },
    {
      name: '@keel/ui の対象コンポーネントを型としてのみローカル export するのは許可される',
      filename: '/repo/apps/web/src/features/invoice/index.ts',
      code: "import { Button } from '@keel/ui'; export type { Button };",
    },
    {
      name: 'import type で取り込んだ対象コンポーネントの型をローカル export するのは許可される',
      filename: '/repo/apps/web/src/features/invoice/index.ts',
      code: "import type { Button } from '@keel/ui'; export { Button };",
    },
    {
      name: 'インライン type 指定子で取り込んだ対象コンポーネントの型をローカル export するのは許可される',
      filename: '/repo/apps/web/src/features/invoice/index.ts',
      code: "import { type Button } from '@keel/ui'; export { Button };",
    },
    {
      name: 'import type * as で取り込んだ名前空間をローカル export するのは許可される',
      filename: '/repo/apps/web/src/features/invoice/index.ts',
      code: "import type * as Ui from '@keel/ui'; export { Ui };",
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'Button',
      prelude: "import { Button } from '@keel/ui';",
      use: (expression) =>
        `const Target = ${expression}; export const F = () => <Target>保存</Target>;`,
      filename: FORM_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
      errors: [{ messageId: 'missingTestId', data: { name: 'Target' } }],
    }),
    ...newBypassCases({
      target: 'Ui.Button',
      prelude: "import * as Ui from '@keel/ui';",
      use: (expression) =>
        `const Target = ${expression}; export const F = () => <Target>保存</Target>;`,
      filename: FORM_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container'],
      errors: [{ messageId: 'missingTestId', data: { name: 'Target' } }],
    }),
    ...newBypassCases({
      target: 'Button',
      prelude: "import { Button } from '@keel/ui';",
      use: (expression) => `export default ${expression};`,
      filename: INDEX_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
      errors: [{ messageId: 'reexportInteractive' }],
    }),
    ...newBypassCases({
      target: 'Ui.Button',
      prelude: "import * as Ui from '@keel/ui';",
      use: (expression) => `export const Save = ${expression};`,
      filename: INDEX_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container'],
      errors: [{ messageId: 'reexportInteractive' }],
    }),
    {
      name: 'オブジェクト経由・スプレッド経由・名前空間ネスト経由の JSX メンバー呼び出しでも testId 欠落を検知する',
      filename: FORM_FILE,
      code: [
        "import { Button } from '@keel/ui';",
        "import * as Ui from '@keel/ui';",
        'const box = { held: Button, ui: Ui };',
        'const copied = { ...box };',
        'export const F = () => <><box.held>a</box.held><copied.held>b</copied.held><box.ui.Button>c</box.ui.Button></>;',
      ].join('\n'),
      errors: [
        { messageId: 'missingTestId', data: { name: 'box.held' } },
        { messageId: 'missingTestId', data: { name: 'copied.held' } },
        { messageId: 'missingTestId', data: { name: 'box.ui.Button' } },
      ],
    },
    {
      name: 'let 再代入や require 経由の @keel/ui コンポーネントでも testId 欠落を検知する',
      filename: FORM_FILE,
      code: [
        "import { Button } from '@keel/ui';",
        "const { TextField } = require('@keel/ui');",
        'let Save = Fallback;',
        'Save = Button;',
        'export const F = () => <><Save>a</Save><TextField /></>;',
      ].join('\n'),
      errors: [
        { messageId: 'missingTestId', data: { name: 'Save' } },
        { messageId: 'missingTestId', data: { name: 'TextField' } },
      ],
    },
    {
      name: 'testId prop が欠落している場合はエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { Button } from '@keel/ui'; export const F = () => <Button>保存</Button>;",
      errors: [{ messageId: 'missingTestId', data: { name: 'Button' } }],
    },
    {
      name: 'スプレッド属性のみで明示的な testId がない場合はエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { Table } from '@keel/ui'; export const F = (props: Record<string, unknown>) => <Table {...props} />;",
      errors: [{ messageId: 'missingTestId', data: { name: 'Table' } }],
    },
    {
      name: '埋め込み式を含むテンプレートリテラルの testId はエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { Button } from '@keel/ui'; export const F = ({ id }: { id: string }) => <Button testId={`invoice.${id}`}>保存</Button>;",
      errors: [{ messageId: 'dynamicTestId' }],
    },
    {
      name: '変数を testId に渡した場合はエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { DateTime } from '@keel/ui'; export const F = ({ id }: { id: string }) => <DateTime testId={id} />;",
      errors: [{ messageId: 'dynamicTestId' }],
    },
    {
      name: '空文字や空白のみの testId はエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { Select, Modal } from '@keel/ui'; export const F = () => <><Select testId='' /><Modal testId='   ' /></>;",
      errors: [{ messageId: 'dynamicTestId' }, { messageId: 'dynamicTestId' }],
    },
    {
      name: '値なしの真偽値 testId 属性はエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { TextArea } from '@keel/ui'; export const F = () => <TextArea testId />;",
      errors: [{ messageId: 'dynamicTestId' }],
    },
    {
      name: '別名 import したコンポーネントでも testId 欠落を検知する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { Button as KeelButton } from '@keel/ui'; export const F = () => <KeelButton>保存</KeelButton>;",
      errors: [{ messageId: 'missingTestId', data: { name: 'KeelButton' } }],
    },
    {
      name: '名前空間 import したコンポーネントでも testId 欠落を検知する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import * as Ui from '@keel/ui'; export const F = () => <Ui.TextField />;",
      errors: [{ messageId: 'missingTestId', data: { name: 'Ui.TextField' } }],
    },
    {
      name: 'testId より後ろのスプレッド属性で上書きされうる場合はエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'import { Button } from \'@keel/ui\'; export const F = (props: Record<string, unknown>) => <Button testId="invoice.save" {...props}>保存</Button>;',
      errors: [{ messageId: 'overwrittenTestId', data: { name: 'Button' } }],
    },
    {
      name: '重複した testId は後勝ちの属性で判定しエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'import { Button } from \'@keel/ui\'; export const F = ({ id }: { id: string }) => <Button testId="invoice.save" testId={id}>保存</Button>;',
      errors: [{ messageId: 'dynamicTestId' }],
    },
    {
      name: '名前空間 import からの分割代入でも testId 欠落を検知する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import * as Ui from '@keel/ui'; const { Button } = Ui; export const F = () => <Button>保存</Button>;",
      errors: [{ messageId: 'missingTestId', data: { name: 'Button' } }],
    },
    {
      name: '名前空間 import からの別名分割代入でも testId 欠落を検知する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import * as Ui from '@keel/ui'; const { Button: Save } = Ui; export const F = () => <Save>保存</Save>;",
      errors: [{ messageId: 'missingTestId', data: { name: 'Save' } }],
    },
    {
      name: '名前空間メンバーをローカル変数に束縛しても testId 欠落を検知する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import * as Ui from '@keel/ui'; const Save = Ui.Button; export const F = () => <Save>保存</Save>;",
      errors: [{ messageId: 'missingTestId', data: { name: 'Save' } }],
    },
    {
      name: '対象コンポーネントをローカル変数に再束縛しても testId 欠落を検知する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { Button } from '@keel/ui'; const Save = Button; export const F = () => <Save>保存</Save>;",
      errors: [{ messageId: 'missingTestId', data: { name: 'Save' } }],
    },
    {
      name: 'JSX より後ろで対象コンポーネントを再束縛しても testId 欠落を検知する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { Button } from '@keel/ui'; export const F = () => <Save>保存</Save>; const Save = Button;",
      errors: [{ messageId: 'missingTestId', data: { name: 'Save' } }],
    },
    {
      name: 'JSX より後ろで名前空間メンバーを束縛しても testId 欠落を検知する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import * as Ui from '@keel/ui'; export const F = () => <Save>保存</Save>; const Save = Ui.Button;",
      errors: [{ messageId: 'missingTestId', data: { name: 'Save' } }],
    },
    {
      name: 'JSX より後ろで名前空間を分割代入しても testId 欠落を検知する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import * as Ui from '@keel/ui'; export const F = () => <Button>保存</Button>; const { Button } = Ui;",
      errors: [{ messageId: 'missingTestId', data: { name: 'Button' } }],
    },
    {
      name: '@keel/ui の対象コンポーネントを再 export するとエラーになる',
      filename: '/repo/apps/web/src/features/invoice/index.ts',
      code: "export { Button } from '@keel/ui';",
      errors: [{ messageId: 'reexportInteractive' }],
    },
    {
      name: '@keel/ui の全 export を再 export するとエラーになる',
      filename: '/repo/apps/web/src/features/invoice/index.ts',
      code: "export * from '@keel/ui';",
      errors: [{ messageId: 'reexportInteractive' }],
    },
    {
      name: '@keel/ui を名前空間ごと再 export するとエラーになる',
      filename: '/repo/apps/web/src/features/invoice/index.ts',
      code: "export * as Ui from '@keel/ui';",
      errors: [{ messageId: 'reexportInteractive' }],
    },
    {
      name: '@keel/ui から import した対象コンポーネントをローカル export するとエラーになる',
      filename: '/repo/apps/web/src/features/invoice/index.ts',
      code: "import { Button } from '@keel/ui'; export { Button };",
      errors: [{ messageId: 'reexportInteractive' }],
    },
    {
      name: '@keel/ui の対象コンポーネントを束縛した変数を export するとエラーになる',
      filename: '/repo/apps/web/src/features/invoice/index.ts',
      code: "import { Button } from '@keel/ui'; export const Save = Button;",
      errors: [{ messageId: 'reexportInteractive' }],
    },
    {
      name: '@keel/ui の名前空間 import をローカル export するとエラーになる',
      filename: '/repo/apps/web/src/features/invoice/index.ts',
      code: "import * as Ui from '@keel/ui'; export { Ui };",
      errors: [{ messageId: 'reexportInteractive' }],
    },
    {
      name: '束縛より前に書いたローカル export でもエラーになる',
      filename: '/repo/apps/web/src/features/invoice/index.ts',
      code: "import { Button } from '@keel/ui'; export { Save }; const Save = Button;",
      errors: [{ messageId: 'reexportInteractive' }],
    },
    {
      name: '名前空間からの分割代入を export するとエラーになる',
      filename: '/repo/apps/web/src/features/invoice/index.ts',
      code: "import * as Ui from '@keel/ui'; export const { Button } = Ui;",
      errors: [{ messageId: 'reexportInteractive' }],
    },
    {
      name: '@keel/ui の対象コンポーネントを default export するとエラーになる',
      filename: '/repo/apps/web/src/features/invoice/index.ts',
      code: "import { Button } from '@keel/ui'; export default Button;",
      errors: [{ messageId: 'reexportInteractive' }],
    },
    {
      name: '名前空間の別名経由でも testId 欠落を検知する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import * as Ui from '@keel/ui'; const U = Ui; export const F = () => <U.Button>保存</U.Button>;",
      errors: [{ messageId: 'missingTestId', data: { name: 'U.Button' } }],
    },
    {
      name: '名前空間のブラケットアクセスで束縛しても testId 欠落を検知する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import * as Ui from '@keel/ui'; const S = Ui['Button']; export const F = () => <S>保存</S>;",
      errors: [{ messageId: 'missingTestId', data: { name: 'S' } }],
    },
    {
      name: '名前空間からの計算プロパティキー分割代入でも testId 欠落を検知する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import * as Ui from '@keel/ui'; const { ['Button']: S } = Ui; export const F = () => <S>保存</S>;",
      errors: [{ messageId: 'missingTestId', data: { name: 'S' } }],
    },
    {
      name: '名前空間からのデフォルト値付き分割代入でも testId 欠落を検知する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import * as Ui from '@keel/ui'; const Fallback = () => null; const { Button: S = Fallback } = Ui; export const F = () => <S>保存</S>;",
      errors: [{ messageId: 'missingTestId', data: { name: 'S' } }],
    },
    {
      name: 'ドット区切りでない testId や空セグメント・空白を含む testId はエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'import { Button } from \'@keel/ui\'; export const F = () => <><Button testId="save">a</Button><Button testId=".">b</Button><Button testId="invoice.">c</Button><Button testId=" invoice.save ">d</Button></>;',
      errors: [
        { messageId: 'dynamicTestId' },
        { messageId: 'dynamicTestId' },
        { messageId: 'dynamicTestId' },
        { messageId: 'dynamicTestId' },
      ],
    },
    {
      name: 'Checkbox の testId が欠落するとエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { Checkbox } from '@keel/ui'; export const F = () => <Checkbox label='同意' />;",
      errors: [{ messageId: 'missingTestId', data: { name: 'Checkbox' } }],
    },
    {
      name: 'Checkbox の testId に変数を渡すとエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { Checkbox } from '@keel/ui'; const id = 'invoice.agree'; export const F = () => <Checkbox testId={id} label='同意' />;",
      errors: [{ messageId: 'dynamicTestId' }],
    },
    {
      name: 'Checkbox を再 export するとエラーになる',
      filename: '/repo/apps/web/src/features/invoice/index.ts',
      code: "export { Checkbox } from '@keel/ui';",
      errors: [{ messageId: 'reexportInteractive' }],
    },
    {
      name: 'RadioGroup の testId が欠落するとエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'import { RadioGroup } from \'@keel/ui\'; export const F = () => <RadioGroup label="支払方法" options={[]} />;',
      errors: [{ messageId: 'missingTestId', data: { name: 'RadioGroup' } }],
    },
    {
      name: 'RadioGroup の testId に変数を渡すとエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { RadioGroup } from '@keel/ui'; const id = 'invoice.payment'; export const F = () => <RadioGroup testId={id} label=\"支払方法\" options={[]} />;",
      errors: [{ messageId: 'dynamicTestId' }],
    },
    {
      name: 'RadioGroup を再 export するとエラーになる',
      filename: '/repo/apps/web/src/features/invoice/index.ts',
      code: "export { RadioGroup } from '@keel/ui';",
      errors: [{ messageId: 'reexportInteractive' }],
    },
    {
      name: 'FieldGroup の testId が欠落するとエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { FieldGroup } from '@keel/ui'; export const F = () => <FieldGroup label='明細' error={undefined}>x</FieldGroup>;",
      errors: [{ messageId: 'missingTestId', data: { name: 'FieldGroup' } }],
    },
    {
      name: 'FieldGroup の testId に動的値を渡すとエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { FieldGroup } from '@keel/ui'; export const F = (p: { readonly id: string }) => <FieldGroup testId={p.id} label='明細' error={undefined}>x</FieldGroup>;",
      errors: [{ messageId: 'dynamicTestId' }],
    },
    {
      name: 'FieldGroup を再 export するとエラーになる',
      filename: '/repo/apps/web/src/features/invoice/index.ts',
      code: "export { FieldGroup } from '@keel/ui';",
      errors: [{ messageId: 'reexportInteractive' }],
    },
    {
      name: 'FileInput の testId が欠落するとエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'import { FileInput } from \'@keel/ui\'; export const F = () => <FileInput label="添付" />;',
      errors: [{ messageId: 'missingTestId', data: { name: 'FileInput' } }],
    },
    {
      name: 'FileInput の testId に変数を渡すとエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { FileInput } from '@keel/ui'; const id = 'invoice.attachment'; export const F = () => <FileInput testId={id} label=\"添付\" />;",
      errors: [{ messageId: 'dynamicTestId' }],
    },
    {
      name: 'FileInput を再 export するとエラーになる',
      filename: '/repo/apps/web/src/features/invoice/index.ts',
      code: "export { FileInput } from '@keel/ui';",
      errors: [{ messageId: 'reexportInteractive' }],
    },
    {
      name: 'ConfirmDialog の testId が欠落するとエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { ConfirmDialog } from '@keel/ui'; export const F = () => <ConfirmDialog />;",
      errors: [{ messageId: 'missingTestId', data: { name: 'ConfirmDialog' } }],
    },
    {
      name: 'ConfirmDialog の testId に条件式を渡すとエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { ConfirmDialog } from '@keel/ui'; export const F = ({ bulk }: { bulk: boolean }) => <ConfirmDialog testId={bulk ? 'invoice.bulk-delete' : 'invoice.delete'} />;",
      errors: [{ messageId: 'dynamicTestId' }],
    },
    {
      name: 'ConfirmDialog を再 export するとエラーになる',
      filename: '/repo/apps/web/src/features/invoice/index.ts',
      code: "export { ConfirmDialog } from '@keel/ui';",
      errors: [{ messageId: 'reexportInteractive' }],
    },
    {
      name: '一覧にない未知の PascalCase コンポーネントでも testId 欠落を検知する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { FutureWidget } from '@keel/ui'; export const F = () => <FutureWidget />;",
      errors: [{ messageId: 'missingTestId', data: { name: 'FutureWidget' } }],
    },
    {
      name: '一覧にない未知の PascalCase コンポーネントでも動的 testId を検知する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { FutureWidget } from '@keel/ui'; const id = 'invoice.future'; export const F = () => <FutureWidget testId={id} />;",
      errors: [{ messageId: 'dynamicTestId' }],
    },
    {
      name: '一覧にない未知の PascalCase コンポーネントでも名前空間経由の testId 欠落を検知する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import * as Ui from '@keel/ui'; export const F = () => <Ui.FutureWidget />;",
      errors: [{ messageId: 'missingTestId', data: { name: 'Ui.FutureWidget' } }],
    },
    {
      name: '一覧にない未知の PascalCase コンポーネントでも名前空間分割代入の testId 欠落を検知する',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import * as Ui from '@keel/ui'; const { FutureWidget } = Ui; export const F = () => <FutureWidget />;",
      errors: [{ messageId: 'missingTestId', data: { name: 'FutureWidget' } }],
    },
    {
      name: '一覧にない未知の PascalCase コンポーネントの再 export を検知する',
      filename: '/repo/apps/web/src/features/invoice/index.ts',
      code: "export { FutureWidget } from '@keel/ui';",
      errors: [{ messageId: 'reexportInteractive' }],
    },
  ],
});

describe('static-testid messages', () => {
  it('testId の書式例をエラーメッセージに含める', () => {
    expect(staticTestIdRule.meta.messages.missingTestId).toContain('testId="invoice.save"');
    expect(staticTestIdRule.meta.messages.dynamicTestId).toContain('testId="invoice.save"');
    expect(staticTestIdRule.meta.messages.overwrittenTestId).toContain('testId="invoice.save"');
  });
});

type ExportedUiComponent = {
  readonly exportedName: string;
  readonly localName: string;
  readonly sourcePath: string;
};

type TestIdSupportStatus = 'has-testid' | 'no-testid' | 'unresolved';

const PASCAL_CASE_NAME_PATTERN = /^[A-Z][A-Za-z0-9]*$/;

const currentDir = dirname(fileURLToPath(import.meta.url));
const uiIndexPath = resolve(currentDir, '../../../ui/src/index.ts');

const parseTsFile = (filePath: string): TSESTree.Program =>
  parse(readFileSync(filePath, 'utf8'), {
    ecmaVersion: 2023,
    sourceType: 'module',
    ecmaFeatures: { jsx: filePath.endsWith('.tsx') },
  });

const readExportName = (name: TSESTree.Identifier | TSESTree.StringLiteral): string =>
  name.type === AST_NODE_TYPES.Identifier ? name.name : name.value;

const readUiPascalCaseValueExports = (indexPath: string): readonly ExportedUiComponent[] => {
  const program = parseTsFile(indexPath);
  const indexDir = dirname(indexPath);

  return program.body.flatMap((statement): readonly ExportedUiComponent[] => {
    if (
      statement.type !== AST_NODE_TYPES.ExportNamedDeclaration ||
      statement.exportKind === 'type'
    ) {
      return [];
    }
    if (statement.source !== null) {
      const sourcePath = resolve(indexDir, statement.source.value);
      return statement.specifiers.flatMap((specifier) => {
        if (specifier.exportKind === 'type') {
          return [];
        }
        const exportedName = readExportName(specifier.exported);
        if (!PASCAL_CASE_NAME_PATTERN.test(exportedName)) {
          return [];
        }
        return [
          {
            exportedName,
            localName: readExportName(specifier.local),
            sourcePath,
          },
        ];
      });
    }
    if (statement.declaration?.type === AST_NODE_TYPES.VariableDeclaration) {
      return statement.declaration.declarations.flatMap((declarator) =>
        declarator.id.type === AST_NODE_TYPES.Identifier &&
        PASCAL_CASE_NAME_PATTERN.test(declarator.id.name)
          ? [
              {
                exportedName: declarator.id.name,
                localName: declarator.id.name,
                sourcePath: indexPath,
              },
            ]
          : [],
      );
    }
    if (
      statement.declaration?.type === AST_NODE_TYPES.FunctionDeclaration &&
      statement.declaration.id !== null &&
      PASCAL_CASE_NAME_PATTERN.test(statement.declaration.id.name)
    ) {
      return [
        {
          exportedName: statement.declaration.id.name,
          localName: statement.declaration.id.name,
          sourcePath: indexPath,
        },
      ];
    }
    return [];
  });
};

const findComponentFunction = (
  program: TSESTree.Program,
  componentName: string,
):
  | TSESTree.ArrowFunctionExpression
  | TSESTree.FunctionExpression
  | TSESTree.FunctionDeclaration
  | null => {
  for (const statement of program.body) {
    const declaration =
      statement.type === AST_NODE_TYPES.ExportNamedDeclaration ? statement.declaration : statement;
    if (
      declaration?.type === AST_NODE_TYPES.FunctionDeclaration &&
      declaration.id?.name === componentName
    ) {
      return declaration;
    }
    if (declaration?.type === AST_NODE_TYPES.VariableDeclaration) {
      for (const declarator of declaration.declarations) {
        if (
          declarator.id.type === AST_NODE_TYPES.Identifier &&
          declarator.id.name === componentName &&
          (declarator.init?.type === AST_NODE_TYPES.ArrowFunctionExpression ||
            declarator.init?.type === AST_NODE_TYPES.FunctionExpression)
        ) {
          return declarator.init;
        }
      }
    }
  }
  return null;
};

const findLocalTypeDeclaration = (
  program: TSESTree.Program,
  typeName: string,
): TSESTree.TSTypeAliasDeclaration | TSESTree.TSInterfaceDeclaration | null => {
  for (const statement of program.body) {
    const declaration =
      statement.type === AST_NODE_TYPES.ExportNamedDeclaration ? statement.declaration : statement;
    if (
      (declaration?.type === AST_NODE_TYPES.TSTypeAliasDeclaration ||
        declaration?.type === AST_NODE_TYPES.TSInterfaceDeclaration) &&
      declaration.id.name === typeName
    ) {
      return declaration;
    }
  }
  return null;
};

const findImportedTypeOrigin = (
  program: TSESTree.Program,
  filePath: string,
  localTypeName: string,
): { readonly sourcePath: string; readonly importedName: string } | null => {
  const fileDir = dirname(filePath);
  for (const statement of program.body) {
    if (
      statement.type !== AST_NODE_TYPES.ImportDeclaration ||
      !statement.source.value.startsWith('.')
    ) {
      continue;
    }
    for (const specifier of statement.specifiers) {
      if (
        specifier.type === AST_NODE_TYPES.ImportSpecifier &&
        specifier.local.name === localTypeName
      ) {
        return {
          sourcePath: resolve(fileDir, statement.source.value),
          importedName: readExportName(specifier.imported),
        };
      }
    }
  }
  return null;
};

const readTypePropertyKey = (member: TSESTree.TSPropertySignature): string | null => {
  if (!member.computed && member.key.type === AST_NODE_TYPES.Identifier) {
    return member.key.name;
  }
  if (member.key.type === AST_NODE_TYPES.Literal && typeof member.key.value === 'string') {
    return member.key.value;
  }
  return null;
};

const inspectTypeMembersAcceptTestId = (
  members: readonly TSESTree.TypeElement[],
): TestIdSupportStatus => {
  const hasTestIdProperty = members.some(
    (member) =>
      member.type === AST_NODE_TYPES.TSPropertySignature &&
      readTypePropertyKey(member) === 'testId' &&
      member.typeAnnotation?.typeAnnotation.type !== AST_NODE_TYPES.TSNeverKeyword,
  );
  return hasTestIdProperty ? 'has-testid' : 'no-testid';
};

const includesTestIdLiteral = (typeNode: TSESTree.TypeNode): boolean => {
  if (
    typeNode.type === AST_NODE_TYPES.TSLiteralType &&
    typeNode.literal.type === AST_NODE_TYPES.Literal &&
    typeNode.literal.value === 'testId'
  ) {
    return true;
  }
  if (typeNode.type === AST_NODE_TYPES.TSUnionType) {
    return typeNode.types.some(includesTestIdLiteral);
  }
  return false;
};

const inspectTypeNodeAcceptsTestId = (
  typeNode: TSESTree.TypeNode,
  program: TSESTree.Program,
  filePath: string,
  visited: ReadonlySet<string>,
): TestIdSupportStatus => {
  if (typeNode.type === AST_NODE_TYPES.TSTypeLiteral) {
    return inspectTypeMembersAcceptTestId(typeNode.members);
  }
  if (
    typeNode.type === AST_NODE_TYPES.TSIntersectionType ||
    typeNode.type === AST_NODE_TYPES.TSUnionType
  ) {
    const statuses = typeNode.types.map((member) =>
      inspectTypeNodeAcceptsTestId(member, program, filePath, visited),
    );
    if (statuses.includes('has-testid')) {
      return 'has-testid';
    }
    return statuses.includes('unresolved') ? 'unresolved' : 'no-testid';
  }
  if (
    typeNode.type === AST_NODE_TYPES.TSTypeReference &&
    typeNode.typeName.type === AST_NODE_TYPES.Identifier
  ) {
    const name = typeNode.typeName.name;
    if (name === 'TestIdProps') {
      return 'has-testid';
    }
    if (name === 'ComponentProps') {
      return 'no-testid';
    }
    if (name === 'Omit' || name === 'Pick') {
      const targetArg = typeNode.typeArguments?.params[0];
      const keyArg = typeNode.typeArguments?.params[1];
      if (targetArg === undefined || keyArg === undefined) {
        return 'unresolved';
      }
      if (name === 'Omit' && includesTestIdLiteral(keyArg)) {
        return 'no-testid';
      }
      if (name === 'Pick' && !includesTestIdLiteral(keyArg)) {
        return 'no-testid';
      }
      return inspectTypeNodeAcceptsTestId(targetArg, program, filePath, visited);
    }
    const visitKey = `${filePath}:${name}`;
    if (visited.has(visitKey)) {
      return 'no-testid';
    }
    const nextVisited = new Set([...visited, visitKey]);
    const localDeclaration = findLocalTypeDeclaration(program, name);
    if (localDeclaration !== null) {
      return localDeclaration.type === AST_NODE_TYPES.TSTypeAliasDeclaration
        ? inspectTypeNodeAcceptsTestId(
            localDeclaration.typeAnnotation,
            program,
            filePath,
            nextVisited,
          )
        : inspectTypeMembersAcceptTestId(localDeclaration.body.body);
    }
    const importedOrigin = findImportedTypeOrigin(program, filePath, name);
    if (importedOrigin !== null) {
      const targetProgram = parseTsFile(importedOrigin.sourcePath);
      const targetDeclaration = findLocalTypeDeclaration(
        targetProgram,
        importedOrigin.importedName,
      );
      if (targetDeclaration === null) {
        return 'unresolved';
      }
      return targetDeclaration.type === AST_NODE_TYPES.TSTypeAliasDeclaration
        ? inspectTypeNodeAcceptsTestId(
            targetDeclaration.typeAnnotation,
            targetProgram,
            importedOrigin.sourcePath,
            nextVisited,
          )
        : inspectTypeMembersAcceptTestId(targetDeclaration.body.body);
    }
    return 'unresolved';
  }
  return 'unresolved';
};

const inspectComponentAcceptsTestId = (component: ExportedUiComponent): TestIdSupportStatus => {
  const program = parseTsFile(component.sourcePath);
  const fn = findComponentFunction(program, component.localName);
  if (fn === null) {
    return 'unresolved';
  }
  const firstParam = fn.params[0];
  if (firstParam === undefined) {
    return 'no-testid';
  }
  const paramNode =
    firstParam.type === AST_NODE_TYPES.AssignmentPattern ? firstParam.left : firstParam;
  if (!('typeAnnotation' in paramNode) || paramNode.typeAnnotation === undefined) {
    return 'unresolved';
  }
  return inspectTypeNodeAcceptsTestId(
    paramNode.typeAnnotation.typeAnnotation,
    program,
    component.sourcePath,
    new Set(),
  );
};

describe('static-testid の除外一覧と @keel/ui 公開部品の整合性', () => {
  const exportedComponents = readUiPascalCaseValueExports(uiIndexPath);
  const exportedNames = new Set(exportedComponents.map((component) => component.exportedName));

  it('除外一覧の名前がすべて packages/ui/src/index.ts に値として実在する', () => {
    const missingFromUi = [...KEEL_UI_TESTID_EXEMPT_COMPONENTS].filter(
      (name) => !exportedNames.has(name),
    );
    expect(missingFromUi).toEqual([]);
    expect(KEEL_UI_TESTID_EXEMPT_COMPONENTS.size).toBeGreaterThan(0);
  });

  it('除外一覧にない PascalCase の公開部品が 1 つ以上存在する', () => {
    const interactiveNames = exportedComponents
      .map((component) => component.exportedName)
      .filter((name) => !KEEL_UI_TESTID_EXEMPT_COMPONENTS.has(name));
    expect(interactiveNames.length).toBeGreaterThan(0);
    expect(interactiveNames).toEqual(
      expect.arrayContaining([
        'Button',
        'Checkbox',
        'ConfirmDialog',
        'DateTime',
        'FieldGroup',
        'FileInput',
        'Modal',
        'RadioGroup',
        'Select',
        'Table',
        'TextArea',
        'TextField',
      ]),
    );
  });

  it('除外一覧の部品は testId を受け取らず、それ以外の公開部品は testId を受け取る', () => {
    const results = exportedComponents.map((component) => ({
      name: component.exportedName,
      exempt: KEEL_UI_TESTID_EXEMPT_COMPONENTS.has(component.exportedName),
      status: inspectComponentAcceptsTestId(component),
    }));

    expect(
      results.filter((entry) => entry.exempt).map((entry) => [entry.name, entry.status]),
    ).toEqual([['ToastProvider', 'no-testid']]);

    expect(
      results
        .filter((entry) => !entry.exempt && entry.status !== 'has-testid')
        .map((entry) => [entry.name, entry.status]),
    ).toEqual([]);
  });
});
