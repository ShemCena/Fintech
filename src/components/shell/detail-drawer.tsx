"use client";

import type { ReactNode } from "react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import { cn } from "@/lib/fintech-api";

export function DetailDrawer({
  open,
  onOpenChange,
  title,
  description,
  headerBadge,
  footer,
  children,
  className,
  testId = "detail-drawer",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  headerBadge?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
  testId?: string;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        testId={testId}
        className={cn("w-full sm:max-w-[480px]", className)}
      >
        <div className="shrink-0 border-b border-border-subtle px-5 py-4 pr-12">
          <div className="flex flex-wrap items-center gap-2">
            <SheetTitle className="truncate text-base font-semibold tracking-tight text-text-primary">
              {title}
            </SheetTitle>
            {headerBadge}
          </div>
          {description ? (
            <SheetDescription className="mt-1 font-mono text-[11px] text-text-secondary">
              {description}
            </SheetDescription>
          ) : (
            <SheetDescription className="sr-only">
              Details for {title}
            </SheetDescription>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {children}
        </div>

        {footer ? (
          <div className="shrink-0 border-t border-border-subtle bg-muted px-5 py-3">
            {footer}
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
