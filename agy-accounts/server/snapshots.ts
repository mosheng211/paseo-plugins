import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { QuotaPool } from "../shared/accounts.js";
import { osPaths, type OsPaths } from "./paths.js";

const snapshotEntrySchema = z.object({
  at: z.string(),
  planLabel: z.string().nullable(),
  pools: z.array(
    z.object({
      id: z.enum(["gemini", "3p"]),
      label: z.string(),
      windows: z.array(
        z.object({
          id: z.enum(["5h", "weekly"]),
          label: z.string(),
          usedPct: z.number().nullable(),
          remainingPct: z.number().nullable(),
          resetsAt: z.string().nullable(),
          disabled: z.boolean(),
        }),
      ),
    }),
  ),
});

const snapshotFileSchema = z.object({
  version: z.number().optional(),
  accounts: z.record(z.string(), snapshotEntrySchema),
});

export type SnapshotEntry = z.infer<typeof snapshotEntrySchema>;

const memory = new Map<string, SnapshotEntry>();
let loadPromise: Promise<void> | null = null;

function dataDir(paths: OsPaths): string {
  const api = paths.platform === "win32" ? "win32" : "posix";
  return api === "win32"
    ? join(process.env.LOCALAPPDATA ?? join(paths.home, "AppData", "Local"), "agy-accounts")
    : join(process.env.XDG_DATA_HOME ?? join(paths.home, ".local", "share"), "agy-accounts");
}

function snapshotPath(paths: OsPaths): string {
  return join(dataDir(paths), "quota-snapshots.json");
}

function loadFromDisk(paths: OsPaths): Promise<void> {
  if (loadPromise !== null) return loadPromise;
  loadPromise = (async () => {
    try {
      const raw = await readFile(snapshotPath(paths), "utf8");
      const parsed = snapshotFileSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) return;
      for (const [email, entry] of Object.entries(parsed.data.accounts)) {
        memory.set(email.toLowerCase(), entry);
      }
    } catch {
      // First run or an unreadable file: start with no snapshots.
    }
  })();
  return loadPromise;
}

let writeQueue: Promise<void> = Promise.resolve();

function persist(paths: OsPaths): Promise<void> {
  const payload = {
    version: 1,
    accounts: Object.fromEntries(memory.entries()),
  };
  writeQueue = writeQueue
    .then(async () => {
      await mkdir(dataDir(paths), { recursive: true });
      await writeFile(snapshotPath(paths), `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    })
    .catch(() => undefined);
  return writeQueue;
}

export async function getSnapshot(email: string, paths: OsPaths): Promise<SnapshotEntry | null> {
  await loadFromDisk(paths);
  return memory.get(email.toLowerCase()) ?? null;
}

export async function saveSnapshot(
  email: string,
  pools: QuotaPool[],
  planLabel: string | null,
  paths: OsPaths,
): Promise<SnapshotEntry> {
  await loadFromDisk(paths);
  const entry: SnapshotEntry = {
    at: new Date().toISOString(),
    planLabel,
    pools,
  };
  memory.set(email.toLowerCase(), entry);
  await persist(paths);
  return entry;
}
