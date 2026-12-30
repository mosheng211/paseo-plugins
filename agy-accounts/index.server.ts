import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { RpcInput } from "@getpaseo/plugin";
import {
  addAccountRpc,
  listAccountsRpc,
  loginCommandRpc,
  switchAccountRpc,
  type AccountsPayload,
} from "./shared/accounts.js";
import { loadAccounts } from "./server/accounts.js";
import {
  AswapError,
  locateAgy,
  locateAswap,
  proxyChildEnv,
  runAswap,
  switchAccount,
} from "./server/aswap.js";
import { osPaths } from "./server/paths.js";
import { resolveProxy } from "./server/proxy.js";
import { selectFastestNode, startClashWatcher } from "./server/clash.js";
import { accountsSettings } from "./shared/settings.js";
import { discover, fetchUsage, usageInputSchema } from "./server/usage-source.js";

interface ActionOutput {
  ok: boolean;
  message: string;
  payload: AccountsPayload;
}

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
  return loadAccounts(input.refresh === true);
}

async function handleSwitch(input: RpcInput<typeof switchAccountRpc>): Promise<ActionOutput> {
  const paths = osPaths();
  const binary = await locateAswap(paths);
  if (binary === null) {
    return { ok: false, message: "未找到 aswap，无法切换账号。", payload: await loadAccounts(false) };
  }
  try {
    const proxy = await resolveProxy();
    await selectFastestNode({ force: true });
    const message = await switchAccount(binary, input.number, proxy);
    return { ok: true, message, payload: await loadAccounts(false) };
  } catch (error) {
    return {
      ok: false,
      message: errorMessage(error, "切换账号失败。"),
      payload: await loadAccounts(false),
    };
  }
}

async function handleLoginCommand(
  input: RpcInput<typeof loginCommandRpc>,
): Promise<{ ok: boolean; command: string | null; args: string[]; message: string | null }> {
  void input;
  const paths = osPaths();
  const agy = await locateAgy(paths);
  if (agy === null) {
    return { ok: false, command: null, args: [], message: "未找到 agy 可执行文件。" };
  }
  const proxy = await resolveProxy();
  await selectFastestNode({ force: true });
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
  return { ok: true, command: "/bin/sh", args: ["-lc", script], message: null };
}

async function handleAdd(input: RpcInput<typeof addAccountRpc>): Promise<ActionOutput> {
  void input;
  const paths = osPaths();
  const binary = await locateAswap(paths);
  if (binary === null) {
    return { ok: false, message: "未找到 aswap，无法保存账号。", payload: await loadAccounts(false) };
  }
  try {
    const proxy = await resolveProxy();
    await selectFastestNode({ force: true });
    const stdout = await runAswap(binary, ["add"], {
      timeoutMs: 120_000,
      env: proxyChildEnv(proxy),
    });
    const message = firstLine(stdout);
    return {
      ok: true,
      message: message === "" ? "已保存当前 agy 登录。" : message,
      payload: await loadAccounts(false),
    };
  } catch (error) {
    return {
      ok: false,
      message: errorMessage(error, "保存账号失败。"),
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
  server.handle(loginCommandRpc, handleLoginCommand);
  server.handle(addAccountRpc, handleAdd);
  const stopClashWatcher = startClashWatcher();
  return () => {
    stopClashWatcher();
  };
}
