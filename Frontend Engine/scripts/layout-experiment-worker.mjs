import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { inputs, options } from "../src/AlgorithmResearch/cache-contract.ts";
import { layoutFreePortGraphGpu } from "../src/Algorithms/graph/algorithmGpu/freePortLayoutGpu.ts";

const graphId = process.argv[2];
const input = inputs.find(item => item.id === graphId);
if (!input) throw new Error(`Unknown graph ID: ${graphId}`);
const startupText = readFileSync(0, "utf8");
const startup = startupText.trim() ? JSON.parse(startupText) : {};
const send = value => process.stdout.write(`${JSON.stringify(value)}\n`);
const validLayout = value => value?.geometryChecks?.ok === true && value.geometryChecks.pairwiseClear === true
  && value.geometryChecks.orthogonal === true && Number.isFinite(value.crossings)
  && Number.isFinite(value.totalLength) && Number.isFinite(value.quality?.bends);
const gpu = spawn(process.env.PYTHON || "python3", [fileURLToPath(new URL("../Backend Engine/Node Backend/gpu_scorer.py", import.meta.url)), "--serve"], { stdio: ["pipe", "pipe", "pipe"] });
const gpuLines = createInterface({ input: gpu.stdout });
let gpuError = "";
gpu.stderr.on("data", chunk => gpuError += chunk);
let readyResolve, readyReject;
const readyPromise = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
const pending = new Map();
let sequence = 0;
gpuLines.on("line", line => {
  try {
    const message = JSON.parse(line);
    if (message.type === "ready") readyResolve(message);
    else {
      const resolve = pending.get(message.id);
      pending.delete(message.id);
      resolve?.(message);
    }
  } catch {}
});
gpu.once("error", error => readyReject(error));
gpu.once("exit", code => {
  const error = new Error(`CUDA scorer exited (${code})${gpuError ? `: ${gpuError.trim()}` : ""}`);
  readyReject(error);
  for (const resolve of pending.values()) resolve({ error: error.message });
  pending.clear();
});

function stopGpu() {
  if (gpu.exitCode === null) gpu.kill("SIGTERM");
}

try {
  const ready = await readyPromise;
  if (ready?.type !== "ready" || typeof ready.device !== "string" || !ready.device.trim()) throw new Error("CUDA scorer did not report a live device.");
  send({ type: "ready", device: ready.device });
  const executions = [];
  const scoreOnGpu = request => new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, message => message.error ? reject(new Error(message.error)) : resolve({
      ...message,
      scores: Float32Array.from(message.scores),
      valid: Uint8Array.from(message.valid),
    }));
    gpu.stdin.write(JSON.stringify({ id, request: { ...request, nodeData: Array.from(request.nodeData), groupMembers: Array.from(request.groupMembers), edgePairs: Array.from(request.edgePairs) } }) + "\n", error => {
      if (error) { pending.delete(id); reject(error); }
    });
  }).then(output => {
    const stats = output.executionStats;
    if (!stats || !Number.isInteger(stats.gpuCandidates) || stats.gpuCandidates <= 0 || stats.cpuCandidates !== 0
      || typeof output.renderer !== "string" || !output.renderer.includes("CUDA")) {
      throw new Error("CUDA scorer response did not prove GPU candidate execution.");
    }
    const execution = { ...stats, renderer: output.renderer, device: output.device };
    executions.push(execution);
    send({ type: "gpu-execution", execution });
    return output;
  });
  const frames = [];
  const run = await layoutFreePortGraphGpu(input.graph, {
    ...options,
    spacing: input.spacing,
    targetBounds: input.targetBounds,
    ...(startup.initialLayout ? { initialLayout: startup.initialLayout } : {}),
    candidateScorer: scoreOnGpu,
    onProgress(progress) { send({ type: "progress", progress }); },
    onIncumbent(incumbent) {
      if (!validLayout(incumbent?.result?.optimized)) return;
      const frame = { stage: incumbent.stage, elapsedMs: incumbent.elapsedMs, result: incumbent.result };
      frames.push(frame);
      send({ type: "incumbent", frame, hardValid: true });
    },
  });
  if (!run.hardValid) throw new Error(`Invalid Algorithm B layout for ${graphId}`);
  if (JSON.stringify(frames.at(-1)?.result.optimized) === JSON.stringify(run.result.optimized)) frames.pop();
  const finalFrame = { stage: "最终布局", elapsedMs: run.elapsedMs, result: run.result };
  frames.push(finalFrame);
  send({ type: "complete", graphId, device: ready.device, frames, hardValid: true, gpuCandidates: run.gpuCandidates, exactCandidates: run.exactCandidates,
    requestedGenerations: run.generations, completedGenerations: run.completedGenerations, stopReason: run.stopReason, optimizationStopped: run.optimizationStopped });
} catch (error) {
  send({ type: "failure", error: error instanceof Error ? error.message : String(error), detail: gpuError });
  process.exitCode = 1;
} finally {
  stopGpu();
}
