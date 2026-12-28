import { type ReactElement, useId } from 'react';
import type { RadioGroupProps } from './radio-group.type.ts';
import { isRenderableFieldError, resolveFieldId } from './text-field.tsx';

export const RadioGroup = <T extends string, TValue extends string = string>({
  testId,
  label,
  options,
  value,
  defaultValue,
  error,
  id,
  name,
  form,
  disabled,
  required,
  className,
  onChange,
  onValueChange,
  ...rest
}: RadioGroupProps<T, TValue>): ReactElement => {
  const generatedId = useId();
  const groupId = resolveFieldId(id, generatedId);
  const legendId = `${groupId}-legend`;
  const radioName = name !== undefined && name.length > 0 ? name : `${groupId}-radio`;
  const hasError = isRenderableFieldError(error);
  const errorId = `${groupId}-error`;
  const describedBy = hasError
    ? [rest['aria-describedby'], errorId].filter(Boolean).join(' ')
    : rest['aria-describedby'];
  const isControlled = value !== undefined;
  const hasChangeHandler = onChange !== undefined || onValueChange !== undefined;

  const handleChange: RadioGroupProps<T, TValue>['onChange'] = (event) => {
    onChange?.(event);
    const selected = options.find((option) => option.value === event.currentTarget.value);
    if (selected !== undefined) {
      onValueChange?.(selected.value);
    }
  };

  return (
    <fieldset
      {...rest}
      id={groupId}
      form={form}
      role="radiogroup"
      disabled={disabled}
      data-testid={testId}
      aria-labelledby={legendId}
      aria-invalid={hasError ? true : rest['aria-invalid']}
      aria-describedby={describedBy}
      aria-required={required ? true : rest['aria-required']}
      className={`keel-field keel-radio-group${hasError ? ' keel-radio-group--error' : ''}${
        className ? ` ${className}` : ''
      }`}
    >
      <legend id={legendId} className="keel-field__label keel-radio-group__legend">
        {label}
      </legend>
      <div className="keel-radio-group__options">
        {options.map((option, index) => {
          const optionId = `${groupId}-option-${index}`;
          return (
            <div key={option.value} className="keel-radio-group__option">
              <input
                type="radio"
                id={optionId}
                name={radioName}
                form={form}
                value={option.value}
                checked={isControlled ? value === option.value : undefined}
                defaultChecked={isControlled ? undefined : defaultValue === option.value}
                disabled={disabled || option.disabled}
                required={required}
                onChange={hasChangeHandler ? handleChange : undefined}
                data-testid={`${testId}.option.${option.value}`}
                className="keel-radio-group__input"
              />
              <label className="keel-radio-group__label" htmlFor={optionId}>
                {option.label}
              </label>
            </div>
          );
        })}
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
    </fieldset>
  );
};
