import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  addAccountRpc,
  listAccountsRpc,
  removeAccountRpc,
  switchAccountRpc,
  switchStatusRpc,
  worstUsedPct,
  type AccountView,
  type AccountsPayload,
  type QuotaWindow,
  type SwitchStatus,
} from "../shared/accounts.js";
import { accountsSettings } from "../shared/settings.js";

const QUERY_KEY = ["agy-accounts", "list"] as const;

export function useAccountsQuery(live = true) {
  void live;
  const list = useRpc(listAccountsRpc);
  return useQuery({
    queryKey: QUERY_KEY,
    queryFn: () => list({}),
    staleTime: Number.POSITIVE_INFINITY,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    refetchOnMount: false,
    refetchOnReconnect: false,
  });
}

export function useRefreshAccounts() {
  const list = useRpc(listAccountsRpc);
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => list({ refresh: true }),
    onSuccess: (payload: AccountsPayload) => {
      queryClient.setQueryData(QUERY_KEY, payload);
    },
  });
}

export type AutoRefreshEvent =
  | { kind: "start" }
  | { kind: "success"; at: Date }
  | { kind: "error"; message: string };

const autoRefreshListeners = new Set<(event: AutoRefreshEvent) => void>();
let autoRefreshInFlight = false;
let manualRefreshInFlight = false;
let lastAutoRefreshStartedAt = 0;

export function tryStartManualRefresh(): boolean {
  if (manualRefreshInFlight || autoRefreshInFlight) return false;
  manualRefreshInFlight = true;
  return true;
}

export function finishManualRefresh() {
  manualRefreshInFlight = false;
}

function emitAutoRefresh(event: AutoRefreshEvent) {
  for (const listener of [...autoRefreshListeners]) listener(event);
}

export function subscribeAutoRefresh(listener: (event: AutoRefreshEvent) => void): () => void {
  autoRefreshListeners.add(listener);
  return () => {
    autoRefreshListeners.delete(listener);
  };
}

function autoRefreshErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim() !== "") return error.message;
  return "刷新失败。";
}

export function useAutoRefresh(intervalMinutes: number) {
  const refresh = useRefreshAccounts();
  const mutationRef = useRef(refresh);
  mutationRef.current = refresh;

  useEffect(() => {
    if (intervalMinutes <= 0) return;
    const intervalMs = intervalMinutes * 60_000;
    const tick = () => {
      const now = Date.now();
      if (autoRefreshInFlight || manualRefreshInFlight) return;
      if (now - lastAutoRefreshStartedAt < intervalMs * 0.9) return;
      autoRefreshInFlight = true;
      lastAutoRefreshStartedAt = now;
      emitAutoRefresh({ kind: "start" });
      mutationRef.current
        .mutateAsync()
        .then(() => {
          emitAutoRefresh({ kind: "success", at: new Date() });
        })
        .catch((error: unknown) => {
          emitAutoRefresh({ kind: "error", message: autoRefreshErrorMessage(error) });
        })
        .finally(() => {
          autoRefreshInFlight = false;
        });
    };
    const timer = setInterval(tick, intervalMs);
    return () => clearInterval(timer);
  }, [intervalMinutes]);
}

export interface SwitchJobView {
  status: "idle" | "running" | "success" | "error";
  number: number | null;
  stage: string;
  message: string;
}

const IDLE_SWITCH_JOB: SwitchJobView = { status: "idle", number: null, stage: "", message: "" };
const SWITCH_POLL_MS = 800;

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function switchErrorMessage(error: unknown): string {
  return error instanceof Error && error.message.trim() !== "" ? error.message : "切换账号失败。";
}

