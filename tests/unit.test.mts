import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseAgyUsageOutput } from "../src/providers/antigravity";
import { formatClaudePlan, parseClaudeUsageResponse } from "../src/providers/claude";
import { parseRpcUsage, parseUsageSummary } from "../src/providers/cursor";
import { credentialFingerprint } from "../src/providers/index";
import type { ExtensionPrefs } from "../src/types";
import {
  computeQuotaPace,
  formatCountdown,
  formatCurrency,
  formatWindowValue,
  getQuotaColor,
  makePercentWindow,
  parseRetryAfterMs,
  safeIsoFromUnknown,
} from "../src/utils/format";

describe("format utilities", () => {
  it("computes pace accurately for fast, comfortable, on-pace, and depleted windows", () => {
    const now = Date.parse("2026-12-29T12:00:00Z");
    const fiveHours = 5 * 3600_000;

    // 1h elapsed out of 5h (20% elapsed), 60% used -> burning fast + ETA
    const fastWindow = makePercentWindow({
      id: "5h",
      label: "5h",
      fullLabel: "5-hour Session Window",
      usedPercent: 60,
      resetsAt: new Date(now + 4 * 3600_000).toISOString(),
      windowDurationMs: fiveHours,
    });
    const fast = computeQuotaPace(fastWindow, now);
    assert.equal(fast?.status, "fast");
    assert.equal(fast?.label, "Burning fast");
    assert.match(fast?.detail ?? "", /60% used in 20% of window/);
    assert.match(fast?.detail ?? "", /left at current pace/);

    // 3h elapsed out of 5h (60% elapsed), 20% used -> comfortable
    const comfyWindow = makePercentWindow({
      id: "5h",
      label: "5h",
      fullLabel: "5-hour Session Window",
      usedPercent: 20,
      resetsAt: new Date(now + 2 * 3600_000).toISOString(),
    });
    const comfy = computeQuotaPace(comfyWindow, now);
    assert.equal(comfy?.status, "comfortable");

    // 2.5h elapsed (50%), 55% used -> on pace
    const onPaceWindow = makePercentWindow({
      id: "5h",
      label: "5h",
      fullLabel: "5-hour Session Window",
      usedPercent: 55,
      resetsAt: new Date(now + 2.5 * 3600_000).toISOString(),
    });
    assert.equal(computeQuotaPace(onPaceWindow, now)?.status, "on-pace");

    // 100% used -> depleted
    const depletedWindow = makePercentWindow({
      id: "5h",
      label: "5h",
      fullLabel: "5-hour Session Window",
      usedPercent: 100,
      resetsAt: new Date(now + 3600_000).toISOString(),
    });
    assert.equal(computeQuotaPace(depletedWindow, now)?.status, "depleted");

    // Suppress noisy pace right after window reset (<3% elapsed and <10% used)
    const freshWindow = makePercentWindow({
      id: "5h",
      label: "5h",
      fullLabel: "5-hour Session Window",
      usedPercent: 2,
      resetsAt: new Date(now + fiveHours - 2 * 60_000).toISOString(),
    });
    assert.equal(computeQuotaPace(freshWindow, now), undefined);
  });

  it("parses Retry-After seconds, HTTP dates, and falls back cleanly", () => {
    assert.equal(parseRetryAfterMs("120"), 120_000);
    assert.equal(parseRetryAfterMs("999999"), 60 * 60_000);
    assert.equal(parseRetryAfterMs(null, 5000), 5000);
    assert.equal(parseRetryAfterMs("invalid", 5000), 5000);

    const futureDate = new Date(Date.now() + 300_000).toUTCString();
    const parsed = parseRetryAfterMs(futureDate, 5000);
    assert.ok(parsed > 250_000 && parsed <= 305_000);
  });

  it("formats currency, countdowns, colors, and ISO timestamps", () => {
    assert.equal(formatCurrency(12.5), "$12.50");
    assert.equal(formatCurrency(150), "$150");
    assert.equal(formatCountdown("2026-12-29T14:30:00Z", Date.parse("2026-12-29T12:00:00Z")), "2h 30m");
    assert.equal(formatCountdown("2026-12-29T11:00:00Z", Date.parse("2026-12-29T12:00:00Z")), "Resetting soon");
    assert.equal(safeIsoFromUnknown(1_700_000_000), new Date(1_700_000_000_000).toISOString());

    const low = makePercentWindow({ id: "5h", label: "5h", fullLabel: "5h", usedPercent: 90 });
    assert.equal(formatWindowValue(low, true), "10%");
    assert.equal(formatWindowValue(low, false), "90%");
    assert.equal(getQuotaColor(low), "raycast-red");
  });
});

