import { access, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";

export interface OsPaths {
  home: string;
  platform: NodeJS.Platform;
}

export function osPaths(): OsPaths {
  return { home: homedir(), platform: process.platform };
}

function envPath(name: string): string | undefined {
  const value = process.env[name];
  return value !== undefined && value.trim() !== "" ? value.trim() : undefined;
}

/** Resolve an absolute override such as ASWAP_HOME, expanding a leading ~. */
export function expandHome(raw: string | undefined, paths: OsPaths): string | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim().replace(/^"|"$/g, "");
  if (trimmed === "") return null;
  if (trimmed === "~") return paths.home;
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return join(paths.home, trimmed.slice(2));
  }
  return trimmed;
}

export async function isFile(candidate: string): Promise<boolean> {
  try {
    if (!(await stat(candidate)).isFile()) return false;
    await access(candidate);
    return true;
  } catch {
    return false;
  }
}

/** Folder where antigravity-swap keeps accounts.json, credentials/ and usage/. */
export function aswapDataDirs(paths: OsPaths): string[] {
  const dirs: string[] = [];
  const override = expandHome(envPath("ASWAP_HOME"), paths);
  if (override !== null) dirs.push(override);

  if (paths.platform === "win32") {
    const localAppData = envPath("LOCALAPPDATA") ?? join(paths.home, "AppData", "Local");
    dirs.push(join(localAppData, "antigravity-swap"));
  } else if (paths.platform === "darwin") {
    dirs.push(join(paths.home, "Library", "Application Support", "antigravity-swap"));
  } else {
    const xdg = envPath("XDG_DATA_HOME") ?? join(paths.home, ".local", "share");
    dirs.push(posix.join(xdg, "antigravity-swap"));
  }
  return dirs;
}

export function pathApiFor(platform: NodeJS.Platform): typeof posix | typeof win32 {
  return platform === "win32" ? win32 : posix;
}

function pathEntries(paths: OsPaths): string[] {
  const raw = process.env.PATH ?? process.env.Path ?? "";
  const api = pathApiFor(paths.platform);
  return raw
    .split(api.delimiter)
    .map((entry) => entry.trim().replace(/^"|"$/g, ""))
    .filter((entry) => entry !== "");
}

export function agyBinaryCandidates(paths: OsPaths): string[] {
  const api = pathApiFor(paths.platform);
  const names = paths.platform === "win32" ? ["agy.exe", "agy.cmd"] : ["agy"];
  const candidates: string[] = [];

  const override = expandHome(envPath("AGY_PATH") ?? envPath("ANTIGRAVITY_CLI_PATH"), paths);
  if (override !== null) candidates.push(override);

  const dirs: string[] = [];
  if (paths.platform === "win32") {
    const localAppData = envPath("LOCALAPPDATA") ?? join(paths.home, "AppData", "Local");
    dirs.push(join(localAppData, "agy", "bin"));
    dirs.push(join(paths.home, ".local", "bin"));
  } else {
    dirs.push(join(paths.home, ".local", "bin"));
    dirs.push(join(paths.home, ".antigravity", "bin"));
    dirs.push("/opt/homebrew/bin", "/usr/local/bin");
  }
  dirs.push(...pathEntries(paths));

  for (const dir of dirs) {
    for (const name of names) candidates.push(api.join(dir, name));
  }
  return candidates;
}

export function aswapBinaryCandidates(paths: OsPaths): string[] {
  const api = pathApiFor(paths.platform);
  const names = paths.platform === "win32" ? ["aswap.exe", "aswap.cmd"] : ["aswap"];
  const candidates: string[] = [];

  const override = expandHome(envPath("ASWAP_BIN"), paths);
  if (override !== null) candidates.push(override);

  const dirs: string[] = [];
  if (paths.platform === "win32") {
    const localAppData = envPath("LOCALAPPDATA") ?? join(paths.home, "AppData", "Local");
    dirs.push(join(localAppData, "Programs", "aswap"));
    dirs.push(join(paths.home, ".local", "bin"));
  } else {
    dirs.push(join(paths.home, ".local", "bin"));
    dirs.push("/opt/homebrew/bin", "/usr/local/bin", "/usr/bin");
  }
  dirs.push(...pathEntries(paths));

  for (const dir of dirs) {
    for (const name of names) candidates.push(api.join(dir, name));
  }
  return candidates;
}
