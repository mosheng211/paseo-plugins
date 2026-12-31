import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { RpcInput } from "@getpaseo/plugin";
import {
  addAccountRpc,
  listAccountsRpc,
  loginCommandRpc,
  removeAccountRpc,
  switchAccountRpc,
  switchStatusRpc,
  type AccountsPayload,
  type SwitchStatus,
} from "./shared/accounts.js";
import { loadAccounts } from "./server/accounts.js";
import {
  AswapError,
  locateAgy,
  locateAswap,
  proxyChildEnv,
  readAswapList,
  runAswap,
  switchAccount,
} from "./server/aswap.js";
import { osPaths } from "./server/paths.js";
import { resolveProxy } from "./server/proxy.js";
import {
  markNodeBlocked,
  rankClashNodes,
  selectClashNode,
  selectFastestNode,
  setClashWatcherPaused,
  startClashWatcher,
} from "./server/clash.js";
import { accountsSettings } from "./shared/settings.js";
import { discover, fetchUsage, usageInputSchema } from "./server/usage-source.js";

const MAX_SWITCH_NODES = 3;

interface SwitchJob {
  status: "running" | "success" | "error";
  number: number;
  stage: string;
  message: string;
  updatedAt: string;
}

let switchJob: SwitchJob | null = null;

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof AswapError) return error.message;
  if (error instanceof Error && error.message.trim() !== "") return error.message;
  return fallback;
}

function firstLine(stdout: string): string {
  return stdout
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")
    .join(" ");
}

async function handleList(input: RpcInput<typeof listAccountsRpc>): Promise<AccountsPayload> {
  const refresh = input.refresh === true && switchJob?.status !== "running";
  return loadAccounts(refresh);
}

function isEligibilityFailure(message: string): boolean {
  return /not eligible for Antigravity|not currently available in your location|Eligibility check failed|Verify your account/i.test(
    message,
  );
}

function isQuarantineFailure(message: string): boolean {
  return /is quarantined|quarantined until/i.test(message);
}

const GOOGLE_COUNTRY_FORM_URL =
  "https://policies.google.com/country-association-form?source=policies-site";
const LOCATION_FIX_GUIDANCE =
  `当前地区不支持 Antigravity，请到这个地址更换账号地区：${GOOGLE_COUNTRY_FORM_URL} （中国大陆、香港、澳门等不在支持范围；即使账号是 Google AI Pro / Ultra 会员也一样，与 Clash 节点和插件无关）。请用浏览器登录该 Google 账号，改为美国、日本、新加坡等支持地区，理由选「我经常旅行」，约 1 小时后生效，再重新登录该账号。`;

function updateSwitchJob(patch: Partial<SwitchJob>): void {
  if (switchJob === null) return;
  switchJob = { ...switchJob, ...patch, updatedAt: new Date().toISOString() };
}

async function finishSwitchSuccess(
  number: number,
  message: string,
  binary: string,
  proxy: string | null,
  force: boolean,
  failedNodes: string[],
): Promise<void> {
  if (force) {
    try {
      await runAswap(binary, ["limit", String(number), "--clear"], {
        timeoutMs: 20_000,
        env: proxyChildEnv(proxy),
      });
    } catch {
      // Clearing the quarantine flag is best-effort; the switch already succeeded.
    }
  }
  for (const node of failedNodes) {
    try {
      await markNodeBlocked(node);
    } catch {
      // Node blocking is only an optimization; ignore state write failures.
    }
  }
  updateSwitchJob({
    status: "success",
    stage: "",
    message: message.trim() === "" ? `已切换到账号 ${number}。` : message,
  });
}

