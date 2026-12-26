"use client";

import { X } from "lucide-react";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/fintech-api";

interface DialogContextValue {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  titleId: string;
  descId: string;
}

const DialogContext = createContext<DialogContextValue | null>(null);

export function Dialog({
  open,
  onOpenChange,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  const titleId = useId();
  const descId = useId();
  const value = useMemo(
    () => ({ open, onOpenChange, titleId, descId }),
    [open, onOpenChange, titleId, descId],
  );

  return (
    <DialogContext.Provider value={value}>
      {children}
    </DialogContext.Provider>
  );
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function DialogContent({
  children,
  className,
  hideClose = false,
  testId,
}: {
  children: ReactNode;
  className?: string;
  hideClose?: boolean;
  testId?: string;
}) {
  const ctx = useContext(DialogContext);
  const contentRef = useRef<HTMLDivElement>(null);
  const open = Boolean(ctx?.open);
  const [mounted, setMounted] = useState(open);
  const onOpenChangeRef = useRef(ctx?.onOpenChange);

  if (open && !mounted) {
    setMounted(true);
  }

  useEffect(() => {
    onOpenChangeRef.current = ctx?.onOpenChange;
  }, [ctx?.onOpenChange]);

  useEffect(() => {
    if (open || !mounted) return;
    const timer = window.setTimeout(() => setMounted(false), 200);
    return () => window.clearTimeout(timer);
  }, [open, mounted]);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const node = contentRef.current;
    const firstFocusable = node?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
    if (firstFocusable) {
      firstFocusable.focus();
    } else {
      node?.focus();
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onOpenChangeRef.current?.(false);
        return;
      }
      if (event.key === "Tab" && node) {
        const focusables = Array.from(
          node.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        );
        if (focusables.length === 0) return;
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      previous?.focus?.();
    };
  }, [open]);

  if (!mounted || !ctx || typeof document === "undefined") {
    return null;
  }

  const dataState = open ? "open" : "closed";

  return createPortal(
    <>
      <div
        data-state={dataState}
        className="aa-overlay fixed inset-0 z-50 bg-overlay-backdrop"
        aria-hidden="true"
        onClick={() => ctx.onOpenChange(false)}
      />
      <div
        ref={contentRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={ctx.titleId}
        aria-describedby={ctx.descId}
        data-state={dataState}
        data-testid={testId}
        onAnimationEnd={(event) => {
          if (event.target === event.currentTarget && !open) {
            setMounted(false);
          }
        }}
        className={cn(
          "aa-dialog fixed top-1/2 left-1/2 z-50 max-h-[90dvh] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto",
          "rounded-xl border border-border-subtle bg-elevated p-5 text-text-primary shadow-lg focus:outline-none",
          className,
        )}
      >
        {children}
        {hideClose ? null : (
          <button
            type="button"
            aria-label="Close dialog"
            onClick={() => ctx.onOpenChange(false)}
            className="aa-press aa-press-icon absolute top-3.5 right-3.5 inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-text-secondary hover:bg-muted hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </div>
    </>,
    document.body,
  );
}

export function DialogTitle({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const ctx = useContext(DialogContext);
  return (
    <h2
      id={ctx?.titleId}
      className={cn("text-sm font-semibold text-text-primary", className)}
    >
      {children}
    </h2>
  );
}

export function DialogDescription({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const ctx = useContext(DialogContext);
  return (
    <p
      id={ctx?.descId}
      className={cn("text-xs text-text-secondary", className)}
    >
      {children}
    </p>
  );
}
