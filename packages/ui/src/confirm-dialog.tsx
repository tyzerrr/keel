import type { ReactElement } from 'react';
import type { ConfirmDialogProps } from './confirm-dialog.type.ts';
import { Modal } from './modal.tsx';

export const ConfirmDialog = <T extends string>({
  testId,
  open,
  title,
  description,
  confirmLabel = '確認',
  cancelLabel = 'キャンセル',
  confirmVariant = 'primary',
  loading = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps<T>): ReactElement => {
  const handleCancel = () => {
    if (!loading) {
      onCancel();
    }
  };

  const handleConfirm = () => {
    if (!loading) {
      onConfirm();
    }
  };

  return (
    <Modal<T> testId={testId} open={open} title={title} onClose={handleCancel}>
      <div className="keel-confirm-dialog__body" data-testid={`${testId}.description`}>
        {description}
      </div>
      <div className="keel-confirm-dialog__actions">
        <button
          type="button"
          className="keel-btn keel-btn--secondary"
          disabled={loading}
          data-testid={`${testId}.cancel-btn`}
          onClick={handleCancel}
        >
          {cancelLabel}
        </button>
        <button
          type="button"
          className={`keel-btn keel-btn--${confirmVariant}`}
          disabled={loading}
          aria-busy={loading ? true : undefined}
          data-testid={`${testId}.confirm-btn`}
          onClick={handleConfirm}
        >
          {confirmLabel}
        </button>
      </div>
    </Modal>
  );
};
