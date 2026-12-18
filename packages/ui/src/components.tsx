import type { ReactNode } from 'react';

export interface KeelRouteStaticData<TRole extends string = string> {
  readonly featureId: string;
  readonly title: string;
  readonly allowedRoles: readonly TRole[];
  readonly seedScenario: string;
}

export interface TestIdProps {
  readonly testId: string;
}

export interface ButtonProps
  extends TestIdProps,
    Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'data-testid'> {
  readonly variant?: 'primary' | 'secondary' | 'danger';
  readonly children: ReactNode;
}

export function Button({
  testId,
  variant = 'primary',
  className,
  type = 'button',
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      {...rest}
      type={type}
      data-testid={testId}
      className={`keel-btn keel-btn--${variant}${className ? ` ${className}` : ''}`}
    >
      {children}
    </button>
  );
}

export interface TextFieldProps
  extends TestIdProps,
    Omit<React.InputHTMLAttributes<HTMLInputElement>, 'data-testid'> {
  readonly label: string;
  readonly error?: string;
}

export function TextField({ testId, label, error, id, className, ...rest }: TextFieldProps) {
  const inputId = id ?? testId;
  return (
    <div className="keel-field">
      <label className="keel-field__label" htmlFor={inputId}>
        {label}
      </label>
      <input
        {...rest}
        id={inputId}
        data-testid={testId}
        aria-invalid={error ? true : undefined}
        className={`keel-field__input${error ? ' keel-field__input--error' : ''}${
          className ? ` ${className}` : ''
        }`}
      />
      {error ? (
        <span className="keel-field__error" data-testid={`${testId}.error`}>
          {error}
        </span>
      ) : null}
    </div>
  );
}

export interface TextAreaProps
  extends TestIdProps,
    Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, 'data-testid'> {
  readonly label: string;
  readonly error?: string;
}

export function TextArea({ testId, label, error, id, className, ...rest }: TextAreaProps) {
  const inputId = id ?? testId;
  return (
    <div className="keel-field">
      <label className="keel-field__label" htmlFor={inputId}>
        {label}
      </label>
      <textarea
        {...rest}
        id={inputId}
        data-testid={testId}
        aria-invalid={error ? true : undefined}
        className={`keel-field__input${error ? ' keel-field__input--error' : ''}${
          className ? ` ${className}` : ''
        }`}
      />
      {error ? (
        <span className="keel-field__error" data-testid={`${testId}.error`}>
          {error}
        </span>
      ) : null}
    </div>
  );
}

export interface SelectOption {
  readonly value: string;
  readonly label: string;
}

export interface SelectProps
  extends TestIdProps,
    Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'data-testid'> {
  readonly label: string;
  readonly options: readonly SelectOption[];
  readonly error?: string;
}

export function Select({ testId, label, options, error, id, className, ...rest }: SelectProps) {
  const selectId = id ?? testId;
  return (
    <div className="keel-field">
      <label className="keel-field__label" htmlFor={selectId}>
        {label}
      </label>
      <select
        {...rest}
        id={selectId}
        data-testid={testId}
        aria-invalid={error ? true : undefined}
        className={`keel-field__input${error ? ' keel-field__input--error' : ''}${
          className ? ` ${className}` : ''
        }`}
      >
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
      {error ? (
        <span className="keel-field__error" data-testid={`${testId}.error`}>
          {error}
        </span>
      ) : null}
    </div>
  );
}

export interface ModalProps extends TestIdProps {
  readonly open: boolean;
  readonly title: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

export function Modal({ testId, open, title, onClose, children }: ModalProps) {
  if (!open) {
    return null;
  }
  return (
    <div className="keel-modal-backdrop" role="dialog" aria-modal="true" data-testid={testId}>
      <div className="keel-modal">
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: 12,
          }}
        >
          <h2 style={{ margin: 0, fontSize: 16 }}>{title}</h2>
          <Button testId={`${testId}.close-btn`} variant="secondary" onClick={onClose}>
            閉じる
          </Button>
        </div>
        {children}
      </div>
    </div>
  );
}

export interface TableColumn<T> {
  readonly key: string;
  readonly header: string;
  readonly render: (row: T) => ReactNode;
}

export interface TableProps<T> extends TestIdProps {
  readonly columns: readonly TableColumn<T>[];
  readonly data: readonly T[];
  readonly rowKey: (row: T) => string;
  readonly page: number;
  readonly limit: number;
  readonly total: number;
  readonly onPageChange: (page: number) => void;
  readonly emptyMessage?: string;
}

export function Table<T>({
  testId,
  columns,
  data,
  rowKey,
  page,
  limit,
  total,
  onPageChange,
  emptyMessage = 'データがありません',
}: TableProps<T>) {
  const totalPages = total === 0 ? 1 : Math.ceil(total / limit);
  return (
    <div className="keel-table-wrap" data-testid={testId}>
      <table className="keel-table">
        <thead>
          <tr>
            {columns.map((col) => (
              <th key={col.key}>{col.header}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.length === 0 ? (
            <tr>
              <td colSpan={columns.length} style={{ textAlign: 'center', color: '#64748b' }}>
                {emptyMessage}
              </td>
            </tr>
          ) : (
            data.map((row) => (
              <tr key={rowKey(row)} data-testid={`${testId}.row`}>
                {columns.map((col) => (
                  <td key={col.key}>{col.render(row)}</td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
      <div className="keel-pagination">
        <span data-testid={`${testId}.summary`}>
          全 {total} 件（{page} / {totalPages} ページ）
        </span>
        <div style={{ display: 'flex', gap: 8 }}>
          <Button
            testId={`${testId}.prev-page`}
            variant="secondary"
            disabled={page <= 1}
            onClick={() => onPageChange(page - 1)}
          >
            前へ
          </Button>
          <Button
            testId={`${testId}.next-page`}
            variant="secondary"
            disabled={page >= totalPages}
            onClick={() => onPageChange(page + 1)}
          >
            次へ
          </Button>
        </div>
      </div>
    </div>
  );
}

const jstDateFormatter = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const jstDateTimeFormatter = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

export interface DateTimeProps extends TestIdProps {
  readonly value: string | Date | null | undefined;
  readonly format?: 'date' | 'datetime';
  readonly fallback?: string;
}

export function DateTime({ testId, value, format = 'datetime', fallback = '-' }: DateTimeProps) {
  if (!value) {
    return <span data-testid={testId}>{fallback}</span>;
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return <span data-testid={testId}>{fallback}</span>;
  }
  const formatted =
    format === 'date' ? jstDateFormatter.format(date) : jstDateTimeFormatter.format(date);
  return (
    <time dateTime={date.toISOString()} data-testid={testId}>
      {formatted}
    </time>
  );
}
