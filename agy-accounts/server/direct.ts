import { execCommand } from "@getpaseo/plugin/server";
import { randomBytes } from "node:crypto";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { QuotaPool, QuotaWindow } from "../shared/accounts.js";

const ACP_TOKEN_PATH = join(homedir(), ".gemini", "antigravity-acp", "acp_token.json");
const QUOTA_URL = "https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary";
const USERINFO_URL = "https://www.googleapis.com/oauth2/v2/userinfo";
const DEFAULT_PROJECT = "aicode-consumers";

const acpTokenSchema = z.object({
  client_id: z.string(),
  client_secret: z.string(),
  refresh_token: z.string(),
  token_uri: z.string().optional(),
  project_id: z.string().optional(),
  token: z.string().optional(),
  expiry: z.string().optional(),
});

const quotaSchema = z.object({
  groups: z.array(
    z.object({
      displayName: z.string().optional(),
      buckets: z.array(
        z.object({
          bucketId: z.string(),
          window: z.string().optional(),
          remainingFraction: z.number().nullish(),
          resetTime: z.string().nullish(),
          disabled: z.boolean().optional(),
        }),
      ),
    }),
  ),
});

type AcpToken = z.infer<typeof acpTokenSchema>;

interface CurlResponse {
  status: number;
  body: string;
}

function escapeValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ");
}

