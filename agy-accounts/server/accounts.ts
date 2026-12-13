import type { AccountView, AccountsPayload, RunningInstanceView } from "../shared/accounts.js";
import { AswapError, locateAgy, locateAswap, readAswapList } from "./aswap.js";
import { osPaths, type OsPaths } from "./paths.js";
import { resolveProxy } from "./proxy.js";
import { fetchActiveQuota, type QuotaResult } from "./quota.js";
import { getDirectQuota } from "./direct.js";
import { getSnapshot, saveSnapshot, type SnapshotEntry } from "./snapshots.js";

const ASWAP_INSTALL_HINT =
  "未找到 aswap。安装 antigravity-swap 后即可在 Paseo 内切换账号：uv tool install antigravity-swap（或从 GitHub Releases 下载 aswap.exe）。";

function emptyPayload(installHint: string | null, error: string | null): AccountsPayload {
  return {
    available: installHint === null,
    installHint,
    error,
    backend: null,
    activeNumber: null,
    accounts: [],
    runningInstances: [],
    fetchedAt: new Date().toISOString(),
    refreshedAt: null,
  };
}

function mapInstances(
  raw: readonly { pid: number; mode: string; cwd: string; accountNumber?: number | null }[],
): RunningInstanceView[] {
  return raw.map((entry) => ({
    pid: entry.pid,
    mode: entry.mode,
    cwd: entry.cwd,
    accountNumber: entry.accountNumber ?? null,
  }));
}

function viewFromSnapshot(
  base: Pick<AccountView, "number" | "email" | "alias" | "active" | "disabled">,
  snapshot: SnapshotEntry,
): AccountView {
  return {
    ...base,
    usageStatus: "ok",
    usageError: null,
    planLabel: snapshot.planLabel,
    pools: snapshot.pools,
    checkedAt: snapshot.at,
  };
}

export async function loadAccounts(refresh: boolean): Promise<AccountsPayload> {
  const paths: OsPaths = osPaths();
  const binary = await locateAswap(paths);
  if (binary === null) return emptyPayload(ASWAP_INSTALL_HINT, null);

  try {
    const list = await readAswapList(binary);
    const activeNumber =
      list.activeAccountNumber ?? list.accounts.find((account) => account.active === true)?.number ?? null;
    const activeAccount = list.accounts.find((account) => account.number === activeNumber) ?? null;

    let live: QuotaResult | null = null;
    let liveCheckedAt: string | null = null;
    if (refresh) {
      const agyBinary = await locateAgy(paths);
      if (agyBinary === null) {
        return emptyPayload(null, "未找到 agy 可执行文件，无法读取额度。");
      }
      const proxy = await resolveProxy();
      const [activeLive, direct] = await Promise.all([
        activeAccount === null ? Promise.resolve(null) : fetchActiveQuota(agyBinary, proxy),
        getDirectQuota(proxy, Date.now(), true).catch(() => null),
      ]);
      live = activeLive;
      if (live !== null && activeAccount !== null && live.status === "ok") {
        const saved = await saveSnapshot(activeAccount.email, live.pools, live.planLabel, paths);
        liveCheckedAt = saved.at;
      }
      if (direct !== null) {
        const matched = list.accounts.find(
          (account) =>
            account.email.toLowerCase() === direct.email.toLowerCase() && account.number !== activeNumber,
        );
        if (matched !== undefined) {
          await saveSnapshot(matched.email, direct.pools, null, paths);
        }
      }
    }

    const nowIso = new Date().toISOString();
    const accounts: AccountView[] = await Promise.all(
      list.accounts.map(async (account): Promise<AccountView> => {
        const base = {
          number: account.number,
          email: account.email,
          alias: account.alias ?? null,
          active: account.number === activeNumber,
          disabled: account.disabled === true,
        };
        if (refresh && account.number === activeNumber && live !== null) {
          if (live.status === "error") {
            return { ...base, usageStatus: "error", usageError: live.message, planLabel: null, pools: [], checkedAt: null };
          }
          return {
            ...base,
            usageStatus: "ok",
            usageError: null,
            planLabel: live.planLabel,
            pools: live.pools,
            checkedAt: liveCheckedAt ?? nowIso,
          };
        }
        const snapshot = await getSnapshot(account.email, paths);
        if (snapshot === null) {
          return {
            ...base,
            usageStatus: "unknown",
            usageError: "还没有额度缓存，点右上角刷新即会读取。",
            planLabel: null,
            pools: [],
            checkedAt: null,
          };
        }
        return viewFromSnapshot(base, snapshot);
      }),
    );

    return {
      available: true,
      installHint: null,
      error: null,
      backend: list.backend ?? null,
      activeNumber,
      accounts,
      runningInstances: mapInstances(list.runningInstances ?? []),
      fetchedAt: nowIso,
      refreshedAt: accounts.find((account) => account.active)?.checkedAt ?? null,
    };
  } catch (error) {
    return emptyPayload(
      null,
      error instanceof AswapError ? error.message : error instanceof Error ? error.message : "读取 aswap 账号失败。",
    );
  }
}
