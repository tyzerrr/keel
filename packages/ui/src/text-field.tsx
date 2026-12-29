import { type ReactElement, useId } from 'react';
import type { FieldErrorContent, TextFieldProps } from './text-field.type.ts';

export const resolveFieldId = (id: string | undefined, fallbackId: string): string =>
  id !== undefined && id.length > 0 && !/\s/.test(id) ? id : fallbackId;

export const isRenderableFieldError = (error: FieldErrorContent | undefined): boolean =>
  typeof error === 'string' ? error.trim().length > 0 : error !== undefined && error !== null;

export const TextField = <T extends string>({
  testId,
  label,
  error,
  id,
  className,
  ...rest
}: TextFieldProps<T>): ReactElement => {
  const generatedId = useId();
  const inputId = resolveFieldId(id, generatedId);
  const hasError = isRenderableFieldError(error);
  const errorId = `${inputId}-error`;
  const describedBy = hasError
    ? [rest['aria-describedby'], errorId].filter(Boolean).join(' ')
    : rest['aria-describedby'];

  return (
    <div className="keel-field">
      <label className="keel-field__label" htmlFor={inputId}>
        {label}
      </label>
      <input
        {...rest}
        id={inputId}
        data-testid={testId}
        aria-invalid={hasError ? true : rest['aria-invalid']}
        aria-describedby={describedBy}
        className={`keel-field__input${hasError ? ' keel-field__input--error' : ''}${
          className ? ` ${className}` : ''
        }`}
      />
      {hasError ? (
        <span
          id={errorId}
          role="alert"
          className="keel-field__error"
          data-testid={`${testId}.error`}
        >
          {error}
        </span>
      ) : null}
    </div>
  );
};
