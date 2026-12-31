import { execCommand } from "@getpaseo/plugin/server";
import { z } from "zod";
import { agyBinaryCandidates, aswapBinaryCandidates, isFile, type OsPaths } from "./paths.js";

const rawAccountSchema = z.object({
  number: z.number().int(),
  email: z.string(),
  alias: z.string().nullish(),
  active: z.boolean().optional(),
  disabled: z.boolean().optional(),
  quarantined: z.boolean().optional(),
  quarantineReason: z.string().nullish(),
});

const rawInstanceSchema = z.object({
  pid: z.number().int(),
  mode: z.string(),
  cwd: z.string(),
  accountNumber: z.number().int().nullish(),
});

const rawListSchema = z.object({
  schemaVersion: z.number().optional(),
  backend: z.string().nullish(),
  activeAccountNumber: z.number().int().nullish(),
  accounts: z.array(rawAccountSchema),
  runningInstances: z.array(rawInstanceSchema).optional(),
});

export type RawAccount = z.infer<typeof rawAccountSchema>;
export type RawInstance = z.infer<typeof rawInstanceSchema>;
export type RawList = z.infer<typeof rawListSchema>;

export class AswapError extends Error {}

function execMessage(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const record = error as Record<string, unknown>;
    const stderr = record.stderr;
    const stdout = record.stdout;
    const message = record.message;
    if (typeof stderr === "string" && stderr.trim() !== "") return stderr.trim();
    if (typeof stdout === "string" && stdout.trim() !== "") return stdout.trim();
    if (typeof message === "string" && message.trim() !== "") return message.trim();
  }
  return "aswap 命令执行失败。";
}

export async function locateAswap(paths: OsPaths): Promise<string | null> {
  for (const candidate of aswapBinaryCandidates(paths)) {
    if (await isFile(candidate)) return candidate;
  }
  return null;
}

export async function locateAgy(paths: OsPaths): Promise<string | null> {
  for (const candidate of agyBinaryCandidates(paths)) {
    if (await isFile(candidate)) return candidate;
  }
  return null;
}

export function proxyChildEnv(proxy: string | null): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (proxy !== null) {
    env.HTTP_PROXY = proxy;
    env.HTTPS_PROXY = proxy;
    if (env.NO_PROXY === undefined) env.NO_PROXY = "localhost,127.0.0.1";
  }
  return env;
}

export async function runAswap(
  binary: string,
  args: readonly string[],
  options: { timeoutMs: number; env?: NodeJS.ProcessEnv },
): Promise<string> {
  try {
    const { stdout } = await execCommand(binary, [...args], {
      encoding: "utf8",
      timeout: options.timeoutMs,
      maxBuffer: 1024 * 1024,
      ...(options.env !== undefined ? { env: options.env } : {}),
    });
    return stdout;
  } catch (error) {
    throw new AswapError(execMessage(error));
  }
}

export async function readAswapList(binary: string): Promise<RawList> {
  const stdout = await runAswap(binary, ["list", "--json", "--cached"], { timeoutMs: 20_000 });
  let document: unknown;
  try {
    document = JSON.parse(stdout);
  } catch {
    throw new AswapError("aswap list --json 返回了无法解析的内容。");
  }
  const parsed = rawListSchema.safeParse(document);
  if (!parsed.success) throw new AswapError("aswap list --json 返回了意外的结构。");
  return parsed.data;
}

let cachedAgyVersion: string | undefined;

export async function readAgyVersion(paths: OsPaths): Promise<string> {
  if (cachedAgyVersion !== undefined) return cachedAgyVersion;
  const binary = await locateAgy(paths);
  if (binary === null) {
    cachedAgyVersion = "1.5.0";
    return cachedAgyVersion;
  }
  try {
    const { stdout } = await execCommand(binary, ["--version"], {
      encoding: "utf8",
      timeout: 8_000,
      maxBuffer: 64 * 1024,
    });
    const version = stdout.trim();
    cachedAgyVersion = /^\d+\.\d+\.\d+/.test(version) ? version : "1.5.0";
  } catch {
    cachedAgyVersion = "1.5.0";
  }
  return cachedAgyVersion;
}

export async function switchAccount(
  binary: string,
  number: number,
  proxy: string | null,
  options: { force?: boolean } = {},
): Promise<string> {
  const args = ["switch", String(number)];
  if (options.force === true) args.push("--force");
  const stdout = await runAswap(binary, args, {
    timeoutMs: 120_000,
    env: proxyChildEnv(proxy),
  });
  const line = stdout
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")
    .join(" ");
  return line === "" ? `已切换到账号 ${number}` : line;
}
