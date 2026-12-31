import { resolve } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import ts from 'typescript';
import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';
import { Checkbox } from './checkbox.tsx';
import type { CheckboxProps } from './checkbox.type.ts';
import { FileInput } from './file-input.tsx';
import type { FileInputProps } from './file-input.type.ts';
import { RadioGroup } from './radio-group.tsx';
import type { RadioGroupProps, RadioOption } from './radio-group.type.ts';
import { Select } from './select.tsx';
import type { SelectOption, SelectProps } from './select.type.ts';
import { TextArea } from './text-area.tsx';
import type { TextAreaProps } from './text-area.type.ts';
import { TextField } from './text-field.tsx';
import type { TextFieldProps } from './text-field.type.ts';

afterEach(cleanup);

const packageRoot = resolve(import.meta.dirname, '..');
const virtualConsumerPath = resolve(packageRoot, 'src/__jsx-aria-invalid-fixture__.tsx');
const COMPILE_TIMEOUT_MS = 60_000;

const readUiCompilerOptions = (): ts.CompilerOptions | undefined => {
  const parsed = ts.getParsedCommandLineOfConfigFile(
    resolve(packageRoot, 'tsconfig.json'),
    {},
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined },
  );
  return parsed?.options;
};

const compileVirtualTsx = (
  code: string,
  overrides: { readonly exactOptionalPropertyTypes: boolean },
): readonly { readonly line: number; readonly code: number; readonly message: string }[] => {
  const baseOptions = readUiCompilerOptions();
  if (baseOptions === undefined) {
    return [{ line: 0, code: -1, message: 'tsconfig.json を読めませんでした' }];
  }
  const compilerOptions: ts.CompilerOptions = {
    ...baseOptions,
    noEmit: true,
    exactOptionalPropertyTypes: overrides.exactOptionalPropertyTypes,
  };
  const host = ts.createCompilerHost(compilerOptions);
  const program = ts.createProgram([virtualConsumerPath], compilerOptions, {
    ...host,
    fileExists: (fileName) => fileName === virtualConsumerPath || host.fileExists(fileName),
    getSourceFile: (fileName, languageVersion) =>
      fileName === virtualConsumerPath
        ? ts.createSourceFile(fileName, code, languageVersion)
        : host.getSourceFile(fileName, languageVersion),
  });
  const sourceFile = program.getSourceFile(virtualConsumerPath);
  if (sourceFile === undefined) {
    return [{ line: 0, code: -1, message: '仮想ソースファイルを作成できませんでした' }];
  }
  return ts.getPreEmitDiagnostics(program, sourceFile).map((diagnostic) => ({
    line:
      diagnostic.start === undefined
        ? 0
        : sourceFile.getLineAndCharacterOfPosition(diagnostic.start).line + 1,
    code: diagnostic.code,
    message: ts.flattenDiagnosticMessageText(diagnostic.messageText, ' '),
  }));
};

const runtimeInjectedInvalidTrue = (): { readonly id: string } => {
  const wide = { id: 'injected-true', 'aria-invalid': true };
  const narrow: { readonly id: string } = wide;
  return narrow;
};

const runtimeInjectedInvalidFalse = (): { readonly id: string } => {
  const wide = { id: 'injected-false', 'aria-invalid': false };
  const narrow: { readonly id: string } = wide;
  return narrow;
};