export function useSwitchAccount() {
  const startSwitch = useRpc(switchAccountRpc);
  const readStatus = useRpc(switchStatusRpc);
  const list = useRpc(listAccountsRpc);
  const queryClient = useQueryClient();
  const [job, setJob] = useState<SwitchJobView>(IDLE_SWITCH_JOB);
  const mountedRef = useRef(true);
  const runRef = useRef(0);

  async function follow(run: number, number: number, initialStage: string): Promise<SwitchJobView | null> {
    let failures = 0;
    let status: SwitchStatus;
    for (;;) {
      if (!mountedRef.current || runRef.current !== run) return null;
      try {
        status = await readStatus({});
        failures = 0;
      } catch (error) {
        failures++;
        if (failures >= 5) throw error;
        await wait(SWITCH_POLL_MS);
        continue;
      }
      if (!mountedRef.current || runRef.current !== run) return null;
      if (status.status !== "running") break;
      setJob({
        status: "running",
        number: status.number ?? number,
        stage: status.stage || initialStage,
        message: status.message,
      });
      await wait(SWITCH_POLL_MS);
    }
    const finalJob: SwitchJobView = {
      status: status.status === "success" ? "success" : "error",
      number: status.number ?? number,
      stage: status.stage,
      message: status.message,
    };
    if (finalJob.status === "success") {
      try {
        const payload = await list({});
        if (!mountedRef.current || runRef.current !== run) return null;
        queryClient.setQueryData(QUERY_KEY, payload);
      } catch {
        // The switch succeeded; a stale list only delays the active badge update.
      }
      if (!mountedRef.current || runRef.current !== run) return null;
    }
    setJob(finalJob);
    return finalJob;
  }

  useEffect(() => {
    mountedRef.current = true;
    const run = ++runRef.current;
    void (async () => {
      try {
        const status = await readStatus({});
        if (
          !mountedRef.current ||
          runRef.current !== run ||
          status.status !== "running" ||
          status.number === null
        ) {
          return;
        }
        setJob({
          status: "running",
          number: status.number,
          stage: status.stage,
          message: status.message,
        });
        await follow(run, status.number, status.stage || "正在切换账号…");
      } catch {
        // No active switch could be read; the screen still works without resuming.
      }
    })();
    return () => {
      mountedRef.current = false;
      runRef.current++;
    };
  }, []);

  const switchTo = async (number: number): Promise<{ ok: boolean; message: string }> => {
    const run = ++runRef.current;
    setJob({ status: "running", number, stage: "正在启动切换…", message: "" });
    try {
      const started = await startSwitch({ number });
      if (!mountedRef.current || runRef.current !== run) {
        return { ok: false, message: "切换仍在后台进行，请稍后在插件页查看结果。" };
      }
      if (!started.ok || !started.started) {
        const message = started.message.trim() === "" ? "切换账号失败。" : started.message;
        setJob(started.ok ? IDLE_SWITCH_JOB : { status: "error", number, stage: "", message });
        return { ok: false, message };
      }
      const finalJob = await follow(run, number, started.message);
      if (finalJob === null) {
        return { ok: false, message: "切换仍在后台进行，请稍后在插件页查看结果。" };
      }
      if (finalJob.status === "success") {
        return {
          ok: true,
          message: finalJob.message.trim() === "" ? `已切换到账号 ${number}。` : finalJob.message,
        };
      }
      return { ok: false, message: finalJob.message.trim() === "" ? "切换账号失败。" : finalJob.message };
    } catch (error) {
      const message = switchErrorMessage(error);
      if (mountedRef.current && runRef.current === run) {
        setJob({ status: "error", number, stage: "", message });
      }
      return { ok: false, message };
    }
  };

  return {
    switchTo,
    job,
    isPending: job.status === "running",
    pendingNumber: job.status === "running" ? job.number : null,
  };
}

export interface AddAccountInput {
  slot?: number;
  expectedEmail?: string;
  restoreActive?: number | null;
}

export function useAddAccount() {
  const add = useRpc(addAccountRpc);
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: AddAccountInput) => add(input),
    onSuccess: (result) => {
      queryClient.setQueryData(QUERY_KEY, result.payload);
    },
  });
}

