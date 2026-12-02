import React, { useEffect, useId, useRef } from 'react';

const openModalStack: string[] = [];
let savedBodyOverflow: string | null = null;

function registerModal(id: string): void {
  if (openModalStack.length === 0 && typeof document !== 'undefined') {
    savedBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  if (!openModalStack.includes(id)) {
    openModalStack.push(id);
  }
}

function unregisterModal(id: string): void {
  const idx = openModalStack.lastIndexOf(id);
  if (idx !== -1) {
    openModalStack.splice(idx, 1);
  }
  if (openModalStack.length === 0 && typeof document !== 'undefined') {
    document.body.style.overflow = savedBodyOverflow ?? '';
    savedBodyOverflow = null;
  }
}

export interface ModalShellProps {
  isOpen: boolean;
  onClose: () => void;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  zLayer?: 'base' | 'nested';
  variant?: 'dialog' | 'sheet';
  backdropClassName?: string;
  panelClassName: string;
  closeDisabled?: boolean;
  children: React.ReactNode;
}

/**
 * モーダル／ボトムシート共通外殻（z-index 層管理・最前面のみ Esc 閉じ・背景スクロール固定）
 */
export const ModalShell: React.FC<ModalShellProps> = ({
  isOpen,
  onClose,
  ariaLabel,
  ariaLabelledBy,
  zLayer = 'base',
  variant = 'dialog',
  backdropClassName = 'bg-black/60 backdrop-blur-sm p-0 sm:p-4',
  panelClassName,
  closeDisabled = false,
  children,
}) => {
  const modalId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const closeDisabledRef = useRef(closeDisabled);
  closeDisabledRef.current = closeDisabled;

  useEffect(() => {
    if (!isOpen) return;

    registerModal(modalId);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (openModalStack[openModalStack.length - 1] !== modalId) return;
      if (closeDisabledRef.current) return;
      e.preventDefault();
      onCloseRef.current();
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      unregisterModal(modalId);
    };
  }, [isOpen, modalId]);

  if (!isOpen) return null;

  const zClass = zLayer === 'nested' ? 'z-[60]' : 'z-50';
  const alignClass = variant === 'sheet' ? 'items-end sm:items-center' : 'items-center';

  return (
    <div
      className={`fixed inset-0 ${zClass} flex ${alignClass} justify-center overflow-hidden sm:overflow-y-auto ${backdropClassName}`}
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
    >
      <div className={panelClassName}>{children}</div>
    </div>
  );
};