describe("Claude provider parsing", () => {
  it("formats local subscription plans and parses windows + extra_usage", () => {
    assert.equal(formatClaudePlan("max", "default_claude_max_20x"), "MAX 20X");
    assert.equal(formatClaudePlan("pro", undefined), "PRO");
    assert.equal(formatClaudePlan(undefined, undefined), undefined);

    const usage = parseClaudeUsageResponse(
      {
        five_hour: { utilization: 42, resets_at: "2026-12-29T17:00:00Z" },
        seven_day: { utilization: 18, resets_at: "2027-01-03T00:00:00Z" },
        extra_usage: { is_enabled: true, used_credits: 1250, monthly_limit: 5000 },
      },
      "local-cli",
      "MAX 20X",
    );

    assert.equal(usage.status, "ok");
    assert.equal(usage.plan, "MAX 20X");
    assert.equal(usage.windows.length, 2);
    assert.equal(usage.windows[0].usedPercent, 42);
    assert.equal(usage.windows[0].windowDurationMs, 5 * 3600_000);
    assert.deepEqual(usage.metadata, [{ label: "Extra Usage", value: "$12.50 / $50.00" }]);
  });
});

describe("Cursor provider parsing", () => {
  it("parses RPC usage including spendLimitUsage metadata", () => {
    const usage = parseRpcUsage(
      {
        billingCycleEnd: "2027-01-15T00:00:00Z",
        planUsage: {
          includedSpend: 1200,
          limit: 2000,
          remaining: 800,
          totalPercentUsed: 60,
          autoPercentUsed: 25,
        },
        spendLimitUsage: {
          overallSpend: 450,
          overallLimit: 5000,
        },
      },
      "local-app",
    );

    assert.equal(usage.status, "ok");
    assert.equal(usage.windows.length, 2);
    assert.equal(usage.windows[0].remaining, 8);
    assert.deepEqual(usage.metadata, [{ label: "On-Demand Spend", value: "$4.50 / $50.00" }]);
  });

  it("parses usage summary with membership type", () => {
    const usage = parseUsageSummary(
      {
        membershipType: "pro",
        billingCycleEnd: "2027-01-15T00:00:00Z",
        individualUsage: {
          plan: { used: 500, limit: 2000, remaining: 1500, totalPercentUsed: 25 },
        },
      },
      "api-key",
    );

    assert.equal(usage.status, "ok");
    assert.equal(usage.plan, "PRO");
    assert.equal(usage.windows[0].remainingPercent, 75);
  });
});

describe("Antigravity CLI parser", () => {
  it("strips ANSI, parses remaining vs used, and extracts reset times", () => {
    const now = Date.parse("2026-12-29T12:00:00Z");
    const sample = [
      "\u001b[32m5-hour session: 65% remaining (resets in 2h 30m)\u001b[0m",
      "Weekly quota: 40% used",
      "  Resets in 3d 4h",
      "Monthly pool: 15% used · 2027-01-01T00:00:00Z",
    ].join("\n");

    const windows = parseAgyUsageOutput(sample, now);
    assert.equal(windows.length, 3);
    assert.equal(windows[0].id, "5h");
    assert.equal(windows[0].usedPercent, 35);
    assert.equal(windows[0].resetsAt, new Date(now + 150 * 60_000).toISOString());

    assert.equal(windows[1].id, "7d");
    assert.equal(windows[1].usedPercent, 40);
    assert.equal(windows[1].resetsAt, new Date(now + (3 * 24 + 4) * 3600_000).toISOString());

    assert.equal(windows[2].id, "monthly");
    assert.equal(windows[2].resetsAt, "2027-01-01T00:00:00.000Z");
  });
});

describe("credentialFingerprint isolation", () => {
  it("only changes for the provider whose credentials changed", () => {
    const base: ExtensionPrefs = {
      claudeToken: "c1",
      codexToken: "x1",
      codexAccountId: "acct1",
      openrouterApiKey: "or1",
    };
    const changedOpenRouter: ExtensionPrefs = { ...base, openrouterApiKey: "or2" };
    const changedCodexAcct: ExtensionPrefs = { ...base, codexAccountId: "acct2" };

    assert.equal(credentialFingerprint("claude", base), credentialFingerprint("claude", changedOpenRouter));
    assert.equal(credentialFingerprint("codex", base), credentialFingerprint("codex", changedOpenRouter));
    assert.notEqual(credentialFingerprint("openrouter", base), credentialFingerprint("openrouter", changedOpenRouter));

    assert.notEqual(credentialFingerprint("codex", base), credentialFingerprint("codex", changedCodexAcct));
    assert.equal(credentialFingerprint("claude", base), credentialFingerprint("claude", changedCodexAcct));
  });
});
