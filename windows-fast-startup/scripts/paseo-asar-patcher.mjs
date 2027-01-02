#!/usr/bin/env node
/**
 * Paseo Windows Fast-Startup ASAR Patcher & Plugin Compile-Cache Prewarmer.
 * Zero external dependencies. Preserves exact Electron ASAR Pickle layout and SHA256 block integrity.
 *
 * Usage:
 *   node paseo-asar-patcher.mjs --inspect [--asar <path>]
 *   node paseo-asar-patcher.mjs --build-staged <outPath> [--asar <path>]
 *   node paseo-asar-patcher.mjs --apply [--asar <path>]
 *   node paseo-asar-patcher.mjs --rollback [--asar <path>]
 *   node paseo-asar-patcher.mjs --prewarm [--asar <path>]
 */

import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const PATCH_MARKER = "/* PASEO_FAST_STARTUP_PATCH_V1 */";
const DEFAULT_ASAR_PATH = path.join(
  process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
  "Programs",
  "Paseo",
  "resources",
  "app.asar"
);
const COMPILER_REL_PATH =
  "node_modules/@getpaseo/server/dist/server/server/plugins/compiler.js";
const RUNTIME_REL_PATH =
  "node_modules/@getpaseo/server/dist/server/server/plugins/runtime.js";
const BLOCK_SIZE = 4 * 1024 * 1024;

function computeIntegrity(buf) {
  const hash = crypto.createHash("sha256").update(buf).digest("hex");
  const blocks = [];
  if (buf.length === 0) {
    blocks.push(hash);
  } else {
    for (let offset = 0; offset < buf.length; offset += BLOCK_SIZE) {
      const slice = buf.subarray(offset, Math.min(offset + BLOCK_SIZE, buf.length));
      blocks.push(crypto.createHash("sha256").update(slice).digest("hex"));
    }
  }
  return {
    algorithm: "SHA256",
    hash,
    blockSize: BLOCK_SIZE,
    blocks,
  };
}

function readAsarHeader(fd) {
  const prefix = Buffer.alloc(16);
  const readBytes = fs.readSync(fd, prefix, 0, 16, 0);
  if (readBytes !== 16) {
    throw new Error("Invalid ASAR file: truncated header prefix");
  }
  const sizePickleLen = prefix.readUInt32LE(0);
  const headerSize = prefix.readUInt32LE(4);
  const strLen = prefix.readUInt32LE(12);
  if (sizePickleLen !== 4) {
    throw new Error(`Unexpected ASAR pickle prefix size: ${sizePickleLen}`);
  }
  const headerBuf = Buffer.alloc(strLen);
  const hdrRead = fs.readSync(fd, headerBuf, 0, strLen, 16);
  if (hdrRead !== strLen) {
    throw new Error("Invalid ASAR file: truncated header JSON");
  }
  const header = JSON.parse(headerBuf.toString("utf8"));
  const baseOffset = 8 + headerSize;
  return { header, baseOffset };
}

function encodeAsarHeader(header) {
  const jsonBuf = Buffer.from(JSON.stringify(header), "utf8");
  const alignedStrLen = (jsonBuf.length + 3) & ~3;
  const headerPicklePayloadLen = 4 + alignedStrLen;
  const totalHeaderBuf = Buffer.alloc(16 + alignedStrLen, 0);
  totalHeaderBuf.writeUInt32LE(4, 0);
  totalHeaderBuf.writeUInt32LE(headerPicklePayloadLen + 4, 4);
  totalHeaderBuf.writeUInt32LE(headerPicklePayloadLen, 8);
  totalHeaderBuf.writeUInt32LE(jsonBuf.length, 12);
  jsonBuf.copy(totalHeaderBuf, 16);
  return totalHeaderBuf;
}

function getHeaderNode(header, relPath) {
  const parts = relPath.split("/");
  let node = header;
  for (const part of parts) {
    if (!node.files || !Object.prototype.hasOwnProperty.call(node.files, part)) {
      throw new Error(`ASAR entry not found: ${relPath}`);
    }
    node = node.files[part];
  }
  return node;
}

function readAsarFile(fd, header, baseOffset, relPath) {
  const node = getHeaderNode(header, relPath);
  if (node.unpacked) {
    throw new Error(`ASAR entry is unpacked, not embedded: ${relPath}`);
  }
  const buf = Buffer.alloc(node.size);
  const offset = baseOffset + Number(node.offset);
  const n = fs.readSync(fd, buf, 0, node.size, offset);
  if (n !== node.size) {
    throw new Error(`Truncated read for ${relPath}: got ${n}/${node.size}`);
  }
  return buf;
}