describe('入力部品の aria-invalid 禁止（型・実行時）', () => {
  describe('TextField', () => {
    it('aria-invalid の直接指定とスプレッドを型で拒否し error と aria-describedby は許可する', () => {
      expectTypeOf<TextFieldProps<'invoice.title'>['aria-invalid']>().toEqualTypeOf<undefined>();
      expectTypeOf<{
        readonly testId: 'invoice.title';
        readonly label: string;
        readonly 'aria-invalid': true | undefined;
        readonly 'aria-describedby': string | undefined;
      }>().not.toExtend<TextFieldProps<'invoice.title'>>();
      expectTypeOf<{
        readonly testId: 'invoice.title';
        readonly label: string;
        readonly 'aria-invalid': 'true';
      }>().not.toExtend<TextFieldProps<'invoice.title'>>();
      expectTypeOf<{
        readonly testId: 'invoice.title';
        readonly label: string;
        readonly 'aria-invalid': false;
      }>().not.toExtend<TextFieldProps<'invoice.title'>>();
      expectTypeOf<{
        readonly testId: 'invoice.title';
        readonly label: string;
        readonly 'aria-invalid': true;
      }>().not.toExtend<TextFieldProps<'invoice.title'>>();
      expectTypeOf<{
        readonly testId: 'invoice.title';
        readonly label: string;
        readonly 'aria-invalid'?: boolean;
      }>().not.toExtend<TextFieldProps<'invoice.title'>>();
      expectTypeOf<{
        readonly testId: 'invoice.title';
        readonly label: string;
        readonly error: string | null;
        readonly 'aria-describedby': string | undefined;
      }>().toExtend<TextFieldProps<'invoice.title'>>();
    });

    it('実行時にスプレッド経由で aria-invalid が入っても DOM に素通ししない', () => {
      const injectedTrue = runtimeInjectedInvalidTrue();
      render(<TextField testId="invoice.title" label="件名" {...injectedTrue} />);

      const inputWithoutError = screen.getByRole('textbox', { name: '件名' });
      expect(inputWithoutError.getAttribute('aria-invalid')).toBeNull();
      cleanup();

      const injectedFalse = runtimeInjectedInvalidFalse();
      render(<TextField testId="invoice.title" label="件名" error="必須です" {...injectedFalse} />);

      const inputWithError = screen.getByRole('textbox', { name: '件名' });
      expect(inputWithError.getAttribute('aria-invalid')).toBe('true');
    });
  });

  describe('TextArea', () => {
    it('aria-invalid の直接指定とスプレッドを型で拒否し error と aria-describedby は許可する', () => {
      expectTypeOf<TextAreaProps<'invoice.reason'>['aria-invalid']>().toEqualTypeOf<undefined>();
      expectTypeOf<{
        readonly testId: 'invoice.reason';
        readonly label: string;
        readonly 'aria-invalid': true | undefined;
        readonly 'aria-describedby': string | undefined;
      }>().not.toExtend<TextAreaProps<'invoice.reason'>>();
      expectTypeOf<{
        readonly testId: 'invoice.reason';
        readonly label: string;
        readonly 'aria-invalid': 'true';
      }>().not.toExtend<TextAreaProps<'invoice.reason'>>();
      expectTypeOf<{
        readonly testId: 'invoice.reason';
        readonly label: string;
        readonly 'aria-invalid': false;
      }>().not.toExtend<TextAreaProps<'invoice.reason'>>();
      expectTypeOf<{
        readonly testId: 'invoice.reason';
        readonly label: string;
        readonly 'aria-invalid': true;
      }>().not.toExtend<TextAreaProps<'invoice.reason'>>();
      expectTypeOf<{
        readonly testId: 'invoice.reason';
        readonly label: string;
        readonly 'aria-invalid'?: boolean;
      }>().not.toExtend<TextAreaProps<'invoice.reason'>>();
      expectTypeOf<{
        readonly testId: 'invoice.reason';
        readonly label: string;
        readonly error: string | null;
        readonly 'aria-describedby': string | undefined;
      }>().toExtend<TextAreaProps<'invoice.reason'>>();
    });

    it('実行時にスプレッド経由で aria-invalid が入っても DOM に素通ししない', () => {
      const injectedTrue = runtimeInjectedInvalidTrue();
      render(<TextArea testId="invoice.reason" label="差し戻しの理由" {...injectedTrue} />);

      const textareaWithoutError = screen.getByRole('textbox', { name: '差し戻しの理由' });
      expect(textareaWithoutError.getAttribute('aria-invalid')).toBeNull();
      cleanup();

      const injectedFalse = runtimeInjectedInvalidFalse();
      render(
        <TextArea
          testId="invoice.reason"
          label="差し戻しの理由"
          error="理由を入力してください"
          {...injectedFalse}
        />,
      );

      const textareaWithError = screen.getByRole('textbox', { name: '差し戻しの理由' });
      expect(textareaWithError.getAttribute('aria-invalid')).toBe('true');
    });
  });

  describe('Select', () => {
    const statusOptions: readonly SelectOption<'draft' | 'sent'>[] = [
      { value: 'draft', label: '下書き' },
      { value: 'sent', label: '送信済み' },
    ];

    it('aria-invalid の直接指定とスプレッドを型で拒否し error と aria-describedby は許可する', () => {
      expectTypeOf<
        SelectProps<'invoice.status', 'draft' | 'sent'>['aria-invalid']
      >().toEqualTypeOf<undefined>();
      expectTypeOf<{
        readonly testId: 'invoice.status';
        readonly label: string;
        readonly options: readonly SelectOption<'draft' | 'sent'>[];
        readonly 'aria-invalid': true | undefined;
        readonly 'aria-describedby': string | undefined;
      }>().not.toExtend<SelectProps<'invoice.status', 'draft' | 'sent'>>();
      expectTypeOf<{
        readonly testId: 'invoice.status';
        readonly label: string;
        readonly options: readonly SelectOption<'draft' | 'sent'>[];
        readonly 'aria-invalid': 'true';
      }>().not.toExtend<SelectProps<'invoice.status', 'draft' | 'sent'>>();
      expectTypeOf<{
        readonly testId: 'invoice.status';
        readonly label: string;
        readonly options: readonly SelectOption<'draft' | 'sent'>[];
        readonly 'aria-invalid': false;
      }>().not.toExtend<SelectProps<'invoice.status', 'draft' | 'sent'>>();
      expectTypeOf<{
        readonly testId: 'invoice.status';
        readonly label: string;
        readonly options: readonly SelectOption<'draft' | 'sent'>[];
        readonly 'aria-invalid': true;
      }>().not.toExtend<SelectProps<'invoice.status', 'draft' | 'sent'>>();
      expectTypeOf<{
        readonly testId: 'invoice.status';
        readonly label: string;
        readonly options: readonly SelectOption<'draft' | 'sent'>[];
        readonly 'aria-invalid'?: boolean;
      }>().not.toExtend<SelectProps<'invoice.status', 'draft' | 'sent'>>();
      expectTypeOf<{
        readonly testId: 'invoice.status';
        readonly label: string;
        readonly options: readonly SelectOption<'draft' | 'sent'>[];
        readonly error: string | null;
        readonly 'aria-describedby': string | undefined;
      }>().toExtend<SelectProps<'invoice.status', 'draft' | 'sent'>>();
    });

    it('実行時にスプレッド経由で aria-invalid が入っても DOM に素通ししない', () => {
      const injectedTrue = runtimeInjectedInvalidTrue();
      render(
        <Select
          testId="invoice.status"
          label="ステータス"
          options={statusOptions}
          {...injectedTrue}
        />,
      );

      const selectWithoutError = screen.getByRole('combobox', { name: 'ステータス' });
      expect(selectWithoutError.getAttribute('aria-invalid')).toBeNull();
      cleanup();

      const injectedFalse = runtimeInjectedInvalidFalse();
      render(
        <Select
          testId="invoice.status"
          label="ステータス"
          options={statusOptions}
          error="選択してください"
          {...injectedFalse}
        />,
      );

      const selectWithError = screen.getByRole('combobox', { name: 'ステータス' });
      expect(selectWithError.getAttribute('aria-invalid')).toBe('true');
    });
  });

  describe('Checkbox', () => {
    it('aria-invalid の直接指定とスプレッドを型で拒否し error と aria-describedby は許可する', () => {
      expectTypeOf<CheckboxProps<'invoice.agree'>['aria-invalid']>().toEqualTypeOf<undefined>();
      expectTypeOf<{
        readonly testId: 'invoice.agree';
        readonly label: string;
        readonly 'aria-invalid': true | undefined;
        readonly 'aria-describedby': string | undefined;
      }>().not.toExtend<CheckboxProps<'invoice.agree'>>();
      expectTypeOf<{
        readonly testId: 'invoice.agree';
        readonly label: string;
        readonly 'aria-invalid': 'true';
      }>().not.toExtend<CheckboxProps<'invoice.agree'>>();
      expectTypeOf<{
        readonly testId: 'invoice.agree';
        readonly label: string;
        readonly 'aria-invalid': false;
      }>().not.toExtend<CheckboxProps<'invoice.agree'>>();
      expectTypeOf<{
        readonly testId: 'invoice.agree';
        readonly label: string;
        readonly 'aria-invalid': true;
      }>().not.toExtend<CheckboxProps<'invoice.agree'>>();
      expectTypeOf<{
        readonly testId: 'invoice.agree';
        readonly label: string;
        readonly 'aria-invalid'?: boolean;
      }>().not.toExtend<CheckboxProps<'invoice.agree'>>();
      expectTypeOf<{
        readonly testId: 'invoice.agree';
        readonly label: string;
        readonly error: string | null;
        readonly 'aria-describedby': string | undefined;
      }>().toExtend<CheckboxProps<'invoice.agree'>>();
    });

    it('実行時にスプレッド経由で aria-invalid が入っても DOM に素通ししない', () => {
      const injectedTrue = runtimeInjectedInvalidTrue();
      render(<Checkbox testId="invoice.agree" label="同意する" {...injectedTrue} />);

      const checkboxWithoutError = screen.getByRole('checkbox', { name: '同意する' });
      expect(checkboxWithoutError.getAttribute('aria-invalid')).toBeNull();
      cleanup();

      const injectedFalse = runtimeInjectedInvalidFalse();
      render(
        <Checkbox
          testId="invoice.agree"
          label="同意する"
          error="同意が必要です"
          {...injectedFalse}
        />,
      );

      const checkboxWithError = screen.getByRole('checkbox', { name: '同意する' });
      expect(checkboxWithError.getAttribute('aria-invalid')).toBe('true');
    });
  });

  describe('RadioGroup', () => {
    const paymentOptions: readonly RadioOption<'bank' | 'card'>[] = [
      { value: 'bank', label: '銀行振込' },
      { value: 'card', label: 'クレジットカード' },
    ];

    it('aria-invalid の直接指定とスプレッドを型で拒否し error と aria-describedby は許可する', () => {
      expectTypeOf<
        RadioGroupProps<'invoice.payment', 'bank' | 'card'>['aria-invalid']
      >().toEqualTypeOf<undefined>();
      expectTypeOf<{
        readonly testId: 'invoice.payment';
        readonly label: string;
        readonly options: readonly RadioOption<'bank' | 'card'>[];
        readonly 'aria-invalid': true | undefined;
        readonly 'aria-describedby': string | undefined;
      }>().not.toExtend<RadioGroupProps<'invoice.payment', 'bank' | 'card'>>();
      expectTypeOf<{
        readonly testId: 'invoice.payment';
        readonly label: string;
        readonly options: readonly RadioOption<'bank' | 'card'>[];
        readonly 'aria-invalid': 'true';
      }>().not.toExtend<RadioGroupProps<'invoice.payment', 'bank' | 'card'>>();
      expectTypeOf<{
        readonly testId: 'invoice.payment';
        readonly label: string;
        readonly options: readonly RadioOption<'bank' | 'card'>[];
        readonly 'aria-invalid': false;
      }>().not.toExtend<RadioGroupProps<'invoice.payment', 'bank' | 'card'>>();
      expectTypeOf<{
        readonly testId: 'invoice.payment';
        readonly label: string;
        readonly options: readonly RadioOption<'bank' | 'card'>[];
        readonly 'aria-invalid': true;
      }>().not.toExtend<RadioGroupProps<'invoice.payment', 'bank' | 'card'>>();
      expectTypeOf<{
        readonly testId: 'invoice.payment';
        readonly label: string;
        readonly options: readonly RadioOption<'bank' | 'card'>[];
        readonly 'aria-invalid'?: boolean;
      }>().not.toExtend<RadioGroupProps<'invoice.payment', 'bank' | 'card'>>();
      expectTypeOf<{
        readonly testId: 'invoice.payment';
        readonly label: string;
        readonly options: readonly RadioOption<'bank' | 'card'>[];
        readonly error: string | null;
        readonly 'aria-describedby': string | undefined;
      }>().toExtend<RadioGroupProps<'invoice.payment', 'bank' | 'card'>>();
    });

    it('実行時にスプレッド経由で aria-invalid が入っても DOM に素通ししない', () => {
      const injectedTrue = runtimeInjectedInvalidTrue();
      render(
        <RadioGroup
          testId="invoice.payment"
          label="支払方法"
          options={paymentOptions}
          {...injectedTrue}
        />,
      );

      const groupWithoutError = screen.getByRole('radiogroup', { name: '支払方法' });
      expect(groupWithoutError.getAttribute('aria-invalid')).toBeNull();
      cleanup();

      const injectedFalse = runtimeInjectedInvalidFalse();
      render(
        <RadioGroup
          testId="invoice.payment"
          label="支払方法"
          options={paymentOptions}
          error="支払方法を選択してください"
          {...injectedFalse}
        />,
      );

      const groupWithError = screen.getByRole('radiogroup', { name: '支払方法' });
      expect(groupWithError.getAttribute('aria-invalid')).toBe('true');
    });
  });

  describe('FileInput', () => {
    it('aria-invalid の直接指定とスプレッドを型で拒否し error と aria-describedby は許可する', () => {
      expectTypeOf<
        FileInputProps<'invoice.attachment'>['aria-invalid']
      >().toEqualTypeOf<undefined>();
      expectTypeOf<{
        readonly testId: 'invoice.attachment';
        readonly label: string;
        readonly 'aria-invalid': true | undefined;
        readonly 'aria-describedby': string | undefined;
      }>().not.toExtend<FileInputProps<'invoice.attachment'>>();
      expectTypeOf<{
        readonly testId: 'invoice.attachment';
        readonly label: string;
        readonly 'aria-invalid': 'true';
      }>().not.toExtend<FileInputProps<'invoice.attachment'>>();
      expectTypeOf<{
        readonly testId: 'invoice.attachment';
        readonly label: string;
        readonly 'aria-invalid': false;
      }>().not.toExtend<FileInputProps<'invoice.attachment'>>();
      expectTypeOf<{
        readonly testId: 'invoice.attachment';
        readonly label: string;
        readonly 'aria-invalid': true;
      }>().not.toExtend<FileInputProps<'invoice.attachment'>>();
      expectTypeOf<{
        readonly testId: 'invoice.attachment';
        readonly label: string;
        readonly 'aria-invalid'?: boolean;
      }>().not.toExtend<FileInputProps<'invoice.attachment'>>();
      expectTypeOf<{
        readonly testId: 'invoice.attachment';
        readonly label: string;
        readonly error: string | null;
        readonly 'aria-describedby': string | undefined;
      }>().toExtend<FileInputProps<'invoice.attachment'>>();
    });

    it('実行時にスプレッド経由で aria-invalid が入っても DOM に素通ししない', () => {
      const injectedTrue = runtimeInjectedInvalidTrue();
      render(<FileInput testId="invoice.attachment" label="添付ファイル" {...injectedTrue} />);

      const inputWithoutError = screen.getByLabelText('添付ファイル');
      expect(inputWithoutError.getAttribute('aria-invalid')).toBeNull();
      cleanup();

      const injectedFalse = runtimeInjectedInvalidFalse();
      render(
        <FileInput
          testId="invoice.attachment"
          label="添付ファイル"
          error="ファイルを添付してください"
          {...injectedFalse}
        />,
      );

      const inputWithError = screen.getByLabelText('添付ファイル');
      expect(inputWithError.getAttribute('aria-invalid')).toBe('true');
    });
  });

  describe('JSX 呼び出しでのコンパイル検査', () => {
    it.each([false, true] as const)(
      'exactOptionalPropertyTypes=%s で条件式・文字列・false・値なし・スプレッドの aria-invalid を拒否し error + aria-describedby を許可する',
      (exactOptionalPropertyTypes) => {
        const validCode = [
          "import { Checkbox } from './checkbox.tsx';",
          "import { FileInput } from './file-input.tsx';",
          "import { RadioGroup } from './radio-group.tsx';",
          "import { Select } from './select.tsx';",
          "import { TextArea } from './text-area.tsx';",
          "import { TextField } from './text-field.tsx';",
          "const selectOptions = [{ value: 'draft', label: '下書き' }] as const;",
          "const radioOptions = [{ value: 'bank', label: '銀行振込' }] as const;",
          'export const Ok = ({ err, hint }: { readonly err: string | null; readonly hint: string | undefined }) => (',
          '  <>',
          '    <TextField testId="invoice.title" label="件名" error={err} aria-describedby={hint} />',
          '    <TextArea testId="invoice.reason" label="差し戻しの理由" error={err} aria-describedby={hint} />',
          '    <Select testId="invoice.status" label="ステータス" options={selectOptions} error={err} aria-describedby={hint} />',
          '    <Checkbox testId="invoice.agree" label="同意する" error={err} aria-describedby={hint} />',
          '    <RadioGroup testId="invoice.payment" label="支払方法" options={radioOptions} error={err} aria-describedby={hint} />',
          '    <FileInput testId="invoice.attachment" label="添付ファイル" error={err} aria-describedby={hint} />',
          '  </>',
          ');',
        ].join('\n');
        expect(compileVirtualTsx(validCode, { exactOptionalPropertyTypes })).toEqual([]);

        const invalidCases: readonly { readonly label: string; readonly jsx: string }[] = [
          {
            label: 'TextArea 条件式（PoC #2 の形）',
            jsx: '<TextArea testId="invoice-detail.reject-reason-input" label="差し戻しの理由" aria-invalid={err !== null ? true : undefined} aria-describedby={err !== null ? "err-id" : undefined} />',
          },
          {
            label: 'TextField 条件式',
            jsx: '<TextField testId="invoice-detail.pay-date-input" label="入金日" aria-invalid={err !== null ? true : undefined} aria-describedby={err !== null ? "err-id" : undefined} />',
          },
          {
            label: 'TextField 文字列 "true"',
            jsx: '<TextField testId="invoice.title" label="件名" aria-invalid="true" />',
          },
          {
            label: 'TextField false',
            jsx: '<TextField testId="invoice.title" label="件名" aria-invalid={false} />',
          },
          {
            label: 'TextField 値なし属性',
            jsx: '<TextField testId="invoice.title" label="件名" aria-invalid />',
          },
          {
            label: 'TextField スプレッド',
            jsx: '<TextField testId="invoice.title" label="件名" {...invalidSpread} />',
          },
          {
            label: 'TextArea 値なし属性',
            jsx: '<TextArea testId="invoice.reason" label="理由" aria-invalid />',
          },
          {
            label: 'TextArea スプレッド',
            jsx: '<TextArea testId="invoice.reason" label="理由" {...invalidSpread} />',
          },
          {
            label: 'Select 条件式',
            jsx: '<Select testId="invoice.status" label="ステータス" options={selectOptions} aria-invalid={err !== null ? true : undefined} />',
          },
          {
            label: 'Select 文字列 "true"',
            jsx: '<Select testId="invoice.status" label="ステータス" options={selectOptions} aria-invalid="true" />',
          },
          {
            label: 'Select false',
            jsx: '<Select testId="invoice.status" label="ステータス" options={selectOptions} aria-invalid={false} />',
          },
          {
            label: 'Select 値なし属性',
            jsx: '<Select testId="invoice.status" label="ステータス" options={selectOptions} aria-invalid />',
          },
          {
            label: 'Select スプレッド',
            jsx: '<Select testId="invoice.status" label="ステータス" options={selectOptions} {...invalidSpread} />',
          },
          {
            label: 'Checkbox 条件式',
            jsx: '<Checkbox testId="invoice.agree" label="同意する" aria-invalid={err !== null ? true : undefined} />',
          },
          {
            label: 'Checkbox 文字列 "true"',
            jsx: '<Checkbox testId="invoice.agree" label="同意する" aria-invalid="true" />',
          },
          {
            label: 'Checkbox false',
            jsx: '<Checkbox testId="invoice.agree" label="同意する" aria-invalid={false} />',
          },
          {
            label: 'Checkbox 値なし属性',
            jsx: '<Checkbox testId="invoice.agree" label="同意する" aria-invalid />',
          },
          {
            label: 'Checkbox スプレッド',
            jsx: '<Checkbox testId="invoice.agree" label="同意する" {...invalidSpread} />',
          },
          {
            label: 'RadioGroup 条件式',
            jsx: '<RadioGroup testId="invoice.payment" label="支払方法" options={radioOptions} aria-invalid={err !== null ? true : undefined} />',
          },
          {
            label: 'RadioGroup 文字列 "true"',
            jsx: '<RadioGroup testId="invoice.payment" label="支払方法" options={radioOptions} aria-invalid="true" />',
          },
          {
            label: 'RadioGroup false',
            jsx: '<RadioGroup testId="invoice.payment" label="支払方法" options={radioOptions} aria-invalid={false} />',
          },
          {
            label: 'RadioGroup 値なし属性',
            jsx: '<RadioGroup testId="invoice.payment" label="支払方法" options={radioOptions} aria-invalid />',
          },
          {
            label: 'RadioGroup スプレッド',
            jsx: '<RadioGroup testId="invoice.payment" label="支払方法" options={radioOptions} {...invalidSpread} />',
          },
          {
            label: 'FileInput 条件式',
            jsx: '<FileInput testId="invoice.attachment" label="添付ファイル" aria-invalid={err !== null ? true : undefined} />',
          },
          {
            label: 'FileInput 文字列 "true"',
            jsx: '<FileInput testId="invoice.attachment" label="添付ファイル" aria-invalid="true" />',
          },
          {
            label: 'FileInput false',
            jsx: '<FileInput testId="invoice.attachment" label="添付ファイル" aria-invalid={false} />',
          },
          {
            label: 'FileInput 値なし属性',
            jsx: '<FileInput testId="invoice.attachment" label="添付ファイル" aria-invalid />',
          },
          {
            label: 'FileInput スプレッド',
            jsx: '<FileInput testId="invoice.attachment" label="添付ファイル" {...invalidSpread} />',
          },
        ];

        const headerLines = [
          "import { Checkbox } from './checkbox.tsx';",
          "import { FileInput } from './file-input.tsx';",
          "import { RadioGroup } from './radio-group.tsx';",
          "import { Select } from './select.tsx';",
          "import { TextArea } from './text-area.tsx';",
          "import { TextField } from './text-field.tsx';",
          "const selectOptions = [{ value: 'draft', label: '下書き' }] as const;",
          "const radioOptions = [{ value: 'bank', label: '銀行振込' }] as const;",
          "const invalidSpread: { readonly 'aria-invalid': true } = { 'aria-invalid': true };",
        ];
        const invalidCode = [
          ...headerLines,
          ...invalidCases.map(
            (testCase, index) =>
              `export const Ng${index} = ({ err }: { readonly err: string | null }) => ${testCase.jsx};`,
          ),
        ].join('\n');
        const diagnostics = compileVirtualTsx(invalidCode, { exactOptionalPropertyTypes });
        for (const [index, testCase] of invalidCases.entries()) {
          const expectedLine = headerLines.length + index + 1;
          const lineDiagnostics = diagnostics.filter((entry) => entry.line === expectedLine);
          expect(lineDiagnostics.length, testCase.label).toBeGreaterThan(0);
          expect(
            lineDiagnostics.some((entry) => entry.message.includes('aria-invalid')),
            testCase.label,
          ).toBe(true);
        }
      },
      COMPILE_TIMEOUT_MS,
    );
  });
});
