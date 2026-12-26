"use client";

import { ChevronLeft, ChevronRight, ChevronsLeft } from "lucide-react";
import { Button } from "@/components/ui/button";

export const PAGE_SIZE_OPTIONS = [10, 25, 50] as const;

export function PaginationBar({
  itemCount,
  pageIndex,
  hasNext,
  onFirst,
  onPrev,
  onNext,
  pageSize,
  onPageSizeChange,
  totalCount,
  loading = false,
  label = "records",
}: {
  itemCount: number;
  pageIndex: number;
  hasNext: boolean;
  onFirst: () => void;
  onPrev: () => void;
  onNext: () => void;
  pageSize?: number;
  onPageSizeChange?: (nextSize: number) => void;
  totalCount?: number | null;
  loading?: boolean;
  label?: string;
}) {
  const effectiveSize = pageSize && pageSize > 0 ? pageSize : Math.max(itemCount, 1);
  const start = itemCount > 0 ? pageIndex * effectiveSize + 1 : 0;
  const end = itemCount > 0 ? start + itemCount - 1 : 0;
  const totalPages =
    typeof totalCount === "number" && totalCount >= 0 && pageSize && pageSize > 0
      ? Math.max(1, Math.ceil(totalCount / pageSize))
      : null;

  const rangeText =
    itemCount === 0
      ? `No ${label}`
      : typeof totalCount === "number"
        ? `Showing ${start}–${end} of ${totalCount} ${label}`
        : `Showing ${start}–${end} ${label}`;

  return (
    <nav
      aria-label="Pagination"
      aria-busy={loading || undefined}
      className="flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle bg-muted px-4 py-2.5 text-xs text-text-secondary"
    >
      <span aria-live="polite" className="tabular-nums">
        {rangeText}
      </span>
      <div className="flex flex-wrap items-center gap-1.5">
        {pageSize && onPageSizeChange ? (
          <select
            aria-label="Rows per page"
            value={pageSize}
            disabled={loading}
            onChange={(e) => onPageSizeChange(Number(e.target.value))}
            className="aa-press h-8 rounded-lg border border-border-subtle bg-surface px-2 text-xs text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:opacity-50"
          >
            {PAGE_SIZE_OPTIONS.map((opt) => (
              <option key={opt} value={opt}>
                {opt} / page
              </option>
            ))}
          </select>
        ) : null}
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
        <span className="px-1 text-xs font-medium whitespace-nowrap text-text-secondary tabular-nums">
          {totalPages !== null
            ? `Page ${pageIndex + 1} of ${totalPages}`
            : `Page ${pageIndex + 1}`}
        </span>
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
    </nav>
  );
}
