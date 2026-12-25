"use client";

import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";

export function cn(...inputs: Array<string | false | null | undefined>): string {
  return inputs.filter(Boolean).join(" ");
}

export interface ApiErrorBody {
  error?: {
    code?: string;
    message?: string;
    details?: Array<{ path: string; message: string }>;
  };
  correlationId?: string;
}

export class ClientApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly correlationId: string | null;
  readonly details: Array<{ path: string; message: string }>;

  constructor(
    status: number,
    code: string,
    message: string,
    correlationId: string | null = null,
    details: Array<{ path: string; message: string }> = [],
  ) {
    super(message);
    this.name = "ClientApiError";
    this.status = status;
    this.code = code;
    this.correlationId = correlationId;
    this.details = details;
  }
}

export async function fetchJson<T>(
  input: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const res = await fetch(input, {
    ...init,
    headers,
    cache: "no-store",
  });
  const json = (await res.json().catch(() => null)) as
    | (T & ApiErrorBody)
    | null;
  if (!res.ok) {
    throw new ClientApiError(
      res.status,
      json?.error?.code ?? "REQUEST_FAILED",
      json?.error?.message ?? `Request failed (HTTP ${res.status})`,
      json?.correlationId ?? res.headers.get("x-correlation-id"),
      json?.error?.details ?? [],
    );
  }
  return json as T;
}

const CURRENCY_SYMBOLS: Record<string, string> = {
  USD: "$",
  EUR: "€",
  GBP: "£",
  JPY: "¥",
  KWD: "KD ",
};

const CURRENCY_EXPONENTS: Record<string, number> = {
  USD: 2,
  EUR: 2,
  GBP: 2,
  JPY: 0,
  KWD: 3,
};

/**
 * Pure BigInt minor-unit formatter — ZERO floating-point math (FD-002).
 */
export function formatMinorUnits(
  amountMinor: string | bigint,
  currency: string,
  exponentOverride?: number,
  options?: { withSymbol?: boolean; withCode?: boolean },
): string {
  const code = currency.toUpperCase();
  const exp = exponentOverride ?? CURRENCY_EXPONENTS[code] ?? 2;
  let value: bigint;
  try {
    value = typeof amountMinor === "bigint" ? amountMinor : BigInt(amountMinor);
  } catch {
    return `— ${code}`;
  }

  const isNeg = value < 0n;
  const abs = isNeg ? -value : value;
  const raw = abs.toString();

  let formatted: string;
  if (exp === 0) {
    formatted = raw.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  } else {
    const padded = raw.padStart(exp + 1, "0");
    const split = padded.length - exp;
    const whole = padded.slice(0, split).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    const frac = padded.slice(split);
    formatted = `${whole}.${frac}`;
  }

  const symbol = options?.withSymbol !== false ? (CURRENCY_SYMBOLS[code] ?? "") : "";
  const suffix =
    options?.withCode || (!symbol && options?.withSymbol !== false)
      ? ` ${code}`
      : "";
  return `${isNeg ? "-" : ""}${symbol}${formatted}${suffix}`;
}

