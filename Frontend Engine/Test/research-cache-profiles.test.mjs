import assert from "node:assert/strict";
import test from "node:test";
import { inputs, options, targetProfiles } from "../src/AlgorithmResearch/cache-contract.ts";
import { researchGraphs } from "../src/AlgorithmResearch/fixtures.ts";

test("backend replay cache covers every graph at both target-bounds presets", () => {
  assert.deepEqual(targetProfiles.map(profile => [profile.targetBounds.width, profile.targetBounds.height]), [[700, 700], [500, 250]]);
  assert.equal(inputs.length, researchGraphs.length * targetProfiles.length);
  for (const graph of researchGraphs) for (const profile of targetProfiles) {
    const input = inputs.find(item => item.graphId === graph.id && item.profileId === profile.id);
    assert.ok(input, `${graph.id} has ${profile.id} input`);
    assert.deepEqual(input.targetBounds, profile.targetBounds);
    assert.deepEqual(input.graph, graph.inputGraph ?? input.graph);
  }
  assert.equal(options.maxRuntimeMs, 500_000);
  assert.equal(options.generations, 16_384, "the generation ceiling stays above the 500s search budget");
});
