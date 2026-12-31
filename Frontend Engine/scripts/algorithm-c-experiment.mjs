import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { inputs } from "../src/AlgorithmResearch/cache-contract.ts";
import { layoutFreePortGraphGpu } from "../src/Algorithms/graph/algorithmGpu/freePortLayoutGpu.ts";
import { layoutFreePortGraphC, scoreCCandidate, serializeCCandidate } from "../src/Algorithms/graph/algorithmC/index.ts";

const args = new Map();
for (let index = 2; index < process.argv.length; index += 1) {
  const [key, value] = process.argv[index].split("=", 2);
  if (key.startsWith("--")) args.set(key.slice(2), value ?? "true");
}
const ids = (args.get("graphs") ?? "superwork-backend-019,moducut-windows-backend,cursor-bridge-group-boundary,runtime-service-fanout").split(",");
const budgets = (args.get("budgets") ?? "1,5,10,30,100,500").split(",").map(value => Number(value) * 1000);
const experiments = (args.get("experiments") ?? "b-seed,cold-start").split(",");
const selected = inputs.filter(input => input.profileId === "square-700" && ids.includes(input.graphId));
if (selected.length !== ids.length) throw new Error(`Unknown graph ID in ${ids.join(",")}`);
if (budgets.some(value => !Number.isFinite(value) || value < 1000) || budgets.some(value => value > 500_000)) throw new Error("Budgets must be 1–500 seconds.");
if (experiments.some(value => !["b-seed", "cold-start"].includes(value))) throw new Error("experiments must contain b-seed and/or cold-start.");

const outDir = path.resolve("artifacts/algorithm-c");
await mkdir(outDir, { recursive: true });
const bCache = JSON.parse(await readFile(path.resolve("artifacts/layout-experiments/current.json"), "utf8"));
const bFingerprint = createHash("sha256").update(JSON.stringify(bCache)).digest("hex");
let previous;
try { previous = JSON.parse(await readFile(path.join(outDir, "current.json"), "utf8")); } catch {}
const python = process.env.PYTHON ?? "python3";
const scorer = spawn(python, [fileURLToPath(new URL("../Backend Engine/Node Backend/gpu_scorer.py", import.meta.url)), "--serve"], { stdio: ["pipe", "pipe", "pipe"] });
const scorerLines = createInterface({ input: scorer.stdout });
let scorerError = "";
scorer.stderr.on("data", chunk => scorerError += chunk);
const pending = new Map();
let nextRequest = 1;
let ready;
let readyReject;
const readyPromise = new Promise((resolve, reject) => { ready = resolve; readyReject = reject; });
scorerLines.on("line", line => {
  try {
    const message = JSON.parse(line);
    if (message.type === "ready") ready(message);
    else { const settle = pending.get(message.id); pending.delete(message.id); settle?.(message); }
  } catch {}
});
scorer.once("error", readyReject);
scorer.once("exit", code => readyReject(new Error(`CUDA scorer exited (${code}): ${scorerError.trim()}`)));

function gpuScore(request) {
  return new Promise((resolve, reject) => {
    const id = nextRequest++;
    pending.set(id, message => message.error ? reject(new Error(message.error)) : resolve({ ...message, scores: Float32Array.from(message.scores), valid: Uint8Array.from(message.valid) }));
    scorer.stdin.write(`${JSON.stringify({ id, request: { ...request, nodeData: Array.from(request.nodeData), groupMembers: Array.from(request.groupMembers), edgePairs: Array.from(request.edgePairs) } })}\n`, error => {
      if (error) { pending.delete(id); reject(error); }
    });
  });
}
function fingerprint(layout) { return createHash("sha256").update(JSON.stringify(layout)).digest("hex"); }
function isHardValid(layout) { return layout?.geometryChecks?.ok === true && layout.geometryChecks.pairwiseClear === true && layout.geometryChecks.orthogonal === true && layout.geometryChecks.routeEndpointsClean === true; }
function lossOf(layout) {
  if (!isHardValid(layout)) return null;
  const crossings = layout.crossings;
  const q = layout.quality;
  const tb = q?.targetBounds ?? { width: 700, height: 700 };
  const width = layout.graphBounds.width, height = layout.graphBounds.height;
  const shapeCost = Math.max(1, width / tb.width, height / tb.height) - 1 + 0.8 * width * height / (tb.width * tb.height) + 0.08 * height / tb.height;
  return crossings * 1_000_000 + (q?.directionPreferencePenalty ?? 0) * 1200 + shapeCost + (layout.totalLength + (q?.bends ?? 0) * 52) / 100_000;
}
function addFrame(run, step, spacing) {
  const before = serializeCCandidate(step.before, spacing);
  const afterCandidate = step.after ?? step.before;
  const after = serializeCCandidate(afterCandidate, spacing);
  run.frames.push({
    iteration: step.iteration,
    operation: step.operationId,
    reason: step.reason,
    accepted: step.accepted,
    acceptanceReason: step.acceptanceReason,
    proposalGenerationMs: step.proposalGenerationMs ?? 0,
    changedIds: step.changedIds,
    elapsedMs: step.elapsedMs,
    beforeLoss: step.beforeLoss,
    afterLoss: step.afterLoss,
    before,
    after,
    beforeFingerprint: fingerprint(before),
    afterFingerprint: fingerprint(after),
  });
}