export function useRemoveAccount() {
  const remove = useRpc(removeAccountRpc);
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (number: number) => remove({ number }),
    onSuccess: (result) => {
      queryClient.setQueryData(QUERY_KEY, result.payload);
    },
  });
}

export function activeAccount(payload: AccountsPayload | undefined): AccountView | null {
  if (payload === undefined) return null;
  return payload.accounts.find((account) => account.active) ?? null;
}

export function shortLabel(account: AccountView | null): string {
  if (account === null) return "agy 账号";
  return `账号${account.number}`;
}

export function windowTone(
  window: QuotaWindow,
  colors: { statusSuccess: string; statusWarning: string; statusDanger: string },
): string {
  if (window.usedPct === null) return colors.statusWarning;
  if (window.usedPct > 90) return colors.statusDanger;
  if (window.usedPct >= 70) return colors.statusWarning;
  return colors.statusSuccess;
}

export function windowText(window: QuotaWindow): string {
  if (window.disabled) return "不适用";
  if (window.usedPct === null || window.remainingPct === null) return "未知";
  return `已用 ${window.usedPct}% · 剩余 ${window.remainingPct}%`;
}

export function worstWindow(account: AccountView): QuotaWindow | null {
  let worst: QuotaWindow | null = null;
  for (const pool of account.pools) {
    for (const window of pool.windows) {
      if (window.disabled || window.usedPct === null) continue;
      if (worst === null || (worst.usedPct ?? 0) < window.usedPct) worst = window;
    }
  }
  return worst;
}

export function worstText(account: AccountView | null): string {
  const worst = account === null ? null : worstUsedPct(account);
  return worst === null ? "" : `已用 ${worst}%`;
}

export function resetText(iso: string | null): string {
  if (iso === null) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const diff = ms - Date.now();
  if (diff <= 0) return "即将重置";
  const minutes = Math.round(diff / 60_000);
  if (minutes < 60) return `${minutes} 分钟后重置`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return `${hours} 小时后重置`;
  return `${Math.round(hours / 24)} 天后重置`;
}

export function ageText(iso: string | null): string {
  if (iso === null) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const minutes = Math.max(0, Math.round((Date.now() - ms) / 60_000));
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return `${hours} 小时前`;
  return `${Math.round(hours / 24)} 天前`;
}

export function shortReset(iso: string | null): string {
  if (iso === null) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const diff = ms - Date.now();
  if (diff <= 0) return "即将重置";
  const minutes = Math.round(diff / 60_000);
  if (minutes < 60) return `${minutes}m 后重置`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return `${hours}h 后重置`;
  return `${Math.round(hours / 24)}d 后重置`;
}

export type QuotaDisplay = "used" | "remaining";

export function displayPct(
  window: QuotaWindow,
  mode: QuotaDisplay,
): number | null {
  return mode === "used" ? window.usedPct : window.remainingPct;
}

export function useQuotaDisplay(): QuotaDisplay {
  const settings = useSettings(accountsSettings);
  return settings.status === "ready" ? settings.values.displayMode : "used";
}

/** The Gemini weekly window is the headline number the CLI and Paseo's Usage screen show. */
export function primaryWindow(account: AccountView | null): QuotaWindow | null {
  if (account === null) return null;
  const gemini = account.pools.find((pool) => pool.id === "gemini");
  const candidates = [
    gemini?.windows.find((window) => window.id === "weekly"),
    gemini?.windows.find((window) => window.id === "5h"),
    ...account.pools.flatMap((pool) => pool.windows),
  ];
  for (const window of candidates) {
    if (window !== undefined && window !== null && !window.disabled && window.usedPct !== null) {
      return window;
    }
  }
  return null;
}

export function primaryText(account: AccountView | null, mode: QuotaDisplay): string {
  const window = primaryWindow(account);
  if (window === null) return "";
  const pct = displayPct(window, mode);
  if (pct === null) return "";
  const rounded = Math.round(pct);
  return mode === "used" ? `已使用 ${rounded}%` : `剩余 ${rounded}%`;
}
