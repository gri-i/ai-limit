import { PROVIDER_META, type ExtensionPrefs, type ProviderUsage, type QuotaWindow, type UsageSource } from "../types";
import { findClaudeCredentials } from "../utils/credentials";
import {
  formatCurrency,
  formatPercent,
  makePercentWindow,
  parseRetryAfterMs,
  safeIsoFromUnknown,
} from "../utils/format";

export interface FetchResult {
  usage: ProviderUsage;
  backoffMs?: number;
}

interface ClaudeWindowPayload {
  utilization?: number;
  resets_at?: string | number | null;
}

interface ClaudeExtraUsagePayload {
  is_enabled?: boolean;
  monthly_limit?: number | null;
  used_credits?: number | null;
  utilization?: number | null;
}

export interface ClaudeUsageResponse {
  five_hour?: ClaudeWindowPayload | null;
  seven_day?: ClaudeWindowPayload | null;
  seven_day_oauth_apps?: ClaudeWindowPayload | null;
  seven_day_opus?: ClaudeWindowPayload | null;
  seven_day_sonnet?: ClaudeWindowPayload | null;
  extra_usage?: ClaudeExtraUsagePayload | null;
}

export function formatClaudePlan(subscriptionType?: string, rateLimitTier?: string): string | undefined {
  if (rateLimitTier) {
    const maxMatch = rateLimitTier.match(/max[_-]?(\d+x)/i);
    if (maxMatch) return `MAX ${maxMatch[1].toUpperCase()}`;
  }
  if (subscriptionType) {
    return subscriptionType.replace(/[_-]+/g, " ").toUpperCase();
  }
  return undefined;
}

export function parseClaudeUsageResponse(data: ClaudeUsageResponse, source: UsageSource, plan?: string): ProviderUsage {
  const meta = PROVIDER_META.claude;
  const windows: QuotaWindow[] = [];

  if (typeof data.five_hour?.utilization === "number") {
    windows.push(
      makePercentWindow({
        id: "5h",
        label: "5h",
        fullLabel: "5-hour Session Window",
        usedPercent: data.five_hour.utilization,
        resetsAt: safeIsoFromUnknown(data.five_hour.resets_at),
        windowDurationMs: 5 * 3600_000,
        primary: true,
      }),
    );
  }

  if (typeof data.seven_day?.utilization === "number") {
    windows.push(
      makePercentWindow({
        id: "7d",
        label: "7d",
        fullLabel: "7-day Weekly Window",
        usedPercent: data.seven_day.utilization,
        resetsAt: safeIsoFromUnknown(data.seven_day.resets_at),
        windowDurationMs: 7 * 24 * 3600_000,
      }),
    );
  }

  if (typeof data.seven_day_sonnet?.utilization === "number") {
    windows.push(
      makePercentWindow({
        id: "7d-sonnet",
        label: "Sonnet",
        fullLabel: "7-day Sonnet Window",
        usedPercent: data.seven_day_sonnet.utilization,
        resetsAt: safeIsoFromUnknown(data.seven_day_sonnet.resets_at),
        windowDurationMs: 7 * 24 * 3600_000,
      }),
    );
  }

  if (typeof data.seven_day_opus?.utilization === "number") {
    windows.push(
      makePercentWindow({
        id: "7d-opus",
        label: "Opus",
        fullLabel: "7-day Opus Window",
        usedPercent: data.seven_day_opus.utilization,
        resetsAt: safeIsoFromUnknown(data.seven_day_opus.resets_at),
        windowDurationMs: 7 * 24 * 3600_000,
      }),
    );
  }

  const metadata: ProviderUsage["metadata"] = [];
  const extra = data.extra_usage;
  if (extra?.is_enabled) {
    if (typeof extra.used_credits === "number" && typeof extra.monthly_limit === "number" && extra.monthly_limit > 0) {
      metadata.push({
        label: "Extra Usage",
        value: `${formatCurrency(extra.used_credits / 100)} / ${formatCurrency(extra.monthly_limit / 100)}`,
      });
    } else if (typeof extra.utilization === "number") {
      metadata.push({
        label: "Extra Usage",
        value: `${formatPercent(extra.utilization)} used`,
      });
    } else {
      metadata.push({ label: "Extra Usage", value: "Enabled" });
    }
  }

  return {
    ...meta,
    status: windows.length > 0 ? "ok" : "error",
    source,
    plan,
    windows,
    metadata: metadata.length > 0 ? metadata : undefined,
    updatedAt: Date.now(),
    message: windows.length === 0 ? "No quota windows returned by Anthropic API." : undefined,
  };
}

export async function fetchClaudeUsage(prefs: ExtensionPrefs): Promise<FetchResult> {
  const meta = PROVIDER_META.claude;
  const prefToken = prefs.claudeToken?.trim();
  const localCreds = prefToken ? undefined : await findClaudeCredentials();
  const token = prefToken || localCreds?.accessToken;
  const plan = prefToken ? undefined : formatClaudePlan(localCreds?.subscriptionType, localCreds?.rateLimitTier);
  const source: UsageSource = prefToken ? "api-key" : "local-cli";

  if (!token) {
    return {
      usage: {
        ...meta,
        status: "unconfigured",
        windows: [],
        message: meta.setupHint,
      },
    };
  }

  try {
    const res = await fetch("https://api.anthropic.com/api/oauth/usage", {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "anthropic-beta": "oauth-2025-04-20",
        Accept: "application/json",
        "User-Agent": "ai-limit-raycast/1.0",
      },
      signal: AbortSignal.timeout(8000),
    });

    if (res.status === 429) {
      const backoffMs = parseRetryAfterMs(res.headers.get("retry-after"));
      return {
        backoffMs,
        usage: {
          ...meta,
          status: "error",
          source,
          windows: [],
          message: "Rate limited by Anthropic (HTTP 429). Backing off before retrying.",
        },
      };
    }

    if (res.status === 401 || res.status === 403) {
      return {
        usage: {
          ...meta,
          status: "error",
          source,
          windows: [],
          message: `Auth rejected (HTTP ${res.status}). Re-login via \`claude\` or update token in Preferences.`,
        },
      };
    }

    if (!res.ok) {
      return {
        usage: {
          ...meta,
          status: "error",
          source,
          windows: [],
          message: `Anthropic usage endpoint returned HTTP ${res.status}.`,
        },
      };
    }

    const data = (await res.json()) as ClaudeUsageResponse;
    return { usage: parseClaudeUsageResponse(data, source, plan) };
  } catch (err) {
    return {
      usage: {
        ...meta,
        status: "error",
        source,
        windows: [],
        message: err instanceof Error ? err.message : "Failed to fetch Claude usage.",
      },
    };
  }
}
