import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

let cachedProxy: string | null | undefined;

function fromEnvironment(): string | null {
  for (const key of [
    "AGY_ACCOUNTS_PROXY",
    "HTTPS_PROXY",
    "https_proxy",
    "HTTP_PROXY",
    "http_proxy",
    "ALL_PROXY",
    "all_proxy",
  ]) {
    const value = process.env[key];
    if (value !== undefined && value.trim() !== "") return value.trim();
  }
  return null;
}

/**
 * Google's Cloud Code endpoint is unreachable in some networks without an explicit proxy.
 * Reuse the proxy configured for Paseo's Antigravity provider before falling back to env vars.
 */
export async function resolveProxy(): Promise<string | null> {
  if (cachedProxy !== undefined) return cachedProxy;
  const override = process.env.AGY_ACCOUNTS_PROXY;
  if (override !== undefined && override.trim() !== "") {
    cachedProxy = override.trim();
    return cachedProxy;
  }
  try {
    const home = process.env.PASEO_HOME ?? join(homedir(), ".paseo");
    const raw = await readFile(join(home, "config.json"), "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null && "agents" in parsed) {
      const agents = parsed.agents;
      if (typeof agents === "object" && agents !== null && "providers" in agents) {
        const providers = agents.providers;
        if (typeof providers === "object" && providers !== null && "antigravity" in providers) {
          const antigravity = providers.antigravity;
          if (typeof antigravity === "object" && antigravity !== null && "env" in antigravity) {
            const env = antigravity.env;
            if (typeof env === "object" && env !== null) {
              const record = env as Record<string, unknown>;
              for (const key of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"]) {
                const value = record[key];
                if (typeof value === "string" && value.trim() !== "") {
                  cachedProxy = value.trim();
                  return cachedProxy;
                }
              }
            }
          }
        }
      }
    }
  } catch {
    // No Paseo config or an unreadable one: fall through to the process environment.
  }
  cachedProxy = fromEnvironment();
  return cachedProxy;
}