function collectPackedEntries(node, prefix = "", out = []) {
  for (const [name, child] of Object.entries(node.files || {})) {
    const rel = prefix ? `${prefix}/${name}` : name;
    if (child.files) {
      collectPackedEntries(child, rel, out);
    } else if (!child.unpacked && child.offset !== undefined) {
      out.push({ rel, node: child, oldOffset: Number(child.offset), oldSize: child.size });
    }
  }
  return out;
}

function patchCompilerSource(src) {
  if (src.includes(PATCH_MARKER)) {
    return { patched: src, alreadyPatched: true };
  }
  const poolTarget = "const DEFAULT_POOL_SIZE = 2;";
  const fnTarget =
    'export function compileDirectoryPlugin(directory, version, builtinId) {\n    return runCompilerTask({ kind: "directory", directory, version, builtinId });\n}';
  const fnTargetCrlf = fnTarget.replace(/\n/g, "\r\n");

  if (!src.includes(poolTarget)) {
    throw new Error("compiler.js: DEFAULT_POOL_SIZE anchor not found");
  }
  const matchedFn = src.includes(fnTargetCrlf)
    ? fnTargetCrlf
    : src.includes(fnTarget)
      ? fnTarget
      : null;
  if (!matchedFn) {
    throw new Error("compiler.js: compileDirectoryPlugin anchor not found");
  }

  const cacheImports = `${PATCH_MARKER}
import { createHash as __paseoCreateHash } from "node:crypto";
import { mkdir as __paseoMkdir, readdir as __paseoReaddir, readFile as __paseoReadFile, realpath as __paseoRealpath, rename as __paseoRename, stat as __paseoStat, writeFile as __paseoWriteFile } from "node:fs/promises";
import __paseoOs from "node:os";
import __paseoPath from "node:path";
`;

  const cacheImpl = `const __PASEO_CACHE_SCHEMA = 1;
const __PASEO_SKIP_DIRS = new Set(["node_modules", ".git", ".cache", "dist", "build", "coverage", ".turbo", ".next"]);
const __PASEO_LOCK_SENTINELS = [
    "package.json",
    "package-lock.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "bun.lock",
    "bun.lockb",
    __paseoPath.join("node_modules", ".package-lock.json"),
    __paseoPath.join("node_modules", ".pnpm", "lock.yaml"),
    __paseoPath.join("node_modules", ".modules.yaml"),
];
function __paseoCompileCacheDir() {
    if (process.env.PASEO_PLUGIN_COMPILE_CACHE_DIR) {
        return process.env.PASEO_PLUGIN_COMPILE_CACHE_DIR;
    }
    const home = process.env.PASEO_HOME || __paseoPath.join(__paseoOs.homedir(), ".paseo");
    return __paseoPath.join(home, "plugin-compile-cache", "v1");
}
async function __paseoFingerprintPluginDir(canonicalDir, version, builtinId) {
    const entries = [];
    async function walk(relDir) {
        const absDir = relDir ? __paseoPath.join(canonicalDir, relDir) : canonicalDir;
        let dirEntries;
        try {
            dirEntries = await __paseoReaddir(absDir, { withFileTypes: true });
        }
        catch {
            return;
        }
        dirEntries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        for (const entry of dirEntries) {
            if (entry.isDirectory()) {
                if (__PASEO_SKIP_DIRS.has(entry.name))
                    continue;
                await walk(relDir ? relDir + "/" + entry.name : entry.name);
            }
            else if (entry.isFile() || entry.isSymbolicLink()) {
                const rel = relDir ? relDir + "/" + entry.name : entry.name;
                const st = await __paseoStat(__paseoPath.join(absDir, entry.name)).catch(() => null);
                if (st && st.isFile()) {
                    entries.push(rel + ":" + st.size + ":" + Math.trunc(st.mtimeMs));
                }
            }
        }
    }
    await walk("");
    for (const sentinel of __PASEO_LOCK_SENTINELS) {
        const st = await __paseoStat(__paseoPath.join(canonicalDir, sentinel)).catch(() => null);
        if (st && st.isFile()) {
            entries.push("__sentinel__/" + sentinel.replace(/\\\\/g, "/") + ":" + st.size + ":" + Math.trunc(st.mtimeMs));
        }
    }
    const hash = __paseoCreateHash("sha256");
    hash.update(String(__PASEO_CACHE_SCHEMA) + "\\0" + String(version ?? "") + "\\0" + String(builtinId ?? "") + "\\0" + canonicalDir + "\\0");
    for (const line of entries) {
        hash.update(line);
        hash.update("\\n");
    }
    return hash.digest("hex");
}
export async function compileDirectoryPlugin(directory, version, builtinId) {
    if (process.env.PASEO_DISABLE_PLUGIN_COMPILE_CACHE === "1") {
        return runCompilerTask({ kind: "directory", directory, version, builtinId });
    }
    const canonicalDir = await __paseoRealpath(directory).catch(() => __paseoPath.resolve(directory));
    const cacheDir = __paseoCompileCacheDir();
    const cacheKey = __paseoCreateHash("sha256").update(canonicalDir).digest("hex").slice(0, 24);
    const cacheFile = __paseoPath.join(cacheDir, cacheKey + ".json");
    let fingerprint = null;
    try {
        fingerprint = await __paseoFingerprintPluginDir(canonicalDir, version, builtinId);
        const raw = await __paseoReadFile(cacheFile, "utf8").catch(() => null);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed &&
                parsed.schema === __PASEO_CACHE_SCHEMA &&
                parsed.fingerprint === fingerprint &&
                parsed.result &&
                typeof parsed.result === "object" &&
                parsed.result.manifest &&
                typeof parsed.result.manifest === "object") {
                return parsed.result;
            }
        }
    }
    catch {
        // Ignore corrupt cache and fall back to fresh compile.
    }
    const compiled = await runCompilerTask({ kind: "directory", directory, version, builtinId });
    if (fingerprint) {
        try {
            await __paseoMkdir(cacheDir, { recursive: true });
            const tmp = cacheFile + ".tmp." + process.pid + "." + Math.random().toString(36).slice(2, 8);
            await __paseoWriteFile(tmp, JSON.stringify({
                schema: __PASEO_CACHE_SCHEMA,
                fingerprint,
                directory: canonicalDir,
                version: version ?? null,
                cachedAt: new Date().toISOString(),
                result: compiled,
            }), "utf8");
            await __paseoRename(tmp, cacheFile);
        }
        catch {
            // Cache write failure is non-fatal.
        }
    }
    return compiled;
}`;

  let patched = cacheImports + src;
  patched = patched.replace(
    poolTarget,
    "const DEFAULT_POOL_SIZE = Math.max(2, Number(process.env.PASEO_PLUGIN_COMPILER_POOL_SIZE) || 6);"
  );
  patched = patched.replace(matchedFn, cacheImpl);
  return { patched, alreadyPatched: false };
}

