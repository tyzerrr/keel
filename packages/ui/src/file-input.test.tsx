import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { FileInput, parseMaxFileBytes } from './file-input.tsx';
import type { FileInputProps, FileInputRejection, MaxFileBytes } from './file-input.type.ts';

afterEach(cleanup);

const mustParseMaxBytes = (value: number): MaxFileBytes =>
  parseMaxFileBytes(value).match(
    (parsed) => parsed,
    (error) => {
      throw new Error(error.message);
    },
  );

describe('parseMaxFileBytes', () => {
  it('1 以上の安全な整数を Ok で返す', () => {
    const one = parseMaxFileBytes(1);
    expect(one.isOk()).toBe(true);
    expect(one._unsafeUnwrap()).toBe(1);

    const maxSafe = parseMaxFileBytes(Number.MAX_SAFE_INTEGER);
    expect(maxSafe.isOk()).toBe(true);
    expect(maxSafe._unsafeUnwrap()).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('0・負数・小数・NaN・無限大・MAX_SAFE_INTEGER 超過・非数値を InvalidMaxFileBytes で拒否する', () => {
    for (const invalid of [
      0,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
      '100',
      null,
      undefined,
    ]) {
      const result = parseMaxFileBytes(invalid);
      expect(result.isErr()).toBe(true);
      expect(result._unsafeUnwrapErr().kind).toBe('InvalidMaxFileBytes');
    }
  });
});

describe('FileInput', () => {
  it('ラベルとファイル入力を関連付けて描画し選択された File を onChange へ渡す', async () => {
    const user = userEvent.setup();
    const handleChange = vi.fn<(files: readonly File[]) => void>();
    render(<FileInput testId="invoice.attachment" label="添付ファイル" onChange={handleChange} />);

    const input = screen.getByLabelText('添付ファイル');
    expect(input.tagName).toBe('INPUT');
    expect(input.getAttribute('type')).toBe('file');
    expect(input.getAttribute('data-testid')).toBe('invoice.attachment');
    expect(input.id.length).toBeGreaterThan(0);
    expect(input.getAttribute('aria-invalid')).toBeNull();
    expect(input.getAttribute('aria-describedby')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();

    const file = new File(['hello'], 'invoice.pdf', { type: 'application/pdf' });
    await user.upload(input, file);

    expect(handleChange).toHaveBeenCalledTimes(1);
    expect(handleChange).toHaveBeenCalledWith([file]);
  });

  it('multiple が true のとき複数ファイルを選択してすべて onChange へ渡す', async () => {
    const user = userEvent.setup();
    const handleChange = vi.fn<(files: readonly File[]) => void>();
    render(
      <FileInput
        testId="invoice.attachments"
        label="添付ファイル"
        multiple
        onChange={handleChange}
      />,
    );

    const input = screen.getByLabelText('添付ファイル');
    const first = new File(['a'], 'first.pdf', { type: 'application/pdf' });
    const second = new File(['b'], 'second.pdf', { type: 'application/pdf' });
    await user.upload(input, [first, second]);

    expect(handleChange).toHaveBeenCalledTimes(1);
    expect(handleChange).toHaveBeenCalledWith([first, second]);
  });

  it('accept の拡張子・ワイルドカード MIME・完全一致 MIME に一致するファイルを受け入れ、不一致を拒否する', async () => {
    const user = userEvent.setup({ applyAccept: false });
    const handleChange = vi.fn<(files: readonly File[]) => void>();
    const handleReject = vi.fn<(rejections: readonly FileInputRejection[]) => void>();
    render(
      <FileInput
        testId="invoice.attachment"
        label="添付ファイル"
        accept=" .pdf , image/* , text/csv "
        onChange={handleChange}
        onReject={handleReject}
      />,
    );

    const input = screen.getByLabelText('添付ファイル');

    const uppercasePdf = new File(['pdf'], 'RECEIPT.PDF', { type: '' });
    await user.upload(input, uppercasePdf);
    expect(handleChange).toHaveBeenLastCalledWith([uppercasePdf]);

    const pngImage = new File(['png'], 'scan.bin', { type: 'image/png' });
    await user.upload(input, pngImage);
    expect(handleChange).toHaveBeenLastCalledWith([pngImage]);

    const csvWithCharset = new File(['a,b'], 'items.dat', { type: 'text/csv;charset=utf-8' });
    await user.upload(input, csvWithCharset);
    expect(handleChange).toHaveBeenLastCalledWith([csvWithCharset]);

    handleChange.mockClear();
    const badExe = new File(['mz'], 'malware.pdf.exe', { type: 'application/octet-stream' });
    await user.upload(input, badExe);

    expect(handleChange).toHaveBeenCalledTimes(1);
    expect(handleChange).toHaveBeenCalledWith([]);
    expect(handleReject).toHaveBeenCalledTimes(1);
    expect(handleReject).toHaveBeenCalledWith([{ kind: 'InvalidFileType', file: badExe }]);

    const alert = screen.getByRole('alert');
    expect(alert.getAttribute('data-testid')).toBe('invoice.attachment.error');
    expect(alert.textContent).toContain('malware.pdf.exe');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toBe(alert.id);
    expect(input).toHaveProperty('value', '');

    await user.upload(input, uppercasePdf);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(input.getAttribute('aria-invalid')).toBeNull();
    expect(handleChange).toHaveBeenCalledWith([uppercasePdf]);
  });

  it('maxBytes ちょうどは受け入れ、1 バイト超過は FileTooLarge で拒否する', async () => {
    const user = userEvent.setup();
    const maxBytes = mustParseMaxBytes(5);
    const handleChange = vi.fn<(files: readonly File[]) => void>();
    const handleReject = vi.fn<(rejections: readonly FileInputRejection[]) => void>();
    render(
      <FileInput
        testId="invoice.attachment"
        label="添付ファイル"
        maxBytes={maxBytes}
        onChange={handleChange}
        onReject={handleReject}
      />,
    );

    const input = screen.getByLabelText('添付ファイル');
    const exactFile = new File(['12345'], 'exact.txt', { type: 'text/plain' });
    await user.upload(input, exactFile);
    expect(handleChange).toHaveBeenCalledWith([exactFile]);
    expect(handleReject).not.toHaveBeenCalled();

    handleChange.mockClear();
    const overFile = new File(['123456'], 'over.txt', { type: 'text/plain' });
    await user.upload(input, overFile);
    expect(handleChange).toHaveBeenCalledTimes(1);
    expect(handleChange).toHaveBeenCalledWith([]);
    expect(handleReject).toHaveBeenCalledWith([{ kind: 'FileTooLarge', file: overFile, maxBytes }]);

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('over.txt');
    expect(alert.textContent).toContain('5 バイト');
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });

  it('multiple で有効ファイルと違反ファイルが混在するときは全体を拒否し全違反を通知する', async () => {
    const user = userEvent.setup({ applyAccept: false });
    const maxBytes = mustParseMaxBytes(4);
    const handleChange = vi.fn<(files: readonly File[]) => void>();
    const handleReject = vi.fn<(rejections: readonly FileInputRejection[]) => void>();
    render(
      <FileInput
        testId="invoice.attachments"
        label="添付ファイル"
        accept=".pdf"
        maxBytes={maxBytes}
        multiple
        onChange={handleChange}
        onReject={handleReject}
      />,
    );

    const input = screen.getByLabelText('添付ファイル');
    const validFile = new File(['1234'], 'ok.pdf', { type: 'application/pdf' });
    const invalidFile = new File(['12345'], 'bad.txt', { type: 'text/plain' });
    await user.upload(input, [validFile, invalidFile]);

    expect(handleChange).toHaveBeenCalledTimes(1);
    expect(handleChange).toHaveBeenCalledWith([]);
    expect(handleReject).toHaveBeenCalledWith([
      { kind: 'InvalidFileType', file: invalidFile },
      { kind: 'FileTooLarge', file: invalidFile, maxBytes },
    ]);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('bad.txt');
    expect(alert.textContent).toContain('4 バイト');
  });

  it('multiple が未指定の状態で複数ファイルが渡されたときは TooManyFiles で拒否する', () => {
    const handleChange = vi.fn<(files: readonly File[]) => void>();
    const handleReject = vi.fn<(rejections: readonly FileInputRejection[]) => void>();
    render(
      <FileInput
        testId="invoice.attachment"
        label="添付ファイル"
        onChange={handleChange}
        onReject={handleReject}
      />,
    );

    const input = screen.getByLabelText('添付ファイル');
    const first = new File(['a'], 'a.pdf', { type: 'application/pdf' });
    const second = new File(['b'], 'b.pdf', { type: 'application/pdf' });

    fireEvent.change(input, { target: { files: [first, second] } });

    expect(handleChange).toHaveBeenCalledTimes(1);
    expect(handleChange).toHaveBeenCalledWith([]);
    expect(handleReject).toHaveBeenCalledWith([{ kind: 'TooManyFiles', file: second }]);
    expect(screen.getByRole('alert').textContent).toContain('1 件まで');
  });

  it('0 件選択時はバリデーションエラーを解消して空配列を onChange へ渡す', async () => {
    const user = userEvent.setup({ applyAccept: false });
    const handleChange = vi.fn<(files: readonly File[]) => void>();
    render(
      <FileInput
        testId="invoice.attachment"
        label="添付ファイル"
        accept=".pdf"
        onChange={handleChange}
      />,
    );

    const input = screen.getByLabelText('添付ファイル');
    await user.upload(input, new File(['x'], 'bad.txt', { type: 'text/plain' }));
    expect(screen.getByRole('alert').textContent).toContain('bad.txt');

    handleChange.mockClear();
    fireEvent.change(input, { target: { files: [] } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(handleChange).toHaveBeenCalledTimes(1);
    expect(handleChange).toHaveBeenCalledWith([]);
  });

  it('有効なファイルを選択した後に違反ファイルを選ぶと onChange の最後の呼び出しが空配列になる', async () => {
    const user = userEvent.setup({ applyAccept: false });
    const handleChange = vi.fn<(files: readonly File[]) => void>();
    render(
      <FileInput
        testId="invoice.attachment"
        label="添付ファイル"
        accept=".pdf"
        onChange={handleChange}
      />,
    );

    const input = screen.getByLabelText('添付ファイル');
    const goodPdf = new File(['pdf'], 'good.pdf', { type: 'application/pdf' });
    await user.upload(input, goodPdf);
    expect(handleChange).toHaveBeenNthCalledWith(1, [goodPdf]);

    const badExe = new File(['mz'], 'bad.exe', { type: 'application/octet-stream' });
    await user.upload(input, badExe);
    expect(handleChange).toHaveBeenCalledTimes(2);
    expect(handleChange).toHaveBeenLastCalledWith([]);
    expect(input).toHaveProperty('value', '');
  });

  it('外部 error 表示中に違反ファイルを選ぶと拒否理由を優先表示し有効ファイル選択で外部 error に戻る', async () => {
    const user = userEvent.setup({ applyAccept: false });
    const maxBytes = mustParseMaxBytes(4);
    render(
      <FileInput
        testId="invoice.attachment"
        label="添付ファイル"
        accept=".pdf"
        maxBytes={maxBytes}
        error="添付ファイルは必須です"
      />,
    );

    const input = screen.getByLabelText('添付ファイル');
    expect(screen.getByRole('alert').textContent).toBe('添付ファイルは必須です');

    const overFile = new File(['12345'], 'huge.pdf', { type: 'application/pdf' });
    await user.upload(input, overFile);
    expect(screen.getByRole('alert').textContent).toContain('huge.pdf');

    const validFile = new File(['1234'], 'ok.pdf', { type: 'application/pdf' });
    await user.upload(input, validFile);
    expect(screen.getByRole('alert').textContent).toBe('添付ファイルは必須です');
  });

  it('明示的な id・外部 error・既存 aria-describedby・className を反映し空白 id や空白 error を安全に扱う', () => {
    const { rerender } = render(
      <FileInput
        testId="invoice.attachment"
        id="custom-file"
        label="添付ファイル"
        aria-describedby="file-hint"
        error="添付ファイルは必須です"
        className="extra"
      />,
    );

    const input = screen.getByLabelText('添付ファイル');
    const alert = screen.getByRole('alert');
    expect(input.getAttribute('id')).toBe('custom-file');
    expect(alert.textContent).toBe('添付ファイルは必須です');
    expect(alert.getAttribute('data-testid')).toBe('invoice.attachment.error');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toBe(`file-hint ${alert.id}`);
    expect(input.className).toContain('keel-field__input--error');
    expect(input.className).toContain('extra');

    rerender(
      <FileInput
        testId="invoice.attachment"
        id="bad id"
        label="添付ファイル"
        error="   "
        accept="   "
      />,
    );

    const fallbackInput = screen.getByLabelText('添付ファイル');
    expect(fallbackInput.id).not.toBe('bad id');
    expect(/\s/.test(fallbackInput.id)).toBe(false);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(fallbackInput.getAttribute('aria-invalid')).toBeNull();
  });

  it('生 number の maxBytes や type・value・defaultValue・children・data-testid を型で拒否する', () => {
    expectTypeOf<{
      readonly testId: 'invoice.attachment';
      readonly label: string;
      readonly maxBytes: MaxFileBytes;
      readonly error: ReactElement;
    }>().toExtend<FileInputProps<'invoice.attachment'>>();
    expectTypeOf<{
      readonly testId: 'invoice.attachment';
      readonly label: string;
      readonly maxBytes: number;
    }>().not.toExtend<FileInputProps<'invoice.attachment'>>();
    expectTypeOf<{
      readonly testId: 'invoice.attachment';
      readonly label: string;
      readonly type: 'text';
    }>().not.toExtend<FileInputProps<'invoice.attachment'>>();
    expectTypeOf<{
      readonly testId: 'invoice.attachment';
      readonly label: string;
      readonly value: string;
    }>().not.toExtend<FileInputProps<'invoice.attachment'>>();
    expectTypeOf<{
      readonly testId: 'invoice.attachment';
      readonly label: string;
      readonly defaultValue: string;
    }>().not.toExtend<FileInputProps<'invoice.attachment'>>();
    expectTypeOf<{
      readonly testId: 'invoice.attachment';
      readonly label: string;
      readonly children: string;
    }>().not.toExtend<FileInputProps<'invoice.attachment'>>();
    expectTypeOf<{
      readonly testId: 'invoice.attachment';
      readonly label: string;
      readonly 'data-testid': string;
    }>().not.toExtend<FileInputProps<'invoice.attachment'>>();
    expectTypeOf<{
      readonly testId: 'invoice.attachment';
      readonly label: string;
      readonly error: readonly string[];
    }>().not.toExtend<FileInputProps<'invoice.attachment'>>();
  });

  it('空セグメントや大文字始まりを含む testId を型で拒否する', () => {
    expectTypeOf<FileInputProps<'invoice..attachment'>['testId']>().toBeNever();
    expectTypeOf<FileInputProps<'invoice.attachment.'>['testId']>().toBeNever();
    expectTypeOf<FileInputProps<'invoice.Attachment'>['testId']>().toBeNever();
    expectTypeOf<FileInputProps<string>['testId']>().toBeNever();
  });

  it('FileInput の props は型引数の testId に対応する FileInputProps になる', () => {
    expectTypeOf(FileInput<'invoice.edit.attachment'>)
      .parameter(0)
      .toEqualTypeOf<FileInputProps<'invoice.edit.attachment'>>();
  });
});
