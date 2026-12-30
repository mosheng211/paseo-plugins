import { readFile } from "node:fs/promises";
import http from "node:http";
import { join } from "node:path";

/**
 * Fastest-node selection for Clash (same controller API and defaults as agy-proxy).
 * Before a quota refresh we measure every node in the Antigravity selector against the
 * Google endpoints the refresh actually calls, then switch Clash to the fastest healthy
 * one so the refresh never sits on a dead or congested node.
 */

const DEFAULT_CONTROLLER = "127.0.0.1:9097";
const DEFAULT_GROUP = "Antigravity";
const DEFAULT_TEST_URLS = [
  "https://daily-cloudcode-pa.googleapis.com/",
  "https://cloudcode-pa.googleapis.com/",
  "https://oauth2.googleapis.com/",
];
const DEFAULT_TEST_TIMEOUT_MS = 3_000;
const DEFAULT_CACHE_MS = 45_000;
export const WATCH_INTERVAL_MS = 20_000;

export interface ClashEndpoint {
  controller: string;
  secret: string;
}

export interface ClashSelection {
  node: string;
  delay: number;
  switched: boolean;
  from: string | null;
}

export interface ClashOptions {
  groupName: string;
  candidates: string[];
  testUrls: string[];
  testTimeout: number;
  exclude: string[];
}

