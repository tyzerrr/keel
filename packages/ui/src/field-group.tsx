import { type ReactElement, useId } from 'react';
import type { FieldGroupProps } from './field-group.type.ts';
import { isRenderableFieldError } from './text-field.tsx';

export const FieldGroup = <T extends string>({
  testId,
  label,
  error,
  children,
}: FieldGroupProps<T>): ReactElement => {
  const generatedId = useId();
  const hasError = isRenderableFieldError(error);
  const errorId = `${generatedId}-error`;

  return (
    <fieldset
      data-testid={testId}
      aria-describedby={hasError ? errorId : undefined}
      className={`keel-field keel-field-group${hasError ? ' keel-field-group--error' : ''}`}
    >
      <legend className="keel-field__label keel-field-group__legend">{label}</legend>
      {children}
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
    </fieldset>
  );
};