function patchRuntimeSource(src) {
  if (src.includes(PATCH_MARKER)) {
    return { patched: src, alreadyPatched: true };
  }
  const target = "const DEFAULT_LAUNCH_CONCURRENCY = 4;";
  if (!src.includes(target)) {
    throw new Error("runtime.js: DEFAULT_LAUNCH_CONCURRENCY anchor not found");
  }
  const patched = `${PATCH_MARKER}\n${src.replace(
    target,
    "const DEFAULT_LAUNCH_CONCURRENCY = Math.max(4, Number(process.env.PASEO_PLUGIN_LAUNCH_CONCURRENCY) || 16);"
  )}`;
  return { patched, alreadyPatched: false };
}

async function inspectAsar(asarPath) {
  const fd = fs.openSync(asarPath, "r");
  try {
    const { header, baseOffset } = readAsarHeader(fd);
    const pkg = JSON.parse(readAsarFile(fd, header, baseOffset, "package.json").toString("utf8"));
    const compilerSrc = readAsarFile(fd, header, baseOffset, COMPILER_REL_PATH).toString("utf8");
    const runtimeSrc = readAsarFile(fd, header, baseOffset, RUNTIME_REL_PATH).toString("utf8");
    const result = {
      asarPath,
      appVersion: pkg.version,
      compilerPatched: compilerSrc.includes(PATCH_MARKER),
      runtimePatched: runtimeSrc.includes(PATCH_MARKER),
      fullyPatched:
        compilerSrc.includes(PATCH_MARKER) && runtimeSrc.includes(PATCH_MARKER),
    };
    console.log(JSON.stringify(result, null, 2));
    return result;
  } finally {
    fs.closeSync(fd);
  }
}

