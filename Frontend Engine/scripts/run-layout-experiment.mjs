import { createHash } from "node:crypto";
import { mkdir, rename, writeFile, readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { compactnessCost } from "../src/Algorithms/graph/algorithmGpu/freePortLayoutGpu.ts";
import { inputs, options, cacheKey, isCurrent } from "../src/AlgorithmResearch/cache-contract.ts";

const directory = new URL("../artifacts/layout-experiments/", import.meta.url);
await mkdir(directory, { recursive: true });
const baselineArgIndex = process.argv.indexOf("--baseline");
const baselinePathArg = baselineArgIndex >= 0 ? process.argv[baselineArgIndex + 1] : undefined;
const onlyArgIndex = process.argv.indexOf("--only");
const onlyGraphId = onlyArgIndex >= 0 ? process.argv[onlyArgIndex + 1] : undefined;
const timeoutArgIndex = process.argv.indexOf("--timeout-ms");
const timeoutMs = timeoutArgIndex >= 0 ? Number(process.argv[timeoutArgIndex + 1]) : 510_000;
const force = process.argv.includes("--force");
const selectedInputs = onlyGraphId ? inputs.filter(input => input.id === onlyGraphId) : inputs;
if (onlyArgIndex >= 0 && selectedInputs.length !== 1) throw new Error(`Unknown --only graph ID: ${onlyGraphId ?? ""}`);
if (baselineArgIndex >= 0 && (!baselinePathArg || baselinePathArg.startsWith("--"))) throw new Error("--baseline requires a JSON file path.");
if (timeoutArgIndex >= 0 && (!Number.isFinite(timeoutMs) || timeoutMs < 1000)) throw new Error("--timeout-ms must be at least 1000.");

let baseline;
let baselineFingerprint = "none";
if (baselinePathArg) {
  const baselineText = await readFile(path.resolve(process.cwd(), baselinePathArg), "utf8");
  baselineFingerprint = createHash("sha256").update(baselineText).digest("hex");
  baseline = JSON.parse(baselineText);
  if (!Array.isArray(baseline.runs) || baseline.runs.length !== inputs.length
    || !inputs.every(({ id }, index) => baseline.runs[index]?.id === id)) {
    throw new Error(`Protected baseline does not contain the three canonical graphs in order: ${baselinePathArg}`);
  }
  for (const run of baseline.runs) {
    const layout = run.frames?.at(-1)?.result?.optimized;
    if (run.frames?.at(-1)?.stage !== "最终布局" || layout?.geometryChecks?.ok !== true
      || layout.geometryChecks.pairwiseClear !== true || layout.geometryChecks.orthogonal !== true
      || !Number.isFinite(layout.crossings) || !Number.isFinite(layout.totalLength)
      || !Number.isFinite(layout.quality?.bends)) throw new Error(`Protected baseline is not a complete, hard-valid layout for ${run.id}.`);
  }
}

const outputPath = fileURLToPath(new URL("current.json", directory));
let prior;
try { prior = JSON.parse(await readFile(outputPath, "utf8")); } catch {}
if (!onlyGraphId && !force && isCurrent(prior, baselinePathArg ? baselineFingerprint : undefined)) {
  console.log("[layout-experiment] Valid GPU cache exists; reusing completed layouts.");
  process.exit(0);
}

const better = (a, b) => {
  if (a.crossings !== b.crossings) return a.crossings < b.crossings;
  const cost = value => compactnessCost(value.graphBounds.width, value.graphBounds.height, value.graphBounds.width * value.graphBounds.height, value.quality?.targetBounds ?? { width: 700, height: 700 })
    + (value.quality.totalLength + 52 * value.quality.bends) / 100000;
  return cost(a) < cost(b);
};
const validLayout = value => value?.geometryChecks?.ok === true && value.geometryChecks.pairwiseClear === true
  && value.geometryChecks.routeEndpointsClean === true && value.geometryChecks.orthogonal === true && Number.isFinite(value.crossings)
  && Number.isFinite(value.totalLength) && Number.isFinite(value.quality?.bends);
const validWarmStart = value => value?.geometryChecks?.ok === true && value.geometryChecks.pairwiseClear === true
  && value.geometryChecks.orthogonal === true && Number.isFinite(value.crossings)
  && Number.isFinite(value.totalLength) && Number.isFinite(value.quality?.bends);

async function runGraph(input, initialLayout) {
  const started = performance.now();
  const workerPath = fileURLToPath(new URL("./layout-experiment-worker.mjs", import.meta.url));
  const child = spawn(process.execPath, ["--experimental-strip-types", workerPath, input.id], {
    cwd: process.cwd(), env: process.env, stdio: ["pipe", "pipe", "pipe"], detached: true,
  });
  child.stdin.end(JSON.stringify(initialLayout ? { initialLayout } : {}));
  const frames = [];
  const executions = [];
  let readyDevice;
  let completion;
  let failure;
  let latestProgress;
  let stderr = "";
  child.stderr.on("data", chunk => stderr += chunk);
  const lines = createInterface({ input: child.stdout });
  lines.on("line", line => {
    try {
      const message = JSON.parse(line);
      if (message.type === "ready") readyDevice = message.device;
      else if (message.type === "gpu-execution") executions.push(message.execution);
      else if (message.type === "progress") latestProgress = message.progress;
      else if (message.type === "incumbent" && message.hardValid && validLayout(message.frame?.result?.optimized)) frames.push(message.frame);
      else if (message.type === "complete") completion = message;
      else if (message.type === "failure") failure = message;
    } catch {}
  });
  const closed = new Promise(resolve => child.once("close", (code, signal) => resolve({ code, signal })));
  const timeout = new Promise(resolve => {
    const timer = setTimeout(() => resolve({ timedOut: true }), timeoutMs);
    timer.unref();
  });
  const outcome = await Promise.race([closed, timeout]);
  let timeoutSource;
  if (outcome.timedOut) {
    timeoutSource = `parent-wall-clock-deadline-${timeoutMs}ms`;
    try { process.kill(-child.pid, "SIGTERM"); } catch (error) { if (error?.code !== "ESRCH") throw error; }
    const grace = await Promise.race([closed, new Promise(resolve => setTimeout(() => resolve(null), 1000))]);
    if (!grace) {
      try { process.kill(-child.pid, "SIGKILL"); } catch (error) { if (error?.code !== "ESRCH") throw error; }
      await closed;
    }
  }
  lines.close();
  const elapsedMs = performance.now() - started;
  const latest = completion?.frames?.at(-1) ?? frames.at(-1);
  const candidate = latest?.result?.optimized;
  const completed = Boolean(completion && completion.hardValid && validLayout(candidate));
  const gpuExecution = executions.reduce((total, item) => ({
    calls: total.calls + 1,
    gpuCandidates: total.gpuCandidates + item.gpuCandidates,
    cpuCandidates: total.cpuCandidates + item.cpuCandidates,
  }), { calls: 0, gpuCandidates: 0, cpuCandidates: 0 });
  return {
    id: input.id, frames: completion?.frames ?? frames, completed, candidate,
    device: completion?.device ?? readyDevice,
    search: completion ? { requestedGenerations: completion.requestedGenerations, completedGenerations: completion.completedGenerations, stopReason: completion.stopReason, optimizationStopped: completion.optimizationStopped }
      : { requestedGenerations: options.generations, completedGenerations: latestProgress?.generation ?? 0, stopReason: outcome.timedOut ? "max-runtime" : "worker-incomplete", optimizationStopped: true },
    gpuExecution, executionRecords: executions, elapsedMs, timedOut: Boolean(outcome.timedOut), timeoutSource,
    failure: failure?.error ?? (outcome.timedOut ? undefined : outcome.code === 0 ? undefined : `worker exit ${outcome.code ?? outcome.signal}: ${stderr.trim()}`),
  };
}

const runs = [];
const allExecutions = [];
const devices = new Set();
for (const input of selectedInputs) {
  const old = prior?.runs?.find(item => item.id === input.id);
  const oldLayout = prior?.cacheKey === cacheKey && old?.hardValid === true ? old.frames?.at(-1)?.result?.optimized : undefined;
  const baseRun = baseline?.runs?.find(item => item.id === input.id);
  const baselineLayout = baseRun?.frames?.at(-1)?.result?.optimized;
  const warmStart = prior?.cacheKey === cacheKey && validWarmStart(oldLayout) ? oldLayout : undefined;
  const result = await runGraph(input, warmStart);
  allExecutions.push(...result.executionRecords);
  if (result.device) devices.add(result.device);
  let selectedFrames = result.frames;
  let selectedLayout = result.candidate;
  let resultSource = result.completed ? "new-gpu" : "new-gpu-incumbent";
  if (validLayout(baselineLayout) && (!validLayout(selectedLayout) || better(baselineLayout, selectedLayout))) {
    selectedLayout = baselineLayout;
    selectedFrames = [...baseRun.frames, { stage: "最终布局", elapsedMs: result.elapsedMs, result: baseRun.frames.at(-1).result, retained: "protected QA baseline" }];
    resultSource = "retained-baseline";
  }
  if (prior?.cacheKey === cacheKey && validLayout(oldLayout) && (!validLayout(selectedLayout) || better(oldLayout, selectedLayout))) {
    selectedLayout = oldLayout;
    selectedFrames = [...old.frames, { stage: "最终布局", elapsedMs: result.elapsedMs, result: old.frames.at(-1).result, retained: "previous validated incumbent" }];
    resultSource = "retained-previous";
  }
  if (!validLayout(selectedLayout)) throw new Error(`${input.id}: no legal candidate or protected incumbent; ${result.failure ?? "worker ended without a valid layout"}`);
  const run = {
    id: input.id, frames: selectedFrames, hardValid: true, resultSource,
    gpuExecution: result.gpuExecution,
    search: result.search,
    timing: { actualElapsedMs: result.elapsedMs, timedOut: result.timedOut, ...(result.timeoutSource ? { timeoutSource: result.timeoutSource } : {}) },
  };
  runs.push(run);
  console.log(`${input.id}: ${result.timedOut ? "timed out" : result.completed ? "completed" : "worker stopped"} after ${result.elapsedMs.toFixed(0)} ms; source=${resultSource}; GPU calls=${result.gpuExecution.calls}`);
  if (result.failure) console.error(`${input.id}: ${result.failure}`);
}

if (onlyGraphId) {
  console.log(JSON.stringify({ diagnosticOnly: true, run: runs[0] }, null, 2));
  process.exit(0);
}
const temp = outputPath + "." + process.pid;
await writeFile(temp, JSON.stringify({
  cacheKey, createdAt: new Date().toISOString(), baselineFingerprint,
  gpu: { device: [...devices].join(", ") || "no CUDA ready event", executor: "NVRTC candidate scorer", executions: allExecutions }, runs,
}));
await rename(temp, outputPath);
