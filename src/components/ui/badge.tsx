import type { HTMLAttributes } from "react";
import { cn } from "@/lib/fintech-api";

export type BadgeVariant =
  | "neutral"
  | "accent"
  | "success"
  | "warning"
  | "danger";

const badgeVariants: Record<BadgeVariant, string> = {
  neutral: "border-border-subtle bg-muted text-text-secondary",
  accent: "border-transparent bg-accent-subtle text-accent-text",
  success: "border-transparent bg-success-bg text-success-text",
  warning: "border-transparent bg-warning-bg text-warning-text",
  danger: "border-transparent bg-danger-bg text-danger-text",
};

export function badgeVariantForStatus(
  status: string | null | undefined,
): BadgeVariant {
  const s = (status ?? "").trim().toLowerCase();
  if (
    s === "settled" ||
    s === "approved" ||
    s === "active" ||
    s === "clean" ||
    s === "healthy" ||
    s === "resolved" ||
    s === "synced" ||
    s === "sealed" ||
    s === "delivered"
  ) {
    return "success";
  }
  if (
    s === "pending_approval" ||
    s === "pending" ||
    s === "under_review" ||
    s === "action_required" ||
    s === "cancellation_pending" ||
    s === "delayed" ||
    s === "investigating" ||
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
    s === "critical" ||
    s === "dlq" ||
    s === "open"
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

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant;
}

export function Badge({
  className,
  variant = "neutral",
  ...props
}: BadgeProps) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium leading-4 tracking-wide tabular-nums whitespace-nowrap",
        badgeVariants[variant],
        className,
      )}
      {...props}
    />
  );
}