function unquote(value: string): string {
  return value.trim().replace(/^['"]|['"]$/g, "");
}

export function parseClashYaml(text: string): ClashEndpoint {
  const controller = /^external-controller:\s*(.+)$/m.exec(text);
  const secret = /^secret:\s*(.*)$/m.exec(text);
  return {
    controller: controller !== null ? unquote(controller[1] ?? "") : DEFAULT_CONTROLLER,
    secret: secret !== null ? unquote(secret[1] ?? "") : "",
  };
}

function clashConfigDir(): string {
  const appData = process.env.APPDATA ?? "";
  return join(appData, "io.github.clash-verge-rev.clash-verge-rev");
}

export async function loadClashEndpoint(): Promise<ClashEndpoint> {
  let parsed: ClashEndpoint = { controller: DEFAULT_CONTROLLER, secret: "" };
  const dir = clashConfigDir();
  for (const file of ["clash-verge.yaml", "config.yaml"]) {
    try {
      parsed = parseClashYaml(await readFile(join(dir, file), "utf8"));
      break;
    } catch {
      // Try the next config name.
    }
  }
  const controller = process.env.AGY_CLASH_CONTROLLER;
  const secret = process.env.AGY_CLASH_SECRET;
  return {
    controller: controller !== undefined && controller.trim() !== "" ? controller.trim() : parsed.controller,
    secret: secret !== undefined ? secret : parsed.secret,
  };
}

interface ApiResponse {
  status: number;
  text: string;
}

function createApi(endpoint: ClashEndpoint) {
  const addr = endpoint.controller.replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const sep = addr.lastIndexOf(":");
  const host = sep >= 0 ? addr.slice(0, sep) : addr;
  const port = sep >= 0 ? Number(addr.slice(sep + 1)) : 9090;

  function request(method: string, pathname: string, body: unknown, timeoutMs: number): Promise<ApiResponse> {
    return new Promise((resolve, reject) => {
      const data = body === undefined ? null : Buffer.from(JSON.stringify(body), "utf8");
      const headers: Record<string, string | number> = {};
      if (endpoint.secret !== "") headers.Authorization = `Bearer ${endpoint.secret}`;
      if (data !== null) {
        headers["Content-Type"] = "application/json";
        headers["Content-Length"] = data.length;
      }
      const req = http.request({ host, port, method, path: pathname, headers }, (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (text += chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
      });
      req.setTimeout(timeoutMs, () => req.destroy(new Error("timeout")));
      req.on("error", reject);
      if (data !== null) req.write(data);
      req.end();
    });
  }

  async function getProxies(): Promise<Record<string, { type?: string; now?: string; all?: string[] }>> {
    const res = await request("GET", "/proxies", undefined, 3_000);
    if (res.status !== 200) throw new Error(`Clash /proxies HTTP ${res.status}`);
    const parsed: unknown = JSON.parse(res.text);
    if (typeof parsed !== "object" || parsed === null) throw new Error("Clash /proxies bad payload");
    const proxies = (parsed as { proxies?: unknown }).proxies;
    return typeof proxies === "object" && proxies !== null
      ? (proxies as Record<string, { type?: string; now?: string; all?: string[] }>)
      : {};
  }

  async function testDelay(nodeName: string, url: string, timeout: number): Promise<number | null> {
    try {
      const query = `timeout=${timeout}&url=${encodeURIComponent(url)}`;
      const res = await request("GET", `/proxies/${encodeURIComponent(nodeName)}/delay?${query}`, undefined, timeout + 1_500);
      if (res.status !== 200) return null;
      const parsed: unknown = JSON.parse(res.text);
      const delay = typeof parsed === "object" && parsed !== null ? (parsed as { delay?: unknown }).delay : null;
      return typeof delay === "number" && delay > 0 ? delay : null;
    } catch {
      return null;
    }
  }

  async function select(groupName: string, nodeName: string): Promise<void> {
    const res = await request("PUT", `/proxies/${encodeURIComponent(groupName)}`, { name: nodeName }, 5_000);
    if (res.status < 200 || res.status >= 300) throw new Error(`Clash select HTTP ${res.status}`);
  }

  return { getProxies, testDelay, select };
}

async function testNodeDelay(
  api: ReturnType<typeof createApi>,
  nodeName: string,
  testUrls: string[],
  timeout: number,
): Promise<number | null> {
  const delays = await Promise.all(testUrls.map((url) => api.testDelay(nodeName, url, timeout)));
  if (delays.some((delay) => delay === null)) return null;
  const values = delays.filter((delay): delay is number => delay !== null);
  return values.length === 0 ? null : Math.max(...values);
}

function envList(name: string): string[] {
  return (process.env[name] ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
}

export function clashOptions(): ClashOptions {
  const testUrls = envList("AGY_PROXY_TEST_URLS");
  const singleUrl = (process.env.AGY_PROXY_TEST_URL ?? "").trim();
  const timeout = Number(process.env.AGY_PROXY_TIMEOUT ?? DEFAULT_TEST_TIMEOUT_MS);
  return {
    groupName: (process.env.AGY_PROXY_GROUP ?? DEFAULT_GROUP).trim() || DEFAULT_GROUP,
    candidates: envList("AGY_PROXY_NODES"),
    testUrls: testUrls.length > 0 ? testUrls : singleUrl !== "" ? [singleUrl] : DEFAULT_TEST_URLS,
    testTimeout: Number.isFinite(timeout) && timeout > 0 ? timeout : DEFAULT_TEST_TIMEOUT_MS,
    exclude: [],
  };
}

interface CachedSelection {
  at: number;
  groupName: string;
  node: string;
}

let cached: CachedSelection | null = null;
let inFlight: Promise<ClashSelection | null> | null = null;

async function runSelection(
  options: ClashOptions,
  force: boolean,
): Promise<ClashSelection | null> {
  if (
    !force &&
    cached !== null &&
    cached.groupName === options.groupName &&
    Date.now() - cached.at < DEFAULT_CACHE_MS &&
    !options.exclude.includes(cached.node)
  ) {
    return { node: cached.node, delay: 0, switched: false, from: cached.node };
  }
  const endpoint = await loadClashEndpoint();
  const api = createApi(endpoint);
  const proxies = await api.getProxies();
  const group = proxies[options.groupName];
  if (group === undefined) return null;

  const explicit = options.candidates.length > 0;
  const all = explicit ? options.candidates : (group.all ?? []);
  const list = all.filter(
    (node) =>
      node !== "DIRECT" &&
      node !== "REJECT" &&
      node !== options.groupName &&
      !options.exclude.includes(node) &&
      (!explicit || all.includes(node)),
  );
  if (list.length === 0) return null;

  // Don't wait for slow/dead nodes: once the first healthy node reports, give the
  // other probes a short grace window to report, then decide. A node still silent
  // after the grace window is slower than the best we already have anyway.
  const alive: { name: string; delay: number }[] = [];
  await new Promise<void>((resolve) => {
    let finished = 0;
    let done = false;
    let graceTimer: NodeJS.Timeout | null = null;
    const finish = (): void => {
      if (done) return;
      done = true;
      if (graceTimer !== null) clearTimeout(graceTimer);
      clearTimeout(hardTimer);
      resolve();
    };
    const hardTimer = setTimeout(finish, options.testTimeout + 500);
    for (const node of list) {
      void testNodeDelay(api, node, options.testUrls, options.testTimeout).then((delay) => {
        finished++;
        if (delay !== null) {
          alive.push({ name: node, delay });
          if (graceTimer === null) graceTimer = setTimeout(finish, 300);
        }
        if (finished === list.length) finish();
      });
    }
  });
  alive.sort((a, b) => a.delay - b.delay);
  if (alive.length === 0) return null;

  const from = group.now ?? null;
  const fastest = alive[0]!;
  const current = alive.find((entry) => entry.name === from);
  // Keep the current node when it is already within noise of the fastest one, so the
  // group does not flip between near-identical nodes every probe.
  const best =
    current !== undefined && current.delay <= fastest.delay * 1.15 + 15 ? current : fastest;
  const switched = from !== best.name;
  if (switched && group.type === "Selector") {
    await api.select(options.groupName, best.name);
  }
  cached = { at: Date.now(), groupName: options.groupName, node: best.name };
  return { node: best.name, delay: best.delay, switched, from };
}

/**
 * Measure the candidate nodes and switch the Clash selector to the fastest healthy one.
 * Returns null when Clash is unreachable or no node passes; callers then just keep the
 * existing proxy path.
 */
export async function selectFastestNode(
  overrides: Partial<ClashOptions> & { force?: boolean } = {},
): Promise<ClashSelection | null> {
  const { force = false, ...rest } = overrides;
  const options: ClashOptions = { ...clashOptions(), ...rest };
  if (inFlight !== null) return inFlight;
  const task = runSelection(options, force).catch(() => null);
  inFlight = task;
  try {
    return await task;
  } finally {
    if (inFlight === task) inFlight = null;
  }
}

/** Keep the fastest Clash node selected in the background (like agy-proxy's watcher). */
export function startClashWatcher(): () => void {
  const tick = (): void => {
    void selectFastestNode({ force: true });
  };
  const timer = setInterval(tick, WATCH_INTERVAL_MS);
  timer.unref?.();
  tick();
  return () => clearInterval(timer);
}

export function resetClashSelectionCache(): void {
  cached = null;
}
