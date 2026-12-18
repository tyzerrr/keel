import { useEffect, useId } from 'react';
import { Button } from './button.js';
import type { ModalProps } from './modal.type.js';

export const Modal = ({ testId, open, title, onClose, children }: ModalProps) => {
  const titleId = useId();

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  return (
    <div
      className="keel-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      data-testid={testId}
    >
      <div className="keel-modal">
        <div className="keel-modal__header">
          <h2 id={titleId} className="keel-modal__title">
            {title}
          </h2>
          <Button testId={`${testId}.close-btn`} variant="secondary" onClick={onClose}>
            閉じる
          </Button>
        </div>
        {children}
      </div>
    </div>
  );
};
