import { type ReactNode, useId } from 'react';
import type { SelectProps } from './select.type.js';

const isRenderableError = (error: ReactNode): boolean => {
  if (error === undefined || error === null || typeof error === 'boolean') {
    return false;
  }
  if (typeof error === 'string') {
    return error.trim().length > 0;
  }
  if (typeof error === 'object' && Symbol.iterator in error) {
    return Array.from(error).some(isRenderableError);
  }
  return true;
};

const resolveFieldId = (id: string | undefined, fallbackId: string): string =>
  id !== undefined && id.length > 0 && !/\s/.test(id) ? id : fallbackId;

export const Select = <T extends string, TValue extends string = string>({
  testId,
  label,
  options,
  error,
  id,
  className,
  onChange,
  onValueChange,
  ...rest
}: SelectProps<T, TValue>) => {
  const generatedId = useId();
  const selectId = resolveFieldId(id, generatedId);
  const hasError = isRenderableError(error);
  const errorId = `${selectId}-error`;
  const describedBy = hasError
    ? [rest['aria-describedby'], errorId].filter(Boolean).join(' ')
    : rest['aria-describedby'];
  const handleChange: SelectProps<T, TValue>['onChange'] = (event) => {
    onChange?.(event);
    const selected = options.find((option) => option.value === event.currentTarget.value);
    if (selected !== undefined) {
      onValueChange?.(selected.value);
    }
  };

  return (
    <div className="keel-field">
      <label className="keel-field__label" htmlFor={selectId}>
        {label}
      </label>
      <select
        {...rest}
        id={selectId}
        onChange={onChange === undefined && onValueChange === undefined ? undefined : handleChange}
        data-testid={testId}
        aria-invalid={hasError ? true : rest['aria-invalid']}
        aria-describedby={describedBy}
        className={`keel-field__input${hasError ? ' keel-field__input--error' : ''}${
          className ? ` ${className}` : ''
        }`}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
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
