import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, expect, it } from 'vitest';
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
    {
      name: 'スプレッド属性より後ろに静的な testId を置けば許可される',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { Button } from '@keel/ui'; export const F = (props: Record<string, unknown>) => <Button {...props} testId=\"invoice.save\">保存</Button>;",
    },
    {
      name: '多階層のドット区切り testId は許可される',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { Button } from '@keel/ui'; export const F = () => <Button testId=\"invoice.detail.save\">保存</Button>;",
    },
    {
      name: '@keel/ui の対象外コンポーネントのみの再 export は許可される',
      filename: '/repo/apps/web/src/features/invoice/index.ts',
      code: "export { Toast } from '@keel/ui';",
    },
    {
      name: '@keel/ui の対象外コンポーネントを import してローカル export するのは許可される',
      filename: '/repo/apps/web/src/features/invoice/index.ts',
      code: "import { Toast } from '@keel/ui'; export { Toast };",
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
      code: "import { Button } from '@keel/ui'; export const F = (props: Record<string, unknown>) => <Button testId=\"invoice.save\" {...props}>保存</Button>;",
      errors: [{ messageId: 'overwrittenTestId', data: { name: 'Button' } }],
    },
    {
      name: '重複した testId は後勝ちの属性で判定しエラーになる',
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { Button } from '@keel/ui'; export const F = ({ id }: { id: string }) => <Button testId=\"invoice.save\" testId={id}>保存</Button>;",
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
      code: "import { Button } from '@keel/ui'; export const F = () => <><Button testId=\"save\">a</Button><Button testId=\".\">b</Button><Button testId=\"invoice.\">c</Button><Button testId=\" invoice.save \">d</Button></>;",
      errors: [
        { messageId: 'dynamicTestId' },
        { messageId: 'dynamicTestId' },
        { messageId: 'dynamicTestId' },
        { messageId: 'dynamicTestId' },
      ],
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
