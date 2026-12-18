import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  abortedError,
  alreadyExistsError,
  failedPreconditionError,
  fromZodError,
  internalError,
  invalidArgumentError,
  notFoundError,
  permissionDeniedError,
  unauthenticatedError,
} from './errors.js';

describe('ドメインエラーの生成', () => {
  it('invalidArgumentError は指定したメッセージと項目エラーを持つ', () => {
    const error = invalidArgumentError('入力が不正です', [
      { field: 'name', message: '名前を入力してください' },
    ]);

    expect(error).toEqual({
      kind: 'InvalidArgument',
      message: '入力が不正です',
      fieldErrors: [{ field: 'name', message: '名前を入力してください' }],
    });
  });

  it('invalidArgumentError は項目エラーを省略すると空配列になる', () => {
    const error = invalidArgumentError('入力が不正です');

    expect(error.fieldErrors).toEqual([]);
  });

  it('failedPreconditionError は指定したメッセージを持つ', () => {
    expect(failedPreconditionError('締め済みの請求書は編集できません')).toEqual({
      kind: 'FailedPrecondition',
      message: '締め済みの請求書は編集できません',
    });
  });

  it('unauthenticatedError はメッセージ省略時に既定の文言を使う', () => {
    expect(unauthenticatedError()).toEqual({
      kind: 'Unauthenticated',
      message: 'ログインしてください',
    });
  });

  it('permissionDeniedError はメッセージ省略時に既定の文言を使う', () => {
    expect(permissionDeniedError()).toEqual({
      kind: 'PermissionDenied',
      message: 'この操作を行う権限がありません',
    });
  });

  it('notFoundError はメッセージ省略時に既定の文言を使う', () => {
    expect(notFoundError()).toEqual({
      kind: 'NotFound',
      message: '対象データが見つかりません',
    });
  });

  it('alreadyExistsError はメッセージ省略時に既定の文言を使う', () => {
    expect(alreadyExistsError()).toEqual({
      kind: 'AlreadyExists',
      message: '既に登録されています',
    });
  });

  it('abortedError はメッセージ省略時に既定の文言を使う', () => {
    expect(abortedError()).toEqual({
      kind: 'Aborted',
      message:
        '他のユーザーによって更新されています。画面を再読み込みして再度お試しください',
    });
  });

  it('internalError は原因の例外をそのまま保持する', () => {
    const cause = new Error('connection refused');

    expect(internalError(cause)).toEqual({
      kind: 'Internal',
      cause,
    });
  });
});

describe('fromZodError', () => {
  const parseFailure = (schema: z.ZodTypeAny, input: unknown): z.ZodError => {
    const parsed = schema.safeParse(input);
    if (parsed.success) {
      throw new Error('前提条件: この入力は検証に失敗するはず');
    }
    return parsed.error;
  };

  it('InvalidArgument に変換し、ネストした項目のパスをドット区切りで fieldErrors に入れる', () => {
    const schema = z.object({
      address: z.object({ zip: z.string().min(1, '郵便番号を入力してください') }),
    });

    const error = fromZodError(parseFailure(schema, { address: { zip: '' } }));

    expect(error).toEqual({
      kind: 'InvalidArgument',
      message: '入力内容を確認してください',
      fieldErrors: [{ field: 'address.zip', message: '郵便番号を入力してください' }],
    });
  });
});
