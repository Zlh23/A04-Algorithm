import { createHash } from "node:crypto";
import { FREE_PORT_LAYOUT_ENGINE_VERSION } from "../Algorithms/graph/freePortLayoutCacheIdentity.ts";
import { FREE_PORT_LAYOUT_ALGORITHM } from "../Algorithms/graph/freePortLayout.ts";
import type { FreePortLayoutResult } from "../Algorithms/graph/freePortCore/freePortTypes.ts";
import { researchGraphs } from "./fixtures.ts";
import { toComparisonGraph } from "./comparison-adapter.ts";

export const targetProfiles = [
  { id: "square-700", targetBounds: { width: 700, height: 700 } },
  { id: "landscape-500x250", targetBounds: { width: 500, height: 250 } },
] as const;
export const inputs = researchGraphs.flatMap(g => targetProfiles.map(profile => ({
  id: `${g.id}@${profile.id}`,
  graphId: g.id,
  profileId: profile.id,
  spacing: g.spacing,
  targetBounds: profile.targetBounds,
  graph: toComparisonGraph(g).graph,
})));
export const options = { seed: 1, population: 512, generations: 16384, finalists: 8, maxRuntimeMs: 500000 };
export const cacheKey = createHash("sha256").update(JSON.stringify([
  "b-replay-13", FREE_PORT_LAYOUT_ENGINE_VERSION, FREE_PORT_LAYOUT_ALGORITHM, inputs, options,
])).digest("hex");

export type Replay = {
  cacheKey: string;
  createdAt: string;
  baselineFingerprint: string;
  gpu: {
    device: string;
    executor: string;
    executions: Array<{ gpuCandidates: number; cpuCandidates: number }>;
  };
  runs: Array<{
    id: string;
    hardValid: boolean;
    resultSource: "new-gpu" | "new-gpu-incumbent" | "retained-previous" | "retained-baseline";
    gpuExecution: { calls: number; gpuCandidates: number; cpuCandidates: number };
    search: { requestedGenerations: number; completedGenerations: number; stopReason: string; optimizationStopped: boolean };
    timing: { actualElapsedMs: number; timedOut: boolean; timeoutSource?: string };
    frames: Array<{ stage: string; elapsedMs: number; result: FreePortLayoutResult }>;
  }>;
};

export function isCurrent(cache: Replay, baselineFingerprint?: string) {
  if (cache?.cacheKey !== cacheKey || !Array.isArray(cache.runs) || cache.runs.length !== inputs.length) return false;
  if (typeof cache.baselineFingerprint !== "string" || !cache.baselineFingerprint
    || (baselineFingerprint !== undefined && cache.baselineFingerprint !== baselineFingerprint)) return false;
  if (typeof cache.gpu?.device !== "string" || !cache.gpu.device.trim()
    || typeof cache.gpu.executor !== "string" || !cache.gpu.executor.trim()
    || !Array.isArray(cache.gpu.executions) || cache.gpu.executions.length === 0
    || cache.gpu.executions.some(execution => !Number.isInteger(execution?.gpuCandidates)
      || execution.gpuCandidates <= 0 || execution.cpuCandidates !== 0)) return false;
  const runsAreValid = inputs.every(({ id }, i) => {
    const run = cache.runs[i];
    const proof = run?.gpuExecution;
    const final = run?.frames?.at(-1)?.result;
    return run?.id === id && Array.isArray(run.frames) && run.frames.length > 0
      && run.frames.every(frame => frame?.result?.optimized)
      && run.frames.at(-1)?.stage === "最终布局"
      && run.hardValid === true && ["new-gpu", "new-gpu-incumbent", "retained-previous", "retained-baseline"].includes(run.resultSource)
      && final?.optimized?.quality?.targetBounds?.width === inputs[i].targetBounds.width && final?.optimized?.quality?.targetBounds?.height === inputs[i].targetBounds.height
      && final?.optimized?.geometryChecks?.ok === true
      && final.optimized.geometryChecks.routeEndpointsClean === true
      && Number.isInteger(run.search?.requestedGenerations) && Number.isInteger(run.search?.completedGenerations)
      && run.search.completedGenerations >= 0 && run.search.completedGenerations <= run.search.requestedGenerations
      && typeof run.search.stopReason === "string" && typeof run.search.optimizationStopped === "boolean"
      && Number.isFinite(run.timing?.actualElapsedMs) && run.timing.actualElapsedMs <= 500_500
      && (run.timing.timedOut === false || (run.timing.timedOut === true && typeof run.timing.timeoutSource === "string"))
      && proof?.calls > 0 && proof.gpuCandidates > 0 && proof.cpuCandidates === 0
      && Number.isInteger(proof.calls) && Number.isInteger(proof.gpuCandidates)
      && Number.isInteger(proof.cpuCandidates);
  });
  if (!runsAreValid) return false;
  const runCalls = cache.runs.reduce((sum, run) => sum + run.gpuExecution.calls, 0);
  const runCandidates = cache.runs.reduce((sum, run) => sum + run.gpuExecution.gpuCandidates, 0);
  return runCalls === cache.gpu.executions.length
    && runCandidates === cache.gpu.executions.reduce((sum, execution) => sum + execution.gpuCandidates, 0);
}
