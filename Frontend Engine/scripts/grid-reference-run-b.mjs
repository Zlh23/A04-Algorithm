import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { resolveFreePortGraph } from "../src/Algorithms/graph/freePortCore/freePortGraph.ts";
import { layoutFreePortGraphGpu } from "../src/Algorithms/graph/algorithmGpu/freePortLayoutGpu.ts";

const root = resolve(import.meta.dirname, "..");
const fixturePath = resolve(root, "Test/fixtures/superwork-backend-019.json");
const scorerPath = resolve(root, "Backend Engine/Node Backend/gpu_scorer.py");
const outDir = resolve(root, "artifacts/grid-gpu-prototype/reference");
const sourceBytes = await readFile(fixturePath);
const source = JSON.parse(sourceBytes);
const graph = resolveFreePortGraph(source, 18);
const child = spawn(process.env.PYTHON || "python3", [scorerPath, "--serve"], { stdio: ["pipe", "pipe", "pipe"] });
const lines = createInterface({ input: child.stdout });
const pending = new Map();
let sequence = 0;
let readyResolve, readyReject;
const ready = new Promise((resolveReady, rejectReady) => { readyResolve = resolveReady; readyReject = rejectReady; });
let stderr = "";
child.stderr.on("data", chunk => stderr += chunk);
lines.on("line", line => {
  try {
    const message = JSON.parse(line);
    if (message.type === "ready") readyResolve(message);
    else { const callback = pending.get(message.id); pending.delete(message.id); callback?.(message); }
  } catch {}
});
child.once("error", readyReject);
child.once("exit", code => {
  const error = new Error(`CUDA scorer exited (${code})${stderr ? `: ${stderr.trim()}` : ""}`);
  readyReject(error);
  for (const callback of pending.values()) callback({ error: error.message });
  pending.clear();
});

try {
  const device = await ready;
  if (!device?.device?.trim()) throw new Error("CUDA scorer did not identify a device");
  const executions = [];
  const candidateScorer = input => new Promise((resolveOutput, rejectOutput) => {
    const id = ++sequence;
    pending.set(id, output => output.error ? rejectOutput(new Error(output.error)) : resolveOutput({
      ...output, scores: Float32Array.from(output.scores), valid: Uint8Array.from(output.valid),
    }));
    child.stdin.write(`${JSON.stringify({ id, request: { ...input, nodeData: Array.from(input.nodeData), groupMembers: Array.from(input.groupMembers), edgePairs: Array.from(input.edgePairs) } })}\n`);
  }).then(output => {
    if (!output.executionStats || output.executionStats.cpuCandidates !== 0 || !output.renderer?.includes("CUDA")) throw new Error("GPU execution evidence missing");
    executions.push({ ...output.executionStats, renderer: output.renderer, device: output.device, elapsedMs: output.elapsedMs });
    return output;
  });
  const run = await layoutFreePortGraphGpu(source, {
    spacing: 18, targetBounds: { width: 700, height: 700 }, seed: 90210, population: 512,
    generations: 4096, finalists: 8, maxRuntimeMs: 40_000, candidateScorer,
  });
  const result = {
    schema: "a04-native-019-formal-b-reference/v1",
    source: "Test/fixtures/superwork-backend-019.json",
    sourceSha256: createHash("sha256").update(sourceBytes).digest("hex"),
    device: device.device,
    createdAt: new Date().toISOString(),
    options: { spacing: 18, targetBounds: { width: 700, height: 700 }, seed: 90210, population: 512, generations: 4096, maxRuntimeMs: 40_000 },
    execution: { hardValid: run.hardValid, elapsedMs: run.elapsedMs, gpuElapsedMs: run.gpuElapsedMs, gpuCandidates: run.gpuCandidates, exactCandidates: run.exactCandidates, completedGenerations: run.completedGenerations, stopReason: run.stopReason, executions },
    layout: run.result.optimized,
  };
  await mkdir(outDir, { recursive: true });
  await writeFile(resolve(outDir, "formal-b-native-019.json"), `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify({ path: "artifacts/grid-gpu-prototype/reference/formal-b-native-019.json", result: { ...result.execution, quality: result.layout.quality, geometryChecks: result.layout.geometryChecks, nodeCount: graph.nodes.length, edgeCount: graph.edges.length, portCount: graph.nodes.reduce((n, node) => n + node.groups.reduce((m, group) => m + group.portIds.length, 0), 0) } }, null, 2));
} finally {
  if (child.exitCode === null) child.kill("SIGTERM");
}
