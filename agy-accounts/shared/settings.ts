import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const DEFAULT_REFRESH_INTERVAL_MINUTES = 30;

export function formatRefreshInterval(minutes: number): string {
  if (minutes <= 0) return "已关闭";
  if (minutes < 60) return `每 ${minutes} 分钟`;
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return `每 ${hours} 小时`;
  }
  return `每 ${minutes} 分钟`;
}

export const accountsSettings = defineSettings({
  id: "display",
  scope: "host",
  version: 1,
  schema: z.object({
    displayMode: z.enum(["used", "remaining"]).default("used"),
    refreshIntervalMinutes: z
      .number()
      .int()
      .min(0)
      .max(24 * 60)
      .default(DEFAULT_REFRESH_INTERVAL_MINUTES),
  }),
});
