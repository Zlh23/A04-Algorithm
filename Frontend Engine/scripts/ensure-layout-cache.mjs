import { createHash } from "node:crypto";
import { mkdirSync, openSync, closeSync, readFileSync, unlinkSync, writeSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isCurrent } from "../src/AlgorithmResearch/cache-contract.ts";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const baselineArgIndex = process.argv.indexOf("--baseline");
const baselinePath = baselineArgIndex >= 0 ? process.argv[baselineArgIndex + 1] : undefined;
if (baselineArgIndex >= 0 && (!baselinePath || baselinePath.startsWith("--"))) {
  console.error("[layout-cache] Usage: ensure-layout-cache.mjs [--baseline <protected-baseline.json>].");
  process.exit(2);
}
const baselineFingerprint = baselinePath
  ? createHash("sha256").update(readFileSync(resolve(baselinePath))).digest("hex")
  : undefined;
function cacheIsReady() {
  try {
    return isCurrent(JSON.parse(readFileSync(resolve(root, "artifacts/layout-experiments/current.json"), "utf8")), baselineFingerprint);
  } catch {
    return false;
  }
}

if (cacheIsReady()) {
  console.log("[layout-cache] Canonical backend cache is current; reusing it.");
  process.exit(0);
}

const outputRoot = resolve(root, "artifacts/layout-experiments");
mkdirSync(outputRoot, { recursive: true });
const lockPath = resolve(outputRoot, "precompute.lock");
let lockFd;
try {
  lockFd = openSync(lockPath, "wx");
  writeSync(lockFd, `${process.pid}\n`);
  closeSync(lockFd);
} catch (error) {
  if (error?.code === "EEXIST") {
    let ownerPid;
    try { ownerPid = Number(readFileSync(lockPath, "utf8")); } catch {}
    let ownerAlive = Number.isInteger(ownerPid) && ownerPid > 0;
    if (ownerAlive) {
      try { process.kill(ownerPid, 0); } catch (probeError) { ownerAlive = probeError?.code === "EPERM"; }
    }
    if (ownerAlive) {
      console.log("[layout-cache] Another backend process is preparing the cache.");
      process.exit(0);
    }
    try { unlinkSync(lockPath); } catch {}
    try {
      lockFd = openSync(lockPath, "wx");
      writeSync(lockFd, `${process.pid}\n`);
      closeSync(lockFd);
    } catch (retryError) {
      if (retryError?.code === "EEXIST") {
        console.log("[layout-cache] Another backend process is preparing the cache.");
        process.exit(0);
      }
      throw retryError;
    }
  } else {
    throw error;
  }
}

console.log("[layout-cache] Cache is missing or stale; preparing three Algorithm B layouts in the backend.");
try {
  if (cacheIsReady()) {
    console.log("[layout-cache] A complete replay with recorded CUDA executions is now available; reusing it.");
  } else {
  await import("./run-layout-experiment.mjs");
  }
} finally {
  try { unlinkSync(lockPath); } catch {}
}
