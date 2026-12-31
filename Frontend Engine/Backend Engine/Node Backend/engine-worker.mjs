import { parentPort } from "node:worker_threads";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

if (!parentPort) throw new Error("Algorithm B engine worker requires a parent thread.");

const [{ layoutFreePortGraphGpu }, { scoreFreePortCandidatesOnNode }] = await Promise.all([
  import("../../src/Algorithms/graph/algorithmGpu/freePortLayoutGpu.ts"),
  import("../../src/Algorithms/graph/algorithmGpu/freePortLayoutNodeScorer.ts"),
]);
const scorerPath = join(dirname(fileURLToPath(import.meta.url)), "gpu_scorer.py");
const scorer = spawn(process.env.PYTHON || "python3", [scorerPath, "--serve"], { stdio: ["pipe", "pipe", "pipe"] });
const lines = createInterface({ input: scorer.stdout });
const pending = new Map(); let sequence = 0;
let scorerReady = false;
let scorerFailure = null;
let scorerStderr = "";
scorer.stderr.on("data", chunk => { scorerStderr += chunk.toString(); });
lines.on("line", line => {
  let message; try { message = JSON.parse(line); } catch { return; }
  if (message.type === "ready") {
    scorerReady = true;
    parentPort.postMessage({ type: "ready", executor: `CUDA native GPU candidate scorer (${message.device})` });
    return;
  }
  const resolve = pending.get(message.id); pending.delete(message.id);
  if (message.error) resolve?.(Promise.reject(new Error(message.error)));
  else resolve?.(message);
});
function failScorer(reason) {
  scorerFailure = reason;
  parentPort.postMessage({ type: scorerReady ? "scorer-error" : "startup-error", message: reason });
  for (const resolve of pending.values()) resolve(new Error(reason));
  pending.clear();
}
scorer.on("error", error => failScorer(`CUDA scorer could not start: ${error.message}`));
scorer.on("exit", code => { if (code !== 0 || !scorerReady) failScorer(`CUDA scorer exited (${code})${scorerStderr ? `: ${scorerStderr.trim()}` : ""}`); });
function scoreOnGpu(request) {
  if (scorerFailure) return Promise.reject(new Error(scorerFailure));
  if (!scorerReady) return Promise.reject(new Error("CUDA scorer is still initializing."));
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    pending.set(id, message => message instanceof Error ? reject(message) : resolve(message));
    scorer.stdin.write(JSON.stringify({ id, request: { ...request, nodeData: Array.from(request.nodeData), groupMembers: Array.from(request.groupMembers), edgePairs: Array.from(request.edgePairs) } }) + "\n", error => { if (error) { pending.delete(id); reject(error); } });
  }).then(output => ({ ...output, scores: Float32Array.from(output.scores), valid: Uint8Array.from(output.valid) }));
}

function toScorerInput(request) {
  return {
    ...request,
    nodeData: new Float32Array(request.nodeData),
    groupMembers: new Float32Array(request.groupMembers),
    edgePairs: new Uint32Array(request.edgePairs),
  };
}

parentPort.on("message", async message => {
  try {
    if (message.type === "layout") {
      const request = message.request;
      const result = await layoutFreePortGraphGpu(request.graph, {
        ...(request.options || {}),
        candidateScorer: scoreOnGpu,
      });
      parentPort.postMessage({ type: "layout-result", id: message.id, result: { ...result, algorithm: "B" } });
    } else if (message.type === "score") {
      const result = await scoreOnGpu(toScorerInput(message.request));
      parentPort.postMessage({
        type: "score-result",
        id: message.id,
        result: { ...result, scores: Array.from(result.scores), valid: Array.from(result.valid) },
      });
    }
  } catch (error) {
    parentPort.postMessage({ type: "command-error", id: message.id, message: error instanceof Error ? error.message : String(error) });
  }
});
