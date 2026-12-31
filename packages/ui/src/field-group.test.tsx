import { resolve } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import ts from 'typescript';
import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';
import { FieldGroup } from './field-group.tsx';
import type { FieldGroupProps } from './field-group.type.ts';
import { TextField } from './text-field.tsx';

afterEach(cleanup);

const packageRoot = resolve(import.meta.dirname, '..');
const virtualConsumerPath = resolve(packageRoot, 'src/__jsx-field-group-fixture__.tsx');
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

describe('FieldGroup', () => {
  it('fieldset と legend を描画し error があるとき children の後ろに role=alert と testId.error を出し aria-describedby で結ぶ', () => {
    render(
      <FieldGroup testId="invoices.form-lines" label="明細" error="明細を1件以上入力してください">
        <div data-testid="invoices.line-body">明細行コンテンツ</div>
      </FieldGroup>,
    );

    const group = screen.getByRole('group', { name: '明細' });
    const legend = group.querySelector('legend');
    const child = screen.getByTestId('invoices.line-body');
    const alert = screen.getByRole('alert');

    expect(group.tagName).toBe('FIELDSET');
    expect(group.getAttribute('data-testid')).toBe('invoices.form-lines');
    expect(group.className).toContain('keel-field-group');
    expect(group.className).toContain('keel-field-group--error');
    expect(legend?.textContent).toBe('明細');
    expect(legend?.className).toContain('keel-field-group__legend');
    expect(alert.textContent).toBe('明細を1件以上入力してください');
    expect(alert.getAttribute('data-testid')).toBe('invoices.form-lines.error');
    expect(alert.id.length).toBeGreaterThan(0);
    expect(group.getAttribute('aria-describedby')).toBe(alert.id);
    expect(group.getAttribute('aria-invalid')).toBeNull();
    expect(child.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  });

  it.each<readonly [string, string | null | undefined]>([
    ['undefined', undefined],
    ['null', null],
    ['空文字', ''],
    ['空白のみ', '   \t\n  '],
  ])('error が %s のときはエラー要素も aria-describedby も出さない', (_label, errorValue) => {
    render(
      <FieldGroup testId="invoices.form-lines" label="明細" error={errorValue}>
        <div>明細行</div>
      </FieldGroup>,
    );

    const group = screen.getByRole('group', { name: '明細' });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByTestId('invoices.form-lines.error')).toBeNull();
    expect(group.getAttribute('aria-describedby')).toBeNull();
    expect(group.getAttribute('aria-invalid')).toBeNull();
    expect(group.className).not.toContain('keel-field-group--error');
  });

  it('同じ画面に 2 つ置いてもエラー ID が衝突せず内部の入力部品のエラーと別々に取得できる', () => {
    render(
      <>
        <FieldGroup testId="invoices.form-lines" label="明細" error="明細の合計が上限超過です">
          <TextField
            testId="invoices.line-description"
            label="品名"
            error="品名を入力してください"
          />
        </FieldGroup>
        <FieldGroup
          testId="invoices.form-fields"
          label="請求書情報"
          error="送信内容を確認してください"
        >
          <TextField testId="invoices.title" label="件名" error="件名は必須です" />
        </FieldGroup>
      </>,
    );

    const linesGroup = screen.getByRole('group', { name: '明細' });
    const formGroup = screen.getByRole('group', { name: '請求書情報' });
    const linesError = screen.getByTestId('invoices.form-lines.error');
    const lineItemError = screen.getByTestId('invoices.line-description.error');
    const formError = screen.getByTestId('invoices.form-fields.error');
    const titleError = screen.getByTestId('invoices.title.error');

    expect(linesError.textContent).toBe('明細の合計が上限超過です');
    expect(lineItemError.textContent).toBe('品名を入力してください');
    expect(formError.textContent).toBe('送信内容を確認してください');
    expect(titleError.textContent).toBe('件名は必須です');
    expect(linesGroup.getAttribute('aria-describedby')).toBe(linesError.id);
    expect(formGroup.getAttribute('aria-describedby')).toBe(formError.id);
    expect(linesError.id).not.toBe(formError.id);
    expect(linesError.id).not.toBe(lineItemError.id);
    expect(formError.id).not.toBe(titleError.id);
  });

  it('error の省略・ドットなし testId・aria-invalid・data-testid・不正な label/error を型で拒否する', () => {
    expectTypeOf<{
      readonly testId: 'invoices.form-lines';
      readonly label: '明細';
      readonly error: string | undefined;
      readonly children: ReactElement;
    }>().toExtend<FieldGroupProps<'invoices.form-lines'>>();
    expectTypeOf<{
      readonly testId: 'invoices.form-lines';
      readonly label: '明細';
      readonly error: null;
      readonly children: ReactElement;
    }>().toExtend<FieldGroupProps<'invoices.form-lines'>>();
    expectTypeOf<{
      readonly testId: 'invoices.form-lines';
      readonly label: '明細';
      readonly children: ReactElement;
    }>().not.toExtend<FieldGroupProps<'invoices.form-lines'>>();
    expectTypeOf<FieldGroupProps<'lines'>['testId']>().toBeNever();
    expectTypeOf<FieldGroupProps<'invoices..lines'>['testId']>().toBeNever();
    expectTypeOf<FieldGroupProps<'invoices.lines.'>['testId']>().toBeNever();
    expectTypeOf<FieldGroupProps<'invoices.Lines'>['testId']>().toBeNever();
    expectTypeOf<FieldGroupProps<string>['testId']>().toBeNever();
    expectTypeOf<
      FieldGroupProps<'invoices.form-lines'>['aria-invalid']
    >().toEqualTypeOf<undefined>();
    expectTypeOf<
      FieldGroupProps<'invoices.form-lines'>['data-testid']
    >().toEqualTypeOf<undefined>();
    expectTypeOf<{
      readonly testId: 'invoices.form-lines';
      readonly label: '明細';
      readonly error: undefined;
      readonly children: ReactElement;
      readonly 'aria-invalid': true;
    }>().not.toExtend<FieldGroupProps<'invoices.form-lines'>>();
    expectTypeOf<{
      readonly testId: 'invoices.form-lines';
      readonly label: '明細';
      readonly error: undefined;
      readonly children: ReactElement;
      readonly 'data-testid': string;
    }>().not.toExtend<FieldGroupProps<'invoices.form-lines'>>();
    expectTypeOf<{
      readonly testId: 'invoices.form-lines';
      readonly label: undefined;
      readonly error: undefined;
      readonly children: ReactElement;
    }>().not.toExtend<FieldGroupProps<'invoices.form-lines'>>();
    expectTypeOf<{
      readonly testId: 'invoices.form-lines';
      readonly label: '明細';
      readonly error: true;
      readonly children: ReactElement;
    }>().not.toExtend<FieldGroupProps<'invoices.form-lines'>>();
    expectTypeOf<{
      readonly testId: 'invoices.form-lines';
      readonly label: '明細';
      readonly error: readonly string[];
      readonly children: ReactElement;
    }>().not.toExtend<FieldGroupProps<'invoices.form-lines'>>();
  });

  it('FieldGroup の props は型引数の testId に対応する FieldGroupProps になる', () => {
    expectTypeOf(FieldGroup<'invoices.form-lines'>)
      .parameter(0)
      .toEqualTypeOf<FieldGroupProps<'invoices.form-lines'>>();
  });

  it.each<boolean>([false, true])(
    'JSX 呼び出し（exactOptionalPropertyTypes=%s）で error 省略・ドットなし testId・aria-invalid・data-testid をコンパイルエラーにする',
    (exactOptionalPropertyTypes) => {
      const validCode = [
        "import { FieldGroup } from './field-group.tsx';",
        'export const Ok = ({ err }: { readonly err: string | null | undefined }) => (',
        '  <FieldGroup testId="invoices.form-lines" label="明細" error={err}>',
        '    <div />',
        '  </FieldGroup>',
        ');',
      ].join('\n');
      expect(compileVirtualTsx(validCode, { exactOptionalPropertyTypes })).toEqual([]);

      const headerLines = [
        "import { FieldGroup } from './field-group.tsx';",
        "const invalidSpread: { readonly 'aria-invalid': true } = { 'aria-invalid': true };",
      ];
      const invalidCases: readonly {
        readonly label: string;
        readonly jsx: string;
        readonly expectedCode: number;
      }[] = [
        {
          label: 'error を省略',
          jsx: '<FieldGroup testId="invoices.form-lines" label="明細"><div /></FieldGroup>',
          expectedCode: 2741,
        },
        {
          label: 'ドットなし testId',
          jsx: '<FieldGroup testId="lines" label="明細" error={undefined}><div /></FieldGroup>',
          expectedCode: 2322,
        },
        {
          label: 'aria-invalid 条件式',
          jsx: '<FieldGroup testId="invoices.form-lines" label="明細" error={undefined} aria-invalid={err !== null ? true : undefined}><div /></FieldGroup>',
          expectedCode: exactOptionalPropertyTypes ? 2375 : 2322,
        },
        {
          label: 'aria-invalid 値つき',
          jsx: '<FieldGroup testId="invoices.form-lines" label="明細" error={undefined} aria-invalid={true}><div /></FieldGroup>',
          expectedCode: 2322,
        },
        {
          label: 'aria-invalid 値なし',
          jsx: '<FieldGroup testId="invoices.form-lines" label="明細" error={undefined} aria-invalid><div /></FieldGroup>',
          expectedCode: 2322,
        },
        {
          label: 'aria-invalid スプレッド',
          jsx: '<FieldGroup testId="invoices.form-lines" label="明細" error={undefined} {...invalidSpread}><div /></FieldGroup>',
          expectedCode: 2322,
        },
        {
          label: 'data-testid 直接指定',
          jsx: '<FieldGroup testId="invoices.form-lines" label="明細" error={undefined} data-testid="x"><div /></FieldGroup>',
          expectedCode: 2322,
        },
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
          lineDiagnostics.some((entry) => entry.code === testCase.expectedCode),
          `${testCase.label}: got ${lineDiagnostics.map((d) => `TS${d.code}: ${d.message}`).join('; ')}`,
        ).toBe(true);
      }
    },
    COMPILE_TIMEOUT_MS,
  );
});
