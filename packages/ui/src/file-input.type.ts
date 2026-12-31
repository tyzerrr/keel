import type { ComponentProps } from 'react';
import { z } from 'zod';
import type { TestIdProps } from './test-id.type.ts';
import type { FieldErrorContent, FieldLabel } from './text-field.type.ts';

const INVALID_MAX_FILE_BYTES =
  '最大ファイルサイズは 1 以上の安全な整数（バイト）で指定してください';

export const MaxFileBytesSchema = z
  .number({ invalid_type_error: INVALID_MAX_FILE_BYTES })
  .int(INVALID_MAX_FILE_BYTES)
  .min(1, INVALID_MAX_FILE_BYTES)
  .max(Number.MAX_SAFE_INTEGER, INVALID_MAX_FILE_BYTES)
  .brand<'MaxFileBytes'>();

export type MaxFileBytes = z.infer<typeof MaxFileBytesSchema>;

export const MaxFileBytesErrorMessageSchema = z.string().brand<'MaxFileBytesErrorMessage'>();

export type MaxFileBytesErrorMessage = z.infer<typeof MaxFileBytesErrorMessageSchema>;

export type InvalidMaxFileBytesError = {
  readonly kind: 'InvalidMaxFileBytes';
  readonly message: MaxFileBytesErrorMessage;
};

export type FileInputLabel = FieldLabel;

export type FileInputErrorContent = FieldErrorContent;

export type FileInputRejection =
  | {
      readonly kind: 'InvalidFileType';
      readonly file: File;
    }
  | {
      readonly kind: 'FileTooLarge';
      readonly file: File;
      readonly maxBytes: MaxFileBytes;
    }
  | {
      readonly kind: 'TooManyFiles';
      readonly file: File;
    };

export type FileInputProps<T extends string> = TestIdProps<T> &
  Omit<
    ComponentProps<'input'>,
    'type' | 'children' | 'value' | 'defaultValue' | 'onChange' | 'aria-invalid'
  > & {
    readonly type?: never;
    readonly children?: never;
    readonly value?: never;
    readonly defaultValue?: never;
    readonly 'aria-invalid'?: never;
    readonly label: FileInputLabel;
    readonly maxBytes?: MaxFileBytes;
    readonly onChange?: (files: readonly File[]) => void;
    readonly onReject?: (rejections: readonly FileInputRejection[]) => void;
    readonly error?: FileInputErrorContent;
  };
