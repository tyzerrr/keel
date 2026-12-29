import { type ReactElement, useId } from 'react';
import { isRenderableFieldError, resolveFieldId } from './text-field.tsx';
import type { TextAreaProps } from './text-area.type.ts';

export const TextArea = <T extends string>({
  testId,
  label,
  error,
  id,
  className,
  ...rest
}: TextAreaProps<T>): ReactElement => {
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
      <textarea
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