async function buildPatchedAsar(asarPath, outPath) {
  const t0 = performance.now();
  const inFd = fs.openSync(asarPath, "r");
  try {
    const { header, baseOffset } = readAsarHeader(inFd);
    const compilerSrc = readAsarFile(inFd, header, baseOffset, COMPILER_REL_PATH).toString("utf8");
    const runtimeSrc = readAsarFile(inFd, header, baseOffset, RUNTIME_REL_PATH).toString("utf8");

    const compilerRes = patchCompilerSource(compilerSrc);
    const runtimeRes = patchRuntimeSource(runtimeSrc);

    const replacements = new Map([
      [COMPILER_REL_PATH, Buffer.from(compilerRes.patched, "utf8")],
      [RUNTIME_REL_PATH, Buffer.from(runtimeRes.patched, "utf8")],
    ]);

    const entries = collectPackedEntries(header);
    entries.sort((a, b) => a.oldOffset - b.oldOffset);

    let nextOffset = 0;
    for (const entry of entries) {
      const replacement = replacements.get(entry.rel);
      if (replacement) {
        entry.newBuf = replacement;
        entry.node.size = replacement.length;
        entry.node.offset = String(nextOffset);
        entry.node.integrity = computeIntegrity(replacement);
        nextOffset += replacement.length;
      } else {
        entry.node.offset = String(nextOffset);
        nextOffset += entry.oldSize;
      }
    }

    const headerBuf = encodeAsarHeader(header);
    const tmpOut = `${outPath}.tmp.${process.pid}`;
    const outFd = fs.openSync(tmpOut, "w");
    try {
      fs.writeSync(outFd, headerBuf, 0, headerBuf.length);
      const copyChunk = Buffer.allocUnsafe(4 * 1024 * 1024);
      let writePos = headerBuf.length;

      for (const entry of entries) {
        if (entry.newBuf) {
          fs.writeSync(outFd, entry.newBuf, 0, entry.newBuf.length, writePos);
          writePos += entry.newBuf.length;
        } else {
          let remaining = entry.oldSize;
          let readPos = baseOffset + entry.oldOffset;
          while (remaining > 0) {
            const toRead = Math.min(remaining, copyChunk.length);
            const n = fs.readSync(inFd, copyChunk, 0, toRead, readPos);
            if (n !== toRead) {
              throw new Error(`Short read while copying ${entry.rel}`);
            }
            fs.writeSync(outFd, copyChunk, 0, n, writePos);
            readPos += n;
            writePos += n;
            remaining -= n;
          }
        }
      }
      fs.fsyncSync(outFd);
    } finally {
      fs.closeSync(outFd);
    }

    // Verify rebuilt ASAR integrity before moving into place
    const vFd = fs.openSync(tmpOut, "r");
    try {
      const { header: vh, baseOffset: vBase } = readAsarHeader(vFd);
      const vCompiler = readAsarFile(vFd, vh, vBase, COMPILER_REL_PATH).toString("utf8");
      const vRuntime = readAsarFile(vFd, vh, vBase, RUNTIME_REL_PATH).toString("utf8");
      const vPkg = JSON.parse(readAsarFile(vFd, vh, vBase, "package.json").toString("utf8"));
      if (!vCompiler.includes(PATCH_MARKER) || !vRuntime.includes(PATCH_MARKER)) {
        throw new Error("Verification failed: patch marker missing in output ASAR");
      }
      // Also verify last packed entry reads cleanly
      const vEntries = collectPackedEntries(vh).sort((a, b) => Number(a.node.offset) - Number(b.node.offset));
      const last = vEntries[vEntries.length - 1];
      const lastBuf = readAsarFile(vFd, vh, vBase, last.rel);
      if (lastBuf.length !== last.node.size) {
        throw new Error("Verification failed: last entry size mismatch");
      }
      fs.closeSync(vFd);
      await fsp.rename(tmpOut, outPath);
      const ms = Math.round(performance.now() - t0);
      console.log(
        JSON.stringify(
          {
            ok: true,
            outPath,
            appVersion: vPkg.version,
            entries: vEntries.length,
            compilerAlreadyPatched: compilerRes.alreadyPatched,
            runtimeAlreadyPatched: runtimeRes.alreadyPatched,
            durationMs: ms,
          },
          null,
          2
        )
      );
    } catch (err) {
      try {
        fs.closeSync(vFd);
      } catch {}
      await fsp.unlink(tmpOut).catch(() => {});
      throw err;
    }
  } finally {
    fs.closeSync(inFd);
  }
}

