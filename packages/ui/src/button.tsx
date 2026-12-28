import type { ReactElement } from 'react';
import type { ButtonProps } from './button.type.ts';

export const Button = <T extends string>({
  testId,
  variant = 'primary',
  loading = false,
  disabled = false,
  className,
  type = 'button',
  children,
  ...rest
}: ButtonProps<T>): ReactElement => (
  <button
    {...rest}
    type={type}
    disabled={disabled || loading}
    aria-busy={loading ? true : rest['aria-busy']}
    data-testid={testId}
    className={`keel-btn keel-btn--${variant}${className ? ` ${className}` : ''}`}
  >
    {children}
  </button>
);
