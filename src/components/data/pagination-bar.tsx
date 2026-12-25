"use client";

import { ChevronLeft, ChevronRight, ChevronsLeft } from "lucide-react";
import { Button } from "@/components/ui/button";

export function PaginationBar({
  itemCount,
  pageIndex,
  hasNext,
  onFirst,
  onPrev,
  onNext,
  loading = false,
  label = "records",
}: {
  itemCount: number;
  pageIndex: number;
  hasNext: boolean;
  onFirst: () => void;
  onPrev: () => void;
  onNext: () => void;
  loading?: boolean;
  label?: string;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle bg-muted px-4 py-2.5 text-xs text-text-secondary">
      <span className="tabular-nums">
        Page <strong className="text-text-primary">{pageIndex + 1}</strong> ·{" "}
        {itemCount} {label}
      </span>
      <div className="flex items-center gap-1">
        <Button
          variant="secondary"
          size="icon"
          disabled={pageIndex === 0 || loading}
          onClick={onFirst}
          aria-label="First page"
        >
          <ChevronsLeft className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
        <Button
          variant="secondary"
          size="icon"
          disabled={pageIndex === 0 || loading}
          onClick={onPrev}
          aria-label="Previous page"
        >
          <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
        <Button
          variant="secondary"
          size="icon"
          disabled={!hasNext || loading}
          onClick={onNext}
          aria-label="Next page"
        >
          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}
