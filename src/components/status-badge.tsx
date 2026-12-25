import type { ReactNode } from "react";

export type BadgeTone =
  | "neutral"
  | "accent"
  | "success"
  | "warning"
  | "danger";

const TONE_CLASS: Record<BadgeTone, string> = {
  neutral: "border-border-subtle bg-muted text-text-secondary",
  accent: "border-accent-primary/25 bg-accent-subtle text-accent-text",
  success: "border-success-text/20 bg-success-bg text-success-text",
  warning: "border-warning-text/25 bg-warning-bg text-warning-text",
  danger: "border-danger-text/25 bg-danger-bg text-danger-text",
};

export function toneForStatus(status: string): BadgeTone {
  const s = status.toLowerCase();
  if (
    s === "settled" ||
    s === "approved" ||
    s === "active" ||
    s === "matched" ||
    s === "resolved" ||
    s === "synced" ||
    s === "clean"
  ) {
    return "success";
  }
  if (
    s === "pending_approval" ||
    s === "pending" ||
    s === "under_review" ||
    s === "action_required" ||
    s === "delayed" ||
    s === "cancellation_pending" ||
    s === "warning"
  ) {
    return "warning";
  }
  if (
    s === "failed" ||
    s === "rejected" ||
    s === "invalidated" ||
    s === "frozen" ||
    s === "expired" ||
    s === "error" ||
    s === "mismatch"
  ) {
    return "danger";
  }
  if (
    s === "processing" ||
    s === "authorized" ||
    s === "initiated" ||
    s === "submitted" ||
    s === "connected" ||
    s === "syncing"
  ) {
    return "accent";
  }
  return "neutral";
}

export function StatusBadge({
  label,
  tone,
  mono = false,
  className = "",
  children,
}: {
  label?: string;
  tone?: BadgeTone;
  mono?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  const text = label ?? (typeof children === "string" ? children : "");
  const resolvedTone = tone ?? toneForStatus(text);
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap tabular-nums ${TONE_CLASS[resolvedTone]} ${mono ? "font-mono" : ""} ${className}`}
    >
      {children ?? label?.replace(/_/g, " ")}
    </span>
  );
}
