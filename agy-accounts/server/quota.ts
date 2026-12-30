import { execCommand } from "@getpaseo/plugin/server";
import { z } from "zod";
import type { QuotaPool, QuotaWindow } from "../shared/accounts.js";
import { proxyChildEnv } from "./aswap.js";

const usageSchema = z.object({
  response: z.string().optional(),
  status: z.string().optional(),
  command: z
    .object({
      data: z
        .object({
          groups: z.array(
            z.object({
              name: z.string(),
              buckets: z.array(
                z.object({
                  id: z.string(),
                  name: z.string().optional(),
                  window: z.string().optional(),
                  remaining_fraction: z.number().nullish(),
                  reset_time: z.string().nullish(),
                  disabled: z.boolean().optional(),
                }),
              ),
            }),
          ),
        })
        .optional(),
    })
    .optional(),
});

export interface QuotaResult {
  status: "ok" | "error";
  pools: QuotaPool[];
  planLabel: string | null;
  message: string | null;
}

function groupPoolId(name: string): "gemini" | "3p" | null {
  const lower = name.toLowerCase();
  if (lower.includes("claude") || lower.includes("gpt")) return "3p";
  if (lower.includes("gemini")) return "gemini";
  return null;
}

function windowId(raw: string | undefined, bucketId: string): "5h" | "weekly" | null {
  const value = (raw ?? "").toLowerCase();
  const id = bucketId.toLowerCase();
  if (value === "5h" || value.includes("5h") || value.includes("5-hour") || id.includes("5h")) {
    return "5h";
  }
  if (
    value === "weekly" ||
    value.includes("week") ||
    value === "7d" ||
    id.includes("weekly") ||
    id.includes("week") ||
    id.includes("7d")
  ) {
    return "weekly";
  }
  return null;
}

function windowFromFraction(
  id: "5h" | "weekly",
  remainingFraction: number | null,
  resetsAt: string | null,
  disabled: boolean,
): QuotaWindow {
  const remainingPct =
    remainingFraction === null ? null : Math.max(0, Math.min(100, Math.round(remainingFraction * 100)));
  const usedPct = remainingPct === null ? null : Math.max(0, Math.min(100, 100 - remainingPct));
  return {
    id,
    label: id === "5h" ? "5 小时" : "每周",
    usedPct,
    remainingPct,
    resetsAt,
    disabled,
  };
}

export function parseAgyUsage(raw: string): QuotaPool[] | null {
  let document: unknown;
  try {
    document = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = usageSchema.safeParse(document);
  if (!parsed.success) return null;
  const groups = parsed.data.command?.data?.groups;
  if (groups === undefined) return null;

  const pools: QuotaPool[] = [];
  for (const group of groups) {
    const id = groupPoolId(group.name);
    if (id === null) continue;
    const windows: QuotaWindow[] = [];
    for (const bucket of group.buckets) {
      const wId = windowId(bucket.window, bucket.id);
      if (wId === null) continue;
      const fraction =
        typeof bucket.remaining_fraction === "number" && Number.isFinite(bucket.remaining_fraction)
          ? bucket.remaining_fraction
          : null;
      windows.push(
        windowFromFraction(
          wId,
          fraction,
          typeof bucket.reset_time === "string" && bucket.reset_time !== "" ? bucket.reset_time : null,
          bucket.disabled === true,
        ),
      );
    }
    if (windows.length === 0) continue;
    windows.sort((a, b) => (a.id === "5h" ? -1 : 1) - (b.id === "5h" ? -1 : 1));
    pools.push({ id, label: id === "gemini" ? "Gemini" : "Claude / GPT", windows });
  }
  return pools.length === 0 ? null : pools;
}

/** Text fallback for an agy version that cannot print usage JSON. */
function parseAgyUsageText(raw: string): QuotaPool[] | null {
  const pools: QuotaPool[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const match = /^(Gemini Models|Claude and GPT models)\t([^\t]*)\t([^\t]*)\t?(.*)$/.exec(line);
    if (match === null) continue;
    const id = groupPoolId(match[1] ?? "");
    if (id === null) continue;
    const bucketName = match[2] ?? "";
    const wId = windowId(bucketName, "");
    if (wId === null) continue;
    const value = (match[3] ?? "").trim();
    const disabled = value === "disabled";
    const remaining = disabled ? NaN : Number(value.replace("%", ""));
    const window = windowFromFraction(
      wId,
      Number.isFinite(remaining) ? Math.max(0, Math.min(100, remaining)) / 100 : null,
      (match[4] ?? "").trim() === "" ? null : (match[4] ?? "").trim(),
      disabled,
    );
    let pool = pools.find((entry) => entry.id === id);
    if (pool === undefined) {
      pool = { id, label: id === "gemini" ? "Gemini" : "Claude / GPT", windows: [] };
      pools.push(pool);
    }
    pool.windows.push(window);
  }
  return pools.length === 0 ? null : pools;
}

export async function fetchActiveQuota(
  agyBinary: string,
  proxy: string | null,
  timeoutMs = 30_000,
): Promise<QuotaResult> {
  let stdout: string;
  try {
    const result = await execCommand(agyBinary, ["usage", "--json"], {
      encoding: "utf8",
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      env: proxyChildEnv(proxy),
    });
    stdout = result.stdout;
  } catch (error) {
    const record = typeof error === "object" && error !== null ? (error as Record<string, unknown>) : {};
    const stderr = typeof record.stderr === "string" ? record.stderr.trim() : "";
    const message = stderr !== "" ? stderr : error instanceof Error ? error.message : "读取 agy 额度失败。";
    return { status: "error", pools: [], planLabel: null, message };
  }

  const pools = parseAgyUsage(stdout) ?? parseAgyUsageText(stdout);
  if (pools === null) {
    return {
      status: "error",
      pools: [],
      planLabel: null,
      message: "agy usage 没有返回可识别的额度数据，请确认已登录。",
    };
  }
  return { status: "ok", pools, planLabel: null, message: null };
}
