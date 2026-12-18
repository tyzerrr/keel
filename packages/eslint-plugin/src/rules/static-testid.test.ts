import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';
import { staticTestIdRule } from './static-testid.js';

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

ruleTester.run('static-testid', staticTestIdRule, {
  valid: [
    {
      name: '全対象コンポーネントに静的文字列リテラルの testId を渡せば許可される',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: `
        import { Button, TextField, TextArea, Select, Modal, Table, DateTime } from '@keel/ui';
        export const Page = () => (
          <>
            <Button testId="invoice.save">保存</Button>
            <TextField testId="invoice.title" />
            <TextArea testId="invoice.note" />
            <Select testId="invoice.status" />
            <Modal testId="invoice.confirm" />
            <Table testId="invoice.list" />
            <DateTime testId="invoice.issuedAt" />
          </>
        );
      `,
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
      name: '@keel/ui の対象外コンポーネントは testId なしでも許可される',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { Toast } from '@keel/ui'; export const F = () => <Toast />;",
    },
    {
      name: '名前空間 import で静的な testId を渡せば許可される',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import * as Ui from '@keel/ui'; export const F = () => <Ui.Button testId='invoice.save'>保存</Ui.Button>;",
    },
  ],
  invalid: [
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
  ],
});