try {
  const device = await readyPromise;
  if (typeof device.device !== "string" || !device.device.includes("NVIDIA")) throw new Error("The local CUDA scorer did not confirm the configured NVIDIA device.");
  const replacing = new Set(selected.flatMap(input => experiments.flatMap(experiment => budgets.map(budgetMs => `${input.id}:${experiment}:${budgetMs}`))));
  const runs = (previous?.runs ?? []).filter(item => !replacing.has(item.id));
  for (const input of selected) for (const experiment of experiments) for (const budgetMs of budgets) {
    const run = {
      id: `${input.id}:${experiment}:${budgetMs}`,
      graphId: input.graphId,
      graphTitle: input.graphId,
      experiment,
      budgetMs,
      elapsedMs: 0,
      firstLegalMs: null,
      baselineLoss: null,
      finalLoss: null,
      initialLayout: null,
      finalLayout: null,
      seedFingerprint: undefined,
      finalFingerprint: "",
      frames: [],
      status: "running",
      notes: [],
      comparison: { device: device.device, b: null, c: null, formalBSeedCacheFingerprint: bFingerprint },
    };

    const bStarted = performance.now();
    const bIncumbents = [];
    let bRun;
    let bError;
    try {
      bRun = await layoutFreePortGraphGpu(input.graph, {
        spacing: input.spacing,
        targetBounds: input.targetBounds,
        maxRuntimeMs: budgetMs,
        population: 512,
        candidateScorer: gpuScore,
        onIncumbent(item) { if (isHardValid(item?.result?.optimized)) bIncumbents.push({ elapsedMs: item.elapsedMs ?? performance.now() - bStarted, loss: lossOf(item.result.optimized), layout: item.result.optimized }); },
      });
    } catch (error) { bError = error instanceof Error ? error.message : String(error); }
    const bElapsedMs = performance.now() - bStarted;
    const bLayout = bRun?.result?.optimized;
    const savedFormalLayout = bCache.runs?.find(item => item.id === input.id)?.frames?.at(-1)?.result?.optimized;
    const bSummary = { elapsedMs: bElapsedMs, firstLegalMs: bIncumbents[0]?.elapsedMs ?? null, loss: bLayout ? lossOf(bLayout) : null, hardValid: isHardValid(bLayout), fingerprint: bLayout ? fingerprint(bLayout) : null, savedFormalCacheFingerprint: savedFormalLayout ? fingerprint(savedFormalLayout) : null, matchesSavedFormalCache: savedFormalLayout && bLayout ? fingerprint(savedFormalLayout) === fingerprint(bLayout) : false, gpuDevice: device.device, gpuCandidates: bRun?.gpuCandidates ?? 0, stopReason: bRun?.stopReason ?? "no-hard-valid-candidate", error: bError };
    run.baselineLoss = experiment === "b-seed" ? bSummary.loss : null;
    run.seedFingerprint = experiment === "b-seed" ? (bSummary.fingerprint ?? undefined) : undefined;
    if (experiment === "b-seed" && bSummary.hardValid) run.initialLayout = bLayout;

    if (!bSummary.hardValid && experiment === "b-seed") {
      run.status = "blocked-no-hard-valid-B-seed";
      run.notes.push("This budget produced no complete hard-valid B layout; C seed comparison could not run. The failed B run is retained as an explicit fairness limitation.");
      run.comparison = { ...run.comparison, b: bSummary, c: null };
      runs.push(run);
      const partial = { schemaVersion: 1, createdAt: new Date().toISOString(), device: device.device, bCacheFingerprint: bFingerprint, runs: [...runs] };
      const tmp = path.join(outDir, "current.json.tmp");
      await writeFile(tmp, JSON.stringify(partial));
      await rename(tmp, path.join(outDir, "current.json"));
      console.log(JSON.stringify({ id: run.id, b: bSummary, c: null }));
      continue;
    }

    const startLayout = experiment === "b-seed" ? bLayout : undefined;
    let c;
    let cError;
    try {
      c = layoutFreePortGraphC(input.graph, {
        initialLayout: startLayout,
        spacing: input.spacing,
        targetBounds: input.targetBounds,
        maxRuntimeMs: budgetMs,
        onStep(step) { addFrame(run, step, input.spacing); },
      });
    } catch (error) { cError = error instanceof Error ? error.message : String(error); }
    if (!c) {
      run.status = "C-no-hard-valid-initial-layout";
      run.notes.push(cError ?? "Algorithm C returned no valid initial layout.");
      run.comparison = { ...run.comparison, b: bSummary, c: null, totalPipelineElapsedMs: bElapsedMs };
      runs.push(run);
      const partial = { schemaVersion: 1, createdAt: new Date().toISOString(), device: device.device, bCacheFingerprint: bFingerprint, runs: [...runs] };
      const tmp = path.join(outDir, "current.json.tmp");
      await writeFile(tmp, JSON.stringify(partial));
      await rename(tmp, path.join(outDir, "current.json"));
      console.log(JSON.stringify({ id: run.id, b: bSummary, c: null, cError }));
      continue;
    }
    const cLayout = serializeCCandidate(c.best, input.spacing);
    run.initialLayout = serializeCCandidate(c.initial, input.spacing);
    run.finalLayout = cLayout;
    if (experiment === "cold-start") run.seedFingerprint = fingerprint(run.initialLayout);
    run.elapsedMs = c.elapsedMs;
    run.firstLegalMs = c.initialElapsedMs;
    run.finalLoss = c.bestLoss;
    run.finalFingerprint = fingerprint(cLayout);
    run.status = c.stopReason;
    run.comparison = { ...run.comparison, b: bSummary, c: { elapsedMs: c.elapsedMs, firstLegalMs: c.initialElapsedMs, initialLoss: c.initialLoss, finalLoss: c.bestLoss, hardValid: Boolean(c.best.hard.ok && c.best.routesClearOfNodes && c.best.nodesOutsideGroups), fingerprint: run.finalFingerprint, stopReason: c.stopReason, source: c.source, initialAttempts: c.initialAttempts }, totalPipelineElapsedMs: bElapsedMs + c.elapsedMs };
    run.acceptanceCounts = {
      totalSteps: c.steps.length,
      retainedDiverseStates: c.steps.filter(step => step.acceptanceReason === "hard-valid diverse state retained in exploration pool" || step.acceptanceReason === "hard-valid diverse structural seed retained").length,
      incumbentImprovements: c.steps.filter(step => step.acceptanceReason === "hard-valid and lower B final loss").length,
      duplicates: c.steps.filter(step => step.acceptanceReason === "hard-valid duplicate state").length,
      hardInvalid: c.steps.filter(step => !step.after).length,
    };
    if (experiment === "b-seed" && run.finalLoss > run.baselineLoss + 1e-7) run.notes.push("B-seed run violated monotonic incumbent loss; inspect the C acceptance path.");
    if (experiment === "cold-start" && !run.comparison.b.hardValid) run.notes.push("B did not return a hard-valid incumbent within the budget; the B/C quality comparison is incomplete.");
    runs.push(run);
    const partial = { schemaVersion: 1, createdAt: new Date().toISOString(), device: device.device, bCacheFingerprint: bFingerprint, runs: [...runs] };
    const tmp = path.join(outDir, "current.json.tmp");
    await writeFile(tmp, JSON.stringify(partial));
    await rename(tmp, path.join(outDir, "current.json"));
    console.log(JSON.stringify({ id: run.id, b: bSummary, c: run.comparison.c }));
  }
} finally {
  scorer.kill("SIGTERM");
}