async function curlRequest(args: {
  url: string;
  headers: Record<string, string>;
  data?: string;
  method?: "GET" | "POST";
  proxy: string | null;
  timeoutMs: number;
}): Promise<CurlResponse> {
  const lines = [
    `url = "${escapeValue(args.url)}"`,
    `request = "${args.method ?? "POST"}"`,
    "silent",
    "show-error",
    "max-redirs = 0",
    `max-time = ${Math.ceil(args.timeoutMs / 1000)}`,
    `write-out = "\\n__STATUS__%{http_code}"`,
  ];
  for (const [name, value] of Object.entries(args.headers)) {
    lines.push(`header = "${escapeValue(`${name}: ${value}`)}"`);
  }
  if (args.data !== undefined) lines.push(`data-binary = "${escapeValue(args.data)}"`);
  if (args.proxy !== null) lines.push(`proxy = "${escapeValue(args.proxy)}"`);

  const configPath = join(tmpdir(), `agy-accounts-${randomBytes(8).toString("hex")}.curl`);
  await writeFile(configPath, `${lines.join("\n")}\n`, { encoding: "utf8", mode: 0o600 });
  try {
    const { stdout } = await execCommand("curl", ["-sS", "-K", configPath], {
      encoding: "utf8",
      timeout: args.timeoutMs + 5_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    const marker = stdout.lastIndexOf("\n__STATUS__");
    if (marker < 0) throw new Error("curl returned no HTTP status.");
    return { status: Number(stdout.slice(marker + 11).trim()), body: stdout.slice(0, marker) };
  } finally {
    await unlink(configPath).catch(() => undefined);
  }
}

function poolId(name: string, bucketIds: string): "gemini" | "3p" | null {
  const lower = `${name} ${bucketIds}`.toLowerCase();
  if (lower.includes("claude") || lower.includes("gpt") || lower.includes("3p-")) return "3p";
  if (lower.includes("gemini")) return "gemini";
  return null;
}

function windowOf(raw: string | undefined, bucketId: string): "5h" | "weekly" | null {
  const value = (raw ?? "").toLowerCase();
  const id = bucketId.toLowerCase();
  if (value === "5h" || value.includes("5h") || id.includes("5h")) return "5h";
  if (value === "weekly" || value.includes("week") || value === "7d" || id.includes("weekly") || id.includes("7d")) {
    return "weekly";
  }
  return null;
}

function toWindow(
  id: "5h" | "weekly",
  remaining: number | null,
  reset: string | null,
  disabled: boolean,
): QuotaWindow {
  const remainingPct = remaining === null ? null : Math.max(0, Math.min(100, Math.round(remaining * 100)));
  return {
    id,
    label: id === "5h" ? "5 小时" : "每周",
    usedPct: remainingPct === null ? null : 100 - remainingPct,
    remainingPct,
    resetsAt: reset,
    disabled,
  };
}

export function mapDirectQuota(document: unknown): QuotaPool[] | null {
  const parsed = quotaSchema.safeParse(document);
  if (!parsed.success) return null;
  const pools: QuotaPool[] = [];
  for (const group of parsed.data.groups) {
    const name = group.displayName ?? "";
    const ids = group.buckets.map((bucket) => bucket.bucketId).join(" ");
    const id = poolId(name, ids);
    if (id === null) continue;
    const windows: QuotaWindow[] = [];
    for (const bucket of group.buckets) {
      const wId = windowOf(bucket.window, bucket.bucketId);
      if (wId === null) continue;
      const fraction =
        typeof bucket.remainingFraction === "number" && Number.isFinite(bucket.remainingFraction)
          ? bucket.remainingFraction
          : null;
      windows.push(toWindow(wId, fraction, bucket.resetTime ?? null, bucket.disabled === true));
    }
    if (windows.length === 0) continue;
    windows.sort((a, b) => (a.id === "5h" ? -1 : 1) - (b.id === "5h" ? -1 : 1));
    pools.push({ id, label: id === "gemini" ? "Gemini" : "Claude / GPT", windows });
  }
  return pools.length === 0 ? null : pools;
}

interface CachedAcp {
  accessToken: string;
  expiresAtMs: number;
  email: string | null;
  pools: QuotaPool[] | null;
  checkedAt: number;
}

let cache: CachedAcp | null = null;
let tokenCache: { accessToken: string; expiresAtMs: number } | null = null;
const TTL_MS = 5 * 60_000;

/** Unverified JWT payload read: only used to label the account, never to trust it. */
function emailFromIdToken(token: string | undefined): string | null {
  if (typeof token !== "string" || token.split(".").length < 3) return null;
  try {
    const payload = token.split(".")[1] ?? "";
    const decoded = Buffer.from(payload.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    const parsed: unknown = JSON.parse(decoded);
    if (typeof parsed === "object" && parsed !== null) {
      const email = (parsed as { email?: unknown }).email;
      if (typeof email === "string" && email.includes("@")) return email;
    }
  } catch {
    // Fall back to the userinfo call.
  }
  return null;
}

async function readAcpToken(): Promise<AcpToken | null> {
  try {
    const raw = await readFile(ACP_TOKEN_PATH, "utf8");
    const parsed = acpTokenSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function refresh(
  acp: AcpToken,
  proxy: string | null,
): Promise<{ accessToken: string; expiresIn: number; email: string | null } | null> {
  const body = new URLSearchParams({
    client_id: acp.client_id,
    client_secret: acp.client_secret,
    refresh_token: acp.refresh_token,
    grant_type: "refresh_token",
  }).toString();
  const response = await curlRequest({
    url: acp.token_uri ?? "https://oauth2.googleapis.com/token",
    headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": "agy-accounts" },
    data: body,
    proxy,
    timeoutMs: 15_000,
  });
  if (response.status !== 200) return null;
  try {
    const parsed = z
      .object({
        access_token: z.string(),
        expires_in: z.number().optional(),
        id_token: z.string().optional(),
      })
      .safeParse(JSON.parse(response.body));
    if (!parsed.success) return null;
    return {
      accessToken: parsed.data.access_token,
      expiresIn: parsed.data.expires_in ?? 3600,
      email: emailFromIdToken(parsed.data.id_token),
    };
  } catch {
    return null;
  }
}

async function fetchEmail(accessToken: string, proxy: string | null): Promise<string | null> {
  const response = await curlRequest({
    url: USERINFO_URL,
    headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
    method: "GET",
    proxy,
    timeoutMs: 15_000,
  });
  if (response.status !== 200) return null;
  try {
    const parsed = z.object({ email: z.string() }).safeParse(JSON.parse(response.body));
    return parsed.success ? parsed.data.email : null;
  } catch {
    return null;
  }
}

/**
 * Read one account's subscription quota from the Antigravity ACP login, if this
 * machine has one. This credential already carries the `aicode` scope and project,
 * so the pooled 5h/weekly quota comes back without touching the agy CLI login.
 */
export async function getDirectQuota(
  proxy: string | null,
  now = Date.now(),
  force = false,
): Promise<{ email: string; pools: QuotaPool[]; checkedAt: Date } | null> {
  if (!force && cache !== null && now - cache.checkedAt < TTL_MS && cache.email !== null && cache.pools !== null) {
    return { email: cache.email, pools: cache.pools, checkedAt: new Date(cache.checkedAt) };
  }
  const acp = await readAcpToken();
  if (acp === null) return null;

  let accessToken = "";
  let expiresAtMs = 0;
  let email = cache?.email ?? null;
  if (tokenCache !== null && tokenCache.expiresAtMs > now + 60_000) {
    accessToken = tokenCache.accessToken;
    expiresAtMs = tokenCache.expiresAtMs;
  } else {
    accessToken = acp.token ?? "";
    expiresAtMs = acp.expiry === undefined ? 0 : Date.parse(acp.expiry);
    if (accessToken === "" || (Number.isFinite(expiresAtMs) && expiresAtMs <= now + 60_000)) {
      const renewed = await refresh(acp, proxy);
      if (renewed === null) return null;
      accessToken = renewed.accessToken;
      expiresAtMs = now + renewed.expiresIn * 1000;
      if (renewed.email !== null) email = renewed.email;
    }
    tokenCache = { accessToken, expiresAtMs };
  }

  // Ask for the quota and the account label at the same time instead of serially.
  const [fetchedEmail, response] = await Promise.all([
    email !== null ? Promise.resolve(email) : fetchEmail(accessToken, proxy),
    curlRequest({
      url: QUOTA_URL,
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
        "user-agent": "antigravity/cli/1.5.30",
        accept: "*/*",
      },
      data: JSON.stringify({ project: acp.project_id ?? DEFAULT_PROJECT }),
      proxy,
      timeoutMs: 15_000,
    }),
  ]);
  email = fetchedEmail;
  if (email === null) return null;
  if (response.status !== 200) {
    cache = { accessToken, expiresAtMs, email, pools: null, checkedAt: now };
    return null;
  }
  let pools: QuotaPool[] | null = null;
  try {
    pools = mapDirectQuota(JSON.parse(response.body));
  } catch {
    pools = null;
  }
  cache = { accessToken, expiresAtMs, email, pools, checkedAt: now };
  if (pools === null) return null;
  return { email, pools, checkedAt: new Date(now) };
}
