import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  fromZodError,
  newAbortedError,
  newAlreadyExistsError,
  newFailedPreconditionError,
  newInternalError,
  newInvalidArgumentError,
  newNotFoundError,
  newPermissionDeniedError,
  newUnauthenticatedError,
  newUnavailableError,
} from './errors.js';

describe('ドメインエラーの生成', () => {
  it('newInvalidArgumentError は指定したメッセージと項目エラーを持つ', () => {
    const error = newInvalidArgumentError('入力が不正です', [
      { field: 'name', message: '名前を入力してください' },
    ]);

    expect(error).toEqual({
      kind: 'InvalidArgument',
      message: '入力が不正です',
      fieldErrors: [{ field: 'name', message: '名前を入力してください' }],
    });
  });

  it('newInvalidArgumentError は項目エラーを省略すると空配列になる', () => {
    const error = newInvalidArgumentError('入力が不正です');

    expect(error.fieldErrors).toEqual([]);
  });

  it('newFailedPreconditionError は指定したメッセージを持つ', () => {
    expect(newFailedPreconditionError('締め済みの請求書は編集できません')).toEqual({
      kind: 'FailedPrecondition',
      message: '締め済みの請求書は編集できません',
    });
  });

  it('newUnauthenticatedError はメッセージ省略時に既定の文言を使う', () => {
    expect(newUnauthenticatedError()).toEqual({
      kind: 'Unauthenticated',
      message: 'ログインしてください',
    });
  });

  it('newPermissionDeniedError はメッセージ省略時に既定の文言を使う', () => {
    expect(newPermissionDeniedError()).toEqual({
      kind: 'PermissionDenied',
      message: 'この操作を行う権限がありません',
    });
  });

  it('newNotFoundError はメッセージ省略時に既定の文言を使う', () => {
    expect(newNotFoundError()).toEqual({
      kind: 'NotFound',
      message: '対象データが見つかりません',
    });
  });

  it('newAlreadyExistsError はメッセージ省略時に既定の文言を使う', () => {
    expect(newAlreadyExistsError()).toEqual({
      kind: 'AlreadyExists',
      message: '既に登録されています',
    });
  });

  it('newAbortedError はメッセージ省略時に既定の文言を使う', () => {
    expect(newAbortedError()).toEqual({
      kind: 'Aborted',
      message:
        '他のユーザーによって更新されています。画面を再読み込みして再度お試しください',
    });
  });

  it('newInternalError は原因の例外をそのまま保持する', () => {
    const cause = new Error('connection refused');

    expect(newInternalError(cause)).toEqual({
      kind: 'Internal',
      cause,
    });
  });

  it('newUnavailableError はメッセージ省略時に既定の文言を使う', () => {
    expect(newUnavailableError()).toEqual({
      kind: 'Unavailable',
      message: '一時的に利用できません。しばらくしてから再度お試しください',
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
