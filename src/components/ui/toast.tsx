"use client";

import { AlertCircle, CheckCircle2, Info, RotateCcw, X } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { cn } from "@/lib/fintech-api";

export type ToastVariant = "success" | "error" | "info";

export interface ToastUndoAction {
  label?: string;
  onUndo: () => void | Promise<void>;
}

export interface ToastInput {
  title: string;
  description?: string;
  variant?: ToastVariant;
  undo?: ToastUndoAction;
  durationMs?: number;
}

interface ToastRecord extends ToastInput {
  id: string;
  variant: ToastVariant;
  durationMs: number;
  state: "open" | "closing";
}

interface ToastContextValue {
  toast: (input: ToastInput) => string;
  dismiss: (id: string) => void;
}

const DEFAULT_DURATION_MS = 5000;
const MAX_VISIBLE_TOASTS = 5;
const ToastContext = createContext<ToastContextValue | null>(null);

const variantStyles: Record<
  ToastVariant,
  {
    icon: typeof Info;
    iconClass: string;
    iconAnimClass: string;
    progressClass: string;
    borderClass: string;
  }
> = {
  success: {
    icon: CheckCircle2,
    iconClass: "text-success-text",
    iconAnimClass: "aa-toast-icon-success",
    progressClass: "bg-success-text/50",
    borderClass: "border-border-subtle",
  },
  error: {
    icon: AlertCircle,
    iconClass: "text-danger-text",
    iconAnimClass: "aa-toast-icon-error",
    progressClass: "bg-danger-text/50",
    borderClass: "border-border-strong",
  },
  info: {
    icon: Info,
    iconClass: "text-accent-text",
    iconAnimClass: "",
    progressClass: "bg-accent-primary/50",
    borderClass: "border-border-subtle",
  },
};

function ToastItem({
  item,
  onDismiss,
  onExited,
}: {
  item: ToastRecord;
  onDismiss: (id: string) => void;
  onExited: (id: string) => void;
}) {
  const [undoPending, setUndoPending] = useState(false);
  const { icon: Icon, iconClass, iconAnimClass, progressClass, borderClass } =
    variantStyles[item.variant];

  const handleUndo = async () => {
    if (!item.undo || undoPending) return;
    setUndoPending(true);
    try {
      await item.undo.onUndo();
    } finally {
      onDismiss(item.id);
    }
  };

  return (
    <div
      role={item.variant === "error" ? "alert" : "status"}
      data-testid="toast-item"
      data-variant={item.variant}
      data-state={item.state}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget && item.state === "closing") {
          onExited(item.id);
        }
      }}
      className={cn(
        "aa-toast pointer-events-auto relative flex w-full max-w-sm items-start gap-2.5 overflow-hidden rounded-lg border bg-elevated px-3.5 py-3 text-text-primary shadow-lg",
        borderClass,
      )}
    >
      <Icon
        className={cn("mt-0.5 h-4 w-4 shrink-0", iconClass, iconAnimClass)}
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1">
        <div className="text-xs font-semibold leading-4 text-text-primary">
          {item.title}
        </div>
        {item.description ? (
          <p className="mt-1 text-xs leading-4 text-text-secondary">
            {item.description}
          </p>
        ) : null}
        {item.undo ? (
          <button
            type="button"
            disabled={undoPending}
            onClick={handleUndo}
            className="aa-press mt-2 inline-flex cursor-pointer items-center gap-1 rounded-md border border-border-subtle bg-muted px-2 py-0.5 text-[11px] font-medium text-text-primary hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:opacity-50"
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            {item.undo.label ?? "Undo"}
          </button>
        ) : null}
      </div>
      <button
        type="button"
        aria-label="Dismiss notification"
        onClick={() => onDismiss(item.id)}
        className="aa-press aa-press-icon -mr-1 -mt-0.5 inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded text-text-muted hover:bg-muted hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      {item.durationMs > 0 ? (
        <div
          aria-hidden="true"
          style={{ "--aa-toast-duration": `${item.durationMs}ms` } as CSSProperties}
          className={cn(
            "aa-toast-progress absolute right-0 bottom-0 left-0 h-0.5",
            progressClass,
          )}
        />
      ) : null}
    </div>
  );
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastRecord[]>([]);
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const exitTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const removeNow = useCallback((id: string) => {
    const timer = timersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timersRef.current.delete(id);
    }
    const exitTimer = exitTimersRef.current.get(id);
    if (exitTimer) {
      clearTimeout(exitTimer);
      exitTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const dismiss = useCallback(
    (id: string) => {
      const timer = timersRef.current.get(id);
      if (timer) {
        clearTimeout(timer);
        timersRef.current.delete(id);
      }
      setToasts((prev) =>
        prev.map((item) =>
          item.id === id && item.state !== "closing"
            ? { ...item, state: "closing" as const }
            : item,
        ),
      );
      if (!exitTimersRef.current.has(id)) {
        const exitTimer = setTimeout(() => removeNow(id), 220);
        exitTimersRef.current.set(id, exitTimer);
      }
    },
    [removeNow],
  );

  const toast = useCallback(
    (input: ToastInput) => {
      const id = crypto.randomUUID();
      const durationMs = input.durationMs ?? DEFAULT_DURATION_MS;
      const record: ToastRecord = {
        ...input,
        id,
        variant: input.variant ?? "info",
        durationMs,
        state: "open",
      };
      setToasts((prev) => [...prev.slice(-(MAX_VISIBLE_TOASTS - 1)), record]);
      if (durationMs > 0) {
        const timer = setTimeout(() => dismiss(id), durationMs);
        timersRef.current.set(id, timer);
      }
      return id;
    },
    [dismiss],
  );

  useEffect(() => {
    const timers = timersRef.current;
    const exitTimers = exitTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
      for (const exitTimer of exitTimers.values()) {
        clearTimeout(exitTimer);
      }
      exitTimers.clear();
    };
  }, []);

  const value = useMemo(() => ({ toast, dismiss }), [toast, dismiss]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        aria-relevant="additions text"
        aria-label="Notifications"
        data-testid="toast-region"
        className="pointer-events-none fixed right-4 bottom-4 z-[60] flex w-[calc(100vw-2rem)] max-w-sm flex-col gap-2"
      >
        {toasts.map((item) => (
          <ToastItem
            key={item.id}
            item={item}
            onDismiss={dismiss}
            onExited={removeNow}
          />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error("useToast must be used inside ToastProvider");
  }
  return ctx;
}
