"use client";

import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/fintech-api";

export interface CopyIdProps {
  value: string;
  label?: string;
  truncate?: number;
  className?: string;
}

export function CopyId({
  value,
  label,
  truncate = 14,
  className,
}: CopyIdProps) {
  const [copied, setCopied] = useState(false);

  const display =
    truncate > 0 && value.length > truncate
      ? `${value.slice(0, truncate)}…`
      : value;

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard API unavailable — leave button interactive without crashing.
    }
  };

  return (
    <button
      type="button"
      onClick={(e) => void handleCopy(e)}
      title={copied ? "Copied!" : `Copy ${label ?? value}`}
      aria-label={copied ? `Copied ${label ?? value}` : `Copy ${label ?? value}`}
      className={cn(
        "aa-press inline-flex max-w-full cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[11px] text-text-secondary transition-colors hover:bg-muted hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
        className,
      )}
    >
      <span className="truncate">{display}</span>
      {copied ? (
        <Check className="h-3 w-3 shrink-0 text-success-text" aria-hidden="true" />
      ) : (
        <Copy className="h-3 w-3 shrink-0 opacity-60" aria-hidden="true" />
      )}
    </button>
  );
}
