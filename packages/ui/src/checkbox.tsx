import { type ReactElement, useId } from 'react';
import type { CheckboxProps } from './checkbox.type.ts';
import { isRenderableFieldError, resolveFieldId } from './text-field.tsx';

export const Checkbox = <T extends string>({
  testId,
  label,
  error,
  id,
  className,
  onChange,
  onCheckedChange,
  ...rest
}: CheckboxProps<T>): ReactElement => {
  const generatedId = useId();
  const inputId = resolveFieldId(id, generatedId);
  const hasError = isRenderableFieldError(error);
  const errorId = `${inputId}-error`;
  const describedBy = hasError
    ? [rest['aria-describedby'], errorId].filter(Boolean).join(' ')
    : rest['aria-describedby'];
  const handleChange: CheckboxProps<T>['onChange'] = (event) => {
    onChange?.(event);
    onCheckedChange?.({ checked: event.currentTarget.checked });
  };

  return (
    <div className="keel-field keel-checkbox">
      <div className="keel-checkbox__control">
        <input
          {...rest}
          type="checkbox"
          id={inputId}
          onChange={
            onChange === undefined && onCheckedChange === undefined ? undefined : handleChange
          }
          data-testid={testId}
          aria-invalid={hasError ? true : rest['aria-invalid']}
          aria-describedby={describedBy}
          className={`keel-checkbox__input${hasError ? ' keel-checkbox__input--error' : ''}${
            className ? ` ${className}` : ''
          }`}
        />
        <label className="keel-checkbox__label" htmlFor={inputId}>
          {label}
        </label>
      </div>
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
