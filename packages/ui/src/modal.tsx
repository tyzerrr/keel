import { useEffect, useEffectEvent, useId, useRef } from 'react';
import { Button } from './button.js';
import type { ModalProps } from './modal.type.js';

const FOCUSABLE_SELECTOR =
  'button:not(:disabled), [href], input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex]';

const findFocusableElements = (container: HTMLElement): readonly HTMLElement[] =>
  Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).flatMap((element) =>
    element instanceof HTMLElement &&
    element.tabIndex >= 0 &&
    element.closest('[hidden], [inert]') === null
      ? [element]
      : [],
  );

const trapTabFocus = (event: KeyboardEvent, dialog: HTMLElement) => {
  const focusables = findFocusableElements(dialog);
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement;
  const outside = active === dialog || !dialog.contains(active);
  if (first === undefined || last === undefined) {
    event.preventDefault();
    dialog.focus();
    return;
  }
  if (event.shiftKey && (active === first || outside)) {
    event.preventDefault();
    last.focus();
    return;
  }
  if (!event.shiftKey && (active === last || outside)) {
    event.preventDefault();
    first.focus();
  }
};

export const Modal = ({ testId, open, title, onClose, children }: ModalProps) => {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const handleClose = useEffectEvent(() => {
    onClose();
  });

  useEffect(() => {
    if (!open) {
      return;
    }
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    if (dialog !== null) {
      (findFocusableElements(dialog)[0] ?? dialog).focus();
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing && !event.defaultPrevented) {
        event.preventDefault();
        handleClose();
        return;
      }
      if (event.key === 'Tab' && dialogRef.current !== null) {
        trapTabFocus(event, dialogRef.current);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      previousFocus?.focus();
    };
  }, [open]);

  if (!open) {
    return null;
  }

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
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
