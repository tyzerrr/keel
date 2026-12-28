import { err, ok, type Result } from 'neverthrow';
import { type ChangeEvent, type ReactElement, useId, useState } from 'react';
import {
  type FileInputProps,
  type FileInputRejection,
  type InvalidMaxFileBytesError,
  type MaxFileBytes,
  MaxFileBytesErrorMessageSchema,
  MaxFileBytesSchema,
} from './file-input.type.ts';
import { isRenderableFieldError, resolveFieldId } from './text-field.tsx';

const INVALID_MAX_FILE_BYTES =
  '最大ファイルサイズは 1 以上の安全な整数（バイト）で指定してください';

const newInvalidMaxFileBytesError = (message: string): InvalidMaxFileBytesError => ({
  kind: 'InvalidMaxFileBytes',
  message: MaxFileBytesErrorMessageSchema.parse(message),
});

export const parseMaxFileBytes = (
  value: unknown,
): Result<MaxFileBytes, InvalidMaxFileBytesError> => {
  const parsed = MaxFileBytesSchema.safeParse(value);
  if (!parsed.success) {
    return err(
      newInvalidMaxFileBytesError(parsed.error.issues[0]?.message ?? INVALID_MAX_FILE_BYTES),
    );
  }
  return ok(parsed.data);
};

const splitAcceptTokens = (accept: string | undefined): readonly string[] =>
  accept === undefined
    ? []
    : accept
        .split(',')
        .map((token) => token.trim().toLowerCase())
        .filter((token) => token.length > 0);

const matchesAcceptToken = (file: File, token: string): boolean => {
  if (token === '*/*') {
    return true;
  }
  if (token.startsWith('.')) {
    return file.name.toLowerCase().endsWith(token);
  }
  const mime = file.type.split(';')[0]?.trim().toLowerCase() ?? '';
  if (mime.length === 0) {
    return false;
  }
  if (token.endsWith('/*')) {
    return mime.startsWith(token.slice(0, -1));
  }
  return mime === token;
};

const validateSelectedFiles = (
  files: readonly File[],
  constraints: {
    readonly accept: string | undefined;
    readonly maxBytes: MaxFileBytes | undefined;
    readonly multiple: boolean;
  },
): readonly FileInputRejection[] => {
  const acceptTokens = splitAcceptTokens(constraints.accept);
  const excessRejections: readonly FileInputRejection[] =
    !constraints.multiple && files.length > 1
      ? files.slice(1).map((file) => ({ kind: 'TooManyFiles', file }))
      : [];
  const constraintRejections = files.flatMap((file): readonly FileInputRejection[] => {
    const typeRejection: readonly FileInputRejection[] =
      acceptTokens.length > 0 && !acceptTokens.some((token) => matchesAcceptToken(file, token))
        ? [{ kind: 'InvalidFileType', file }]
        : [];
    const sizeRejection: readonly FileInputRejection[] =
      constraints.maxBytes !== undefined && !(file.size <= constraints.maxBytes)
        ? [{ kind: 'FileTooLarge', file, maxBytes: constraints.maxBytes }]
        : [];
    return [...typeRejection, ...sizeRejection];
  });
  return [...excessRejections, ...constraintRejections];
};

const describeRejection = (rejection: FileInputRejection): string => {
  switch (rejection.kind) {
    case 'InvalidFileType':
      return `選択できないファイル形式です（${rejection.file.name}）`;
    case 'FileTooLarge':
      return `${rejection.file.name} はサイズ上限（${rejection.maxBytes} バイト）を超えています`;
    case 'TooManyFiles':
      return '選択できるファイルは 1 件までです';
  }
};

const formatRejections = (rejections: readonly FileInputRejection[]): string =>
  [...new Set(rejections.map(describeRejection))].join(' / ');

export const FileInput = <T extends string>({
  testId,
  label,
  accept,
  maxBytes,
  multiple,
  error,
  id,
  className,
  onChange,
  onReject,
  ...rest
}: FileInputProps<T>): ReactElement => {
  const generatedId = useId();
  const inputId = resolveFieldId(id, generatedId);
  const [validationError, setValidationError] = useState<string | undefined>(undefined);
  const effectiveError = validationError ?? error;
  const hasError = isRenderableFieldError(effectiveError);
  const errorId = `${inputId}-error`;
  const describedBy = hasError
    ? [rest['aria-describedby'], errorId].filter(Boolean).join(' ')
    : rest['aria-describedby'];

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const selectedFiles = Array.from(event.currentTarget.files ?? []);
    if (selectedFiles.length === 0) {
      setValidationError(undefined);
      onChange?.([]);
      return;
    }
    const rejections = validateSelectedFiles(selectedFiles, {
      accept,
      maxBytes,
      multiple: multiple === true,
    });
    if (rejections.length > 0) {
      event.currentTarget.value = '';
      setValidationError(formatRejections(rejections));
      onChange?.([]);
      onReject?.(rejections);
      return;
    }
    setValidationError(undefined);
    onChange?.(selectedFiles);
  };

  return (
    <div className="keel-field keel-file-input">
      <label className="keel-field__label" htmlFor={inputId}>
        {label}
      </label>
      <input
        {...rest}
        type="file"
        id={inputId}
        accept={accept}
        multiple={multiple}
        onChange={handleChange}
        data-testid={testId}
        aria-invalid={hasError ? true : rest['aria-invalid']}
        aria-describedby={describedBy}
        className={`keel-field__input keel-file-input__input${
          hasError ? ' keel-field__input--error' : ''
        }${className ? ` ${className}` : ''}`}
      />
      {hasError ? (
        <span
          id={errorId}
          role="alert"
          className="keel-field__error"
          data-testid={`${testId}.error`}
        >
          {effectiveError}
        </span>
      ) : null}
    </div>
  );
};
