import { type ReactElement, useEffect, useEffectEvent, useId, useRef } from 'react';
import type { ModalProps } from './modal.type.ts';

const FOCUSABLE_SELECTOR =
  'button:not(:disabled), [href], input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex]';

const OPEN_MODAL_SELECTOR = '[role="dialog"][aria-modal="true"]';

const isTopmostModal = (dialog: HTMLElement): boolean =>
  Array.from(document.querySelectorAll(OPEN_MODAL_SELECTOR)).at(-1) === dialog;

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

export const Modal = <T extends string>({
  testId,
  open,
  title,
  onClose,
  children,
}: ModalProps<T>): ReactElement | null => {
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
      const current = dialogRef.current;
      if (current === null || !isTopmostModal(current)) {
        return;
      }
      if (event.key === 'Escape' && !event.isComposing && !event.defaultPrevented) {
        event.preventDefault();
        handleClose();
        return;
      }
      if (event.key === 'Tab') {
        trapTabFocus(event, current);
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
          <button
            type="button"
            className="keel-btn keel-btn--secondary"
            data-testid={`${testId}.close-btn`}
            onClick={onClose}
          >
            閉じる
          </button>
        </div>
        {children}
      </div>
    </div>
  );
};