async function runSwitchJob(number: number, binary: string, proxy: string | null): Promise<void> {
  const failedNodes: string[] = [];
  try {
    let force = false;
    try {
      const list = await readAswapList(binary);
      const target = list.accounts.find((account) => account.number === number);
      if (target === undefined) {
        updateSwitchJob({ status: "error", stage: "", message: `未找到账号 ${number}。` });
        return;
      }
      if (target.disabled === true) {
        updateSwitchJob({ status: "error", stage: "", message: `账号 ${number} 已停用。` });
        return;
      }
      if (target.active === true) {
        updateSwitchJob({ status: "success", stage: "", message: `账号 ${number} 已经是当前账号。` });
        return;
      }
      force = target.quarantined === true;
    } catch {
      // Listing is best-effort; continue with the switch attempt.
    }

    updateSwitchJob({ stage: "正在选择 Clash 节点…" });
    const ranking = await rankClashNodes().catch(() => null);
    const nodes = (ranking?.nodes ?? []).slice(0, MAX_SWITCH_NODES).map((entry) => entry.name);
    if (nodes.length === 0) {
      updateSwitchJob({ stage: `正在校验账号 ${number}…` });
      for (let retry = 0; retry < 2; retry++) {
        try {
          const message = await switchAccount(binary, number, proxy, { force });
          await finishSwitchSuccess(number, message, binary, proxy, force, failedNodes);
          return;
        } catch (error) {
          const message = errorMessage(error, "切换账号失败。");
          if (isQuarantineFailure(message) && !force) {
            force = true;
            continue;
          }
          updateSwitchJob({ status: "error", stage: "", message });
          return;
        }
      }
      return;
    }

    let lastError = "";
    for (let index = 0; index < nodes.length; index++) {
      const node = nodes[index]!;
      updateSwitchJob({
        stage: `正在校验账号 ${number}（节点 ${index + 1}/${nodes.length}：${node}）…`,
      });
      await selectClashNode(node).catch(() => false);
      for (let attemptOnNode = 0; attemptOnNode < 2; attemptOnNode++) {
        try {
          const message = await switchAccount(binary, number, proxy, { force });
          await finishSwitchSuccess(number, message, binary, proxy, force, failedNodes);
          return;
        } catch (error) {
          const message = errorMessage(error, "切换账号失败。");
          lastError = message;
          if (isQuarantineFailure(message) && !force) {
            force = true;
            continue;
          }
          if (isEligibilityFailure(message)) {
            failedNodes.push(node);
            break;
          }
          updateSwitchJob({ status: "error", stage: "", message });
          return;
        }
      }
    }

    // All tried nodes rejected the account: almost always the account's own login or
    // eligibility needs to be refreshed, so do not blacklist every Clash node.
    const nodeText = nodes.length === 1 ? nodes[0]! : `${nodes.length} 个 Clash 节点`;
    const locationBlocked = /not currently available in your location/i.test(lastError);
    const advice = locationBlocked
      ? `插件已自动尝试 ${nodeText}，返回结果相同：${LOCATION_FIX_GUIDANCE}`
      : `这通常是该账号的登录或资格需要重新验证，而不是节点问题：请在「添加账号」里重新登录该账号并点「保存当前登录」。`;
    updateSwitchJob({
      status: "error",
      stage: "",
      message: `账号 ${number} 在 ${nodeText}都未通过 Antigravity 位置资格校验。${advice}${lastError !== "" ? `（${lastError}）` : ""}`,
    });
  } catch (error) {
    updateSwitchJob({ status: "error", stage: "", message: errorMessage(error, "切换账号失败。") });
  }
}

async function handleSwitch(input: RpcInput<typeof switchAccountRpc>): Promise<{
  ok: boolean;
  started: boolean;
  message: string;
}> {
  if (switchJob?.status === "running") {
    return {
      ok: true,
      started: false,
      message: switchJob.number === input.number ? "切换正在进行中…" : `正在切换账号 ${switchJob.number}，请稍候。`,
    };
  }
  const paths = osPaths();
  const binary = await locateAswap(paths);
  if (binary === null) {
    return { ok: false, started: false, message: "未找到 aswap，无法切换账号。" };
  }
  let proxy: string | null = null;
  try {
    proxy = await resolveProxy();
  } catch {
    proxy = null;
  }
  switchJob = {
    status: "running",
    number: input.number,
    stage: "正在启动切换…",
    message: "",
    updatedAt: new Date().toISOString(),
  };
  void runSwitchJob(input.number, binary, proxy);
  return { ok: true, started: true, message: "已开始切换账号。" };
}

function handleSwitchStatus(): SwitchStatus {
  if (switchJob === null) {
    return { status: "idle", number: null, stage: "", message: "", updatedAt: null };
  }
  return { ...switchJob };
}

