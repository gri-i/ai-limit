import { Color } from "@raycast/api";
import type { ProviderUsage, QuotaWindow } from "../types";

export function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

export function clampFraction(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export function makePercentWindow(params: {
  id: string;
  label: string;
  fullLabel: string;
  usedPercent: number;
  resetsAt?: string;
  windowDurationMs?: number;
  primary?: boolean;
  used?: number;
  limit?: number;
  remaining?: number;
  unit?: "usd" | "requests" | "credits";
}): QuotaWindow {
  const usedPercent = clampPercent(params.usedPercent);
  return {
    id: params.id,
    label: params.label,
    fullLabel: params.fullLabel,
    usedPercent,
    remainingPercent: clampPercent(100 - usedPercent),
    resetsAt: params.resetsAt,
    windowDurationMs: params.windowDurationMs,
    primary: params.primary,
    used: params.used,
    limit: params.limit,
    remaining: params.remaining,
    unit: params.unit,
  };
}

export function formatCurrency(amount: number): string {
  const abs = Math.abs(amount);
  const digits = abs >= 100 ? 0 : 2;
  return `${amount < 0 ? "-" : ""}$${abs.toFixed(digits)}`;
}

export function formatPercent(value: number): string {
  return `${Math.round(clampPercent(value))}%`;
}

export function formatDurationMs(diffMs: number): string {
  const totalMinutes = Math.floor(Math.max(0, diffMs) / 60_000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${Math.max(1, minutes)}m`;
}

export function formatCountdown(resetsAt?: string, nowMs = Date.now()): string | undefined {
  if (!resetsAt) return undefined;
  const target = new Date(resetsAt).getTime();
  if (!Number.isFinite(target)) return undefined;
  const diffMs = target - nowMs;
  if (diffMs <= 0) return "Resetting soon";
  return formatDurationMs(diffMs);
}

export interface QuotaPace {
  status: "depleted" | "fast" | "on-pace" | "comfortable";
  label: string;
  detail: string;
  elapsedPercent: number;
  usedPercent: number;
}

export function inferWindowDurationMs(window: QuotaWindow): number | undefined {
  if (
    typeof window.windowDurationMs === "number" &&
    Number.isFinite(window.windowDurationMs) &&
    window.windowDurationMs > 0
  ) {
    return window.windowDurationMs;
  }
  const text = `${window.id} ${window.label}`.toLowerCase();
  if (/\b5h\b|five[- ]?hour/.test(text)) return 5 * 3600_000;
  if (/\b24h\b|\bdaily\b/.test(text)) return 24 * 3600_000;
  if (/\b7d\b|\bweekly\b|\bsonnet\b|\bopus\b/.test(text)) return 7 * 24 * 3600_000;
  if (/\bmonthly\b|\b30d\b|\bpremium\b|\bchat\b|\bcompletions\b|\binline\b/.test(text)) return 30 * 24 * 3600_000;
  const daysMatch = text.match(/\b(\d+)\s*d\b/);
  if (daysMatch) {
    const days = Number(daysMatch[1]);
    if (Number.isFinite(days) && days > 0 && days <= 366) return days * 24 * 3600_000;
  }
  return undefined;
}

export function computeQuotaPace(window: QuotaWindow, nowMs = Date.now()): QuotaPace | undefined {
  if (window.usedPercent === undefined || !window.resetsAt) return undefined;
  const durationMs = inferWindowDurationMs(window);
  if (!durationMs) return undefined;

  const targetMs = new Date(window.resetsAt).getTime();
  if (!Number.isFinite(targetMs)) return undefined;

  const remainingMs = targetMs - nowMs;
  if (remainingMs <= 0 || remainingMs >= durationMs) return undefined;

  const elapsedMs = durationMs - remainingMs;
  const elapsedPercent = clampPercent((elapsedMs / durationMs) * 100);
  const usedPercent = clampPercent(window.usedPercent);

  if (usedPercent >= 100) {
    return {
      status: "depleted",
      label: "Limit reached",
      detail: `100% used (${Math.round(elapsedPercent)}% into window)`,
      elapsedPercent,
      usedPercent,
    };
  }

  // Avoid noisy pace labels at the very start of a window when little has been used
  if (elapsedPercent < 3 && usedPercent < 10) return undefined;

  const delta = usedPercent - elapsedPercent;
  const summary = `${Math.round(usedPercent)}% used in ${Math.round(elapsedPercent)}% of window`;

  if (delta >= 15) {
    const msToDeplete = usedPercent > 0 ? elapsedMs * ((100 - usedPercent) / usedPercent) : undefined;
    const eta =
      msToDeplete !== undefined && msToDeplete > 60_000 && msToDeplete < remainingMs
        ? ` · ~${formatDurationMs(msToDeplete)} left at current pace`
        : "";
    return {
      status: "fast",
      label: "Burning fast",
      detail: `${summary}${eta}`,
      elapsedPercent,
      usedPercent,
    };
  }

  if (delta <= -15) {
    return {
      status: "comfortable",
      label: "Comfortable",
      detail: summary,
      elapsedPercent,
      usedPercent,
    };
  }

  return {
    status: "on-pace",
    label: "On pace",
    detail: summary,
    elapsedPercent,
    usedPercent,
  };
}

export function parseRetryAfterMs(headerValue: string | null | undefined, defaultMs = 15 * 60_000): number {
  if (!headerValue) return defaultMs;
  const trimmed = headerValue.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(seconds * 1000, 60 * 60_000);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const diff = dateMs - Date.now();
    if (diff > 0) return Math.min(diff, 60 * 60_000);
  }
  return defaultMs;
}

export function formatRelativeAge(timestamp?: number): string {
  if (!timestamp) return "Never";
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  return `${diffDays}d ago`;
}

export function formatWindowValue(window: QuotaWindow, showRemaining: boolean): string {
  if (window.unit === "usd" && window.remaining !== undefined) {
    return formatCurrency(window.remaining);
  }
  if (window.unit === "usd" && window.used !== undefined && window.limit === undefined) {
    return `${formatCurrency(window.used)} used`;
  }
  if (window.usedPercent !== undefined) {
    const pct = showRemaining ? (window.remainingPercent ?? 100 - window.usedPercent) : window.usedPercent;
    return formatPercent(pct);
  }
  if (window.remaining !== undefined && window.limit !== undefined) {
    return `${Math.round(window.remaining)} / ${Math.round(window.limit)}`;
  }
  return "N/A";
}

export function getWindowFraction(window: QuotaWindow, showRemaining: boolean): number | undefined {
  if (window.usedPercent !== undefined) {
    const pct = showRemaining ? (window.remainingPercent ?? 100 - window.usedPercent) : window.usedPercent;
    return clampFraction(pct / 100);
  }
  if (window.limit !== undefined && window.limit > 0) {
    if (window.remaining !== undefined && showRemaining) {
      return clampFraction(window.remaining / window.limit);
    }
    if (window.used !== undefined) {
      const usedFrac = window.used / window.limit;
      return clampFraction(showRemaining ? 1 - usedFrac : usedFrac);
    }
  }
  return undefined;
}

export function getQuotaColor(window: QuotaWindow): Color {
  if (window.unit === "usd" && window.remaining !== undefined && window.limit === undefined) {
    if (window.remaining <= 1) return Color.Red;
    if (window.remaining <= 5) return Color.Orange;
    return Color.Green;
  }
  const remainingPct =
    window.remainingPercent ??
    (window.usedPercent !== undefined ? 100 - window.usedPercent : undefined) ??
    (window.remaining !== undefined && window.limit ? (window.remaining / window.limit) * 100 : undefined);
  if (remainingPct === undefined) return Color.SecondaryText;
  if (remainingPct <= 15) return Color.Red;
  if (remainingPct <= 35) return Color.Orange;
  return Color.Green;
}

export function formatProgressBar(usedPercent: number, width = 12): string {
  const clamped = clampPercent(usedPercent);
  const filled = Math.round((clamped / 100) * width);
  return `${"█".repeat(filled)}${"░".repeat(Math.max(0, width - filled))}`;
}

/** Unique key of a usage row (provider id for the default account). */
export function getUsageKey(provider: ProviderUsage): string {
  return provider.accountKey ?? provider.id;
}

/** Full provider name, with the account label when it is an added account. */
export function getDisplayName(provider: ProviderUsage): string {
  return provider.accountLabel ? `${provider.name} — ${provider.accountLabel}` : provider.name;
}

/** Short provider name for compact widgets, with the account label when it is an added account. */
export function getShortDisplayName(provider: ProviderUsage): string {
  return provider.accountLabel ? `${provider.shortName} ${provider.accountLabel}` : provider.shortName;
}

/** Title and subtitle of a widget card that has no quota to show: surfaces load and provider errors. */
export function getWidgetEmptyState(
  providers: ProviderUsage[],
  loadError?: string,
): { title: string; subtitle: string } {
  if (loadError) {
    return { title: "Couldn't load AI limits", subtitle: loadError };
  }
  const failed = providers.find((p) => p.status === "error" || p.status === "stale");
  if (failed) {
    return {
      title: `${getShortDisplayName(failed)} limits unavailable`,
      subtitle: failed.message ?? "Open the dashboard for details",
    };
  }
  return {
    title: "No AI Quotas Connected",
    subtitle: "Click to open Dashboard or set API keys in Preferences",
  };
}

export function formatProviderSummary(provider: ProviderUsage, showRemaining: boolean): string {
  const name = getDisplayName(provider);
  if (provider.windows.length === 0) {
    return `${name}: ${provider.message ?? provider.status}`;
  }
  const parts = provider.windows.map((w) => {
    const val = formatWindowValue(w, showRemaining);
    const suffix = w.unit === "usd" ? "" : showRemaining ? " left" : " used";
    const reset = formatCountdown(w.resetsAt);
    return `${w.label}: ${val}${suffix}${reset ? ` (resets ${reset})` : ""}`;
  });
  return `${name}${provider.plan ? ` (${provider.plan})` : ""} — ${parts.join(" | ")}`;
}

export function decodeJwtPayload(token: string): Record<string, unknown> | null {
  try {
    const parts = token.split(".");
    if (parts.length < 2) return null;
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const json = Buffer.from(padded, "base64").toString("utf8");
    const parsed = JSON.parse(json);
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function safeIsoFromUnknown(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) {
    const d = new Date(value);
    return Number.isFinite(d.getTime()) ? d.toISOString() : undefined;
  }
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    // Distinguish Unix seconds vs milliseconds
    const ms = value > 1e12 ? value : value * 1000;
    const d = new Date(ms);
    return Number.isFinite(d.getTime()) ? d.toISOString() : undefined;
  }
  return undefined;
}
