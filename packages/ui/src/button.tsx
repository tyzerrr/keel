import type { ButtonProps } from './button.type.js';

export const Button = ({
  testId,
  variant = 'primary',
  loading = false,
  disabled = false,
  className,
  type = 'button',
  children,
  ...rest
}: ButtonProps) => (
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
