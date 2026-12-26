import type { HTMLAttributes } from "react";
import { cn } from "@/lib/fintech-api";

export function Skeleton({
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "animate-pulse rounded-md bg-muted motion-reduce:animate-none",
        className,
      )}
      {...props}
    />
  );
}

export function KpiStripSkeleton({ count = 4 }: { count?: number }) {
  return (
    <section
      aria-busy="true"
      aria-label="Loading key metrics"
      className={cn(
        "grid grid-cols-1 gap-3 sm:grid-cols-2",
        count >= 4 ? "xl:grid-cols-4" : "xl:grid-cols-3",
      )}
    >
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          className="rounded-xl border border-border-subtle bg-surface p-5"
        >
          <div className="flex items-center justify-between gap-2">
            <Skeleton className="h-3.5 w-28" />
            <Skeleton className="h-5 w-5 rounded-md" />
          </div>
          <div className="mt-3 flex items-end justify-between gap-3">
            <div className="min-w-0 space-y-2">
              <Skeleton className="h-7 w-32" />
              <div className="flex items-center gap-1.5">
                <Skeleton className="h-4 w-16 rounded-md" />
                <Skeleton className="h-3 w-20" />
              </div>
            </div>
            <Skeleton className="hidden h-9 w-24 sm:block" />
          </div>
        </div>
      ))}
    </section>
  );
}

export function ChartSkeleton({ heightClass = "h-[440px]" }: { heightClass?: string }) {
  return (
    <div
      aria-busy="true"
      aria-label="Loading chart"
      className={cn(
        "flex flex-col rounded-xl border border-border-subtle bg-surface p-5",
        heightClass,
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-2">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-3 w-56" />
        </div>
        <Skeleton className="h-8 w-44 rounded-lg" />
      </div>
      <div className="mt-6 flex-1 space-y-5">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="space-y-2">
            <div className="flex items-center justify-between">
              <Skeleton className="h-3.5 w-24" />
              <Skeleton className="h-3.5 w-28" />
            </div>
            <Skeleton className="h-6 w-full rounded-md" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function TableRowsSkeleton({
  rows = 6,
  columns = 5,
  label = "Loading records",
}: {
  rows?: number;
  columns?: number;
  label?: string;
}) {
  return (
    <>
      {Array.from({ length: rows }).map((_, r) => (
        <tr
          key={r}
          aria-busy="true"
          aria-label={r === 0 ? label : undefined}
        >
          {Array.from({ length: columns }).map((__, c) => (
            <td key={c} className="px-4 py-3">
              <Skeleton
                className={cn(
                  "h-3.5",
                  c === 0
                    ? "w-36"
                    : c === columns - 1
                      ? "ml-auto w-20"
                      : "w-24",
                )}
              />
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}

export function DrawerContentSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading details" className="space-y-4 py-2">
      <div className="grid grid-cols-2 gap-3">
        <Skeleton className="h-16 rounded-lg" />
        <Skeleton className="h-16 rounded-lg" />
      </div>
      <Skeleton className="h-24 rounded-lg" />
      <div className="space-y-2">
        <Skeleton className="h-3.5 w-28" />
        <Skeleton className="h-12 rounded-lg" />
        <Skeleton className="h-12 rounded-lg" />
      </div>
    </div>
  );
}
