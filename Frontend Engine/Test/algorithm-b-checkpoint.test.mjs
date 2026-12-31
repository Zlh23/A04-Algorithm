import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { layoutFreePortGraphGpu } from "../src/Algorithms/graph/algorithmGpu/freePortLayoutGpu.ts";
import { scoreFreePortCandidatesOnNode } from "../src/Algorithms/graph/algorithmGpu/freePortLayoutNodeScorer.ts";

const graph = {
  nodes: [
    { id: "source", width: 100, height: 60, groups: [{ id: "source-out", portIds: ["source-out"], direction: "output", order: "fixed" }] },
    { id: "target", width: 100, height: 60, groups: [{ id: "target-in", portIds: ["target-in"], direction: "input", order: "fixed" }] },
  ],
  edges: [{ id: "relation", sourcePortId: "source-out", targetPortId: "target-in" }],
};
const encode = value => JSON.stringify(value, (_key, item) => item instanceof Float32Array || item instanceof Uint32Array || item instanceof Uint8Array
  ? { __typedArray: item.constructor.name, values: [...item] } : item);
const decode = value => JSON.parse(value, (_key, item) => {
  if (item?.__typedArray === "Float32Array") return new Float32Array(item.values);
  if (item?.__typedArray === "Uint32Array") return new Uint32Array(item.values);
  if (item?.__typedArray === "Uint8Array") return new Uint8Array(item.values);
  return item;
});

test("Algorithm B checkpoint round-trips and resumes without losing its incumbent", async () => {
  let pause = true;
  const checkpoints = [];
  const paused = await layoutFreePortGraphGpu(graph, {
    population: 64, generations: 2, finalists: 2, maxRuntimeMs: 3000,
    candidateScorer: scoreFreePortCandidatesOnNode,
    shouldPause: () => pause,
    onCheckpoint: checkpoint => checkpoints.push(decode(encode(checkpoint))),
  });
  assert.ok(checkpoints.length > 0, "pause emits a resumable checkpoint");
  const checkpoint = checkpoints.at(-1);
  assert.ok(checkpoint.phase);
  assert.ok(Number.isInteger(checkpoint.nextGeneration));
  assert.ok(checkpoint.evaluated >= 0 && checkpoint.checked >= 0);
  assert.equal(paused.hardValid, true);
  assert.equal(checkpoint.best.hard.ok, true);
  pause = false;
  const resumed = await layoutFreePortGraphGpu(graph, {
    population: 64, generations: 2, finalists: 2, maxRuntimeMs: 3000,
    candidateScorer: scoreFreePortCandidatesOnNode,
    checkpoint,
  });
  assert.ok(resumed.hardValid);
  assert.ok(resumed.result.optimized.crossings <= paused.result.optimized.crossings, "resume preserves or improves the incumbent");
  assert.ok(resumed.gpuCandidates >= checkpoint.evaluated, "resume retains the GPU evaluation counter");
  assert.ok(resumed.exactCandidates >= checkpoint.checked, "resume retains the exact-route counter");
});
