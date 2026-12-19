"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { cn } from "@/lib/cn";
import { useFocusTrap } from "@/lib/useFocusTrap";
import { modalStack } from "@/lib/modal-stack";
import { usePortalFontClasses } from "@/components/portal/PortalContext";

type ModalSize = "sm" | "md" | "lg";

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  size?: ModalSize;
  closeOnBackdrop?: boolean;
  children: ReactNode;
  footer?: ReactNode;
  /** Clases extra del cuerpo con scroll (por ejemplo `scroll-wide` para una barra más ancha). */
  bodyClassName?: string;
}

const SIZE_CLASSES: Record<ModalSize, string> = {
  sm: "max-w-sm",
  md: "max-w-lg",
  lg: "max-w-2xl",
};

export function Modal({
  open,
  onClose,
  title,
  description,
  size = "md",
  closeOnBackdrop = true,
  children,
  footer,
  bodyClassName,
}: ModalProps) {
  const portalFonts = usePortalFontClasses();
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descriptionId = useId();

  useFocusTrap(panelRef, open);

  // onClose en ref: un callback nuevo en cada render no re-registra el modal en la pila.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  // Pila global: solo el modal de arriba responde a Escape; el body queda bloqueado mientras haya alguno abierto.
  const stackId = useId();
  useEffect(() => {
    if (!open) return;
    modalStack.push(stackId);
    document.body.style.overflow = "hidden";

    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.key === "Escape" && modalStack.isTop(stackId)) {
        onCloseRef.current();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      modalStack.remove(stackId);
      if (modalStack.size() === 0) document.body.style.overflow = "";
    };
  }, [open, stackId]);

  if (typeof document === "undefined") return null;
  if (!open) return null;

  return createPortal(
    <div
      data-portal={portalFonts !== null ? "gambeta" : undefined}
      className={cn(
        "fixed inset-0 z-[100] bg-gray-900/60 backdrop-blur-sm fade-in flex items-end sm:items-center justify-center p-0 sm:p-4",
        portalFonts,
      )}
      onClick={closeOnBackdrop ? onClose : undefined}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description !== undefined ? descriptionId : undefined}
        className={cn(
          "neumorphic rounded-t-[2rem] p-4 sm:p-6 sm:rounded-3xl w-full relative flex flex-col",
          "max-h-[calc(100dvh-1rem)] sm:max-h-[90dvh]",
          "animate-pop-in",
          SIZE_CLASSES[size]
        )}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex justify-between items-start mb-4 shrink-0">
          <div>
            <h2
              id={titleId}
              className="font-black text-xl font-headline text-gray-800"
            >
              {title}
            </h2>
            {description !== undefined && (
              <p
                id={descriptionId}
                className="text-sm text-gray-500 mt-1"
              >
                {description}
              </p>
            )}
          </div>
          <button
            type="button"
            aria-label="Cerrar"
            onClick={onClose}
            className="ml-4 flex-shrink-0 rounded-full w-11 h-11 sm:w-10 sm:h-10 flex items-center justify-center text-gray-500 hover:text-gray-600 neumorphic neumorphic-hover transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-orange/60"
          >
            <X size={20} />
          </button>
        </div>

        <div data-modal-body className={cn("overflow-y-auto min-h-0 flex-1", bodyClassName)}>{children}</div>

        {footer !== undefined && (
          <div className="border-t border-gray-200/50 mt-6 pt-6 flex justify-end gap-3 shrink-0">
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
