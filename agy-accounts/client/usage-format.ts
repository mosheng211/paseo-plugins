import { useEffect, useState } from "react";
import type { QuotaDisplay } from "./accounts";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

type DurationUnit = "minutes" | "hours" | "days";
type RelativeDuration =
  | { kind: "now" }
  | { kind: "remaining"; parts: { unit: DurationUnit; count: number }[] };

function clampPct(value: number): number {
  return Math.max(0, Math.min(100, value));
}

export function formatPct(value: number): string {
  return `${Math.round(clampPct(value))}%`;
}

export function formatDisplayPct(value: number, displayAs: QuotaDisplay): string {
  const percentage = formatPct(value);
  return displayAs === "used" ? `已使用 ${percentage}` : `剩余 ${percentage}`;
}

function relativeDuration(iso: string, now: number): RelativeDuration | null {
  const diffMs = new Date(iso).getTime() - now;
  if (!Number.isFinite(diffMs)) return null;
  if (diffMs <= 0) return { kind: "now" };
  const days = Math.floor(diffMs / DAY_MS);
  const hours = Math.floor((diffMs % DAY_MS) / HOUR_MS);
  const minutes = Math.floor((diffMs % HOUR_MS) / MINUTE_MS);
  if (days === 1 && hours === 0) return { kind: "remaining", parts: [{ unit: "hours", count: 24 }] };
  if (days > 0) {
    return {
      kind: "remaining",
      parts:
        hours > 0
          ? [
              { unit: "days", count: days },
              { unit: "hours", count: hours },
            ]
          : [{ unit: "days", count: days }],
    };
  }
  if (hours > 0) {
    return {
      kind: "remaining",
      parts:
        minutes > 0
          ? [
              { unit: "hours", count: hours },
              { unit: "minutes", count: minutes },
            ]
          : [{ unit: "hours", count: hours }],
    };
  }
  return { kind: "remaining", parts: [{ unit: "minutes", count: minutes }] };
}

function formatPart(part: { unit: DurationUnit; count: number }): string {
  if (part.unit === "days") return `${part.count}天`;
  if (part.unit === "hours") return `${part.count}小时`;
  return `${part.count}分钟`;
}

function formatDuration(duration: Extract<RelativeDuration, { kind: "remaining" }>): string {
  return duration.parts.map(formatPart).join("");
}

export function formatResetLabel(iso: string | null, now: number): string | null {
  if (iso === null) return null;
  const rel = relativeDuration(iso, now);
  if (rel === null) return null;
  if (rel.kind === "now") return "正在重置";
  return `将在 ${formatDuration(rel)}后重置`;
}

function localDayStart(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function formatResetTime(iso: string | null, now: number): string | null {
  if (iso === null) return null;
  const at = new Date(iso);
  const diffMs = at.getTime() - now;
  if (!Number.isFinite(diffMs) || diffMs <= 0) return null;
  const time = at.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const dayDiff = Math.round((localDayStart(at) - localDayStart(new Date(now))) / DAY_MS);
  if (dayDiff === 0) return time;
  if (dayDiff <= 6) {
    const weekday = at.toLocaleDateString("zh-CN", { weekday: "short" });
    return `${weekday} ${time}`;
  }
  const date = at.toLocaleDateString("zh-CN", { weekday: "short", month: "short", day: "numeric" });
  return `${date} ${time}`;
}

export function formatAgo(iso: string | null, now: number): string | null {
  if (iso === null) return null;
  const diffMs = now - new Date(iso).getTime();
  if (!Number.isFinite(diffMs)) return null;
  if (diffMs < MINUTE_MS) return "刚刚";
  const diffMinutes = Math.floor(diffMs / MINUTE_MS);
  const diffHours = Math.floor(diffMinutes / 60);
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays > 0) return `${diffDays}天前`;
  if (diffHours > 0) return `${diffHours}小时前`;
  return `${diffMinutes}分钟前`;
}

export function formatFreshness(iso: string | null, now: number): string | null {
  const ago = formatAgo(iso, now);
  return ago === null ? null : `更新于 ${ago}`;
}

export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