export function formatTimestampShort(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return "—";
  return new Date(ms).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatRelativeTime(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return "—";
  const diffSec = Math.round((Date.now() - ms) / 1000);
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

export interface ShellUser {
  id: string;
  name: string;
  twoFactorEnabled: boolean;
}

export interface ShellWorkspace {
  tenantId: string;
  slug: string;
  name: string;
  role: string;
  defaultCurrency: string;
  crmTenantId: string | null;
}

export interface LiveBadgeCounts {
  pendingApprovalsCount: number;
  openExceptionsCount: number;
}

export interface OverviewData {
  kpis: {
    liquidityByCurrency: Array<{
      currency: string;
      minorUnitExponent: number;
      availableMinor: string;
      heldMinor: string;
      totalMinor: string;
    }>;
    inFlightCount: number;
    inFlightByCurrency: Array<{
      currency: string;
      minorUnitExponent: number;
      count: number;
      totalMinor: string;
    }>;
    pendingApprovalsCount: number;
    pendingApprovalsByCurrency: Array<{
      currency: string;
      count: number;
      totalMinor: string;
    }>;
    openExceptionsCount: number;
    unsealedJournalsCount: number;
    ledgerSealHealthy: boolean;
  };
  wallets: Array<{
    id: string;
    fintechAccountId: string;
    accountName: string;
    currency: string;
    minorUnitExponent: number;
    status: string;
    availableMinor: string;
    heldMinor: string;
  }>;
  recentTransfers: Array<{
    id: string;
    kind: string;
    status: string;
    amountMinor: string;
    currency: string;
    minorUnitExponent: number;
    memo: string | null;
    createdAtMs: number;
    updatedAtMs: number;
  }>;
  recentJournals: Array<{
    id: string;
    journalType: string;
    currency: string;
    minorUnitExponent: number;
    description: string;
    referenceType: string;
    referenceId: string;
    reversesJournalId: string | null;
    totalDebitMinor: string | null;
    postedAtMs: number;
  }>;
  pendingApprovals: Array<{
    id: string;
    subjectType: string;
    subjectId: string;
    amountMinor: string;
    currency: string;
    minorUnitExponent: number;
    makerUserId: string;
    reason: string | null;
    expiresAtMs: number;
    createdAtMs: number;
  }>;
  reconciliation: {
    openExceptionsCount: number;
    unsealedJournalsCount: number;
    latestRun: {
      id: string;
      level: string;
      status: string;
      exceptionCount: number;
      completedAtMs: number | null;
    } | null;
    openExceptions: Array<{
      id: string;
      level: string;
      code: string;
      severity: string;
      entityType: string;
      entityId: string;
      deltaMinor: string | null;
      currency: string | null;
      status: string;
      lastDetectedAtMs: number;
    }>;
  };
  kybReview: {
    countsByStatus: Record<string, number>;
    items: Array<{
      id: string;
      fintechAccountId: string;
      legalName: string;
      countryCode: string;
      status: string;
      tier: string;
      reasonCode: string | null;
      updatedAtMs: number;
    }>;
  };
  crmSync: {
    health: {
      syncState: string;
      state?: string;
      pendingCount: number;
      retryScheduledCount?: number;
      dlqCount: number;
      oldestPendingAgeMs?: number | null;
      lastDeliveredAtMs?: number | null;
    };
    linkedAccounts: Array<{
      id: string;
      displayName: string;
      crmCompanyId: string | null;
      crmDealId: string | null;
      status: string;
      kycStatus: string;
      kycTier: string;
      updatedAtMs: number;
    }>;
  };
}

interface WorkspaceContextValue {
  user: ShellUser;
  workspaces: ShellWorkspace[];
  activeWorkspace: ShellWorkspace;
  tenantId: string;
  role: string;
  crmAppUrl: string;
  counts: LiveBadgeCounts;
  refreshCounts: () => Promise<void>;
  refreshKey: number;
  bumpRefresh: () => void;
  switchingTenantId: string | null;
  switchWorkspace: (tenantId: string) => Promise<void>;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export function WorkspaceProvider({
  initialUser,
  initialWorkspaces,
  initialActiveWorkspace,
  initialCounts,
  crmAppUrl,
  children,
}: {
  initialUser: ShellUser;
  initialWorkspaces: ShellWorkspace[];
  initialActiveWorkspace: ShellWorkspace;
  initialCounts: LiveBadgeCounts;
  crmAppUrl: string;
  children: ReactNode;
}) {
  const [workspaces] = useState<ShellWorkspace[]>(initialWorkspaces);
  const [activeWorkspace, setActiveWorkspace] = useState<ShellWorkspace>(
    initialActiveWorkspace,
  );
  const [counts, setCounts] = useState<LiveBadgeCounts>(initialCounts);
  const [refreshKey, setRefreshKey] = useState(0);
  const [switchingTenantId, setSwitchingTenantId] = useState<string | null>(
    null,
  );

  const bumpRefresh = useCallback(() => {
    setRefreshKey((k) => k + 1);
  }, []);

  const refreshCounts = useCallback(async () => {
    try {
      const res = await fetchJson<{ data: OverviewData }>(
        `/api/workspaces/${activeWorkspace.tenantId}/overview`,
      );
      setCounts({
        pendingApprovalsCount: res.data.kpis.pendingApprovalsCount,
        openExceptionsCount: res.data.kpis.openExceptionsCount,
      });
    } catch {
      // Keep last known counts on transient refresh failure.
    }
  }, [activeWorkspace.tenantId]);

  const switchWorkspace = useCallback(
    async (tenantId: string) => {
      if (tenantId === activeWorkspace.tenantId) return;
      setSwitchingTenantId(tenantId);
      try {
        await fetchJson("/api/workspaces/switch", {
          method: "POST",
          body: JSON.stringify({ tenantId }),
        });
        const next = workspaces.find((w) => w.tenantId === tenantId);
        if (next) {
          setActiveWorkspace(next);
          bumpRefresh();
          const res = await fetchJson<{ data: OverviewData }>(
            `/api/workspaces/${next.tenantId}/overview`,
          ).catch(() => null);
          if (res?.data) {
            setCounts({
              pendingApprovalsCount: res.data.kpis.pendingApprovalsCount,
              openExceptionsCount: res.data.kpis.openExceptionsCount,
            });
          }
        }
      } finally {
        setSwitchingTenantId(null);
      }
    },
    [activeWorkspace.tenantId, bumpRefresh, workspaces],
  );

  const value = useMemo<WorkspaceContextValue>(
    () => ({
      user: initialUser,
      workspaces,
      activeWorkspace,
      tenantId: activeWorkspace.tenantId,
      role: activeWorkspace.role,
      crmAppUrl,
      counts,
      refreshCounts,
      refreshKey,
      bumpRefresh,
      switchingTenantId,
      switchWorkspace,
    }),
    [
      activeWorkspace,
      bumpRefresh,
      counts,
      crmAppUrl,
      initialUser,
      refreshCounts,
      refreshKey,
      switchWorkspace,
      switchingTenantId,
      workspaces,
    ],
  );

  return createElement(WorkspaceContext.Provider, { value }, children);
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) {
    throw new Error("useWorkspace must be used inside WorkspaceProvider");
  }
  return ctx;
}
