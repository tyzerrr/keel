import { resolve } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import ts from 'typescript';
import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';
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

  describe('JSX 呼び出しでのコンパイル検査', () => {
    it.each([false, true] as const)(
      'exactOptionalPropertyTypes=%s で条件式・文字列・false・値なし・スプレッドの aria-invalid を拒否し error + aria-describedby を許可する',
      (exactOptionalPropertyTypes) => {
        const validCode = [
          "import { TextArea } from './text-area.tsx';",
          "import { TextField } from './text-field.tsx';",
          'export const Ok = ({ err, hint }: { readonly err: string | null; readonly hint: string | undefined }) => (',
          '  <>',
          '    <TextField testId="invoice.title" label="件名" error={err} aria-describedby={hint} />',
          '    <TextArea testId="invoice.reason" label="差し戻しの理由" error={err} aria-describedby={hint} />',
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
        ];

        const headerLines = [
          "import { TextArea } from './text-area.tsx';",
          "import { TextField } from './text-field.tsx';",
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
