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

interface SheetContextValue {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  titleId: string;
  descId: string;
}

const SheetContext = createContext<SheetContextValue | null>(null);

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Sheet({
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
    <SheetContext.Provider value={value}>
      {children}
    </SheetContext.Provider>
  );
}

export function SheetContent({
  children,
  side = "right",
  hideClose = false,
  className,
  testId,
}: {
  children: ReactNode;
  side?: "left" | "right";
  hideClose?: boolean;
  className?: string;
  testId?: string;
}) {
  const ctx = useContext(SheetContext);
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
    const timer = window.setTimeout(() => setMounted(false), 230);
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
        if (focusables.length === 0) {
          event.preventDefault();
          return;
        }
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        if (event.shiftKey && (document.activeElement === first || document.activeElement === node)) {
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
        data-side={side}
        data-state={dataState}
        data-testid={testId}
        onAnimationEnd={(event) => {
          if (event.target === event.currentTarget && !open) {
            setMounted(false);
          }
        }}
        className={cn(
          "aa-sheet fixed inset-y-0 z-50 flex w-full flex-col border-border-subtle bg-surface text-text-primary shadow-xl focus:outline-none",
          side === "left"
            ? "left-0 max-w-64 border-r"
            : "right-0 max-w-[480px] border-l",
          className,
        )}
      >
        {children}
        {hideClose ? null : (
          <button
            type="button"
            aria-label="Close panel"
            onClick={() => ctx.onOpenChange(false)}
            className="aa-press aa-press-icon absolute top-3.5 right-3.5 inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-text-secondary hover:bg-muted hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </div>
    </>,
    document.body,
  );
}

export function SheetTitle({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const ctx = useContext(SheetContext);
  return (
    <h2
      id={ctx?.titleId}
      className={cn("text-sm font-semibold text-text-primary", className)}
    >
      {children}
    </h2>
  );
}

export function SheetDescription({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const ctx = useContext(SheetContext);
  return (
    <p
      id={ctx?.descId}
      className={cn("text-xs text-text-secondary", className)}
    >
      {children}
    </p>
  );
}