async function handleLoginCommand(
  input: RpcInput<typeof loginCommandRpc>,
): Promise<{ ok: boolean; command: string | null; args: string[]; message: string | null; node: string | null }> {
  void input;
  const paths = osPaths();
  const agy = await locateAgy(paths);
  if (agy === null) {
    return { ok: false, command: null, args: [], message: "未找到 agy 可执行文件。", node: null };
  }
  const proxy = await resolveProxy();
  const selection = await selectFastestNode({ force: true }).catch(() => null);
  const node = selection?.node ?? null;
  const quoted = agy.replace(/'/g, "''");
  if (paths.platform === "win32") {
    const script = [
      proxy === null ? null : `$env:HTTP_PROXY='${proxy}'`,
      proxy === null ? null : `$env:HTTPS_PROXY='${proxy}'`,
      proxy === null ? null : `$env:NO_PROXY='localhost,127.0.0.1'`,
      `& '${quoted}' login`,
    ]
      .filter((line): line is string => line !== null)
      .join("; ");
    return {
      ok: true,
      command: "powershell.exe",
      args: ["-NoProfile", "-NoExit", "-Command", script],
      message: null,
      node,
    };
  }
  const script = [
    proxy === null ? null : `HTTP_PROXY='${proxy}'`,
    proxy === null ? null : `HTTPS_PROXY='${proxy}'`,
    proxy === null ? null : `NO_PROXY='localhost,127.0.0.1'`,
    `'${quoted}' login`,
  ]
    .filter((line): line is string => line !== null)
    .join(" ");
  return { ok: true, command: "/bin/sh", args: ["-lc", script], message: null, node };
}

function translateAddError(message: string, slot: number | undefined): string {
  if (
    /not currently available in your location|UNSUPPORTED_LOCATION|not eligible for Antigravity/i.test(
      message,
    )
  ) {
    return `未保存：该账号未通过 Antigravity 地区资格校验（UNSUPPORTED_LOCATION）。${LOCATION_FIX_GUIDANCE}`;
  }
  if (slot === undefined) return message;
  if (/pass --force to overwrite/i.test(message)) {
    return `浏览器登录的 Google 账号与要重新登录的账号 #${slot} 不一致，未保存。请重新登录并在 Google 授权页选择账号 #${slot} 对应的 Google 账号。`;
  }
  const already = /is already account (\d+)/i.exec(message);
  if (already !== null) {
    return `浏览器登录的 Google 账号是 aswap 账号 #${already[1]}，与要重新登录的账号 #${slot} 不一致，未保存。请重新登录并在 Google 授权页选择账号 #${slot} 对应的 Google 账号。`;
  }
  return message;
}

async function tryRestoreActive(
  binary: string,
  restoreTo: number | null,
  proxy: string | null,
): Promise<string | null> {
  if (restoreTo === null) return null;
  try {
    const list = await readAswapList(binary);
    if (list.activeAccountNumber === restoreTo) return null;
    if (!list.accounts.some((account) => account.number === restoreTo)) return null;
    await runAswap(binary, ["switch", String(restoreTo), "--no-verify", "--force"], {
      timeoutMs: 30_000,
      env: proxyChildEnv(proxy),
    });
    return null;
  } catch (error) {
    return errorMessage(error, "切换失败");
  }
}

async function handleAdd(input: RpcInput<typeof addAccountRpc>): Promise<{
  ok: boolean;
  message: string;
  payload: AccountsPayload;
}> {
  const paths = osPaths();
  const binary = await locateAswap(paths);
  if (binary === null) {
    return { ok: false, message: "未找到 aswap，无法保存账号。", payload: await loadAccounts(false) };
  }
  let proxy: string | null = null;
  try {
    if (input.slot !== undefined) {
      const before = await readAswapList(binary);
      const target = before.accounts.find((account) => account.number === input.slot);
      if (target === undefined) {
        return {
          ok: false,
          message: `账号 #${input.slot} 不存在，可能已被删除。`,
          payload: await loadAccounts(false),
        };
      }
      if (input.expectedEmail !== undefined && target.email !== input.expectedEmail) {
        return {
          ok: false,
          message: `账号 #${input.slot} 的信息已变化，请刷新后重试。`,
          payload: await loadAccounts(false),
        };
      }
      if (before.activeAccountNumber !== null && before.activeAccountNumber !== input.slot) {
        const active = before.accounts.find((account) => account.number === before.activeAccountNumber);
        const restoreFailure = await tryRestoreActive(binary, input.restoreActive ?? null, null);
        const restoreNote =
          restoreFailure === null || input.restoreActive === null
            ? ""
            : `（未能恢复之前的当前账号 #${input.restoreActive}：${restoreFailure}）`;
        return {
          ok: false,
          message: `浏览器当前登录的是账号 #${before.activeAccountNumber}${active === undefined ? "" : `（${active.email}）`}，不是要重新登录的账号 #${input.slot}（${target.email}），未保存。请重新登录并在 Google 授权页切换为 ${target.email}。${restoreNote}`,
          payload: await loadAccounts(false),
        };
      }
    }
    proxy = await resolveProxy();
    await selectFastestNode({ force: true });
    const args = input.slot !== undefined ? ["add", "--slot", String(input.slot)] : ["add"];
    const stdout = await runAswap(binary, args, {
      timeoutMs: 120_000,
      env: proxyChildEnv(proxy),
    });
    if (input.slot !== undefined) {
      try {
        await runAswap(binary, ["limit", String(input.slot), "--clear"], {
          timeoutMs: 20_000,
          env: proxyChildEnv(proxy),
        });
      } catch {
        // Clearing the quarantine flag is best-effort; the re-login already succeeded.
      }
    }
    const saved = firstLine(stdout);
    const restoreFailure =
      input.slot !== undefined
        ? await tryRestoreActive(binary, input.restoreActive ?? null, proxy)
        : null;
    const restoreNote =
      restoreFailure === null
        ? ""
        : `（未能恢复之前的当前账号 #${input.restoreActive}：${restoreFailure}）`;
    return {
      ok: true,
      message: `${saved === "" ? "已保存当前 agy 登录。" : saved}${restoreNote}`,
      payload: await loadAccounts(false),
    };
  } catch (error) {
    const restoreFailure =
      input.slot !== undefined
        ? await tryRestoreActive(binary, input.restoreActive ?? null, proxy)
        : null;
    const base = translateAddError(errorMessage(error, "保存账号失败。"), input.slot);
    const restoreNote =
      restoreFailure === null
        ? ""
        : `（另外，未能恢复之前的当前账号 #${input.restoreActive}：${restoreFailure}）`;
    return {
      ok: false,
      message: `${base}${restoreNote}`,
      payload: await loadAccounts(false),
    };
  }
}

async function handleRemove(input: RpcInput<typeof removeAccountRpc>): Promise<{
  ok: boolean;
  message: string;
  payload: AccountsPayload;
}> {
  const paths = osPaths();
  const binary = await locateAswap(paths);
  if (binary === null) {
    return { ok: false, message: "未找到 aswap，无法删除账号。", payload: await loadAccounts(false) };
  }
  try {
    const list = await readAswapList(binary);
    const target = list.accounts.find((account) => account.number === input.number);
    if (target === undefined) {
      return {
        ok: false,
        message: `账号 #${input.number} 不存在。`,
        payload: await loadAccounts(false),
      };
    }
    await runAswap(binary, ["remove", String(input.number)], { timeoutMs: 20_000 });
    return {
      ok: true,
      message: `已删除账号 #${input.number}（${target.email}）。`,
      payload: await loadAccounts(false),
    };
  } catch (error) {
    return {
      ok: false,
      message: errorMessage(error, "删除账号失败。"),
      payload: await loadAccounts(false),
    };
  }
}

export default function contribute(server: PluginServerContext) {
  server.registerSettings(accountsSettings);
  server.registerUsageSource({
    id: "agy-accounts",
    label: "Antigravity 账号",
    icon: "icon.svg",
    providers: ["agycli", "antigravity"],
    input: usageInputSchema,
    refresh: "automatic",
    cacheTtlMs: 3_600_000,
    discover,
    fetch: fetchUsage,
  });
  server.handle(listAccountsRpc, handleList);
  server.handle(switchAccountRpc, handleSwitch);
  server.handle(switchStatusRpc, handleSwitchStatus);
  server.handle(loginCommandRpc, handleLoginCommand);
  server.handle(addAccountRpc, handleAdd);
  server.handle(removeAccountRpc, handleRemove);
  setClashWatcherPaused(() => switchJob?.status === "running");
  const stopClashWatcher = startClashWatcher();
  return () => {
    stopClashWatcher();
  };
}