async function applyPatch(asarPath) {
  const fd = fs.openSync(asarPath, "r");
  let version = "unknown";
  try {
    const { header, baseOffset } = readAsarHeader(fd);
    const pkg = JSON.parse(readAsarFile(fd, header, baseOffset, "package.json").toString("utf8"));
    version = pkg.version || "unknown";
  } finally {
    fs.closeSync(fd);
  }

  const backupPath = `${asarPath}.bak-${version}`;
  if (!fs.existsSync(backupPath)) {
    await fsp.copyFile(asarPath, backupPath);
  }
  const stagedPath = `${asarPath}.fast-startup.staged`;
  await buildPatchedAsar(asarPath, stagedPath);
  await fsp.rename(stagedPath, asarPath);
  console.log(JSON.stringify({ applied: true, asarPath, backupPath, version }, null, 2));
}

async function rollbackPatch(asarPath) {
  const dir = path.dirname(asarPath);
  const base = path.basename(asarPath);
  const backups = (await fsp.readdir(dir))
    .filter((f) => f.startsWith(`${base}.bak-`))
    .sort()
    .reverse();
  if (backups.length === 0) {
    throw new Error(`No backup found matching ${base}.bak-* in ${dir}`);
  }
  const latestBackup = path.join(dir, backups[0]);
  await fsp.copyFile(latestBackup, asarPath);
  console.log(JSON.stringify({ rolledBack: true, asarPath, restoredFrom: latestBackup }, null, 2));
}

