import {
  hashAccountKey,
  toneFromUsedPct,
  type UsageAccount,
  type UsageReport,
  type UsageScope,
  type UsageWindow,
} from "@getpaseo/plugin/server/usage";
import { z } from "zod";
import type { QuotaPool } from "../shared/accounts.js";
import { locateAswap, readAswapList } from "./aswap.js";
import { osPaths } from "./paths.js";
import { getSnapshot } from "./snapshots.js";

export const usageInputSchema = z.object({ email: z.string() });

const POOL_LABELS: Record<"gemini" | "3p", { label: string; short: string }> = {
  gemini: { label: "Gemini", short: "Gemini" },
  "3p": { label: "Claude / GPT", short: "3P" },
};

const WINDOW_META: Record<"5h" | "weekly", { short: string; durationSeconds: number }> = {
  "5h": { short: "5h", durationSeconds: 5 * 60 * 60 },
  weekly: { short: "wk", durationSeconds: 7 * 24 * 60 * 60 },
};

function windowsFromPools(pools: QuotaPool[]): UsageWindow[] {
  const windows: UsageWindow[] = [];
  for (const pool of pools) {
    const meta = POOL_LABELS[pool.id];
    for (const window of pool.windows) {
      if (window.disabled) continue;
      if (window.usedPct === null && window.remainingPct === null) continue;
      const windowMeta = WINDOW_META[window.id];
      windows.push({
        id: `${pool.id}-${window.id}`,
        label: `${meta.label} · ${window.label}`,
        shortLabel: `${meta.short} ${windowMeta.short}`,
        summary: window.id === "weekly",
        usedPct: window.usedPct,
        remainingPct: window.remainingPct,
        resetsAt: window.resetsAt,
        durationSeconds: windowMeta.durationSeconds,
        tone: toneFromUsedPct(window.usedPct),
      });
    }
  }
  return windows;
}

export async function discover(scope: UsageScope): Promise<UsageAccount[]> {
  if (scope.kind !== "global") return [];
  const paths = osPaths();
  const binary = await locateAswap(paths);
  if (binary === null) return [];
  try {
    const list = await readAswapList(binary);
    return list.accounts.map((account) => ({
      key: hashAccountKey(`antigravity:${account.email.toLowerCase()}`),
      label: account.alias !== null && account.alias !== undefined && account.alias !== ""
        ? `${account.alias} (${account.email})`
        : account.email,
      harness: "agy",
      provider: "agycli",
      input: { email: account.email },
    }));
  } catch {
    return [];
  }
}

export async function fetchUsage(input: unknown): Promise<UsageReport> {
  const parsed = usageInputSchema.safeParse(input);
  if (!parsed.success) return { status: "error", error: "Invalid Antigravity account input." };
  const paths = osPaths();
  const snapshot = await getSnapshot(parsed.data.email, paths);
  if (snapshot === null) {
    return {
      status: "error",
      error: "这个账号还没有额度缓存。打开 Antigravity 账号页，点右上角刷新即可读取。",
    };
  }
  const windows = windowsFromPools(snapshot.pools);
  if (windows.length === 0) {
    return { status: "unavailable", problem: { kind: "no_quota", detail: "没有可显示的额度窗口。" } };
  }
  return {
    status: "available",
    ...(snapshot.planLabel !== null ? { planLabel: snapshot.planLabel } : {}),
    observedAt: snapshot.at,
    windows,
  };
}
