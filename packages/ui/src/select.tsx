import { useId } from 'react';
import type { SelectProps } from './select.type.js';

export const Select = <TValue extends string = string>({
  testId,
  label,
  options,
  error,
  id,
  className,
  ...rest
}: SelectProps<TValue>) => {
  const generatedId = useId();
  const selectId = id ?? generatedId;
  const hasError = error !== undefined && error !== null && error !== false && error !== '';
  const errorId = `${selectId}-error`;
  const describedBy = hasError
    ? [rest['aria-describedby'], errorId].filter(Boolean).join(' ')
    : rest['aria-describedby'];

  return (
    <div className="keel-field">
      <label className="keel-field__label" htmlFor={selectId}>
        {label}
      </label>
      <select
        {...rest}
        id={selectId}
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