async function prewarmPluginCache(asarPath) {
  const paseoHome = process.env.PASEO_HOME || path.join(os.homedir(), ".paseo");
  const configPath = path.join(paseoHome, "config.json");
  const config = JSON.parse(await fsp.readFile(configPath, "utf8"));

  const fd = fs.openSync(asarPath, "r");
  let appVersion;
  try {
    const { header, baseOffset } = readAsarHeader(fd);
    const pkg = JSON.parse(readAsarFile(fd, header, baseOffset, "package.json").toString("utf8"));
    appVersion = pkg.version;
  } finally {
    fs.closeSync(fd);
  }

  const enabledPlugins = Object.entries(config.plugins || {})
    .filter(([, cfg]) => cfg && cfg.enabled !== false && typeof cfg.path === "string")
    .map(([id, cfg]) => ({ id, dir: cfg.path }));

  const resourcesDir = path.dirname(asarPath);
  const paseoExe = path.join(resourcesDir, "..", "Paseo.exe");
  const runnerPath = path.join(
    resourcesDir,
    "app.asar.unpacked",
    "dist",
    "daemon",
    "node-entrypoint-runner.js"
  );
  const compilerBuildUrl =
    "file:///" +
    path
      .join(
        asarPath,
        "node_modules",
        "@getpaseo",
        "server",
        "dist",
        "server",
        "server",
        "plugins",
        "compiler-build.js"
      )
      .replace(/\\/g, "/");

  const cacheDir =
    process.env.PASEO_PLUGIN_COMPILE_CACHE_DIR ||
    path.join(paseoHome, "plugin-compile-cache", "v1");
  await fsp.mkdir(cacheDir, { recursive: true });

  // Run inside Electron's Node runtime so it can import directly from app.asar
  const helperScript = path.join(os.tmpdir(), `paseo-prewarm-${process.pid}.mjs`);
  const helperCode = `
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { compileDirectoryPlugin } from ${JSON.stringify(compilerBuildUrl)};

const SCHEMA = 1;
const SKIP_DIRS = new Set(["node_modules", ".git", ".cache", "dist", "build", "coverage", ".turbo", ".next"]);
const LOCK_SENTINELS = [
  "package.json", "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb",
  path.join("node_modules", ".package-lock.json"),
  path.join("node_modules", ".pnpm", "lock.yaml"),
  path.join("node_modules", ".modules.yaml"),
];

async function fingerprintDir(canonicalDir, version) {
  const entries = [];
  async function walk(relDir) {
    const absDir = relDir ? path.join(canonicalDir, relDir) : canonicalDir;
    let list;
    try { list = await readdir(absDir, { withFileTypes: true }); } catch { return; }
    list.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of list) {
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        await walk(relDir ? relDir + "/" + e.name : e.name);
      } else if (e.isFile() || e.isSymbolicLink()) {
        const rel = relDir ? relDir + "/" + e.name : e.name;
        const st = await stat(path.join(absDir, e.name)).catch(() => null);
        if (st && st.isFile()) entries.push(rel + ":" + st.size + ":" + Math.trunc(st.mtimeMs));
      }
    }
  }
  await walk("");
  for (const s of LOCK_SENTINELS) {
    const st = await stat(path.join(canonicalDir, s)).catch(() => null);
    if (st && st.isFile()) entries.push("__sentinel__/" + s.replace(/\\\\/g, "/") + ":" + st.size + ":" + Math.trunc(st.mtimeMs));
  }
  const h = createHash("sha256");
  h.update(String(SCHEMA) + "\\0" + String(version) + "\\0\\0" + canonicalDir + "\\0");
  for (const line of entries) { h.update(line); h.update("\\n"); }
  return h.digest("hex");
}

const plugins = ${JSON.stringify(enabledPlugins)};
const version = ${JSON.stringify(appVersion)};
const cacheDir = ${JSON.stringify(cacheDir)};
await mkdir(cacheDir, { recursive: true });

const tStart = performance.now();
const results = [];
for (const p of plugins) {
  const t0 = performance.now();
  try {
    const canonicalDir = await realpath(p.dir).catch(() => path.resolve(p.dir));
    const fp = await fingerprintDir(canonicalDir, version);
    const cacheKey = createHash("sha256").update(canonicalDir).digest("hex").slice(0, 24);
    const cacheFile = path.join(cacheDir, cacheKey + ".json");
    let hit = false;
    const raw = await readFile(cacheFile, "utf8").catch(() => null);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.schema === SCHEMA && parsed.fingerprint === fp && parsed.result?.manifest) {
        hit = true;
      }
    }
    if (!hit) {
      const compiled = await compileDirectoryPlugin(p.dir, version);
      const tmp = cacheFile + ".tmp." + process.pid;
      await writeFile(tmp, JSON.stringify({
        schema: SCHEMA, fingerprint: fp, directory: canonicalDir, version,
        cachedAt: new Date().toISOString(), result: compiled
      }), "utf8");
      await rename(tmp, cacheFile);
    }
    results.push({ id: p.id, hit, ms: Math.round(performance.now() - t0) });
  } catch (err) {
    results.push({ id: p.id, error: err?.message || String(err), ms: Math.round(performance.now() - t0) });
  }
}
console.log(JSON.stringify({ totalMs: Math.round(performance.now() - tStart), version, cacheDir, results }, null, 2));
`;

  await fsp.writeFile(helperScript, helperCode, "utf8");
  try {
    await new Promise((resolve, reject) => {
      const child = spawn(paseoExe, ["--disable-warning=DEP0040", helperScript], {
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: "1",
          PASEO_NODE_ENV: "production",
        },
        stdio: "inherit",
        windowsHide: true,
      });
      child.on("error", reject);
      child.on("exit", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`Prewarm exited with code ${code}`));
      });
    });
  } finally {
    await fsp.unlink(helperScript).catch(() => {});
  }
}

async function main() {
  const args = process.argv.slice(2);
  let asarPath = DEFAULT_ASAR_PATH;
  const asarIdx = args.indexOf("--asar");
  if (asarIdx !== -1 && args[asarIdx + 1]) {
    asarPath = path.resolve(args[asarIdx + 1]);
  }

  if (args.includes("--inspect")) {
    await inspectAsar(asarPath);
  } else if (args.includes("--build-staged")) {
    const idx = args.indexOf("--build-staged");
    const outPath = args[idx + 1]
      ? path.resolve(args[idx + 1])
      : `${asarPath}.fast-startup.staged`;
    await buildPatchedAsar(asarPath, outPath);
  } else if (args.includes("--apply")) {
    await applyPatch(asarPath);
  } else if (args.includes("--rollback")) {
    await rollbackPatch(asarPath);
  } else if (args.includes("--prewarm")) {
    await prewarmPluginCache(asarPath);
  } else {
    console.error(
      "Usage: node paseo-asar-patcher.mjs <--inspect | --build-staged [out] | --apply | --rollback | --prewarm> [--asar <path>]"
    );
    process.exit(2);
  }
}

main().catch((err) => {
  console.error(err?.stack || String(err));
  process.exit(1);
});
